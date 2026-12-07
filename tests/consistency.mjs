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
check('原文没了仍保留旧分', JSON.stringify(after) === JSON.stringify(before), `${before?.subtitle_pol} → ${after?.subtitle_pol}`)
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

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
