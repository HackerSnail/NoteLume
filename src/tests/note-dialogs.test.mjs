import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><body><button id="origin">Editor</button></body>', { url: 'https://test.invalid/' })
for (const k of ['window', 'document', 'localStorage', 'navigator', 'KeyboardEvent']) {
  Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true })
}
localStorage.setItem('nl-lang', 'zh-CN')
const unsafe = '<img src="https://invalid/" onerror="throw 1"><script>throw 2</script>'
const draft = { id: 'one', token: 'token', vaultRoot: '/vault', path: 'sub/a.md', updatedAt: 1234 }
let records = [draft], confirm = 'Cancel', picked = null, failure = null, confirmGate
const created = [], forgotten = [], reads = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    switch (cmd) {
      case 'plugin:dialog|message':
        if (confirmGate) await confirmGate.promise
        return confirm
      case 'plugin:dialog|save': return picked
      case 'create_md_file':
        if (failure) throw Error(failure)
        created.push(args)
        return args.args.path
      case 'read_note_with_version':
        if (args.vaultRoot === '/vault') throw Error('offline')
        return { content: created.at(-1).args.content, revision: 'r1', rootId: 'v' }
      case 'list_note_drafts': return { items: records, unreadable: 2 }
      case 'read_note_draft':
        reads.push(args)
        return { ...draft, content: unsafe }
      case 'forget_note_draft':
        forgotten.push(args)
        records = []
        return
      case 'list_backups': return [
        { name: 'a-10-22-31.md', day: '2026-01-01', path: 'legacy', legacy: true },
        { name: '10-22-32-op.md', day: '2026-01-01', path: 'new', legacy: false },
      ]
      case 'read_backup': return args.backupRel === 'legacy' ? unsafe : 'prior'
      default: throw Error('unexpected IPC ' + cmd)
    }
  },
}
const { reviewNote, recoverNotes, saveNoteCopy, splitAbs, changedRange, recoveredStatus } = await import('../note-dialogs.js')
const { createSnapshotPanel } = await import('../snapshot-panel.js')
const { t } = await import('../i18n.js')
const one = (s) => document.querySelector(s)
const all = (s) => [...document.querySelectorAll(s)]
const button = (key) => all('dialog button').find(b => b.textContent === t(key))
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const input = { rel: '<b>a.md</b>', mine: 'Line\n' + unsafe, disk: { content: 'Line\nother' }, issue: 'conflict' }
const pending = { operation: { rootId: 'vault', expected: 'old', targetRevision: 'target' } }
assert.equal(recoveredStatus(pending, { rootId: 'vault', revision: 'target' }), 'note.targetPresent')
assert.equal(recoveredStatus(pending, { rootId: 'vault', revision: 'old' }), 'note.targetPending')
assert.equal(recoveredStatus(pending, { rootId: 'vault', revision: 'next' }), 'note.targetChanged')
assert.equal(recoveredStatus(pending, { rootId: 'other', revision: 'target' }), null)
assert.equal(recoveredStatus(pending, null), null)
assert.equal(recoveredStatus({}, {}), null)
assert.deepEqual(splitAbs('C:\\a.md'), { dir: 'C:\\', name: 'a.md' })
assert.deepEqual(splitAbs('/a.md'), { dir: '/', name: 'a.md' })
assert.deepEqual(splitAbs('/sub/a.md'), { dir: '/sub', name: 'a.md' })
assert.deepEqual(changedRange('one\nhi', 'one\nxhi'), { start: 4, end: 2, lines: 2 })
one('#origin').focus()
{
  const dialog = reviewNote(input)
  assert.equal(one('dialog').getAttribute('aria-label'), t('note.review'))
  assert.equal(document.activeElement, button('note.keep'))
  assert.equal(one('.nl-note-text').textContent, input.mine)
  assert.equal(one('dialog img,dialog script,dialog b'), null)
  assert.equal(one('.nl-note-jump').textContent, t('note.locate', { line: 2 }))
  one('.nl-note-jump').click()
  const e = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
  assert.equal(one('dialog').dispatchEvent(e), false)
  one('dialog').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(await dialog, 'cancel')
  assert.equal(document.activeElement, one('#origin'))
}
for (const [key, result] of [['note.reload','reload'], ['note.overwrite','overwrite'], ['note.saveCopy','copy']]) {
  const dialog = reviewNote(input)
  button(key).click()
  assert.equal(await dialog, result)
}
{
  const dialog = reviewNote({ ...input, issue: 'mixed', mine: 'a\r\nb\r\n', disk: { content: 'a\r\nb\n' } })
  assert.equal(one('.nl-note-diff').textContent, t('note.formatOnly'))
  assert.equal(button('note.overwrite'), undefined)
  button('note.normalize').click()
  assert.equal(await dialog, 'normalize')
}
{
  const dialog = reviewNote({ ...input, disk: null, error: 'missing', draftError: 'write error' })
  assert.equal(button('note.overwrite'), undefined)
  assert.equal(button('note.reload'), undefined)
  assert.match(one('.nl-note-error').textContent, /write error/)
  assert.equal(all('.nl-note-text')[1].textContent, 'missing')
  button('note.keep').click()
  await dialog
}
{
  assert.equal(await saveNoteCopy('a.md', 'copy'), null)
  picked = '/copy/a.md'
  failure = 'target exists'
  await assert.rejects(saveNoteCopy('a.md', 'copy'), /target exists/)
  failure = null
  const dialog = recoverNotes()
  await tick()
  assert.match(one('dialog [role=status]').textContent, /2/)
  one('.nl-note-row').click()
  await tick()
  assert.deepEqual(reads[0], { id: 'one', token: 'token' })
  assert.equal(one('.nl-note-text').textContent, unsafe)
  assert.equal(one('dialog img,dialog script'), null)
  assert.equal(all('.nl-note-text')[1].textContent, 'offline')
  button('note.saveCopy').click()
  await tick()
  assert.deepEqual(created[0], { vaultRoot: '/copy', args: { path: 'a.md', content: unsafe } })
  assert.equal(forgotten.length, 0)
  button('note.forget').click()
  await tick()
  assert.equal(forgotten.length, 0)
  confirm = 'Ok'
  button('note.forget').click()
  await tick()
  assert.deepEqual(forgotten, [{ id: 'one', token: 'token' }])
  assert.equal(one('.nl-note-empty').textContent, t('note.noDrafts'))
  button('common.close').click()
  await dialog
}
{
  const el = () => document.createElement('div')
  const listEl = el(), modalEl = el(), previewEl = el(), rollbackBtn = document.createElement('button')
  let note = { current: () => true, capture: () => ({}) }
  const restored = []
  const panel = createSnapshotPanel({
    listEl, modalEl, previewEl, rollbackBtn, closeBtn: el(), labelEl: el(), metaEl: el(),
    getNote: () => note, getVaultRoot: () => '/vault', getCurrentFile: () => 'sub/a.md',
    renderMarkdown: (md) => md, escapeHtml: s => s, setStatus() {},
    async rollback(...args) { restored.push(args.at(-1)) },
  })
  await panel.refresh()
  listEl.children[0].click()
  await tick()
  assert.equal(previewEl.querySelector('img,script'), null)
  assert.equal(previewEl.textContent, unsafe)
  assert.equal(rollbackBtn.textContent, t('note.saveCopy'))
  rollbackBtn.click()
  await tick()
  assert.equal(created.length, 2)
  assert.equal(restored.length, 0, '旧快照不能回滚到同名文件')
  listEl.children[1].click()
  await tick()
  confirmGate = Promise.withResolvers()
  rollbackBtn.click()
  note = { ...note }
  confirmGate.resolve()
  await tick()
  assert.equal(restored.length, 0, '同路径重开后，旧回调不能回滚到新会话')
  await panel.refresh()
  listEl.children[1].click()
  await tick()
  rollbackBtn.click()
  await tick()
  assert.deepEqual(restored, ['prior'])
}
dom.window.close()
console.log('笔记冲突比较、纯文本预览、离线恢复、删除复核和历史快照隔离通过')
