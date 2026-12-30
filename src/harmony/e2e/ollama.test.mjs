import test from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const bridge = String.raw`
window.requests = []
window.runners = new Map()
window.models = []
window.waits = {}
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const {preview} = await import(window.fixturePreview)
    if (cmd==='harmony_info') return 'phone'
    if (cmd==='read_settings_json') return {ai:{baseUrl:'https://test.invalid/v1',apiKey:'nlkey:'+'f'.repeat(64),model:'fixture'}}
    if (cmd==='set_ui_lang' || cmd==='patch_settings_json') return
    if (cmd==='local_git') return {isRepo:false}
    if (cmd==='qd_eval') return {expanded:a.md,diagnostics:[]}
    if (cmd==='harmony_ai') {
      const {op,id} = a.request
      requests.push(a.request)
      if (op==='ollamaProbe' || op==='ollamaPull') {runners.set(id, op); return}
      if (op==='cancel') {waits[id]?.(); runners.delete(id); return}
      if (op!=='read') throw 'unexpected'
      if (runners.get(id)==='ollamaProbe') {
        if (window.refuse) throw 'ai_network'
        return {code:200,done:true,chunks:[btoa(JSON.stringify({models}))]}
      }
      if (runners.get(id)==='ollamaPull') {
        runners.set(id,'waiting')
        return {code:200,done:false,chunks:[btoa('{"status":"pulling","total":100,"completed":37}\n')]}
      }
      await new Promise(resolve=>{waits[id]=resolve})
      return {code:200,done:true,chunks:[btoa('{"status":"success"}\n')]}
    }
    return preview(cmd,a)
  }
}
`

const local = '.oh-local-models'
const button = local + ' button'
const status = 'document.querySelector(".oh-local-models [role=status]")?.textContent'
async function settings(page) {
  const {open,viewport,click,send,until} = page
  await viewport(390,844)
  await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await open(bridge)
  await click('#oh-commands',true)
  await send('Input.insertText',{text:'>AI 设置'})
  await click('.nl-palette-item.active',true)
  await until('!!document.querySelector(".oh-context")')
  await click('.nl-ai-presets button:nth-child(5)',true)
  await until('!!document.querySelector(".oh-local-models button")')
}

test('local model runner is opt-in on phone, prompts before download, cancels progress and refreshes only after success', async t => {
  const page = await launch(t)
  const {click,until,evaluate,shot,viewport,errors} = page
  await settings(page)
  assert.deepEqual(await evaluate('requests'),[])
  assert.equal(await evaluate('document.querySelector(".nl-ap-overlay input[type=password]").value'),'')
  await click(button,true)
  await until(status+'.includes("还没有模型")')
  await click(button,true)
  await until('!!document.querySelector("dialog[open]")')
  await shot('ollama-confirm-phone')
  await evaluate('window.noteLumeBack()')
  assert.equal(await evaluate('requests.some(r=>r.op==="ollamaPull")'),false)
  await click(button,true)
  await click('.oh-question .primary',true)
  await until(status+'.includes("37%")')
  assert.equal(await evaluate('document.querySelector(".oh-local-models progress").value'),37)
  await shot('ollama-progress-phone')
  await click(button,true)
  await until('runners.size===0 && !'+status+'.includes("37%")')
  await viewport(1280,800)
  await click(button)
  await click('.oh-question .primary')
  await until(status+'.includes("37%") && Object.keys(waits).length===2')
  await evaluate('models.push({name:"qwen3:1.7b",capabilities:["tools"]});Object.values(waits).at(-1)()')
  await until('!!document.querySelector(".nl-ap-model-pick select") && runners.size===0')
  await until(status+'.includes("1 个模型")')
  await shot('ollama-ready-pc')
  const starts = await evaluate('requests.filter(r=>r.op.startsWith("ollama"))')
  assert.deepEqual(starts.map(r=>r.op),['ollamaProbe','ollamaPull','ollamaPull','ollamaProbe'])
  for (const request of starts) {
    const expected = {id:request.id,op:request.op}
    if (request.op==='ollamaPull') expected.model='qwen3:1.7b'
    assert.deepEqual(request,expected)
  }
  assert.deepEqual(errors,[])
})

test('a stale local download approval closes on backgrounding and a completed pull cannot probe a different provider', async t => {
  const page = await launch(t)
  const {click,until,evaluate,errors} = page
  await settings(page)
  await click(button,true)
  await until(status+'.includes("还没有模型")')
  for (const name of ['pagehide','nl:grant-changed']) {
    await click(button,true)
    await until('!!document.querySelector("dialog[open]")')
    await evaluate('window.dispatchEvent(new Event("'+name+'"))')
    await until('!document.querySelector("dialog.oh-question")')
  }
  assert.equal(await evaluate('requests.some(r=>r.op==="ollamaPull")'),false)
  await click(button,true)
  await click('.oh-question .primary',true)
  await until(status+'.includes("37%") && Object.keys(waits).length===1')
  await click('.nl-ai-presets button:first-child',true)
  await until(status+'.includes("37%")')
  await evaluate('Object.values(waits)[0]()')
  await until('!document.querySelector(".oh-local-models button") && runners.size===0')
  assert.deepEqual(await evaluate('requests.filter(r=>!["read","cancel"].includes(r.op)).map(r=>r.op)'),['ollamaProbe','ollamaPull'])
  assert.deepEqual(errors,[])
})

test('an unreachable runner offers retry, never an installer or a remote request', async t => {
  const page = await launch(t)
  const {click,until,evaluate,viewport,errors} = page
  await settings(page)
  await evaluate('window.refuse=true')
  await click(button,true)
  await until('!!document.querySelector(".nl-ap-model .nl-ap-hint.err")')
  assert.equal(await evaluate('document.querySelector(".oh-local-models button").textContent'),'重新探测')
  await viewport(320,568)
  assert.ok(await evaluate('(()=>{const e=document.querySelector(".nl-ap-body");return e.scrollWidth<=e.clientWidth+1})()'))
  await evaluate('window.refuse=false;models.push({name:"small:1b"})')
  await click(button,true)
  await until('document.querySelector(".nl-ap-model input")?.value==="small:1b"')
  assert.equal(await evaluate('requests.some(r=>r.op==="start")'),false)
  assert.deepEqual(errors,[])
})
