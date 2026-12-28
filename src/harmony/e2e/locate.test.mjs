import test from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const bridge = String.raw`
window.pick = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return 'phone'
    if (cmd === 'read_settings_json' || cmd === 'set_ui_lang' || cmd === 'patch_settings_json') return {}
    if (cmd === 'local_git') return { isRepo: false }
    if (cmd === 'qd_eval') return { expanded:a.md, diagnostics:[] }
    if (cmd === 'open_vault') {
      const result = await preview('open_scratch', {seed:[]})
      return {...result, name:"位置测试", temporary:true, session:{vaultId:"test-location",generation:9}}
    }
    if (cmd === 'pick_nearby') {
      pick.push(a)
      return {name:'同名.md',data:btoa('# picked')}
    }
    return preview(cmd,a)
  }
}
`

test('locate unfolds only the active path and uses the selected folder for reviewed imports', async t => {
  const { open, send, click, until, viewport, evaluate, shot, errors } = await launch(t)
  const state = { docs:['甲/子目录/同名.md', '乙/同名.md'].map(name => ({name, text:'# ' + name, modified:1})),
    history:[], drafts:[], folders:['甲','甲/子目录','乙'] }
  await viewport(1280, 800)
  await open('localStorage.setItem("notelume.preview.v2",' + JSON.stringify(JSON.stringify(state)) + ');' + bridge)
  await click('.tree-file[data-path="甲/子目录/同名.md"]')
  for (const folder of ['甲/子目录', '甲', '乙']) await click('summary[data-path="' + folder + '"]')
  await click('[data-group="file"]')
  assert.ok(await evaluate('(() => {const item=[...document.querySelectorAll(".nl-menu-pop .cv-menu-item")].find(i=>i.textContent.trim()==="在文件树中定位"); if(item)item.id="locate";return !!item})()'))
  await click('#locate')
  const highlighted = 'document.querySelector(".oh-located")?.dataset.path==="甲/子目录/同名.md"'
  await until(highlighted)
  await until('document.querySelector("#oh-location bdi").textContent==="甲/子目录/同名.md"')
  assert.deepEqual(await evaluate('[...document.querySelectorAll("details[data-path]")].map(node=>node.open)'), [true,true,false])
  await shot('locate-pc')
  await click('#oh-unlocate')
  await send('Emulation.setTouchEmulationEnabled', { enabled:true,maxTouchPoints:5 })
  await viewport(390, 844)
  await click('#oh-commands', true)
  await send('Input.insertText', { text:'>在文件树中定位' })
  await click('.nl-palette-item.active', true)
  await until('document.documentElement.dataset.drawer==="files" && ' + highlighted)
  await shot('locate-phone')
  await click('#oh-nearby', true)
  await until('!!document.querySelector(".oh-external[open]")')
  assert.deepEqual(await evaluate('pick'), [{session:{vaultId:'test-location',generation:9},rel:state.docs[0].name}])
  assert.match(await evaluate('document.querySelector(".oh-external-target").textContent'), /甲\/子目录\/同名-2.md$/)
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("notelume.preview.v2")).docs.length'), 2)
  assert.deepEqual(errors, [])
})
