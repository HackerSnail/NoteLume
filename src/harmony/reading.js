// The editor and its sticky controls scroll inside the same pane. By the
// time ResizeObserver runs, line wrapping can have changed completely.
// Keep one text position from the previous size, never an old pixel offset.
export function watchReading(pane, current, capture, reveal) {
  let saved, frame = 0
  const measurable = () => pane.clientWidth && pane.clientHeight && !pane.querySelector('.nl-find-bar.show')
  function sample() {
    frame = 0
    if (!measurable()) return
    const identity = current()
    if (identity == null) { saved = null; return }
    const width = pane.clientWidth, height = pane.clientHeight
    if (saved?.identity === identity && (saved.width !== width || saved.height !== height)) {
      // A layout change may itself dispatch scroll before the resize event.
      // Keep the old position until the new layout has been measured.
      saved.width = width
      saved.height = height
      reveal(saved.position)
      return
    }
    const position = capture()
    saved = position && { identity, width, height, position }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(sample)
  }
  function select() {
    if (pane.contains(document.activeElement)) schedule()
  }
  const observer = new ResizeObserver(schedule)
  observer.observe(pane)
  pane.addEventListener('scroll', schedule, { passive:true })
  document.addEventListener('selectionchange', select)
  return {
    reset() { saved = null; schedule() },
    destroy() {
      cancelAnimationFrame(frame)
      observer.disconnect()
      pane.removeEventListener('scroll', schedule)
      document.removeEventListener('selectionchange', select)
    },
  }
}
