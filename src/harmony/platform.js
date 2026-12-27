import { root, activeVault, local, switchVault, native } from './commands.js'
import { seedNotes, msg } from './messages.js'
import { ask } from './dialog.js'
import { t } from '../i18n.js'
import { mount } from './ui.js'

export const platform = {
  supports(id) {
    return !id.startsWith('app.git.') || (native && ['app.git.refresh', 'app.git.commit', 'app.git.init'].includes(id))
  },
  async restore(store) {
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
        tabs: { p1: { items: first ? [{ root: root(), rel: first }] : [], active: first ? 0 : -1 } },
      }
    }
    if (Object.keys(patch).length) store.update(patch)
  },
  async selectVault(isClean) {
    if (this.selecting) return null
    this.selecting = true
    const app = document.getElementById('app')
    const inert = app.inert
    app.inert = true
    try {
      return await choose(isClean)
    } finally {
      app.inert = inert
      this.selecting = false
    }
  },
  ready: mount,
}

async function choose(isClean) {
    let action = 'select'
    if (!local()) {
      action = await ask(t('dlg.pickFolder'), t('cmd.app.openFolder'), [
        [t('common.cancel'), 'cancel'], [msg('scratch'), 'disconnect'], [t('cmd.app.openFolder'), 'select', true],
      ])
      if (!action || action === 'cancel') return null
    }
    if (!isClean()) return null
    const next = await switchVault(action, async () => await confirmTemporary() && isClean())
    if (next) {
      document.documentElement.removeAttribute('data-access-lost')
      document.querySelector('#oh-library span').textContent = local() ? msg('scratch') : activeVault().name
    }
    return next
}

export async function confirmTemporary() {
  return await ask(msg('temporaryHint'), t('dlg.pickFolder'), [
    [t('common.cancel'), 'cancel'], [msg('temporary'), 'open', true],
  ]) === 'open'
}
