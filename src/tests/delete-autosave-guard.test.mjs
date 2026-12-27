// delete-autosave-guard.test.mjs —— 删除文件 / 文件夹后，自动保存不能把文件写回来
// 运行：cd src && node tests/delete-autosave-guard.test.mjs
//
// 背景（评审 2026-12-27）：左栏删除只动磁盘、标签页照旧留着，而自动保存走 write_md_file，
// Rust 侧写前 create_dir_all(parent)——没护栏的话，待触发的自动保存会把刚删掉的目录和
// 文件原地重建出来。旧实现只比 state.currentFile === rel，删文件夹时子文档完全漏网。

import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { isUnderRemovedPath, normalizeRel, pickAffected } from '../delete-guard.js'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0
let fail = 0
function t(name, fn) {
  try {
    fn()
    pass++
    console.log('  ok   ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + ' —— ' + ((e && e.message) || e))
  }
}

// 1. 路径判定：同名 / 目录内 / 兄弟 / 前缀雷同 / 反斜杠
t('路径判定', () => {
  assert.equal(isUnderRemovedPath('a.md', 'a.md'), true, '同一篇')
  assert.equal(isUnderRemovedPath('dir/a.md', 'dir'), true, '目录内的子文档')
  assert.equal(isUnderRemovedPath('dir/sub/a.md', 'dir'), true, '目录内的深层文档')
  assert.equal(isUnderRemovedPath('dirx/a.md', 'dir'), false, '前缀雷同的兄弟目录不算')
  assert.equal(isUnderRemovedPath('a.md', 'b.md'), false, '无关文件')
  assert.equal(isUnderRemovedPath('dir\\a.md', 'dir'), true, 'Windows 反斜杠要能对上')
  assert.equal(isUnderRemovedPath('dir/a.md', 'dir/'), true, '尾斜杠不影响')
  assert.equal(isUnderRemovedPath('', 'dir'), false)
  assert.equal(isUnderRemovedPath('a.md', ''), false, '空基准不误伤全库')
  assert.equal(normalizeRel('\\dir\\sub\\'), 'dir/sub')
  assert.deepEqual(pickAffected(['dir/a.md', 'dirx/b.md', 'c.md'], 'dir'), ['dir/a.md'])
  console.log('  ok')
})

// 2. 标签上的删除提示：setOrphan 出 orphan 类与标题后缀，update / remove / clear 都带走
{
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="tabbar" class="tabbar hidden">' +
      '<div id="tabs" class="tabs-scroll"></div></div></body></html>'
  )
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const { createTabs } = await import('../tabs.js')
  const mount = document.getElementById('tabs')
  const tabs = createTabs({ paneId: 'p1', mountEl: mount, onSwitch() {}, onClose() {} })
  const opened = tabs.open({ root: 'C:/vault', rel: 'dir/a.md' })
  tabs.setOrphan(opened.id, true)
  let el = mount.querySelector('.tab')
  assert.ok(el.classList.contains('orphan'), '打上 orphan 类')
  assert.match(el.title, /删除|deleted|gelöscht|supprimé/, '标题里带删除提示')
  assert.equal(tabs.isOrphan(opened.id), true)

  tabs.setOrphan(opened.id, false)
  el = mount.querySelector('.tab')
  assert.ok(!el.classList.contains('orphan'), '撤掉后不残留')

  // update 换了 rel 后，标记跟着新 id 走
  tabs.setOrphan(opened.id, true)
  const newId = tabs.update(opened.id, { rel: 'dir/b.md' })
  assert.equal(tabs.isOrphan(newId), true, '换 rel 后标记跟随')
  assert.ok(mount.querySelector('.tab').classList.contains('orphan'))

  // 关掉标签 / 清空：标记一并清掉，不留给下一个同 id 的标签
  tabs.remove(newId)
  assert.equal(tabs.isOrphan(newId), false)
  tabs.open({ root: 'C:/vault', rel: 'x.md' })
  tabs.setOrphan(tabs.active().id, true)
  tabs.clear()
  assert.equal(tabs.list().length, 0)
  console.log('  ok')
}

// 3. main.js 接线：删完打护栏、自动保存两道闸、写回 / 另存 / 重开解除
t('main.js 接线', () => {
  const main = fs.readFileSync(path.join(SRC, 'main.js'), 'utf8')
  assert.match(main, /import \{ isUnderRemovedPath, normalizeRel \} from '\.\/delete-guard\.js'/)
  assert.match(main, /await deleteFile\(root, rel\)\s*(?:\/\/[^\n]*\s*)?markRemovedFromVault\(rel, root\)/,
    '按实际删除的库打护栏，先于重扫或其它异步操作')
  assert.ok(
    !/state\.currentFile === rel && state\.autosave\.idleTimer/.test(main),
    '旧的「只比当前文件」判断应已移除'
  )
  assert.match(main, /if \(!manual && ctx\.removedFromVault\)/, 'savePane 要有自动保存闸')
  assert.match(
    main,
    /for \(const id of dirtyPaneIds\(\)\) \{\s*\n\s*if \(paneCtx\(id\)\.removedFromVault\) continue/,
    'scheduleAutosave 的循环要跳过已删除的窗格'
  )
  assert.ok((main.match(/clearRemovedFromVault\(/g) || []).length >= 3, '写回 / 另存 / 重开都要解除')
  assert.match(main, /setOrphan\(active\.id, true\)/)
  console.log('  ok')
})

// 4. 五语言都有这两条词条（缺一条会退回中文兜底）
t('词条齐全', () => {
  for (const loc of ['zh-CN', 'zh-Hant', 'en-US', 'de-DE', 'fr-FR']) {
    const text = fs.readFileSync(path.join(SRC, 'locales', loc + '.js'), 'utf8')
    assert.match(text, /'tab\.diskRemovedSuffix'/, loc + ' 缺 tab.diskRemovedSuffix')
    assert.match(text, /'msg\.diskRemovedNoSave'/, loc + ' 缺 msg.diskRemovedNoSave')
  }
  console.log('  ok')
})

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
