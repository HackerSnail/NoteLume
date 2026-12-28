// ArkUI owns the native window frame, UIAbility back handling and focus.
import { system, explain } from './commands.js'
import { message } from './dialog.js'

const windowAction = (operation, args) => system('window', { operation, ...args })
const modal = () => document.querySelector('dialog[open],.nl-prompt-overlay,.nl-docx-overlay,.snapshot-modal:not(.hidden)')

// runJavaScript only returns the synchronous result. Acknowledge the native
// close now, then complete its one-use ticket after the shared close guard
// has finished the daily note, any dirty panes, and the settings flush.
export function installCloseGuard(handler, send = windowAction) {
  let reviewing = false
  async function review(ticket) {
    let allow = false
    const app = document.getElementById('app')
    try {
      if (!modal() && !app?.inert && !document.body.hasAttribute('data-paged-print')) {
        const event = new Event('nl:close', { cancelable: true })
        await handler(event)
        allow = !event.defaultPrevented && !modal() && !app?.inert &&
          !document.body.hasAttribute('data-paged-print') && window.noteLumeRequestClose === request
      }
    } catch (error) {
      void message(explain(error))
    }
    if (app && allow) app.inert = true
    try {
      await send('reviewed', { ticket, allow })
    } catch (error) {
      if (error !== 'cancelled') void message(explain(error))
    } finally {
      if (app && allow) app.inert = false
      reviewing = false
    }
  }
  function request(ticket) {
    if (typeof ticket !== 'string' || !ticket || reviewing) return true
    reviewing = true
    void review(ticket)
    return true
  }
  window.noteLumeRequestClose = request
  return () => {
    if (window.noteLumeRequestClose === request) delete window.noteLumeRequestClose
  }
}

export function initTitlebar() {
  document.documentElement.dataset.tauriPlatform = 'harmony'
}
export function initWindowDrag() {
  document.querySelectorAll('[data-nl-drag]').forEach(node => node.removeAttribute('data-nl-drag'))
}
export const getCurrentWindow = () => ({
  label: 'main',
  async setTitle(title) { document.title = title },
  async onCloseRequested(handler) { return installCloseGuard(handler) },
  minimize: () => windowAction('minimize'),
  toggleMaximize: () => windowAction('maximize'),
  isFullscreen: () => windowAction('isFullscreen'),
  setFullscreen: on => windowAction(on ? 'fullscreen' : 'restore'),
  close: () => windowAction('close'),
})
export const getCurrentWebview = () => ({
  // Native drops have no Windows/Linux absolute paths. HTML5 File drops are
  // handled by the shared editor and drop-open.js, never guessed from names.
  async onDragDropEvent(handler) {
    const onDrop = e => handler({ payload: e.detail })
    window.addEventListener('nl:native-drop', onDrop)
    return () => window.removeEventListener('nl:native-drop', onDrop)
  },
})
export const join = async (...parts) => parts.join('/').replace(/\/{2,}/g, '/')
export const tempDir = async () => '/NoteLume'
export const readText = async () => navigator.clipboard.readText()
