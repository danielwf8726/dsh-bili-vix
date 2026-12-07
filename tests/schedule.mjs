/**
 * 定时语义测试：30 秒轮询跳过整分钟也要补跑；同一档当天只跑一次
 *   node dsh-bili-vix/tests/schedule.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })

process.env.DSH_HOME = home
const { dueSlot, Store } = await import('../index.js')

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }
const at = (hh, mm) => new Date(`2026-11-27T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+08:00`)

const cfg = { refreshTimes: ['09:30', '21:30'] }
check('未到点不跑', dueSlot(cfg, at(9, 29)) === '', dueSlot(cfg, at(9, 29)))
check('刚过点就认定该跑', dueSlot(cfg, at(9, 30)) === '09:30')
check('整分钟被跳过也能补（9:31 仍返回 9:30）', dueSlot(cfg, at(9, 31)) === '09:30')
check('跳到很久之后仍补最近一档', dueSlot(cfg, at(15, 0)) === '09:30')
check('第二档到点', dueSlot(cfg, at(21, 45)) === '21:30')

// 同一天同一档不重复：模拟 tick 的判断
const store = new Store()
store.setConfig({ refreshTimes: ['09:30'], refreshEnabled: true })
const decide = (now) => {
  const c = store.getConfig()
  const day = new Date(now.getTime() + 8 * 3600e3).toISOString().slice(0, 10)
  const due = dueSlot(c, now)
  if (!due) return 'skip'
  const last = c.lastRefresh || {}
  if (last.day === day && last.slot === due) return 'skip'
  store.setConfig({ lastRefresh: { day, slot: due } })
  return 'run'
}
check('首次到点要跑', decide(at(9, 31)) === 'run')
check('同档第二次跳过', decide(at(9, 40)) === 'skip')
check('次日同一档重新跑', decide(new Date('2026-11-28T09:31:00+08:00')) === 'run')

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
