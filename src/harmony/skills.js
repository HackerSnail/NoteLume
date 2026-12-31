import { splitFrontmatter } from '../frontmatter.js'
import { t } from '../i18n.js'
import { activeVault, captureAccess, explain, native, system } from './commands.js'
import { readExternal } from './external.js'
import { msg } from './messages.js'

const limit = 512 * 1024

// The desktop scanner checks other applications' home directories. Harmony
// gets a single user-selected Markdown document, never a directory grant.
export async function readSkill(file) {
  if (!/\.markdown$|\.md$/i.test(file.name) || file.size > limit ||
      file.data?.length > Math.ceil(limit / 3) * 4) throw new Error(msg('skill_invalid'))
  const { text, name: filename } = await readExternal(file)
  if (new TextEncoder().encode(text).length > limit) throw new Error(msg('skill_invalid'))
  const { yaml, body } = splitFrontmatter(text.replace(/^\uFEFF/, ''))
  const field = key => (yaml || '').split(/\r?\n/).find(line => line.startsWith(key + ':'))
    ?.slice(key.length + 1).trim().replace(/^(['"])(.*)\1$/, '$2').trim()
  const title = field('name') || body.match(/^#\s+([^\n]+)/m)?.[1]?.trim() || filename.replace(/\.(md|markdown)$/i, '')
  const chars = Array.from(body.trim())
  if (!chars.length) throw new Error(msg('skill_invalid'))
  return {
    name: Array.from(title).slice(0, 120).join(''),
    content: chars.slice(0, 8000).join(''), shortened: chars.length > 8000,
    path: crypto.randomUUID(),
  }
}

function chooseLocalFile() {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.md,.markdown'
    input.oncancel = () => resolve(null)
    input.onchange = () => resolve(input.files[0])
    input.click()
  })
}

function review(skill, endpoint) {
  const box = document.createElement('dialog')
  box.className = 'nl-note-dialog oh-external oh-skill'
  box.setAttribute('aria-label', msg('skill_pick'))
  const name = document.createElement('strong')
  name.textContent = skill.name
  const notice = document.createElement('div')
  notice.className = 'oh-skill-notice'
  notice.textContent = [endpoint, msg('skill_notice'), skill.shortened && msg('skill_shortened')].filter(Boolean).join('\n')
  const preview = document.createElement('pre')
  preview.tabIndex = 0
  preview.className = 'oh-external-body'
  preview.textContent = t('ai.skillInject', { name: skill.name }) + '\n\n' + skill.content
  const row = document.createElement('div')
  row.className = 'nl-note-actions'
  const cancel = document.createElement('button'), add = document.createElement('button')
  cancel.type = add.type = 'button'
  cancel.className = 'nl-prompt-btn'
  cancel.textContent = t('common.cancel')
  add.className = 'nl-prompt-btn primary'
  add.textContent = msg('skill_once')
  row.append(cancel, add)
  box.append(name, notice, preview, row)
  return new Promise(resolve => {
    function finish(value) {
      window.removeEventListener('nl:access-lost', dismiss)
      box.close()
      box.remove()
      resolve(value)
    }
    const dismiss = () => finish(null)
    cancel.onclick = dismiss
    add.onclick = () => finish(skill)
    box.oncancel = event => { event.preventDefault(); dismiss() }
    box.onkeydown = event => event.stopPropagation()
    document.body.append(box)
    window.addEventListener('nl:access-lost', dismiss)
    box.showModal()
    cancel.focus({ preventScroll: true })
  })
}

export async function pickSkill() {
  const current = activeVault()
  const check = captureAccess(current)
  const endpoint = current?.aiEndpoint
  check()
  try {
    const file = native ? await system('pickSkill') : await chooseLocalFile()
    if (!file) return null
    check()
    const skill = await readSkill(file)
    check()
    if (endpoint !== current.aiEndpoint) return null
    const accepted = await review(skill, endpoint)
    if (!accepted) return null
    check()
    return endpoint === current.aiEndpoint ? accepted : null
  } catch (err) {
    if (err === 'cancelled') return null
    if (err instanceof Error) throw err
    throw new Error(err === 'too_large' ? msg('skill_invalid') : explain(err))
  }
}
