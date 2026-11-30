/**
 * 面板按钮点了有没有发请求（用 DOM 桩模拟点击）
 *   node dsh-bili-vix/tests/panel_actions.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

function makeEl(tag = 'div') {
  const listeners = {}
  const node = {
    tagName: tag, children: [], style: {}, dataset: {}, attrs: {}, listeners,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    set textContent(v) { this._text = String(v) },
    get textContent() { return this._text ?? '' },
    set innerHTML(v) { this._html = String(v); this.children = [] },
    get innerHTML() { return this._html ?? '' },
    set value(v) { this._value = String(v) },
    get value() { return this._value ?? '' },
    set disabled(v) { this._disabled = !!v },
    get disabled() { return !!this._disabled },
    appendChild(c) { this.children.push(c); return c },
    append(...cs) { this.children.push(...cs) },
    removeChild(c) { this.children = this.children.filter((x) => x !== c) },
    remove() {}, focus() {}, closest() { return null },
    addEventListener(t, fn) { (listeners[t] ||= []).push(fn) },
    removeEventListener() {},
    setAttribute(k, v) { this.attrs[k] = v }, getAttribute(k) { return this.attrs[k] },
    querySelector() { return null }, querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: 0, top: 0, width: 486, height: 168 } },
    offsetWidth: 320, offsetHeight: 200,
  }
  return node
}
const document = {
  head: makeEl('head'), body: makeEl('body'),
  createElement: (t) => makeEl(t),
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  addEventListener() {},
}
const calls = []
const sandbox = {
  document, location: { search: '' },
  localStorage: { getItem: () => null, setItem() {} },
  fetch: async (url, opts) => {
    calls.push([url, opts?.method || 'GET'])
    return { json: async () => ({ ok: true, providers: [], series: [], config: { bands: { extreme_fear: 20, fear: 40, greed: 60, extreme_greed: 80 }, ups: [], refreshTimes: ['09:30'] }, state: {} }) }
  },
  setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
  navigator: { clipboard: { writeText: async () => {} } },
  console,
}
sandbox.window = sandbox; sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'panel.js'), 'utf8'), sandbox, { filename: 'panel.js', timeout: 3000 })

const all = []
const walk = (n) => { all.push(n); (n.children || []).forEach(walk) }
document.body.children.forEach(walk)
const byText = (t) => all.filter((n) => (n.tagName === 'button' || n.tagName === 'BUTTON') && n.textContent.trim() === t)

for (const [label, path] of [['重打分', '/rescore'], ['重绘', '/redraw'], ['重新采集', '/refetch'], ['补新UP', '/backfill-new'], ['保存', '/config']]) {
  const btns = byText(label)
  check(`找到「${label}」按钮`, btns.length === 1, String(btns.length))
  if (!btns.length) continue
  const before = calls.length
  const clickFn = (btns[0].listeners.click || [])[0]
  check(`「${label}」挂了 click`, !!clickFn)
  if (!clickFn) continue
  const p = clickFn({ stopPropagation() {}, target: btns[0] })
  await new Promise((r) => setTimeout(r, 5))
  // 长任务会先弹确认框：找到弹窗里的「开始」按钮点掉
  all.length = 0
  document.body.children.forEach(walk)
  const masksL = all.filter((n) => String(n.className || '').includes('bvx-mask'))
  const mask = masksL[masksL.length - 1]
  if (mask) {
    const btns2 = []
    const walk2 = (n) => { if (n.tagName === 'button') btns2.push(n); (n.children || []).forEach(walk2) }
    walk2(mask)
    const ok = btns2[btns2.length - 1]
    ;(ok.listeners.click || []).forEach((f) => f({ stopPropagation() {} }))
  }
  await (p && p.catch ? p.catch(() => {}) : Promise.resolve())
  await new Promise((r) => setTimeout(r, 20))
  const hit = calls.slice(before).some(([u]) => String(u).endsWith(path))
  check(`点「${label}」会请求 ${path}`, hit, JSON.stringify(calls.slice(before)))
}

// 刷新是长任务：先弹确认框，没点确认不许发 /refresh
all.length = 0
document.body.children.forEach(walk)
const refreshBtn = all.find((n) => n.tagName === 'button' && n.textContent.trim() === '⟳')
check('找到头部刷新按钮', !!refreshBtn)
if (refreshBtn) {
  const before = calls.length
  const p = (refreshBtn.listeners.click || [])[0]({ stopPropagation() {}, target: refreshBtn })
  await new Promise((r) => setTimeout(r, 5))
  all.length = 0
  document.body.children.forEach(walk)
  const masks = all.filter((n) => String(n.className || '').includes('bvx-mask'))
  const mask = masks[masks.length - 1]   // 桩的 remove() 是空实现，旧弹窗节点还在树上，取最后一个
  check('刷新前弹确认框', !!mask)
  check('未确认时没发 /refresh', !calls.slice(before).some(([u]) => String(u).endsWith('/refresh')))
  if (mask) {
    const btns2 = []
    const walk2 = (n) => { if (n.tagName === 'button') btns2.push(n); (n.children || []).forEach(walk2) }
    walk2(mask)
    const cancel = btns2.find((b) => String(b.textContent).trim() === '取消') || btns2[0]
    ;(cancel.listeners.click || []).forEach((f) => f({ stopPropagation() {} }))
  }
  await (p && p.catch ? p.catch(() => {}) : Promise.resolve())
  await new Promise((r) => setTimeout(r, 20))
  check('点取消不发 /refresh', !calls.slice(before).some(([u]) => String(u).endsWith('/refresh')))
}

// 点「开始」应当真的发出 /refresh
if (refreshBtn) {
  const before = calls.length
  const p2 = (refreshBtn.listeners.click || [])[0]({ stopPropagation() {}, target: refreshBtn })
  await new Promise((r) => setTimeout(r, 5))
  all.length = 0
  document.body.children.forEach(walk)
  const ms = all.filter((n) => String(n.className || '').includes('bvx-mask'))
  const m2 = ms[ms.length - 1]
  if (m2) {
    const bs = []
    const w2 = (n) => { if (n.tagName === 'button') bs.push(n); (n.children || []).forEach(w2) }
    w2(m2)
    const ok2 = bs.find((b) => String(b.textContent).trim() === '开始')
    ;(ok2.listeners.click || []).forEach((f) => f({ stopPropagation() {} }))
  }
  await (p2 && p2.catch ? p2.catch(() => {}) : Promise.resolve())
  await new Promise((r) => setTimeout(r, 20))
  check('确认后才发 /refresh', calls.slice(before).some(([u]) => String(u).endsWith('/refresh')),
    JSON.stringify(calls.slice(before)))
}

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
