import { http } from '@kit.NetworkKit'
import { asset } from '@kit.AssetStoreKit'
import { deviceInfo } from '@kit.BasicServicesKit'
import { util } from '@kit.ArkTS'

export interface AiCommand {
  id?: string
  url?: string
  body?: string
  alias?: string
  token?: string
  key?: string
}

export interface AiReply {
  status: string
  value?: string
}

interface Batch {
  chunks: string[]
  done: boolean
  code: number
  progressOnly: boolean
}

interface ErrorCode {
  code: number
}

// API 20 is compile-only. Never start a request on a platform that cannot
// enforce the redirect policy introduced in API 23.
interface StreamOptions extends http.HttpRequestOptions {
  maxRedirects: number
}

// Depending on the NetStack version the status line is the key of an
// empty-valued entry, or the value of "status-line". Prefer the actual line.
function responseStatus(headers: Record<string, string>): number {
  const pattern = /^HTTP\/[0-9.]+\s+([2-5]\d\d)(?:\s|$)/i
  let success = 0
  for (const key of Object.keys(headers)) {
    if (headers[key] !== '' || /connection established/i.test(key)) continue
    const match = pattern.exec(key)
    if (!match) continue
    const code = Number(match[1])
    if (code >= 300) return code
    success = code
  }
  if (success) return success
  const line = headers['status-line']
  if (typeof line !== 'string' || /connection established/i.test(line)) return 0
  const match = pattern.exec(line)
  return match ? Number(match[1]) : 0
}

class Transfer {
  private request: http.HttpRequest = http.createHttp()
  private chunks: string[] = []
  private bytes: number = 0
  private httpCode: number = 0
  private confirmed: boolean = false
  private progressOnly: boolean = false
  private ended: boolean = false
  private stopped: boolean = false
  private failure: string = ''
  private notify?: () => void
  private codec: util.Base64Helper = new util.Base64Helper()
  private timer: number = -1

  start(url: string, body: string | undefined, key: string, expire: () => void): void {
    const pull = url === 'http://127.0.0.1:11434/api/pull'
    const local = pull || url === 'http://127.0.0.1:11434/api/tags'
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': pull ? 'application/x-ndjson' : body ? 'text/event-stream' : 'application/json',
      'Cache-Control': 'no-store'
    }
    if (key && !local) headers['Authorization'] = 'Bearer ' + key
    const options: StreamOptions = {
      method: body ? http.RequestMethod.POST : http.RequestMethod.GET,
      header: headers, usingCache: false, maxRedirects: 0, connectTimeout: local ? 3000 : 15000,
      readTimeout: pull ? 1800000 : body ? 90000 : 20000
    }
    if (local) options.usingProxy = false
    if (body) options.extraData = body
    this.timer = setTimeout(expire, pull ? 1800000 : body ? 300000 : 30000)
    // requestInStream may resolve only after dataEnd. Read the status line
    // first so successful streams remain live, but an error body never reaches
    // the editor as model output. Older stacks can omit it and use the result.
    this.request.on('headersReceive', (headers: Object) => {
      if (this.stopped || this.confirmed) return
      const fields = headers as Record<string, string>
      const code = responseStatus(fields)
      // Some API 23 stacks omit the status line until the operation ends.
      // Only the fixed loopback pull may show provisional numeric progress.
      const media = fields['content-type'] || fields['Content-Type'] || ''
      this.progressOnly = pull && !code && /^application\/(x-)?ndjson(?:\s*;|$)/i.test(media)
      if (!code && !this.progressOnly) return
      this.httpCode = code
      this.signal()
    })
    this.request.on('dataReceive', (buffer: ArrayBuffer) => {
      if (this.stopped || this.failure) return
      this.bytes += buffer.byteLength
      if (this.bytes > 8 * 1024 * 1024 || this.chunks.length >= 4096) {
        this.failure = 'too_large'
        this.signal()
        return
      }
      if (buffer.byteLength) this.chunks.push(this.codec.encodeToStringSync(new Uint8Array(buffer)))
      if (this.httpCode || this.progressOnly) this.signal()
    })
    this.request.on('dataEnd', () => {
      this.ended = true
      this.signal()
    })
    this.request.requestInStream(url, options).then((code: number) => {
      this.httpCode = code
      this.confirmed = true
      this.progressOnly = false
      if (!code) this.failure = 'ai_network'
      this.signal()
    }).catch((error: ErrorCode) => {
      this.failure = error.code === 2300047 ? 'ai_redirect' : 'ai_network'
      this.signal()
    })
  }

  private signal(): void {
    const wake = this.notify
    this.notify = undefined
    if (wake) wake()
  }

  close(): void {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.timer)
    this.signal()
    try { this.request.destroy() } catch (_) {}
    this.chunks = []
  }

  async read(): Promise<AiReply> {
    if (this.notify) return { status: 'ai_busy' }
    const ready = this.httpCode >= 300 || (this.ended && this.confirmed) ||
      ((this.httpCode > 0 || this.progressOnly) && this.chunks.length > 0)
    if (!this.failure && !this.stopped && !ready) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          this.notify = undefined
          resolve()
        }, 5000)
        this.notify = () => {
          clearTimeout(timeout)
          resolve()
        }
      })
    }
    if (this.stopped) return { status: 'cancelled' }
    if (this.failure) return { status: this.failure }
    const chunks: string[] = this.progressOnly || (this.httpCode >= 200 && this.httpCode < 300) ?
      this.chunks.splice(0, 64) : []
    const batch: Batch = {
      chunks, done: this.ended && this.confirmed && this.chunks.length === 0, code: this.httpCode,
      progressOnly: this.progressOnly
    }
    return { status: 'ok', value: JSON.stringify(batch) }
  }
}

function attributes(alias: string): asset.AssetMap {
  const map: asset.AssetMap = new Map()
  map.set(asset.Tag.ALIAS, util.TextEncoder.create('utf-8').encodeInto('notelume.' + alias))
  return map
}

async function credential(alias: string): Promise<string> {
  const query = attributes(alias)
  query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL)
  const values = await asset.query(query)
  if (values.length !== 1) return ''
  const bytes = values[0].get(asset.Tag.SECRET) as Uint8Array
  const text = util.TextDecoder.create('utf-8').decodeToString(bytes)
  bytes.fill(0)
  return text
}

// No command returns a secret. Rust binds the asset alias to the destination
// host and port. The WebView receives only an opaque reference after Save.
export class AiBridge {
  private streams: Map<string, Transfer> = new Map()
  private epoch: number = 0
  private paused: boolean = false

  setBackground(background: boolean): void {
    this.paused = background
    if (background) this.stopAll()
  }

  stopAll(): void {
    this.epoch++
    this.streams.forEach((stream: Transfer) => stream.close())
    this.streams.clear()
  }

  private cancel(id: string): void {
    this.streams.get(id)?.close()
    this.streams.delete(id)
  }

  async run(command: string, input: AiCommand): Promise<AiReply> {
    if (command === 'aiStopAll') {
      this.stopAll()
      return { status: 'ok' }
    }
    if (command === 'aiStore' && input.alias && input.key && input.token) {
      const bytes = util.TextEncoder.create('utf-8').encodeInto(input.key)
      try {
        const attrs = attributes(input.alias)
        attrs.set(asset.Tag.SECRET, bytes)
        attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_UNLOCKED)
        await asset.add(attrs)
        if (await credential(input.alias) !== input.key) return { status: 'ai_key' }
        return { status: 'ok', value: JSON.stringify(input.token) }
      } catch (_) { return { status: 'ai_key' } }
      finally { bytes.fill(0) }
    }
    if (command === 'aiForget' && input.alias) {
      try { await asset.remove(attributes(input.alias)) }
      catch (err) {
        if ((err as ErrorCode).code !== 24000002) return { status: 'ai_key' }
      }
      return { status: 'ok' }
    }
    const id = input.id
    if (!id) return { status: 'unsupported' }
    if (command === 'aiCancel') {
      this.cancel(id)
      return { status: 'ok' }
    }
    if (this.paused) return { status: 'cancelled' }
    if (command === 'aiRead') {
      const stream = this.streams.get(id)
      if (!stream) return { status: 'cancelled' }
      return await stream.read()
    }
    if (command !== 'aiStart' || !input.url || deviceInfo.sdkApiVersion < 23) return { status: 'unsupported' }
    if (this.streams.has(id) || this.streams.size >= 4) return { status: 'ai_busy' }
    const epoch = this.epoch
    const transfer = new Transfer()
    this.streams.set(id, transfer)
    let secret: string = input.key || ''
    if (input.alias) {
      try { secret = await credential(input.alias) } catch (_) { secret = '' }
      if (!secret) {
        this.cancel(id)
        return { status: 'ai_key' }
      }
    }
    if (epoch !== this.epoch || this.streams.get(id) !== transfer) return { status: 'cancelled' }
    try {
      transfer.start(input.url, input.body, secret, () => this.cancel(id))
      return { status: 'ok' }
    } catch (_) {
      this.cancel(id)
      return { status: 'ai_network' }
    }
  }
}
