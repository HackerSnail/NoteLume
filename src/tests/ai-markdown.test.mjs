// ai-markdown.test.mjs —— AI 输出里的 \(…\) / \[…\] 归一成仓库认的 $…$ / $$ 块
// 运行：cd src && node tests/ai-markdown.test.mjs
//
// 背景：模型习惯用 LaTeX 的 \(…\) / \[…\]，而 editor-schema.js 的 tokenizer 只认
// 行内 $…$（:838）与独占一行的 $$ 块（:869），于是 AI 插入的公式原样落成字面反斜杠。
// 这里钉住 normalizeAiMath 的转换口径，以及「归一后真能解析出数学节点」这件事。

import assert from 'node:assert'
import { register } from 'node:module'
import { JSDOM } from 'jsdom'

register('./css-stub-loader.mjs', import.meta.url)

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
global.window = dom.window
global.document = dom.window.document
global.Node = dom.window.Node
global.Element = dom.window.Element
global.HTMLElement = dom.window.HTMLElement
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
global.DOMParser = dom.window.DOMParser
global.XMLSerializer = dom.window.XMLSerializer
global.NodeFilter = dom.window.NodeFilter
global.DocumentFragment = dom.window.DocumentFragment
global.getComputedStyle = dom.window.getComputedStyle
global.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0)
global.cancelAnimationFrame = clearTimeout
global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
global.IntersectionObserver = class { observe() {} disconnect() {} }
dom.window.ResizeObserver = global.ResizeObserver
dom.window.IntersectionObserver = global.IntersectionObserver
dom.window.matchMedia = dom.window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
global.matchMedia = dom.window.matchMedia
if (!dom.window.CSS) dom.window.CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') }
global.CSS = dom.window.CSS

window.__TAURI_INTERNALS__ = {
  async invoke(cmd) {
    throw new Error('unexpected invoke: ' + cmd)
  },
}

const { normalizeAiMath } = await import('../ai-markdown.js')
const { createEditor } = await import('../editor-view.js')

let pass = 0
let fail = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log('  ok   ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name)
    console.log('       ' + (e && e.message ? e.message : e))
  }
}

console.log('normalizeAiMath：行内')

check('行内 \\(…\\) 换成 $…$', () => {
  assert.strictEqual(normalizeAiMath('能量 \\(E=mc^2\\) 守恒'), '能量 $E=mc^2$ 守恒')
})

check('首尾空白去掉、内部空格保留（$ 后接空白过不了解析规则）', () => {
  assert.strictEqual(normalizeAiMath('看 \\( x + y \\) 这里'), '看 $x + y$ 这里')
})

check('一行多个行内公式都换', () => {
  assert.strictEqual(normalizeAiMath('\\(a\\) 与 \\(b\\)'), '$a$ 与 $b$')
})

check('内容里带 $ 的保持原样（避免与 $ 扫描撞车）', () => {
  const s = 'x \\(a$b\\) y'
  assert.strictEqual(normalizeAiMath(s), s)
})

check('闭合缺失的保持原样', () => {
  const s = '残的 \\(a+b 收尾'
  assert.strictEqual(normalizeAiMath(s), s)
})

console.log('normalizeAiMath：行间')

check('单行 \\[…\\] 变成独占一行的 $$ 块', () => {
  assert.strictEqual(normalizeAiMath('\\[ a^2+b^2=c^2 \\]'), '$$\na^2+b^2=c^2\n$$')
})

check('跨行 \\[…\\] 合成一个块，内容不动', () => {
  const src = '\\[\n\\int_{0}^{1} x\\,dx\n\\]'
  assert.strictEqual(normalizeAiMath(src), '$$\n\\int_{0}^{1} x\\,dx\n$$')
})

check('块前后有其它段落时只换公式块', () => {
  const got = normalizeAiMath('前一段\n\n\\[\nE=mc^2\n\\]\n\n后一段')
  assert.strictEqual(got, '前一段\n\n$$\nE=mc^2\n$$\n\n后一段')
})

check('行内的 \\[…\\] 退化成行内 $…$（不硬拆段落）', () => {
  assert.strictEqual(normalizeAiMath('夹在句中 \\[a+b\\] 的公式'), '夹在句中 $a+b$ 的公式')
})

check('空的 \\[…\\] 整个丢掉（不产出空公式块）', () => {
  assert.strictEqual(normalizeAiMath('前\n\\[\n\\]\n后'), '前\n\n后')
})

console.log('normalizeAiMath：不该动的地方')

check('围栏代码块里的 \\( 不动', () => {
  const src = ['```latex', 'a \\(x\\) b', '```'].join('\n')
  assert.strictEqual(normalizeAiMath(src), src)
})

check('围栏代码块里的 \\[…\\] 不动', () => {
  const src = ['~~~', '\\[x\\]', '~~~'].join('\n')
  assert.strictEqual(normalizeAiMath(src), src)
})

check('行内代码里的 \\( 不动', () => {
  const src = '写法是 `\\(x\\)` 这样'
  assert.strictEqual(normalizeAiMath(src), src)
})

check('LaTeX 矩阵换行 \\\\[2pt] 不动（成对反斜杠）', () => {
  const src = '\\[\na \\\\[2pt] b\n\\]'
  // 整块被当成行间公式，内容原样保留
  assert.strictEqual(normalizeAiMath(src), '$$\na \\\\[2pt] b\n$$')
})

check('成对反斜杠后跟 ( 不当作定界符', () => {
  const src = '字面 \\\\(x\\\\) 结束'
  assert.strictEqual(normalizeAiMath(src), src)
})

check('已经写对的 $…$ 与 $$ 块不动', () => {
  const src = ['行内 $a+b$ 与', '', '$$', 'x^2', '$$'].join('\n')
  assert.strictEqual(normalizeAiMath(src), src)
})

check('没有这两种定界符时原样返回（零成本早退）', () => {
  const src = '纯 Markdown，没有任何公式'
  assert.strictEqual(normalizeAiMath(src), src)
  assert.strictEqual(normalizeAiMath(''), '')
  assert.strictEqual(normalizeAiMath(null), '')
})

console.log('端到端：归一后真的解析出数学节点')

const { serializeMarkdown } = await import('../editor-schema.js')

/** 解析一份 markdown，回节点数、正文纯文本与序列化产物 */
function parse(md) {
  const mountEl = document.createElement('div')
  document.body.appendChild(mountEl)
  const ed = createEditor({ mountEl, getVault: () => ({ vaultRoot: '/库', mdRel: 'note.md' }), onMetaChange() {}, onDirty() {} })
  ed.setMarkdown(md)
  const seen = { math_inline: 0, math_block: 0, text: '' }
  ed.view.state.doc.descendants((n) => {
    if (n.type.name === 'math_inline' || n.type.name === 'math_block') seen[n.type.name]++
    if (n.isText) seen.text += n.text
  })
  seen.md = serializeMarkdown(ed.view.state.doc)
  return seen
}

const AI_OUTPUT = [
  '洛必达法则给出 \\(\\lim_{x\\to 0}\\frac{\\sin x}{x}=1\\)。',
  '',
  '\\[',
  '\\int_0^1 x^2\\,dx=\\frac{1}{3}',
  '\\]',
].join('\n')

check('改前（原样插入）：没有数学节点，latex 落成字面文本', () => {
  const r = parse(AI_OUTPUT)
  assert.strictEqual(r.math_inline, 0, '原样不该有行内公式节点')
  assert.strictEqual(r.math_block, 0, '原样不该有块级公式节点')
  assert.ok(r.text.includes('\\lim'), '正文里应是 latex 字面量')
  assert.ok(r.md.includes('\\['), '存盘后文件里会出现字面 \\[')
})

check('改后（归一插入）：行内与块级都成了真节点', () => {
  const r = parse(normalizeAiMath(AI_OUTPUT))
  assert.strictEqual(r.math_inline, 1, '应解析出 1 个行内公式')
  assert.strictEqual(r.math_block, 1, '应解析出 1 个块级公式')
})

check('改后正文里不再有字面定界符', () => {
  const r = parse(normalizeAiMath(AI_OUTPUT))
  assert.ok(!r.text.includes('\\('), '正文不该再有 \\(')
  assert.ok(!r.text.includes('\\['), '正文不该再有 \\[')
})

check('改后存盘 LaTeX 原样保住：\\, 不被吃成逗号、_ 不被转义', () => {
  const md = parse(normalizeAiMath(AI_OUTPUT)).md
  assert.ok(md.includes('\\,'), 'thin space 应原样保留')
  assert.ok(!md.includes('\\_'), '下划线不该被转义')
  assert.ok(md.includes('$\\lim'), '行内公式应序列化成 $…$')
  assert.ok(md.includes('$$'), '块级公式应序列化成 $$ 块')
})

console.log('\n结果：' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
