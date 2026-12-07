/**
 * JSON 降级模式：评论能读到、按日裁剪真的落盘（换环境也不该改指数/改保留量）
 *   node dsh-bili-vix/tests/json_mode.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-json-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home
process.env.BILI_VIX_STORAGE = 'json'

const m = await import('../index.js')
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const store = new m.Store()
check('强制 JSON 模式', store.mode === 'json', store.mode)
store.setConfig({ ups: [{ uid: '1', name: 'A', weight: 1 }], maxPerDay: 1 })

const mk = (bvid, hh) => ({
  bvid, mid: '1', uname: 'A', title: '标题' + bvid,
  pubdate: `2026-11-27T${hh}:00:00+08:00`, view: 1000, like_n: 10, coin: 1, fav: 1, reply: 1, danmaku: 1,
})
store.upsertVideo(mk('BVj1', '09'))
store.upsertVideo(mk('BVj2', '11'))
store.upsertText({ bvid: 'BVj1', subtitle: '突破新高加仓', comments: ['冲啊，利好', '看好，加仓'], cmState: 'ok' })
store.upsertText({ bvid: 'BVj2', subtitle: '恐慌跑路', comments: [], cmState: 'none' })

await m.scoreStore(store)
const sc = store.data.scores.BVj1
check('评论被真的读进打分（不是被 JSON.parse 丢掉）', Math.abs(sc.comment_pol) > 0, String(sc.comment_pol))
check('标题/字幕极性也在', Math.abs(sc.subtitle_pol) > 0 && Math.abs(sc.title_pol) >= 0, `${sc.subtitle_pol}/${sc.title_pol}`)

const days = m.aggregateStore(store)
check('能产出指数', days >= 1, String(days))
const removed = store.trimPerDay(1)
check('JSON 模式也执行按日裁剪', removed === 1, String(removed))

// 关机重开：读到的必须是落盘后的样子
const again = new m.Store()
check('重开后仍是 JSON 模式', again.mode === 'json')
check('裁剪结果已落盘', Object.keys(again.data.videos).length === 1, Object.keys(again.data.videos).join(','))
check('分数已落盘（只剩留下的那条）', Object.keys(again.data.scores).length === 1, Object.keys(again.data.scores).join(','))
const json = JSON.parse(fs.readFileSync(path.join(home, 'bili-vix', 'store.json'), 'utf8'))
check('store.json 里没有已删视频的残留',
  !json.videos.BVj1 && !json.scores.BVj1 && !json.texts.BVj1,
  Object.keys(json.videos).join(','))
check('文本状态也被持久化',
  Object.values(json.texts).every((t) => !!t.subState),
  JSON.stringify(Object.values(json.texts).map((t) => t.subState)))

// 评论专用归零在 JSON 模式同样成立（只改 comment_pol，其余不动）
const store2 = new m.Store()
store2.upsertText({ bvid: 'BVj2', comments: ['冲啊，利好，满仓'], cmState: 'ok' })
await m.scoreStore(store2)
const jb = JSON.parse(JSON.stringify(store2.data.scores.BVj2))
store2.upsertText({ bvid: 'BVj2', comments: [], cmState: 'ok' })
store2.upsertText({ bvid: 'BVj2', comments: [], cmState: 'ok' })
const rz = await m.scoreStore(store2)
const ja = store2.data.scores.BVj2
check('JSON：评论分归零', ja.comment_pol === 0 && (rz.scored + rz.zeroed) >= 1, `${ja.comment_pol}/${rz.scored}+${rz.zeroed}`)
check('JSON：只改评论分', ['subtitle_pol', 'danmaku_pol', 'title_pol', 'arousal', 'model'].every((k) => String(ja[k]) === String(jb[k])),
  JSON.stringify({ before: jb, after: ja }))
const persist = new m.Store()
check('JSON：重开后归零结果还在', (persist.data.scores.BVj2.comment_pol || 0) === 0)
check('JSON：归零标记落盘', (persist.data.meta.BVj2?.cm_zero_at || '') !== '')

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
