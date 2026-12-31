// Picker and ArkWeb drops grant bytes for one file. Do not interpret an
// entry.fullPath as a local path or use it to resolve neighboring resources.
import MarkdownIt from 'markdown-it'
import { base64ToBytes } from '../attachments.js'
import { splitFrontmatter } from '../frontmatter.js'
import { t } from '../i18n.js'
import { msg } from './messages.js'
import { activeVault, invoke, local, captureAccess, native, system, explain } from './commands.js'

const maxBytes = 8 * 1024 * 1024
const previewLimit = 128 * 1024
const ext = /\.(?:md|markdown|canvas)$/i
const plain = new MarkdownIt({ html: false, linkify: false }).disable(['link', 'image', 'autolink'])
const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  node.className = cls
  if (text != null) node.textContent = text
  return node
}

export async function readExternal(file) {
  const name = file.name
  if (!name || !ext.test(name) || name.startsWith('.') || /[\\/:<>\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(name)) throw new Error(msg('escape'))
  if (file.size > maxBytes || file.data?.length > Math.ceil(maxBytes / 3) * 4) throw new Error(msg('too_large'))
  const bytes = typeof file.data === 'string' ? base64ToBytes(file.data) : new Uint8Array(await file.arrayBuffer())
  if (bytes.length > maxBytes) throw new Error(msg('too_large'))
  let text
  try {
    // Preserve an original BOM when making a byte-for-byte copy.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (text.includes('\0')) throw new Error()
  } catch { throw new Error(msg('encoding')) }
  const canvas = /\.canvas$/i.test(name)
  let nodes
  if (canvas) {
    try {
      const board = JSON.parse(text.replace(/^\uFEFF/, '') || '{"nodes":[],"edges":[]}')
      if (!Array.isArray(board.nodes) || !Array.isArray(board.edges) ||
          board.nodes.some(n => !n || typeof n !== 'object') || board.edges.some(n => !n || typeof n !== 'object')) throw new Error()
      nodes = board.nodes
    } catch { throw new Error(t('canvas.parseFailed', { err: name })) }
  }
  return { name, text, canvas, nodes }
}

function preview(doc) {
  const view = el('article', 'oh-external-body')
  view.tabIndex = 0
  let limited = false
  if (doc.canvas) {
    let remaining = previewLimit
    for (const node of doc.nodes.slice(0, 250)) {
      const label = [node.text, node.label, node.file, node.url, node.type].find(x => typeof x === 'string') || '…'
      if (remaining) view.append(el('div', 'oh-external-card', label.slice(0, remaining)))
      remaining -= label.length
      if (remaining < 0) { limited = true; break }
    }
    limited ||= doc.nodes.length > 250
  } else {
    const body = splitFrontmatter(doc.text.replace(/^\uFEFF/, '')).body
    // Keep long imports responsive and never create executable markup,
    // images or live links in the preview of an untrusted document.
    limited = body.length > previewLimit
    if (limited) view.append(el('pre', '', body.slice(0, previewLimit) + '\n…'))
    else view.innerHTML = plain.render(body)
  }
  if (limited) view.prepend(el('p', 'oh-preview-hint', msg('partial_preview')))
  return view
}

function availableName(name, dest, tree) {
  let entries = tree
  for (const dir of dest.split('/').filter(Boolean)) {
    entries = entries.find(e => e.name === dir && e.type === 'folder')?.children
    if (!entries) throw new Error(msg('not_found'))
  }
  const reserved = new Set(entries.map(e => e.name.toLowerCase()))
  const dot = name.lastIndexOf('.')
  let candidate = name
  for (let n = 2; reserved.has(candidate.toLowerCase()); n++) {
    candidate = name.slice(0, dot) + '-' + n + name.slice(dot)
  }
  return candidate
}

let reviewing = false
export async function reviewExternal(file, dest = '', vault = activeVault()) {
  if (reviewing) throw new Error(msg('busy'))
  reviewing = true
  try {
    const assertCurrent = captureAccess(vault)
    assertCurrent()
    const doc = await readExternal(file)
    assertCurrent()
    const vaultRoot = vault.root
    const tree = await invoke('scan_vault', { vaultRoot })
    assertCurrent()
    const name = availableName(doc.name, dest, tree)
    const path = dest ? dest + '/' + name : name
    const box = el('dialog', 'nl-note-dialog oh-external')
    box.setAttribute('aria-label', msg('file_preview'))
    const heading = el('header', 'oh-external-head')
    const filename = el('strong', '', doc.name)
    filename.title = doc.name
    heading.append(filename, el('span', '', msg('file_preview')))
    const target = el('div', 'oh-external-target', (local() ? msg('scratch') : vault.name) + ' / ' + path)
    target.title = target.textContent
    const row = el('div', 'nl-note-actions')
    const cancel = el('button', 'nl-prompt-btn', t('common.cancel'))
    const copy = el('button', 'nl-prompt-btn primary', msg('file_copy'))
    cancel.type = copy.type = 'button'
    row.append(cancel, copy)
    box.append(heading, preview(doc), target, row)
    const accepted = await new Promise(resolve => {
      const cancelReview = () => close(false)
      const close = value => {
        for (const event of ['nl:access-lost', 'nl:grant-changed']) window.removeEventListener(event, cancelReview)
        box.close()
        box.remove()
        resolve(value)
      }
      for (const event of ['nl:access-lost', 'nl:grant-changed']) window.addEventListener(event, cancelReview)
      box.oncancel = event => { event.preventDefault(); close(false) }
      box.onkeydown = event => {
        event.stopPropagation()
        if (event.key === 'Escape') { event.preventDefault(); close(false) }
        else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          close(true)
        }
      }
      cancel.onclick = () => close(false)
      copy.onclick = () => close(true)
      document.body.append(box)
      box.showModal()
      cancel.focus({ preventScroll: true })
    })
    if (!accepted) return null
    assertCurrent()
    // The suggestion is advisory. The native writer always creates exclusively
    // even if another app has created that name while the dialog was visible.
    if (doc.canvas) await invoke('create_canvas', { vaultRoot, path, content: doc.text })
    else await invoke('create_md_file', { vaultRoot, args: { path, content: doc.text } })
    assertCurrent()
    return path
  } finally {
    reviewing = false
    window.dispatchEvent(new window.Event('nl:external-review-ended'))
  }
}

// A FileOpen launch can precede the WebView, or arrive while the previous
// preview is still open. Drain one native item at a time, leaving the URI
// in ArkTS. The notification itself never contains a path or document text.
export function bindDocumentOpen(handle, fail) {
  if (!native) return
  const blocking = 'dialog[open],.nl-prompt-overlay,.nl-docx-overlay,.nl-palette-overlay,.nl-daily-overlay:not(.hidden),.nl-imgv:not(.hidden),.oh-printing,#app[inert]'
  let running = false, requested = false, pending = null
  const changes = new MutationObserver(() => { if (!document.querySelector(blocking)) void drain() })
  async function drain() {
    if (running || !requested || document.hidden || activeVault()?.revoked) return
    running = true
    changes.disconnect()
    let skipped = 0
    try {
      while (requested && !document.hidden && !activeVault()?.revoked) {
        if (reviewing || document.querySelector(blocking)) {
          changes.observe(document.body, { childList: true, subtree: true, attributes: true,
            attributeFilter: ['open', 'hidden', 'inert', 'class'] })
          return
        }
        if (!pending) {
          requested = false
          try {
            pending = await system('takeDocument')
            skipped = 0
          }
          catch (error) {
            // An unreadable FileOpen item has already been removed from the
            // queue. The native queue holds eight items plus an overflow
            // report. A disconnected bridge must not spin on cancellations.
            skipped++
            requested ||= skipped <= 8 && ['io', 'too_large', 'permission_lost', 'not_found', 'cancelled'].includes(error)
            if (error !== 'cancelled') await fail(new Error(explain(error)))
          }
          if (pending) requested = true
          continue
        }
        const item = pending
        pending = null
        const vault = activeVault()
        try {
          await handle(item, captureAccess(vault))
        } catch (error) {
          if (vault === activeVault() && !vault.revoked) await fail(error)
        }
      }
    } finally { running = false }
  }
  window.noteLumeOpenDocument = () => { requested = true; void drain() }
  window.addEventListener('focus', drain)
  window.addEventListener('nl:external-review-ended', drain)
  document.addEventListener('visibilitychange', drain)
  window.addEventListener('nl:grant-changed', () => { queueMicrotask(drain) })
  window.noteLumeOpenDocument()
}

// Intercept document files before ProseMirror or the desktop path collector
// can treat a filename as text or a granted filesystem path. Image-only drops
// remain with the normal editor / attachment handlers.
export function bindDocumentDrop(root, handle, fail, clearHover = () => {}) {
  let processing = false
  const hasType = (event, type) => Array.from(event.dataTransfer?.types || []).includes(type)
  const clear = () => {
    root.classList.remove('nl-drop-on')
    clearHover()
  }
  root.addEventListener('dragover', event => {
    if (hasType(event, 'application/notelume-tree') || !hasType(event, 'Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    root.classList.add('nl-drop-on')
  })
  root.addEventListener('dragleave', event => { if (!root.contains(event.relatedTarget)) clear() })
  root.addEventListener('dragend', clear)
  root.addEventListener('drop', event => {
    clear()
    if (hasType(event, 'application/notelume-tree')) return
    const items = Array.from(event.dataTransfer?.files || [])
    if (items.length || hasType(event, 'Files')) event.preventDefault()
    if (!items.some(f => ext.test(f.name) || /\.docx$/i.test(f.name))) return
    event.stopImmediatePropagation()
    const current = activeVault()
    if (!current || current.revoked || reviewing || processing || document.querySelector('dialog[open],.nl-prompt-overlay,.nl-docx-overlay')) return
    if (items.length > 8 || items.reduce((sum, f) => sum + f.size, 0) > 32 * 1024 * 1024) {
      void fail(new Error(msg('too_large')))
      return
    }
    processing = true
    void handle(items, event.target, captureAccess(current)).catch(fail).finally(() => { processing = false })
  }, true)
}
