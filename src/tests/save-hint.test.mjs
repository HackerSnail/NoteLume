// save-hint.test.mjs —— 临时文档改名后的「保存到正式位置」提示
// 运行：cd src && node tests/save-hint.test.mjs
//
// 老师 2026-12-05 拍的口径：轻一点的做法是改名后给一条可点的提示，用户点才动。
// 这里钉住四件事：常驻与否 / 连点只走一次 / 成功才收（取消或失败要留着）/ 销毁后不再回调。
import assert from 'node:assert'
import { JSDOM } from 'jsdom'
import { createSaveHint } from '../save-hint.js'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
const doc = dom.window.document

// 每组用全新元素：控制器把监听挂在元素上，复用同一个元素会让前几组的控制器一起响应
// （第一版就是这么红的：连点用例里上一组 finally 把 disabled 改回了 false）
function mount(onSave) {
  doc.body.innerHTML = ''
  const el = doc.createElement('button')
  el.hidden = true
  doc.body.appendChild(el)
  const ctl = createSaveHint({ el, onSave })
  return { el, ctl }
}
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
const tick = () => new Promise((r) => setTimeout(r, 0))

let n = 0
const ok = (name) => { n++; console.log('  ok ' + n + ' — ' + name) }

// 1. 初始不可见（由 HTML 的 hidden 决定，控制器不改动）
{
  const { el } = mount(async () => true)
  assert.equal(el.hidden, true)
  ok('初始隐藏，改名之前不出现')
}

// 2. show 幂等 + hide 幂等
{
  const { el, ctl } = mount(async () => true)
  ctl.show()
  assert.equal(el.hidden, false)
  ctl.show()
  assert.equal(el.hidden, false)
  assert.equal(ctl.visible(), true)
  ctl.hide()
  ctl.hide()
  assert.equal(el.hidden, true)
  assert.equal(ctl.visible(), false)
  ok('show / hide 都是幂等的')
}

// 3. 点击触发另存为，成功（返回 true）后自己收起来
{
  let calls = 0
  const { el, ctl } = mount(async () => { calls++; return true })
  ctl.show()
  click(el)
  await tick()
  assert.equal(calls, 1)
  assert.equal(el.hidden, true)
  ok('点一下走一次另存为，成功后提示收起')
}

// 4. 用户取消（返回 false）时提示要留着，能再点
{
  let calls = 0
  const { el, ctl } = mount(async () => { calls++; return false })
  ctl.show()
  click(el)
  await tick()
  assert.equal(calls, 1)
  assert.equal(el.hidden, false)
  click(el)
  await tick()
  assert.equal(calls, 2)
  assert.equal(el.hidden, false)
  ok('取消或失败时提示不消失，可以反复点')
}

// 5. 连点：上一轮没结束时只走一次（避免叠出两个另存为对话框）
{
  let resolveFn = null
  let calls = 0
  const { el, ctl } = mount(() => { calls++; return new Promise((r) => { resolveFn = r }) })
  ctl.show()
  click(el)
  click(el)
  click(el)
  await tick()
  assert.equal(calls, 1, '连点只应发起一次')
  assert.equal(el.disabled, true, '进行中按钮应禁用')
  resolveFn(true)
  await tick()
  assert.equal(el.hidden, true)
  assert.equal(el.disabled, false, '结束后按钮恢复可点')
  ok('连点只走一次，进行中按钮禁用，结束后恢复')
}

// 6. 另存为抛错：不崩，提示留着
{
  const { el, ctl } = mount(async () => { throw new Error('写入失败') })
  ctl.show()
  click(el)
  await tick()
  assert.equal(el.hidden, false)
  assert.equal(el.disabled, false)
  ok('另存为抛错时提示留着、按钮恢复可点')
}

// 7. destroy 之后点击不再回调
{
  let calls = 0
  const { el, ctl } = mount(async () => { calls++; return true })
  ctl.show()
  ctl.destroy()
  click(el)
  await tick()
  assert.equal(calls, 0)
  ok('destroy 后不再响应点击')
}

// 8. 缺元素 / 缺回调时不抛，返回惰性 API
{
  const ctl = createSaveHint({ el: null, onSave: () => true })
  ctl.show(); ctl.hide()
  assert.equal(ctl.visible(), false)
  const el = doc.createElement('button')
  doc.body.appendChild(el)
  const ctl2 = createSaveHint({ el }) // 没有 onSave：不应绑点击、不应抛
  ctl2.show(); ctl2.hide()
  ok('没有元素或没有回调时安全降级')
}

console.log('\nsave-hint: ' + n + ' passed')
