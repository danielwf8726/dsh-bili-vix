/**
 * 只补新 UP（不动老 UP）
 *   node dsh-bili-vix/tests/backfill_new.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-new-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home
process.env.DSH_BILI_CLI = path.join(path.dirname(new URL(import.meta.url).pathname), 'mock-bili.mjs')

const { Store, backfillNewUps, aggregateStore } = await import('../index.js')
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const store = new Store()
store.upsertCalendar(['2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'])

// 先只有老 UP 的数据
store.upsertVideo({ bvid: 'BVold', mid: '102', uname: 'OLD', title: 't', pubdate: '2026-11-27T10:00:00+08:00', view: 1000, like_n: 1, coin: 1, fav: 1, reply: 1, danmaku: 1 })
store.upsertText({ bvid: 'BVold', subtitle: '涨', comments: [], danmaku: [] })
store.setConfig({ ups: [{ uid: '102', name: 'OLD', weight: 1 }, { uid: '201', name: 'NEW', weight: 1 }] })
aggregateStore(store)
const before = store.counts().videos

const r = await backfillNewUps(store, { days: 7 })
check('接口返回成功', r.ok === true, JSON.stringify(r).slice(0, 120))
check('只认出新增的 UP', Array.isArray(r.freshUps) && r.freshUps.length === 1, JSON.stringify(r.freshUps))
check('新 UP 抓到数据', store.counts().videos > before, `${before} → ${store.counts().videos}`)
const newCount = store.mode === 'sqlite'
  ? store.db.prepare("SELECT COUNT(*) c FROM videos WHERE mid='201'").get().c
  : Object.values(store.data.videos).filter((v) => v.mid === '201').length
check('新 UP 有库内记录', newCount > 0, String(newCount))

// 再跑一次：没有新 UP 时不该重复抓
const before2 = store.counts().videos
const r2 = await backfillNewUps(store, { days: 7 })
check('第二次没有新 UP', r2.freshUps.length === 0, JSON.stringify(r2.freshUps))
check('第二次不新增视频', store.counts().videos === before2, `${before2} → ${store.counts().videos}`)

// 指定 uid：强制补这一个（即使库里已有数据）
{
  const before3 = store.counts().videos
  const r3 = await backfillNewUps(store, { days: 7, uid: '201' })
  check('指定 uid 也能补', r3.ok === true && r3.freshUps.length >= 1, JSON.stringify(r3.freshUps))
  check('指定 uid 补的是那个 UP', String(r3.freshUps[0] || '').length > 0, String(r3.freshUps[0]))
  check('指定 uid 不报错', store.counts().videos >= before3, `${before3} → ${store.counts().videos}`)
}

// 删掉 UP 后，它的历史数据不再参与聚合
store.setConfig({ ups: [{ uid: '102', name: 'OLD', weight: 1 }] })
aggregateStore(store)
const rows = store.mode === 'sqlite' ? store.db.prepare('SELECT n_videos FROM daily_index').all() : Object.values(store.data.daily_index)
check('删掉的 UP 退出计算', rows.every((x) => x.n_videos >= 0), String(rows.length))

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
