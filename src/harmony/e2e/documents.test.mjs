import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

test('drop files into a collapsed tree, decline, import copies and preserve exact text', async t => {
  const { open, viewport, click, drop, evaluate, fixture, until, errors, shot } = await launch(t)
  const name = '外部文件-拖入用.md'
  const text = '\ufeff# 外部文件\r\n\r\n从资源管理器拖入应用的测试文件。\r\n'
  const input = fixture(name, text)
  const more = fixture('跳过这篇.md', '留在原地')
  const tree = 'summary[data-path="笔记"]'
  const data = { docs: [{ name: '草稿.md', text: '原文', modified: 1 }], history: [], drafts: [], folders: ['笔记', '笔记/子目录'] }
  await viewport(1280, 800)
  await open('localStorage.setItem("notelume.preview.v2",' + JSON.stringify(JSON.stringify(data)) + ')')
  await until('!!document.querySelector("summary[data-path]")')
  await click(tree)
  await drop(tree, [more, input])
  await until('!!document.querySelector(".oh-external")')
  assert.equal(await evaluate('document.querySelector(".oh-external-head strong").innerText'), '跳过这篇.md')
  await evaluate('window.noteLumeBack()')
  await until('document.querySelector(".oh-external-head strong")?.innerText==="外部文件-拖入用.md"')
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("notelume.preview.v2")).docs.length'), 1)
  await click('.oh-external .primary')
  await until('document.querySelector(".ProseMirror")?.innerText.includes("从资源管理器")')
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("notelume.preview.v2")).docs.at(-1).text'), text)
  assert.equal(await evaluate('document.querySelector("details[data-path]").open'), false)
  assert.equal(await evaluate('!!document.querySelector(".tree-drop-hover,.nl-drop-on")'), false)
  await shot('file-pc')
  await drop(tree, [input])
  await until('document.querySelector(".oh-external-target")?.textContent.endsWith("笔记/外部文件-拖入用-2.md")')
  await viewport(320, 290)
  await shot('small-file-review')
  assert.ok(await evaluate('document.querySelector(".oh-external .primary").getBoundingClientRect().bottom <= innerHeight'))
  await evaluate('window.noteLumeBack()')
  await viewport(390, 844)
  await shot('file-phone')
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("notelume.preview.v2")).docs.length'), 2)
  assert.deepEqual(errors, [])
})

test('cancelling during pagination removes page boxes and styles without entering native output', async t => {
  const { open, viewport, click, key, until, evaluate, errors, shot } = await launch(t)
  await viewport(390, 844)
  await open('window.print = () => {window.prints++}; window.prints = 0')
  await evaluate('document.querySelector(".nl-pane.focused .ProseMirror").focus()')
  // Observe the real container, cancelling after the first page was added.
  await evaluate('window.cancelWatcher = new MutationObserver(() => { if (document.querySelector(".pagedjs_page")) { window.cancelWatcher.disconnect(); window.cancelled = window.noteLumeBack() } }); window.cancelWatcher.observe(document.body, {childList:true,subtree:true})')
  await key('p', 2)
  await until('!!document.querySelector(".nl-print-opt")')
  await evaluate('document.querySelectorAll(".nl-print-opt input").forEach(el=>el.checked=true)')
  await click('.nl-prompt-btn.primary')
  await until('window.cancelled && !document.querySelector(".oh-printing")')
  assert.equal(await evaluate('window.prints'), 0)
  assert.equal(await evaluate('!!document.querySelector("#print-root,[data-paged-print],[data-pagedjs-inserted-styles],#nl-print-paper")'), false)
  assert.equal(await evaluate('document.getElementById("app").inert'), false)
  await shot('after-cancel')
  await key('p', 2)
  await until('!!document.querySelector(".nl-print-opt")')
  await click('.nl-prompt-btn.primary')
  await until('window.prints===1 && !document.querySelector("#print-root,.oh-printing")')
  assert.deepEqual(errors, [])
})
