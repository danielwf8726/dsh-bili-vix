/**
 * 面板脚本加载自检：用最小 DOM 桩执行 panel.js，抓 ReferenceError / 未定义变量
 *
 *   node dsh-bili-vix/tests/panel_load.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

function makeEl(tag = 'div') {
  const node = {
    tagName: tag,
    children: [],
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    attrs: {},
    _text: '',
    _html: '',
    set textContent(v) { this._text = String(v) },
    get textContent() { return this._text },
    set innerHTML(v) { this._html = String(v); this.children = [] },
    get innerHTML() { return this._html },
    set value(v) { this._value = String(v) },
    get value() { return this._value ?? '' },
    appendChild(c) { this.children.push(c); return c },
    append(...cs) { this.children.push(...cs) },
    removeChild() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute(k, v) { this.attrs[k] = v },
    getAttribute(k) { return this.attrs[k] },
    querySelector() { return null },
    querySelectorAll() { return [] },
    focus() {},
    closest() { return null },
  }
  return node
}

const document = {
  head: makeEl('head'),
  body: makeEl('body'),
  createElement: (t) => makeEl(t),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
}

const storage = new Map()
const sandbox = {
  document,
  location: { search: '' },
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
  },
  fetch: async () => ({ json: async () => ({ ok: true, providers: [], series: [], config: { bands: { extreme_fear: 20, fear: 40, greed: 60, extreme_greed: 80 } } }) }),
  setInterval: () => 0,
  clearInterval() {},
  setTimeout: () => 0,
  console,
}
sandbox.window = sandbox
sandbox.globalThis = sandbox

const code = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'panel.js'), 'utf8')
let err = null
try {
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { filename: 'panel.js', timeout: 3000 })
} catch (e) {
  err = e
}
check('panel.js 能完整执行（无未定义变量/语法错）', err === null, err ? `${err.name}: ${err.message}` : '')
check('挂载了面板根节点', document.body.children.some((c) => c && c.id === 'bili-vix-panel'))

// 勾选框（用模型 / 走势校准 / 语音转写）都得在设置里渲染出来
{
  const all2 = []
  const walk2 = (n) => { all2.push(n); (n.children || []).forEach(walk2) }
  document.body.children.forEach(walk2)
  const boxes = all2.filter((n) => n.tagName === 'input' && n.type === 'checkbox')
  check('设置里有 3 个勾选框', boxes.length >= 3, String(boxes.length))
}

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
