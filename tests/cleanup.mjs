/**
 * 过程数据清理测试
 *
 *   node dsh-bili-vix/tests/cleanup.mjs
 *
 * 断言：已打分的旧视频，原文（字幕/评论）被清掉；分数、指数、视频行保留；
 *       保留期内的原文不动；autoCleanup 关掉时刷新不清理。
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })

process.env.DSH_HOME = home
const plugin = (await import('../index.js')).default
const routes = []
plugin.apply({
  effect: (fn) => fn(),
  webServer: { register: (r) => { routes.push(r); return () => {} }, tapIndex: (fn) => { fn(''); return () => {} } },
})
await new Promise((r) => setTimeout(r, 1200))

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const route = routes.find((r) => (r.kind === 'exact' ? r.path === url.pathname : url.pathname.startsWith(r.path)))
  if (!route) { res.writeHead(404); res.end('nf'); return }
  route.handler(req, res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`
const jget = async (p, o) => (await fetch(base + p, o)).json()
const post = (p, body) => jget(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const { Store, scoreStore, aggregateStore } = await import('../index.js')
const store = new Store()
// apply() 首启会灌演示数据，先清干净再按自己的样本断言
if (store.mode === 'sqlite') store.db.exec('DELETE FROM videos; DELETE FROM texts; DELETE FROM scores; DELETE FROM daily_index')
const day = (iso) => iso
const mk = (bvid, iso) => {
  store.upsertVideo({ bvid, mid: '1', uname: 'u', title: 't', pubdate: iso, view: 100, like_n: 5, coin: 1, fav: 1, reply: 2, danmaku: 3 })
  store.upsertText({ bvid, subtitle: '突破新高', comments: ['冲'], danmaku: [] })
}
const oldIso = new Date(Date.now() - 30 * 86400e3).toISOString()
const newIso = new Date(Date.now() - 1 * 86400e3).toISOString()
mk('BVold', oldIso)
mk('BVnew', newIso)
await scoreStore(store)
aggregateStore(store)

const count = (t) => (store.mode === 'sqlite'
  ? store.db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c
  : Object.keys(store.data[t] || {}).length)
check('清理前有 2 条原文', count('texts') === 2, String(count('texts')))

const r = store.cleanup(7)
check('清理返回条数', r.removed === 1, String(r.removed))
check('旧原文被清掉', count('texts') === 1, String(count('texts')))
check('分数保留', count('scores') === 2, String(count('scores')))
check('视频行保留', count('videos') === 2, String(count('videos')))
check('指数保留', count('daily_index') >= 1)

// 关闭自动清理时，刷新不动原文
await post('/api/bili-vix/config', { autoCleanup: false, keepRawDays: 0 })
const before = count('texts')
await post('/api/bili-vix/refresh', { demo: true })
check('关掉自动清理后刷新不清', count('texts') >= before, `${before} → ${count('texts')}`)

// 手动清理接口（keepRawDays=0 → 全部已打分的都清）
const cl = await post('/api/bili-vix/cleanup', { keepRawDays: 0 })
check('清理接口可用', cl.ok === true && typeof cl.removed === 'number', String(cl.removed))

// 超量收缩：每 UP 每天只留最新 N 条
const s2 = new Store()
if (s2.mode === 'sqlite') s2.db.exec('DELETE FROM videos; DELETE FROM texts; DELETE FROM scores; DELETE FROM daily_index')
const add = (bvid, day, hh) => {
  s2.upsertVideo({ bvid, mid: '7', uname: 'u', title: 't', pubdate: `${day}T${hh}:00:00+08:00`, view: 100, like_n: 1, coin: 0, fav: 0, reply: 0, danmaku: 0 })
  s2.upsertText({ bvid, subtitle: '突破', comments: [], danmaku: [] })
  s2.upsertScore({ bvid, subtitle_pol: 10, comment_pol: 0, danmaku_pol: 0, title_pol: 10, arousal: 50, model: 'lexicon-v1' })
}
for (const [i, hh] of ['09', '12', '15', '18', '21'].entries()) add(`BVcap${i}`, '2026-11-26', hh)
const trimmed = s2.trimPerDay(2)
check('超量按最新 2 条收缩', trimmed === 3, String(trimmed))
const left = s2.db.prepare("SELECT bvid FROM videos WHERE day='2026-11-26' ORDER BY bvid").all().map((r) => r.bvid)
check('留下的是最新的两条', left.join(',') === 'BVcap3,BVcap4', left.join(','))
check('原文与分数同步收缩', s2.db.prepare('SELECT COUNT(*) c FROM texts').get().c === 2)

server.close()
console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
