/**
 * AI 输出的 Markdown 整形（纯函数，无副作用、无依赖）。
 *
 * 模型的习惯写法是 LaTeX 的 `\(…\)`（行内）与 `\[…\]`（行间），而本仓库的 tokenizer
 * 只认 `editor-schema.js` 里那两套：行内 `$…$`（:838，要求开头 `$` 后不是空白、
 * 结尾 `$` 前不是空白、不跨行），块级「独占一行的 `$$` + 内容 + 独占一行的 `$$`」（:869）。
 * 于是 `\(E=mc^2\)` 插入后原样落成字面文本，用户在正文里看到的是一串反斜杠，
 * 得自己逐处改成 `$`。这里在 `mdParser.parse` 之前统一换成仓库认的写法。
 *
 * 刻意不做的三件事：
 *  • 不动围栏代码块（``` / ~~~）与行内代码（`…` / ``…``）里的内容——那些 `\(` 是字面量；
 *  • 不动 `\\[2pt]` 这类「成对反斜杠 + 方括号」（LaTeX 矩阵换行），按反斜杠奇偶判；
 *  • 不动已经写对的 `$…$` / `$$…$$`，也不做任何语义改写（不改 latex 内容、不重排空行）。
 */

/** 行首（最多三格缩进）的围栏标记，返回 ``` / ```` / ~~~ 等原串，非围栏行返回 null */
function fenceOf(line) {
  const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
  return m ? m[1] : null
}

/** 从 from 起找闭合定界符 `\)` / `\]`，跳过其它转义对；找不到返回 -1 */
function findClose(line, from, closeChar) {
  for (let i = from; i < line.length; i++) {
    if (line[i] !== '\\') continue
    if (line[i + 1] === closeChar) return i
    i++ // 其它转义对（含 `\\`）整体跳过，不当闭合符
  }
  return -1
}

/** 在一行里找 `\]` 的下标（跳过 `\\` 这类成对反斜杠）；找不到返回 -1 */
function indexCloseBracket(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '\\') continue
    if (line[i + 1] === ']') return i
    i++
  }
  return -1
}

/**
 * 单行内的替换：`\(…\)` / 残余的 `\[…\]` → `$…$`。
 * 行内代码（反引号围起来的片段）整段跳过；反斜杠按奇偶判，`\\[` 不当作定界符。
 */
function inlinePass(line) {
  let out = ''
  let i = 0
  let ticks = 0 // 当前行内代码的围栏长度，0 = 不在代码里
  while (i < line.length) {
    const ch = line[i]
    if (ch === '`') {
      let n = 1
      while (line[i + n] === '`') n++
      if (ticks === 0) ticks = n
      else if (n === ticks) ticks = 0
      out += line.slice(i, i + n)
      i += n
      continue
    }
    if (ticks === 0 && ch === '\\') {
      let n = 1
      while (line[i + n] === '\\') n++
      const next = line[i + n]
      if (n % 2 === 1 && (next === '(' || next === '[')) {
        const close = next === '(' ? ')' : ']'
        const stop = findClose(line, i + 2, close)
        if (stop > -1) {
          // 内部首尾空白必须去掉：`$ x $` 过不了 `$` 后不能是空白的判定
          const latex = line.slice(i + 2, stop).trim()
          // 内容里带 `$` 会与行内公式的扫描撞车，这类保持原样交给用户判断
          if (latex && !latex.includes('$')) {
            out += '\\'.repeat(n - 1) + '$' + latex + '$'
            i = stop + 2
            continue
          }
        }
      }
      out += line.slice(i, i + n)
      i += n
      continue
    }
    out += ch
    i++
  }
  return out
}

/**
 * 把 AI 输出里的 `\(…\)` / `\[…\]` 换成仓库解析器认识的 `$…$` / `$$` 块。
 * 入参出参都是 Markdown 源文本；没有这两种定界符时原样返回（零成本早退）。
 */
export function normalizeAiMath(md) {
  const src = String(md == null ? '' : md)
  if (!src.includes('\\(') && !src.includes('\\[')) return src

  const lines = src.split('\n')
  const out = []
  let fence = null // 当前所在围栏的标记

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const f = fenceOf(line)
    if (fence) {
      out.push(line)
      // 同一种字符、长度不短于开场围栏的行才算收尾
      if (f && f[0] === fence[0] && f.length >= fence.length) fence = null
      continue
    }
    if (f) {
      fence = f
      out.push(line)
      continue
    }

    // ① 行首的 `\[`：整行/多行行间公式 → 独占一行的 `$$` 块
    const head = /^\s*\\\[(.*)$/.exec(line)
    if (head) {
      const rest = head[1]
      const k = indexCloseBracket(rest)
      if (k > -1 && rest.slice(k + 2).trim() === '') {
        // 单行闭合：`\[ a+b \]`
        const latex = rest.slice(0, k).trim()
        if (latex) out.push('$$', latex, '$$')
        else out.push('') // 空公式丢掉，但留一行空行，别把前后两段并成一段
        continue
      }
      // 跨行闭合：往后找到 `\]` 收尾的那一行
      const acc = [rest]
      let closed = -1
      for (let j = i + 1; j < lines.length; j++) {
        if (fenceOf(lines[j])) break
        const kk = indexCloseBracket(lines[j])
        if (kk > -1 && lines[j].slice(kk + 2).trim() === '') {
          acc.push(lines[j].slice(0, kk))
          closed = j
          break
        }
        acc.push(lines[j])
      }
      if (closed > -1) {
        const latex = acc.join('\n').trim()
        if (latex) out.push('$$', latex, '$$')
        else out.push('') // 同上：空块留空行
        i = closed
        continue
      }
      // 没找到收尾：不猜，退回行内那一趟（能闭合就转行内，闭不上就原样留着）
    }

    // ② 行内：`\(…\)`，以及上面没构成块的单行 `\[…\]`
    out.push(inlinePass(line))
  }
  return out.join('\n')
}
