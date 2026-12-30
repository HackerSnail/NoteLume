import { deviceInfo, pasteboard } from '@kit.BasicServicesKit'
import { image } from '@kit.ImageKit'
import { http } from '@kit.NetworkKit'
import { util } from '@kit.ArkTS'
import { DocumentReply } from './DocumentBridge'

interface ImageOptions extends http.HttpRequestOptions {
  maxRedirects: number
}

const MAX_DOWNLOAD: number = 8 * 1024 * 1024

export class ImageBridge {
  private request?: http.HttpRequest
  private stop?: () => void
  private background: boolean = false
  private generation: number = 0
  private codec: util.Base64Helper = new util.Base64Helper()

  cancel(): void {
    this.generation++
    this.stop?.()
    this.stop = undefined
    const request = this.request
    this.request = undefined
    try { request?.destroy() } catch (_) {}
  }

  setBackground(value: boolean): void {
    this.background = value
    if (value) this.cancel()
  }

  // Read dimensions before allocating the decoded pixels. Never read the
  // user's pasteboard, and restrict copied content to the local device.
  private async decode(bytes: Uint8Array, copy: boolean): Promise<DocumentReply> {
    const before = this.generation
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    const source = image.createImageSource(buffer)
    let pixelMap: image.PixelMap | undefined = undefined
    try {
      const info = await source.getImageInfo()
      const size = info.size
      if (!size.width || !size.height) return { status: 'image_format' }
      if (size.width * size.height > 16777216 || size.width > 16384 || size.height > 16384) {
        return { status: 'image_large' }
      }
      if (!copy) return { status: 'ok' }
      pixelMap = await source.createPixelMap()
      if (this.background || this.generation !== before) return { status: 'cancelled' }
      const data = pasteboard.createData(pasteboard.MIMETYPE_PIXELMAP, pixelMap)
      const props = data.getProperty()
      props.shareOption = pasteboard.ShareOption.LOCALDEVICE
      data.setProperty(props)
      await pasteboard.getSystemPasteboard().setData(data)
      return { status: 'ok' }
    } catch (_) {
      return { status: pixelMap ? 'image_copy' : 'image_format' }
    } finally {
      try { await pixelMap?.release() } catch (_) {}
      try { await source.release() } catch (_) {}
    }
  }

  async copy(data: string): Promise<DocumentReply> {
    if (this.background) return { status: 'cancelled' }
    if (!data || data.length > 32 * 1024 * 1024) return { status: 'image_large' }
    try { return await this.decode(this.codec.decodeSync(data), true) }
    catch (_) { return { status: 'image_format' } }
  }

  async fetch(url: string): Promise<DocumentReply> {
    if (this.background) return { status: 'cancelled' }
    if (this.request) return { status: 'image_busy' }
    if (deviceInfo.sdkApiVersion < 23) return { status: 'unsupported' }
    if (!/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?\//.test(url) || url.length > 4096 ||
      /[\\#\s]/.test(url)) return { status: 'image_url' }
    const headers: Record<string, string> = {
      'Accept': 'image/png,image/jpeg,image/gif,image/webp', 'Cache-Control': 'no-store'
    }
    const options: ImageOptions = {
      method: http.RequestMethod.GET, expectDataType: http.HttpDataType.ARRAY_BUFFER,
      header: headers,
      usingCache: false, maxRedirects: 0, maxLimit: MAX_DOWNLOAD, connectTimeout: 10000, readTimeout: 15000
    }
    const request = http.createHttp()
    this.request = request
    const cancelled = new Promise<http.HttpResponse | undefined>(resolve => {
      this.stop = () => resolve(undefined)
    })
    const timer = setTimeout(() => {
      if (this.request === request) this.stop?.()
    }, 30000)
    try {
      const response = await Promise.race([request.request(url, options), cancelled])
      if (this.request !== request) return { status: 'cancelled' }
      if (!response || response.responseCode !== 200) return { status: 'image_network' }
      const headers = response.header as Record<string, string>
      const mime = String(headers['content-type'] || headers['Content-Type'] || '').split(';')[0].trim().toLowerCase()
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime) ||
        !(response.result instanceof ArrayBuffer)) return { status: 'image_format' }
      const bytes = new Uint8Array(response.result as ArrayBuffer)
      if (bytes.byteLength > MAX_DOWNLOAD) return { status: 'image_large' }
      const result = await this.decode(bytes, false)
      if (this.request !== request) return { status: 'cancelled' }
      if (result.status !== 'ok') return result
      return { status: 'ok', value: 'data:' + mime + ';base64,' + this.codec.encodeToStringSync(bytes) }
    } catch (_) {
      return { status: this.request === request ? 'image_network' : 'cancelled' }
    } finally {
      clearTimeout(timer)
      if (this.request === request) {
        this.request = undefined
        this.stop = undefined
        try { request.destroy() } catch (_) {}
      }
    }
  }
}
