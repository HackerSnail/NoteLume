// inline-html-img.test.mjs —— 行内 <img> 一律解析成图片节点（表格单元格里的尤其要）
// 运行：cd src && node tests/inline-html-img.test.mjs
//
// 背景（群反馈）：从网页 / Word / 飞书复制的表格，单元格里常是字面 `<img src="…">`。
// 主 tokenizer 是 html:false，行内 HTML 一律当文本，于是表格里显示成一串源码文字，
// 而其他编辑器直接出图。修法：在 html_inline 之前截获行内 <img>，带不带 align 都收。
// 这里钉住四件事：什么时候该出图 / 属性怎么落 / 存盘后的语法 / 哪些 <img> 不许动。

import assert from 'node:assert'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
global.window = dom.window
global.document = dom.window.document
global.DOMParser = dom.window.DOMParser
global.Node = dom.window.Node
global.Element = dom.window.Element
global.HTMLElement = dom.window.HTMLElement

const { parseMarkdown, serializeMarkdown } = await import('../editor-schema.js')

let pass = 0
let fail = 0
function check(name, fn) {
  try {
    fn()
    console.log(`ok   ${name}`)
    pass++
  } catch (e) {
    console.error(`FAIL ${name}: ${e.message}`)
    fail++
  }
}

// 收集 doc 里的图片节点（顺带给出所在节点类型，便于断言「在哪个格子里」）
function images(doc) {
  const out = []
  doc.descendants((node, pos, parent) => {
    if (node.type.name === 'image') out.push({ node, pos, parent: parent && parent.type.name })
  })
  return out
}
// 收集 doc 里的纯文本
function texts(doc) {
  const out = []
  doc.descendants((node) => {
    if (node.isText) out.push(node.text)
  })
  return out
}
const MD_CELL = '| 说明 | 图 |\r\n| --- | --- |\r\n| 网页复制 | <img src="img/a.png" alt="截图"> |\r\n'

check('表格单元格里的 <img src> 出图，不再是源码文字', () => {
  const doc = parseMarkdown(MD_CELL)
  const imgs = images(doc)
  assert.strictEqual(imgs.length, 1, '应解析出 1 个 image 节点')
  assert.strictEqual(imgs[0].parent, 'table_cell')
  assert.strictEqual(imgs[0].node.attrs.src, 'img/a.png')
  assert.strictEqual(imgs[0].node.attrs.alt, '截图')
  assert.ok(!texts(doc).some((s) => s.includes('<img')), '不该再留下 <img 字面文本：' + texts(doc).join('|'))
})

check('段落里的 <img src> 一样出图（同一套行内规则）', () => {
  const doc = parseMarkdown('前言 <img src="img/a.png"> 后记')
  const imgs = images(doc)
  assert.strictEqual(imgs.length, 1)
  assert.deepStrictEqual(texts(doc), ['前言 ', ' 后记'])
})

check('原生 width 属性落到 width（网页复制最常见）', () => {
  const img = images(parseMarkdown('| 图 |\r\n| --- |\r\n| <img src="a.png" width="200"> |\r\n'))[0]
  assert.strictEqual(img.node.attrs.width, 200)
})

check('width="100%" 不当像素宽度（否则会算出 100px 的假尺寸）', () => {
  const img = images(parseMarkdown('| 图 |\r\n| --- |\r\n| <img src="a.png" width="100%"> |\r\n'))[0]
  assert.strictEqual(img.node.attrs.width, null)
})

check('带 align 的 <img> 行为不变（图片整体位置的落盘语法）', () => {
  const img = images(parseMarkdown('<img src="a.png" align="center" style="width:328px" data-embed="1">'))[0]
  assert.strictEqual(img.node.attrs.align, 'center')
  assert.strictEqual(img.node.attrs.width, 328)
  assert.strictEqual(img.node.attrs.embed, true)
})

check('单元格里的 <img> 存盘写成 ![]()，再解析仍是图（往返稳定）', () => {
  const doc = parseMarkdown(MD_CELL)
  const out = serializeMarkdown(doc)
  assert.match(out, /!\[截图\]\(img\/a\.png\)/, '应写成标准 Markdown 图片：' + out)
  const again = images(parseMarkdown(out))
  assert.strictEqual(again.length, 1)
  assert.strictEqual(again[0].node.attrs.src, 'img/a.png')
  assert.strictEqual(again[0].parent, 'table_cell')
})

check('没有 src 的 <img> 保持文本（占位 / 懒加载壳不吞）', () => {
  const doc = parseMarkdown('| 图 |\r\n| --- |\r\n| <img alt="无源"> |\r\n')
  assert.strictEqual(images(doc).length, 0)
  assert.ok(texts(doc).some((s) => s.includes('<img')))
})

check('javascript: 这类目的地被 validateLink 挡下，仍是文本（不变成图片节点）', () => {
  const doc = parseMarkdown('| 图 |\r\n| --- |\r\n| <img src="javascript:alert(1)"> |\r\n')
  assert.strictEqual(images(doc).length, 0)
})

check('<image src> / <imgx src> 不被误认成图片', () => {
  const doc = parseMarkdown('| 图 |\r\n| --- |\r\n| <image src="a.png"> <imgx src="b.png"> |\r\n')
  assert.strictEqual(images(doc).length, 0)
})

check('行内代码里的 <img> 不动（代码优先级更高）', () => {
  const doc = parseMarkdown('记一笔：`<img src="a.png">` 这样写')
  assert.strictEqual(images(doc).length, 0)
  assert.ok(texts(doc).some((s) => s.includes('<img src')))
})

check('一个单元格里既有文字又有 <img>，前后文字都在', () => {
  const doc = parseMarkdown('| 图 |\r\n| --- |\r\n| 前 <img src="a.png"> 后 |\r\n')
  const imgs = images(doc)
  assert.strictEqual(imgs.length, 1)
  assert.deepStrictEqual(texts(doc).filter((s) => s !== '图'), ['前 ', ' 后'])
})

check('表头单元格里的 <img> 也出图', () => {
  const doc = parseMarkdown('| <img src="h.png"> | B |\r\n| --- | --- |\r\n| x | y |\r\n')
  const imgs = images(doc)
  assert.strictEqual(imgs.length, 1)
  assert.strictEqual(imgs[0].parent, 'table_header')
})

console.log(`\n${pass} 项通过, ${fail} 项失败`)
process.exit(fail ? 1 : 0)
