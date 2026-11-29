/**
 * 用沪深300当日走势校准情绪方向
 *   node dsh-bili-vix/tests/market_ctx.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-ctx-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home
const { Store, scoreStore, aggregateStore, applyMarketCtx } = await import('../index.js')

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

// 直接测纯函数
check('方向明确（+40）不被动', applyMarketCtx(40, 90, { changePct: -2, closePos: 0.1 }) === 40)
check('方向明确（-40）不被动', applyMarketCtx(-40, 90, { changePct: 2, closePos: 0.9 }) === -40)
const up = applyMarketCtx(0, 90, { changePct: 1.8, closePos: 0.95 })
const down = applyMarketCtx(0, 90, { changePct: -1.8, closePos: 0.05 })
check('涨日+高热度 → 偏贪婪', up > 20, String(up))
check('跌日+高热度 → 偏恐慌', down < -20, String(down))
const downLoose = applyMarketCtx(0, 90, { changePct: -1.8, closePos: 0.9 })
check('跌但收在高位 → 恐慌打折扣', downLoose > down, `${downLoose} vs ${down}`)
check('没有行情就不动', applyMarketCtx(0, 90, null) === 0)
check('只有收盘没开高低也能用', Math.abs(applyMarketCtx(0, 90, { changePct: 1.5, closePos: null })) > 10)

// 走一遍入库
const store = new Store()
store.upsertPrice('2026-11-26', 4000, { open: 3990, high: 4010, low: 3980 })
store.upsertPrice('2026-11-27', 4100, { open: 4150, high: 4160, low: 4090 })  // 高开低走但仍收涨
store.upsertCalendar(['2026-11-27'])
store.upsertVideo({
  bvid: 'BVctx1', mid: '1', uname: 'UP1', title: '今天有点意思', pubdate: '2026-11-27T15:00:00+08:00',
  view: 200000, like_n: 9000, coin: 900, fav: 700, reply: 2000, danmaku: 3000,
})
store.upsertText({ bvid: 'BVctx1', subtitle: '嗯', comments: ['嗯'], danmaku: [] })
store.setConfig({ ups: [{ uid: '1', name: 'UP1', weight: 1 }], marketContext: true, maxPerDay: 5 })

const ctx = store.marketCtx('2026-11-27')
check('算出涨跌幅', Math.abs(ctx.changePct - 2.5) < 0.01, String(ctx.changePct))
check('算出收盘位置', Math.abs(ctx.closePos - (4100 - 4090) / 70) < 0.01, String(ctx.closePos))

await scoreStore(store)
const row = store.mode === 'sqlite'
  ? store.db.prepare('SELECT subtitle_pol FROM scores WHERE bvid = ?').get('BVctx1')
  : store.data.scores.BVctx1
check('中性文本被行情带出方向', Math.abs(row.subtitle_pol) > 5, String(row.subtitle_pol))
check('涨日带成偏多', row.subtitle_pol > 0, String(row.subtitle_pol))

// 关掉开关 → 回到纯文本
store.setConfig({ marketContext: false })
if (store.mode === 'sqlite') store.db.exec('DELETE FROM scores')
else store.data.scores = {}
await scoreStore(store)
const off = store.mode === 'sqlite'
  ? store.db.prepare('SELECT subtitle_pol FROM scores WHERE bvid = ?').get('BVctx1')
  : store.data.scores.BVctx1
check('关掉开关就不校准', off.subtitle_pol === 0, String(off.subtitle_pol))

aggregateStore(store)
// tanh 软压缩：极端输入也不会硬撞 0/100
{
  const { Store: S3, aggregateStore: agg3 } = await import('../index.js')
  const s3 = new S3()
  // 前面的用例已经往同一个库里塞过数据，先清干净再测极端值
  s3.db.exec('DELETE FROM videos; DELETE FROM scores; DELETE FROM texts; DELETE FROM daily_index;')
  s3.setConfig({ ups: [{ uid: '1', name: 'U', weight: 1 }], maxPerDay: 5, marketContext: false, gain: 5 })
  s3.upsertCalendar(['2026-11-27'])
  s3.upsertVideo({ bvid: 'BVext', mid: '1', uname: 'U', title: '跌 崩 割肉', pubdate: '2026-11-27T10:00:00+08:00', view: 9999999, like_n: 1, coin: 1, fav: 1, reply: 1, danmaku: 1 })
  s3.upsertText({ bvid: 'BVext', subtitle: '跌停 崩盘 割肉 清仓 套牢 破位 跳水 腰斩 踩雷 完蛋', comments: ['跌 崩 割肉'], danmaku: ['崩盘'] })
  const { scoreStore: score3 } = await import('../index.js')
  await score3(s3)
  agg3(s3)
  const v = s3.mode === 'sqlite' ? s3.db.prepare("SELECT value FROM daily_index WHERE day='2026-11-27'").get().value : s3.data.daily_index['2026-11-27'].value
  check('极端看空也留在 0 以上（不硬撞 0）', v > 0 && v < 50, String(v))
}

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)

// 范围检查：四路情绪都顶格时，s 和 D 都不越界
{
  const { Store: S2, scoreStore: score2, aggregateStore: agg2 } = await import('../index.js')
  const s2 = new S2()
  s2.setConfig({ ups: [{ uid: '1', name: 'U', weight: 1 }], maxPerDay: 5, marketContext: false })
  s2.upsertCalendar(['2026-11-27'])
  s2.upsertVideo({ bvid: 'BVmax', mid: '1', uname: 'U', title: '涨停 涨 牛 冲', pubdate: '2026-11-27T10:00:00+08:00', view: 9999999, like_n: 1, coin: 1, fav: 1, reply: 1, danmaku: 1 })
  s2.upsertText({ bvid: 'BVmax', subtitle: '涨停 涨 牛 冲 突破 新高 满仓 抄底 上车 加仓', comments: ['涨停 涨 牛 冲'], danmaku: ['涨停 涨'] })
  await score2(s2)
  agg2(s2)
  const row = s2.mode === 'sqlite' ? s2.db.prepare("SELECT value FROM daily_index WHERE day='2026-11-27'").get() : s2.data.daily_index['2026-11-27']
  const sc = s2.mode === 'sqlite' ? s2.db.prepare("SELECT subtitle_pol FROM scores WHERE bvid='BVmax'").get() : s2.data.scores.BVmax
  check('顶格情绪 s 不超 ±100', Math.abs(sc.subtitle_pol) <= 100, String(sc.subtitle_pol))
  check('顶格指数不超 0~100', row.value >= 0 && row.value <= 100, String(row.value))
}
