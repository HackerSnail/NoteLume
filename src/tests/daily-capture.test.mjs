// 临时 DOM + 真实桥接层。文件系统的排他创建和冲突校验另由 Rust 临时目录测试覆盖。
import { JSDOM } from 'jsdom'
import assert from 'node:assert/strict'

const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://test.invalid/' })
for (const k of ['window', 'document', 'localStorage', 'HTMLElement', 'Element', 'Event', 'navigator']) {
  Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true })
}
localStorage.setItem('nl-lang', 'en-US')
localStorage.setItem('nl-daily-abs', 'A')
const writes = [], messages = []
let failRead = true, failWrite = false, hold, original, conflict = false
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    switch (cmd) {
      case 'read_md_file':
      case 'open_daily_note':
        if (failRead) throw new Error('invalid UTF-8')
        return original ?? 'original ' + args.vaultRoot
      case 'write_md_file':
      case 'save_daily_note':
        writes.push(args)
        if (failWrite) throw new Error('disk full')
        if (hold) await hold.promise
        return !conflict
      case 'plugin:dialog|message':
        messages.push(args.message)
        return 'Ok'
      case 'plugin:dialog|open':
        return 'B'
      default: throw new Error('Unexpected command ' + cmd)
    }
  },
}
const daily = await import('../daily-capture.js')
const edit = (value) => {
  const ta = document.querySelector('.nl-daily-ta')
  ta.value = value
  ta.dispatchEvent(new Event('input'))
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

await daily.toggleDailyCapture()
assert.equal(writes.length, 0, '读取失败不能请求写入模板')
assert.equal(daily.isDailyCaptureOpen(), false)
assert.match(messages.at(-1), /invalid UTF-8/)
failRead = false
await daily.toggleDailyCapture()
await daily.closeDailyCapture()
assert.equal(writes.length, 0, '只看不改不写盘')

await daily.toggleDailyCapture()
edit('first')
localStorage.setItem('nl-daily-abs', 'B')
hold = Promise.withResolvers()
const saving = daily.flushDailyCapture()
await tick()
assert.equal(writes[0].vaultRoot, 'A', '写回打开时的目录')
assert.equal(writes[0].expected, 'original A')
edit('second')
const closing = daily.closeDailyCapture()
assert.ok(daily.isDailyCaptureOpen(), '写盘途中不能提前关闭')
hold.resolve()
hold = null
await Promise.all([saving, closing])
assert.deepEqual(writes.map((w) => [w.vaultRoot, w.content, w.expected]), [
  ['A', 'first', 'original A'], ['A', 'second', 'first'],
])
assert.equal(daily.isDailyCaptureOpen(), false)

localStorage.setItem('nl-daily-abs', 'A')
await daily.toggleDailyCapture()
edit('keep me')
failWrite = true
assert.equal(await daily.closeDailyCapture(), false)
assert.ok(daily.isDailyCaptureOpen())
assert.equal(document.querySelector('.nl-daily-ta').value, 'keep me')
assert.match(document.querySelector('.nl-daily-status').textContent, /disk full/)
failWrite = false
const changing = daily.configureDailyCapture()
await tick()
document.querySelector('.nl-prompt-btn.primary').click()
await changing
assert.equal(writes.at(-1).vaultRoot, 'A')
assert.equal(writes.at(-1).content, 'keep me')
assert.equal(localStorage.getItem('nl-daily-abs'), 'B')
assert.equal(document.querySelector('.nl-daily-ta').value, 'original B')
await daily.closeDailyCapture()
const previous = writes.length
original = '\ufeffone\r\ntwo\r\n'
await daily.toggleDailyCapture()
await daily.closeDailyCapture()
assert.equal(writes.length, previous, '只读查看时不得因 textarea 自动规范换行而重写文件')
await daily.toggleDailyCapture()
edit('\ufeffone\ntwo\nthree\n')
conflict = true
assert.equal(await daily.closeDailyCapture(), false)
assert.equal(writes.at(-1).expected, original)
assert.equal(writes.at(-1).content, original + 'three\r\n')
assert.ok(daily.isDailyCaptureOpen())
assert.equal(document.querySelector('.nl-daily-ta').value, '\ufeffone\ntwo\nthree\n')
document.querySelector('.nl-daily-head .nl-ks-btn').click()
await tick()
assert.equal(daily.isDailyCaptureOpen(), false, '冲突允许明确确认后放弃草稿')
dom.window.close()
console.log('今日速记读取、在途编辑、关窗、失败重试和切目录通过')
