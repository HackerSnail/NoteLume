import { createClipSettings } from '../clip-settings.js'
import MarkdownIt from 'markdown-it'
import { splitFrontmatter } from '../frontmatter.js'
import { t } from '../i18n.js'
import { setIcon } from '../icons.js'
import { msg } from './messages.js'
import { confirm, message } from './dialog.js'
import { clipFolder, clipImage, formatClip, previewClipPath, sharedClip } from './clip-format.js'
import { activeVault, captureAccess, clipDocuments, vaultEntries, clipInbox, commitClip, explain, invoke, local, native, system } from './commands.js'

function el(tag, cls, text) {
  const v = document.createElement(tag)
  if (cls) v.className = cls
  if (text) v.textContent = text
  if (tag === 'button') v.type = 'button'
  return v
}
const errorText = error => explain(error?.code || error)
const imageData = file => {
  const type = file.name.split('.').at(-1).toLowerCase().replace(/^jpg$/, 'jpeg')
  return 'data:image/' + type + ';base64,' + file.data
}

// The preview can render typography but never creates a link or a network
// image from a web page. Only reviewed, locally embedded bytes have a src.
const renderer = new MarkdownIt({ html: false, linkify: false })
renderer.renderer.rules.link_open = () => '<span class="oh-clip-link">'
renderer.renderer.rules.link_close = () => '</span>'
renderer.inline.ruler.before('link', 'wiki_preview', (state, silent) => {
  if (!state.src.startsWith('[[', state.pos)) return false
  const link = /^\[\[([^\[\]\r\n|]{1,4096})(?:\|([^\[\]\r\n]{0,512}))?\]\]/.exec(state.src.slice(state.pos, state.pos + 4613))
  if (!link) return false
  if (!silent) {
    const token = state.push('wiki_preview', 'span', 0)
    token.content = link[2] || link[1]
    token.attrSet('title', link[1])
  }
  state.pos += link[0].length
  return true
})
renderer.renderer.rules.wiki_preview = (tokens, n) => {
  const escape = renderer.utils.escapeHtml
  return '<span class="oh-clip-link" title="' + escape(tokens[n].attrGet('title')) + '">' +
    escape(tokens[n].content) + '</span>'
}
renderer.renderer.rules.image = (tokens, n, opts, env) => {
  const file = env.files.get(tokens[n].attrGet('src'))
  const alt = renderer.utils.escapeHtml(tokens[n].content)
  return file ? '<img src="' + imageData(file) + '" alt="' + alt + '">' : alt
}
function renderReview(view, clip) {
  const body = splitFrontmatter(clip.content).body
  const files = new Map(clip.assets.map(file => ['./assets/' + file.name, file]))
  if (body.length > 128 * 1024) {
    view.replaceChildren(el('p', 'oh-preview-hint', msg('partial_preview')), el('pre', '', body.slice(0, 128 * 1024)))
    return
  }
  try { view.innerHTML = renderer.render(body, { files }) }
  catch { view.replaceChildren(el('pre', '', body)) }
}

function review(current, item, deps) {
  const check = captureAccess(current)
  const config = deps.getClip()
  const data = item?.payload || {}
  const vaultName = local() ? msg('scratch') : current.name
  const box = el('dialog', 'nl-note-dialog oh-clip')
  box.setAttribute('aria-label', t('clip.title'))
  const head = el('header')
  const badge = el('span')
  setIcon(badge, 'clipboard', '')
  head.append(badge, el('strong', '', t('clip.title')), el('span', 'oh-clip-vault', vaultName))
  const form = el('div', 'oh-clip-form')
  const details = el('div', 'oh-clip-fields')
  const field = (key, text, value = '', tag = 'input') => {
    const label = el('label', 'oh-clip-' + key)
    const node = el(tag, 'nl-prompt-input')
    node.name = key
    node.value = value
    node.setAttribute('aria-label', text)
    label.append(el('span', '', text), node)
    details.append(label)
    return node
  }
  const title = field('title', t('search.badgeTitle'), data.title)
  const url = field('url', t('cmd.editor.link'), data.url)
  url.placeholder = 'https://'
  url.inputMode = 'url'
  const tags = field('tags', t('search.badgeTag'), (data.tags || []).join(', '))
  const folder = field('folder', t('clip.folder'), data.folder || config.folder)
  const template = field('template', t('clip.template'), '', 'select')
  template.add(new Option(t('clip.templateNone'), ''))
  const templates = deps.listTemplates()
  for (const path of templates) template.add(new Option(path, path))
  const selected = data.template || config.template
  if (selected && templates.includes(selected)) template.value = selected
  const type = field('type', msg('clip_type'), '', 'select')
  type.add(new Option(msg('clip_page'), 'page'))
  type.add(new Option(msg('clip_selection'), 'selection'))
  type.value = data.clipType === 'selection' ? 'selection' : 'page'
  const body = el('textarea', 'nl-prompt-input')
  body.name = 'markdown'
  body.setAttribute('aria-label', 'Markdown')
  body.placeholder = msg('clip_body')
  body.value = data.markdown || ''
  url.parentElement.after(body)
  const attachment = el('div', 'oh-clip-attachment')
  const addShot = el('button', 'nl-ks-btn', msg('clip_shot'))
  const removeShot = el('button', 'nl-ks-btn', t('common.delete'))
  const thumbnail = el('img')
  thumbnail.alt = msg('clip_shot')
  attachment.append(addShot, thumbnail, removeShot)
  form.append(details, attachment)
  const preview = el('section', 'oh-clip-preview')
  preview.hidden = true
  const target = el('div', 'oh-clip-target')
  const source = el('pre')
  source.tabIndex = 0
  const article = el('article', 'oh-clip-article')
  article.tabIndex = 0
  const toggle = el('button', 'nl-ks-btn', t('ui.source'))
  const bar = el('div', 'oh-clip-bar')
  bar.append(target, toggle)
  const sourceMode = on => {
    source.hidden = !on
    article.hidden = on
    toggle.textContent = on ? msg('file_preview') : t('ui.source')
    toggle.setAttribute('aria-pressed', String(on))
    preview.scrollTop = 0
  }
  toggle.onclick = () => sourceMode(source.hidden)
  preview.append(bar, article, source)
  const status = el('div', 'oh-clip-status')
  status.setAttribute('role', 'status')
  const row = el('footer')
  const discard = el('button', 'nl-prompt-btn', t('common.dontSave'))
  const back = el('button', 'nl-prompt-btn', t('menu.group.edit'))
  const cancel = el('button', 'nl-prompt-btn', t('common.cancel'))
  cancel.autofocus = true
  const next = el('button', 'nl-prompt-btn primary', msg('file_preview'))
  discard.hidden = item?.id == null
  back.hidden = true
  row.append(discard, back, cancel, next)
  box.append(head, form, preview, status, row)
  let shot, busy = false, prepared = null
  function changeShot(dataUri) {
    if (dataUri) {
      clipImage(dataUri)
      thumbnail.src = dataUri
    } else thumbnail.removeAttribute('src')
    shot = dataUri ? { dataUri } : null
    addShot.hidden = !!shot || !native
    removeShot.hidden = thumbnail.hidden = !shot
    type.disabled = !!shot
    attachment.hidden = !native && !shot
  }
  changeShot(null)
  if (selected && !templates.includes(selected)) status.textContent = msg('clip_unavailable')
  let invalidShot = false
  if (data.screenshot) {
    try { changeShot(data.screenshot.dataUri) }
    catch {
      invalidShot = true
      status.textContent = msg('clip_image')
    }
  }
  const clear = () => { invalidShot = false; status.textContent = '' }
  const block = fn => async event => {
    if (busy || !box.open) return
    busy = true
    box.setAttribute('aria-busy', 'true')
    for (const b of row.children) b.disabled = true
    form.inert = true
    try {
      check()
      await fn(event)
    } catch (e) {
      if (e !== 'cancelled') status.textContent = errorText(e)
    } finally {
      busy = false
      box.removeAttribute('aria-busy')
      for (const b of row.children) b.disabled = false
      form.inert = false
    }
  }
  addShot.onclick = block(async () => {
    const file = await system('pickShot')
    check()
    if (!box.open || !file) return
    changeShot(imageData(file))
    if (!title.value && !url.value) title.value = file.name.replace(/\.[^.]+$/, '')
    clear()
  })
  removeShot.onclick = () => { changeShot(null); clear() }
  form.addEventListener('paste', event => {
    const file = [...(event.clipboardData?.files || [])].find(f => /^image\/(png|jpeg|webp|gif)$/.test(f.type))
    if (!file || shot) return
    event.preventDefault()
    void block(async () => {
      if (file.size > 5 * 1024 * 1024) throw 'clip_image'
      const reader = new FileReader()
      const uri = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject('clip_image')
        reader.readAsDataURL(file)
      })
      check()
      if (box.open) { changeShot(uri); clear() }
    })()
  })
  const show = result => {
    prepared = result
    next.textContent = result ? t('common.save') : msg('file_preview')
    form.hidden = !!result
    preview.hidden = back.hidden = !result
    status.textContent = [
      result && result.previewPath !== result.clip.path ? msg('clip_renamed') : '',
      result?.missing ? msg('clip_missing') + ' · ' + result.missing : '',
    ].filter(Boolean).join(' · ')
    source.textContent = result?.clip.content || ''
    article.replaceChildren()
    if (!result) return
    target.textContent = vaultName + ' / ' + result.previewPath
    target.title = target.textContent
    renderReview(article, result.clip)
    sourceMode(false)
  }
  back.onclick = () => show(null)
  next.onclick = block(async () => {
    if (prepared) {
      await commitClip(current, item?.id ?? null, prepared)
      box.close()
      return
    }
    if (invalidShot) throw 'clip_image'
    const path = template.value
    if (path && !templates.includes(path)) throw 'clip_unavailable'
    const custom = path ? { path, text: await invoke('read_md_file', { vaultRoot: current.root, path }) } : null
    check()
    if (custom && !custom.text.trim()) throw 'clip_unavailable'
    if (!box.open) return
    const payload = { ...data, title: title.value, url: url.value, tags: tags.value.split(/[,，]/),
      folder: folder.value, clipType: type.value, markdown: body.value, screenshot: shot }
    const result = formatClip(payload, config, clipDocuments(current), custom)
    result.previewPath = previewClipPath(result.clip.path, await vaultEntries(current))
    check()
    if (!box.open) return
    show(result)
  })
  discard.onclick = block(async () => {
    if (!await confirm(t('common.dontSave') + ' · ' + title.value, { title: t('clip.title') })) return
    check()
    await clipInbox(current, { op: 'resolve', id: item.id })
    box.close()
  })
  cancel.onclick = () => { if (!busy) box.close() }
  box.oncancel = event => {
    event.preventDefault()
    if (busy) return
    if (prepared) show(null)
    else box.close()
  }
  box.onkeydown = event => {
    event.stopPropagation()
    if (event.isComposing) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (!event.repeat) next.click()
    }
  }
  return new Promise(resolve => {
    const reset = () => box.close()
    box.onclose = () => {
      for (const event of ['nl:access-lost', 'nl:grant-changed']) window.removeEventListener(event, reset)
      box.remove()
      resolve()
    }
    for (const event of ['nl:access-lost', 'nl:grant-changed']) window.addEventListener(event, reset)
    document.body.append(box)
    box.showModal()
    // Focusing an input at showModal() time opens the floating keyboard
    // even on a PC. Keep the whole form visible until the user taps a field.
    cancel.focus({ preventScroll: true })
  })
}

export function createHarmonyClips(deps) {
  const banner = el('button')
  banner.id = 'oh-clip-inbox'
  banner.hidden = true
  banner.setAttribute('aria-live', 'polite')
  document.querySelector('.toolbar').after(banner)
  let timer, opened, active = false, waiting = false
  function reset() {
    clearInterval(timer)
    timer = null
    banner.hidden = true
    opened = null
    settings.close()
  }
  function sync(current, st) {
    captureAccess(current)()
    banner.hidden = !st?.pending
    banner.textContent = msg('clip_pending') + ' · ' + (st?.pending || 0)
    if (!st?.running && timer) { clearInterval(timer); timer = null }
    if (st?.running && !timer) timer = setInterval(() => poll(current), 2500)
    return st
  }
  async function poll(current) {
    if (waiting || document.hidden || current !== activeVault() || current.revoked) return
    waiting = true
    try { sync(current, await clipInbox(current, { op: 'status' })) }
    catch (e) { if (current === activeVault() && !current.revoked) deps.setStatus(errorText(e)) }
    finally { waiting = false }
  }
  const receiver = {
    available: native,
    label: msg,
    async status() {
      const current = opened
      if (native) return sync(current, await clipInbox(current, { op: 'status' }))
    },
    async check(next) {
      const current = opened
      captureAccess(current)()
      try { clipFolder(next.folder) } catch (e) { throw new Error(errorText(e)) }
      const latest = native && !next.enabled ? await this.status() : null
      if (latest?.pending && !await confirm(msg('clip_stop'), { title: t('clip.title') })) return false
      captureAccess(current)()
      return opened === current && { current, discardThrough: latest?.lastPending ?? null }
    },
    async apply(next, { current, discardThrough }) {
      if (!native) return
      try {
        captureAccess(current)()
        if (current !== opened) throw 'stale'
        const st = await clipInbox(current, {
          op: 'configure', enabled: next.enabled, port: Math.trunc(next.port), discardThrough,
          localizeImages: next.localizeImages, fullPageFallback: next.fullPageFallback,
        })
        return sync(current, st)
      } catch (e) { throw new Error(errorText(e)) }
    },
  }
  const settings = createClipSettings({ ...deps, receiver })
  async function compose(fromExtension = false, shared = null) {
    if (active || document.querySelector('dialog[open],.nl-prompt-overlay,.nl-docx-overlay')) return
    const current = activeVault()
    active = true
    try {
      const check = captureAccess(current)
      check()
      const item = fromExtension ? await clipInbox(current, { op: 'peek' }) :
        shared ? { payload: sharedClip(shared) } : null
      check()
      if (!fromExtension || item) await review(current, item, deps)
      if (timer) await poll(current)
    } catch (error) {
      if (current === activeVault() && !current.revoked) await message(errorText(error))
    } finally { active = false }
  }
  banner.onclick = () => compose(true)
  for (const event of ['nl:access-lost', 'nl:grant-changed']) window.addEventListener(event, reset)
  window.addEventListener('focus', () => { if (timer) void poll(activeVault()) })
  return {
    compose,
    reviewShared: shared => compose(false, shared),
    open() {
      opened = activeVault()
      if (!opened || opened.revoked) return
      return settings.open()
    },
    close: settings.close,
  }
}
