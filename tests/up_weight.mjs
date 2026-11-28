/**
 * UP 权重测试：改权重只要重绘就生效，不用重抓
 *   node dsh-bili-vix/tests/up_weight.mjs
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

const mk = (bvid, mid, text) => {
  store.upsertVideo({ bvid, mid, uname: `U${mid}`, title: 't', pubdate: '2026-11-27T10:00:00+08:00', view: 10000, like_n: 100, coin: 10, fav: 10, reply: 10, danmaku: 10 })
  store.upsertText({ bvid, subtitle: text, comments: [text], danmaku: [] })
}
mk('BVbull', '1', '突破新高，加仓干，利好')
mk('BVbear', '2', '跌停割肉，恐慌跑路，利空')

await m.scoreStore(store)
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

store.setConfig({ ups: [{ uid: '1', name: 'A', weight: 1 }, { uid: '2', name: 'B', weight: 1 }], gain: 1.5, smoothDays: 1 })
m.aggregateStore(store)
const equal = store.db.prepare("SELECT value FROM daily_index WHERE day='2026-11-27'").get().value

store.setConfig({ ups: [{ uid: '1', name: 'A', weight: 5 }, { uid: '2', name: 'B', weight: 1 }] })
m.aggregateStore(store)
const bullHeavy = store.db.prepare("SELECT value FROM daily_index WHERE day='2026-11-27'").get().value

store.setConfig({ ups: [{ uid: '1', name: 'A', weight: 1 }, { uid: '2', name: 'B', weight: 5 }] })
m.aggregateStore(store)
const bearHeavy = store.db.prepare("SELECT value FROM daily_index WHERE day='2026-11-27'").get().value

check('默认等权', Math.abs(equal - 50) < 6, String(equal))
check('看多 UP 加权上移', bullHeavy > equal + 2, `${equal} → ${bullHeavy}`)
check('看空 UP 加权下移', bearHeavy < equal - 2, `${equal} → ${bearHeavy}`)
check('重绘即可，无需重抓（视频数未变）', store.db.prepare('SELECT COUNT(*) c FROM videos').get().c === 2)

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
