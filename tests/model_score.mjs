/**
 * 模型可配置测试：provider 下拉 + 用模型打分（不起真模型，用假 llm 服务）
 *
 *   node dsh-bili-vix/tests/model_score.mjs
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

const calls = []
const fakeLlm = {
  listProviders: () => [
    { id: 'mock-a', displayName: 'Mock A' },
    { id: 'mock-b', displayName: 'Mock B' },
  ],
  listModels: async (pid) => (pid === 'mock-a'
    ? [{ id: 'mock-fast' }]
    : [{ id: 'mock-slow' }]),
  stream(opts) {
    calls.push(opts)
    const text = '好的：{"polarity": 42}'
    return (async function* () {
      for (const piece of text.match(/.{1,8}/gs) || []) yield { type: 'text-delta', text: piece }
    })()
  },
}

const plugin = (await import('../index.js')).default
const routes = []
const ctx = {
  effect: (fn) => fn(),
  get: (name) => (name === 'llm' ? fakeLlm : null),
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
const jget = async (p, opts) => (await fetch(base + p, opts)).json()
const post = (p, body) => jget(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })

const fails = []
const check = (n, c, e = '') => {
  console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : ''))
  if (!c) fails.push(n)
}

const cat = await jget('/api/bili-vix/models')
check('模型目录可取', cat.ok === true && cat.providers.length === 2, `${cat.providers?.length}`)
check('目录含 mock-a', cat.providers.some((p) => p.id === 'mock-a'))
check('目录含模型', cat.providers[0].models[0].id === 'mock-fast', cat.providers[0].models[0].id)

// 默认关闭 → 词典法
let r = await post('/api/bili-vix/refresh')
check('默认不用模型', r.ok === true && (calls.length === 0), `calls=${calls.length}`)

// 打开模型 + 指定 provider/model
await post('/api/bili-vix/config', {
  ups: [{ uid: '999', name: 'mockUP', weight: 1 }],
  useModel: true,
  modelProvider: 'mock-a',
  modelId: 'mock-fast',
  autoPurgeDemo: false,
})
// 清空分数，强制重打
const { DatabaseSync } = await import('node:sqlite')
const db = new DatabaseSync(path.join(home, 'bili-vix', 'vix.db'))
db.exec('DELETE FROM scores')

r = await post('/api/bili-vix/refresh')
check('刷新成功', r.ok === true, r.last?.message || '')
check('确实调了模型', calls.length > 0, `calls=${calls.length}`)
check('全部走模型（没有预算截断）', calls.length > 5, `calls=${calls.length}`)
check('调用带了 provider/model',
  calls[0].provider === 'mock-a' && calls[0].model === 'mock-fast',
  `${calls[0]?.provider}/${calls[0]?.model}`)

const rows = db.prepare('SELECT subtitle_pol, model FROM scores').all()
const llmRows = rows.filter((x) => String(x.model).startsWith('llm:mock-a/'))
check('模型分写进库', llmRows.length > 0 && llmRows.every((x) => x.subtitle_pol === 42), `${llmRows.length} 条`)
check('每一条都被模型打过（无词典残留）', llmRows.length === rows.length, `${rows.length - llmRows.length} 条残留`)
check('stats 记录模型命中', (r.last?.modelHits ?? 0) === llmRows.length, `${r.last?.modelHits} vs ${llmRows.length}`)

// 关掉模型 → 回到词典法
await post('/api/bili-vix/config', { useModel: false, autoPurgeDemo: false })
db.exec('DELETE FROM scores')
const before = calls.length
r = await post('/api/bili-vix/refresh')
check('关掉后不再调模型', calls.length === before, `${calls.length - before}`)
const rows2 = db.prepare('SELECT model FROM scores').all()
check('回退到词典法', rows2.every((x) => x.model === 'lexicon-v1'), rows2[0]?.model)

server.close()
console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
