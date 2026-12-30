import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { launch } from './browser.mjs'

const ready = 'document.documentElement.hasAttribute("data-workspace-ready")'
const title = 'document.querySelector("#editor h1")?.textContent'
const raw = 'notelume.preview.v2'
const docs = [
  {name:'江边.md',text:'# 江边\n\n[[小路]]\n',modified:1},
  {name:'小路.md',text:'# 小路\n\n沿岸走向渡口。\n',modified:1},
]
const setup = 'localStorage.setItem("notelume.harmony.last/scratch","江边.md");' +
  'localStorage.setItem("'+raw+'",'+JSON.stringify(JSON.stringify({docs,folders:[],history:[],drafts:[]}))+')'
const idle = '!document.activeElement.matches(".ProseMirror,.cm-content,input,textarea")'
const card = 'document.querySelector(".nl-hover-card")?.offsetWidth'

test('two distinct Ctrl+E keystrokes switch back immediately while a held key does not repeat',async t=>{
  const {open,viewport,click,send,until,evaluate,errors}=await launch(t)
  await viewport(1280,800)
  await open(setup)
  await until(ready+' && '+title+'==="江边"')
  await click('#editor h1')
  const source='document.activeElement.matches(".cm-content")'
  const toggle=async (repeat=false)=>{
    const e={key:'e',windowsVirtualKeyCode:69,modifiers:2}
    await send('Input.dispatchKeyEvent',{...e,type:'keyDown',autoRepeat:repeat})
    if (!repeat) await send('Input.dispatchKeyEvent',{...e,type:'keyUp'})
  }
  // Keep the two commands inside the desktop menu's duplicate-event interval,
  // independently of lazy module loading and the speed of the host.
  await evaluate('window.clock=Date.now;Date.now=()=>1700000000000')
  await toggle()
  await until(source)
  await evaluate('Date.now=()=>1700000000300')
  await toggle(true)
  assert.equal(await evaluate(source),true)
  await toggle()
  await until('document.activeElement.matches(".ProseMirror")')
  await toggle()
  await until(source)
  await toggle()
  await until('document.activeElement.matches(".ProseMirror")')
  await evaluate('Date.now=window.clock')
  assert.equal(await evaluate('!!document.querySelector(".tab.dirty")'),false)
  assert.deepEqual(errors,[])
})

test('an empty narrow pane provides touch actions and opening an existing file stays in reading mode',async t=>{
  const {open,viewport,click,send,until,evaluate,shot,errors}=await launch(t)
  await viewport(320,568)
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await open(setup)
  await until(ready+' && '+title+'==="江边"')
  await click('.tab.active .tab-x',true)
  await until('!!document.querySelector(".nl-pane-empty")')
  const browse='.oh-empty-browse', create='.oh-empty-new'
  const controls='[...document.querySelectorAll(".nl-pane-empty button")].filter(b=>b.offsetWidth)'
  const visible='(()=>{const buttons='+controls+';return buttons.length===2&&buttons.every(b=>{const r=b.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=40&&r.bottom<=innerHeight&&r.height>=44&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})})()'
  assert.equal(await evaluate(visible),true)
  await shot('empty-touch-phone')
  await viewport(740,280,true)
  assert.equal(await evaluate(visible),true)
  await viewport(1280,800,false)
  assert.equal(await evaluate(controls+'.length'),0)
  assert.ok(await evaluate('document.querySelector(".nl-pane-empty").innerText.includes("Ctrl+N")'))
  await viewport(390,844,true)
  await click(create,true)
  await until('!!document.querySelector(".nl-prompt-input")?.offsetWidth')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".nl-prompt-input")?.offsetWidth')
  await click(browse,true)
  await until('document.documentElement.dataset.drawer==="files"')
  await click('.tree-file[data-path="小路.md"]',true)
  await until(title+'==="小路" && !document.documentElement.dataset.drawer')
  assert.equal(await evaluate(idle),true)
  await click('#editor p',true)
  assert.equal(await evaluate(idle),false)
  assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("'+raw+'")).docs'),docs)
  assert.deepEqual(errors,[])
})

test('wide touch navigation leaves the keyboard closed while mouse, keyboard and direct editing still focus the note', async t => {
  const {open,viewport,click,key,until,evaluate,send,errors} = await launch(t)
  await viewport(1280,800,false)
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await open(setup)
  await until(ready+' && '+title+'==="江边"')
  const rich = 'document.activeElement.matches(".ProseMirror")'
  const file = '.tree-file[data-path="小路.md"]'
  const expectReading = async name => {
    await until(title+'==='+JSON.stringify(name))
    await evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))')
    assert.equal(await evaluate(idle),true,'touch reading '+name)
    assert.equal(await evaluate('document.documentElement.dataset.formFactor'),'pc')
  }
  await click(file,true)
  await expectReading('小路')
  await click('#editor h1',true)
  assert.equal(await evaluate(rich),true)
  await click('.tab:first-child',true)
  await expectReading('江边')
  await click('#editor .nl-wiki',true)
  await expectReading('小路')
  await click('#insp-body details:has(#backlinks) > summary',true)
  await until('document.querySelector("#backlinks .link-item")?.textContent==="江边"')
  await click('#backlinks .link-item',true)
  await expectReading('江边')
  await click(file)
  await until(title+'==="小路" && '+rich)
  await click('.tab:first-child',true)
  await expectReading('江边')
  await click('#search-input',true)
  await send('Input.insertText',{text:'小路'})
  await until('document.querySelector(".search-hit-path")?.textContent==="小路.md"')
  await key('Enter')
  await until(title+'==="小路" && '+rich)
  await click('.nl-pane.focused .nl-pane-strip-btns button:first-child',true)
  await until('document.querySelectorAll(".nl-pane").length===2')
  await click('.nl-pane:not(.focused) .tab:first-child',true)
  await until('document.querySelector(".nl-pane.focused h1")?.textContent==="江边"')
  assert.equal(await evaluate(idle),true)
  await click('.nl-pane.focused h1',true)
  assert.equal(await evaluate(rich),true)
  assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("'+raw+'")).docs'),docs)
  assert.deepEqual(errors,[])
})

test('each unchanged tab returns in its own editing mode, with independent history',async t=>{
  const {open,viewport,click,key,until,evaluate,send,errors}=await launch(t)
  await viewport(1280,800)
  await open(setup)
  await until(ready+' && '+title+'==="江边"')
  await click('.tree-file[data-path="小路.md"]')
  await until(title+'==="小路"')
  await key('e',2)
  const source='document.activeElement.matches(".cm-content") && document.activeElement.textContent.includes("沿岸")'
  await until(source)
  await key('End',2)
  await click('.tab:first-child')
  await until('document.querySelector(".tab.active .tab-name")?.textContent==="江边.md"')
  assert.equal(await evaluate('document.activeElement.matches(".ProseMirror") && '+title+'==="江边"'),true)
  await click('.tab:nth-child(2)')
  await until(source)
  await send('Input.insertText',{text:'尾声'})
  await key('s',2)
  const saved='JSON.parse(localStorage.getItem("'+raw+'")).docs'
  await until(saved+'[1].text.endsWith("\\n尾声")')
  assert.equal(await evaluate(saved+'[0].text'),docs[0].text)
  assert.deepEqual(errors,[])
})

for(const touch of [false,true]){
  test('a '+(touch?'touch':'mouse')+' wiki jump dismisses the old preview even if the link disappears',async t=>{
    const {open,viewport,click,send,until,evaluate,errors}=await launch(t)
    await viewport(touch?740:1280,touch?360:800,touch)
    if(touch) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    await open(setup)
    await until(ready+' && !!document.querySelector("#editor .nl-wiki")')
    const target='#editor .nl-wiki'
    if(!touch) {
      const point=await evaluate('(()=>{const r=document.querySelector("#editor .nl-wiki").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()')
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point})
      await until(card+' > 0 && document.querySelector(".nl-hover-title")?.textContent==="小路"')
    }
    await click(target,touch)
    await until(title+'==="小路"')
    await delay(480)
    assert.equal(await evaluate('!!'+card),false)
    if (touch) assert.equal(await evaluate(idle),true)
    assert.equal(await evaluate('!!document.querySelector(".tab.dirty")'),false)
    assert.deepEqual(errors,[])
  })
}

for (const phone of [true,false]) {
  test('source outline and wiki chapters follow the current tab on '+(phone?'phone':'PC'),async t=>{
    const {open,viewport,click,key,until,evaluate,send,errors,shot}=await launch(t)
    await viewport(phone?390:1280,phone?844:800,phone)
    if(phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    const chapters=[
      {name:'江边.md',text:'# 江边\n\n[[小路#渡口-1|下一站]] #江水\n',modified:1},
      {name:'小路.md',text:'---\ntitle: 路线\n---\n# 小路\n\n## 渡口\n\n~~~md\n## 渡口\n#排除\n~~~\n\n'+
        '北上，沿河前行。\n\n'.repeat(140)+'**渡口**\n------\n\n抵达 #河岸\n\n'+'从这里出发。\n\n'.repeat(75),modified:1},
    ]
    const sample=JSON.stringify({docs:chapters,folders:[],history:[],drafts:[]})
    await open('localStorage.setItem("notelume.harmony.last/scratch","江边.md");localStorage.setItem("'+raw+'",'+JSON.stringify(sample)+')')
    await until(ready+' && '+title+'==="江边"')
    const tap=s=>click(s,phone)
    const toggle=()=>phone?tap('#oh-source'):key('e',2)
    const source='document.querySelector("#source-mount .cm-content")'
    const rows='[...document.querySelectorAll("#outline .outline-item")].map(x=>x.textContent)'
    const visible=line=>'(()=>{const row=[...'+source+'.querySelectorAll(".cm-line")].find(r=>r.textContent==='+JSON.stringify(line)+');'+
      'if(!row)return false;const r=row.getBoundingClientRect(),p=row.closest(".nl-pane");'+
      'const top=Math.max(...[...p.querySelectorAll(".nl-pane-strip,.nl-fmt-bar")].map(b=>b.getBoundingClientRect().bottom));'+
      'return r.top>=top && r.bottom<=p.getBoundingClientRect().bottom})()'
    if(phone) await tap('.side-corner-btn[data-tab=files]')
    await tap('.tree-file[data-path="小路.md"]')
    await until(title+'==="小路"')
    await toggle()
    await until(source+'?.offsetWidth>0')
    await tap('.tab:first-child')
    await until(title+'==="江边" && document.querySelector("#editor").offsetWidth>0')
    await tap('#editor .nl-wiki')
    await until(source+'.offsetWidth>0 && document.querySelector(".tab.active .tab-name").textContent==="小路.md"')
    assert.deepEqual(await evaluate(rows),['小路','渡口','渡口'])
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#tags .tag-chip")].map(x=>x.textContent)'),['#河岸'])
    await until(visible('**渡口**'))
    if(phone) assert.equal(await evaluate(idle),true)
    else assert.equal(await evaluate('document.activeElement.matches(".cm-content")'),true)
    await shot('source-wiki-'+(phone?'phone':'pc'))
    if(phone) await tap('.side-corner-btn[data-tab=files]')
    await tap('.side-tab[data-tab=outline]')
    await shot('source-outline-'+(phone?'phone':'pc'))
    await tap('#outline .outline-item')
    await until(visible('# 小路'))
    if(phone) assert.equal(await evaluate(idle+' && !document.documentElement.dataset.drawer'),true)
    else assert.equal(await evaluate('document.activeElement.matches(".cm-content")'),true)
    // The YAML above the heading can still be under the sticky toolbar.
    await tap('#source-mount .cm-line:nth-of-type(4)')
    await until('document.activeElement.matches(".cm-content")')
    await key('Home',2)
    await send('Input.insertText',{text:'# 暂存\n\n'})
    await until(rows+'[0]==="暂存"')
    await key('z',2)
    await until(rows+'[0]==="小路"')
    assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("'+raw+'")).docs'),chapters)
    assert.deepEqual(errors,[])
  })
}

test('draft recovery remains accessible above the note at phone widths and with the keyboard open',async t=>{
  const {open,viewport,click,send,until,evaluate,shot,errors}=await launch(t)
  const draft={id:'d'.repeat(32),path:'草稿.md',vaultRoot:'/NoteLume',updatedAt:1700000000000,content:'上次编辑'}
  await viewport(390,844)
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await open(setup+';const s=JSON.parse(localStorage.getItem("'+raw+'"));s.drafts=['+JSON.stringify(draft)+'];localStorage.setItem("'+raw+'",JSON.stringify(s))')
  await until(ready+' && !!document.querySelector("#note-warning:not([hidden])")')
  const fit='(()=>{const row=document.querySelector(".toolbar"),bottom=row.getBoundingClientRect().bottom;'+
    'const shown=[...row.querySelectorAll("button")].filter(e=>e.offsetWidth);return ["note-warning","oh-new","oh-save","oh-source","btn-tools","btn-inspector"].every(id=>shown.some(e=>e.id===id))'+
    ' && shown.every(e=>{const r=e.getBoundingClientRect();return r.top>=0 && r.bottom<=bottom && r.left>=0 && r.right<=innerWidth && e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})})()'
  for(const [w,h] of [[320,568],[360,690],[368,740],[390,844],[740,360],[740,212]]){
    await viewport(w,h,true)
    assert.equal(await evaluate(fit),true,w+'×'+h)
  }
  await viewport(390,844,true)
  await shot('draft-notice-phone')
  await click('#note-warning',true)
  await until('document.querySelector(".nl-note-dialog")?.innerText.includes("草稿.md")')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".nl-note-dialog")')
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("'+raw+'")).drafts.length'),1)
  // A split created on PC adds a pane-switch button on narrow windows.
  await viewport(1280,800,false)
  await click('.nl-pane.focused .nl-pane-strip-btns button:first-child')
  await until('document.querySelectorAll(".nl-pane").length===2 && !document.querySelector("#oh-panes").hidden')
  for (const w of [320,346,360,368,390,405]) {
    await viewport(w,640,true)
    assert.equal(await evaluate(fit),true,'split at '+w)
    assert.ok(await evaluate('document.querySelector("#oh-panes").offsetWidth>=30'))
  }
  const focused='document.querySelector(".nl-pane.focused").dataset.paneId'
  const original=await evaluate(focused)
  await click('#oh-panes',true)
  await until(focused+'!=='+JSON.stringify(original))
  assert.equal(await evaluate(idle),true)
  await viewport(1280,800,false)
  assert.equal(await evaluate('[...document.querySelectorAll(".nl-pane")].filter(el=>el.offsetWidth>0).length'),2)
  assert.ok(await evaluate('document.querySelector("#note-warning").innerText.includes("可恢复草稿")'))
  assert.deepEqual(errors,[])
})
