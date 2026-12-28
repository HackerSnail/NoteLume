import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const bridge = String.raw`
window.qdHistory = []
window.allowed = false
window.online = true
window.installs = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return 'phone'
    if (cmd === 'read_settings_json') return {}
    if (cmd === 'set_ui_lang' || cmd === 'patch_settings_json') return {}
    if (cmd === 'local_git') return { isRepo: false }
    if (cmd === 'qd_vault_files') {
      if (a.session?.vaultId!=='scratch' || a.session?.generation!==1 || !online) throw 'stale'
      allowed = !!a.enabled
      return allowed
    }
    if (cmd === 'qd_eval') {
      qdHistory.push(a)
      if ((a.dir || '').startsWith('/') || 'docDir' in a || 'libsDir' in a) throw 'escape'
      return {expanded: allowed && online && a.session ? '数据来自 ' + a.dir : '无数据权限', diagnostics:[]}
    }
    if (cmd === 'qd_package_install') {
      installs.push(a.reference)
      return '@atoms/demo:1.0.0'
    }
    if (cmd === 'vault_files' && !online) throw 'permission_lost'
    return preview(cmd, a)
  }
}
`

test('identical data directives stay scoped to a note folder, refresh on permission changes and never initiate an install', async t => {
  const { viewport, open, click, until, evaluate, shot, errors, send } = await launch(t)
  const sample = { docs: ['甲', '乙'].map(name => ({
    name: name + '/测试.md', text: '# ' + name + '\n\n.read {sample.txt}\n', modified: 1,
  })), history: [], drafts: [], folders: ['甲', '乙'] }
  await viewport(1280, 800)
  await open('localStorage.setItem("notelume.preview.v2",' + JSON.stringify(JSON.stringify(sample)) + ');' + bridge)
  await click('.tree-file[data-path="甲/测试.md"]')
  const snapshot = 'document.querySelector("#editor .nl-qd")?.textContent.trim()'
  await until(snapshot + '==="无数据权限"')
  const toggle = async (touch = false) => {
    if (touch) {
      // Compact layouts collapse all groups into the file menu. Exercise the
      // visible command palette with an actual tap and IME text insertion.
      await click('#oh-commands', true)
      await until('document.activeElement.matches(".nl-palette-input")')
      await send('Input.insertText', { text: '>允许 Quarkdown' })
      await until('document.querySelector(".nl-palette-item.active .nl-palette-label")?.textContent === "允许 Quarkdown 读取本库数据"')
      await click('.nl-palette-item.active', true)
      return
    }
    await click('[data-group="app"]')
    await until('!!document.querySelector(".nl-menu-pop")')
    assert.ok(await evaluate('(() => { const el=[...document.querySelectorAll(".nl-menu-pop .cv-menu-item")].find(n=>n.innerText.includes("允许 Quarkdown")); if (el) el.id="qd-toggle"; return !!el })()'))
    await click('#qd-toggle')
  }
  await toggle()
  await until('!!document.querySelector(".oh-question")')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".oh-question")')
  assert.equal(await evaluate('allowed'), false)
  await toggle()
  await click('.oh-question .primary')
  await until(snapshot + '==="数据来自 甲"')
  await click('.oh-question .primary')
  await click('.tree-file[data-path="乙/测试.md"]')
  await until(snapshot + '==="数据来自 乙"')
  assert.equal(await evaluate('qdHistory.at(-1).dir'), '乙')
  await shot('qd-folder-pc')
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await viewport(390, 844)
  await toggle(true)
  await until(snapshot + '==="无数据权限"')
  await click('.oh-question .primary', true)
  await toggle(true)
  await until('!!document.querySelector(".oh-question")')
  await shot('qd-consent-phone')
  await click('.oh-question .primary', true)
  await until(snapshot + '==="数据来自 乙"')
  await click('.oh-question .primary', true)
  await evaluate('window.online=false; window.dispatchEvent(new Event("focus"))')
  await until('document.documentElement.hasAttribute("data-access-lost")')
  await until(snapshot + '==="无数据权限"')
  assert.equal(await evaluate('qdHistory.at(-1).session'), null)
  assert.deepEqual(await evaluate('installs'), [])
  assert.deepEqual(errors, [])
})
