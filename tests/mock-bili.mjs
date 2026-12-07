#!/usr/bin/env node
/**
 * 假 bili CLI：给测试用。行为由 MOCK_DIR 里的 counter 决定。
 * 支持：--version / auth status / search user / user videos / video subtitle / comment list
 */
import fs from 'node:fs'
import { mockDay } from './_dates.mjs'
import path from 'node:path'

const dir = process.env.MOCK_DIR || '/tmp/bvx-mock'
fs.mkdirSync(dir, { recursive: true })
const counterFile = path.join(dir, 'counter')
const callsFile = path.join(dir, 'calls.log')
const args = process.argv.slice(2)

fs.appendFileSync(callsFile, args.join(' ') + '\n')

const out = (data) => { process.stdout.write(JSON.stringify({ ok: true, data })); process.exit(0) }
const fail = (message) => { process.stdout.write(JSON.stringify({ ok: false, error: { message } })); process.exit(1) }

function main() {
if (args[0] === '--version') { process.stdout.write('bili 9.9.9-mock'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') out({ logged_in: true, name: 'mock-user' })
if (args[0] === 'auth' && args[1] === 'login') out({ qrcode_path: path.join(dir, 'qr.png') })
if (args[0] === 'search') {
  out({ items: [{ mid: 111, name: '巫师财经', fans: 4459000, videos: 132, sign: 'mock' }] })
}
if (args[0] === 'video' && args[1] === 'subtitle') {
  // MOCK_NO_SUBTITLE=1 时模拟「没有字幕」，好测转写兜底
  if (process.env.MOCK_NO_SUBTITLE === '1') return out({ available: [], body: '' })
  return out({ body: '突破新高，加仓干' })
}
if (args[0] === 'video' && args[1] === 'transcribe') return out({ body: '跌停割肉，恐慌跑路，本地转写' })
if (args[0] === 'comment' && args[1] === 'list') out({ items: [{ content: '冲啊，利好' }, { content: '跌停割肉' }] })
if (args[0] === 'user' && args[1] === 'videos') {
  const n = Number(fs.existsSync(counterFile) ? fs.readFileSync(counterFile, 'utf8') : '0') + 1
  fs.writeFileSync(counterFile, String(n))
  const day = mockDay()
  const mk = (bvid, hh, play) => ({ bvid, title: '标题' + bvid, pubdate: Date.parse(`${day}T${hh}:00:00+08:00`) / 1000, play, like: 100, coin: 10, favorite: 5, reply: 20, danmaku: 60 })
  // 翻页：第 2 页给一段更早的（用于测补历史）
  const pageIdx = Number((args[args.indexOf('--page') + 1]) || '1')
  if (pageIdx >= 2) {
    const older = []
    for (let i = 0; i < 4; i += 1) {
      const d = new Date(Date.now() - (i + 5) * 86400e3)
      older.push({
        bvid: `BVold${String(i).padStart(4, '0')}`,
        title: '旧视频' + i,
        pubdate: Math.floor(d.getTime() / 1000),
        play: 800, like: 40, coin: 4, favorite: 2, reply: 8, danmaku: 20,
      })
    }
    return out({ videos: older, page: pageIdx })
  }
  const scenario1 = [mk('BVmock0001', '10', 1000), mk('BVmock0002', '12', 2000), mk('BVmock0003', '20', 3000)]
  const scenario2 = [mk('BVmock0002', '12', 2100), mk('BVmock0003', '20', 3100), mk('BVmock0004', '19', 4000), mk('BVmock0005', '21', 5000)]
  out({ videos: n === 1 ? scenario1 : scenario2, page: 1 })
}
fail('mock 不支持：' + args.join(' '))
}
main()
