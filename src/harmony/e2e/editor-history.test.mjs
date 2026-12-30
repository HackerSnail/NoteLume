import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const pane = '.nl-pane.focused'
const bar = pane + ' .nl-fmt-bar'
const undo = bar + ' [data-history=undo]'
const redo = bar + ' [data-history=redo]'
const first = '# 周末骑行\n\n出发前确认天气和路线。\n\n带上水壶、头盔和车灯。\n\n沿河向南，过桥后右转。\n\n在花园门口集合。'
const next = '# 读书清单\n\n去图书馆还书。'
const original = 'document.querySelector("#editor .ProseMirror").textContent'
const source = 'document.querySelector("#source-mount .cm-content")'
const lines = 'Array.from('+source+'.querySelectorAll(".cm-line"),l=>l.textContent).join("\\n")'
const visible = 'Array.from(document.querySelectorAll(".nl-pane.focused .nl-fmt-btn")).filter(b=>b.offsetWidth>0)'
const disabled = 'Array.from(document.querySelectorAll(".nl-pane.focused .nl-fmt-btn[data-history]"),b=>b.disabled)'
const saved = 'JSON.parse(localStorage.getItem("notelume.preview.v2")).docs'
const strip = 'document.querySelector(".nl-pane.focused .nl-pane-strip").offsetHeight'

async function setup(t, text = first, ready = '周末骑行') {
  const p = await launch(t)
  await p.viewport(390,844)
  await p.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  const docs = [{name:'周末骑行.md',text,modified:1},{name:'读书清单.md',text:next,modified:1}]
  const state = JSON.stringify({ docs, folders:[], history:[], drafts:[] })
  await p.open('localStorage.setItem("notelume.preview.v2",'+JSON.stringify(state)+')')
  await p.click('.side-corner-btn[data-tab=files]',true)
  await p.click('.tree-file[data-path="周末骑行.md"]',true)
  await p.until(original+'.includes('+JSON.stringify(ready)+')')
  return p
}

async function saveAndCheck(p, expected) {
  await p.click('#oh-save',true)
  await p.until('!document.querySelector("#filename.dirty")')
  assert.equal(await p.evaluate(saved+'[0].text'),expected)
}

test('rich and source undo preserve BOM, CRLF, trailing spaces, list markers and final blank lines on disk', async t => {
  const raw = '\uFEFF山间清晨\r\n\r\n面包与水壶。 \r\n\r\n- [ ] 车灯\r\n\r\n'
  const normalized = raw.slice(1).replaceAll('\r\n','\n')
  const p = await setup(t,raw,'山间清晨')
  const {click,send,until,evaluate,errors} = p
  await click('#editor .ProseMirror p',true)
  await send('Input.insertText',{text:'出发'})
  await until(original+'.includes("出发")')
  await click('#oh-source',true)
  await until(source+'?.offsetWidth>0')
  assert.ok((await evaluate(lines)).endsWith('\n\n'))
  await click('#oh-source',true)
  await click(undo,true)
  await until('!'+original+'.includes("出发")')
  await saveAndCheck(p,raw)
  await click('#oh-source',true)
  await until(source+'?.offsetWidth>0')
  assert.equal(await evaluate(lines),normalized)
  await click('#source-mount .cm-line',true)
  await send('Input.insertText',{text:'午后'})
  await until(source+'.textContent.includes("午后")')
  await click(undo,true)
  assert.equal(await evaluate(lines),normalized)
  await saveAndCheck(p,raw)
  assert.deepEqual(errors,[])
})

test('deleting or re-adding a final newline in source survives a switch to rich text before saving', async t => {
  const raw = '\uFEFF山间清晨\r\n\r\n面包与水壶。\r\n'
  const p = await setup(t,raw,'山间清晨')
  const {click,send,until,evaluate,errors} = p
  await click('#oh-source',true)
  await until(source+'?.offsetWidth>0')
  await click('#source-mount .cm-line:last-child',true)
  for (const type of ['keyDown','keyUp']) {
    await send('Input.dispatchKeyEvent',{type,key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8})
  }
  await until(lines+'==="山间清晨\\n\\n面包与水壶。"')
  await click('#oh-source',true)
  await saveAndCheck(p,raw.slice(0,-2))
  await click('#oh-source',true)
  assert.deepEqual(await evaluate(disabled),[false,true])
  await click(undo,true)
  assert.equal(await evaluate(lines),'山间清晨\n\n面包与水壶。\n')
  await click('#oh-source',true)
  await saveAndCheck(p,raw)
  assert.deepEqual(errors,[])
})

test('rich editing a note without a final newline never adds one on switching to source', async t => {
  const p = await setup(t,'山间清晨\n\n面包与水壶。','山间清晨')
  const {click,send,until,evaluate,errors} = p
  await click('#editor .ProseMirror p',true)
  await send('Input.insertText',{text:'行囊'})
  await until(original+'.includes("行囊")')
  await click('#oh-source',true)
  await until(source+'?.offsetWidth>0')
  const text = await evaluate(lines)
  assert.ok(text.includes('行囊') && text.endsWith('面包与水壶。'))
  await saveAndCheck(p,text)
  assert.deepEqual(errors,[])
})

test('touch editing keeps all eight controls reachable, preserves rich-text history during inspection and saves undo', async t => {
  const {evaluate,until,click,send,viewport,shot,errors} = await setup(t)
  for (const width of [320,360,390]) {
    await viewport(width,700)
    assert.equal(await evaluate(visible+'.length'),8)
    assert.ok(await evaluate(visible+'.every(b=>{const r=b.getBoundingClientRect();return b.getAttribute("aria-label") && r.width>=36&&r.height>=40&&r.left>=0&&r.right<=innerWidth})'))
  }
  assert.deepEqual(await evaluate(disabled),[true,true])
  await click('#editor .ProseMirror p',true)
  await send('Input.insertText',{text:'清晨'})
  await until(original+'.includes("清晨")')
  assert.deepEqual(await evaluate(disabled),[false,true])
  await click('#oh-source',true)
  await until(source+'?.offsetWidth>0')
  assert.equal(await evaluate(visible+'.length'),3)
  assert.deepEqual(await evaluate(disabled),[true,true])
  await click('#oh-source',true)
  await until('!'+source+'.offsetWidth')
  assert.deepEqual(await evaluate(disabled),[false,true])
  await click(undo,true)
  await until('!'+original+'.includes("清晨")')
  assert.deepEqual(await evaluate(disabled),[true,false])
  await click(redo,true)
  await until(original+'.includes("清晨")')
  await click('#oh-save',true)
  await until(saved+'[0].text.includes("清晨")')
  await click(undo,true)
  await shot('editor-history-phone')
  await click('#oh-save',true)
  await until('!'+saved+'[0].text.includes("清晨")')
  assert.ok(await evaluate(saved+'[0].text.includes("在花园门口集合。")'))
  assert.deepEqual(errors,[])
})

test('source edits, undo and redo belong to the open note only, even after switching files and resizing to PC', async t => {
  const {evaluate,until,click,send,viewport,shot,key,errors} = await setup(t)
  await click('#oh-source',true)
  await until(source+'?.offsetWidth>0')
  await click('#source-mount .cm-line',true)
  await send('Input.insertText',{text:'路线甲'})
  await until(source+'.textContent.includes("路线甲")')
  await click(undo,true)
  await until('!'+source+'.textContent.includes("路线甲")')
  assert.deepEqual(await evaluate(disabled),[true,false])
  await click(redo,true)
  await until(source+'.textContent.includes("路线甲")')
  await click('#oh-save',true)
  await until(saved+'[0].text.includes("路线甲")')
  await click('.side-corner-btn[data-tab=files]',true)
  await click('.tree-file[data-path="读书清单.md"]',true)
  await until(source+'.textContent.includes("读书清单")')
  assert.deepEqual(await evaluate(disabled),[true,true])
  await click('#source-mount .cm-line',true)
  await key('z',2)
  await key('y',2)
  assert.equal(await evaluate(lines),next)
  await send('Input.insertText',{text:'书单乙'})
  await until(source+'.textContent.includes("书单乙")')
  await shot('source-history-phone')
  await click(undo,true)
  assert.equal(await evaluate(lines),next)
  assert.deepEqual(await evaluate(disabled),[true,false])
  await viewport(1280,800)
  assert.equal(await evaluate(visible+'.length'),0)
  await click('#source-mount .cm-line')
  await key('y',2)
  await until(source+'.textContent.includes("书单乙")')
  await key('s',2)
  await until(saved+'[1].text.includes("书单乙")')
  assert.equal(await evaluate(saved+'[1].text.includes("路线甲")'),false)
  await viewport(390,844)
  await click('#oh-source',true)
  await until('!'+source+'.offsetWidth')
  await viewport(1280,800)
  assert.equal(await evaluate(visible+'.length'),6)
  assert.ok(await evaluate(original+'.includes("书单乙")'))
  assert.deepEqual(errors,[])
})

test('a short landscape keyboard leaves the caret visible and restores the tab strip on blur and dismissal', async t => {
  const {viewport,click,until,evaluate,shot,errors} = await setup(t)
  await viewport(844,390,true)
  const caretVisible = '(()=>{const s=getSelection();if(!s?.rangeCount)return false;const r=s.getRangeAt(0).getBoundingClientRect();'+
    'const bar=document.querySelector(".nl-pane.focused .nl-fmt-bar").getBoundingClientRect();return r.height>0&&r.top>=bar.bottom-1&&r.bottom<=220})()'
  for (const [selector,id] of [['#editor .ProseMirror p:last-child','rich'],['#source-mount .cm-line:last-child','source']]) {
    if (id==='source') await click('#oh-source',true)
    await click(selector,true)
    assert.ok(await evaluate(strip+'>0'))
    await evaluate('window.noteLumeKeyboardLimit(220)')
    await until(strip+'===0 && '+caretVisible)
    await shot('keyboard-'+id+'-landscape')
    await evaluate('document.activeElement.blur()')
    await until(strip+'>0')
    await evaluate('document.querySelector('+JSON.stringify(selector)+').closest("[contenteditable=true]").focus()')
    await until(strip+'===0')
    await evaluate('window.noteLumeKeyboardLimit(0)')
    await until(strip+'>0')
  }
  await viewport(1280,800)
  await evaluate('window.noteLumeKeyboardLimit(220)')
  assert.ok(await evaluate(strip+'>0'))
  assert.deepEqual(errors,[])
})
