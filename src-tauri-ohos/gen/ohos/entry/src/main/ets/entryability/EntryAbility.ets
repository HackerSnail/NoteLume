import { AbilityConstant, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { deviceInfo } from '@kit.BasicServicesKit'
import { RustAbility, WebHost } from '@ohos-rs/ability'
import * as native from 'libnotelume_ohos.so'
import { VaultBridge } from './VaultBridge'

export default class EntryAbility extends RustAbility {
  public moduleName: string = 'notelume_ohos'
  public defaultPage: boolean = false
  public mode: 'xcomponent' | 'webview' = 'webview'
  private ready?: Promise<void>
  private bridge?: VaultBridge
  private mainWindow?: window.Window
  // ArkWeb may already have resized. Report the usable bottom edge, never
  // ask the web page to subtract the keyboard height from its current size.
  private keyboardHeight = (height: number): void => {
    const win = this.mainWindow
    if (!win) return
    try {
      const bounds = win.getWindowProperties().windowRect
      WebHost.keyboardLimit(height > 0 ? Math.max(1, bounds.height - height) : 0)
    } catch (_) {}
  }
  private avoidArea = (change: window.AvoidAreaOptions): void => {
    if (change.type !== window.AvoidAreaType.TYPE_KEYBOARD) return
    const rect = change.area.bottomRect
    WebHost.keyboardLimit(rect.height > 0 ? rect.top : 0)
  }

  async onCreate(want: Want, params: AbilityConstant.LaunchParam): Promise<void> {
    // Registration must precede RustAbility.init() and plugin setup on the Rust thread.
    const bridge = new VaultBridge(this.context)
    this.bridge = bridge
    bridge.enqueueDocument(want)
    native.tauriOhosPluginInitialize((request: string) => {
      bridge.dispatch(request)
    }, this.context.filesDir, this.context.cacheDir, this.context.tempDir)
    // Touch-enabled PCs and 2-in-1 devices can send the same system Back
    // action as a phone. Give an open menu or dialog first refusal everywhere.
    WebHost.configureBackNavigation('Boolean(window.noteLumeBack && window.noteLumeBack())', () => {
      if (deviceInfo.deviceType === 'phone' || deviceInfo.deviceType === 'tablet') {
        this.context.moveAbilityToBackground().catch(() => {})
      } else {
        this.mainWindow?.minimize().catch(() => {})
      }
    })
    this.ready = super.onCreate(want, params)
    await this.ready
  }

  onNewWant(want: Want, params: AbilityConstant.LaunchParam): void {
    super.onNewWant(want, params)
    if (this.bridge?.enqueueDocument(want)) WebHost.notifyDocuments()
  }

  async onWindowStageCreate(stage: window.WindowStage): Promise<void> {
    await this.ready
    const win = stage.getMainWindowSync()
    await win.setWindowLayoutFullScreen(false)
    this.mainWindow = win
    this.bridge?.windows.attach(win)
    try { win.on('keyboardHeightChange', this.keyboardHeight) } catch (_) {}
    try { win.on('avoidAreaChange', this.avoidArea) } catch (_) {}
    await super.onWindowStageCreate(stage)
    await stage.loadContent('pages/Index')
  }

  onWindowStageDestroy(): void {
    this.bridge?.windows.detach()
    try { this.mainWindow?.off('keyboardHeightChange', this.keyboardHeight) } catch (_) {}
    try { this.mainWindow?.off('avoidAreaChange', this.avoidArea) } catch (_) {}
    this.mainWindow = undefined
    super.onWindowStageDestroy()
  }

  onBackground(): void {
    this.bridge?.setBackground(true)
    super.onBackground()
  }

  onForeground(): void {
    this.bridge?.setBackground(false)
    super.onForeground()
  }

  onDestroy(): void {
    this.bridge?.close()
    WebHost.configureBackNavigation('')
    native.tauriOhosPluginClose()
    super.onDestroy()
  }
}
