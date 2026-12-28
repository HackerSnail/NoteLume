import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pluginRuntime } from '../plugin-runtime.js'
import { pluginEffects, registrations, snapshot } from '../plugin-host.js'

const source = readFileSync(new URL('../../../examples/notelume-plugins/hello/main.js', import.meta.url), 'utf8')
const selection = { from: 3, to: 7 }
const doc = { text: 'hello world', ...selection, selected: 'ello', size: 13 }
const init = { op: 'init', doc, id: 'hello', name: 'Hello', nodes: ['doc', 'text'], marks: ['strong'] }

test('repository hello package registers its command, shortcut and lifecycle events in QuickJS', async t => {
  const vm = await pluginRuntime(source)
  t.after(() => vm.dispose())
  const result = vm.execute(init)
  const occupied = [{ id: 'editor.foldSection', defaultKey: 'Mod-Shift-h' }]
  const { commands, hooks } = registrations(result, occupied, {})
  assert.equal(commands[0].name, '插入当前时间')
  assert.equal(commands[1].conflict, true)
  assert.equal(commands[1].defaultKey, undefined)
  assert.deepEqual([...hooks], ['onFileOpen', 'onSave', 'onDocChange'])
  const transaction = pluginEffects(vm.execute({ ...commands[0], doc }), selection, true).insert
  assert.match(transaction.text, /\d/)
  assert.equal(transaction.from, 3)
  assert.equal(transaction.to, 3)
  const messages = pluginEffects(vm.execute({ ...commands[1], doc }), selection, true)
  assert.match(messages.status, /13$/)
  assert.match(messages.alert, /Hello/)
  assert.deepEqual(vm.execute({ op: 'onSave', path: 'a.md', content: '123' }), { effects: [] })
})

test('the isolated realm has no host functions, DOM, Tauri bridge, network or device storage', async t => {
  const vm = await pluginRuntime('export default {commands:{test(c){' +
    'const fields=["fetch","XMLHttpRequest","WebSocket","localStorage","document","process","require","__TAURI_INTERNALS__","postMessage","Worker","WebAssembly"];' +
    'c.setStatus(JSON.stringify(fields.filter(k=>globalThis[k] || window[k])));' +
    'const s=c.state; c.dispatch(s.tr.insertText(s.doc.textBetween(s.selection.from,s.selection.to).toUpperCase()))}}}')
  t.after(() => vm.dispose())
  const actions = registrations(vm.execute(init), [], {}).commands
  const effects = pluginEffects(vm.execute({ ...actions[0], doc }), selection, true)
  assert.equal(effects.status, '[]')
  assert.deepEqual(effects.insert, { from: 3, to: 7, text: 'ELLO' })
})

test('untrusted registration, attempts to write outside a selection or from a hook and oversized effects are rejected', () => {
  const effect = { kind: 'insert', ...selection, text: 'abc' }
  for (const item of [{ ...effect, from: 1 }, { ...effect, to: 100 }, { kind: 'open', text: '/' },
    { ...effect, text: 'x'.repeat(65537) }, { ...effect, text: '\0' }]) {
    assert.throws(() => pluginEffects({ effects: [item] }, selection, true))
  }
  assert.throws(() => pluginEffects({ effects: [effect, effect] }, selection, true))
  assert.throws(() => pluginEffects({ effects: [effect] }, selection, false))
  assert.throws(() => registrations({ commands: ['fake\nmenu'], hooks: [], keys: [] }, [], {}))
  assert.throws(() => registrations({ commands: [], hooks: [], keys: ['z'] }, [], {}))
  assert.deepEqual(registrations({ commands: [], hooks: [], keys: ['Mod-Shift-h'] }, [], {}).commands[0].defaultKey, 'Mod-Shift-h')
  const input = { content: { size: 2e6 }, textBetween: (a, b) => '字'.repeat(b - a) }
  assert.equal(snapshot(input, { from: 1, to: 2e6 }).selected.length, 128 * 1024)
  assert.equal(snapshot(input).truncated, true)
})

test('a non-returning package is interrupted and package imports have no loader', async () => {
  await assert.rejects(pluginRuntime('while (true) {} export default {}', 40), /plugin_timeout/)
  await assert.rejects(pluginRuntime('import value from "other"; export default value'), /plugin_failed/)
  await assert.rejects(pluginRuntime('x'.repeat(384 * 1024 + 1)), /too_large/)
})
