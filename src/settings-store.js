// settings-store.js —— 每个窗口只提交自己改动的路径。Rust 在文件锁内合并最新磁盘内容。
// 浏览器预览使用相同的差异算法，localStorage 的读改写仅在当前事件循环内同步。
import { readSettingsJson, patchSettingsJson } from './tauri-bridge.js'

const LS_KEY = 'nl-settings'
const DEBOUNCE_MS = 500
const hasTauri = () => typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const snapshot = (v) => JSON.parse(JSON.stringify(v))

// 对象细化到叶子。数组顺序和成员相互关联，按单一字段替换。null 是值，删除独立表达。
function diff(prev, next, path = [], out = []) {
  if (prev === next) return out
  if (isRecord(next) && (isRecord(prev) || (prev === undefined && Object.keys(next).length))) {
    const before = prev ?? {}
    for (const key of Object.keys(before)) {
      if (!Object.hasOwn(next, key)) out.push({ path: [...path, key], remove: true })
    }
    for (const [key, value] of Object.entries(next)) {
      diff(Object.hasOwn(before, key) ? before[key] : undefined, value, [...path, key], out)
    }
  } else if (!Array.isArray(next) || JSON.stringify(prev) !== JSON.stringify(next)) {
    out.push({ path, value: next })
  }
  return out
}

function readLs() {
  const text = localStorage.getItem(LS_KEY)
  if (text == null) return {}
  const doc = JSON.parse(text)
  if (!isRecord(doc)) throw new Error('Invalid settings document')
  return doc
}

function applyLs(changes) {
  const latest = readLs()
  // 任意键名都作为数据处理，不能沿原型链读写。
  const set = (obj, key, value) => Object.defineProperty(obj, key, {
    value, configurable: true, enumerable: true, writable: true,
  })
  change: for (const { path, value, remove } of changes) {
    let dst = latest
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(dst, key) || !isRecord(dst[key])) {
        if (remove) continue change
        set(dst, key, {})
      }
      dst = dst[key]
    }
    if (remove) delete dst[path.at(-1)]
    else set(dst, path.at(-1), value)
  }
  localStorage.setItem(LS_KEY, JSON.stringify(latest))
}

export function createSettingsStore(normalizers = {}) {
  let doc = {}
  let saved = {} // 本窗口上一次确认写入的快照，避免把其他窗口的修改当成本地变化
  let timer = null
  let inFlight = null
  let lastError = null
  const listeners = new Set()

  function pendingChanges(next) {
    // 面板会把稀疏设置补成完整表单。补出来的默认值不属于本窗口的修改。
    const before = { ...saved }, after = { ...next }
    for (const [key, normalize] of Object.entries(normalizers)) {
      if (!isRecord(next[key])) continue
      before[key] = normalize(saved[key])
      after[key] = normalize(next[key])
    }
    return diff(before, after)
  }

  async function load() {
    try {
      const raw = hasTauri() ? await readSettingsJson() : readLs()
      if (isRecord(raw)) doc = raw
      saved = snapshot(doc)
    } catch (e) {
      // 允许以默认值启动。保存时持久层会重新读取，损坏的文件仍会阻断写入。
      console.warn('[settings] 读取失败，使用默认值', e)
    }
    return doc
  }

  function notify(patch) {
    doc = { ...doc, ...(isRecord(patch) ? patch : {}) }
    for (const fn of [...listeners]) {
      try { fn(doc) } catch (e) { console.warn('[settings] 订阅方处理失败', e) }
    }
  }

  function update(patch) {
    notify(patch)
    clearTimeout(timer)
    if (hasTauri()) timer = setTimeout(flush, DEBOUNCE_MS)
    else flush()
    return doc
  }

  // For a mutually dependent set of sections (e.g. a secure credential
  // reference and its consent), publish only after the entire patch commits.
  // Updates to other sections while I/O is pending remain in the normal queue.
  async function commitSections(patch) {
    const next = snapshot(patch)
    const changes = Object.entries(next).map(([key, value]) => ({ path: [key], value }))
    if (!changes.length) return true
    if (!await flush()) return false
    if (inFlight) return commitSections(next)
    const write = async () => {
      if (hasTauri()) await patchSettingsJson(changes)
      else applyLs(changes)
      saved = { ...saved, ...next }
      notify(snapshot(next))
      return true
    }
    inFlight = write().catch(failure).finally(() => { inFlight = null })
    return inFlight
  }

  function failure(error) {
    lastError = error
    console.warn('[settings] 写入失败，保留待保存的改动', error)
    return false
  }

  async function drain() {
    // 写入途中再更新时，从刚成功的快照继续计算差异，所有等待者等到最后一次写入。
    while (true) {
      const next = snapshot(doc)
      const changes = pendingChanges(next)
      if (!changes.length) return true
      await patchSettingsJson(changes)
      saved = next
    }
  }

  function flush() {
    clearTimeout(timer)
    timer = null
    // 上次 drain 可能已经算完差异，但 finally 还没释放 Promise。
    // 本次调用取消了防抖，等待结束后必须再检查当前快照。
    if (inFlight) return inFlight.then((ok) => ok && flush())
    lastError = null
    if (!hasTauri()) {
      try {
        const next = snapshot(doc)
        const changes = pendingChanges(next)
        if (changes.length) applyLs(changes)
        saved = next
        return Promise.resolve(true)
      } catch (e) { return Promise.resolve(failure(e)) }
    }
    inFlight = drain().catch(failure).finally(() => { inFlight = null })
    return inFlight
  }

  function onChange(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  const hasPendingChanges = () => !!inFlight || timer !== null || !!lastError
  return { load, get: () => doc, update, flush, commitSections, onChange, hasPendingChanges, getLastError: () => lastError }
}
