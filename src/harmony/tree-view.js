// Match a single exact path, including names with quotes and CSS metacharacters.
// Keep sibling folders collapsed and the active tab unchanged.
const rows = 'summary[data-path],.tree-file[data-path]'
const stop = '[data-path][tabindex="0"]'
const rowAt = (tree, path) => [...tree.querySelectorAll(rows)].find(row => row.dataset.path === path)

export function revealEntry(tree, path) {
  const row = path === '' ? tree : rowAt(tree, path)
  if (!row) return null
  for (let node = row.parentElement; node && node !== tree; node = node.parentElement) {
    if (node.tagName === 'DETAILS') node.open = true
  }
  if (row === tree) tree.scrollTop = 0
  else {
    makeStop(tree, row)
    row.scrollIntoView({ block: 'center', inline: 'nearest' })
  }
  return row
}

const folderOf = row => row.matches('summary') ? row.parentElement : null
const parentOf = row => (folderOf(row) || row).parentElement.closest('details')

// A summary is visible when its own disclosure is closed. The children
// of that disclosure must never become the sole tab stop in the tree.
function visibleRow(row) {
  for (let parent = parentOf(row); parent; parent = parent.parentElement.closest('details')) {
    if (!parent.open) row = parent.querySelector(':scope > summary')
  }
  return row
}

function makeStop(tree, row) {
  const previous = tree.querySelector(stop)
  if (previous === row) return
  if (previous) previous.tabIndex = -1
  row.tabIndex = 0
}

function focusRow(row) {
  if (!row) return false
  row.focus({ preventScroll: true })
  if (document.activeElement !== row) return false
  row.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  return true
}

// Walk just the requested distance. Do not scan every other note on each
// repeated keystroke or descend into a collapsed branch.
function destination(tree, row, key) {
  const filter = tree.ownerDocument.defaultView.NodeFilter
  const walker = document.createTreeWalker(tree, filter.SHOW_ELEMENT, node => {
    if (node.matches(rows)) return filter.FILTER_ACCEPT
    if (node.matches('details:not([open]) > ul')) return filter.FILTER_REJECT
    return filter.FILTER_SKIP
  })
  if (key === 'Home') return walker.firstChild()
  if (key === 'End') return walker.lastChild()
  walker.currentNode = row
  const count = key.startsWith('Page') ? Math.max(1, Math.floor(tree.clientHeight / (row.offsetHeight || 1)) - 1) : 1
  for (let i = 0; i < count; i++) {
    if (!(key.endsWith('Up') ? walker.previousNode() : walker.nextNode())) break
  }
  return walker.currentNode
}

export function bindTreeKeys(tree, { open, actions }) {
  // Keep the native <details> disclosures. One tab stop covers the entire
  // list, even in a vault containing hundreds of notes.
  for (const event of ['focusin', 'click']) tree.addEventListener(event, e => {
    const row = e.target.closest(rows)
    if (row) makeStop(tree, row)
  })
  const observer = new ResizeObserver(() => {
    const row = document.activeElement
    if (tree.contains(row) && row.matches(rows) && row.matches(':focus-visible')) {
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  })
  observer.observe(tree)
  // On KaihongOS an F10 press can arrive as a lone keyup with shiftKey
  // cleared, even while Shift is held. Match that release only if Shift was
  // pressed on this same row, with no intervening key or focus change.
  let shiftRow = null
  const clearShift = () => { shiftRow = null }
  tree.addEventListener('focusout', clearShift)
  window.addEventListener('blur', clearShift)
  tree.addEventListener('keyup', e => {
    const row = shiftRow
    clearShift()
    if (row && row === e.target && e.key === 'F10' && !e.isComposing && e.keyCode !== 229 &&
        !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      actions(row)
    }
  })
  tree.addEventListener('keydown', e => {
    clearShift()
    const row = e.target.closest(rows)
    if (!row || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'Shift') { shiftRow = row; return }
    const menu = e.key === 'ContextMenu' || (e.shiftKey && (e.key === 'F10' || e.key === 'Enter'))
    if (!menu && (e.shiftKey || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End',
      'PageUp','PageDown','Enter',' '].includes(e.key))) return
    e.preventDefault()
    e.stopPropagation()
    const folder = folderOf(row)
    if (menu) {
      if (!e.repeat) actions(row)
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (e.repeat) return
      if (folder) folder.open = !folder.open
      else open(row.dataset.path)
    } else if (e.key === 'ArrowLeft') {
      if (folder?.open) folder.open = false
      else focusRow(parentOf(row)?.querySelector(':scope > summary'))
    } else if (e.key === 'ArrowRight') {
      if (folder?.open) focusRow(folder.querySelector('ul')?.querySelector(rows))
      else if (folder) folder.open = true
    } else {
      focusRow(destination(tree, row, e.key))
    }
  })
}

// Rescans replace the entire list. Remember only the collapsed folders in
// each vault for this run, without persisting temporary Picker paths.
export function createTreeView() {
  const views = new Map()
  let visibleRoot
  const moves = []
  const moved = path => moves.reduce((name, [from, to]) =>
    name === from || name.startsWith(from + '/') ? to + name.slice(from.length) : name, path)

  return {
    focus(tree, path) {
      const row = path == null ? tree.querySelector(stop) : rowAt(tree, path)
      return focusRow(row && visibleRow(row))
    },
    highlight(tree, row) {
      tree.querySelector('[aria-current]')?.removeAttribute('aria-current')
      if (!row) return
      row.setAttribute('aria-current', 'true')
      if (!tree.contains(document.activeElement)) makeStop(tree, visibleRow(row))
    },
    rename(root, from, to) {
      if (root === visibleRoot) moves.push([from, to])
    },
    replace(tree, list, root) {
      const focused = visibleRoot === root && tree.contains(document.activeElement) && document.activeElement.matches(rows)
        ? moved(document.activeElement.dataset.path) : null
      if (visibleRoot) {
        const closed = new Set([...tree.querySelectorAll('details[data-path]:not([open])')]
          .map(el => moved(el.dataset.path)))
        views.delete(visibleRoot)
        views.set(visibleRoot, { closed, top: tree.scrollTop })
        if (views.size > 8) views.delete(views.keys().next().value)
      }
      const { closed, top = 0 } = views.get(root) || {}
      let focus
      for (const folder of list.querySelectorAll('details[data-path]')) {
        if (closed?.has(folder.dataset.path)) folder.open = false
      }
      for (const row of list.querySelectorAll(rows)) {
        row.tabIndex = -1
        if (!folderOf(row)) row.setAttribute('role', 'button')
        if (focused === row.dataset.path) focus = visibleRow(row)
      }
      const entry = focus || list.querySelector(rows)
      if (entry) entry.tabIndex = 0
      moves.length = 0
      visibleRoot = root
      tree.replaceChildren(list)
      tree.scrollTop = top
      if (focused) focusRow(entry)
    },
  }
}
