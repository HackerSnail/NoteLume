// HarmonyOS distribution is managed by AppGallery. No desktop feed, updater
// binaries or other platform's signing keys are accepted by this build.
import { t } from '../i18n.js'
import { waitForDesktopWork } from '../tauri-bridge.js'
import { native, system, explain } from './commands.js'
import { message, confirm } from './dialog.js'

let prepare, checking = false, reviewing = false
export const setUpdateGuard = callback => { prepare = callback }
export const isPreparingUpdate = () => reviewing
export async function checkForUpdates({ manual = false } = {}) {
  if (!manual || checking) return
  checking = true
  let blocker
  try {
    if (!native) throw 'unsupported'
    if (!await system('checkUpdate')) return await message(t('update.upToDate'))
    if (!await confirm('发现新版本，是否打开应用市场更新？')) return
    reviewing = true
    const check = await prepare?.()
    if (check === 'cancelled') return
    if (typeof check !== 'function') return await message(t('update.' + (check || 'error.working')))
    if (!await waitForDesktopWork()) return await message(t('update.error.working'))
    blocker = document.createElement('dialog')
    blocker.className = 'oh-question'
    blocker.textContent = t('update.reviewing')
    blocker.addEventListener('cancel', e => e.preventDefault())
    document.body.append(blocker)
    blocker.showModal()
    if (!check()) throw 'unsaved'
    await system('showUpdate')
  } catch (e) {
    blocker?.remove()
    await message(e === 'unsupported' ? '当前设备没有应用市场更新服务，请通过原安装渠道获取新版本。'
      : e === 'unsaved' ? t('update.unsaved') : explain(e))
  } finally {
    blocker?.remove()
    checking = reviewing = false
  }
}
