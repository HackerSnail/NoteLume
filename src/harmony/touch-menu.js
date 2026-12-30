import { setIcon } from '../icons.js'
import { t } from '../i18n.js'
import { activeVault } from './commands.js'
import { msg } from './messages.js'
import { imageFileName } from '../image-source.js'

// Keep one set of actions and permission checks. A long press or the
// keyboard menu key dispatches the same contextmenu as a mouse.
let presenting
let dismiss
const eligible = '#filetree .tree-file, #filetree summary, #filetree, .nl-pane-strip .tab, .ProseMirror img, .ProseMirror .oh-image-load'

function targetFor(element) {
  if (!element?.closest || element.closest('.tab-x, .nl-img-grip, dialog, [inert]')) return null
  return element.closest(eligible)
}

function open(target, x, y, holdTreeFocus) {
  if (!target?.isConnected || (target.id !== 'filetree' && !target.getClientRects().length) || document.hidden ||
      activeVault()?.revoked || document.querySelector('dialog[open]')) return
  presenting = { target, holdTreeFocus }
  try {
    target.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, view: window,
    }))
  } finally { presenting = null }
}

export function bindTouchMenus() {
  let pending, timer, releaseTimer, blockRelease = false
  let fieldTouch
  function unblock() {
    clearTimeout(releaseTimer)
    blockRelease = false
  }
  function clear() {
    clearTimeout(timer)
    pending = null
  }
  function hold() {
    const record = pending
    clear()
    if (!record || record.vault !== activeVault()) return
    blockRelease = true
    open(record.target, record.x, record.y)
  }
  window.addEventListener('pointerdown', event => {
    clear()
    unblock()
    fieldTouch = null
    if (event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0) return
    if (event.target.matches?.('.nl-find-input')) fieldTouch = { field: event.target, time: event.timeStamp }
    const target = targetFor(event.target)
    if (!target) return
    pending = { target, vault: activeVault(), id: event.pointerId, x: event.clientX, y: event.clientY }
    timer = setTimeout(hold, 490)
  }, true)
  window.addEventListener('pointermove', event => {
    if (pending && (pending.id !== event.pointerId ||
        Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > 10)) clear()
  }, true)
  for (const name of ['scroll', 'resize']) {
    window.addEventListener(name, clear, true)
  }
  for (const name of ['pointerup', 'pointercancel']) {
    window.addEventListener(name, () => {
      clear()
      // Some WebViews never synthesize a click after a long press. Do not
      // keep suppressing a later keyboard context menu in that case.
      if (blockRelease) releaseTimer = setTimeout(unblock, 500)
    }, true)
  }
  window.addEventListener('blur', clear)
  // A native contextmenu may arrive either side of the timer. Suppress the
  // duplicate and the synthesized click on release, never the next real tap.
  window.addEventListener('contextmenu', event => {
    // On Windows the Menu key can send a second contextmenu on keyup,
    // this time to the button which has just received keyboard focus.
    if (event.button === -1 && event.target.closest?.('.oh-actions button')) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    // A quick second tap to select a search term can synthesize a mouse
    // menu over the replacement field. Long presses and right clicks still
    // have access to the clipboard menu.
    if (fieldTouch?.field === event.target && event.timeStamp - fieldTouch.time < 250) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (presenting || (!blockRelease && (!pending || pending.target !== targetFor(event.target)))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (pending) hold()
  }, true)
  window.addEventListener('click', event => {
    if (!blockRelease || !event.detail) return
    unblock()
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
  function reset() {
    fieldTouch = null
    clear()
    unblock()
    dismiss?.()
  }
  for (const name of ['nl:grant-changed', 'nl:access-lost', 'pagehide']) window.addEventListener(name, reset)
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset() })
}

export function openRootMenu() {
  open(document.querySelector('#filetree'), 0, 0)
}

export function openKeyboardMenu(target, holdTreeFocus) {
  open(target, 0, 0, holdTreeFocus)
}

export function presentTouchMenu(menu, close) {
  if (!presenting) return
  const { target, holdTreeFocus } = presenting
  dismiss = close
  const box = document.createElement('dialog')
  box.className = 'oh-actions'
  const header = document.createElement('header')
  const title = document.createElement('bdi')
  const isTab = target.matches('.tab')
  const image = target.tagName === 'IMG' || target.matches('.oh-image-load')
  const folder = target.tagName === 'SUMMARY' || target.id === 'filetree'
  const label = isTab ? target.querySelector('.tab-name').textContent
    : target.id === 'filetree' ? document.querySelector('#oh-library span').textContent
      : image ? (target.alt || target.__image?.alt || imageFileName(target.__rel || target.__image?.__rel || '', target.getAttribute('src'))) : target.dataset.path
  title.textContent = label
  box.setAttribute('aria-label', label)
  const done = document.createElement('button')
  done.type = 'button'
  done.autofocus = true
  done.setAttribute('aria-label', t('common.close'))
  setIcon(done, 'close')
  done.onclick = close
  setIcon(header, folder ? 'folder' : image || target.matches('.is-img') ? 'image' : 'file')
  header.append(title, done)
  const icons = new Map([
    [t('menu.open'), 'file'], [t('menu.renameMove'), 'pen'], [t('menu.trash'), 'trash'],
    [t('menu.newFileEllipsis'), 'file-plus'], [t('menu.newFolderEllipsis'), 'folder'],
    [t('menu.tabClose'), 'close'], [t('menu.tabCloseOthers'), 'window'], [t('menu.tabPin'), 'pin'],
    [t('menu.copyPath'), 'clipboard'], [msg('cmd.app.revealFile'), 'target'],
    [t('ctx.imgSave'), 'save'], [t('ctx.imgCopy'), 'clipboard'], [t('ctx.imgCopyLink'), 'link'],
  ])
  for (const row of menu.querySelectorAll('.cv-menu-item')) {
    const icon = icons.get(row.textContent.trim())
    const check = row.querySelector('.cv-menu-check:empty')
    if (icon && check) setIcon(check, icon)
  }
  menu.prepend(header)
  box.append(menu)
  const returnFocus = holdTreeFocus?.()
  box.oncancel = event => { event.preventDefault(); close() }
  box.onclick = event => { if (event.target === box) close() }
  box.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    if (!['Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') return close()
    const items = [...menu.querySelectorAll('.cv-menu-item:enabled')]
    if (!items.length) return
    const i = items.indexOf(document.activeElement)
    const next = { Home:0, End:items.length-1, ArrowUp:i<=0 ? items.length-1 : i-1, ArrowDown:(i+1)%items.length }
    items[next[event.key]].focus()
  })
  document.body.append(box)
  box.showModal()
  if (holdTreeFocus) menu.querySelector('.cv-menu-item:enabled')?.focus()
  return () => {
    dismiss = null
    box.close()
    box.remove()
    returnFocus?.()
  }
}
