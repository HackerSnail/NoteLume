// outline-rail-dom.test.mjs —— 悬浮条的 DOM 层：滚动监听目标 / 源码模式收起 / 点击跳转
// 运行：cd src && node tests/outline-rail-dom.test.mjs
//
// 背景（评审意见）：原先滚动监听只认 `e.target.classList.contains('nl-pane')`，
// 而真实滚动容器可能是窗格内部的 `.cm-scroller` / `.editor`——一旦换了容器，
// 当前章节高亮就不跟着走，而且这种「换个容器就失效」在纯函数单测里看不出来。
// 这里用 jsdom 挂一个真的 rail，按三条线钉住：
//   1. 窗格自己滚 → 高亮跟着变
//   2. 窗格内部的子元素滚（模拟 .cm-scroller）→ 也要跟着变
//   3. 窗格外面的元素滚 → 不许变（别把别处的滚动当自己的）
// 外加：源码模式整条收起、切回来再出现；点短横调 jumpTo 的是那一条的 pos。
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
global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
// jsdom 没装 rAF：用 setTimeout 顶替（rail 内部用 rAF 合并滚动 / 尺寸事件）
global.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0)
global.cancelAnimationFrame = (id) => clearTimeout(id)

const { createOutlineRail } = await import('../outline-rail.js')

let pass = 0
let fail = 0
function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      pass++
      console.log('  ok   ' + name)
    })
    .catch((e) => {
      fail++
      console.log('  FAIL ' + name + '\n       ' + (e && e.message ? e.message : e))
    })
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

function rect(x, w, h = 800) {
  return { x, y: 0, left: x, right: x + w, top: 0, bottom: h, width: w, height: h }
}

/**
 * 造一套最小环境：host（定位宿主）> pane（窗格，含 .editor 正文框 + 一个内部滚动层）
 * 几何：host 0..1000、pane 100..900、正文框 200..800、左右内边距 40/30。
 */
function mount(opts = {}) {
  const items = opts.items || [
    { pos: 0, level: 1, text: '第一章' },
    { pos: 100, level: 2, text: '1.1 小节' },
    { pos: 300, level: 2, text: '1.2 小节' },
  ]
  document.body.innerHTML = ''
  const host = document.createElement('div')
  host.className = 'editor-pane'
  const pane = document.createElement('div')
  pane.className = 'nl-pane'
  const content = document.createElement('div')
  content.className = 'editor'
  content.style.paddingLeft = opts.padLeft || '40px'
  content.style.paddingRight = opts.padRight || '30px'
  // 窗格内部再挂一个「滚动层」：源码模式下真正滚的是它
  const inner = document.createElement('div')
  inner.className = 'cm-scroller'
  pane.append(content, inner)
  host.appendChild(pane)
  document.body.appendChild(host)

  host.getBoundingClientRect = () => rect(0, 1000)
  pane.getBoundingClientRect = () => rect(100, 800)
  content.getBoundingClientRect = () => rect(200, 600)
  Object.defineProperty(pane, 'clientHeight', { value: 900, configurable: true })

  let pos = opts.pos || 0 // posAtCoords 的返回值，模拟「视口顶部对应的文档位置」
  let source = !!opts.source
  const jumped = []
  const rail = createOutlineRail({
    host,
    getPaneEl: () => pane,
    getItems: () => items,
    getView: () => (source ? null : { posAtCoords: () => ({ pos }) }),
    jumpTo: (p) => jumped.push(p),
    getSide: () => opts.side || 'left',
    isSourceMode: () => source,
  })
  return {
    rail, host, pane, content, inner, items, jumped,
    setPos: (v) => { pos = v },
    setSource: (v) => { source = v },
  }
}

await t('挂载：条目够多且在几何内 → 显示，短横数量与标题数一致', async () => {
  const m = mount()
  m.rail.sync()
  const rail = document.querySelector('.nl-rail')
  assert.equal(rail.hidden, false, '应显示')
  assert.equal(rail.dataset.side, 'left', '默认左侧')
  assert.equal(document.querySelectorAll('.nl-rail-tick').length, 3)
  assert.equal(document.querySelectorAll('.nl-rail-item').length, 3)
  m.rail.destroy()
})

await t('窗格自己滚 → 当前章节跟着变', async () => {
  const m = mount()
  m.rail.sync()
  assert.equal(document.querySelector('.nl-rail-item.active').textContent, '第一章')
  m.setPos(150)
  m.pane.dispatchEvent(new dom.window.Event('scroll'))
  await tick()
  assert.equal(document.querySelector('.nl-rail-item.active').textContent, '1.1 小节')
  m.rail.destroy()
})

await t('窗格内部子元素滚（模拟 .cm-scroller）→ 也要跟着变', async () => {
  const m = mount()
  m.rail.sync()
  m.setPos(350)
  m.inner.dispatchEvent(new dom.window.Event('scroll'))
  await tick()
  assert.equal(document.querySelector('.nl-rail-item.active').textContent, '1.2 小节')
  m.rail.destroy()
})

await t('窗格外面的元素滚 → 不许跟着变', async () => {
  const m = mount()
  m.rail.sync()
  m.setPos(350)
  const outside = document.createElement('div')
  document.body.appendChild(outside)
  outside.dispatchEvent(new dom.window.Event('scroll'))
  await tick()
  assert.equal(document.querySelector('.nl-rail-item.active').textContent, '第一章', '别处的滚动不该改当前章节')
  m.rail.destroy()
})

await t('源码模式：整条收起；切回来再出现', async () => {
  const m = mount()
  m.rail.sync()
  assert.equal(document.querySelector('.nl-rail').hidden, false)
  m.setSource(true)
  m.rail.sync()
  assert.equal(document.querySelector('.nl-rail').hidden, true, '源码模式应收起')
  assert.equal(document.querySelectorAll('.nl-rail-tick').length, 0, '收起时不该留着短横')
  m.setSource(false)
  m.rail.sync()
  assert.equal(document.querySelector('.nl-rail').hidden, false, '切回来应恢复')
  m.rail.destroy()
})

await t('标题不足两个 / 位置关掉 → 不显示', async () => {
  const one = mount({ items: [{ pos: 0, level: 1, text: '只有一章' }] })
  one.rail.sync()
  assert.equal(document.querySelector('.nl-rail').hidden, true, '一个标题不显示')
  one.rail.destroy()

  const off = mount({ side: 'off' })
  off.rail.sync()
  assert.equal(document.querySelector('.nl-rail').hidden, true, 'off 档不显示')
  off.rail.destroy()
})

await t('点短横：jumpTo 拿到那一条的 pos，且立刻高亮它', async () => {
  const m = mount()
  m.rail.sync()
  const ticks = [...document.querySelectorAll('.nl-rail-tick')]
  ticks[2].click()
  await tick()
  assert.deepEqual(m.jumped, [300], 'jumpTo 应收到第三条的 pos')
  assert.equal(document.querySelector('.nl-rail-tick.active').dataset.i, '2', '点击后立刻高亮该条')
  m.rail.destroy()
})

await t('尺寸变化：走 rAF 后重新定位（左侧贴正文框外沿，留 6px 间距）', async () => {
  const m = mount()
  m.rail.sync()
  const rail = document.querySelector('.nl-rail')
  // 200(正文框左) + 40(左内边距) - 6(间距) - 34(条宽) = 200
  assert.equal(rail.style.left, '200px')
  // 窗格左边界推到 230 → 左侧放不下（200 < 232，正文自身的 40px 内边距也吃完了），
  // 自动换到右侧：800(正文框右) - 30(右内边距) + 6(间距) = 776
  m.host.getBoundingClientRect = () => rect(0, 1000)
  m.pane.getBoundingClientRect = () => rect(230, 800)
  dom.window.dispatchEvent(new dom.window.Event('resize'))
  await tick()
  assert.equal(rail.dataset.side, 'right', '左侧没空间应换右侧')
  assert.equal(rail.style.left, '776px')
  m.rail.destroy()
})

console.log('\n' + (fail ? 'FAILED' : 'OK') + '  ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
