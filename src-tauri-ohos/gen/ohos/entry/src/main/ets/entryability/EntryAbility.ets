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

  async onCreate(want: Want, params: AbilityConstant.LaunchParam): Promise<void> {
    // Registration must precede RustAbility.init() and plugin setup on the Rust thread.
    const bridge = new VaultBridge(this.context)
    this.bridge = bridge
    native.tauriOhosPluginInitialize((request: string) => {
      bridge.dispatch(request)
    }, this.context.filesDir, this.context.cacheDir, this.context.tempDir)
    // The PC window manager owns the close/minimize controls. Esc stays in the editor.
    if (deviceInfo.deviceType === 'phone') {
      WebHost.configureBackNavigation('Boolean(window.noteLumeBack && window.noteLumeBack())', () => {
        this.context.moveAbilityToBackground().catch(() => {})
      })
    }
    this.ready = super.onCreate(want, params)
    await this.ready
  }

  async onWindowStageCreate(stage: window.WindowStage): Promise<void> {
    await this.ready
    await stage.getMainWindowSync().setWindowLayoutFullScreen(false)
    await super.onWindowStageCreate(stage)
    await stage.loadContent('pages/Index')
  }

  onDestroy(): void {
    this.bridge?.close()
    WebHost.configureBackNavigation('')
    native.tauriOhosPluginClose()
    super.onDestroy()
  }
}
