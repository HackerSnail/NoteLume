import { http } from '@kit.NetworkKit'
import { deviceInfo } from '@kit.BasicServicesKit'

interface RegistryReply {
  status: string
  value?: string
}

interface RegistryOptions extends http.HttpRequestOptions {
  maxRedirects: number
}

// This operation is only reachable through the explicit install command.
// No vault contents, paths, credentials or cookies are supplied to the registry.
export class QdRegistry {
  private active?: http.HttpRequest
  private paused: boolean = false

  cancel(): void {
    const request = this.active
    this.active = undefined
    try { request?.destroy() } catch (_) {}
  }

  setBackground(background: boolean): void {
    this.paused = background
    if (background) this.cancel()
  }

  async fetch(url: string): Promise<RegistryReply> {
    if (this.paused) return { status: 'cancelled' }
    if (deviceInfo.sdkApiVersion < 23 || this.active || url.length > 1024 || url.includes('..') ||
      !(/^https:\/\/api\.github\.com\/repos\/quarkdown-labs\/atoms\/contents\/[\w.-]+$/.test(url) ||
        /^https:\/\/raw\.githubusercontent\.com\/quarkdown-labs\/atoms\/main\/[\w.-]+\/[\w.-]+\/(?:atom\.toml|(?:[\w.-]+\/){0,7}[\w.-]+\.qd)$/i.test(url))) {
      return { status: 'unsupported' }
    }
    const request = http.createHttp()
    this.active = request
    try {
      const headers: Record<string, string> = {
        'User-Agent': 'NoteLume-Harmony', 'Accept': 'application/json,text/plain,*/*'
      }
      const options: RegistryOptions = {
        method: http.RequestMethod.GET,
        header: headers,
        expectDataType: http.HttpDataType.STRING,
        usingCache: false, maxRedirects: 0, maxLimit: 512 * 1024,
        connectTimeout: 10000, readTimeout: 20000
      }
      const result = await request.request(url, options)
      if (this.active !== request) return { status: 'cancelled' }
      if (result.responseCode === 404) return { status: 'qd_missing' }
      if (result.responseCode !== 200 || typeof result.result !== 'string') return { status: 'qd_network' }
      return { status: 'ok', value: result.result as string }
    } catch (_) {
      return { status: this.active === request ? 'qd_network' : 'cancelled' }
    } finally {
      if (this.active === request) this.cancel()
    }
  }
}
