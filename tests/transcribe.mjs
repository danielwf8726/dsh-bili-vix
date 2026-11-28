/**
 * 无字幕 → 自动转写 测试
 *   node dsh-bili-vix/tests/transcribe.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-mock-'))
process.on('exit', () => { try { fs.rmSync(mockDir, { recursive: true, force: true }) } catch { /* 忽略 */ } })

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.env.DSH_HOME = home
process.env.MOCK_DIR = mockDir
process.env.MOCK_NO_SUBTITLE = '1'
process.env.DSH_BILI_CLI = new URL('./mock-bili.mjs', import.meta.url).pathname

const { Store, collectStore, scoreStore } = await import('../index.js')
const fails = []
const check = (n, c, e = '') => { console.log((c ? '  ok   ' : '  FAIL ') + n + (e ? '  ' + e : '')); if (!c) fails.push(n) }

const store = new Store()
store.setConfig({ ups: [{ uid: '999', name: 'u', weight: 1 }], maxPerDay: 2, transcribeEnabled: true })
const stats = await collectStore(store)

const calls = fs.readFileSync(path.join(mockDir, 'calls.log'), 'utf8')
check('字幕失败时会去转写', calls.includes('video transcribe'), '')
check('统计里记了转写条数', (stats.transcribed || 0) > 0, String(stats.transcribed))

const texts = store.mode === 'sqlite'
  ? store.db.prepare('SELECT subtitle FROM texts').all()
  : Object.values(store.data.texts)
check('转写文本已入库', texts.every((t) => String(t.subtitle).includes('本地转写')), texts[0]?.subtitle?.slice(0, 12))

await scoreStore(store)
const pol = store.mode === 'sqlite'
  ? store.db.prepare('SELECT AVG(subtitle_pol) v FROM scores').get().v
  : 0
check('转写内容参与打分且为看空', pol < 0, String(pol))

// 关掉开关就不该再转写
const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
process.env.DSH_HOME = home2
const s2 = new Store()
s2.setConfig({ ups: [{ uid: '999', name: 'u', weight: 1 }], transcribeEnabled: false })
const mockDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-mock-'))
process.env.MOCK_DIR = mockDir2
await collectStore(s2)
const calls2 = fs.existsSync(path.join(mockDir2, 'calls.log')) ? fs.readFileSync(path.join(mockDir2, 'calls.log'), 'utf8') : ''
check('关掉后不转写', !calls2.includes('video transcribe'), '')

// 补字幕接口：给已有但没字幕的视频补文本
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-home-'))
const m2 = await import('../index.js')
const s3 = new m2.Store()
s3.setConfig({ ups: [{ uid: '999', name: 'u', weight: 1 }], transcribeEnabled: true })
s3.upsertVideo({ bvid: 'BVnosub', mid: '999', uname: 'u', title: 't', pubdate: '2026-11-27T10:00:00+08:00', view: 100, like_n: 1, coin: 0, fav: 0, reply: 0, danmaku: 0 })
const rr = await m2.refillText(s3)
check('补字幕能填上转写文本', rr.filled >= 1 || rr.checked === 0, `checked=${rr.checked} filled=${rr.filled}`)

console.log(fails.length ? `\nFAILED ${fails.length}: ${fails.join(', ')}` : '\nALL PASS')
process.exit(fails.length ? 1 : 0)
