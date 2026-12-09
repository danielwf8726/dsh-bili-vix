/**
 * dsh-bili-vix · 宿主半端
 * ----------------------------------------------------------------------------
 * 把 B 站财经 UP 的每日视频合成为一个 0–100 的情绪恐贪指数。
 *
 * 能力：
 *   1. 本地 SQLite（node:sqlite，失败自动降级 JSON）
 *   2. 采集：调 `bili` CLI（投稿 / 字幕 / 评论），凭证统一交给 CLI 管
 *   3. 打分：词典法（5 路极性 + 强度分位）
 *   4. 合成：强度 × 方向，view^α 与发稿时间加权
 *   5. 区间：可按沪深300 回溯 N 天自动标定最优阈值
 *   6. 一键装 CLI + 面板扫码登录（独立可用）
 *   7. HTTP + 注入面板（左下角可折叠小窗）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'

const execFileP = promisify(execFile)

const PLUGIN_NAME = 'dsh-bili-vix'
const ROUTE_BASE = '/api/bili-vix'
const PANEL_JS = '/dsh-bili-vix/panel.js'
const VERSION = '0.7.38'

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const STATE_DIR = path.join(DSH_HOME, 'bili-vix')
const DB_PATH = path.join(STATE_DIR, 'vix.db')

const DEFAULT_CONFIG = {
  enabled: true,
  ups: [],
  bands: { extreme_fear: 20, fear: 40, greed: 60, extreme_greed: 80 },
  bandsAuto: false,
  refreshEnabled: true,
  refreshTimes: ['09:30', '21:30'],
  maxPerDay: 2,          // 每个 UP 每个交易日最多留几条
  minCoverage: 0.5,      // 只作展示：当天开播 UP 占比
  backfillDays: 90,      // 新用户初始化时默认回溯天数
  keepRawDays: 7,        // 原始字幕/评论保留天数，打过分就清掉（分数保留）
  autoCleanup: true,     // 每次跑完自动清理
  autoPurgeDemo: true,   // 有真实 UP 时自动清掉演示数据
  demoSuppressed: false, // 清过演示数据后不再自动灌回
  chartDays: 60,         // 曲线展示天数
  calibrateDays: 180,    // 自动调区间回溯天数
  alpha: 0.5,
  decay: 1.2,
  gain: 1.5,             // 灵敏度：指数 = 50 + 50·tanh(D·gain/50)（越大波动越明显，且不会越界）
  smoothDays: 1,         // 平滑：>1 时对日值做 EMA（1 = 不平滑）
  transcribeEnabled: true,     // 没字幕时用 bili video transcribe 本地/云端转写
  transcribeMaxMinutes: 20,    // 超过这个时长就不转，防止浪费算力
  model: 'lexicon-v1',
  // 运行时打分模型：空 = 用内置词典法（零 token）
  marketContext: true,   // 用沪深300当日走势校准情绪方向
  useModel: false,
  modelProvider: '',
  modelId: '',
  modelMaxTokens: 400,
  modelTimeoutMs: 25000,
}

// ─────────────────────────────────────────────────────────────── 基础设施

const LOGS = []          // 面板「日志」窗口用的环形缓冲
function logLine(level, msg) {
  LOGS.push({ t: new Date().toISOString(), level, msg: String(msg) })
  if (LOGS.length > 400) LOGS.splice(0, LOGS.length - 400)
}
function log(...args) {
  const msg = args.map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a) } catch { return String(a) } })())).join(' ')
  logLine('info', msg)
  try { console.log('[bili-vix]', msg) } catch { /* 忽略 */ }
}
function logErr(...args) {
  const msg = args.map((a) => (a?.message ?? String(a))).join(' ')
  logLine('error', msg)
  try { console.error('[bili-vix]', msg) } catch { /* 忽略 */ }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function readJsonSafely(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

/**
 * 业务日一律按东八区算。
 * 之前的写法是 `new Date(x).toISOString().slice(0,10)`，那是 UTC 日期：
 * 中国时间 00:00–08:00 发布的视频会被算到前一天，跨零点的定时档也会串天。
 */
const CN_OFFSET = 8 * 3600e3
function cnDayOf(input) {
  const d = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(d.getTime())) return ''
  return new Date(d.getTime() + CN_OFFSET).toISOString().slice(0, 10)
}
function cnToday() {
  return cnDayOf(Date.now())
}
/** 东八区的 HH:MM（定时档位按中国时间算，跟宿主机时区无关） */
function cnHhmm(date) {
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) return ''
  const t = new Date(d.getTime() + CN_OFFSET)
  return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`
}

/**
 * 全库唯一的写任务锁。
 * 采集 / 打分 / 合成 / 清理 / 重打分 任意两个交错跑，都会把「视频已入库但文本没到」
 * 的中间态拿去打分，所以这些入口全部走这把锁，同一时刻只允许一个。
 */
// 锁挂在 globalThis 上：热重载会换一份模块，模块级变量就是两把锁了，那样挡不住跨实例并发
const TASK_KEY = Symbol.for('dsh-bili-vix.task-lock')
const TASK = globalThis[TASK_KEY] || (globalThis[TASK_KEY] = { name: '', since: 0, owner: '' })
export function taskRunning() {
  return TASK.name
}
const TASK_LABELS = {
  refresh: '刷新', backfill: '回溯', 'backfill-new': '补新 UP', refetch: '重新采集',
  rescore: '重打分', cleanup: '清理', prune: '清理旧数据', redraw: '重绘', calibrate: '标定',
  'refill-text': '补字幕', purge: '清演示数据', reload: '热重载', config: '保存配置',
}
export function busyPayload() {
  const label = TASK_LABELS[TASK.name] || TASK.name
  return { ...LAST, ok: false, busy: true, running: TASK.name, error: `${label}正在跑，等它完了再来` }
}
export function deadPayload() {
  return { ...LAST, ok: false, dead: true, error: '插件已重载，刷新一下面板再试' }
}
/** HTTP 状态：失活 503 > 忙 409 > 正常 200 */
export function codeOf(r) {
  if (r?.dead) return 503
  if (r?.busy) return 409
  return r?.ok === false ? 500 : 200
}

/**
 * 全局唯一写锁。opts.alive 是「这个实例还活着吗」，在准入和占锁后各查一次：
 * 请求读完正文可能已经过去很久（热重载就发生在这个空档里），只查进门那次是不够的。
 * 检查与占锁之间不允许有任何 await，否则又会出现两个持有者。
 */
export async function withTask(name, fn, opts = {}) {
  const alive = typeof opts.alive === 'function' ? opts.alive : null
  if (alive && !alive()) return deadPayload()
  if (TASK.name) return busyPayload()
  const token = `${name}#${Date.now().toString(36)}#${Math.random().toString(36).slice(2, 8)}`
  TASK.name = name
  TASK.since = Date.now()
  TASK.owner = token
  try {
    // 占锁之后再确认一次（同步检查，中间没有 await）
    if (alive && !alive()) return deadPayload()
    return await fn()
  } finally {
    // 只有持有者能放开：别的实例/迟到的收摊都不许清别人手里的锁
    if (TASK.owner === token) {
      TASK.name = ''
      TASK.since = 0
      TASK.owner = ''
    }
  }
}

/**
 * 打分输入的指纹：标题 + 字幕 + 评论 + 弹幕。
 * 用来判断「这份分数是按什么文本算出来的」——输入没变就不再送模型，
 * 输入变了（比如字幕后来补到）就重算。老库没有指纹，视为「冻结」，不动。
 */
const SIG_VERSION = 'v2:'          // 指纹算法改了就换版本号：不认识的指纹一律当「没有」，避免误判成内容变了
function textSig(title, t) {
  const raw = [
    String(title || ''),
    String(t?.subtitle || ''),
    asList(t?.comments).join('\u0002'),
    asList(t?.danmaku).join('\u0002'),
  ].join('\u0001')
  // FNV-1a：整段内容都进哈希，别截断（截断会让「后半句从利好改成利空」也算没变）
  let h = 0x811c9dc5
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${SIG_VERSION}${raw.length}:${(h >>> 0).toString(36)}`
}

/** 非评论基线分开保存三路指纹，既能认纯评论删除，也能区分标题变化与清理丢失字幕/弹幕。 */
function nonCommentSig(title, t) {
  return [
    textSig(title, {}),
    textSig('', { subtitle: t?.subtitle }),
    textSig('', { danmaku: t?.danmaku }),
  ].join('|')
}

/** 评论/弹幕在 SQLite 里是 JSON 字符串、JSON 模式里是数组，读的时候统一 */
function asList(raw) {
  if (Array.isArray(raw)) return raw.filter(Boolean)
  return safeParse(raw)
}

let LLM = null          // ctx.llm（可选服务，取不到就只用词典法）
let LLM_ERR = ''

const requireLocal = createRequire(import.meta.url)
let DatabaseSync = null
try {
  ({ DatabaseSync } = requireLocal('node:sqlite'))
} catch (err) {
  log('node:sqlite 不可用，降级为 JSON 存储：' + (err?.message ?? err))
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS videos (
  bvid TEXT PRIMARY KEY, mid TEXT, uname TEXT, title TEXT, pubdate TEXT, day TEXT,
  view INTEGER, like_n INTEGER, coin INTEGER, fav INTEGER, reply INTEGER, danmaku INTEGER
);
CREATE TABLE IF NOT EXISTS texts (
  bvid TEXT PRIMARY KEY, subtitle TEXT, comments TEXT, danmaku TEXT,
  sub_state TEXT, cm_state TEXT, fetched_at TEXT, cm_empty INTEGER
);
CREATE TABLE IF NOT EXISTS text_meta (
  bvid TEXT PRIMARY KEY, cm_empty INTEGER, cm_zero_at TEXT,
  score_sig TEXT, score_noncm_sig TEXT, seen_sig TEXT, seen_noncm_sig TEXT
);
CREATE TABLE IF NOT EXISTS scores (
  bvid TEXT PRIMARY KEY, subtitle_pol REAL, comment_pol REAL, danmaku_pol REAL,
  title_pol REAL, arousal REAL, model TEXT, text_sig TEXT
);
CREATE TABLE IF NOT EXISTS daily_index (
  day TEXT PRIMARY KEY, value REAL, intensity REAL, direction REAL,
  n_videos INTEGER, n_ups INTEGER, band TEXT, computed_at TEXT
);
CREATE TABLE IF NOT EXISTS prices (day TEXT PRIMARY KEY, close REAL);
CREATE TABLE IF NOT EXISTS calendar (day TEXT PRIMARY KEY, trading INTEGER);
CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);
`

const INDEXES = `
CREATE INDEX IF NOT EXISTS idx_videos_day ON videos(mid, day);
`

export class Store {
  constructor() {
    ensureDir(STATE_DIR)
    this.jsonPath = path.join(STATE_DIR, 'store.json')
    this.mode = 'json'
    this.data = readJsonSafely(this.jsonPath, {
      videos: {}, texts: {}, scores: {}, daily_index: {}, prices: {}, config: {}, meta: {},
    })
    if (!this.data.meta) this.data.meta = {}
    // 旧 JSON 的计数只搬家，不把恢复文本当成新的采集观察；独立元数据优先。
    for (const [bvid, t] of Object.entries(this.data.texts || {})) {
      if (this.data.meta[bvid]?.cm_empty == null && (t.cmEmpty != null || t.cm_empty != null)) {
        this.data.meta[bvid] = { ...(this.data.meta[bvid] || {}), cm_empty: Number(t.cmEmpty ?? t.cm_empty) || 0 }
      }
    }
    // 可以用 BILI_VIX_STORAGE=json 强制走 JSON 降级路径（测试 / 排查用）
    const forceJson = process.env.BILI_VIX_STORAGE === 'json'
    if (DatabaseSync && !forceJson) {
      try {
        this.db = new DatabaseSync(DB_PATH)
        this.db.exec('PRAGMA journal_mode = WAL;')
        this.db.exec(SCHEMA)
        // 老库迁移：缺列就补，别让 SQLite 整库降级成 JSON
        for (const ddl of [
          'ALTER TABLE videos ADD COLUMN day TEXT',
          'ALTER TABLE daily_index ADD COLUMN coverage REAL',
          'ALTER TABLE daily_index ADD COLUMN carrying INTEGER',
          'ALTER TABLE prices ADD COLUMN open REAL',
          'ALTER TABLE prices ADD COLUMN high REAL',
          'ALTER TABLE prices ADD COLUMN low REAL',
          'ALTER TABLE texts ADD COLUMN sub_state TEXT',
          'ALTER TABLE texts ADD COLUMN cm_state TEXT',
          'ALTER TABLE texts ADD COLUMN fetched_at TEXT',
          'ALTER TABLE scores ADD COLUMN text_sig TEXT',
          'ALTER TABLE texts ADD COLUMN cm_empty INTEGER',
          'ALTER TABLE text_meta ADD COLUMN cm_zero_at TEXT',
          'ALTER TABLE text_meta ADD COLUMN score_sig TEXT',
          'ALTER TABLE text_meta ADD COLUMN score_noncm_sig TEXT',
          'ALTER TABLE text_meta ADD COLUMN seen_sig TEXT',
          'ALTER TABLE text_meta ADD COLUMN seen_noncm_sig TEXT',
        ]) { try { this.db.exec(ddl) } catch { /* 已有该列 */ } }
        // 老数据的 day 从 pubdate 回填（按东八区，不是 UTC）
        try {
          const fix = this.db.prepare("SELECT bvid, pubdate FROM videos WHERE day IS NULL OR day = ''").all()
          const upd = this.db.prepare('UPDATE videos SET day=? WHERE bvid=?')
          for (const r of fix) {
            const d = cnDayOf(r.pubdate)
            if (d) upd.run(d, r.bvid)
          }
        } catch (err) {
          logErr('迁移 day 列失败：' + (err?.message ?? err))
        }
        // 索引最后建：老库缺列时先补列，否则 CREATE INDEX 会整段失败
        try { this.db.exec(INDEXES) } catch (err) { logErr('建索引失败：' + (err?.message ?? err)) }
        this.mode = 'sqlite'
        // 一次性修正历史数据的时区偏移：早期版本用 UTC 截日期，东八区凌晨发布的视频落到了前一天
        try { this.migrateDayTz() } catch (err) { logErr('修正 day 时区失败：' + (err?.message ?? err)) }
        // 老库把「空评论确认次数」从 texts 搬到 text_meta（清理原文不能把这计数带走）
        try {
          if (!this.db.prepare("SELECT value FROM config WHERE key='cmEmptyMetaV1'").get()) {
            const rows = this.db.prepare('SELECT bvid, cm_empty FROM texts WHERE cm_empty > 0').all()
            const ins = this.db.prepare(`INSERT INTO text_meta(bvid,cm_empty) VALUES(?,?)
              ON CONFLICT(bvid) DO UPDATE SET cm_empty=COALESCE(text_meta.cm_empty,excluded.cm_empty)`)
            for (const r of rows) ins.run(r.bvid, r.cm_empty)
            this.db.prepare("INSERT INTO config(key,value) VALUES('cmEmptyMetaV1','true') ON CONFLICT(key) DO UPDATE SET value='true'").run()
            if (rows.length) log(`迁移空评论确认次数：${rows.length} 条`)
          }
        } catch (err) { logErr('迁移空评论计数失败：' + (err?.message ?? err)) }
      } catch (err) {
        log('SQLite 打开失败，降级 JSON：' + (err?.message ?? err))
      }
    }
    if (this.mode === 'sqlite') {
      // 兼容两种历史备份：降级时写的 store.json，以及之前导过一次留下的 .imported
      for (const file of [this.jsonPath, `${this.jsonPath}.imported`]) {
        if (!fs.existsSync(file)) continue
        try { this.importJsonBackup(file) } catch (err) { logErr(`导入 ${path.basename(file)} 失败：${err?.message ?? err}`) }
      }
    }
    log(`存储模式=${this.mode} dir=${STATE_DIR}`)
  }

  /**
   * 一次性修正历史 day：早期版本按 UTC 截日期，东八区 00:00–08:00 发布的视频落到前一天。
   * 用 pubdate 重算成东八区日期，再按交易日历顺延，只跑一次。
   */
  migrateDayTz() {
    if (this.mode !== 'sqlite') return 0
    if (this.db.prepare("SELECT value FROM config WHERE key='dayTzV2'").get()) return 0
    const cal = new Set(this.db.prepare('SELECT day FROM calendar WHERE trading=1').all().map((r) => r.day))
    const rows = this.db.prepare('SELECT bvid, pubdate, day FROM videos').all()
    const upd = this.db.prepare('UPDATE videos SET day=? WHERE bvid=?')
    let fixed = 0
    for (const r of rows) {
      const want = nextTradingDay(cnDayOf(r.pubdate), cal)
      if (want && want !== r.day) { upd.run(want, r.bvid); fixed += 1 }
    }
    this.db.prepare("INSERT INTO config(key,value) VALUES('dayTzV2','true') ON CONFLICT(key) DO UPDATE SET value='true'").run()
    if (fixed) log(`修正视频归属日（东八区）：${fixed} 条`)
    return fixed
  }

  getConfig() {
    let raw = {}
    if (this.mode === 'sqlite') {
      for (const r of this.db.prepare('SELECT key,value FROM config').all()) {
        try { raw[r.key] = JSON.parse(r.value) } catch { raw[r.key] = r.value }
      }
    } else {
      raw = this.data.config || {}
    }
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      bands: { ...DEFAULT_CONFIG.bands, ...(raw.bands || {}) },
      refreshTimes: Array.isArray(raw.refreshTimes) && raw.refreshTimes.length
        ? raw.refreshTimes : DEFAULT_CONFIG.refreshTimes,
    }
  }

  setConfig(patch) {
    const merged = { ...this.getConfig(), ...patch }
    if (patch?.bands) merged.bands = { ...DEFAULT_CONFIG.bands, ...patch.bands }
    if (this.mode === 'sqlite') {
      const stmt = this.db.prepare(
        'INSERT INTO config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
      )
      for (const [k, v] of Object.entries(merged)) stmt.run(k, JSON.stringify(v))
    } else {
      this.data.config = merged
      this.flush()
    }
    return merged
  }

  upsertVideo(v) {
    this.captureScoreInput(v.bvid)   // 标题先变时，必须在变更前核验旧评分输入。
    const day = v.day || cnDayOf(v.pubdate || '')
    if (this.mode === 'sqlite') {
      this.db.prepare(`
        INSERT INTO videos(bvid,mid,uname,title,pubdate,day,view,like_n,coin,fav,reply,danmaku)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(bvid) DO UPDATE SET
          title=excluded.title, pubdate=excluded.pubdate, day=excluded.day, view=excluded.view,
          like_n=excluded.like_n, coin=excluded.coin, fav=excluded.fav,
          reply=excluded.reply, danmaku=excluded.danmaku
      `).run(v.bvid, String(v.mid ?? ''), v.uname ?? '', v.title ?? '', v.pubdate ?? '', day,
        v.view | 0, v.like_n | 0, v.coin | 0, v.fav | 0, v.reply | 0, v.danmaku | 0)
      return
    }
    this.data.videos[v.bvid] = { ...(this.data.videos[v.bvid] || {}), ...v, day }
  }

  dayVideos(mid, day) {
    if (this.mode === 'sqlite') {
      return this.db.prepare('SELECT bvid FROM videos WHERE mid=? AND day=?').all(String(mid), day)
    }
    return Object.values(this.data.videos)
      .filter((v) => String(v.mid) === String(mid) && v.day === day)
      .map((v) => ({ bvid: v.bvid }))
  }

  deleteVideo(bvid) {
    if (this.mode === 'sqlite') {
      this.db.prepare('DELETE FROM videos WHERE bvid=?').run(bvid)
      this.db.prepare('DELETE FROM texts WHERE bvid=?').run(bvid)
      this.db.prepare('DELETE FROM scores WHERE bvid=?').run(bvid)
      this.db.prepare('DELETE FROM text_meta WHERE bvid=?').run(bvid)
      return
    }
    delete this.data.videos[bvid]
    delete this.data.texts[bvid]
    delete this.data.scores[bvid]
    if (this.data.meta) delete this.data.meta[bvid]
  }

  upsertText(t) {
    this.captureScoreInput(t.bvid)   // 包括第二次成功空清掉评论之前；不能拿变更后的全文冒认旧基线。
    const subState = t.subState || (String(t.subtitle ?? '').trim() ? 'ok' : 'none')
    const cmState = t.cmState || (asList(t.comments).length ? 'ok' : 'none')
    const norm = (old) => {
      const oldCm = asList(old.comments)
      const newCm = Array.isArray(t.comments) ? t.comments : []
      // 空值不覆盖已有内容；但「成功返回空」连续两次以上，就认定评论真的没了，允许归零
      let cmEmpty = this.cmEmptyOf(t.bvid)
      let comments = oldCm
      if (newCm.length && cmState !== 'fail') { comments = newCm; cmEmpty = 0 }
      else if (cmState === 'ok') {
        cmEmpty += 1
        if (cmEmpty >= 2) comments = []
      }
      const newDm = Array.isArray(t.danmaku) ? t.danmaku : []
      return {
        subtitle: String(t.subtitle ?? '').trim() ? t.subtitle : (old.subtitle ?? ''),
        comments,
        danmaku: newDm.length ? newDm : asList(old.danmaku),
        cmEmpty,
      }
    }
    if (this.mode === 'sqlite') {
      const old = this.db.prepare('SELECT * FROM texts WHERE bvid=?').get(t.bvid) || {}
      const n = norm(old)
      this.db.prepare(`
        INSERT INTO texts(bvid,subtitle,comments,danmaku,sub_state,cm_state,fetched_at)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(bvid) DO UPDATE SET
          subtitle=excluded.subtitle, comments=excluded.comments, danmaku=excluded.danmaku,
          sub_state=excluded.sub_state, cm_state=excluded.cm_state, fetched_at=excluded.fetched_at
      `).run(t.bvid, n.subtitle, JSON.stringify(n.comments), JSON.stringify(n.danmaku),
        subState, cmState, new Date().toISOString())
      this.setCmEmpty(t.bvid, n.cmEmpty)
      return
    }
    const old = this.data.texts[t.bvid] || {}
    const n = norm(old)
    this.data.texts[t.bvid] = {
      bvid: t.bvid,
      subtitle: n.subtitle,
      comments: n.comments,
      danmaku: n.danmaku,
      subState,
      cmState,
    }
    this.setCmEmpty(t.bvid, n.cmEmpty)
  }

  textMetaOf(bvid) {
    if (this.mode === 'sqlite') return this.db.prepare('SELECT * FROM text_meta WHERE bvid=?').get(bvid) || {}
    return this.data.meta?.[bvid] || {}
  }

  /** 只合并显式提供的字段，计数重置/恢复不能删掉评分基线或已消费快照。 */
  mergeTextMeta(bvid, patch) {
    const fields = ['cm_empty', 'cm_zero_at', 'score_sig', 'score_noncm_sig', 'seen_sig', 'seen_noncm_sig']
    const keys = fields.filter((k) => patch[k] !== undefined)
    if (!keys.length) return
    if (this.mode === 'sqlite') {
      this.db.prepare(`INSERT INTO text_meta(bvid,${keys.join(',')}) VALUES(?,${keys.map(() => '?').join(',')})
        ON CONFLICT(bvid) DO UPDATE SET ${keys.map((k) => `${k}=excluded.${k}`).join(',')}`)
        .run(bvid, ...keys.map((k) => patch[k]))
      return
    }
    this.data.meta = this.data.meta || {}
    this.data.meta[bvid] = { ...(this.data.meta[bvid] || {}), ...Object.fromEntries(keys.map((k) => [k, patch[k]])) }
  }

  /** score_* 是正常评分的实际输入；seen_* 是最后已处理观察，可由评论局部事件单独推进。 */
  recordScoreInput(bvid, title, t) {
    const sig = textSig(title, t)
    const noncm = nonCommentSig(title, t)
    this.mergeTextMeta(bvid, { score_sig: sig, score_noncm_sig: noncm, seen_sig: sig, seen_noncm_sig: noncm })
  }

  /** 旧记录只能在当前全文与 v2 评分指纹相等时懒补可靠基线，绝不反推已丢失字幕。 */
  captureScoreInput(bvid) {
    const score = this.mode === 'sqlite'
      ? this.db.prepare('SELECT text_sig,comment_pol FROM scores WHERE bvid=?').get(bvid) : this.data.scores[bvid]
    const sig = String(score?.text_sig || '')
    if (!sig.startsWith(SIG_VERSION)) return
    let meta = this.textMetaOf(bvid)
    const needsZeroObservation = !meta.seen_sig && !!meta.cm_zero_at && Number(score?.comment_pol) === 0
      && (!meta.score_sig || meta.score_sig === sig)
    if (meta.score_sig === sig && meta.score_noncm_sig && !needsZeroObservation) return
    const v = this.mode === 'sqlite'
      ? this.db.prepare('SELECT title FROM videos WHERE bvid=?').get(bvid) : this.data.videos[bvid]
    if (!v) return
    const t = this.textsOf(bvid) || {}
    const currentSig = textSig(v.title, t)
    // 0.7.31 的归零时间证明已消费过空评论。变更前保留空观察，不能冒认旧字幕评分输入。
    // 已持非空评论时，只有全文吻合旧 v2 评分才可还原该局部归零观察；其它真实变更照常补算。
    if (needsZeroObservation && (!asList(t.comments).length || currentSig === sig)) {
      const empty = { ...t, comments: [] }
      this.mergeTextMeta(bvid, { seen_sig: textSig(v.title, empty), seen_noncm_sig: nonCommentSig(v.title, empty) })
      meta = this.textMetaOf(bvid)
    }
    if (meta.score_sig === sig && meta.score_noncm_sig) return
    if (currentSig !== sig) return
    // 懒补只证明评分输入，不冒认某次局部观察已被消费。
    this.mergeTextMeta(bvid, {
      score_sig: sig, score_noncm_sig: nonCommentSig(v.title, t),
      ...(meta.score_sig && meta.score_sig !== sig ? { seen_sig: null, seen_noncm_sig: null } : {}),
    })
  }

  /** 「成功返回空评论」的连续次数：存在独立的 text_meta 里，清理原文不影响它 */
  cmEmptyOf(bvid) {
    return Number(this.textMetaOf(bvid).cm_empty) || 0
  }

  setCmEmpty(bvid, n) {
    this.mergeTextMeta(bvid, { cm_empty: Math.max(0, Number(n) || 0) })
  }

  textsOf(bvid) {
    if (this.mode === 'sqlite') return this.db.prepare('SELECT * FROM texts WHERE bvid=?').get(bvid) || null
    return this.data.texts[bvid] || null
  }

  upsertScore(s) {
    if (this.mode === 'sqlite') {
      this.db.prepare(`
        INSERT INTO scores(bvid,subtitle_pol,comment_pol,danmaku_pol,title_pol,arousal,model,text_sig)
        VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(bvid) DO UPDATE SET
          subtitle_pol=excluded.subtitle_pol, comment_pol=excluded.comment_pol,
          danmaku_pol=excluded.danmaku_pol, title_pol=excluded.title_pol,
          arousal=excluded.arousal, model=excluded.model, text_sig=excluded.text_sig
      `).run(s.bvid, s.subtitle_pol, s.comment_pol, s.danmaku_pol, s.title_pol, s.arousal,
        s.model ?? '', s.text_sig ?? '')
      return
    }
    this.data.scores[s.bvid] = s
  }

  /**
   * 只更新字幕（补字幕专用）：不碰评论/弹幕内容和 cm_empty 计数，
   * 否则「把旧评论原样回写」会被保存层当成又一次成功空采集。
   */
  setSubtitle(bvid, subtitle, state = 'ok') {
    this.captureScoreInput(bvid)
    const now = new Date().toISOString()
    if (this.mode === 'sqlite') {
      const old = this.db.prepare('SELECT subtitle FROM texts WHERE bvid=?').get(bvid)
      const text = state === 'ok' ? subtitle : (old?.subtitle ?? '')
      if (old) {
        this.db.prepare('UPDATE texts SET subtitle=?, sub_state=?, fetched_at=? WHERE bvid=?')
          .run(text, state, now, bvid)
      } else {
        this.db.prepare(`INSERT INTO texts(bvid,subtitle,comments,danmaku,sub_state,cm_state,fetched_at,cm_empty)
          VALUES(?,?,?,?,?,?,?,?)`).run(bvid, text, '[]', '[]', state, null, now, 0)
      }
      return
    }
    const t = this.data.texts[bvid] || { bvid, comments: [], danmaku: [], cmEmpty: 0 }
    this.data.texts[bvid] = { ...t, subtitle: state === 'ok' ? subtitle : (t.subtitle ?? ''), subState: state }
  }

  /**
   * 评论通道归零：只改 comment_pol 一列。
   * 字幕/弹幕/标题极性、互动强度、模型来源、输入指纹全部原样保留，也不重跑模型或词典。
   */
  zeroCommentPolarity(bvid) {
    if (this.mode === 'sqlite') {
      this.db.prepare('UPDATE scores SET comment_pol=0 WHERE bvid=?').run(bvid)
      return
    }
    if (this.data.scores[bvid]) this.data.scores[bvid].comment_pol = 0
  }

  /** 局部事件只推进已消费输入，不改 score_* 或原 score.text_sig；恢复评论与 seen_* 比较。 */
  markCmZeroed(bvid, title, t) {
    this.mergeTextMeta(bvid, {
      cm_zero_at: new Date().toISOString(),
      seen_sig: textSig(title, t),
      seen_noncm_sig: nonCommentSig(title, t),
    })
  }

  /** 只改强度（互动分位），不动极性：换标尺时把老记录拉齐，避免同一天里混两把尺 */
  updateArousal(bvid, arousal) {
    if (this.mode === 'sqlite') {
      this.db.prepare('UPDATE scores SET arousal=? WHERE bvid=?').run(arousal, bvid)
      return
    }
    if (this.data.scores[bvid]) this.data.scores[bvid].arousal = arousal
  }

  upsertDay(d) {
    if (this.mode === 'sqlite') {
      this.db.prepare(`
        INSERT INTO daily_index(day,value,intensity,direction,n_videos,n_ups,band,computed_at,coverage,carrying)
        VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(day) DO UPDATE SET
          value=excluded.value, intensity=excluded.intensity, direction=excluded.direction,
          n_videos=excluded.n_videos, n_ups=excluded.n_ups, band=excluded.band,
          computed_at=excluded.computed_at, coverage=excluded.coverage, carrying=excluded.carrying
      `).run(d.day, d.value, d.intensity, d.direction, d.n_videos, d.n_ups, d.band,
        new Date().toISOString(), d.coverage ?? null, d.carrying ?? 0)
      return
    }
    this.data.daily_index[d.day] = d
  }

  allVideosWithScore() {
    if (this.mode === 'sqlite') {
      return this.db.prepare(`
        SELECT v.*, s.subtitle_pol, s.comment_pol, s.danmaku_pol, s.title_pol, s.arousal, s.text_sig
        FROM videos v JOIN scores s ON s.bvid = v.bvid
      `).all()
    }
    return Object.values(this.data.videos)
      .filter((v) => this.data.scores[v.bvid])
      .map((v) => ({ ...v, ...this.data.scores[v.bvid] }))
  }

  pendingVideos() {
    if (this.mode === 'sqlite') {
      return this.db.prepare(
        'SELECT v.* FROM videos v LEFT JOIN scores s ON s.bvid=v.bvid WHERE s.bvid IS NULL'
      ).all()
    }
    return Object.values(this.data.videos).filter((v) => !this.data.scores[v.bvid])
  }

  series(days = 60) {
    let rows
    if (this.mode === 'sqlite') {
      rows = this.db.prepare(
        'SELECT day,value,intensity,direction,n_videos,n_ups,band,coverage,carrying FROM daily_index ORDER BY day DESC LIMIT ?'
      ).all(days)
    } else {
      rows = Object.values(this.data.daily_index).sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, days)
    }
    return rows.reverse()
  }

  upsertCalendar(days) {
    if (!days?.length) return
    if (this.mode === 'sqlite') {
      const stmt = this.db.prepare(
        'INSERT INTO calendar(day,trading) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET trading=1'
      )
      for (const d of days) stmt.run(d)
      return
    }
    this.data.calendar = this.data.calendar || {}
    for (const d of days) this.data.calendar[d] = 1
  }

  tradingDays() {
    if (this.mode === 'sqlite') {
      return new Set(this.db.prepare('SELECT day FROM calendar WHERE trading=1').all().map((r) => r.day))
    }
    return new Set(Object.keys(this.data.calendar || {}))
  }

  /** 只保留本次算出来的这些天：改日历/改口径后，残留的周六周点要清掉 */
  pruneIndexExcept(keep) {
    if (this.mode === 'sqlite') {
      const arr = [...keep]
      const q = arr.length ? arr.map(() => '?').join(',') : "''"
      this.db.prepare(`DELETE FROM daily_index WHERE day NOT IN (${q})`).run(...arr)
      return
    }
    for (const d of Object.keys(this.data.daily_index || {})) if (!keep.has(d)) delete this.data.daily_index[d]
  }

  upsertPrice(day, close, ohlc = null) {
    const op = Number(ohlc?.open)
    const hi = Number(ohlc?.high)
    const lo = Number(ohlc?.low)
    if (this.mode === 'sqlite') {
      this.db.prepare(`
        INSERT INTO prices(day,close,open,high,low) VALUES(?,?,?,?,?)
        ON CONFLICT(day) DO UPDATE SET close=excluded.close,
          open=COALESCE(excluded.open, prices.open),
          high=COALESCE(excluded.high, prices.high),
          low=COALESCE(excluded.low, prices.low)
      `).run(day, close, Number.isFinite(op) ? op : null,
        Number.isFinite(hi) ? hi : null, Number.isFinite(lo) ? lo : null)
      return
    }
    this.data.prices[day] = close
    this.data.pricesOhlc = this.data.pricesOhlc || {}
    if (Number.isFinite(op) || Number.isFinite(hi) || Number.isFinite(lo)) {
      this.data.pricesOhlc[day] = { open: op, high: hi, low: lo }
    }
  }

  /** 行情里缺开高低的行数（老库只存了收盘价，需要补一次） */
  needsOhlc(sinceDay = '1970-01-01') {
    if (this.mode === 'sqlite') {
      const r = this.db.prepare('SELECT COUNT(*) c FROM prices WHERE day>=? AND (high IS NULL OR low IS NULL)').get(sinceDay)
      return Number(r?.c) > 0
    }
    return Object.keys(this.data.prices || {}).some((d) => d >= sinceDay && !this.data.pricesOhlc?.[d])
  }

  /** 某交易日的行情语境：涨跌幅 + 收盘在当日区间的位置（0=最低，1=最高） */
  marketCtx(day) {
    if (!day) return null
    if (this.mode === 'sqlite') {
      const row = this.db.prepare('SELECT day,close,open,high,low FROM prices WHERE day=?').get(day)
      if (!row) return null
      const prev = this.db.prepare('SELECT close FROM prices WHERE day<? ORDER BY day DESC LIMIT 1').get(row.day)
      const hi = Number(row.high)
      const lo = Number(row.low)
      const close = Number(row.close)
      const changePct = prev && prev.close ? (close / Number(prev.close) - 1) * 100 : null
      const closePos = Number.isFinite(hi) && Number.isFinite(lo) && hi > lo ? (close - lo) / (hi - lo) : null
      return { day: row.day, changePct, closePos }
    }
    const days = Object.keys(this.data.prices || {}).sort()
    if (!days.includes(day)) return null
    const d = day
    const i = days.indexOf(d)
    const close = Number(this.data.prices[d])
    const prev = i > 0 ? Number(this.data.prices[days[i - 1]]) : null
    const o = this.data.pricesOhlc?.[d] || {}
    const hi = Number(o.high)
    const lo = Number(o.low)
    const closePos = Number.isFinite(hi) && Number.isFinite(lo) && hi > lo ? (close - lo) / (hi - lo) : null
    return { day: d, changePct: prev ? (close / prev - 1) * 100 : null, closePos }
  }

  prices(sinceDay) {
    if (this.mode === 'sqlite') {
      return this.db.prepare('SELECT day,close FROM prices WHERE day>=? ORDER BY day').all(sinceDay)
    }
    return Object.entries(this.data.prices)
      .filter(([d]) => d >= sinceDay).sort((a, b) => a[0].localeCompare(b[0]))
      .map(([day, close]) => ({ day, close }))
  }

  counts() {
    if (this.mode === 'sqlite') {
      const q = (t) => this.db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c
      return { videos: q('videos'), scores: q('scores'), days: q('daily_index') }
    }
    return {
      videos: Object.keys(this.data.videos).length,
      scores: Object.keys(this.data.scores).length,
      days: Object.keys(this.data.daily_index).length,
    }
  }

  /** 之前 SQLite 降级成 JSON 时留下的数据，一次性导回 SQLite */
  importJsonBackup(file = this.jsonPath) {
    const backup = readJsonSafely(file, null)
    if (!backup) return
    let nV = 0
    let nT = 0
    for (const v of Object.values(backup.videos || {})) {
      this.upsertVideo({ ...v, day: v.day || cnDayOf(v.pubdate || '') })
      nV += 1
    }
    // 恢复是快照导入，不走 upsertText 的采集观察逻辑（不能虚增空评论次数）。
    for (const t of Object.values(backup.texts || {})) {
      this.db.prepare(`INSERT INTO texts(bvid,subtitle,comments,danmaku,sub_state,cm_state,fetched_at,cm_empty)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(bvid) DO UPDATE SET
        subtitle=excluded.subtitle,comments=excluded.comments,danmaku=excluded.danmaku,
        sub_state=excluded.sub_state,cm_state=excluded.cm_state,fetched_at=excluded.fetched_at,cm_empty=excluded.cm_empty`)
        .run(t.bvid, t.subtitle ?? '', JSON.stringify(asList(t.comments)), JSON.stringify(asList(t.danmaku)),
          t.subState ?? t.sub_state ?? null, t.cmState ?? t.cm_state ?? null, t.fetched_at ?? null,
          Number(t.cmEmpty ?? t.cm_empty) || 0)
      const meta = backup.meta?.[t.bvid]
      if (meta?.cm_empty == null && this.textMetaOf(t.bvid).cm_empty == null) {
        this.setCmEmpty(t.bvid, t.cmEmpty ?? t.cm_empty ?? 0)
      }
      nT += 1
    }
    for (const sc of Object.values(backup.scores || {})) this.upsertScore(sc)
    for (const [bvid, meta] of Object.entries(backup.meta || {})) this.mergeTextMeta(bvid, meta)
    for (const d of Object.values(backup.daily_index || {})) this.upsertDay(d)
    for (const [day, close] of Object.entries(backup.prices || {})) this.upsertPrice(day, Number(close))
    // 配置也要带回来：降级期间用户改的 UP / 区间 / 时间点都存在 JSON 里
    if (backup.config && typeof backup.config === 'object') {
      const keep = Object.keys(backup.config).length
      this.setConfig(backup.config)
      log(`已恢复配置 ${keep} 项（含 UP 列表/区间/刷新时间）`)
    }
    if (file === this.jsonPath) fs.renameSync(file, `${this.jsonPath}.imported`)
    else fs.renameSync(file, `${file}.done`)
    log(`已把 ${path.basename(file)} 导回 SQLite：视频 ${nV}、原文 ${nT}`)
  }

  /** 按「每 UP 每天只留最新 X 条」收缩历史数据 */
  trimPerDay(maxPerDay) {
    const cap = Math.max(1, Number(maxPerDay) || 1)
    if (this.mode !== 'sqlite') {
      // JSON 降级模式也得照做，否则换个环境保留的数据量就变了
      const groups = new Map()
      for (const v of Object.values(this.data.videos)) {
        const k = `${v.mid}|${v.day}`
        if (!groups.has(k)) groups.set(k, [])
        groups.get(k).push(v)
      }
      let removed = 0
      for (const list of groups.values()) {
        list.sort((a, b) => String(b.pubdate).localeCompare(String(a.pubdate)))
        for (const v of list.slice(cap)) {
          delete this.data.videos[v.bvid]
          delete this.data.texts[v.bvid]
          delete this.data.scores[v.bvid]
          if (this.data.meta) delete this.data.meta[v.bvid]
          removed += 1
        }
      }
      if (removed) {
        const alive = new Set(Object.keys(this.data.videos))
        for (const d of Object.keys(this.data.daily_index || {})) {
          if (!Object.values(this.data.videos).some((v) => v.day === d)) delete this.data.daily_index[d]
        }
        for (const b of Object.keys(this.data.texts || {})) if (!alive.has(b)) delete this.data.texts[b]
        for (const b of Object.keys(this.data.scores || {})) if (!alive.has(b)) delete this.data.scores[b]
        this.flush()
      }
      return removed
    }
    const before = this.db.prepare('SELECT COUNT(*) c FROM videos').get().c
    this.db.prepare(`
      DELETE FROM videos WHERE rowid NOT IN (
        SELECT rowid FROM (
          SELECT rowid, ROW_NUMBER() OVER (PARTITION BY mid, day ORDER BY pubdate DESC) rn FROM videos
        ) WHERE rn <= ?
      )
    `).run(cap)
    this.db.prepare('DELETE FROM texts WHERE bvid NOT IN (SELECT bvid FROM videos)').run()
    this.db.prepare('DELETE FROM scores WHERE bvid NOT IN (SELECT bvid FROM videos)').run()
    this.db.prepare('DELETE FROM text_meta WHERE bvid NOT IN (SELECT bvid FROM videos)').run()
    this.db.prepare('DELETE FROM daily_index WHERE day NOT IN (SELECT DISTINCT day FROM videos)').run()
    const after = this.db.prepare('SELECT COUNT(*) c FROM videos').get().c
    try { this.db.exec('VACUUM') } catch { /* 忙时跳过 */ }
    return before - after
  }

  /** 删掉早于某天的旧数据（视频/原文/分数），指数随后重算 */
  pruneOlderThan(cutoffDay) {
    if (!cutoffDay) return 0
    let removed = 0
    if (this.mode === 'sqlite') {
      removed = this.db.prepare('SELECT COUNT(*) c FROM videos WHERE day < ?').get(cutoffDay).c
      this.db.prepare('DELETE FROM videos WHERE day < ?').run(cutoffDay)
      this.db.prepare('DELETE FROM texts WHERE bvid NOT IN (SELECT bvid FROM videos)').run()
      this.db.prepare('DELETE FROM scores WHERE bvid NOT IN (SELECT bvid FROM videos)').run()
      this.db.prepare('DELETE FROM text_meta WHERE bvid NOT IN (SELECT bvid FROM videos)').run()
      // 指数表也一起收口，不然曲线里还留着没有视频的那些天
      this.db.prepare('DELETE FROM daily_index WHERE day < ?').run(cutoffDay)
      try { this.db.exec('VACUUM') } catch { /* 忙时跳过 */ }
    } else {
      for (const [bvid, v] of Object.entries(this.data.videos)) {
        if (String(v.day) < cutoffDay) {
          delete this.data.videos[bvid]
          delete this.data.texts[bvid]
          delete this.data.scores[bvid]
          if (this.data.meta) delete this.data.meta[bvid]
          removed += 1
        }
      }
      this.flush()
    }
    return removed
  }

  /** 把演示数据整体清掉（bvid/mid 带 demo 标记的那些） */
  purgeDemo() {
    let removed = 0
    // 记住「用户已经清过演示数据」，之后没有 UP 也不再自动灌回
    try { this.setConfig({ demoSuppressed: true }) } catch { /* 忽略 */ }
    if (this.mode === 'sqlite') {
      removed = this.db.prepare("SELECT COUNT(*) c FROM videos WHERE bvid LIKE 'BVdemo%' OR mid LIKE 'demo%'").get().c
      this.db.exec("DELETE FROM videos WHERE bvid LIKE 'BVdemo%' OR mid LIKE 'demo%'")
      this.db.exec("DELETE FROM texts WHERE bvid LIKE 'BVdemo%'")
      this.db.exec("DELETE FROM scores WHERE bvid LIKE 'BVdemo%'")
      this.db.exec("DELETE FROM text_meta WHERE bvid LIKE 'BVdemo%'")
      this.db.exec('DELETE FROM daily_index')
      this.db.exec('VACUUM')
    } else {
      for (const [bvid, v] of Object.entries(this.data.videos)) {
        if (String(bvid).startsWith('BVdemo') || String(v.mid).startsWith('demo')) {
          delete this.data.videos[bvid]
          delete this.data.texts[bvid]
          delete this.data.scores[bvid]
          if (this.data.meta) delete this.data.meta[bvid]
          removed += 1
        }
      }
      this.data.daily_index = {}
      this.flush()
    }
    return removed
  }

  /** 清理过程数据：已打分的旧视频，删掉字幕/评论原文（分数与指数保留） */
  cleanup(keepRawDays = 7) {
    const cutoff = cnDayOf(Date.now() - Math.max(0, keepRawDays) * 86400e3)
    let removed = 0
    if (this.mode === 'sqlite') {
      const before = this.db.prepare('SELECT COUNT(*) c FROM texts').get().c
      const raw = this.db.prepare('SELECT v.bvid FROM videos v JOIN scores s ON s.bvid=v.bvid JOIN texts t ON t.bvid=v.bvid WHERE v.day < ?').all(cutoff)
      for (const v of raw) this.captureScoreInput(v.bvid)
      this.db.prepare(`
        DELETE FROM texts WHERE bvid IN (
          SELECT v.bvid FROM videos v JOIN scores s ON s.bvid=v.bvid WHERE v.day < ?
        )
      `).run(cutoff)
      const after = this.db.prepare('SELECT COUNT(*) c FROM texts').get().c
      removed = before - after
      if (removed > 0) { try { this.db.exec('VACUUM') } catch { /* 忙时跳过 */ } }
    } else {
      for (const [bvid, v] of Object.entries(this.data.videos)) {
        if (v.day < cutoff && this.data.scores[bvid] && this.data.texts[bvid]) {
          this.captureScoreInput(bvid)
          delete this.data.texts[bvid]
          removed += 1
        }
      }
      this.flush()
    }
    return { removed, cutoff }
  }

  flush() {
    if (this.mode === 'json') fs.writeFileSync(this.jsonPath, JSON.stringify(this.data, null, 1))
  }
}

// ─────────────────────────────────────────────────────────────── 打分

const POS = ['涨', '红', '牛', '冲', '突破', '上车', '加仓', '抄底', '反弹', '利好',
  '稳', '新高', '起飞', '干', '满仓', '看好', '机会', '反转', '修复', '回本']
const NEG = ['跌', '绿', '崩', '熊', '跌停', '割肉', '跑路', '清仓', '完蛋', '利空',
  '套牢', '破位', '凉', '跳水', '亏', '砸', '恐慌', '崩盘', '腰斩', '踩雷']
const NEGATORS = ['不', '没', '别', '莫', '勿', '无']
const WORDS = [...POS, ...NEG].sort((a, b) => b.length - a.length)

function negated(text, idx) {
  const head = text.slice(Math.max(0, idx - 2), idx)
  return NEGATORS.some((n) => head.includes(n))
}

export function polarity(text) {
  if (!text) return 0
  let s = 0
  let i = 0
  while (i < text.length) {
    const hit = WORDS.find((w) => text.startsWith(w, i))
    if (!hit) { i += 1; continue }
    let sign = POS.includes(hit) ? 1 : -1
    if (negated(text, i)) sign = -sign
    s += sign
    i += hit.length
  }
  return Math.round(100 * Math.tanh(s / 6) * 100) / 100
}

function listPolarity(items, cap = 200) {
  const vals = (items || []).slice(0, cap).filter(Boolean).map((t) => polarity(String(t)))
  if (!vals.length) return 0
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100
}

function engagement(v) {
  const view = Math.max(Number(v.view) || 1, 1)
  return ((v.like_n || 0) + 2 * (v.coin || 0) + (v.fav || 0) + 2 * (v.reply || 0) + (v.danmaku || 0)) / view
}

/**
 * 互动强度的标尺必须是「固定」的，否则同一批数据会随着库里视频变多而漂移：
 * 增量打分只算新视频、全量重打分却按全库分位算，两条路会得到不同的历史曲线。
 * 所以把分位点固化成 65 个 knot 存进 config，之后所有打分都查这张表。
 */
const AROUSAL_KNOTS = 64
function buildArousalKnots(values) {
  const arr = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  if (arr.length < 2) return []
  if (arr[arr.length - 1] === arr[0]) return []   // 全一样的分位没意义，交给 50 兜底
  const knots = []
  for (let i = 0; i <= AROUSAL_KNOTS; i += 1) {
    const pos = (i / AROUSAL_KNOTS) * (arr.length - 1)
    const lo = Math.floor(pos)
    const hi = Math.min(arr.length - 1, lo + 1)
    knots.push(arr[lo] + (arr[hi] - arr[lo]) * (pos - lo))
  }
  return knots
}
function arousalOf(x, knots) {
  const n = (knots?.length || 0) - 1
  if (!(n > 0) || !Number.isFinite(x)) return 50
  if (knots[0] === knots[n]) return 50             // 样本毫无差异时取中位，别一律打 0
  if (x <= knots[0]) return 0
  if (x >= knots[n]) return 100
  let lo = 0
  let hi = n
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (knots[mid] <= x) lo = mid
    else hi = mid
  }
  const span = knots[hi] - knots[lo]
  const frac = span > 0 ? (x - knots[lo]) / span : 0
  return Math.round(((lo + frac) / n) * 10000) / 100
}
/** 取（必要时建一次）固定标尺 */
function ensureArousalKnots(store, cfg, all) {
  const saved = cfg.arousalKnots
  if (Array.isArray(saved) && saved.length >= 2) return saved
  const knots = buildArousalKnots(all.map(engagement))
  if (!knots.length) return []
  store.setConfig({ arousalKnots: knots, arousalKnotsAt: new Date().toISOString(), arousalKnotsN: all.length })
  log(`互动强度标尺已固定：${all.length} 条样本 / ${knots.length} 个分位点`)
  return knots
}

function safeParse(raw) {
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : [] } catch { return [] }
}

/** 列出本机 DSH 可用的 provider / model（给面板下拉框） */
export async function listModelCatalog() {
  if (!LLM) return { ok: false, error: LLM_ERR || '没有可用的模型服务', providers: [] }
  const providers = []
  try {
    const list = LLM.listProviders?.() || LLM.listConfigurableProviders?.() || []
    for (const p of list) {
      const id = p.id || p.provider
      if (!id) continue
      let models = []
      try {
        models = (await LLM.listModels?.(id)) || []
      } catch { models = [] }
      providers.push({
        id,
        name: p.displayName || p.name || id,
        models: models.map((m) => ({ id: m.id, name: m.name || m.id })),
      })
    }
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err), providers: [] }
  }
  return { ok: true, providers }
}

/** 用配置的模型给一条视频打极性；失败返回 null（调用方回退词典法） */
async function modelPolarity(prompt, cfg) {
  if (!LLM || !cfg.useModel || !cfg.modelProvider || !cfg.modelId) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort('timeout'), Number(cfg.modelTimeoutMs) || 25000)
  try {
    const stream = LLM.stream({
      provider: cfg.modelProvider,
      model: cfg.modelId,
      system: '你是中文财经情绪标注器。只输出 JSON，不要解释。',
      messages: [{
        role: 'user',
        id: 'bili-vix-score',
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'model' },
      }],
      maxTokens: Number(cfg.modelMaxTokens) || 400,
      signal: ctrl.signal,
    })
    let text = ''
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta') text += chunk.text
    }
    const m = text.match(/\{[\s\S]*\}/)
    if (!m) return null
    const obj = JSON.parse(m[0])
    const pol = Number(obj.polarity ?? obj.score ?? NaN)
    if (!Number.isFinite(pol)) return null
    return Math.max(-100, Math.min(100, pol))
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 用当日沪深300走势校准情绪：方向含糊但热度高时，涨日偏贪婪、跌日偏恐慌 */
export function applyMarketCtx(pol, arousal, ctx) {
  const p = Number(pol) || 0
  if (!ctx || ctx.changePct == null || !Number.isFinite(ctx.changePct)) return p
  if (Math.abs(p) >= 25) return p           // 方向已经很明确，别硬掰
  const ar = Math.max(0, Math.min(100, Number(arousal) ?? 50)) / 100
  const chg = Math.max(-2.5, Math.min(2.5, ctx.changePct))
  let dir = chg / 2.5
  if (Number.isFinite(ctx.closePos)) {
    // 收在当日高位→强化多头、收在低位→强化空头（高开低走/低开高走都能体现）
    const qual = dir >= 0 ? ctx.closePos : 1 - ctx.closePos
    dir *= 0.6 + 0.8 * qual
  }
  const mixed = 0.6 * p + 0.4 * dir * 100 * ar
  return Math.round(Math.max(-100, Math.min(100, mixed)) * 100) / 100
}

export async function scoreStore(store, { mode = 'pending', only = null } = {}) {
  // 先限范围；空定向集合不评分，也不懒补元数据或建立强度标尺。
  const onlySet = Array.isArray(only) ? new Set(only) : null
  const emptyResult = { scored: 0, normal: 0, commentOnly: 0, zeroed: 0, modelHits: 0, useModel: false, kept: 0 }
  if (onlySet && onlySet.size === 0) return emptyResult
  const cfg = store.getConfig()
  const known = store.allVideosWithScore()
  const pending = store.pendingVideos()
  const all = [...known, ...pending]
  if (!all.length) return emptyResult
  const knots = ensureArousalKnots(store, cfg, all)
  const useModel = !!(cfg.useModel && cfg.modelProvider && cfg.modelId && LLM)

  const textOf = (bvid) => store.textsOf(bvid) || {}
  const hasText = (bvid) => {
    const t = textOf(bvid)
    return !!(String(t.subtitle || '').trim() || asList(t.comments).length || asList(t.danmaku).length)
  }
  const oldOf = new Map(known.map((v) => [v.bvid, v]))
  const inScope = (v) => !onlySet || onlySet.has(v.bvid)

  // 普通/强制/定向共用分类。只有可靠非评论基线吻合，才把全文差异认成纯评论删除。
  const queue = []
  const zeroQueue = []
  let kept = 0
  for (const v of pending) if (inScope(v)) queue.push(v)
  for (const v of known) {
    if (!inScope(v)) continue
    store.captureScoreInput(v.bvid)
    const raw = store.textsOf(v.bvid)
    const t = raw || {}
    const hasNow = hasText(v.bvid)
    const sig = textSig(v.title, t)
    const noncm = nonCommentSig(v.title, t)
    const scoreSig = String(v.text_sig || '')
    const versioned = scoreSig.startsWith(SIG_VERSION)
    const meta = store.textMetaOf(v.bvid)
    const reliable = versioned && meta.score_sig === scoreSig && !!meta.score_noncm_sig
    // 旧归零观察独立保存；恢复输入吻合旧评分并懒补基线后，仍须与该空观察比较。
    // 非评论评分基线尚不可证实时，不能把当前空观察冒认成新增字幕已评分。
    const seenSig = reliable ? (meta.seen_sig || meta.score_sig) : scoreSig
    const seenNoncm = reliable ? (meta.seen_noncm_sig || meta.score_noncm_sig) : null
    const confirmed = store.cmEmptyOf(v.bvid) >= 2 && asList(t.comments).length === 0
    // 原文早已为空但旧评论分被保留时，确认次数升级本身就是待消费事件，全文未变也要局部归零。
    const pureDeletion = confirmed && reliable && noncm === seenNoncm
      && (sig !== meta.score_sig || (v.comment_pol || 0) !== 0)
    // 只有评论的记录清空后仍可出现真实新标题；但原文整条已清理时不反推旧字幕/弹幕。
    const titleOnlyChange = !!raw && reliable && noncm !== seenNoncm
      && noncm.split('|').slice(1).join('|') === seenNoncm.split('|').slice(1).join('|')
    // 已清理原文时维持保护：不能猜旧字幕；确认事件仍可独立消费，包括旧非版本指纹。
    const frozenEmpty = confirmed && !hasNow && !titleOnlyChange
    if (pureDeletion || frozenEmpty) {
      // cleanup 只会丢原文，不是新的评论观察；已归零且留有消费标记时不能再次消费。
      const consumed = meta.seen_sig === sig || (frozenEmpty && !pureDeletion && !!meta.cm_zero_at)
      if (!consumed || (v.comment_pol || 0) !== 0) zeroQueue.push(v)
      else kept += 1
      continue
    }
    // 新字幕/标题/弹幕与确认空同时出现时，此处仍走正常评分；恢复评论与已消费输入比较。
    if ((hasNow || titleOnlyChange) && ((versioned && sig !== seenSig) || mode === 'force' || onlySet)) {
      queue.push(v)
      continue
    }
    if (mode === 'force' && knots.length) store.updateArousal(v.bvid, arousalOf(engagement(v), knots))
    kept += 1
  }
  if (useModel) queue.sort((a, b) => String(b.pubdate).localeCompare(String(a.pubdate)))
  let modelHits = 0

  log(`开始打分：${mode === 'force' ? '全量' : '增量'} ${queue.length} 条`
    + (zeroQueue.length ? `，评论归零 ${zeroQueue.length} 条` : '')
    + (kept ? `（保留旧分 ${kept} 条）` : '')
    + `（${useModel ? `模型 ${cfg.modelProvider}/${cfg.modelId}` : '词典法'}）`)
  let done = 0
  for (const v of queue) {
    done += 1
    if (done % 25 === 0 || done === queue.length) log(`打分进度 ${done}/${queue.length}`)
    const t = textOf(v.bvid)
    const subText = String(t.subtitle || '')
    const comments = asList(t.comments)
    const dm = asList(t.danmaku)
    const old = oldOf.get(v.bvid) || null
    // 有字幕就正常判；没字幕时只允许「第一次打分」用标题兜底，已有旧分的不许被标题覆盖
    const canJudge = !!subText.trim() || !old
    let subPol = polarity(subText)
    let modelTag = 'lexicon-v1'
    const arousal = arousalOf(engagement(v), knots)
    const ctx = cfg.marketContext ? store.marketCtx(v.day || cnDayOf(v.pubdate)) : null
    const ctxLine = ctx && ctx.changePct != null
      ? `行情语境：沪深300当日 ${ctx.changePct >= 0 ? '+' : ''}${ctx.changePct.toFixed(2)}%`
        + (Number.isFinite(ctx.closePos) ? `，收盘位于当日区间 ${Math.round(ctx.closePos * 100)}% 位置` : '')
        + '。注意：亢奋可能是看多、也可能是在骂跌，请结合语境判断方向。'
      : ''

    if (useModel && canJudge) {
      const prompt = [
        '给这条 B站财经视频的情绪打分。',
        'polarity：-100（极度看空/恐慌）到 +100（极度看多/贪婪），0 为中性；',
        '只输出 {"polarity": 数字}。',
        `标题：${v.title || ''}`,
        `字幕：${(t.subtitle || '').slice(0, 1500)}`,
        `评论样例：${comments.slice(0, 20).join(' / ').slice(0, 800)}`,
        ctxLine,
      ].filter(Boolean).join('\n')
      const pol = await modelPolarity(prompt, cfg)
      if (pol !== null) {
        subPol = pol
        modelTag = `llm:${cfg.modelProvider}/${cfg.modelId}`
        modelHits += 1
      }
    }

    // 某一路这次没文本时保留上一版的这一路结果：只补回一路文本，不该把其他路复算不出的旧分抹成 0。
    // 例外：连续两次「成功返回空评论」= 评论真没了，这时允许归零。
    const cmEmpty = store.cmEmptyOf(v.bvid)
    store.upsertScore({
      bvid: v.bvid,
      subtitle_pol: canJudge ? applyMarketCtx(subPol, arousal, ctx) : (old?.subtitle_pol ?? 0),
      comment_pol: comments.length ? listPolarity(comments) : (cmEmpty >= 2 ? 0 : (old?.comment_pol ?? 0)),
      danmaku_pol: dm.length ? listPolarity(dm) : (old?.danmaku_pol ?? 0),
      title_pol: polarity(v.title || ''),
      arousal,
      model: modelTag,
      text_sig: textSig(v.title, t),
    })
    store.recordScoreInput(v.bvid, v.title, t)
    // 正常评分记录完整新输入；局部事件不能覆盖它。
    if (cmEmpty >= 2 && comments.length === 0) store.markCmZeroed(v.bvid, v.title, t)
  }
  // 评论专用更新：只置零 comment_pol，别的字段一个字都不改，也不碰模型
  for (const v of zeroQueue) {
    store.zeroCommentPolarity(v.bvid)
    store.markCmZeroed(v.bvid, v.title, textOf(v.bvid))
  }
  if (zeroQueue.length) log(`评论已确认为空：${zeroQueue.length} 条只归零评论分（其余评分保持不动）`)

  store.flush()
  return { scored: queue.length + zeroQueue.length, normal: queue.length, commentOnly: zeroQueue.length, zeroed: zeroQueue.length, modelHits, useModel, kept }
}

// ─────────────────────────────────────────────────────────────── 合成

const W = { sub: 0.40, com: 0.25, dm: 0.20, ti: 0.10 }
const W_SUM = W.sub + W.com + W.dm + W.ti   // 0.95 → 归一化后每项权重之和才等于 1

function bandOf(v, bands) {
  if (v < bands.extreme_fear) return '极度恐慌'
  if (v < bands.fear) return '恐慌'
  if (v <= bands.greed) return '中性'
  if (v <= bands.extreme_greed) return '贪婪'
  return '极度贪婪'
}

/** 把某天对到「当天或之后最近的交易日」；没有日历数据时按周一~周五粗糙判断 */
/** 没有交易日历时（或日历还没覆盖到这一天）的退化规则：周末顺延到下一个工作日 */
function rollWeekend(day) {
  const d = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return day
  for (let i = 0; i < 7; i += 1) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) return d.toISOString().slice(0, 10)
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return day
}

export function nextTradingDay(day, cal) {
  if (!day) return ''
  if (!cal || cal.size === 0) return rollWeekend(day)
  if (cal.has(day)) return day
  const d = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return day
  for (let i = 1; i <= 7; i += 1) {
    const nd = new Date(d.getTime() + i * 86400e3).toISOString().slice(0, 10)
    if (cal.has(nd)) return nd
  }
  // 日历只更新到上周（周末/节假日拉不到新数据）时，别把今天的视频丢成空字符串
  return rollWeekend(day)
}

/** 往回数 N 个交易日，返回窗口起始日（日历不够时退回 N 个自然日） */
export function tradingWindowStart(store, days) {
  const n = Math.max(1, Number(days) || 1)
  const today = cnToday()
  const cal = [...(store.tradingDays ? store.tradingDays() : [])].filter((d) => d <= today).sort()
  if (cal.length >= n) return cal[cal.length - n]
  if (cal.length) return cal[0]
  return cnDayOf(Date.now() - n * 86400e3)
}

export function aggregateStore(store) {
  const cfg = store.getConfig()
  const rows = store.allVideosWithScore()
  if (!rows.length) return 0
  const cal = store.tradingDays()
  const maxPerDay = Math.max(1, Number(cfg.maxPerDay) || 1)
  const minCoverage = Math.min(1, Math.max(0, Number(cfg.minCoverage ?? 0.5)))
  const upSet = new Set((cfg.ups || []).map((u) => String(u.uid || u.mid)).filter(Boolean))
  // UP 权重：改配置后只要「重绘」就生效，不用重抓数据
  const upWeight = new Map((cfg.ups || []).map((u) => [String(u.uid || u.mid), Math.max(0.01, Number(u.weight) || 1)]))

  // 1. 按交易日聚合，并且**每个 UP 每个交易日最多 maxPerDay 条**（取最新）
  const byDay = new Map()
  for (const r of rows) {
    // 删掉的 UP 留在库里的历史视频不参与聚合（演示数据不受此限，它本来就没在监听列表里）
    const midStr = String(r.mid)
    if (upSet.size && !upSet.has(midStr) && !midStr.startsWith('demo')) continue
    const raw = r.day || cnDayOf(r.pubdate || '')
    const day = nextTradingDay(raw, cal)
    if (!day) continue
    if (!byDay.has(day)) byDay.set(day, new Map())
    const byUp = byDay.get(day)
    const mid = String(r.mid)
    if (!byUp.has(mid)) byUp.set(mid, [])
    byUp.get(mid).push(r)
  }

  // 还没到的那一天不画（周末视频归到下个交易日，但那天没开盘就没指数）
  const todayStr = cnToday()
  const days = [...byDay.keys()].filter((d) => d <= todayStr).sort()
  const totalUps = upSet.size || new Set(rows.map((r) => String(r.mid))).size || 1
  let n = 0

  for (const day of days) {
    const byUp = byDay.get(day)
    const items = []
    for (const list of byUp.values()) {
      list.sort((a, b) => String(b.pubdate).localeCompare(String(a.pubdate)))
      items.push(...list.slice(0, maxPerDay))
    }
    items.sort((a, b) => String(a.pubdate).localeCompare(String(b.pubdate)))

    // 覆盖率只作参考：当天开播的 UP 少，也照样按实际样本算，绝不沿用旧值
    const coverage = Math.round((byUp.size / totalUps) * 100) / 100

    let num = 0
    let den = 0
    let polSum = 0
    let arSum = 0
    items.forEach((it, rank) => {
      const pol = (W.sub * (it.subtitle_pol || 0) + W.com * (it.comment_pol || 0)
        + W.dm * (it.danmaku_pol || 0) + W.ti * (it.title_pol || 0)) / W_SUM
      // 四路情绪已各自夹在 ±100，归一化后 pol∈[-100,100]，乘热度仍在 ±100 内
      const s = Math.max(-100, Math.min(100, pol * ((it.arousal ?? 50) / 100)))
      const w = Math.max(Number(it.view) || 1, 1) ** Number(cfg.alpha || 0.5)
        * Number(cfg.decay || 1.2) ** rank
        * (upWeight.get(String(it.mid)) || 1)
      num += w * s
      den += w
      polSum += pol
      arSum += it.arousal ?? 50
    })
    const D = den ? num / den : 0
    const gain = Math.max(0.2, Math.min(5, Number(cfg.gain) || 1.5))
    // tanh 软压缩：越靠边界压得越狠，永远不会硬撞 0/100（原来的线性+硬夹会把单样本日打成二值）
    // tanh 本身有界；再夹到 0.01~99.99，四舍五入后也不会显示成 0 或 100
    const raw = Math.round((50 + 50 * Math.tanh((D * gain) / 50)) * 100) / 100
    const value = Math.min(99.99, Math.max(0.01, raw))
    store.upsertDay({
      day,
      value,
      intensity: Math.round((arSum / items.length) * 100) / 100,
      direction: Math.round((polSum / items.length) * 100) / 100,
      n_videos: items.length,
      n_ups: byUp.size,
      band: bandOf(value, cfg.bands),
      coverage,
      carrying: 0,
    })
    n += 1
  }
  store.pruneIndexExcept(new Set(days))
  store.flush()
  return n
}

// ─────────────────────────────────────────────────────────────── CLI 封装

async function runBili(args, timeout = 90000) {
  const bin = process.env.DSH_BILI_CLI || 'bili'
  const { stdout } = await execFileP(bin, args, { timeout, maxBuffer: 16 * 1024 * 1024 })
  const out = JSON.parse(stdout)
  if (out && out.ok === false) {
    const err = new Error(out?.error?.message || 'bili CLI 返回失败')
    err.code = out?.error?.code
    throw err
  }
  return out?.data ?? out
}

async function cliEnv() {
  try {
    const { stdout } = await execFileP(process.env.DSH_BILI_CLI || 'bili', ['--version'], { timeout: 15000 })
    let version = String(stdout).trim()
    try {
      const j = JSON.parse(version)
      version = j?.data?.version || j?.data || j?.version || version
      if (typeof version !== 'string') version = JSON.stringify(version)
    } catch { /* 纯文本 */ }
    let loggedIn = false
    let who = ''
    try {
      const st = await runBili(['auth', 'status'], 20000)
      loggedIn = !!(st?.logged_in ?? st?.loggedIn ?? st?.is_login ?? st?.ok)
      who = st?.name || st?.uname || st?.nickname || ''
    } catch { /* 未登录 */ }
    return { cli: true, version, loggedIn, who }
  } catch (err) {
    return { cli: false, error: String(err?.message ?? err) }
  }
}

async function searchUps(keyword) {
  const data = await runBili(['search', 'user', keyword, '--order', 'fans'], 60000)
  const items = data?.items || data?.users || data?.list || []
  return items.slice(0, 8).map((u) => ({
    uid: String(u.mid ?? u.uid ?? ''),
    name: u.name ?? u.uname ?? '',
    fans: u.fans ?? u.follower ?? 0,
    videos: u.videos ?? 0,
    sign: String(u.sign ?? u.usign ?? '').slice(0, 40),
  })).filter((u) => u.uid)
}

// ─────────────────────────────────────────────────────────────── 采集

function pickList(data) {
  if (Array.isArray(data)) return data
  for (const k of ['videos', 'list', 'items', 'data', 'archives']) {
    if (Array.isArray(data?.[k])) return data[k]
  }
  return []
}

function normVideo(raw, uid, uname) {
  const bvid = raw.bvid || raw.bv || raw.bvid_str
  if (!bvid) return null
  const pub = raw.pubdate ?? raw.created ?? raw.ctime
  const ts = typeof pub === 'number' ? (pub > 1e12 ? pub : pub * 1000) : Date.parse(pub)
  return {
    bvid,
    mid: String(uid),
    uname,
    title: raw.title || '',
    pubdate: new Date(Number.isFinite(ts) ? ts : Date.now()).toISOString(),
    view: raw.play ?? raw.view ?? 0,
    like_n: raw.like ?? 0,
    coin: raw.coin ?? 0,
    fav: raw.favorite ?? raw.fav ?? 0,
    reply: raw.reply ?? raw.comment ?? 0,
    danmaku: raw.danmaku ?? raw.dm ?? 0,
  }
}

function extractSubtitle(res) {
  if (res.status !== 'fulfilled') return ''
  const d = res.value
  const lines = d?.body || d?.subtitle || d?.lines || d?.items || d?.text
  if (typeof lines === 'string') return lines
  if (Array.isArray(lines)) return lines.map((x) => (typeof x === 'string' ? x : x?.content || x?.text || '')).join(' ')
  return d?.data?.body ?? ''
}

function extractComments(res) {
  if (res.status !== 'fulfilled') return []
  return pickList(res.value).slice(0, 60)
    .map((c) => (typeof c === 'string' ? c : c?.content || c?.message || '')).filter(Boolean)
}

/** 限制并发的小工具（避免一口气打 50 个 CLI 把 B站 限流） */
async function mapLimit(items, limit, worker) {
  const out = new Array(items.length)
  let i = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const idx = i
      i += 1
      if (idx >= items.length) return
      out[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
  return out
}

/**
 * 采集一个 UP：按天去重、每 UP 每天最多 maxPerDay 条。
 * 规则（用户 2026-11-27 指定）：
 *   · 当天已在库的视频**不再重复分析**；
 *   · 库里多出来的旧视频**丢掉**；
 *   · 新拉到的**插入**并补文本。
 */
async function collectUp(store, up, cfg, stats, opts = {}) {
  const uid = String(up.uid || up.mid)
  const size = Math.max(Math.min(cfg.maxPerDay * 8, 30), 10)
  const maxPages = opts.sinceDay ? 6 : 1
  const list = []
  for (let page = 1; page <= maxPages; page += 1) {
    const data = await runBili(['user', 'videos', uid, '--order', 'new', '--size', String(size), '--page', String(page)])
    const batch = pickList(data).map((r) => normVideo(r, uid, up.name || '')).filter(Boolean)
    if (!batch.length) break
    list.push(...batch)
    const oldest = batch.reduce((m, v) => (v.pubdate < m ? v.pubdate : m), batch[0].pubdate)
    if (opts.sinceDay && cnDayOf(oldest) <= opts.sinceDay) break
    // 不按「返回数 < size」提前停：部分接口单页上限比请求的小，交给空页/日期截止/页数上限收口
  }
  list.sort((a, b) => String(b.pubdate).localeCompare(String(a.pubdate)))

  // 「交易日隔离」：周末/假期的视频归到下一个交易日，再按 UP×交易日 截断
  const cal = store.tradingDays()
  const byDay = new Map()
  for (const v of list) {
    // 回填时严格按截止日过滤：别把 2025 年的旧视频也拖进来
    if (opts.sinceDay && cnDayOf(v.pubdate) < opts.sinceDay) continue
    const day = nextTradingDay(cnDayOf(v.pubdate), cal)
    if (!day) continue
    v.day = day
    if (!byDay.has(day)) byDay.set(day, [])
    byDay.get(day).push(v)
  }

  for (const [day, items] of byDay) {
    const existing = new Set(store.dayVideos(uid, day).map((r) => r.bvid))
    // 「每天最多 X 条」= 只留当天最新的 X 条，其余不落库
    const keep = items.slice(0, cfg.maxPerDay)
    const keptIds = new Set(keep.map((v) => v.bvid))
    // 丢掉当天多余旧数据
    for (const old of existing) {
      if (!keptIds.has(old)) {
        store.deleteVideo(old)
        stats.removed += 1
      }
    }
    const news = []
    for (const v of keep) {
      const isNew = !existing.has(v.bvid)
      store.upsertVideo(v)
      if (isNew) { stats.added += 1; news.push(v) } else {
        stats.kept += 1
        if (opts.forceText) news.push(v)   // 策略变了：老视频也重抓文本
      }
    }
    // 文本抓取并发跑，单条失败不拖垮整批
    const textTargets = opts.forceText ? news : news
    await mapLimit(textTargets, 4, async (v) => {
      try {
        const [sub, cm] = await Promise.allSettled([
          runBili(['video', 'subtitle', v.bvid], 25000),
          runBili(['comment', 'list', v.bvid], 25000),
        ])
        let subtitle = extractSubtitle(sub)
        // 请求失败 ≠ 真的没有字幕：状态分开记，失败时 upsertText 不会覆盖上次的好数据
        let subState = sub.status === 'rejected' ? 'fail' : (subtitle ? 'ok' : 'none')
        // 没字幕：默认走一次语音转写（用 bili 已配好的引擎，不额外调模型）
        if (!subtitle && cfg.transcribeEnabled) {
          try {
            const tr = await runBili([
              'video', 'transcribe', v.bvid, '--text',
              '--max-minutes', String(Number(cfg.transcribeMaxMinutes) || 20),
            ], 240000)
            subtitle = extractSubtitle({ status: 'fulfilled', value: tr })
            if (subtitle) { stats.transcribed = (stats.transcribed || 0) + 1; subState = 'ok' }
          } catch (err) {
            if (subState !== 'fail') subState = 'fail'
            stats.errors.push(`转写 ${v.bvid}: ${err?.message ?? err}`)
          }
        }
        const cmState = cm.status === 'rejected' ? 'fail' : 'ok'
        store.upsertText({ bvid: v.bvid, subtitle, subState, comments: extractComments(cm), cmState, danmaku: [] })
      } catch (err) {
        stats.errors.push(`${v.bvid}: ${err?.message ?? err}`)
      }
    })
  }
  store.flush()
}

export async function collectStore(store, opts = {}) {
  const cfg = store.getConfig()
  const ups = (opts.onlyUps || cfg.ups || []).filter((u) => u && (u.uid || u.mid))
  const stats = { added: 0, removed: 0, kept: 0, errors: [] }
  let done = 0
  for (const up of ups) {
    try {
      await collectUp(store, up, cfg, stats, opts)
      log(`采集 ${up.name || up.uid}：新增 ${stats.added} 累计`)
    } catch (err) {
      logErr(`采集 ${up.name || up.uid} 失败：${err?.message ?? err}`)
      stats.errors.push(`${up.name || up.uid}: ${err?.message ?? err}`)
    }
    done += 1
    try { opts.onProgress?.({ done, total: ups.length, up: up.name || up.uid, stats }) } catch { /* 忽略 */ }
  }
  return stats
}

// ─────────────────────────────────────────────────────────────── 演示数据

export function seedDemo(store, days = 45) {
  const rng = (() => { let s = 42; return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 })()
  const bull = ['冲', '突破', '加仓', '抄底', '反弹', '利好', '上车']
  const bear = ['崩', '割肉', '跑路', '清仓', '利空', '破位', '跳水']
  const now = Date.now()
  for (let d = days - 1; d >= 0; d -= 1) {
    const day = new Date(now - d * 86400e3)
    const mood = Math.sin(d / 5) + (rng() - 0.5) * 0.8
    for (let u = 0; u < 3; u += 1) {
      for (let k = 0; k < (rng() < 0.25 ? 2 : 1); k += 1) {
        const up = rng() < 0.5 + 0.3 * mood
        const words = up ? bull : bear
        const text = Array.from({ length: 6 }, () => words[Math.floor(rng() * words.length)]).join('，')
        const view = Math.floor(4000 + rng() * 26000 * (1 + Math.abs(mood)))
        const bvid = `BVdemo${d}_${u}_${k}`
        store.upsertVideo({
          bvid, mid: `demo${u}`, uname: `演示UP${u + 1}`, title: words[0] + '了',
          pubdate: new Date(day.getTime() + (k ? 6 : -2) * 3600e3).toISOString(),
          view, like_n: Math.floor(view * 0.06 * (1 + Math.abs(mood))),
          coin: Math.floor(view * 0.008), fav: Math.floor(view * 0.006),
          reply: Math.floor(view * 0.01), danmaku: Math.floor(view * 0.03),
        })
        store.upsertText({ bvid, subtitle: text, comments: Array.from({ length: 8 }, () => text), danmaku: [] })
      }
    }
  }
  store.flush()
  return days
}

// ─────────────────────────────────────────────────────────────── 指数自动标定

const CSI300_SECID = '1.000300'

async function fetchCsi300(days) {
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${CSI300_SECID}`
    + `&fields1=f1,f2,f3,f4&fields2=f51,f52,f53,f54,f55&klt=101&fqt=1&end=20500101&lmt=${Math.max(days, 30)}`
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`行情接口 HTTP ${res.status}`)
  const json = await res.json()
  const klines = json?.data?.klines || []
  return klines.map((line) => {
    const [d, open, close, high, low] = String(line).split(',')
    return { day: d, close: Number(close), open: Number(open), high: Number(high), low: Number(low) }
  }).filter((r) => r.day && Number.isFinite(r.close))
}

/** 交易日历为空时顺手拉一次沪深300日线（失败就算了，退化按周末顺延） */
export async function primeCalendar(store, days = 260) {
  try {
    const cutoff = cnDayOf(Date.now() - days * 86400e3)
    const needOhlc = store.needsOhlc(cutoff)
    const calSet = store.tradingDays()
    const today = cnToday()
    const staleCal = calSet.size > 0 && [...calSet].reduce((m, d) => (d > m ? d : m), '') < today
    if (calSet.size > 0 && !needOhlc && !staleCal) return true
    await ensurePrices(store, days, { force: needOhlc || staleCal })
    const ok = store.tradingDays().size > 0
    log(ok ? `交易日历就绪：${store.tradingDays().size} 天` : '交易日历仍为空，按周末顺延处理')
    return ok
  } catch (err) {
    log('拉交易日历失败，退化为周末顺延：' + (err?.message ?? err))
    return false
  }
}

async function ensurePrices(store, days, { force = false } = {}) {
  const cutoff = cnDayOf(Date.now() - days * 86400e3)
  const have = store.prices(cutoff)
  if (!force && have.length >= Math.min(days * 0.9, 40)) return have
  const rows = await fetchCsi300(days + 10)
  for (const r of rows) store.upsertPrice(r.day, r.close, { open: r.open, high: r.high, low: r.low })
  store.upsertCalendar(rows.map((r) => r.day))
  store.flush()
  return store.prices(cutoff)
}

function forwardReturn(prices, i, horizon) {
  const j = i + horizon
  if (j >= prices.length) return null
  const base = prices[i].close
  if (!base) return null
  return (prices[j].close / base - 1) * 100
}

/**
 * 网格搜索四档阈值：让「极度恐慌后收益 - 极度贪婪后收益」最大，并要求各档样本足够。
 */
export async function calibrate(store, days = 180) {
  const prices = await ensurePrices(store, days)
  if (prices.length < 30) throw new Error('行情数据不足，先联网刷新一次')
  const priceIdx = new Map(prices.map((p, i) => [p.day, i]))
  const series = store.series(3650).filter((r) => priceIdx.has(r.day))
  if (series.length < 20) throw new Error('本地指数数据不足 20 天')

  const horizon = 5
  const rets = series.map((r) => ({ v: r.value, ret: forwardReturn(prices, priceIdx.get(r.day), horizon) }))
    .filter((x) => x.ret != null)

  const minSamples = Math.max(2, Math.floor(rets.length * 0.05))
  let best = null
  for (let ef = 15; ef <= 30; ef += 2) {
    for (let f = ef + 8; f <= 45; f += 2) {
      for (let g = 55; g <= 65; g += 2) {
        for (let eg = g + 8; eg <= 85; eg += 2) {
          const bands = { extreme_fear: ef, fear: f, greed: g, extreme_greed: eg }
          const buckets = { 极度恐慌: [], 恐慌: [], 中性: [], 贪婪: [], 极度贪婪: [] }
          for (const x of rets) buckets[bandOf(x.v, bands)].push(x.ret)
          if (buckets['极度恐慌'].length < minSamples || buckets['极度贪婪'].length < minSamples) continue
          const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length
          const spread = mean(buckets['极度恐慌']) - mean(buckets['极度贪婪'])
          const score = spread - Math.abs(buckets['中性'].length - rets.length * 0.35) * 0.01
          if (!best || score > best.score) best = { score, bands, buckets, mean }
        }
      }
    }
  }
  if (!best) {
    // 兜底：样本稀疏时按自身分位切四档，至少给出可用的阈值
    const vals = rets.map((x) => x.v).sort((a, b) => a - b)
    const q = (p) => Math.round(vals[Math.min(vals.length - 1, Math.floor(vals.length * p))] * 100) / 100
    const fallback = { extreme_fear: q(0.2), fear: q(0.4), greed: q(0.6), extreme_greed: q(0.8) }
    const buckets = { 极度恐慌: [], 恐慌: [], 中性: [], 贪婪: [], 极度贪婪: [] }
    for (const x of rets) buckets[bandOf(x.v, fallback)].push(x.ret)
    const mean = (a) => (a.length ? a.reduce((s2, v) => s2 + v, 0) / a.length : NaN)
    return {
      bands: fallback,
      horizon,
      days: series.length,
      spread: null,
      fallback: true,
      stats: Object.entries(buckets).map(([band, arr]) => ({
        band,
        samples: arr.length,
        mean_return: arr.length ? Math.round(mean(arr) * 100) / 100 : null,
      })),
    }
  }

  const stats = Object.entries(best.buckets).map(([band, arr]) => ({
    band,
    samples: arr.length,
    mean_return: arr.length ? Math.round(best.mean(arr) * 100) / 100 : null,
  }))
  return {
    bands: best.bands,
    horizon,
    days: series.length,
    spread: Math.round(best.score * 100) / 100,
    stats,
  }
}

// ─────────────────────────────────────────────────────────────── 登录

let QR_CACHE = { path: '', at: 0, raw: null }

function findQrPath(obj, depth = 0) {
  if (!obj || depth > 5) return ''
  if (typeof obj === 'string') {
    return /\.(png|jpg|jpeg)$/i.test(obj) ? obj : ''
  }
  if (Array.isArray(obj)) {
    for (const x of obj) { const p = findQrPath(x, depth + 1); if (p) return p }
    return ''
  }
  for (const key of ['qrcode', 'qrcode_path', 'qr_path', 'path', 'file', 'image']) {
    if (obj[key]) { const p = findQrPath(obj[key], depth + 1); if (p) return p }
  }
  for (const v of Object.values(obj)) {
    const p = findQrPath(v, depth + 1)
    if (p) return p
  }
  return ''
}

async function loginStart() {
  const data = await runBili(['auth', 'login'], 45000)
  const qrPath = findQrPath(data)
  QR_CACHE = { path: qrPath, at: Date.now(), raw: data }
  return { ok: true, qr: qrPath ? `/api/bili-vix/qr?ts=${Date.now()}` : '', raw: data }
}

async function loginStatus(waitSeconds = 0) {
  const args = ['auth', 'status']
  if (waitSeconds > 0) args.push('--wait', String(Math.min(waitSeconds, 120)))
  const data = await runBili(args, (waitSeconds + 15) * 1000)
  const loggedIn = !!(data?.logged_in ?? data?.loggedIn ?? data?.is_login ?? false)
  return { ok: true, loggedIn, who: data?.name || data?.uname || '', raw: data }
}

// ─────────────────────────────────────────────────────────────── 刷新编排

let REFRESHING = false
let LAST = { at: null, ok: null, message: '还没跑过', videos: 0, days: 0 }

/** 把库缩回最近 N 天：删更早的整条记录，再删每 UP 每天超量的部分 */
export function trimWindow(store, days) {
  const n = Number(days) || 0
  if (n <= 0) return { removed: 0, trimmed: 0 }
  const cutoff = tradingWindowStart(store, n)
  const removed = store.pruneOlderThan(cutoff)
  const trimmed = store.trimPerDay(store.getConfig().maxPerDay)
  if (removed || trimmed) log(`自动清旧数据：早于 ${cutoff} 删 ${removed} 条，超量删 ${trimmed} 条`)
  return { removed, trimmed, cutoff }
}

export async function refresh(store, { demo = false } = {}) {
  if (REFRESHING) return { ok: false, busy: true, ...LAST }
  REFRESHING = true
  try {
    const cfg = store.getConfig()
    const hasUps = (cfg.ups || []).length > 0
    let stats = { added: 0, removed: 0, kept: 0, errors: [] }
    if (demo) seedDemo(store, 45)
    else if (!hasUps) {
      if (cfg.demoSuppressed) {
        log('没有配置 UP，且已清过演示数据：本次不灌演示')
        LAST = { at: new Date().toISOString(), ok: true, message: '没有配置 UP', videos: store.counts().videos, days: 0 }
        return LAST
      }
      seedDemo(store, 45)
    }
    else {
      if (cfg.autoPurgeDemo !== false) {
        const purged = store.purgeDemo()
        if (purged) log(`已自动清掉演示数据 ${purged} 条`)
      }
      stats = await collectStore(store)
    }
    // 采集窗口 = 关注窗口：往回抓几天，就只留几天
    const trim = hasUps ? trimWindow(store, cfg.backfillDays) : { removed: 0, trimmed: 0 }
    log(`开始打分：${(store.pendingVideos() || []).length} 条待打分`)
    const scored = await scoreStore(store)
    const days = aggregateStore(store)
    let cleaned = { removed: 0 }
    if (cfg.autoCleanup) cleaned = store.cleanup(Number(cfg.keepRawDays) || 7)
    const counts = store.counts()
    // 一个 UP 都没采到、还全是错误 → 这轮等于没跑成，交给定时器重试，别记成「已完成」
    const allFailed = hasUps && !stats.added && !stats.kept && stats.errors.length > 0
    LAST = {
      at: new Date().toISOString(),
      ok: !allFailed,
      message: demo || !hasUps
        ? '演示数据'
        : `新增 ${stats.added} · 保留 ${stats.kept} · 丢弃 ${stats.removed}`
          + (trim.removed ? ` · 删旧 ${trim.removed}` : '')
          + (trim.trimmed ? ` · 删超量 ${trim.trimmed}` : '')
          + (cleaned.removed ? ` · 清理 ${cleaned.removed}` : '')
        + (stats.transcribed ? ` · 转写 ${stats.transcribed}` : ''),
      videos: counts.videos,
      days: counts.days,
      scored: scored.scored,
      modelHits: scored.modelHits || 0,
      errors: stats.errors.slice(0, 3),
    }
    log(`刷新完成：${LAST.message}`)
    // 这一档跑完了就记账，不管是谁触发的（手动点 / 定时补跑）。
    // 记的是「当前已到点的那一档」，所以 10:20 的档即便 10:28 才跑完，也不会被下一跳重复触发。
    try {
      if (LAST.ok) {
        const due = dueSlot(cfg, new Date())
        if (due) store.setConfig({ lastRefresh: { day: cnToday(), slot: due } })
      }
    } catch (err) {
      logErr('记录刷新档位失败：' + (err?.message ?? err))
    }
    return LAST
  } catch (err) {
    logErr('刷新失败：' + (err?.message ?? err))
    LAST = { at: new Date().toISOString(), ok: false, message: String(err?.message ?? err) }
    return LAST
  } finally {
    REFRESHING = false
  }
}

let BACKFILL = { running: false, at: null, done: 0, total: 0, message: '', days: 0 }

/** 回溯补历史：翻页抓到 days 天前，再打分、合成 */
export async function backfill(store, days = null) {
  if (BACKFILL.running) return { ok: false, busy: true, ...BACKFILL }
  const cfg = store.getConfig()
  const ups = (cfg.ups || []).filter((u) => u && (u.uid || u.mid))
  if (!ups.length) return { ok: false, error: '先加至少一个 UP' }
  const n = Math.max(1, Math.min(365, Number(days || cfg.backfillDays || 90)))
  const since = cnDayOf(Date.now() - n * 86400e3)
  BACKFILL = { running: true, at: new Date().toISOString(), done: 0, total: ups.length, message: `回溯 ${n} 天…`, days: n, added: 0 }
  log(`开始补历史：回溯 ${n} 天，${ups.length} 个 UP`)
  try {
    const stats = await collectStore(store, {
      sinceDay: since,
      onProgress: (p) => {
        BACKFILL.done = p.done
        BACKFILL.added = p.stats.added
        BACKFILL.message = `回溯中 ${p.done}/${p.total}：${p.up}（已抓 ${p.stats.added} 条）`
        log(BACKFILL.message)
      },
    })
    BACKFILL.done = ups.length
    const scored = await scoreStore(store)
    const daysOut = aggregateStore(store)
    const cleaned = store.getConfig().autoCleanup
      ? store.cleanup(Number(store.getConfig().keepRawDays) || 7) : { removed: 0 }
    const counts = store.counts()
    LAST = {
      at: new Date().toISOString(),
      ok: true,
      message: `补历史 ${n} 天：新增 ${stats.added} · 保留 ${stats.kept} · 丢弃 ${stats.removed}`
        + (cleaned.removed ? ` · 清理 ${cleaned.removed}` : '')
        + (stats.transcribed ? ` · 转写 ${stats.transcribed}` : ''),
      videos: counts.videos,
      days: daysOut,
      scored: scored.scored,
      modelHits: scored.modelHits || 0,
      errors: stats.errors.slice(0, 3),
    }
    BACKFILL = { ...BACKFILL, running: false, message: LAST.message }
    return { ok: true, ...LAST, backfill: BACKFILL, counts }
  } catch (err) {
    BACKFILL = { ...BACKFILL, running: false, message: String(err?.message ?? err) }
    return { ok: false, error: BACKFILL.message }
  }
}

/** 策略变了：重抓一遍（含老视频的文本）+ 全量重打分 + 重合成 */
/** 只给「库里还没有数据」的新 UP 补最近 N 天：不动老 UP，也不重打全部分数 */
export async function backfillNewUps(store, { days = 30, uid = '' } = {}) {
  const cfg = store.getConfig()
  const ups = (cfg.ups || []).filter((u) => u && (u.uid || u.mid))
  if (!ups.length) return { ok: false, error: '先加至少一个 UP' }
  const known = new Set(
    (store.mode === 'sqlite'
      ? store.db.prepare('SELECT DISTINCT mid FROM videos').all()
      : Object.values(store.data.videos || {})).map((r) => String(r.mid))
  )
  // 指定 uid = 强制补这一个（不管它库里有没有数据）；否则只挑库里完全没数据的新 UP
  const fresh = uid
    ? ups.filter((u) => String(u.uid || u.mid) === String(uid))
    : ups.filter((u) => !known.has(String(u.uid || u.mid)))
  if (!fresh.length) {
    log('补新 UP：库里都有数据了，直接重绘')
    const n0 = aggregateStore(store)
    return { ok: true, added: 0, freshUps: [], scored: 0, days: n0 }
  }
  const since = tradingWindowStart(store, days)
  log(`补新 UP：${fresh.length} 个，回溯 ${days} 个交易日（自 ${since}）（${fresh.map((u) => u.name || u.uid).join('、')}）`)
  BACKFILL = { running: true, at: new Date().toISOString(), done: 0, total: fresh.length, message: `补新 UP ${days} 天…`, days }
  const stats = await collectStore(store, {
    sinceDay: since,
    forceText: false,
    onlyUps: fresh,
    onProgress: (p) => {
      BACKFILL.done = p.done
      BACKFILL.message = `补新 UP ${p.done}/${p.total}：${p.up}（新增 ${p.stats.added}）`
      log(BACKFILL.message)
    },
  })
  BACKFILL.running = false
  const scored = await scoreStore(store)
  const nDays = aggregateStore(store)
  LAST = {
    at: new Date().toISOString(),
    ok: true,
    message: `补新 UP：新增 ${stats.added} · 打分 ${scored.scored}`,
    videos: store.counts().videos,
    days: nDays,
    scored: scored.scored,
    modelHits: scored.modelHits || 0,
  }
  return { ok: true, added: stats.added, freshUps: fresh.map((u) => u.name || u.uid), scored: scored.scored, days: nDays, state: stateOf(store) }
}

export async function refetchAll(store, { days = 7 } = {}) {
  const cfg = store.getConfig()
  const ups = (cfg.ups || []).filter((u) => u && (u.uid || u.mid))
  if (!ups.length) return { ok: false, error: '先加至少一个 UP' }
  const since = tradingWindowStart(store, days)
  log(`重新采集：回溯 ${days} 个交易日（自 ${since}），${ups.length} 个 UP（强制重抓文本）`)
  BACKFILL = { running: true, at: new Date().toISOString(), done: 0, total: ups.length, message: `重新采集 ${days} 天…`, days }
  const stats = await collectStore(store, {
    sinceDay: since,
    forceText: true,
    onProgress: (p) => {
      BACKFILL.done = p.done
      BACKFILL.message = `重新采集 ${p.done}/${p.total}：${p.up}（新增 ${p.stats.added}）`
      log(BACKFILL.message)
    },
  })
  BACKFILL.running = false
  // 不再整表删分数：只重算输入完整的，算不出来的保留旧分（见 scoreStore 的 force 分支）
  const scored = await scoreStore(store, { mode: 'force' })
  const nDays = aggregateStore(store)
  const cleaned = cfg.autoCleanup ? store.cleanup(Number(cfg.keepRawDays) || 7) : { removed: 0 }
  LAST = {
    at: new Date().toISOString(),
    ok: true,
    message: `重新采集：新增 ${stats.added} · 重抓 ${stats.kept} · 转写 ${stats.transcribed || 0}`
      + (cleaned.removed ? ` · 清理 ${cleaned.removed}` : ''),
    videos: store.counts().videos,
    days: nDays,
    scored: scored.scored,
    modelHits: scored.modelHits || 0,
    errors: stats.errors.slice(0, 3),
  }
  log(LAST.message)
  return { ok: true, stats, last: LAST }
}

/** 补字幕：给库里「没有字幕」的视频重新取字幕/转写，不重抓视频本身 */
export async function refillText(store, { limit = 80 } = {}) {
  const cfg = store.getConfig()
  const rows = store.mode === 'sqlite'
    ? store.db.prepare(`
        SELECT v.bvid FROM videos v LEFT JOIN texts t ON t.bvid = v.bvid
        WHERE t.bvid IS NULL OR COALESCE(t.subtitle,'') = ''
        ORDER BY v.pubdate DESC LIMIT ?
      `).all(limit)
    : Object.values(store.data.videos)
      .filter((v) => !(store.data.texts[v.bvid] || {}).subtitle)
      .sort((a, b) => String(b.pubdate).localeCompare(String(a.pubdate)))
      .slice(0, limit)

  let filled = 0
  let transcribed = 0
  const filledIds = []
  const errors = []
  await mapLimit(rows, 3, async (r) => {
    const bvid = r.bvid
    try {
      const sub = await runBili(['video', 'subtitle', bvid], 25000).catch(() => null)
      let subtitle = extractSubtitle({ status: 'fulfilled', value: sub })
      if (!subtitle && cfg.transcribeEnabled) {
        const tr = await runBili(['video', 'transcribe', bvid, '--text',
          '--max-minutes', String(Number(cfg.transcribeMaxMinutes) || 20)], 240000).catch(() => null)
        subtitle = extractSubtitle({ status: 'fulfilled', value: tr })
        if (subtitle) transcribed += 1
      }
      if (subtitle) {
        store.setSubtitle(bvid, subtitle, 'ok')
        filled += 1
        filledIds.push(bvid)
      } else {
        // 这次没拿到：只记失败状态，已有字幕原样保留（setSubtitle 不带内容就不覆盖）
        store.setSubtitle(bvid, '', 'fail')
      }
    } catch (err) {
      errors.push(`${bvid}: ${err?.message ?? err}`)
    }
  })
  store.flush()
  log(`补字幕：处理 ${rows.length} 条，补到 ${filled} 条（转写 ${transcribed}）`)
  return { checked: rows.length, filled, transcribed, filledIds, errors: errors.slice(0, 3) }
}

/** 只按已存数据重绘指数（不抓网、不重新分析） */
export function redraw(store) {
  log('开始重绘：按库里已有数据重算指数')
  const days = aggregateStore(store)
  const counts = store.counts()
  LAST = { at: new Date().toISOString(), ok: true, message: `重绘 ${days} 天`, videos: counts.videos, days }
  log(`重绘完成：${days} 天，视频 ${counts.videos} 条`)
  return { days, counts }
}

// ─────────────────────────────────────────────────────────────── HTTP

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const payload = type.startsWith('application/json') ? JSON.stringify(body) : body
  res.writeHead(code, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  })
  res.end(payload)
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  if (!chunks.length) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return {} }
}

function stateOf(store) {
  const cfg = store.getConfig()
  return {
    config: {
      enabled: cfg.enabled,
      ups: cfg.ups,
      bands: cfg.bands,
      bandsAuto: cfg.bandsAuto,
      refreshEnabled: cfg.refreshEnabled,
      refreshTimes: cfg.refreshTimes,
      maxPerDay: cfg.maxPerDay,
      minCoverage: cfg.minCoverage,
      backfillDays: cfg.backfillDays,
      keepRawDays: cfg.keepRawDays,
      autoCleanup: cfg.autoCleanup,
      chartDays: cfg.chartDays,
      calibrateDays: cfg.calibrateDays,
      alpha: cfg.alpha,
      decay: cfg.decay,
      gain: cfg.gain,
      smoothDays: cfg.smoothDays,
      model: cfg.model,
      marketContext: cfg.marketContext,
      useModel: cfg.useModel,
      modelProvider: cfg.modelProvider,
      modelId: cfg.modelId,
      modelMaxTokens: cfg.modelMaxTokens,
      modelTimeoutMs: cfg.modelTimeoutMs,
      transcribeEnabled: cfg.transcribeEnabled,
      transcribeMaxMinutes: cfg.transcribeMaxMinutes,
    },
    series: store.series(Math.max(5, Number(cfg.chartDays) || 60)),
    counts: store.counts(),
    last: LAST,
    busy: { backfill: BACKFILL.running, refreshing: REFRESHING, running: taskRunning() },
    storage: store.mode,
    version: VERSION,
  }
}

// ─────────────────────────────────────────────────────────────── 定时

/** 找出「现在应该跑的那一档」：最近一个已到点的刷新时间（补跑也走这里） */
export function dueSlot(cfg, now) {
  const times = (Array.isArray(cfg.refreshTimes) ? cfg.refreshTimes : ['09:30', '21:30'])
    .filter((t) => /^\d{1,2}:\d{2}$/.test(t))
    .sort()
  const hhmm = cnHhmm(now)
  let due = ''
  for (const t of times) if (t <= hhmm) due = t
  return due
}

function dueSlots(cfg, now) {
  const times = Array.isArray(cfg.refreshTimes) ? cfg.refreshTimes : ['09:30', '21:30']
  const hhmm = cnHhmm(now)
  return times.filter((t) => t === hhmm)
}

function startTimer(store) {
  const tick = async () => {
    try {
      const cfg = store.getConfig()
      if (!cfg.enabled || !cfg.refreshEnabled) return
      const now = new Date()
      const day = cnToday()
      const due = dueSlot(cfg, now)
      if (!due) return
      // 关键：按「最近一个已到点的时间」判断，30 秒轮询就算跳过整分钟也会补跑；
      // 跨天自动失效（day 变了就重新算），重启后也不重复跑同一档。
      const last = cfg.lastRefresh || {}
      if (last.day === day && last.slot === due) return
      // 已经有任务在跑（多半就是这一档在采）：安静跳过，别每 30 秒刷一行日志
      if (taskRunning()) return
      log(`定时刷新 ${day} ${due}${last.day === day ? '' : '（补跑）'}`)
      // 档位记账在 refresh() 成功之后统一做：手动点的刷新也算这一档跑过了
      const r = await withTask('refresh', () => refresh(store))
      if (r.busy || r.ok === false) log(`定时刷新没跑成：${r.error || r.message || '正忙'}（下轮重试）`)
    } catch (err) {
      log('定时刷新失败：' + (err?.message ?? err))
    }
  }
  const timer = setInterval(tick, 30 * 1000)
  if (timer.unref) timer.unref()
  return timer
}

// ─────────────────────────────────────────────────────────────── 插件入口

export function mountRoutes(ctx) {
    const store = new Store()
    try {
      const llm = (typeof ctx.get === 'function' ? ctx.get('llm') : null) || ctx.llm
      if (llm && typeof llm.stream === 'function') LLM = llm
    } catch (err) {
      LLM_ERR = String(err?.message ?? err)
    }
    const readPanel = () => {
      try { return fs.readFileSync(new URL('./panel.js', import.meta.url), 'utf8') } catch (err) {
        logErr('panel.js 读不到：' + (err?.message ?? err))
        return ''
      }
    }

    const LIVE = { disposed: false }
    // 本实例专属的准入：失活 503、忙 409
    const run = (name, fn) => withTask(name, fn, { alive: () => !LIVE.disposed })
    const disposers = []
    const register = (route) => {
      const d = ctx.webServer.register(route)
      disposers.push(d)
      return d
    }

    register({
      kind: 'exact',
      path: PANEL_JS,
      handler: (req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(readPanel())
      },
    })

    register({
      kind: 'prefix',
      path: ROUTE_BASE,
      handler: async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1')
        const p = url.pathname.slice(ROUTE_BASE.length) || '/'
        // 已经被重载掉的旧实例：迟到的写请求直接拒，别让它跟新实例一起改库
        if (LIVE.disposed && req.method !== 'GET') {
          return send(res, 503, { ok: false, error: '插件已重载，刷新一下面板再试' })
        }
        try {
          if (req.method === 'GET' && (p === '/' || p === '/state')) return send(res, 200, stateOf(store))

          if (req.method === 'GET' && p === '/env') return send(res, 200, await cliEnv())

          if (req.method === 'GET' && p === '/models') return send(res, 200, await listModelCatalog())

          if (req.method === 'GET' && p === '/search') {
            const q = (url.searchParams.get('q') || '').trim()
            if (!q) return send(res, 400, { ok: false, error: '缺少 q' })
            const items = await searchUps(q)
            return send(res, 200, { ok: true, items })
          }

          if (req.method === 'GET' && p === '/qr') {
            if (!QR_CACHE.path || !fs.existsSync(QR_CACHE.path)) return send(res, 404, { ok: false, error: '没有二维码' })
            const buf = fs.readFileSync(QR_CACHE.path)
            return send(res, 200, buf, 'image/png')
          }

          if (req.method === 'POST' && p === '/login/start') return send(res, 200, await loginStart())

          if (req.method === 'GET' && p === '/login/status') {
            const wait = Number(url.searchParams.get('wait') || 0)
            return send(res, 200, await loginStatus(wait))
          }

          if (req.method === 'POST' && p === '/install-cli') {
            // 先自检：已经装好就直接返回，别去动用户的工具链
            const before = await cliEnv()
            if (before.cli) {
              return send(res, 200, { ok: true, already: true, message: 'bili CLI 已经可用', env: before })
            }
            const log = []
            const tryCmd = async (cmd, args) => {
              try {
                const { stdout } = await execFileP(cmd, args, { timeout: 180000, maxBuffer: 8 * 1024 * 1024 })
                log.push(`${cmd} ${args.join(' ')} → ok`)
                return true
              } catch (err) {
                log.push(`${cmd} ${args.join(' ')} → ${String(err?.message ?? err).slice(0, 120)}`)
                return false
              }
            }
            if (await tryCmd('uv', ['tool', 'install', 'bili-agent'])) {
              return send(res, 200, { ok: true, log, env: await cliEnv() })
            }
            if (await tryCmd('pipx', ['install', 'bili-agent'])) return send(res, 200, { ok: true, log })
            const ok3 = await tryCmd('python3', ['-m', 'pip', 'install', '--user', 'bili-agent'])
            return send(res, 200, { ok: ok3, log, env: await cliEnv() })
          }

          if (req.method === 'POST' && p === '/config') {
            const patch = await readBody(req) || {}
            // 配置写也进同一把锁：任务在跑的时候改口径，会让这一轮的采集/打分前后不一致
            const r = await run('config', async () => {
              // 灵敏度只有 0.2~5 有用，超范围的值存进去也只会被夹到 5，不如当场夹好
              if (patch.gain !== undefined) {
                const g = Math.max(0.2, Math.min(5, Number(patch.gain) || 1.5))
                if (g !== Number(patch.gain)) log(`灵敏度 ${patch.gain} 超出 0.2–5，已按 ${g} 保存`)
                patch.gain = g
              }
              const next = store.setConfig(patch)
              // 改了区间阈值就顺手重算档位，别让库里的 band 和曲线上的虚线打架
              let days = 0
              if (patch.bands) { try { days = aggregateStore(store) } catch (err) { logErr('改阈值后重算失败：' + (err?.message ?? err)) } }
              return { ok: true, config: next, days }
            })
            if (r.busy || r.dead) return send(res, codeOf(r), r)
            return send(res, 200, { ...r, state: r.days ? stateOf(store) : undefined })
          }

          if (req.method === 'POST' && p === '/refresh') {
            const body = await readBody(req)
            const r = await run('refresh', () => refresh(store, { demo: !!body.demo }))
            if (r.busy || r.dead) return send(res, codeOf(r), r)
            return send(res, 200, { ok: !!r.ok, last: r, state: stateOf(store) })
          }

          if (req.method === 'POST' && p === '/backfill') {
            const body = await readBody(req)
            const r = await run('backfill', () => backfill(store, body.days))
            return send(res, codeOf(r), { ...r, state: stateOf(store) })
          }

          if (req.method === 'GET' && p === '/logs') {
            const since = Number(url.searchParams.get('since') || 0)
            const from = Number.isFinite(since) && since > 0 ? LOGS.filter((x) => Date.parse(x.t) > since) : LOGS
            return send(res, 200, { ok: true, logs: from.slice(-200) })
          }

          if (req.method === 'GET' && p === '/backfill/status') {
            return send(res, 200, { ok: true, ...BACKFILL, last: LAST })
          }

          if (req.method === 'POST' && p === '/prune-old') {
            const body = await readBody(req)
            const n = Math.max(1, Number(body.days || store.getConfig().backfillDays || 30))
            const r = await run('prune', async () => {
              const out = trimWindow(store, n)
              const days = aggregateStore(store)
              if (body.saveWindow) store.setConfig({ backfillDays: n })
              log(`清理旧数据：早于 ${out.cutoff} 删 ${out.removed} 条，超量删 ${out.trimmed} 条，剩 ${store.counts().videos} 条`)
              return { ok: true, ...out, days }
            })
            return send(res, codeOf(r), { ...r, counts: store.counts(), state: stateOf(store) })
          }

          if (req.method === 'POST' && p === '/purge-demo') {
            const r = await run('purge', async () => {
              const removed = store.purgeDemo()
              const days = aggregateStore(store)
              log(`手动清演示数据：${removed} 条`)
              return { ok: true, removed, days }
            })
            return send(res, codeOf(r), { ...r, state: stateOf(store) })
          }

          if (req.method === 'POST' && p === '/cleanup') {
            const body = await readBody(req)
            const keep = Number(body.keepRawDays ?? store.getConfig().keepRawDays ?? 7)
            const r = await run('cleanup', async () => ({ ok: true, ...store.cleanup(keep) }))
            return send(res, codeOf(r), { ...r, counts: store.counts() })
          }

          if (req.method === 'POST' && p === '/reload') {
            // 重载会拆路由、换整份实例，全程占锁：中途不许别的任务插进来
            const r = await run('reload', async () => {
              try {
                const old = INSTANCE
                // 先拆旧路由再挂新路由，否则会撞 duplicate exact route
                try { old?.dispose() } catch { /* 旧实例收摊失败也继续 */ }
                const mod = await import(`./index.js?v=${Date.now()}`)
                const inst = mod.mountRoutes(ctx)
                INSTANCE = inst
                // 重载出来的实例也要挂到 ctx 上：否则宿主再重载时它不会被拆，留下一套重复路由
                ctx.effect(() => () => { try { inst.dispose() } catch { /* 收摊 */ } }, 'bili-vix: 热重载实例')
                return { ok: true, version: mod.default?.version || '', message: '已重载插件' }
              } catch (err) {
                logErr('热重载失败：' + (err?.message ?? err))
                return { ok: false, error: String(err?.message ?? err) }
              }
            })
            return send(res, codeOf(r), r)
          }

          if (req.method === 'POST' && p === '/backfill-new') {
            const body = await readBody(req)
            const days = Number(body.days || store.getConfig().backfillDays || 30)
            const r = await run('backfill-new', () => backfillNewUps(store, { days, uid: body.uid ? String(body.uid) : '' }))
            return send(res, codeOf(r), { ok: !!r.ok, ...r })
          }

          if (req.method === 'POST' && p === '/refetch') {
            const body = await readBody(req)
            const r = await run('refetch', () => refetchAll(store, { days: Number(body.days) || 7 }))
            return send(res, codeOf(r), { ...r, state: stateOf(store) })
          }

          if (req.method === 'POST' && p === '/refill-text') {
            const body = await readBody(req)
            const r = await run('refill-text', async () => {
              const out = await refillText(store, { limit: Number(body.limit) || 80 })
              // 只重算刚补到文本的那几条（定向重算），别动全库
              const scored = out.filledIds?.length
                ? await scoreStore(store, { only: out.filledIds })
                : { scored: 0 }
              const days = aggregateStore(store)
              return { ok: true, ...out, scored: scored.scored, days }
            })
            return send(res, codeOf(r), { ...r, state: stateOf(store) })
          }

          if (req.method === 'POST' && p === '/rescore') {
            // 强制重打分：按当前文本（含后补的字幕/评论）重算；
            // 不再整表删分数——原文已清理、重抓也没拿到的，保留旧分，避免退化成只看标题
            const r = await run('rescore', async () => {
              const scored = await scoreStore(store, { mode: 'force' })
              const days = aggregateStore(store)
              log(`重打分完成：${scored.scored} 条，模型命中 ${scored.modelHits || 0}，保留旧分 ${scored.kept || 0}`)
              return { ok: true, scored, days }
            })
            return send(res, codeOf(r), { ...r, state: stateOf(store) })
          }

          if (req.method === 'POST' && p === '/redraw') {
            const body = await readBody(req)
            const r = await run('redraw', async () => {
              // 配置和重绘必须在同一个临界区：忙的时候连配置都不许写，否则 409 了还留下改动
              if (body.chartDays) store.setConfig({ chartDays: Number(body.chartDays) })
              await primeCalendar(store)
              const out = redraw(store)
              return { ok: true, ...out }
            })
            return send(res, codeOf(r), { ...r, state: stateOf(store) })
          }

          if (req.method === 'POST' && p === '/calibrate') {
            const body = await readBody(req)
            const days = Number(body.days || store.getConfig().calibrateDays || 180)
            const r = await run('calibrate', () => calibrate(store, days))
            if (r.busy || r.dead) return send(res, codeOf(r), r)
            if (body.apply) store.setConfig({ bands: r.bands, bandsAuto: true, calibrateDays: days })
            return send(res, 200, { ok: true, ...r, state: stateOf(store) })
          }

          return send(res, 404, { ok: false, error: `unknown ${req.method} ${p}` })
        } catch (err) {
          return send(res, 500, { ok: false, error: String(err?.message ?? err) })
        }
      },
    })

    ctx.effect(() => ctx.webServer.tapIndex((html) => {
      if (html.includes(PANEL_JS)) return html
      const tag = `<script defer src="${PANEL_JS}"></script>`
      return html.includes('</body>') ? html.replace('</body>', tag + '</body>') : html + tag
    }), 'bili-vix: 注入面板脚本')

    const timer = startTimer(store)

    if (store.counts().days === 0) {
      run('refresh', () => refresh(store, { demo: true }))
        .catch((err) => log('首启演示数据失败：' + (err?.message ?? err)))
    }

    log(`已挂载：dir=${STATE_DIR} storage=${store.mode} v=${VERSION}`)

    let disposed = false
    const instance = {
      store,
      dispose() {
        if (disposed) return
        disposed = true
        LIVE.disposed = true
        clearInterval(timer)
        for (const d of disposers) { try { d() } catch { /* 收摊 */ } }
      },
    }
    // 认领「当前实例」：每次挂载都要把自己写进所属模块，热重载时才拆得到正确的那个。
    // 少了这一句，重载出来的模块里 INSTANCE 还是 null，第二次重载就会先不拆旧、再注册一套新路由。
    INSTANCE = instance
    return instance
}

/** 模块热重载：换一份新模块实例，不重启 DSH */
let INSTANCE = null
export default {
  name: PLUGIN_NAME,
  version: VERSION,
  inject: ['webServer'],
  apply(ctx) {
    // 闭包抓住这一份实例：不能用模块级 INSTANCE，否则热重载后收摊会拆错对象
    const inst = mountRoutes(ctx)
    INSTANCE = inst
    logLine('info', `插件已挂载 v=${VERSION}`)

    ctx.effect(() => () => { try { inst.dispose() } catch { /* 收摊 */ } }, 'bili-vix: 收摊')
  },
}
