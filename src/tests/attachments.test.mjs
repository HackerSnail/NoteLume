// attachments.test.mjs —— 附件纯逻辑：命名 / 链接 / 引用盘点 / 未引用判定 / 扫描编排
// 运行：cd src && node tests/attachments.test.mjs
//
// 钉住的四件事：
//   · 附件名洗净后**不能带空白**（裸链接在空白处会被 markdown-it 断词，链接根本不成立）
//   · 写进 md 的链接一律相对当前文档（跨目录要出 ../，与既有 ./assets/xxx.png 同形态）
//   · 未引用判定取保守口径：名字或相对路径在正文里出现过就算被引用，宁可漏报不可误删
//   · 扫描编排的 I/O 全靠注入（与 plain-export / site-export 同模式），读不回来的文档要报出来

import assert from 'node:assert'
import {
  IMG_EXTS,
  extOf,
  isAttachmentRel,
  isImageRel,
  relPathFrom,
  attachmentLink,
  normalizeAttachDir,
  fnv1a64,
  base64ToBytes,
  pastedImageName,
  collectAttachments,
  collectMentions,
  findUnusedAttachments,
  scanUnusedAttachments,
} from '../attachments.js'

let pass = 0
let fail = 0
const pending = []
function check(name, fn) {
  try {
    fn()
    pass++
    console.log('  ok   ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name)
    console.log('       ' + (e && e.message ? e.message : e))
  }
}
function checkAsync(name, fn) {
  pending.push(
    Promise.resolve()
      .then(fn)
      .then(() => { pass++; console.log('  ok   ' + name) })
      .catch((e) => { fail++; console.log('  FAIL ' + name); console.log('       ' + (e && e.message ? e.message : e)) }),
  )
}

console.log('扩展名与附件判定')
check('扩展名取小写，路径中的目录不参与判定', () => {
  assert.equal(extOf('assets/日记图.PNG'), 'png')
  assert.equal(extOf('notes\\board.canvas'), 'canvas')
  assert.equal(extOf('LICENSE'), '')
})
check('只有点号后面还有名字才算扩展名（.png 这种隐藏名不算）', () => {
  assert.equal(extOf('.png'), '')
  assert.equal(isAttachmentRel('.png'), false)
})
check('无扩展名的文件一律不当附件（删了就真没了）', () => {
  assert.equal(isAttachmentRel('LICENSE'), false)
  assert.equal(isAttachmentRel('Makefile'), false)
})
check('图片白名单九项与 Rust IMG_EXTS 同口径', () => {
  assert.deepEqual(IMG_EXTS, ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico', 'avif'])
  for (const e of IMG_EXTS) assert.equal(isAttachmentRel('a.' + e), true, e)
  assert.equal(isImageRel('assets/A.JPEG'), true)
})
check('范围就是图片：pdf / mp3 不算（scan_dir 根本不往树里放）', () => {
  assert.equal(isAttachmentRel('a.pdf'), false)
  assert.equal(isAttachmentRel('a.mp3'), false)
})
check('换一份扩展名清单即可改口径（留给放宽 scan_dir 的那一天）', () => {
  assert.equal(isAttachmentRel('a.pdf', ['pdf']), true)
  assert.equal(isAttachmentRel('a.png', ['pdf']), false)
})

console.log('相对链接')
check('同目录落 ./ 前缀，跨目录出 ../', () => {
  assert.equal(relPathFrom('', 'a/b.png'), './a/b.png')
  assert.equal(relPathFrom('notes', 'notes/x.png'), './x.png')
  assert.equal(relPathFrom('notes', 'attachments/x.png'), '../attachments/x.png')
  assert.equal(relPathFrom('a/b/c', 'a/d.png'), '../../d.png')
})
check('attachmentLink 相对当前文档算（mdRel 的目录才是基准）', () => {
  assert.equal(attachmentLink('notes/a.md', 'attachments/x.png'), '../attachments/x.png')
  assert.equal(attachmentLink('a.md', 'assets/x.png'), './assets/x.png')
  assert.equal(attachmentLink('deep/nest/a.md', 'assets/x.png'), '../../assets/x.png')
})

console.log('附件文件夹设置规范化')
check('空值 = 维持现状（文档同级 assets/）', () => {
  assert.deepEqual(normalizeAttachDir(''), { ok: true, dir: '' })
  assert.deepEqual(normalizeAttachDir('   '), { ok: true, dir: '' })
  assert.deepEqual(normalizeAttachDir(null), { ok: true, dir: '' })
})
check('开头的 / 按库根相对接受（Obsidian 写法就是 /attachments）', () => {
  assert.deepEqual(normalizeAttachDir('/attachments'), { ok: true, dir: 'attachments' })
  assert.deepEqual(normalizeAttachDir('//附件/子目录'), { ok: true, dir: '附件/子目录' })
})
check('反斜杠、重复斜杠、尾斜杠归一', () => {
  assert.deepEqual(normalizeAttachDir('a\\b\\'), { ok: true, dir: 'a/b' })
  assert.deepEqual(normalizeAttachDir('a//b//c'), { ok: true, dir: 'a/b/c' })
})
check('盘符拒绝（Rust 只认库内目标，别拿难懂的后端报错）', () => {
  assert.deepEqual(normalizeAttachDir('C:\\Users\\me\\pics'), { ok: false, reason: 'absolute' })
  assert.equal(normalizeAttachDir('Z:/pics').ok, false)
})
check('.. 拒绝，防越出库根', () => {
  assert.deepEqual(normalizeAttachDir('../outside'), { ok: false, reason: 'escape' })
  assert.deepEqual(normalizeAttachDir('a/../../b'), { ok: false, reason: 'escape' })
})
check('文件名禁用字符拒绝', () => {
  assert.deepEqual(normalizeAttachDir('att|ach'), { ok: false, reason: 'invalid' })
  assert.deepEqual(normalizeAttachDir('a?b'), { ok: false, reason: 'invalid' })
})

console.log('附件命名：统一 pasted-<内容指纹>')
check('FNV-1a 64 标准测试向量（与 Rust fnv1a 同口径，无前导零）', () => {
  const b = (s) => new TextEncoder().encode(s)
  assert.equal(fnv1a64(b('hello')), 'a430d84680aabd0b')
  assert.equal(fnv1a64(b('')), 'cbf29ce484222325')
  assert.equal(fnv1a64(b('abc')), 'e71fa2190541574b')
  assert.equal(fnv1a64(b('AAAAAAAA')), '2a88200cebc577cd')
  assert.equal(fnv1a64(Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])), '7c84dc9477851775')
})
check('短哈希不补零（Rust 的 {:x} 不补，补了就与 assets/ 里的名字对不上）', () => {
  // 找一个高 32 位为 0 的输入不现实，这里直接验证拼接规则：低半区始终补满 8 位
  const hex = fnv1a64(new Uint8Array([1]))
  assert.equal(hex.length, 16, '固定 16 位十六进制')
  assert.equal(hex, hex.toLowerCase(), '小写')
})
check('命名形如 pasted-<指纹>.<ext>，扩展名统一小写', () => {
  const bytes = new TextEncoder().encode('hello')
  assert.equal(pastedImageName(bytes, 'png'), 'pasted-a430d84680aabd0b.png')
  assert.equal(pastedImageName(bytes, '.PNG'), 'pasted-a430d84680aabd0b.png')
  assert.equal(pastedImageName(bytes, ''), 'pasted-a430d84680aabd0b')
})
check('同内容同名（就是去重的基础），异内容异名', () => {
  const a = new TextEncoder().encode('same-bytes')
  const b = new TextEncoder().encode('other-bytes')
  assert.equal(pastedImageName(a, 'png'), pastedImageName(new TextEncoder().encode('same-bytes'), 'png'))
  assert.notEqual(pastedImageName(a, 'png'), pastedImageName(b, 'png'))
})
check('base64 解回字节：与原始字节逐位相同（哈希的输入口径）', () => {
  const raw = Uint8Array.from([0, 137, 80, 78, 71, 13, 10, 26, 10, 255, 1])
  const b64 = Buffer.from(raw).toString('base64')
  assert.deepEqual(Array.from(base64ToBytes(b64)), Array.from(raw))
  assert.deepEqual(Array.from(base64ToBytes('  ' + b64 + '\n')), Array.from(raw), '带空白也认')
})

console.log('从库树收集附件')
const TREE_ARRAY = [
  {
    name: 'assets', path: 'assets', type: 'folder', children: [
      { name: 'a.png', path: 'assets/a.png', type: 'file', children: null },
      { name: 'b.PNG', path: 'assets/b.PNG', type: 'file', children: null },
      { name: 'note.md', path: 'assets/note.md', type: 'file', children: null },
    ],
  },
  {
    name: 'notes', path: 'notes', type: 'folder', children: [
      { name: 'a.md', path: 'notes/a.md', type: 'file', children: null },
      { name: 'deep', path: 'notes/deep', type: 'folder', children: [
        { name: 'c.jpg', path: 'notes/deep/c.jpg', type: 'file', children: null },
      ] },
    ],
  },
  { name: '根图.png', path: '根图.png', type: 'file', children: null },
]
check('顶层数组形状（scan_vault 真实返回）逐层递归，md 不算附件', () => {
  const { list } = collectAttachments(TREE_ARRAY)
  assert.deepEqual(list.map((x) => x.rel), ['assets/a.png', 'assets/b.PNG', 'notes/deep/c.jpg', '根图.png'])
  assert.equal(list[0].name, 'a.png')
  assert.equal(list[0].dir, 'assets')
  assert.equal(list[0].ext, 'png')
})
check('合成根节点形状也能走（单测常用）', () => {
  const { list } = collectAttachments({ type: 'folder', path: '', children: TREE_ARRAY })
  assert.equal(list.length, 4)
})
check('byBase 索引取首个命中，键是小写文件名', () => {
  const { byBase } = collectAttachments(TREE_ARRAY)
  assert.equal(byBase.get('b.png'), 'assets/b.PNG')
  assert.equal(byBase.get('c.jpg'), 'notes/deep/c.jpg')
})
check('重复路径只收一次（set 去重）', () => {
  const dup = [TREE_ARRAY[0], { name: 'a.png', path: 'assets/a.png', type: 'file', children: null }]
  const { list, set } = collectAttachments(dup)
  assert.equal(list.filter((x) => x.rel === 'assets/a.png').length, 1)
  assert.equal(set.has('assets/a.png'), true)
})

console.log('引用盘点（保守口径：出现过就算被引用）')
check('markdown 图片、行内 HTML、wikilink 嵌入、frontmatter、画布 JSON 都算', () => {
  const m = collectMentions([
    '![](./assets/图.png)',
    '<img src="assets/旧照片.jpg" width="160">',
    '![[照片.png]]',
    '---\ncover: ./assets/cover.webp\n---',
    '{"file":"assets/c.png"}',
  ])
  assert.equal(m.names.has('图.png'), true)
  assert.equal(m.names.has('旧照片.jpg'), true)
  assert.equal(m.names.has('照片.png'), true)
  assert.equal(m.names.has('cover.webp'), true)
  assert.equal(m.names.has('c.png'), true)
  assert.equal(m.rels.has('assets/图.png'), true)
})
check('相对路径形态与整串都记：上跳目录的写法也命中文件名', () => {
  const m = collectMentions(['![](../assets/x.png)', '![](./sub/y.gif =300x)'])
  assert.equal(m.rels.has('../assets/x.png'), true)
  assert.equal(m.names.has('x.png'), true)
  assert.equal(m.names.has('y.gif'), true)
})
check('站外 URL 不算库内附件', () => {
  const m = collectMentions(['![](https://example.com/f.png)'])
  assert.equal(m.rels.size, 0)
  assert.equal(m.names.size, 0)
})
check('百分号编码的写法额外记一份解码后的真名（不然真名对不上会误删）', () => {
  const m = collectMentions(['![](./assets/my%20photo.png)'])
  assert.equal(m.names.has('my%20photo.png'), true)
  assert.equal(m.names.has('my photo.png'), true)
})
check('行内代码与纯文本里的路径同样算被引用（宁可漏报）', () => {
  const m = collectMentions(['把图放这儿：`assets/legacy.png`', '参考 assets/manual.gif 一节'])
  assert.equal(m.names.has('legacy.png'), true)
  assert.equal(m.names.has('manual.gif'), true)
})
check('没有扩展名的散文不该被误当成引用', () => {
  const m = collectMentions(['图片格式：png。版本 v1 支持。'])
  assert.equal(m.names.has('png'), false)
})

console.log('未引用判定')
const TREE = [
  { name: 'assets', path: 'assets', type: 'folder', children: [
    { name: 'used-by-link.png', path: 'assets/used-by-link.png', type: 'file', children: null },
    { name: 'used-by-name.png', path: 'assets/used-by-name.png', type: 'file', children: null },
    { name: 'ignored.png', path: 'assets/ignored.png', type: 'file', children: null },
    { name: 'orphan.png', path: 'assets/orphan.png', type: 'file', children: null },
  ] },
]
check('四种归宿：链接命中 / 名字命中 / 忽略名单 / 真孤儿', () => {
  const docs = [
    { rel: 'a.md', text: '![](./assets/used-by-link.png)\n\n![[used-by-name.png]]\n\n![](./assets/ignored.png)' },
  ]
  const r = findUnusedAttachments({ tree: TREE, docs, ignored: ['assets/ignored.png'] })
  assert.deepEqual(r.candidates.map((c) => c.rel), ['assets/orphan.png'])
  assert.equal(r.attachments, 4)
  assert.equal(r.scanned, 1)
})
check('同名文件散在别处也算被引用（名字命中的代价是漏报，不是误删）', () => {
  const tree = [
    { name: 'a', path: 'a', type: 'folder', children: [{ name: 'logo.png', path: 'a/logo.png', type: 'file', children: null }] },
    { name: 'b', path: 'b', type: 'folder', children: [{ name: 'logo.png', path: 'b/logo.png', type: 'file', children: null }] },
  ]
  const r = findUnusedAttachments({ tree, docs: [{ rel: 'x.md', text: '![](./a/logo.png)' }] })
  assert.equal(r.candidates.length, 0)
})
check('没有任何正文时全部都是候选（新库 / 空库）', () => {
  const r = findUnusedAttachments({ tree: TREE, docs: [] })
  assert.equal(r.candidates.length, 4)
})
check('md / canvas 之外的正文不参与（由调用方筛，函数只认传进来的）', () => {
  const r = findUnusedAttachments({ tree: TREE, docs: [{ rel: 'x.canvas', text: '{"file":"assets/orphan.png"}' }] })
  assert.equal(r.candidates.length, 3)
})

console.log('弱匹配兜底（评审 2026-12-09 第 1 条：括号 / 空格名字的必然误判）')
// 评审拿 `Screenshot (1).png` 实测：token 正则把空白与括号排除在外，下面五种写法**全部**漏判，
// 而面板默认全勾 —— 一次误点就删掉还在用的图。这类名字一点都不罕见（Windows 截图默认命名就是
// `屏幕截图 (1).png`，下载目录里 `image (2).jpg` 也常见）。
const PAREN_TREE = [
  { name: 'assets', path: 'assets', type: 'folder', children: [
    { name: 'Screenshot (1).png', path: 'assets/Screenshot (1).png', type: 'file', children: null },
    { name: 'Screenshot (2).png', path: 'assets/Screenshot (2).png', type: 'file', children: null },
  ] },
]
const PAREN_FORMS = [
  '![](<./assets/Screenshot (1).png>)',
  '![](./assets/Screenshot%20(1).png)',
  '![](<./assets/Screenshot%20(1).png>)',
  '正文里提到 ./assets/Screenshot (1).png 这个路径',
  '正文只写 Screenshot (1).png 这个名字',
  '中文散文里贴着一个文件名：见Screenshot (1).png这张图', // 中文两侧不留空格，按 token 切会断在这里
]
check('评审列的五种写法全部算被引用（(2) 那张仍该是候选，反证不是「一律不判」）', () => {
  for (const text of PAREN_FORMS) {
    const r = findUnusedAttachments({ tree: PAREN_TREE, docs: [{ rel: 'a.md', text }] })
    assert.deepEqual(r.candidates.map((c) => c.rel), ['assets/Screenshot (2).png'], `漏判：${text}`)
  }
})
check('全角括号 / 无括号写法同样命中（squeeze 后归一）', () => {
  for (const text of ['![](./assets/Screenshot（1）.png)', '![](./assets/Screenshot(1).png)']) {
    const r = findUnusedAttachments({ tree: PAREN_TREE, docs: [{ rel: 'a.md', text }] })
    assert.deepEqual(r.candidates.map((c) => c.rel), ['assets/Screenshot (2).png'], `漏判：${text}`)
  }
})
check('两张都没被引用时两张都是候选（兜底不能把候选一律吃掉）', () => {
  const r = findUnusedAttachments({ tree: PAREN_TREE, docs: [{ rel: 'a.md', text: '与本附件无关的正文' }] })
  assert.deepEqual(r.candidates.map((c) => c.rel).sort(), ['assets/Screenshot (1).png', 'assets/Screenshot (2).png'])
})
check('跨篇分界不算引用（分隔符切断，不靠相邻篇拼出来的假命中）', () => {
  const tree = [
    { name: 'assets', path: 'assets', type: 'folder', children: [
      { name: 'a.png', path: 'assets/a.png', type: 'file', children: null },
    ] },
  ]
  // 两篇各写半截：squeeze 后直接拼起来正好是 assets/a.png，但任何一篇都没提这个名字
  const r = findUnusedAttachments({ tree, docs: [{ rel: 'x.md', text: 'assets/a' }, { rel: 'y.md', text: '.png' }] })
  assert.deepEqual(r.candidates.map((c) => c.rel), ['assets/a.png'])
})

console.log('附件目录：空白会被换成 -（评审第 2 条）')
check('目录里的空白换成 -（裸链接带空格会被 markdown-it 整条不解析）', () => {
  assert.deepEqual(normalizeAttachDir('我的 附件'), { ok: true, dir: '我的-附件' })
  assert.deepEqual(normalizeAttachDir('我的  附件/sub dir'), { ok: true, dir: '我的-附件/sub-dir' })
  assert.deepEqual(normalizeAttachDir('  a b  '), { ok: true, dir: 'a-b' })
  assert.deepEqual(normalizeAttachDir('/我的 附件/'), { ok: true, dir: '我的-附件' })
})
check('制表符这类控制字符仍按非法拒（不走「换 -」那条路）', () => {
  assert.deepEqual(normalizeAttachDir('a\tb'), { ok: false, reason: 'invalid' })
})
check('整段都是空白 → 拒（落不成目录名）', () => {
  assert.deepEqual(normalizeAttachDir('a/   /b'), { ok: false, reason: 'invalid' })
})
check('规范化后的目录 + 指纹名拼出的链接里没有空白（存盘后仍是合法 markdown）', () => {
  const dir = normalizeAttachDir('我的 附件').dir
  const link = attachmentLink('notes/a.md', dir + '/pasted-abc123.png')
  assert.equal(link, '../我的-附件/pasted-abc123.png')
  assert.ok(!/\s/.test(link), link)
})

check('忽略名单的前导 / 不影响命中（评审第 8 条）', () => {
  const r = findUnusedAttachments({ tree: TREE, docs: [{ rel: 'a.md', text: '无关正文' }], ignored: ['/assets/orphan.png'] })
  assert.deepEqual(r.candidates.map((c) => c.rel).sort(), ['assets/ignored.png', 'assets/used-by-link.png', 'assets/used-by-name.png'])
})

console.log('扫描编排（I/O 注入）')
// 编排用例要的是「树里既有附件、又有 md / canvas 正文」的库：正文源由函数自己从树里筛
const TREE_WITH_DOCS = [
  ...TREE,
  {
    name: 'notes', path: 'notes', type: 'folder', children: [
      { name: 'a.md', path: 'notes/a.md', type: 'file', children: null },
      { name: 'b.md', path: 'notes/b.md', type: 'file', children: null },
      { name: 'board.canvas', path: 'notes/board.canvas', type: 'file', children: null },
    ],
  },
]
checkAsync('scanTree + 逐篇 readMd，进度回调收尾于 (total,total)', async () => {
  const seen = []
  const r = await scanUnusedAttachments({
    vaultRoot: '/v',
    io: {
      scanTree: async () => TREE_WITH_DOCS,
      readMd: async (_root, rel) => {
        if (rel === 'notes/a.md') return '![](./assets/used-by-link.png)\n\n![[used-by-name.png]]'
        if (rel === 'notes/board.canvas') return '{"file":"assets/ignored.png"}'
        return ''
      },
    },
    ignored: [],
    onProgress: (d, t) => seen.push([d, t]),
  })
  // 正文源 = a.md / b.md / board.canvas 三篇；前两张图被引用、ignored 被画布提到 → 只剩 orphan
  assert.deepEqual(r.candidates.map((c) => c.rel), ['assets/orphan.png'])
  assert.equal(r.scanned, 3)
  assert.deepEqual(seen[seen.length - 1], [3, 3])
})
checkAsync('读不回来的文档要报出来（它可能是某附件的唯一引用者）', async () => {
  const r = await scanUnusedAttachments({
    vaultRoot: '/v',
    io: {
      scanTree: async () => TREE_WITH_DOCS,
      readMd: async (_root, rel) => { if (rel === 'notes/b.md') throw new Error('boom'); return '' },
    },
  })
  assert.deepEqual(r.failed, ['notes/b.md'])
  assert.equal(r.scanned, 3)
})

await Promise.all(pending)
console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
