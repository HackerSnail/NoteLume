// list-numbering.test.mjs —— 有序列表分级编号（1 / a / i）
// 运行：cd src && node tests/list-numbering.test.mjs
//
// 这一层是纯 CSS 口径 + 接线检查：编号本身由 <ol> 与 CSS 现算，所以「删掉中间一项后面自动重排」
// 没有代码可测（那是浏览器行为，只能在真机上看，见 PR 里的实测记录）。这里钉的是：
//   ① 分级方案与 LaTeX enumerate 默认一致、第六层起不出现空 marker；
//   ② 编辑器与四个导出点用的是**同一份口径**（去掉 scope 前缀后逐字相同，防两处慢慢漂移）；
//   ③ 开关、五语言词条、设置页开关行、四个导出点的接线都在位（漏一处就等于功能残废）。

import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listNumberingCss, markerStyleAt, LEVEL_STYLES } from '../list-numbering.js'
import { DEFAULT_FEATURES } from '../feature-flags.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '..')
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')

let pass = 0
let fail = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log('  ok   ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + '\n       ' + (e && e.message))
  }
}

console.log('分级方案（与 LaTeX enumerate 默认一致：1 → a → i → A → I）')
check('第 1–6 层依次是 decimal / lower-alpha / lower-roman / upper-alpha / upper-roman / upper-roman', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(markerStyleAt), [
    'decimal', 'lower-alpha', 'lower-roman', 'upper-alpha', 'upper-roman', 'upper-roman',
  ])
})
check('越界与非法入参不炸：0 / 负数 / 小数 / NaN 都落到某一档，不会返回 undefined', () => {
  for (const bad of [0, -3, 2.7, NaN, Infinity, undefined]) {
    assert.ok(LEVEL_STYLES.includes(markerStyleAt(bad)), `${bad} → ${markerStyleAt(bad)}`)
  }
})

console.log('CSS 口径')
check('每层一条规则，选择器逐层嵌套（ol / ol ol / ol ol ol）', () => {
  const css = listNumberingCss('')
  const lines = css.split('\n')
  assert.equal(lines.length, LEVEL_STYLES.length + 1)
  assert.equal(lines[0], 'ol { list-style-type: decimal; }')
  assert.equal(lines[1], 'ol ol { list-style-type: lower-alpha; }')
  assert.equal(lines[2], 'ol ol ol { list-style-type: lower-roman; }')
})
check('比第五层更深时沿用最后一档（不会出现没有 marker 的层级）', () => {
  const lines = listNumberingCss('').split('\n')
  const deepest = lines[lines.length - 1]
  assert.equal(deepest, 'ol ol ol ol ol ol { list-style-type: upper-roman; }')
})
check('只碰有序列表：整段 CSS 里没有 ul', () => {
  assert.ok(!/\bul\b/.test(listNumberingCss('').replace(/lower-alpha|upper-alpha/g, '')))
})
check('scope 前缀逐行生效（article / .nl-pbody / .ProseMirror 都试一遍）', () => {
  for (const scope of ['article', '.nl-pbody', '.ProseMirror']) {
    const lines = listNumberingCss(scope).split('\n')
    assert.ok(lines.every((l) => l.startsWith(scope + ' ol')), scope + ' 有行缺前缀')
    assert.equal(lines[0], `${scope} ol { list-style-type: decimal; }`)
  }
})
check('编辑器与导出件同源：去掉前缀后逐字相同（口径只有一份，不会两边漂移）', () => {
  const strip = (css, scope) => css.split('\n').map((l) => l.replace(new RegExp('^' + scope.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' '), '')).join('\n')
  const base = listNumberingCss('')
  for (const [scope, label] of [['.ProseMirror', '编辑器'], ['article', '整站'], ['.nl-pbody', '打印'], ['.reveal .slides', '幻灯片']]) {
    assert.equal(strip(listNumberingCss(scope), scope), base, label + ' 与基准口径不一致')
  }
})
check('与标题编号可叠加：两段 CSS 拼起来后选择器不重复', () => {
  const sels = (listNumberingCss('article') + '\n' + 'article h1::before { content: "x"; }').split('\n').map((l) => l.split('{')[0].trim())
  assert.equal(new Set(sels).size, sels.length)
})

console.log('接线（漏一处功能就残废）')
check('默认关（与 headingNumbering 同口径：改动既有呈现，属显式选择）', () => {
  assert.equal(DEFAULT_FEATURES.listNumbering, false)
  assert.ok('listNumbering' in DEFAULT_FEATURES)
})
check('设置页有一行开关', () => {
  assert.ok(/key: 'listNumbering'/.test(read('appearance-settings.js')))
})
check('五语言词条 feature.listNumbering 都在', () => {
  for (const loc of ['zh-CN', 'zh-Hant', 'en-US', 'fr-FR', 'de-DE']) {
    assert.ok(/feature\.listNumbering'/.test(read(path.join('locales', loc + '.js'))), loc + ' 缺词条')
  }
})
check('四个导出点都接了（单篇 HTML / 整站 / 打印 / 幻灯片）', () => {
  assert.ok(/listNumberingCss\(''\)/.test(read('main.js')), '单篇 HTML 没接')
  assert.ok(/listNumberingCss\('article'\)/.test(read('site-export.js')), '整站没接')
  assert.ok(/listNumberingCss\('\.nl-pbody'\)/.test(read('print-paged.js')), '打印没接')
  assert.ok(/listNumberingCss\('\.reveal \.slides'\)/.test(read('slides-export.js')), '幻灯片没接')
})
check('编辑器由开关注入（main.js 的 syncListNumberingStyle + refreshFeatureFlags 里调用）', () => {
  const main = read('main.js')
  assert.ok(/function syncListNumberingStyle\(\)/.test(main))
  assert.ok(/listNumberingCss\('\.ProseMirror'\)/.test(main))
  // 注意换行：仓库在 Windows 下检出是 CRLF，正则别只写 \n
  assert.ok(/function refreshFeatureFlags\(\) \{\r?\n\s+syncListNumberingStyle\(\)/.test(main), 'refreshFeatureFlags 没调它')
})
check('main.js 把开关传给了四个导出入口', () => {
  const main = read('main.js')
  const hits = main.match(/listNumbering: getFeatures\(settingsStore\)\.listNumbering/g) || []
  assert.ok(hits.length >= 4, '只传了 ' + hits.length + ' 处')
})

console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
