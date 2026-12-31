import { common, Want } from '@kit.AbilityKit'
import { readShare } from './ShareInput'
import { fileIo, fileUri, picker } from '@kit.CoreFileKit'
import { util } from '@kit.ArkTS'
import { WebHost } from '@ohos-rs/ability'

export interface DocumentOptions {
  uri?: string
  directory?: string
  name?: string
  url?: string
  ticket?: string
  content?: string
  data?: string
  sourceFd?: number
  size?: number
  landscape?: boolean
}

export interface DocumentReply {
  status: string
  value?: string
}

interface InputDocument {
  name: string
  data: string
}

interface Incoming {
  uri?: string
  share?: Promise<DocumentReply>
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
  private printing: boolean = false
  private pending: Incoming[] = []
  private overflow: boolean = false

  constructor(context: common.UIAbilityContext) {
    this.context = context
  }

  // Only EntryAbility can enqueue a system-supplied file. The IPC endpoint
  // accepts no path, never returns a grant and never opens a file for writing.
  enqueue(uri: string): boolean {
    if (!uri.startsWith('file://docs/') || uri.length > 8192 || /[\0\r\n?#]/.test(uri)) return false
    try {
      const doc = new fileUri.FileUri(uri)
      if (doc.isRemoteUri() || !doc.name || /^[.]/.test(doc.name) ||
        /[\\/:<>\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(doc.name) ||
        !/\.(md|markdown|canvas|docx)$/i.test(doc.name)) return false
    } catch (_) { return false }
    if (this.pending.some(item => item.uri === uri)) return false
    if (this.pending.length < 8) this.pending.push({ uri })
    else this.overflow = true
    return true
  }

  enqueueShare(want: Want): boolean {
    if (this.pending.length >= 8) this.overflow = true
    else {
      const share = readShare(want).catch((): DocumentReply => { return { status: 'cancelled' } })
      this.pending.push({ share })
    }
    return true
  }

  close(): void {
    this.pending = []
    this.outputs.clear()
    this.overflow = false
  }

  async run(command: string, data: DocumentOptions): Promise<DocumentReply> {
    if (command === 'takeDocument') {
      const item = this.pending.shift()
      if (!item) {
        if (!this.overflow) return { status: 'ok' }
        this.overflow = false
        return { status: 'too_large' }
      }
      if (item.share) return await item.share
      const uri = item.uri
      if (!uri) return { status: 'cancelled' }
      const word = /\.docx$/i.test(new fileUri.FileUri(uri).name)
      return await this.readChosen([uri], word ? 'pickDocx' : 'pickNote')
    }
    if (command === 'saveBundle') return await this.saveBundle(data)
    if (command === 'savePdf') {
      if (this.printing || !data.name || data.name.startsWith('.') ||
        /[\\/:]/.test(data.name) || !data.name.endsWith('.pdf')) return { status: 'unsupported' }
      this.printing = true
      try {
        // Keep PDF bytes outside the JS bridge. Do not create a file if rendering failed.
        const bytes = await WebHost.documentPdf(data.landscape === true)
        if (bytes.length < 8 || bytes[0] !== 37 || bytes[1] !== 80 || bytes[2] !== 68 || bytes[3] !== 70 ||
          bytes[4] !== 45) return { status: 'io' }
        if (bytes.length > 128 * 1024 * 1024) return { status: 'too_large' }
        if (!await WebHost.confirmPdf()) return { status: 'cancelled' }
        const options = new picker.DocumentSaveOptions()
        options.newFileNames = [data.name]
        const chosen = await new picker.DocumentViewPicker(this.context).save(options)
        if (!chosen || chosen.length !== 1 || !await WebHost.confirmPdf()) return { status: 'cancelled' }
        return await this.writeBytes(chosen[0], bytes)
      } finally {
        this.printing = false
      }
    }
    if (command === 'url') {
      if (!data.url || !/^https?:\/\/[^\s]+$/i.test(data.url)) return { status: 'unsupported' }
      await this.context.openLink(data.url)
      return { status: 'ok' }
    }
    if (command === 'pickNearby') {
      // Only the checked vault command can provide this initial directory.
      // Use CoreFileKit on the local path so spaces, # and % are encoded once.
      if (!data.uri || !data.uri.startsWith('file://docs/') || data.directory === undefined) {
        return { status: 'unsupported' }
      }
      const base = new fileUri.FileUri(data.uri)
      if (base.isRemoteUri() || !base.path.startsWith('/')) return { status: 'unsupported' }
      let path = base.path.replace(/\/+$/, '')
      if (data.directory) {
        for (const part of data.directory.split('/')) {
          if (!part || part.startsWith('.') || /[\\:\u0000-\u001f]/.test(part)) return { status: 'unsupported' }
          path += '/' + part
          const info = await fileIo.lstat(path)
          if (!info.isDirectory() || info.isSymbolicLink()) return { status: 'unsupported' }
        }
      }
      return await this.pick('pickNote', data.directory ? fileUri.getUriFromPath(path) : data.uri)
    }
    if (command === 'pickNote' || command === 'pickDocx' || command === 'pickSkill' ||
      command === 'pickShot' || command === 'pickImages') {
      return await this.pick(command)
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
    if ((command === 'export' || command === 'saveImage') && data.ticket) {
      const uri = this.outputs.get(data.ticket)
      if (!uri || (data.content === undefined && data.data === undefined)) return { status: 'unsupported' }
      this.outputs.delete(data.ticket)
      const name = new fileUri.FileUri(uri).name
      if (command === 'saveImage' && (!data.data || !/\.(png|jpe?g|webp|gif|svg|bmp|ico|avif)$/i.test(name))) {
        return { status: 'image_format' }
      }
      const bytes = data.data !== undefined ? this.codec.decodeSync(data.data) :
        util.TextEncoder.create('utf-8').encodeInto(data.content)
      const result = await this.writeBytes(uri, bytes)
      if (command === 'saveImage' && result.status === 'ok') result.value = name
      return result
    }
    return { status: 'unsupported' }
  }

  private async writeBytes(uri: string, bytes: Uint8Array): Promise<DocumentReply> {
    const file = await fileIo.open(uri, fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC)
    try {
      let offset = 0
      while (offset < bytes.length) {
        const part = bytes.slice(offset, Math.min(bytes.length, offset + 1024 * 1024))
        const n = await fileIo.write(file.fd, part.buffer)
        if (n <= 0 || n > part.length) return { status: 'io' }
        offset += n
      }
      await fileIo.fsync(file.fd)
      if ((await fileIo.stat(file.fd)).size !== bytes.length) return { status: 'io' }
    } finally {
      await fileIo.close(file)
    }
    return { status: 'ok' }
  }

  private async saveBundle(data: DocumentOptions): Promise<DocumentReply> {
    const name = data.name
    const fd = data.sourceFd
    const size = data.size
    if (!name || name.startsWith('.') || /[\\/:]/.test(name) ||
      (!name.endsWith('.html') && !['NoteLume-site.zip', 'NoteLume-markdown.zip'].includes(name)) ||
      fd === undefined || fd < 0 || !size || size < 1) return { status: 'unsupported' }
    // Duplicate before showing the Picker so cancelling the Rust future can
    // never cause a reused descriptor to be copied into the selected file.
    const source = fileIo.dup(fd)
    try {
      if ((await fileIo.stat(source.fd)).size !== size) return { status: 'io' }
      const options = new picker.DocumentSaveOptions()
      options.newFileNames = [name]
      const chosen = await new picker.DocumentViewPicker(this.context).save(options)
      if (!chosen || chosen.length !== 1) return { status: 'cancelled' }
      const dest = await fileIo.open(chosen[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC)
      try {
        await fileIo.copyFile(source.fd, dest.fd)
        await fileIo.fsync(dest.fd)
        if ((await fileIo.stat(dest.fd)).size !== size) return { status: 'io' }
      } finally {
        await fileIo.close(dest)
      }
      return { status: 'ok' }
    } finally {
      await fileIo.close(source)
    }
  }

  private async pick(command: string, initial?: string): Promise<DocumentReply> {
    const word = command === 'pickDocx'
    const images = command === 'pickImages'
    const skill = command === 'pickSkill'
    const shot = command === 'pickShot'
    const view = new picker.DocumentViewPicker(this.context)
    const options = new picker.DocumentSelectOptions()
    if (initial) options.defaultFilePathUri = initial
    options.maxSelectNumber = word || images ? 8 : 1
    // Each option in the PC selector is a separate filter. Keep the
    // supported formats together so mixed batches can be selected.
    options.fileSuffixFilters = images ? ['PNG, JPEG, GIF, WebP, BMP, ICO, AVIF, SVG|.png,.jpg,.jpeg,.gif,.webp,.bmp,.ico,.avif,.svg'] :
      shot ? ['PNG, JPEG, WebP|.png,.jpg,.jpeg,.webp'] :
      (word ? ['Word|.docx'] : (skill ? ['Markdown|.md,.markdown'] : ['Markdown, Canvas|.md,.markdown,.canvas']))
    const chosen = await view.select(options)
    if (!chosen || chosen.length === 0) return { status: 'cancelled' }
    if (chosen.length > options.maxSelectNumber) return { status: images ? 'image_batch' : 'too_large' }
    return await this.readChosen(chosen, command)
  }

  private async readChosen(chosen: string[], command: string): Promise<DocumentReply> {
    const word = command === 'pickDocx'
    const images = command === 'pickImages'
    const skill = command === 'pickSkill'
    const shot = command === 'pickShot'
    const sources: WordSource[] = []
    const attachments: InputDocument[] = []
    let remaining = images ? 24 * 1024 * 1024 : shot ? 5 * 1024 * 1024 :
      (skill ? 512 * 1024 : (word ? 32 * 1024 * 1024 : 8 * 1024 * 1024))
    for (const uri of chosen) {
      const name = new fileUri.FileUri(uri).name
      if (skill && !/\.(md|markdown)$/i.test(name)) return { status: 'unsupported' }
      const valid = images ? /\.(png|jpe?g|webp|gif|svg|bmp|ico|avif)$/i.test(name) :
        shot ? /\.(png|jpe?g|webp)$/i.test(name) :
        (word ? /\.docx$/i.test(name) : /\.(md|markdown|canvas)$/i.test(name))
      if (!name || name.startsWith('.') || !valid) {
        return { status: images ? 'image_format' : 'unsupported' }
      }
      const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY)
      try {
        const info = await fileIo.stat(file.fd)
        if (!info.isFile() || info.size > remaining) return { status: images ? 'image_batch' : 'too_large' }
        remaining -= info.size
        const bytes = new Uint8Array(info.size)
        let offset = 0
        while (offset < bytes.length) {
          const part = new ArrayBuffer(Math.min(1024 * 1024, bytes.length - offset))
          const n = await fileIo.read(file.fd, part)
          if (n <= 0 || n > part.byteLength) return { status: 'io' }
          bytes.set(new Uint8Array(part, 0, n), offset)
          offset += n
        }
        const after = await fileIo.stat(file.fd)
        if (after.size !== info.size || after.mtime !== info.mtime) return { status: 'io' }
        const encoded = bytes.length === 0 ? '' : this.codec.encodeToStringSync(bytes)
        if (!word) {
          const item: InputDocument = { name: name, data: encoded }
          if (!images) return { status: 'ok', value: JSON.stringify(item) }
          attachments.push(item)
        } else {
          sources.push({ displayName: name, srcB64: encoded })
        }
      } finally {
        await fileIo.close(file)
      }
    }
    return { status: 'ok', value: images ? JSON.stringify(attachments) : JSON.stringify(sources) }
  }
}
