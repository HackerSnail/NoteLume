// virtual-view.js —— 虚拟化窗口的 DOM 接入层（Phase 2 后半）
//
// 把 VirtualEditor 内核接到一个 EditorView 上，职责三件：
//   1. 建 view：窗口 state + dispatchTransaction 全部转交内核（applyWindowTr 里回灌 master、
//      同步窗口，onChange 回来再 updateState——view 自己不 apply tr）。
//   2. 滚动/resize：量可视块号喂 viewportBlocks（内核决定是否扩缩窗口）；rAF 去抖。
//   3. 块高测量：窗口内每个顶层块的 offsetHeight 喂 setBlockHeight，重切后的 spacer
//      用实测值代替估算，滚动条高度不跳。
//
// 刻意不做（Phase 3）：装饰插件装配、undo/redo 键位（master 历史经 editor.undo/redo）、
// 查找/大纲跳转面板接线。本层只保证「打开大文件只有窗口块进 DOM、编辑与滚动正确」。

import { EditorView } from 'prosemirror-view'
import { VirtualEditor } from './virtual-editor.js'
import { serializeMarkdown } from '../editor-schema.js'

// The application keeps its EditorView when a pane switches notes or modes.
// Use the pane that currently owns it, including after a split rearranges the DOM.
export function watchVirtualPane(view, editor) {
  let frame = 0, width = 0, disposed = false
  let reading = null
  const { dom } = view
  const schedule = () => {
    if (!disposed && !frame) frame = requestAnimationFrame(measure)
  }
  function measure() {
    frame = 0
    const pane = dom.closest('.nl-pane')
    if (disposed || view.isDestroyed || view.composing || !pane?.clientHeight ||
        !dom.clientWidth || view.state.doc !== editor.winState.doc) return
    const edge = pane.getBoundingClientRect()
    const rects = []
    // nodeDOM skips decorations, e.g. gutter widgets and gap cursors.
    view.state.doc.forEach((_, offset) => rects.push(view.nodeDOM(offset)?.getBoundingClientRect()))
    if (rects.length < 3 || rects.some(r => !r)) return
    const top = rects.shift(), bottom = rects.pop()
    const { i0, i1, blockCount, overscan, windowSize } = editor
    const resized = width !== dom.clientWidth
    let line = edge.top
    for (const el of pane.querySelectorAll(':scope > .nl-find-anchor > .nl-find-bar.show, :scope > .nl-fmt-bar, :scope > .nl-pane-strip')) {
      if (el.offsetHeight && getComputedStyle(el).position === 'sticky') line = Math.max(line, el.getBoundingClientRect().bottom)
    }
    // Rotation can reflow the old DOM before ResizeObserver runs. Remember the
    // paragraph under the toolbar from the previous layout, not its pixel offset.
    const restore = resized && reading?.doc === editor.doc && reading.block >= i0 && reading.block < i1
    const start = restore ? reading.start : pane.scrollTop < 1
    const end = restore ? reading.end : !start && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 2
    const anchor = restore ? reading.block - i0 : rects.findIndex(r => r.bottom > line && r.height > 0 && r.top < edge.bottom)
    let target = i0 + Math.max(0, anchor)
    const gap = top.bottom > edge.top ? top : bottom.top < edge.bottom ? bottom : null
    // A scrollbar drag may land entirely in an unloaded region. Its height
    // represents the omitted blocks, so no visible DOM node is required.
    if (start) target = 0
    else if (end) target = blockCount - 1
    else if (anchor < 0 && gap) {
      const a = gap === top ? 0 : i1
      const b = gap === top ? i0 : blockCount
      let y = Math.max(0, edge.top - gap.top)
      target = a
      while (target < b - 1) {
        const h = editor.heights.get(target) ?? editor.estimateHeight
        if (y < h) break
        y -= h
        target++
      }
    }
    const fraction = restore ? reading.fraction : anchor < 0 ? 0 :
      (line - rects[anchor].top) / rects[anchor].height
    reading = { doc: editor.doc, block: target, fraction, start, end }
    if (resized) {
      width = dom.clientWidth
      editor.heights.clear()
    }
    const heights = []
    rects.forEach((r, index) => {
      const h = (rects[index + 1] || bottom).top - r.top
      if (r.height && h > 0) {
        editor.setBlockHeight(i0 + index, h)
        heights.push(h)
      }
    })
    if (resized && heights.length) {
      heights.sort((a, b) => a - b)
      editor.estimateHeight = heights[Math.floor(heights.length / 2)]
    }
    if (i0 === 0 && i1 === blockCount) return
    if (!resized && !(start && i0 > 0) && !(end && i1 < blockCount) &&
        !(i0 > 0 && top.bottom > edge.top - pane.clientHeight / 2) &&
        !(i1 < blockCount && bottom.top < edge.bottom + pane.clientHeight / 2)) return
    const count = Math.max(windowSize, Math.ceil(pane.clientHeight * 2 / editor.estimateHeight) + overscan * 2)
    const first = Math.max(0, Math.min(blockCount - count, target - Math.floor(count / 2)))
    const last = Math.min(first + count, blockCount)
    const y = anchor >= 0 ? line - fraction * rects[anchor].height : line
    if (first === i0 && last === i1) {
      if (resized) editor.refreshSpacers()
    } else {
      editor.openWindow(first, last)
    }
    // Preserve the visible paragraph across remeasurement. Explicit edge
    // gestures should still reach the very first and last lines.
    if (start) pane.scrollTop = 0
    else if (end) pane.scrollTop = pane.scrollHeight
    else {
      const pos = editor.masterToWinPos(editor.blockAt(target).offset)
      const node = pos == null ? null : view.nodeDOM(pos)
      if (node) pane.scrollTop += node.getBoundingClientRect().top - y
    }
  }
  const scroll = e => {
    if (e.target === dom.closest('.nl-pane')) schedule()
  }
  const sizes = new ResizeObserver(schedule)
  sizes.observe(dom)
  if (dom.closest('.nl-pane')) sizes.observe(dom.closest('.nl-pane'))
  document.addEventListener('scroll', scroll, true)
  dom.addEventListener('compositionend', schedule)
  schedule()
  return () => {
    disposed = true
    sizes.disconnect()
    document.removeEventListener('scroll', scroll, true)
    dom.removeEventListener('compositionend', schedule)
    if (frame) cancelAnimationFrame(frame)
  }
}

/**
 * @param {HTMLElement} mountEl 编辑器挂载点
 * @param {Node} masterDoc 完整文档（原编辑器 schema；Rust 解析或 JS 解析产物皆可）
 * @param {object} opts
 *   scrollEl      滚动容器（默认 mountEl 自己）
 *   getViewport   视口覆写：() => ({ top, bottom })，文档坐标；测试/非常规布局注入
 *   windowSize / overscan / plugins   透传内核
 */
export function createVirtualView(mountEl, masterDoc, opts = {}) {
  const scrollEl = opts.scrollEl || mountEl
  let view = null
  let rafId = 0

  const editor = new VirtualEditor(masterDoc, {
    windowSize: opts.windowSize,
    overscan: opts.overscan,
    estimateHeight: opts.estimateHeight,
    plugins: opts.plugins || [],
    onChange(winState) {
      if (view && view.state !== winState) view.updateState(winState)
      scheduleMeasure()
    },
  })

  view = new EditorView(mountEl, {
    state: editor.winState,
    attributes: { 'data-virtual': 'true' },
    dispatchTransaction(tr) {
      editor.applyWindowTr(tr)
    },
  })

  /** 量窗口 DOM：返回可视块的 master 块号区间与各块实测高度。可视判定用 offsetTop/
   *  offsetHeight（编辑器 DOM 顶层级元素顺序 = 窗口 doc 顶层级：top spacer + 实块 +
   *  bottom spacer）；窗口内序号 k 对应 master 块号 i0 + k。 */
  function measureBlocks(vp) {
    const kids = view.dom.children
    const heights = []
    let first = null
    let last = null
    for (let i = 1; i < kids.length - 1; i++) {
      const el = kids[i]
      const top = el.offsetTop
      const h = el.offsetHeight
      heights.push(h)
      if (top + h >= vp.top && top <= vp.bottom) {
        const blockNo = editor.i0 + i - 1
        if (first == null) first = blockNo
        last = blockNo
      }
    }
    return { first, last, heights }
  }

  function defaultViewport() {
    return { top: scrollEl.scrollTop, bottom: scrollEl.scrollTop + (scrollEl.clientHeight || 1e9) }
  }

  function measure(vpOverride) {
    if (!view) return
    const vp = vpOverride || (opts.getViewport ? opts.getViewport() : defaultViewport())
    const { first, last, heights } = measureBlocks(vp)
    for (let k = 0; k < heights.length; k++) {
      if (heights[k] > 0) editor.setBlockHeight(editor.i0 + k, heights[k])
    }
    if (first != null) editor.viewportBlocks(first, last)
  }

  function scheduleMeasure() {
    if (rafId || typeof requestAnimationFrame !== 'function') {
      measure()
      return
    }
    rafId = requestAnimationFrame(() => {
      rafId = 0
      measure()
    })
  }

  const onScroll = () => scheduleMeasure()
  const onResize = () => scheduleMeasure()
  scrollEl.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onResize)

  scheduleMeasure()

  return {
    view,
    editor,
    /** master doc 序列化（保存走这里，与窗口无关） */
    getMarkdown() {
      return serializeMarkdown(editor.doc)
    },
    /** 手动触发一次测量（布局就绪 / 挂载完成后调用） */
    measure,
    destroy() {
      scrollEl.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onResize)
      if (rafId) cancelAnimationFrame(rafId)
      view.destroy()
      view = null
    },
  }
}
