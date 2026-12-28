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
}

interface ErrorCode {
  code: number
}

// API 20 is compile-only. Never start a request on a platform that cannot
// enforce the redirect policy introduced in API 23.
interface StreamOptions extends http.HttpRequestOptions {
  maxRedirects: number
}

class Transfer {
  private request: http.HttpRequest = http.createHttp()
  private chunks: string[] = []
  private bytes: number = 0
  private httpCode: number = 0
  private ended: boolean = false
  private stopped: boolean = false
  private failure: string = ''
  private notify?: () => void
  private codec: util.Base64Helper = new util.Base64Helper()
  private timer: number = -1

  start(url: string, body: string | undefined, key: string, expire: () => void): void {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': body ? 'text/event-stream' : 'application/json',
      'Cache-Control': 'no-store'
    }
    if (key) headers['Authorization'] = 'Bearer ' + key
    const options: StreamOptions = {
      method: body ? http.RequestMethod.POST : http.RequestMethod.GET,
      header: headers, usingCache: false, maxRedirects: 0, connectTimeout: 15000,
      readTimeout: body ? 90000 : 20000
    }
    if (body) options.extraData = body
    this.timer = setTimeout(expire, body ? 300000 : 30000)
    this.request.on('dataReceive', (buffer: ArrayBuffer) => {
      if (this.stopped || this.failure) return
      this.bytes += buffer.byteLength
      if (this.bytes > 8 * 1024 * 1024 || this.chunks.length > 4096) {
        this.failure = 'too_large'
        this.signal()
        return
      }
      if (buffer.byteLength) this.chunks.push(this.codec.encodeToStringSync(new Uint8Array(buffer)))
      this.signal()
    })
    this.request.on('dataEnd', () => {
      this.ended = true
      this.signal()
    })
    this.request.requestInStream(url, options).then((code: number) => {
      this.httpCode = code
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
    if (!this.failure && !this.stopped && !this.chunks.length && !(this.ended && this.httpCode)) {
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
    const chunks = this.chunks.splice(0, 64)
    const batch: Batch = {
      chunks, done: this.ended && this.httpCode > 0 && this.chunks.length === 0, code: this.httpCode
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
