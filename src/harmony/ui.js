import { setIcon } from '../icons.js'
import { t, onLocaleChange } from '../i18n.js'
import { msg } from './messages.js'
import { activeVault, local } from './commands.js'
import { message } from './dialog.js'

const $ = selector => document.querySelector(selector)
const compact = matchMedia('(max-width: 799px), (max-height: 480px) and (pointer: coarse)')
const spacious = matchMedia('(min-width: 1130px)')
const html = document.documentElement
function button(id, icon, key, fn) {
  const node = document.createElement('button')
  node.type = 'button'
  node.id = 'oh-' + id
  const update = () => {
    const label = t(key)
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
  const label = document.createElement('span')
  label.textContent = local() ? msg('scratch') : activeVault().name
  shelf.append(label, openBtn, createBtn)
  sidebar.querySelector('.panel').prepend(shelf)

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
    const narrow = compact.matches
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
    if (!compact.matches) return
    if (html.dataset.drawer === name) { close(); return }
    html.dataset.drawer = name
    if (leftVisible()) api.setSideTab(name)
    else if (name === 'ai') api.setAiPanel(false)
    else api.setInspector(false)
    syncDrawer()
  }
  corner.addEventListener('click', e => {
    if (!compact.matches) return
    const btn = e.target.closest('button')
    if (!btn) return
    e.stopImmediatePropagation()
    show(btn.dataset.tab || 'inspector')
  }, true)
  sidebar.addEventListener('click', e => {
    if (!compact.matches) return
    const tab = e.target.closest('.side-tab')
    if (tab) { html.dataset.drawer = tab.dataset.tab; syncDrawer() }
    if (e.target.closest('.tree-file,.outline-item,.search-hit,.search-result,.sr-item')) close()
  })
  shade.addEventListener('click', close)
  function layout() {
    html.dataset.formFactor = compact.matches ? 'phone' : 'pc'
    const dst = spacious.matches ? inline : tools
    if (grouped[0].parentElement !== dst) {
      tools.hidden = true
      $('#btn-tools').setAttribute('aria-expanded', 'false')
      dst.append(...grouped)
    }
    close()
  }
  function viewport() {
    const vv = window.visualViewport
    html.style.setProperty('--oh-viewport', (vv?.height || innerHeight) + 'px')
    html.style.setProperty('--oh-top', (vv?.offsetTop || 0) + 'px')
  }
  compact.addEventListener('change', layout)
  spacious.addEventListener('change', layout)
  window.visualViewport?.addEventListener('resize', viewport)
  window.visualViewport?.addEventListener('scroll', viewport)
  window.addEventListener('resize', viewport)
  layout()
  viewport()
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && html.dataset.drawer && !$('.nl-prompt-overlay,dialog[open],.cv-menu')) {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'f' && compact.matches) {
      if (html.dataset.drawer !== 'files') show('files')
    }
  }, true)
  window.noteLumeBack = () => {
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1)
    if (dialog) {
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
      return true
    }
    if ($('.nl-prompt-overlay, .cv-menu, .nl-palette-overlay, #tools-pop:not([hidden]), .snapshot-modal:not(.hidden)')) {
      (document.activeElement || document).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      return true
    }
    if (html.dataset.drawer) { close(); return true }
    if (document.activeElement?.matches('input,textarea,[contenteditable=true]')) {
      document.activeElement.blur()
      return true
    }
    void api.flush()
    return false
  }
  window.addEventListener('pagehide', api.flush)
  document.addEventListener('visibilitychange', () => { if (document.hidden) void api.flush() })
  window.addEventListener('nl:access-lost', () => {
    if (html.hasAttribute('data-access-lost')) return
    html.setAttribute('data-access-lost', '')
    void api.flush()
    void message(msg('permission_lost'))
  })
  html.setAttribute('data-workspace-ready', '')
}
