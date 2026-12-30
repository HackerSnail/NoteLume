import { activeVault, ai, aiRequest, explain, native } from './commands.js'
import { aiScope, protectConfig, obsoleteKeys } from './ai.js'
import { msg } from './messages.js'
import { pickSkill } from './skills.js'
import { ask } from './dialog.js'
import { t } from '../i18n.js'

let store
let permissions = {}
const policy = () => store?.get().harmonyAi || {}
// Key aliases belong to the app and host, not a notebook. A Picker switch
// can finish before the secure store returns its newly allocated reference.
function forgetUnused(request) {
  if (store.get().ai?.keys?.[request.host] === request.token) return Promise.resolve()
  return aiRequest(activeVault(), request)
}
function bind() {
  const current = activeVault()
  const saved = policy()
  const config = store?.get().ai
  const approved = saved.endpoint && saved.endpoint === config?.baseUrl
  current.aiEndpoint = approved ? saved.endpoint : ''
  current.aiKey = approved ? config.apiKey || '' : ''
  const doc = !!(approved && saved.doc && saved.vaultId === current.session.vaultId)
  permissions = { doc, vault: doc && !!saved.vault }
}

export const aiPreferences = {
  pickSkill,
  localModels: native,
  localHint: () => msg('ai_local_hint'),
  async confirmPull(model) {
    const current = activeVault()
    const answer = await ask(msg('ai_local_download'), t('ollama.pullBtn') + ' · ' + model, [
      [t('common.cancel'), 'cancel'], [t('ollama.pullBtn'), 'pull', true],
    ], { foregroundOnly: true })
    return answer === 'pull' && current === activeVault() && !current.revoked && !document.hidden
  },
  skillLabel: () => msg('skill_pick'),
  init(settings) { store = settings; bind() },
  bind,
  root: () => activeVault().root,
  allows(kind) { return !!permissions[kind] && !activeVault()?.revoked },
  chatKey() {
    const current = activeVault()
    const account = policy().account
    return ['notelume.harmony.chat', current.session.vaultId, current.aiEndpoint, ...(account ? [account] : []),
      Number(permissions.doc), Number(permissions.vault)].join('/')
  },
  inputHint: () => permissions.doc ? '' : msg('ai_input'),
  emptyHint: () => msg(permissions.vault ? 'ai_vault_on' : permissions.doc ? 'ai_doc_on' : 'ai_off'),
  controls(body, draft) {
    const section = document.createElement('fieldset')
    section.className = 'oh-context'
    const initial = policy()
    const options = {}
    for (const name of ['doc', 'vault']) {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.name = name
      input.checked = initial.vaultId === activeVault().session.vaultId && draft.baseUrl === initial.endpoint &&
        draft.apiKey === (store?.get().ai?.apiKey || '') && !!initial[name]
      options[name] = input
      label.append(input, msg('ai_' + name))
      section.append(label)
    }
    function sync() {
      options.vault.disabled = !options.doc.checked
      if (!options.doc.checked) options.vault.checked = false
    }
    options.doc.onchange = sync
    sync()
    const note = document.createElement('p')
    note.textContent = msg('ai_scope')
    section.append(note)
    const old = body.querySelector('.oh-context')
    if (old) old.replaceWith(section)
    else body.append(section)
  },
  keyHint: () => msg(policy().migrationFailed ? 'ai_key' : 'ai_secure'),
  clearLabel: () => msg('ai_clear'),
  toolsHint: () => msg('ai_tools'),
  async save(cfg, body, prev, apply) {
    if (!native) throw new Error(msg('preview'))
    const current = activeVault()
    const enabled = name => body.querySelector('.oh-context input[name=' + name + ']')?.checked === true
    const send = request => request.op === 'forget' ? forgetUnused(request) : aiRequest(current, request)
    const protectedConfig = await protectConfig(cfg, send).catch(err => { throw new Error(explain(err)) })
    try {
      if (current !== activeVault() || current.revoked) throw new Error(msg('stale'))
      const scope = aiScope(current, policy(), prev, protectedConfig, enabled('doc'), enabled('vault'))
      ai.cancelAll()
      if (!await store.commitSections({ harmonyAi: scope, ai: protectedConfig })) throw new Error(msg('storage'))
    } catch (err) {
      await Promise.allSettled(obsoleteKeys(protectedConfig, prev).map(send))
      throw err
    }
    bind()
    apply(protectedConfig)
    for (const request of obsoleteKeys(prev, protectedConfig)) {
      await send(request).catch(() => { throw new Error(msg('ai_key')) })
    }
    return protectedConfig
  },
}
