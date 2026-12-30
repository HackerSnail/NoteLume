import { deviceInfo } from '@kit.BasicServicesKit'
import { http } from '@kit.NetworkKit'
import { util } from '@kit.ArkTS'

export interface GitRequest {
  id: string
  url?: string
  service?: string
  body?: string
  authorization?: string
}

interface GitReply {
  status: string
  value?: string
}

interface GitOptions extends http.HttpRequestOptions {
  maxRedirects: number
}

interface HttpError {
  code: number
}

const LIMIT: number = 16 * 1024 * 1024

// Only used by the Rust smart Git transport. Never cache an authorization
// header or follow a redirect to a different destination.
export class GitBridge {
  private id: string = ''
  private active?: http.HttpRequest
  private paused: boolean = false
  private notify?: () => void
  private codec: util.Base64Helper = new util.Base64Helper()

  cancel(): void {
    this.id = ''
    const request = this.active
    this.active = undefined
    this.notify?.()
    this.notify = undefined
    try { request?.destroy() } catch (_) {}
  }

  setBackground(background: boolean): void {
    this.paused = background
    if (background) this.cancel()
  }

  async run(command: string, data: GitRequest): Promise<GitReply> {
    if (!data.id || this.paused) return { status: 'cancelled' }
    if (command === 'gitBegin') {
      if (deviceInfo.sdkApiVersion < 23) return { status: 'unsupported' }
      if (this.id) return { status: 'git_busy' }
      this.id = data.id
      return { status: 'ok' }
    }
    if (this.id !== data.id) return { status: 'cancelled' }
    if (command === 'gitEnd') {
      this.cancel()
      return { status: 'ok' }
    }
    if (command !== 'gitRpc' || this.active) return { status: 'git_busy' }
    const url = data.url || ''
    const service = data.service || ''
    const local = /^http:\/\/127\.0\.0\.1:\d{4,5}\//.test(url)
    if ((service !== 'git-upload-pack' && service !== 'git-receive-pack') ||
      (!url.startsWith('https://') && !local) || url.length > 1024 || /[\\@?#%\s]/.test(url) ||
      (data.authorization && (local || !/^Basic [a-zA-Z0-9+/]+=*$/.test(data.authorization)))) {
      return { status: 'unsupported' }
    }
    const post = typeof data.body === 'string'
    const mime = 'application/x-' + service
    const accept = mime + (post ? '-result' : '-advertisement')
    const headers: Record<string, string> = {
      'User-Agent': 'git/2.0 (NoteLume Harmony)',
      'Accept': accept, 'Cache-Control': 'no-store', 'Accept-Encoding': 'identity'
    }
    if (data.authorization) headers['Authorization'] = data.authorization
    const options: GitOptions = {
      method: post ? http.RequestMethod.POST : http.RequestMethod.GET,
      header: headers, expectDataType: http.HttpDataType.ARRAY_BUFFER,
      usingCache: false, maxRedirects: 0, maxLimit: post ? LIMIT : 2 * 1024 * 1024,
      connectTimeout: 15000, readTimeout: 60000
    }
    if (post) {
      const bytes = this.codec.decodeSync(data.body || '')
      if (bytes.byteLength > LIMIT) return { status: 'too_large' }
      headers['Content-Type'] = mime + '-request'
      options.extraData = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    }
    const endpoint = url + (post ? '/' + service : '/info/refs?service=' + service)
    const request = http.createHttp()
    this.active = request
    const stop = new Promise<http.HttpResponse | undefined>(resolve => {
      this.notify = () => resolve(undefined)
    })
    const timer = setTimeout(() => {
      if (this.active === request) this.notify?.()
    }, 90000)
    try {
      const result = await Promise.race([request.request(endpoint, options), stop])
      if (this.active !== request) return { status: 'cancelled' }
      if (!result) return { status: 'git_network' }
      const status = result.responseCode
      if (status === 401 || status === 403) return { status: 'git_auth' }
      if (status === 404) return { status: 'git_remote' }
      if (status >= 300 && status < 400) return { status: 'git_redirect' }
      if (status !== 200) return { status: 'git_network' }
      const responseHeaders = result.header as Record<string, string>
      const type = String(responseHeaders['content-type'] || responseHeaders['Content-Type'] || '')
      if (type.split(';')[0].trim().toLowerCase() !== accept || !(result.result instanceof ArrayBuffer)) {
        return { status: 'git_protocol' }
      }
      const bytes = new Uint8Array(result.result as ArrayBuffer)
      if (bytes.byteLength > (post ? LIMIT : 2 * 1024 * 1024)) return { status: 'too_large' }
      return { status: 'ok', value: this.codec.encodeToStringSync(bytes) }
    } catch (error) {
      if (this.active !== request) return { status: 'cancelled' }
      return { status: (error as HttpError).code === 2300047 ? 'git_redirect' : 'git_network' }
    } finally {
      clearTimeout(timer)
      if (this.active === request) {
        this.notify = undefined
        this.active = undefined
        try { request.destroy() } catch (_) {}
      }
    }
  }
}
