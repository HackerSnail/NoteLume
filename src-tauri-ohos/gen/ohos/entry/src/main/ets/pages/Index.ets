import { DefaultXComponent, WebHost } from '@ohos-rs/ability'
import { KeyboardAvoidMode } from '@kit.ArkUI'
import { KeyCode } from '@kit.InputKit'
import { clipboardBridge } from '../entryability/ClipboardBridge'

@Entry
@Component
struct Index {
  @State private pasteId: number = 0
  @State private pasteTitle: string = ''
  @State private cancelLabel: string = ''

  aboutToAppear(): void {
    // Resize the whole page, including dialogs and controls below the input.
    // ArkWeb follows the new frame without a second keyboard inset.
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE)
    clipboardBridge.attach((id: number, title: string, cancel: string) => {
      this.pasteTitle = title
      this.cancelLabel = cancel
      this.pasteId = id
    })
  }

  aboutToDisappear(): void {
    clipboardBridge.detach()
  }

  onBackPress(): boolean {
    return clipboardBridge.cancel() || WebHost.handleBackPress()
  }

  // ArkWeb on KaihongOS doesn't forward the physical Menu key. Leave
  // normal input to the focused component. The page checks the target.
  private fileMenuKey(event: KeyEvent): boolean {
    if (this.pasteId !== 0 || event.keyCode !== KeyCode.KEYCODE_MENU || event.type !== KeyType.Down) return false
    try {
      if (event.getModifierKeyState?.(['Ctrl']) || event.getModifierKeyState?.(['Alt'])) return false
      WebHost.requestFileActions()
    } catch (_) {}
    return false
  }

  @Builder
  pasteDialog(id: number) {
    Stack() {
      Row().width('100%').height('100%').backgroundColor('#50000000')
        .onClick(() => { clipboardBridge.cancel(id) })
      Column({ space: 16 }) {
        Text(this.pasteTitle).fontSize(17).fontWeight(FontWeight.Medium)
        Row({ space: 16 }) {
          Button(this.cancelLabel).backgroundColor($r('sys.color.ohos_id_color_button_normal'))
            .fontColor($r('sys.color.ohos_id_color_text_primary')).id('cancel-paste')
            .onClick(() => { clipboardBridge.cancel(id) })
            .onAppear(() => {
              // Do not leave hardware keyboard input in the editor behind the prompt.
              setTimeout(() => {
                if (this.pasteId !== id) return
                try { this.getUIContext().getFocusController().requestFocus('cancel-paste') } catch (_) {}
              }, 0)
            })
          PasteButton().onClick((_event: ClickEvent, result: PasteButtonOnClickResult) => {
            clipboardBridge.onPaste(id, result)
          })
        }
      }.padding(20).backgroundColor($r('sys.color.ohos_id_color_dialog_bg')).borderRadius(18)
    }.width('100%').height('100%').hitTestBehavior(HitTestMode.Default)
      .onKeyEvent((event: KeyEvent): boolean => {
        if (event.keyCode !== KeyCode.KEYCODE_ESCAPE) return false
        if (event.type === KeyType.Down) clipboardBridge.cancel(id)
        return true
      })
  }

  build() {
    Stack() {
      DefaultXComponent({ moduleName: 'notelume_ohos' })
      if (this.pasteId !== 0) {
        this.pasteDialog(this.pasteId)
      }
    }.width('100%').height('100%')
      .onKeyPreIme((event: KeyEvent): boolean => this.fileMenuKey(event))
  }
}
