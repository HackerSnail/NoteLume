// snapshot-panel.js —— P2 版本快照 UI：列出当前文档的历史备份、预览全文、一键回滚
// 依赖 P1 地基：backup_write（保存时写快照）、list_backups（列目录）、read_backup（读快照全文）。
// 与主逻辑解耦：编辑器实例、当前状态、渲染/提示等经 deps 注入。
import {
  listBackups,
  readBackup,
  confirmDialog,
  messageDialog,
} from './tauri-bridge.js'
import { t } from './i18n.js'
import { copyName, saveNoteCopy } from './note-dialogs.js'

export function createSnapshotPanel(deps) {
  const {
    listEl,
    modalEl,
    previewEl,
    labelEl,
    metaEl,
    rollbackBtn,
    closeBtn,
    getVaultRoot,
    getCurrentFile,
    renderMarkdown,
    escapeHtml,
    setStatus,
    getNote,
    rollback,
  } = deps
  let pending = null, generation = 0
  const buttonLabel = rollbackBtn.querySelector('span') || rollbackBtn
  const valid = (target) => target && target.root === getVaultRoot() &&
    target.file === getCurrentFile() && target.note === getNote() && target.note?.current()

  function formatLabel(entry) {
    if (entry.previous) return t('note.previous')
    const m = entry.name.match(entry.legacy ? /(\d{2})-(\d{2})-(\d{2})\.md$/ : /^(\d{2})-(\d{2})-(\d{2})-/)
    return entry.day + (m ? ' ' + m.slice(1).join(':') : '')
  }

  async function refresh() {
    const vaultRoot = getVaultRoot()
    const file = getCurrentFile()
    const target = { root: vaultRoot, file, note: getNote() }
    const turn = ++generation
    if (pending && !valid(pending)) close()
    listEl.innerHTML = ''
    if (!vaultRoot || !file || !target.note) {
      listEl.innerHTML = '<div class="link-empty">' + t('snapshot.needDoc') + '</div>'
      return
    }
    let entries = []
    try {
      entries = await listBackups(vaultRoot, file)
      if (turn !== generation || !valid(target)) return
    } catch (e) {
      if (turn !== generation || !valid(target)) return
      listEl.innerHTML = '<div class="link-empty">' + t('snapshot.readFailed') + '</div>'
      return
    }
    if (!entries.length) {
      listEl.innerHTML =
        '<div class="link-empty">' + t('snapshot.empty') + '<br /><span class="muted">' + t('snapshot.emptyHint') + '</span></div>'
      return
    }
    entries.forEach((entry) => {
      const row = document.createElement('div')
      row.className = 'snapshot-item'
      row.title = entry.path
      row.innerHTML =
        '<span class="snapshot-item-time">' + escapeHtml(formatLabel(entry)) + '</span>' +
        '<span class="snapshot-item-name">' + escapeHtml(entry.legacy ? t('note.legacy') : file) + '</span>'
      row.addEventListener('click', () => openPreview(entry, target))
      listEl.appendChild(row)
    })
  }

  async function openPreview(entry, target) {
    if (!valid(target)) return
    const turn = ++generation
    try {
      const content = await readBackup(target.root, entry.path)
      if (turn !== generation || !valid(target)) return
      pending = { ...target, entry, content }
      buttonLabel.textContent = t(entry.legacy ? 'note.saveCopy' : 'snapshot.rollback')
      labelEl.textContent = formatLabel(entry)
      metaEl.textContent = entry.legacy ? t('note.legacyHint') : t('snapshot.source', { path: entry.path })
      if (entry.legacy) {
        const pre = document.createElement('pre')
        pre.textContent = content
        previewEl.replaceChildren(pre)
      } else previewEl.innerHTML = renderMarkdown(content)
      modalEl.classList.remove('hidden')
      previewEl.scrollTop = 0
    } catch (e) {
      await messageDialog(t('snapshot.readFailedDialog', { err: (e && e.message) || e }))
    }
  }

  function close() {
    modalEl.classList.add('hidden')
    pending = null
    previewEl.innerHTML = ''
  }

  async function doRollback() {
    const chosen = pending
    if (rollbackBtn.disabled || !valid(chosen)) return
    const { entry, content, note } = chosen
    rollbackBtn.disabled = true
    try {
      if (entry.legacy) {
        const saved = await saveNoteCopy(copyName(chosen.file), content)
        if (saved && chosen === pending) close()
        return
      }
      const snap = note.capture()
      const ok = await confirmDialog(
        t('snapshot.rollbackConfirm', { label: formatLabel(entry) }),
        t('snapshot.rollbackLabel'),
      )
      if (!ok || pending !== chosen || !valid(chosen)) return
      if (!note.current(snap)) throw new Error(t('note.editChanged'))
      await rollback(note, snap, content)
      setStatus(t('snapshot.rolledBack', { label: formatLabel(entry) }))
      if (pending === chosen) close()
      void refresh()
    } catch (e) {
      await messageDialog(t('snapshot.rollbackFailed', { err: (e && e.message) || e }))
    } finally { rollbackBtn.disabled = false }
  }

  // —— 一次性接线 ——
  rollbackBtn.addEventListener('click', doRollback)
  closeBtn.addEventListener('click', close)
  modalEl.addEventListener('mousedown', (e) => {
    if (e.target === modalEl) close()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modalEl.classList.contains('hidden')) close()
  })

  return { refresh }
}
