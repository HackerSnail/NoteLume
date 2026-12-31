import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('<!doctype html><div id="app"><div id="canvas-mount"><svg class="cv-svg"><g class="cv-viewport" transform="scale(2)"><g class="cv-node selected cv-connect-target"><rect class="cv-resize"/><circle class="cv-port"/><text>正文</text></g><path class="cv-temp-edge"/></g></svg></div></div>',
  { url: 'http://localhost/', pretendToBeVisual: true })
const { document } = window
Object.assign(globalThis, { window, document, localStorage: window.localStorage, CustomEvent: window.CustomEvent })
const app = document.getElementById('app')
app.inert = false
const q = selector => document.querySelector(selector)
const tick = () => new Promise(resolve => setImmediate(resolve))
let onSave, generation = 0
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    if (cmd === 'harmony_info') return 'pc'
    if (cmd === 'open_vault') return { name: '测试', session: { vaultId: 'abc', generation: ++generation }, files: [] }
    if (cmd === 'export_pdf') return onSave(args)
    throw new Error(cmd)
  },
}
const { initialize, switchVault } = await import('../commands.js')
const { printBoard, exportPdf } = await import('../pdf.js')
await initialize()
window.SVGElement.prototype.getBBox = function () {
  assert.ok(this.isConnected)
  assert.equal(this.hasAttribute('transform'), false)
  assert.equal(this.querySelector('.cv-resize,.selected,.cv-port,.cv-temp-edge,.cv-connect-target'), null)
  return { x: -21, y: 100, width: 450, height: 210 }
}
function cleaned() {
  assert.equal(q('#print-root,.oh-printing,[data-paged-print],style'), null)
  assert.equal(window.noteLumePdfReady, undefined)
  assert.equal(app.inert, false)
  assert.equal(q('#app .cv-viewport').getAttribute('transform'), 'scale(2)')
  assert.ok(q('#app .selected .cv-resize'))
}
const params = { path: '目录/离线画布.canvas', canvas: true, current: () => true }

test('print a detached board, ignore selection handles, then clean up even after output fails', async () => {
  const fail = new Error('paper')
  await assert.rejects(printBoard(q('.cv-svg'), async (root, landscape) => {
    assert.equal(landscape, true)
    assert.equal(root.querySelector('svg').getAttribute('viewBox'), '-37 84 482 242')
    assert.equal(root.textContent, '正文')
    throw fail
  }), fail)
  cleaned()
})

test('cancel, Escape, background, editing, and a second grant of the same vault prevent native export', async () => {
  let called = 0
  onSave = () => { called++; return false }
  for (const action of ['button', 'back', 'hide', 'edit', 'grant']) {
    let release, current = true
    document.fonts = { ready: new Promise(r => { release = r }) }
    const pending = exportPdf({ ...params, current: () => current })
    await tick()
    assert.ok(app.inert)
    await exportPdf(params)
    assert.equal(document.querySelectorAll('#print-root').length, 1)
    if (action === 'button') q('.oh-printing button').click()
    if (action === 'back') window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
    if (action === 'hide') window.dispatchEvent(new window.Event('pagehide'))
    if (action === 'edit') current = false
    if (action === 'grant') await switchVault('select')
    release()
    await pending
    cleaned()
  }
  assert.equal(called, 0)
})

test('returning from the Picker requires a fresh check of the document identity', async () => {
  document.fonts = { ready: Promise.resolve() }
  let current = true, observed
  onSave = async args => {
    observed = [args.name, args.landscape, window.noteLumePdfReady()]
    window.dispatchEvent(new window.Event('pagehide'))
    observed.push(window.noteLumePdfReady())
    current = false
    observed.push(window.noteLumePdfReady())
    return false
  }
  await exportPdf({ ...params, current: () => current })
  assert.deepEqual(observed, ['离线画布.pdf', true, true, true, false])
  cleaned()
})
