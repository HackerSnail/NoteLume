import { t } from '../i18n.js'
import { invoke } from './commands.js'
import { root, native, system, explain } from './commands.js'

export function ask(text, title, options) {
  return new Promise(resolve => {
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
    dialog.addEventListener('close', () => {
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
  (await ask(text, options?.title, [[t('common.cancel'), 'cancel'], [t('common.confirm'), 'ok', true]])) === 'ok'

export async function open(options) {
  // Choosing an output folder or a daily-note folder must never switch vaults.
  if (options.directory) {
    if (!root()) return null
    return await confirm('使用当前笔记库？\n' + root(), options) ? root() : null
  }
  if (!native) throw new Error(explain('preview'))
  try {
    const picked = await system(options.multiple ? 'pickDocx' : 'pickNote')
    if (options.multiple) return picked
    if (!picked?.name) return null
    if (!await confirm('将所选文件作为副本导入当前笔记库？\n' + picked.name, options)) return null
    return await invoke('import_vault_file', { vaultRoot: root(), args: {
      name: picked.name, destDirRel: '', dataBase64: picked.data,
    } })
  } catch (e) {
    if (e === 'cancelled') return null
    throw new Error(explain(e))
  }
}

export async function save({ defaultPath, title }) {
  const name = defaultPath.split(/[\\/]/).at(-1)
  if (/\.(md|markdown)$/i.test(name)) {
    const selected = await copyPrompt(title + ' · ' + root(), name)
    if (!selected) return null
    if (/[/\\:\0]/.test(selected) || selected.startsWith('.')) throw new Error(explain('escape'))
    return root() + '/' + selected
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
function copyPrompt(title, name) {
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
    input.value = name
    input.required = true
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
    save.textContent = t('common.save')
    row.append(cancel, save)
    form.append(heading, input, row)
    box.append(form)
    box.onclose = () => {
      box.remove()
      resolve(box.returnValue === 'save' ? input.value.trim() : null)
    }
    document.body.append(box)
    box.showModal()
    input.select()
  })
}
