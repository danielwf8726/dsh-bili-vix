/**
 * 老库迁移测试：v0.1 的 SQLite（videos 没有 day 列）也要能升级，不许降级成 JSON
 *
 *   node dsh-bili-vix/tests/migration.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })

process.env.DSH_HOME = home
const dir = path.join(home, 'bili-vix')
fs.mkdirSync(dir, { recursive: true })
const dbFile = path.join(dir, 'vix.db')

// 造一个 v0.1 的老库：videos 没有 day 列，daily_index 没有 coverage
const old = new DatabaseSync(dbFile)
old.exec(`
CREATE TABLE videos (
  bvid TEXT PRIMARY KEY, mid TEXT, uname TEXT, title TEXT, pubdate TEXT,
  view INTEGER, like_n INTEGER, coin INTEGER, fav INTEGER, reply INTEGER, danmaku INTEGER
);
CREATE TABLE texts (bvid TEXT PRIMARY KEY, subtitle TEXT, comments TEXT, danmaku TEXT);
CREATE TABLE scores (bvid TEXT PRIMARY KEY, subtitle_pol REAL, comment_pol REAL, danmaku_pol REAL, title_pol REAL, arousal REAL, model TEXT);
CREATE TABLE daily_index (day TEXT PRIMARY KEY, value REAL, intensity REAL, direction REAL, n_videos INTEGER, n_ups INTEGER, band TEXT, computed_at TEXT);
CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT);
INSERT INTO videos(bvid,mid,uname,title,pubdate,view,like_n,coin,fav,reply,danmaku)
VALUES('BVold', '1', 'u', '老视频', '2026-11-20T12:00:00.000Z', 1000, 50, 5, 3, 10, 20);
`)
old.close()

const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const { Store } = await import('../index.js')
const store = new Store()
check('没有降级成 JSON', store.mode === 'sqlite', store.mode)

const row = store.db.prepare('SELECT bvid, day, pubdate FROM videos').all()
check('老视频还在', row.length === 1, String(row.length))
check('day 列被回填', row[0]?.day === '2026-11-20', row[0]?.day)

const cols = store.db.prepare("PRAGMA table_info(daily_index)").all().map((c) => c.name)
check('daily_index 补了 coverage/carrying', cols.includes('coverage') && cols.includes('carrying'), cols.join(','))

// 模拟「SQLite 曾经降级成 JSON」留下的 store.json，启动应导回 SQLite
const backup = {
  videos: { BVjson: { bvid: 'BVjson', mid: '9', uname: '示例UP', title: '旧JSON视频', pubdate: '2026-11-21T10:00:00.000Z', view: 500, like_n: 10, coin: 1, fav: 1, reply: 2, danmaku: 3 } },
  texts: { BVjson: { bvid: 'BVjson', subtitle: '突破新高', comments: ['冲'], danmaku: [] } },
  scores: { BVjson: { bvid: 'BVjson', subtitle_pol: 50, comment_pol: 40, danmaku_pol: 0, title_pol: 30, arousal: 60, model: 'lexicon-v1' } },
  daily_index: { '2026-11-21': { day: '2026-11-21', value: 61, intensity: 60, direction: 35, n_videos: 1, n_ups: 1, band: '贪婪' } },
  prices: {},
  config: { ups: [{ uid: '111', name: '示例UP', weight: 1 }], gain: 2, bands: { extreme_fear: 18, fear: 42, greed: 58, extreme_greed: 82 } },
}
fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify(backup))
const store3 = new Store()
check('store.json 被导回 SQLite', store3.mode === 'sqlite' && store3.db.prepare("SELECT COUNT(*) c FROM videos WHERE bvid='BVjson'").get().c === 1)
check('旧 JSON 备份被改名',
  !fs.existsSync(path.join(dir, 'store.json'))
  && (fs.existsSync(path.join(dir, 'store.json.imported')) || fs.existsSync(path.join(dir, 'store.json.imported.done'))))
check('指数也导回', store3.db.prepare("SELECT COUNT(*) c FROM daily_index WHERE day='2026-11-21'").get().c === 1)
check('配置也恢复（UP 列表没丢）', (store3.getConfig().ups || []).length === 1, JSON.stringify(store3.getConfig().ups))
check('灵敏度恢复', store3.getConfig().gain === 2, String(store3.getConfig().gain))

// 只剩 .imported 备份时（之前导过一次），也要能再导回
const backup2 = JSON.parse(JSON.stringify(backup))
backup2.videos = { BValt: { bvid: 'BValt', mid: '22', uname: '另一个', title: '备份2', pubdate: '2026-11-22T10:00:00.000Z', view: 10, like_n: 1, coin: 0, fav: 0, reply: 0, danmaku: 0 } }
backup2.texts = {}
backup2.scores = { BValt: { bvid: 'BValt', subtitle_pol: 10, comment_pol: 10, danmaku_pol: 0, title_pol: 10, arousal: 50, model: 'lexicon-v1' } }
backup2.daily_index = {}
backup2.config = {}
fs.writeFileSync(path.join(dir, 'store.json.imported'), JSON.stringify(backup2))
const store3b = new Store()
check('只剩 .imported 也能导回', store3b.db.prepare("SELECT COUNT(*) c FROM videos WHERE bvid='BValt'").get().c === 1)

// 再开一次不应报错（幂等）
const store2 = new Store()
check('重复打开幂等（不会重复导入）', store2.mode === 'sqlite' && store2.db.prepare('SELECT COUNT(*) c FROM videos').get().c === 3,
  String(store2.db.prepare('SELECT COUNT(*) c FROM videos').get().c))

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
