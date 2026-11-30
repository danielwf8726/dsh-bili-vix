/**
 * 采集窗口＝保留窗口：跑任务时把库缩回最近 N 个交易日
 *   node dsh-bili-vix/tests/trim_window.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-trim-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home
process.env.DSH_BILI_CLI = path.join(path.dirname(new URL(import.meta.url).pathname), 'mock-bili.mjs')

const { Store, refresh, trimWindow, tradingWindowStart } = await import('../index.js')
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

// 工作日日历（40 个交易日）
const cal = []
const cur = new Date()
while (cal.length < 40) {
  const wd = cur.getUTCDay()
  if (wd !== 0 && wd !== 6) cal.push(cur.toISOString().slice(0, 10))
  cur.setUTCDate(cur.getUTCDate() - 1)
}
cal.reverse()

const store = new Store()
store.upsertCalendar(cal)
const far = cal[0]
const mid = cal[cal.length - 10]
const near = cal[cal.length - 1]
for (const [bvid, day] of [['BVold', far], ['BVmid', mid], ['BVnew', near]]) {
  store.upsertVideo({ bvid, mid: '102', uname: 'U', title: 't', pubdate: `${day}T10:00:00+08:00`, view: 1000, like_n: 1, coin: 1, fav: 1, reply: 1, danmaku: 1 })
  store.upsertText({ bvid, subtitle: '涨', comments: [], danmaku: [] })
}
store.setConfig({ ups: [{ uid: '102', name: 'U', weight: 1 }], backfillDays: 0, maxPerDay: 5 })

check('窗口=0 时不动', trimWindow(store, 0).removed === 0)
check('窗口=0 数据都在', store.counts().videos === 3, String(store.counts().videos))

const r = trimWindow(store, 20)
check('按交易日窗口删旧', r.removed === 1, JSON.stringify(r))
check('窗口内保留', store.counts().videos === 2, String(store.counts().videos))

// 跑一次任务：采集窗口=5 个交易日 → 自动清到窗口内
store.setConfig({ backfillDays: 5 })
const out = await refresh(store)
check('刷新成功', out.ok === true, String(out.message))
const has = (id) => store.mode === 'sqlite' ? !!store.db.prepare('SELECT 1 FROM videos WHERE bvid=?').get(id) : !!store.data.videos[id]
check('窗口外的被清掉', !has('BVold') && !has('BVmid'), `old=${has('BVold')} mid=${has('BVmid')}`)
const left = store.mode === 'sqlite' ? store.db.prepare('SELECT day FROM videos').all() : Object.values(store.data.videos).map((v) => ({ day: v.day }))
const start = tradingWindowStart(store, 5)
check('剩下的都在窗口内', left.every((x) => x.day >= start), `${start} / ${JSON.stringify(left.map((x) => x.day))}`)

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
