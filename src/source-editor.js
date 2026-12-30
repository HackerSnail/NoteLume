// source-editor.js —— 正文 Markdown「源码模式」编辑器（CodeMirror 6，懒加载）
//
// · 所有 @codemirror/* 与 @lezer/* 一律在函数体内 `await import()` 动态加载：主 bundle 只含本薄封装，
//   CM 子块仅在首次进入源码模式时才拉取（对齐 mermaid 的懒加载先例）。
// · 颜色全部走 CSS 变量（--bg/--fg/--muted/--accent/--border/--hover/--bg-panel），随应用主题（light/
//   dark/vampire）自动切换——CM 生成的样式里写 var() 在运行时按容器解析，无需自建三套调色板。
//   setTheme() 仅按需重配 EditorView.theme 的 {dark} 语义（影响光标/选区等内部默认），保持廉价。

let CM = null // 缓存已加载的模块集合

// 选区边界规整：NaN/越界一律夹到 [0, doc.length]
function clampSel(v, len) {
  const n = Number.isFinite(v) ? Math.trunc(v) : 0
  return n < 0 ? 0 : n > len ? len : n
}

async function loadCM() {
  if (CM) return CM
  const [state, view, commands, language, langmd, lezermd, hl, langdata] = await Promise.all([
    import('@codemirror/state'),
    import('@codemirror/view'),
    import('@codemirror/commands'),
    import('@codemirror/language'),
    import('@codemirror/lang-markdown'),
    import('@lezer/markdown'),
    import('@lezer/highlight'),
    import('@codemirror/language-data'),
  ])
  CM = { state, view, commands, language, langmd, lezermd, hl, langdata }
  return CM
}

// 用 var() 书写的 chrome 主题（前景/背景/行号槽/当前行/选区/光标）
// extra：调用方可追加/覆盖 theme 选择器条目（如嵌在固定高度容器里时需声明 '&':{height:'100%'} 自滚）
function buildTheme(CM, isDark, extra) {
  return CM.view.EditorView.theme(
    {
      '&': { color: 'var(--fg)', backgroundColor: 'transparent', fontSize: '14px' },
      '.cm-scroller': {
        fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', Menlo, monospace",
        lineHeight: '1.7',
      },
      '.cm-content': { caretColor: 'var(--accent)', padding: '8px 0' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: 'var(--hover)',
      },
      '.cm-gutters': {
        backgroundColor: 'transparent',
        color: 'var(--muted)',
        border: 'none',
        borderRight: '1px solid var(--border)',
      },
      '.cm-activeLine': { backgroundColor: 'transparent' },
      '.cm-activeLineGutter': { backgroundColor: 'var(--hover)', color: 'var(--fg)' },
      ...extra,
    },
    { dark: isDark }
  )
}

// Markdown token 高亮（Typora 风彩色）：标题/粗体/斜体/删除线/链接/内码/围栏代码/引用/列表/元信息/分隔线
// 调色取 One Dark 系——在 light/dark/vampire 三主题下都可读（背景对比度足够），且保留
// 与 --fg 正文不同的色相以确保“一眼分得清”。若需主题化可拆到 CSS 变量。
function buildHighlight(CM) {
  const tags = CM.hl.tags
  const HEAD = '#61afef'
  return CM.language.HighlightStyle.define([
    // 标题：统一鲜亮蓝，1–3 级字号逐层缩（与 Typora 一致）
    // 关键：每个级别必须是“单条规则”（颜色+字重+字号合并）。CM6 HighlightStyle 对
    // 同一 tag 的多条规则不是合并样式、而是“后规则 class 整个覆盖前规则”——若把字号
    // 拆成单独一条，标题文字会只剩字号 class、丢掉颜色 class（表现为“标题没颜色”）。
    { tag: tags.heading1, color: HEAD, fontWeight: '700', fontSize: '1.45em' },
    { tag: tags.heading2, color: HEAD, fontWeight: '700', fontSize: '1.25em' },
    { tag: tags.heading3, color: HEAD, fontWeight: '700', fontSize: '1.12em' },
    { tag: [tags.heading4, tags.heading5, tags.heading6], color: HEAD, fontWeight: '700' },
    // 强调：粗体橙、斜体紫、删除线灰带中划线
    { tag: tags.strong, fontWeight: '700', color: '#d19a66' },
    { tag: tags.emphasis, fontStyle: 'italic', color: '#c678dd' },
    { tag: tags.strikethrough, textDecoration: 'line-through', color: '#7f848e' },
    // 链接与 URL 分开着色（Typora 风格），内码/围栏代码青蓝呼应
    { tag: tags.link, color: '#98c379', textDecoration: 'underline' },
    { tag: tags.url, color: '#56b6c2' },
    { tag: tags.monospace, color: '#56b6c2' },
    // 引用：斜体蓝灰
    { tag: tags.quote, color: '#98c379', fontStyle: 'italic' },
    // 列表符号：Typora 风鲜亮黄
    { tag: tags.list, color: '#e5c07b' },
    // 元信息：frontmatter / HTML 注释 / 脚注定义等
    { tag: tags.meta, color: '#7f848e', fontStyle: 'italic' },
    // 分隔线 ---
    { tag: tags.contentSeparator, color: '#5c6370' },
  ])
}

// 围栏代码块子语言 token 高亮：明/暗两套，随主题切换。
// 原先用 CM 默认 defaultHighlightStyle——固定浅色底调，暗底下注释/关键字发灰、对比度不足。
// 这里自定义，且刻意“少上色”：普通变量/方法调用名不染色、走默认前景（暗 #d8dee6 / 浅 #24292e），
// 只给关键字/类型/字面量/注释/运算符上色——代码里标识符最多，若一并染色会满屏同色发糊、
// 真正的主体反而不突出（这是“看不清”的主因）。tag 名已对照 @lezer/highlight 逐一核实。
function buildCodeHighlight(CM, isDark) {
  const { tags } = CM.hl
  const spec = isDark
    ? [
        { tag: [tags.comment, tags.docComment, tags.blockComment, tags.lineComment], color: '#8b94a1', fontStyle: 'italic' },
        { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.moduleKeyword, tags.definitionKeyword, tags.modifier, tags.self, tags.null, tags.atom], color: '#c678dd' },
        { tag: [tags.string, tags.docString, tags.character, tags.attributeValue, tags.regexp], color: '#98c379' },
        { tag: [tags.integer, tags.float, tags.bool, tags.unit, tags.constant(tags.variableName)], color: '#d19a66' },
        { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName, tags.labelName], color: '#56b6c2' },
        { tag: [tags.definition(tags.variableName), tags.definition(tags.propertyName), tags.function(tags.variableName), tags.standard(tags.name), tags.propertyName, tags.attributeName], color: '#ffcb6b', fontWeight: '600' },
        { tag: [tags.operator, tags.derefOperator, tags.arithmeticOperator, tags.logicOperator, tags.bitwiseOperator, tags.compareOperator, tags.updateOperator, tags.definitionOperator, tags.typeOperator, tags.controlOperator, tags.escape], color: '#56b6c2' },
        { tag: [tags.punctuation, tags.separator, tags.bracket, tags.angleBracket, tags.squareBracket, tags.paren, tags.brace], color: '#9aa4b2' },
        { tag: tags.invalid, color: '#e06c75' },
      ]
    : [
        { tag: [tags.comment, tags.docComment, tags.blockComment, tags.lineComment], color: '#9aa0a6', fontStyle: 'italic' },
        { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.moduleKeyword, tags.definitionKeyword, tags.modifier, tags.self, tags.null, tags.atom], color: '#a626a4' },
        { tag: [tags.string, tags.docString, tags.character, tags.attributeValue, tags.regexp], color: '#50a14f' },
        { tag: [tags.integer, tags.float, tags.bool, tags.unit, tags.constant(tags.variableName)], color: '#b76b01' },
        { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName, tags.labelName], color: '#c18401' },
        { tag: [tags.definition(tags.variableName), tags.definition(tags.propertyName), tags.function(tags.variableName), tags.standard(tags.name), tags.propertyName, tags.attributeName], color: '#4078f2' },
        { tag: [tags.operator, tags.derefOperator, tags.arithmeticOperator, tags.logicOperator, tags.bitwiseOperator, tags.compareOperator, tags.updateOperator, tags.definitionOperator, tags.typeOperator, tags.controlOperator, tags.escape], color: '#0184bc' },
        { tag: [tags.punctuation, tags.separator, tags.bracket, tags.angleBracket, tags.squareBracket, tags.paren, tags.brace], color: '#8b949e' },
        { tag: tags.invalid, color: '#e45649' },
      ]
  return CM.language.HighlightStyle.define(spec, { themeType: isDark ? 'dark' : 'light' })
}

// 查找命中装饰：源码态下的 Ctrl+F 由应用自己的查找栏驱动，高亮必须铺在 CodeMirror 里——
// ProseMirror 在源码态是 display:none，那边铺的 inline 装饰看不见，coordsAtPos 也只能给全零
// 矩形（这正是「按了没反应」的根因）。类名与 WYSIWYG 侧共用同一条 CSS（.nl-find-match /
// .nl-find-match-active），两种模式的配色天然一致。
function buildFindSupport(CM) {
  const setFind = CM.state.StateEffect.define()
  const normal = CM.view.Decoration.mark({ class: 'nl-find-match' })
  const active = CM.view.Decoration.mark({ class: 'nl-find-match nl-find-match-active' })
  // Keep the full result list for navigation, but only create decorations
  // for visible lines. A frequent word can have hundreds of thousands of hits.
  const field = CM.view.ViewPlugin.fromClass(class {
    matches = []
    activeIndex = -1
    decorations = CM.view.Decoration.none
    update(update) {
      let changed = update.viewportChanged || update.docChanged
      for (const tr of update.transactions) {
        if (tr.docChanged) this.matches = []
        for (const effect of tr.effects) {
          if (!effect.is(setFind)) continue
          this.matches = effect.value.matches
          this.activeIndex = effect.value.activeIndex
          changed = true
        }
      }
      if (!changed) return
      const ranges = []
      for (const {from, to} of update.view.visibleRanges) {
        let i = 0, end = this.matches.length
        while (i < end) {
          const mid = (i + end) >>> 1
          if (this.matches[mid].to <= from) i = mid + 1
          else end = mid
        }
        for (; i < this.matches.length && this.matches[i].from < to; i++) {
          const m = this.matches[i]
          const a = Math.max(from, m.from), b = Math.min(to, m.to)
          if (a < b) ranges.push((i === this.activeIndex ? active : normal).range(a, b))
        }
      }
      this.decorations = CM.view.Decoration.set(ranges)
    }
  }, { decorations: plugin => plugin.decorations })
  return { setFind, field }
}

/**
 * 创建源码编辑器（异步：首次调用会加载 CM 依赖）。
 * @param {object} cfg
 * @param {HTMLElement} cfg.mountEl  挂载容器（已存在、通常此刻刚从 hidden 显示）
 * @param {string} cfg.theme         'light' | 'dark' | 'vampire'
 * @param {(text:string)=>void} cfg.onChange  仅用户编辑触发（程序化 setDoc 不触发）
 * @param {object} [cfg.themeExtra]  追加/覆盖 CM theme 条目（填充高度/自滚等容器级样式）
 * @returns {Promise<{setDoc, getDoc, setTheme, focus, refresh, destroy}>}
 */
export async function createSourceEditor({ mountEl, theme = 'light', onChange, themeExtra }) {
  const CM = await loadCM()
  const themeComp = new CM.state.Compartment()
  const editableComp = new CM.state.Compartment() // 空态（没打开文档）时整体关掉编辑
  const findSupport = buildFindSupport(CM)

  const buildExt = (isDark) => [
    buildTheme(CM, isDark, themeExtra),
    // 两层高亮：buildHighlight（Typora 风 Markdown 配色）用 Prec.highest 抢优先，
    // defaultHighlightStyle（普通注册）专门兜底围栏代码块的子语言 token
    // （keyword/type/varName/number…）。实测：若用 {fallback:true} 反而会让子语言
    // 不包 span（代码块单色）；必须 buildHL 高优先 + default 普通注册，两者才能共存。
    CM.state.Prec.highest(CM.language.syntaxHighlighting(buildHighlight(CM))),
    // 代码块子语言 token 配色（明/暗两套，随主题）；替换 CM 默认 defaultHighlightStyle（暗底对比度不足）
    CM.language.syntaxHighlighting(buildCodeHighlight(CM, isDark)),
  ]
  const updateListener = CM.view.EditorView.updateListener.of((u) => {
    if (u.docChanged && onChange) onChange(u.state.doc.toString())
  })

  // A reload starts a new undo/redo stack, even when two files have identical
  // contents. Keep the active theme and edit permission across the reset.
  const documentState = (doc, previous) => CM.state.EditorState.create({
    doc,
    extensions: [
      themeComp.of(previous ? themeComp.get(previous) : buildExt(theme !== 'light')),
      editableComp.of(previous ? editableComp.get(previous) : []),
      CM.view.lineNumbers(),
      CM.view.EditorView.lineWrapping,
      CM.commands.history(),
      findSupport.field,
      CM.language.bracketMatching(),
      CM.langmd.markdown({
        // 围栏代码块子语言高亮：根据 ```lang 信息串自动匹配、动态 import 对应
        // 解析器（未用到的语言不会进初 chunk）。支持 js/ts/java/py/json/yaml/go/rust/c/cpp
        // /html/css/sql/md/sh/docker/php/ruby/xml/yaml/… 等 100+ 种。
        extensions: [CM.lezermd.GFM],
        codeLanguages: CM.langdata.languages,
      }),
      CM.view.keymap.of([
        { key: 'Mod-Home', run: () => moveToEdge(false) },
        { key: 'Mod-End', run: () => moveToEdge(true) },
        // 过滤掉 `Mod-s`：CM 内置 `save` 命令会吞掉事件且什么都不做，源码模式下 Ctrl+S
        // 无法冒泡到应用级分发器（app.save 监听在 document），表现为“没反应”。
        // 过滤掉 `Mod-/`：CM 的 toggleComment 会抢先执行，把光标所在行包成 <!-- … -->
        // （标题被就地改成注释），再由退出源码的读取写入模型；该键归应用级「切换源码模式」。
        ...CM.commands.defaultKeymap.filter((b) => b && b.key !== 'Mod-s' && b.key !== 'Mod-/'),
        ...CM.commands.historyKeymap,
        CM.commands.indentWithTab,
      ]),
      updateListener,
    ],
  })

  const view = new CM.view.EditorView({ state: documentState(''), parent: mountEl })

  // Paste, picked images and metadata edits are individual user actions.
  // Let CodeMirror map the selection for edits outside the current cursor.
  function replaceRange(from, to, text, moveCursor = true) {
    if (view.state.readOnly) return
    const insert = view.state.toText(text)
    view.dispatch({
      changes: { from, to, insert },
      selection: moveCursor ? { anchor: from + insert.length } : undefined,
      scrollIntoView: moveCursor,
      annotations: CM.commands.isolateHistory.of('full'),
    })
  }

  // —— 查找定位的外层滚动 ——
  // 纵向滚动归 .nl-pane（.nl-source .cm-scroller 是 overflow:visible），CM 自己的
  // scrollIntoView 只对 scroller 生效、在这里等于空操作。更麻烦的是 CM 虚拟化：只渲染
  // 视口内约 50 行，命中行多半根本不在 DOM 里，量不到矩形。所以先按 lineBlockAt 的
  // 文档坐标（未渲染行由 CM 按前后行高估算，够用）滚外层，再等 CM 量完做一次精校。
  function paneOf() {
    return mountEl && mountEl.closest ? mountEl.closest('.nl-pane') : null
  }
  let revealId = 0
  function moveToEdge(end) {
    const pane = paneOf()
    if (!pane || view.composing) return false
    revealId++
    view.dispatch({ selection:{ anchor:end ? view.state.doc.length : 0 } })
    pane.scrollTop = end ? pane.scrollHeight : 0
    view.requestMeasure()
    return true
  }
  function scrollPosIntoPane(pos, margin = { top: 72, bottom: 72 }) {
    const id = ++revealId, doc = view.state.doc, selection = view.state.selection
    const pane = paneOf()
    if (!pane) return
    let block = null
    try {
      block = view.lineBlockAt(pos)
    } catch (_) {
      return
    }
    if (!block) return
    const paneRect = pane.getBoundingClientRect()
    const scrollerRect = view.scrollDOM.getBoundingClientRect()
    // .cm-scroller 顶部在「窗格内容坐标系」（scrollTop 所用的那一套）里的位置
    const base = scrollerRect.top - paneRect.top + pane.scrollTop
    const top = base + block.top
    const viewTop = pane.scrollTop
    const viewBottom = viewTop + pane.clientHeight
    // A long soft-wrapped line can extend far beyond both edges of the pane.
    // Avoid jumping back to its start when the hit itself is already visible.
    if (top > viewBottom || top + block.height < viewTop) pane.scrollTop = Math.max(0, top - margin.top)
    // CodeMirror can refine its estimated line heights over several frames
    // after a large jump. Stop as soon as coordinates settle or the search
    // is superseded by another hit, a close, a file change or a user edit.
    let remaining = 6, stable = 0
    function align() {
      if (id !== revealId || doc !== view.state.doc || !view.dom.offsetWidth ||
          !view.state.selection.eq(selection)) return
      const p = paneOf()
      if (!p) return
      const c = view.coordsAtPos(pos)
      const pr = p.getBoundingClientRect()
      const before = p.scrollTop
      if (!c) {
        const block = view.lineBlockAt(pos)
        p.scrollTop += view.scrollDOM.getBoundingClientRect().top - pr.top + block.top - margin.top
      } else if (c.top < pr.top + margin.top) p.scrollTop -= pr.top + margin.top - c.top
      else if (c.bottom > pr.bottom - margin.bottom) p.scrollTop += c.bottom - (pr.bottom - margin.bottom)
      stable = c && p.scrollTop === before ? stable + 1 : 0
      if (--remaining > 0 && stable < 2) {
        view.requestMeasure()
        requestAnimationFrame(align)
      }
    }
    view.requestMeasure()
    requestAnimationFrame(align)
  }

  function revealPosition(pos) {
    const height = paneOf()?.clientHeight
    if (height) scrollPosIntoPane(pos, { top: Math.min(96, height / 3), bottom: Math.min(64, height / 4) })
  }

  return {
    isComposing() { return view.compositionStarted },
    revealPosition,
    readingOffset(top, bottom) {
      const pos = view.state.selection.main.head
      const r = view.coordsAtPos(pos)
      if (r && r.top >= top && r.bottom <= bottom) return pos
      return view.posAtCoords({x:view.contentDOM.getBoundingClientRect().left + 8, y:top + 16}, false)
    },
    setDoc(text) {
      revealId++
      view.setState(documentState(String(text ?? ''), view.state))
      view.requestMeasure()
    },
    getDoc() {
      return view.state.doc.toString()
    },
    // 切换模式和查找都需要滚动外层窗格。不能只测量 CM 当前渲染的几十行。
    setSelection(from, to) {
      const len = view.state.doc.length
      const a = clampSel(Number(from), len)
      const b = clampSel(to == null ? Number(from) : Number(to), len)
      view.dispatch({ selection: { anchor: a, head: b }, scrollIntoView: true })
      view.requestMeasure()
      revealPosition(a)
    },
    getSelection() {
      const r = view.state.selection.main
      return { from: r.from, to: r.to }
    },
    selectAll() {
      view.focus()
      CM.commands.selectAll(view)
    },
    insertAt(at, text) {
      const from = clampSel(at, view.state.doc.length)
      replaceRange(from, from, text)
    },
    replaceRange,
    // —— 查找（源码态）——
    // 位置一律是纯文本偏移（CM 坐标），与 WYSIWYG 侧的 PM 坐标是两套，互不换算：
    // 源码里看得见的是带 ** / # 的原文，命中范围本就该按原文算。
    setFindMarks(matches, activeIndex) {
      revealId++
      view.dispatch({
        effects: findSupport.setFind.of({
          matches: matches || [],
          activeIndex: activeIndex == null ? -1 : activeIndex,
        }),
      })
    },
    // 选中命中区间并滚进可视区（查找栏「下一个 / 上一个」的落点）
    revealRange(from, to, margin) {
      const len = view.state.doc.length
      const a = clampSel(from, len)
      const b = clampSel(to == null ? from : to, len)
      view.dispatch({ selection: { anchor: a, head: b } })
      scrollPosIntoPane(a, margin)
    },
    // 批量替换：ranges 须按 from 升序（findMatchesInText 顺序扫描天然满足），
    // 一个事务改完，Ctrl+Z 一步撤回，与 WYSIWYG 侧「多个命中合并成一个事务」同口径
    replaceRanges(ranges, text, allow) {
      if (!ranges || !ranges.length) return
      const len = view.state.doc.length
      const changes = []
      for (const r of ranges) {
        const a = clampSel(r.from, len)
        const b = clampSel(r.to, len)
        if (a >= b) continue
        changes.push({ from: a, to: b, insert: String(text == null ? '' : text) })
      }
      if (!changes.length) return
      const tr = view.state.update({ changes, annotations: CM.commands.isolateHistory.of('full') })
      if (allow && !allow(tr.newDoc.toString())) return false
      view.dispatch(tr)
      return true
    },
    // 查找栏打开时预填用：源码态取 CM 自己的选区，不是 PM 的
    getSelectionText() {
      const r = view.state.selection.main
      return r.empty ? '' : view.state.sliceDoc(r.from, r.to)
    },
    // 关查找栏时把范围选区收成光标（不动视口，否则关个查找栏视图会跳一下）
    collapseSelection() {
      revealId++
      const r = view.state.selection.main
      if (r.empty) return
      view.dispatch({ selection: { anchor: r.from, head: r.from } })
    },
    setTheme(name) {
      view.dispatch({ effects: themeComp.reconfigure(buildExt(name !== 'light')) })
    },
    // 没有文档打开时禁止输入（与 ProseMirror 侧 setEditable 同口径）
    setEditable(enabled) {
      view.dispatch({ effects: editableComp.reconfigure([
        CM.view.EditorView.editable.of(!!enabled), CM.state.EditorState.readOnly.of(!enabled),
      ]) })
    },
    focus() {
      view.focus()
      view.requestMeasure()
    },
    // 原生菜单「撤销 / 重做」在源码态的落点：此刻可见的是 CodeMirror 的历史，不是 PM
    historyState() {
      return { undo: CM.commands.undoDepth(view.state) > 0, redo: CM.commands.redoDepth(view.state) > 0 }
    },
    undo() {
      view.focus()
      return CM.commands.undo(view)
    },
    redo() {
      view.focus()
      return CM.commands.redo(view)
    },
    refresh() {
      view.requestMeasure()
    },
    destroy() {
      revealId++
      view.destroy()
    },
  }
}
