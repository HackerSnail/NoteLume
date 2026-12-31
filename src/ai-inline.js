// ai-inline.js —— 选区 AI 的浮动结果卡：流式预览 + 写回文档
//
// 编辑器选中文字 → 右键/命令面板触发任务，在选区附近弹出小浮层：
// 模型增量实时打进预览区，完成后「替换选区 / 插入到下方 / 复制」写回文档。
// 写回动作由 main.js 注入（捕获选区范围），本模块只管浮层与流式。
// 单例：同屏只允许一张浮层，再触发先关旧的。

import { t, onLocaleChange } from './i18n.js'
import { writeClipboardText } from './platform.js'
import { setIcon } from './icons.js'
import { aiChatStream, aiChatCancel, aiChatListen } from './tauri-bridge.js'
import { aiConfigured, stripFences } from './ai-tasks.js'

let POP_W = 380
const POP_MAX_H = 340

let current = null // 当前浮层控制器

export function closeAiInline() {
  if (current) current.close()
}

let reqSeq = 0
function nextReqId() {
  reqSeq += 1
  return 'inline-' + Date.now().toString(36) + '-' + reqSeq
}

/**
 * 打开选区 AI 浮层并开始流式。
 * @param {object} opts
 * @param {string} opts.title 任务名（菜单词条）
 * @param {{x:number,y:number,bottom:number}} opts.anchorRect 选区屏幕坐标（coordsAtPos 求得）
 * @param {() => object} opts.getConfig 当前 AI 设置
 * @param {Array<{role:string,content:string}>} opts.messages 完整请求消息（含 system）
 * @param {(text: string) => void} opts.onReplace 用结果替换选区
 * @param {(text: string) => void} opts.onInsert 把结果插入选区下方
 * @param {(msg: string) => void} [opts.setStatus]
 * @returns {{ close: () => void }}
 */
export function openAiInline(opts) {
  closeAiInline() // 单例
  const { title, anchorRect, getConfig, messages, onReplace, onInsert, setStatus } = opts

  const overlay = document.createElement('div')
  overlay.className = 'nl-ai-pop'
  const head = document.createElement('div')
  head.className = 'nl-ai-pop-head'
  const headTitle = document.createElement('span')
  setIcon(headTitle, 'sparkle', title) // setIcon 第三参已放标题，不再 appendChild 一遍（会重复渲染）
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'ai-icon-btn'
  closeBtn.title = t('common.close')
  closeBtn.setAttribute('aria-label', t('common.close'))
  setIcon(closeBtn, 'close')
  head.append(headTitle, closeBtn)
  const body = document.createElement('div')
  body.className = 'nl-ai-pop-body'
  const foot = document.createElement('div')
  foot.className = 'nl-ai-pop-foot'
  const statusEl = document.createElement('span')
  statusEl.className = 'nl-ai-pop-status'
  statusEl.textContent = t('ai.thinking')
  const replaceBtn = document.createElement('button')
  replaceBtn.type = 'button'
  replaceBtn.className = 'nl-ks-btn primary'
  replaceBtn.textContent = t('ai.popReplace')
  const insertBtn = document.createElement('button')
  insertBtn.type = 'button'
  insertBtn.className = 'nl-ks-btn'
  insertBtn.textContent = t('ai.popInsert')
  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = 'nl-ks-btn'
  copyBtn.textContent = t('ai.copy')
  // 重试常驻一个，失败才显形：每次失败新建一个按钮会在底行铺出一排「重试」
  const retryBtn = document.createElement('button')
  retryBtn.type = 'button'
  retryBtn.className = 'nl-ks-btn hidden'
  retryBtn.textContent = t('ai.popRetry')
  retryBtn.addEventListener('click', start)
  foot.append(statusEl, retryBtn, replaceBtn, insertBtn, copyBtn)
  overlay.append(head, body, foot)
  document.body.appendChild(overlay)

  // 定位：选边按满高 POP_MAX_H 预留（流式会长到那个高度，旧的 probeH=120 猜小了，
  // 结果卡下半截连同三颗按钮一起出窗口）。下方放不下就改用 bottom 锚定贴选区上沿
  // 向上长，两侧都紧时取宽的一侧，并把 max-height 收到那一侧的可视高度内。
  {
    const w = Math.min(POP_W, window.innerWidth - 24)
    let x = anchorRect.x
    if (x + w > window.innerWidth - 8) x = Math.max(8, window.innerWidth - w - 8)
    const vh = window.innerHeight
    const belowRoom = vh - anchorRect.bottom - 14
    const aboveRoom = anchorRect.y - 14
    const below = belowRoom >= aboveRoom
    overlay.style.left = x + 'px'
    overlay.style.width = w + 'px'
    overlay.style.maxHeight = Math.min(POP_MAX_H, below ? belowRoom : aboveRoom) + 'px'
    if (below) overlay.style.top = anchorRect.bottom + 6 + 'px'
    else overlay.style.bottom = vh - anchorRect.y + 6 + 'px'

  }

  let reqId = nextReqId()
  let text = ''
  let running = true
  let offLocale = null
  let offEvent = null // aiChatListen 是异步订阅，退订函数在 .then 里挂进来
  let disposed = false

  function dispose() {
    disposed = true
    if (typeof offEvent === 'function') offEvent()

    if (offLocale) offLocale()
    if (running) aiChatCancel(reqId).catch(() => {})
    running = false
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
    if (current === api) current = null
  }

  function syncButtons() {
    const has = stripFences(text).length > 0
    replaceBtn.disabled = !has
    insertBtn.disabled = !has
    copyBtn.disabled = !has
  }

  function renderBody() {
    body.textContent = stripFences(text)
    body.scrollTop = body.scrollHeight
  }

  function finish(ok, err) {
    running = false
    if (ok) {
      statusEl.textContent = t('ai.popDone')
      body.textContent = stripFences(text)
      retryBtn.classList.add('hidden')
    } else {
      statusEl.textContent = t('ai.errRequest', { err: err || t('ai.errUnknown') })
      statusEl.classList.add('err')
      retryBtn.classList.remove('hidden')

    }
    syncButtons()
  }

  function start() {
    text = ''
    body.textContent = ''
    statusEl.classList.remove('err')
    statusEl.textContent = t('ai.thinking')
    retryBtn.classList.add('hidden')

    running = true
    reqId = nextReqId()
    syncButtons()
    const cfg = getConfig()
    if (!aiConfigured(cfg)) {
      finish(false, t('ai.needConfig'))
      return
    }
    // messages 必须是 OpenAI 的数组：递个对象给 Rust 侧的 Vec<AiMessage> 会在 IPC
    // 反序列化阶段就报错、请求根本发不到模型（选区 AI 五项任务曾整体踩在这上头）。
    // 在这道边界先拦下，浮层上出可读文案，而不是后端那道类型报错
    if (!Array.isArray(messages) || !messages.length) {
      finish(false, t('ai.errBadMessages'))
      return
    }

    aiChatStream({
      reqId,
      messages,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
    }).catch((e) => finish(false, (e && e.message) || String(e)))
  }

  aiChatListen((ev) => {
    if (!ev || ev.reqId !== reqId) return
    if (ev.kind === 'chunk' && ev.delta && running) {
      text += ev.delta
      renderBody()
      syncButtons()
    } else if (ev.kind === 'done') {
      finish(true)
    } else if (ev.kind === 'error') {
      finish(false, ev.error)
    }
  }).then((un) => {
    if (disposed) un()
    else offEvent = un

  })

  closeBtn.addEventListener('click', dispose)
  replaceBtn.addEventListener('click', () => {
    if (running) aiChatCancel(reqId).catch(() => {})
    const out = stripFences(text)
    if (!out) return
    dispose()
    onReplace(out)
  })
  insertBtn.addEventListener('click', () => {
    if (running) aiChatCancel(reqId).catch(() => {})
    const out = stripFences(text)
    if (!out) return
    dispose()
    onInsert(out)
  })
  copyBtn.addEventListener('click', async () => {
    try {
      await writeClipboardText(stripFences(text))
      if (setStatus) setStatus(t('ai.copied'))
    } catch { if (setStatus) setStatus(t('ai.copyFail')) }
  })

  // 点浮层外面关（含滚轮 / Esc，与 placeMenu 的关闭行为一致）
  const onDocDown = (e) => { if (!overlay.contains(e.target)) dispose() }
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dispose() }
  }
  document.addEventListener('mousedown', onDocDown, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', dispose)
  offLocale = onLocaleChange(dispose) // 语言切换直接关：内容是模型产出，不重译

  const api = {
    close: dispose,
  }
  current = api
  start()
  return api
}
