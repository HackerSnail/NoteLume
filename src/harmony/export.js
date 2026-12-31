import { activeVault, archiveStep, explain, exportSnapshot, native, saveHtml } from './commands.js'
import { writeArchive } from './archive.js'
import { portableHtml } from './portable.js'
import { msg } from './messages.js'
import { t } from '../i18n.js'
import { message } from './dialog.js'

const mathCss = async () => (await import('virtual:notelume-math-css')).default
const titles = { site: 'exportSite', markdown: 'exportPlain', html: 'export', slides: 'exportSlides', vaultSlides: 'exportVaultSlides' }

export function exportBundle(format, generate) {
  return runExport(format, async ({ current, id, source, cancelled, setStatus, saving }) => {
    const result = await writeArchive({
      source, format, generate, vaultRoot: current.root, cancelled, setStatus, mathCss,
      step: request => {
        if (request.op === 'finish') saving()
        return archiveStep(current, id, request)
      },
    })
    return result && msg('archive_done').replace('{n}', String(result.ok))
  })
}

export function exportPage(format, config) {
  return runExport(format, async ({ current, id, source, cancelled, setStatus, saving }) => {
    const html = await portableHtml({
      ...config, source, format, id, mathCss, cancelled,
      progress: (done, total, rel) => setStatus(t('site.exporting', { done, total, rel })),
    })
    saving()
    const saved = await saveHtml(current, id, html)
    return saved && t(format === 'html' ? 'status.exportedHtml' : 'status.exportedSlides', { abs: html.name })
  })
}

async function runExport(format, run) {
  if (!native) return message(msg('preview'))
  if (document.getElementById('oh-export')) return
  const current = activeVault()
  const id = crypto.randomUUID().replaceAll('-', '')
  let cancelled = false
  const dialog = document.createElement('dialog')
  dialog.id = 'oh-export'
  dialog.className = 'oh-question nl-prompt'
  const title = document.createElement('h2')
  title.className = 'nl-prompt-title'
  const archive = format === 'site' || format === 'markdown'
  title.textContent = t('cmd.app.' + titles[format]) + (archive ? ' ZIP' : '')
  const status = document.createElement('p')
  status.textContent = t(format === 'site' ? 'site.building' : format === 'vaultSlides' ? 'status.slidesVaultBuilding' : 'plain.building')
  status.setAttribute('role', 'status')
  const stop = document.createElement('button')
  stop.className = 'nl-prompt-btn'
  stop.textContent = t('common.cancel')
  const cancel = () => { cancelled = true; stop.disabled = true }
  stop.onclick = cancel
  dialog.oncancel = e => { e.preventDefault(); cancel() }
  dialog.append(title, status, stop)
  document.body.append(dialog)
  dialog.showModal()
  let notice
  try {
    const source = await exportSnapshot(current, () => cancelled, archive || format === 'vaultSlides')
    notice = await run({
      current, id, source, cancelled: () => cancelled,
      setStatus: text => { status.textContent = text },
      saving() { stop.disabled = true; status.textContent = t('dlg.saveFile') },
    })
  } catch (e) {
    if (e !== 'cancelled') notice = t('msg.exportFailed', { err: explain(e) })
  } finally {
    dialog.close()
    dialog.remove()
  }
  if (notice) await message(notice)
}
