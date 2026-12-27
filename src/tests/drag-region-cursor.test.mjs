// drag-region-cursor.test.mjs —— 窗口拖拽区：箭头光标、禁选、四角垫块、统一拖拽入口
// 运行：cd src && node tests/drag-region-cursor.test.mjs
//
// 拖拽区现在是 [data-nl-drag]（顶栏留白 / 四角 .nl-drag-corner / mac 顶部 .nl-title-strip），
// 统一由 window-drag.js 在 pointerdown 时调 startDragging。CSS 钉死箭头光标 + 禁选，
// 四角垫块定死 26px 纯色方块，窗口按钮右移 26px 让出右上角。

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
  const out = []
  for (const r of sheet.cssRules) {
    if (r.selectorText && r.selectorText.split(',').map((s) => s.trim()).includes(selector)) out.push(r.style.cssText)
  }
  return out.join('; ')
}

// 1. 拖拽区通用规则：箭头光标 + 禁选
{
  const css = cssOf('[data-nl-drag]')
  assert.match(css, /cursor:\s*default/, '[data-nl-drag] 缺 cursor:default')
  assert.match(css, /user-select:\s*none/, '[data-nl-drag] 缺 user-select:none')
  console.log('ok 拖拽区光标与禁选')
}

// 2. 四角垫块：定宽高、fixed 钉四角、纯色底
{
  const corner = cssOf('.nl-drag-corner')
  assert.match(corner, /position:\s*fixed/)
  assert.match(corner, /width:\s*26px/)
  assert.match(corner, /height:\s*26px/)
  assert.match(corner, /background:\s*var\(--bg-panel\)/)
  for (const [pos, rule] of [['tl', /top:\s*0(px)?;?\s*left:\s*0(px)?/], ['tr', /top:\s*0(px)?;?\s*right:\s*0(px)?/], ['bl', /bottom:\s*0(px)?;?\s*left:\s*0(px)?/], ['br', /bottom:\s*0(px)?;?\s*right:\s*0(px)?/]]) {
    assert.match(cssOf('.nl-drag-corner.' + pos), rule, '.nl-drag-corner.' + pos + ' 没钉在对应角上')
  }
  assert.match(cssOf('[data-mac] .nl-drag-corner.tl'), /display:\s*none/, 'mac 的左上角要让给红绿灯')
  console.log('ok 四角垫块')
}

// 3. 顶栏留白：同样不显示输入光标；窗口按钮右移 26px；左 padding 让出垫块
{
  assert.match(cssOf('.toolbar .spacer'), /cursor:\s*default/)
  assert.match(cssOf('.win-btns'), /margin-right:\s*26px/, '.win-btns 要给右上角垫块让位')
  assert.match(cssOf('.toolbar'), /padding:\s*8px 12px 8px 26px/, '.toolbar 左 padding 要 ≥26px')
  assert.match(cssOf('[data-mac] .nl-title-strip'), /position:\s*fixed/)
  console.log('ok 顶栏留白与让位')
}

// 4. HTML 标记：四角垫块 / 顶栏留白 / mac 顶部条都挂了 data-nl-drag；不再用 wry 的 data-tauri-drag-region
{
  assert.match(html, /class="spacer" data-nl-drag/)
  assert.match(html, /class="nl-title-strip" data-nl-drag/)
  for (const pos of ['tl', 'tr', 'bl', 'br']) {
    assert.match(html, new RegExp(`class="nl-drag-corner ${pos}" data-nl-drag`), `缺 ${pos} 角垫块`)
  }
  assert.ok(!html.includes('data-tauri-drag-region'), '拖拽已统一走 window-drag.js，不再混用 wry 属性')
  console.log('ok 拖拽区标记')
}

// 5. 统一入口：pointerdown → startDragging，双击 → toggleMaximize；titlebar 不再重复挂 dblclick
{
  const drag = fs.readFileSync(path.join(SRC, 'window-drag.js'), 'utf8')
  assert.match(drag, /addEventListener\('pointerdown'/)
  assert.match(drag, /startDragging\(\)/)
  assert.match(drag, /toggleMaximize\(\)/)
  const main = fs.readFileSync(path.join(SRC, 'main.js'), 'utf8')
  assert.match(main, /import \{ initWindowDrag \} from '\.\/window-drag\.js'/)
  assert.match(main, /initTitlebar\(\)\s*\n\s*initWindowDrag\(\)/)
  const titlebar = fs.readFileSync(path.join(SRC, 'titlebar.js'), 'utf8')
  assert.ok(!/dblclick/.test(titlebar), 'titlebar.js 不该再挂 dblclick（会与 window-drag 双击最大化打架）')
  console.log('ok 统一拖拽入口')
}
