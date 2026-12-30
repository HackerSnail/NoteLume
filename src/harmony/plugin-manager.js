// Harmony uses the desktop package manifest, command registry and panel CSS.
// A package stays disabled until the user reviews its exact source. Consent
// lasts for just this grant. No source is imported into the editor WebView.
import { parseAndValidateManifest, scopeMeta } from '../plugin-manifest.js'
import { closeHistory } from 'prosemirror-history'
import { t } from '../i18n.js'
import { setIcon } from '../icons.js'
import { activeVault, invoke, local, native } from './commands.js'
import { message } from './dialog.js'
import { msg } from './messages.js'
import { inputReplacement, pluginClient, pluginEffects, registrations, snapshot } from './plugin-host.js'

const element = (tag, cls, text) => {
  const node = document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  if (tag === 'button') node.type = 'button'
  return node
}
const errorText = e => msg(e?.message || String(e))
const clean = text => String(text || '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 120)

function consent(record, vault, source, signal) {
  return new Promise(resolve => {
    const box = element('dialog', 'nl-note-dialog oh-plugin-consent')
    box.setAttribute('aria-label', t('plugin.consentTitle'))
    const title = element('h2', 'nl-note-title', t('plugin.consentTitle'))
    const body = element('div', 'oh-plugin-body')
    body.append(element('strong', '', record.name + ' · ' + clean(record.version)),
      element('p', 'nl-note-path', (local() ? msg('scratch') : vault.name) + ' / ' + record.path),
      element('p', '', clean(record.description)), element('p', '', msg('plugin_review')))
    const detail = element('details', '')
    detail.append(element('summary', '', t('ui.source')), element('pre', '', source))
    body.append(detail)
    const row = element('div', 'nl-note-actions')
    const deny = element('button', 'nl-prompt-btn', t('common.cancel'))
    const allow = element('button', 'nl-prompt-btn primary', msg('plugin_enable'))
    deny.autofocus = true
    row.append(deny, allow)
    box.append(title, body, row)
    const cancel = () => box.close()
    deny.onclick = cancel
    allow.onclick = () => box.close('allow')
    box.onkeydown = e => { e.stopPropagation() }
    box.onclose = () => {
      box.remove()
      signal.removeEventListener('abort', cancel)
      resolve(!signal.aborted && box.returnValue === 'allow')
    }
    signal.addEventListener('abort', cancel, { once: true })
    document.body.append(box)
    box.showModal()
  })
}

export function createPluginManager(deps) {
  const { getView, getVaultRoot, panelEl, commandRegistry, getDocument, onCommands, getOverrides } = deps
  let grant, controller, records = [], legacy = [], busy = false, notice = ''
  let inputTurn = 0
  const live = rec => !!grant && activeVault() === grant && grant.root === getVaultRoot() &&
    !grant.revoked && records.includes(rec) && !controller.signal.aborted
  function stop(rec) {
    inputTurn++
    rec.typing = false
    clearTimeout(rec.timer)
    rec.client?.stop()
    rec.client = null
    rec.hooks = new Set()
    const ids = new Set(rec.commands.map(action => action.id))
    commandRegistry.removeWhere(cmd => cmd.category === 'plugin' && ids.has(cmd.id))
    rec.commands = []
    onCommands()
  }
  function dispose() {
    controller?.abort()
    for (const rec of records) stop(rec)
    records = []
    legacy = []
    grant = null
    busy = false
    notice = ''
    panelEl.replaceChildren()
  }

  async function reload(force = false) {
    const current = activeVault()
    // The desktop workspace also asks to reload when reopening a recent
    // note in this same vault. Keep consent until an actual grant change
    // or the user's explicit refresh, which must re-read all manifests.
    if (!force && current && grant === current && !grant.revoked && grant.root === getVaultRoot()) return
    dispose()
    if (!native || !getVaultRoot()) return
    if (!current || current.revoked || current.root !== getVaultRoot()) return
    grant = current
    const token = controller = new AbortController()
    document.addEventListener('beforeinput', onInput, { capture: true, signal: token.signal })
    busy = true
    render()
    try {
      const list = await invoke('list_plugins', { vaultRoot: grant.root })
      if (token.signal.aborted) return
      legacy = list.legacyFlat
      for (const pkg of list.packages) {
        const manifest = parseAndValidateManifest(pkg.manifestRaw, pkg.dirName)
        const error = !manifest.ok ? manifest.error : !pkg.mainExists ? t('plugin.mainMissing') :
          manifest.permissions.length ? msg('plugin_denied') + ' · ' + manifest.permissions.map(p => scopeMeta(p).label).join(', ') : ''
        records.push({ ...manifest, pkg, id: pkg.dirName, name: clean(manifest.name || pkg.dirName),
          path: pkg.baseDir + '/' + pkg.dirName + '/' + manifest.main, error, hooks: new Set(), commands: [] })
      }
    } catch (e) { if (!token.signal.aborted) notice = errorText(e) }
    finally { if (!token.signal.aborted) { busy = false; render() } }
  }

  const read = rec => invoke('read_plugin', {
    vaultRoot: grant.root, pluginRel: rec.path, manifestRaw: rec.pkg.manifestRaw,
  })

  async function enable(rec) {
    if (!live(rec) || busy || rec.error || rec.client) return
    if (records.filter(r => r.client).length >= 4) { notice = msg('plugin_limit'); render(); return }
    busy = true
    notice = ''
    render()
    try {
      const file = await read(rec)
      if (!live(rec) || !await consent(rec, grant, file.source, controller.signal) || !live(rec)) return
      const verified = await read(rec)
      if (!live(rec)) return
      if (!verified.fingerprint || verified.fingerprint !== file.fingerprint ||
          verified.source !== file.source || file.scope !== verified.scope) throw Error('conflict')
      const client = rec.client = pluginClient()
      const view = getDocument() && getView()
      const state = view?.state
      const result = await client.run({ op: 'init', id: rec.id, name: rec.name,
        nodes: Object.keys(state?.schema.nodes || {}), marks: Object.keys(state?.schema.marks || {}),
        doc: snapshot(state?.doc, state?.selection) }, file.source)
      if (!live(rec) || rec.client !== client) return
      const { commands, hooks } = registrations(result, commandRegistry.list(), getOverrides())
      const effects = pluginEffects(result, null, false)
      rec.commands = commands
      rec.hooks = hooks
      if (effects.status) notice = rec.name + ' · ' + effects.status
      for (const action of commands) {
        action.id = 'plugin.' + rec.id + '.' + action.op + '.' + action.name
        commandRegistry.register({
          id: action.id, title: rec.name + ' · ' + action.name, category: 'plugin',
          defaultKey: action.defaultKey, when: 'editor', run: () => void run(rec, action),
        })
      }
      onCommands()
    } catch (error) {
      if (live(rec)) { stop(rec); notice = errorText(error) }
    } finally { if (live(rec)) { busy = false; render() } }
  }

  async function run(rec, action, detail = {}) {
    const explicit = action.op === 'key' || action.op === 'command'
    const client = rec.client
    if (!client || !live(rec) || document.hidden) return
    const rel = getDocument()
    const view = rel && getView()
    if (!view || view.isDestroyed || view.composing || !view.editable ||
        document.querySelector('dialog[open],.nl-prompt-overlay,.nl-docx-overlay,.nl-daily-overlay:not(.hidden)')) {
      if (explicit) { notice = msg('plugin_editor'); render() }
      return
    }
    if (detail.path && rel !== detail.path) return
    const state = view.state
    try {
      const result = await client.run({ op: action.op, name: action.name, doc: snapshot(state.doc, state.selection), ...detail })
      if (!live(rec) || client !== rec.client || document.hidden || view !== getView() ||
          getDocument() !== rel || view.isDestroyed) return
      const effects = pluginEffects(result, state.selection, explicit)
      if (effects.insert) {
        if (state.doc !== view.state.doc || !view.state.selection.eq(state.selection) ||
            !view.editable || view.composing || document.querySelector('dialog[open],.nl-prompt-overlay,.nl-docx-overlay')) {
          notice = msg('plugin_changed')
          render()
          return
        }
        const { text, from, to } = effects.insert
        view.dispatch(view.state.tr.insertText(text, from, to).scrollIntoView())
        if (document.documentElement.dataset.drawer === 'inspector') deps.closePanel()
        view.focus()
      }
      if (effects.status) { notice = rec.name + ' · ' + effects.status; render() }
      if (effects.alert) await message(effects.alert, { title: t('panel.plugins') + ' · ' + rec.name })
    } catch (error) {
      if (live(rec) && client === rec.client) {
        stop(rec)
        notice = rec.name + ' · ' + errorText(error)
        render()
      }
    }
  }

  // A worker cannot take over synchronous typing. Let ProseMirror commit the
  // keystroke first, then accept only a replacement of those same characters.
  // IME composition, pasted text, fields and programmatic events stay local.
  function onInput(event) {
    const turn = ++inputTurn
    if (event.inputType !== 'insertText' || !event.isTrusted || event.isComposing ||
        !event.data || event.data.length > 128 || document.hidden) return
    const rules = records.filter(r => r.typing && r.client && live(r))
    if (!rules.length) return
    const rel = getDocument()
    const view = rel && getView()
    if (!view || event.target !== view.dom || view.composing || !view.editable || !view.hasFocus()) return
    const before = view.state
    const { $from, from, empty } = before.selection
    if (!empty || !$from.parent.inlineContent || $from.parent.type.spec.code || before.schema.nodes.nl_spacer) return
    const text = event.data
    const current = () => turn === inputTurn && !document.hidden && view === getView() &&
      !view.isDestroyed && !view.composing && view.editable && view.hasFocus() && rel === getDocument() &&
      !document.querySelector('dialog[open],.nl-prompt-overlay,.nl-docx-overlay,.nl-daily-overlay:not(.hidden)')
    requestAnimationFrame(async () => {
      if (!current()) return
      const typed = view.state
      const to = from + text.length
      if (!typed.selection.empty || typed.selection.from !== to || !typed.doc.eq(before.tr.insertText(text).doc)) return
      const job = { op: 'inputRule', text, doc: snapshot(before.doc, before.selection) }
      for (const rec of rules) {
        if (!current() || !live(rec) || !rec.typing || typed.doc !== view.state.doc) return
        const client = rec.client
        try {
          const reply = await client.run(job)
          if (!current() || !live(rec) || !rec.typing || client !== rec.client ||
              typed.doc !== view.state.doc || !typed.selection.eq(view.state.selection)) return
          const replacement = inputReplacement(reply, before.selection)
          if (!replacement) continue
          if (replacement !== text) {
            view.dispatch(closeHistory(view.state.tr.insertText(replacement, from, to)).scrollIntoView())
            view.dispatch(closeHistory(view.state.tr))
          }
          return
        } catch (error) {
          if (live(rec) && client === rec.client) {
            stop(rec)
            notice = rec.name + ' · ' + errorText(error)
            render()
          }
          return
        }
      }
    })
  }

  function fire(op, path, content, root) {
    if (root !== grant?.root || !path || typeof content !== 'string') return
    for (const rec of records) if (rec.hooks.has(op)) {
      void run(rec, { op }, { path, content: content.slice(0, 128 * 1024) })
    }
  }
  function fireDocChange(doc, prev, root) {
    if (root !== grant?.root) return
    for (const rec of records) if (rec.hooks.has('onDocChange')) {
      clearTimeout(rec.timer)
      rec.timer = setTimeout(() => {
        if (getView()?.state.doc === doc) void run(rec, { op: 'onDocChange' }, { previous: snapshot(prev) })
      }, 180)
    }
  }
  function render() {
    const head = element('div', 'plugin-head')
    const refresh = element('button', 'plugin-reload')
    setIcon(refresh, 'reload', t('plugin.reloadBtn'))
    refresh.disabled = busy
    refresh.onclick = () => void reload(true)
    head.append(refresh, element('span', 'muted', t('plugin.dropHint')))
    panelEl.replaceChildren(head)
    if (notice) {
      const status = element('div', 'plugin-banner', notice)
      status.setAttribute('role', 'status')
      panelEl.append(status)
    }
    if (legacy.length) panelEl.append(element('div', 'nl-plugin-legacy', t('plugin.legacyWarn', { names: legacy.join('、') })))
    if (!records.length) panelEl.append(element('div', 'link-empty', t(busy ? 'common.loading' : 'plugin.noneFound')))
    for (const rec of records) {
      const row = element('div', 'plugin-item')
      const info = element('div', 'plugin-info')
      const name = element('div', 'plugin-name', rec.name)
      name.title = rec.name
      const status = element('div', 'plugin-status' + (rec.error ? ' err' : ''),
        rec.error || t(rec.client ? 'plugin.stateEnabled' : 'plugin.stateDisabled'))
      info.append(name, status)
      row.append(info)
      if (!rec.error) {
        const btn = element('button', 'plugin-cmd', t(rec.client ? 'plugin.tipDisable' : 'plugin.tipEnable'))
        btn.disabled = busy
        btn.onclick = () => {
          if (!live(rec)) return
          if (!rec.client) void enable(rec)
          else { stop(rec); notice = ''; render() }
        }
        row.append(btn)
      }
      if (rec.hooks.has('inputRule')) {
        const label = element('label', 'oh-plugin-rule')
        const check = element('input', '')
        check.type = 'checkbox'
        check.checked = !!rec.typing
        check.onchange = () => {
          inputTurn++
          if (live(rec) && rec.client) rec.typing = check.checked
        }
        label.append(check, element('span', '', msg('plugin_rule')))
        row.append(label)
      }
      if (rec.commands.length) {
        const group = element('div', 'plugin-cmds')
        for (const action of rec.commands) {
          const btn = element('button', 'plugin-cmd', action.name + (action.conflict ? ' · ' + msg('plugin_key') : ''))
          btn.title = btn.textContent
          btn.onclick = () => commandRegistry.run(action.id)
          group.append(btn)
        }
        row.append(group)
      }
      panelEl.append(row)
    }
  }
  for (const key of ['nl:grant-changed', 'nl:access-lost', 'pagehide']) window.addEventListener(key, dispose)
  return { dispose, reload, fireDocChange,
    fireFileOpen: (path, content, root) => fire('onFileOpen', path, content, root),
    fireSave: (path, content, root) => fire('onSave', path, content, root),
  }
}
