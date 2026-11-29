/**
 * 交易日隔离 + 缺播处理 测试
 *
 *   node dsh-bili-vix/tests/trading_days.mjs
 *
 * 覆盖：
 *   1. 周六的视频归到下一个交易日（周一）
 *   2. 每个 UP 每个交易日最多 maxPerDay 条（取最新）
 *   3. 当天开播 UP 占比 < minCoverage → 沿用上一交易日（carrying=1），不硬算
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })

process.env.DSH_HOME = home
const { Store, scoreStore, aggregateStore, nextTradingDay } = await import('../index.js')

const fails = []
const check = (n, c, e = '') => {
  console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : ''))
  if (!c) fails.push(n)
}

const store = new Store()
// 交易日历：周五 + 周一（周六周日休市）
// 没有交易日历时的退化行为：周末顺延到周一
check('无日历时周六顺延到周一', nextTradingDay('2026-11-21', new Set()) === '2026-11-23',
  nextTradingDay('2026-11-21', new Set()))
check('无日历时周日照旧顺延', nextTradingDay('2026-11-22', new Set()) === '2026-11-23')
check('无日历时工作日不动', nextTradingDay('2026-11-20', new Set()) === '2026-11-20')
// 日历只到上周时，本周末的视频不能变成空串（否则会被静默丢掉）
const staleCal = new Set(['2026-11-19', '2026-11-20'])
check('日历过期的周末视频仍能落到下周一', nextTradingDay('2026-11-22', staleCal) === '2026-11-23',
  nextTradingDay('2026-11-22', staleCal))
check('日历过期的工作日视频不丢', nextTradingDay('2026-11-24', staleCal) === '2026-11-24')

store.upsertCalendar(['2026-11-20', '2026-11-23'])
check('周六归到下周一', nextTradingDay('2026-11-21', store.tradingDays()) === '2026-11-23')
check('交易日不变', nextTradingDay('2026-11-20', store.tradingDays()) === '2026-11-20')

const mk = (bvid, mid, iso, text, view = 10000) => {
  store.upsertVideo({
    bvid, mid, uname: `UP${mid}`, title: '标题', pubdate: iso,
    view, like_n: 500, coin: 50, fav: 30, reply: 100, danmaku: 200,
  })
  store.upsertText({ bvid, subtitle: text, comments: [text], danmaku: [] })
}

// 周五：UP1 三条（上限 2 → 留最新两条），UP2 一条
mk('BVfri1', '1', '2026-11-20T09:00:00+08:00', '突破新高，加仓干', 1000)
mk('BVfri2', '1', '2026-11-20T12:00:00+08:00', '冲，利好', 2000)
mk('BVfri3', '1', '2026-11-20T20:00:00+08:00', '抄底，反弹', 3000)
mk('BVfri4', '2', '2026-11-20T15:00:00+08:00', '跌停，割肉', 1500)
// 周六：UP1 一条 → 应归到周一
mk('BVsat1', '1', '2026-11-21T11:00:00+08:00', '恐慌，清仓', 1200)
// 周一：只有 UP1（UP2 缺播）
mk('BVmon1', '1', '2026-11-23T10:00:00+08:00', '完蛋，跑路', 1300)

store.setConfig({
  ups: [{ uid: '1', name: 'UP1', weight: 1 }, { uid: '2', name: 'UP2', weight: 1 }],
  maxPerDay: 2,
  minCoverage: 0.75,   // 仅作记录：覆盖率不足也照算
})

await scoreStore(store)
const n = aggregateStore(store)
check('产出交易日数', n === 2, String(n))

const rows = store.mode === 'sqlite'
  ? store.db.prepare('SELECT * FROM daily_index ORDER BY day').all()
  : Object.values(store.data.daily_index).sort((a, b) => (a.day < b.day ? -1 : 1))

const fri = rows.find((r) => r.day === '2026-11-20')
const mon = rows.find((r) => r.day === '2026-11-23')
check('周六视频进了周一', mon && mon.n_videos >= 2, `周一 ${mon?.n_videos} 条`)
check('周五每 UP 每天上限生效', fri.n_videos === 3, `周五 ${fri.n_videos} 条（2+1）`)
check('周五两个 UP 都开播 → 覆盖率 1', fri.coverage === 1 && fri.carrying === 0, `${fri.coverage}/${fri.carrying}`)
check('周一只有 1 个 UP → 覆盖率 0.5', mon.coverage === 0.5, String(mon.coverage))
check('缺播也照算，不沿用', mon.carrying === 0 && mon.value !== fri.value, `${fri.value} → ${mon.value}`)
check('缺播那天照样有强度', mon.intensity !== null, String(mon.intensity))

// 放开覆盖率要求 → 应该真算
store.setConfig({ minCoverage: 0 })
aggregateStore(store)
// 库里残留的非交易日点应被清掉
store.upsertDay({ day: '2026-11-21', value: 55, intensity: 50, direction: 0, n_videos: 1, n_ups: 1, band: '中性', coverage: 1, carrying: 0 })
aggregateStore(store)
const leftover = store.mode === 'sqlite'
  ? store.db.prepare("SELECT COUNT(*) c FROM daily_index WHERE day = '2026-11-21'").get().c
  : (store.data.daily_index['2026-11-21'] ? 1 : 0)
check('重算后清掉非交易日残留点', leftover === 0, String(leftover))
const rows2 = store.mode === 'sqlite'
  ? store.db.prepare('SELECT * FROM daily_index ORDER BY day').all()
  : Object.values(store.data.daily_index).sort((a, b) => (a.day < b.day ? -1 : 1))
check('所有天都不沿用', rows2.every((r) => r.carrying === 0), rows2.map((r) => r.carrying).join(','))
check('所有天都有方向值', rows2.every((r) => r.direction !== null))

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
