// 确认保存与实际安装之间会有多次异步调用。返回的复核函数必须在阻止输入后同步执行。
import { closeDailyCapture, dailyCaptureRevision, hasUnsavedDailyCapture } from './daily-capture.js'
import { hasPendingSaves } from './save-guard.js'
import { confirmDialog } from './tauri-bridge.js'
import { t } from './i18n.js'

export async function reviewWorkspace({ panes, canvas, settings, blocked, save }) {
  const busy = () => blocked() || hasPendingSaves() || canvas.busy() ||
    [...panes.editors].some(([id, editor]) => panes.ctx.get(id)?.loading || editor.isComposing())
  if (busy()) return 'error.working'
  const documents = [...panes.editors].map(([id, editor]) => {
    const ctx = panes.ctx.get(id)
    return { id, editor, ctx, note: ctx?.note, version: editor.getVersion() }
  })
  const board = canvas.getVersion()
  const daily = dailyCaptureRevision()
  const unchanged = () => panes.editors.size === documents.length &&
    canvas.getVersion() === board && dailyCaptureRevision() === daily &&
    documents.every(({ id, editor, ctx, note, version }) =>
      panes.editors.get(id) === editor && panes.ctx.get(id) === ctx &&
      ctx?.note === note && editor.getVersion() === version)

  const dirty = documents.filter(doc => doc.ctx?.dirty)
  if (dirty.length || hasUnsavedDailyCapture()) {
    if (!(await confirmDialog(t('update.saveFirst'), t('update.installNow')))) return 'cancelled'
  }
  if (!unchanged() || !(await closeDailyCapture())) return 'unsaved'
  for (const { id, ctx } of dirty) {
    if (!unchanged() || !ctx.rel) return 'unsaved'
    // 没有「不保存」分支。临时文件和已经删除的原件需要用户选定新位置。
    if (ctx.dirty && !(await save(id, !!(ctx.scratch || ctx.removedFromVault)))) return 'unsaved'
    if (ctx.dirty) return 'unsaved'
  }
  if (!settings || !(await settings.flush())) return 'settings'
  return () => unchanged() && !busy() && !hasUnsavedDailyCapture() && !settings.hasPendingChanges() &&
    documents.every(({ ctx }) => !ctx?.dirty && !ctx?.note?.issue && !ctx?.note?.draftError)
}
