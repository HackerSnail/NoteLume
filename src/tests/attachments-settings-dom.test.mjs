// attachments-settings-dom.test.mjs —— 设置页「附件」区块：存档目录与忽略名单（jsdom 真面板）
// 运行：cd src && node tests/attachments-settings-dom.test.mjs
//
// 为什么单开一条：评审 2026-12-09 的两条意见落在设置页上 ——
//   第 2 条：目录里的空白要换成 `-`（写进 md 的是裸链接，带空格 markdown-it 整条不解析），
//           且回显必须是规范化后的值，用户才看得见自己填的东西变成了什么；
//   第 5 条：扫描面板的「忽略此文件」说「可在设置里恢复」，此前设置页根本没有这个入口 ——
//           等于给了张空头支票，这里把它钉住。
//
// 期望文案一律用 t() 现算，不写死某语言的句子（同 attachment-cleanup-dom 的口径）。

import assert from 'node:assert'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
global.window = dom.window
global.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
global.localStorage = dom.window.localStorage
global.HTMLElement = dom.window.HTMLElement
global.Element = dom.window.Element
global.Event = dom.window.Event
// 设置面板读主题变量现值（颜色行的「重置」要判断有没有落过行内值）会走 getComputedStyle，
// jsdom 不把它挂到 global 上，得显式搬过来
global.getComputedStyle = dom.window.getComputedStyle
// 面板在渲染时用了 rAF 做一次重排（jsdom 没有实现），给个同步替身
global.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0)
global.cancelAnimationFrame = (id) => clearTimeout(id)
localStorage.setItem('nl-lang', 'en-US')

const { createAppearanceSettings, DEFAULT_APPEARANCE } = await import('../appearance-settings.js')
const { t } = await import('../i18n.js')

let pass = 0
let fail = 0
let queue = Promise.resolve()
function group(name) {
  queue = queue.then(() => console.log(name))
}
function checkAsync(name, fn) {
  queue = queue.then(async () => {
    try {
      await fn()
      pass++
      console.log('  ok   ' + name)
    } catch (e) {
      fail++
      console.log('  FAIL ' + name + '\n       ' + ((e && e.message) || e))
    }
  })
}
const flush = () => new Promise((r) => setTimeout(r, 0))

/** 建一个设置面板 + 记录桩收到的调用。开工前先清残留模态（同 attachment-cleanup-dom 的理由）。 */
function makePanel(over = {}) {
  document.querySelectorAll('.nl-ap-overlay').forEach((n) => n.remove())
  const calls = { patches: [], applied: [] }
  const attachments = { folder: '', showDeleteLog: true, ignored: [], ...(over.attachments || {}) }
  const panel = createAppearanceSettings({
    getAppearance: () => ({ ...DEFAULT_APPEARANCE }),
    apply: (next) => { calls.applied.push(next) },
    flush: () => {},
    setStatus: () => {},
    getFeatures: () => ({}),
    setFeature: () => {},
    getRailSide: () => 'left',
    setRailSide: () => {},
    getAttachments: () => attachments,
    setAttachments: (patch) => {
      calls.patches.push(patch)
      Object.assign(attachments, patch)
    },
  })
  return { panel, calls, attachments }
}

const bodyText = () => {
  const el = document.querySelector('.nl-ap-body')
  return el ? el.textContent : ''
}
const rowByLabel = (text) =>
  Array.from(document.querySelectorAll('.nl-ap-body .nl-ap-row')).find(
    (r) => r.querySelector('.nl-ap-label') && r.querySelector('.nl-ap-label').textContent === text,
  )
const folderInput = () => document.querySelector('input[aria-label="' + t('ap.attachFolder') + '"]')
const btnByText = (text) =>
  Array.from(document.querySelectorAll('.nl-ks-btn')).find((b) => b.textContent.trim() === text)

group('附件存档目录（评审第 2 条）')
checkAsync('填了带空格的目录：回显规范化后的值，只把规范化结果写进设置', async () => {
  const { panel, calls, attachments } = makePanel()
  panel.open()
  const input = folderInput()
  assert.ok(input, '目录输入框按 aria-label 找得到')
  input.value = '我的 附件/sub dir'
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  await flush()
  assert.equal(input.value, '我的-附件/sub-dir', '回显是规范化后的值（用户看得见变成了什么）')
  assert.deepEqual(calls.patches, [{ folder: '我的-附件/sub-dir' }], '报给 main.js 的是规范化结果')
  assert.equal(attachments.folder, '我的-附件/sub-dir')
  panel.close()
})

checkAsync('非法目录：出提示且一个字都不写进设置', async () => {
  const { panel, calls, attachments } = makePanel()
  panel.open()
  const input = folderInput()
  input.value = 'C:\\Users\\me\\pics'
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  await flush()
  assert.deepEqual(calls.patches, [], '非法值不落盘：' + JSON.stringify(calls.patches))
  assert.equal(attachments.folder, '', '设置没变')
  assert.ok(bodyText().includes(t('ap.attachFolderBad')), '给一句提示：' + bodyText())
  panel.close()
})

checkAsync('留空 = 维持现状（文档同级 assets/）', async () => {
  const { panel, calls, attachments } = makePanel({ attachments: { folder: 'old-dir' } })
  panel.open()
  const input = folderInput()
  assert.equal(input.value, 'old-dir', '打开时显示当前值')
  input.value = '   '
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  await flush()
  assert.deepEqual(calls.patches, [{ folder: '' }], '清空就是回到默认')
  assert.equal(attachments.folder, '')
  panel.close()
})

group('忽略名单的恢复入口（评审第 5 条）')
checkAsync('显示已忽略条数，「全部恢复」清空名单并置灰自己', async () => {
  const { panel, calls, attachments } = makePanel({
    attachments: { ignored: ['assets/a.png', 'assets/b.png'] },
  })
  panel.open()
  const row = rowByLabel(t('ap.attachIgnored'))
  assert.ok(row, '设置页有「已忽略的附件」这一行：' + bodyText())
  assert.equal(row.querySelector('.nl-ap-val').textContent, '2', '先显示条数')
  const btn = btnByText(t('ap.attachIgnoredRestore'))
  assert.ok(btn, '有「全部恢复」按钮')
  assert.equal(btn.disabled, false)
  btn.click()
  await flush()
  assert.deepEqual(calls.patches, [{ ignored: [] }], '传整份空名单（不做增量合并）')
  assert.deepEqual(attachments.ignored, [])
  assert.equal(row.querySelector('.nl-ap-val').textContent, '0', '计数归零')
  assert.equal(btn.disabled, true, '没有可恢复的项时按钮置灰')
  panel.close()
})

checkAsync('没有忽略项时按钮一开始就是灰的（不给人按了没反应的按钮）', async () => {
  const { panel } = makePanel()
  panel.open()
  const btn = btnByText(t('ap.attachIgnoredRestore'))
  assert.ok(btn)
  assert.equal(btn.disabled, true)
  assert.equal(rowByLabel(t('ap.attachIgnored')).querySelector('.nl-ap-val').textContent, '0')
  panel.close()
})

await queue
console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
