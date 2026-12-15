// list-numbering.js —— 有序列表分级自动编号（显示层 CSS，源文件不碰）
//
// 需求来由（2026-12-15）：CommonMark 的有序列表 marker 只认「数字 + . 或 )」，想在嵌套里做到
// LaTeX enumerate 那种「一层 1. 二层 a. 三层 i.」的分级编号，**源文件里写不出来**（`a.` 不是
// 合法有序列表标记，会被当成普通段落文字）。所以这里按 heading-numbering.js 的同一路子做：
// 编号只在渲染时出现，md 源文件保持原样（标准 GFM，别的编辑器照常打开），复制正文不带编号，
// 也不影响任何解析或锚点。
//
// 「删掉中间一项、后面几十项自动重排」不需要额外代码：编号由 <ol> + CSS 现算，不写死成文本，
// 所以浏览器、打印、四个导出件都按当前可见项重排 —— 这也正是不把编号写回源文件的理由。
//
// 分级方案与 LaTeX enumerate 默认一致：1 → a → i → A → I，比第五层更深时沿用最后一档
// （upper-roman：i / ii / … / viii / xii 一路排下去），不会出现没有 marker 的层级。只作用于
// 有序列表；任务列表 li.nl-task 自带 list-style: none，不受影响。开关见 feature-flags.js 的
// features.listNumbering。

/** 各深度的 marker 方案（下标 0 = 第一层）。超出长度的层级沿用最后一项 */
export const LEVEL_STYLES = ['decimal', 'lower-alpha', 'lower-roman', 'upper-alpha', 'upper-roman']

/**
 * 生成分级编号 CSS。编辑器与单篇 HTML / 整站 / 打印 / 幻灯片四个输出点共用这一份口径，
 * 免得两边各写一套慢慢漂移（同 heading-numbering.js 的做法）。
 * @param {string} scope 内容容器的 CSS 前缀（如 'article'、'.nl-pbody'；空串 = 全局）
 * @returns {string} 每层一条规则，形如 `ol ol { list-style-type: lower-alpha; }`
 */
export function listNumberingCss(scope) {
  const s = scope && scope.trim() ? scope.trim() + ' ' : ''
  const out = []
  for (let depth = 1; depth <= LEVEL_STYLES.length; depth++) {
    const sel = s + Array(depth).fill('ol').join(' ')
    out.push(`${sel} { list-style-type: ${LEVEL_STYLES[depth - 1]}; }`)
  }
  // 比 LEVEL_STYLES 更深：沿用最后一档
  const deepest = s + Array(LEVEL_STYLES.length + 1).fill('ol').join(' ')
  out.push(`${deepest} { list-style-type: ${LEVEL_STYLES[LEVEL_STYLES.length - 1]}; }`)
  return out.join('\n')
}

/** 第 depth 层（1 起）该用哪种 marker 方案；纯查询，供测试与将来的编号面板用 */
export function markerStyleAt(depth) {
  const n = Math.floor(Number(depth))
  const i = Number.isFinite(n) ? Math.max(1, n) - 1 : 0 // NaN / Infinity / 非法值 → 第一档
  return LEVEL_STYLES[Math.min(i, LEVEL_STYLES.length - 1)]
}
