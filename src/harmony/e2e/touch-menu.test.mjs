import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { launch } from './browser.mjs'

const shelf = '.side-corner-btn[data-tab=files]'
const file = '.tree-file[data-path="笔记/甲.md"]'
const folder = 'summary[data-path="笔记"]'
const sheet = 'dialog.oh-actions[open]'
const title = 'document.querySelector("dialog.oh-actions[open] bdi")?.textContent'
const drawer = 'document.documentElement.dataset.drawer'

async function setup(t) {
  const p = await launch(t)
  const docs = ['笔记/甲.md','笔记/乙.md',...Array.from({length:23},(_,i)=>'资料'+i+'.md')]
  const state = { docs: docs.map(name=>({name,text:'# '+name,modified:1})), folders:['笔记'],history:[],drafts:[] }
  await p.viewport(390,844)
  await p.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await p.open('localStorage.setItem("notelume.preview.v2",'+JSON.stringify(JSON.stringify(state))+')')
  p.point = selector => p.evaluate('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');'+
    'el.scrollIntoView({block:"nearest"});const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()')
  p.touch = (type,point) => p.send('Input.dispatchTouchEvent',{type,touchPoints:point?[point]:[]})
  p.hold = async (selector, id) => {
    const point = await p.point(selector)
    await delay(110)
    await p.touch('touchStart',point)
    await delay(680)
    await p.touch('touchEnd')
    await delay(160)
    assert.equal(await p.evaluate(title),id)
    assert.equal(await p.evaluate('document.querySelectorAll("dialog.oh-actions[open]").length'),1)
  }
  return p
}

test('touch actions reuse file, folder and tab commands while back and release leave the target untouched', async t => {
  const {click,evaluate,hold,key,shot,until,errors} = await setup(t)
  await click(shelf,true)
  await click('#oh-create',true)
  await until('!!document.querySelector("dialog.oh-actions[open]")')
  assert.match(await evaluate('document.querySelector("dialog.oh-actions").textContent'),/新建文件夹/)
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate(drawer),'files')
  await hold(folder,'笔记')
  assert.equal(await evaluate('document.querySelector("details.tree-folder").open'),true)
  await shot('touch-folder-phone')
  await key('Escape')
  assert.equal(await evaluate(drawer),'files')
  const before = await evaluate('document.querySelector(".tab.active")?.dataset.id')
  await hold(file,'笔记/甲.md')
  assert.equal(await evaluate('document.querySelector(".tab.active")?.dataset.id'),before)
  assert.equal(await evaluate('document.querySelectorAll("dialog.oh-actions .cv-menu-item").length'),4)
  assert.ok(await evaluate('Array.from(document.querySelectorAll("dialog.oh-actions .cv-menu-item")).every(e=>e.offsetHeight>=44)'))
  await shot('touch-file-phone')
  await click(sheet+' .cv-menu-item',true)
  await until('document.querySelector(".tab.active .tab-name")?.textContent==="甲.md" && !'+drawer)
  await hold('.tab.active .tab-name','甲.md')
  await shot('touch-tab-phone')
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate('document.querySelector(".tab.active .tab-name").textContent'),'甲.md')
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("notelume.preview.v2")).docs.length'),25)
  assert.deepEqual(errors,[])
})

test('touch scrolling never starts a pane drag, and a suspended or revoked sheet cannot act on another grant', async t => {
  const {click,evaluate,point,hold,touch,viewport,shot,errors} = await setup(t)
  await click(shelf,true)
  const start = await point('.tree-file[data-path="资料13.md"]')
  await delay(140)
  await touch('touchStart',start)
  for (let d=12; d<=120; d+=18) await touch('touchMove',{...start,y:start.y-d})
  await delay(600)
  await touch('touchEnd')
  assert.equal(await evaluate('!!document.querySelector(".nl-drag-ghost, .oh-actions, .nl-drop-hint")'),false)
  assert.equal(await evaluate(drawer),'files')
  await viewport(320,568)
  await hold(file,'笔记/甲.md')
  await evaluate('window.dispatchEvent(new Event("nl:grant-changed"))')
  assert.equal(await evaluate(title),undefined)
  await viewport(844,390,true)
  if (!(await evaluate(drawer))) await click(shelf,true)
  await hold(folder,'笔记')
  assert.ok(await evaluate('(()=>{const r=document.querySelector(".oh-actions").getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.width<=innerWidth})()'))
  await shot('touch-folder-landscape')
  await evaluate('window.dispatchEvent(new Event("pagehide"))')
  assert.equal(await evaluate(title),undefined)
  assert.deepEqual(errors,[])
})

test('PC right-click still opens an anchored menu and does not trigger a touch sheet', async t => {
  const {send,viewport,point,until,evaluate,key,shot,errors} = await setup(t)
  await send('Emulation.setTouchEmulationEnabled',{enabled:false})
  await viewport(1280,800)
  const p = await point(file)
  for (const type of ['mousePressed','mouseReleased']) {
    await send('Input.dispatchMouseEvent',{type,...p,button:'right',clickCount:1})
  }
  await until('!!document.querySelector("body > .tree-menu")')
  assert.equal(await evaluate(title),undefined)
  assert.equal(await evaluate('document.querySelector("body > .tree-menu").offsetLeft'),Math.floor(p.x))
  await shot('tree-menu-pc')
  await key('Escape')
  assert.equal(await evaluate('!!document.querySelector(".tree-menu")'),false)
  assert.deepEqual(errors,[])
})

const renameField = 'dialog.oh-question[open] form .nl-prompt-input'
const trashEntry = '#oh-trash-list .oh-trash-items button'
const source = 'JSON.parse(localStorage.getItem("notelume.preview.v2"))'
const confirmRestore = 'dialog.oh-question[open] form .primary'
const readName = 'document.querySelector('+JSON.stringify(renameField)+')?.value'
const exists = path => '!!document.querySelector('+JSON.stringify('#filetree [data-kind][data-path="'+path+'"]')+')'

test('a tap outside dismisses the sheet and a grant change cancels open file operations', async t => {
  const {click,hold,touch,evaluate,until,errors} = await setup(t)
  await click(shelf,true)
  await hold(file,'笔记/甲.md')
  await touch('touchStart',{x:120,y:70})
  await touch('touchEnd')
  await until('!document.querySelector("dialog.oh-actions")')
  assert.equal(await evaluate(drawer),'files')
  for (const [selector,event] of [['.cv-menu-item:nth-of-type(3)','nl:grant-changed'],['button.danger','nl:access-lost']]) {
    await hold(file,'笔记/甲.md')
    await click('.oh-actions '+selector,true)
    await until('!!document.querySelector(".nl-prompt-overlay,dialog.oh-question[open]")')
    await evaluate('window.dispatchEvent(new Event('+JSON.stringify(event)+'))')
    await until('!document.querySelector(".nl-prompt-overlay,dialog.oh-question")')
    assert.equal(await evaluate(source+'.docs[0].name'),'笔记/甲.md')
    assert.equal(await evaluate(source+'.trash?.length || 0'),0)
  }
  assert.deepEqual(errors,[])
})

test('touch folder creation, new note, rename, trash, and a same-name restore all work without losing either version', async t => {
  const {click,hold,evaluate,until,send,errors,shot} = await setup(t)
  const submit = async text => {
    await until('!!document.querySelector(".nl-prompt-overlay .nl-prompt-input:focus")')
    await send('Input.insertText',{text})
    await click('.nl-prompt-overlay .primary',true)
  }
  await click(shelf,true)
  await click('#oh-create',true)
  await click('.oh-actions .cv-menu-item:nth-of-type(2)',true)
  await submit('记录')
  await until(exists('记录'))
  await hold('summary[data-path="记录"]','记录')
  await click('.oh-actions .cv-menu-item',true)
  await submit('本周')
  await until('document.querySelector(".tab.active .tab-name")?.textContent==="本周.md" && !'+drawer)
  await until('document.activeElement.matches(".ProseMirror[contenteditable=true]")')
  await click(shelf,true)
  await hold('.tree-file[data-path="记录/本周.md"]','记录/本周.md')
  await click('.oh-actions .cv-menu-item:nth-of-type(3)',true)
  await submit('小结')
  await until(exists('记录/小结.md'))
  assert.equal(await evaluate('document.querySelector(".tab.active .tab-name").textContent'),'小结.md')
  await hold('.tree-file[data-path="记录/小结.md"]','记录/小结.md')
  await click('.oh-actions button.danger',true)
  await click('dialog.oh-question[open] .primary',true)
  await until('!'+exists('记录/小结.md'))
  const add = name => evaluate('(()=>{const data='+source+';data.docs.push({modified:1,text:"other",name:'+
    JSON.stringify('记录/'+name)+'});localStorage.setItem("notelume.preview.v2",JSON.stringify(data))})()')
  await add('小结.md')
  await click('#oh-trash',true)
  await click(trashEntry,true)
  await until(readName+'==="小结-2.md"')
  assert.deepEqual(await evaluate('[document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]'),['小结-2.md',0,4])
  await shot('trash-rename-phone')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector("dialog form")')
  assert.equal(await evaluate(source+'.trash.length'),1)
  await click(trashEntry,true)
  await until(readName+'==="小结-2.md"')
  await send('Input.insertText',{text:'../外部'})
  await click(confirmRestore,true)
  await until('!!document.querySelector("dialog form [role=alert]:not([hidden])")')
  assert.equal(await evaluate(source+'.trash.length'),1)
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector("dialog form")')
  await click(trashEntry,true)
  await until(readName+'==="小结-2.md"')
  await add('小结-2.md')
  await click(confirmRestore,true)
  await until(readName+'==="小结-3.md"')
  await click(confirmRestore,true)
  await until(exists('记录/小结-3.md'))
  const versions = await evaluate(source+'.docs.filter(d=>d.name.startsWith("记录/")).map(d=>d.text)')
  assert.deepEqual(versions.slice(0,2),['other','other'])
  assert.match(versions[2],/本周/)
  assert.equal(await evaluate(source+'.trash.length'),0)
  assert.deepEqual(errors,[])
})

test('PC folder restore keeps contents separate and closes pending name entry on a new grant', async t => {
  const {open,click,evaluate,until,errors,shot,viewport} = await launch(t)
  const state = {docs:[{name:'资料/新版.md',text:'new',modified:3}],folders:['资料'],history:[],drafts:[],trash:[{
    item:{id:'one',folder:true,stamp:'v1',time:1700000000000,path:'资料'},
    docs:[{name:'资料/子/旧版.md',text:'old',modified:1}],folders:['资料','资料/子'],
  }]}
  await viewport(1280,800)
  await open('localStorage.setItem("notelume.preview.v2",'+JSON.stringify(JSON.stringify(state))+')')
  await click('#oh-trash')
  await click(trashEntry)
  await until(readName+'==="资料-2"')
  await evaluate('window.dispatchEvent(new Event("nl:grant-changed"))')
  await until('!document.querySelector("dialog")')
  assert.equal(await evaluate(source+'.trash.length'),1)
  await click('#oh-trash')
  await click(trashEntry)
  await until(readName+'==="资料-2"')
  await shot('trash-folder-pc')
  await click(confirmRestore)
  await until(exists('资料-2/子/旧版.md'))
  assert.deepEqual(await evaluate(source+'.folders'),['资料','资料-2','资料-2/子'])
  assert.equal(await evaluate(source+'.trash.length'),0)
  assert.deepEqual(errors,[])
})
