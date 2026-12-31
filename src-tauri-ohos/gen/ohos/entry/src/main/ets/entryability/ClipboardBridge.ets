import { pasteboard } from '@kit.BasicServicesKit'
import { DocumentReply } from './DocumentBridge'

interface PasteRequest {
  id: number
  finish: (reply: DocumentReply) => void
  reading: boolean
  timer: number
}

export interface ClipboardOptions {
  content?: string
  title?: string
  cancel?: string
}

type ShowPaste = (id: number, title: string, cancel: string) => void
const TEXT_LIMIT: number = 4 * 1024 * 1024

// The singleton Ability has one editor surface. Only a successful native
// PasteButton click may read text. An IPC message can only show the button.
class ClipboardBridge {
  private show?: ShowPaste
  private seq: number = 0
  private pending?: PasteRequest
  private background: boolean = false

  attach(show: ShowPaste): void {
    this.cancel()
    this.show = show
  }

  detach(): void {
    this.show = undefined
    this.cancel()
  }

  setBackground(value: boolean): void {
    this.background = value
    if (value) this.cancel()
  }

  private finish(id: number, reply: DocumentReply): void {
    const current = this.pending
    if (!current || current.id !== id) return
    this.pending = undefined
    clearTimeout(current.timer)
    this.show?.(0, '', '')
    current.finish(reply)
  }

  cancel(id?: number): boolean {
    if (!this.pending || (id !== undefined && this.pending.id !== id)) return false
    this.finish(this.pending.id, { status: 'cancelled' })
    return true
  }

  async run(operation: string, input: ClipboardOptions): Promise<DocumentReply> {
    if (this.background) return { status: 'cancelled' }
    if (operation === 'copyText') {
      const text = input.content
      if (typeof text !== 'string' || !text) return { status: 'clipboard_error' }
      if (text.length > TEXT_LIMIT) return { status: 'clipboard_large' }
      try {
        const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text)
        const props = data.getProperty()
        props.shareOption = pasteboard.ShareOption.LOCALDEVICE
        data.setProperty(props)
        await pasteboard.getSystemPasteboard().setData(data)
        return { status: this.background ? 'cancelled' : 'ok' }
      } catch (_) { return { status: 'clipboard_error' } }
    }
    if (operation !== 'requestPaste' || !this.show || this.pending) return { status: 'cancelled' }
    const id = ++this.seq
    return await new Promise<DocumentReply>(resolve => {
      const timer = setTimeout(() => this.finish(id, { status: 'cancelled' }), 60000)
      this.pending = { id, timer, reading: false, finish: resolve }
      this.show?.(id, (input.title || '').slice(0, 64), (input.cancel || '').slice(0, 32))
    })
  }

  async onPaste(id: number, result: PasteButtonOnClickResult): Promise<void> {
    if (this.background || !this.pending || this.pending.id !== id || this.pending.reading) return
    if (result !== PasteButtonOnClickResult.SUCCESS) {
      this.finish(id, { status: 'clipboard_error' })
      return
    }
    this.pending.reading = true
    try {
      const data = await pasteboard.getSystemPasteboard().getData()
      if (this.background || this.pending?.id !== id) return
      const text = data.getPrimaryText() || ''
      if (text.length > TEXT_LIMIT) this.finish(id, { status: 'clipboard_large' })
      else this.finish(id, { status: 'ok', value: JSON.stringify(text) })
    } catch (_) { this.finish(id, { status: 'clipboard_error' }) }
  }
}

export const clipboardBridge = new ClipboardBridge()
