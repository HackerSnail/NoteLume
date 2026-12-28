// 冲突与草稿只显示纯文本，不能渲染来自旧库的 HTML、远程图片或插件内容。
import { t } from './i18n.js'
import { noteFormat, noteText } from './note-session.js'
import {
  confirmDialog, pickSaveAs, createMdFile, readNoteWithVersion,
  listNoteDrafts, readNoteDraft, forgetNoteDraft,
} from './tauri-bridge.js'

function el(tag, cls, text) {
  const node = document.createElement(tag)
  node.className = cls
  if (text != null) node.textContent = text
  return node
}

function button(label, click, style = '') {
  const b = el('button', ('nl-prompt-btn ' + style).trim(), label)
  b.type = 'button'
  b.addEventListener('click', click)
  return b
}

function modal(title, build) {
  return new Promise((resolve) => {
    const dialog = el('dialog', 'nl-note-dialog')
    dialog.setAttribute('aria-label', title)
    const active = document.activeElement
    let closed = false
    function close(value = 'cancel') {
      if (closed) return
      closed = true
      if (dialog.open && dialog.close) dialog.close()
      dialog.remove()
      active?.focus?.({ preventScroll: true })
      resolve(value)
    }
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close() })
    // 防止编辑器快捷键穿透到背后的文稿。
    dialog.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); close() }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') event.preventDefault()
    })
    dialog.append(el('h2', 'nl-note-title', title))
    build(dialog, close)
    document.body.append(dialog)
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
    dialog.querySelector('[data-initial]')?.focus()
  })
}

function formatLabel(raw) {
  const fmt = noteFormat(raw)
  const eol = fmt.mixed ? t('note.mixedShort') : { '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' }[fmt.eol]
  return (fmt.bom ? 'UTF-8 BOM' : 'UTF-8') + ' · ' + eol
}

// 用公共前缀和后缀框出变动区间，避免在大文稿上分配行数平方量级的矩阵。
export function changedRange(left, right) {
  let start = 0, end = 0
  const len = Math.min(left.length, right.length)
  while (start < len && left[start] === right[start]) start++
  while (end < len - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end++
  const lines = left.slice(0, start).split('\n').length
  return { start, end, lines }
}

function comparison(mine, disk, error) {
  const grid = el('div', 'nl-note-compare')
  const left = noteText(mine), right = disk == null ? null : noteText(disk)
  const range = right == null || left === right ? null : changedRange(left, right)
  const panels = []
  for (const [title, raw, plain] of [[t('note.mine'), mine, left], [t('note.disk'), disk, right]]) {
    const section = el('section', 'nl-note-side')
    const caption = el('header', 'nl-note-caption')
    caption.append(el('strong', '', title))
    if (raw != null) caption.append(el('span', '', formatLabel(raw)))
    const preview = el('pre', 'nl-note-text')
    preview.tabIndex = 0
    preview.setAttribute('aria-label', title)
    if (plain == null) preview.textContent = error || t('note.unavailable')
    else if (!range) preview.textContent = plain
    else {
      const stop = plain.length - range.end
      const part = el('mark', 'nl-note-changed', plain.slice(range.start, stop))
      preview.append(plain.slice(0, range.start), part, plain.slice(stop))
    }
    section.append(caption, preview)
    panels.push(preview)
    grid.append(section)
  }
  const info = el('div', 'nl-note-diff')
  if (range) {
    info.append(button(t('note.locate', { line: range.lines }), () => {
      for (const panel of panels) {
        const changed = panel.querySelector('mark')
        panel.scrollTop = Math.max(0, changed.offsetTop - panel.clientHeight / 3)
      }
    }, 'nl-note-jump'))
  } else if (disk != null) {
    info.textContent = t(mine === disk ? 'note.identical' : 'note.formatOnly')
  }
  grid.append(info)
  return grid
}

export function reviewNote({ rel, mine, disk, issue, error, draftError, draftedAt, mixed, copyOnly = false }) {
  return modal(t('note.review'), (dialog, close) => {
    dialog.append(el('div', 'nl-note-path', rel))
    const message = el('div', 'nl-note-reason', t('note.' + issue))
    if (mixed && issue !== 'mixed' && !noteFormat(mine).mixed) message.append(' ' + t('note.mixed'))
    if (error) message.append(' ' + error)
    dialog.append(message)
    if (draftError) dialog.append(el('div', 'nl-note-error', t('note.draftFailure', { err: draftError })))
    else if (draftedAt) dialog.append(el('div', 'nl-note-meta', t('note.checkpoint', { time: new Date(draftedAt).toLocaleTimeString() })))
    dialog.append(comparison(mine, disk?.content, error))
    const row = el('div', 'nl-note-actions')
    const cancel = button(t('note.keep'), () => close('cancel'))
    cancel.dataset.initial = 'yes'
    row.append(cancel)
    if (!copyOnly && disk) {
      row.append(button(t('note.reload'), () => close('reload')))
      if (issue === 'mixed') row.append(button(t('note.normalize'), () => close('normalize')))
      else if (issue === 'conflict' && mine !== disk.content) {
        row.append(button(t('note.overwrite'), () => close('overwrite'), 'nl-note-danger'))
      } else row.append(button(t('note.retry'), () => close('retry')))
    } else if (!copyOnly && (issue === 'failed' || issue === 'uncertain')) {
      row.append(button(t('note.retry'), () => close('retry')))
    }
    row.append(button(t('note.saveCopy'), () => close('copy'), 'primary'))
    dialog.append(row)
  })
}

export function splitAbs(p) {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  if (i < 0) return { dir: '', name: p }
  // 盘符根 C:\ 和 POSIX 根 / 必须保留分隔符。
  const root = i === 0 || (i === 2 && p[1] === ':')
  return { dir: p.slice(0, root ? i + 1 : i), name: p.slice(i + 1) }
}

export function copyName(rel) {
  return rel.split('/').pop().replace(/(\.md|\.markdown|\.canvas)$/i, '-' + t('note.copySuffix') + '$1')
}

// 只对用户点开的记录查证。目标相同只能证明当前字节一致，不能证明最后一个写入者。
export function recoveredStatus(draft, disk) {
  const op = draft.operation
  if (!op || !disk || op.rootId !== disk.rootId) return null
  if (op.targetRevision === disk.revision) return 'note.targetPresent'
  if (op.expected === disk.revision) return 'note.targetPending'
  return 'note.targetChanged'
}

// 即使原生对话框选中了已存在文件，恢复副本也只能排他新建。成功后核对实际字节。
export async function saveNoteCopy(suggested, content) {
  const abs = await pickSaveAs(suggested)
  if (!abs) return null
  const { dir, name } = splitAbs(abs)
  const rel = await createMdFile(dir, name, content)
  const snapshot = await readNoteWithVersion(dir, rel)
  if (snapshot.content !== content) throw new Error(t('note.uncertain'))
  return { root: dir, rel, snapshot, label: abs.slice(0, -name.length) + rel }
}

export function recoverNotes(canvas) {
  return modal(t('cmd.app.recoverNotes'), (dialog, close) => {
    const body = el('div', 'nl-note-recovery')
    const message = el('div', 'nl-note-meta')
    message.setAttribute('role', 'status')
    const row = el('div', 'nl-note-actions')
    const done = button(t('common.close'), () => close())
    done.dataset.initial = 'yes'
    dialog.append(message, body, row)
    let generation = 0
    const active = (id) => dialog.isConnected && id === generation
    const report = (e) => {
      message.className = 'nl-note-error'
      message.textContent = e?.message || String(e)
    }
    async function refresh() {
      const turn = ++generation
      message.className = 'nl-note-meta'
      message.textContent = t('note.localOnly')
      row.replaceChildren(done)
      body.replaceChildren()
      try {
        const { items, unreadable } = await listNoteDrafts()
        if (!active(turn)) return
        if (unreadable) report(t('note.unreadable', { n: unreadable }))
        if (!items.length) body.append(el('p', 'nl-note-empty', t('note.noDrafts')))
        for (const item of items) {
          const itemBtn = button('', () => preview(item), 'nl-note-row')
          itemBtn.append(el('strong', '', item.path), el('time', '', new Date(item.updatedAt).toLocaleString()),
            el('span', '', item.vaultRoot))
          body.append(itemBtn)
        }
        row.prepend(button(t('note.refresh'), refresh))
      } catch (e) { if (active(turn)) report(e) }
    }
    async function preview(item) {
      const turn = ++generation
      try {
        const draft = await readNoteDraft(item)
        if (!active(turn)) return
        let disk, error
        const board = canvas && /\.canvas$/i.test(draft.path)
        try { disk = await (board ? canvas.read : readNoteWithVersion)(draft.vaultRoot, draft.path) }
        catch (e) { error = e?.message || String(e) }
        if (!active(turn)) return
        message.className = 'nl-note-meta'
        const status = recoveredStatus(draft, disk)
        message.textContent = (status ? t(status) + ' ' : '') + t('note.localOnly')
        body.replaceChildren(el('div', 'nl-note-path', draft.vaultRoot + ' · ' + draft.path),
          comparison(draft.content, disk?.content, error))
        const forget = button(t('note.forget'), async () => {
          forget.disabled = true
          try {
            if (await confirmDialog(t('note.confirmForget', { name: item.path })) && active(turn)) {
              await forgetNoteDraft(item)
              if (active(turn)) await refresh()
            }
          } catch (e) { if (active(turn)) report(e) }
          finally { forget.disabled = false }
        }, 'nl-note-danger')
        const save = button(t('note.saveCopy'), async () => {
          save.disabled = true
          try {
            const result = await (board ? canvas.saveCopy : saveNoteCopy)(copyName(draft.path), draft.content)
            if (result && active(turn)) {
              message.className = 'nl-note-meta'
              message.textContent = t('status.savedTo', { abs: result.label })
            }
          } catch (e) { if (active(turn)) report(e) }
          finally { save.disabled = false }
        }, 'primary')
        row.replaceChildren(button(t('note.back'), refresh), forget, done, save)
        row.firstChild.focus()
      } catch (e) { if (active(turn)) report(e) }
    }
    void refresh()
  })
}
