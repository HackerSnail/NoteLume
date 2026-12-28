import { activeVault, exportSnapshot, explain, native, printImage, savePdf } from './commands.js'
import { msg } from './messages.js'
import { message } from './dialog.js'
import { t } from '../i18n.js'
import { printOptionsDialog } from '../print-options-dialog.js'
import { pdfPrintBaseName, printPaged } from '../print-paged.js'
import { portableHtml } from './portable.js'

// Neither the CodeMirror viewport nor a virtualized ProseMirror contains the
// whole document. Render an isolated copy without changing editor state.
async function renderText(vault, path, text, expand, check) {
  const cancelled = () => { check(); return false }
  const source = await exportSnapshot(vault, cancelled, false)
  const page = await portableHtml({
    source, path, text, expand, format: 'html', options: {}, shell: (_, body) => body,
    id: crypto.randomUUID().replaceAll('-', ''), cancelled,
  })
  const node = document.createElement('div')
  node.className = 'ProseMirror'
  const template = document.createElement('template')
  const placeholder = 'nl-local-image-' + crypto.randomUUID()
  template.innerHTML = page.parts.join(placeholder)
  const images = [...template.content.querySelectorAll('img')]
  let n = 0
  const loaded = new Map()
  let total = 0
  for (const img of images) {
    check()
    if (img.getAttribute('src') !== placeholder) {
      img.replaceWith(document.createTextNode(img.alt || ''))
      continue
    }
    const ref = page.images[n++]
    if (!ref) throw 'operation'
    if (!loaded.has(ref.path)) loaded.set(ref.path, await printImage(vault, ref.path))
    const url = loaded.get(ref.path)
    if (typeof url !== 'string' || !/^data:image\/[a-z0-9+.-]+;base64,/i.test(url)) throw 'pdf_render'
    total += url.length
    if (total > 64 * 1024 * 1024) throw 'too_large'
    img.src = url
  }
  if (n !== page.images.length) throw 'operation'
  check()
  await source.verify()
  node.append(template.content)
  return node
}

// A board is one page fitted to the content, independent of the on-screen
// pan/zoom level. Never include edit handles, the minimap or application chrome.
export async function printBoard(source, output) {
  if (!source?.querySelector('.cv-viewport')) throw 'pdf_render'
  const root = document.createElement('div')
  root.id = 'print-root'
  const drawing = source.cloneNode(true)
  drawing.querySelectorAll('.cv-port,.cv-resize,.cv-guide,.cv-marquee,.cv-temp-edge').forEach(node => node.remove())
  drawing.querySelectorAll('.selected,.cv-connect-target').forEach(node => node.classList.remove('selected', 'cv-connect-target'))
  const viewport = drawing.querySelector('.cv-viewport')
  viewport.removeAttribute('transform')
  drawing.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  drawing.classList.add('oh-print-board')
  const style = document.createElement('style')
  root.append(drawing)
  try {
    document.body.append(root)
    const bounds = viewport.getBBox()
    if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) throw 'pdf_render'
    const landscape = bounds.width > bounds.height
    drawing.setAttribute('viewBox', [bounds.x - 16, bounds.y - 16, bounds.width + 32, bounds.height + 32].join(' '))
    const width = landscape ? 297 : 210, height = landscape ? 210 : 297
    drawing.style.width = (width - 24) + 'mm'
    drawing.style.height = (height - 24) + 'mm'
    style.textContent = '@media print { @page { size: ' + width + 'mm ' + height + 'mm; margin: 0 } }'
    document.head.append(style)
    document.body.setAttribute('data-paged-print', '')
    return await output(root, landscape)
  } finally {
    root.remove()
    style.remove()
    document.body.removeAttribute('data-paged-print')
  }
}

let running = false
export async function exportPdf({ path, canvas, features, text, expand, current }) {
  if (running) return
  const vault = activeVault()
  const title = pdfPrintBaseName(path.replace(/\.canvas$/i, ''))
  const name = title + '.pdf'
  const status = document.createElement('div')
  status.className = 'nl-prompt-overlay oh-printing'
  const panel = document.createElement('div')
  panel.className = 'nl-prompt'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('aria-label', t('status.printPaging'))
  const label = document.createElement('div')
  label.setAttribute('role', 'status')
  label.textContent = t('status.printPaging')
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'nl-prompt-btn'
  button.textContent = t('common.cancel')
  panel.append(label, button)
  status.append(panel)
  let result, cancelled = false, choosing = false, previous
  const app = document.getElementById('app')
  const inert = app?.inert
  const valid = () => !cancelled && current() && vault === activeVault() && !vault?.revoked
  const check = () => { if (!valid()) throw 'cancelled' }
  const cancel = () => {
    if (choosing) return
    cancelled = true
    button.disabled = true
    label.textContent = msg('cancelled')
  }
  const key = event => {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (['Escape', 'Enter', ' '].includes(event.key)) cancel()
  }
  const visibility = () => { if (document.hidden) cancel() }
  // The native save picker can hide ArkWeb. Once that picker takes over,
  // cancellation belongs to the system. Check the original session again
  // when the chosen destination is returned, before opening it for writing.
  const handoff = () => {
    if (!valid()) return false
    choosing = true
    button.hidden = true
    return true
  }
  running = true
  try {
    window.addEventListener('pagehide', cancel)
    window.addEventListener('nl:access-lost', cancel)
    document.addEventListener('visibilitychange', visibility)
    const options = canvas ? null : await printOptionsDialog()
    if ((!canvas && !options) || !valid()) return
    previous = document.activeElement
    if (app) app.inert = true
    document.body.append(status)
    button.onclick = cancel
    button.focus({ preventScroll: true })
    window.addEventListener('keydown', key, true)
    window.noteLumePdfReady = handoff
    const output = async (root, landscape = false) => {
      check()
      if (!root.querySelector('.pagedjs_page, .oh-print-board')) throw 'pdf_render'
      await document.fonts.ready
      await Promise.allSettled([...root.querySelectorAll('img')].map(img => img.decode()))
      check()
      if (!native) { handoff(); await window.print(); return false }
      return savePdf(vault, name, landscape)
    }
    const saved = canvas
      ? await printBoard(document.querySelector('#canvas-mount .cv-svg'), output)
      : await printPaged({ ...options, headingNumbering: features.headingNumbering, listNumbering: features.listNumbering },
        title, output, text == null ? undefined : await renderText(vault, path, text, expand, check), check)
    if (saved && valid()) result = msg('pdf_saved')
  } catch (error) {
    if (error !== 'cancelled' && !cancelled) {
      const detail = error instanceof Error || error === 'pdf_render' ? msg('pdf_render') : explain(error)
      result = t('msg.exportFailed', { err: detail })
    }
  } finally {
    window.removeEventListener('pagehide', cancel)
    window.removeEventListener('nl:access-lost', cancel)
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('keydown', key, true)
    if (window.noteLumePdfReady === handoff) delete window.noteLumePdfReady
    status.remove()
    if (app && previous) app.inert = inert
    if (previous?.isConnected && document.activeElement === document.body) previous.focus({ preventScroll: true })
    running = false
  }
  if (result) await message(result)
}
