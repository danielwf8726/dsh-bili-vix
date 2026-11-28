/**
 * 补历史测试：新用户从 0 开始，翻页回填若干天
 *
 *   node dsh-bili-vix/tests/backfill.mjs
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
const ctx = {
  effect: (fn) => fn(),
  webServer: { register: (r) => { routes.push(r); return () => {} }, tapIndex: (fn) => { fn(''); return () => {} } },
}
plugin.apply(ctx)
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

// 初始化：清掉演示数据，配一个 UP
await post('/api/bili-vix/config', { ups: [{ uid: '999', name: 'mockUP', weight: 1 }], backfillDays: 30 })
const { DatabaseSync } = await import('node:sqlite')
const db = new DatabaseSync(path.join(home, 'bili-vix', 'vix.db'))
db.exec('DELETE FROM videos; DELETE FROM texts; DELETE FROM scores; DELETE FROM daily_index')

const before = await jget('/api/bili-vix/state')
check('初始没有数据', (before.series || []).length === 0, String(before.series?.length))

const r = await post('/api/bili-vix/backfill', { days: 30 })
check('补历史成功', r.ok === true, r.message || r.error || '')

const vids = db.prepare('SELECT COUNT(*) c FROM videos').get().c
check('翻页抓到了多页数据', vids > 3, `${vids} 条`)
const days = db.prepare('SELECT COUNT(DISTINCT day) c FROM videos').get().c
check('覆盖多天', days >= 3, `${days} 天`)

const after = await jget('/api/bili-vix/state')
check('曲线有数据', (after.series || []).length >= 3, String(after.series?.length))
check('默认回溯天数带进配置', after.config.backfillDays === 30, String(after.config.backfillDays))

const st = await jget('/api/bili-vix/backfill/status')
check('状态可查', st.ok === true && st.running === false && !!st.message, st.message || '')

server.close()
console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
