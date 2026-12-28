import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = window.document
globalThis.localStorage = window.localStorage
const body = document.querySelector('main')
const pause = () => new Promise(resolve => setImmediate(resolve))
const account = 'qa.invalid'
const endpoint = 'https://' + account + '/v1'
const ref = n => 'nlkey:' + String(n).repeat(64)
const config = (key = '') => ({ model: 'demo', baseUrl: endpoint, apiKey: key, keys: key ? { [account]: key } : {} })
let settings, calls, grant, onPatch, onStore, counter
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    if (cmd === 'harmony_info') return 'phone'
    if (cmd === 'open_vault') return { name: 'QA', files: [], session: { vaultId: grant, generation: grant === 'a' ? 1 : 2 } }
    if (cmd === 'read_settings_json') return structuredClone(settings)
    if (cmd === 'patch_settings_json') {
      calls.push({ op: 'patch', changes: args.changes })
      await onPatch?.(args.changes)
      for (const { path, value } of args.changes) {
        let node = settings
        for (const key of path.slice(0, -1)) node = node[key] ||= {}
        node[path.at(-1)] = structuredClone(value)
      }
      return
    }
    if (cmd === 'harmony_ai') {
      const { op, host, token } = args.request
      assert.equal(args.session.vaultId, grant)
      calls.push({ op, host, token })
      if (op === 'store') { await onStore?.(); return ref(++counter) }
      if (op === 'forget') return
    }
    throw new Error(cmd)
  },
}
const { createSettingsStore } = await import('../../settings-store.js')
const { aiPreferences: ai } = await import('../ai-preferences.js')
const { initialize, switchVault, activeVault } = await import('../commands.js')
async function setup() {
  settings = { ai: config(ref(1)), harmonyAi: { endpoint, account: 'original', vaultId: 'a', doc: true, vault: true } }
  calls = []
  counter = 1
  grant = 'a'
  onStore = onPatch = null
  await initialize()
  const store = createSettingsStore()
  await store.load()
  ai.init(store)
  ai.controls(body, store.get().ai)
  return store
}

test('failed settings write keeps prior permission and token, and forgets only the newly created key', async () => {
  const store = await setup()
  const old = ai.chatKey()
  const draft = config('temporary')
  ai.controls(body, draft)
  const doc = body.querySelector('[name=doc]')
  assert.equal(doc.checked, false)
  assert.equal(body.querySelector('[name=vault]').disabled, true)
  const updates = []
  store.onChange(value => updates.push(value))
  onPatch = () => { throw new Error('simulated disk failure') }
  await assert.rejects(ai.save(draft, body, store.get().ai, () => assert.fail('failed update applied')))
  assert.deepEqual(calls.map(c => c.op), ['store', 'patch', 'forget'])
  assert.deepEqual(calls[2], { op: 'forget', token: ref(2), host: account })
  assert.ok(!JSON.stringify(calls[1]).includes('temporary'))
  assert.equal(store.get().ai.apiKey, ref(1))
  assert.equal(activeVault().aiKey, ref(1))
  assert.equal(ai.chatKey(), old)
  assert.equal(ai.allows('vault'), true)
  assert.deepEqual(updates, [])
})

test('only a completed write changes the account, user consent or live config, and an unrelated edit survives', async () => {
  const store = await setup()
  const oldKey = ai.chatKey()
  const draft = config('temporary')
  ai.controls(body, draft)
  const wait = Promise.withResolvers()
  onPatch = () => wait.promise
  let applied
  const save = ai.save(draft, body, store.get().ai, cfg => { applied = cfg })
  await pause()
  store.update({ appearance: { theme: 'test' } })
  const finish = store.flush()
  assert.equal(applied, undefined)
  assert.equal(activeVault().aiKey, ref(1))
  assert.ok(ai.allows('doc'))
  wait.resolve()
  await save
  assert.ok(await finish)
  assert.equal(applied.apiKey, ref(2))
  assert.equal(activeVault().aiKey, ref(2))
  assert.equal(ai.allows('doc'), false)
  assert.equal(ai.allows('vault'), false)
  assert.notEqual(ai.chatKey(), oldKey)
  assert.equal(settings.appearance.theme, 'test')
  assert.deepEqual(calls.find(c => c.op === 'patch').changes.map(c => c.path[0]).sort(), ['ai', 'harmonyAi'])
  assert.deepEqual(calls.filter(c => c.op === 'forget').map(c => c.token), [ref(1)])
  assert.equal(store.hasPendingChanges(), false)
  assert.ok(!JSON.stringify(settings).includes('temporary'))
})

test('switching vaults isolates history and never enables context for a different notebook', async () => {
  const store = await setup()
  const old = ai.chatKey()
  grant = 'b'
  await switchVault('select')
  ai.bind()
  assert.notEqual(ai.chatKey(), old)
  assert.equal(ai.allows('doc'), false)
  ai.controls(body, store.get().ai)
  assert.equal(body.querySelector('[name=doc]').checked, false)
  grant = 'a'
  await switchVault('select')
  ai.bind()
  assert.ok(ai.allows('vault'))
  assert.equal(ai.chatKey(), old)
  activeVault().revoked = true
  assert.equal(ai.allows('doc'), false)
})

test('concurrent whole-section commits serialize, and a failed write can be retried', async () => {
  const store = await setup()
  const gate = Promise.withResolvers()
  onPatch = () => gate.promise
  const first = store.commitSections({ one: { enabled: true } })
  const second = store.commitSections({ two: { enabled: false } })
  await pause()
  assert.equal(calls.length, 1)
  gate.resolve()
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  assert.deepEqual(store.get(), settings)
  assert.equal(settings.one.enabled, true)
  assert.equal(settings.two.enabled, false)
  assert.equal(calls.length, 2)
  onPatch = () => { throw new Error('out of storage') }
  assert.equal(await store.commitSections({ one: { enabled: false } }), false)
  assert.ok(store.getLastError())
  assert.equal(store.get().one.enabled, true)
  assert.equal(settings.one.enabled, true)
  onPatch = null
  assert.equal(await store.commitSections({ one: { enabled: false } }), true)
  assert.equal(store.getLastError(), null)
  assert.equal(settings.one.enabled, false)
  assert.deepEqual(store.get(), settings)
})

test('a Picker switch during secure storage leaves the live account untouched and releases the uncommitted reference', async () => {
  const store = await setup()
  const gate = Promise.withResolvers()
  onStore = () => gate.promise
  const pending = ai.save(config('temporary'), body, store.get().ai, () => assert.fail('stale config applied'))
  await pause()
  assert.deepEqual(calls.map(c => c.op), ['store'])
  grant = 'b'
  await switchVault('select')
  ai.bind()
  gate.resolve()
  await assert.rejects(pending)
  assert.deepEqual(calls.map(c => c.op), ['store', 'forget'])
  assert.equal(calls[1].token, ref(2))
  assert.equal(settings.ai.apiKey, ref(1))
  assert.equal(activeVault().aiKey, ref(1))
  assert.equal(ai.allows('doc'), false)
})
