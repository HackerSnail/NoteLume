// 普通保存、冲突复核和回滚共用会话验证。后台只暂停自动写入，交互由用户明确触发。
import { t } from './i18n.js'
import { confirmDialog, readNoteWithVersion } from './tauri-bridge.js'
import { reviewNote } from './note-dialogs.js'

const io = { readNoteWithVersion, confirmDialog, reviewNote }
const describe = (e) => e?.message || String(e)
const stale = () => ({ status: 'stale' })

export async function reviewAndSave({
  note, manual, removed, saveCopy, reload, api = io,
}) {
  if (!note.current()) return stale()
  if (!manual && (removed || note.issue)) return { status: 'paused' }
  const snap = note.capture()
  const expected = removed ? null : note.revision
  if (!note.issue) {
    try {
      const saved = await note.save(snap, { expected })
      if (saved.status === 'saved' || saved.status === 'stale' || !manual) return saved
    } catch (e) {
      if (!manual || !note.current(snap)) throw e
      note.saveError = describe(e)
    }
  }
  if (!note.current(snap)) return stale()

  // 预览只在前台显式操作时读取，比较对象固定到当前编辑代次。
  const backedUp = await note.flush(snap)
  let disk, readError
  try {
    disk = await api.readNoteWithVersion(snap.root, snap.rel)
    if (disk.rootId !== note.rootId) {
      disk = null
      readError = t('note.rootChanged')
    }
  } catch (e) { readError = describe(e) }
  if (!note.current(snap)) return stale()
  // 文件已在外部再次变化，即使之前只是换行提示也不能直接提交。
  if (disk && disk.revision !== expected && disk.content !== snap.content) note.issue = 'conflict'
  const issue = note.issue || 'failed'
  const choice = await api.reviewNote({
    rel: snap.rel, mine: snap.content, disk, issue, mixed: note.format.mixed,
    error: readError || (issue === 'failed' ? note.saveError : null),
    draftError: note.draftError ? describe(note.draftError) : null, draftedAt: note.draftedAt,
  })
  if (!note.current(snap)) return stale()
  if (choice === 'copy') return { status: (await saveCopy()) ? 'copied' : 'cancelled' }
  if (choice === 'cancel') return { status: 'cancelled' }

  if (choice === 'reload' && disk) {
    if (!backedUp) throw note.draftError || new Error(t('note.draftWarning'))
    // 绝不把用户没有看过的更新当成刚确认的磁盘版。旧草稿留在恢复列表。
    const latest = await api.readNoteWithVersion(snap.root, snap.rel)
    if (!note.current(snap)) return stale()
    if (latest.rootId !== note.rootId || latest.revision !== disk.revision) {
      note.issue = 'conflict'
      return { status: 'conflict' }
    }
    if (!(await note.finish(true))) throw note.draftError
    if (!note.current(snap)) return stale()
    await reload(latest, snap)
    return { status: 'reloaded' }
  }
  if (choice === 'overwrite' && disk) {
    if (!(await api.confirmDialog(t('note.confirmOverwrite', { name: snap.rel })))) return { status: 'cancelled' }
    if (!note.current(snap)) return stale()
    return note.save(snap, { expected: disk.revision, allowMixed: true, overwrite: true })
  }
  if (choice === 'normalize' || choice === 'retry') {
    const retry = disk && disk.content === snap.content ? disk.revision : expected
    return note.save(snap, { expected: retry, allowMixed: choice === 'normalize' })
  }
  return { status: 'cancelled' }
}
