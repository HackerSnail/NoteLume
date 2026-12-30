import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const fixture = String.raw`
window.copies = []
window.pastes = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return '2in1'
    if (cmd === 'open_scratch') {
      a.seed[0][1] = '第一段文字'
      a.seed[1][1] = '另一篇文档'
    }
    if (cmd === 'read_settings_json' || cmd === 'patch_settings_json' || cmd === 'set_ui_lang') return {}
    if (cmd === 'local_git') return {isRepo:false}
    if (cmd === 'qd_eval') return {expanded:a.md,diagnostics:[]}
    if (cmd === 'harmony_system' && a.action === 'window') return false
    if (cmd === 'harmony_system' && a.action === 'copyText') {
      copies.push(a.args.content)
      if (window.rejectCopy) throw 'clipboard_error'
      if (window.delayCopy) await new Promise(resolve => { window.finishCopy = resolve })
      return
    }
    if (cmd === 'harmony_system' && a.action === 'requestPaste') {
      pastes.push(a.args)
      if (window.cancelPaste) throw 'cancelled'
      if (window.delayPaste) await new Promise(resolve => { window.finishPaste = resolve })
      return window.pasteText
    }
    return preview(cmd,a)
  }
}
`

const content = 'document.querySelector("#editor .ProseMirror").textContent'
const source = 'document.querySelector("#source-mount .cm-content")'
const stored = 'JSON.parse(localStorage.getItem("notelume.preview.v2")).docs'

async function setup(t, phone = false, text = phone ? '沿河骑行 [[地图|沿途]] #trip $v=t$' : '第一段文字') {
  const p = await launch(t)
  const initial = fixture.replace("= '第一段文字'", () => '= '+JSON.stringify(text))
  if (phone) {
    await p.viewport(320,568)
    await p.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    await p.open(initial.replace("return '2in1'", "return 'phone'"))
  } else {
    await p.viewport(1280,800)
    await p.open(initial)
  }
  await p.until(content+'.length>0')
  const choose = async name => {
    const item = await p.evaluate('(()=>{const el=Array.from(document.querySelectorAll(".nl-menu-pop .cv-menu-item")).find(b=>getComputedStyle(b).visibility!=="hidden"&&b.textContent.trim().startsWith('+JSON.stringify(name)+'));if(!el||el.disabled)return false;el.dataset.testAction="chosen";return true})()')
    assert.equal(item,true,name)
    await p.click('[data-test-action=chosen]',phone)
    await p.evaluate('document.querySelector("[data-test-action=chosen]")?.removeAttribute("data-test-action")')
  }
  p.edit = async name => {
    await p.click(phone ? '[data-group=file]' : '[data-group=edit]',phone)
    await p.until('!!document.querySelector(".nl-menu-pop .cv-menu-item")')
    if (phone) {
      await choose('编辑')
      await p.until('!!document.querySelector(".nl-menu-sub")')
    }
    await choose(name)
  }
  return p
}

test('pasting plain text in a code block keeps the language, indentation and empty lines on a phone', async t => {
  const raw = '~~~js\nold()\n~~~\n\n下一段\n'
  const {click,edit,until,evaluate,errors} = await setup(t,true,raw)
  const code = 'document.querySelector("#editor .ProseMirror pre[data-language=js] code")'
  await until(code+'?.textContent==="old()"')
  await click('#editor .ProseMirror pre code',true)
  await edit('全选')
  await evaluate('window.pasteText="if (ok) {\\r\\n  next()\\r\\n\\r\\n}"')
  await edit('粘贴 ')
  const lines = 'if (ok) {\n  next()\n\n}'
  await until(code+'?.textContent==='+JSON.stringify(lines))
  await click('#oh-save',true)
  await until('!document.querySelector("#filename.dirty")')
  const saved = await evaluate(stored+'[0].text')
  assert.ok(saved.includes('js\n'+lines+'\n') && saved.endsWith('下一段\n'))
  await click('.nl-pane.focused [data-history=undo]',true)
  await until(code+'?.textContent==="old()"')
  await click('#oh-save',true)
  await until('!document.querySelector("#filename.dirty")')
  assert.equal(await evaluate(stored+'[0].text'), raw)
  assert.deepEqual(errors,[])
})

test('compact edit menu preserves inline elements on copy and cut, then undoes a confirmed paste', async t => {
  const {click,edit,until,shot,evaluate,errors} = await setup(t,true)
  const original = '沿河骑行 [[地图|沿途]] #trip $v=t$'
  const undo = '.nl-pane.focused [data-history=undo]'
  await click('#editor .ProseMirror p',true)
  await edit('全选')
  await shot('clipboard-selection-phone')
  await edit('复制')
  assert.deepEqual(await evaluate('copies'),[original])
  await edit('剪切')
  await until(content+'===""')
  assert.deepEqual(await evaluate('copies'),[original,original])
  assert.equal(await evaluate('!!document.querySelector(".nl-hl-bar.show")'),false)
  await click(undo,true)
  await until(content+'.includes("沿河骑行")')
  await edit('全选')
  await evaluate('window.pasteText="第一段\\r\\n下一段"')
  await edit('粘贴 ')
  await until(content+'==="第一段下一段"')
  assert.equal(await evaluate('pastes.length'),1)
  await click(undo,true)
  await click('#oh-save',true)
  await until('!document.querySelector("#filename.dirty")')
  assert.equal(await evaluate(stored+'[0].text'),original)
  assert.deepEqual(errors,[])
})

test('selection controls stay below the sticky bars and Back closes the palette before the selection toolbar', async t => {
  const {click,edit,until,shot,evaluate,viewport,errors} = await setup(t,true)
  const bar = 'document.querySelector(".nl-pane.focused .nl-hl-bar.show")'
  const palette = 'document.querySelector(".nl-hl-pop:not([hidden])")'
  const fits = '(()=>{const b='+bar+',r=b?.getBoundingClientRect();if(!r)return false;'+
    'const h=document.querySelector(".nl-pane.focused .nl-fmt-bar").getBoundingClientRect();'+
    'const p=b.closest(".nl-pane").getBoundingClientRect();return r.top>=h.bottom&&r.bottom<=p.bottom&&r.left>=0&&r.right<=innerWidth&&'+
    '[...b.querySelectorAll("button")].every(n=>{const s=n.getBoundingClientRect();return s.width>=28 && s.height>=36 && s.right<=r.right+1})})()'
  await click('#editor .ProseMirror p',true)
  await edit('全选')
  await until(fits)
  await click('.nl-hl-custom-btn',true)
  await until('!!'+palette)
  assert.ok(await evaluate(palette+'.getBoundingClientRect().right<=innerWidth'))
  assert.equal(await evaluate('window.noteLumeBack()'),true)
  await until('!'+palette+' && !!'+bar)
  await viewport(390,844)
  await until(fits)
  await viewport(844,390,true)
  await evaluate('window.noteLumeKeyboardLimit(220)')
  await until(fits)
  assert.ok(await evaluate(bar+'.offsetHeight<52'))
  await shot('selection-keyboard-phone')
  assert.equal(await evaluate('window.noteLumeBack()'),true)
  await until('!'+bar)
  assert.ok(await evaluate(content+'.includes("沿河骑行")'))
  assert.deepEqual(errors,[])
})

test('text copy, cancelled paste and cut use the native bridge and undo writes the original note back', async t => {
  const {edit,evaluate,click,until,key,errors} = await setup(t)
  await click('#editor .ProseMirror p')
  await edit('全选')
  await edit('复制')
  assert.deepEqual(await evaluate('copies'),['第一段文字'])
  await evaluate('window.rejectCopy=true')
  await edit('剪切')
  assert.equal(await evaluate(content),'第一段文字')
  await evaluate('window.rejectCopy=false;window.cancelPaste=true')
  await edit('粘贴 ')
  assert.equal(await evaluate(content),'第一段文字')
  assert.deepEqual(await evaluate('pastes'),[{title:'粘贴为纯文本',cancel:'取消'}])
  await edit('剪切')
  await until(content+'===""')
  assert.deepEqual(await evaluate('copies'),Array(3).fill('第一段文字'))
  await edit('撤销')
  await until(content+'==="第一段文字"')
  await edit('全选')
  await evaluate('window.cancelPaste=false;window.pasteText="新文本"')
  await edit('粘贴为纯文本')
  await until(content+'==="新文本"')
  await key('s',2)
  await until(stored+'[0].text.trim()==="新文本"')
  await edit('撤销')
  await key('s',2)
  await until(stored+'[0].text.trim()==="第一段文字"')
  assert.deepEqual(errors,[])
})

test('a delayed cut or paste cannot replace later text, change another note or retain its selection menu', async t => {
  const {edit,evaluate,click,until,send,key,errors} = await setup(t)
  await click('#editor .ProseMirror p')
  await edit('全选')
  await evaluate('window.delayCopy=true')
  await edit('剪切')
  await until('!!window.finishCopy')
  await click('#editor .ProseMirror p')
  await send('Input.insertText',{text:'继续输入'})
  await until(content+'.includes("继续输入")')
  await edit('全选')
  const before = await evaluate(content)
  await evaluate('window.finishCopy()')
  await key('s',2)
  await until(stored+'[0].text.trim()==='+JSON.stringify(before))
  await evaluate('window.delayPaste=true;window.pasteText="迟到的内容"')
  await edit('粘贴 ')
  await until('!!window.finishPaste')
  await click('#filetree .tree-file:not(.active)')
  await until(content+'==="另一篇文档"')
  await evaluate('window.finishPaste()')
  await key('s',2)
  assert.equal(await evaluate(content),'另一篇文档')
  assert.equal(await evaluate(stored+'[1].text'),'另一篇文档')
  assert.equal(await evaluate('!!document.querySelector(".nl-hl-bar.show")'),false)
  assert.deepEqual(errors,[])
})

test('the PC edit menu targets CodeMirror, records a single undoable paste and keeps it isolated from other notes', async t => {
  const {edit,click,evaluate,until,viewport,key,errors} = await setup(t)
  await viewport(390,844)
  await click('#oh-source')
  await until(source+'?.offsetWidth>0')
  await viewport(1280,800)
  await click('.cm-line')
  await edit('全选')
  await edit('复制')
  assert.deepEqual(await evaluate('copies'),['第一段文字'])
  await evaluate('window.pasteText="**原文**\\r\\n\\r\\n新内容"')
  await edit('粘贴 ')
  await until(source+'.textContent==="**原文**新内容"')
  await key('s',2)
  await until(stored+'[0].text==="**原文**\\n\\n新内容"')
  await edit('撤销')
  await until(source+'.textContent==="第一段文字"')
  await edit('重做')
  await until(source+'.textContent.includes("新内容")')
  await key('s',2)
  await until('!document.querySelector(".tab.active .dirty, #filename.dirty")')
  await click('#filetree .tree-file:not(.active)')
  await until(source+'.textContent==="另一篇文档"')
  await edit('撤销')
  assert.equal(await evaluate(source+'.textContent'),'另一篇文档')
  assert.deepEqual(errors,[])
})
