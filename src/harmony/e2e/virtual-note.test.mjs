import test from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'
import { scrollNote } from './large-note.mjs'

// Keep the file and its drafts outside localStorage so its 5 MiB limit
// cannot hide a partial save. Only the native parser and IO are simulated.
const bridge = String.raw`
window.original = (${scrollNote.toString()})()
window.saved = original
window.rev = 1
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a={}) {
    const {preview} = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return '2in1'
    if (cmd === 'read_settings_json') return {features:{virtualLargeMd:true}}
    if (cmd === 'patch_settings_json' || cmd === 'set_ui_lang') return {}
    if (cmd === 'local_git') return {isRepo:false}
    if (cmd === 'qd_eval') return {expanded:a.md,diagnostics:[]}
    if (cmd === 'read_md_file' && a.rel==='欢迎使用 NoteLume.md') return {text:saved,diskVersion:String(rev)}
    if (cmd === 'md_to_pm_json') return {supported:true,doc:{type:'doc',
      content:a.md.trimEnd().split('\n\n').map(text=>({type:'paragraph',content:[{type:'text',text}]}))}}
    if (cmd === 'write_note_draft') return Date.now()
    if (cmd === 'finish_note_draft') return
    if (cmd === 'save_note_if_current') {
      if (a.args.expected!==String(rev)) throw 'conflict'
      saved=a.args.content
      return {status:'saved',revision:String(++rev)}
    }
    return preview(cmd,a)
  }
}
`

const pane = 'document.querySelector(".nl-pane.focused")'
const editor = 'document.querySelector("#editor .ProseMirror")'
const last = '#editor .ProseMirror p:last-of-type'
const paragraph = '(()=>{const y=document.querySelector(".nl-pane.focused .nl-fmt-bar").getBoundingClientRect().bottom+1;'+
  'return [...'+editor+'.querySelectorAll(":scope > p")].find(p=>p.getBoundingClientRect().bottom>y)?.textContent.slice(0,12)})()'
const endVisible = '(()=>{const r=document.querySelector("'+last+'")?.getBoundingClientRect();'+
  'return '+editor+'.textContent.endsWith("旅程终点") && r?.top>80 && r.bottom<='+pane+'.getBoundingClientRect().bottom})()'

// The selected match, not only the paragraph that used to be under the
// toolbar, must remain visible when the keyboard or orientation changes.
async function rotateSearch({viewport, evaluate, until, shot}, visible, mode, phone) {
  const check = async () => {
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
    await until(visible)
    assert.ok(await evaluate('document.activeElement.matches(".nl-find-input")'))
    assert.equal(await evaluate('document.querySelector(".nl-find-count").textContent'),'1/1')
  }
  await viewport(phone ? 740 : 940,phone ? 360 : 450,phone)
  await check()
  if (phone) {
    await evaluate('window.noteLumeKeyboardLimit(216)')
    await check()
    await shot(mode+'-match-with-keyboard')
    await evaluate('window.noteLumeKeyboardLimit(0)')
  }
  await viewport(phone ? 390 : 1280,phone ? 844 : 800,phone)
  await check()
}

for (const source of [false,true]) {
  test((source?'source':'virtual rich')+' touch find keeps middle and final matches above an unreported floating keyboard', async t => {
    const {open,viewport,send,click,key,until,evaluate,errors,shot} = await launch(t)
    await viewport(1280,800,false)
    await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    await open(source?bridge.replace('virtualLargeMd:true','virtualLargeMd:false'):bridge)
    await until(source?'document.querySelector(".cm-content")?.offsetWidth>0':'!!'+editor+'.querySelector(".nl-spacer")')
    await key('f',2)
    await until('document.activeElement.matches(".nl-find-input")')
    const active = 'document.querySelector(".nl-find-match-active")'
    const bottomSpace = 'parseFloat(getComputedStyle(document.querySelector(".nl-pane.focused .nl-pane-body")).paddingBottom)'
    const aboveKeyboard = '(()=>{const r='+active+'?.getBoundingClientRect();return r?.bottom<=innerHeight/2 && r.top>=document.querySelector(".nl-find-bar").getBoundingClientRect().bottom})()'
    await send('Input.insertText',{text:'4096'})
    await until(active+'?.textContent==="4096"')
    assert.equal(await evaluate(bottomSpace),0,'physical keyboard')
    // The search field is already focused. Touching it again can open a
    // floating keyboard without any native inset or viewport resize.
    await click('.nl-find-input',true)
    await until(aboveKeyboard)
    await viewport(320,754,true)
    await until(aboveKeyboard)
    await shot('floating-find-'+(source?'source':'rich'))
    await evaluate('window.noteLumeKeyboardLimit(350)')
    await until(bottomSpace+'===0 && '+aboveKeyboard)
    await evaluate('window.noteLumeKeyboardLimit(0)')
    await viewport(390,754,true)
    await key('a',2)
    await send('Input.insertText',{text:'旅程终点'})
    await until(active+'?.textContent==="旅程终点" && '+aboveKeyboard)
    await viewport(1280,800,false)
    await until(aboveKeyboard)
    await key('Escape')
    await until('!document.querySelector(".nl-find-bar.show")')
    assert.equal(await evaluate(bottomSpace),0)
    assert.ok(await evaluate('rev===1 && saved===original && !document.querySelector(".tab.dirty")'))
    assert.deepEqual(errors,[])
  })
}

for (const [width,height,phone] of [[390,844,true],[1280,800,false]]) {
  test('virtual note scrolls across unloaded blocks and saves the last paragraph at '+width+'px', async t => {
    const {open,viewport,send,click,key,until,evaluate,errors,shot} = await launch(t)
    await viewport(width,height)
    if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    await open(phone ? bridge.replace("return '2in1'", "return 'phone'") : bridge)
    await until(editor+'.textContent.startsWith("旅程起点") && !!'+editor+'.querySelector(".nl-spacer")')
    await until('document.documentElement.hasAttribute("data-workspace-ready")')
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
    assert.ok(await evaluate('original.length>2097152 && '+editor+'.childElementCount<100'))
    await evaluate(pane+'.scrollTop='+pane+'.scrollHeight/2')
    await until(editor+'.textContent.includes("第 4096 段")')
    const reading = await evaluate(paragraph)
    assert.match(reading,/^第 409\d 段/)
    await viewport(phone ? 844 : 920,phone ? 390 : 720,phone)
    await until(paragraph+'==='+JSON.stringify(reading))
    await viewport(width,height)
    await until(paragraph+'==='+JSON.stringify(reading))
    await evaluate(pane+'.scrollTop='+pane+'.scrollHeight')
    await until(endVisible)
    const gutterFits = '(()=>{const nums=[...'+pane+'.querySelectorAll(".nl-ln-num")];'+
      'return nums.at(-1)?.textContent.length>='+(phone ? 6 : 5)+' && nums.every(n=>n.getBoundingClientRect().left>='+pane+'.getBoundingClientRect().left)})()'
    await until(gutterFits)
    await shot('virtual-end-'+(phone?'phone':'pc'))
    assert.equal(await evaluate(editor+'.childElementCount<100'),true)
    await click(last,phone)
    await send('Input.insertText',{text:'收笔'})
    await until(editor+'.textContent.includes("收笔")')
    const save = async () => {
      if (phone) await click('#oh-save',true)
      else await key('s',2)
      await until('!document.querySelector("#filename.dirty")')
    }
    const undoAndSave = async rev => {
      if (phone) await click('.nl-pane.focused [data-history=undo]',true)
      else await key('z',2)
      await save()
      assert.ok(await evaluate('saved===original && rev==='+rev))
    }
    await save()
    assert.ok(await evaluate('saved.slice(-15).includes("收笔") && saved.replace("收笔","")===original'))
    await undoAndSave(3)
    await click(last,phone)
    await key('a',2)
    await send('Input.insertText',{text:'整篇替换'})
    await until(editor+'.textContent==="整篇替换"')
    await until('parseFloat(getComputedStyle(document.querySelector("#editor")).paddingLeft)==='+(phone ? 32 : 46))
    await save()
    assert.ok(await evaluate('saved.trim()==="整篇替换"'))
    await undoAndSave(5)
    await evaluate(pane+'.scrollTop='+pane+'.scrollHeight')
    await until(endVisible)
    await until(gutterFits)
    // Do not click after the shortcut. A native jump can scroll the pane
    // to the right place and still leave the caret in an unrelated block.
    await click(last,phone)
    await key('Home',2)
    await until(pane+'.scrollTop===0 && '+editor+'.textContent.startsWith("旅程起点")')
    await send('Input.insertText',{text:'开篇'})
    await save()
    assert.ok(await evaluate('saved==="开篇"+original'))
    await undoAndSave(7)
    await click('#editor .ProseMirror p',phone)
    await key('End',2)
    await until(endVisible)
    await send('Input.insertText',{text:'落款'})
    await save()
    assert.ok(await evaluate('saved===original.slice(0,-1)+"落款\\n"'))
    await undoAndSave(9)
    assert.deepEqual(errors,[])
  })

  test('search across virtual paragraphs keeps focus and replacing all 8192 matches is one undo at '+width+'px', async t => {
    const {open,viewport,send,click,key,until,evaluate,errors,shot} = await launch(t)
    await viewport(width,height)
    if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    await open(phone ? bridge.replace("return '2in1'", "return 'phone'") : bridge)
    await until(editor+'.textContent.startsWith("旅程起点") && !!'+editor+'.querySelector(".nl-spacer")')
    const query = '.nl-find-bar.show .nl-find-input'
    const active = 'document.querySelector("#editor .nl-find-match-active")'
    const count = 'document.querySelector(".nl-find-count")?.textContent'
    const hitVisible = '(()=>{const r='+active+'?.getBoundingClientRect();return r?.top>=document.querySelector(".nl-find-bar").getBoundingClientRect().bottom && r.bottom<='+pane+'.getBoundingClientRect().bottom})()'
    async function search(text) {
      await click(query,phone)
      await key('a',2)
      await send('Input.insertText',{text})
      await until(active+'?.textContent==='+JSON.stringify(text))
      await until(hitVisible)
      assert.ok(await evaluate('document.activeElement.matches("'+query+'")'))
    }
    async function save(expected) {
      if (phone) await click('#oh-save',true)
      else await key('s',2)
      await until('!document.querySelector("#filename.dirty")')
      assert.ok(await evaluate('saved==='+expected))
    }
    async function close() {
      if (phone) assert.ok(await evaluate('window.noteLumeBack()'))
      else await click('.nl-find-close')
      await until('!document.querySelector(".nl-find-bar.show")')
    }
    async function replace(value,all) {
      await click('.nl-find-replace-input',phone)
      await key('a',2)
      await send('Input.insertText',{text:value})
      await click('.nl-find-replace-btn:'+(all?'last-child':'first-of-type'),phone)
      await until(count+'==="0/0"')
    }
    async function openBar() {
      if (phone) await click('#btn-tools',true)
      await click('#btn-replace',phone)
      await until('!!document.querySelector(".nl-find-bar.show")')
    }
    await openBar()
    await search('第 4096 段')
    await send('Input.insertText',{text:' 沿河'})
    await until(active+'?.textContent==="第 4096 段 沿河"')
    await search('第 4095 段')
    await rotateSearch({viewport,evaluate,until,shot},hitVisible,'virtual',phone)
    assert.ok(await evaluate('!document.querySelector("#filename.dirty,.nl-hl-bar.show") && rev===1'))
    await shot('virtual-find-'+(phone?'phone':'pc'))
    await replace('转弯处',false)
    await close()
    await save('original.replace("第 4095 段","转弯处")')
    if (phone) await click('.nl-pane.focused [data-history=undo]',true)
    else await key('z',2)
    await save('original')
    await openBar()
    await search('旅程')
    assert.equal(await evaluate(count),'1/2')
    await click('.nl-find-row .nl-find-btn:nth-last-child(2)',phone)
    await until(count+'==="2/2" && '+editor+'.textContent.endsWith("旅程终点")')
    await until(hitVisible)
    // The controls must still be clickable before the next scroll event.
    // The CDP click helper itself scrolls off-screen targets into view.
    assert.ok(await evaluate('(()=>{const p='+pane+', b=p.querySelector(".nl-find-row .nl-find-btn:nth-last-child(2)");'+
      'const r=b.getBoundingClientRect();p.scrollTop=p.scrollHeight/2;'+
      'return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()'))
    await until(editor+'.textContent.includes("第 4096 段")')
    await click('.nl-find-row .nl-find-btn:nth-last-child(2)',phone)
    await until(count+'==="1/2" && '+editor+'.textContent.startsWith("旅程起点")')
    await until(hitVisible)
    await search('第 ')
    assert.equal(await evaluate(count),'1/8192')
    await replace('路线 ',true)
    await close()
    await save('original.replaceAll("第 ","路线 ")')
    if (phone) await click('.nl-pane.focused [data-history=undo]',true)
    else await key('z',2)
    await save('original')
    assert.equal(await evaluate('rev'),5)
    assert.deepEqual(errors,[])
  })

  test('source search places distant matches on screen and updates after replacing and undoing at '+width+'px', async t => {
    const {open,viewport,send,click,key,until,evaluate,errors,shot} = await launch(t)
    await viewport(width,height)
    if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    const source = 'document.querySelector("#source-mount .cm-content")'
    const count = 'document.querySelector(".nl-find-count").textContent'
    const fixture = bridge.replace('virtualLargeMd:true','virtualLargeMd:false')
    await open(phone ? fixture.replace("return '2in1'", "return 'phone'") : fixture)
    await until(source+'?.offsetWidth>0 && '+source+'.textContent.startsWith("旅程起点")')
    if (phone) await click('#btn-tools',true)
    await click('#btn-replace',phone)
    await click('.nl-find-input',phone)
    // Two successive selects in the same field are not a duplicate menu
    // dispatch. Exercise a rapid second Ctrl+A independently of machine load.
    assert.equal(await evaluate('(()=>{const input=document.activeElement;'+
      'for(const value of ["第一次","第二次"]){input.value=value;input.setSelectionRange(value.length,value.length);'+
      'input.dispatchEvent(new KeyboardEvent("keydown",{key:"a",code:"KeyA",ctrlKey:true,bubbles:true,cancelable:true}));'+
      'if(input.selectionStart!==0||input.selectionEnd!==value.length)return false}return true})()'),true)
    const active = source+'.querySelector(".nl-find-match-active")'
    const visible = '(()=>{const r='+active+'?.getBoundingClientRect();return r?.top>=document.querySelector(".nl-find-bar").getBoundingClientRect().bottom && r.bottom<='+pane+'.getBoundingClientRect().bottom})()'
    async function search(text) {
      await key('a',2)
      await send('Input.insertText',{text})
      await until(active+'?.textContent==='+JSON.stringify(text)+' && '+visible)
      assert.ok(await evaluate('document.activeElement.matches(".nl-find-input")'))
    }
    await search('第 4096 段')
    await rotateSearch({viewport,evaluate,until,shot},visible,'source',phone)
    if (phone) {
      await viewport(844,390,true)
      await evaluate('window.noteLumeKeyboardLimit(220)')
    }
    await search('旅程')
    await click('.nl-find-row .nl-find-btn:nth-last-child(2)',phone)
    await until(count+'==="2/2" && '+source+'.textContent.endsWith("旅程终点") && '+visible)
    if (phone) {
      await shot('source-search-landscape')
      await evaluate('window.noteLumeKeyboardLimit(0)')
      await viewport(width,height)
    }
    await search('第 ')
    assert.equal(await evaluate(count),'1/8192')
    await click('.nl-find-replace-input',phone)
    await send('Input.insertText',{text:'路线 '})
    await click('.nl-find-replace-btn:last-child',phone)
    await until(count+'==="0/0" && '+source+'.textContent.includes("路线 ")')
    await key('s',2)
    await until('saved===original.replaceAll("第 ","路线 ")')
    await key('z',2)
    await until(count+'==="1/8192"')
    await until(visible)
    await shot('source-search-'+(phone?'phone':'pc'))
    await key('s',2)
    await until('saved===original && rev===3')
    await click('.nl-find-close',phone)
    await until('!document.querySelector(".nl-find-bar.show,.nl-find-match")')
    assert.deepEqual(errors,[])
  })

  test('switching modes at a distant paragraph keeps the caret and the next character at '+width+'px', async t => {
    const {open,viewport,send,click,key,until,evaluate,errors,shot} = await launch(t)
    await viewport(width,height)
    if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    await open(phone ? bridge.replace("return '2in1'", "return 'phone'") : bridge)
    await until(editor+'.textContent.startsWith("旅程起点") && !!'+editor+'.querySelector(".nl-spacer")')
    const needle = '第 4096 段'
    const toggle = async () => phone ? click('#oh-source',true) : key('e',2)
    const visible = selector => '(()=>{const s=getSelection();if(!s.rangeCount||!s.isCollapsed)return false;'+
      'const target=(s.anchorNode.parentElement.closest("'+selector+'")||s.anchorNode.closest?.("'+selector+'"));'+
      'if(!target?.textContent.includes("'+needle+'")) return false;const r=s.getRangeAt(0).getBoundingClientRect();'+
      'const pane='+pane+',bottom=Math.max(...[...pane.querySelectorAll(".nl-fmt-bar,.nl-pane-strip")].map(b=>b.getBoundingClientRect().bottom));'+
      'return r.height>0 && r.top>=bottom && r.bottom<=pane.getBoundingClientRect().bottom})()'
    await key('f',2)
    await until('document.activeElement.matches(".nl-find-input")')
    await send('Input.insertText',{text:needle})
    await until('document.querySelector(".nl-find-match-active")?.textContent==="第 4096 段"')
    await click('.nl-find-close',phone)
    await until(visible('p'))
    await toggle()
    await until(visible('.cm-line'))
    await shot('source-position-'+(phone?'phone':'pc'))
    await toggle()
    await until(visible('p'))
    await send('Input.insertText',{text:'校订'})
    await key('s',2)
    await until('rev===2')
    assert.ok(await evaluate('saved===original.replace("第 4096 段","校订第 4096 段")'))
    await key('z',2)
    await key('s',2)
    await until('saved===original && rev===3')
    assert.deepEqual(errors,[])
  })
}

for (const auto of [true,false]) {
test('leaving a '+(auto?'default':'manually opened')+' virtual window resets the next note and returning locates the same paragraph', async t => {
  const {open,viewport,send,click,key,until,evaluate,errors} = await launch(t)
  await viewport(1280,800)
  await open(auto ? bridge : bridge.replace('virtualLargeMd:true','virtualLargeMd:false'))
  if (!auto) {
    await until('document.documentElement.hasAttribute("data-workspace-ready") && document.querySelector(".cm-content")?.offsetWidth>0')
    await key('e',2)
    await until('!!document.querySelector("dialog.oh-question[open] .primary")')
    await click('dialog.oh-question[open] .primary')
  }
  await until('document.documentElement.hasAttribute("data-workspace-ready") && !!'+editor+'.querySelector(".nl-spacer")')
  await key('f',2)
  await until('document.activeElement.matches(".nl-find-input")')
  await send('Input.insertText',{text:'第 4096 段'})
  await until('document.querySelector(".nl-find-match-active")?.textContent==="第 4096 段"')
  await click('.nl-find-close')
  await until('getSelection()?.anchorNode?.textContent?.includes("第 4096 段")')
  await click('.tree-file[data-path="Markdown 速查.md"]')
  await until('document.querySelector("#editor h1")?.textContent==="Markdown 速查" && '+pane+'.scrollTop===0')
  if (!auto) {
    await key('e',2)
    await until('document.querySelector(".cm-content")?.offsetWidth>0')
  }
  await click('.tab:first-child')
  await until('document.querySelector(".tab.active .tab-name")?.textContent==="欢迎使用 NoteLume.md" && document.activeElement.matches(".ProseMirror,.cm-content")')
  assert.equal(await evaluate('document.activeElement.matches(".ProseMirror")'),true)
  await until('document.activeElement.matches(".ProseMirror") && getSelection()?.anchorNode?.textContent?.includes("第 4096 段")')
  const pos = await evaluate('(()=>{const r=getSelection().getRangeAt(0).getBoundingClientRect();'+
    'return [r.top,r.bottom,document.querySelector(".nl-fmt-bar").getBoundingClientRect().bottom,'+pane+'.getBoundingClientRect().bottom]})()')
  assert.ok(pos[0]>=pos[2] && pos[1]<=pos[3],JSON.stringify(pos))
  await send('Input.insertText',{text:'归来'})
  await key('s',2)
  await until('saved===original.replace("第 4096 段","归来第 4096 段")')
  if (!auto) {
    await click('.tab:nth-child(2)')
    await until('document.activeElement.matches(".cm-content") && document.activeElement.textContent.includes("Markdown 速查")')
    assert.equal(await evaluate('!!document.querySelector(".tab.dirty")'),false)
    // An unseen revision is a new decision. It must use the source default
    // even when the old version was manually opened as a virtual document.
    await evaluate('window.saved=original.replace("旅程起点","新旅程起点");window.rev++')
    await click('.tab:first-child')
    await until('document.activeElement.matches(".cm-content") && document.activeElement.textContent.startsWith("新旅程起点")')
    assert.equal(await evaluate(pane+'.scrollTop'),0)
  }
  assert.deepEqual(errors,[])
})
}

for (const [source,phone] of [[true,true],[false,false]]) {
  test('over-limit '+(source?'source':'virtual rich')+' replacements leave the document and its undo stack intact', async t=>{
    const {open,viewport,send,click,key,until,evaluate,errors,shot} = await launch(t)
    await viewport(phone?390:1280,phone?844:800)
    if(phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    const fixture = bridge.replace("return '2in1'",phone?"return 'phone'":"return '2in1'")
      .replace('virtualLargeMd:true','virtualLargeMd:'+!source)
      .replace("if (cmd === 'write_note_draft') return Date.now()","if (cmd === 'write_note_draft') {window.wroteDraft=true;return Date.now()}")
    await open(fixture)
    await until(source?'document.querySelector(".cm-content")?.offsetWidth>0':'!!'+editor+'.querySelector(".nl-spacer")')
    if(phone) await click('#btn-tools',true)
    await click('#btn-replace',phone)
    await click('.nl-find-input',phone)
    await send('Input.insertText',{text:'第 '})
    const count='document.querySelector(".nl-find-count").textContent'
    await until(count+'==="1/8192"')
    const replace = async text=>{
      await click('.nl-find-replace-input',phone)
      await key('a',2)
      await send('Input.insertText',{text})
      await click('.nl-find-replace-btn:last-child',phone)
    }
    // The first case would grow to over 100 MiB. In the second, the replacement
    // alone fits, but the original UTF-8 text plus the change exceeds 8 MiB.
    for (const replacement of ['山'.repeat(5000),'山'.repeat(80)]) {
      await replace(replacement)
      await until('document.querySelector("dialog[open] .nl-prompt-msg")?.textContent.includes("8 MiB")')
      assert.ok(await evaluate(count+'==="1/8192" && rev===1 && !window.wroteDraft && !document.querySelector(".tab.dirty")'))
      await shot('replace-limit-'+(phone?'phone':'pc'))
      await click('dialog[open] .primary',phone)
      await until('!document.querySelector("dialog[open]")')
    }
    await replace('行程 ')
    await until(count+'==="0/0"')
    await key('s',2)
    await until('rev===2 && saved===original.replaceAll("第 ","行程 ")')
    await key('z',2)
    await key('s',2)
    await until('rev===3 && saved===original')
    assert.deepEqual(errors,[])
  })
}

test('large-note conversion explains unsupported text and transport errors without losing unsaved source edits',async t=>{
  const {open,viewport,send,click,key,until,evaluate,shot,errors}=await launch(t)
  await viewport(390,844)
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  const fixture=bridge.replace("return '2in1'","return 'phone'").replace('virtualLargeMd:true','virtualLargeMd:false')
    .replace("if (cmd === 'md_to_pm_json') return",String.raw`
      if (cmd === 'md_to_pm_json' && window.failParse==='unsupported') return {supported:false}
      if (cmd === 'md_to_pm_json' && window.failParse==='error') throw 'bridge'
      if (cmd === 'md_to_pm_json') return`)
  await open(fixture)
  const src='document.querySelector(".cm-content")'
  const confirm='dialog.oh-question[open] .primary'
  const prompt='document.querySelector("dialog.oh-question[open] .nl-prompt-msg")?.textContent'
  await until(src+'?.textContent.startsWith("旅程起点")')
  await click('.cm-line',true)
  await key('Home',2)
  await send('Input.insertText',{text:'补记'})
  await until(src+'.textContent.startsWith("补记旅程起点") && !!document.querySelector(".tab.dirty")')
  const toggle=async()=>{
    await click('#oh-source',true)
    await until(prompt+'?.includes("分段显示正文")')
    await click(confirm,true)
  }
  for(const [failure,notice] of [['unsupported','暂不支持'],['error','稍后重试']]){
    await evaluate('window.failParse='+JSON.stringify(failure))
    await toggle()
    await until(prompt+'?.includes("'+notice+'")')
    if(failure==='unsupported') await shot('large-note-unsupported-phone')
    await click(confirm,true)
    assert.ok(await evaluate(src+'.offsetWidth>0 && '+src+'.textContent.startsWith("补记旅程起点") && saved===original && rev===1'))
  }
  await evaluate('window.failParse=null')
  await toggle()
  await until('!!'+editor+'.querySelector(".nl-spacer") && '+editor+'.textContent.startsWith("补记旅程起点")')
  await click('#oh-save',true)
  await until('saved==="补记"+original && rev===2')
  // The confirmed model is already available on the same open note.
  await click('#oh-source',true)
  await until(src+'.offsetWidth>0')
  await click('#oh-source',true)
  await until(editor+'.offsetWidth>0 && !document.querySelector("dialog[open]")')
  // A source edit invalidates the previous model. Cancelling the new
  // conversion must leave both the unsaved source and saved copy intact.
  await click('#oh-source',true)
  await until(src+'.offsetWidth>0')
  await click('.cm-line',true)
  await key('Home',2)
  await send('Input.insertText',{text:'再'})
  await until(src+'.textContent.startsWith("再补记旅程起点")')
  await click('#oh-source',true)
  await until(prompt+'?.includes("分段显示正文")')
  await key('Escape')
  await until('!document.querySelector("dialog[open]")')
  assert.ok(await evaluate(src+'.offsetWidth>0 && '+src+'.textContent.startsWith("再补记旅程起点") && saved==="补记"+original && rev===2'))
  await toggle()
  await until(editor+'.offsetWidth>0 && '+editor+'.textContent.startsWith("再补记旅程起点")')
  await click('#oh-save',true)
  await until('saved==="再补记"+original && rev===3')
  assert.deepEqual(errors,[])
})

test('large source jumps put both the viewport and the next keystroke at the document edge',async t=>{
  const {open,viewport,send,click,key,until,evaluate,errors} = await launch(t)
  await viewport(1280,800)
  await open(bridge.replace('virtualLargeMd:true','virtualLargeMd:false'))
  const firstLine = '#source-mount .cm-line'
  await until('document.querySelector("'+firstLine+'")?.textContent.includes("旅程起点")')
  await click(firstLine)
  await key('End',2)
  await until('document.querySelector(".cm-content").textContent.includes("旅程终点")')
  await send('Input.insertText',{text:'完'})
  await key('s',2)
  await until('saved===original+"完"')
  await key('z',2)
  await key('Home',2)
  await until('document.querySelector("'+firstLine+'")?.textContent.includes("旅程起点") && '+pane+'.scrollTop===0')
  await send('Input.insertText',{text:'起'})
  await key('s',2)
  await until('saved==="起"+original')
  assert.deepEqual(errors,[])
})
