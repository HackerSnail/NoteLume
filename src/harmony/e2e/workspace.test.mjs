import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { launch } from './browser.mjs'

// Only native interfaces are stubbed. These requests never reach a network,
// picker or real vault. The editor, import queue, dialogs and AI transport
// are the same minified code packaged in the HAP.
const bridge = String.raw`
window.calls = { prompts: [], word: [], archives: [] }
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a) {
    const baseUrl = 'https://fixture.invalid/v1'
    if (cmd === 'harmony_info') return 'phone'
    if (cmd === 'read_settings_json') return {
      ai: { model: 'example-harmony-test', baseUrl, apiKey: '', keys: {} },
      harmonyAi: { endpoint: baseUrl, vaultId: 'scratch', doc: false, vault: false },
    }
    if (cmd === 'patch_settings_json' || cmd === 'set_ui_lang') return {}
    if (cmd === 'qd_eval') return { expanded: a.md, diagnostics: [] }
    if (cmd === 'local_git') return { isRepo: false }
    if (cmd === 'harmony_system' && a.action === 'takeDocument') {
      if (Object.keys(a.args).length) throw Error('FileOpen must not accept a path')
      return window.incoming?.shift() || null
    }
    if (cmd === 'harmony_system' && a.action === 'pickSkill') return {
      name: 'SKILL.md',
      data: btoa('---\nname: My Skill\ndescription: REDACTED-META\n---\nQM-FIXTURE-INSTRUCTION'),
    }
    if (cmd === 'harmony_ai') {
      if (a.request.op === 'start') {
        calls.prompts.push(a.request.body)
        return
      }
      if (a.request.op === 'read') return {
        chunks: [btoa('data: {"choices":[{"delta":{"content":"FIXTURE-OK"}}]}\n\ndata: [DONE]\n\n')], done: true, code: 200,
      }
      return
    }
    if (cmd === 'chat_archive' && a.data) calls.archives.push(a.data)
    if (cmd === 'preview_word') return {
      title: 'Word 复核', plannedDocRel: 'Word 复核.md', images: [], warnings: [{ code: 'W', message: '请核对表格' }],
      md: '---\nsource: HIDDEN-FIELD\n---\n# 测试导入\n\n内容齐全\n\n<table><tr><td colspan="2">合并</td></tr></table>\n\n<img src="https://fixture.invalid/no-request.png">',
    }
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'docx_commit') {
      calls.word.push(a.args)
      const docRel = a.args.newTitle + '.md'
      await preview('write_md_file', { input: { rel: docRel, text: a.args.md } })
      return { docRel, updatedIndex: {} }
    }
    return preview(cmd, a)
  },
}
`

test('cold and warm FileOpen requests are reviewed one at a time on phone and PC', async t => {
  const { open, send, click, until, viewport, evaluate, errors, shot } = await launch(t)
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await viewport(390, 844)
  const incoming = (name, text) => ({ name, data: Buffer.from(text).toString('base64') })
  const source = '\uFEFF# 从文件管理器打开\r\n\r\n测试副本  \r\n'
  await open(bridge + '\nwindow.incoming=' + JSON.stringify([incoming('文件甲.md', '# 不保存')]))
  const documents = 'JSON.parse(localStorage.getItem("notelume.preview.v2")).docs'
  const count = await evaluate(documents + '.length')
  await until('document.querySelector(".oh-external-head strong")?.textContent==="文件甲.md"')
  await shot('launch-phone')
  const items = [incoming('文件乙.markdown', source), [{ displayName: '导入.docx', srcB64: 'V29yZA==' }]]
  await evaluate('incoming.push(...' + JSON.stringify(items) + '); window.noteLumeOpenDocument()')
  assert.equal(await evaluate('incoming.length'), 2)
  await evaluate('window.noteLumeBack()')
  await until('document.querySelector(".oh-external-head strong")?.textContent==="文件乙.markdown"')
  assert.equal(await evaluate(documents + '.length'), count)
  await click('.oh-external .primary', true)
  await until('!!document.querySelector(".nl-docx-overlay")')
  assert.equal(await evaluate(documents + '.at(-1).text'), source)
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".nl-docx-overlay")')
  assert.equal(await evaluate('calls.word.length'), 0)
  await viewport(1280, 800)
  await until('document.querySelector(".oh-question")?.innerText.includes("0/1")')
  await evaluate('incoming.push(' + JSON.stringify(items[0]) + '); window.noteLumeOpenDocument()')
  assert.equal(await evaluate('incoming.length'), 1)
  await click('.oh-question .primary')
  await until('document.querySelector(".oh-external-target")?.textContent.endsWith("文件乙-2.markdown")')
  await shot('launch-pc')
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate(documents + '.length'), count + 1)
  assert.equal(await evaluate('!!document.querySelector(".oh-external")'), false)
  assert.deepEqual(errors, [])
})

test('touch Word review, edit and cancel at phone sizes, with a desktop resize', async t => {
  const { open, send, drop, fixture, click, key, until, viewport, evaluate, errors, shot } = await launch(t)
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await viewport(390, 844)
  await open(bridge)
  const file = fixture('import.docx', 'stub: the native converter responds with sample Markdown')
  const review = async () => {
    await drop('#editor', [file])
    await until('!!document.querySelector(".nl-docx-cm .cm-content")')
  }
  await review()
  assert.equal(await evaluate('document.querySelector(".nl-docx-render td").colSpan'), 2)
  assert.equal(await evaluate('document.querySelector(".nl-docx-render").innerText.includes("HIDDEN-FIELD")'), false)
  assert.equal(await evaluate('!!document.querySelector(".nl-docx-render img[src]")'), false)
  await shot('phone-word')
  await click('.nl-docx-switch button:last-child', true)
  await click('.nl-docx-cm .cm-content', true)
  await key('a', 2)
  await send('Input.insertText', { text: '# 复核后的正文\n\n保留这一段。' })
  await until('document.querySelector(".nl-docx-render h1")?.textContent === "复核后的正文"')
  await click('.nl-docx-switch button:first-child', true)
  await click('.nl-docx-name', true)
  await key('a', 2)
  await send('Input.insertText', { text: '副本一' })
  for (const [w, h] of [[320, 568], [740, 360], [320, 290], [1280, 800]]) {
    await viewport(w, h)
    const bounds = await evaluate('(() => { const d=document.querySelector(".nl-docx"); const r=d.getBoundingClientRect();return [r.x,r.y,r.right,r.bottom,d.scrollWidth-d.clientWidth] })()')
    assert.ok(bounds[0] >= 0 && bounds[1] >= 0 && bounds[2] <= w + 1 && bounds[3] <= h + 1 && bounds[4] <= 1, JSON.stringify(bounds))
    assert.ok(await evaluate('document.querySelector(".nl-docx-btn.primary").getBoundingClientRect().bottom <= innerHeight'))
    await shot('word-' + w + '-' + h)
  }
  assert.ok(await evaluate('[...document.querySelectorAll(".nl-docx-pane")].every(p=>p.offsetWidth>0)'))
  await click('.nl-docx-btn.primary')
  await until('window.calls.word.length===1')
  const result = await evaluate('calls.word[0]')
  assert.equal(result.newTitle, '副本一')
  assert.equal(result.md, '# 复核后的正文\n\n保留这一段。')
  await viewport(390, 844)
  await review()
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".nl-docx-overlay")')
  assert.equal(await evaluate('calls.word.length'), 1)
  assert.deepEqual(errors, [])
})

test('a confirmed skill is sent once, never silently appended to the next turn or chat archive', async t => {
  const { open, send, click, until, viewport, evaluate, errors, shot } = await launch(t)
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await viewport(390, 844)
  await open(bridge)
  await click('.side-corner-btn[data-tab=ai]', true)
  await click('.oh-pick-skill', true)
  await until('!!document.querySelector(".oh-skill[open]")')
  assert.equal(await evaluate('calls.prompts.length'), 0)
  await shot('review-skill')
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate('!!document.querySelector(".ai-skill-chip")'), false)
  await click('.oh-pick-skill', true)
  await click('.oh-skill .primary', true)
  await until('!!document.querySelector(".ai-skill-chip")')
  for (const width of [320, 390]) {
    await viewport(width, 668)
    await shot('skill-' + width)
    assert.ok(await evaluate('document.querySelector(".ai-send").getBoundingClientRect().right <= innerWidth'))
  }
  for (const question of ['one', 'two']) {
    await click('.ai-input', true)
    await send('Input.insertText', { text: question })
    await click('.ai-send:not(.ai-stop)', true)
    await until('!document.querySelector(".ai-input").disabled && document.querySelector(".ai-bot")?.textContent.includes("FIXTURE-OK")')
    await pause(150)
  }
  const sent = await evaluate('calls')
  assert.equal(sent.prompts.length, 2)
  assert.ok(JSON.stringify(sent.prompts[0]).includes('QM-FIXTURE-INSTRUCTION'))
  assert.ok(!JSON.stringify(sent.prompts[0]).includes('REDACTED-META'))
  assert.ok(!JSON.stringify(sent.prompts[1]).includes('QM-FIXTURE-INSTRUCTION'))
  assert.ok(sent.archives.length > 0 && !JSON.stringify(sent.archives).includes('QM-FIXTURE-INSTRUCTION'))
  assert.ok(!JSON.stringify(sent.prompts).includes('欢迎使用 NoteLume'))
  assert.equal(await evaluate('localStorage.getItem("nl-ai-skill")'), null)
  assert.deepEqual(errors, [])
})
