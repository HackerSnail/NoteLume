import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const bridge = String.raw`
window.permit = true
window.generation = 0
window.wrong = true
window.saves = []
window.reads = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return 'phone'
    if (cmd === 'read_settings_json') return {}
    if (cmd === 'set_ui_lang' || cmd === 'patch_settings_json') return {}
    if (cmd === 'local_git') return { isRepo: false }
    if (cmd === 'qd_eval') return { expanded: a.md, diagnostics: [] }
    if (cmd === 'open_vault') {
      if (a.action === 'cancel') return null
      if (a.action === 'reconnect') {
        if (window.wrong) throw 'wrong_vault'
        throw 'temporary_available'
      }
      if (!['once', 'resume'].includes(a.action)) throw 'unexpected'
      window.permit = true
      const result = await preview('open_scratch', {seed:[['欢迎使用 NoteLume.md','重连前正文'],['图.canvas',JSON.stringify({
        nodes:[{id:'n',type:'text',text:'图形',x:0,y:0,width:220,height:110}], edges:[],
      })]]})
      return { ...result, name:'重连测试', temporary:true, session:{vaultId:'test-reconnect',generation:++window.generation} }
    }
    if (cmd === 'vault_files' || cmd === 'read_md_file' || cmd === 'save_note_if_current') {
      window.reads.push([cmd, a.session.generation])
      if (!window.permit) throw 'permission_lost'
      if (a.session.generation !== window.generation) throw 'stale'
    }
    if (cmd === 'save_note_if_current') {
      window.saves.push({session:a.session, args:a.args})
      return preview(cmd, {...a,args:{...a.args,rootId:'scratch'}})
    }
    return preview(cmd,a)
  },
}
window.lose = () => { window.permit=false; window.dispatchEvent(new Event('focus')) }
window.sample = () => JSON.parse(localStorage.getItem('notelume.preview.v2'))
`

test('loss of an active grant keeps the editor and draft, rejects a different folder and restores in place', async t => {
  const { open, send, evaluate, viewport, until, click, key, errors, shot } = await launch(t)
  await viewport(390, 844)
  await open(bridge)
  await until('document.querySelector(".ProseMirror").innerText.includes("重连前正文")')
  await evaluate('window.lose()')
  await until('document.documentElement.hasAttribute("data-access-lost")')
  await click('.ProseMirror')
  await send('Input.insertText', { text: '离线编辑' })
  await key('s', 2)
  await until('window.sample().drafts.some(d=>d.content.includes("离线编辑"))')
  assert.equal(await evaluate('window.saves.length'), 0)
  await shot('grant-lost')
  await click('#oh-reconnect')
  await until('document.querySelector("dialog[open]")?.innerText.includes("原来的笔记库")')
  await click('dialog[open] button')
  assert.ok(await evaluate('document.documentElement.hasAttribute("data-access-lost") && window.generation === 1'))
  await evaluate('window.wrong=false')
  await click('#oh-reconnect')
  await click('dialog[open] button:first-child')
  assert.ok(await evaluate('document.documentElement.hasAttribute("data-access-lost") && window.generation === 1'))
  await click('#oh-reconnect')
  await click('dialog[open] .primary')
  await until('!document.documentElement.hasAttribute("data-access-lost") && window.generation === 2')
  assert.ok(await evaluate('document.querySelector(".ProseMirror").innerText.includes("离线编辑")'))
  await key('s', 2)
  await until('window.sample().docs[0].text.includes("离线编辑") && !window.sample().drafts.length')
  assert.ok(await evaluate('window.saves.length>0 && window.saves.every(s=>s.session.generation===2)'))
  assert.deepEqual(errors, [])
})

test('a reauthorized canvas cannot overwrite a revision written while offline', async t => {
  const { open, viewport, click, send, evaluate, key, shot, errors, until } = await launch(t)
  await viewport(1280, 800)
  await open(bridge)
  await click('.tree-file[data-path="图.canvas"]')
  await until('!!document.querySelector(".cv-node-body")')
  await evaluate('window.lose();window.wrong=false')
  await until('document.documentElement.hasAttribute("data-access-lost")')
  await evaluate('document.querySelector(".cv-node-body").dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))')
  await send('Input.insertText', { text:'本地变动' })
  await evaluate('document.querySelector(".cv-edit").blur()')
  await until('window.sample().drafts.some(d=>d.content.includes("本地变动"))')
  await evaluate('(() => {const data=window.sample(); data.docs[1].text=data.docs[1].text.replace("图形","外部变动");localStorage.setItem("notelume.preview.v2",JSON.stringify(data))})()')
  await click('#oh-reconnect')
  await click('dialog[open] .primary')
  await until('window.generation===2 && document.getElementById("note-warning").innerText.includes("冲突")')
  await key('s',2)
  await until('!!document.querySelector(".nl-note-compare,.nl-note-side")')
  await shot('reconnected-board')
  const text = await evaluate('document.querySelector(".nl-note-dialog").innerText')
  assert.match(text,/外部变动/)
  assert.match(text,/本地变动/)
  await evaluate('window.noteLumeBack()')
  assert.ok(await evaluate('window.sample().docs[1].text.includes("外部变动") && window.sample().drafts.some(d=>d.content.includes("本地变动"))'))
  assert.deepEqual(errors, [])
})
