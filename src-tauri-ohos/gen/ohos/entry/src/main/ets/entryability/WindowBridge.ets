import { common } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { util } from '@kit.ArkTS'
import { deviceInfo } from '@kit.BasicServicesKit'
import { WebHost } from '@ohos-rs/ability'

export interface WindowRequest {
  operation: string
  ticket?: string
  allow?: boolean
}

export interface WindowReply {
  status: string
  value?: string
}

// Never keep the window manager waiting for a person to answer a save prompt.
// Veto the original close and finish only the matching, reviewed request.
export class WindowBridge {
  private context: common.UIAbilityContext
  private win?: window.Window
  private ticket: string = ''

  private freeform(win: window.Window): boolean {
    try {
      if (deviceInfo.sdkApiVersion >= 22) return win.isInFreeWindowMode()
      const mode = win.getWindowStatus()
      return mode === window.WindowStatusType.FLOATING || mode === window.WindowStatusType.MAXIMIZE
    } catch (_) { return false }
  }

  constructor(context: common.UIAbilityContext) {
    this.context = context
  }

  attach(win: window.Window): void {
    this.detach()
    this.win = win
    try { win.on('windowWillClose', this.review) } catch (_) {}
  }

  detach(): void {
    try { this.win?.off('windowWillClose', this.review) } catch (_) {}
    this.win = undefined
    this.ticket = ''
  }

  private review = async (): Promise<boolean> => {
    if (!this.win) return false
    // A reply can be lost when ArkWeb is suspended. Each real close
    // invalidates the previous reply and gives the page a chance to retry.
    // While a save prompt is open the page updates its ticket in place.
    const ticket = util.generateRandomUUID(true)
    this.ticket = ticket
    try {
      if (await WebHost.reviewClose(ticket)) return true
      if (this.ticket !== ticket) return true
      // During startup there is no workspace and no editor state to save.
      this.ticket = ''
      return false
    } catch (_) {
      if (this.ticket === ticket) this.ticket = ''
      return true
    }
  }

  async run(input: WindowRequest): Promise<WindowReply> {
    const win = this.win
    if (!win) return { status: 'cancelled' }
    if (input.operation === 'close') {
      return { status: await this.review() ? 'ok' : 'cancelled' }
    }
    if (input.operation === 'reviewed') {
      if (!this.ticket || this.ticket !== input.ticket) return { status: 'cancelled' }
      this.ticket = ''
      if (input.allow === true) await this.context.terminateSelf()
      return { status: 'ok' }
    }
    if (input.operation === 'minimize') {
      await win.minimize()
      return { status: 'ok' }
    }
    const free = this.freeform(win)
    if (input.operation === 'freeform') return { status: 'ok', value: JSON.stringify(free) }
    if (!free) return { status: 'unsupported' }
    const state = win.getWindowStatus()
    if (input.operation === 'isFullscreen') {
      return { status: 'ok', value: JSON.stringify(state === window.WindowStatusType.FULL_SCREEN) }
    }
    if (input.operation === 'maximize') {
      if (state === window.WindowStatusType.MAXIMIZE) await win.recover()
      else await win.maximize(window.MaximizePresentation.EXIT_IMMERSIVE)
    } else if (input.operation === 'fullscreen') {
      await win.maximize(window.MaximizePresentation.ENTER_IMMERSIVE)
    } else if (input.operation === 'restore') {
      await win.recover()
    } else {
      return { status: 'unsupported' }
    }
    return { status: 'ok' }
  }
}
