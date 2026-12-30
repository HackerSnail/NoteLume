import { t } from '../i18n.js'
import { root, local, native, system, explain, activeVault } from './commands.js'
import { msg } from './messages.js'
import { reviewExternal } from './external.js'

const vaultLabel = () => local() ? msg('scratch') : activeVault()?.name

export const grantEvents = ['nl:access-lost', 'nl:grant-changed']

export function ask(text, title, options, { foregroundOnly = false, bindGrant = false } = {}) {
  return new Promise(resolve => {
    if (foregroundOnly && document.hidden) { resolve(null); return }
    const dialog = document.createElement('dialog')
    dialog.className = 'nl-prompt oh-question'
    const heading = document.createElement('h2'), p = document.createElement('p')
    heading.className = 'nl-prompt-title'
    heading.textContent = title || t('ui.appName')
    p.className = 'nl-prompt-msg'
    p.textContent = text
    const row = document.createElement('div')
    row.className = 'nl-prompt-row'
    for (const [label, value, primary] of options) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.className = 'nl-prompt-btn' + (primary ? ' primary' : '')
      button.addEventListener('click', () => dialog.close(value))
      row.append(button)
    }
    dialog.append(heading, p, row)
    const cancel = () => dialog.close('cancel')
    const visibility = () => { if (document.hidden) cancel() }
    const events = foregroundOnly ? ['pagehide', ...grantEvents] : bindGrant ? grantEvents : []
    for (const event of events) window.addEventListener(event, cancel)
    if (foregroundOnly) document.addEventListener('visibilitychange', visibility)
    dialog.addEventListener('close', () => {
      for (const event of events) window.removeEventListener(event, cancel)
      if (foregroundOnly) document.removeEventListener('visibilitychange', visibility)
      dialog.remove()
      resolve(dialog.returnValue || null)
    }, { once: true })
    document.body.append(dialog)
    dialog.showModal()
  })
}
export const message = async (text, options) => {
  await ask(text, options?.title, [[t('common.confirm'), 'ok', true]])
}
export const confirm = async (text, options) =>
  (await ask(text, options?.title, [[t('common.cancel'), 'cancel'], [t('common.confirm'), 'ok', true]], { bindGrant: true })) === 'ok'

export async function open(options) {
  // Choosing an output folder or a daily-note folder must never switch vaults.
  if (options.directory) {
    if (!root()) return null
    const current = activeVault()
    return await confirm(msg('daily_here') + ' · ' + vaultLabel(), options) && current === activeVault() ? root() : null
  }
  if (!native) throw new Error(explain('preview'))
  try {
    const current = activeVault()
    const picked = await system(options.multiple ? 'pickDocx' : 'pickNote')
    if (current !== activeVault()) throw 'stale'
    if (options.multiple) return picked
    if (!picked?.name) return null
    return await reviewExternal(picked, '', current)
  } catch (e) {
    if (e === 'cancelled') return null
    throw new Error(explain(e))
  }
}

export async function save({ defaultPath, title }) {
  const name = defaultPath.split(/[\\/]/).at(-1)
  if (/\.(md|markdown|canvas)$/i.test(name)) {
    const current = activeVault()
    const vault = root()
    const selected = await copyPrompt(title + ' · ' + vaultLabel(), name)
    if (!selected || current !== activeVault() || current.revoked) return null
    if (/[/\\:\0]/.test(selected) || selected.startsWith('.')) throw new Error(explain('escape'))
    return vault + '/' + selected
  }
  if (!native) throw new Error(explain('preview'))
  try { return await system('save', { name }) }
  catch (e) {
    if (e === 'cancelled') return null
    throw new Error(explain(e))
  }
}

// A recovery comparison is itself a modal dialog. Its child prompt must
// also be in the top layer or the WebView will leave it inert behind the diff.
export function copyPrompt(title, name, { action = t('common.save'), suffix = '', validate } = {}) {
  return new Promise(resolve => {
    const box = document.createElement('dialog')
    box.className = 'nl-prompt oh-question'
    const form = document.createElement('form')
    form.method = 'dialog'
    const heading = document.createElement('h2')
    heading.textContent = title
    heading.className = 'nl-prompt-title'
    const input = document.createElement('input')
    input.className = 'nl-prompt-input'
    input.setAttribute('aria-label', title)
    input.value = name
    input.required = true
    input.autocomplete = 'off'
    const error = document.createElement('p')
    error.className = 'nl-prompt-msg'
    error.setAttribute('role', 'alert')
    error.hidden = true
    input.oninput = () => { error.hidden = true }
    form.onsubmit = event => {
      const issue = validate?.(input.value.trim())
      if (!issue) return
      event.preventDefault()
      error.textContent = issue
      error.hidden = false
      input.focus()
    }
    const row = document.createElement('div')
    row.className = 'nl-prompt-row'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'nl-prompt-btn'
    cancel.textContent = t('common.cancel')
    cancel.onclick = () => box.close()
    const save = document.createElement('button')
    save.type = 'submit'
    save.className = 'nl-prompt-btn primary'
    save.value = 'save'
    save.textContent = action
    row.append(cancel, save)
    form.append(heading, input, error, row)
    box.append(form)
    const cancelCopy = () => box.close('cancel')
    window.addEventListener('nl:access-lost', cancelCopy)
    window.addEventListener('nl:grant-changed', cancelCopy)
    box.onclose = () => {
      window.removeEventListener('nl:access-lost', cancelCopy)
      window.removeEventListener('nl:grant-changed', cancelCopy)
      box.remove()
      resolve(box.returnValue === 'save' ? input.value.trim() : null)
    }
    document.body.append(box)
    box.showModal()
    input.setSelectionRange(0, name.length - suffix.length)
  })
}
