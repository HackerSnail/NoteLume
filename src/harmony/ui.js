import { setIcon } from '../icons.js'
import { t, onLocaleChange } from '../i18n.js'
import { msg } from './messages.js'
import { activeVault, local, ai, captureAccess, dirName, invoke, system } from './commands.js'
import { bindTreeKeys, revealEntry } from './tree-view.js'
import { message } from './dialog.js'
import { openTrash } from './trash.js'
import { bindTouchMenus, openKeyboardMenu, openRootMenu } from './touch-menu.js'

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

function labelEmpty(hint) {
  hint.querySelector('.oh-empty-tip').textContent = t('pn.emptyHint')
  setIcon(hint.querySelector('.oh-empty-browse'), 'folder', msg('browseNotes'))
  setIcon(hint.querySelector('.oh-empty-new'), 'file-plus', msg('newNote'))
}

export function populateEmpty(hint) {
  const text = document.createElement('span')
  text.className = 'oh-empty-tip'
  hint.append(text)
  for (const cls of ['oh-empty-browse', 'oh-empty-new']) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = cls
    hint.append(btn)
  }
  labelEmpty(hint)
}

export function mount(api, treeView) {
  bindTouchMenus()
  // A convertible can keep its wide layout while switching between fingers,
  // a pen and a mouse. Follow the input that initiated navigation. Screen
  // size and the presence of a touch digitizer alone cannot tell us which.
  let directTouch = false
  window.addEventListener('pointerdown', event => {
    directTouch = event.pointerType === 'touch' || event.pointerType === 'pen'
  }, true)
  window.addEventListener('keydown', event => {
    if (event.isTrusted && !event.isComposing) directTouch = false
  }, true)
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
  const createBtn = button('create', 'plus', 'cmd.app.newFile', openRootMenu)
  const labelCreate = () => {
    createBtn.title = [t('menu.newFileEllipsis'), t('menu.newFolderEllipsis')].join(' / ')
    createBtn.setAttribute('aria-label', createBtn.title)
    createBtn.setAttribute('aria-haspopup', 'dialog')
  }
  labelCreate()
  onLocaleChange(labelCreate)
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
  const panesBtn = button('panes', 'window', 'switchPane', () => {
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
  onLocaleChange(() => document.querySelectorAll('.nl-pane-empty').forEach(labelEmpty))
  $('#editor-pane').addEventListener('click', async event => {
    const btn = event.target.closest('.nl-pane-empty button')
    if (!btn || !isCompact()) return
    const pane = btn.closest('.nl-pane')
    if (!pane.classList.contains('focused')) await api.focus(pane.dataset.paneId)
    if (!btn.isConnected || !pane.classList.contains('focused')) return
    if (btn.classList.contains('oh-empty-browse')) show('files')
    else api.run('app.newFile')
  })
  // A scratch notebook has no public filesystem path. Locate the selected
  // item in both kinds of vault and offer a system picker only for real grants.
  const tree = $('#filetree'), location = document.createElement('div')
  // Menus and filename prompts temporarily take focus. Keep their owner
  // visible across layout changes. A rescan can replace the original node.
  let pendingTreeAction
  function holdTreeFocus() {
    const row = document.activeElement
    if (!tree.contains(row) || !row.matches('summary[data-path],.tree-file[data-path]')) return
    const path = row.dataset.path, vault = activeVault()
    function release() {
      if (pendingTreeAction !== release) return
      pendingTreeAction = null
      if (document.activeElement === document.body && !document.hidden && vault === activeVault() && !vault?.revoked) {
        treeView.focus(tree, path)
      }
    }
    pendingTreeAction = release
    return release
  }
  window.noteLumeFileActions = () => {
    const row = document.activeElement
    if (!tree.contains(row) || !row.matches('summary[data-path],.tree-file[data-path]') ||
        document.hidden || row.closest('[inert]') || $('dialog[open],.nl-prompt-overlay,.nl-docx-overlay')) return
    openKeyboardMenu(row, holdTreeFocus)
  }
  bindTreeKeys(tree, {
    open(path) { close(); api.openFile(path, false, { edit: true }) },
    actions: window.noteLumeFileActions,
  })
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
    api.resetVaultResults()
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
  inspector.addEventListener('click', e => {
    if (isCompact() && e.target.closest('.link-item,.tag-doc-item')) close()
  })
  shade.addEventListener('click', close)
  function layout() {
    const next = isCompact() ? 'phone' : 'pc'
    const changed = html.dataset.formFactor !== next
    if (changed) {
      // Resolve ownership before changing display or inert. Hiding a focused
      // tree row even briefly can redirect the next F2 to the open document.
      const active = document.activeElement
      // A mouse click also leaves focus on checkboxes and buttons. Do not
      // turn that incidental focus into a drawer over the next editor tap.
      const navigating = active?.matches(':focus-visible, #search-input, .ai-input')
      const left = pendingTreeAction || (navigating && sidebar.contains(active))
      const right = navigating && inspector.contains(active)
      if (next === 'phone' && left) html.dataset.drawer = tree.classList.contains('hidden') ? 'outline' : 'files'
      else if (next === 'phone' && right) html.dataset.drawer = active.closest('#ai-panel') ? 'ai' : 'inspector'
      else if (next === 'pc' && left && sidebar.classList.contains('hidden')) api.setSidebar(false)
      html.dataset.formFactor = next
      if (next === 'phone' && (left || right)) syncDrawer()
      else close()
    }
    const dst = next === 'pc' && spacious.matches ? inline : tools
    if (grouped[0].parentElement !== dst) {
      tools.hidden = true
      $('#btn-tools').setAttribute('aria-expanded', 'false')
      dst.append(...grouped)
    }
  }
  let keyboardLimit = 0, caretFrame = 0
  function revealCaret() {
    caretFrame = 0
    const editor = document.activeElement
    const selection = window.getSelection()
    if (!editor?.matches('.ProseMirror,.cm-content') || !selection?.isCollapsed ||
        !selection.rangeCount || !editor.contains(selection.focusNode)) return
    const pane = editor.closest('.nl-pane')
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    if (!pane || !rect.height) return
    const bar = pane.querySelector(':scope > .nl-fmt-bar')
    const bounds = pane.getBoundingClientRect()
    const top = (bar?.offsetHeight ? bar.getBoundingClientRect().bottom : bounds.top) + 6
    const bottom = bounds.bottom - 8
    if (rect.bottom > bottom) pane.scrollTop += rect.bottom - bottom
    else if (rect.top < top) pane.scrollTop -= top - rect.top
  }
  function viewport() {
    const vv = window.visualViewport
    const top = vv?.offsetTop || 0
    const height = vv?.height || innerHeight
    const limit = keyboardLimit / (window.devicePixelRatio || 1) - top
    const available = limit > 0 ? Math.min(height, limit) : height
    html.style.setProperty('--oh-viewport', available + 'px')
    html.style.setProperty('--oh-top', top + 'px')
    html.toggleAttribute('data-short-viewport', available < 300)
    html.toggleAttribute('data-keyboard-resized', limit > 0 || height < innerHeight - 1)
    if (!caretFrame && isCompact()) caretFrame = requestAnimationFrame(revealCaret)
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
    if (event.isComposing || event.keyCode === 229) return
    if (event.target.id === 'search-input' && event.target.value) return
    if (event.key === 'Escape' && html.dataset.drawer && !$(dismissible + ',dialog[open],.nl-daily-overlay:not(.hidden),.nl-imgv:not(.hidden)')) {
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
    const image = $('.nl-imgv:not(.hidden) .nl-imgv-close')
    if (image) { image.click(); return true }
    if ($(dismissible)) {
      (document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    }
    const daily = $('.nl-daily-overlay:not(.hidden) .nl-daily-close')
    if (daily) { daily.click(); return true }
    if (html.dataset.drawer) { close(); return true }
    const findClose = $('.nl-pane.focused .nl-find-bar.show .nl-find-close')
    if (findClose) { findClose.click(); return true }
    if ($('.nl-pane.focused .nl-hl-bar.show')) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    }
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
    close,
    holdTreeFocus,
    reading: () => directTouch || isCompact(),
    touchInput: () => directTouch,
    syncDocument({ opened, markdown, source, loading }) {
      writeBtn.disabled = loading || !opened
      sourceBtn.disabled = loading || !markdown
      sourceBtn.setAttribute('aria-pressed', String(markdown && source))
    },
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
