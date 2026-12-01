// find-source-mode.test.mjs —— 源码模式（CodeMirror）下的查找分流
// 运行：cd src && node tests/find-source-mode.test.mjs
//
// 背景：源码态的正文由 CodeMirror 渲染，ProseMirror 被挂上 .hidden（display:none），
// 而且它的 doc 只是「进入源码模式那一刻」的快照——源码里改的东西不回写。旧实现里
// Ctrl+F 在源码态根本打不开（main.js 那句 !isSourceMode()），就算查找栏已经开着，
// 命中也算在 PM 快照上、滚动走 coordsAtPos（PM 隐藏时全零），表现就是「按了没反应」。
// 修法是把源码态的查找整体换到 CM 文本坐标系：命中按原文偏移算，高亮 / 定位 / 替换
// 都交给 CodeMirror。本文件钉两件事：
//   ① 源码态的命中来自 CM 原文，不是 PM doc（含 ** 这类被解析掉的标记的差异）；
//   ② 高亮、定位、替换一律经 source 钩子出去，不碰 PM 的 state / 选区。
//
// 用 jsdom + 真实 EditorState + 查找栏控制器；CM 侧用假钩子记录调用（真实滚动是布局
// 行为，jsdom 没有布局引擎，靠 CDP 真机验）。

import assert from 'node:assert'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
global.window = dom.window
global.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
global.localStorage = dom.window.localStorage
global.HTMLElement = dom.window.HTMLElement
global.Event = dom.window.Event
dom.window.localStorage.setItem('nl-lang', 'zh-CN')
window.__TAURI_INTERNALS__ = { invoke: async () => ({}) }

const { EditorState } = await import('prosemirror-state')
const { schema, parseMarkdown } = await import('../editor-schema.js')
const { findPlugin, createFindBar, findMatchesInText } = await import('../find-in-doc.js')

let pass = 0
let fail = 0
function t(name, fn) {
  try {
    fn()
    pass++
    console.log('  ok   ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + ' —— ' + ((e && e.message) || e))
  }
}

// 假 EditorView：查找栏只需要 state / dispatch / focus（源码态不调 coordsAtPos）
function makeView(md) {
  const view = {
    state: EditorState.create({ schema, doc: parseMarkdown(md), plugins: [findPlugin()] }),
    dispatch(tr) {
      view.state = view.state.apply(tr)
    },
    focus() {},
    coordsAtPos() {
      throw new Error('源码态不该向 ProseMirror 要坐标')
    },
  }
  return view
}

// 源码原文：注意 ** 与 # 这些标记在 PM doc 里是不存在的
const SRC = '# 标题\n\n源码里的 NEEDLE 与 **加粗的文字**，再来一个 needle。\n'

// 记录 CM 侧收到的调用
function makeHooks(src, log) {
  return () => ({
    kind: 'source',
    getText: () => src,
    getSelectionText: () => '',
    setMarks: (matches, activeIndex) => log.marks.push({ matches: matches.slice(), activeIndex }),
    reveal: (from, to) => log.reveals.push({ from, to }),
    replace: (ranges, text) => log.replaces.push({ ranges: ranges.slice(), text }),
    collapse: () => log.collapses++,
    focus: () => log.focuses++,
  })
}

function newBar(md, src, log, { open = true } = {}) {
  const view = makeView(md)
  const paneEl = document.createElement('div')
  document.body.appendChild(paneEl)
  const bar = createFindBar({ view, paneEl, hooks: makeHooks(src, log) })
  if (open) bar.open()
  return { view, paneEl, bar }
}
function search(paneEl, query) {
  const input = paneEl.querySelector('.nl-find-input')
  input.value = query
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

// —— 纯函数 findMatchesInText ——
t('纯文本匹配：命中数与偏移都能还原原文片段', () => {
  const ms = findMatchesInText(SRC, 'NEEDLE', false)
  assert.strictEqual(ms.length, 2, '大小写不敏感应命中 2 处')
  assert.deepStrictEqual(
    ms.map((m) => SRC.slice(m.from, m.to)),
    ['NEEDLE', 'needle']
  )
})

t('纯文本匹配：命中的是原文，PM 里已被解析掉的 ** 也能查到', () => {
  const ms = findMatchesInText(SRC, '**', false)
  assert.strictEqual(ms.length, 2, '两对 ** 应各命中一次')
})

t('纯文本匹配：不重叠、空查询无命中、大小写敏感开关生效', () => {
  assert.strictEqual(findMatchesInText('aaa', 'aa', false).length, 1)
  assert.deepStrictEqual(findMatchesInText(SRC, '', false), [])
  assert.strictEqual(findMatchesInText('Hello hello', 'Hello', true).length, 1)
  assert.strictEqual(findMatchesInText('Hello hello', 'hello', true).length, 1)
})

t('纯文本匹配：可以跨行（源码是一整篇文本，不按块切）', () => {
  assert.strictEqual(findMatchesInText('foo\nbar', 'foo\nbar', false).length, 1)
  assert.strictEqual(findMatchesInText('foo\n\nbar', 'foo\n\nbar', false).length, 1)
})

// —— 源码态分流 ——
t('查找范围是 CM 原文：PM 快照里没有的内容也能命中', () => {
  const log = { marks: [], reveals: [], replaces: [], collapses: 0, focuses: 0 }
  // PM doc 用一份完全不同的内容，模拟「进入源码模式后原地改过」的过期快照
  const { paneEl } = newBar('完全无关的一段文字', SRC, log)
  search(paneEl, 'NEEDLE')
  assert.strictEqual(log.marks.length >= 1, true, '应把命中推给 CodeMirror')
  const last = log.marks[log.marks.length - 1]
  assert.strictEqual(last.matches.length, 2, '命中应来自 CM 原文（2 处），不是 PM 快照（0 处）')
  assert.strictEqual(last.activeIndex, 0, '默认选中第一个')
})

t('命中偏移就是原文偏移：reveal 收到的区间能在原文里切出命中词', () => {
  const log = { marks: [], reveals: [], replaces: [], collapses: 0, focuses: 0 }
  const { paneEl } = newBar('无关内容', SRC, log)
  search(paneEl, 'NEEDLE')
  const first = log.reveals[0]
  assert.ok(first, '应调用 reveal')
  assert.strictEqual(SRC.slice(first.from, first.to), 'NEEDLE')
})

t('源码态不往 ProseMirror 落选区（PM 是隐藏的过期快照）', () => {
  const log = { marks: [], reveals: [], replaces: [], collapses: 0, focuses: 0 }
  const { view, paneEl } = newBar('无关内容', SRC, log)
  const before = { from: view.state.selection.from, to: view.state.selection.to }
  search(paneEl, 'NEEDLE')
  // 命中是 CM 偏移，若拿去 TextSelection.create 会落到 PM 文档的错位置甚至越界
  assert.deepStrictEqual(
    { from: view.state.selection.from, to: view.state.selection.to },
    before,
    'PM 选区不应被改动'
  )
})

t('替换走 CodeMirror：PM 文档一个字符都不动', () => {
  const log = { marks: [], reveals: [], replaces: [], collapses: 0, focuses: 0 }
  const md = '无关内容'
  const { view, paneEl, bar } = newBar(md, SRC, log)
  bar.openReplace()
  search(paneEl, 'NEEDLE')
  const replaceInput = paneEl.querySelector('.nl-find-replace-input')
  assert.ok(replaceInput, '应找到替换输入框')
  replaceInput.value = 'X'
  const btn = paneEl.querySelector('.nl-find-replace-btn')
  assert.ok(btn, '应找到「替换」按钮')
  btn.dispatchEvent(new dom.window.Event('click', { bubbles: true }))
  assert.strictEqual(log.replaces.length, 1, '应调用 CM 的替换')
  assert.strictEqual(log.replaces[0].text, 'X')
  assert.strictEqual(view.state.doc.textContent, md, 'PM 文档不应被替换改动')
})

t('关栏时清掉 CM 高亮并把范围选区收成光标', () => {
  const log = { marks: [], reveals: [], replaces: [], collapses: 0, focuses: 0 }
  const { bar, paneEl } = newBar('无关内容', SRC, log)
  bar.open()
  search(paneEl, 'NEEDLE')
  bar.close()
  const last = log.marks[log.marks.length - 1]
  assert.deepStrictEqual(last.matches, [], '关栏应清空高亮')
  assert.strictEqual(last.activeIndex, -1)
  assert.strictEqual(log.collapses, 1, '应把范围选区收成光标')
})

t('按「下一个」时当前命中跟着走（源码态的高亮换色只有这一步能推）', () => {
  const log = { marks: [], reveals: [], replaces: [], collapses: 0, focuses: 0 }
  const { paneEl } = newBar('无关内容', SRC, log)
  search(paneEl, 'NEEDLE')
  assert.strictEqual(log.marks[log.marks.length - 1].activeIndex, 0, '前置：首个命中')
  const input = paneEl.querySelector('.nl-find-input')
  input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  const last = log.marks[log.marks.length - 1]
  assert.strictEqual(last.activeIndex, 1, 'activeIndex 应推到第二个命中')
  const lastReveal = log.reveals[log.reveals.length - 1]
  assert.strictEqual(SRC.slice(lastReveal.from, lastReveal.to), 'needle', '视图应落到第二处（小写的那个）')
})

console.log('\n结果：' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
