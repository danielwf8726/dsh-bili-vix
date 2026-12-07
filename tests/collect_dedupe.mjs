/**
 * 采集去重 / 每日上限 测试（改动点 5）
 *
 *   node dsh-bili-vix/tests/collect_dedupe.mjs
 *
 * 场景：同一 UP 同一天
 *   第 1 轮 mock：b01(10:00) b02(12:00) b03(20:00)，上限 3 → 3 条全进
 *   第 2 轮 mock：b02 b03 b04(19:00) b05(21:00)，上限 3
 *      → b02/b03 已在库：**不再分析**、保留
 *      → b05 新：插入并分析
 *      → b04 超出上限：丢弃
 * 断言：库里 3 条且为 b02/b03/b05；第 2 轮只多出 1 次字幕请求。
 */
import fs from 'node:fs'
import { mockDay } from './_dates.mjs'
import os from 'node:os'
import path from 'node:path'

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-mock-'))
process.on('exit', () => { try { fs.rmSync(mockDir, { recursive: true, force: true }) } catch { /* 忽略 */ } })

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.env.DSH_HOME = home
process.env.MOCK_DIR = mockDir
process.env.DSH_BILI_CLI = new URL('./mock-bili.mjs', import.meta.url).pathname

const { Store, refresh } = await import('../index.js')

const fails = []
const check = (name, cond, extra = '') => {
  console.log((cond ? '  ok   ' : '  FAIL ') + name + (extra ? '  ' + extra : ''))
  if (!cond) fails.push(name)
}

const callsFile = path.join(mockDir, 'calls.log')
const countSubtitleCalls = () =>
  fs.existsSync(callsFile)
    ? fs.readFileSync(callsFile, 'utf8').split('\n').filter((l) => l.startsWith('video subtitle')).length
    : 0

const store = new Store()
store.setConfig({ ups: [{ uid: '999', name: 'mockUP', weight: 1 }], maxPerDay: 3 })

const day = mockDay()
const ids = (s) => s.allVideosWithScore
  .call(s) // 仅占位，避免误用
const dayRows = () => (store.mode === 'sqlite'
  ? store.db.prepare('SELECT bvid FROM videos WHERE day=? ORDER BY bvid').all(day).map((r) => r.bvid)
  : Object.values(store.data.videos).filter((v) => v.day === day).map((v) => v.bvid).sort())

const r1 = await refresh(store)
check('第 1 轮刷新成功', r1.ok === true, r1.message || '')
check('第 1 轮进 3 条', dayRows().join(',') === 'BVmock0001,BVmock0002,BVmock0003', dayRows().join(','))
const subs1 = countSubtitleCalls()
check('第 1 轮取了 3 次字幕', subs1 === 3, String(subs1))

const r2 = await refresh(store)
check('第 2 轮刷新成功', r2.ok === true, r2.message || '')
check('第 2 轮：只留当天最新 3 条',
  dayRows().join(',') === 'BVmock0003,BVmock0004,BVmock0005', dayRows().join(','))
const subs2 = countSubtitleCalls()
check('第 2 轮只为 2 条新视频取字幕（旧的不再分析）', subs2 - subs1 === 2, `${subs2 - subs1}`)
check('被挤掉的旧 b02 已删除', !dayRows().includes('BVmock0002'))

const scores = store.mode === 'sqlite'
  ? store.db.prepare('SELECT COUNT(*) c FROM scores').get().c
  : Object.keys(store.data.scores).length
check('保留的也都有分数（不会因为重抓丢分）', scores === 3, String(scores))

const days = store.mode === 'sqlite'
  ? store.db.prepare('SELECT COUNT(*) c FROM daily_index').get().c
  : Object.keys(store.data.daily_index).length
check('指数按天产出', days >= 1, String(days))

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
