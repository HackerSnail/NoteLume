import { DefaultXComponent, WebHost } from '@ohos-rs/ability'
import { KeyboardAvoidMode } from '@kit.ArkUI'

@Entry
@Component
struct Index {
  aboutToAppear(): void {
    // Resize the whole page, including dialogs and controls below the input.
    // ArkWeb follows the new frame without a second keyboard inset.
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE)
  }

  onBackPress(): boolean {
    return WebHost.handleBackPress()
  }

  build() {
    Column() {
      DefaultXComponent({ moduleName: 'notelume_ohos' })
    }.width('100%').height('100%')
  }
}
