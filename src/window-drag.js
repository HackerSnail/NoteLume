// window-drag.js —— 窗口拖动的唯一入口：按住即拖，不等 click、不设位移阈值
//
// 为什么不用 wry 的 data-tauri-drag-region：那条路只认「被点中的那个元素自己带属性」，
// 顶栏的留白、内边距、四角垫块都蹭不上；而且它走 mousedown，比 pointerdown 晚一拍。
// 这里统一在 pointerdown 里判命中，直接调 core:window 的 startDragging（Windows 走
// WM_NCLBUTTONDOWN / HTCAPTION，macOS 走 performWindowDragWithEvent，都是系统原生拖动
// 循环，窗口跟手不经过 JS 逐帧算坐标），并 preventDefault 阻止文字被选中、编辑区失焦。
//
// 命中规则（任一即可）：
//   · 元素带 data-nl-drag：顶栏留白 .spacer、四角 .nl-drag-corner、mac 顶部 .nl-title-strip
//   · 点在 .toolbar 自己的留白上（padding / flex 间隙，target 就是 header 本身）
// 命中但落点在按钮 / 输入框等交互控件上时交回控件，不抢事件。
import { getCurrentWindow } from '@tauri-apps/api/window'

const inTauri = '__TAURI_INTERNALS__' in window
const INTERACTIVE = 'button, a, input, select, textarea, label, summary, [role="button"], [contenteditable="true"]'
const DBL_MS = 320

export function initWindowDrag() {
  if (!inTauri) return
  const appWindow = getCurrentWindow()
  let dragging = false
  let lastDownAt = 0

  const inDragZone = (target) => {
    if (!(target instanceof Element)) return false
    if (target.closest(INTERACTIVE)) return false
    if (target.classList.contains('toolbar')) return true
    return !!target.closest('[data-nl-drag]')
  }

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    if (!inDragZone(e.target)) return
    // 拖拽区不是可交互控件（控件在上面已先排除），按下即进入系统拖动循环
    e.preventDefault()
    const now = performance.now()
    if (now - lastDownAt < DBL_MS) {
      // 双击拖拽区 = 最大化 / 还原（pointerdown 被 preventDefault 后浏览器不会再发 dblclick）
      lastDownAt = 0
      appWindow.toggleMaximize().catch(() => {})
      return
    }
    lastDownAt = now
    if (dragging) return
    dragging = true
    appWindow
      .startDragging()
      .catch(() => {})
      .finally(() => { dragging = false })
  })
}
