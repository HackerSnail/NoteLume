import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('<!doctype html><html data-tauri-platform="harmony"><body><main id="app"><button id="open">Word</button></main></body></html>',
  { url: 'http://localhost/', pretendToBeVisual: true })
const { document } = window
Object.assign(globalThis, { window, document, localStorage: window.localStorage, DOMParser: window.DOMParser })
const { openDocxReview } = await import('../../docx-review.js')
const q = s => document.querySelector(s)
q('#app').inert = false
const raw = '---\nsource: 秘密来源\n---\n# 手记\n\n<table><tr><td colspan="2">合并</td></tr></table>\n\n' +
  '<script>alert(1)</script>\n\n<a id="editor" class="tree-file" href="https://example.invalid">外链</a>' +
  '<img src="https://example.invalid/remote.jpg" onerror="alert(1)">\n\n![配图](图/abcdef123456.png)'
const entry = { preview: { md: raw, title: '手记', warnings: [{ code: 'W', message: '复核' }],
  images: [{ sha256: 'abcdef1234567890', ext: 'png', dataB64: 'YWJj' }] } }

test('a rendering exception falls back to exact inert text instead of skipping the import', async () => {
  const create = document.createElement.bind(document)
  document.createElement = function (tag, options) {
    if (tag === 'template') throw new Error('review-test')
    return create(tag, options)
  }
  let result
  try { result = openDocxReview(entry) } finally { document.createElement = create }
  assert.match(q('.nl-docx-render [role=alert]').textContent, /review-test/)
  assert.equal(q('.nl-docx-render pre').textContent, raw)
  assert.equal(q('.nl-docx-render img'), null)
  q('.nl-docx-btn.primary').click()
  assert.equal((await result).md, raw)
})

test('narrow preview stays inert, keeps merged cells and local images, accepting preserves full source', async () => {
  q('#open').focus()
  const result = openDocxReview(entry, { total: 2, index: 1 })
  assert.equal(q('#app').inert, true)
  assert.equal(q('.nl-docx-render h1').textContent, '手记')
  assert.equal(q('.nl-docx-render td').colSpan, 2)
  assert.ok(!q('.nl-docx-render').textContent.includes('秘密来源'))
  assert.equal(q('.nl-docx-render :is(script,iframe,svg,[onerror],[href],#editor,.tree-file)'), null)
  assert.deepEqual([...document.querySelectorAll('.nl-docx-render img[src]')].map(el => el.getAttribute('src')), ['data:image/png;base64,YWJj'])
  assert.equal(q('.nl-docx-body').dataset.pane, 'preview')
  q('.nl-docx-switch button:last-child').click()
  assert.equal(q('.nl-docx-body').dataset.pane, 'source')
  assert.equal(q('.nl-docx-switch button:last-child').getAttribute('aria-pressed'), 'true')
  q('.nl-docx-name').value = '  手记副本  '
  q('.nl-docx-btn.primary').click()
  assert.deepEqual(await result, { action: 'accept', md: raw, newTitle: '手记副本' })
  assert.equal(q('#app').inert, false)
  assert.equal(q('.nl-docx-overlay'), null)
})

test('Escape respects IME composition and a lost grant dismisses the active review', async () => {
  for (const escape of [true, false]) {
    const result = openDocxReview(entry)
    const key = isComposing => new window.KeyboardEvent('keydown', { key: 'Escape', isComposing, bubbles:true })
    q('.nl-docx-name').dispatchEvent(key(true))
    assert.ok(q('.nl-docx-overlay'))
    if (escape) q('.nl-docx-name').dispatchEvent(key(false))
    else window.dispatchEvent(new window.Event('nl:access-lost'))
    assert.deepEqual(await result, { action: 'skip' })
    assert.equal(q('#app').inert, false)
    assert.equal(q('.nl-docx-overlay'), null)
  }
})
