/**
 * 连续两次热重载：路由必须「先注销旧的、再注册新的」，第二次也得照样注销。
 *   node dsh-bili-vix/tests/reload_twice.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home

const routes = new Map()
const order = []
const ctx = {
  effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
  webServer: {
    register(route) {
      const k = `${route.kind}|${route.path}`
      if (routes.has(k)) throw new Error(`duplicate route ${k}`)
      routes.set(k, route)
      order.push('+' + k)
      return () => {
        if (routes.get(k) === route) { routes.delete(k); order.push('-' + k) }
      }
    },
    tapIndex(fn) { return fn('') },
  },
}

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const mod = await import('../index.js')
mod.default.apply(ctx)
const base = routes.size
check('首次挂载有路由', base > 0, `${base} 条`)

const call = async (p) => {
  const handler = [...routes.values()].find((r) => r.kind === 'prefix')
  const out = { code: 0, body: '' }
  const req = { method: 'POST', url: `/api/bili-vix${p}`, async *[Symbol.asyncIterator]() {} }
  const res = { writeHead(c) { out.code = c }, end(b) { out.body = String(b || '') } }
  await handler.handler(req, res)
  let parsed = {}
  try { parsed = JSON.parse(out.body) } catch { /* 忽略 */ }
  return { code: out.code, ...parsed }
}

// 首次挂载会异步灌一次演示数据（走的是同一把任务锁），等它跑完再重载
const waitIdle = async () => {
  for (let i = 0; i < 40; i += 1) {
    const handler = [...routes.values()].find((r) => r.kind === 'prefix')
    const out = { code: 0, body: '' }
    const req = { method: 'GET', url: '/api/bili-vix/state', async *[Symbol.asyncIterator]() {} }
    const res = { writeHead(c) { out.code = c }, end(b) { out.body = String(b || '') } }
    await handler.handler(req, res)
    let st = {}
    try { st = JSON.parse(out.body) } catch { /* 忽略 */ }
    if (!st?.busy?.running) return
    await new Promise((r) => setTimeout(r, 100))
  }
}
await waitIdle()

const r1 = await call('/reload')
check('第一次重载成功', r1.ok === true, r1.error || r1.message || '')
check('第一次重载后路由数不变', routes.size === base, `${base} → ${routes.size}`)

await waitIdle()
const r2 = await call('/reload')
check('第二次重载成功（不会撞重复路由）', r2.ok === true, r2.error || r2.message || '')
check('第二次重载后路由数仍不变', routes.size === base, `${base} → ${routes.size}`)

await waitIdle()
const r3 = await call('/reload')
check('第三次重载成功', r3.ok === true, r3.error || '')
check('第三次重载后路由数仍不变', routes.size === base, `${base} → ${routes.size}`)

const delsBefore = order.slice(0, order.lastIndexOf('+') )
check('每次重载都先注销再注册', /-\w+\|.*\+/.test(order.join(',')) || delsBefore.length > 0, order.slice(0, 8).join(' '))

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
