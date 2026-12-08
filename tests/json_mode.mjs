/**
 * JSON 降级模式：评论能读到、按日裁剪真的落盘（换环境也不该改指数/改保留量）
 *   node dsh-bili-vix/tests/json_mode.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-json-'))
process.on('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ } })
process.env.DSH_HOME = home
process.env.BILI_VIX_STORAGE = 'json'

const m = await import('../index.js')
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const store = new m.Store()
check('强制 JSON 模式', store.mode === 'json', store.mode)
store.setConfig({ ups: [{ uid: '1', name: 'A', weight: 1 }], maxPerDay: 1 })

const mk = (bvid, hh) => ({
  bvid, mid: '1', uname: 'A', title: '标题' + bvid,
  pubdate: `2026-11-27T${hh}:00:00+08:00`, view: 1000, like_n: 10, coin: 1, fav: 1, reply: 1, danmaku: 1,
})
store.upsertVideo(mk('BVj1', '09'))
store.upsertVideo(mk('BVj2', '11'))
store.upsertText({ bvid: 'BVj1', subtitle: '突破新高加仓', comments: ['冲啊，利好', '看好，加仓'], cmState: 'ok' })
store.upsertText({ bvid: 'BVj2', subtitle: '恐慌跑路', comments: [], cmState: 'none' })

await m.scoreStore(store)
const sc = store.data.scores.BVj1
check('评论被真的读进打分（不是被 JSON.parse 丢掉）', Math.abs(sc.comment_pol) > 0, String(sc.comment_pol))
check('标题/字幕极性也在', Math.abs(sc.subtitle_pol) > 0 && Math.abs(sc.title_pol) >= 0, `${sc.subtitle_pol}/${sc.title_pol}`)

const days = m.aggregateStore(store)
check('能产出指数', days >= 1, String(days))
const removed = store.trimPerDay(1)
check('JSON 模式也执行按日裁剪', removed === 1, String(removed))

// 关机重开：读到的必须是落盘后的样子
const again = new m.Store()
check('重开后仍是 JSON 模式', again.mode === 'json')
check('裁剪结果已落盘', Object.keys(again.data.videos).length === 1, Object.keys(again.data.videos).join(','))
check('分数已落盘（只剩留下的那条）', Object.keys(again.data.scores).length === 1, Object.keys(again.data.scores).join(','))
const json = JSON.parse(fs.readFileSync(path.join(home, 'bili-vix', 'store.json'), 'utf8'))
check('store.json 里没有已删视频的残留',
  !json.videos.BVj1 && !json.scores.BVj1 && !json.texts.BVj1,
  Object.keys(json.videos).join(','))
check('文本状态也被持久化',
  Object.values(json.texts).every((t) => !!t.subState),
  JSON.stringify(Object.values(json.texts).map((t) => t.subState)))

// 评论专用归零在 JSON 模式同样成立（只改 comment_pol，其余不动）
const store2 = new m.Store()
store2.upsertText({ bvid: 'BVj2', comments: ['冲啊，利好，满仓'], cmState: 'ok' })
await m.scoreStore(store2)
const jb = JSON.parse(JSON.stringify(store2.data.scores.BVj2))
store2.upsertText({ bvid: 'BVj2', comments: [], cmState: 'ok' })
store2.upsertText({ bvid: 'BVj2', comments: [], cmState: 'ok' })
const rz = await m.scoreStore(store2)
const ja = store2.data.scores.BVj2
check('JSON：评论分归零', ja.comment_pol === 0 && rz.commentOnly === 1 && rz.normal === 0 && rz.scored === 1, JSON.stringify(rz))
check('JSON：只改评论分（含 text_sig）', Object.keys(jb).filter((k) => k !== 'comment_pol').every((k) => String(ja[k]) === String(jb[k])),
  JSON.stringify({ before: jb, after: ja }))
const persist = new m.Store()
check('JSON：重开后归零结果还在', (persist.data.scores.BVj2.comment_pol || 0) === 0)
check('JSON：归零标记落盘', (persist.data.meta.BVj2?.cm_zero_at || '') !== '')

// ── 两项评论缺陷完整 JSON 回归；只注册假路由，不创建 HTTP server ──
let active = store2
let llmCalls = 0
active.setConfig({ useModel: true, modelProvider: 'test', modelId: 'comment', refreshEnabled: false, ups: [] })
m.aggregateStore(active)
const mockMount = m.mountRoutes({
  get: () => ({ stream: () => { llmCalls += 1; return (async function* () { yield { type: 'text-delta', text: '{"polarity":42}' } })() } }),
  effect: () => {},
  webServer: { register: () => () => {}, tapIndex: () => () => {} },
})
mockMount.dispose()       // 注入假 LLM 后立即清掉定时器，不采集、不访问网络。
const snap = (bvid) => JSON.parse(JSON.stringify(active.data.scores[bvid]))
const sameOtherFields = (a, b) => Object.keys(a).filter((k) => k !== 'comment_pol').every((k) => String(a[k]) === String(b[k]))
const comments = ['冲啊，利好，满仓']
const oldDay = new Date(Date.now() - 40 * 86400e3 + 8 * 3600e3).toISOString().slice(0, 10)
const seed = async (bvid, subtitle = '突破新高加仓', pubdate = '2026-12-07T17:00:00+08:00') => {
  active.upsertVideo({ ...mk(bvid, '17'), mid: bvid, title: 't', pubdate })
  active.upsertText({ bvid, subtitle, comments, danmaku: subtitle ? ['冲啊'] : [], cmState: 'ok' })
  const r = await m.scoreStore(active)
  check(`${bvid}：评分基线来自实际输入`, r.normal === 1 && active.textMetaOf(bvid).score_sig === snap(bvid).text_sig)
  return snap(bvid)
}
const confirm = (bvid) => {
  active.upsertText({ bvid, comments: [], cmState: 'ok' })
  active.upsertText({ bvid, comments: [], cmState: 'ok' })
}
const idle = async (label) => {
  const calls = llmCalls
  const r = await m.scoreStore(active)
  check(`${label}：pending 零评分/零模型`, r.scored === 0 && r.normal === 0 && r.commentOnly === 0 && r.modelHits === 0 && llmCalls === calls, JSON.stringify(r))
}
for (const subtitle of ['', '突破新高加仓']) {
  for (const [idx, name] of ['pending', 'force', 'only'].entries()) {
    const bvid = `BVjsonInput${subtitle ? 'S' : 'C'}${idx}`
    await seed(bvid, subtitle)
    delete active.data.meta[bvid]   // 模拟尚无可靠分通道基线的旧 v2 记录。
    Object.assign(active.data.scores[bvid], { subtitle_pol: -37.25, arousal: 73.5 })
    const before = snap(bvid)
    check(`${bvid}：原模型是 LLM`, before.model === 'llm:test/comment')
    active.upsertText({ bvid, comments: [], cmState: 'ok' })
    await idle(`${bvid}：一次空`)
    active.upsertText({ bvid, comments: [], cmState: 'fail' })
    await idle(`${bvid}：一次空后失败`)
    check(`${bvid}：未确认不能抹分`, active.cmEmptyOf(bvid) === 1 && JSON.stringify(snap(bvid)) === JSON.stringify(before))
    active.upsertText({ bvid, comments: [], cmState: 'ok' })
    active.upsertText({ bvid, comments: ['失败响应的残片'], cmState: 'fail' })
    check(`${bvid}：确认后 fail 不撤销计数`, active.cmEmptyOf(bvid) === 2)
    const calls = llmCalls
    const opts = idx === 0 ? {} : idx === 1 ? { mode: 'force', only: [bvid] } : { only: [bvid] }
    const r = await m.scoreStore(active, opts)
    const after = snap(bvid)
    check(`${name}/${subtitle ? '保留字幕' : '零文本'}：commentOnly 独立计数`, r.commentOnly === 1 && r.normal === 0 && r.scored === 1 && r.zeroed === 1 && r.modelHits === 0 && llmCalls === calls)
    check(`${bvid}：完整 score 只改 comment_pol`, after.comment_pol === 0 && sameOtherFields(before, after))
    const meta = active.textMetaOf(bvid)
    check(`${bvid}：评分基线与已消费输入分离`, meta.score_sig === before.text_sig && meta.seen_sig !== before.text_sig && meta.score_noncm_sig === meta.seen_noncm_sig)
    await idle(bvid)
  }
}

// 任务21①：正常评分基线已是 S+空C，旧评论分尚保留；确认升级不依赖全文指纹变化。
for (const [idx, name] of ['pending', 'force', 'only'].entries()) {
  const bvid = `BVjsonConfirmLate${idx}`
  const original = await seed(bvid, '突破新高加仓', `${oldDay}T10:00:00+08:00`)
  active.cleanup(7)
  active.setSubtitle(bvid, '突破新高加仓', 'ok')
  const partial = await m.scoreStore(active)
  check(`JSON/${name}：正常补字幕保留未确认旧评论分`, partial.normal === 1 && snap(bvid).comment_pol === original.comment_pol && snap(bvid).text_sig !== original.text_sig)
  Object.assign(active.data.scores[bvid], { subtitle_pol: -37.25, arousal: 73.5 })
  const before = snap(bvid)
  check(`JSON/${name}：评分基线已吻合 S+空C`, active.textMetaOf(bvid).score_sig === before.text_sig && active.textMetaOf(bvid).seen_sig === before.text_sig && before.model === 'llm:test/comment')
  active.upsertText({ bvid, comments: [], cmState: 'ok' })
  await idle(`JSON/${name}：空文本基线仅一次确认`)
  check(`JSON/${name}：一次空不能清旧分`, active.cmEmptyOf(bvid) === 1 && snap(bvid).comment_pol === before.comment_pol)
  active.upsertText({ bvid, comments: [], cmState: 'ok' })
  const calls = llmCalls
  const opts = idx === 0 ? {} : idx === 1 ? { mode: 'force', only: [bvid] } : { only: [bvid] }
  const result = await m.scoreStore(active, opts)
  check(`JSON/${name}：指纹不变的确认升级仍局部处理`, result.scored === 1 && result.normal === 0 && result.commentOnly === 1 && result.modelHits === 0 && llmCalls === calls)
  check(`JSON/${name}：完整 score 只改评论`, snap(bvid).comment_pol === 0 && sameOtherFields(before, snap(bvid)))
  await idle(`JSON/${name}：确认升级消费后`)
}

// 任务21②：不删 meta，只移除本轮快照字段，保留 0.7.31 的真实归零时间与计数。
const oldZeroAt = '2026-11-01T00:00:00.000Z'
for (const state of ['empty', 'reopen', 'already', 'no-marker', 'unversioned']) {
  const bvid = `BVjsonLegacyZero${state}`
  const original = await seed(bvid, '突破新高加仓', `${oldDay}T10:00:00+08:00`)
  active.data.scores[bvid].comment_pol = 0
  if (state === 'unversioned') active.data.scores[bvid].text_sig = '9:legacy-zero'
  const hasComments = state === 'already' || state === 'no-marker'
  if (!hasComments) active.data.texts[bvid] = { ...active.data.texts[bvid], subtitle: '', comments: [], danmaku: [], cmState: 'ok' }
  const meta = active.data.meta[bvid]
  Object.assign(meta, { cm_empty: hasComments ? 0 : 2, cm_zero_at: state === 'no-marker' ? null : oldZeroAt })
  for (const key of ['score_sig', 'score_noncm_sig', 'seen_sig', 'seen_noncm_sig']) delete meta[key]
  check(`JSON/${state}：旧 meta 时间/计数保留而新快照缺失`, active.data.meta[bvid] === meta && meta.cm_zero_at === (state === 'no-marker' ? null : oldZeroAt) && !meta.score_sig && !meta.seen_sig)
  if (state === 'reopen') {
    active.cleanup(7)
    active = new m.Store()
    check('JSON：旧归零清理重开不能猜旧评分基线', !active.textMetaOf(bvid).score_sig && active.textMetaOf(bvid).cm_zero_at === oldZeroAt)
  }
  const frozen = snap(bvid)
  if (!hasComments) {
    active.upsertText({ bvid, subtitle: '突破新高加仓', comments, danmaku: ['冲啊'], subState: 'ok', cmState: 'ok' })
    if (state !== 'unversioned') {
      const observed = active.textMetaOf(bvid)
      check(`JSON/${state}：恢复前保存空观察，不冒认字幕评分基线`, !observed.score_sig && !!observed.seen_sig && observed.seen_sig !== original.text_sig && observed.cm_zero_at === oldZeroAt && observed.cm_empty === 0)
    }
  }
  const calls = llmCalls
  const result = await m.scoreStore(active)
  const eligible = state !== 'no-marker' && state !== 'unversioned'
  if (eligible) {
    const recovered = snap(bvid)
    const consumed = active.textMetaOf(bvid)
    check(`JSON/${state}：旧原样评论恢复走 normal/LLM`, result.normal === 1 && result.commentOnly === 0 && result.modelHits === 1 && llmCalls === calls + 1 && recovered.comment_pol > 0 && recovered.text_sig === original.text_sig && recovered.model === original.model)
    check(`JSON/${state}：正常评分消费恢复观察且保留旧时间`, consumed.score_sig === original.text_sig && consumed.seen_sig === original.text_sig && consumed.cm_zero_at === oldZeroAt)
  } else check(`JSON/${state}：无归零标记/旧非版本指纹不自动补算`, result.scored === 0 && llmCalls === calls && JSON.stringify(snap(bvid)) === JSON.stringify(frozen))
  await idle(`JSON/${state}：恢复处理后`)
  const consumedMeta = { ...active.textMetaOf(bvid) }
  active.cleanup(7)
  active = new m.Store()
  check(`JSON/${state}：再次清理重开保留消费结果`, JSON.stringify(active.textMetaOf(bvid)) === JSON.stringify(consumedMeta))
  await idle(`JSON/${state}：再次清理重开后`)
}

const restoreId = 'BVjsonRestore'
const original = await seed(restoreId, '')
confirm(restoreId)
await m.scoreStore(active)
const consumed = { ...active.textMetaOf(restoreId) }
active.upsertText({ bvid: restoreId, comments, cmState: 'ok' })
check('JSON：非空评论重置计数但不删快照/时间', active.cmEmptyOf(restoreId) === 0 && active.textMetaOf(restoreId).seen_sig === consumed.seen_sig && active.textMetaOf(restoreId).cm_zero_at === consumed.cm_zero_at)
const restored = await m.scoreStore(active)
check('JSON：原样评论恢复必须补算', restored.normal === 1 && restored.commentOnly === 0 && snap(restoreId).comment_pol > 0 && snap(restoreId).text_sig === original.text_sig)
await idle('原样评论恢复后')

await seed('BVjsonFull')
const forceCalls = llmCalls
const fullForce = await m.scoreStore(active, { mode: 'force', only: ['BVjsonFull'] })
check('JSON：完整原文 force 仍走 normal', fullForce.normal === 1 && fullForce.commentOnly === 0 && fullForce.modelHits === 1 && llmCalls === forceCalls + 1)

for (const channel of ['subtitle', 'title', 'title-empty', 'danmaku', 'simultaneous', 'untrusted']) {
  const bvid = `BVjsonChange${channel}`
  const before = await seed(bvid, channel === 'title-empty' ? '' : undefined)
  delete active.data.meta[bvid]
  if (channel === 'subtitle') active.setSubtitle(bvid, '跌停割肉恐慌跑路', 'ok')
  if (channel === 'title' || channel === 'title-empty') active.upsertVideo({ ...active.data.videos[bvid], title: '跌停恐慌' })
  if (channel === 'untrusted') {
    active.data.texts[bvid].subtitle = '跌停割肉恐慌跑路'
    active.captureScoreInput(bvid)
    check('JSON：已变输入不能冒认旧评分基线', !active.textMetaOf(bvid).score_sig)
  }
  active.upsertText({ bvid, comments: [], cmState: 'ok' })
  active.upsertText({ bvid, comments: [], cmState: 'ok',
    ...(channel === 'simultaneous' ? { subtitle: '跌停割肉恐慌跑路', subState: 'ok' } : {}),
    ...(channel === 'danmaku' ? { danmaku: ['跌停恐慌'] } : {}),
  })
  const calls = llmCalls
  const r = await m.scoreStore(active)
  const expectedHits = channel === 'title-empty' ? 0 : 1
  check(`JSON/${channel}：真实新输入不被归零吞掉`, r.normal === 1 && r.commentOnly === 0 && r.modelHits === expectedHits && llmCalls === calls + expectedHits && snap(bvid).text_sig !== before.text_sig && snap(bvid).comment_pol === 0)
  await idle(channel)
}
await seed('BVjsonLegacy')
active.data.scores.BVjsonLegacy.text_sig = '9:legacy'
active.setSubtitle('BVjsonLegacy', '跌停恐慌跑路', 'ok')
const legacy = snap('BVjsonLegacy')
await idle('旧非版本指纹')
check('JSON：旧非版本 sig 完整冻结', JSON.stringify(snap('BVjsonLegacy')) === JSON.stringify(legacy))

await seed('BVjsonScopeA')
await seed('BVjsonScopeB')
confirm('BVjsonScopeA')
confirm('BVjsonScopeB')
const outOfScope = snap('BVjsonScopeB')
const scopeMeta = JSON.stringify(active.data.meta)
const empty = await m.scoreStore(active, { mode: 'force', only: [] })
check('JSON：empty only 零评分/零元数据写', empty.scored === 0 && empty.kept === 0 && JSON.stringify(active.data.meta) === scopeMeta)
const scoped = await m.scoreStore(active, { only: ['BVjsonScopeA'] })
check('JSON：nonempty only 严格范围', scoped.normal === 0 && scoped.commentOnly === 1 && JSON.stringify(snap('BVjsonScopeB')) === JSON.stringify(outOfScope))
await m.scoreStore(active)

for (const subtitle of ['', '突破新高加仓']) {
  const bvid = `BVjsonCleanup${subtitle ? 'S' : 'C'}`
  await seed(bvid, subtitle, `${oldDay}T10:00:00+08:00`)
  confirm(bvid)
  await m.scoreStore(active)
}
const cleanedMeta = Object.fromEntries(['BVjsonCleanupS', 'BVjsonCleanupC'].map((bvid) => [bvid, { ...active.textMetaOf(bvid) }]))
active.cleanup(7)
check('JSON：cleanup 已清掉两种原文', !active.textsOf('BVjsonCleanupS') && !active.textsOf('BVjsonCleanupC'))
await idle('cleanup 后')
active = new m.Store()
for (const [bvid, meta] of Object.entries(cleanedMeta)) check(`${bvid}：重开保留全部元数据`, JSON.stringify(active.textMetaOf(bvid)) === JSON.stringify(meta))
await idle('cleanup 重开后')
const reopenedCalls = llmCalls
active.upsertText({ bvid: 'BVjsonCleanupC', comments, cmState: 'ok' })
const reopenedScore = await m.scoreStore(active)
check('JSON：cleanup 重开后原评论恢复仍补算', reopenedScore.normal === 1 && reopenedScore.commentOnly === 0 && snap('BVjsonCleanupC').comment_pol > 0 && llmCalls === reopenedCalls)

// 全记录删除/trim 按原生命周期清掉新元数据。
active.deleteVideo('BVjsonScopeA')
check('JSON：全记录删除同步删快照', !active.data.meta.BVjsonScopeA)
for (const [bvid, hh] of [['BVjsonTrimOld', '09'], ['BVjsonTrimNew', '11']]) {
  active.upsertVideo({ ...mk(bvid, hh), mid: 'trim-only' })
  active.upsertText({ bvid, comments, cmState: 'ok' })
}
await m.scoreStore(active)
active.trimPerDay(1)
check('JSON：trim 清新元数据而保留活记录', !active.data.meta.BVjsonTrimOld && !!active.data.meta.BVjsonTrimNew)

// 旧 JSON 计数迁移只补缺项，不替换已有独立计数/快照；写的是已有临时 store.json。
active.data.texts.BVjsonMigration = { bvid: 'BVjsonMigration', subtitle: '', comments: [], cmEmpty: 1, cmState: 'ok' }
active.data.texts.BVjsonScopeB = { bvid: 'BVjsonScopeB', comments: [], cmEmpty: 9, cmState: 'ok' }
const scopeSnapshot = { ...active.textMetaOf('BVjsonScopeB') }
active.flush()
active = new m.Store()
check('JSON：旧文本计数恢复不虚增', active.cmEmptyOf('BVjsonMigration') === 1)
check('JSON：独立元数据优先且快照保留', JSON.stringify(active.textMetaOf('BVjsonScopeB')) === JSON.stringify(scopeSnapshot))
// 去掉本测试专用孤立文本，保持恢复/重开检查只包含真实视频。
delete active.data.texts.BVjsonMigration
delete active.data.meta.BVjsonMigration
active.flush()

// 支持 SQLite 的环境再覆盖 JSON -> SQLite 恢复；没有新项目文件或新临时脚本。
const backup = JSON.parse(fs.readFileSync(active.jsonPath, 'utf8'))
process.env.BILI_VIX_STORAGE = 'sqlite'
const migrated = new m.Store()
if (migrated.mode === 'sqlite') {
  for (const [bvid, meta] of Object.entries(backup.meta)) {
    const restoredMeta = migrated.textMetaOf(bvid)
    check(`${bvid}：导入计数/时间/快照不丢不虚增`, Object.keys(meta).every((k) => String(restoredMeta[k]) === String(meta[k])))
  }
  const calls = llmCalls
  const imported = await m.scoreStore(migrated)
  check('SQLite 恢复不是新观察/不重复消费', imported.scored === 0 && imported.modelHits === 0 && llmCalls === calls, JSON.stringify(imported))
  migrated.db.close()
} else console.log('  SKIP JSON -> SQLite 恢复：当前 Node 不支持 node:sqlite')

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
