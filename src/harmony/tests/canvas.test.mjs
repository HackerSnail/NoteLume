import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<body></body>', { url: 'https://test.invalid' })
const { window } = dom
Object.assign(globalThis, { window, document: window.document, localStorage: window.localStorage })
localStorage.setItem('nl-lang', 'zh-CN')
const { createCanvasView, blankCanvas } = await import('../../canvas-view.js')

async function board(t, data = blankCanvas()) {
  const mount = document.createElement('div')
  document.body.appendChild(mount)
  const query = sel => mount.querySelector(sel)
  let resize, listening
  globalThis.ResizeObserver = class {
    constructor(f) { resize = f }
    observe() { listening = true }
    disconnect() { listening = false }
  }
  const writes = [], inputs = []
  let writing
  window.__TAURI_INTERNALS__ = {
    async invoke(cmd, args) {
      if (cmd === 'read_md_file') return JSON.stringify(data)
      assert.equal(cmd, 'write_md_file')
      writes.push(args)
      await writing
    },
  }
  const canvas = createCanvasView({ mountEl: mount, touchAware: true, getVaultRoot: () => '/NoteLume',
    onDraftInput: changed => inputs.push(changed) })
  const size = (width, height) => {
    const rect = () => ({ left: 0, top: 0, width, height })
    query('.cv-surface').getBoundingClientRect = rect
    query('.cv-svg').getBoundingClientRect = rect
    resize()
  }
  function pointer(type, id, x, y, sel = '.cv-svg') {
    const event = new window.MouseEvent('pointer' + type, { clientX: x, clientY: y, bubbles: true, cancelable: true })
    Object.assign(event, { pointerId: id, pointerType: 'touch' })
    query(sel).dispatchEvent(event)
  }
  t.after(() => {
    canvas.destroy()
    mount.remove()
    assert.equal(listening, false)
    delete globalThis.ResizeObserver
  })
  size(710, 663)
  await canvas.open('board.canvas')
  return { canvas, query, size, pointer, writes, inputs, pending: promise => { writing = promise } }
}

test('canvas preserves its world center when resized, including a keyboard during editing', async t => {
  const { canvas, query, size, pointer, inputs } = await board(t)
  const transform = () => query('.cv-viewport').getAttribute('transform')
  size(0, 0)
  size(320, 438)
  assert.equal(transform(), 'translate(50 159) scale(1)')
  size(740, 238)
  assert.equal(transform(), 'translate(260 59) scale(1)')
  for (const id of [1, 2]) {
    pointer('down', id, 365, 108, '.cv-node-body')
    pointer('up', id, 365, 108)
  }
  const edit = query('.cv-edit')
  assert.equal(document.activeElement, edit)
  edit.value = '画布未失焦的输入'
  edit.dispatchEvent(new window.Event('input'))
  assert.deepEqual(inputs, [true])
  assert.equal(JSON.parse(canvas.serialize()).nodes[0].text, edit.value)
  size(320, 110)
  assert.ok(parseFloat(edit.style.top) >= 0 && parseFloat(edit.style.top) + parseFloat(edit.style.height) <= 110)
  assert.equal(document.activeElement, edit)
  canvas.commitEdit()
  assert.equal(query('.cv-node-body').textContent.trim(), edit.value)
  assert.equal(canvas.isDirty(), true)
})

test('pinching a card and interrupted gestures neither move nor dirty the board', async t => {
  const { canvas, query, pointer } = await board(t)
  const original = canvas.serialize()
  pointer('down', 1, 305, 330, '.cv-node-body')
  pointer('move', 1, 315, 330)
  pointer('down', 2, 395, 330)
  pointer('move', 2, 435, 330)
  pointer('move', 1, 275, 330)
  pointer('up', 2, 435, 330)
  pointer('up', 1, 275, 330)
  assert.equal(query('.cv-zoom').textContent, '200%')
  assert.equal(canvas.serialize(), original)
  assert.equal(canvas.busy(), false)
  pointer('down', 3, 345, 340, '.cv-node-body')
  pointer('move', 3, 407, 345)
  pointer('cancel', 3, 407, 345)
  pointer('move', 3, 509, 350)
  assert.equal(canvas.serialize(), original)
  assert.equal(canvas.isDirty(), false)
  assert.equal(canvas.busy(), false)
  assert.equal(query('.cv-edit-selected').disabled, false)
  query('.cv-edit-selected').click()
  assert.ok(query('.cv-edit'))
})

test('rename redirects the next save and a late write cannot mark a later edit clean', async t => {
  const { canvas, query, pending, writes } = await board(t)
  const gate = Promise.withResolvers()
  pending(gate.promise)
  query('.cv-node-body').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
  query('.cv-edit').value = '第一段'
  canvas.commitEdit()
  const older = canvas.save()
  canvas.retarget('board.canvas', 'new/更名.canvas')
  query('.cv-node-body').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
  query('.cv-edit').value = '第二段'
  canvas.commitEdit()
  gate.resolve()
  assert.equal(await older, false)
  assert.equal(canvas.isDirty(), true)
  assert.equal(await canvas.save(), true)
  assert.deepEqual(writes.map(w => w.path), ['board.canvas', 'new/更名.canvas'])
  assert.deepEqual(writes.map(w => JSON.parse(w.content).nodes[0].text), ['第一段', '第二段'])
})

test('render cache stays out of canvas files and document data cannot seed rendered HTML', async t => {
  const input = blankCanvas()
  input.metadata = { project: 'QA' }
  Object.assign(input.nodes[0], { text: '**正文**', _mdSrc: '**正文**', _md: '<b>非正文</b>' })
  const { canvas, query } = await board(t, input)
  assert.equal(query('.cv-node-body strong').textContent, '正文')
  const saved = JSON.parse(canvas.serialize())
  assert.deepEqual(saved.metadata, input.metadata)
  assert.ok(!('_md' in saved.nodes[0]) && !('_mdSrc' in saved.nodes[0]))
})
