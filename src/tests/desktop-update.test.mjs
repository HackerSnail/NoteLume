// 真实更新界面与桥接层，共用一个可暂停的 IPC，用来控制异步保存、下载与安装的交错顺序。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<body><textarea autofocus></textarea></body>', { url: 'https://test.invalid' })
const { window } = dom
const { document } = window
Object.assign(globalThis, { window, document, localStorage: window.localStorage })
window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
localStorage.setItem('nl-lang', 'zh-CN')
const { checkForUpdates, setUpdateGuard, isPreparingUpdate } = await import('../update-manager.js')
const bridge = await import('../tauri-bridge.js')
const { LOCALES, MESSAGES } = await import('../locales/index.js')
const $ = s => document.querySelector(s)
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const action = () => $('.nl-update .primary')
const status = () => $('.nl-update-status').textContent
const later = () => $('.nl-update button:not(.primary)').click()
const offer = { rid: 42, version: '0.3.5', body: '<img src="never-requested"> release' }
const calls = [], dialogs = [], closed = []
let check = () => offer, download, install, write, progress
const count = cmd => calls.filter(x => x === cmd).length
const installs = () => count('install_desktop_update')

await checkForUpdates({ manual: true })
assert.equal($('.nl-update'), null, '纯浏览器不查更新')
window.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  async invoke(cmd, args) {
    calls.push(cmd)
    switch (cmd) {
      case 'check_desktop_update': return check()
      case 'download_desktop_update':
        assert.equal(args.rid, offer.rid)
        progress = args.progress
        return download()
      case 'install_desktop_update':
        assert.equal(args.rid, 43)
        assert.ok($('.nl-update-install[open]'), '最终调用前必须先阻止编辑')
        return install()
      case 'plugin:resources|close': closed.push(args.rid); return
      case 'plugin:dialog|message': dialogs.push(args); return 'Ok'
      case 'backup_write': return write()
      default: throw new Error('Unexpected command ' + cmd)
    }
  },
}
const checkGate = Promise.withResolvers()
check = () => checkGate.promise
const background = checkForUpdates()
await checkForUpdates({ manual: true })
checkGate.resolve(null)
await background
assert.equal(count('check_desktop_update'), 1)
assert.match(dialogs.at(-1).message, /最新/)
check = () => { throw 'managed' }
await checkForUpdates()
assert.equal(dialogs.length, 1, '自动检查不能打扰包管理器用户')
await checkForUpdates({ manual: true })
assert.match(dialogs.at(-1).message, /原安装渠道/)
check = () => { throw new Error('https://example.invalid/?secret=do-not-show') }
await checkForUpdates({ manual: true })
assert.doesNotMatch(dialogs.at(-1).message, /secret|invalid/)

check = () => offer
$('textarea').focus()
await checkForUpdates()
assert.equal(document.activeElement, $('textarea'), '后台发现版本不抢焦点')
assert.equal($('.nl-update img'), null)
assert.equal($('.nl-update-notes').textContent, offer.body)
await checkForUpdates({ manual: true })
assert.equal(document.querySelectorAll('.nl-update').length, 1)
const delayed = Promise.withResolvers()
download = () => delayed.promise
action().click()
action().click()
assert.equal(count('download_desktop_update'), 1)
progress.onmessage({ downloaded: 5, total: 10 })
assert.match(status(), /50%/)
later()
delayed.resolve(43)
await tick()
assert.equal($('.nl-update'), null)
assert.equal(installs(), 0)
assert.deepEqual(closed, [42, 43], '稍后碰上迟到的包，两个资源各释放一次')

await checkForUpdates()
download = () => { throw 'download' }
action().click()
await tick()
assert.match(status(), /签名验证失败/)
assert.ok(!action().disabled)
download = () => 43
action().click()
await tick()
assert.match(status(), /通过签名验证/)
assert.equal(installs(), 0, '验签成功也要用户第二次主动点击')
action().click()
await tick()
assert.equal(installs(), 0, '没有装配保存守卫时禁止安装')
for (const outcome of ['cancelled', 'unsaved', 'settings', 'error.working', () => false]) {
  setUpdateGuard(async () => outcome)
  action().click()
  await tick()
  assert.equal(installs(), 0)
  assert.equal(isPreparingUpdate(), false)
  assert.equal($('dialog'), null)
  assert.ok(!action().disabled)
}

const inFlight = Promise.withResolvers()
write = () => inFlight.promise
const saving = bridge.backupWrite('/vault', 'a.md', 'test')
assert.equal(await bridge.waitForDesktopWork(5), false, '超时不等于已经写完')
await assert.rejects(bridge.installDesktopUpdate(43), reason => reason === 'working')
let changed = false
setUpdateGuard(async () => () => !changed)
action().click()
assert.ok(isPreparingUpdate())
assert.equal(installs(), 0)
changed = true
inFlight.resolve(true)
await saving
await tick()
assert.equal(installs(), 0, '待写任务结束后必须复查期间的输入')
assert.match(status(), /暂停/)

const hold = Promise.withResolvers()
install = () => hold.promise
changed = false
action().click()
action().click()
await tick()
assert.equal(installs(), 1)
assert.ok(isPreparingUpdate())
assert.equal($('.nl-update button:not(.primary)').disabled, true)
const cancel = new window.Event('cancel', { cancelable: true })
$('dialog').dispatchEvent(cancel)
assert.ok(cancel.defaultPrevented)
await assert.rejects(bridge.backupWrite('/vault', 'a.md', 'too late'), /正在安装/)
assert.equal(count('backup_write'), 1)
hold.reject('otherWindows')
await tick()
assert.match(status(), /关闭其他/)
assert.equal($('dialog'), null)
assert.ok(!isPreparingUpdate())
assert.equal(await bridge.backupWrite('/vault', 'a.md', 'after'), true, '安装失败必须解冻')
install = () => { throw 'install' }
action().click()
await tick()
assert.match(status(), /安装未完成/)
assert.equal(installs(), 2)
assert.equal(count('download_desktop_update'), 3, '安装前被拦截可复用已验签的包')
later()
await tick()
assert.deepEqual(closed.slice(2).sort(), [42, 43])

// 保存确认允许继续或取消。所有窗格、画布和速记的身份及编辑代次锁定到同一次确认。
const { reviewWorkspace } = await import('../update-review.js')
const { withSaveLock } = await import('../save-guard.js')
const { toggleDailyCapture, closeDailyCapture } = await import('../daily-capture.js')
let composing = false, version = 0, board = 0, editing = false, closing = false, settingsDirty = false
let flushed = true, saved = true, answer = 'Ok'
const events = []
const editor = { getVersion: () => version, isComposing: () => composing }
const a = { rel: 'note.md', note: {}, dirty: true }
const b = { rel: 'untitled.md', note: {}, dirty: true, scratch: true }
const ctx = new Map([['a', a], ['b', b]])
const panes = { editors: new Map([['a', editor], ['b', { ...editor }]]), ctx }
const workspace = {
  panes,
  blocked: () => closing,
  canvas: { getVersion: () => board, busy: () => editing },
  settings: { flush: async () => flushed, hasPendingChanges: () => settingsDirty },
  async save(id, copy) {
    events.push([id, copy])
    if (saved) ctx.get(id).dirty = false
    return saved
  },
}
const native = window.__TAURI_INTERNALS__.invoke
window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
  if (cmd === 'plugin:dialog|message') return Promise.resolve(answer)
  if (cmd === 'open_daily_note') return Promise.resolve('daily')
  if (cmd === 'save_daily_note') return Promise.resolve(saved)
  return native(cmd, args)
}
const review = () => reviewWorkspace(workspace)
answer = 'Cancel'
assert.equal(await review(), 'cancelled')
assert.deepEqual(events, [])
assert.ok(a.dirty && b.dirty)
answer = 'Ok'
saved = false
assert.equal(await review(), 'unsaved')
assert.deepEqual(events.splice(0), [['a', false]], '首个窗格未能保存即停止')
saved = true
const ready = await review()
assert.deepEqual(events.splice(0), [['a', false], ['b', true]])
assert.ok(ready())
a.dirty = a.removedFromVault = true
const removed = await review()
assert.deepEqual(events.splice(0), [['a', true]], '更新不得重建已删文件')
assert.ok(removed())
for (const key of ['issue', 'draftError']) {
  a.note[key] = 'conflict'
  assert.equal(ready(), false, '有冲突或草稿写入错误不能继续')
  delete a.note[key]
}
const oldNote = a.note
a.note = {}
assert.equal(ready(), false, '同路径同版本重新打开也要重新确认')
a.note = oldNote
version++
assert.equal(ready(), false, '即便刚刚已自动保存也要确认新输入')
const beforeCanvas = await review()
board++
assert.equal(beforeCanvas(), false)
editing = true
assert.equal(await review(), 'error.working')
editing = false
composing = true
assert.equal(await review(), 'error.working')
composing = false
closing = true
assert.equal(await review(), 'error.working')
closing = false
await withSaveLock('save', async () => assert.equal(await review(), 'error.working'))
flushed = false
assert.equal(await review(), 'settings')
flushed = true
const beforeSettings = await review()
settingsDirty = true
assert.equal(beforeSettings(), false)
settingsDirty = false
const beforeDaily = await review()
localStorage.setItem('nl-daily-abs', '/daily')
await toggleDailyCapture()
const ta = $('.nl-daily-ta')
ta.value = 'new input'
ta.dispatchEvent(new window.Event('input'))
assert.equal(beforeDaily(), false)
saved = false
assert.equal(await review(), 'unsaved')
assert.equal(ta.value, 'new input')
saved = true
assert.ok((await review())())
await closeDailyCapture()
window.__TAURI_INTERNALS__.invoke = native

// 画布文本框仍处于编辑状态时，需要先提交到模型。上一笔保存完成不能清掉后续编辑。
const { createCanvasView } = await import('../canvas-view.js')
const mountEl = document.createElement('div')
document.body.append(mountEl)
const writes = [], flags = []
const boardGate = Promise.withResolvers()
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  assert.equal(cmd, 'write_md_file')
  writes.push(JSON.parse(args.content).nodes[0].text)
  if (writes.length === 1) await boardGate.promise
}
const canvas = createCanvasView({ mountEl, getVaultRoot: () => '/vault', onDirty: d => flags.push(d) })
await canvas.newBlank('board.canvas')
assert.equal(canvas.busy(), true)
$('.cv-edit').value = 'first'
canvas.commitEdit()
assert.equal(canvas.busy(), false)
const savingBoard = canvas.save()
$('.cv-node-body').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
$('.cv-edit').value = 'second'
canvas.commitEdit()
boardGate.resolve()
assert.equal(await savingBoard, false)
assert.equal(canvas.isDirty(), true)
assert.equal(flags.at(-1), true)
assert.equal(await canvas.save(), true)
assert.equal(canvas.isDirty(), false)
assert.deepEqual(writes, ['first', 'second'])
canvas.destroy()
window.__TAURI_INTERNALS__.invoke = native

const keys = Object.keys(MESSAGES['zh-CN']).filter(k => k.startsWith('update.'))
for (const { id } of LOCALES) {
  for (const key of keys) assert.ok(MESSAGES[id][key], id + ' missing ' + key)
}
const capabilities = JSON.parse(readFileSync(new URL('../../src-tauri/capabilities/default.json', import.meta.url)))
assert.ok(!capabilities.permissions.some(s => /^(updater|process):/.test(s)), '网页无直接安装或重启权限')
dom.window.close()
console.log('更新确认、取消、错误脱敏、晚到下载、在途写入、复核和解冻通过')
