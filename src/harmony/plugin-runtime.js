// This entire module is bundled into a worker, never into the editor realm.
// QuickJS receives strings and its own objects. No native functions, DOM,
// Tauri handles, filesystem or module loader are installed in the guest.
import variant from '@jitl/quickjs-singlefile-browser-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'

const bootstrap = String.raw`
(() => {
  'use strict'
  let plugin, ctx, state, effects, commands = new Map(), keys = new Map()
  const inputRules = []
  let loading = false
  const emit = (kind, value) => {
    if (effects && effects.length < 8) effects.push({ kind, text: String(value).slice(0, 512) })
  }
  const nothing = () => {}
  globalThis.console = Object.freeze({ log: nothing, info: nothing, warn: nothing, error: nothing, debug: nothing })
  globalThis.window = Object.freeze({ alert: text => emit('alert', text) })
  const add = (map, name, fn) => {
    if (!loading || typeof name !== 'string' || typeof fn !== 'function' || map.size >= 32) throw new Error('registration')
    map.set(name, fn)
  }
  const unsupported = () => { throw new Error('unsupported') }
  function doc(data) {
    return { content: { size: data.size }, textContent: data.text, truncated: data.truncated,
      textBetween(from, to) {
        if (from === data.from && to === data.to) return data.selected
        if (from === 0 && to === data.size) return data.text
        return unsupported()
      } }
  }
  const transaction = () => ({
    insertText(text, from, to) {
      this.action = { kind: 'insert', text: String(text),
        from: from === undefined ? state.selection.from : from,
        to: to === undefined ? (from === undefined ? state.selection.to : from) : to }
      return this
    },
    deleteSelection() { return this.insertText('') },
    scrollIntoView() { return this }
  })
  const dispatch = tr => {
    if (!tr?.action || !effects || effects.length >= 8) throw new Error('dispatch')
    effects.push(tr.action)
  }
  const view = { get state() { return state }, dispatch }
  const schema = { nodes: {}, marks: {} }
  return (json, mod) => {
    const job = JSON.parse(json)
    effects = []
    const input = job.doc
    if (input) state = {
      doc: doc(input),
      selection: { from: input.from, to: input.to, empty: input.from === input.to },
      get tr() { return transaction() },
    }
    let result = {}
    if (job.op === 'init') {
      schema.nodes = Object.fromEntries(job.nodes.map(name => [name, { name }]))
      schema.marks = Object.fromEntries(job.marks.map(name => [name, { name }]))
      plugin = typeof mod.default === 'function' ? mod.default() : mod.default
      if (!plugin || typeof plugin !== 'object') throw new Error('default')
      ctx = {
        id: job.id, name: job.name, get state() { return state }, view, schema, dispatch,
        setStatus: text => emit('status', text),
        registerCommand: (name, fn) => add(commands, name, fn),
        registerKeymap: (name, fn) => add(keys, name, fn),
        registerInputRule(fn) {
          if (!loading || typeof fn !== 'function' || inputRules.length >= 32) throw new Error('registration')
          inputRules.push(fn)
        },
        // The desktop also keeps the schema immutable. Do not reject the
        // entire package just because it optionally registers these hooks.
        registerNodeSpec: nothing, registerMarkSpec: nothing
      }
      loading = true
      plugin.onInit?.(ctx)
      for (const [name, fn] of Object.entries(plugin.commands || {})) add(commands, name, fn)
      for (const [name, fn] of Object.entries(plugin.keymap || {})) add(keys, name, fn)
      loading = false
      plugin.onEditorReady?.(view, schema)
      result.commands = Array.from(commands.keys())
      result.keys = Array.from(keys.keys())
      result.hooks = ['onFileOpen','onSave','onDocChange'].filter(name => typeof plugin[name] === 'function')
      if (inputRules.length) result.hooks.push('inputRule')
    } else if (job.op === 'inputRule') {
      for (const fn of inputRules) {
        if (fn(view, input.from, input.to, job.text) === true) break
        effects = []
      }
    } else if (job.op === 'command') {
      commands.get(job.name)(ctx)
    } else if (job.op === 'key') {
      keys.get(job.name)(state, dispatch, view)
    } else if (job.op === 'onDocChange') {
      plugin.onDocChange(state.doc, doc(job.previous))
    } else if (job.op === 'onFileOpen' || job.op === 'onSave') {
      plugin[job.op](job.path, job.content)
    }
    result.effects = effects
    effects = null
    return JSON.stringify(result)
  }
})()
`

export async function pluginRuntime(source, budget = 150) {
  if (typeof source !== 'string' || source.length > 384 * 1024) throw Error('too_large')
  const module = await newQuickJSWASMModuleFromVariant(variant)
  const runtime = module.newRuntime()
  runtime.setMemoryLimit(16 * 1024 * 1024)
  runtime.setMaxStackSize(384 * 1024)
  let deadline = 0
  const now = () => performance.now()
  runtime.setInterruptHandler(() => now() > deadline)
  const vm = runtime.newContext()
  let handle, namespace, closed = false
  function take(result) {
    // Do not dump an arbitrary guest object. Accessors, coercion and
    // serialization all stay inside the VM's memory and execution budget.
    if (!result.error) return result.value
    result.error.dispose()
    throw Error(now() >= deadline ? 'plugin_timeout' : 'plugin_failed')
  }
  function dispose() {
    if (closed) return
    closed = true
    namespace?.dispose()
    handle?.dispose()
    vm.dispose()
    runtime.dispose()
  }
  try {
    deadline = now() + budget
    handle = take(vm.evalCode(bootstrap, 'editor.js', { type: 'global' }))
    namespace = take(vm.evalCode(source, 'plugin.mjs', { type: 'module' }))
  } catch (e) { dispose(); throw e }
  return {
    dispose,
    execute(job) {
      if (closed) throw Error('stale')
      const raw = JSON.stringify(job)
      if (raw.length > 2 * 1024 * 1024) throw Error('too_large')
      deadline = now() + budget
      const input = vm.newString(raw)
      let answer
      try {
        answer = take(vm.callFunction(handle, vm.undefined, input, namespace))
        if (vm.typeof(answer) !== 'string') throw Error('plugin_failed')
        const output = vm.getString(answer)
        if (output.length > 96 * 1024) throw Error('too_large')
        return JSON.parse(output)
      } finally {
        answer?.dispose()
        input.dispose()
      }
    },
  }
}
