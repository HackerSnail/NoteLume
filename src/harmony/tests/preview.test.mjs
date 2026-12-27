import { test } from 'node:test'
import assert from 'node:assert/strict'

const cache = new Map()
globalThis.localStorage = {
  getItem: key => cache.get(key) ?? null,
  setItem: (key, value) => cache.set(key, value),
}
const { preview: call } = await import('../preview.js')
const path = '文章.md'
test('preview rejects stale saves and keeps previous revisions', async () => {
  const { session } = await call('open_scratch', { seed: [[path, '原稿']] })
  const { diskVersion } = await call('read_md_file', { rel: path })
  const save = (expected, content, mode = 'update') => call('save_note_if_current', {
    args: { path, mode, expected, content, rootId: session.vaultId },
  })
  const [one, two] = await Promise.all([save(diskVersion, '第一次'), save(diskVersion, '第二次')])
  assert.equal(one.status, 'saved')
  assert.deepEqual(two, { status: 'conflict', current: one.revision })
  assert.deepEqual(await save(diskVersion, '第一次'), one)
  assert.equal((await call('note_history', { action: 'list', path }))[0].content, '原稿')
  assert.equal((await save(one.revision, '合并版本', 'replace')).status, 'saved')
  const list = await call('note_history', { action: 'list', path })
  assert.equal(list.length, 2)
  assert.equal(list.filter(h => h.previous).length, 1)
  assert.equal((await call('read_md_file', { rel: path })).text, '合并版本')
})

test('only inactive drafts can be recovered, and forgetting requires the same token', async () => {
  const id = 'draft-id'
  const draft = { id, path, vaultRoot: '/NoteLume', content: '未保存的段落' }
  await call('write_note_draft', { draft, attempt: { id: 'attempt', rootId: 'scratch', expected: null } })
  assert.equal((await call('list_note_drafts')).items.length, 0)
  await call('finish_note_draft', { id, keep: true })
  const [item] = (await call('list_note_drafts')).items
  assert.equal((await call('read_note_draft', item)).content, draft.content)
  await assert.rejects(call('forget_note_draft', { id, token: 'wrong' }), e => e === 'draft_conflict')
  assert.equal((await call('list_note_drafts')).items.length, 1)
  await call('forget_note_draft', item)
  assert.equal((await call('list_note_drafts')).items.length, 0)
})
