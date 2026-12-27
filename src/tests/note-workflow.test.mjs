import assert from 'node:assert/strict'
import { createNoteSession } from '../note-session.js'
import { reviewAndSave } from '../note-workflow.js'

function setup(raw = 'base') {
  const state = {
    disk: { rootId: 'root', revision: 'old', content: raw },
    version: 0, text: 'normalized', current: true, choice: 'cancel', confirmed: true,
    drafts: new Map(), writes: [], reviews: [], reloads: [], copies: 0, prompts: 0,
  }
  let number = 0
  const io = {
    async writeNoteDraft(d, attempt) { state.drafts.set(d.id, { ...d, attempt }); return 1000 },
    async finishNoteDraft(id, keep) { if (!keep) state.drafts.delete(id) },
    async saveNoteIfCurrent(root, args) {
      assert.equal(root, '/v')
      state.writes.push(args)
      if (args.mode !== 'recreate' && args.content === state.disk?.content)
        return { status: 'saved', revision: state.disk.revision }
      if (args.expected !== (state.disk?.revision ?? null)) return { status: 'conflict' }
      state.disk = { rootId: 'root', revision: 'next', content: args.content }
      return { status: 'saved', revision: 'next' }
    },
  }
  const note = createNoteSession({
    root: '/v', rel: 'a.md', snapshot: state.disk, isCurrent: () => state.current,
    editor: { getVersion: () => state.version, getMarkdown: () => state.text },
    io, newId: () => String(++number),
  })
  const api = {
    async readNoteWithVersion() { if (!state.disk) throw Error('missing'); return { ...state.disk } },
    async reviewNote(args) { state.reviews.push(args); state.onReview?.(); return state.choice },
    async confirmDialog() { state.prompts++; state.onConfirm?.(); return state.confirmed },
  }
  const run = (options) => reviewAndSave({
    note, api, manual: true, removed: false, ...options,
    async saveCopy() { state.copies++; return true },
    async reload(disk) { state.reloads.push(disk) },
  })
  const edit = (text) => { state.version++; state.text = text }
  const external = (content = 'external') => { state.disk = { ...state.disk, content, revision: content } }
  return { state, note, io, run, edit, external }
}

{
  const { state, note, run, edit, external } = setup()
  edit('mine')
  external()
  assert.equal((await run({ manual: false })).status, 'conflict')
  assert.equal((await run({ manual: false })).status, 'paused')
  assert.equal(state.reviews.length, 0, '后台不弹窗')
  assert.equal(state.writes.length, 1, '暂停后不反复写盘')
  assert.equal(state.writes[0].mode, 'update')
  assert.equal([...state.drafts.values()][0].attempt.id, state.writes[0].operationId)
  assert.equal((await run()).status, 'cancelled')
  assert.equal(note.issue, 'conflict')
  assert.equal(state.reviews[0].mine, 'mine')
  assert.equal(state.reviews[0].disk.content, 'external')
  state.choice = 'overwrite'
  state.confirmed = false
  assert.equal((await run()).status, 'cancelled')
  assert.equal(state.writes.length, 1)
  state.confirmed = true
  state.onConfirm = () => external('third')
  assert.equal((await run()).status, 'conflict')
  assert.equal(state.writes.at(-1).expected, 'external')
  assert.equal(state.writes.at(-1).mode, 'replace')
  assert.equal([...state.drafts.values()][0].attempt.id, state.writes.at(-1).operationId)
  assert.notEqual(state.writes[0].operationId, state.writes.at(-1).operationId)
  assert.equal(state.disk.content, 'third')
  assert.equal([...state.drafts.values()][0].content, 'mine')
  state.onConfirm = null
  assert.equal((await run()).status, 'saved')
  assert.equal(state.disk.content, 'mine')
  assert.equal(note.issue, null)
  assert.equal(state.drafts.size, 0)
}
{
  const { state, run, edit, external, io } = setup()
  edit('local')
  external()
  state.choice = 'reload'
  state.onReview = () => external('third')
  assert.equal((await run()).status, 'conflict')
  assert.equal(state.reloads.length, 0)
  state.onReview = null
  edit('new input')
  const put = io.writeNoteDraft
  io.writeNoteDraft = async () => { throw Error('no space') }
  await assert.rejects(run(), /no space/)
  assert.equal(state.reloads.length, 0)
  io.writeNoteDraft = put
  assert.equal((await run()).status, 'reloaded')
  assert.equal(state.reloads[0].content, 'third')
  assert.equal([...state.drafts.values()][0].content, 'new input')
}
{
  const { state, run, edit, external } = setup()
  edit('draft')
  external()
  state.choice = 'overwrite'
  state.onReview = () => edit('changed')
  assert.equal((await run()).status, 'stale')
  assert.equal(state.prompts, 0)
  state.onReview = null
  state.onConfirm = () => { state.current = false }
  assert.equal((await run()).status, 'stale')
  assert.equal(state.writes.length, 1)
  assert.equal(state.disk.content, 'external')
}
{
  const { state, run, edit } = setup()
  edit('draft')
  state.disk = null
  state.choice = 'copy'
  assert.equal((await run()).status, 'copied')
  assert.equal(state.copies, 1)
  assert.equal(state.reviews[0].error, 'missing')
  assert.equal(state.writes[0].mode, 'update', '外部删除不能自动重建')
  assert.equal(state.disk, null)
}
{
  const raw = '\uFEFF**untouched**\r\nline\n'
  const { state, run } = setup(raw)
  state.disk = null
  assert.equal((await run({ manual: false, removed: true })).status, 'paused')
  assert.equal((await run({ removed: true })).status, 'saved')
  assert.equal(state.writes[0].expected, null)
  assert.equal(state.writes[0].mode, 'recreate')
  assert.equal(state.disk.content, raw, '未编辑的已删除标签按原始字节恢复')
}
{
  const { state, run, edit } = setup('a\r\nb\n')
  edit('updated')
  state.choice = 'normalize'
  assert.equal((await run()).status, 'saved')
  assert.equal(state.reviews[0].issue, 'mixed')
  assert.equal(state.disk.content, 'updated\r\n')
}
{
  const { state, run, edit, io } = setup()
  edit('same bytes')
  const write = io.saveNoteIfCurrent
  io.saveNoteIfCurrent = async (...args) => {
    await write(...args)
    return { status: 'uncertain' }
  }
  assert.equal((await run({ manual: false })).status, 'uncertain')
  assert.equal(state.drafts.size, 1)
  io.saveNoteIfCurrent = write
  state.choice = 'retry'
  assert.equal((await run()).status, 'saved')
  assert.equal(state.drafts.size, 0)
  assert.equal(state.reviews[0].issue, 'uncertain')
}
console.log('笔记保存流程、预览后再改、撤销、重建、重试和回载保护通过')
