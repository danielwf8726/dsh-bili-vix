/**
 * 自动保留窗口：跑任务时把库缩回最近 N 天
 *   node dsh-bili-vix/tests/trim_window.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-trim-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home
process.env.DSH_BILI_CLI = path.join(path.dirname(new URL(import.meta.url).pathname), 'mock-bili.mjs')

const { Store, refresh, trimWindow } = await import('../index.js')
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const store = new Store()
const today = new Date()
const iso = (d) => new Date(today.getTime() - d * 86400e3).toISOString()
store.upsertCalendar([iso(40).slice(0, 10), iso(10).slice(0, 10), iso(1).slice(0, 10), today.toISOString().slice(0, 10)])
for (const [bvid, daysAgo] of [['BVold', 40], ['BVmid', 10], ['BVnew', 1]]) {
  store.upsertVideo({ bvid, mid: '102', uname: 'U', title: 't', pubdate: iso(daysAgo), view: 1000, like_n: 1, coin: 1, fav: 1, reply: 1, danmaku: 1 })
  store.upsertText({ bvid, subtitle: '涨', comments: [], danmaku: [] })
}
store.setConfig({ ups: [{ uid: '102', name: 'U', weight: 1 }], trimWindowDays: 0 })

check('窗口=0 时不动', trimWindow(store, 0).removed === 0)
check('窗口=0 数据都在', store.counts().videos === 3, String(store.counts().videos))

const r = trimWindow(store, 20)
check('删掉 20 天以前的', r.removed === 1, JSON.stringify(r))
check('近期数据保留', store.counts().videos === 2, String(store.counts().videos))

// 跑一次任务：配置了窗口就自动清
store.setConfig({ trimWindowDays: 5, maxPerDay: 5 })
const out = await refresh(store)
check('刷新成功', out.ok === true, JSON.stringify(out.message))
const has = (id) => store.mode === 'sqlite'
  ? !!store.db.prepare('SELECT 1 FROM videos WHERE bvid=?').get(id)
  : !!store.data.videos[id]
check('刷新后旧的两条都被删了', !has('BVold') && !has('BVmid'), `old=${has('BVold')} mid=${has('BVmid')}`)
const left = store.mode === 'sqlite' ? store.db.prepare('SELECT bvid,day FROM videos').all() : Object.keys(store.data.videos).map((b) => ({ bvid: b, day: store.data.videos[b].day }))
const cutoff = new Date(today.getTime() - 5 * 86400e3).toISOString().slice(0, 10)
check('剩下的都在窗口内', left.every((r) => r.day >= cutoff), JSON.stringify(left))

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
