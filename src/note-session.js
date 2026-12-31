// 一个打开的文档对应一次会话。即使路径和编辑版本号都相同，重开后的会话也不同。
import { writeNoteDraft, finishNoteDraft, saveNoteIfCurrent } from './tauri-bridge.js'

const storage = { writeNoteDraft, finishNoteDraft, saveNoteIfCurrent }
const IDLE_MS = 1000
const MAX_MS = 5000

export function noteText(raw) {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

export function noteFormat(raw) {
  const eol = raw.match(/\r\n?|\n/)?.[0] || '\n'
  const mixed = eol === '\r\n' ? /\r(?!\n)|(?<!\r)\n/.test(raw) : eol === '\n' ? raw.includes('\r') : raw.includes('\n')
  return { bom: raw.startsWith('\uFEFF'), eol, mixed, finalNewline: /[\n\r]$/.test(raw) }
}

export function encodeNote(text, format, source = false) {
  // 源码模式忠实保留用户对末行的编辑。所见即所得的序列化器会省略文件末换行。
  let body = text.replace(/\r\n?/g, '\n')
  if (!source && body && format.finalNewline && !body.endsWith('\n')) body += '\n'
  if (format.eol !== '\n') body = body.replace(/\n/g, format.eol)
  return (format.bom ? '\uFEFF' : '') + body
}

function freshId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function createNoteSession({
  root, rel, snapshot, editor, isCurrent, onState = () => {}, io = storage,
  timers = globalThis, newId = freshId,
}) {
  let timer = null, maxTimer = null
  let draftId = null, lastDraft = null, tail = Promise.resolve()
  let detached = false
  // 未编辑时直接取读入的原文，避免手动重建、另存或回滚保护稿被富文本序列化改变。
  let savedVersion = editor.getVersion(), savedText = snapshot.content
  const note = {
    root, rel, rootId: snapshot.rootId, revision: snapshot.revision,
    format: noteFormat(snapshot.content), issue: null, draftError: null, draftedAt: 0,
    capture, current, edited, flush, finish, save, retarget, detach,
  }

  function current(snap) {
    return !detached && isCurrent(note) && (!snap || (
      snap.note === note && snap.root === note.root && snap.rel === note.rel &&
      snap.version === editor.getVersion()
    ))
  }

  function capture() {
    const version = editor.getVersion()
    // Markdown 编辑器已保留末行，包括在源码里删掉换行后切回所见即所得的情况。
    // 其他编辑器沿用原来的编码规则。未编辑的快照不做任何格式转换。
    let content = savedText
    if (version !== savedVersion) {
      content = editor.getSaveMarkdown
        ? encodeNote(editor.getSaveMarkdown(), note.format, true)
        : encodeNote(editor.getMarkdown(), note.format, editor.isSourceMode?.())
    }
    return {
      note, root: note.root, rel: note.rel, version,
      content,
    }
  }

  function cancelTimers() {
    timers.clearTimeout(timer)
    timers.clearTimeout(maxTimer)
    timer = maxTimer = null
  }

  // 编辑回调只计时，不能每次按键都序列化全文。连续输入也有最大间隔。
  function edited() {
    if (!current()) return
    timers.clearTimeout(timer)
    timer = timers.setTimeout(() => flush(), IDLE_MS)
    if (maxTimer == null) maxTimer = timers.setTimeout(() => flush(), MAX_MS)
  }

  function enqueue(action) {
    tail = tail.then(action, action)
    return tail
  }

  function failed(error) {
    if (current()) {
      note.draftError = error
      onState(note)
    }
    return false
  }

  function flush(snap, attempt = null) {
    if (!current()) return Promise.resolve(false)
    cancelTimers()
    try {
      // 保存已读回，界面还在等待旧草稿清理时，失焦不能重新建一份相同记录。
      if (!snap && editor.getVersion() === savedVersion) return Promise.resolve(true)
      snap ??= capture()
      if (!current(snap)) return Promise.resolve(false)
      if (!draftId) draftId = newId()
      const draft = {
        id: draftId, vaultRoot: snap.root, path: snap.rel,
        baseRevision: note.revision, content: snap.content,
      }
      return enqueue(async () => {
        if (!attempt && lastDraft && lastDraft.id === draft.id && lastDraft.version === snap.version &&
            lastDraft.root === draft.vaultRoot && lastDraft.rel === draft.path &&
            lastDraft.revision === draft.baseRevision && !note.draftError) return true
        try {
          const time = await io.writeNoteDraft(draft, attempt)
          if (draftId === draft.id) {
            lastDraft = { id: draft.id, version: snap.version, root: snap.root, rel: snap.rel, revision: draft.baseRevision }
            note.draftedAt = time
            note.draftError = null
            if (current()) onState(note)
          }
          return true
        } catch (e) { return failed(e) }
      })
    } catch (e) { return Promise.resolve(failed(e)) }
  }

  // 先切换 ID 再排队清理。清理期间即使又开始输入，旧请求也不能删掉下一批草稿。
  function finish(keep = false) {
    cancelTimers()
    const id = draftId
    draftId = lastDraft = null
    note.draftedAt = 0
    note.draftError = null
    if (!id) return Promise.resolve(true)
    return enqueue(async () => {
      try { await io.finishNoteDraft(id, keep); return true }
      catch (e) { return failed(e) }
    })
  }

  // 调用方持有同一目标的前端保存队列。跨进程检查及读回确认由 Rust 在锁内完成。
  async function save(snap, { expected = note.revision, allowMixed = false, replacement, overwrite = false } = {}) {
    if (!current(snap)) return { status: 'stale' }
    const content = replacement ?? snap.content
    const mixed = replacement == null && note.format.mixed && content !== savedText && !allowMixed
    const attempt = mixed ? null : { id: newId(), rootId: note.rootId, expected, replacement }
    const backedUp = await flush(snap, attempt)
    if (!current() || note.root !== snap.root || note.rel !== snap.rel) return { status: 'stale' }
    if (replacement != null && (!backedUp || !current(snap))) {
      if (!backedUp) throw note.draftError
      return { status: 'stale' }
    }
    if (mixed) {
      note.issue = 'mixed'
      onState(note)
      return { status: 'mixed' }
    }
    let result
    try {
      result = await io.saveNoteIfCurrent(snap.root, {
        path: snap.rel, rootId: note.rootId, operationId: attempt.id, expected, content,
        mode: expected === null ? 'recreate' : (overwrite || replacement != null) ? 'replace' : 'update',
      })
    } catch (error) {
      if (current() && note.rel === snap.rel) {
        note.issue = 'failed'
        note.saveError = error?.message || String(error)
        onState(note)
      }
      throw error
    }
    if (!current() || note.root !== snap.root || note.rel !== snap.rel) return { status: 'stale' }
    if (result.status !== 'saved') {
      note.issue = result.status === 'conflict' ? 'conflict' : 'uncertain'
      onState(note)
      return { status: note.issue }
    }
    // 在途输入仍脏，但下次写入必须以上一笔刚确认的磁盘版本为基线。
    note.revision = result.revision
    note.format = noteFormat(content)
    note.issue = null
    if (replacement == null) {
      savedText = content
      savedVersion = snap.version
    }
    if (current(snap)) {
      await finish(replacement != null)
    } else {
      edited()
    }
    if (!current() || snap.root !== note.root || snap.rel !== note.rel) return { status: 'stale' }
    if (replacement != null && !current(snap)) {
      // 回滚或归档途中又有编辑，不能让随后自动保存覆盖刚回滚的内容。
      note.issue = 'conflict'
      onState(note)
      return { status: 'conflict' }
    }
    if (current()) onState(note)
    return { status: 'saved', content, revision: result.revision, version: snap.version, clean: current(snap) }
  }

  function retarget(newRoot, newRel, newSnapshot, writtenVersion) {
    note.root = newRoot
    note.rel = newRel
    if (newSnapshot) {
      savedText = newSnapshot.content
      savedVersion = writtenVersion ?? savedVersion
      note.rootId = newSnapshot.rootId
      note.revision = newSnapshot.revision
      note.format = noteFormat(newSnapshot.content)
      note.issue = null
    }
    if (draftId || timer != null) edited()
  }

  function detach() {
    detached = true
    return finish(true)
  }

  return note
}
