import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const pane = 'document.querySelector(".nl-pane.focused")'
const paint = 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(()=>resolve(true))))'
const visible = selector => '(()=>{const pane='+pane+',el=document.querySelector('+JSON.stringify(selector)+');'+
  'if(!el || !el.offsetHeight)return false; const r=el.getBoundingClientRect();'+
  'const top=Math.max(...[...pane.querySelectorAll(".nl-fmt-bar,.nl-pane-strip")].map(b=>b.getBoundingClientRect().bottom));'+
  'return r.top>=top-1 && r.bottom<=pane.getBoundingClientRect().bottom+1})()'
const note = title => '# '+title+'\n\n'+Array.from({length:220},(_,n)=>title+' 路线记录 '+n+'。').join('\n\n')+'\n\n终点 '+title+'\n'
const docs = ['春日','夏日'].map(title=>({name:title+'.md',text:note(title),modified:1}))
const raw = 'notelume.preview.v2'

for (const [width,height,phone] of [[390,844,true],[1280,800,false]]) {
  for (const source of [false,true]) {
    const mode = source ? 'source' : 'rich'
    test(mode+' resizing follows the passage being read without moving a distant caret at '+width+'px', async t => {
      const {open,viewport,send,click,key,until,evaluate,errors} = await launch(t)
      await viewport(width,height,phone)
      if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
      const lines=Array.from({length:250},(_,i)=>'第'+i+'段 '+'沿河向北，经过木桥后沿着石阶右转。'.repeat(5))
      const text='# 春日\n\n'+lines.join('\n\n')+'\n'
      const sample={docs:[{name:'春日.md',text,modified:1}],folders:[],history:[],drafts:[]}
      await open('localStorage.setItem("notelume.harmony.last/scratch","春日.md");'+
        'localStorage.setItem("'+raw+'",'+JSON.stringify(JSON.stringify(sample))+')')
      await until('document.documentElement.hasAttribute("data-workspace-ready") && !!document.querySelector("#editor h1")')
      if (source) {
        if (phone) await click('#oh-source',true)
        else await key('e',2)
        await until('document.querySelector(".cm-content")?.offsetWidth>0')
      }
      await click(source?'#source-mount .cm-line':'#editor h1',phone)
      await key('Home',2)
      // Scroll only the pane. The editor selection must stay at the start.
      await evaluate(pane+'.scrollTop = Math.floor('+pane+'.scrollHeight * 0.64)')
      const positions='(()=>{const p='+pane+',top=Math.max(...[...p.querySelectorAll(".nl-fmt-bar,.nl-pane-strip")].map(b=>b.getBoundingClientRect().bottom));'+
        'return [...p.querySelectorAll("'+(source?'.cm-line':'#editor p')+'")].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>top+15 && r.top<p.getBoundingClientRect().bottom-15}).map(e=>e.textContent.split(" ")[0]).filter(Boolean)})()'
      await until(positions+'.length>=2')
      await evaluate(paint)
      const [first]=await evaluate(positions)
      assert.match(first,/^第1\d\d段$/)
      for (const [w,h] of [[phone?740:940,phone?360:520],[width,height]]) {
        await viewport(w,h,phone)
        await evaluate(paint)
        const visibleLines=await evaluate(positions)
        assert.ok(visibleLines.includes(first), w+'px expected '+first+', got '+visibleLines.join(' '))
      }
      assert.equal(await evaluate('!!document.querySelector(".tab.dirty")'),false)
      await send('Input.insertText',{text:'甲'})
      await key('s',2)
      await until('!document.querySelector(".tab.dirty")')
      const saved=await evaluate('JSON.parse(localStorage.getItem("'+raw+'")).docs[0].text')
      assert.equal(saved===text.replace('# 春日',source?'甲# 春日':'# 甲春日'),true,saved.slice(0,40))
      assert.deepEqual(errors,[])
    })

    test(mode+' tabs start fresh and restore only their own unchanged reading position at '+width+'px',async t=>{
      const {open,viewport,send,click,key,until,evaluate,errors,shot} = await launch(t)
      await viewport(width,height)
      if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
      const sample=JSON.stringify({docs,folders:[],history:[],drafts:[]})
      await open('localStorage.setItem("notelume.harmony.last/scratch","春日.md");'+
        'localStorage.setItem("'+raw+'",'+JSON.stringify(sample)+')')
      await until('document.documentElement.hasAttribute("data-workspace-ready") && !!document.querySelector("#editor h1")')
      if (source) {
        if(phone) await click('#oh-source',true)
        else await key('e',2)
        await until('document.querySelector(".cm-content")?.offsetWidth>0')
      }
      const heading = source ? '#source-mount .cm-line' : '#editor h1'
      const start = title => visible(heading)+' && document.querySelector("'+heading+'").textContent.includes("'+title+'")'
      const openSecond = async () => {
        if (phone) await click('.side-corner-btn[data-tab=files]',true)
        await click('.tree-file[data-path="夏日.md"]',phone)
        await until('document.querySelector(".tab.active .tab-name").textContent==="夏日.md"')
        await evaluate(paint)
        await until(start('夏日'))
      }
      const anchor = 'getSelection()?.anchorNode?.parentElement?.closest("'+(source?'.cm-line':'p')+'")?.textContent'
      const reading = '春日 路线记录 170。'
      await click(heading,phone)
      await key('f',2)
      await until('document.activeElement.matches(".nl-find-input")')
      await send('Input.insertText',{text:reading})
      await until('document.querySelector(".nl-find-match-active")?.textContent==='+JSON.stringify(reading))
      await click('.nl-find-close',phone)
      await until(anchor+'==='+JSON.stringify(reading))
      await openSecond()
      await click('.tab:first-child',phone)
      await until('document.querySelector(".tab.active .tab-name").textContent==="春日.md"')
      await evaluate(paint)
      const readingVisible = '(()=>{const e=[...document.querySelectorAll("'+(source?'.cm-line':'#editor p')+'")].find(e=>e.textContent==='+JSON.stringify(reading)+');'+
        'if(!e)return false;const r=e.getBoundingClientRect();return r.top>=document.querySelector(".nl-pane-strip").getBoundingClientRect().bottom && r.bottom<='+pane+'.getBoundingClientRect().bottom})()'
      await until(readingVisible)
      await shot('tab-position-'+mode+'-'+(phone?'phone':'pc'))
      // The first input on a keyboard must land at the restored caret
      // without another pointer event. A previous range must not be deleted.
      if (!phone) {
        await send('Input.insertText',{text:'甲'})
        await key('s',2)
        await until('!document.querySelector(".tab.dirty")')
        assert.ok(await evaluate('JSON.parse(localStorage.getItem("'+raw+'")).docs[0].text.includes("甲'+reading+'")'))
      }
      // A new disk version must invalidate the remembered position, even with the same path and length.
      await openSecond()
      await evaluate('(()=>{const s=JSON.parse(localStorage.getItem("'+raw+'"));s.docs[0].text=s.docs[0].text.replace("春日","初春");localStorage.setItem("'+raw+'",JSON.stringify(s))})()')
      await click('.tab:first-child',phone)
      await until(start('初春'))
      assert.equal(await evaluate('!!document.querySelector(".tab.dirty")'),false)
      assert.deepEqual(errors,[])
    })

    test(mode+' Ctrl+Home and End keep the cursor out from under the toolbar at '+width+'px',async t=>{
      const {open,viewport,send,click,key,until,evaluate,errors} = await launch(t)
      await viewport(width,height)
      if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
      await open('localStorage.setItem("notelume.harmony.last/scratch","春日.md");'+
        'localStorage.setItem("'+raw+'",'+JSON.stringify(JSON.stringify({docs,folders:[],history:[],drafts:[]}))+')')
      await until('document.documentElement.hasAttribute("data-workspace-ready") && !!document.querySelector("#editor h1")')
      if (source) {
        if(phone) await click('#oh-source',true)
        else await key('e',2)
        await until('document.querySelector(".cm-content")?.offsetWidth>0')
      }
      const heading = source ? '#source-mount .cm-line' : '#editor h1'
      await click(heading,phone)
      await key('End',2)
      await evaluate(paint)
      assert.ok(await evaluate(pane+'.scrollTop>'+pane+'.clientHeight'))
      await key('Home',2)
      await evaluate(paint)
      assert.ok(await evaluate(visible(heading)+' && document.querySelector("'+heading+'").textContent.includes("春日")'))
      await send('Input.insertText',{text:'甲'})
      await key('s',2)
      await until('!document.querySelector(".tab.dirty")')
      const text = await evaluate('JSON.parse(localStorage.getItem("'+raw+'")).docs[0].text')
      assert.ok(text.startsWith(source?'甲# 春日':'# 甲春日'),text.slice(0,22))
      assert.deepEqual(errors,[])
    })
  }
}
