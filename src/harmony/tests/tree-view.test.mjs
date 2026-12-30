import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createTreeView, revealEntry } from '../tree-view.js'

function fixture() {
  const { window } = new JSDOM('<aside></aside>')
  globalThis.document = window.document
  const tree = document.querySelector('aside')
  const view = createTreeView()
  function paint(root, ...paths) {
    const list = document.createElement('ul')
    const folders = paths.map(path => {
      const item = document.createElement('details')
      item.open = true
      item.dataset.path = path
      const summary = document.createElement('summary')
      summary.dataset.path = path
      item.append(summary)
      list.append(item)
      return item
    })
    view.replace(tree, list, root)
    return folders
  }
  return { tree, view, paint }
}

test('a rescan keeps collapsed folders, keyboard focus, and scroll within the current vault', () => {
  const { tree, paint } = fixture()
  const [before] = paint('root-1', '笔记', '笔记/资料')
  before.open = false
  before.firstChild.focus()
  tree.scrollTop = 163
  const [same, nested, added] = paint('root-1', '笔记', '笔记/资料', '新建')
  assert.equal(document.activeElement, same.firstChild)
  assert.deepEqual([same.open, nested.open, added.open, tree.scrollTop], [false, true, true, 163])
  const [other] = paint('root-2', '笔记')
  assert.deepEqual([other.open, tree.scrollTop], [true, 0])
  assert.equal(document.activeElement, document.body)
  assert.equal(paint('root-1', '笔记')[0].open, false)
  assert.equal(tree.scrollTop, 163)
  paint('root-1')
  assert.equal(paint('root-1', '笔记')[0].open, true)
})

test('a move carries collapsed descendants across exact path boundaries only', () => {
  const { view, paint } = fixture()
  const [a, sub, other] = paint('one', 'A', 'A/B', 'AB/B')
  a.open = sub.open = other.open = false
  view.rename('two', 'AB', 'X')
  view.rename('one', 'A', 'D/A')
  view.rename('one', 'D/A', 'D/新目录')
  const next = paint('one', 'D/新目录', 'D/新目录/B', 'AB/B', 'D/新目录B/B', 'A', 'A/B', 'X/B')
  assert.deepEqual(next.map(node => node.open), [false, false, false, true, true, true, true])
})

test('the tab stop stays on the outer visible folder until the exact active file is revealed', () => {
  const { tree, view } = fixture()
  const list = document.createElement('ul')
  list.innerHTML = '<details data-path="A"><summary data-path="A">A</summary><ul>' +
    '<details data-path="A/B"><summary data-path="A/B">B</summary><ul>' +
    '<li class="tree-file">同名</li></ul></details></ul></details>' +
    '<li class="tree-file" data-path="同名.md">同名</li>'
  const [inside, outside] = list.querySelectorAll('li')
  inside.dataset.path = 'A/B/同名 [1] "记录".md'
  inside.scrollIntoView = () => {}
  view.replace(tree, list, 'vault')
  const stops = () => [...tree.querySelectorAll('[tabindex="0"]')].map(row => row.dataset.path)
  view.highlight(tree, inside)
  assert.deepEqual(stops(), ['A'])
  assert.equal(view.focus(tree, inside.dataset.path), true)
  assert.equal(document.activeElement.dataset.path, 'A')
  assert.equal(tree.querySelectorAll('details[open]').length, 0)
  assert.equal(revealEntry(tree, inside.dataset.path), inside)
  assert.equal(tree.querySelectorAll('details[open]').length, 2)
  assert.deepEqual(stops(), [inside.dataset.path])
  assert.equal(view.focus(tree), true)
  assert.equal(document.activeElement, inside)
  assert.equal(view.focus(tree, 'missing.md'), false)
  view.highlight(tree, outside)
  assert.equal(document.activeElement, inside)
  assert.equal(tree.querySelector('[aria-current=true]'), outside)
  assert.deepEqual(stops(), [inside.dataset.path])
  view.highlight(tree, null)
  assert.equal(tree.querySelector('[aria-current]'), null)
})
