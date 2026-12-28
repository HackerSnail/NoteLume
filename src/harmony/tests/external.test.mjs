import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('<main></main>', { url: 'http://localhost' })
Object.assign(globalThis, { window, document: window.document, localStorage: window.localStorage, CustomEvent: window.CustomEvent })
window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
window.HTMLDialogElement.prototype.close = function () { this.open = false }
localStorage.setItem('nl-lang', 'zh-CN')
const asFile = (name, body) => ({ name, data: Buffer.from(body).toString('base64') })
const writes = []
let generation = 0
const entries = [
  { type: 'folder', path: '文档' },
  { type: 'file', path: '文档/测试.md', fileKind: 'md' },
  { type: 'file', path: '文档/测试-2.md', fileKind: 'md' },
]
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    if (cmd === 'harmony_info') return 'pc'
    if (cmd === 'open_vault') return { name: 'QA', session: { vaultId: 'same', generation: ++generation }, files: [] }
    if (cmd === 'vault_files') {
      const req = args.request
      if (req.action === 'entries') return entries
      if (req.action === 'mkdir') return
      if (req.action === 'writeCanvas') { writes.push(req); return 'revision' }
    }
    if (cmd === 'write_md_file') {
      writes.push(args.input)
      if (entries.some(e => e.path === args.input.rel)) throw 'exists'
      return { diskVersion: 'revision' }
    }
    throw Error(cmd)
  },
}
const { initialize, switchVault, activeVault } = await import('../commands.js')
const { readExternal, reviewExternal, bindDocumentDrop } = await import('../external.js')
const { msg } = await import('../messages.js')
const pause = () => new Promise(resolve => setImmediate(resolve))
const q = s => document.querySelector(s)
await initialize()

test('read-only external review loads no remote content and cancellation leaves the vault alone', async () => {
  const pending = reviewExternal(asFile('摘录.md',
    '---\ntitle: 元数据\n---\n# 新文件\n\n![](https://remote.invalid/1)\n\n<script>alert(1)</script>\n\n<img src="http://x.test/">'))
  await pause()
  assert.equal(q('dialog .oh-external-body h1').textContent, '新文件')
  assert.ok(!q('.oh-external-body :is(img,script,iframe,a,object,svg)'))
  assert.ok(!q('.oh-external-body').textContent.includes('元数据'))
  assert.equal(writes.length, 0)
  q('dialog').dispatchEvent(new window.Event('cancel', { cancelable: true }))
  assert.equal(await pending, null)
  assert.equal(writes.length, 0)
  assert.equal(q('dialog'), null)
})

test('a drop into a nested folder suggests a free name and preserves BOM, CRLF and old file contents', async () => {
  const text = '\uFEFF# 测试\r\n\r\n末尾空格 \r\n'
  const pending = reviewExternal(new File([text], '测试.md'), '文档')
  await pause()
  assert.equal(q('.oh-external-target').textContent, 'QA / 文档/测试-3.md')
  q('.oh-external .primary').click()
  assert.equal(await pending, '文档/测试-3.md')
  assert.deepEqual(writes.at(-1), { rel: '文档/测试-3.md', text, expectedDiskVersion: null, editVersion: 0 })
})

test('stale Picker session and competing creators cannot replace a file during review', async () => {
  const old = activeVault()
  const start = writes.length
  const pending = reviewExternal(asFile('切换.md', '私密正文'))
  await pause()
  const oldButton = q('.oh-external .primary')
  await switchVault('select')
  assert.equal(old.root, activeVault().root)
  assert.equal(q('.oh-external'), null)
  oldButton.click()
  assert.equal(await pending, null)
  assert.equal(writes.length, start)
  // If the copy was accepted in the same task as revocation, the captured
  // session is still checked immediately before the first write.
  const late = reviewExternal(asFile('切换后.md', '禁止跨库'))
  await pause()
  const stale = activeVault()
  q('.oh-external .primary').click()
  stale.revoked = true
  await assert.rejects(late, e => e.message === msg('permission_lost'))
  assert.equal(writes.length, start)
  await switchVault('select')
  const race = reviewExternal(asFile('同时.md', '待导入'))
  await pause()
  entries.push({ type: 'file', fileKind: 'md', path: '同时.md' })
  q('.oh-external .primary').click()
  await assert.rejects(race, e => e.code === 'exists')
  assert.equal(writes.at(-1).expectedDiskVersion, null)
})

test('canvas preview treats cards as text, and invalid, non-UTF-8 or oversized files stop before import', async () => {
  const raw = '{"nodes":[{"id":"n","type":"text","text":"<img src=x>"}],"edges":[]}'
  const pending = reviewExternal(asFile('画布.canvas', raw))
  await pause()
  assert.equal(q('.oh-external-card').textContent, '<img src=x>')
  assert.equal(q('.oh-external img'), null)
  q('.oh-external .primary').click()
  assert.equal(await pending, '画布.canvas')
  assert.deepEqual(writes.at(-1), { action: 'writeCanvas', content: raw, path: '画布.canvas', expected: null })
  for (const item of [asFile('bad.canvas', '[]'), asFile('bad.md', Buffer.from([0x80])),
    asFile('../bad.md', ''), asFile('.hidden.md', ''), asFile('bad.md', 'A\0B'), asFile('bad\u202e.md', ''),
    { name: 'too-big.md', size: 8 * 1024 * 1024 + 1 }]) {
    await assert.rejects(readExternal(item))
  }
})

test('only dropped file bytes reach document review, and image drops still reach the editor', async () => {
  const root = q('main')
  const target = root.appendChild(document.createElement('div'))
  let reviews = 0, others = 0, check, failed
  bindDocumentDrop(root, async (items, el, guard) => {
    assert.equal(el, target)
    assert.equal(items[0].name, 'drop.md')
    reviews++
    check = guard
  }, e => { failed = e })
  target.addEventListener('drop', () => others++)
  const drop = files => {
    const event = new window.Event('drop', { bubbles: true, cancelable: true })
    event.dataTransfer = { files, types: ['Files'] }
    target.dispatchEvent(event)
    assert.equal(event.defaultPrevented, true)
  }
  drop([new File(['123'], 'drop.md')])
  drop([new File([], 'pic.png')])
  assert.equal(reviews, 1)
  assert.equal(others, 1)
  assert.equal(failed, undefined)
  check()
  await switchVault('select')
  assert.throws(check)
  drop(Array.from({ length: 9 }, () => new File([], 'drop.md')))
  assert.equal(failed?.message, msg('too_large'))
  assert.equal(reviews, 1)
})

test('a clipped preview makes the limit explicit and saves every character', async () => {
  const text = '中'.repeat(140000) + 'END'
  for (const [name, raw] of [
    ['长文.md', text],
    ['大画布.canvas', JSON.stringify({ nodes: [{ text }], edges: [] })],
  ]) {
    const pending = reviewExternal(asFile(name, raw))
    await pause()
    assert.equal(q('.oh-preview-hint').textContent, msg('partial_preview'))
    assert.ok(!q('.oh-external-body').textContent.includes('END'))
    q('.oh-external .primary').click()
    assert.equal(await pending, name)
    assert.equal(writes.at(-1).text || writes.at(-1).content, raw)
  }
})

test('internal moves keep the move effect and repeated drops cannot start a second batch', async () => {
  const root = document.body.appendChild(document.createElement('aside'))
  let unlock, batches = 0, cleanups = 0
  bindDocumentDrop(root, async () => {
    batches++
    await new Promise(resolve => { unlock = resolve })
  }, assert.fail, () => { cleanups++ })
  const fire = (type, internal = false) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true })
    event.dataTransfer = { types: internal ? ['application/notelume-tree', 'Files'] : ['Files'],
      files: [new File([], 'note.md')], dropEffect: 'move' }
    root.dispatchEvent(event)
    return event
  }
  assert.equal(fire('dragover', true).dataTransfer.dropEffect, 'move')
  assert.equal(fire('drop', true).defaultPrevented, false)
  assert.equal(fire('dragover').dataTransfer.dropEffect, 'copy')
  assert.equal(root.classList.contains('nl-drop-on'), true)
  fire('drop')
  fire('drop')
  assert.equal(batches, 1)
  assert.equal(cleanups, 3)
  assert.equal(root.classList.contains('nl-drop-on'), false)
  unlock()
  await pause()
  fire('drop')
  assert.equal(batches, 2)
  unlock()
})
