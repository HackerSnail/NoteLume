import { t, getLocale } from '../i18n.js'
import { activeVault, invoke, vaultEntries, explain } from './commands.js'
import { copyPrompt, message } from './dialog.js'
import { msg } from './messages.js'
import { setIcon } from '../icons.js'

async function restoreItem(item, current, box) {
  const { id, path, stamp } = item
  const leaf = path.split('/').at(-1)
  const prefix = path.slice(0, -leaf.length)
  const suffix = item.folder ? '' : leaf.slice(leaf.lastIndexOf('.'))
  const stem = Array.from(leaf.slice(0, leaf.length - suffix.length))
  const size = value => new TextEncoder().encode(value).length
  const valid = () => box.open && current === activeVault() && !current.revoked
  const unavailable = new Set()
  let name
  while (valid()) {
    try { return await invoke('restore_trash', { vaultRoot: current.root, id, stamp, path, name }) }
    catch (error) { if (error.code !== 'exists') throw error }
    unavailable.add(prefix + (name || leaf))
    // A concurrent write can claim the proposed name while the prompt is
    // open. Offer a fresh suggestion, never retry a write without consent.
    const existing = new Set(unavailable)
    for (const entry of await vaultEntries(current)) existing.add(entry.path)
    if (!valid()) return
    let suggested
    for (let n = 2; ; n++) {
      const tail = '-' + n + suffix
      const limit = Math.min(255, 4096 - size(prefix))
      while (stem.length && size(stem.join('') + tail) > limit) stem.pop()
      suggested = stem.join('') + tail
      if (!existing.has(prefix + suggested)) break
    }
    name = await copyPrompt(msg('restoreAs') + '\n' + path, suggested, {
      suffix, action: msg('restore'),
      validate(value) {
        if (!value || value.startsWith('.') || /[\\\/:\p{Cc}]/u.test(value) || size(value) > 255 ||
            size(prefix + value) > 4096 || !value.toLowerCase().endsWith(suffix.toLowerCase())) {
          return msg('restoreName') + (suffix ? ' ' + suffix : '')
        }
        if (existing.has(prefix + value)) return msg('exists')
      },
    })
    if (!name) return
  }
}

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
  window.addEventListener('nl:grant-changed', dispose)
  box.onclose = () => {
    window.removeEventListener('nl:access-lost', dispose)
    window.removeEventListener('nl:grant-changed', dispose)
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
          const restored = await restoreItem(item, current, box)
          if (box.open && restored) {
            hint.textContent = msg('restore') + ' · ' + restored
            await refresh()
          }
        } catch (err) {
          if (box.open) await message(explain(err))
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
