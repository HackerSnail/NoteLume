// attachments.js —— 附件（图片等）通用纯逻辑：目录、命名、链接、引用盘点
//
// 为什么单开一个模块：附件这件事有两个入口共用同一套口径——
//   ① 粘贴 / 拖入落盘：选目录 → 起名 → 算出写进 md 的相对链接（editor-view.js → tauri-bridge.js）
//   ② 未引用附件扫描：按扩展名清单从库树收集附件，再拿它跟全库正文对账（attachment-panel 的面板）
// 两边对「什么算附件」「名字怎么洗」「链接怎么写」必须一致，各抄一份必然漂移。
//
// 三条口径在这里定死，改动前先读这一段：
//   · 链接一律写「相对当前文档」的裸路径（与既有 ./assets/xxx.png 同形态）。裸路径里不能带空白，
//     否则 markdown-it 在空格处断词、链接根本不成立；所以附件名要把空白换成 '-'。
//     中文名不用编码：read_image_data_uri 解析失败时会 percent_decode 再按文件名全库回退查找。
//   · 落盘用既有 Rust 命令 import_vault_file（建目录 / 净化 / 库内校验都现成）。文件名里的
//     内容指纹由本模块的 fnv1a64 在 JS 侧算出，与 Rust `fnv1a()` 同口径（标准测试向量钉住，
//     见 tests/attachments.test.mjs）；Rust 那侧再按「同名同内容不重写、同名异内容追加内容指纹」
//     做去重。
//   · 未引用判定取保守口径：附件的相对路径或文件名**在任一正文里出现过**就算被引用。
//     宁可漏报（留着不该留的）也不能误报（删掉还在用的）——删除虽然进回收站，但用户不该为工具的
//     判断失误买单。「出现过」用整串扫描而不是逐条链接解析，是因为后者要求把 wikilink / 行内 HTML /
//     frontmatter / 画布 JSON 的每一种写法都枚举全，漏一种就是一次误删。

import { IMG_EXTS, extOfPath } from './image-exts.js'

// —— 路径小工具（与 site-export.js / plain-export.js 同口径；那两处各自持有一份，本模块不引它们，
//    因为这两个模块都拖着渲染 / 导出依赖，扫描与落盘不该为此多背一份）——
function normRel(p) {
  return String(p == null ? '' : p).replace(/\\/g, '/').replace(/^\.\//, '')
}
function dirname(p) {
  const n = normRel(p)
  const i = n.lastIndexOf('/')
  return i < 0 ? '' : n.slice(0, i)
}
function baseName(p) {
  const n = normRel(p)
  return n.slice(n.lastIndexOf('/') + 1)
}
/** fromDir → toRel 的相对路径，fromDir 为空时落 ./ 前缀 */
export function relPathFrom(fromDir, toRel) {
  const a = fromDir ? normRel(fromDir).split('/') : []
  const b = normRel(toRel).split('/')
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  const ups = a.length - i
  return (ups ? '../'.repeat(ups) : './') + b.slice(i).join('/')
}

/**
 * 图片附件扩展名白名单与判定：口径统一走 image-exts.js（JS 侧唯一真源）。
 * 原来这份清单在 tauri-bridge / site-export / 本模块各有一份，维护者要求收敛成一处——
 * 改白名单只改 image-exts.js（Rust 侧 lib.rs 的 IMG_EXTS 跨语言仍需手工同步）。
 */
export { IMG_EXTS, isImageRel } from './image-exts.js'

/** 取扩展名：沿用 image-exts 的实现，本模块各处按这个名字用 */
export const extOf = extOfPath

/**
 * 是不是附件。范围就是图片白名单——**这不是偷懒，是上游决定的**：
 * scan_vault → scan_dir 只把 .md / .canvas / IMG_EXTS 三类文件放进树（lib.rs:361），
 * 树里根本不存在 pdf / mp3 这类条目，做一个「自定义附件类型」的设置只会是空头支票。
 * 要把范围扩到别的格式，得先放宽 Rust 的 scan_dir（那属另一项改动，见扫描面板的说明）。
 * exts 留作形参是为了那一天：调用方换一份清单即可，扫描口径不用动。
 */
export function isAttachmentRel(rel, exts = IMG_EXTS) {
  const e = extOf(rel)
  if (!e) return false // 无扩展名的文件（LICENSE、Makefile）一律不当附件：删了就真没了
  return exts.includes(e)
}

/**
 * 从库树（scan_vault 的 TreeNode 数组，或单测里合成的根节点）扁平化出附件清单。
 * scan_vault 返回的是库根下各子项的**数组**，单节点形状也要容忍（与 site-export 的 collectImages 同口径）。
 * @returns {{ list: Array<{rel,name,dir,ext}>, set: Set<string>, byBase: Map<string,string> }}
 */
export function collectAttachments(tree, exts) {
  const list = []
  const set = new Set()
  const byBase = new Map()
  ;(function walk(node) {
    if (!node) return
    if (Array.isArray(node)) {
      for (const n of node) walk(n)
      return
    }
    if (node.type === 'folder') {
      for (const c of node.children || []) walk(c)
    } else if (node.path && isAttachmentRel(node.path, exts)) {
      const rel = normRel(node.path)
      if (set.has(rel)) return
      const name = baseName(rel)
      set.add(rel)
      list.push({ rel, name, dir: dirname(rel), ext: extOf(rel) })
      const b = name.toLowerCase()
      if (!byBase.has(b)) byBase.set(b, rel)
    }
  })(tree)
  return { list, set, byBase }
}

/**
 * 从一批正文里盘出「被提到过的附件」。
 * 抓的是所有形如 `xxx.ext` 的 token（含 ./ 与 ../ 前缀、含 wikilink / 行内 HTML / frontmatter /
 * 画布 JSON 里的写法——它们都是同一段纯文本），同时记下整串与其文件名两种形态。
 * 编码形态（%20）额外记一份解码后的写法：库里一个名为「我的 截图.png」的旧附件，正文里可能写成
 * 「我的%20截图.png」（read_image_data_uri 解析失败时会 percent_decode 再按文件名回退查找，
 * 所以这种写法真的能显示）；只记编码形态会让真名对不上，把还在用的图报成可删——那是误删。
 */
export function collectMentions(texts) {
  const rels = new Set()
  const names = new Set()
  const add = (raw) => {
    const norm = normRel(raw)
    if (!norm) return
    rels.add(norm.toLowerCase())
    names.add(baseName(norm).toLowerCase())
  }
  for (const raw of texts || []) {
    if (!raw) continue
    const s = String(raw)
    // token = 一段不含空白与括号引号的「带点名字」，扩展名限 1–8 位字母数字
    const re = /[^\s()<>[\]{}"'`,|*]+\.([A-Za-z0-9]{1,8})/g
    let m
    while ((m = re.exec(s))) {
      const tok = m[0].replace(/^[^\w\u4e00-\u9fff.\-/\\]+/, '') // 剥掉前导的 # / : 等标点
      if (!tok || tok.includes('://')) continue // 站外 URL 不是库内附件
      add(tok)
      if (tok.includes('%')) {
        try {
          add(decodeURIComponent(tok))
        } catch { /* 不是合法百分号编码，原样那份已经记过 */ }
      }
    }
  }
  return { rels, names }
}

/**
 * 弱匹配兜底（评审 2026-12-09 第 1 条）：把全库正文与候选名**同时 squeeze**
 * （去掉空白与各种括号引号、小写），再做子串比对。
 *
 * 为什么必须放宽到子串：`屏幕截图 (1).png`（Windows 截图默认命名）、`image (2).jpg`（下载目录
 * 常见）这类名字里的括号与空白让 token 正则抓不到，评审实测五种写法（尖括号包裹 / 百分号编码 /
 * 正文提路径 / 正文只写名字）**全部漏判** —— 稳定的误报，而面板默认全勾，一次误点就删掉还在用的
 * 图。子串比对是唯一能覆盖「名字夹在中文散文中间」的做法（按 token 切会在中文字符处断掉）。
 * 方向仍然是保守的：只可能把候选判成「被引用」（少删），绝不反过来；跨篇误配同理（更保守）。
 *
 * 成本：正文 squeeze 一遍 + 每个候选一次 `includes`，且只在**强匹配没命中的那些候选**上跑；
 * 扫描本身已经要逐篇读盘，这点内存与耗时是同量级。
 */
function filterBySqueeze(candidates, texts) {
  if (!candidates.length) return candidates
  const parts = []
  for (const t of texts) {
    const s = String(t == null ? '' : t)
    parts.push(squeeze(s))
    if (s.includes('%')) {
      // 百分号编码的写法真的能显示（见 collectMentions 的注释），解出来再 squeeze 一份
      try {
        parts.push(squeeze(decodeURIComponent(s)))
      } catch {
        /* 不是合法百分号编码：原样那份上面已经收了 */
      }
    }
  }
  // 分隔符切断跨篇误配；它不在 squeeze 的字符集里，也不会出现在文件名里
  const hay = parts.join('\u0000')
  return candidates.filter((a) => {
    const sq = squeeze(baseName(a.rel))
    return sq ? !hay.includes(sq) : false
  })
}

/** squeeze：去掉空白与各种括号引号（含全角）并小写 —— 弱匹配的归一化口径（两侧必须同源） */
const SQUEEZE_RE = /[\s()（）[\]【】{}｛｝'"<>《》]/g
function squeeze(s) {
  return String(s == null ? '' : s).toLowerCase().replace(SQUEEZE_RE, '')
}

/**
 * 未引用附件 = 附件清单里「相对路径与文件名都没在正文出现过」且不在忽略名单里的那些。
 * 强匹配（collectMentions）之后再过一道弱匹配兜底（filterBySqueeze）。
 * @param {object} p
 * @param {any} p.tree        scan_vault 结果
 * @param {Array<{rel:string,text:string}>} p.docs 全库文档正文（md / markdown / canvas）
 * @param {string[]} p.exts   附件扩展名清单（默认 IMG_EXTS；上游 scan_dir 只放图片进树，见 isAttachmentRel）
 * @param {string[]} p.ignored 用户点过「忽略此文件」的库内相对路径
 * @returns {{ candidates: Array<object>, scanned: number, attachments: number }}
 */
export function findUnusedAttachments({ tree, docs, exts, ignored } = {}) {
  const { list } = collectAttachments(tree, exts)
  const texts = (docs || []).map((d) => (d && d.text) || '')
  const mentions = collectMentions(texts)
  // 忽略名单的前导 `/` 要剥掉：normalizeAttachments 会剥，但直接调本函数时
  // `ignored: ['/assets/x.png']` 不该因此失效（评审第 8 条）
  const skip = new Set((ignored || []).map((p) => normRel(p).replace(/^\/+/, '').toLowerCase()))
  const candidates = []
  for (const a of list) {
    const relLower = a.rel.toLowerCase()
    if (skip.has(relLower)) continue
    if (mentions.rels.has(relLower) || mentions.names.has(a.name.toLowerCase())) continue
    candidates.push(a)
  }
  const kept = filterBySqueeze(candidates, texts)
  return { candidates: kept, scanned: texts.length, attachments: list.length }
}

/**
 * 全库扫描编排（I/O 由调用方注入，便于 Node 纯逻辑单测——与 plain-export / site-export 同模式）。
 * 逐篇 readMd 是本仓库既有的整库口径（site-export、plain-export 都这么干）；大库会慢，
 * 面板上有进度，别在 UI 线程外的地方同步调它。
 * @param {object} p
 * @param {string} p.vaultRoot
 * @param {{scanTree:Function, readMd:Function}} p.io
 * @param {string[]} p.exts
 * @param {string[]} p.ignored
 * @param {(done:number,total:number)=>void} [p.onProgress]
 */
export async function scanUnusedAttachments({ vaultRoot, io, exts, ignored, onProgress } = {}) {
  const tree = await io.scanTree(vaultRoot)
  const flat = []
  ;(function walk(node) {
    if (!node) return
    if (Array.isArray(node)) { for (const n of node) walk(n); return }
    if (node.type === 'folder') { for (const c of node.children || []) walk(c) }
    else if (node.path) flat.push(normRel(node.path))
  })(tree)

  // 正文源：md / markdown + canvas（画布里也能引用附件，读回原文一起记账）
  const docs = flat.filter((rel) => /\.(md|markdown|canvas)$/i.test(rel))
  const texts = []
  for (let i = 0; i < docs.length; i++) {
    if (onProgress) onProgress(i, docs.length)
    try {
      texts.push({ rel: docs[i], text: await io.readMd(vaultRoot, docs[i]) })
    } catch (e) {
      // 读不回来的文档按「可能引用一切」处理更安全，但那样整库都不报候选了。
      // 取中间：跳过这一篇（它就可能是某附件的唯一引用者，故在返回值里报出 failed 供界面提示）
      texts.push({ rel: docs[i], text: '', failed: true })
    }
  }
  if (onProgress) onProgress(docs.length, docs.length)

  const res = findUnusedAttachments({ tree, docs: texts, exts, ignored })
  return { ...res, failed: texts.filter((t) => t.failed).map((t) => t.rel) }
}

/**
 * 写进 md 的附件链接：相对当前文档，裸路径（见文件头第 1 条口径）。
 * @param {string} mdRel 当前文档的库内相对路径
 * @param {string} attachRel 附件的库内相对路径
 */
export function attachmentLink(mdRel, attachRel) {
  return relPathFrom(dirname(mdRel), attachRel)
}

/**
 * 规范化设置里的「附件文件夹」：必须是库内相对目录。
 * 开头的 `/` 按「库根相对」接受（Obsidian 的写法就是 /attachments，用户会照着填）；
 * 盘符、`..`、文件名禁用字符一律拒绝——Rust 的 import_vault_file 只认库内目标，
 * 让它去建 `C:\...` 或 `../x` 只会拿一个难懂的后端报错回来。
 * 段内空白换成 `-`（评审 2026-12-09 第 2 条）：写进 md 的是裸路径，而 markdown-it 的
 * 裸 destination 不允许空格——`![](../我的 附件/x.png)` 存盘后会变成一行字面文本
 * （当下看不出问题，因为内存里的 PM 节点 src 带空格时 WebView 照样把图加载出来）。
 * 与附件命名的口径一致（文件名做空格→`-`，目录同样做）。设置页会把规范化后的值回填。
 * @returns {{ok:true, dir:string} | {ok:false, reason:'absolute'|'escape'|'invalid'}}
 *   dir 为空串表示「文档同级 assets/」（既有行为）。
 */
export function normalizeAttachDir(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/\\/g, '/')
  if (!s) return { ok: true, dir: '' }
  if (/^[A-Za-z]:/.test(s)) return { ok: false, reason: 'absolute' }
  const segs = s.split('/').filter((x) => x !== '' && x !== '.')
  if (!segs.length) return { ok: true, dir: '' }
  const out = []
  for (const seg of segs) {
    if (seg === '..') return { ok: false, reason: 'escape' }
    if (/[\\:*?"<>|\u0000-\u001f]/.test(seg)) return { ok: false, reason: 'invalid' }
    const clean = seg.replace(/\s+/g, '-').replace(/^-+|-+$/g, '')
    if (!clean) return { ok: false, reason: 'invalid' } // 整段都是空白，落不成目录名
    out.push(clean)
  }
  return { ok: true, dir: out.join('/') }
}

/**
 * 32 位无符号乘法的低 32 位 / 高 32 位（a、b 都是 32 位无符号）。
 * 32×32 直接乘会到 2^64，超出 Number 的精确整数范围（2^53），所以拆成 16 位分块算。
 */
function mulLo32(a, b) {
  const a0 = a & 0xffff
  const a1 = a >>> 16
  const b0 = b & 0xffff
  const b1 = b >>> 16
  const t = a0 * b0
  const mid = (t >>> 16) + a1 * b0 + a0 * b1
  return (((mid & 0xffff) << 16) | (t & 0xffff)) >>> 0
}
function mulHi32(a, b) {
  const a0 = a & 0xffff
  const a1 = a >>> 16
  const b0 = b & 0xffff
  const b1 = b >>> 16
  const t = a0 * b0
  const mid = (t >>> 16) + a1 * b0 + a0 * b1
  return (a1 * b1 + (mid >>> 16)) >>> 0
}

// FNV-1a 64 位的两个常量：offset basis 与 prime（与 Rust lib.rs 的 fnv1a 逐位相同）
const FNV_OFFSET_HI = 0xcbf29ce4
const FNV_OFFSET_LO = 0x84222325
const FNV_PRIME_HI = 0x00000100 // 0x100000001b3 的高 32 位
const FNV_PRIME_LO = 0x000001b3

/**
 * FNV-1a 64 位哈希，返回小写十六进制串（**与 Rust `fnv1a()` + `format!("{:x}")` 完全同口径**，
 * 包括「不补前导零」这一点）。
 *
 * 为什么要两个 32 位半区、而不是直接用 BigInt：逐字节 BigInt 运算在 MB 级图片上要几秒，
 * 而粘贴一张图是要立刻回显的。拆成两个 Number 半区后是每字节常数次整数运算，
 * 5MB 图约几十毫秒。正确性由 tests/attachments.test.mjs 的标准测试向量钉住
 * （FNV-1a-64("hello") = a430d84680aabd0b，另有空串 / abc / 全 A / 0..15 四组）。
 * @param {Uint8Array|number[]} bytes
 * @returns {string} 小写 hex（无前导零）
 */
export function fnv1a64(bytes) {
  let hi = FNV_OFFSET_HI
  let lo = FNV_OFFSET_LO
  for (let i = 0; i < bytes.length; i++) {
    lo = (lo ^ (bytes[i] & 0xff)) >>> 0
    const carry = mulHi32(lo, FNV_PRIME_LO)
    const nextLo = mulLo32(lo, FNV_PRIME_LO)
    const nextHi = (carry + mulLo32(hi, FNV_PRIME_LO) + mulLo32(lo, FNV_PRIME_HI)) >>> 0
    hi = nextHi
    lo = nextLo
  }
  return (hi >>> 0).toString(16) + (lo >>> 0).toString(16).padStart(8, '0')
}

/** base64（不带 data: 前缀）→ Uint8Array。图片字节要过哈希，得先解回二进制。 */
export function base64ToBytes(b64) {
  const clean = String(b64 == null ? '' : b64).replace(/\s+/g, '')
  const bin = atob(clean)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/**
 * 落盘用的附件名：`pasted-<内容指纹>.<ext>`。
 *
 * 与 Rust 的 `save_image_bytes`（写文档同级 assets/ 那条路）**同名同形**——维护者要求两条路
 * 统一（PR #23 评审：「统一 pasted-<内容指纹>」）。这么做还顺带保住去重：同一张图反复粘贴，
 * 名字与内容都一样，`import_vault_file` 那侧直接「不重写、原样返回」。
 *
 * @param {Uint8Array|number[]} bytes 图片字节
 * @param {string} ext 扩展名（可带点、可大写）
 */
export function pastedImageName(bytes, ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '')
  const hash = fnv1a64(bytes)
  return e ? `pasted-${hash}.${e}` : `pasted-${hash}`
}

// ==================== settings.json 的 attachments 段 ====================
//
// 段形状（顶层分段是既有约定，见 settings-store.js / clip-settings.js 的 clip 段）：
//   attachments: { folder, showDeleteLog, ignored }
// 归一化照 clip 段的口径：坏类型逐键回落默认，绝不因为一条坏数据让整段消失。

/** 忽略名单长度上限：这是个「用户手动点出来的」名单，超过它只可能是数据坏了 */
const MAX_IGNORED = 2000

export const DEFAULT_ATTACHMENTS = {
  // 存档目录（库内相对）。空串 = 各文档同级 assets/，即这个功能加入之前的既有行为
  folder: '',
  // 删除后弹日志（只有显式 false 算关，与 appearance 的 autoWrap 同口径）
  showDeleteLog: true,
  // 用户点过「忽略此文件」的库内相对路径（原样保留大小写，比对时统一小写）
  ignored: [],
}

/** 把任意来源的原始设置并成合法 attachments 段 */
export function normalizeAttachments(raw) {
  const s = { ...DEFAULT_ATTACHMENTS, ignored: [] }
  if (!raw || typeof raw !== 'object') return s
  const dir = normalizeAttachDir(raw.folder)
  // 非法目录回落空串（= 既有行为），而不是把用户填错的串留着——填错时面板会当场拦下
  s.folder = dir.ok ? dir.dir : ''
  s.showDeleteLog = raw.showDeleteLog !== false
  if (Array.isArray(raw.ignored)) {
    for (const p of raw.ignored) {
      const rel = normRel(String(p == null ? '' : p)).replace(/^\/+/, '')
      if (!rel || rel.split('/').includes('..')) continue
      if (s.ignored.includes(rel) || s.ignored.length >= MAX_IGNORED) continue
      s.ignored.push(rel)
    }
  }
  return s
}

/** 忽略名单加一项 / 去一项，返回新数组（不改原数组，便于 settings-store 的 JSON 比对） */
export function toggleIgnored(list, rel, on = true) {
  const cur = normalizeAttachments({ ignored: list }).ignored
  const target = normRel(String(rel == null ? '' : rel)).replace(/^\/+/, '')
  const has = cur.some((p) => p.toLowerCase() === target.toLowerCase())
  if (on && !has) return [...cur, target]
  if (!on && has) return cur.filter((p) => p.toLowerCase() !== target.toLowerCase())
  return cur
}
