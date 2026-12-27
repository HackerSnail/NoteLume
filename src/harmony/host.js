// ArkUI owns the native window frame, UIAbility back handling and focus.
export function initTitlebar() {
  document.documentElement.dataset.tauriPlatform = 'harmony'
}
export function initWindowDrag() {
  document.querySelectorAll('[data-nl-drag]').forEach(node => node.removeAttribute('data-nl-drag'))
}
export const getCurrentWindow = () => ({
  label: 'main',
  async setTitle(title) { document.title = title },
  async onCloseRequested(handler) {
    const close = e => handler(e)
    window.addEventListener('nl:close', close)
    return () => window.removeEventListener('nl:close', close)
  },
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
