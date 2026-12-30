// Decode the native byte stream incrementally before splitting SSE or
// the local model runner's newline-delimited JSON messages.
import { aiKeyHost, normalizeAiConfig, OLLAMA_SUGGEST_MODEL } from '../ai-tasks.js'

const reference = /^nlkey:[a-f0-9]{64}$/
const id = () => crypto.randomUUID().replaceAll('-', '')

export function requireEndpoint(raw) {
  let url
  try { url = new URL(raw) } catch { throw 'ai_url' }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
      !/^https?:\/\//.test(raw) || /[\\?#\u0000-\u001f]/.test(raw) || url.username || url.password) throw 'ai_url'
  return url
}

export async function protectConfig(cfg, send) {
  const normalized = normalizeAiConfig(cfg)
  if (normalized.baseUrl) requireEndpoint(normalized.baseUrl)
  const active = aiKeyHost(normalized.baseUrl)
  if (normalized.apiKey && !active) throw 'ai_url'
  const created = []
  try {
    for (const [host, key] of Object.entries(normalized.keys)) {
      if (reference.test(key)) continue
      if (key.startsWith('nlkey:')) throw 'ai_key'
      const token = await send({ op: 'store', host, key })
      if (!reference.test(token)) throw 'ai_key'
      created.push({ host, token })
      normalized.keys[host] = token
    }
    normalized.apiKey = normalized.keys[active] || ''
    return normalized
  } catch (err) {
    await Promise.allSettled(created.map(entry => send({ op: 'forget', ...entry })))
    throw err
  }
}

export function obsoleteKeys(prev, next) {
  return Object.entries(prev.keys || {}).filter(([host, token]) => reference.test(token) && next.keys?.[host] !== token)
    .map(([host, token]) => ({ op: 'forget', host, token }))
}

// Legacy settings may contain raw keys. Keep the rest of the workspace
// readable if the device is locked or a provider entry cannot be migrated.
export async function migrateCredentials(doc, send, write) {
  const original = doc?.ai
  if (!original || ![original.apiKey, ...Object.values(original.keys || {})].some(key =>
    typeof key === 'string' && key && !reference.test(key))) return doc
  let safe
  try {
    safe = await protectConfig(original, send)
    await write([{ path: ['ai', 'apiKey'], value: safe.apiKey }, { path: ['ai', 'keys'], value: safe.keys }])
    return { ...doc, ai: { ...original, apiKey: safe.apiKey, keys: safe.keys } }
  } catch {
    if (safe) await Promise.allSettled(obsoleteKeys(safe, original).map(send))
    const keys = Object.fromEntries(Object.entries(original.keys || {}).filter(([, value]) => reference.test(value)))
    const ai = normalizeAiConfig({ ...original, keys, apiKey: '' })
    return { ...doc, ai, harmonyAi: { migrationFailed: true } }
  }
}

export function aiScope(current, previous, previousConfig, nextConfig, doc, vault) {
  const endpoint = nextConfig.baseUrl
  const account = previousConfig.apiKey === nextConfig.apiKey && previousConfig.baseUrl === endpoint
    ? previous.account || '' : id()
  return { endpoint, account, vaultId: current.session.vaultId, doc: !!(endpoint && doc), vault: !!(endpoint && doc && vault) }
}

export function chatBody(args) {
  const { messages, model, tools, temperature } = args
  if (!Array.isArray(messages) || !messages.length || typeof model !== 'string' || !model.trim()) throw 'operation'
  const body = { model, messages: messages.map(({ role, content, tool_call_id, tool_calls, name }) => {
    const item = { role, content }
    if (role === 'assistant' && Array.isArray(tool_calls) && tool_calls.length) item.tool_calls = tool_calls
    if (role === 'tool' && tool_call_id) item.tool_call_id = tool_call_id
    if (role === 'tool' && name) item.name = name
    return item
  }), stream: true }
  if (Array.isArray(tools) && tools.length) body.tools = tools
  if (Number.isFinite(temperature)) body.temperature = temperature
  return body
}

export class ChatStream {
  constructor(emit) {
    this.emit = emit
    this.pending = ''
    this.calls = new Map()
    this.complete = false
    this.seen = false
    this.finished = false
  }

  push(text) {
    if (this.complete) return
    this.pending += text
    const lines = this.pending.split('\n')
    this.pending = lines.pop()
    for (const line of lines) this.line(line.trim())
    if (this.pending.length > 1024 * 1024) throw 'too_large'
  }

  line(line) {
    if (this.complete || !line || /^(?:[:]|event:|id:|retry:)/.test(line)) return
    const data = line.startsWith('data:') ? line.slice(5).trim() : line
    if (!data) return
    if (data === '[DONE]') { this.complete = true; return }
    let packet
    try { packet = JSON.parse(data) } catch { throw 'ai_format' }
    if (packet?.error) throw 'ai_provider'
    const choice = packet?.choices?.[0]
    if (!choice) return
    if (choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls') this.finished = true
    if (choice.finish_reason === 'length' || choice.finish_reason === 'content_filter') throw 'ai_truncated'
    const delta = choice.delta || choice.message
    if (!delta) return
    if (choice.message && !choice.delta) this.finished = true
    const reasoning = delta.reasoning_content || delta.reasoning
    for (const [kind, value] of [['reasoning', reasoning], ['chunk', delta.content]]) {
      if (typeof value === 'string' && value) {
        if (kind === 'chunk') this.seen = true
        this.emit({ kind, delta: value })
      }
    }
    if (!Array.isArray(delta.tool_calls)) return
    for (const [i, part] of delta.tool_calls.entries()) {
      const index = part?.index ?? i
      if (!Number.isInteger(index) || index < 0 || index >= 32) throw 'ai_format'
      const entry = this.calls.get(index) || { id: '', name: '', arguments: '' }
      if (typeof part.id === 'string' && part.id) entry.id = part.id
      const fn = part.function
      if (typeof fn?.name === 'string' && fn.name !== entry.name) entry.name += fn.name
      if (typeof fn?.arguments === 'string') entry.arguments += fn.arguments
      else if (fn?.arguments && typeof fn.arguments === 'object') entry.arguments = JSON.stringify(fn.arguments)
      if (entry.name.length > 128 || entry.id.length > 256 || entry.arguments.length > 65536) throw 'too_large'
      this.calls.set(index, entry)
    }
  }

  finish() {
    this.line(this.pending.trim())
    if (!this.complete && !this.finished) throw 'ai_truncated'
    const toolCalls = [...this.calls.entries()].sort((a, b) => a[0] - b[0]).map(([index, call]) => {
      if (!call.name) throw 'ai_format'
      return { ...call, id: call.id || 'call_' + index, arguments: call.arguments || '{}' }
    })
    if (!this.seen && !toolCalls.length) throw 'ai_format'
    return { kind: 'done', toolCalls: toolCalls.length ? toolCalls : null }
  }
}

function localModels(text) {
  let list
  try { list = JSON.parse(text)?.models } catch { throw 'ai_format' }
  if (!Array.isArray(list) || list.length > 4096) throw 'ai_format'
  const models = new Set(), tools = new Set()
  let hasCaps = false
  for (const item of list) {
    const name = [item?.name, item?.model].find(value => typeof value === 'string' && value.trim())?.trim()
    if (!name || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) throw 'ai_format'
    models.add(name)
    const caps = item.capabilities
    if (Array.isArray(caps)) {
      hasCaps = true
      if (caps.some(c => typeof c === 'string' && c.trim().toLowerCase() === 'tools')) tools.add(name)
    }
  }
  return { state: list.length ? 'ready' : 'no_models', models: [...models].sort(), toolModels: [...tools].sort(), hasCaps }
}

class PullStream {
  constructor(emit) {
    this.emit = emit
    this.pending = ''
    this.success = false
  }
  push(fragment, progressOnly = false) {
    const lines = (this.pending + fragment).split('\n')
    this.pending = lines.pop()
    if (this.pending.length > 65536) throw 'ai_format'
    for (const raw of lines) {
      if (!raw.trim()) continue
      if (this.success || raw.length > 65536) throw 'ai_format'
      let value
      try { value = JSON.parse(raw) } catch { throw 'ai_format' }
      if (value?.error) throw 'ai_provider'
      const status = value?.status
      if (typeof status !== 'string' || !status.trim() || status.length > 256 || /[\u0000-\u001f]/.test(status)) throw 'ai_format'
      if (status === 'success') { this.success = true; continue }
      const { completed, total } = value
      const progress = { kind: 'progress', status: progressOnly ? '' : status }
      if (Number.isSafeInteger(completed) && Number.isSafeInteger(total) && completed >= 0 && total > 0 && completed <= total) {
        Object.assign(progress, { completed, total })
      } else if (progressOnly) continue
      this.emit(progress)
    }
  }
  finish() {
    this.push('\n')
    if (!this.success) throw 'ai_truncated'
    return { kind: 'done' }
  }
}

export function createAiTransport({ send, publish, publishPull, explain, active, foreground = () => !document.hidden }) {
  const jobs = new Map()
  const valid = job => jobs.get(job.reqId) === job && job.session === active() && foreground()
  function cancel(reqId, notify = false) {
    const job = jobs.get(reqId)
    if (!job) return false
    jobs.delete(reqId)
    if (notify && job.chat) publish({ reqId, kind: 'error', error: explain('cancelled') })
    if (notify && job.pull) publishPull({ reqId, model: job.model, kind: 'error', error: 'cancelled' })
    void send(job.session, { op: 'cancel', id: job.id }).catch(() => {})
    return true
  }
  function cancelAll() {
    for (const reqId of [...jobs.keys()]) cancel(reqId, true)
  }
  async function run(args, kind) {
    const { baseUrl, apiKey } = args
    const chat = kind === 'chat', pull = kind === 'pull', probe = kind === 'probe'
    if (pull && args.model !== OLLAMA_SUGGEST_MODEL) throw 'operation'
    if (!probe && !pull) requireEndpoint(baseUrl)
    const reqId = chat || pull ? args.reqId : id()
    if (!reqId || !foreground()) throw 'cancelled'
    cancel(reqId)
    const job = { reqId, id: id(), session: active(), chat, pull, model: args.model }
    jobs.set(reqId, job)
    const report = event => pull ? publishPull({ reqId, model: args.model, ...event }) : publish({ reqId, ...event })
    const emit = event => { if (valid(job)) report(event) }
    const stream = pull ? new PullStream(emit) : chat ? new ChatStream(emit) : null
    let text = ''
    const decoder = new TextDecoder('utf-8', { fatal: true })
    try {
      const request = probe ? { op: 'ollamaProbe', id: job.id }
        : pull ? { op: 'ollamaPull', id: job.id, model: args.model }
          : { op: 'start', id: job.id, baseUrl, apiKey, body: chat ? chatBody(args) : null }
      await send(job.session, request)
      while (valid(job)) {
        const batch = await send(job.session, { op: 'read', id: job.id })
        if (!valid(job)) throw 'cancelled'
        const progressOnly = pull && batch.progressOnly === true && batch.code === 0 && !batch.done
        if (!Number.isInteger(batch.code) || (!batch.code && !progressOnly && (batch.chunks.length || batch.done))) throw 'ai_network'
        if (batch.code && (batch.code < 200 || batch.code > 299)) {
          if (batch.code >= 300 && batch.code < 400) throw 'ai_redirect'
          throw 'HTTP ' + batch.code
        }
        for (const chunk of batch.chunks) {
          const bytes = Uint8Array.from(atob(chunk), c => c.charCodeAt(0))
          const fragment = decoder.decode(bytes, { stream: true })
          if (stream) stream.push(fragment, progressOnly)
          else text += fragment
        }
        if (!batch.done) continue
        if (stream) {
          stream.push(decoder.decode())
          emit(stream.finish())
          return
        }
        if (probe) return localModels(text + decoder.decode())
        let models
        try { models = JSON.parse(text + decoder.decode()).data } catch { throw 'ai_format' }
        if (!Array.isArray(models)) throw 'ai_format'
        return [...new Set(models.map(m => m?.id).filter(s => typeof s === 'string' && s.length > 0 && s.length <= 120))].sort()
      }
      throw 'cancelled'
    } catch (reason) {
      const safe = typeof reason === 'string' && /^(ai_\w+|HTTP \d{3}|cancelled|stale|permission_lost|too_large|preview)$/.test(reason)
        ? reason : 'ai_network'
      if (stream) {
        if (jobs.get(reqId) === job) report({ kind: 'error', error: pull && safe === 'cancelled' ? safe : explain(safe) })
      } else throw safe
    } finally {
      if (jobs.get(reqId) === job) jobs.delete(reqId)
      // Also cancel after a late Start reply if cancellation raced credential lookup.
      await send(job.session, { op: 'cancel', id: job.id }).catch(() => {})
    }
  }
  return {
    chat: args => run(args, 'chat'), models: args => run(args, 'models'),
    probe: () => run({}, 'probe'), pull: args => run(args, 'pull'), cancel, cancelAll,
  }
}
