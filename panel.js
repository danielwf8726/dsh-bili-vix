/**
 * dsh-bili-vix · 浏览器半端（右下角可折叠小窗）
 * ----------------------------------------------------------------------------
 * 结构：头部（数值/档位/刷新/设置/折叠）→ 曲线 → 设置（环境/UP/区间/刷新/数据）
 * 不依赖 React：注入 script 即可用。
 */
(function () {
  const API = '/api/bili-vix'
  // 面板是从磁盘实时读的，服务端要重启才会换；版本对不上就提示重启，别再让按钮 404
  const PANEL_MIN_SERVER = '0.7.23'
  const verNum = (v) => String(v).split('.').map((x) => Number(x) || 0)
  const verLess = (a, b) => {
    const x = verNum(a); const y = verNum(b)
    for (let i = 0; i < 3; i += 1) {
      if ((x[i] || 0) < (y[i] || 0)) return true
      if ((x[i] || 0) > (y[i] || 0)) return false
    }
    return false
  }
  const KEY = 'bili-vix:collapsed'
  if (document.getElementById('bili-vix-panel')) return

  // 主题令牌：优先吃 DSH 宿主的 --dsw-alias-* CSS 变量，硬编码色仅作 fallback
  const T = {
    bg:      'var(--dsw-alias-bg-layer-1, rgba(15,20,32,.97))',
    bg2:     'var(--dsw-alias-bg-layer-2, #0b1220)',
    bg3:     'var(--dsw-alias-bg-module-platform, #0d1524)',
    dlg:     'var(--dsw-alias-bg-layer-2, #111a2b)',
    fg:      'var(--dsw-alias-label-primary, #e8eefc)',
    fg2:     'var(--dsw-alias-label-secondary, #8fa2c4)',
    fg3:     'var(--dsw-alias-label-tertiary, #6f7f9c)',
    border:  'var(--dsw-alias-border-l2, #24304a)',
    border2: 'var(--dsw-alias-border-l1, #1d273c)',
    hover:   'var(--dsw-alias-interactive-bg-hover, #1d273c)',
    btn:     'var(--dsw-alias-card-fill, #1d273c)',
    primary: 'var(--dsw-alias-state-business-primary, #2b6cf6)',
    err:     'var(--dsw-alias-state-error-primary, #ff8b7a)',
    info:    'var(--dsw-alias-link, #9fd0ff)',
    line:    'var(--dsw-alias-border-l3, #2a3550)',
  }
  const css = `
  #bili-vix-panel{position:fixed;left:16px;bottom:16px;width:510px;z-index:9998;
    background:${T.bg};color:${T.fg};border:1px solid ${T.border};border-radius:14px;
    box-shadow:0 10px 34px rgba(0,0,0,.45);font:13px/1.5 -apple-system,"PingFang SC",sans-serif;
    backdrop-filter:blur(10px);overflow:hidden;user-select:none}
  #bili-vix-panel.bvx-collapsed{width:294px}
  #bili-vix-panel .bvx-h{display:flex;align-items:center;gap:6px;padding:8px 10px;cursor:move}
  #bili-vix-panel .bvx-t{font-size:12px;color:${T.fg2}}
  #bili-vix-panel .bvx-v{font-weight:700;font-size:16px;min-width:42px;text-align:right}
  #bili-vix-panel .bvx-b{font-size:11px;padding:1px 7px;border-radius:9px;border:1px solid currentColor}
  #bili-vix-panel .bvx-sp{flex:1}
  #bili-vix-panel .bvx-btn{border:0;background:transparent;color:${T.fg2};cursor:pointer;font-size:13px;
    padding:2px 4px;border-radius:6px}
  #bili-vix-panel .bvx-btn:hover{background:${T.hover};color:${T.fg}}
  #bili-vix-panel .bvx-body{padding:0 10px 10px;max-height:80vh;overflow:auto}
  #bili-vix-panel.bvx-collapsed .bvx-body{display:none}
  #bili-vix-panel svg{display:block;width:100%;height:168px}
  #bili-vix-panel .bvx-f{display:flex;justify-content:space-between;font-size:11px;color:${T.fg3};margin-top:4px}
  #bili-vix-panel .bvx-sec{border-top:1px solid ${T.border2};margin-top:8px;padding-top:8px}
  #bili-vix-panel .bvx-h2{font-size:11px;color:${T.fg2};letter-spacing:.4px;margin:2px 0 6px}
  #bili-vix-panel input,#bili-vix-panel textarea,#bili-vix-panel select{
    background:${T.bg2};color:${T.fg};border:1px solid ${T.border};border-radius:7px;
    padding:4px 6px;font-size:12px;width:100%;box-sizing:border-box}
  #bili-vix-panel textarea{height:56px;font:12px/1.4 ui-monospace,Menlo,monospace;resize:vertical}
  #bili-vix-panel label{font-size:11px;color:${T.fg2};display:block;margin:6px 0 3px}
  #bili-vix-panel .bvx-row{display:flex;gap:6px;align-items:center}
  #bili-vix-panel .bvx-row>*{flex:1}
  #bili-vix-panel .bvx-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
  #bili-vix-panel .bvx-actions>*{flex:0 0 auto}
  #bili-vix-panel .bvx-btn2{border:0;border-radius:7px;padding:5px 8px;font-size:12px;cursor:pointer;
    background:${T.hover};color:${T.fg};white-space:nowrap;flex:none}
  #bili-vix-panel .bvx-btn2:hover{background:${T.hover}}
  #bili-vix-panel .bvx-p{background:${T.primary};color:var(--dsw-alias-label-primary-inverted, #fff)}
  #bili-vix-panel .bvx-btn2:disabled{opacity:.45;cursor:not-allowed}
  #bili-vix-panel .bvx-btn:disabled{opacity:.45;cursor:not-allowed}
  #bili-vix-panel .bvx-msg{font-size:11px;color:${T.fg2};margin-top:6px;min-height:14px}
  #bili-vix-panel .bvx-up{display:flex;align-items:center;gap:6px;padding:3px 0;font-size:12px}
  #bili-vix-panel .bvx-up .n{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #bili-vix-panel .bvx-res{font-size:12px;padding:4px 0;display:flex;gap:6px;align-items:center}
  #bili-vix-panel .bvx-res .n{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #bili-vix-panel .bvx-resbox{max-height:168px;overflow:auto;border:1px solid ${T.border2};
    border-radius:8px;padding:4px 6px;margin-top:6px;background:${T.bg3}}
  #bili-vix-panel .bvx-resbox:empty{display:none}
  #bili-vix-panel .bvx-reshead{position:sticky;top:-4px;background:${T.bg3};padding:2px 0 4px;z-index:1}
  #bvx-log{position:fixed;right:16px;bottom:16px;width:460px;height:280px;z-index:9999;
    background:${T.bg};border:1px solid ${T.border};border-radius:12px;display:none;
    flex-direction:column;box-shadow:0 10px 30px rgba(0,0,0,.5);font:12px/1.45 ui-monospace,Menlo,monospace}
  #bvx-log.on{display:flex}
  #bvx-log .h{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid ${T.border2};color:${T.fg2};cursor:move}
  #bvx-log .h .sp{flex:1}
  #bvx-log .h button{border:0;background:transparent;color:${T.fg2};cursor:pointer;font-size:12px}
  #bvx-log pre{flex:1;overflow:auto;margin:0;padding:8px 10px;color:${T.fg};white-space:pre-wrap;word-break:break-all}
  #bvx-log .e{color:${T.err}}
  #bvx-log .i{color:${T.info}}
  #bili-vix-panel .bvx-tip{position:absolute;pointer-events:none;display:none;z-index:2;
    background:${T.bg};border:1px solid ${T.line};border-radius:8px;padding:5px 8px;
    font-size:11px;color:${T.fg};white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.45)}
  #bili-vix-panel .bvx-qr{display:block;width:150px;height:150px;margin:6px auto;border-radius:8px}
  #bili-vix-panel .bvx-tag{font-size:10px;color:${T.fg3}}
  #bili-vix-panel .bvx-mask{position:absolute;inset:0;background:color-mix(in srgb, var(--dsw-alias-bg-base, #060a12) 72%, transparent);z-index:5;
    display:flex;align-items:center;justify-content:center;border-radius:14px}
  #bili-vix-panel .bvx-dlg{background:${T.dlg};border:1px solid ${T.line};border-radius:12px;
    padding:14px 16px;max-width:88%;box-shadow:0 12px 34px rgba(0,0,0,.55)}
  #bili-vix-panel .bvx-dlg .t{font-size:13px;font-weight:600;margin-bottom:6px}
  #bili-vix-panel .bvx-dlg .d{font-size:12px;color:${T.fg2};line-height:1.6}
  #bili-vix-panel .bvx-dlg .acts{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
  #bili-vix-panel .bvx-dlg .acts>*{flex:0 0 auto}
  `

  /** 长任务前弹窗确认：返回 Promise<boolean>。面板内的假模态，比 window.confirm 好看且不挡整个页面 */
  function askConfirm(title, detail, okText = '开始') {
    return new Promise((resolve) => {
      const mask = el('div', 'bvx-mask')
      const dlg = el('div', 'bvx-dlg')
      const t = el('div', 't', title)
      const d = el('div', 'd', detail)
      const acts = el('div', 'acts')
      const btnNo = el('button', 'bvx-btn2', '取消')
      const btnOk = el('button', 'bvx-btn2 bvx-p', okText)
      const close = (v) => { mask.remove(); resolve(v) }
      btnNo.addEventListener('click', () => close(false))
      btnOk.addEventListener('click', () => close(true))
      mask.addEventListener('click', (e) => { if (e.target === mask) close(false) })
      acts.append(btnNo, btnOk)
      dlg.append(t, d, acts)
      mask.append(dlg)
      root.append(mask)
      try { btnOk.focus() } catch { /* 忽略 */ }
    })
  }

  /** 让浮窗能拖：按住 header 移动，位置记在 localStorage */
  function makeDraggable(node, handle, key) {
    const saved = localStorage.getItem(key)
    if (saved) {
      try {
        const pos = JSON.parse(saved)
        if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
          node.style.left = `${pos.x}px`
          node.style.top = `${pos.y}px`
          node.style.right = 'auto'
          node.style.bottom = 'auto'
        }
      } catch { /* 忽略 */ }
    }
    let dragging = false
    handle.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('button')) return
      const r = node.getBoundingClientRect()
      const dx = e.clientX - r.left
      const dy = e.clientY - r.top
      dragging = true
      try { handle.setPointerCapture(e.pointerId) } catch { /* 忽略 */ }
      const move = (ev) => {
        if (!dragging) return
        const w = node.offsetWidth || 300
        const h = node.offsetHeight || 40
        const x = Math.max(0, Math.min(window.innerWidth - Math.min(w, 120), ev.clientX - dx))
        const y = Math.max(0, Math.min(window.innerHeight - Math.min(h, 40), ev.clientY - dy))
        node.style.left = `${x}px`
        node.style.top = `${y}px`
        node.style.right = 'auto'
        node.style.bottom = 'auto'
      }
      const up = () => {
        dragging = false
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', up)
        const r2 = node.getBoundingClientRect()
        localStorage.setItem(key, JSON.stringify({ x: Math.round(r2.left), y: Math.round(r2.top) }))
      }
      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', up)
    })
  }

  const el = (tag, cls, text) => {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }
  const COLOR = { 极度恐慌: '#e05a4a', 恐慌: '#e08b3a', 中性: '#93a3b8', 贪婪: '#38b06a', 极度贪婪: '#17a58a' }

  const root = el('div')
  root.id = 'bili-vix-panel'
  const style = document.createElement('style')
  style.textContent = css
  document.head.appendChild(style)

  const head = el('div', 'bvx-h')
  const title = el('div', 'bvx-t', '恐贪')
  const value = el('div', 'bvx-v', '--')
  const badge = el('div', 'bvx-b', '加载中')
  const spacer = el('div', 'bvx-sp')
  const btnRefresh = el('button', 'bvx-btn', '⟳')
  const btnGear = el('button', 'bvx-btn', '⚙')
  const btnFold = el('button', 'bvx-btn', '−')
  const btnLog = el('button', 'bvx-btn', '⌘')
  btnRefresh.title = '刷新（采集+分析）'
  btnGear.title = '设置'
  btnFold.title = '折叠'
  btnLog.title = '日志'

  const body = el('div', 'bvx-body')
  const chart = el('div')
  chart.style.position = 'relative'
  const tip = el('div', 'bvx-tip')
  const footer = el('div', 'bvx-f')
  const footL = el('div')
  const footR = el('div')
  footer.append(footL, footR)

  // ── 设置区
  const settings = el('div')
  settings.style.display = 'none'
  const msg = el('div', 'bvx-msg')

  // 环境
  const secEnv = el('div', 'bvx-sec')
  secEnv.append(el('div', 'bvx-h2', 'B站环境'))
  const envLine = el('div', 'bvx-tag', '检查中…')
  const envRow = el('div', 'bvx-row')
  const btnInstall = el('button', 'bvx-btn2', '装 CLI')
  const btnLogin = el('button', 'bvx-btn2', '扫码登录')
  const btnLoginState = el('button', 'bvx-btn2', '查登录')
  envRow.append(btnInstall, btnLogin, btnLoginState)
  const qrImg = el('img', 'bvx-qr')
  qrImg.style.display = 'none'
  secEnv.append(envLine, envRow, qrImg)

  // 模型
  const secModel = el('div', 'bvx-sec')
  secModel.append(el('div', 'bvx-h2', '打分模型（不选就用内置词典，零 token）'))
  const modelRow = el('div', 'bvx-row')
  const chkModel = el('input'); chkModel.type = 'checkbox'
  chkModel.style.flex = 'none'; chkModel.style.width = 'auto'
  const lbModel = el('span', 'bvx-tag', '用模型打分')
  modelRow.append(chkModel, lbModel)
  const selProvider = el('select')
  const selModel = el('select')
  const modelRow2 = el('div', 'bvx-row')
  const btnModels = el('button', 'bvx-btn2', '刷新模型')
  modelRow2.append(selProvider, selModel, btnModels)
  const ctxRow = el('div', 'bvx-row')
  const chkCtx = el('input'); chkCtx.type = 'checkbox'
  chkCtx.style.flex = 'none'; chkCtx.style.width = 'auto'
  ctxRow.append(chkCtx, el('span', 'bvx-tag', '结合沪深300当日走势校准情绪方向（涨日亢奋算贪婪，跌日算恐慌）'))
  const trRow = el('div', 'bvx-row')
  const chkTranscribe = el('input'); chkTranscribe.type = 'checkbox'
  chkTranscribe.style.flex = 'none'; chkTranscribe.style.width = 'auto'
  trRow.append(chkTranscribe, el('span', 'bvx-tag', '没字幕时自动语音转写（用 bili 的引擎，不烧模型 token）'))
  const trRow2 = el('div', 'bvx-row')
  const inTrMinutes = el('input'); inTrMinutes.type = 'number'; inTrMinutes.min = '1'; inTrMinutes.max = '120'
  trRow2.append(el('span', 'bvx-tag', '最长转写'), inTrMinutes, el('span', 'bvx-tag', '分钟'))
  const modelHint = el('div', 'bvx-tag', '勾上就用这个模型打全部，失败才回退词典')
  secModel.append(modelRow, modelRow2, ctxRow, trRow, trRow2, modelHint)

  // UP
  const secUps = el('div', 'bvx-sec')
  secUps.append(el('div', 'bvx-h2', '监听 UP（每行一个，权重）'))
  const upList = el('div')
  const upSearchRow = el('div', 'bvx-row')
  const inSearch = el('input')
  inSearch.placeholder = '搜 UP 昵称（离线模糊，不走模型）'
  const btnSearch = el('button', 'bvx-btn2', '搜索')
  upSearchRow.append(inSearch, btnSearch)
  const searchResult = el('div', 'bvx-resbox')
  const addRow = el('div', 'bvx-row')
  const inNewUid = el('input')
  inNewUid.placeholder = '+ UID'
  const inNewName = el('input')
  inNewName.placeholder = '名称'
  const btnAdd = el('button', 'bvx-btn2', '＋')
  addRow.append(inNewUid, inNewName, btnAdd)
  secUps.append(upList, upSearchRow, searchResult, addRow)

  // 区间
  const secBands = el('div', 'bvx-sec')
  secBands.append(el('div', 'bvx-h2', '区间阈值'))
  const bandRow = el('div', 'bvx-row')
  const bEF = el('input'); bEF.type = 'number'
  const bF = el('input'); bF.type = 'number'
  const bG = el('input'); bG.type = 'number'
  const bEG = el('input'); bEG.type = 'number'
  bEF.title = '极度恐慌'; bF.title = '恐慌'; bG.title = '贪婪'; bEG.title = '极度贪婪'
  for (const [inp, label] of [[bEF, '恐极'], [bF, '恐慌'], [bG, '贪婪'], [bEG, '贪极']]) {
    const cell = el('div')
    cell.append(el('div', 'bvx-tag', label), inp)
    bandRow.append(cell)
  }
  const calRow = el('div', 'bvx-row')
  const inCalDays = el('input'); inCalDays.type = 'number'; inCalDays.title = '回溯天数'
  inCalDays.placeholder = '回溯天数'
  const btnCal = el('button', 'bvx-btn2', '自动调区间')
  const calLb = el('span', 'bvx-tag', '回溯天数')
  calLb.style.flex = '0 0 auto'
  calRow.append(calLb, inCalDays, btnCal)
  const calOut = el('div', 'bvx-tag')
  secBands.append(bandRow, calRow, calOut)

  // 刷新
  const secRefresh = el('div', 'bvx-sec')
  secRefresh.append(el('div', 'bvx-h2', '定时刷新'))
  const rToggleRow = el('div', 'bvx-row')
  const chkRefresh = el('input'); chkRefresh.type = 'checkbox'
  chkRefresh.style.flex = 'none'; chkRefresh.style.width = 'auto'
  const lbToggle = el('span', 'bvx-tag', '启用定时')
  rToggleRow.append(chkRefresh, lbToggle)
  const timesBox = el('div')
  const addTimeRow = el('div', 'bvx-row')
  const btnAddTime = el('button', 'bvx-btn2', '＋ 时间')
  addTimeRow.append(btnAddTime)
  secRefresh.append(rToggleRow, timesBox, addTimeRow)

  // 数据（每行都带标签，别让人猜输入框是啥）
  const secData = el('div', 'bvx-sec')
  secData.append(el('div', 'bvx-h2', '数据'))

  function labeledRow(labelText, input, button, suffix) {
    const row = el('div', 'bvx-row')
    row.style.marginBottom = '6px'
    const lb = el('span', 'bvx-tag', labelText)
    lb.style.flex = '0 0 116px'
    lb.style.textAlign = 'right'
    row.append(lb, input)
    if (suffix) {
      const sf = el('span', 'bvx-tag', suffix)
      sf.style.flex = 'none'
      row.append(sf)
    }
    if (button) row.append(button)
    return row
  }

  const inMaxPerDay = el('input'); inMaxPerDay.type = 'number'; inMaxPerDay.min = '1'
  const inChartDays = el('input'); inChartDays.type = 'number'; inChartDays.min = '5'
  const inGain = el('input'); inGain.type = 'number'; inGain.step = '0.1'; inGain.min = '0.2'; inGain.max = '5'
  const inKeepRaw = el('input'); inKeepRaw.type = 'number'; inKeepRaw.min = '0'
  const inRefetchDays = el('input'); inRefetchDays.type = 'number'; inRefetchDays.min = '1'
  const inFillDays = el('input'); inFillDays.type = 'number'; inFillDays.min = '1'
  const inSmooth = el('input'); inSmooth.type = 'number'; inSmooth.min = '1'; inSmooth.max = '10'

  const btnRedraw = el('button', 'bvx-btn2', '重绘')
  const btnRefetch = el('button', 'bvx-btn2', '重新采集')
  const btnClean = el('button', 'bvx-btn2', '清理')
  const btnPrune = el('button', 'bvx-btn2', '清一次')

  const refetchStatus = el('div', 'bvx-tag', '')

  secData.append(
    labeledRow('每 UP 每交易日最多', inMaxPerDay, null, '条'),
    labeledRow('曲线展示天数', inChartDays, null, '天'),
    labeledRow('灵敏度 0.2–5', inGain, null, '倍'),
    labeledRow('平滑', inSmooth, null, '日'),
    labeledRow('原始文本保留', inKeepRaw, btnClean, '天'),
    labeledRow('采集窗口', inRefetchDays, btnPrune, '个交易日'),
  )
  const dataHint = el('div', 'bvx-tag', '清理：只删原文/字幕，分数和曲线留着；采集窗口＝只关注过去 N 个交易日：往回抓这些交易日，更早的记录跑完后自动删掉（保留窗口跟着它走）。')
  dataHint.style.marginTop = '2px'
  secData.append(dataHint)

  const saveRow = el('div')
  saveRow.style.marginTop = '8px'
  const btnSave = el('button', 'bvx-btn2 bvx-p', '保存')
  const btnBack = el('button', 'bvx-btn2', '返回')
  const btnReload = el('button', 'bvx-btn2', '重载插件')
  const btnRescore = el('button', 'bvx-btn2', '重打分')
  // （按钮统一在 actionsRow 里排）

  // 底部：保存 / 重打分 / 重绘 / 重新采集 / 重载 / 返回 同一行
  const actionsRow = el('div', 'bvx-actions')
  actionsRow.append(btnSave, btnRescore, btnRedraw, btnRefetch, btnReload, btnBack)
  const actionsHint = el('div', 'bvx-tag', '重绘：只按库里分数重算，不联网。重新采集：按「采集窗口 N 个交易日」重抓文本，再全量重打分。')
  actionsHint.style.marginTop = '6px'
  saveRow.append(actionsRow, refetchStatus, actionsHint)

  settings.append(secEnv, secModel, secUps, secBands, secRefresh, secData, saveRow, msg)
  chart.append(tip)
  body.append(chart, footer, settings)
  head.append(title, value, badge, spacer, btnLog, btnRefresh, btnGear, btnFold)
  root.append(head, body)
  document.body.appendChild(root)
  makeDraggable(root, head, 'bili-vix:pos')

  // 独立日志小窗
  const logWin = el('div')
  logWin.id = 'bvx-log'
  const logHead = el('div', 'h')
  const logTitle = el('span', '', '日志')
  const logSp = el('span', 'sp')
  const logCopy = el('button', '', '复制')
  const logClear = el('button', '', '清屏')
  const logClose = el('button', '', '×')
  logHead.append(logTitle, logSp, logCopy, logClear, logClose)
  const logPre = el('pre')
  logWin.append(logHead, logPre)
  document.body.appendChild(logWin)
  makeDraggable(logWin, logHead, 'bili-vix:logpos')

  let logCursor = 0
  let logOn = false
  // 后端时间戳是 UTC 的 ISO 串，直接切出来会显示成 UTC 时间；统一按东八区显示
  const CN_MS = 8 * 3600e3
  const hhmmss = (iso) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return String(iso ?? '').slice(11, 19)
    const t = new Date(d.getTime() + CN_MS)
    return [t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()]
      .map((n) => String(n).padStart(2, '0')).join(':')
  }
  const fmt = (x) => `${hhmmss(x.t)} ${x.msg}`

  async function pullLogs() {
    if (!logOn) return
    try {
      const r = await api('/logs' + (logCursor ? '?since=' + logCursor : ''))
      if (!r.ok) return
      for (const line of r.logs || []) {
        const d = document.createElement('span')
        d.className = line.level === 'error' ? 'e' : (line.level === 'model' ? 'i' : '')
        d.textContent = fmt(line) + '\n'
        logPre.appendChild(d)
        logCursor = Math.max(logCursor, Date.parse(line.t) || logCursor)
      }
      while (logPre.childNodes.length > 400) logPre.removeChild(logPre.firstChild)
      logPre.scrollTop = logPre.scrollHeight
    } catch { /* 忽略 */ }
  }
  setInterval(pullLogs, 2500)

  function toggleLog() {
    logOn = !logOn
    logWin.classList.toggle('on', logOn)
    if (logOn) pullLogs()
  }
  logClose.addEventListener('click', toggleLog)
  logClear.addEventListener('click', () => { logPre.innerHTML = '' })
  logCopy.addEventListener('click', () => {
    const text = Array.from(logPre.childNodes).map((n) => n.textContent).join('')
    navigator.clipboard?.writeText(text).catch(() => {})
  })

  // ── 状态
  let state = null
  let showSettings = false
  let env = null
  let draftUps = []
  let draftTimes = []
  let loginTimer = null
  let drawSeries = []
  let catalog = { providers: [] }
  let dirty = false   // 用户在设置里改过、还没保存 → 轮询不许覆盖表单
  // 未保存的草稿也存一份：面板重挂/页面刷新都不会把改到一半的配置弄丢
  const DRAFT_KEY = 'bili-vix-draft-v1'
  let draftTimer = 0
  function saveDraft() {
    clearTimeout(draftTimer)
    draftTimer = setTimeout(() => {
      try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(formPatch())) } catch { /* 隐私模式 */ }
    }, 250)
  }
  function readDraft() {
    try { const raw = sessionStorage.getItem(DRAFT_KEY); return raw ? JSON.parse(raw) : null } catch { return null }
  }
  function clearDraft() {
    clearTimeout(draftTimer)
    try { sessionStorage.removeItem(DRAFT_KEY) } catch { /* 忽略 */ }
  }

  if (localStorage.getItem(KEY) === '1') root.classList.add('bvx-collapsed')

  function toggleFold() {
    const next = !root.classList.contains('bvx-collapsed')
    root.classList.toggle('bvx-collapsed', next)
    localStorage.setItem(KEY, next ? '1' : '0')
  }

  async function api(p, opts) {
    const res = await fetch(API + p, { headers: { 'Content-Type': 'application/json' }, ...opts })
    return res.json()
  }

  // ── 曲线
  /** 显示层平滑：只影响画图，不改库里的原始值 */
  function smoothSeries(series, n) {
    const k = Math.max(1, Math.min(10, Number(n) || 1))
    if (k <= 1 || series.length < 2) return series
    const a = 2 / (k + 1)
    let ema = null
    return series.map((r) => {
      ema = ema == null ? r.value : ema + a * (r.value - ema)
      return { ...r, value: Math.round(ema * 100) / 100 }
    })
  }

  // 档位永远按「当前设置的阈值」算，别用库里可能过期的 band 字段
  function bandOfValue(v, bands) {
    const n = Number(v)
    if (!Number.isFinite(n)) return ''
    if (n < bands.extreme_fear) return '极度恐慌'
    if (n < bands.fear) return '恐慌'
    if (n <= bands.greed) return '中性'
    if (n <= bands.extreme_greed) return '贪婪'
    return '极度贪婪'
  }

  function svgFor(series, bands) {
    const W = 486, H = 168, padL = 30, padR = 8, padT = 10, padB = 18
    if (!series || !series.length) {
      return `<svg viewBox="0 0 ${W} ${H}"><text x="10" y="60" fill="#6f7f9c" font-size="11">还没有数据，点 ⟳</text></svg>`
    }
    const n = series.length
    const x = (i) => padL + ((W - padL - padR) * i) / Math.max(n - 1, 1)
    const y = (v) => padT + (H - padT - padB) * (1 - v / 100)
    let out = `<svg viewBox="0 0 ${W} ${H}">`
    const zones = [
      [0, bands.extreme_fear, '#e05a4a'],
      [bands.extreme_fear, bands.fear, '#e08b3a'],
      [bands.fear, bands.greed, '#93a3b8'],
      [bands.greed, bands.extreme_greed, '#38b06a'],
      [bands.extreme_greed, 100, '#17a58a'],
    ]
    for (const [lo, hi, c] of zones) {
      out += `<rect x="${padL}" y="${y(hi).toFixed(1)}" width="${(W - padL - padR).toFixed(1)}" height="${Math.abs(y(lo) - y(hi)).toFixed(1)}" fill="${c}" opacity="0.20"/>`
    }
    // 档位分界线：画出来才看得出「极度恐慌/恐慌/贪婪」在哪
    for (const [v, label, color] of [
      [bands.extreme_fear, '恐极', '#e05a4a'],
      [bands.fear, '恐慌', '#e08b3a'],
      [bands.greed, '贪婪', '#38b06a'],
      [bands.extreme_greed, '贪极', '#17a58a'],
    ]) {
      out += `<line x1="${padL}" y1="${y(v).toFixed(1)}" x2="${W - padR}" y2="${y(v).toFixed(1)}"
        stroke="${color}" stroke-width="1" stroke-dasharray="5 4" opacity="0.85"/>`
      out += `<text x="${W - padR - 2}" y="${(y(v) - 3).toFixed(1)}" fill="${color}" font-size="9"
        text-anchor="end" opacity="0.95">${label} ${v}</text>`
    }
    out += `<line x1="${padL}" y1="${y(50).toFixed(1)}" x2="${W - padR}" y2="${y(50).toFixed(1)}" stroke="#2a3550" stroke-dasharray="3 4"/>`
    out += `<polyline points="${series.map((r, i) => `${x(i).toFixed(1)},${y(r.value).toFixed(1)}`).join(' ')}" fill="none" stroke="#4a9eff" stroke-width="1.8" stroke-linejoin="round"/>`
    // 每天画一个小点，避免曲线「看着太顺」、也能看出缺哪天
    if (n <= 150) {
      out += series.map((r, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(r.value).toFixed(1)}" r="1.3" fill="#7fb6ff" opacity="0.75"/>`).join('')
    }
    const last = series[series.length - 1]
    const dotBand = bandOfValue(last.value, bands) || last.band
    out += `<circle cx="${x(n - 1).toFixed(1)}" cy="${y(last.value).toFixed(1)}" r="3" fill="${COLOR[dotBand] || '#4a9eff'}"/>`
    const pick = [0, Math.floor((n - 1) / 2), n - 1]
    pick.forEach((idx, k) => {
      const lbl = String(series[idx].day).slice(5)
      const anchor = k === 0 ? 'start' : (k === 2 ? 'end' : 'middle')
      out += `<text x="${x(idx).toFixed(1)}" y="${(H - 3).toFixed(1)}" fill="#6b7c9b" font-size="9" text-anchor="${anchor}">${lbl}</text>`
    })
    out += `<text x="${padL - 2}" y="${y(100) + 8}" fill="#5c6b88" font-size="9">100</text>`
    out += `<text x="${padL - 2}" y="${y(0) + 2}" fill="#5c6b88" font-size="9">0</text>`
    return out + '</svg>'
  }

  function render() {
    if (!state) return
    const s = state.series || []
    // 头部和曲线都用同一份（平滑后的）值，别一个原始一个平滑
    drawSeries = smoothSeries(s, state.config.smoothDays)
    const last = drawSeries[drawSeries.length - 1]
    if (last) {
      value.textContent = Number(last.value).toFixed(1)
      const headBand = bandOfValue(last.value, state.config.bands) || last.band
      badge.textContent = headBand
      badge.style.color = COLOR[headBand] || '#8fa2c4'
      const cov = last.coverage != null ? ` · 覆盖${Math.round(last.coverage * 100)}%` : ''
      const raw = s[s.length - 1]
      const rawTxt = raw && Number(raw.value) !== Number(last.value) ? ` · 原始${Number(raw.value).toFixed(1)}` : ''
      footR.textContent = `${last.day} · ${last.n_videos}条/${last.n_ups}UP${cov}${rawTxt}`
    } else {
      value.textContent = '--'
      badge.textContent = '无数据'
    }
    const l = state.last || {}
    footL.textContent = l.at ? `${l.message || ''} · ${hhmmss(l.at)}` : (l.message || '未运行')
    chart.innerHTML = svgFor(drawSeries, state.config.bands)
    chart.append(tip)
    // 关键：设置面板打开且用户改过东西时，轮询只更新头部/曲线，别动表单
    if (showSettings && !dirty) syncSettings()
  }

  // ── 设置渲染
  // 悬停：找最近的点，弹出日期/指数/档位/样本
  chart.addEventListener('mousemove', (e) => {
    if (!drawSeries.length) return
    const svg = chart.querySelector('svg')
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    const padL = (30 / 486) * rect.width
    const padR = (8 / 486) * rect.width
    const vx = e.clientX - rect.left
    const inner = rect.width - padL - padR
    if (vx < padL - 4 || vx > rect.width - padR + 4) { tip.style.display = 'none'; return }
    const ratio = Math.max(0, Math.min(1, (vx - padL) / inner))
    const idx = Math.round(ratio * (drawSeries.length - 1))
    const d = drawSeries[idx]
    if (!d) return
    const liveBand = bandOfValue(d.value, state.config.bands) || d.band
    const rawSrc = (state.series || [])[state.series.findIndex((x) => x.day === d.day)]
    const rawNote = rawSrc && Number(rawSrc.value) !== Number(d.value)
      ? `（原始 ${Number(rawSrc.value).toFixed(1)}）` : ''
    tip.textContent = `${d.day}  ${Number(d.value).toFixed(1)} · ${liveBand}${rawNote}`
      + (d.n_videos != null ? `  ${d.n_videos}条/${d.n_ups}UP` : '')
      + (d.coverage != null ? ` 覆盖${Math.round(d.coverage * 100)}%` : '')
    tip.style.display = 'block'
    const tw = tip.offsetWidth
    const left = Math.max(4, Math.min(rect.width - tw - 4, ratio * inner + padL - tw / 2))
    tip.style.left = `${left}px`
    tip.style.top = `${Math.max(2, (e.clientY - rect.top) - 34)}px`
  })
  chart.addEventListener('mouseleave', () => { tip.style.display = 'none' })

  function renderUps() {
    upList.innerHTML = ''
    if (!draftUps.length) {
      upList.append(el('div', 'bvx-tag', '还没加 UP；搜索或填 UID 添加'))
      return
    }
    draftUps.forEach((u, i) => {
      const row = el('div', 'bvx-up')
      row.append(el('span', 'bvx-tag', `${i + 1}.`), el('span', 'n', `${u.name || u.uid}`))
      const w = el('input')
      w.value = u.weight ?? 1
      w.style.width = '46px'
      w.style.flex = 'none'
      w.title = '权重'
      w.addEventListener('change', () => { draftUps[i].weight = Number(w.value) || 1 })
      const fill = el('button', 'bvx-btn2', '补')
      fill.title = '只补这个 UP 的最近 N 天'
      fill.addEventListener('click', async () => {
        if (fill.disabled) return
        const uid = String(u.uid || u.mid || '')
        if (!uid) return
        const ok = await askConfirm(`补「${u.name || uid}」的数据？`, `只抓这个 UP 最近 ${Number(inFillDays.value) || 30} 天的视频，别的不动；抓完只给新视频打分再重绘。`)
        if (!ok) return
        setBusy(true)
        if (!logOn) toggleLog()
        msg.textContent = '补数据…'
        try {
          await saveForm()
          const r = await api('/backfill-new', { method: 'POST', body: JSON.stringify({ days: Number(inFillDays.value) || 30, uid }) })
          if (r.state) { state = r.state; render() }
          msg.textContent = r.ok ? `补 ${u.name || uid}：新增 ${r.added ?? 0}，打分 ${r.scored ?? 0}` : '补失败'
        } catch (e) { msg.textContent = '补失败：' + e.message } finally { setBusy(false) }
      })
      const del = el('button', 'bvx-btn2', '删除')
      del.addEventListener('click', () => { draftUps.splice(i, 1); renderUps() })
      row.append(w, fill, del)
      upList.append(row)
    })
  }

  function renderTimes() {
    timesBox.innerHTML = ''
    draftTimes.forEach((t, i) => {
      const row = el('div', 'bvx-row')
      const inp = el('input')
      inp.type = 'time'
      inp.value = t
      inp.addEventListener('change', () => { draftTimes[i] = inp.value })
      const del = el('button', 'bvx-btn2', '×')
      del.addEventListener('click', () => { draftTimes.splice(i, 1); renderTimes() })
      row.append(inp, del)
      timesBox.append(row)
    })
  }

  function syncSettings(force = false, cfgOverride = null) {
    if (dirty && !force) return
    // 光标还在设置里（尤其正在填时间）就别动它，冲动是魔鬼
    if (!force && settings.contains(document.activeElement)) return
    const c = cfgOverride || state.config
    draftUps = JSON.parse(JSON.stringify(c.ups || []))
    draftTimes = (c.refreshTimes || ['09:30']).slice()
    renderUps()
    renderTimes()
    bEF.value = c.bands.extreme_fear
    bF.value = c.bands.fear
    bG.value = c.bands.greed
    bEG.value = c.bands.extreme_greed
    inCalDays.value = c.calibrateDays || 180
    chkRefresh.checked = !!c.refreshEnabled
    chkModel.checked = !!c.useModel
    chkCtx.checked = c.marketContext !== false
    chkTranscribe.checked = c.transcribeEnabled !== false
    inTrMinutes.value = c.transcribeMaxMinutes || 20
    if (state.config && (catalog.providers || []).length) fillModelSelects()
    inMaxPerDay.value = c.maxPerDay || 2
    inChartDays.value = c.chartDays || 60
    inRefetchDays.value = c.backfillDays || 90
    inFillDays.value = inFillDays.value || c.backfillDays || 30
    inGain.value = c.gain ?? 1.5
    inSmooth.value = c.smoothDays ?? 1
    inKeepRaw.value = c.keepRawDays ?? 7
    dirty = false
  }

  // 任何输入都标记为脏并存草稿，避免轮询把没保存的表单冲掉
  const markDirty = () => {
    dirty = true
    saveDraft()
    if (msg && !msg.textContent.startsWith('保存')) msg.textContent = '有未保存的改动'
  }
  settings.addEventListener('input', markDirty, true)
  settings.addEventListener('change', markDirty, true)
  // 收起设置时如果还有草稿，保留着，重新打开能接着改
  settings.addEventListener('focusout', () => { if (dirty) saveDraft() }, true)

  function fillModelSelects() {
    const curP = state.config.modelProvider || ''
    const curM = state.config.modelId || ''
    selProvider.innerHTML = ''
    const none = el('option', '', '（不指定）')
    none.value = ''
    selProvider.append(none)
    for (const p of catalog.providers || []) {
      const o = el('option', '', p.name)
      o.value = p.id
      selProvider.append(o)
    }
    const pick = curP && (catalog.providers || []).some((p) => p.id === curP) ? curP
      : ((catalog.providers || [])[0]?.id || '')
    selProvider.value = pick
    selModel.innerHTML = ''
    const p = (catalog.providers || []).find((x) => x.id === pick)
    const models = p?.models || []
    if (!models.length) {
      const o = el('option', '', '（该 provider 没有可选模型）')
      o.value = ''
      selModel.append(o)
    }
    for (const m of models) {
      const o = el('option', '', m.name)
      o.value = m.id
      selModel.append(o)
    }
    if (curM && models.some((m) => m.id === curM)) selModel.value = curM
    chkModel.checked = !!state.config.useModel
  }

  async function loadModels() {
    try {
      const r = await api('/models')
      if (r.ok) {
        catalog = { providers: r.providers || [] }
        if (!catalog.providers.length) modelHint.textContent = '没找到可用 provider：先在「设置 → 模型」里配好'
      } else {
        modelHint.textContent = r.error || '取模型失败'
      }
    } catch (e) { modelHint.textContent = '取模型失败：' + e.message }
    fillModelSelects()
  }

  function renderEnv() {
    if (!env) { envLine.textContent = '检查中…'; return }
    if (!env.cli) {
      envLine.textContent = '没找到 bili CLI：点「装 CLI」自动安装'
      return
    }
    envLine.textContent = `CLI ${env.version || ''} · ${env.loggedIn ? '已登录' + (env.who ? '（' + env.who + '）' : '') : '未登录'}`
  }

  async function loadEnv() {
    try { env = await api('/env'); renderEnv() } catch { envLine.textContent = '环境检查失败' }
  }

  // ── 动作
  head.addEventListener('click', (e) => {
    if ([btnRefresh, btnGear, btnFold, btnLog].includes(e.target)) return
    toggleFold()
  })
  btnFold.addEventListener('click', toggleFold)
  btnLog.addEventListener('click', (e) => { e.stopPropagation(); toggleLog() })

  btnRefresh.addEventListener('click', async () => {
    if (btnRefresh.disabled) return
    const ok = await askConfirm('立即刷新？', '会去抓 B站 新视频、补字幕/评论，再逐条打分，可能要几分钟（模型打分更慢）。')
    if (!ok) return
    btnRefresh.disabled = true
    btnRefresh.textContent = '…'
    try {
      const r = await api('/refresh', { method: 'POST', body: '{}' })
      if (r.state) { state = r.state; render() }
    } catch { footL.textContent = '刷新失败' } finally { btnRefresh.textContent = '⟳'; btnRefresh.disabled = false }
  })

  btnGear.addEventListener('click', () => {
    showSettings = !showSettings
    chart.style.display = showSettings ? 'none' : ''
    footer.style.display = showSettings ? 'none' : ''
    settings.style.display = showSettings ? '' : 'none'
    if (showSettings) {
      if (!dirty) syncSettings(true)
      loadEnv()
      if (!catalog.providers.length) loadModels(); else fillModelSelects()
    }
  })
  btnBack.addEventListener('click', () => btnGear.click())

  btnInstall.addEventListener('click', async () => {
    if (env && env.cli) { msg.textContent = 'bili CLI 已经装好了，不用重复装'; return }
    msg.textContent = '安装中，可能要一两分钟…'
    try {
      const r = await api('/install-cli', { method: 'POST', body: '{}' })
      msg.textContent = r.already ? '已经是装好的状态'
        : (r.ok ? 'CLI 装好了' : '装失败：' + (r.log || []).join(' / ').slice(0, 80))
      await loadEnv()
    } catch (e) { msg.textContent = '装失败：' + e.message }
  })

  btnLogin.addEventListener('click', async () => {
    msg.textContent = '取二维码…'
    try {
      const r = await api('/login/start', { method: 'POST', body: '{}' })
      if (r.qr) {
        qrImg.src = r.qr + '&t=' + Date.now()
        qrImg.style.display = 'block'
        msg.textContent = '手机 B站 扫码确认，之后自动轮询'
      } else {
        msg.textContent = '没拿到二维码：' + JSON.stringify(r.raw || {}).slice(0, 80)
      }
      if (loginTimer) clearInterval(loginTimer)
      loginTimer = setInterval(async () => {
        try {
          const st = await api('/login/status?wait=5')
          if (st.loggedIn) {
            clearInterval(loginTimer); loginTimer = null
            qrImg.style.display = 'none'
            msg.textContent = '登录成功' + (st.who ? '：' + st.who : '')
            await loadEnv()
          }
        } catch { /* 继续轮询 */ }
      }, 6000)
    } catch (e) { msg.textContent = '取码失败：' + e.message }
  })

  btnLoginState.addEventListener('click', async () => {
    msg.textContent = '查登录状态…'
    try {
      const st = await api('/login/status?wait=0')
      msg.textContent = st.loggedIn ? '已登录' + (st.who ? '：' + st.who : '') : '未登录'
      await loadEnv()
    } catch (e) { msg.textContent = '查询失败：' + e.message }
  })

  btnSearch.addEventListener('click', doSearch)
  inSearch.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch() })
  async function doSearch() {
    const q = inSearch.value.trim()
    if (!q) return
    searchResult.innerHTML = ''
    msg.textContent = '搜索中…'
    try {
      const r = await api('/search?q=' + encodeURIComponent(q))
      msg.textContent = ''
      if (!r.ok) { msg.textContent = r.error || '搜索失败'; return }
      if (!r.items.length) { msg.textContent = '没搜到，换个词'; return }
      const headRow = el('div', 'bvx-row bvx-reshead')
      headRow.append(el('span', 'bvx-tag', `找到 ${r.items.length} 个`), el('button', 'bvx-btn2', '收起'))
      headRow.lastChild.addEventListener('click', () => {
        searchResult.innerHTML = ''
        msg.textContent = ''
      })
      searchResult.append(headRow)
      r.items.forEach((u) => {
        const row = el('div', 'bvx-res')
        row.append(el('span', 'n', u.name), el('span', 'bvx-tag', `${(u.fans / 1e4).toFixed(1)}万粉`))
        const add = el('button', 'bvx-btn2', '加入')
        add.addEventListener('click', () => {
          if (!draftUps.some((x) => x.uid === u.uid)) draftUps.push({ uid: u.uid, name: u.name, weight: 1 })
          renderUps()
          searchResult.innerHTML = ''
          msg.textContent = `已加入 ${u.name}，记得保存`
        })
        row.append(add)
        searchResult.append(row)
      })
    } catch (e) { msg.textContent = '搜索失败：' + e.message }
  }

  btnAdd.addEventListener('click', () => {
    const uid = inNewUid.value.trim()
    if (!uid) return
    if (!draftUps.some((x) => x.uid === uid)) draftUps.push({ uid, name: inNewName.value.trim() || uid, weight: 1 })
    inNewUid.value = ''
    inNewName.value = ''
    renderUps()
  })

  selProvider.addEventListener('change', () => {
    const p = (catalog.providers || []).find((x) => x.id === selProvider.value)
    selModel.innerHTML = ''
    for (const m of (p?.models || [])) {
      const o = el('option', '', m.name)
      o.value = m.id
      selModel.append(o)
    }
  })
  btnModels.addEventListener('click', loadModels)

  btnAddTime.addEventListener('click', () => {
    draftTimes.push('09:30')
    renderTimes()
  })

  btnCal.addEventListener('click', async () => {
    const days = Number(inCalDays.value) || 180
    msg.textContent = '拉沪深300 并搜索最优区间…'
    try {
      const r = await api('/calibrate', { method: 'POST', body: JSON.stringify({ days, apply: false }) })
      if (!r.ok) { msg.textContent = '调参失败：' + (r.error || ''); return }
      bEF.value = r.bands.extreme_fear; bF.value = r.bands.fear
      bG.value = r.bands.greed; bEG.value = r.bands.extreme_greed
      calOut.textContent = `建议：${r.bands.extreme_fear}/${r.bands.fear}/${r.bands.greed}/${r.bands.extreme_greed}`
        + ` · 样本 ${r.days} 天 · 恐慌-贪婪差 ${r.spread}%`
      msg.textContent = '已填入，点保存生效'
    } catch (e) { msg.textContent = '调参失败：' + e.message }
  })

  btnPrune.addEventListener('click', async () => {
    if (btnPrune.disabled) return
    const okDel = await askConfirm('清一次？', '会按「采集窗口 N 个交易日」删掉更早的整条记录（含分数与文本），再删每 UP 每天超量部分，删掉就找不回来了。')
    if (!okDel) return
    setBusy(true)
    if (!logOn) toggleLog()
    msg.textContent = '清理早于窗口的数据…'
    try {
      const r = await api('/prune-old', { method: 'POST', body: JSON.stringify({ days: Number(inRefetchDays.value) || 30, saveWindow: true }) })
      if (r.state) { state = r.state; render() }
      msg.textContent = r.ok ? `删掉 ${r.removed} 条旧日期、${r.trimmed ?? 0} 条超量数据` : '清理失败'
    } catch (e) { msg.textContent = '清理失败：' + e.message } finally { setBusy(false) }
  })

  btnClean.addEventListener('click', async () => {
    msg.textContent = '清理中…'
    try {
      const r = await api('/cleanup', { method: 'POST', body: JSON.stringify({ keepRawDays: Number(inKeepRaw.value) || 0 }) })
      msg.textContent = r.ok ? `清了 ${r.removed} 条原文（${r.cutoff} 之前）` : '清理失败'
    } catch (e) { msg.textContent = '清理失败：' + e.message }
  })

  btnRedraw.addEventListener('click', async () => {
    if (btnRedraw.disabled) return
    setBusy(true)
    if (!logOn) toggleLog()
    msg.textContent = '保存并重绘…'
    try {
      await saveForm()
      const r = await api('/redraw', {
        method: 'POST',
        body: JSON.stringify({ chartDays: Number(inChartDays.value) || 60 }),
      })
      if (r.state) { state = r.state; render() }
      msg.textContent = `已重绘 ${r.days} 天`
    } catch (e) { msg.textContent = '重绘失败：' + e.message } finally { setBusy(false) }
  })

  function formPatch() {
    return {
      ups: draftUps,
      bands: { extreme_fear: Number(bEF.value), fear: Number(bF.value), greed: Number(bG.value), extreme_greed: Number(bEG.value) },
      refreshTimes: draftTimes.filter(Boolean),
      refreshEnabled: chkRefresh.checked,
      maxPerDay: Number(inMaxPerDay.value) || 2,
      chartDays: Number(inChartDays.value) || 60,
      backfillDays: Number(inRefetchDays.value) || 90,
      keepRawDays: Number(inKeepRaw.value) || 0,
      gain: Math.max(0.2, Math.min(5, Number(inGain.value) || 1.5)),
      smoothDays: Number(inSmooth.value) || 1,
      calibrateDays: Number(inCalDays.value) || 180,
      marketContext: chkCtx.checked,
      useModel: chkModel.checked,
      modelProvider: selProvider.value || '',
      modelId: selModel.value || '',
      transcribeEnabled: chkTranscribe.checked,
      transcribeMaxMinutes: Number(inTrMinutes.value) || 20,
    }
  }

  function setBusy(busy) {
    for (const b of [btnSave, btnRescore, btnRedraw, btnRefetch, btnRefresh, btnClean, btnPrune, btnReload]) {
      if (b) b.disabled = !!busy
    }
  }

  async function syncBusy() {
    try {
      const st = await api('/backfill/status')
      if (st && st.running) {
        setBusy(true)
        if (!logOn) toggleLog()
        refetchStatus.textContent = st.message || '长任务进行中…'
      } else {
        setBusy(false)
        if (st?.message) refetchStatus.textContent = st.message
      }
    } catch { /* 忽略 */ }
  }

  async function saveForm() {
    const patch = formPatch()
    const r = await api('/config', { method: 'POST', body: JSON.stringify(patch) })
    if (r.ok) { state = await api('/state'); dirty = false; clearDraft() }
    return r
  }

  btnSave.addEventListener('click', async () => {
    msg.textContent = '保存中…'
    try {
      const r = await saveForm()
      if (r.ok) {
        render()
        msg.textContent = '已保存'
      } else msg.textContent = '保存失败'
    } catch (e) { msg.textContent = '保存失败：' + e.message }
  })

  btnRefetch.addEventListener('click', async () => {
    if (btnRefetch.disabled) return
    const ok = await askConfirm('重新采集？', '会按「重抓最近 N 天」重新抓字幕/评论，然后全量重打分，耗时可能更久。')
    if (!ok) return
    setBusy(true)
    if (!logOn) toggleLog()
    msg.textContent = '保存并重新采集（重抓文本 + 全量重算）…'
    try {
      await saveForm()
      const r = await api('/refetch', { method: 'POST', body: JSON.stringify({ days: Number(inRefetchDays.value) || 7 }) })
      if (r.state) { state = r.state; render() }
      msg.textContent = r.ok ? (r.last?.message || '重新采集完成') : ('失败：' + (r.error || ''))
    } catch (e) { msg.textContent = '失败：' + e.message } finally { setBusy(false) }
  })

  btnReload.addEventListener('click', async () => {
    msg.textContent = '热重载中…'
    try {
      const r = await api('/reload', { method: 'POST', body: '{}' })
      msg.textContent = r.ok ? `已重载（${r.version || '?'}），如界面没变再刷一下浏览器` : '重载失败：' + (r.error || '')
    } catch (e) { msg.textContent = '重载失败：' + e.message }
  })

  btnRescore.addEventListener('click', async () => {
    if (btnRescore.disabled) return
    setBusy(true)
    msg.textContent = '保存并重打分…'
    try {
      await saveForm()
      const r = await api('/rescore', { method: 'POST', body: '{}' })
      if (r.state) { state = r.state; render() }
      msg.textContent = r.ok ? `重打分完成：${r.scored?.scored ?? 0} 条` : '重打分失败'
    } catch (e) { msg.textContent = '重打分失败：' + e.message } finally { setBusy(false) }
  })

  // 首次加载：路由可能比面板晚挂上，快速重试几次，别让用户干等下一轮轮询
  ;(async () => {
    const TRIES = 8
    let lastErr = null
    for (let i = 0; i < TRIES; i++) {
      try {
        const s = await api('/state')
        if (!s || !s.config) throw new Error(s?.error || '返回格式不对')
        state = s
        render()
        // 有没保存的草稿：把它填回表单，顺便标成「未保存」，别让刷新把改动吞了
        const draft = readDraft()
        if (draft && Object.keys(draft).length) {
          try {
            syncSettings(true, draft)
            if (draft.modelProvider != null) selProvider.value = draft.modelProvider
            if (draft.modelId != null) fillModelSelects(), selProvider.value = draft.modelProvider, selModel.value = draft.modelId
            dirty = true
            msg.textContent = '有未保存的改动（面板刷新没丢，记得点保存）'
          } catch { /* 草稿坏了就当没有 */ }
        }
        if (state.version && verLess(state.version, PANEL_MIN_SERVER)) {
          footL.textContent = `服务端 ${state.version} 旧于面板，请完全退出 DSH 重开（新按钮会 404）`
          badge.textContent = '待重启'
          badge.style.color = '#e08b3a'
        }
        await syncBusy()
        return
      } catch (err) {
        lastErr = err
        value.textContent = '--'
        badge.textContent = '连接中'
        badge.style.color = '#8fa2c4'
        footL.textContent = `正在连接（${i + 1}/${TRIES}）…`
        if (i < TRIES - 1) await new Promise((r) => setTimeout(r, 600 + i * 500))
      }
    }
    badge.textContent = '未连接'
    badge.style.color = '#e08b3a'
    footL.textContent = '加载失败：' + (lastErr?.message || lastErr)
  })()
  setInterval(async () => {
    try { state = await api('/state'); render() } catch { /* 忽略 */ }
  }, 15000)
})()
