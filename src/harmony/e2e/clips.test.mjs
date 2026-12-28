import test from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const activate = async (env, group = 'file', label = '网页剪藏', touch = false) => {
  await env.click('[data-group="' + group + '"]', touch)
  const row = await env.evaluate('(() => {const e=[...document.querySelectorAll(".nl-menu-pop .cv-menu-item")].find(e=>e.innerText.trim().startsWith(' +
    JSON.stringify(label) + '));if (e) {e.id="test-clip-row";return true} return false})()')
  assert.ok(row, label)
  await env.click('#test-clip-row', touch)
}

test('clip a link with touch, review, correct and save a second copy from a PC', async t => {
  const env = await launch(t)
  const { open, viewport, until, shot, evaluate, click, key, send, errors } = env
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await viewport(390, 844)
  await open('window.notes=()=>JSON.parse(localStorage.getItem("notelume.preview.v2")).docs')
  const count = await evaluate('notes().length')
  const edit = async (touch) => {
    await activate(env, 'file', '网页剪藏', touch)
    await until('!!document.querySelector(".oh-clip[open]")')
    await click('.oh-clip input[name=title]', touch)
    await send('Input.insertText', { text: '笔记里的参考' })
    await click('.oh-clip input[name=url]', touch)
    await send('Input.insertText', { text: 'https://example.invalid/read' })
    await click('.oh-clip .primary', touch)
    await until('!!document.querySelector(".oh-clip-preview:not([hidden])")')
    assert.match(await evaluate('document.querySelector(".oh-clip-preview > pre").textContent'), /参考\]\(https:\/\/example.invalid\/read\)/)
    assert.equal(await evaluate('document.querySelectorAll(".oh-clip a").length'), 0)
  }
  await edit(true)
  assert.match(await evaluate('document.querySelector(".oh-clip-article h1").innerText'), /笔记里的参考/)
  await shot('clip-review-phone')
  await click('.oh-clip-bar button', true)
  assert.match(await evaluate('document.querySelector(".oh-clip-preview > pre").innerText'), /template: article/)
  await click('.oh-clip-bar button', true)
  await evaluate('window.noteLumeBack()')
  assert.ok(await evaluate('document.querySelector(".oh-clip-preview").hidden'))
  await click('.oh-clip textarea', true)
  await send('Input.insertText', { text: '修改后的**摘录**\n\n<img src="https://example.invalid/img">\n\n[[/读书/一|我的笔记]] [[目标|<img src=x>]]' })
  for (const [w, h] of [[320, 568], [320, 290], [740, 360], [390, 844]]) {
    await viewport(w, h)
    const metrics = await evaluate('(() => {const e=document.querySelector(".oh-clip"); const b=e.querySelector(".primary").getBoundingClientRect(); return [e.scrollWidth-e.clientWidth,e.scrollHeight-e.clientHeight,b.right,b.bottom]})()')
    assert.ok(metrics[0] <= 1 && metrics[1] <= 1 && metrics[2] <= w && metrics[3] <= h, JSON.stringify(metrics))
    await shot('clip-' + w + '-' + h)
  }
  await click('.oh-clip .primary', true)
  await until('!!document.querySelector(".oh-clip-preview:not([hidden])")')
  assert.ok(await evaluate('document.querySelector(".oh-clip-preview > pre").textContent.includes("修改后的**摘录**")'))
  assert.equal(await evaluate('document.querySelectorAll(".oh-clip img[src]").length'), 0)
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".oh-clip-article p .oh-clip-link")].map(n=>n.textContent)'), ['我的笔记', '<img src=x>'])
  assert.equal(await evaluate('notes().length'), count)
  await click('.oh-clip .primary', true)
  await until('!document.querySelector(".oh-clip")')
  assert.equal(await evaluate('notes().length'), count + 1)
  const first = await evaluate('notes().at(-1)')
  await viewport(1280, 800)
  await edit(false)
  assert.ok((await evaluate('document.querySelector(".oh-clip-target").textContent')).endsWith(first.name.replace('.md', '-2.md')))
  assert.match(await evaluate('document.querySelector(".oh-clip-status").textContent'), /自动编号/)
  await shot('clip-pc')
  await key('s', 2)
  await until('!document.querySelector(".oh-clip")')
  assert.equal(await evaluate('notes().at(-1).name'), first.name.replace('.md', '-2.md'))
  assert.deepEqual(await evaluate('notes().at(-2)'), first)
  assert.deepEqual(errors, [])
})

const bridge = String.raw`
window.incoming = {id:31, payload:{title:"测试来源",url:"https://example.invalid/clip",siteName:"测试网页",tags:["摘录"],
  clipType:"selection",markdown:"用户确认前不能落盘。"}}
window.receiver = { running:false, pending:0 }
window.writes = []
window.savedOptions = []
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a={}) {
    const {preview} = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return 'pc'
    if (cmd === 'read_settings_json') return {clip:{openAfterSave:true, enabled:true}}
    if (cmd === 'patch_settings_json') { savedOptions.push(a.changes); return }
    if (cmd === 'set_ui_lang') return
    if (cmd === 'local_git') return {isRepo:false}
    if (cmd === 'qd_eval') return {expanded:a.md,diagnostics:[]}
    if (cmd === 'clip_inbox') {
      if (a.request.op === 'configure') receiver={running:a.request.enabled, port:3211, pending:a.request.enabled ? 1 : 0}
      if (a.request.op === 'peek') return incoming
      return receiver
    }
    if (cmd === 'commit_clip') {
      if (!receiver.pending || a.id !== incoming.id) throw 'stale'
      writes.push(a)
      receiver.pending=0
      return preview(cmd,{...a,id:null})
    }
    return preview(cmd,a)
  }
}
`

test('local extension review requires an explicit choice and never enables itself on startup', async t => {
  const env = await launch(t)
  const { open, viewport, until, shot, evaluate, click, errors } = env
  await viewport(1280, 800)
  await open(bridge)
  await activate(env, 'app', '网页剪藏设置')
  await until('!!document.querySelector(".oh-clip-settings input[type=checkbox]")')
  const toggle = '.oh-clip-settings input[type=checkbox]'
  assert.equal(await evaluate('document.querySelector("' + toggle + '").checked'), false)
  await click(toggle)
  await click('.oh-clip-settings .nl-ap-top button')
  await until('document.querySelector(".oh-clip-settings .nl-panel-status").innerText.includes("3211")')
  assert.equal(await evaluate('JSON.stringify(savedOptions).includes(\'"enabled":true\')'), false)
  await viewport(320, 568)
  await shot('clip-settings-320')
  await click('.oh-clip-settings .nl-ap-top button:last-child')
  await click('#oh-clip-inbox')
  await until('!!document.querySelector(".oh-clip[open]")')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".oh-clip")')
  assert.equal(await evaluate('writes.length'), 0)
  assert.equal(await evaluate('receiver.pending'), 1)
  await click('#oh-clip-inbox')
  await until('!!document.querySelector(".oh-clip[open]")')
  await click('.oh-clip .primary')
  await until('!!document.querySelector(".oh-clip-preview:not([hidden])")')
  await shot('clip-inbox-320')
  assert.equal(await evaluate('writes.length'), 0)
  await click('.oh-clip .primary')
  await until('writes.length===1 && document.querySelector(".ProseMirror").innerText.includes("用户确认")')
  assert.ok(await evaluate('writes[0].session.generation===1 && writes[0].clip.content.includes("template: highlight")'))
  assert.ok(await evaluate('document.querySelector("#oh-clip-inbox").hidden'))
  assert.deepEqual(errors, [])
})
