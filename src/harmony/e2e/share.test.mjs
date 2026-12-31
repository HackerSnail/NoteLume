import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const bridge = String.raw`
window.queue = [{ sharedClip:{text:'来自分享的正文\n\n<img src="https://example.invalid/p.png">', title:'手机剪藏', folder:'other', id:19,template:'private.md'} }]
window.saved = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return 'phone'
    if (cmd === 'read_settings_json') return {clip:{folder:'Clippings',enabled:false,openAfterSave:false}}
    if (cmd === 'set_ui_lang' || cmd === 'patch_settings_json') return
    if (cmd === 'local_git') return {isRepo:false}
    if (cmd === 'qd_eval') return {expanded:a.md, diagnostics:[]}
    if (cmd === 'harmony_system' && a.action === 'takeDocument') {
      const item = queue.shift()
      if (item === false) throw 'cancelled'
      return item || null
    }
    if (cmd === 'commit_clip') saved.push(a)
    if (cmd === 'clip_inbox' || cmd === 'fetch_remote_image_data_uri') throw new Error('unexpected side effect')
    return preview(cmd, a)
  }
}
`

test('cold and warm shares wait for review, preserve order and save only to the visible notebook', async t => {
  const {open,click,until,evaluate,viewport,shot,send,errors} = await launch(t)
  await viewport(390,844)
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await open(bridge)
  const title = 'document.querySelector(".oh-clip[open] input[name=title]")?.value'
  await until(title + '==="手机剪藏"')
  assert.equal(await evaluate('document.querySelector(".oh-clip input[name=folder]").value'),'Clippings')
  assert.equal(await evaluate('document.querySelector(".oh-clip footer button").hidden'),true)
  await evaluate('queue.push(false,{sharedClip:{link:true,text:"https://share.example.invalid/a"}});window.noteLumeOpenDocument()')
  await click('.oh-clip .primary',true)
  await until('!!document.querySelector(".oh-clip-preview:not([hidden])")')
  assert.equal(await evaluate('document.querySelectorAll(".oh-clip-article a,.oh-clip-article img").length'),0)
  assert.deepEqual(await evaluate('[queue.length,saved.length]'),[2,0])
  await shot('share-text-phone')
  await click('.oh-clip .primary',true)
  await until(title + '==="share.example.invalid"')
  const saved = await evaluate('saved')
  assert.equal(saved.length,1)
  assert.equal(saved[0].id,null)
  assert.equal(saved[0].session.generation,1)
  assert.match(saved[0].clip.path,/^Clippings\//)
  assert.match(saved[0].clip.content,/来自分享的正文/)
  await viewport(1280,800)
  await shot('share-link-pc')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".oh-clip")')
  assert.equal(await evaluate('saved.length'),1)
  assert.deepEqual(errors,[])
})

test('a disconnected share receiver stops retrying and accepts the next native notification', async t => {
  const {open,until,evaluate,errors} = await launch(t)
  await open(bridge + `
    window.reads = 0
    const original = window.__TAURI_INTERNALS__.invoke
    window.__TAURI_INTERNALS__.invoke = async (cmd,a) => {
      if (cmd==='harmony_system' && a.action==='takeDocument' && ++window.reads <= 12) throw 'cancelled'
      return original(cmd,a)
    }
  `)
  await until('window.reads>=9')
  assert.equal(await evaluate('window.reads'),9)
  assert.equal(await evaluate('!!document.querySelector(".oh-clip")'),false)
  await evaluate('window.reads = 12; window.noteLumeOpenDocument()')
  await until('!!document.querySelector(".oh-clip[open]")')
  assert.equal(await evaluate('saved.length'),0)
  assert.deepEqual(errors,[])
})
