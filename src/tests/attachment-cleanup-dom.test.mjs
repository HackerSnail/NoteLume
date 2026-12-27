// attachment-cleanup-dom.test.mjs —— 未引用附件扫描面板：扫描 → 复核 → 删除 → 日志（jsdom 真面板）
// 运行：cd src && node tests/attachment-cleanup-dom.test.mjs
//
// 打桩口径（同 git-push-dom / ai-agent-dom）：跑真面板模块，只把 I/O 与确认框换成桩。
// 面板不 import tauri-bridge（io 全注入），所以不必搭 __TAURI_INTERNALS__ —— 这是刻意的：
// 扫描要能在纯 node 里跑，别把 Tauri 拉进纯逻辑测试。
//
// 期望文案一律用 t() 现算，不写死某语言的句子：测的是「面板用了哪条词条、传了哪些变量」，
// 翻译怎么改都不影响这里（词条缺失时 t() 回落键名，两边照样相等）。
//
// 钉住的几件事：
//   · 候选默认全勾（判定保守，删除还有确认框），「全选」按钮即反选
//   · 「忽略此文件」写的是**整份新名单**（面板不做增量合并，免得把老名单冲掉）
//   · 确认框点否 → 一个文件都不删；点是 → 删的就是勾中的那些
//   · showDeleteLog=false 时删完直接关面板，不留日志
//   · 关面板后扫描才回来：结果必须作废（runToken 防护），不许再往 DOM 里画

import assert from 'node:assert'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
global.window = dom.window
global.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
global.localStorage = dom.window.localStorage
global.HTMLElement = dom.window.HTMLElement
global.Element = dom.window.Element
global.Event = dom.window.Event
// i18n.js 在模块加载时就读 localStorage 的 nl-lang，必须在 import 之前铺好
localStorage.setItem('nl-lang', 'en-US')

const { createAttachmentCleanup } = await import('../attachment-cleanup.js')
const { t } = await import('../i18n.js')

let pass = 0
let fail = 0
// 串行执行：所有用例共用同一个 jsdom document，并发跑会互相踩（前一个的面板还在 DOM 里，
// 后一个的 querySelector 就查到别人的节点）。分组标题也进队列，输出顺序才与用例顺序一致。
let queue = Promise.resolve()
function group(name) {
  queue = queue.then(() => { console.log(name) })
}
function checkAsync(name, fn) {
  queue = queue.then(async () => {
    document.querySelectorAll('.nl-ap-overlay').forEach((n) => n.remove())
    try {
      await fn()
      pass++
      console.log('  ok   ' + name)
    } catch (e) {
      fail++
      console.log('  FAIL ' + name)
      console.log('       ' + (e && e.message ? e.message : e))
    }
  })
}

/** 让面板里 fire-and-forget 的扫描 promise 落定 */
const flush = () => new Promise((r) => setTimeout(r, 0))
function deferred() {
  let res, rej
  const p = new Promise((a, b) => { res = a; rej = b })
  return { p, res, rej }
}

const ASSET_TREE = [
  {
    name: 'assets', path: 'assets', type: 'folder', children: [
      { name: 'used.png', path: 'assets/used.png', type: 'file', children: null },
      { name: 'orphan1.png', path: 'assets/orphan1.png', type: 'file', children: null },
      { name: 'orphan2.png', path: 'assets/orphan2.png', type: 'file', children: null },
    ],
  },
  { name: 'a.md', path: 'a.md', type: 'file', children: null },
]

/**
 * 建一个面板 + 记录桩收到的调用。开工前先清掉上一个用例可能留下的模态：
 * 断言抛错时那句 close() 走不到，残留节点会让后面所有用例连环误判。
 */
function makePanel(over = {}) {
  document.querySelectorAll('.nl-ap-overlay').forEach((n) => n.remove())
  const calls = { deleted: [], patches: [], confirmed: [] }
  const settings = { folder: '', showDeleteLog: true, ignored: [], ...(over.settings || {}) }
  const panel = createAttachmentCleanup({
    getAttachments: () => settings,
    setAttachments: (patch) => {
      calls.patches.push(patch)
      Object.assign(settings, patch)
    },
    getVaultRoot: () => ('vault' in over ? over.vault : '/vault'),
    io: {
      scanTree: over.scanTree || (async () => ASSET_TREE),
      readMd: over.readMd || (async () => '![](./assets/used.png)'),
    },
    onDelete: over.onDelete || (async (rels) => { calls.deleted.push(...rels); return [] }),
    confirm: over.confirm || (async (msg, title) => { calls.confirmed.push({ msg, title }); return true }),
    beforeScan: over.beforeScan,
    setStatus: () => {},
  })
  return { panel, calls, settings }
}

const overlay = () => document.querySelector('.nl-ap-overlay')
const bodyText = () => {
  const el = document.querySelector('.nl-ap-body')
  return el ? el.textContent : ''
}
const bodyRows = () =>
  Array.from(document.querySelectorAll('.nl-ap-body .nl-ap-row')).filter((r) => r.querySelector('input[type=checkbox]'))
const labels = () => bodyRows().map((r) => r.querySelector('.nl-ap-label').textContent)
const btnByText = (text) =>
  Array.from(document.querySelectorAll('.nl-ks-btn')).find((b) => b.textContent.trim() === text)
const statusText = () => {
  const el = document.querySelector('.nl-panel-status')
  return el ? el.textContent : ''
}
const deleteBtn = (n) => btnByText(n == null ? t('att.deleteSelected') : t('att.deleteSelectedN', { n }))

group('扫描与列表')
checkAsync('打开了就扫，候选默认全勾、按钮显示条数', async () => {
  const { panel } = makePanel()
  panel.open()
  assert.ok(overlay(), '模态挂上了')
  assert.ok(bodyText().includes(t('att.scanning')), '先显示扫描中：' + bodyText())
  await flush()
  const rows = bodyRows()
  assert.equal(rows.length, 2, '两个孤儿是候选（used.png 被引用）')
  assert.deepEqual(labels(), ['assets/orphan1.png', 'assets/orphan2.png'])
  for (const r of rows) assert.equal(r.querySelector('input[type=checkbox]').checked, true, '默认全勾')
  assert.ok(deleteBtn(2), '删除按钮带条数，实际按钮：' + Array.from(document.querySelectorAll('.nl-ks-btn')).map((b) => b.textContent).join(' | '))
  panel.close()
})

checkAsync('取消全选后按钮回到无条数形态，再点全选勾回来', async () => {
  const { panel } = makePanel()
  panel.open()
  await flush()
  btnByText(t('att.unselectAll')).click()
  assert.equal(bodyRows().every((r) => !r.querySelector('input[type=checkbox]').checked), true)
  assert.equal(deleteBtn(null).disabled, true, '没勾就禁用')
  btnByText(t('att.selectAll')).click()
  assert.equal(bodyRows().every((r) => r.querySelector('input[type=checkbox]').checked), true)
  panel.close()
})

checkAsync('没有候选时说库是干净的，不留删除按钮', async () => {
  const { panel } = makePanel({ readMd: async () => '![](./assets/used.png)\n![](./assets/orphan1.png)\n![[orphan2.png]]' })
  panel.open()
  await flush()
  assert.ok(bodyText().includes(t('att.none')), bodyText())
  assert.equal(deleteBtn(null), undefined, '没有可删的东西就不出删除按钮')
  panel.close()
})

checkAsync('没有知识库时给一句提示，不起扫描', async () => {
  const { panel } = makePanel({ vault: null })
  panel.open()
  await flush()
  assert.ok(statusText().includes(t('att.noVault')), '提示：' + statusText())
  assert.equal(bodyRows().length, 0)
  panel.close()
})

group('忽略名单')
checkAsync('忽略按钮写整份新名单（含原有项），行随即消失', async () => {
  const { panel, calls, settings } = makePanel({ settings: { ignored: ['assets/old.png'] } })
  panel.open()
  await flush()
  const ignoreBtn = Array.from(bodyRows()[0].querySelectorAll('button')).find((b) => b.textContent === t('att.ignore'))
  assert.ok(ignoreBtn, '行尾有忽略按钮')
  ignoreBtn.click()
  assert.equal(calls.patches.length, 1, '只写一次设置')
  assert.deepEqual(calls.patches[0].ignored, ['assets/old.png', 'assets/orphan1.png'], '旧名单没被冲掉')
  assert.deepEqual(settings.ignored, ['assets/old.png', 'assets/orphan1.png'])
  assert.deepEqual(labels(), ['assets/orphan2.png'], '被忽略的那行走了')
  assert.equal(statusText(), t('att.ignoredOne', { rel: 'assets/orphan1.png' }), '面板里说一句已忽略')
  panel.close()
})

group('删除')
checkAsync('确认框点否：一个都不删，列表留着', async () => {
  const { panel, calls } = makePanel({ confirm: async (msg, title) => { calls.confirmed.push({ msg, title }); return false } })
  panel.open()
  await flush()
  deleteBtn(2).click()
  await flush()
  assert.equal(calls.confirmed.length, 1, '问过一次')
  assert.equal(calls.confirmed[0].msg, t('att.deleteConfirm', { n: 2 }), '文案带条数')
  assert.equal(calls.confirmed[0].title, t('att.deleteTitle'))
  assert.deepEqual(calls.deleted, [], '点否就一个都不删')
  assert.deepEqual(labels(), ['assets/orphan1.png', 'assets/orphan2.png'])
  panel.close()
})

checkAsync('确认后删的是勾中的那些，随后进日志态（没有删除按钮了）', async () => {
  const { panel, calls } = makePanel()
  panel.open()
  await flush()
  // 只勾第一个
  const box = bodyRows()[0].querySelector('input[type=checkbox]')
  box.checked = false
  box.dispatchEvent(new dom.window.Event('change'))
  assert.ok(deleteBtn(1), '条数跟着勾选走')
  deleteBtn(1).click()
  await flush()
  assert.deepEqual(calls.deleted, ['assets/orphan2.png'], '删的正是勾中的那个')
  assert.ok(bodyText().includes(t('att.logDone', { n: 1 })), '日志态出提示：' + bodyText())
  assert.ok(bodyText().includes('assets/orphan2.png'), '日志里有文件名')
  assert.ok(bodyText().includes(t('att.logHint')), '日志里有兜底说明')
  assert.equal(deleteBtn(null), undefined, '日志态不再给删除入口')
  assert.ok(btnByText(t('common.close')), '日志态给关闭')
  panel.close()
})

checkAsync('删除日志关掉时：删完直接关面板', async () => {
  const { panel, calls } = makePanel({ settings: { showDeleteLog: false } })
  panel.open()
  await flush()
  deleteBtn(2).click()
  await flush()
  assert.deepEqual(calls.deleted, ['assets/orphan1.png', 'assets/orphan2.png'])
  assert.equal(overlay(), null, '面板已经关了')
})

checkAsync('部分失败：日志把删成功的与没删掉的分别列，底部只说失败条数', async () => {
  // 评审 2026-12-09 第 6 条：onDelete 回的是**没删掉的相对路径**，日志不能再把它们算进「已移入」
  const { panel } = makePanel({ onDelete: async () => ['assets/orphan2.png'] })
  panel.open()
  await flush()
  deleteBtn(2).click()
  await flush()
  assert.equal(statusText(), t('att.deletePartial', { n: 1 }), '底部提示只算失败的那些')
  assert.ok(bodyText().includes(t('att.logDone', { n: 1 })), '「已移入」只算真删掉的：' + bodyText())
  assert.ok(bodyText().includes('assets/orphan1.png'), '删成功的照列')
  assert.ok(bodyText().includes('assets/orphan2.png'), '没删掉的也要列出来')
  assert.ok(bodyText().includes(t('att.logFailedMark')), '并逐条标注未删除：' + bodyText())
  panel.close()
})

group('健壮性')
checkAsync('扫描失败：面板不崩，底部给一句失败原因', async () => {
  const { panel } = makePanel({ scanTree: async () => { throw new Error('disk on fire') } })
  panel.open()
  await flush()
  assert.equal(statusText(), t('att.scanFailed', { err: 'disk on fire' }), '底部提示')
  assert.equal(deleteBtn(null), undefined)
  panel.close()
})

checkAsync('读不出来的文档要在面板里说明（结果偏激进）', async () => {
  const { panel } = makePanel({
    // 树里得有两篇 md，否则「读不出来」这条根本没机会发生
    scanTree: async () => [
      { name: 'a.md', path: 'a.md', type: 'file', children: null },
      { name: 'b.md', path: 'b.md', type: 'file', children: null },
    ],
    readMd: async (_root, rel) => { if (rel === 'a.md') return '![](./assets/used.png)'; throw new Error('boom') },
  })
  panel.open()
  await flush()
  assert.ok(bodyText().includes(t('att.failedDocs', { n: 1 })), bodyText())
  panel.close()
})

checkAsync('有文档读不出来时不预勾候选（不可逆动作的门槛抬高一档）', async () => {
  // 评审 2026-12-09 第 4 条：读不出来的文档，引用看不见 → 候选偏激进，不能默认勾满
  const { panel } = makePanel({
    scanTree: async () => [
      { name: 'assets', path: 'assets', type: 'folder', children: [
        { name: 'orphan.png', path: 'assets/orphan.png', type: 'file', children: null },
      ] },
      { name: 'a.md', path: 'a.md', type: 'file', children: null },
      { name: 'b.md', path: 'b.md', type: 'file', children: null },
    ],
    readMd: async (_root, rel) => { if (rel === 'b.md') throw new Error('boom'); return '与本附件无关的正文' },
  })
  panel.open()
  await flush()
  const rows = bodyRows()
  assert.equal(rows.length, 1, 'orphan.png 是候选：' + labels().join('|'))
  const checkbox = rows[0].querySelector('input[type=checkbox]')
  assert.equal(checkbox.checked, false, '不预勾')
  assert.equal(checkbox.disabled, true, '清单不全时不能手动勾选')
  assert.equal(deleteBtn(null), undefined, '无删除入口')
  assert.ok(bodyText().includes(t('att.failedDocs', { n: 1 })), '并说明原因：' + bodyText())
  assert.equal(deleteBtn(1), undefined, '一个都没勾时按钮回到无条数形态')
  panel.close()
})

checkAsync('扫描前先刷盘：beforeScan 在 scanTree 之前被调', async () => {
  // 评审第 3 条：readMd 读磁盘正文，未保存的编辑只在内存里（自动保存默认关）
  const order = []
  const { panel } = makePanel({
    beforeScan: async () => { order.push('flush') },
    scanTree: async () => { order.push('scanTree'); return ASSET_TREE },
  })
  panel.open()
  await flush()
  assert.deepEqual(order, ['flush', 'scanTree'], '刷盘必须发生在读盘之前')
  panel.close()
})

checkAsync('保存失败时不扫描、不提供删除入口', async () => {
  let scans = 0
  const { panel } = makePanel({
    beforeScan: async () => { throw new Error('save failed') },
    scanTree: async () => { scans++; return ASSET_TREE },
  })
  panel.open()
  await flush()
  assert.equal(scans, 0)
  assert.match(statusText(), /save failed/)
  assert.equal(bodyRows().length, 0)
  panel.close()
})

checkAsync('确认后再读一次，新增引用或读盘失败均阻止整批删除', async () => {
  for (const fail of [false, true]) {
    let changed = false
    const { panel, calls } = makePanel({
      confirm: async () => { changed = true; return true },
      readMd: async () => {
        if (changed && fail) throw new Error('read failed')
        return changed ? '![](orphan1.png) ![](used.png)' : '![](used.png)'
      },
    })
    panel.open()
    await flush()
    deleteBtn(2).click()
    await flush()
    assert.deepEqual(calls.deleted, [])
    assert.ok(document.querySelector('.nl-panel-status.err'))
    panel.close()
  }
})

checkAsync('确认框期间切库或关面板不删除', async () => {
  for (const close of [false, true]) {
    const over = { vault: '/A', confirm: async () => {
      if (close) panel.close()
      else over.vault = '/B'
      return true
    } }
    const { panel, calls } = makePanel(over)
    panel.open()
    await flush()
    deleteBtn(2).click()
    await flush()
    assert.deepEqual(calls.deleted, [])
    panel.close()
  }
})

checkAsync('仅 .MARKDOWN 包含引用时不出候选', async () => {
  const { panel } = makePanel({
    scanTree: async () => [
      { type: 'file', path: 'chapter.MARKDOWN' }, { type: 'file', path: 'used.png', stamp: 's1' },
    ],
  })
  panel.open()
  await flush()
  assert.deepEqual(labels(), [])
  panel.close()
})

checkAsync('同路径图片被替换后不删除，连续点击只确认一次', async () => {
  let stamp = 'first'
  const { panel, calls } = makePanel({
    scanTree: async () => [{ type: 'file', path: 'orphan.png', stamp }],
    confirm: async () => { calls.confirmed.push(true); stamp = 'second'; return true },
  })
  panel.open()
  await flush()
  const del = deleteBtn(1)
  del.click()
  del.click()
  await flush()
  assert.equal(calls.confirmed.length, 1)
  assert.deepEqual(calls.deleted, [])
  assert.ok(statusText().includes(t('att.changed')))
  panel.close()
})

checkAsync('关面板后扫描才回来：结果作废，不许再画 DOM', async () => {
  const d = deferred()
  const { panel } = makePanel({ scanTree: () => d.p })
  panel.open()
  panel.close()
  assert.equal(overlay(), null, '面板已经关了')
  d.res('late')
  await flush()
  await flush()
  assert.equal(overlay(), null, '迟到的结果没有把面板又画回来')
})

checkAsync('Esc 关闭', async () => {
  const { panel } = makePanel()
  panel.open()
  await flush()
  document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(overlay(), null)
})

group('词条')
// 本仓库没有「任一语言缺键即红」的全键集校验（i18n.test.mjs 只逐组点名），
// 所以每个新功能自己补一条五语言齐全断言——这是既有惯例（见 ai-tasks.test.mjs 的同类断言）。
checkAsync('附件相关词条五种语言都齐', async () => {
  const { LOCALES, MESSAGES } = await import('../locales/index.js')
  const keys = [
    'cmd.app.cleanAttachments',
    'ap.attachments', 'ap.attachFolder', 'ap.attachFolderHint', 'ap.attachFolderBad', 'ap.attachLog',
    'ap.attachIgnored', 'ap.attachIgnoredRestore', 'ap.attachIgnoredHint',
    'att.title', 'att.scanning', 'att.progress', 'att.scanDone', 'att.scanFailed', 'att.noVault',
    'att.intro', 'att.stats', 'att.scopeHint', 'att.failedDocs', 'att.none',
    'att.selectAll', 'att.unselectAll', 'att.deleteSelected', 'att.deleteSelectedN',
    'att.deleteConfirm', 'att.deleteTitle', 'att.deleting', 'att.deleteFailed', 'att.deletePartial',
    'att.logDone', 'att.logFailedMark', 'att.logHint', 'att.ignore', 'att.ignoredOne',
  ]
  for (const loc of LOCALES) {
    const m = MESSAGES[loc.id]
    assert.ok(m, loc.id + ' 语言包缺失')
    for (const k of keys) {
      assert.ok(typeof m[k] === 'string' && m[k].trim(), loc.id + ' 缺词条：' + k)
    }
  }
})

await queue
console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
