import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost' })
const { document } = window
Object.assign(globalThis, { window, document, localStorage: window.localStorage, CustomEvent: window.CustomEvent })
window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
window.HTMLDialogElement.prototype.close = function () { this.open = false }
localStorage.setItem('nl-lang', 'zh-CN')
const picked = text => ({ name: 'SKILL.md', data: Buffer.from(text).toString('base64') })
const file = picked('\uFEFF---\r\nname: "格式评审"\r\ndescription: 私有备注\r\n---\r\n只列小标题。<img src="https://example.invalid/a">')
let generation = 0, picker
const calls = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    if (cmd === 'harmony_info') return 'pc'
    if (cmd === 'open_vault') return { name: 'QA', session: { vaultId: 'same', generation: ++generation }, files: [] }
    calls.push([cmd, args?.action])
    if (cmd === 'harmony_system' && args.action === 'pickSkill') return picker()
    throw new Error(cmd)
  },
}
const { initialize, switchVault, activeVault } = await import('../commands.js')
const { readSkill, pickSkill } = await import('../skills.js')
const tick = () => new Promise(resolve => setImmediate(resolve))
await initialize()
const q = s => document.querySelector(s)

test('a skill shows exactly the text to attach, as inert text, with no vault write or upload', async () => {
  picker = () => file
  activeVault().aiEndpoint = 'https://qa.invalid/v1'
  const pending = pickSkill()
  await tick()
  const preview = q('.oh-skill pre').textContent
  assert.ok(preview.includes('格式评审'))
  assert.ok(preview.includes('只列小标题。<img'))
  assert.ok(!preview.includes('私有备注'))
  assert.equal(q('img'), null)
  assert.ok(q('.oh-skill-notice').textContent.includes('qa.invalid'))
  q('dialog .primary').click()
  const result = await pending
  assert.equal(result.name, '格式评审')
  assert.equal(result.content, '只列小标题。<img src="https://example.invalid/a">')
  assert.equal(result.shortened, false)
  assert.deepEqual(calls, [['harmony_system', 'pickSkill']])
  assert.ok(!Object.values(localStorage).join('').includes('小标题'))
})

test('cancel, grant changes and endpoint changes cannot attach stale skills', async () => {
  picker = () => { throw 'cancelled' }
  assert.equal(await pickSkill(), null)
  picker = () => file
  const cancelled = pickSkill()
  await tick()
  q('dialog').dispatchEvent(new window.Event('cancel', { cancelable: true }))
  assert.equal(await cancelled, null)
  const changed = pickSkill()
  await tick()
  activeVault().aiEndpoint = 'https://other.invalid'
  q('dialog .primary').click()
  assert.equal(await changed, null)
  const regranted = pickSkill()
  await tick()
  await switchVault('select')
  q('dialog .primary').click()
  await assert.rejects(regranted, err => err.code === 'stale')
  let resolve
  picker = () => new Promise(done => { resolve = done })
  const delayed = pickSkill()
  await switchVault('select')
  resolve(file)
  await assert.rejects(delayed, err => err.code === 'stale')
  assert.equal(q('dialog'), null)
})

test('character limit preserves non-BMP characters, empty and oversized skills are rejected', async () => {
  const long = await readSkill(new File(['✍'.repeat(7999) + '📝末'], '评审.markdown'))
  assert.equal(long.name, '评审')
  assert.equal(long.shortened, true)
  assert.equal(Array.from(long.content).length, 8000)
  assert.ok(long.content.endsWith('📝'))
  for (const input of [picked('---\nname: 仅标题\n---\n'), picked(' '), picked('a'.repeat(524289)),
    new File(['invalid'], 'a.canvas'), new File([new Uint8Array([255])], 'test.md')]) {
    await assert.rejects(readSkill(input))
  }
})
