import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { launch } from './browser.mjs'

const file = name => readFileSync(new URL('../../../examples/notelume-plugins/hello/' + name, import.meta.url), 'utf8')
const bridge = 'window.pluginSource = ' + JSON.stringify(file('main.js')) + ';window.manifest = ' +
  JSON.stringify(file('manifest.json')) + ';' + String.raw`
window.seen = 0
window.permit = true
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return 'pc'
    if (cmd === 'read_settings_json') return {}
    if (cmd === 'set_ui_lang' || cmd === 'patch_settings_json') return {}
    if (cmd === 'local_git') return { isRepo: false }
    if (cmd === 'qd_eval') return { expanded: a.md, diagnostics: [] }
    if (cmd === 'vault_files') {
      if (!window.permit) throw 'permission_lost'
      const req = a.request
      if (req.action === 'listPlugins') return {packages:[
        {dirName:'hello',baseDir:'.notelume-plugins',manifestRaw:manifest,mainExists:true},
        {dirName:'blocked',baseDir:'.notelume-plugins',manifestRaw:JSON.stringify({
          id:'blocked',name:'联网插件',permissions:['network']
        }),mainExists:true}
      ],legacyFlat:[]}
      if (req.action === 'readPlugin') {
        seen++
        if (req.path !== '.notelume-plugins/hello/main.js' || req.manifest !== manifest) throw 'escape'
        return {source:pluginSource,scope:'hello-scope',fingerprint:pluginSource}
      }
    }
    return preview(cmd, a)
  }
}
`

test('a separately enabled plugin rule only replaces fresh typing and can be undone on a compact screen', async t => {
  const {open,viewport,until,click,evaluate,send,errors,shot} = await launch(t)
  const rules = 'export default {onInit(c){c.registerInputRule((v,a,b,text)=>{'+
    'if(text!=="~")return false;v.dispatch(v.state.tr.insertText("≈",a,b));return true})}}'
  await viewport(1280,800)
  await open(bridge + '\nwindow.pluginSource='+JSON.stringify(rules))
  await until('!!document.querySelector("#plugins .plugin-item > button")')
  await click('#plugins .plugin-item > button')
  await click('.oh-plugin-consent .primary')
  const toggle = '#plugins .oh-plugin-rule input'
  const body = 'document.querySelector("#editor .ProseMirror").textContent'
  await until('!!document.querySelector("'+toggle+'")')
  assert.equal(await evaluate('document.querySelector("'+toggle+'").checked'),false)
  const before = await evaluate(body)
  await click('#editor .ProseMirror h1')
  await send('Input.insertText',{text:'~'})
  await pause(180)
  const manual = await evaluate(body)
  assert.equal(manual.replace('~',''),before)
  await click(toggle)
  await shot('plugin-input')
  await viewport(390,844)
  assert.equal(await evaluate('document.documentElement.dataset.drawer'), undefined, 'a mouse click on a checkbox must not cover the editor')
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await click('#editor .ProseMirror h1',true)
  await send('Input.insertText',{text:'~'})
  await until(body+'.includes("≈")')
  const typed = await evaluate(body+'.replace("≈","~")')
  await click('.nl-pane.focused [data-history=undo]',true)
  await until(body+'==='+JSON.stringify(typed))
  await click('.nl-pane.focused [data-history=undo]',true)
  await until(body+'==='+JSON.stringify(manual))
  await viewport(1280,800)
  await click('#plugins .plugin-item > button')
  await until('!document.querySelector("'+toggle+'")')
  await click('#plugins .plugin-item > button')
  await click('.oh-plugin-consent .primary')
  await until('!!document.querySelector("'+toggle+'")')
  assert.equal(await evaluate('document.querySelector("'+toggle+'").checked'),false)
  assert.deepEqual(errors,[])
})

test('plugin consent applies to the reviewed source, runs the sample in isolation and revokes it on grant loss', async t => {
  const { open, viewport, until, click, evaluate, shot, key, errors } = await launch(t)
  await viewport(1280, 800)
  await open(bridge)
  await until('document.querySelectorAll("#plugins .plugin-item").length===2')
  const first = '#plugins .plugin-item > button'
  assert.equal(await evaluate('seen'), 0)
  assert.equal(await evaluate('document.querySelectorAll("#plugins .plugin-item > button").length'), 1)
  assert.match(await evaluate('document.querySelector("#plugins .plugin-status.err").textContent'), /联网/)
  await click(first)
  await until('!!document.querySelector(".oh-plugin-consent")')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".oh-plugin-consent")')
  assert.equal(await evaluate('!!document.querySelector(".plugin-cmds")'), false)
  await click(first)
  await evaluate('pluginSource+="\\n// changed"')
  await click('.oh-plugin-consent .primary')
  await until('document.querySelector(".plugin-banner")?.textContent.includes("外部修改")')
  assert.equal(await evaluate('!!document.querySelector(".plugin-cmds")'), false)
  await click(first)
  await viewport(320, 568)
  await click('.oh-plugin-body summary')
  await shot('plugin-review')
  assert.ok(await evaluate('document.querySelector(".oh-plugin-consent .primary").getBoundingClientRect().bottom <= innerHeight'))
  await click('.oh-plugin-consent .primary')
  await viewport(1280, 800)
  await until('document.querySelectorAll(".plugin-cmds button").length===2 || !!document.querySelector(".plugin-banner")')
  const error = await evaluate('document.querySelector(".plugin-banner")?.innerText')
  assert.equal(error, undefined)
  await shot('plugin-panel')
  const editor = '#editor .ProseMirror'
  await click(editor)
  const before = await evaluate('document.querySelector("#editor .ProseMirror").textContent')
  await click('.plugin-cmds button')
  await until('document.querySelector("#editor .ProseMirror").textContent.length>' + before.length)
  const after = await evaluate('document.querySelector("#editor .ProseMirror").textContent')
  assert.ok(after.length > before.length)
  await key('z', 2)
  await until('document.querySelector("#editor .ProseMirror").textContent.length===' + before.length)
  await key('s', 2)
  await click('.plugin-cmds button:last-child')
  await until('document.querySelector("dialog.oh-question")?.innerText.includes("Hello from")')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector("dialog.oh-question")')
  await click('.tree-file[data-path="Markdown 速查.md"]')
  await shot('plugin-note-switch')
  await until('document.querySelector("#editor .ProseMirror h1")?.textContent==="Markdown 速查"')
  assert.equal(await evaluate('document.querySelectorAll(".plugin-cmds button").length'), 2)
  assert.equal(await evaluate('seen'), 5)
  await click('#plugins .plugin-reload')
  await until('!document.querySelector(".plugin-cmds") && !!document.querySelector("#plugins .plugin-item > button")')
  await click(first)
  await click('.oh-plugin-consent .primary')
  await until('document.querySelectorAll(".plugin-cmds button").length===2')
  await evaluate('permit=false; window.dispatchEvent(new Event("focus"))')
  await until('document.documentElement.hasAttribute("data-access-lost")')
  assert.equal(await evaluate('!!document.querySelector(".plugin-cmds")'), false)
  assert.deepEqual(errors, [])
})
