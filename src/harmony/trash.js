import { t, getLocale } from '../i18n.js'
import { activeVault, invoke } from './commands.js'
import { message } from './dialog.js'
import { msg } from './messages.js'
import { setIcon } from '../icons.js'

export async function openTrash() {
  const current = activeVault()
  const vaultRoot = current.root
  if (document.getElementById('oh-trash-list')) return
  const box = document.createElement('dialog')
  box.id = 'oh-trash-list'
  box.className = 'oh-question'
  const title = document.createElement('h2')
  title.className = 'nl-prompt-title'
  title.id = 'oh-trash-title'
  title.textContent = msg('bin')
  box.setAttribute('aria-labelledby', title.id)
  const hint = document.createElement('p')
  hint.textContent = msg('binHint')
  const list = document.createElement('div')
  list.className = 'oh-trash-items'
  list.setAttribute('aria-live', 'polite')
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'nl-prompt-btn'
  close.textContent = t('common.close')
  close.onclick = () => box.close()
  const dispose = () => box.close()
  window.addEventListener('nl:access-lost', dispose)
  box.onclose = () => {
    window.removeEventListener('nl:access-lost', dispose)
    box.remove()
  }
  box.append(title, hint, list, close)
  document.body.append(box)
  box.showModal()
  let busy = false
  const formatter = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })
  async function refresh() {
    const items = await invoke('list_trash', { vaultRoot })
    if (!box.open || current !== activeVault()) return dispose()
    list.replaceChildren()
    if (!items.length) list.textContent = msg('binEmpty')
    for (const item of items) {
      const row = document.createElement('div')
      const icon = document.createElement('span')
      setIcon(icon, item.folder ? 'folder' : 'file')
      const name = document.createElement('span')
      name.textContent = item.path
      const date = document.createElement('small')
      date.textContent = formatter.format(item.time)
      name.append(date)
      const restore = document.createElement('button')
      restore.type = 'button'
      restore.className = 'nl-prompt-btn'
      restore.textContent = msg('restore')
      restore.setAttribute('aria-label', msg('restore') + ' ' + item.path)
      restore.onclick = async () => {
        if (busy || !box.open || current !== activeVault()) return
        busy = restore.disabled = true
        try {
          await invoke('restore_trash', { vaultRoot, id: item.id, stamp: item.stamp, path: item.path })
          if (box.open) await refresh()
        } catch (err) {
          if (box.open) await message(err.message)
        } finally { busy = restore.disabled = false }
      }
      row.append(icon, name, restore)
      list.append(row)
    }
  }
  try { await refresh() }
  catch (err) {
    if (box.open) { box.close(); await message(err.message) }
  }
}
