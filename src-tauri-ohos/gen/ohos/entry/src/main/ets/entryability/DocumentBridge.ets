import { common } from '@kit.AbilityKit'
import { fileIo, fileUri, picker } from '@kit.CoreFileKit'
import { util } from '@kit.ArkTS'

export interface DocumentOptions {
  name?: string
  url?: string
  ticket?: string
  content?: string
  data?: string
}

export interface DocumentReply {
  status: string
  value?: string
}

interface InputDocument {
  name: string
  data: string
}

interface WordSource {
  displayName: string
  srcB64: string
}

// Short-lived output capabilities remain in ArkTS. Web content only receives
// a single-use ticket and never a filesystem path or a writable directory URI.
export class DocumentBridge {
  private context: common.UIAbilityContext
  private outputs: Map<string, string> = new Map()
  private codec: util.Base64Helper = new util.Base64Helper()

  constructor(context: common.UIAbilityContext) {
    this.context = context
  }

  async run(command: string, data: DocumentOptions): Promise<DocumentReply> {
    if (command === 'url') {
      if (!data.url || !/^https?:\/\/[^\s]+$/i.test(data.url)) return { status: 'unsupported' }
      await this.context.openLink(data.url)
      return { status: 'ok' }
    }
    if (command === 'pickNote' || command === 'pickDocx') {
      return await this.pick(command === 'pickDocx')
    }
    if (command === 'save') {
      const name = data.name
      if (!name || name.startsWith('.') || /[\\/:]/.test(name) ||
        !/\.(md|markdown|html|docx|png|jpe?g|webp|gif|svg|bmp|ico|avif)$/i.test(name)) {
        return { status: 'unsupported' }
      }
      const view = new picker.DocumentViewPicker(this.context)
      const options = new picker.DocumentSaveOptions()
      options.newFileNames = [name]
      const chosen = await view.save(options)
      if (!chosen || chosen.length !== 1) return { status: 'cancelled' }
      const ticket = 'oh-export-' + util.generateRandomUUID(true)
      if (this.outputs.size >= 12) this.outputs.clear()
      this.outputs.set(ticket, chosen[0])
      return { status: 'ok', value: JSON.stringify(ticket) }
    }
    if (command === 'export' && data.ticket) {
      const uri = this.outputs.get(data.ticket)
      if (!uri || (data.content === undefined && data.data === undefined)) return { status: 'unsupported' }
      this.outputs.delete(data.ticket)
      const bytes = data.data !== undefined ? this.codec.decodeSync(data.data) :
        util.TextEncoder.create('utf-8').encodeInto(data.content)
      const file = await fileIo.open(uri, fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC)
      try {
        let offset = 0
        while (offset < bytes.length) {
          const part = bytes.slice(offset, Math.min(bytes.length, offset + 1024 * 1024))
          const n = await fileIo.write(file.fd, part.buffer)
          if (n <= 0) return { status: 'io' }
          offset += n
        }
        await fileIo.fsync(file.fd)
        if ((await fileIo.stat(file.fd)).size !== bytes.length) return { status: 'io' }
      } finally {
        await fileIo.close(file)
      }
      return { status: 'ok' }
    }
    return { status: 'unsupported' }
  }

  private async pick(word: boolean): Promise<DocumentReply> {
    const view = new picker.DocumentViewPicker(this.context)
    const options = new picker.DocumentSelectOptions()
    options.maxSelectNumber = word ? 8 : 1
    options.fileSuffixFilters = word ? ['.docx'] : ['.md', '.markdown', '.canvas']
    const chosen = await view.select(options)
    if (!chosen || chosen.length === 0) return { status: 'cancelled' }
    const sources: WordSource[] = []
    let remaining = word ? 32 * 1024 * 1024 : 8 * 1024 * 1024
    for (const uri of chosen) {
      const name = new fileUri.FileUri(uri).name
      if (!name || name.startsWith('.') || (word ? !/\.docx$/i.test(name) : !/\.(md|markdown|canvas)$/i.test(name))) {
        return { status: 'unsupported' }
      }
      const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY)
      try {
        const info = await fileIo.stat(file.fd)
        if (!info.isFile() || info.size > remaining) return { status: 'too_large' }
        remaining -= info.size
        const bytes = new Uint8Array(info.size)
        let offset = 0
        while (offset < bytes.length) {
          const part = new ArrayBuffer(Math.min(1024 * 1024, bytes.length - offset))
          const n = await fileIo.read(file.fd, part)
          if (n <= 0) return { status: 'io' }
          bytes.set(new Uint8Array(part, 0, n), offset)
          offset += n
        }
        const encoded = bytes.length === 0 ? '' : this.codec.encodeToStringSync(bytes)
        if (!word) {
          const item: InputDocument = { name: name, data: encoded }
          return { status: 'ok', value: JSON.stringify(item) }
        }
        sources.push({ displayName: name, srcB64: encoded })
      } finally {
        await fileIo.close(file)
      }
    }
    return { status: 'ok', value: JSON.stringify(sources) }
  }
}
