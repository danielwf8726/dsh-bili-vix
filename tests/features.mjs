/**
 * 新功能冒烟：环境自检 / UP 搜索 / 扫码登录 / 配置项 / 重绘 / 区间标定
 *
 *   node dsh-bili-vix/tests/features.mjs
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
// 假二维码（/qr 路由要真的能读到文件）
fs.writeFileSync(path.join(mockDir, 'qr.png'), Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'))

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

const fails = []
const check = (n, c, e = '') => {
  console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : ''))
  if (!c) fails.push(n)
}
const jget = async (p, opts) => {
  const res = await fetch(base + p, opts)
  const ct = res.headers.get('content-type') || ''
  return ct.includes('json') ? res.json() : res.arrayBuffer()
}
const post = (p, body) => jget(p, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
})

// 1. 环境自检
const env = await jget('/api/bili-vix/env')
check('env 认得 CLI', env.cli === true, env.version || '')
check('env 认得登录态', env.loggedIn === true, env.who || '')

// 2. UP 模糊搜索（走 CLI，不走模型）
const sr = await jget('/api/bili-vix/search?q=' + encodeURIComponent('财经'))
check('搜索返回候选', sr.ok === true && sr.items.length > 0, String(sr.items?.length))
check('候选带 uid/name', !!sr.items?.[0]?.uid && !!sr.items?.[0]?.name, sr.items?.[0]?.name)

// 3. 扫码登录
const login = await post('/api/bili-vix/login/start')
check('能取二维码地址', login.ok === true && !!login.qr, login.qr || '')
const qr = await jget(login.qr.replace('/api/bili-vix', '/api/bili-vix'))
check('二维码可下载', qr.byteLength > 20, String(qr.byteLength) + 'B')
const st = await jget('/api/bili-vix/login/status?wait=0')
check('登录状态可查', st.ok === true && st.loggedIn === true, st.who || '')

// 4. 配置项（时间表 / 开关 / 每天上限）
const saved = await post('/api/bili-vix/config', {
  ups: [{ uid: '999', name: 'mockUP', weight: 1 }],
  refreshEnabled: false,
  refreshTimes: ['08:15', '20:45'],
  maxPerDay: 3,
  chartDays: 30,
})
check('时间表保存', saved.config.refreshTimes.join(',') === '08:15,20:45', saved.config.refreshTimes.join(','))
check('定时开关保存', saved.config.refreshEnabled === false)
check('每天上限保存', saved.config.maxPerDay === 3)

// 5. 采集 + 重绘
const r1 = await post('/api/bili-vix/refresh')
check('采集成功', r1.ok === true, r1.last?.message || '')
const redraw = await post('/api/bili-vix/redraw', { chartDays: 30 })
check('重绘成功', redraw.ok === true && redraw.days >= 1, `${redraw.days} 天`)
check('重绘不改配置', redraw.state.config.chartDays === 30, String(redraw.state.config.chartDays))

// 6. 区间标定（联网拿沪深300；拿不到就算跳过，不算失败）
try {
  const cal = await post('/api/bili-vix/calibrate', { days: 120, apply: false })
  if (cal.ok) {
    const b = cal.bands
    check('标定给出四档单调', b.extreme_fear < b.fear && b.fear < b.greed && b.greed < b.extreme_greed,
      `${b.extreme_fear}/${b.fear}/${b.greed}/${b.extreme_greed}`)
    const applied = await post('/api/bili-vix/calibrate', { days: 120, apply: true })
    check('应用后写回配置', applied.state.config.bands.fear === applied.bands.fear)
  } else {
    console.log('  skip 标定（行情接口不可用：' + (cal.error || '') + '）')
  }
} catch (e) {
  console.log('  skip 标定（' + e.message + '）')
}

server.close()
console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
