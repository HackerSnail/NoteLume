// 检查和下载都允许继续工作。只有用户再次点击安装，才处理未保存内容并短暂阻止输入。
import { t } from './i18n.js'
import {
  checkDesktopUpdate, downloadDesktopUpdate, installDesktopUpdate, releaseDesktopUpdate, messageDialog,
  waitForDesktopWork,
} from './tauri-bridge.js'

let prepare = null, current = null, checking = false, notify = false, committing = false

// 启动、应用菜单和「关于」共享这一个入口。工作区装配完成前不允许安装。
export function setUpdateGuard(handler) { prepare = handler }
export const isPreparingUpdate = () => committing

const reasons = new Set(['managed', 'unavailable', 'working', 'otherWindows', 'check', 'download', 'install'])
const failure = (err, stage) => err === 'updating' ? t('update.updating')
  : t('update.error.' + (reasons.has(err) ? err : stage))
const release = (rid) => { if (rid != null) releaseDesktopUpdate(rid).catch(() => {}) }

function element(tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text) node.textContent = text
  return node
}

function blockEditing() {
  const dialog = element('dialog', 'nl-update-install', t('update.installing'))
  dialog.setAttribute('aria-label', t('update.installing'))
  dialog.addEventListener('cancel', event => event.preventDefault())
  dialog.addEventListener('keydown', event => { event.preventDefault(); event.stopPropagation() })
  document.body.append(dialog)
  try { dialog.showModal() }
  catch (e) { dialog.remove(); throw e }
  return () => { dialog.close(); dialog.remove() }
}

function showOffer(offer, manual) {
  const box = element('aside', 'nl-prompt nl-update')
  const title = t('update.readyTitle', { version: offer.version })
  box.setAttribute('aria-label', title)
  const heading = element('div', 'nl-prompt-title', title)
  const notes = element('div', 'nl-prompt-msg nl-update-notes', String(offer.body || '').trim())
  const status = element('div', 'nl-prompt-msg nl-update-status')
  status.setAttribute('role', 'status')
  const row = element('div', 'nl-prompt-row')
  const later = element('button', 'nl-prompt-btn', t('update.later'))
  const action = element('button', 'nl-prompt-btn primary', t('update.downloadButton'))
  later.type = action.type = 'button'
  row.append(later, action)
  box.append(heading, notes, status, row)
  document.body.append(box)
  let packageId = null, closed = false
  current = { focus: () => (action.disabled ? later : action).focus() }
  if (manual) later.focus()

  function dismiss() {
    if (closed || committing) return
    closed = true
    window.removeEventListener('pagehide', dismiss)
    current = null
    box.remove()
    release(packageId)
    release(offer.rid)
  }

  window.addEventListener('pagehide', dismiss)
  later.addEventListener('click', dismiss)
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss() }
  })

  async function download() {
    action.disabled = true
    status.textContent = t('update.receiving')
    try {
      const rid = await downloadDesktopUpdate(offer.rid, ({ downloaded, total }) => {
        if (closed || packageId != null || !total) return
        const progress = Math.min(100, Math.floor(downloaded * 100 / total))
        status.textContent = t('update.downloading', { progress })
      })
      // 「稍后」可发生在最后一个数据包和验签完成之间。迟到的包绝不能继续安装。
      if (closed) { release(rid); return }
      packageId = rid
      notes.hidden = true
      status.textContent = t('update.verified')
      action.textContent = t('update.installNow')
    } catch (err) {
      if (!closed) status.textContent = failure(err, 'download')
    } finally {
      action.disabled = false
    }
  }

  async function install() {
    if (!prepare) { status.textContent = failure('working'); return }
    committing = true
    later.disabled = action.disabled = true
    status.textContent = t('update.reviewing')
    let unblock
    try {
      const review = await prepare()
      if (review === 'cancelled') { status.textContent = t('update.verified'); return }
      if (typeof review !== 'function') { status.textContent = t('update.' + review); return }
      if (!(await waitForDesktopWork())) { status.textContent = failure('working'); return }
      // showModal 可能触发失焦和输入法提交，最后一次核对必须在它之后且与 IPC 之间不再 await。
      unblock = blockEditing()
      if (!review()) { status.textContent = t('update.unsaved'); return }
      await installDesktopUpdate(packageId)
    } catch (err) {
      status.textContent = failure(err, 'install')
    } finally {
      unblock?.()
      committing = later.disabled = action.disabled = false
    }
  }

  action.addEventListener('click', event => {
    if (closed || action.disabled || committing || event.detail > 1) return
    if (packageId == null) void download()
    else void install()
  })
}

export async function checkForUpdates({ manual = false } = {}) {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__ || committing) return
  if (current) {
    if (manual) current.focus()
    return
  }
  notify ||= manual
  if (checking) return
  checking = true
  try {
    const offer = await checkDesktopUpdate()
    if (offer) showOffer(offer, notify)
    else if (notify) await messageDialog(t('update.upToDate'), 'info')
  } catch (err) {
    if (notify) await messageDialog(failure(err, 'check'), err === 'managed' ? 'info' : 'error')
  } finally {
    checking = notify = false
  }
}
