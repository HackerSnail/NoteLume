import { t } from '../i18n.js'
import { msg } from './messages.js'
import { setIcon } from '../icons.js'

const operations = {
  fetch: ['git.graphFetch', 'git.fetching', 'globe'],
  pull: ['git.graphPull', 'git.pulling', 'arrow-down'],
  push: ['git.graphPush', 'git.pushing', 'arrow-up'],
  merge: ['git.graphMerge', 'git.merging', 'branch'],
}

function element(name, className, text) {
  const node = document.createElement(name)
  node.className = className
  if (text != null) node.textContent = text
  return node
}

function button(label, primary = false) {
  const btn = element('button', 'nl-prompt-btn' + (primary ? ' primary' : ''), label)
  btn.type = 'button'
  return btn
}

function review(title, icon, label, fill, commit) {
  return new Promise(resolve => {
    if (document.hidden) { resolve(null); return }
    const dialog = element('dialog', 'nl-prompt oh-question oh-git-dialog')
    dialog.setAttribute('aria-label', title)
    const header = element('h2', 'nl-prompt-title')
    setIcon(header, icon, title)
    const body = element('div', 'oh-git-body')
    const actions = element('div', 'nl-prompt-row')
    const cancel = button(t('common.cancel'))
    const ok = button(label, true)
    cancel.autofocus = true
    const error = element('p', 'oh-git-issue')
    error.setAttribute('role', 'alert')
    error.hidden = true
    dialog.append(header, body, error, actions)
    const value = fill(body, ok, dialog)
    const close = () => dialog.close()
    // Discard credentials on backgrounding. Keep a local in-progress edit
    // when switching apps to compare text, unless the folder grant changes.
    const hide = () => {
      if (document.hidden && !commit && !dialog.classList.contains('oh-git-editor')) close()
    }
    cancel.onclick = close
    let result = null
    dialog.oncancel = event => { if (cancel.disabled) event.preventDefault() }
    ok.onclick = async () => {
      if (ok.disabled || !dialog.open || document.hidden) return
      const selected = value()
      if (commit) {
        cancel.disabled = ok.disabled = body.inert = true
        error.hidden = true
        try { await commit(selected) }
        catch (err) {
          cancel.disabled = ok.disabled = body.inert = false
          error.textContent = err.message
          error.hidden = false
          return
        }
      }
      if (!dialog.open) return
      result = commit ? true : selected
      dialog.close('approved')
    }
    actions.append(cancel, ok)
    dialog.addEventListener('close', () => {
      for (const input of dialog.querySelectorAll('input,textarea')) input.value = ''
      window.removeEventListener('nl:grant-changed', close)
      window.removeEventListener('nl:access-lost', close)
      window.removeEventListener('pagehide', close)
      document.removeEventListener('visibilitychange', hide)
      dialog.remove()
      resolve(dialog.returnValue === 'approved' ? result : null)
    }, { once: true })
    window.addEventListener('nl:grant-changed', close)
    window.addEventListener('nl:access-lost', close)
    window.addEventListener('pagehide', close)
    document.addEventListener('visibilitychange', hide)
    document.body.append(dialog)
    dialog.showModal()
  })
}

function reviewPlan(plan, vault) {
  const [title, , icon] = operations[plan.action]
  const target = plan.name + '/' + plan.target
  const branch = plan.action === 'fetch' ? plan.name + '/*' : plan.action === 'push'
    ? plan.branch + ' → ' + target : target + ' → ' + plan.branch
  return review(t(title), icon, t(title), (body, ok) => {
    body.append(element('strong', 'oh-git-vault', vault),
      element('code', 'oh-git-url', plan.url),
      element('bdi', 'oh-git-direction', branch))
    if (plan.head) body.append(element('code', 'oh-git-head', 'HEAD · ' + plan.head))
    body.append(element('p', 'nl-prompt-msg', msg('git_review_' + plan.action)))
    if (plan.setUpstream) body.append(element('p', 'oh-git-track', msg('git_track') + ' ' + target))
    if (!plan.url.startsWith('https://')) {
      body.append(element('p', 'oh-git-local', msg('git_loopback')))
      return () => ({ username: '', token: '' })
    }
    const auth = element('details', 'oh-git-auth')
    auth.append(element('summary', '', msg('git_credentials')), element('p', '', msg('git_once')))
    const input = (name, type, limit) => {
      const field = element('input', 'nl-prompt-input')
      field.type = type
      field.autocomplete = 'off'
      field.autocapitalize = 'none'
      field.spellcheck = false
      field.maxLength = limit
      field.placeholder = msg(name)
      field.setAttribute('aria-label', msg(name))
      auth.append(field)
      return field
    }
    const user = input('git_username', 'text', 256)
    const token = input('git_token', 'password', 4096)
    const validate = () => {
      ok.disabled = auth.open && (!user.value.trim() || !token.value || user.value.includes(':'))
      if (!auth.open) user.value = token.value = ''
    }
    user.oninput = token.oninput = auth.ontoggle = validate
    body.append(auth)
    return () => auth.open ? { username: user.value.trim(), token: token.value } : { username: '', token: '' }
  })
}

const byteLength = text => new TextEncoder().encode(text).byteLength
const maxEdits = 8 * 1024 * 1024
const clipped = text => {
  let preview = ''
  for (const char of text) {
    if (preview.length >= 2048) return preview + '\n…'
    preview += char
  }
  return preview
}

// Load full text only for the file being edited. A missing side denotes a
// deletion, distinct from a real empty note. Neither touches the working tree.
function editNote(path, versions, previous, remaining) {
  return review(path, 'pen', msg('git_apply_text'), (body, ok, dialog) => {
    dialog.classList.add('oh-git-editor')
    const reference = element('section', 'oh-git-reference')
    const tabs = element('div', 'oh-git-tabs')
    const source = element('pre', '')
    source.tabIndex = 0
    const target = element('section', 'oh-git-result')
    const input = element('textarea', 'nl-prompt-input')
    const label = element('label', '', msg('git_result'))
    const issue = element('p', 'oh-git-issue')
    issue.setAttribute('role', 'alert')
    input.id = label.htmlFor = 'oh-git-result-text'
    input.autocomplete = 'off'
    input.autocapitalize = 'off'
    input.spellcheck = false
    const initial = previous?.text ?? (previous === 'theirs' ? versions.theirs : null) ?? versions.ours ?? versions.theirs
    const crlf = initial.includes('\r\n') && !initial.replaceAll('\r\n', '').includes('\n')
    input.value = initial
    const original = input.value
    const content = () => input.value === original ? initial : crlf ? input.value.replaceAll('\n', '\r\n') : input.value
    const validate = () => {
      const text = content()
      const reason = !text.trim() || text.includes('\0') ? msg('git_text_required')
        : byteLength(text) > remaining ? msg('git_text_limit') : ''
      issue.textContent = reason
      issue.hidden = !reason
      ok.disabled = !!reason
    }
    input.oninput = validate
    for (const side of ['ours','theirs']) {
      const tab = button(msg('git_' + side))
      tab.dataset.version = side
      tab.onclick = () => {
        for (const btn of tabs.children) btn.setAttribute('aria-pressed', String(btn === tab))
        source.textContent = versions[side] ?? t('git.kind.deleted')
        source.setAttribute('aria-label', tab.textContent)
        source.scrollTop = 0
      }
      tabs.append(tab)
    }
    reference.append(tabs, source)
    target.append(label, input, issue)
    body.append(reference, target, element('p', 'nl-prompt-msg', msg('git_edit_hint')))
    const compare = initial === versions.ours && versions.theirs != null ? 'theirs' : 'ours'
    tabs.querySelector('[data-version=' + compare + ']').click()
    validate()
    return () => ({ text: content() })
  })
}

function resolveConflicts(plan, report, local, explain) {
  const target = { plan, tip: report.tip }
  const title = t('git.mergeOngoing', { n: report.conflicts.length })
  return review(title, 'branch', t('git.mergeCommitBtn'), (body, ok, dialog) => {
    const choices = Object.create(null)
    let loading = false
    const header = dialog.querySelector('h2')
    const message = element('input', 'nl-prompt-input oh-git-message')
    message.placeholder = t('git.mergeCommitPh')
    message.setAttribute('aria-label', message.placeholder)
    message.autocomplete = 'off'
    message.maxLength = 2048
    const update = () => {
      const count = report.conflicts.length - Object.keys(choices).length
      ok.disabled = loading || count > 0
      const title = count ? t('git.mergeOngoing', { n: count }) : t('git.mergeResolved')
      dialog.setAttribute('aria-label', title)
      setIcon(header, 'branch', title)
    }
    ok.disabled = true
    body.append(element('p', 'nl-prompt-msg', msg('git_review_conflicts')),
      element('code', 'oh-git-head', plan.head.slice(0, 10) + ' + ' + report.tip.slice(0, 10)))
    for (const item of report.conflicts) {
      const file = element('fieldset', 'oh-git-conflict')
      file.append(element('legend', '', item.path))
      const buttons = []
      const edited = element('pre', 'oh-git-edited')
      edited.hidden = true
      const choose = (pick, value) => {
        choices[item.path] = value
        for (const btn of buttons) btn.setAttribute('aria-pressed', String(btn === pick))
        edited.hidden = typeof value === 'string'
        update()
      }
      for (const side of ['ours', 'theirs']) {
        const version = item[side]
        const pick = button(t(side === 'ours' ? 'git.useOurs' : 'git.useTheirs'))
        pick.dataset.side = side
        pick.setAttribute('aria-pressed', 'false')
        pick.onclick = () => choose(pick, side)
        buttons.push(pick)
        const text = !version ? t('git.kind.deleted') : version.text == null
          ? version.size + ' B · ' + version.id.slice(0, 10)
          : version.text + (version.truncated ? '\n…' : '')
        const col = element('div', '')
        col.append(pick, element('pre', '', text))
        file.append(col)
      }
      if (/\.(md|markdown)$/i.test(item.path) && [item.ours, item.theirs].every(v => !v || v.text != null)) {
        const edit = button(msg('git_edit'))
        edit.dataset.side = 'edit'
        edit.setAttribute('aria-pressed', 'false')
        buttons.push(edit)
        const error = element('p', 'oh-git-issue')
        error.hidden = true
        error.setAttribute('role', 'alert')
        let draft
        edit.onclick = async () => {
          if (loading || !dialog.open) return
          error.hidden = true
          loading = edit.disabled = true
          edit.textContent = t('common.loading')
          update()
          try {
            const versions = await local('git_r_conflict_text', { ...target, path: item.path })
            if (!dialog.open || document.hidden) return
            let remaining = maxEdits
            for (const [path, choice] of Object.entries(choices)) {
              if (path !== item.path && choice.text != null) remaining -= byteLength(choice.text)
            }
            const result = await editNote(item.path, versions, draft || choices[item.path], remaining)
            if (!result || !dialog.open) return
            draft = result
            edited.textContent = clipped(result.text)
            choose(edit, result)
          } catch (err) {
            error.textContent = explain(err)
            error.hidden = false
          } finally {
            loading = edit.disabled = false
            edit.textContent = draft ? msg('git_reedit') : msg('git_edit')
            update()
          }
        }
        file.append(edit, edited, error)
      }
      body.append(file)
    }
    body.append(message)
    return () => ({ choices, message: message.value.trim() || undefined })
  }, async resolution => {
    try { await local('git_r_finish', { ...target, ...resolution }) }
    catch (err) { throw new Error(explain(err)) }
  })
}

// A transport may take a while. Keep the editor usable and cancellation
// reachable without leaving a credential prompt in the DOM.
function progress(plan, cancel) {
  const status = element('div', 'oh-git-progress')
  const text = element('span', '', t(operations[plan.action][1]))
  text.setAttribute('role', 'status')
  const stop = button(t('common.cancel'))
  stop.onclick = () => {
    stop.disabled = true
    void cancel().catch(() => {})
  }
  status.append(text, stop)
  document.body.append(status)
  return () => status.remove()
}

let sequence = 0
export async function syncGit({ operation, remote, vault, send, explain }) {
  const local = (action, args) => send('local_git', { action, args })
  const plan = await local('git_r_plan', { operation, remote })
  if (plan.action !== operation) throw 'git_changed'
  let credentials = await reviewPlan(plan, vault)
  if (!credentials) throw 'cancelled'
  const id = 'git-' + Date.now() + '-' + (++sequence)
  const done = progress(plan, () => send('git_cancel', { id }))
  let result
  try {
    const pending = send('git_sync', { id, plan, credentials })
    credentials = null
    result = await pending
  } finally { done() }
  if (result?.status === 'conflicts') {
    if (!await resolveConflicts(plan, result, local, explain)) throw 'cancelled'
  }
  return ''
}
