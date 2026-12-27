// 用真实加载器和授权对话框，只替换 Tauri 文件 I/O 及 Blob 模块执行。
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
const dom = new JSDOM('<body><div id="panel"></div></body>', { url: 'https://test.invalid/' })
for (const k of ['window', 'document', 'localStorage', 'HTMLElement', 'Element', 'Event', 'navigator']) {
  Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true })
}
localStorage.setItem('nl-lang', 'en-US')
localStorage.setItem('nl-plugin-consent', JSON.stringify({ hello: { perms: [] } }))
const { createPluginManager } = await import('../plugin-loader.js')
const { parseAndValidateManifest } = await import('../plugin-manifest.js')
const starts = [], opened = [], saved = [], imports = []
let root = 'A', code = 'old', version = '1', base = '.notelume-plugins'
let holdList, holdModule, lastCtx
const manifest = () => JSON.stringify({ id: 'hello', name: 'Hello', version })
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    if (cmd === 'list_plugins') {
      if (holdList) await holdList.promise
      return { packages: [{ dirName: 'hello', baseDir: base, manifestRaw: manifest(), mainExists: true }] }
    }
    assert.equal(cmd, 'read_plugin')
    return { source: code, scope: [args.vaultRoot, base, 'hello'].join('/'), fingerprint: manifest() + code }
  },
}
const manager = createPluginManager({
  getVaultRoot: () => root,
  getView: () => ({ state: { plugins: [] } }),
  setStatus: () => {},
  panelEl: document.querySelector('#panel'),
  importModule: async (src) => {
    imports.push(src)
    if (holdModule) await holdModule.promise
    return { default: {
      onInit(ctx) { starts.push(src); lastCtx = ctx },
      onFileOpen(path) { opened.push(path) },
      onSave(path) { saved.push(path) },
    } }
  },
})
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const dialog = () => document.querySelector('.nl-consent-overlay')
async function decide(choice) {
  await tick()
  assert.ok(dialog(), '首次、换库、换包和更新后须重新授权')
  assert.ok(dialog().textContent.includes(root))
  dialog().querySelector(choice ? '.primary' : 'button:not(.primary)').click()
}

const initial = manager.reload()
await decide(true)
await initial
assert.deepEqual(starts, ['old'])
await manager.reload()
assert.equal(dialog(), null)
assert.deepEqual(starts, ['old', 'old'])
const previousCtx = lastCtx
root = 'B'
manager.fireFileOpen('private.md', 'text', root)
assert.deepEqual(opened, [])
const second = manager.reload()
await decide(false)
await second
assert.deepEqual(starts, ['old', 'old'])
assert.throws(() => previousCtx.state, '旧窗口上下文失效')
const grant = manager.regrant('hello')
await decide(true)
await grant
assert.equal(starts.length, 3)
manager.fireSave('other.md', 'text', 'A')
manager.fireSave('this.md', 'text', 'B')
assert.deepEqual(saved, ['this.md'])

code = 'new'
const changed = manager.reload()
await decide(true)
code = 'changed after approval'
await changed
assert.equal(imports.at(-1), 'new', '必须执行授权页面对应的那份源码')
const updated = manager.reload()
await decide(true)
await updated
version = '2'
const newer = manager.reload()
await decide(true)
await newer
base = 'notelume-plugins'
const moved = manager.reload()
await tick()
assert.ok(dialog())
root = 'C'
const current = manager.reload()
await decide(true)
await Promise.all([moved, current])
assert.equal(dialog(), null, '切库时旧同意框必须消失')

const count = starts.length
holdList = Promise.withResolvers()
const slowList = manager.reload()
root = null
await manager.reload()
holdList.resolve()
holdList = null
await slowList
assert.equal(starts.length, count)
assert.equal(dialog(), null)
root = 'C'
holdModule = Promise.withResolvers()
const slowImport = manager.reload()
await tick()
root = null
await manager.reload()
holdModule.resolve()
holdModule = null
await slowImport
assert.equal(starts.length, count, '已过期的 import 不能注册钩子或执行 onInit')
for (const main of ['../main.js', '/main.js', 'a/../main.js', 'C:\\main.js', 'a//main.js']) {
  assert.equal(parseAndValidateManifest(JSON.stringify({ id: 'hello', name: 'Hello', main }), 'hello').ok, false)
}
dom.window.close()
console.log('插件跨库授权、代码快照、拒绝、重授和过期回调通过')
