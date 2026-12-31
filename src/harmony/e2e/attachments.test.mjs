import test from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const bridge = String.raw`
window.files = ['长文件名/' + '附件'.repeat(24) + '.gif', '另一个.png', '在用.png', '卡片.png']
window.deleted = []
window.opened = []
window.sample = () => JSON.parse(localStorage.getItem('notelume.preview.v2'))
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const {preview} = await import(window.fixturePreview)
    if (cmd==='harmony_info') return 'phone'
    if (cmd==='read_settings_json' || cmd==='set_ui_lang' || cmd==='patch_settings_json') return {}
    if (cmd==='local_git') return {isRepo:false}
    if (cmd==='qd_eval') return {expanded:a.md,diagnostics:[]}
    if (cmd==='open_scratch') a.seed = [['欢迎使用 NoteLume.md','在用.png'],['图.canvas',JSON.stringify({
      nodes:[{id:'n',type:'text',text:'卡片.png',x:0,y:0,width:220,height:110}],edges:[]
    })]]
    if (cmd==='vault_files') {
      const {action,path,stamp} = a.request
      if (action==='entries') return (await preview(cmd,a)).concat(files.filter(path=>!deleted.includes(path))
        .map(path=>({path,type:'file',fileKind:'image',stamp:window.stamp || 'v1'})))
      if (action==='readImage') {
        opened.push(path)
        return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
      }
      if (action==='trash') {
        if(stamp!=='v1') throw 'conflict'
        deleted.push(path)
        return
      }
    }
    return preview(cmd,a)
  }
}
`

const overlay = '.nl-att-overlay'
const checkboxes = '[...document.querySelectorAll(".nl-att-select input")].map(n=>n.checked)'
const remove = overlay + ' .nl-prompt-row button:nth-child(2)'
async function scan({click,send,until},touch) {
  await click(touch ? '#oh-commands' : '#oh-brand',touch)
  await send('Input.insertText',{text:'>扫描未引用附件'})
  await click('.nl-palette-item.active',touch)
  await until('document.querySelectorAll(".nl-att-select").length===2')
}

test('touch attachment audit previews before removal, returns to the selection, and aborts if the file changes', async t => {
  const page = await launch(t)
  const {open,send,viewport,evaluate,click,until,shot,errors} = page
  await viewport(390,844)
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await open(bridge)
  await scan(page,true)
  assert.deepEqual(await evaluate(checkboxes),[true,true])
  for (const [width,height] of [[320,568],[844,390],[390,844]]) {
    await viewport(width,height,true)
    assert.equal(await evaluate('document.querySelector(".nl-att-overlay .nl-ap-body").scrollWidth<=document.querySelector(".nl-att-overlay .nl-ap-body").clientWidth+1'),true)
    assert.equal(await evaluate('Array.from(document.querySelectorAll(".nl-att-overlay button")).every(el=>el.offsetHeight>=36 && el.getBoundingClientRect().right<=innerWidth)'),true)
  }
  await click('.nl-att-select .nl-ap-label',true)
  assert.deepEqual(await evaluate(checkboxes),[false,true])
  await shot('attachments-phone')
  await click('.nl-att-preview',true)
  await until('document.querySelector(".nl-imgv-img")?.naturalWidth===1')
  assert.equal(await evaluate('opened[0]===files[0]'),true)
  assert.equal(await evaluate('!!document.elementFromPoint(190,260).closest(".nl-imgv")'),true)
  await evaluate('window.noteLumeBack()')
  assert.deepEqual(await evaluate(checkboxes),[false,true])
  await click(remove,true)
  await until('document.querySelector("dialog[open]")?.innerText.includes("笔记库回收站")')
  await evaluate('window.noteLumeBack()')
  assert.deepEqual(await evaluate(checkboxes),[false,true])
  await click(remove,true)
  await evaluate('window.stamp="v2"')
  await click('.oh-question .primary',true)
  await until('!!document.querySelector(".nl-att-overlay .nl-panel-status.err")')
  assert.deepEqual(await evaluate('deleted'),[])
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate('!!document.querySelector(".nl-att-overlay")'),false)
  assert.deepEqual(errors,[])
})

test('an attachment scan on PC cannot advance the write version of an open canvas', async t => {
  const page = await launch(t)
  const {open,send,viewport,evaluate,key,click,until,shot,errors} = page
  await viewport(1280,800)
  await open(bridge)
  await click('.tree-file[data-path="图.canvas"]')
  await until('!!document.querySelector(".cv-node-body")')
  await evaluate('(()=>{const s=sample();s.docs[1].text=s.docs[1].text.replace("卡片.png","外部修改 卡片.png");localStorage.setItem("notelume.preview.v2",JSON.stringify(s))})()')
  await scan(page,false)
  await shot('attachments-pc')
  await click('.nl-att-select')
  await click(remove)
  await click('.oh-question .primary')
  await until('deleted.length===1 && !document.querySelector(".nl-att-select")')
  assert.deepEqual(await evaluate('deleted'),['另一个.png'])
  await evaluate('window.noteLumeBack()')
  await evaluate('document.querySelector(".cv-node-body").dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))')
  await send('Input.insertText',{text:'本地改动'})
  await evaluate('document.querySelector(".cv-edit").blur()')
  await key('s',2)
  await until('document.querySelector(".nl-note-dialog")?.textContent.includes("外部修改")')
  assert.ok(await evaluate('document.querySelector(".nl-note-dialog").textContent.includes("本地改动")'))
  assert.equal(await evaluate('sample().docs[1].text.includes("外部修改")'),true)
  assert.deepEqual(errors,[])
})
