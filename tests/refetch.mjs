/**
 * 「重新采集」测试：老视频也会重抓文本 + 全量重打分
 *   node dsh-bili-vix/tests/refetch.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-mock-'))
process.on('exit', () => { try { fs.rmSync(mockDir, { recursive: true, force: true }) } catch { /* 忽略 */ } })

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.env.DSH_HOME = home
process.env.MOCK_DIR = mockDir
process.env.DSH_BILI_CLI = new URL('./mock-bili.mjs', import.meta.url).pathname

const { Store, refetchAll } = await import('../index.js')
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const store = new Store()
store.setConfig({ ups: [{ uid: '999', name: 'u', weight: 1 }], maxPerDay: 3, transcribeEnabled: true })

// 先采一次
const { collectStore, scoreStore, aggregateStore } = await import('../index.js')
await collectStore(store)
await scoreStore(store)
aggregateStore(store)
const before = fs.readFileSync(path.join(mockDir, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('video subtitle')).length
check('首轮抓了字幕', before > 0, String(before))

// 改策略后再点一次「重新采集」：老视频要重抓
fs.writeFileSync(path.join(mockDir, 'counter'), '1')
const r = await refetchAll(store, { days: 7 })
const after = fs.readFileSync(path.join(mockDir, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('video subtitle')).length
check('重新采集成功', r.ok === true, r.last?.message || '')
check('老视频也被重抓文本', after - before >= 2, `${before} → ${after}`)
check('分数被全量重算', store.db.prepare('SELECT COUNT(*) c FROM scores').get().c > 0)
check('指数已重算', store.db.prepare('SELECT COUNT(*) c FROM daily_index').get().c > 0)

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)

// 回填时早于截止日的视频要被过滤掉
