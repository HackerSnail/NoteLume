// sidebar-pinned-header.test.mjs —— 侧栏头部固定，只有列表本身滚动
// 运行：cd src && node tests/sidebar-pinned-header.test.mjs
//
// 症状：滚文件树 / 大纲时，「文件 · 大纲」页签和搜索框跟着一起滚出视野，
// 滚到一半就找不到页签（用户反馈「左侧大纲和目录会随鼠标一起往上滚动」）。
// 根因：.sidebar 自己是滚动容器（overflow-y:auto），头部和列表在同一个滚动流里。
// 修法：外框定高 + overflow:hidden，头部 flex:0 0 auto 不参与滚动，列表内部滚。
// 大纲的层级工具条再在 #outline 这个滚动容器里 position:sticky 钉住。
//
// 这条测试只钉结构契约：谁滚、谁固定、谁 sticky。改布局时这些声明一改就红。

import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cssText = fs.readFileSync(path.join(SRC, 'style.css'), 'utf8')
const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8')

const dom = new JSDOM(`<!doctype html><html><head><style id="app"></style></head><body></body></html>`)
dom.window.document.getElementById('app').textContent = cssText
const sheet = [...dom.window.document.styleSheets][0]

function cssOf(selector) {
  for (const r of sheet.cssRules) {
    if (r.selectorText && r.selectorText.split(',').map((s) => s.trim()).includes(selector)) return r.style.cssText
  }
  return ''
}

let pass = 0
let fail = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log('ok  ' + name)
  } catch (e) {
    fail++
    console.log('FAIL ' + name + '\n     ' + e.message)
  }
}

// 1. 外框不再是滚动容器：整栏能滚，就一定会把头部带走
check('.sidebar 自身不滚（overflow:hidden）', () => {
  const css = cssOf('.sidebar')
  assert.match(css, /overflow:\s*hidden/, '.sidebar 应 overflow:hidden，滚动交给内部列表')
  assert.doesNotMatch(css, /overflow-y:\s*auto/, '.sidebar 不能自己当滚动容器')
})

check('.sidebar 是纵向 flex 外框', () => {
  const css = cssOf('.sidebar')
  assert.match(css, /display:\s*flex/, '.sidebar 应为 flex 容器')
  assert.match(css, /flex-direction:\s*column/, '.sidebar 应纵向排列')
})

// 2. 栏内面板撑满，才有「上面固定、下面占剩余高度」可算
check('.sidebar > .panel 撑满且留出可收缩高度', () => {
  const css = cssOf('.sidebar > .panel')
  assert.match(css, /display:\s*flex/, '面板应为 flex 容器')
  assert.match(css, /flex:\s*1/, '面板应撑满侧栏')
  assert.match(css, /min-height:\s*0/, 'min-height:0 不可少，否则子元素撑破后滚不动')
})

// 3. 头部三件不参与滚动
for (const sel of ['.sidebar .side-tabs', '.sidebar .search-box', '.sidebar #search-results']) {
  check('固定头 ' + sel + '（flex:0 0 auto）', () => {
    const css = cssOf(sel)
    assert.ok(css, sel + ' 没有任何声明，选择器可能写错了')
    assert.match(css, /flex:\s*0 0 auto/, sel + ' 应 flex:0 0 auto，否则会被列表挤压或滚走')
  })
}

// 4. 两份列表各自滚动
for (const sel of ['.sidebar #filetree', '.sidebar #outline']) {
  check('列表自身滚动 ' + sel, () => {
    const css = cssOf(sel)
    assert.ok(css, sel + ' 没有任何声明，选择器可能写错了')
    assert.match(css, /overflow-y:\s*auto/, sel + ' 应 overflow-y:auto')
    assert.match(css, /flex:\s*1/, sel + ' 应占满剩余高度')
    assert.match(css, /min-height:\s*0/, sel + ' 缺 min-height:0 在 flex 里滚不动')
  })
}

// 5. 大纲工具条钉在 #outline 顶（它才是滚动容器，sticky 相对它生效）
check('.outline-toolbar 在滚动容器里 sticky 到顶', () => {
  const css = cssOf('.outline-toolbar')
  assert.match(css, /position:\s*sticky/, '工具条应 position:sticky，否则跟着大纲行滚走')
  assert.match(css, /top:\s*0/, '工具条应 top:0')
  assert.match(css, /background:/, 'sticky 必须有不透明底色，否则行会透上来')
})

// 6. HTML 结构兜底：选择器要真能命中（搬节点时别让 CSS 静默失效）
check('index.html 里页签 / 搜索框 / 两份列表都在 #sidebar 内', () => {
  const tree = new JSDOM(html).window.document
  const sb = tree.querySelector('#sidebar')
  assert.ok(sb, '找不到 #sidebar')
  assert.ok(sb.querySelector('.side-tabs'), '#sidebar 里找不到 .side-tabs')
  assert.ok(sb.querySelector('.search-box'), '#sidebar 里找不到 .search-box')
  assert.ok(sb.querySelector('#filetree'), '#sidebar 里找不到 #filetree')
  assert.ok(sb.querySelector('#outline'), '#sidebar 里找不到 #outline')
})

console.log('\n结果：' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
