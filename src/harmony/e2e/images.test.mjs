import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'
import { setTimeout as delay } from 'node:timers/promises'

const setup = String.raw`
window.calls = []
window.savedName = '测试 1.png'
const canvas = document.createElement('canvas')
canvas.width=240; canvas.height=90
const ctx = canvas.getContext('2d')
ctx.fillStyle = '#b49bf6'
ctx.fillRect(0,0,240,90)
ctx.fillStyle = '#212033'
ctx.font = 'bold 28px sans-serif'
ctx.fillText('NoteLume',46,54)
window.png = canvas.toDataURL()
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return 'phone'
    if (cmd === 'read_settings_json') return {}
    if (cmd === 'set_ui_lang' || cmd === 'patch_settings_json') return
    if (cmd === 'local_git') return { isRepo: false }
    if (cmd === 'qd_eval') return { expanded:a.md, diagnostics:[] }
    if (cmd === 'open_scratch') a.seed[0][1] = '# 图片预览\n\n![本地插图](./assets/%E6%B5%8B%E8%AF%95%201.png)\n\n![外链图](https://cdn.example.invalid/view.jpg?q=2#anchor)\n\n<div><img src="https://static.example.invalid/album.png"></div>\n'
    if (cmd === 'vault_files' && a.request.action === 'readImage') {
      calls.push(['read',a.request.path])
      return window.png
    }
    if (cmd === 'harmony_system' && a.action === 'save') {
      calls.push(['picker', a.args.name])
      if (window.cancelSave) throw 'cancelled'
      if (window.pauseSave) await new Promise(resolve => { window.resumeSave = resolve })
      return 'oh-export-test'
    }
    if (cmd === 'image_output') {
      calls.push(['output',a.ticket, a.dataUri === window.png, a.session?.generation])
      return a.ticket ? window.savedName : null
    }
    if (cmd === 'fetch_remote_image_data_uri') {
      calls.push(['fetch', a.url, a.session?.generation])
      if (window.rejectImage) throw window.rejectImage
      return window.png
    }
    return preview(cmd,a)
  }
}
`
const local = '#editor .nl-img-host > img[alt="本地插图"]'
const remote = '#editor .nl-img-host .oh-image-load'
const ready = 'document.querySelector("#editor .nl-img-host > img")?.naturalWidth === 240'
const viewer = '.nl-imgv:not(.hidden)'
const action = key => viewer + ' [data-act=' + key + ']'
const insert = '.nl-pane.focused .nl-fmt-btn:last-child'
const pick = setup + String.raw`
  const original = window.__TAURI_INTERNALS__.invoke
  window.imports = []
  window.picks = 0
  window.__TAURI_INTERNALS__.invoke = async (cmd, a) => {
    if (cmd==='read_settings_json') return {attachments:{folder:'文章/配图'}}
    if (cmd==='harmony_system' && a.action==='pickImages') {
      window.picks++
      if (window.stopPick) throw 'cancelled'
      if (window.waitPick) await new Promise(resolve=>{ window.resumePick=resolve })
      return Array.from({length:window.count || 2}, (_,i)=>({name:'image-'+i+'.PNG',data:png.split(',')[1]}))
    }
    if (cmd==='vault_files' && a.request.action==='import') {
      window.imports.push([a.request.path,a.request.data===png.split(',')[1],a.session.generation])
      return a.request.path
    }
    return original(cmd, a)
  }
`

test('holding a picture opens the image actions without opening the viewer or loading a remote image', async t => {
  const { open,viewport,send,click,until,evaluate,shot,errors } = await launch(t)
  await viewport(390,844)
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await open(setup)
  await until(ready)
  for (const which of [local,remote]) {
    const point = await evaluate('(()=>{const el=document.querySelector('+JSON.stringify(which)+');'+
      'el.scrollIntoView({block:"nearest"});const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()')
    await delay(120)
    await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]})
    await delay(710)
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await delay(180)
    await until('!!document.querySelector(".oh-actions[open]")')
    assert.ok(await evaluate('document.querySelector(".oh-actions").textContent.includes("复制图像")'))
    assert.equal(await evaluate('!!document.querySelector(".nl-imgv:not(.hidden),.oh-question[open]")'),false)
    assert.equal(await evaluate('calls.some(c=>c[0]==="fetch")'),false)
    if (which===local) await shot('touch-image-phone')
    await click('.oh-actions header button',true)
  }
  assert.deepEqual(errors,[])
})

test('touch image picker respects the attachment folder, deduplicates paths, and inserts a batch as one edit', async t => {
  const {open,viewport,send,click,until,evaluate,key,shot,errors} = await launch(t)
  await viewport(390,844)
  await send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:5})
  await open(pick)
  await until(ready)
  const count = 'document.querySelectorAll("#editor .nl-img-host > img").length'
  await evaluate('window.stopPick=true')
  await click(insert,true)
  assert.deepEqual(await evaluate('[picks,imports.length]'),[1,0])
  await evaluate('window.stopPick=false;window.count=9')
  await click(insert,true)
  await until('document.querySelector(".oh-question")?.textContent.includes("24 MB")')
  await click('.oh-question .primary',true)
  assert.equal(await evaluate('imports.length'),0)
  await evaluate('window.count=2')
  await click('#editor .ProseMirror h1',true)
  await click(insert,true)
  await until(count+'===4')
  const imported = await evaluate('imports')
  assert.equal(imported.length,2)
  assert.match(imported[0][0],/^文章\/配图\/pasted-[a-f0-9]+\.png$/)
  assert.deepEqual(imported[0].slice(1),[true,1])
  assert.deepEqual(imported[1],imported[0])
  await shot('insert-batch-phone')
  await key('z',2)
  await until(count+'===2')
  assert.deepEqual(errors,[])
})

test('PC file selection is bound to the original editor and source-mode image insertion can be undone', async t => {
  const {open,viewport,send,click,until,evaluate,key,shot,errors} = await launch(t)
  await viewport(1280,800)
  await open(pick.replace("return 'phone'", "return '2in1'"))
  await until(ready)
  await evaluate('window.waitPick=true')
  await click(insert)
  await until('!!window.resumePick')
  await click('#editor .ProseMirror h1')
  await send('Input.insertText',{text:'编辑期间'})
  await evaluate('window.resumePick()')
  await until('document.querySelector(".oh-question")?.textContent.includes("重新选择图片")')
  assert.equal(await evaluate('imports.length'),0)
  await click('.oh-question .primary')
  await evaluate('window.waitPick=false;window.count=1')
  await viewport(390,844)
  await click('#oh-source')
  await until('!!document.querySelector(".cm-content")?.offsetWidth')
  await viewport(1280,800)
  await click('.cm-line')
  await key('i',10)
  await until('document.querySelector(".cm-content").textContent.includes("pasted-")')
  assert.equal(await evaluate('imports.length'),1)
  await shot('insert-source-pc')
  await key('z',2)
  await until('!document.querySelector(".cm-content").textContent.includes("pasted-")')
  assert.ok(await evaluate('document.querySelector(".cm-content").textContent.includes("编辑期间")'))
  assert.deepEqual(errors,[])
})

test('phone image viewer supports touch, save, copy and back, without writing a ticket into UI', async t => {
  const { send, viewport, open, until, click, shot, evaluate, errors } = await launch(t)
  await viewport(360, 740)
  await send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:5})
  await open(setup)
  await until(ready)
  assert.deepEqual(await evaluate('calls'), [['read','assets/测试 1.png']])
  assert.equal(await evaluate('document.querySelectorAll("#editor .oh-image-load").length'), 2)
  await shot('images-phone')
  await click(local, true)
  await until('!!document.querySelector(".nl-imgv:not(.hidden) [data-act=save]:enabled")')
  for (const [w,h] of [[320,600],[844,390],[390,844]]) {
    await viewport(w,h,true)
    assert.equal(await evaluate('Array.from(document.querySelectorAll(".nl-imgv button")).every(b=>{const r=b.getBoundingClientRect();return r.width>=36 && r.height>=36 && r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight})'), true)
  }
  await shot('image-viewer-phone')
  assert.equal(await evaluate('!!document.querySelector(".nl-hl-bar")?.offsetWidth'), false)
  await click(action('copy'), true)
  await until('calls.length===2')
  assert.deepEqual(await evaluate('calls.at(-1)'), ['output',null,true,1])
  await evaluate('window.cancelSave=true')
  await click(action('save'), true)
  assert.deepEqual(await evaluate('calls.slice(2)'), [['picker','测试 1.png']])
  await evaluate('window.cancelSave=false; window.savedName="选择的图片.png"')
  await click(action('save'), true)
  await until('document.querySelector(".oh-image-notice")?.textContent.includes("选择的图片.png")')
  assert.deepEqual(await evaluate('calls.at(-1)'), ['output','oh-export-test',true,1])
  assert.equal(await evaluate('document.body.innerText.includes("oh-export-")'), false)
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate('!!document.querySelector(".nl-imgv:not(.hidden)")'), false)
  await click(remote, true)
  await until('!!document.querySelector(".oh-question[open]")')
  assert.ok(await evaluate('document.querySelector(".oh-question").innerText.includes("https://cdn.example.invalid/view.jpg?q=2")'))
  await shot('image-confirm-phone')
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate('calls.filter(x=>x[0]==="fetch").length'),0)
  await click(remote, true)
  await click('.oh-question[open] .primary', true)
  await until('document.querySelector("#editor img[alt=外链图]")?.naturalWidth===240')
  assert.deepEqual(await evaluate('calls.at(-1)'),['fetch','https://cdn.example.invalid/view.jpg?q=2',1])
  await click('#editor img[alt=外链图]',true)
  await click(action('save'),true)
  assert.deepEqual(await evaluate('calls.at(-2)'), ['picker','view.png'])
  assert.equal(await evaluate('calls.filter(x=>x[0]==="fetch").length'),1)
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("notelume.preview.v2")).docs[0].text.includes("data:image")'), false)
  assert.deepEqual(errors, [])
})

test('PC editor menu uses the original image reference and refuses failed downloads before opening a Picker', async t => {
  const { send, viewport, open, until, click, shot, evaluate, errors } = await launch(t)
  await viewport(1280,800)
  await open(setup.replace("return 'phone'", "return '2in1'"))
  await until(ready)
  async function context(selector) {
    const p = await evaluate('(()=>{const r=document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return {x:r.x+20, y:r.y+18}})()')
    for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...p,button:'right',clickCount:1})
    await until('!!document.querySelector(".tree-menu .cv-menu-item")')
  }
  await context(local)
  await shot('image-menu-pc')
  assert.equal(await evaluate('!!document.querySelector(".nl-hl-bar")?.offsetWidth'), false)
  await click('.tree-menu .cv-menu-item')
  await until('calls.length===3')
  assert.deepEqual(await evaluate('calls.slice(1)'),[['picker','测试 1.png'],['output','oh-export-test',true,1]])
  await context(remote)
  assert.ok(await evaluate('document.querySelector(".tree-menu").textContent.includes("复制图像链接")'))
  await click('.tree-menu .cv-menu-item')
  await evaluate('window.rejectImage="image_network"')
  await click('.oh-question .primary')
  await until('document.querySelector(".oh-question[open]")?.innerText.includes("下载失败")')
  assert.equal(await evaluate('calls.at(-1)[0]'),'fetch')
  await click('.oh-question .primary')
  await evaluate('window.rejectImage=null')
  await click('.nl-html-block .oh-image-load')
  await click('.oh-question .primary')
  await until('document.querySelector(".nl-html-block img")?.naturalWidth===240')
  assert.equal(await evaluate('!!document.querySelector(".nl-html-block textarea")'),false)
  assert.deepEqual(await evaluate('calls.at(-1)'),['fetch','https://static.example.invalid/album.png',1])
  assert.deepEqual(errors, [])
})

test('same-folder grants refresh both image types and an old Picker cannot export a replaced image', async t => {
  const {open, viewport, click, until, evaluate, errors} = await launch(t)
  await viewport(390,844)
  await open(setup.replace('<div><img src=', '<div><img alt="注图" src="chart.png"><img src='))
  await until(ready + ' && document.querySelector("#editor img[alt=注图]")?.naturalWidth === 240')
  assert.equal(await evaluate('calls.filter(c=>c[0]==="read").length'),2)
  await click(remote)
  await click('.oh-question .primary')
  await until('document.querySelector("#editor img[alt=外链图]")?.naturalWidth===240')
  await click(local)
  await until('!!document.querySelector(".nl-imgv:not(.hidden) [data-act=save]:enabled")')
  await evaluate('window.pauseSave = true')
  await click(action('save'))
  await until('!!window.resumeSave')
  // Open a fresh view, even of the very same bytes, before returning a ticket.
  await evaluate('window.noteLumeBack()')
  await click(local)
  await evaluate('window.resumeSave()')
  assert.equal(await evaluate('calls.filter(c=>c[0]==="output").length'),0)
  await evaluate('window.noteLumeBack(); const updated=document.createElement("canvas");updated.width=176;window.png=updated.toDataURL();window.dispatchEvent(new Event("nl:grant-changed"))')
  await until('document.querySelector("#editor img[alt=本地插图]")?.naturalWidth===176 && document.querySelector("#editor img[alt=注图]")?.naturalWidth===176')
  assert.equal(await evaluate('calls.filter(c=>c[0]==="read").length'),4)
  assert.equal(await evaluate('document.querySelectorAll("#editor .oh-image-load").length'),2)
  assert.equal(await evaluate('calls.filter(c=>c[0]==="fetch").length'),1)
  assert.equal(await evaluate('calls.filter(c=>c[0]==="output").length'),0)
  assert.deepEqual(errors,[])
})
