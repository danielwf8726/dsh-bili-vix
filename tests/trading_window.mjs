/**
 * 采集/保留窗口按「交易日」数，不是自然日
 *   node dsh-bili-vix/tests/trading_window.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-win-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home
const { Store, tradingWindowStart, trimWindow } = await import('../index.js')

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

// 造一个「只有交易日」的日历：连续 40 个工作日
const days = []
const d = new Date()
while (days.length < 40) {
  const wd = d.getUTCDay()
  if (wd !== 0 && wd !== 6) days.push(d.toISOString().slice(0, 10))
  d.setUTCDate(d.getUTCDate() - 1)
}
days.reverse()
const store = new Store()
store.upsertCalendar(days)

const start10 = tradingWindowStart(store, 10)
check('窗口起点是第 N 个交易日', start10 === days[days.length - 10], `${start10} vs ${days[days.length - 10]}`)
check('10 个交易日比 10 个自然日更早', start10 <= new Date(Date.now() - 9 * 86400e3).toISOString().slice(0, 10))

// 保留窗口：删掉窗口起点之前的数据
for (const [bvid, day] of [['BVfar', days[0]], ['BVedge', days[days.length - 10]], ['BVlast', days[days.length - 1]]]) {
  store.upsertVideo({ bvid, mid: '1', uname: 'U', title: 't', pubdate: `${day}T10:00:00+08:00`, view: 1000, like_n: 1, coin: 1, fav: 1, reply: 1, danmaku: 1 })
  store.upsertText({ bvid, subtitle: '涨', comments: [], danmaku: [] })
}
store.setConfig({ ups: [{ uid: '1', name: 'U', weight: 1 }], maxPerDay: 5 })
const r = trimWindow(store, 10)
check('只删窗口外的', r.removed === 1, JSON.stringify(r))
const left = store.db.prepare('SELECT bvid FROM videos').all().map((x) => x.bvid).sort()
check('窗口内数据保留', left.includes('BVedge') && left.includes('BVlast'), JSON.stringify(left))

// 日历不足时退回自然日，不返回空
const small = new Store()
small.upsertCalendar([days[days.length - 1]])
const fb = tradingWindowStart(small, 30)
check('日历不够也能给个起点', typeof fb === 'string' && fb.length === 10 && fb > '1970-01-01', fb)

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
