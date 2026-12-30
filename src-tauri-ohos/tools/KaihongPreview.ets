// Used only by the generated Kaihong size preview. Keep one native webview
// alive while resizing its parent so real layout and selection changes run.
@Component
export struct KaihongPreview {
  @BuilderParam content: () => void
  @State private widthVp: number = 390

  @Builder
  option(label: string, width: number) {
    Button(label, { type: ButtonType.Normal })
      .borderRadius(8)
      .width('100%')
      .height(44)
      .fontSize(15)
      .fontColor(this.widthVp === width ? '#211931' : '#E0E0EE')
      .backgroundColor(this.widthVp === width ? '#BB9AF7' : '#323546')
      .onClick(() => { this.widthVp = width })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.content()
      }
      .width(this.widthVp)
      .height(this.widthVp === 740 ? 360 : '100%')
      .constraintSize({ maxWidth: '100%', maxHeight: '100%' })
      .clip(true)
      Column({ space: 12 }) {
        Text('NoteLume').fontSize(22).fontWeight(FontWeight.Bold).fontColor('#F1EEF9')
        Text('开鸿 · 窗口预览').fontSize(15).fontColor('#B1B3CD').margin({ bottom: 12 })
        this.option('窄屏  320', 320)
        this.option('竖屏  390', 390)
        this.option('横屏  740 × 360', 740)
        this.option('电脑  960', 960)
        Text('单位为 vp。切换尺寸时保留当前笔记和系统连接。')
          .fontSize(13).fontColor('#B1B3CD').lineHeight(21).margin({ top: 8 })
      }
      .alignItems(HorizontalAlign.Start)
      .width('18%')
      .position({ x: '80%', y: 24 })
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#181925')
  }
}
