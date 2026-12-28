// docx-review.js —— Word(.docx) 导入的逐个校对模态（功能项 I·P1）
//
// 左：只读渲染预览（独立 MarkdownIt({html:true}) + markdown-it-footnote，绝不碰主 tokenizer，
//     图片用 preview.images 的 data_b64 拼 data: URL 内联）；
// 右：源码编辑器（复用 source-editor.js 的 CodeMirror），可编辑最终 md；
// 顶：warnings 列表（降级/跳过项，点击尽力定位）+ 标题输入（改标题 → commit 重命名）。
//
// 用法：const decision = await openDocxReview(entry, ctx)
//   返回 { action:'accept', md, newTitle } | { action:'skip' }（Esc / 跳过 = 'skip'）。

import MarkdownIt from 'markdown-it'
import { setIcon } from './icons.js'
import footnote from 'markdown-it-footnote'
import { t } from './i18n.js'
import { splitFrontmatter } from './frontmatter.js'
import { sanitizeHtml } from './html-sanitize.js'

// 独立预览实例：html:true（合并表是裸 <table> HTML）、footnote（[^n] 脚注）；
// 'default' preset 已含 table + strikethrough。与主编辑器 tokenizer 完全隔离。
let _md = null
function previewRenderer() {
  if (_md) return _md
  _md = MarkdownIt({ html: true, linkify: false }).use(footnote)
  return _md
}

function basename(p) {
  const s = String(p || '').replace(/\\/g, '/')
  return s.slice(s.lastIndexOf('/') + 1)
}

/** 建 basename(<sha12>.<ext>) → data: URL 映射，供预览内联图片 */
function imageMap(images) {
  const m = new Map()
  for (const im of images || []) {
    if (!im.dataB64) continue
    const key = (im.sha256 || '').slice(0, 12) + '.' + (im.ext || 'png')
    m.set(key, `data:image/${mimeSub(im.ext)};base64,${im.dataB64}`)
  }
  return m
}
function mimeSub(ext) {
  const e = String(ext || 'png').toLowerCase()
  return e === 'jpg' ? 'jpeg' : e
}

/**
 * 打开校对模态。
 * @param {object} entry  队列项：{ preview:{ md, title, images, warnings, stats } }
 * @param {object} ctx    { index, total, theme, acceptLabel? }
 */
export function openDocxReview(entry, ctx = {}) {
  const preview = entry.preview || {}
  const imgMap = imageMap(preview.images)

  return new Promise((resolve) => {
    const harmony = document.documentElement.dataset.tauriPlatform === 'harmony'
    const app = harmony ? document.getElementById('app') : null
    const inert = app?.inert
    const previous = document.activeElement
    const overlay = document.createElement('div')
    overlay.className = 'nl-docx-overlay'

    const box = document.createElement('div')
    box.className = 'nl-docx'
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')
    box.setAttribute('aria-label', t('docx.reviewTitle'))

    // ---- 顶栏：标题 + 进度 + 文件标题输入 ----
    const head = document.createElement('div')
    head.className = 'nl-docx-head'
    const titleEl = document.createElement('div')
    titleEl.className = 'nl-docx-title'
    const pos = ctx.total > 1 ? t('docx.progress', { i: ctx.index + 1, total: ctx.total }) : ''
    titleEl.textContent = t('docx.reviewTitle') + pos
    head.appendChild(titleEl)

    const nameRow = document.createElement('label')
    nameRow.className = 'nl-docx-namerow'
    const nameLabel = document.createElement('span')
    nameLabel.textContent = t('docx.titleLabel')
    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.className = 'nl-docx-name'
    nameInput.value = preview.title || ''
    nameRow.append(nameLabel, nameInput)
    head.appendChild(nameRow)
    box.appendChild(head)

    // ---- 警告 / 图片报告区 ----
    const warn = (preview.warnings || []).filter((w) => w && (w.message || w.code))
    const reused = (preview.images || []).filter((im) => im.reused).length
    if (warn.length || reused) {
      const wbox = document.createElement('div')
      wbox.className = 'nl-docx-warn'
      if (reused) {
        const r = document.createElement('div')
        r.className = 'nl-docx-warn-item dedup'
        setIcon(r, 'image', t('docx.dedupNote', { n: reused }))
        wbox.appendChild(r)
      }
      for (const w of warn) {
        const it = document.createElement('div')
        it.className = 'nl-docx-warn-item'
        setIcon(it, 'warning', `[${w.code}] ${w.message}` + (w.locator ? `（${w.locator}）` : ''))
        wbox.appendChild(it)
      }
      box.appendChild(wbox)
    }

    // ---- 主体：左预览 / 右源码 ----
    const body = document.createElement('div')
    body.className = 'nl-docx-body'

    const left = document.createElement('div')
    left.className = 'nl-docx-pane nl-docx-preview'
    const lhead = document.createElement('div')
    lhead.className = 'nl-docx-pane-h'
    lhead.textContent = t('docx.previewPane')
    const prevWrap = document.createElement('div')
    prevWrap.className = 'nl-docx-render'
    left.append(lhead, prevWrap)

    const right = document.createElement('div')
    right.className = 'nl-docx-pane nl-docx-src'
    const rhead = document.createElement('div')
    rhead.className = 'nl-docx-pane-h'
    rhead.textContent = t('docx.srcPane')
    const cmMount = document.createElement('div')
    cmMount.className = 'nl-docx-cm'
    right.append(rhead, cmMount)

    body.append(left, right)
    if (harmony) {
      // 竖屏提供两个等宽切换键。转为宽屏时 CSS 恢复双栏，源码编辑器不重建。
      const tabs = document.createElement('div')
      tabs.className = 'nl-docx-switch'
      for (const [id, label] of [['preview', lhead.textContent], ['source', rhead.textContent]]) {
        const b = document.createElement('button')
        b.type = 'button'
        b.textContent = label
        b.setAttribute('aria-pressed', String(id === 'preview'))
        b.onclick = () => {
          body.dataset.pane = id
          for (const item of tabs.children) item.setAttribute('aria-pressed', String(item === b))
        }
        tabs.append(b)
      }
      body.dataset.pane = 'preview'
      box.append(tabs)
    }
    box.appendChild(body)

    // ---- 底栏按钮 ----
    const row = document.createElement('div')
    row.className = 'nl-docx-row'
    const skipBtn = document.createElement('button')
    skipBtn.className = 'nl-docx-btn'
    skipBtn.textContent = t('docx.skipBtn')
    const okBtn = document.createElement('button')
    okBtn.className = 'nl-docx-btn primary'
    okBtn.textContent = ctx.acceptLabel || t('dlg.docxAcceptVault')
    row.append(skipBtn, okBtn)
    box.appendChild(row)

    overlay.appendChild(box)
    document.body.appendChild(overlay)
    if (app) app.inert = true

    // ---- 渲染：md → HTML + 内联图片 ----
    let srcEd = null
    let curMd = preview.md || ''
    const renderPreview = () => {
      // 与正文编辑器一样只渲染正文，保留可编辑源码中的来源和日期。
      // 合并表格要允许 HTML，但不能让文档里的事件、外链或远程图片在校对时执行。
      const html = previewRenderer().render(splitFrontmatter(curMd).body)
      const template = document.createElement('template')
      template.innerHTML = sanitizeHtml(html, {
        image: src => imgMap.get(basename(src)) || '',
      })
      // Do not let pasted HTML imitate editor controls or navigate away
      // from the pending review (including a middle-click or long press).
      for (const el of template.content.querySelectorAll('[id],[class],[href]')) {
        el.removeAttribute('id')
        el.removeAttribute('class')
        el.removeAttribute('href')
      }
      prevWrap.replaceChildren(template.content)
    }
    const render = () => {
      try { renderPreview() }
      catch (error) {
        // A converter failure must not silently skip this document or leave
        // stale HTML from an earlier edit beside the current source.
        const warning = document.createElement('p')
        warning.setAttribute('role', 'alert')
        warning.textContent = t('hover.previewFailed', { err: error?.message || t('common.unknownErr') })
        const text = document.createElement('pre')
        text.style.whiteSpace = 'pre-wrap'
        text.textContent = curMd
        prevWrap.replaceChildren(warning, text)
      }
    }

    // ---- 关闭 ----
    let done = false
    const close = (val) => {
      if (done) return
      done = true
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('nl:access-lost', skip)
      if (srcEd) { try { srcEd.destroy() } catch { /* ignore */ } }
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
      if (app) app.inert = inert
      if (harmony && previous?.isConnected && document.activeElement === document.body) previous.focus({ preventScroll: true })
      resolve(val)
    }
    const accept = () => close({ action: 'accept', md: curMd, newTitle: nameInput.value.trim() || null })
    const skip = () => close({ action: 'skip' })
    function onKey(e) {
      if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); skip() }
    }

    if (harmony) {
      window.addEventListener('nl:access-lost', skip)
      overlay.addEventListener('keydown', e => {
        e.stopPropagation()
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') e.preventDefault()
      })
    }
    skipBtn.addEventListener('click', skip)
    okBtn.addEventListener('click', accept)
    overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close({ action: 'skip' }) })
    document.addEventListener('keydown', onKey, true)

    // 先画一次预览（用原 md），再异步挂 CodeMirror（编辑后同步回预览）
    render()
    // 动态加载源码编辑器（沿用 editor-view 的懒加载，避免把 CodeMirror 拉进主 chunk）
    // 注意：CM6 的 .cm-editor 默认 height:auto（随内容撑高），而挂载点 .nl-docx-cm 是 overflow:hidden，
    // 不显式声明填充高度+自滚就会“超出被裁切、无法滚动”（主编辑区源码模式靠外层 pane 滚，这里需自滚）。
    import('./source-editor.js').then((m) => done ? null : m.createSourceEditor({
      mountEl: cmMount,
      theme: ctx.theme || 'light',
      onChange: (text) => { curMd = text; render() },
      themeExtra: {
        '&': { height: '100%' },
        '.cm-scroller': { overflow: 'auto' },
      },
    })).then((ed) => {
      if (done) { ed?.destroy(); return }
      srcEd = ed
      ed.setDoc(curMd)
      if (!box.contains(document.activeElement)) okBtn.focus({ preventScroll: true })
    }).catch(() => {
      if (done) return
      // CodeMirror 加载失败：退化为原生 textarea，仍保证可编辑与接受
      const ta = document.createElement('textarea')
      ta.className = 'nl-docx-ta'
      ta.value = curMd
      ta.addEventListener('input', () => { curMd = ta.value; render() })
      cmMount.appendChild(ta)
      if (!box.contains(document.activeElement)) okBtn.focus({ preventScroll: true })
    })
  })
}
