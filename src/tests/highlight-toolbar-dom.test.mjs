// highlight-toolbar-dom.test.mjs —— 选区高亮条「自选色」交互（jsdom 真工具栏）
// 运行：cd src && node tests/highlight-toolbar-dom.test.mjs
//
// 用户口径：点自选色按钮先出常用色调色板，面板里的色块点一下直接用；
// 「自制颜色…」才唤起原生取色框（input[type=color]），不再一点就弹系统颜色框。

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
global.KeyboardEvent = dom.window.KeyboardEvent
global.MouseEvent = dom.window.MouseEvent
localStorage.setItem('nl-lang', 'en-US')

const { createHighlightToolbar, HL_CUSTOM_PALETTE } = await import('../highlight-toolbar.js')
const { t } = await import('../i18n.js')

let pass = 0
let fail = 0
let queue = Promise.resolve()
function test(name, fn) {
  queue = queue.then(async () => {
    try {
      await fn()
      pass++
      console.log('  ok   ' + name)
    } catch (e) {
      fail++
      console.log('  FAIL ' + name + '\n       ' + ((e && e.stack) || e))
    }
  })
}

const RECT = { left: 120, top: 260, right: 200, bottom: 284, width: 80, height: 24 }

function setup(over = {}) {
  document.body.innerHTML = ''
  const pane = document.createElement('div')
  pane.className = 'editor-pane'
  document.body.appendChild(pane)
  const calls = { colors: [], cleared: 0 }
  let state = over.state || { rect: RECT, has: false, color: null }
  const bar = createHighlightToolbar({
    paneEl: pane,
    readState: () => state,
    applyColor: (c) => { calls.colors.push(c) },
    clear: () => { calls.cleared++ },
  })
  bar.sync()
  const barEl = pane.querySelector('.nl-hl-bar')
  const customBtn = barEl.querySelector('.nl-hl-custom-btn')
  const nativeInput = barEl.querySelector('input.nl-hl-custom[type="color"]')
  let nativeClicks = 0
  nativeInput.click = () => { nativeClicks++ }
  const pop = () => document.querySelector('.nl-hl-pop')
  const open = () => customBtn.click()
  return {
    bar,
    barEl,
    customBtn,
    nativeInput,
    pop,
    open,
    calls,
    nativeClicks: () => nativeClicks,
    setState: (s) => { state = s },
  }
}

const keydownEsc = () => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
const pointerDownOn = (el) => el.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))

test('自选色按钮：只开调色板，不当场唤起原生取色框', () => {
  const { barEl, customBtn, pop, open, nativeClicks } = setup()
  assert.ok(barEl.classList.contains('show'), '选区高亮条应显示')
  assert.ok(customBtn, '应有自选色按钮')
  assert.strictEqual(pop(), null, '未点之前不该有调色板')
  open()
  const p = pop()
  assert.ok(p && !p.hidden && p.parentNode === document.body, '调色板应挂到 body 并显示')
  assert.strictEqual(nativeClicks(), 0, '开面板本身不该触发原生取色框')
  assert.strictEqual(p.querySelectorAll('.nl-hl-pop-swatch').length, HL_CUSTOM_PALETTE.length)
})

test('点面板里的常用色：直接上色并收起面板，不碰原生取色框', () => {
  const { pop, open, calls, nativeClicks } = setup()
  open()
  const swatches = pop().querySelectorAll('.nl-hl-pop-swatch')
  swatches[3].click()
  assert.deepStrictEqual(calls.colors, [HL_CUSTOM_PALETTE[3]])
  assert.strictEqual(pop().hidden, true, '选完应收起面板')
  assert.strictEqual(nativeClicks(), 0)
})

test('只有点「自制颜色…」才唤起原生取色框，选完色才上色', () => {
  const { pop, open, calls, nativeClicks, nativeInput } = setup()
  open()
  const custom = pop().querySelector('.nl-hl-pop-custom')
  assert.ok(custom, '面板里应有自制颜色入口')
  assert.ok(custom.textContent.includes(t('hl.customPick')), '入口文案走词条')
  custom.click()
  assert.strictEqual(nativeClicks(), 1, '点自制颜色才唤起原生取色框')
  assert.deepStrictEqual(calls.colors, [], '取色框还没选色，不该上色')
  assert.strictEqual(pop().hidden, false, '取色框没选完前面板先留着')
  nativeInput.value = '#123abc'
  nativeInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  assert.deepStrictEqual(calls.colors, ['#123abc'])
  assert.strictEqual(pop().hidden, true)
})

test('面板开合：再点按钮 / 点外面 / Esc 都只收面板，工具条还留着', () => {
  const { barEl, customBtn, pop, open } = setup()
  open()
  customBtn.click()
  assert.strictEqual(pop().hidden, true, '再点按钮收起')
  open()
  pointerDownOn(document.body)
  assert.strictEqual(pop().hidden, true, '点外面收起')
  open()
  keydownEsc()
  assert.strictEqual(pop().hidden, true, 'Esc 先收面板')
  assert.ok(barEl.classList.contains('show'), 'Esc 第一下不关工具条')
  open()
  pointerDownOn(pop()) // 面板内部按下不该把面板收了
  assert.strictEqual(pop().hidden, false, '面板内部点击不收')
})

test('当前是自定义 hex：按钮色点跟着显示，面板里同色块点亮；预设名不算', () => {
  const { bar, customBtn, pop, open, setState } = setup()
  setState({ rect: RECT, has: true, color: '#2196f3' })
  bar.sync()
  const dot = customBtn.querySelector('.nl-hl-custom-dot')
  assert.ok(dot.style.background, '色点应显示当前自定义色')
  open()
  const active = [...pop().querySelectorAll('.nl-hl-pop-swatch.active')]
  assert.deepStrictEqual(active.map((b) => b.dataset.hex), ['#2196f3'])

  setState({ rect: RECT, has: true, color: 'yellow' })
  bar.sync()
  assert.strictEqual(dot.style.background, '', '预设色时色点回落彩虹渐变')
  assert.strictEqual(pop().querySelectorAll('.nl-hl-pop-swatch.active').length, 0, '预设名不点亮调色板色块')
})

queue.then(() => {
  console.log(`结果：${pass} passed, ${fail} failed`)
  if (fail) process.exit(1)
})