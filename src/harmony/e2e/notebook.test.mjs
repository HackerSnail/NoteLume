import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'
import { notebookSample } from './notebook-sample.mjs'

// Hold the first IPC batch until after a search. The query must run when
// indexing finishes, even if the user has already put the keyboard away.
const fixture = count => String.raw`
const docs = ${JSON.stringify(notebookSample(count))}
localStorage.setItem('notelume.preview.v2', JSON.stringify({
  docs:docs.map(d=>({...d,modified:1})), history:[], drafts:[], folders:['线路','线路/冬季','日记']
}))
window.batches=[]
const gate = new Promise(resolve=>{window.releaseBatch=resolve})
window.__TAURI_INTERNALS__={
  async invoke(cmd,a={}) {
    const {preview} = await import(window.fixturePreview)
    if(cmd==='harmony_info')return innerWidth<800?'phone':'2in1'
    if(['read_settings_json','set_ui_lang','patch_settings_json'].includes(cmd))return {}
    if(cmd==='local_git')return {isRepo:false}
    if(cmd==='qd_eval')return {expanded:a.md,diagnostics:[]}
    if(cmd==='vault_files' && a.request.action==='batch') {
      await gate
      batches.push(a.request.paths.length)
    }
    return preview(cmd,a)
  }
}
`

for (const [width, height, size] of [[390, 844, 200], [1280, 800, 500]]) {
  test('search during indexing, tags and backlinks in a ' + size + '-note vault at ' + width + 'px', async t => {
    const { open, send, click, key, until, viewport, evaluate, shot, errors } = await launch(t)
    const phone = width < 800
    const tap = selector => click(selector, phone)
    const drawer = 'document.documentElement.dataset.drawer'
    const title = 'document.querySelector("#editor h1")?.textContent'
    const inspector = async () => {
      if (phone) await tap('#btn-inspector')
      await until('!!document.querySelector("#insp-body").offsetWidth')
    }
    await viewport(width, height)
    if (phone) await send('Emulation.setTouchEmulationEnabled', { enabled:true, maxTouchPoints:5 })
    await open(fixture(size))
    await until('document.documentElement.hasAttribute("data-workspace-ready") && '+title+'==="沿途"')
    assert.equal(await evaluate('document.querySelectorAll("#filetree .tree-file").length'), size)
    if (phone) await tap('.side-corner-btn[data-tab=files]')
    await tap('#search-input')
    await send('Input.insertText', {text:'河湾'})
    await until('document.querySelector("#search-results").textContent.includes("索引")')
    await evaluate('releaseBatch()')
    await until('document.querySelector(".search-hit-path")?.textContent==="线路/冬季/河湾.md"')
    assert.ok(await evaluate('batches.every(n=>n>0 && n<=48) && batches.reduce((a,b)=>a+b,0)==='+size))
    if (!phone) {
      await key('ArrowUp')
      assert.equal(await evaluate('document.querySelector(".search-hit[aria-selected=true] .search-hit-path").textContent'),'欢迎使用 NoteLume.md')
      await key('ArrowDown')
      assert.ok(await evaluate('document.querySelector("#search-input").getAttribute("aria-activedescendant")===document.querySelector(".search-hit").id'))
    }
    await shot('vault-search-'+(phone?'phone':'pc'))
    if (phone) await tap('.search-hit')
    else await key('Enter')
    await until(title+'==="河湾" && !'+drawer)
    await inspector()
    await tap('#insp-body details:has(#backlinks) > summary')
    await until('document.querySelector("#backlinks .link-item")?.textContent==="沿途" && '+
      'document.querySelector("#outgoing .link-item")?.textContent==="山口"')
    await tap('#insp-body details:has(#tags-global) > summary')
    await until('document.querySelector("#tags-global").textContent.includes("木桥, 旧址")')
    assert.ok(await evaluate('!document.querySelector("#tags-global").textContent.includes("样例")'))
    await tap('#tags .tag-chip')
    await until('document.querySelector("#search-input").value==="#行程" && document.querySelectorAll(".search-hit").length===2')
    if (phone) {
      assert.equal(await evaluate(drawer), 'files')
      await evaluate('window.noteLumeBack()')
      await inspector()
    }
    await tap('#backlinks .link-item')
    await until(title+'==="沿途" && !'+drawer)
    await inspector()
    await tap('#tags-global .tag-chip:nth-child(2)')
    await until('document.querySelectorAll(".tag-doc-item").length===2')
    await shot('vault-links-'+(phone?'phone':'pc'))
    await tap('.tag-doc-item[title="线路/冬季/河湾.md"]')
    await until(title+'==="河湾" && !'+drawer)
    // A save must invalidate all three views without reopening the folder.
    await tap('#editor h1')
    await key('a',2)
    await send('Input.insertText',{text:'更新后的标题'})
    await key('s',2)
    await until('document.querySelectorAll(".search-hit").length===1 && !document.querySelector("#outgoing .link-item")')
    await until('document.querySelector("#tags-global").textContent.includes("#行程1")')
    assert.ok(await evaluate('document.querySelector("#tags-global").textContent.includes("木桥, 旧址")'))
    await key('z',2)
    await key('s',2)
    await until('document.querySelectorAll(".search-hit").length===2 && document.querySelector("#outgoing .link-item")?.textContent==="山口"')
    await until('document.querySelector("#tags-global").textContent.includes("#行程2")')
    assert.ok(await evaluate('JSON.parse(localStorage.getItem("notelume.preview.v2")).docs[1].text===docs[1].text'))
    assert.deepEqual(errors, [])
  })
}

test('following a wiki link before the first batch arrives opens the exact heading without a create prompt', async t => {
  const { open, send, click, until, viewport, evaluate, errors } = await launch(t)
  await viewport(390,844)
  await send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:5})
  await open(fixture(200).replace('## 出发', '山间沿途记录。\\n\\n'.repeat(50)+'## 出发'))
  await until('document.documentElement.hasAttribute("data-workspace-ready") && !!document.querySelector("#editor .nl-wiki")')
  await click('#editor .nl-wiki',true)
  await until('!!window.releaseBatch')
  assert.equal(await evaluate('!!document.querySelector("dialog[open],.nl-prompt-overlay")'),false)
  await evaluate('releaseBatch()')
  await until('document.querySelector("#editor h1")?.textContent==="河湾"')
  await until('document.querySelector("#editor h2")?.textContent==="出发"')
  const bounds=await evaluate('(()=>{const h=document.querySelector("#editor h2").getBoundingClientRect();'+
    'return [h.top,h.bottom,document.querySelector(".nl-fmt-bar").getBoundingClientRect().bottom,innerHeight]})()')
  assert.ok(bounds[0]>=bounds[2] && bounds[1]<=bounds[3],JSON.stringify(bounds))
  assert.equal(await evaluate('document.activeElement.matches(".ProseMirror,.cm-content")'),false)
  // A read-only jump still moves the logical caret to the heading.
  await click('#oh-source',true)
  await until('document.activeElement.matches(".cm-content") && getSelection()?.anchorNode?.parentElement?.closest(".cm-line")?.textContent==="## 出发"')
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("notelume.preview.v2")).docs.length'),200)
  assert.deepEqual(errors, [])
})

test('a delayed wiki link cannot take focus back from a newly opened tab', async t => {
  const { open, click, until, viewport, evaluate, send, errors } = await launch(t)
  await viewport(1280,800)
  await open(fixture(200))
  await until('document.documentElement.hasAttribute("data-workspace-ready") && !!document.querySelector("#editor .nl-wiki")')
  const pos = await evaluate('(()=>{const r=document.querySelector("#editor .nl-wiki").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()')
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...pos})
  await until('document.querySelector(".nl-hover-card")?.offsetWidth>0')
  await click('#editor .nl-wiki')
  await click('.tree-file[data-path="线路/冬季/山口.markdown"]')
  await until('document.querySelector("#editor h1")?.textContent==="山口"')
  await evaluate('releaseBatch()')
  await until('document.querySelector("#tags-global").textContent.includes("#行程2")')
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
  assert.equal(await evaluate('!!document.querySelector(".nl-hover-card")?.offsetWidth'), false)
  assert.equal(await evaluate('document.querySelector("#editor h1")?.textContent'),'山口')
  assert.equal(await evaluate('!!document.querySelector("dialog[open],.nl-prompt-overlay")'),false)
  assert.deepEqual(errors, [])
})

test('a failed rescan hides obsolete results, tags and backlinks until a complete retry', async t => {
  const { open, send, click, key, until, viewport, evaluate, errors } = await launch(t)
  await viewport(1280,800)
  await open(fixture(200).replace('await gate', 'await gate; if(window.breakRead){window.didFail=true;throw "io"}'))
  await evaluate('releaseBatch()')
  const tags = 'document.querySelector("#tags-global").textContent'
  const result = 'document.querySelector("#oh-index-problem").textContent'
  await until(tags+'.includes("#行程2")')
  await click('#search-input')
  await send('Input.insertText',{text:'Harbor'})
  await until('document.querySelector(".search-hit-path")?.textContent==="线路/冬季/河湾.md"')
  await key('Enter')
  await until('document.querySelector("#backlinks .link-item")?.textContent==="沿途"')
  await evaluate('window.breakRead=true;window.dispatchEvent(new CustomEvent("nl:vault-changed",{detail:{vaultRoot:"/NoteLume",kind:"refresh"}}))')
  await until('window.didFail')
  await until('!!document.querySelector("#oh-index-problem button")')
  assert.equal(await evaluate('!!document.querySelector(".search-hit,#backlinks .link-item,#tags-global .tag-chip")'),false)
  assert.ok(await evaluate(result+'.includes("索引")'))
  await evaluate('window.breakRead=false;const s=JSON.parse(localStorage.getItem("notelume.preview.v2"));'+
    's.docs[1].text=s.docs[1].text.replace("Harbor","Jetty");localStorage.setItem("notelume.preview.v2",JSON.stringify(s))')
  await click('#oh-index-problem button')
  await until(tags+'.includes("#行程2") && !document.querySelector("#oh-index-problem")')
  assert.equal(await evaluate('!!document.querySelector(".search-hit")'),false)
  await click('#search-input')
  await key('a',2)
  await send('Input.insertText',{text:'Jetty'})
  await until('document.querySelector(".search-hit-path")?.textContent==="线路/冬季/河湾.md"')
  assert.deepEqual(errors,[])
})
