import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { EditorState } from 'prosemirror-state'
import { parseMarkdown, serializeMarkdown } from '../../editor-schema.js'
import { splitFrontmatter, joinFrontmatter } from '../../frontmatter.js'
import { noteText, noteFormat, encodeNote } from '../../note-session.js'
import { launch } from './browser.mjs'
import { mixedNote } from './large-note.mjs'

const hash = text => createHash('sha256').update(text).digest('hex')
const prefix = '校订·'
const png = readFileSync(new URL('./trail-sign.png', import.meta.url)).toString('base64')

function desktopEdit(raw, heading = '山野记录') {
  const { yaml, body } = splitFrontmatter(noteText(raw))
  const state = EditorState.create({ doc: parseMarkdown(body) })
  let pos
  state.doc.forEach((block, start) => {
    if (block.type.name === 'heading' && block.textContent === heading) pos = start + 1
  })
  assert.ok(pos,heading)
  const changed = state.apply(state.tr.insertText(prefix,pos))
  return encodeNote(joinFrontmatter(yaml, serializeMarkdown(changed.doc)), noteFormat(raw))
}

for (const [width,height,phone] of [[390,844,true],[1280,800,false]]) {
  test('the final chapter of a 1 MiB note stays visible across modes, resizing and tab switches at '+width+'px', async t => {
    const {open,viewport,send,click,key,until,evaluate,shot,errors} = await launch(t)
    await viewport(width,height)
    if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    const sample = { docs:[{name:'Trail.md',text:mixedNote(),modified:1},{name:'Next.md',text:'# 小记',modified:1}],
      folders:['assets'], images:{'assets/sign.png':png}, history:[], drafts:[] }
    await open('localStorage.setItem("notelume.harmony.last/scratch","Trail.md");'+
      'localStorage.setItem("notelume.preview.v2",'+JSON.stringify(JSON.stringify(sample))+')')
    const settle = async () => evaluate('new Promise(done=>{let i=6;function frame(){if(--i)requestAnimationFrame(frame);else done(true)}requestAnimationFrame(frame)})')
    const tap = selector => click(selector,phone)
    const toggle = () => phone ? tap('#oh-source') : key('e',2)
    const openSide = async tab => {
      if (phone) await tap('.side-corner-btn[data-tab=files]')
      await tap('.side-tab[data-tab='+tab+']')
    }
    const last = '[...document.querySelectorAll("#editor h2")].at(-1)'
    const sourceLast = '[...document.querySelectorAll(".cm-line")].find(e=>e.textContent==="## 返程")'
    const check = async (step, source=false) => {
      const heading = source ? sourceLast : last
      await until(heading+'?.offsetHeight>0')
      await settle()
      assert.equal(await evaluate(heading+'?.textContent'), source?'## 返程':'返程', step)
      const bounds=await evaluate('(()=>{const el='+heading+',r=el.getBoundingClientRect(),p=el.closest(".nl-pane");'+
        'const edge=Math.max(...[...p.querySelectorAll(".nl-fmt-bar,.nl-pane-strip")].map(b=>b.getBoundingClientRect().bottom));'+
        'return [r.top,r.bottom,edge,p.getBoundingClientRect().bottom,p.scrollTop,p.scrollHeight]})()')
      assert.ok(bounds[0]>=bounds[2] && bounds[1]<=bounds[3], step+' '+JSON.stringify(bounds))
    }
    const resize = async source => {
      await viewport(phone?740:940,phone?360:520,phone)
      await check('resized',source)
      await viewport(width,height,phone)
      await check('original size',source)
    }
    await until('document.querySelector("#editor .nl-img-host img")?.naturalWidth===240')
    await settle()
    await toggle()
    await until('document.querySelector(".cm-content")?.offsetWidth>0')
    await openSide('outline')
    await tap('#outline .outline-row:last-child .outline-item')
    await check('outline jump',true)
    await toggle()
    await check('back from source')
    await shot('mixed-last-'+(phone?'phone':'pc'))
    assert.equal(await evaluate(last+'.contains(getSelection().anchorNode)'),true)
    await resize(false)
    await toggle()
    await check('source',true)
    await resize(true)
    await toggle()
    await check('back after resizing')
    // Neither a reflow nor a mode switch may move the first keyboard input.
    await send('Input.insertText',{text:prefix})
    await until(last+'?.textContent==="校订·返程"')
    await key('s',2)
    await until('!document.querySelector(".tab.dirty")')
    const saved='JSON.parse(localStorage.getItem("notelume.preview.v2")).docs[0].text'
    assert.equal(hash(await evaluate(saved)), hash(desktopEdit(mixedNote(),'返程')))
    await key('z',2)
    await until(last+'?.textContent==="返程"')
    await key('s',2)
    await until('!document.querySelector(".tab.dirty")')
    assert.equal(hash(await evaluate(saved)),hash(mixedNote()))
    await openSide('files')
    await tap('.tree-file[data-path="Next.md"]')
    await until('document.querySelector("#editor h1")?.textContent==="小记"')
    await settle()
    await tap('.tab:first-child')
    await check('restored from short note')
    assert.equal(await evaluate('!!document.querySelector(".tab.dirty")'),false)
    assert.deepEqual(errors,[])
  })

  test('1 MiB Markdown matches desktop serialization and undo restores every byte at '+width+'px', async t => {
    const raw = mixedNote()
    const expected = desktopEdit(raw)
    assert.equal(Buffer.byteLength(raw),1024 * 1024)
    assert.ok(expected.includes('# '+prefix+'山野记录') && expected.includes('最后一段记录。⛰️'))
    const {open,viewport,send,click,key,until,evaluate,shot,errors} = await launch(t)
    await viewport(width,height)
    if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
    const sample = { docs:[{name:'Trail.md',text:raw,modified:1}],
      folders:['assets'], images:{'assets/sign.png':png}, history:[], drafts:[] }
    await open('localStorage.setItem("notelume.harmony.last/scratch","Trail.md");'+
      'localStorage.setItem("notelume.preview.v2",'+JSON.stringify(JSON.stringify(sample))+')')
    const doc = 'document.querySelector("#editor .ProseMirror")'
    const saved = 'JSON.parse(localStorage.getItem("notelume.preview.v2")).docs[0].text'
    await until(doc+'.lastElementChild?.textContent.includes("最后一段记录")')
    for (const selector of ['li[data-checked]', 'table', 'pre', '.nl-wiki']) {
      assert.ok(await evaluate('!!'+doc+'.querySelector("'+selector+'")'),selector)
    }
    await until(doc+'.querySelector(".nl-img-host img")?.naturalWidth===240')
    await evaluate('document.fonts.ready.then(()=>true)')
    await shot('markdown-parity-'+(phone?'phone':'pc'))
    await click('#editor .ProseMirror h1',phone)
    await key('Home',2)
    await send('Input.insertText',{text:prefix})
    await until(doc+'.querySelector("h1").textContent==="校订·山野记录"')
    const save = async expected => {
      if (phone) await click('#oh-save',true)
      else await key('s',2)
      await until('!document.querySelector("#filename.dirty")')
      const text = await evaluate(saved)
      assert.equal(Buffer.byteLength(text),Buffer.byteLength(expected))
      assert.equal(hash(text),hash(expected))
      // Check the on-disk Markdown independently of the shared serializer.
      const reopened = parseMarkdown(splitFrontmatter(noteText(text)).body)
      const table = reopened.content.content.find(block=>block.type.name==='table')
      assert.equal(table?.firstChild.lastChild.attrs.alignment,'right')
      assert.equal(table?.lastChild.lastChild.textContent,'09:45')
    }
    await save(expected)
    if (phone) await click('.nl-pane.focused [data-history=undo]',true)
    else await key('z',2)
    await until(doc+'.querySelector("h1").textContent==="山野记录"')
    await save(raw)
    assert.deepEqual(errors,[])
  })
}
