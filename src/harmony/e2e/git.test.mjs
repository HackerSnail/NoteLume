import test from 'node:test'
import assert from 'node:assert/strict'
import { launch } from './browser.mjs'

const bridge = String.raw`
window.requests = []
window.saved = false
localStorage.setItem('nl-autosave', '1')
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, a = {}) {
    const { preview } = await import(window.fixturePreview)
    if (cmd === 'harmony_info') return 'phone'
    if (cmd === 'read_settings_json') return {}
    if (cmd === 'set_ui_lang' || cmd === 'patch_settings_json') return
    if (cmd === 'qd_eval') return { expanded: a.md, diagnostics: [] }
    if (cmd === 'save_note_if_current') window.saved = true
    if (cmd === 'local_git') {
      if (a.action === 'git_open') return { isRepo: true, branch: 'main', hasHead: true }
      if (a.action === 'git_status') return saved ? [{path:'SyncLab.md',kind:'modified'}] : []
      if (a.action === 'git_log') return [{id:'1'.repeat(40),summary:'初始版本',time:1,parents:[],authorName:'QA'}]
      if (a.action === 'git_r_merge_state') return false
      if (a.action === 'git_r_remote_list') return [{name:'origin', url:'https://git.example.invalid/team/notes.git'}]
      if (a.action === 'git_r_ahead_behind') return {ahead:1, behind:1, upstream:'origin/main'}
      if (a.action === 'git_r_plan' && window.waitPlan) {
        window.waitPlan=false
        await new Promise(resolve=>{window.resumePlan=resolve})
      }
      if (a.action === 'git_r_plan') return {
        action:a.args.operation, url:'https://git.example.invalid/team/'+ 'n'.repeat(60) + '.git',
        name:'origin', branch:'main', target:'team/draft', head:'1'.repeat(40), setUpstream:true,
      }
      if (a.action === 'git_r_conflict_text') {
        requests.push({cmd,...a})
        if (window.waitEdit) await new Promise(resolve => { window.resumeEdit = resolve })
        if (window.failEdit) throw 'git_changed'
        return a.args.path === 'SyncLab.md'
          ? {ours:'# 读书记录\r\n\r\n出发前先列下本周要读的两本书。\r\n\r\n- 时间简史\r\n- 城南旧事\r\n\r\n'+'原文'.repeat(1300)+'本地末尾\r\n',
            theirs:'# 读书记录\n\n周末在图书馆汇合。记得带上借书卡。\n\n- 时间简史\n- 城南旧事\n- 从一到无穷大\n\n远端末尾'}
          : {ours:'请保留',theirs:null}
      }
      if (a.action === 'git_r_finish') {
        requests.push({cmd, ...a})
        if (window.failFinish) throw 'git_dirty'
        return {status:'merged'}
      }
      throw 'unavailable'
    }
    if (cmd === 'git_cancel') {
      requests.push({cmd,id:a.id})
      window.cancelGit('cancelled')
      return
    }
    if (cmd === 'git_sync') {
      requests.push({cmd,plan:a.plan,id:a.id,session:a.session,auth:!!a.credentials.token})
      if (a.plan.action === 'fetch') return new Promise((_,reject) => { window.cancelGit=reject })
      if (a.plan.action === 'merge') return {status:'conflicts',tip:'2'.repeat(40),conflicts:[
        {path:'SyncLab.md',ours:{text:'<img src=x onerror="window.injected=1"> 本地修改'},theirs:{text:'远端内容'}},
        {path:'删除冲突.md',ours:{text:'请保留'},theirs:null}
      ]}
      return null
    }
    return preview(cmd,a)
  }
}
`
const approval = '.oh-git-dialog .nl-prompt-row .primary'
const action = i => '#git .nl-git-sync-actions button:nth-child(' + i + ')'
const ready = 'document.documentElement.hasAttribute("data-workspace-ready")'
const reviewing = 'document.querySelector("dialog.oh-git-dialog[open] .oh-git-direction")?.offsetWidth>0'
const fits = '(() => {const d=document.querySelector(".oh-git-dialog"); const r=d.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth+1 && r.top>=0 && r.bottom<=innerHeight+1 && d.scrollWidth<=d.clientWidth+1})()'

test('touch sync reviews exact destination, keeps secrets transient and resolves conflicts only after all choices', async t => {
  const {open, click, until, viewport, send, evaluate, shot, errors} = await launch(t)
  await viewport(390, 844)
  await send('Emulation.setTouchEmulationEnabled', { enabled:true, maxTouchPoints:5 })
  await open(bridge)
  await until(ready)
  await click('#btn-inspector', true)
  await until('document.querySelectorAll("#git .nl-git-sync-actions button").length===4')
  assert.equal(await evaluate('document.querySelector("#git .nl-git-sync").innerHTML.includes("ssh-agent")'), false)
  for (const width of [320, 360, 390]) {
    await viewport(width, width === 390 ? 844 : 640)
    await evaluate('document.querySelector(".nl-git-sync-badge").scrollIntoView({block:"end"})')
    assert.ok(await evaluate('(() => {const p=document.getElementById("insp-body");return p.scrollWidth<=p.clientWidth+1 && [...document.querySelectorAll(".nl-git-sync-actions button, .nl-git-sync-badge")].every(el=>el.getBoundingClientRect().right<=p.getBoundingClientRect().right-5)})()'), 'inspector fits '+width)
  }
  await shot('git-panel-phone')
  await click(action(3), true)
  await until('!!document.querySelector(".oh-git-dialog[open]")')
  assert.equal(await evaluate('requests.length'), 0)
  assert.equal(await evaluate('document.querySelector(".oh-git-direction").textContent'), 'main → origin/team/draft')
  assert.ok(await evaluate(fits))
  await shot('git-push-phone')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".oh-git-dialog")')
  assert.equal(await evaluate('requests.length'), 0)
  await click(action(3), true)
  await until(reviewing)
  await click('.oh-git-auth summary', true)
  assert.ok(await evaluate('document.querySelector("' + approval + '").disabled'))
  await click('.oh-git-auth input[type=text]', true)
  await send('Input.insertText', {text:'qa'})
  await viewport(390, 468)
  await click('.oh-git-auth input[type=password]', true)
  await send('Input.insertText', {text:'test-value-for-qa'})
  assert.ok(await evaluate(fits))
  await shot('git-account-keyboard')
  await click(approval, true)
  await until('requests.length===1')
  assert.ok(await evaluate('requests[0].auth'))
  assert.equal(await evaluate('JSON.stringify(localStorage).includes("test-value-for-qa") || document.body.textContent.includes("test-value-for-qa")'), false)
  await viewport(360, 740)
  await click(action(4), true)
  await until(reviewing)
  await click(approval, true)
  await until('document.querySelectorAll(".oh-git-conflict").length===2')
  assert.ok(await evaluate(fits))
  assert.equal(await evaluate('!!window.injected || !!document.querySelector(".oh-git-conflict img")'), false)
  await click('.oh-git-conflict:first-of-type button[data-side=theirs]', true)
  assert.ok(await evaluate('document.querySelector("' + approval + '").disabled'))
  await shot('git-conflicts-phone')
  await click('.oh-git-conflict:last-of-type button[data-side=ours]', true)
  await click(approval, true)
  await until('requests.length===3')
  const result = await evaluate('requests.at(-1)')
  assert.equal(result.action, 'git_r_finish')
  assert.deepEqual(result.args.choices, { 'SyncLab.md': 'theirs', '删除冲突.md':'ours' })
  assert.equal(result.args.tip, '2'.repeat(40))
  assert.equal(result.args.plan.head, '1'.repeat(40))
  assert.equal(result.args.credentials, undefined)
  assert.deepEqual(errors, [])
})

test('PC Git can cancel a pending fetch and refresh after autosave without losing the message', async t => {
  const {open, click, until, viewport, send, evaluate, shot, errors} = await launch(t)
  await viewport(1280, 800)
  await open(bridge.replace("return 'phone'", "return '2in1'"))
  await until(ready)
  await until('document.querySelectorAll("#git .nl-git-sync-actions button").length===4')
  if (!await evaluate('document.querySelector("#git").offsetWidth')) await click('#btn-inspector')
  await click(action(1))
  await until(reviewing)
  await click(approval)
  await until('!!document.querySelector(".oh-git-progress") && requests.length===1')
  await click('#editor .ProseMirror')
  await send('Input.insertText', {text:'保存与同步独立'})
  await click('.oh-git-progress button')
  await until('!document.querySelector(".oh-git-progress") && requests.length===2')
  assert.ok(await evaluate('requests[1].id===requests[0].id'))
  await click('#git .nl-git-commit-input')
  await send('Input.insertText', {text:'保留提交说明'})
  await until('saved && document.querySelector("#git .nl-git-path")?.textContent==="SyncLab.md"')
  assert.equal(await evaluate('document.querySelector("#git .nl-git-commit-input").value'), '保留提交说明')
  assert.equal(await evaluate('document.querySelector("#git .nl-git-commit-btn").disabled'), false)
  assert.equal(await evaluate('document.activeElement === document.querySelector("#git .nl-git-commit-input")'), true)
  await click(action(4))
  await until(reviewing)
  await click(approval)
  await until('document.querySelectorAll(".oh-git-conflict").length===2')
  await shot('git-conflicts-pc')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".oh-git-dialog")')
  assert.equal(await evaluate('requests.some(r=>r.action==="git_r_finish")'), false)
  assert.deepEqual(errors, [])
})

const editBtn = '.oh-git-conflict:first-of-type [data-side=edit]'
const result = '#oh-git-result-text'
const useEdit = '.oh-git-editor .nl-prompt-row .primary'
const inEdit = '!!document.querySelector(".oh-git-editor[open]")'
const value = 'document.querySelector("#oh-git-result-text").value'
const selectAll = 'document.querySelector("#oh-git-result-text").select()'

async function merge(page, phone = false) {
  const {open, click, until, viewport, send, evaluate} = page
  await viewport(phone ? 390 : 1280,phone ? 844 : 800)
  if (phone) await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})
  await open(phone ? bridge : bridge.replace("return 'phone'", "return '2in1'"))
  await until(ready)
  if (phone || !await evaluate('document.querySelector("#git").offsetWidth')) await click('#btn-inspector',phone)
  await until('document.querySelector("#git .nl-git-sync-actions button:nth-child(4):enabled")?.offsetWidth>0')
  await evaluate('window.waitPlan=true')
  await click(action(4), phone)
  await until('!!window.resumePlan')
  assert.equal(await evaluate('requests.length===0 && !document.querySelector(".oh-git-dialog")'),true)
  await evaluate('window.resumePlan()')
  await until(reviewing)
  await click(approval, phone)
  await until('document.querySelectorAll(".oh-git-conflict").length===2')
}

test('phone compares the full Git text, preserves pending edits across retries and commits the reviewed content once', async t => {
  const page = await launch(t)
  const {click,until,viewport,send,evaluate,shot,errors} = page
  await merge(page,true)
  await click(editBtn,true)
  await until(inEdit)
  assert.equal(await evaluate(value+'.endsWith("本地末尾\\n")'),true)
  assert.equal(await evaluate('document.querySelector(".oh-git-reference pre").textContent.endsWith("远端末尾")'),true)
  assert.equal(await evaluate('requests.at(-1).args.path'),'SyncLab.md')
  assert.equal(await evaluate('requests.at(-1).args.credentials'),undefined)
  await shot('git-edit-phone')
  await evaluate(selectAll)
  await send('Input.insertText',{text:' '})
  assert.equal(await evaluate('document.querySelector("'+useEdit+'").disabled'),true)
  await evaluate(selectAll)
  await send('Input.insertText',{text:'两端都要保留\n第二行'})
  await click('[data-version=ours]',true)
  assert.ok(await evaluate('document.querySelector(".oh-git-reference pre").textContent.includes("本地末尾")'))
  assert.equal(await evaluate(value),'两端都要保留\n第二行')
  for (const [w,h] of [[320,568],[390,412],[844,390],[390,844]]) {
    await viewport(w,h,true)
    assert.ok(await evaluate(fits.replace('".oh-git-dialog"','".oh-git-editor"')),w+'x'+h)
    assert.ok(await evaluate('document.querySelector(".oh-git-editor .oh-git-body").scrollWidth <= document.querySelector(".oh-git-editor .oh-git-body").clientWidth + 1'))
  }
  await click(useEdit,true)
  await until('!'+inEdit)
  assert.equal(await evaluate('document.querySelector("'+approval+'").disabled'),true)
  assert.equal(await evaluate('requests.some(r=>r.action==="git_r_finish")'),false)
  await click(editBtn,true)
  await until(inEdit)
  assert.equal(await evaluate(value),'两端都要保留\n第二行')
  await evaluate('window.noteLumeBack()')
  await until('!'+inEdit)
  await click('.oh-git-conflict:last-of-type button[data-side=theirs]',true)
  await click('.oh-git-message',true)
  await send('Input.insertText',{text:'本周读书记录'})
  await evaluate('window.failFinish=true')
  await click(approval,true)
  await until('!!document.querySelector(".oh-git-dialog > [role=alert]:not([hidden])")')
  assert.equal(await evaluate('document.querySelector(".oh-git-edited").textContent'),'两端都要保留\r\n第二行')
  assert.equal(await evaluate('document.querySelector(".oh-git-message").value'),'本周读书记录')
  await evaluate('window.failFinish=false')
  await click(approval,true)
  await until('!document.querySelector(".oh-git-dialog")')
  const commits = await evaluate('requests.filter(r=>r.action==="git_r_finish")')
  assert.equal(commits.length,2)
  assert.deepEqual(commits[0],commits[1])
  assert.deepEqual(commits[1].args.choices,{'SyncLab.md':{text:'两端都要保留\r\n第二行'},'删除冲突.md':'theirs'})
  assert.equal(commits[1].args.message,'本周读书记录')
  assert.equal(await evaluate('JSON.stringify(localStorage).includes("两端都要保留")'),false)
  assert.deepEqual(errors,[])
})

test('PC conflict editor closes both layers on grant change and ignores a late full text response', async t => {
  const page = await launch(t)
  const {click,until,evaluate,shot,errors} = page
  await merge(page)
  await evaluate('window.failEdit=true')
  await click(editBtn)
  await until('!!document.querySelector(".oh-git-conflict [role=alert]:not([hidden])")')
  assert.equal(await evaluate(inEdit),false)
  await evaluate('window.failEdit=false')
  await click(editBtn)
  await until(inEdit)
  await shot('git-edit-pc')
  await evaluate('window.dispatchEvent(new Event("nl:grant-changed"))')
  await until('!document.querySelector(".oh-git-dialog")')
  await until('document.querySelector("#git .nl-git-sync-actions button:nth-child(4)")?.offsetWidth>0')
  await click(action(4))
  await until(reviewing)
  await click(approval)
  await until('document.querySelectorAll(".oh-git-conflict").length===2')
  await evaluate('window.waitEdit=true')
  await click(editBtn)
  await until('!!window.resumeEdit')
  await evaluate('window.noteLumeBack()')
  await until('!document.querySelector(".oh-git-dialog")')
  await evaluate('window.resumeEdit()')
  await until('document.querySelector("#git .nl-git-sync-actions button")!=null')
  assert.equal(await evaluate(inEdit),false)
  assert.equal(await evaluate('requests.some(r=>r.action==="git_r_finish")'),false)
  assert.deepEqual(errors,[])
})
