// update-manager.js —— 桌面端自动更新检查、下载与安装提示
//
// 仅在 Tauri 桌面端启用；纯网页预览直接跳过。更新元信息由 tauri-plugin-updater
// 按 tauri.conf.json 的插件端点拉取，签名公钥在打包发布前替换。
import { check } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { t } from './i18n.js'
import { messageDialog } from './tauri-bridge.js'

let checking = false
let installing = false

function notesText(update) {
  const notes = String(update.body || update.notes || '').trim()
  return notes || t('about.desc')
}

function buildUpdateDialog(update) {
  const overlay = document.createElement('div')
  overlay.className = 'nl-prompt-overlay'

  const box = document.createElement('div')
  box.className = 'nl-prompt nl-about'

  const h = document.createElement('div')
  h.className = 'nl-prompt-title'
  h.textContent = t('update.readyTitle', { version: update.version })

  const desc = document.createElement('div')
  desc.className = 'nl-prompt-msg nl-about-desc'
  desc.textContent = t('update.readyBody', { notes: notesText(update) })

  const progress = document.createElement('div')
  progress.className = 'nl-about-version'
  progress.hidden = true

  const row = document.createElement('div')
  row.className = 'nl-prompt-row nl-about-row'

  const later = document.createElement('button')
  later.className = 'nl-prompt-btn'
  later.textContent = t('update.later')

  const install = document.createElement('button')
  install.className = 'nl-prompt-btn primary'
  install.textContent = t('update.installNow')

  row.append(later, install)
  box.append(h, desc, progress, row)
  overlay.appendChild(box)
  document.body.appendChild(overlay)

  const close = () => {
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
    document.removeEventListener('keydown', onKey, true)
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close()
  })
  document.addEventListener('keydown', onKey, true)

  later.addEventListener('click', close)

  install.addEventListener('click', async () => {
    if (installing) return
    installing = true
    install.disabled = true
    later.disabled = true
    progress.hidden = false

    let downloaded = 0
    let contentLength = 0

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          contentLength = event.data.contentLength || 0
          progress.textContent = t('update.downloading', { progress: '0' })
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength || 0
          const progressValue = contentLength > 0 ? Math.round((downloaded / contentLength) * 100) : 0
          progress.textContent = t('update.downloading', { progress: String(progressValue) })
        } else if (event.event === 'Finished') {
          progress.textContent = t('update.installing')
        }
      })
      await relaunch()
    } catch (err) {
      installing = false
      install.disabled = false
      later.disabled = false
      progress.hidden = true
      await messageDialog(t('update.failed', { err: String((err && err.message) || err || '') }), 'error')
    }
  })

  setTimeout(() => install.focus(), 0)
}

/** 检查更新；发现新版本时弹安装确认框。manual=true 时把“已是最新”也提示给用户。 */
export async function checkForUpdates({ manual = false } = {}) {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return
  if (checking) return
  checking = true
  try {
    const update = await check()
    if (!update) {
      if (manual) await messageDialog(t('update.upToDate'), 'info')
      return
    }
    buildUpdateDialog(update)
  } catch (err) {
    if (manual) {
      await messageDialog(t('update.failed', { err: String((err && err.message) || err || '') }), 'error')
    }
  } finally {
    checking = false
  }
}
