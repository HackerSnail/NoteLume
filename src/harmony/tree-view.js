// Match a single exact path, including names with quotes and CSS metacharacters.
// Keep sibling folders collapsed and the active tab unchanged.
export function revealEntry(tree, path) {
  const row = path === '' ? tree : Array.from(tree.querySelectorAll('[data-kind][data-path]'))
    .find(el => el.dataset.path === path)
  if (!row) return null
  for (let node = row.parentElement; node && node !== tree; node = node.parentElement) {
    if (node.tagName === 'DETAILS') node.open = true
  }
  if (row === tree) tree.scrollTop = 0
  else row.scrollIntoView({ block: 'center', inline: 'nearest' })
  return row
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
    rename(root, from, to) {
      if (root === visibleRoot) moves.push([from, to])
    },
    replace(tree, list, root) {
      const focused = tree.contains(document.activeElement) && document.activeElement.matches('summary')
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
        const path = folder.dataset.path
        if (closed?.has(path)) folder.open = false
        if (visibleRoot === root && focused === path) focus = folder.querySelector('summary')
      }
      moves.length = 0
      visibleRoot = root
      tree.replaceChildren(list)
      tree.scrollTop = top
      focus?.focus({ preventScroll: true })
    },
  }
}
