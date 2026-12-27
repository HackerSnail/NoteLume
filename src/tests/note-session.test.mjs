// 用内存文件和暂停的 I/O 验证编辑会话。真实文件、跨进程锁和故障由 Rust 测试覆盖。
import assert from 'node:assert/strict'
import { createNoteSession, noteFormat, noteText, encodeNote } from '../note-session.js'

function setup(raw = 'first') {
  let version = 0, text = noteText(raw), current = true, tick = 0, next = 0
  const pending = new Map(), calls = [], disk = { raw, rev: 'v0' }, drafts = new Map()
  const timers = {
    setTimeout(fn, ms) { pending.set(++next, { fn, at: tick + ms }); return next },
    clearTimeout(id) { pending.delete(id) },
    async advance(ms) {
      const until = tick + ms
      while (true) {
        const hit = [...pending.entries()].sort((a,b) => a[1].at - b[1].at)[0]
        if (!hit || hit[1].at > until) break
        pending.delete(hit[0])
        tick = hit[1].at
        await hit[1].fn()
      }
      tick = until
    },
  }
  const io = {
    async writeNoteDraft(draft) { calls.push('put'); drafts.set(draft.id, draft); return tick },
    async finishNoteDraft(id, keep) { calls.push(keep ? 'keep' : 'remove'); if (!keep) drafts.delete(id) },
    async saveNoteIfCurrent(root, args) {
      calls.push('save')
      if (args.expected !== disk.rev) return { status: 'conflict', current: disk.rev }
      disk.raw = args.content
      disk.rev += '+'
      return { status: 'saved', revision: disk.rev }
    },
  }
  const editor = { getMarkdown: () => text, getVersion: () => version }
  const note = createNoteSession({
    root: '/vault', rel: 'a.md', snapshot: { content: raw, revision: disk.rev, rootId: 'R' },
    isCurrent: () => current, editor, io, timers, newId: () => String(++next),
  })
  return {
    note, timers, io, disk, calls, drafts,
    edit(s) { version++; text = s; note.edited() },
    leave() { current = false },
  }
}

const original = '\uFEFF# 笔记\r\n\r\n正文\r\n'
assert.equal(noteText(original), '# 笔记\n\n正文\n')
assert.equal(encodeNote('# 笔记\n\n正文', noteFormat(original)), original)
assert.equal(encodeNote('正文', noteFormat(original), true), '\uFEFF正文')
assert.equal(encodeNote('a\nb', noteFormat('x\ry')), 'a\rb')
assert(!noteFormat('a\r\nb\r\n').mixed)
assert(noteFormat('a\r\nb\n').mixed)
assert.equal(encodeNote('a\nb', noteFormat('x')), 'a\nb')
assert.equal(encodeNote('', noteFormat('x\n')), '')

{
  const { edit, note, timers, drafts, calls } = setup()
  for (let i = 0; i < 6; i++) { edit(String(i)); await timers.advance(850) }
  assert.deepEqual(calls, ['put'], '连续输入最长五秒也要落盘')
  assert.equal([...drafts.values()][0].content, '5')
  edit('last')
  await timers.advance(999)
  assert.equal(calls.length, 1)
  await timers.advance(1)
  assert.equal([...drafts.values()][0].content, 'last')
  assert.equal(note.draftedAt, 6100)
  await note.flush()
  assert.deepEqual(calls, ['put', 'put'], '相同版本不重复写草稿')
  await note.detach()
  assert.equal(calls.at(-1), 'keep')
}
{
  const { note, edit, io, disk, drafts, timers } = setup(original)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const write = io.saveNoteIfCurrent
  io.saveNoteIfCurrent = async (...args) => { started.resolve(); await release.promise; return write(...args) }
  edit('first change')
  const running = note.save(note.capture())
  await started.promise
  edit('second change')
  release.resolve()
  const result = await running
  assert.equal(result.clean, false)
  assert.equal(note.revision, 'v0+')
  assert.equal(disk.raw, '\uFEFFfirst change\r\n')
  await timers.advance(1000)
  assert.equal([...drafts.values()][0].baseRevision, 'v0+')
  assert.equal([...drafts.values()][0].content, '\uFEFFsecond change\r\n')
  assert.equal((await note.save(note.capture())).clean, true)
  assert.equal(disk.raw, '\uFEFFsecond change\r\n')
  assert.equal(drafts.size, 0)
}
{
  const { note, edit, disk, drafts } = setup()
  edit('mine')
  disk.raw = 'external'; disk.rev = 'v1'
  assert.equal((await note.save(note.capture())).status, 'conflict')
  assert.equal(note.revision, 'v0')
  assert.equal(disk.raw, 'external')
  assert.equal([...drafts.values()][0].content, 'mine')
  disk.rev = 'v2'
  assert.equal((await note.save(note.capture(), { expected: 'v1' })).status, 'conflict', '预览后再次变化需重新比较')
  assert.equal((await note.save(note.capture(), { expected: 'v2' })).clean, true)
  assert.equal(drafts.size, 0)
}
{
  const { note, edit, disk, drafts, calls } = setup('one\r\ntwo\n')
  edit('mine')
  assert.equal((await note.save(note.capture())).status, 'mixed')
  assert.deepEqual(calls, ['put'])
  assert.equal((await note.save(note.capture(), { allowMixed: true })).clean, true)
  assert.equal(disk.raw, 'mine\r\n')
  assert.equal(drafts.size, 0)
}
{
  const { note, edit, io, drafts, leave } = setup()
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  io.saveNoteIfCurrent = async () => { started.resolve(); await release.promise; return { status: 'saved', revision: 'next' } }
  edit('original tab')
  const running = note.save(note.capture())
  await started.promise
  leave()
  release.resolve()
  assert.equal((await running).status, 'stale')
  assert.equal(note.revision, 'v0')
  assert.equal(drafts.size, 1)
}
{
  const { note, edit, io, drafts, timers } = setup()
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const remove = io.finishNoteDraft
  io.finishNoteDraft = async (...args) => { started.resolve(); await release.promise; await remove(...args) }
  edit('first')
  const run = note.save(note.capture())
  await started.promise
  await note.flush()
  edit('keep')
  const next = timers.advance(1000)
  release.resolve()
  assert.equal((await run).clean, false)
  await next
  assert.deepEqual([...drafts.values()].map(d => d.content), ['keep'])
}
{
  const { note, edit, io, disk, timers, drafts } = setup()
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  const finish = io.finishNoteDraft
  io.finishNoteDraft = async (...args) => { started.resolve(); await release.promise; return finish(...args) }
  edit('pre-rollback')
  const running = note.save(note.capture(), { replacement: 'restored' })
  await started.promise
  edit('during cleanup')
  release.resolve()
  assert.equal((await running).status, 'conflict')
  assert.equal(note.issue, 'conflict')
  assert.equal(disk.raw, 'restored')
  await timers.advance(1000)
  assert.deepEqual([...drafts.values()].map(d => d.content), ['pre-rollback', 'during cleanup'])
}
{
  const { note, edit, io, drafts, disk } = setup()
  edit('my version')
  const put = io.writeNoteDraft
  io.writeNoteDraft = () => Promise.reject(Error('no space'))
  await assert.rejects(note.save(note.capture(), { replacement: 'rollback' }), /no space/)
  assert.equal(disk.raw, 'first', '没有可恢复副本时不允许回滚')
  io.writeNoteDraft = put
  assert.equal((await note.save(note.capture(), { replacement: 'rollback' })).status, 'saved')
  assert.equal([...drafts.values()][0].content, 'my version')
  assert.equal(disk.raw, 'rollback')
}
{
  const { note, edit, io, drafts } = setup()
  edit('keep')
  io.saveNoteIfCurrent = async () => { throw Error('read only') }
  await assert.rejects(note.save(note.capture()), /read only/)
  assert.equal(note.issue, 'failed')
  assert.equal(drafts.size, 1)
  io.saveNoteIfCurrent = async () => ({ status: 'uncertain' })
  assert.equal((await note.save(note.capture())).status, 'uncertain')
  assert.equal(note.revision, 'v0')
  assert.equal(drafts.size, 1)
}
console.log('笔记会话、格式、连续输入、冲突复核、延迟回调、草稿清理与失败恢复通过')
