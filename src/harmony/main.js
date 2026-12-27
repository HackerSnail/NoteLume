// Synchronous platform markers before any desktop module reads the environment.
import './style.css'
import { initialize, explain, switchVault, activeVault } from './commands.js'
import { ask } from './dialog.js'
import { confirmTemporary } from './platform.js'
import { msg } from './messages.js'
import { t } from '../i18n.js'

window.__nlError = error => {
  console.error('[NoteLume]', error)
  if (!document.documentElement.hasAttribute('data-workspace-ready')) {
    const status = document.getElementById('harmony-start-error') || document.createElement('div')
    status.id = 'harmony-start-error'
    status.setAttribute('role', 'alert')
    status.textContent = explain(error)
    document.body.append(status)
  }
}
window.addEventListener('error', e => window.__nlError(e.error || e.message))
window.addEventListener('unhandledrejection', e => window.__nlError(e.reason))

async function boot() {
  try {
    await initialize()
  } catch (error) {
    // Resolve a failed resume before desktop boot can restore the old tree.
    // Opening local drafts here leaves the locked URI and recovery data intact.
    while (!activeVault()) {
      const action = await ask(explain(error), t('dlg.pickFolder'), [
        [msg('scratch'), 'scratch'], [t('cmd.app.openFolder'), 'select'], [msg('reload'), 'retry', true],
      ])
      try {
        if (action === 'retry') await initialize()
        else if (action) await switchVault(action, confirmTemporary)
      } catch (nextError) { error = nextError }
    }
  }
  await import('../main.js')
}
boot().catch(window.__nlError)
