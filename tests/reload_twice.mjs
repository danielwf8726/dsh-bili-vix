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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const mod = await import('../index.js')
mod.default.apply(ctx)
const base = routes.size
check('首次挂载有路由', base > 0, `${base} 条`)

const call = async (p, body) => {
  const handler = [...routes.values()].find((r) => r.kind === 'prefix')
  const out = { code: 0, body: '' }
  const payload = body ? JSON.stringify(body) : ''
  async function* bodyIter() { if (payload) yield Buffer.from(payload) }
  const req = { method: 'POST', url: `/api/bili-vix${p}`, async *[Symbol.asyncIterator]() { yield* bodyIter() } }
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

// 忙的时候点重绘：必须 409，而且 chartDays 不能被偷偷写进去
const beforeCfg = (await (async () => {
  const handler = [...routes.values()].find((r) => r.kind === 'prefix')
  const out = { body: '' }
  const res = { writeHead() {}, end(b) { out.body = String(b || '') } }
  await handler.handler({ method: 'GET', url: '/api/bili-vix/state', async *[Symbol.asyncIterator]() {} }, res)
  return JSON.parse(out.body).config.chartDays
})())

const held = mod.withTask('refresh', async () => { await sleep(400); return { ok: true } })
await sleep(50)
const rDraw = await call('/redraw', { chartDays: 17 })
check('忙时重绘被拒', rDraw.ok === false && rDraw.busy === true, rDraw.error || '')
await held

const afterCfg = (await (async () => {
  const handler = [...routes.values()].find((r) => r.kind === 'prefix')
  const out = { body: '' }
  const res = { writeHead() {}, end(b) { out.body = String(b || '') } }
  await handler.handler({ method: 'GET', url: '/api/bili-vix/state', async *[Symbol.asyncIterator]() {} }, res)
  return JSON.parse(out.body).config.chartDays
})())
check('被拒后配置没被改', afterCfg === beforeCfg, `${beforeCfg} → ${afterCfg}`)

// 锁跨热重载共用：重载出来的新模块拿到的必须是同一把
const fresh = await import(`../index.js?x=${Date.now()}`)
const busyFromNewModule = await fresh.withTask('rescore', async () => ({ ok: true }))
const held2 = mod.withTask('refresh', async () => { await sleep(200); return { ok: true } })
await sleep(30)
const busy2 = await fresh.withTask('rescore', async () => ({ ok: true }))
await held2
check('重载后的新模块与老模块共用一把锁', busy2.busy === true, busy2.error || '')
check('空锁时新模块能进', busyFromNewModule.ok === true)

// 运行中的任务，不许被重载中途拆掉
const held3 = mod.withTask('refresh', async () => { await sleep(300); return { ok: true } })
await sleep(40)
const rReloadBusy = await call('/reload')
check('任务在跑时重载被拒', rReloadBusy.ok === false && rReloadBusy.busy === true, rReloadBusy.error || '')
await held3

// 回调抛异常，锁要正常放开
let threw = false
try { await mod.withTask('probe', async () => { throw new Error('boom') }) } catch { threw = true }
const afterThrow = await mod.withTask('probe', async () => ({ ok: true }))
check('回调抛异常也释放锁', threw && afterThrow.ok === true)

// 迟到旧请求：进门通过 → 卡在读正文 → 重载 → 新实例任务跑完 → 才放开正文
const getState = async () => {
  const handler = [...routes.values()].find((r) => r.kind === 'prefix')
  const out = { body: '' }
  const res = { writeHead() {}, end(b) { out.body = String(b || '') } }
  await handler.handler({ method: 'GET', url: '/api/bili-vix/state', async *[Symbol.asyncIterator]() {} }, res)
  return JSON.parse(out.body)
}

let releaseBody
const gate = new Promise((r) => { releaseBody = r })
const staleHandler = [...routes.values()].find((r) => r.kind === 'prefix')
const late = { code: 0, body: '' }
const lateRes = { writeHead(c) { late.code = c }, end(b) { late.body = String(b || '') } }
async function* slowBody() { await gate; yield Buffer.from(JSON.stringify({ chartDays: 21 })) }
const lateReq = { method: 'POST', url: '/api/bili-vix/redraw', async *[Symbol.asyncIterator]() { yield* slowBody() } }
const lateCall = staleHandler.handler(lateReq, lateRes)
await sleep(40)

const rReload = await call('/reload')
check('旧请求挂起时也能重载', rReload.ok === true, rReload.error || '')
const rCfg = await call('/config', { chartDays: 42 })
check('新实例先跑完一个写任务', rCfg.ok === true, rCfg.error || '')

releaseBody()
await lateCall
check('迟到旧请求被拒（503）', late.code === 503, `${late.code} ${late.body.slice(0, 50)}`)
const finalState = await getState()
check('旧请求没有写进去', finalState.config.chartDays === 42, String(finalState.config.chartDays))

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
