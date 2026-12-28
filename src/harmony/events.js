// ArkWeb and the vault watcher publish the same events the desktop UI listens to.
export async function listen(name, handler) {
  const fn = event => handler({ event: name, payload: event.detail })
  window.addEventListener(name, fn)
  return () => window.removeEventListener(name, fn)
}
export function publish(name, payload) {
  window.dispatchEvent(new window.CustomEvent(name, { detail: payload }))
}
