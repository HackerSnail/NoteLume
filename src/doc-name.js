// doc-name.js —— 从正文推导「建议文件名」（纯逻辑，无 DOM、无 Tauri）
//
// 用途：给「另存为」对话框预填一个默认名，省得新建文档落到磁盘时永远叫
// 未命名-20261202-140130.md。调用点只有一处：main.js 的 saveScratchAs。
//
// 口径（与用户反馈一致）：
//   · 只认 ATX 一级标题 `# 标题`；取不到就返回空串，调用方保持默认名让用户手输。
//   · 不认识 setext（`标题` + 下一行 `===`）—— 仓库自身序列化只产 ATX，手写这种极少，
//     宁可返回空串走默认名，也不猜错。
//   · 围栏代码块里的 `# 注释` 不算标题；frontmatter 不当正文（YAML 里的 # 是注释）。
//   · 标题里的行内标记（加粗 / 行内代码 / 链接 / 行内 HTML / 公式定界符）剥成纯文字，
//     Windows 文件名禁用字符 `< > : " / \ | ? *` 与控制字符直接删掉，首尾空格与点去掉。

import { splitFrontmatter } from './frontmatter.js'

// Windows / macOS / Linux 三家的交集里最保险的长度；再长还有路径总长限制，宁短勿长
const MAX_NAME_LEN = 80
// Windows 设备名（不区分大小写，带扩展名也不行）——叫 con.md 的目录在某些系统上打不开
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * 取正文里第一个一级标题的原始文字（未清洗）。
 * @param {string} md markdown 全文
 * @returns {string} 标题文字；没有则空串
 */
export function firstHeading(md) {
  if (!md) return ''
  const { body } = splitFrontmatter(md)
  let fence = '' // 当前所处围栏代码块的标记字符（` 或 ~），空串 = 不在围栏内
  for (const line of String(body).split(/\r?\n/)) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (f) {
      const ch = f[1][0]
      if (!fence) fence = ch
      else if (fence === ch) fence = ''
      continue // 围栏行本身永远不是标题；围栏内的内容由下面那句 continue 掉
    }
    if (fence) continue
    // ATX 一级标题：行首至多 3 个空格 + 一个 # + 至少一个空白 + 非空文字，允许收尾的闭合 #
    const h = /^ {0,3}#[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line)
    if (h) return h[1].trim()
  }
  return ''
}

/**
 * 把标题文字收拾成能落盘的文件名（不含扩展名）。
 * @param {string} raw 标题原文
 * @returns {string} 清洗后的名字；全被删空时返回空串
 */
export function sanitizeFileName(raw) {
  let s = String(raw == null ? '' : raw)
  s = s.replace(/[\r\n]+/g, ' ')
  // 行内标记剥成纯文字（顺序有讲究：图片先整个丢掉，否则 ![a](b) 会被当成链接留下 "!a"）
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  s = s.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2') // [[目标|别名]] → 别名
  s = s.replace(/\[\[([^\]]*)\]\]/g, '$1') // [[目标]] → 目标
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // [文字](url) → 文字
  s = s.replace(/`+([^`]*)`+/g, '$1') // 行内代码
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '') // 行内 HTML
  s = s.replace(/~~/g, '') // 删除线标记
  s = s.replace(/_{1,2}([^_]+)_{1,2}/g, '$1') // _斜体_ / __粗体__；单个下划线（\lim_{x}）保留
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!$~])/g, '$1') // 反斜杠转义还原
  s = s.replace(/\$/g, '') // 公式定界符
  // 文件名禁用字符 + 控制字符（`*` 也在其中，强调星号一并清掉）
  s = s.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '')
  s = s.replace(/\s+/g, ' ').trim()
  s = s.replace(/^[.\s]+|[.\s]+$/g, '') // 首尾的点和空格（Windows 会静默吃掉结尾点）
  if (s.length > MAX_NAME_LEN) s = s.slice(0, MAX_NAME_LEN).replace(/[.\s]+$/, '')
  if (RESERVED_NAME.test(s)) s = '_' + s
  return s
}

/**
 * 给「还没定名」的文档算一个建议文件名（带 .md）。
 * @param {string} md markdown 全文
 * @param {string} fallback 取不到标题时原样返回的默认名
 * @returns {string} 建议名；标题取不到时就是 fallback
 */
export function suggestFileName(md, fallback = '') {
  const base = sanitizeFileName(firstHeading(md))
  if (!base) return fallback
  return base + '.md'
}
