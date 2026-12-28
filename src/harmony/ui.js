import { setIcon } from '../icons.js'
import { t, onLocaleChange } from '../i18n.js'
import { msg } from './messages.js'
import { activeVault, local, ai, captureAccess, dirName, invoke, system } from './commands.js'
import { revealEntry } from './tree-view.js'
import { message } from './dialog.js'
import { openTrash } from './trash.js'

const $ = selector => document.querySelector(selector)
const narrowWindow = matchMedia('(max-width: 799px)')
const touch = matchMedia('(pointer: coarse)')
const spacious = matchMedia('(min-width: 1130px)')
const html = document.documentElement
// A software keyboard can reduce the window to 360px on a wide PC. Only
// a short physical screen should trigger the landscape phone controls.
function isCompact() {
  if (narrowWindow.matches) return true
  if (['pc', '2in1', 'tablet'].includes(html.dataset.device)) return false
  const shortSide = Math.min(screen.width, screen.height)
  return (touch.matches || html.dataset.device === 'phone') && shortSide > 0 && shortSide <= 480
}
export function updateLibrary() {
  const shelf = $('#oh-library')
  if (!shelf) return
  const current = activeVault()
  const label = shelf.querySelector('span')
  label.textContent = local() ? msg('scratch') : current.name
  label.title = label.textContent
  const badge = shelf.querySelector('small')
  badge.textContent = msg('temporary')
  badge.title = msg('temporaryHint')
  badge.hidden = !current.temporary
  shelf.toggleAttribute('data-temporary', !!current.temporary)
}
function button(id, icon, key, fn) {
  const node = document.createElement('button')
  node.type = 'button'
  node.id = 'oh-' + id
  const update = () => {
    const label = msg(key)
    node.title = label
    node.setAttribute('aria-label', label)
    setIcon(node, icon, '')
  }
  update()
  onLocaleChange(update)
  node.addEventListener('click', fn)
  return node
}

export function mount(api) {
  if (['pc', '2in1', 'tablet'].includes(html.dataset.device)) {
    let marker = 0, timer
    const refresh = () => {
      const seq = ++marker
      system('window', { operation: 'freeform' }).then(free => {
        if (seq === marker) html.toggleAttribute('data-free-window', free === true)
      }).catch(() => {})
    }
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(refresh, 200) })
  }
  const toolbar = $('.toolbar'), menu = $('#nl-menubar'), tools = $('#tools-pop')
  const corner = $('.side-corner'), sidebar = $('#sidebar'), inspector = $('#inspector')
  const leftVisible = () => html.dataset.drawer === 'files' || html.dataset.drawer === 'outline'
  const rightVisible = () => html.dataset.drawer === 'inspector' || html.dataset.drawer === 'ai'
  const shade = document.createElement('div')
  shade.id = 'oh-shade'
  $('.body').append(shade)
  const brand = document.createElement('button')
  brand.id = 'oh-brand'
  brand.type = 'button'
  const setBrand = () => {
    brand.textContent = t('ui.appName')
    brand.title = t('cmd.app.palette')
  }
  setBrand()
  onLocaleChange(setBrand)
  brand.addEventListener('click', () => api.run('app.palette'))
  toolbar.prepend(brand)

  const newBtn = button('new', 'file-plus', 'cmd.app.newFile', () => { close(); api.run('app.newFile') })
  const writeBtn = button('save', 'save', 'cmd.app.save', () => api.run('app.save'))
  const sourceBtn = button('source', 'code', 'cmd.app.sourceMode', () => api.run('app.sourceMode'))
  const palette = button('commands', 'terminal', 'cmd.app.palette', () => api.run('app.palette'))
  const phone = document.createElement('nav')
  phone.id = 'oh-phone'
  phone.append(newBtn, writeBtn, sourceBtn, palette)
  toolbar.insertBefore(phone, $('#btn-tools'))
  const openBtn = button('open', 'folder', 'cmd.app.openFolder', () => { close(); api.openFolder() })
  const createBtn = button('create', 'file-plus', 'cmd.app.newFile', () => { close(); api.run('app.newFile') })
  const shelf = document.createElement('div')
  shelf.id = 'oh-library'
  shelf.append(document.createElement('span'), document.createElement('small'), openBtn, createBtn)
  sidebar.querySelector('.panel').prepend(shelf)
  updateLibrary()
  onLocaleChange(updateLibrary)
  const trashBtn = button('trash', 'trash', 'bin', openTrash)
  sidebar.querySelector('.search-box').append(trashBtn)

  const inline = document.createElement('div')
  inline.id = 'oh-tools'
  const grouped = [...tools.children]
  toolbar.insertBefore(inline, corner)
  const panesBtn = button('panes', 'window', 'cmd.app.splitH', () => {
    const ids = [...document.querySelectorAll('.nl-pane')]
    const next = ids[(ids.indexOf($('.nl-pane.focused')) + 1) % ids.length]
    if (next) api.focus(next.dataset.paneId)
  })
  phone.prepend(panesBtn)
  function syncPanes() {
    panesBtn.hidden = document.querySelectorAll('.nl-pane').length < 2
  }
  new MutationObserver(syncPanes).observe($('#editor-pane'), { childList: true, subtree: true })
  syncPanes()
  function close() {
    delete html.dataset.drawer
    $('#editor-pane').inert = false
    syncDrawer()
  }
  function syncDrawer() {
    const narrow = isCompact()
    sidebar.inert = narrow && !leftVisible()
    inspector.inert = narrow && !rightVisible()
    if (narrow) {
      $('#editor-pane').inert = !!html.dataset.drawer
      for (const btn of corner.querySelectorAll('button')) {
        btn.setAttribute('aria-expanded', String((btn.dataset.tab || 'inspector') === html.dataset.drawer))
      }
    } else {
      for (const btn of corner.querySelectorAll('button')) btn.removeAttribute('aria-expanded')
    }
  }
  function show(name) {
    if (!isCompact()) return
    if (html.dataset.drawer === name) { close(); return }
    html.dataset.drawer = name
    if (leftVisible()) api.setSideTab(name)
    else if (name === 'ai') api.setAiPanel(false)
    else api.setInspector(false)
    syncDrawer()
  }
  // A scratch notebook has no public filesystem path. Locate the selected
  // item in both kinds of vault and offer a system picker only for real grants.
  const tree = $('#filetree'), location = document.createElement('div')
  location.id = 'oh-location'
  location.hidden = true
  const path = document.createElement('bdi')
  path.setAttribute('role', 'status')
  let target = null
  function clearLocation() {
    target = null
    location.hidden = true
    path.textContent = ''
    path.removeAttribute('title')
    tree.querySelector('.oh-located')?.classList.remove('oh-located')
  }
  const hideLocation = button('unlocate', 'close', 'common.close', clearLocation)
  const nearby = button('nearby', 'folder', 'nearby', async () => {
    if (!target || nearby.disabled) return
    const { vault, rel, dest } = target
    const check = captureAccess(vault)
    nearby.disabled = true
    try {
      check()
      const picked = await invoke('pick_nearby', { vaultRoot: vault.root, rel })
      check()
      if (!picked) return
      if (isCompact()) close()
      await api.reviewNearby(picked, dest, check)
    } catch (error) {
      if (error.code !== 'cancelled' && vault === activeVault()) await message(error.message || String(error))
    } finally { nearby.disabled = false }
  })
  location.append(path, nearby, hideLocation)
  tree.before(location)
  window.addEventListener('nl:locate', ({ detail: { vault, rel } }) => {
    if (vault !== activeVault() || vault.revoked) return
    clearLocation()
    if (isCompact()) {
      if (html.dataset.drawer !== 'files') show('files')
    } else {
      api.setSidebar(false)
      api.setSideTab('files')
    }
    $('#search-input').value = ''
    $('#search-results').replaceChildren()
    location.hidden = false
    nearby.hidden = local()
    path.textContent = path.title = rel || (local() ? msg('scratch') : vault.name)
    const row = revealEntry(tree, rel)
    if (!row) {
      clearLocation()
      void message(msg('not_found'))
      return
    }
    if (row !== tree) row.classList.add('oh-located')
    target = { vault, rel, dest: row.dataset.kind === 'file' ? dirName(rel) : rel }
  })
  for (const event of ['nl:grant-changed', 'nl:access-lost', 'nl:vault-changed']) {
    window.addEventListener(event, clearLocation)
  }
  $('#search-input').addEventListener('input', clearLocation)
  tree.addEventListener('click', clearLocation)
  corner.addEventListener('click', e => {
    if (!isCompact()) return
    const btn = e.target.closest('button')
    if (!btn) return
    e.stopImmediatePropagation()
    show(btn.dataset.tab || 'inspector')
  }, true)
  sidebar.addEventListener('click', e => {
    if (!isCompact()) return
    const tab = e.target.closest('.side-tab')
    if (tab) { html.dataset.drawer = tab.dataset.tab; syncDrawer() }
    if (e.target.closest('.tree-file,.outline-item,.search-hit,.search-result,.sr-item')) close()
  })
  shade.addEventListener('click', close)
  function layout() {
    const next = isCompact() ? 'phone' : 'pc'
    const changed = html.dataset.formFactor !== next
    if (changed) html.dataset.formFactor = next
    const dst = next === 'pc' && spacious.matches ? inline : tools
    if (grouped[0].parentElement !== dst) {
      tools.hidden = true
      $('#btn-tools').setAttribute('aria-expanded', 'false')
      dst.append(...grouped)
    }
    if (changed) close()
  }
  let keyboardLimit = 0
  function viewport() {
    const vv = window.visualViewport
    const top = vv?.offsetTop || 0
    const height = vv?.height || innerHeight
    const limit = keyboardLimit / (window.devicePixelRatio || 1) - top
    html.style.setProperty('--oh-viewport', (limit > 0 ? Math.min(height, limit) : height) + 'px')
    html.style.setProperty('--oh-top', top + 'px')
  }
  window.noteLumeKeyboardLimit = px => {
    keyboardLimit = Number.isFinite(px) && px > 0 ? px : 0
    viewport()
  }
  touch.addEventListener('change', layout)
  window.addEventListener('resize', layout)
  window.visualViewport?.addEventListener('resize', viewport)
  window.visualViewport?.addEventListener('scroll', viewport)
  window.addEventListener('resize', viewport)
  layout()
  viewport()
  const dismissible = '.nl-prompt-overlay,.nl-docx-overlay,.ai-mode-menu,.cv-menu,.nl-palette-overlay,#tools-pop:not([hidden]),.snapshot-modal:not(.hidden)'
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && html.dataset.drawer && !$(dismissible + ',dialog[open],.nl-daily-overlay:not(.hidden)')) {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }, true)
  window.noteLumeBack = () => {
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1)
    if (dialog) {
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
      return true
    }
    if ($(dismissible)) {
      (document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    }
    const daily = $('.nl-daily-overlay:not(.hidden) .nl-daily-close')
    if (daily) { daily.click(); return true }
    if (html.dataset.drawer) { close(); return true }
    if (document.activeElement?.matches('input,textarea,[contenteditable=true]')) {
      document.activeElement.blur()
      return true
    }
    void api.flush()
    return false
  }
  function background() {
    api.stopAi(false)
    ai.cancelAll()
    void api.flush()
  }
  window.addEventListener('pagehide', background)
  document.addEventListener('visibilitychange', () => { if (document.hidden) background() })
  const reconnect = document.createElement('button')
  reconnect.id = 'oh-reconnect'
  reconnect.type = 'button'
  reconnect.setAttribute('aria-live', 'assertive')
  reconnect.onclick = async () => {
    if (reconnect.disabled) return
    reconnect.disabled = true
    try { await api.reconnect() }
    catch (error) { await message(error.message || String(error)) }
    finally { reconnect.disabled = false }
  }
  toolbar.after(reconnect)
  const showLost = () => {
    if (html.hasAttribute('data-access-lost')) return
    html.setAttribute('data-access-lost', '')
    reconnect.textContent = local() ? msg('reload') : msg('reconnect') + ' · ' + activeVault().name
    api.stopAi(true)
    void api.flush()
  }
  window.addEventListener('nl:access-lost', showLost)
  if (activeVault()?.revoked) showLost()
  html.setAttribute('data-workspace-ready', '')
  return {
    toggle(name) {
      if (!isCompact()) return false
      if (name === 'files' && leftVisible()) close()
      else show(name)
      return true
    },
    search() {
      if (!isCompact()) return false
      if (html.dataset.drawer !== 'files') show('files')
      return true
    },
    visible(name) {
      if (!isCompact()) return undefined
      return name === 'files' ? leftVisible() : html.dataset.drawer === name
    },
  }
}
