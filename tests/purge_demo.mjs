/**
 * 清演示数据测试
 *
 *   node dsh-bili-vix/tests/purge_demo.mjs
 *
 * 断言：手动清 → 演示视频/分数/指数全没了；真实数据保留；
 *       配了真实 UP 再刷新 → 自动把残留演示数据清掉。
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-mock-'))
process.on('exit', () => { try { fs.rmSync(mockDir, { recursive: true, force: true }) } catch { /* 忽略 */ } })

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.env.DSH_HOME = home
process.env.MOCK_DIR = mockDir
process.env.DSH_BILI_CLI = new URL('./mock-bili.mjs', import.meta.url).pathname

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

const { Store } = await import('../index.js')
const store = new Store()
const q = (sql) => store.db.prepare(sql).get().c
const demoCount = () => q("SELECT COUNT(*) c FROM videos WHERE bvid LIKE 'BVdemo%' OR mid LIKE 'demo%'")

check('首启有演示数据', demoCount() > 0, String(demoCount()))

// 插一条“真实”数据
store.upsertVideo({ bvid: 'BVreal0001', mid: '111', uname: '真实UP', title: '真视频', pubdate: '2026-11-25T10:00:00+08:00', view: 1000, like_n: 10, coin: 1, fav: 1, reply: 2, danmaku: 3 })
store.upsertText({ bvid: 'BVreal0001', subtitle: '突破', comments: ['冲'], danmaku: [] })

const r = await post('/api/bili-vix/purge-demo')
check('清理返回条数', r.ok === true && r.removed > 0, String(r.removed))
check('演示数据清空', demoCount() === 0, String(demoCount()))
check('真实数据还在', q("SELECT COUNT(*) c FROM videos WHERE bvid='BVreal0001'") === 1)
check('指数被清空（等重算）', r.days >= 0)

// 清过之后、没有 UP 时再刷新：不该自动灌回演示
const again = await post('/api/bili-vix/refresh')
check('清过后刷新不再灌演示', demoCount() === 0, String(demoCount()))

// 再灌演示 + 配真实 UP → 刷新时自动清掉演示
await post('/api/bili-vix/refresh', { demo: true })
check('又能灌回演示', demoCount() > 0, String(demoCount()))

await post('/api/bili-vix/config', { ups: [{ uid: '999', name: 'mockUP', weight: 1 }], autoPurgeDemo: true })
const refreshed = await post('/api/bili-vix/refresh')
check('配 UP 后刷新成功', refreshed.ok === true, refreshed.last?.message || '')
check('刷新自动清掉演示数据', demoCount() === 0, String(demoCount()))
check('真实采集数据入库', q("SELECT COUNT(*) c FROM videos WHERE bvid LIKE 'BVmock%'") > 0)

server.close()
console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
