// A worker has no application APIs. The sole response channel carries inert
// JSON which is checked again against the active editor and its selection.
import { resolveBinding, effectiveBindings } from '../keymap.js'

const safeName = name => typeof name === 'string' && name.trim() === name &&
  name.length > 0 && name.length <= 80 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)
const fail = key => { throw new Error(key) }

export function pluginClient() {
  const worker = new Worker(new URL('./plugin-worker.js', import.meta.url), { type: 'module', name: 'notelume-editor' })
  let next = 0, stopped = false
  const pending = new Map()
  const stop = (code = 'stale') => {
    if (stopped) return
    stopped = true
    worker.terminate()
    for (const item of pending.values()) {
      clearTimeout(item.timer)
      item.reject(new Error(code))
    }
    pending.clear()
  }
  worker.onmessage = event => {
    const { number, result, error } = event.data
    const item = pending.get(number)
    if (!item) return
    if (error) return stop(error)
    pending.delete(number)
    clearTimeout(item.timer)
    item.resolve(result)
  }
  worker.onerror = e => { e.preventDefault(); stop('plugin_worker') }
  worker.onmessageerror = () => stop('plugin_failed')
  return {
    stop,
    async run(job, source) {
      if (stopped) fail('stale')
      if (pending.size >= 8) fail('plugin_timeout')
      return new Promise((resolve, reject) => {
        const number = ++next
        const timer = setTimeout(() => stop('plugin_timeout'), job.op === 'init' ? 10000 : 2000)
        pending.set(number, { resolve, reject, timer })
        worker.postMessage({ number, source, job })
      })
    },
  }
}

export function registrations(reply, existing, overrides) {
  const commands = []
  const occupied = effectiveBindings(existing, overrides).map
  for (const group of ['commands', 'keys', 'hooks']) {
    const names = reply?.[group]
    if (!Array.isArray(names) || names.length > 32 || new Set(names).size !== names.length ||
        !names.every(safeName)) fail('plugin_failed')
  }
  for (const name of reply.commands) commands.push({ op: 'command', name })
  for (const name of reply.keys) {
    const key = resolveBinding(name)
    if (!key) fail('plugin_failed')
    // A registered editor shortcut always wins. Conflicting plugin keys
    // are still actions in the panel and may be rebound in shortcut settings.
    commands.push({ op: 'key', name, defaultKey: occupied.has(key) ? undefined : name, conflict: occupied.has(key) })
    occupied.set(key, true)
  }
  return { commands, hooks: new Set(reply.hooks.filter(k => ['onFileOpen', 'onDocChange', 'onSave', 'inputRule'].includes(k))) }
}

// A rule sees the pre-input cursor. It may propose a short, non-empty
// substitution at that exact cursor. No other effect is allowed here.
export function inputReplacement(reply, selection) {
  const actions = reply?.effects
  if (Array.isArray(actions) && !actions.length) return null
  if (actions?.length !== 1 || actions[0]?.kind !== 'insert' || !selection?.empty) fail('plugin_denied')
  const { insert } = pluginEffects(reply, selection, true)
  if (!insert?.text || insert.text.length > 512 || /[\x00-\x08\x0a-\x1f\x7f]/.test(insert.text)) fail('plugin_denied')
  return insert.text
}

export function snapshot(doc, selection) {
  const size = doc?.content?.size || 0
  const from = selection?.from || 0
  const to = selection?.to || 0
  const cap = 128 * 1024
  return {
    from, to, size, truncated: size > cap,
    text: doc ? size > cap ? doc.textBetween(0, cap) : doc.textContent : '',
    selected: doc && to > from ? doc.textBetween(from, Math.min(to, from + cap), '\n') : '',
  }
}

// Validate the entire result before touching the editor. Lifecycle events
// cannot edit anything, and an explicit action can only affect the active
// cursor or selection in the exact document from which it was invoked.
export function pluginEffects(reply, selection, explicit) {
  const effects = reply?.effects
  if (!Array.isArray(effects) || effects.length > 8) fail('plugin_failed')
  const result = {}
  for (const item of effects) {
    if (typeof item?.text !== 'string' || item.text.includes('\0')) fail('plugin_failed')
    if (item.kind === 'insert') {
      if (!explicit || !selection || item.text.length > 64 * 1024 || result.insert ||
          item.from !== selection.from || (item.to !== selection.from && item.to !== selection.to)) fail('plugin_denied')
      result.insert = { from: item.from, to: item.to, text: item.text }
    } else if (item.kind === 'status' || item.kind === 'alert') {
      if (item.text.length > 512) fail('plugin_failed')
      if (explicit || item.kind === 'status') result[item.kind] = item.text
    } else fail('plugin_failed')
  }
  return result
}
