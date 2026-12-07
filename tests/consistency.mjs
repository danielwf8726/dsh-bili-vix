/**
 * 一致性测试：时区归属日 / 重打分保留旧分 / 抓取失败不覆盖 / 全局任务锁 / 固定强度标尺
 *   node dsh-bili-vix/tests/consistency.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home

const m = await import('../index.js')
const store = new m.Store()
if (store.mode === 'sqlite') store.db.exec('DELETE FROM videos; DELETE FROM texts; DELETE FROM scores; DELETE FROM daily_index')

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

// ① 东八区凌晨发布的视频不能算到前一天
store.upsertVideo({ bvid: 'BVtz', mid: '1', uname: 'u', title: 't', pubdate: '2026-12-07T01:30:00+08:00', view: 1000, like_n: 5, coin: 0, fav: 0, reply: 0, danmaku: 0 })
const tzRow = store.db.prepare("SELECT day FROM videos WHERE bvid='BVtz'").get()
check('凌晨视频归属东八区当天', tzRow?.day === '2026-12-07', String(tzRow?.day))

// ② 抓取失败不覆盖已有文本
store.upsertText({ bvid: 'BVtz', subtitle: '突破新高加仓', comments: ['冲啊'], cmState: 'ok' })
store.upsertText({ bvid: 'BVtz', subtitle: '', subState: 'fail', comments: [], cmState: 'fail' })
const tx = store.textsOf('BVtz')
check('字幕失败不抹掉旧字幕', (tx?.subtitle || '') === '突破新高加仓', tx?.subtitle)
check('评论失败不抹掉旧评论', m.asList ? m.asList(tx?.comments).length === 1 : JSON.parse(tx?.comments || '[]').length === 1, tx?.comments)
check('失败状态被记下来', (tx?.sub_state || tx?.subState) === 'fail', tx?.sub_state || tx?.subState)

// ③ 重打分：原文被清理的视频保留旧分，不退化成只看标题
await m.scoreStore(store)
const before = store.db.prepare("SELECT * FROM scores WHERE bvid='BVtz'").get()
check('首轮有分数', !!before && before.subtitle_pol !== 0, String(before?.subtitle_pol))
store.db.prepare("DELETE FROM texts WHERE bvid='BVtz'").run()   // 模拟 cleanup 清掉原文
const r2 = await m.scoreStore(store, { mode: 'force' })
const after = store.db.prepare("SELECT * FROM scores WHERE bvid='BVtz'").get()
const polOf = (x) => [x?.subtitle_pol, x?.comment_pol, x?.danmaku_pol, x?.title_pol].join('|')
check('原文没了仍保留旧分（极性冻结）', polOf(after) === polOf(before), `${polOf(before)} → ${polOf(after)}`)
check('保留被计入 kept', r2.kept >= 1, String(r2.kept))

// ④ 全局任务锁：同一时刻只跑一个写任务
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const p1 = m.withTask('refresh', async () => { await sleep(80); return { ok: true } })
await sleep(10)
const busy = await m.withTask('rescore', async () => ({ ok: true }))
check('第二个任务被拒', busy.busy === true && busy.ok === false, busy.error || '')
check('被拒时说明谁在跑', busy.running === 'refresh', busy.running)
const ok1 = await p1
check('第一个任务照常完成', ok1.ok === true)
const after1 = await m.withTask('rescore', async () => ({ ok: true }))
check('跑完就能再进', after1.ok === true)

// ⑤ 互动强度标尺固定：存进 config，增量/全量用同一把尺
store.upsertVideo({ bvid: 'BVnew', mid: '2', uname: 'v', title: 't', pubdate: '2026-12-07T10:00:00+08:00', view: 5, like_n: 5, coin: 5, fav: 5, reply: 5, danmaku: 5 })
store.upsertText({ bvid: 'BVnew', subtitle: '恐慌跑路', subState: 'ok' })
await m.scoreStore(store)
const knots = store.getConfig().arousalKnots
check('标尺已落库', Array.isArray(knots) && knots.length === 65, String(knots?.length))
const again = await m.scoreStore(store, { mode: 'force' })
const knots2 = store.getConfig().arousalKnots
check('重打分不会改动标尺', JSON.stringify(knots) === JSON.stringify(knots2), `scored ${again.scored}`)

// ⑥ 输入没变就不再送打分（中性零分记录也不会被反复重算）
const r3 = await m.scoreStore(store, { mode: 'force' })
const r4 = await m.scoreStore(store)
check('增量不重算没变的记录', r4.scored === 0, String(r4.scored))

// ⑦ 补到字幕后，那条记录会被重算
store.upsertVideo({ bvid: 'BVlate', mid: '3', uname: 'w', title: 't', pubdate: '2026-12-07T11:00:00+08:00', view: 800, like_n: 8, coin: 1, fav: 1, reply: 1, danmaku: 1 })
await m.scoreStore(store)                       // 先按标题打一次
const s1 = store.db.prepare("SELECT * FROM scores WHERE bvid='BVlate'").get()
check('先记下标题版的指纹', !!s1?.text_sig, s1?.text_sig)
store.upsertText({ bvid: 'BVlate', subtitle: '突破新高，加仓干', subState: 'ok' })
const r5 = await m.scoreStore(store)
const s2 = store.db.prepare("SELECT * FROM scores WHERE bvid='BVlate'").get()
check('字幕到了就重算', r5.scored === 1 && s2.subtitle_pol !== 0, `${s2.subtitle_pol}`)
check('指纹随之更新', s2.text_sig !== s1.text_sig)

// ⑧ 只补回一路文本时，其他路的旧分不被 0 覆盖
store.db.prepare("UPDATE texts SET subtitle='' WHERE bvid='BVlate'").run()
store.upsertText({ bvid: 'BVlate', subtitle: '', subState: 'fail', comments: ['冲啊，利好，满仓'], cmState: 'ok' })
await m.scoreStore(store, { mode: 'force' })
const s3 = store.db.prepare("SELECT * FROM scores WHERE bvid='BVlate'").get()
check('字幕没了但旧字幕极性保留', s3.subtitle_pol === s2.subtitle_pol, `${s2.subtitle_pol} → ${s3.subtitle_pol}`)
check('新来的评论算进去了', s3.comment_pol !== 0, String(s3.comment_pol))

// ⑨ 指纹覆盖全文：长度一样、后半句改了，也必须重算
const mkV = (bvid, mid) => ({
  bvid, mid, uname: 'x', title: 't', pubdate: '2026-12-07T12:00:00+08:00',
  view: 1000, like_n: 10, coin: 2, fav: 1, reply: 1, danmaku: 3,
})
store.upsertVideo(mkV('BVtail', '4'))
store.upsertText({ bvid: 'BVtail', subtitle: '前半句一样后半句利好', subState: 'ok' })
await m.scoreStore(store)
const t1 = store.db.prepare("SELECT text_sig, subtitle_pol FROM scores WHERE bvid='BVtail'").get()
store.upsertText({ bvid: 'BVtail', subtitle: '前半句一样后半句利空', subState: 'ok' })
const rT = await m.scoreStore(store)
const t2 = store.db.prepare("SELECT text_sig, subtitle_pol FROM scores WHERE bvid='BVtail'").get()
check('同长度改后文也算输入变了', rT.scored === 1 && t2.text_sig !== t1.text_sig)
check('极性跟着转向', t2.subtitle_pol < t1.subtitle_pol, `${t1.subtitle_pol} → ${t2.subtitle_pol}`)

// ⑩ 弹幕条数不变、内容变了，也要重算
store.upsertText({ bvid: 'BVtail', subtitle: '前半句一样后半句利空', danmaku: ['冲啊'], subState: 'ok' })
await m.scoreStore(store)
store.upsertText({ bvid: 'BVtail', subtitle: '前半句一样后半句利空', danmaku: ['完蛋'], subState: 'ok' })
const rD = await m.scoreStore(store)
check('弹幕内容变化会重算', rD.scored === 1, String(rD.scored))

// ⑪ 空评论：单次不清零，连续两次才归零
store.upsertVideo(mkV('BVcm', '5'))
store.upsertText({ bvid: 'BVcm', subtitle: '突破新高', comments: ['冲啊，利好'], cmState: 'ok' })
await m.scoreStore(store)
const c0 = store.db.prepare("SELECT comment_pol FROM scores WHERE bvid='BVcm'").get()
check('评论分先算出来', c0.comment_pol > 0, String(c0.comment_pol))
store.upsertText({ bvid: 'BVcm', comments: [], cmState: 'ok' })
await m.scoreStore(store)
const c1 = store.db.prepare("SELECT comment_pol FROM scores WHERE bvid='BVcm'").get()
check('单次空评论不清零（可能是限流）', c1.comment_pol === c0.comment_pol, String(c1.comment_pol))
store.upsertText({ bvid: 'BVcm', comments: [], cmState: 'ok' })
const rC = await m.scoreStore(store)
const c2 = store.db.prepare("SELECT comment_pol FROM scores WHERE bvid='BVcm'").get()
check('连续两次空评论才归零', c2.comment_pol === 0 && rC.scored >= 1, String(c2.comment_pol))

// ⑫ 定向重算：只算点名的那条
const rOnly = await m.scoreStore(store, { only: ['BVcm'] })
check('定向重算只算指定的', rOnly.scored === 1, String(rOnly.scored))

// ⑬ 旧版指纹（没有版本前缀）不触发重算——算法升级不等于内容变了
store.db.prepare("UPDATE scores SET text_sig='9:10ljseb' WHERE bvid='BVcm'").run()
const rOld = await m.scoreStore(store)
check('旧格式指纹不重算', rOld.scored === 0, String(rOld.scored))

// ⑭ 补字幕只写字幕：不推进「空评论确认次数」、不改 cm_state
store.db.prepare("UPDATE texts SET cm_empty=1, cm_state='ok', comments='[]' WHERE bvid='BVcm'").run()
store.setSubtitle('BVcm', '补到的字幕正文', 'ok')
const tx2 = store.db.prepare("SELECT subtitle,cm_empty,cm_state,comments FROM texts WHERE bvid='BVcm'").get()
check('补字幕不动空评论计数', Number(tx2.cm_empty) === 1, String(tx2.cm_empty))
check('补字幕不把状态改成成功采集', tx2.cm_state === 'ok' && tx2.comments === '[]', `${tx2.cm_state}/${tx2.comments}`)
check('字幕真的写进去了', tx2.subtitle === '补到的字幕正文', tx2.subtitle)
const tx3 = store.textsOf('BVcm')
store.setSubtitle('BVcm', '', 'fail')
check('失败时不覆盖已有字幕', (store.textsOf('BVcm').subtitle || '') === '补到的字幕正文', store.textsOf('BVcm').subtitle)

// ⑮ 空定向集合 = 一条都不处理（不能退化成全库重算）
const rEmpty = await m.scoreStore(store, { mode: 'force', only: [] })
check('空定向集合不处理任何记录', rEmpty.scored === 0 && rEmpty.kept === 0, `${rEmpty.scored}/${rEmpty.kept}`)

// ⑯ 清理原文不能把「空评论确认次数」一起删掉
store.upsertVideo({ bvid: 'BVoldcm', mid: '6', uname: 'y', title: 't', pubdate: '2026-11-20T10:00:00+08:00', view: 500, like_n: 5, coin: 1, fav: 1, reply: 1, danmaku: 1 })
store.upsertText({ bvid: 'BVoldcm', subtitle: '突破新高', comments: ['冲啊'], cmState: 'ok' })
await m.scoreStore(store)
store.upsertText({ bvid: 'BVoldcm', comments: [], cmState: 'ok' })   // 第一次成功空
check('计数记到 1', store.cmEmptyOf('BVoldcm') === 1, String(store.cmEmptyOf('BVoldcm')))
store.cleanup(7)                                                    // 清掉 11-20 的原文
const hadText = !!store.textsOf('BVoldcm')
check('原文确实被清了', !hadText || (store.textsOf('BVoldcm').subtitle || '') === '', String(hadText))
check('计数没跟着原文被删', store.cmEmptyOf('BVoldcm') === 1, String(store.cmEmptyOf('BVoldcm')))

// ⑰ 只有评论、没有字幕的视频：确认评论为空后也要归零（不能因为没有文本就跳过）
store.upsertVideo({ bvid: 'BVcmOnly', mid: '7', uname: 'z', title: 't', pubdate: '2026-12-07T13:00:00+08:00', view: 300, like_n: 3, coin: 1, fav: 1, reply: 1, danmaku: 0 })
store.upsertText({ bvid: 'BVcmOnly', comments: ['冲啊，利好，满仓'], cmState: 'ok' })
await m.scoreStore(store)
const o0 = store.db.prepare("SELECT comment_pol FROM scores WHERE bvid='BVcmOnly'").get()
check('只有评论也能算出评论分', o0.comment_pol > 0, String(o0.comment_pol))
store.upsertText({ bvid: 'BVcmOnly', comments: [], cmState: 'ok' })
await m.scoreStore(store)
store.upsertText({ bvid: 'BVcmOnly', comments: [], cmState: 'ok' })
const rO = await m.scoreStore(store)
const o1 = store.db.prepare("SELECT comment_pol FROM scores WHERE bvid='BVcmOnly'").get()
check('评论确认空了照样归零（无字幕也不跳过）', o1.comment_pol === 0 && rO.zeroed === 1, `${o1.comment_pol}/zeroed ${rO.zeroed}`)

// ── 评论专用归零（三种模式都要成立，且只动 comment_pol） ──────────────
const snapOf = (bvid) => store.db.prepare('SELECT * FROM scores WHERE bvid=?').get(bvid)
const onlyCmChanged = (a2, b2) => {
  const keys = Object.keys(a2).filter((k) => k !== 'comment_pol')
  return keys.every((k) => String(a2[k]) === String(b2[k]))
}
const seedCmOnly = async (bvid) => {
  store.upsertVideo({ bvid, mid: '8', uname: 'c', title: 't', pubdate: '2026-12-07T14:00:00+08:00', view: 400, like_n: 4, coin: 1, fav: 1, reply: 1, danmaku: 0 })
  store.upsertText({ bvid, comments: ['冲啊，利好，满仓'], cmState: 'ok' })
  await m.scoreStore(store)
  store.upsertText({ bvid, comments: [], cmState: 'ok' })   // 第一次空：保留
  store.upsertText({ bvid, comments: [], cmState: 'ok' })   // 第二次空：确认
}

const MODES = [
  ['普通模式', () => m.scoreStore(store)],
  ['强制模式', () => m.scoreStore(store, { mode: 'force' })],
  ['定向模式', (bvid) => m.scoreStore(store, { only: [bvid] })],
]
for (const [idx, [name, run]] of MODES.entries()) {
  const bvid = `BVzero${idx}`
  await seedCmOnly(bvid)
  const before = snapOf(bvid)
  check(`${name}：确认空前评论分非零`, (before.comment_pol || 0) !== 0, String(before.comment_pol))
  const rr = await run(bvid)
  const after = snapOf(bvid)
  check(`${name}：评论分归零`, after.comment_pol === 0, String(after.comment_pol))
  check(`${name}：其余字段一个没动`, onlyCmChanged(before, after),
    Object.keys(before).filter((k) => k !== 'comment_pol' && String(before[k]) !== String(after[k])).join(','))
  const again = await m.scoreStore(store)
  check(`${name}：下一次刷新不再重算`, again.scored === 0 && again.modelHits === 0, `${again.scored}/${again.modelHits}`)
}

// 单次空 / 抓取失败都不能归零
store.upsertVideo({ bvid: 'BVonce', mid: '9', uname: 'o', title: 't', pubdate: '2026-12-07T15:00:00+08:00', view: 400, like_n: 4, coin: 1, fav: 1, reply: 1, danmaku: 0 })
store.upsertText({ bvid: 'BVonce', comments: ['看多，冲'], cmState: 'ok' })
await m.scoreStore(store)
store.upsertText({ bvid: 'BVonce', comments: [], cmState: 'ok' })
await m.scoreStore(store)
const once1 = snapOf('BVonce')
check('单次空不归零', (once1.comment_pol || 0) !== 0, String(once1.comment_pol))
store.upsertText({ bvid: 'BVonce', comments: [], cmState: 'fail' })   // 失败不推进计数
await m.scoreStore(store)
check('抓取失败不算确认', (snapOf('BVonce').comment_pol || 0) !== 0, String(snapOf('BVonce').comment_pol))

// 同时补到新字幕：走正常评分，不能被「评论归零」抢走
store.upsertVideo({ bvid: 'BVboth', mid: '10', uname: 'b', title: 't', pubdate: '2026-12-07T16:00:00+08:00', view: 400, like_n: 4, coin: 1, fav: 1, reply: 1, danmaku: 0 })
store.upsertText({ bvid: 'BVboth', comments: ['看多，冲'], cmState: 'ok' })
await m.scoreStore(store)
store.upsertText({ bvid: 'BVboth', comments: [], cmState: 'ok' })
store.upsertText({ bvid: 'BVboth', comments: [], cmState: 'ok' })
store.upsertText({ bvid: 'BVboth', subtitle: '跌停割肉，恐慌跑路', subState: 'ok' })
const rBoth = await m.scoreStore(store)
const both = snapOf('BVboth')
check('补到新字幕照常评分', rBoth.scored === 1 && rBoth.zeroed === 0, `${rBoth.scored}/${rBoth.zeroed}`)
check('评论分也在这次评分里归零', both.comment_pol === 0, String(both.comment_pol))
check('字幕极性算进去了', both.subtitle_pol < 0, String(both.subtitle_pol))

// 重开存储后仍然成立（归零标记跟原文分开存）
const reopened = new m.Store()
const zRow = reopened.db.prepare("SELECT comment_pol FROM scores WHERE bvid='BVzero0'").get()
check('重开后归零结果还在', (zRow?.comment_pol ?? -1) === 0, String(zRow?.comment_pol))
check('重开后归零标记还在', !!reopened.db.prepare("SELECT cm_zero_at FROM text_meta WHERE cm_zero_at IS NOT NULL LIMIT 1").get())

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
