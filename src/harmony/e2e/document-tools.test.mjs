import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const note = { name: '山路.md', text: '# 山路\n\n起点 #行程\n\n' + '沿着山脊走。\n\n'.repeat(85) + '## 北坡\n\n终点\n', modified: 1 }
const board = { name: '草图.canvas', text: '{"nodes":[],"edges":[]}', modified: 2 }
const storage = 'notelume.preview.v2'
const seed = JSON.stringify({ docs: [note, board], folders: [], history: [], drafts: [] })
const setup = 'localStorage.setItem("notelume.harmony.last/scratch","山路.md");' +
  'localStorage.setItem("'+storage+'",'+JSON.stringify(seed)+')'
const ready = 'document.querySelector(".nl-pane.focused h1")?.textContent==="山路"'
const source = 'document.querySelector(".nl-pane.focused .cm-content")?.offsetWidth>0'
const outline = '[...document.querySelectorAll("#outline .outline-item")].map(item=>item.textContent)'
const tags = '[...document.querySelectorAll("#tags .tag-chip")].map(item=>item.textContent)'
const tools = '(()=>{const s=document.querySelector("#oh-source");return [s.disabled,s.getAttribute("aria-pressed"),document.querySelector("#oh-save").disabled]})()'
const caretLine = 'getSelection()?.anchorNode?.parentElement?.closest(".cm-line")?.textContent'

test('the phone toolbar and outline ignore hidden Markdown under a canvas or an empty pane', async t => {
  const { open, viewport, click, key, send, until, evaluate, errors } = await launch(t)
  await viewport(390, 844)
  await send('Emulation.setTouchEmulationEnabled', { enabled:true, maxTouchPoints:5 })
  await open(setup)
  await until(ready)
  await click('#oh-source', true)
  await until(source)
  assert.deepEqual(await evaluate(outline), ['山路', '北坡'])
  assert.deepEqual(await evaluate(tags), ['#行程'])
  await click('.side-corner-btn[data-tab=files]', true)
  await click('.tree-file[data-path="草图.canvas"]', true)
  await until('document.querySelector("#canvas-mount .cv-surface")?.offsetWidth>0')
  assert.deepEqual(await evaluate(outline), [])
  assert.deepEqual(await evaluate(tags), [])
  assert.deepEqual(await evaluate(tools), [true, 'false', false])
  await click('.tab.active .tab-x', true)
  await until(source)
  assert.deepEqual(await evaluate(tools), [false, 'true', false])
  assert.deepEqual(await evaluate(outline), ['山路', '北坡'])
  await click('.tab.active .tab-x', true)
  await until('!!document.querySelector(".nl-pane-empty")')
  await key('e', 2)
  assert.deepEqual(await evaluate(tools), [true, 'false', true])
  assert.deepEqual(await evaluate(outline), [])
  assert.deepEqual(await evaluate(tags), [])
  assert.equal(await evaluate('!!document.querySelector("dialog[open],.nl-prompt-overlay")'), false)
  assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("'+storage+'")).docs'), [note, board])
  assert.deepEqual(errors, [])
})

test('changing the visible split on a narrow screen updates the active source button without editing', async t => {
  const { open, viewport, click, key, send, until, evaluate, shot, errors } = await launch(t)
  await viewport(1280,800)
  await send('Emulation.setTouchEmulationEnabled', { enabled:true, maxTouchPoints:5 })
  await open(setup)
  await until(ready)
  await key('e',2)
  await until(source)
  await click('.nl-pane.focused .nl-pane-strip-btns button:first-child', true)
  await until('document.querySelectorAll(".nl-pane").length===2 && '+ready)
  await viewport(320,680,true)
  assert.deepEqual(await evaluate(tools), [false, 'false', false])
  assert.equal(await evaluate('document.querySelector("#oh-panes").getAttribute("aria-label")'), '切换窗格')
  await click('#oh-panes',true)
  await until(source)
  assert.deepEqual(await evaluate(tools), [false, 'true', false])
  await shot('split-source-phone')
  await click('#oh-panes',true)
  await until(ready)
  assert.deepEqual(await evaluate(tools), [false, 'false', false])
  assert.equal(await evaluate('document.activeElement.matches(".cm-content,.ProseMirror")'),false)
  assert.equal(await evaluate('!!document.querySelector(".tab.dirty")'),false)
  assert.deepEqual(errors, [])
})

test('a source outline click before metadata refresh follows the shifted heading, even with search open', async t => {
  const { open, viewport, click, key, send, until, evaluate, errors } = await launch(t)
  await viewport(1280,800)
  await open(setup)
  await until(ready)
  await click('.side-tab[data-tab=outline]')
  await key('e',2)
  await until(source)
  await key('Home',2)
  // Dispatch both actions before the 200ms source update timer can run.
  await send('Input.insertText',{text:'# 新章\n\n引言\n\n'})
  await evaluate('[...document.querySelectorAll("#outline .outline-item")].find(e=>e.textContent==="北坡").click()')
  await until(caretLine+'==="## 北坡"')
  await until(outline+'[0]==="新章"')
  await key('f',2)
  await until('document.activeElement.matches(".nl-find-input")')
  await send('Input.insertText',{text:'起点'})
  await until('!!document.querySelector(".nl-find-match-active")')
  await click('#outline .outline-row:last-child .outline-item')
  await until(caretLine+'==="## 北坡"')
  assert.equal(await evaluate('!!document.querySelector(".nl-find-bar.show")'),false)
  await key('e',2)
  await until('document.activeElement.matches(".ProseMirror")')
  // ProseMirror may place the caret directly on the heading element or
  // inside its text. Check the editing result as well as the visible row.
  const heading = 'document.querySelector("#editor h2")'
  assert.equal(await evaluate(heading+'.contains(getSelection().anchorNode)'),true)
  await send('Input.insertText',{text:'去往'})
  await until(heading+'.textContent==="去往北坡"')
  assert.deepEqual(await evaluate(outline), ['新章', '山路', '去往北坡'])
  assert.deepEqual(errors, [])
})

test('8192 chapters remain reachable in the outline by scrolling, folding, touch and keyboard', async t => {
  const { open, viewport, click, key, send, until, evaluate, shot, errors } = await launch(t)
  await viewport(1280,800)
  await send('Emulation.setTouchEmulationEnabled', { enabled:true, maxTouchPoints:5 })
  // Trigger normal large-file source mode. Keep the original text out of the
  // browser's localStorage quota just as on a native device.
  await open(setup+';'+String.raw`
  const line = '从河边走到码头。'.repeat(32)
  const long = '# 线路\n\n'+Array.from({length:8192},(_,i)=>'## 路标 '+i+'\n\n'+line+'\n\n').join('')
  window.__TAURI_INTERNALS__={async invoke(cmd,a={}) {
    const {preview} = await import(window.fixturePreview)
    if(cmd==='harmony_info')return '2in1'
    if(cmd==='read_settings_json')return {features:{virtualLargeMd:false}}
    if(cmd==='local_git')return {isRepo:false}
    if(cmd==='patch_settings_json'||cmd==='set_ui_lang')return {}
    if(cmd==='read_md_file' && a.rel==='山路.md')return {text:long,diskVersion:'1'}
    return preview(cmd,a)
  }}
  `)
  await until(source)
  await click('.side-tab[data-tab=outline]')
  await until('document.querySelector("#outline .outline-item")?.textContent==="线路"')
  const list = 'document.querySelector("#outline")'
  const count = list+'.querySelectorAll(".outline-row").length'
  assert.ok(await evaluate(count+'<150'), 'outline should mount only the visible portion')
  await click('#outline .outline-caret')
  await until(count+'===1')
  await click('#outline .outline-caret')
  await until(count+'>1')
  await evaluate('document.querySelector("#outline .outline-item").focus()')
  await key('End')
  await until('document.activeElement.textContent==="路标 8191"')
  await key('Enter')
  await until(caretLine+'==="## 路标 8191"')
  await viewport(390,844,true)
  await click('.side-corner-btn[data-tab=files]',true)
  await click('.side-tab[data-tab=outline]',true)
  await evaluate(list+'.scrollTop=0')
  await until(outline+'[0]==="线路"')
  await evaluate(list+'.scrollTop='+list+'.scrollHeight/2')
  const middle = '(()=>{const b='+list+'.getBoundingClientRect();return document.elementFromPoint(b.left+b.width/2,b.top+b.height/2)?.closest(".outline-item")})()'
  await until('/^路标 41\\d\\d$/.test('+middle+'?.textContent)')
  const expected = await evaluate(middle+'.textContent')
  await evaluate(middle+'.classList.add("target-row")')
  await shot('long-outline-phone')
  await click('.target-row',true)
  await until('!document.documentElement.dataset.drawer')
  const row = '[...document.querySelectorAll(".cm-line")].find(e=>e.textContent==='+JSON.stringify('## '+expected)+')'
  await until('(()=>{const r='+row+'?.getBoundingClientRect();return r?.top>=document.querySelector(".nl-fmt-bar").getBoundingClientRect().bottom && r.bottom<=innerHeight})()')
  assert.equal(await evaluate('document.activeElement.matches(".cm-content")'),false)
  await viewport(1280,800,false)
  assert.ok(await evaluate(count+'<150'))
  assert.equal(await evaluate('!!document.querySelector(".tab.dirty")'),false)
  assert.deepEqual(errors, [])
})
