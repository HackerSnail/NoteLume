// The sticky level buttons and the list share the same scroll container.
// Headings stay single-line, so a small slice is enough even for a note
// whose complete Markdown is open in CodeMirror's virtual viewport.
export function mountOutlineWindow(host, count, hidden, makeRow, initialTop) {
  const indices = []
  for (let i = 0; i < count; i++) if (!hidden.has(i)) indices.push(i)
  const list = document.createElement('div')
  list.className = 'oh-long-outline'
  list.setAttribute('role', 'list')
  host.appendChild(list)
  const rows = new Map()
  const buffer = 8
  let height = 0, frame = 0

  function render() {
    const top = host.scrollTop, viewport = host.clientHeight
    const first = Math.max(0, Math.floor(top / height) - buffer)
    const end = Math.min(indices.length, Math.ceil((top + viewport) / height) + buffer)
    for (const [i, row] of rows) {
      if ((i < first || i >= end) && !row.contains(document.activeElement)) {
        row.remove()
        rows.delete(i)
      }
    }
    // Reuse overlapping rows so a finger, pointer or focused button does
    // not lose its target during a small scroll. Preserve DOM tab order.
    let next = null
    const active = document.activeElement?.closest('.outline-row')
    if (active?.parentNode === list && Number(active.getAttribute('aria-posinset')) > end) next = active
    for (let i = end - 1; i >= first; i--) {
      let row = rows.get(i)
      if (!row) {
        row = makeRow(indices[i])
        row.setAttribute('role', 'listitem')
        row.setAttribute('aria-posinset', String(i + 1))
        row.setAttribute('aria-setsize', String(indices.length))
        row.style.top = i * height + 'px'
        list.insertBefore(row, next)
        rows.set(i, row)
      }
      next = row
    }
  }
  function resize() {
    const size = parseFloat(getComputedStyle(list).getPropertyValue('--oh-outline-height'))
    if (!(size > 0)) return
    if (height !== size) {
      const top = height ? host.scrollTop / height * size : initialTop
      height = size
      list.style.height = indices.length * height + 'px'
      for (const [i, row] of rows) row.style.top = i * height + 'px'
      host.scrollTop = top
    }
    render()
  }
  function scroll() {
    if (height && !frame) frame = requestAnimationFrame(() => { frame = 0; render() })
  }

  list.addEventListener('keydown', e => {
    const row = e.target.closest('.outline-row')
    if (!row || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return
    const i = Number(row.getAttribute('aria-posinset')) - 1
    const step = Math.max(1, Math.floor(host.clientHeight / height) - 2)
    const move = { Home:0, End:indices.length-1, ArrowUp:i-1, ArrowDown:i+1, PageUp:i-step, PageDown:i+step }
    if (!Object.hasOwn(move, e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const target = Math.max(0, Math.min(indices.length - 1, move[e.key]))
    const low = (target + 1) * height + host.firstElementChild.offsetHeight + 4 - host.clientHeight
    host.scrollTop = Math.max(low, Math.min(host.scrollTop, target * height))
    render()
    rows.get(target)?.querySelector('.outline-item').focus({ preventScroll: true })
  })
  resize()
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  host.addEventListener('scroll', scroll, { passive:true })
  return () => {
    observer.disconnect()
    host.removeEventListener('scroll', scroll)
    cancelAnimationFrame(frame)
  }
}
