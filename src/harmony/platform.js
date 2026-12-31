import { root, activeVault, local, switchVault, native, invoke, privateDaily, canvasRevision, captureAccess, readCanvasForEdit } from './commands.js'
import { seedNotes, msg } from './messages.js'
import { ask, confirm, grantEvents, message, save } from './dialog.js'
import { t } from '../i18n.js'
import { mount, populateEmpty, updateLibrary } from './ui.js'
import { aiPreferences } from './ai-preferences.js'
import { exportBundle, exportPage } from './export.js'
import { exportPdf } from './pdf.js'
import { fitsNote, preserveParagraphSpaces } from './markdown.js'
import { sourceMeta } from './notebook.js'
import { mountOutlineWindow } from './outline.js'
import { watchReading } from './reading.js'
import { reviewExternal, bindDocumentDrop, bindDocumentOpen } from './external.js'
import { createTreeView } from './tree-view.js'
import { createHarmonyClips } from './clips.js'
import { images } from './images.js'
import { presentTouchMenu } from './touch-menu.js'
export { writeClipboardText } from './commands.js'

export const platform = {
  treeView: createTreeView(),
  populateEmpty,
  images,
  presentTouchMenu,
  createClipSettings: createHarmonyClips,
  captureAccess,
  grantEvents,
  reviewGitSync: true,
  accessLost: () => !!activeVault()?.revoked,
  retryIndexLabel: () => msg('retry_index'),
  largeNotePrompt: () => msg('large_note_switch'),
  onLargeFallback: failed => { void message(msg(failed ? 'large_note_failed' : 'large_note_source')) },
  allowReplacement(text, format, copies) {
    if (fitsNote(text, format, copies)) return true
    void message(msg('replace_too_large'))
    return false
  },
  reviewExternal,
  bindDocumentDrop,
  bindDocumentOpen,
  preserveParagraphSpaces,
  sourceMeta,
  mountOutlineWindow,
  watchReading,
  exportPdf,
  canvas: {
    readForEdit: readCanvasForEdit,
    snapshot: path => ({ rootId: activeVault().session.vaultId, revision: canvasRevision(path), content: '' }),
    read: (vaultRoot, path) => invoke('peek_canvas', { vaultRoot, path }),
    async saveCopy(defaultPath, content) {
      const current = activeVault()
      const chosen = await save({ defaultPath, title: t('note.saveCopy') })
      if (!chosen || current !== activeVault()) return null
      const path = chosen.split('/').at(-1)
      const rel = /\.canvas$/i.test(path) ? path : path + '.canvas'
      const vaultRoot = current.root
      const revision = await invoke('create_canvas', { vaultRoot, path: rel, content })
      const disk = await invoke('peek_canvas', { vaultRoot, path: rel })
      if (current !== activeVault() || disk.content !== content || disk.revision !== revision) throw new Error(t('note.uncertain'))
      return { root: vaultRoot, rel, label: rel, revision }
    },
  },
  createCanvas: (vaultRoot, path, content) => invoke('create_canvas', { vaultRoot, path, content }),
  exportBundle,
  exportPage,
  confirmSavedExport: () => confirm(msg('archive_saved'), { title: t('menu.export') }),
  ai: aiPreferences,
  daily: {
    available: dir => dir === privateDaily || dir === root(),
    label: dir => dir === privateDaily ? msg('daily_private') : dir.split('/').at(-1),
    async pick(cur) {
      const here = root()
      const chosen = await ask(msg('daily_choose') + (cur ? '\n\n' + this.label(cur) : ''), t('daily.configTitle'), [
        [t('common.cancel'), 'cancel'], [msg('daily_here'), 'vault'], [msg('daily_private'), 'private', true],
      ])
      if (chosen === 'private') return privateDaily
      return chosen === 'vault' && root() === here ? here : null
    },
  },
  recentsKey: () => 'notelume.harmony.recent/' + activeVault().session.vaultId,
  qdFilesEnabled: () => !!activeVault()?.qdFiles && !activeVault()?.revoked,
  async toggleQdFiles() {
    const current = activeVault()
    const check = captureAccess(current)
    const enabled = !this.qdFilesEnabled()
    try {
      check()
      if (enabled && !await confirm(msg('qd_permission'), {
        title: msg('cmd.app.qdVaultFiles') + ' · ' + (local() ? msg('scratch') : current.name),
      })) return
      check()
      await invoke('qd_vault_files', { enabled })
      check()
      await message(msg(enabled ? 'qd_allowed' : 'qd_disabled'))
    } catch (e) { await message(e.message || String(e)) }
  },
  trash: (vaultRoot, path, node) => invoke('delete_file', {
    vaultRoot, path, folder: node?.type === 'folder', stamp: node?.fileKind === 'image' ? node.stamp : undefined,
  }),
  supportsWindow(role) {
    if (!native) return false
    const device = document.documentElement.dataset.device
    if (role === 'CloseWindow' || role === 'Quit') return true
    if (role === 'Minimize') return ['pc', '2in1', 'tablet'].includes(device)
    return document.documentElement.hasAttribute('data-free-window')
  },
  supports(id) {
    if (['app.qdInstallPackage', 'app.qdVaultFiles'].includes(id)) return native
    return !id.startsWith('app.git.') || (native && [
      'app.git.refresh', 'app.git.commit', 'app.git.init', 'app.git.fetch', 'app.git.pull',
      'app.git.pullMerge', 'app.git.push', 'app.git.remote',
    ].includes(id))
  },
  async restore(store) {
    aiPreferences.init(store)
    const state = store.get()
    const patch = {}
    if (!state.appearance?.theme) {
      patch.appearance = { ...state.appearance, theme: localStorage.getItem('nl-theme') || 'vampire' }
    }
    const current = activeVault()
    if (!current) return
    if (state.workspace?.lastVault !== root()) {
      const old = localStorage.getItem('notelume.harmony.last/' + current.session.vaultId)
      const first = [old, seedNotes()[0][0]].find(path => current.files.includes(path))
      patch.workspace = { lastVault: root(), lastFile: first || null, folderVault: true }
      patch.panes = {
        tree: { type: 'leaf', id: 'p1' }, focused: 'p1',
        tabs: { p1: { items: first ? [{ root: root(), rel: first, canvas: /\.canvas$/i.test(first) }] : [], active: first ? 0 : -1 } },
      }
    }
    if (Object.keys(patch).length) store.update(patch)
  },
  async selectVault(isClean, reconnect = false) {
    if (this.selecting) return null
    this.selecting = true
    const app = document.getElementById('app')
    const inert = app.inert
    app.inert = true
    try {
      return await choose(isClean, reconnect)
    } finally {
      app.inert = inert
      this.selecting = false
    }
  },
  ready(api) {
    images.install()
    this.drawers = mount(api, this.treeView)
  },
}

async function choose(isClean, reconnect) {
    let action = reconnect ? (local() ? 'scratch' : 'reconnect') : 'select'
    if (!reconnect && !local()) {
      action = await ask(t('dlg.pickFolder'), t('cmd.app.openFolder'), [
        [t('common.cancel'), 'cancel'], [msg('scratch'), 'disconnect'], [t('cmd.app.openFolder'), 'select', true],
      ])
      if (!action || action === 'cancel') return null
    }
    if (!isClean()) return null
    const previous = activeVault()
    const next = await switchVault(action, async () => await confirmTemporary() && isClean())
    if (next) {
      if (reconnect && previous.root !== next) throw new Error(msg('wrong_vault'))
      aiPreferences.bind()
      document.documentElement.removeAttribute('data-access-lost')
      updateLibrary()
    }
    return next
}

export async function confirmTemporary() {
  return await ask(msg('temporaryHint'), t('dlg.pickFolder'), [
    [t('common.cancel'), 'cancel'], [msg('temporary'), 'open', true],
  ]) === 'open'
}
