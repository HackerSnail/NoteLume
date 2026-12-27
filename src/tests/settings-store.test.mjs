// 两个独立窗口共用一个持久层，真实 Rust 合并与文件锁另用临时配置文件测试。
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
const dom = new JSDOM('', { url: 'https://test.invalid/' })
globalThis.window = dom.window
globalThis.localStorage = window.localStorage
const { createSettingsStore } = await import('../settings-store.js')

const initial = { appearance: { theme: 'light', size: 12 }, attachments: { folder: 'assets' }, keep: 1 }
let disk = structuredClone(initial)
let hold, fail = false
const writes = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    if (cmd === 'read_settings_json') return structuredClone(disk)
    if (cmd === 'write_settings_json') { disk = structuredClone(args.settings); return }
    assert.equal(cmd, 'patch_settings_json')
    writes.push(structuredClone(args.changes))
    if (hold) await hold.promise
    if (fail) throw new Error('write failed')
    for (const { path, value, remove } of args.changes) {
      let parent = disk
      for (const key of path.slice(0, -1)) parent = parent[key] ??= {}
      if (remove) delete parent[path.at(-1)]
      else parent[path.at(-1)] = value
    }
  },
}
async function openPair() {
  const a = createSettingsStore(), b = createSettingsStore()
  await Promise.all([a.load(), b.load()])
  return [a, b]
}
const [a, b] = await openPair()
assert.equal(a.hasPendingChanges(), false)
a.update({ appearance: { theme: 'dark', size: 12 } })
assert.equal(a.hasPendingChanges(), true)
await a.flush()
assert.equal(a.hasPendingChanges(), false)
b.update({ attachments: { folder: 'media' } })
await b.flush()
assert.equal(disk.appearance.theme, 'dark', 'B 改附件目录不能撤销 A 的主题')
b.update({ appearance: { theme: 'light', size: 16 } })
await b.flush()
assert.deepEqual(disk.appearance, { theme: 'dark', size: 16 })
assert.deepEqual(writes.at(-1), [{ path: ['appearance', 'size'], value: 16 }])
a.update({ list: [1, 2], keep: null, appearance: { theme: 'dark' } })
await a.flush()
assert.deepEqual(disk, { appearance: { theme: 'dark' }, attachments: { folder: 'media' }, keep: null, list: [1, 2] })
const count = writes.length
await a.flush()
assert.equal(writes.length, count, '没有变化不写盘')
hold = Promise.withResolvers()
a.update({ list: [3] })
const first = a.flush()
assert.equal(a.hasPendingChanges(), true, '写入在途时不能安装')
a.update({ list: [4], keep: undefined })
const second = a.flush()
hold.resolve()
hold = null
await Promise.all([first, second])
assert.deepEqual(disk.list, [4])
assert.ok(!Object.hasOwn(disk, 'keep'))
fail = true
a.update({ list: [5] })
assert.equal(await a.flush(), false)
assert.equal(a.hasPendingChanges(), true, '写入失败仍有未保存的设置')
assert.deepEqual(disk.list, [4])
fail = false
assert.equal(await a.flush(), true)
assert.equal(a.hasPendingChanges(), false, '成功重试才能继续安装')
assert.deepEqual(disk.list, [5])

// 设置面板把稀疏配置补成完整默认值。同一组内两个首次修改也应互不覆盖。
disk = {}
const normalizers = { appearance: (v) => ({ theme: 'light', size: 12, ...v }) }
const x = createSettingsStore(normalizers), y = createSettingsStore(normalizers)
await Promise.all([x.load(), y.load()])
x.update({ appearance: { theme: 'dark', size: 12 } })
await x.flush()
y.update({ appearance: { theme: 'light', size: 16 } })
await y.flush()
assert.deepEqual(disk.appearance, { theme: 'dark', size: 16 })

// 空队列的 Promise 尚未清理时，紧接着修改并立即关闭也不能漏掉最后一笔。
const idle = y.flush()
y.update({ attachments: { folder: 'last' } })
await Promise.all([idle, y.flush()])
assert.equal(disk.attachments?.folder, 'last')

delete window.__TAURI_INTERNALS__
localStorage.setItem('nl-settings', JSON.stringify(initial))
const [c, d] = await openPair()
c.update({ appearance: { theme: 'dark', size: 12 } })
d.update({ appearance: { theme: 'light', size: 20 } })
assert.deepEqual(JSON.parse(localStorage.getItem('nl-settings')).appearance, { theme: 'dark', size: 20 })
localStorage.setItem('nl-settings', '{invalid')
const e = createSettingsStore()
await e.load()
e.update({ newValue: 2 })
assert.equal(await e.flush(), false)
assert.equal(localStorage.getItem('nl-settings'), '{invalid')
dom.window.close()
console.log('多实例设置、局部合并、删除、数组、在途更新和失败重试通过')
