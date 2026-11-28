/**
 * 插件冒烟测试：不装进 DSH，用一个假的 webServer 把路由接下来，再起本地 HTTP 跑一遍。
 *
 *   DSH_HOME=/tmp/bvx-test node dsh-bili-vix/tests/smoke.mjs
 *
 * 断言：注入标签出现、panel.js 可下载、state 有曲线、config 能存、refresh 能灌演示数据。
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 注意：宿主会预设 DSH_HOME，测试必须强制换成临时目录，别写到真家目录里
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-'))
process.on('exit', () => { try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch { /* 忽略 */ } })

process.env.DSH_HOME = tmpHome
fs.rmSync(path.join(tmpHome, 'bili-vix'), { recursive: true, force: true })

const plugin = (await import('../index.js')).default

const routes = []
let injected = ''
const dispose = []
const ctx = {
  effect(fn) {
    const d = fn()
    if (typeof d === 'function') dispose.push(d)
    return d
  },
  webServer: {
    register(route) {
      routes.push(route)
      return () => {}
    },
    tapIndex(fn) {
      injected = fn('<!doctype html><html><body><div id="root"></div></body></html>')
      return () => {}
    },
  },
}

plugin.apply(ctx)

const fails = []
const check = (name, cond, extra = '') => {
  console.log((cond ? '  ok   ' : '  FAIL ') + name + (extra ? '  ' + extra : ''))
  if (!cond) fails.push(name)
}

check('插件名', plugin.name === 'dsh-bili-vix')
check('注入了 panel 脚本', injected.includes('/dsh-bili-vix/panel.js'))
check('注册了路由', routes.length >= 2, String(routes.length))

// 找 state / config / refresh，等首启演示数据落库
await new Promise((r) => setTimeout(r, 1500))

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const route = routes.find((r) =>
    r.kind === 'exact' ? r.path === url.pathname : url.pathname.startsWith(r.path))
  if (!route) { res.writeHead(404); res.end('nf'); return }
  route.handler(req, res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const jget = async (p, opts) => {
  const res = await fetch(base + p, opts)
  const type = res.headers.get('content-type') || ''
  return type.includes('json') ? res.json() : res.text()
}

const panel = await jget('/dsh-bili-vix/panel.js')
check('panel.js 可取', typeof panel === 'string' && panel.includes('bili-vix-panel'))

let state = await jget('/api/bili-vix/state')
check('state 返回配置', !!state.config && Array.isArray(state.config.ups))
check('首启自动灌了演示数据', (state.series || []).length > 10, `${(state.series || []).length} 天`)
check('存储模式可见', state.storage === 'sqlite' || state.storage === 'json', state.storage)
const v0 = state.series?.[state.series.length - 1]?.value
check('指数在 0-100', v0 >= 0 && v0 <= 100, String(v0))

const saved = await jget('/api/bili-vix/config', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ bands: { extreme_fear: 25, fear: 45, greed: 55, extreme_greed: 75 }, ups: [{ uid: '1', name: 'x', weight: 1 }] }),
})
check('配置可保存', saved.ok === true && saved.config.bands.fear === 45)

const refreshed = await jget('/api/bili-vix/refresh', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: '{"demo":true}',
})
check('刷新成功', refreshed.ok === true)
check('刷新后仍有曲线', (refreshed.state?.series || []).length > 10)

// 热重载：不重启也能换一份新实例
const reloaded = await jget('/api/bili-vix/reload', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
})
check('热重载接口可用', reloaded.ok === true, reloaded.message || reloaded.error || '')

const cfgFile = path.join(tmpHome, 'bili-vix', 'vix.db')
check('落盘文件存在', fs.existsSync(cfgFile), path.basename(cfgFile))

server.close()
plugin.apply = null
console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
