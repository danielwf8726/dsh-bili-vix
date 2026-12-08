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
if (store.mode !== 'sqlite') throw new Error('consistency 需要支持 node:sqlite 的 Node；JSON 请单独运行 json_mode')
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

// ⑫ 已消费的纯评论删除，即使定向也不能拿剩下的旧字幕再评分
const rOnly = await m.scoreStore(store, { only: ['BVcm'] })
check('定向不重复消费评论删除', rOnly.scored === 0 && rOnly.normal === 0, String(rOnly.scored))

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

// ── 两项评论缺陷回归：真实假模型调用计数，模拟路由注册但不监听端口 ──
let llmCalls = 0
store.setConfig({ useModel: true, modelProvider: 'test', modelId: 'comment', refreshEnabled: false })
m.aggregateStore(store)   // 已有日指数，挂载假服务不触发首启演示刷新。
const mockMount = m.mountRoutes({
  get: () => ({ stream: () => { llmCalls += 1; return (async function* () { yield { type: 'text-delta', text: '{"polarity":42}' } })() } }),
  effect: () => {},
  webServer: { register: () => () => {}, tapIndex: () => () => {} },
})
mockMount.dispose()       // 注入 LLM 后立即移除定时器；没有 HTTP server/CLI/网络请求。
await m.scoreStore(store)
const commentText = ['冲啊，利好，满仓']
const oldDay = new Date(Date.now() - 40 * 86400e3 + 8 * 3600e3).toISOString().slice(0, 10)
const seedEvent = async (bvid, subtitle = '突破新高加仓', pubdate = '2026-12-07T17:00:00+08:00') => {
  store.upsertVideo({ ...mkV(bvid, bvid), pubdate })
  store.upsertText({ bvid, subtitle, comments: commentText, danmaku: ['冲啊'], cmState: 'ok' })
  if (!subtitle) store.db.prepare("UPDATE texts SET danmaku='[]' WHERE bvid=?").run(bvid)
  const result = await m.scoreStore(store)
  check(`${bvid}：正常评分记录实际输入`, result.normal === 1 && store.textMetaOf(bvid).score_sig === snapOf(bvid).text_sig)
  return snapOf(bvid)
}
const confirmEmpty = (bvid) => {
  store.upsertText({ bvid, comments: [], cmState: 'ok' })
  store.upsertText({ bvid, comments: [], cmState: 'ok' })
}
const idle = async (label, s = store) => {
  const calls = llmCalls
  const r = await m.scoreStore(s)
  check(`${label}：pending 不入队/不调模型`, r.scored === 0 && r.normal === 0 && r.commentOnly === 0 && r.modelHits === 0 && llmCalls === calls,
    JSON.stringify(r))
}

for (const subtitle of ['', '突破新高加仓']) {
  for (const [idx, [name]] of MODES.entries()) {
    const bvid = `BVinput${subtitle ? 'S' : 'C'}${idx}`
    await seedEvent(bvid, subtitle)
    // 模拟既有 v2 LLM 评分但尚无新元数据：只能在变更前全文吻合时懒补。
    store.db.prepare('DELETE FROM text_meta WHERE bvid=?').run(bvid)
    store.db.prepare('UPDATE scores SET subtitle_pol=-37.25, arousal=73.5 WHERE bvid=?').run(bvid)
    const before = snapOf(bvid)
    check(`${bvid}：旧模型来源已设`, before.model === 'llm:test/comment')
    store.upsertText({ bvid, comments: [], cmState: 'ok' })
    const firstCalls = llmCalls
    const first = await m.scoreStore(store)
    check(`${bvid}：一次空不清分/不调模型`, first.scored === 0 && onlyCmChanged(before, snapOf(bvid)) && snapOf(bvid).comment_pol === before.comment_pol && llmCalls === firstCalls)
    store.upsertText({ bvid, comments: [], cmState: 'fail' })
    check(`${bvid}：失败不推进计数`, store.cmEmptyOf(bvid) === 1)
    store.upsertText({ bvid, comments: [], cmState: 'ok' })
    store.upsertText({ bvid, comments: ['失败响应的残片'], cmState: 'fail' })
    check(`${bvid}：确认后失败不撤销确认`, store.cmEmptyOf(bvid) === 2)
    const calls = llmCalls
    const options = idx === 0 ? {} : idx === 1 ? { mode: 'force', only: [bvid] } : { only: [bvid] }
    const r = await m.scoreStore(store, options)
    const after = snapOf(bvid)
    check(`${name}/${subtitle ? '保留字幕' : '零文本'}：只消费一次评论`, r.commentOnly === 1 && r.normal === 0 && r.scored === 1 && r.zeroed === 1)
    check(`${bvid}：完整 score 只改 comment_pol（含 text_sig/LLM/市场极性）`, after.comment_pol === 0 && onlyCmChanged(before, after))
    check(`${bvid}：模型零额外调用`, r.modelHits === 0 && llmCalls === calls)
    const meta = store.textMetaOf(bvid)
    check(`${bvid}：评分与消费指纹分离`, meta.score_sig === before.text_sig && meta.seen_sig !== before.text_sig && meta.score_noncm_sig === meta.seen_noncm_sig)
    await idle(bvid)
  }
}

// 任务21①：补回 S 的正常评分已记录 S+空C，但未确认的旧评论分还在；确认升级不能要求全文变化。
for (const [idx, name] of ['pending', 'force', 'only'].entries()) {
  const bvid = `BVconfirmLate${idx}`
  const original = await seedEvent(bvid, '突破新高加仓', `${oldDay}T10:00:00+08:00`)
  store.cleanup(7)
  store.setSubtitle(bvid, '突破新高加仓', 'ok')
  const partial = await m.scoreStore(store)
  check(`${name}：补字幕正常评分仍保留未确认评论分`, partial.normal === 1 && snapOf(bvid).comment_pol === original.comment_pol && snapOf(bvid).text_sig !== original.text_sig)
  store.db.prepare('UPDATE scores SET subtitle_pol=-37.25, arousal=73.5 WHERE bvid=?').run(bvid)
  const before = snapOf(bvid)
  check(`${name}：正常基线已是当前 S+空C`, store.textMetaOf(bvid).score_sig === before.text_sig && store.textMetaOf(bvid).seen_sig === before.text_sig && before.model === 'llm:test/comment')
  store.upsertText({ bvid, comments: [], cmState: 'ok' })
  await idle(`${name}：空文本基线仅一次确认`)
  check(`${name}：一次确认仍保留评论分`, store.cmEmptyOf(bvid) === 1 && snapOf(bvid).comment_pol === before.comment_pol)
  store.upsertText({ bvid, comments: [], cmState: 'ok' })
  const calls = llmCalls
  const opts = idx === 0 ? {} : idx === 1 ? { mode: 'force', only: [bvid] } : { only: [bvid] }
  const result = await m.scoreStore(store, opts)
  const after = snapOf(bvid)
  check(`${name}：全文不变，确认升级仍 commentOnly`, result.scored === 1 && result.normal === 0 && result.commentOnly === 1 && result.modelHits === 0 && llmCalls === calls)
  check(`${name}：完整评分只改评论（含原 sig/LLM/市场极性）`, after.comment_pol === 0 && onlyCmChanged(before, after))
  await idle(`${name}：确认升级消费后`)
}

// 任务21②：保留旧归零时间/计数，仅清空本轮四个快照列，真实模拟 0.7.31 已归零记录。
const oldZeroAt = '2026-11-01T00:00:00.000Z'
for (const state of ['empty', 'reopen', 'already', 'no-marker', 'unversioned']) {
  const bvid = `BVlegacyZero${state}`
  const original = await seedEvent(bvid, '突破新高加仓', `${oldDay}T10:00:00+08:00`)
  store.db.prepare('UPDATE scores SET comment_pol=0 WHERE bvid=?').run(bvid)
  if (state === 'unversioned') store.db.prepare("UPDATE scores SET text_sig='9:legacy-zero' WHERE bvid=?").run(bvid)
  const hasComments = state === 'already' || state === 'no-marker'
  if (!hasComments) store.db.prepare("UPDATE texts SET subtitle='',comments='[]',danmaku='[]',cm_state='ok' WHERE bvid=?").run(bvid)
  store.db.prepare(`UPDATE text_meta SET cm_empty=?,cm_zero_at=?,score_sig=NULL,score_noncm_sig=NULL,seen_sig=NULL,seen_noncm_sig=NULL WHERE bvid=?`)
    .run(hasComments ? 0 : 2, state === 'no-marker' ? null : oldZeroAt, bvid)
  const legacyMeta = store.textMetaOf(bvid)
  check(`${state}：旧归零 fixture 保留 meta 而无新快照`, !!legacyMeta.bvid && legacyMeta.cm_zero_at === (state === 'no-marker' ? null : oldZeroAt) && !legacyMeta.score_sig && !legacyMeta.seen_sig)
  let work = store
  if (state === 'reopen') {
    store.cleanup(7)
    work = new m.Store()
    check('旧归零 cleanup/reopen 不虚构评分基线', !work.textMetaOf(bvid).score_sig && work.textMetaOf(bvid).cm_zero_at === oldZeroAt)
  }
  const frozen = snapOf(bvid)
  if (!hasComments) {
    work.upsertText({ bvid, subtitle: '突破新高加仓', comments: commentText, danmaku: ['冲啊'], subState: 'ok', cmState: 'ok' })
    if (state !== 'unversioned') {
      const observed = work.textMetaOf(bvid)
      check(`${state}：恢复前捕获空观察且不冒认旧字幕基线`, !observed.score_sig && !!observed.seen_sig && observed.seen_sig !== original.text_sig && observed.cm_zero_at === oldZeroAt && observed.cm_empty === 0)
    }
  }
  const calls = llmCalls
  const result = await m.scoreStore(work)
  const eligible = state !== 'no-marker' && state !== 'unversioned'
  if (eligible) {
    const recovered = snapOf(bvid)
    const meta = work.textMetaOf(bvid)
    check(`${state}：旧原样 C 恢复走 normal/LLM`, result.normal === 1 && result.commentOnly === 0 && result.modelHits === 1 && llmCalls === calls + 1 && recovered.comment_pol > 0 && recovered.text_sig === original.text_sig && recovered.model === original.model)
    check(`${state}：懒补评分基线后正常消费恢复观察`, meta.score_sig === original.text_sig && meta.seen_sig === original.text_sig && meta.cm_zero_at === oldZeroAt)
  } else check(`${state}：未知归零/旧非版本指纹不自动重算`, result.scored === 0 && llmCalls === calls && JSON.stringify(snapOf(bvid)) === JSON.stringify(frozen))
  await idle(`${state}：旧记录恢复后`, work)
  const consumedMeta = { ...work.textMetaOf(bvid) }
  work.cleanup(7)
  const reopenedZero = new m.Store()
  check(`${state}：清理重开不丢消费结果`, JSON.stringify(reopenedZero.textMetaOf(bvid)) === JSON.stringify(consumedMeta))
  await idle(`${state}：再次清理重开后`, reopenedZero)
  reopenedZero.db.close()
  if (work !== store) work.db.close()
}

// 只有 C -> 两次空 -> C 原样恢复：即使再次等于旧 score.text_sig，也必须补算。
const restoreId = 'BVinputRestore'
const original = await seedEvent(restoreId, '')
confirmEmpty(restoreId)
await m.scoreStore(store)
const consumed = { ...store.textMetaOf(restoreId) }
store.upsertText({ bvid: restoreId, comments: commentText, cmState: 'ok' })
check('恢复评论重置计数但保留消费快照', store.cmEmptyOf(restoreId) === 0 && store.textMetaOf(restoreId).seen_sig === consumed.seen_sig && store.textMetaOf(restoreId).cm_zero_at === consumed.cm_zero_at)
const restore = await m.scoreStore(store)
check('原样评论恢复走 normal', restore.normal === 1 && restore.commentOnly === 0 && snapOf(restoreId).comment_pol > 0 && snapOf(restoreId).text_sig === original.text_sig)
await idle('评论恢复后')

// 原文完整的显式 force 必须正常重算模型，而不是归零通道。
const fullId = 'BVinputFull'
await seedEvent(fullId)
const forceCalls = llmCalls
const fullForce = await m.scoreStore(store, { mode: 'force', only: [fullId] })
check('完整原文 force 正常评分', fullForce.normal === 1 && fullForce.commentOnly === 0 && fullForce.modelHits === 1 && llmCalls === forceCalls + 1)

// 标题/字幕先变，或与确认同时改变弹幕，都不能被旧基线吞掉。
for (const channel of ['subtitle', 'title', 'title-empty', 'danmaku', 'simultaneous', 'untrusted']) {
  const bvid = `BVinputChange${channel}`
  const before = await seedEvent(bvid, channel === 'title-empty' ? '' : undefined)
  store.db.prepare('DELETE FROM text_meta WHERE bvid=?').run(bvid)
  if (channel === 'subtitle') store.setSubtitle(bvid, '跌停割肉恐慌跑路', 'ok')
  if (channel === 'title' || channel === 'title-empty') store.upsertVideo({ ...mkV(bvid, bvid), title: '跌停恐慌' })
  if (channel === 'untrusted') {
    store.db.prepare("UPDATE texts SET subtitle='跌停割肉恐慌跑路' WHERE bvid=?").run(bvid)
    store.captureScoreInput(bvid)
    check('已变当前输入不能冒认旧评分基线', !store.textMetaOf(bvid).score_sig)
  }
  store.upsertText({ bvid, comments: [], cmState: 'ok' })
  store.upsertText({ bvid, comments: [], cmState: 'ok',
    ...(channel === 'simultaneous' ? { subtitle: '跌停割肉恐慌跑路', subState: 'ok' } : {}),
    ...(channel === 'danmaku' ? { danmaku: ['跌停恐慌'] } : {}),
  })
  const calls = llmCalls
  const r = await m.scoreStore(store)
  const expectedHits = channel === 'title-empty' ? 0 : 1
  check(`${channel}：真实新输入走正常评分`, r.normal === 1 && r.commentOnly === 0 && r.modelHits === expectedHits && llmCalls === calls + expectedHits && snapOf(bvid).text_sig !== before.text_sig && snapOf(bvid).comment_pol === 0)
  await idle(channel)
}

const legacyId = 'BVinputLegacy'
await seedEvent(legacyId)
store.db.prepare("UPDATE scores SET text_sig='9:legacy' WHERE bvid=?").run(legacyId)
store.setSubtitle(legacyId, '跌停割肉恐慌跑路', 'ok')
const legacyBefore = snapOf(legacyId)
await idle('非版本旧指纹')
check('旧非版本 sig 普通 pending 完整冻结', JSON.stringify(snapOf(legacyId)) === JSON.stringify(legacyBefore))

// only 范围先过滤：空目标不写元数据；非空目标不能消费其它待处理评论。
await seedEvent('BVinputScopeA')
await seedEvent('BVinputScopeB')
confirmEmpty('BVinputScopeA')
confirmEmpty('BVinputScopeB')
const scopeBefore = snapOf('BVinputScopeB')
const metaBefore = JSON.stringify(store.db.prepare('SELECT * FROM text_meta ORDER BY bvid').all())
const empty = await m.scoreStore(store, { mode: 'force', only: [] })
check('empty only 不入队且元数据零写', empty.scored === 0 && empty.kept === 0 && metaBefore === JSON.stringify(store.db.prepare('SELECT * FROM text_meta ORDER BY bvid').all()))
const scope = await m.scoreStore(store, { only: ['BVinputScopeA'] })
check('nonempty only 只消费指定目标', scope.normal === 0 && scope.commentOnly === 1 && JSON.stringify(scopeBefore) === JSON.stringify(snapOf('BVinputScopeB')))
await m.scoreStore(store)

store.deleteVideo('BVinputScopeA')
check('SQLite：全记录删除同步清新快照', !store.textMetaOf('BVinputScopeA').score_sig)
for (const [bvid, hour] of [['BVinputTrimOld', '09'], ['BVinputTrimNew', '11']]) {
  store.upsertVideo({ ...mkV(bvid, 'trim-only'), pubdate: `2026-12-07T${hour}:00:00+08:00` })
  store.upsertText({ bvid, comments: commentText, cmState: 'ok' })
}
await m.scoreStore(store)
store.trimPerDay(1)
check('SQLite：trim 清新快照而保留活记录', !store.textMetaOf('BVinputTrimOld').score_sig && !!store.textMetaOf('BVinputTrimNew').score_sig)

// cleanup + 真正关闭重开：计数/两套基线不丢失，清理不是第二次消费。
for (const subtitle of ['', '突破新高加仓']) {
  const bvid = `BVinputCleanup${subtitle ? 'S' : 'C'}`
  await seedEvent(bvid, subtitle, `${oldDay}T10:00:00+08:00`)
  confirmEmpty(bvid)
  await m.scoreStore(store)
}
const cleanMeta = Object.fromEntries(['BVinputCleanupS', 'BVinputCleanupC'].map((bvid) => [bvid, { ...store.textMetaOf(bvid) }]))
store.cleanup(7)
check('cleanup 清掉两种记录原文', !store.textsOf('BVinputCleanupS') && !store.textsOf('BVinputCleanupC'))
await idle('cleanup 后')
store.db.close()
reopened.db.close()
mockMount.store.db.close()
const fresh = new m.Store()
for (const [bvid, meta] of Object.entries(cleanMeta)) check(`${bvid}：重开保留全部元数据`, JSON.stringify(fresh.textMetaOf(bvid)) === JSON.stringify(meta))
await idle('关闭重开后', fresh)
const callsAfterOpen = llmCalls
fresh.upsertText({ bvid: 'BVinputCleanupC', comments: commentText, cmState: 'ok' })
const afterOpen = await m.scoreStore(fresh)
check('cleanup 重开后原评论恢复仍补算', afterOpen.normal === 1 && afterOpen.commentOnly === 0 && fresh.db.prepare("SELECT comment_pol FROM scores WHERE bvid='BVinputCleanupC'").get().comment_pol > 0 && llmCalls === callsAfterOpen)
fresh.db.close()

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
