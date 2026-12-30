import test from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const bridge = String.raw`
window.actions = []
window.accepted = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return '2in1'
    if (cmd === 'read_settings_json' || cmd === 'set_ui_lang' || cmd === 'patch_settings_json') return {}
    if (cmd === 'local_git') return { isRepo:false }
    if (cmd === 'qd_eval') return { expanded: a.md, diagnostics:[] }
    if (cmd === 'harmony_system' && a.action === 'window') {
      const {operation,ticket,allow} = a.args
      if (operation === 'freeform') return !!window.freeform
      actions.push(a.args)
      if (operation === 'close') window.noteLumeRequestClose('menu')
      if (operation === 'reviewed' && allow) {
        accepted.push({ticket, inert:document.querySelector('#app').inert,
          text:JSON.parse(localStorage.getItem("notelume.preview.v2")).docs[0].text})
      }
      if (operation === 'isFullscreen') return false
      return
    }
    return preview(cmd,a)
  }
}
`

test('system and menu close share one dirty-note guard, cancel preserves edits and approval waits for save', async t => {
  const {open, viewport, click, until, evaluate, send, shot, errors} = await launch(t)
  await viewport(1280, 800)
  await open(bridge)
  const content = 'document.querySelector("#editor .ProseMirror").textContent'
  await until('typeof window.noteLumeRequestClose==="function" && ' + content + '.length>0')
  const dirty = '关窗前的编辑'
  await click('#editor .ProseMirror')
  await send('Input.insertText', { text: dirty })
  await until(content + '.includes("' + dirty + '")')
  assert.equal(await evaluate('window.noteLumeRequestClose("titlebar")'), true)
  await until('!!document.querySelector(".nl-prompt-overlay")')
  await evaluate('window.noteLumeRequestClose("titlebar")')
  await evaluate('window.noteLumeRequestClose("titlebar-again")')
  assert.equal(await evaluate('document.querySelectorAll(".nl-prompt-overlay").length'), 1)
  await shot('close-guard-pc')
  await evaluate('window.noteLumeBack()')
  await until('actions.length>0')
  assert.deepEqual(await evaluate('actions'), [{operation:'reviewed',ticket:'titlebar-again',allow:false}])
  assert.ok(await evaluate(content + '.includes("' + dirty + '")'))
  await click('[data-group="file"]')
  await click('.nl-menu-pop > .cv-menu-item:last-child')
  await until('!!document.querySelector(".nl-prompt-overlay") && actions.at(-1).operation==="close"')
  await viewport(390, 844)
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await shot('close-guard-phone')
  assert.equal(await evaluate('accepted.length'), 0)
  await click('.nl-prompt-overlay .primary', true)
  await until('accepted.length===1')
  const [result] = await evaluate('accepted')
  assert.equal(result.ticket, 'menu')
  assert.equal(result.inert, true)
  assert.ok(result.text.includes(dirty))
  assert.deepEqual(errors, [])
})

test('a lost close reply can be retried and an obsolete reply never unlocks the next review', async t => {
  const {open, until, evaluate, errors} = await launch(t)
  await open(bridge + `
    const original = window.__TAURI_INTERNALS__.invoke
    window.answers = {}
    window.__TAURI_INTERNALS__.invoke = async (cmd,a) => {
      if (cmd==="harmony_system" && a.action==="window" && a.args.operation==="reviewed") {
        if (a.args.ticket === 'lost') throw 'cancelled'
        await new Promise(resolve => { answers[a.args.ticket] = resolve })
        if (a.args.ticket === 'late') throw 'cancelled'
      }
      return original(cmd,a)
    }
  `)
  const locked = 'document.querySelector("#app").inert'
  await until('typeof window.noteLumeRequestClose==="function" && document.querySelector("#editor .ProseMirror")?.textContent.length')
  await evaluate('window.noteLumeRequestClose("lost")')
  await until('!' + locked)
  await evaluate('window.noteLumeRequestClose("late")')
  await until('!!answers.late && ' + locked)
  await evaluate('window.noteLumeRequestClose("retry")')
  await until('!!answers.retry && ' + locked)
  await evaluate('answers.late()')
  assert.equal(await evaluate(locked), true)
  assert.equal(await evaluate('accepted.length'), 0)
  await evaluate('answers.retry()')
  await until('accepted.length===1 && !' + locked)
  assert.equal(await evaluate('accepted[0].ticket'), 'retry')
  assert.deepEqual(errors, [])
})

test('a system close cannot dismiss a pending document import from another app', async t => {
  const {open, viewport, until, evaluate, errors} = await launch(t)
  await viewport(1280, 800)
  await open(bridge + `
    const original = window.__TAURI_INTERNALS__.invoke
    let once = true
    window.__TAURI_INTERNALS__.invoke = async (cmd,a) => {
      if (cmd==="harmony_system" && a.action==="takeDocument" && once) {
        once = false
        return {name:'import.md',data:btoa('import')}
      }
      return original(cmd,a)
    }
  `)
  await until('!!document.querySelector(".oh-external")')
  await evaluate('window.noteLumeRequestClose("import")')
  await until('actions.length===1')
  assert.deepEqual(await evaluate('actions'), [{operation:'reviewed',ticket:'import',allow:false}])
  assert.ok(await evaluate('document.querySelector(".oh-external").open'))
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".oh-external")')
  await evaluate('window.noteLumeRequestClose("clean")')
  await until('accepted.length===1')
  assert.equal(await evaluate('accepted[0].ticket'), 'clean')
  assert.deepEqual(errors, [])
})
