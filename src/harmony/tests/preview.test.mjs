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

test('daily capture uses a fixed shared folder and prevents concurrent changes being overwritten', async () => {
  const day = (action, args = {}, cmd = 'private_daily') => call(cmd, { request: { action, path: 'day.md', ...args } })
  assert.equal(await day('openDaily', { seed: '全局' }), '全局')
  assert.equal(await day('openDaily', { seed: '库内' }, 'vault_files'), '库内')
  assert.equal(await day('saveDaily', { expected: '全局', content: '变更' }), true)
  assert.equal(await day('saveDaily', { expected: '全局', content: '冲突' }), false)
  assert.equal((await call('read_md_file', { rel: 'Daily/day.md' })).text, '变更')
  assert.equal((await call('read_md_file', { rel: 'day.md' })).text, '库内')
  await assert.rejects(day('openDaily', { path: '../test.md' }), err => err === 'escape')
  await assert.rejects(day('entries'), err => err === 'operation')
})

test('trash restores the original bytes and never replaces a new same-name item', async () => {
  cache.clear()
  await call('open_scratch', { seed: [['test.md', '最初的版本']] })
  const file = (action, data = {}) => call('vault_files', { request: { action, ...data } })
  await file('trash', { path: 'test.md' })
  const [original] = await file('listTrash')
  await assert.rejects(file('restoreTrash', { ...original, stamp: 'stale' }), err => err === 'conflict')
  await file('mkdir', { path: 'test.md' })
  await assert.rejects(file('restoreTrash', original), err => err === 'exists')
  await file('rename', { from: 'test.md', to: 'renamed' })
  await file('restoreTrash', original)
  assert.equal((await call('read_md_file', { rel: 'test.md' })).text, '最初的版本')
  assert.deepEqual(await file('listTrash'), [])
})

test('renamed restores cannot change directories, types or stale versions, including a second collision', async () => {
  cache.clear()
  const path = '资料/原件.md'
  await call('open_scratch', { seed: [[path, '最初的版本']] })
  const file = (action, data = {}) => call('vault_files', { request: { action, ...data } })
  await file('trash', { path })
  const [original] = await file('listTrash')
  const restore = (name, extra) => file('restoreTrash', { ...original, name, ...extra })
  for (const bad of ['../其他.md', '路径/其他.md', '.md', 'z\\z.md', 'b:c.md', '\x85.md', '画'.repeat(85) + '.md', 123]) {
    await assert.rejects(restore(bad), e => e === 'escape')
  }
  await assert.rejects(restore('其他.canvas'), e => e === 'unsupported')
  await assert.rejects(restore('其他.md', { stamp: 'outdated' }), e => e === 'conflict')
  for (const rel of [path, '资料/原件-2.md']) {
    await call('write_md_file', { input: { rel, text: '新的版本' } })
    await assert.rejects(restore(rel.split('/').at(-1)), e => e === 'exists')
  }
  assert.deepEqual(await file('listTrash'), [original])
  assert.equal(await restore('原件-3.MD'), '资料/原件-3.MD')
  assert.equal((await call('read_md_file', { rel: '资料/原件-3.MD' })).text, '最初的版本')
  assert.equal((await call('read_md_file', { rel: path })).text, '新的版本')
  await assert.rejects(restore('原件-4.md'), e => e === 'conflict')
})

test('a clipping folder and its images can be renamed and restored as a unit beside another copy', async () => {
  cache.clear()
  await call('open_scratch', { seed: [] })
  const file = (action, data = {}) => call('vault_files', { request: { action, ...data } })
  const add = data => call('commit_clip', { clip: { path: '剪藏/文章.md', content: '![](assets/a.png)', assets: [{ name: 'a.png', data }] } })
  const read = path => file('readImage', { path })
  await add('YWJj')
  await file('trash', { path: '剪藏', folder: true })
  const [original] = await file('listTrash')
  assert.deepEqual(await file('entries'), [])
  await add('ZA==')
  await assert.rejects(file('restoreTrash', original), e => e === 'exists')
  assert.equal(await file('restoreTrash', { ...original, name: '剪藏-2' }), '剪藏-2')
  await file('rename', { from: '剪藏-2', to: '旧剪藏' })
  const path = '旧剪藏/assets/a.png'
  const image = (await file('entries')).find(item => item.path === path)
  assert.equal(image.fileKind, 'image')
  assert.equal(await read('剪藏/assets/a.png'), 'data:image/png;base64,ZA==')
  assert.equal(await read(path), 'data:image/png;base64,YWJj')
  await assert.rejects(file('trash', { path, stamp: 'newer' }), e => e === 'conflict')
  await file('trash', { path, stamp: image.stamp })
  await assert.rejects(read(path), e => e === 'not_found')
  const [picture] = await file('listTrash')
  await assert.rejects(file('restoreTrash', { ...picture, name: 'b.jpg' }), e => e === 'unsupported')
  const dest = await file('restoreTrash', { ...picture, name: 'b.PNG' })
  assert.equal(dest, '旧剪藏/assets/b.PNG')
  assert.equal(await read(dest), 'data:image/png;base64,YWJj')
})
