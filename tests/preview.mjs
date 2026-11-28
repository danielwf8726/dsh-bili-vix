/**
 * 面板预览：起一个只服务插件路由的本地服务 + 一个空白页，方便截图看 UI。
 *   node dsh-bili-vix/tests/preview.mjs [port]
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'bvx-preview-'))
process.on('exit', () => { try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch { /* 忽略 */ } })

process.env.DSH_HOME = tmpHome

const plugin = (await import('../index.js')).default
const routes = []
const ctx = {
  effect(fn) { const d = fn(); return d },
  webServer: {
    register(route) { routes.push(route); return () => {} },
    tapIndex(fn) { return fn('') },
  },
}
plugin.apply(ctx)
await new Promise((r) => setTimeout(r, 1200))

const PAGE = `<!doctype html><html><meta charset="utf-8">
<body style="margin:0;height:100vh;background:#f4f6fb;font-family:-apple-system">
<div style="padding:24px;color:#8894ad;font:13px -apple-system">DSH 页面底色示意（真实环境里下面是会话区）</div>
<script src="/dsh-bili-vix/panel.js"></script>
<script>
  // ?settings=1 → 自动打开设置，方便截图
  if (location.search.includes('fake=1')) {
    setTimeout(() => {
      const body = document.querySelector('#bili-vix-panel .bvx-body')
      const box = document.createElement('div')
      box.className = 'bvx-resbox'
      const head = document.createElement('div')
      head.className = 'bvx-row bvx-reshead'
      head.innerHTML = '<span class="bvx-tag">找到 8 个</span><button class="bvx-btn2">收起</button>'
      box.appendChild(head)
      for (let i = 1; i <= 8; i++) {
        const r = document.createElement('div')
        r.className = 'bvx-res'
        r.innerHTML = '<span class="n">示例UP' + i + '</span><span class="bvx-tag">' + i + '.0万粉</span><button class="bvx-btn2">加入</button>'
        box.appendChild(r)
      }
      body.appendChild(box)
    }, 1500)
  }
  if (location.search.includes('settings=1')) {
    setTimeout(() => {
      const b = Array.from(document.querySelectorAll('#bili-vix-panel .bvx-btn')).find((x) => x.title === '设置')
      if (b) b.click()
    }, 1200)
  }
</script>
</body></html>`

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(PAGE)
    return
  }
  const route = routes.find((r) =>
    r.kind === 'exact' ? r.path === url.pathname : url.pathname.startsWith(r.path))
  if (!route) { res.writeHead(404); res.end('nf'); return }
  route.handler(req, res)
})
const port = Number(process.argv[2] || 8799)
server.listen(port, '127.0.0.1', () => console.log(`preview http://127.0.0.1:${port}/`))
setInterval(() => {}, 1000)
