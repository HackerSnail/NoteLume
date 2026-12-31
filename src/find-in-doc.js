// find-in-doc.js —— 当前文档内查找 / 替换（Ctrl+F 查找，Ctrl+H 查找+替换）
//
// 设计：查找高亮是纯渲染层装饰；替换走 ProseMirror 事务（撤销/重做、markdown 序列化均无损），
// 不产生任何私有 markdown 语法（符合 GFM 约束）。
//  · findMatches：在 doc 的每个文本节点内做子串匹配，命中不跨块（与 Typora/Obsidian 一致）。
//  · buildReplaceTr：把命中替换成给定文本，保留该处内联标记；多个命中合并为一个事务（一步可撤销）。
//  · findPlugin：把命中区间叠成 inline Decoration（全部命中一种色、当前命中另一种色）。
//  · createFindBar：悬浮查找栏 UI（查找 + 替换，命令式驱动插件）。

import { Plugin, PluginKey, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { Fragment } from 'prosemirror-model'
import { closeHistory } from 'prosemirror-history'
import { setIcon } from './icons.js'
import { t } from './i18n.js'
import { confirmDialog } from './tauri-bridge.js'
import { unfoldCovering } from './fold-plugin.js'


export const findKey = new PluginKey('nl-find')

// Case conversion can change the number of UTF-16 units (e.g. İ). Measure
// matches on the original string to avoid replacing adjacent characters.
function literalSearch(query, caseSensitive) {
  const pattern = new RegExp(query.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'), caseSensitive ? 'gu' : 'giu')
  const matches = []
  function scan(text, pos = 0) {
    let hit
    while ((hit = pattern.exec(text))) {
      matches.push({ from: pos + hit.index, to: pos + pattern.lastIndex })
    }
  }
  return { scan, matches }
}

/**
 * 纯逻辑：按文档序收集 query 在 doc 中的所有命中区间（PM 文档坐标）。
 * @param {import('prosemirror-model').Node} doc
 * @param {string} query 查找词（空串 → 无命中）
 * @param {boolean} caseSensitive 默认不敏感
 * @returns {Array<{from:number,to:number}>}
 */
export function findMatches(doc, query, caseSensitive = false) {
  if (!query) return []
  const { scan, matches } = literalSearch(query, caseSensitive)
  doc.descendants((node, pos) => {
    // 只在文本节点内匹配：块（段落/标题/列表项/代码行）之间不跨越
    if (node.isText) scan(node.text, pos)
  })
  return matches
}

/**
 * 纯逻辑：在纯文本上收集命中区间（源码模式用；WYSIWYG 用上面的 findMatches）。
 * 源码态看到的就是带 ** / # / ``` 的原文，命中范围按原文算才和眼睛对得上——
 * 拿 PM doc 去查会漏掉这些标记，命中位置也换不回 CM 偏移。
 * @param {string} text
 * @param {string} query 查找词（空串 → 无命中）
 * @param {boolean} caseSensitive 默认不敏感
 * @returns {Array<{from:number,to:number}>} 文本偏移（CodeMirror 坐标）
 */
export function findMatchesInText(text, query, caseSensitive = false) {
  if (!query || !text) return []
  const { scan, matches } = literalSearch(query, caseSensitive)
  scan(text)
  return matches
}

// Each ordinary PM step retains the preceding document. Thousands of
// replacements would keep thousands of versions of the same long note.
// findMatches never spans text nodes. Rebuild each changed node once.
function replaceMany(state, targets, replacement) {
  const sorted = targets.slice().sort((a, b) => a.from - b.from)
  let i = 0
  function rewrite(parent, base) {
    const children = []
    parent.forEach((node, offset) => {
      const pos = base + offset
      const end = pos + node.nodeSize
      if (i === sorted.length || sorted[i].from >= end) children.push(node)
      else if (!node.isText) children.push(node.copy(rewrite(node, pos + 1)))
      else {
        const parts = []
        let cursor = pos
        while (i < sorted.length && sorted[i].from < end) {
          const { from, to } = sorted[i++]
          if (from < cursor || to > end || to <= from) throw new RangeError('Invalid text match')
          parts.push(node.text.slice(cursor - pos, from - pos), replacement)
          cursor = to
        }
        parts.push(node.text.slice(cursor - pos))
        const text = parts.join('')
        if (text) children.push(state.schema.text(text, node.marks))
      }
    })
    return Fragment.fromArray(children)
  }
  const content = rewrite(state.doc, 0)
  if (i !== sorted.length) throw new RangeError('Match outside document')
  const tr = closeHistory(state.tr).replaceWith(0, state.doc.content.size, content)
  // The full replace would otherwise send the cursor to the very end.
  const map = pos => {
    let delta = 0
    for (const m of sorted) {
      if (pos <= m.from) break
      if (pos < m.to) return m.from + delta + replacement.length
      delta += replacement.length - (m.to - m.from)
    }
    return pos + delta
  }
  const sel = state.selection
  if (sel instanceof TextSelection) tr.setSelection(TextSelection.create(tr.doc, map(sel.anchor), map(sel.head)))
  return tr
}

/**
 * 纯逻辑：在 state 上构造一个「把给定命中替换成 replacement」的事务（可离线测）。
 * - 多个命中合并到同一个事务 = 一步撤销即可全撤回；从后往前替换避免位置串动。
 * - replacement 为空串时等价于删除该命中。
 * - 命中落在加粗/斜体/行内代码等标记内时，替换文本沿用该处 marks（不把粗体里的词替成正文字）。
 * @param {import('prosemirror-state').EditorState} state
 * @param {Array<{from:number,to:number}>} targets 命中区间（原文档坐标）
 * @param {string} replacement 替换文本
 * @returns {import('prosemirror-state').Transaction|null} 无可替换返回 null
 */
export function buildReplaceTr(state, targets, replacement) {
  if (!targets || !targets.length) return null
  if (targets.length >= 512) return replaceMany(state, targets, replacement)
  const tr = closeHistory(state.tr)
  // 降序处理：先替换靠后的，靠前命中的原始坐标不受后方改动影响（前面文本长度未变）
  const sorted = targets.slice().sort((a, b) => b.from - a.from)
  for (const m of sorted) {
    if (replacement === '') {
      tr.delete(m.from, m.to)
    } else {
      const marks = marksOfTextAt(state.doc, m.from)
      tr.replaceWith(m.from, m.to, state.schema.text(replacement, marks))
    }
  }
  return tr
}

// 取命中起点所在文本节点的 marks：起点恰好是节点开头时 nodeAfter 即该文本节点；
// 落在节点中间（nodeAfter 为空）则回退到起点右侧一格取内部 marks。
// （resolve(pos).marks() 在节点起始边界会返回空集，不能用它）
function marksOfTextAt(doc, pos) {
  const $pos = doc.resolve(pos)
  const after = $pos.nodeAfter
  if (after && after.isText) return after.marks
  return doc.resolve(Math.min(pos + 1, doc.content.size)).marks()
}

/**
 * @param {() => object|null} [hooksRef] 虚拟模式钩子（编辑器装配层注入，普通模式不传）：
 *   getDoc()        查找范围 doc（master doc，命中即 master 坐标）
 *   toWin(pos)      master pos → 窗口 pos，窗外返回 null（装饰只铺窗口内命中）
 *   平移语义：matches 存 master 坐标，窗口 tr 的 mapping 是窗口坐标不能直接用——
 *   虚拟模式下 docChanged 时不平移（保持 stale），step/输入时由控制器重算。
 */
export function findPlugin(hooksRef) {
  const hooks = hooksRef || null
  return new Plugin({
    key: findKey,
    state: {
      init(_, state) {
        // Recutting a virtual document creates a fresh EditorState but all
        // matches still refer to the same master. Each note has its own schema.
        const previous = hooks?.()?.previousWindow
        if (previous?.schema === state.schema && findKey.getState(previous)) return findKey.getState(previous)
        return { query: '', matches: [], activeIndex: -1, caseSensitive: false }
      },
      apply(tr, old) {
        const meta = tr.getMeta(findKey)
        if (meta) return { ...old, ...meta } // 控制器算好命中后整体覆盖
        if (!tr.docChanged) return old
        const h = hooks && hooks()
        // 源码态：PM 的 doc 是进入源码模式那一刻的快照，这里的偏移属于 CM 文本，
        // 拿 mapping 去平移毫无意义（PM 也没变），原样留着等控制器重算。
        // 虚拟模式：master 坐标命中不随窗口平移（stale 容忍）。
        if (h) return old
        // 文档被编辑：用 mapping 平移既有命中，删除导致的空命中丢弃（下次输入会重算）
        const mapped = []
        for (const m of old.matches) {
          const f = tr.mapping.mapResult(m.from)
          const t = tr.mapping.mapResult(m.to)
          if (f.deleted || t.deleted) continue
          if (t.pos > f.pos) mapped.push({ from: f.pos, to: t.pos })
        }
        const activeIndex = mapped.length ? Math.min(Math.max(old.activeIndex, 0), mapped.length - 1) : -1
        return { ...old, matches: mapped, activeIndex }
      },
    },
    props: {
      decorations(state) {
        const st = findKey.getState(state)
        if (!st || !st.matches.length) return null
        const h = hooks && hooks()
        // 源码态：PM 是 display:none，且这里的 from/to 是 CM 文本偏移，铺给 PM 会越界。
        // 高亮由 CodeMirror 自己那份 Decoration 承担（见 source-editor.js 的 buildFindSupport）
        if (h && h.isSource) return null
        const decos = []
        let start = 0
        if (h?.range) {
          let end = st.matches.length
          while (start < end) {
            const mid = (start + end) >>> 1
            if (st.matches[mid].from < h.range.start) start = mid + 1
            else end = mid
          }
        }
        for (let i = start; i < st.matches.length; i++) {
          const m = st.matches[i]
          if (h?.range && m.from >= h.range.end) break
          // 虚拟模式：master 坐标 → 窗口坐标，窗外命中不铺装饰（滚动到时由 reveal 移窗）
          let from = m.from
          let to = m.to
          if (h) {
            const f = h.toWin(from)
            const t = h.toWin(to)
            if (f == null || t == null || t <= f) continue
            from = f
            to = t
          }
          decos.push(
            Decoration.inline(from, to, {
              class: 'nl-find-match' + (i === st.activeIndex ? ' nl-find-match-active' : ''),
            })
          )
        }
        if (!decos.length) return null
        return DecorationSet.create(state.doc, decos)
      },
    },
  })
}

/**
 * 从 from 往上找第一个「真的能滚」的祖先：overflow-y 是 auto/scroll/overlay，且内容高于可视区。
 * 找不到就用 fallback。
 *
 * 为什么要找而不是直接用传进来的 paneEl：滚动容器在不同布局 / 窗格形态下未必是同一个元素。
 * 2026-12-15 有一条反馈是「命中数会变、但视图不滚」——写 scrollTop 写到了不滚的元素上就是这个症状。
 * 纯查询：getStyle 可注入，测试不用起浏览器（jsdom 没有布局，读不出 scrollHeight）。
 * @param {HTMLElement|null} from 起点（通常是编辑器根 view.dom）
 * @param {HTMLElement} fallback 兜底容器（调用方传的 paneEl）
 * @param {(el:HTMLElement)=>any} [getStyle] 取计算样式，默认用元素自己的 window
 */
export function nearestScroller(from, fallback, getStyle) {
  const styleOf =
    getStyle ||
    ((el) => {
      const win = el && el.ownerDocument && el.ownerDocument.defaultView
      return win && win.getComputedStyle ? win.getComputedStyle(el) : null
    })
  let el = from
  while (el && el.nodeType === 1) {
    const cs = styleOf(el)
    const oy = cs && cs.overflowY
    if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1) {
      return el
    }
    el = el.parentElement
  }
  return fallback
}

/**
 * 创建查找栏控制器。
 * @param {{view:import('prosemirror-view').EditorView, paneEl:HTMLElement,
 *          hooks?:() => object|null}} opts
 *   paneEl：查找栏挂载容器（.editor-pane，position:relative 且为滚动容器）
 *   hooks（虚拟模式，编辑器实例注入；普通模式省略，行为与原先逐字一致）：
 *     getDoc()        查找范围 doc（master doc；命中即 master 坐标）
 *     toWin(pos)      master pos → 窗口 pos；窗外 null
 *     jumpTo(pos)     移窗覆盖 master pos 并落光标（跨窗跳转）
 *     getMasterState() master 的 EditorState（替换事务的构造底座）
 *     applyMasterTr(tr) master 事务应用（内核回灌 + 窗口同步，替换进 master 历史）
 */
export function createFindBar({ view, paneEl, hooks, getVersion, serialize, allowReplacement, touchInput }) {
  let bar, input, replaceInput, countEl, caseBtn, replaceRow
  let caseSensitive = false
  let visible = false
  let lastMatches = []
  let lastVersion, refreshTimer, sizes, resizeFrame, textWidth

  function build() {
    bar = document.createElement('div')
    bar.className = 'nl-find-bar'
    // An already focused field can summon a floating keyboard without a
    // resize. Re-evaluate the insets even if its text has not changed.
    if (touchInput) bar.addEventListener('click', event => {
      if (!event.target.matches('.nl-find-input')) return
      bar.toggleAttribute('data-touch', !!touchInput())
      resizeFind([{target:bar}])
    })

    // —— 第一行：查找输入 + 计数 + 大小写 + 上下 + 关闭 ——
    const row1 = document.createElement('div')
    row1.className = 'nl-find-row'

    input = document.createElement('input')
    input.type = 'text'
    input.className = 'nl-find-input'
    input.placeholder = t('find.placeholder')
    input.setAttribute('aria-label', t('find.aria'))

    countEl = document.createElement('span')
    countEl.className = 'nl-find-count'
    countEl.textContent = '0/0'

    caseBtn = document.createElement('button')
    caseBtn.className = 'nl-find-btn nl-find-case'
    caseBtn.type = 'button'
    caseBtn.textContent = 'Aa'
    caseBtn.title = t('find.caseTip')
    caseBtn.setAttribute('aria-label', caseBtn.title)
    caseBtn.setAttribute('aria-pressed', 'false')
    caseBtn.addEventListener('click', () => {
      caseSensitive = !caseSensitive
      caseBtn.setAttribute('aria-pressed', String(caseSensitive))
      caseBtn.classList.toggle('on', caseSensitive)
      runFind(true)
      focusField(input)
    })

    const mk = (label, title, fn, cls) => {
      const b = document.createElement('button')
      b.className = 'nl-find-btn' + (cls ? ' ' + cls : '')
      b.type = 'button'
      b.textContent = label
      b.title = title
      b.setAttribute('aria-label', title)
      b.addEventListener('click', fn)
      return b
    }
    const mkIcon = (icon, title, fn) => {
      const b = mk('', title, fn)
      setIcon(b, icon, '')
      return b
    }
    const prev = mkIcon('arrow-up', t('find.prevTip'), () => { step(-1); focusField(input) })
    const next = mkIcon('arrow-down', t('find.nextTip'), () => { step(1); focusField(input) })
    const closeBtn = mkIcon('close', t('find.closeTip'), () => closeBar())
    closeBtn.classList.add('nl-find-close')

    row1.append(input, countEl, caseBtn, prev, next, closeBtn)

    // —— 第二行：替换输入 + 替换 / 全部替换 ——
    // 默认隐藏：Ctrl+F / 查找按钮只开查找行，替换行随 Ctrl+H / 替换按钮（open('replace')）出现
    const row2 = document.createElement('div')
    row2.className = 'nl-find-row nl-find-row-replace'
    row2.style.display = 'none'
    replaceRow = row2

    replaceInput = document.createElement('input')
    replaceInput.type = 'text'
    replaceInput.className = 'nl-find-input nl-find-replace-input'
    replaceInput.placeholder = t('find.replacePh')
    replaceInput.setAttribute('aria-label', t('find.replaceAria'))

    const replaceOneBtn = mk(t('find.replaceOne'), t('find.replaceOneTip'), () => { doReplaceOne(); focusField(replaceInput) }, 'nl-find-replace-btn')
    const replaceAllBtn = mk(t('find.replaceAll'), t('find.replaceAllTip'), () => { doReplaceAll() }, 'nl-find-replace-btn')

    row2.append(replaceInput, replaceOneBtn, replaceAllBtn)
    bar.append(row1, row2)
    // Keep the floating bar in a sticky zero-height layer. Tracking scrollTop
    // from a scroll listener leaves stale button coordinates for one frame
    // and can extend the scroll range when a virtual document shrinks.
    const anchor = document.createElement('div')
    anchor.className = 'nl-find-anchor'
    anchor.appendChild(bar)
    paneEl.appendChild(anchor)

    // 查找框：输入实时刷新；Enter 下一个、Shift+Enter 上一个、Esc 关闭
    input.addEventListener('input', () => runFind(true))
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Enter') {
        e.preventDefault()
        step(e.shiftKey ? -1 : 1)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeBar()
      }
    })
    // 替换框：Enter 替换当前项、Shift+Enter 上一个、Esc 关闭
    replaceInput.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Enter') {
        e.preventDefault()
        if (e.shiftKey) step(-1)
        else doReplaceOne()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeBar()
      }
    })
  }

  // At scrollTop 0 there is no room to move a hit down if the floating
  // bar covers the first lines. The phone's sticky bar is already in flow.
  function reserveTop() {
    if (!visible) return
    const body = paneEl.querySelector(':scope > .nl-pane-body')
    if (!body) return
    const floating = bar.ownerDocument.defaultView.getComputedStyle(bar).position === 'absolute'
    const start = activeHooks()?.kind === 'source' ? 24 : 48
    const strip = paneEl.querySelector(':scope > .nl-pane-strip')?.offsetHeight || 0
    bar.style.top = floating ? strip + 12 + 'px' : ''
    const inset = floating ? Math.max(0, strip + 12 + bar.offsetHeight + 8 - body.offsetTop - start) : 0
    paneEl.style.setProperty('--nl-find-inset', inset + 'px')
  }

  function focusField(field) {
    field.focus({ preventScroll: true })
  }

  function resizeFind(entries) {
    // Line numbers can change the text width one frame after the pane
    // resizes. Ignore height-only changes when scrolling a virtual window.
    if (textWidth === view.dom.clientWidth && entries.every(e => e.target === view.dom)) return
    textWidth = view.dom.clientWidth
    reserveTop()
    // After rotation the virtual view first restores the paragraph at the
    // top of the old layout. A hit near its bottom can now be off screen.
    // Let that pass settle before following the current hit. If the reader
    // has left the fields to edit the document, never change the selection.
    if (resizeFrame) cancelAnimationFrame(resizeFrame)
    if (!visible || !bar.contains(document.activeElement)) return
    const matches = lastMatches
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0
        if (!visible || view.isDestroyed || matches !== lastMatches ||
            !paneEl.clientHeight || !bar.contains(document.activeElement)) return
        const st = findState()
        if (current(st) && st.activeIndex >= 0) reveal(st.activeIndex)
      })
    })
  }

  function margins() {
    const height = paneEl.clientHeight
    const covered = bar.getBoundingClientRect().bottom - paneEl.getBoundingClientRect().top
    const top = Math.min(Math.max(72, covered + 8), Math.max(0, height - 40))
    const body = touchInput && paneEl.querySelector(':scope > .nl-pane-body')
    const inset = body ? parseFloat(getComputedStyle(body).paddingBottom) || 0 : 0
    const room = Math.max(0, height - top - 30)
    return { top, bottom: Math.max(Math.min(inset + 12, room), Math.min(72, Math.max(8, room / 3))) }
  }

  function setState(patch) {
    view.dispatch(view.state.tr.setMeta(findKey, patch))
  }

  function updateCount() {
    const st = findState()
    const total = st.matches.length
    const cur = total ? Math.min(total, Math.max(0, st.activeIndex) + 1) : 0
    countEl.textContent = total ? `${cur}/${total}` : '0/0'
  }

  // 计数与命中一律以插件 state 为准：文档被外部改动（撤销 / 手改）后 mapped 命中
  // 已平移，控制器若另存一份就会出现「还原后计数仍是 0/0」这类不同步
  function findState() {
    const st = findKey.getState(view.state)
    return st || { query: '', matches: [], activeIndex: -1, caseSensitive }
  }

  // 当前生效的钩子（每次调用现取：进 / 出源码模式后立刻换口径，不用重建查找栏）
  function activeHooks() {
    return hooks && hooks()
  }

  // 查找范围的 doc：虚拟模式 = master doc（全篇命中），普通模式 = 编辑器 doc。
  // 既有约定是「钩子非 null 且不是源码态 = 虚拟模式」（虚拟钩子历史上不带 kind 字段）。
  function scopeDoc() {
    const h = activeHooks()
    return h && h.kind !== 'source' ? h.getDoc() : view.state.doc
  }

  function version() {
    if (getVersion) return getVersion()
    const h = activeHooks()
    return h?.kind === 'source' ? h.getText() : scopeDoc()
  }

  function current(st) {
    return visible && !view.isDestroyed && st.matches === lastMatches && st.query === input.value &&
      st.caseSensitive === caseSensitive && lastVersion === version()
  }

  // Undo, typing and IME can change text while the search controls stay
  // open. Refresh counts and highlights without changing the user's caret.
  function refresh() {
    if (!visible) return
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      if (visible && !view.isDestroyed && !current(findState())) runFind(false, false)
    }, 150)
  }

  function runFind(resetIndex, navigate = true) {
    clearTimeout(refreshTimer)
    lastVersion = version()
    const query = input.value
    const h = activeHooks()
    // 源码态查 CodeMirror 的原文（含 ** / # / ``` 这些标记），WYSIWYG 查 PM doc
    lastMatches =
      h && h.kind === 'source'
        ? findMatchesInText(h.getText(), query, caseSensitive)
        : findMatches(scopeDoc(), query, caseSensitive)
    let idx
    if (!lastMatches.length) idx = -1
    else idx = resetIndex ? 0 : Math.min(Math.max(findState().activeIndex, 0), lastMatches.length - 1)
    setState({ query, matches: lastMatches, activeIndex: idx, caseSensitive })
    updateCount()
    // 源码态的高亮铺在 CodeMirror 里，每次重算都要同步一次（PM 那份此时不生效）
    if (h && h.kind === 'source') h.setMarks(lastMatches, idx)
    if (navigate && idx >= 0) reveal(idx)
  }

  function step(dir) {
    if (!current(findState())) runFind(false, false)
    const st = findState()
    const n = st.matches.length
    if (!n) return
    const idx = (((st.activeIndex + dir) % n) + n) % n // 回绕
    setState({ activeIndex: idx })
    updateCount()
    // 源码态没有 PM 装饰可重绘，当前命中换色全靠这一步把 activeIndex 推给 CodeMirror
    const h = activeHooks()
    if (h && h.kind === 'source') h.setMarks(st.matches, idx)
    reveal(idx)
  }

  // 滚动到第 idx 个命中并选中；不动 DOM 焦点（由调用方决定焦点落哪）
  // 滚动显式接管而不用 PM 的 tr.scrollIntoView()：后者只把光标头部滚进视野，
  // 焦点在查找栏 / 命中贴近文档首尾时行为不稳。这里按命中的视口矩形滚动滚动容器
  // （paneEl），命中已完整可见时不动——连续搜索不产生视图跳动；超出滚动边界时
  // scrollTop 由浏览器钳制，文档首尾自然落定。
  // 虚拟模式命中是 master 坐标：窗外先 jumpTo 移窗（内核落光标），再按窗口坐标选中滚动。
  // 命中可能落在被折叠的标题节里：先展开覆盖它的折叠，否则那块是 display:none，
  // coordsAtPos 只能给全零矩形，后面按零坐标去滚会反把窗口拉回文档开头（高亮也看不见）。

  function reveal(idx) {
    const m = findState().matches[idx]
    if (!m) return
    const h = activeHooks()
    // 源码态：位置是 CM 纯文本偏移。选中、滚动、高亮全在 CodeMirror 侧完成——
    // PM 此刻 display:none，往它身上 setSelection / coordsAtPos 都拿不到真实几何。
    if (h && h.kind === 'source') {
      h.reveal(m.from, m.to, margins())
      return
    }
    let from = m.from
    let to = m.to
    // 非源码态的钩子 = 虚拟模式（历史约定：虚拟钩子不带 kind）
    if (h) {
      if (h.toWin(m.from) == null) h.jumpTo(m.from)
      // The spacer shifts positions even when the hit was already visible.
      from = h.toWin(m.from)
      to = h.toWin(m.to)
      if (from == null || to == null) return
      // 新窗口里的目标也可能被折叠藏起来：两种路径都在落选区前展开
      if (h.unfoldAt) h.unfoldAt(from)
    } else {
      const open = unfoldCovering(view.state, from)
      if (open) view.dispatch(open)

    }
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)))
    scrollMatchIntoView({ from, to })
  }

  // 把命中矩形滚进滚动容器可视区（上下各留 72px 上下文），已在视野内则不滚
  function scrollMatchIntoView(m) {
    let top, bottom, left, right

    try {
      const a = view.coordsAtPos(Math.max(0, Math.min(m.from, view.state.doc.content.size)))
      const b = view.coordsAtPos(Math.max(0, Math.min(m.to, view.state.doc.content.size)))
      top = Math.min(a.top, b.top)
      bottom = Math.max(a.bottom, b.bottom)
      left = Math.min(a.left, b.left)
      right = Math.max(a.right, b.right)
    } catch {
      return // 坐标不可得（文档刚被外部改动的瞬间）：跳过本次滚动，高亮仍正确
    }
    // 全零矩形 = 目标仍不可见（被折叠 / 未渲染）：不滚。按零坐标滚会把 scrollTop
    // 往 0 拉，表现成「搜到了但窗口跳回开头、命中位置根本没露出来」。
    if (!left && !right && !top && !bottom) return

    // 滚动容器按实际能滚的祖先找（传进来的 paneEl 只作兜底）；找不到能滚的就退回 paneEl 的旧行为
    const scroller = nearestScroller(view.dom, paneEl) || paneEl
    const rect = scroller.getBoundingClientRect()
    const readHit = () => {
      const a = view.coordsAtPos(Math.max(0, Math.min(m.from, view.state.doc.content.size)))
      const b = view.coordsAtPos(Math.max(0, Math.min(m.to, view.state.doc.content.size)))
      return { top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) }
    }
    const margin = margins()
    if (bottom - top >= rect.height - margin.top - margin.bottom) {
      // 命中比可视区还高（超长块内命中）：对齐顶部
      scroller.scrollTop += top - margin.top - rect.top
    } else if (top < rect.top + margin.top) {
      scroller.scrollTop -= rect.top + margin.top - top
    } else if (bottom > rect.bottom - margin.bottom) {
      scroller.scrollTop += bottom - (rect.bottom - margin.bottom)
    }
    // 写完再验一次：仍不在可视区（写到了不滚的元素上 / 被样式挡住）就走浏览器原生兜底。
    // 兜底只在主路径没生效时执行，正常路径下一次都不触发，不会有额外开销或视图跳动。
    try {
      const after = readHit()
      if (after.top < rect.top + 8 || after.bottom > rect.bottom - 8) {
        const d = view.domAtPos(Math.max(0, Math.min(m.from, view.state.doc.content.size)))
        const el = d.node && d.node.nodeType === 1 ? d.node : d.node && d.node.parentElement
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'nearest' })
      }
    } catch {
      /* 兜底失败不影响高亮与计数，只是这次没滚到位 */
    }
  }

  // A size-limited vault checks the proposed transaction before it can
  // mark a note dirty, enter the undo history, or schedule a draft.
  function applyReplacement(targets, all) {
    const text = replaceInput.value
    if (allowReplacement && !allowReplacement(text, targets.length)) return
    const h = activeHooks()
    if (h?.kind === 'source') {
      if (h.replace(targets, text, allowReplacement) === false) return
    } else {
      const tr = buildReplaceTr(h ? h.getMasterState() : view.state, targets, text)
      if (!tr || (allowReplacement && !allowReplacement(serialize(tr.doc)))) return
      if (h) h.applyMasterTr(tr)
      else view.dispatch(tr)
    }
    runFind(all)
    if (all) {
      if (h?.kind === 'source') h.focus?.()
      else view.focus()
    }
  }

  function doReplaceOne() {
    const st = findState()
    if (!current(st)) return runFind(false)
    if (st.activeIndex < 0 || !st.matches[st.activeIndex]) return
    applyReplacement([st.matches[st.activeIndex]], false)
  }

  // 全部替换：一个事务改完全部命中（一步撤销即可全撤回）
  async function doReplaceAll() {
    const st = findState()
    if (!current(st)) return runFind(false)
    if (!st.matches.length) return
    // 替换框留空 = 删除全部命中，属破坏性操作，先确认（确认框不可用则视为放弃，不静默删文）
    if (replaceInput.value === '') {
      try {
        const ok = await confirmDialog(t('find.confirmDeleteAll', { n: st.matches.length }), t('find.replaceAll'))
        if (!ok || replaceInput.value !== '' || !current(st) || findState().matches !== st.matches) return
      } catch (_) {
        return
      }
    }
    applyReplacement(st.matches, true)
  }

  // focus：'find'（Ctrl+F / 查找按钮）或 'replace'（Ctrl+H / 替换按钮）；
  // 决定光标落点，也决定替换行显隐——查找态不带替换行
  function openBar(focus = 'find') {
    if (!bar) build()
    visible = true
    if (touchInput) bar.toggleAttribute('data-touch', !!touchInput())
    bar.classList.add('show')
    if (replaceRow) replaceRow.style.display = focus === 'replace' ? '' : 'none'
    reserveTop()
    if (typeof ResizeObserver !== 'undefined') {
      sizes ??= new ResizeObserver(resizeFind)
      sizes.observe(paneEl)
      sizes.observe(view.dom)
      sizes.observe(bar)
      const strip = paneEl.querySelector(':scope > .nl-pane-strip')
      if (strip) sizes.observe(strip)
    }
    // 若编辑器有非空文本选区，用它预填查找词并立刻定位（源码态取 CodeMirror 的选区）
    const h = activeHooks()
    let selText = ''
    if (h && h.kind === 'source') {
      selText = h.getSelectionText ? h.getSelectionText() : ''
    } else {
      const sel = view.state.selection
      selText = sel && !sel.empty ? view.state.doc.textBetween(sel.from, sel.to, '\n', '\n') : ''
    }
    if (selText && !/[\n\r]/.test(selText)) input.value = selText
    runFind(true)
    if (focus === 'replace') focusField(replaceInput)
    else {
      focusField(input)
      input.select()
    }
  }

  function closeBar(restoreFocus = true) {
    if (!visible) return
    clearTimeout(refreshTimer)
    visible = false
    bar.classList.remove('show')
    if (resizeFrame) cancelAnimationFrame(resizeFrame)
    resizeFrame = 0
    sizes?.disconnect()
    paneEl.style.removeProperty('--nl-find-inset')
    lastMatches = []
    lastVersion = undefined
    setState({ query: '', matches: [], activeIndex: -1 })
    const h = activeHooks()
    if (h && h.kind === 'source') {
      // 源码态：高亮铺在 CodeMirror 里，清掉；范围选区同样收成光标（否则关栏后接着打字
      // 会覆盖命中词，与 WYSIWYG 侧 QA GU-012 同一条），再把焦点还给编辑器
      if (h.setMarks) h.setMarks([], -1)
      if (h.collapse) h.collapse()
      if (restoreFocus && h.focus) h.focus()
      return
    }
    // reveal() 留下的是范围选区：不收掉的话 Esc 关栏后命中词仍是选中态，接着打字
    // 会把正文覆盖掉（QA GU-012）。收成光标再还焦点
    const sel = view.state.selection
    if (sel && !sel.empty) {
      const tr = view.state.tr.setSelection(TextSelection.near(sel.$from))
      view.dispatch(tr)
    }
    if (restoreFocus) view.focus()
  }

  function toggle(focus) {
    if (visible) closeBar()
    else openBar(focus)
  }

  return {
    open: openBar, // open('find' | 'replace')
    openReplace: () => openBar('replace'),
    close: closeBar,
    refresh,
    toggle,
    isOpen: () => visible,
  }
}
