import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { createTreeView } from '../tree-view.js'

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
