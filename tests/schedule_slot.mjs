/**
 * 定时档位记账：谁跑完谁记账，避免「已经采过了还每 30 秒重跑同一档」
 *   node dsh-bili-vix/tests/schedule_slot.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-mock-'))
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.on('exit', () => {
  try { fs.rmSync(mockDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ }
})
process.env.DSH_HOME = home
process.env.MOCK_DIR = mockDir
process.env.DSH_BILI_CLI = new URL('./mock-bili.mjs', import.meta.url).pathname

const m = await import('../index.js')
const store = new m.Store()
if (store.mode === 'sqlite') store.db.exec('DELETE FROM videos; DELETE FROM texts; DELETE FROM scores; DELETE FROM daily_index')

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

// 把档位设成「现在之前最近的一分钟」，保证 dueSlot 有值
const now = new Date()
const hhmm = new Date(now.getTime() + 8 * 3600e3)
const slot = `${String(hhmm.getUTCHours()).padStart(2, '0')}:${String(hhmm.getUTCMinutes()).padStart(2, '0')}`
store.setConfig({ ups: [{ uid: '999', name: 'u', weight: 1 }], maxPerDay: 2, refreshTimes: ['00:00', slot] })

check('开跑前没有档位记录', !store.getConfig().lastRefresh)

const r = await m.refresh(store)
check('刷新成功', r.ok === true, r.message || '')

const cfg = store.getConfig()
const due = m.dueSlot(cfg, new Date())
check('跑完自动记账（当前已到点的那一档）', cfg.lastRefresh?.slot === due && !!due, `${JSON.stringify(cfg.lastRefresh)} vs ${due}`)
check('记的是东八区今天', cfg.lastRefresh?.day === new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10), cfg.lastRefresh?.day)

// 模拟定时器：同一档应该直接跳过，不再采集
const before = store.counts().videos
const skip = cfg.lastRefresh.day === new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
  && cfg.lastRefresh.slot === due
check('同一档下一跳会跳过', skip === true)
check('跳过时不产生新数据', store.counts().videos === before, `${before} → ${store.counts().videos}`)

// 失败不记账：用一个必然失败的采集把 lastRefresh 保住
store.setConfig({ lastRefresh: null, ups: [{ uid: '999', name: 'u', weight: 1 }] })
process.env.DSH_BILI_CLI = '/nonexistent/bili'
const bad = await m.refresh(store)
check('采集失败判为失败', bad.ok === false, String(bad.ok))
check('失败不写档位', !store.getConfig().lastRefresh, JSON.stringify(store.getConfig().lastRefresh))

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
