import { DefaultXComponent, WebHost } from '@ohos-rs/ability'

@Entry
@Component
struct Index {
  onBackPress(): boolean {
    return WebHost.handleBackPress()
  }

  build() {
    Column() {
      DefaultXComponent({ moduleName: 'notelume_ohos' })
    }.width('100%').height('100%')
  }
}
