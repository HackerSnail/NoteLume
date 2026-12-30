// editor-view.js —— ProseMirror WYSIWYG 编辑器装配
// 负责：状态与插件、快捷键、[[wikilink]]/#tag/$公式$ 行内输入规则与 **粗** 等强调的输入即渲染、图片拖拽/粘贴落库、
// 点击链接跳转、大纲与标签提取。纯渲染/交互层，模型转换在 editor-schema.js。

import { EditorView } from 'prosemirror-view'
import { AllSelection, EditorState, Selection, TextSelection, NodeSelection, Plugin } from 'prosemirror-state'
import { Fragment, Node, Slice } from 'prosemirror-model'
import { keymap } from 'prosemirror-keymap'
import { history, undo, redo, undoDepth, redoDepth, closeHistory } from 'prosemirror-history'
import { baseKeymap, toggleMark, exitCode } from 'prosemirror-commands'
import { gapCursor } from 'prosemirror-gapcursor'
import { schema, parseMarkdown, serializeMarkdown, serializeMarkdownMapped } from './editor-schema.js'
import { emphasisInputTr } from './inline-input-rules.js'
import { listInputTr, fenceInputTr } from './block-input-rules.js'
import { splitFrontmatter, joinFrontmatter } from './frontmatter.js'
import { resolveSourceText } from './source-sync.js'
import { createPosMapper } from './pos-map.js'
import * as yaml from 'js-yaml'
import { saveImageFromFile, saveAttachmentFromFile, readImageDataUri } from './tauri-bridge.js'
import { highlightPlugin } from './hl-decorations.js'
import { emojiPlugin } from './emoji-decorations.js'
import { tocPlugin, setTocTitle } from './toc-block.js'
import { csvPlugin } from './csv-preview.js'
import { bibtexPlugin } from './bibtex-preview.js'
import { qdPlugin } from './qd/editor.js'
import { mathInlineView, mathBlockView } from './math-nodeviews.js'
import { sanitizeHtml, htmlHeadings } from './html-sanitize.js'
import { cleanPastedHtmlWithReport } from './paste-clean.js'
import { hydrateBlockImages, retryWhenVisible, openIslandImage, PENDING_ATTR } from './html-block-images.js'
import { attachWikiHover } from './wiki-hover.js'
import { createSuggestPlugin } from './suggest-plugin.js'
import { tablePlugins, tableKeymap, attachTableContextMenu } from './table-editing.js'
import { showTableSizePicker } from './table-picker.js'
import { mermaidPlugin } from './mermaid-preview.js'
import { attachCodeLangPicker } from './code-lang-picker.js'
import { createSlashMenuPlugin, SLASH_ITEMS } from './slash-menu.js'
import { BLOCK_COMMANDS, activeBlockKey, headingStep, insertTable, nlBackspace, nlDelete, nlEnter, nlHardBreak } from './block-commands.js'
import { createModesPlugin } from './editor-modes.js'
import { createLineNumbersPlugin } from './wysiwyg-gutter.js'
import { createFoldPlugin, foldSectionCommand, unfoldCovering } from './fold-plugin.js'
import { footnotePlugin, insertFootnote, deleteFootnote } from './footnotes.js'
import { normalizeBinding } from './keymap.js'
import { buildAnchorMap } from './anchor-link.js'
import { anchorSlug } from './heading-anchor.js'
import { findPlugin } from './find-in-doc.js'
import { setHighlightMark, selectionHasHighlight, highlightColorAt } from './highlight-mark.js'
import { VirtualEditor } from './virtual/virtual-editor.js'
import { watchVirtualPane } from './virtual/virtual-view.js'
import { t } from './i18n.js'

// —— 批次 D：编辑器命令表 + 动态 keymap ——
// 可重绑的编辑命令（进统一注册表、面板/设置页可列）。结构键 Enter（分块）、Shift-Enter（硬换行）、
// Backspace（块首合并 / 选中整块）、Delete（块尾合并 / 选中整块，与 Backspace 同构）与标准重做
// 别名 Shift-Mod-z 固定于 PM keymap，不进可重绑键位表；Mod-Enter（离开代码块）由 baseKeymap
// 提供，见下方注册表 exitBlock 一条。
// 默认键位按 Typora/Obsidian 主流习惯配（见 docs/CLAUDE.MD「快捷键规范」）。
// 标题是词条键（titleKey），registration 时按当前语言取值；换语言由 main.js 重注册刷新。
const EDITOR_COMMAND_DEFS = [
  { id: 'editor.undo', titleKey: 'cmd.editor.undo', defaultKey: 'Mod-z' },
  { id: 'editor.redo', titleKey: 'cmd.editor.redo', defaultKey: 'Mod-y' },
  { id: 'editor.bold', titleKey: 'cmd.editor.bold', defaultKey: 'Mod-b' },
  { id: 'editor.italic', titleKey: 'cmd.editor.italic', defaultKey: 'Mod-i' },
  { id: 'editor.code', titleKey: 'cmd.editor.code', defaultKey: 'Mod-`' },
  { id: 'editor.strike', titleKey: 'cmd.editor.strike', defaultKey: 'Mod-Shift-x' },
  { id: 'editor.mathInline', titleKey: 'cmd.editor.mathInline', defaultKey: 'Mod-m' },
  { id: 'editor.mathBlock', titleKey: 'cmd.editor.mathBlock', defaultKey: 'Mod-Shift-m' },
  { id: 'editor.foldSection', titleKey: 'cmd.editor.foldSection', defaultKey: 'Mod-Shift-h' },
  // 插入 / 编辑链接：所见即所得里没有直接改 href 的入口，URL 经 main.js 注入的弹窗问
  { id: 'editor.link', titleKey: 'cmd.editor.link', defaultKey: 'Mod-k' },
  // 删除当前行 / 段落（Typora 的 Ctrl+D）
  { id: 'editor.deleteLine', titleKey: 'cmd.editor.deleteLine', defaultKey: 'Mod-d' },
  // 脚注（无默认键，命令面板可搜；Ctrl-Shift-F 已被「专注」占用）
  { id: 'editor.footnote', titleKey: 'cmd.editor.footnote', defaultKey: null },
  { id: 'editor.footnoteDelete', titleKey: 'cmd.editor.footnoteDelete', defaultKey: null },
  // 选区高亮（p5plan §6.4）：无默认键——主入口是选中文字后弹出的浮动工具栏，
  // 命令面板可搜到（默认黄色，与工具栏第一色一致）
  { id: 'editor.highlight', titleKey: 'cmd.editor.highlight', defaultKey: null },
  // 标题升 / 降级：Typora 的「段落」菜单项，作用于选区所在标题，越出 1..6 即命令返回 false（菜单置灰）
  { id: 'editor.headingUp', titleKey: 'cmd.editor.headingUp', defaultKey: 'Mod-]' },
  { id: 'editor.headingDown', titleKey: 'cmd.editor.headingDown', defaultKey: 'Mod-[' },
  // 离开代码块 / 容器块：实际响应由 baseKeymap 的 Mod-Enter 提供，入表只为让面板与设置页可见可搜
  // （绑定串法不收 Enter，defaultKey 只能留空）
  { id: 'editor.exitBlock', titleKey: 'cmd.editor.exitBlock', defaultKey: null },
]

// 段落命令入同一张表：项表复用斜杠菜单（一份定义），公式块不在这里（已有 editor.mathBlock）。
// 默认键位按 Typora 习惯：标题 Ctrl+1~6、代码块 Ctrl+Shift+K、引用 Ctrl+Shift+Q、
// 任务列表 Ctrl+Shift+L、无序 / 有序列表 Ctrl+Shift+[ / ]、表格 Ctrl+T。
// 无 defaultKey → 不占快捷键，只供面板与 mac 原生「段落」菜单调用。
const BLOCK_DEFAULT_KEYS = {
  h1: 'Mod-1', h2: 'Mod-2', h3: 'Mod-3', h4: 'Mod-4', h5: 'Mod-5', h6: 'Mod-6',
  code: 'Mod-Shift-k', quote: 'Mod-Shift-q', task: 'Mod-Shift-l',
  bullet: 'Mod-Shift-[', ordered: 'Mod-Shift-]', table: 'Mod-t',
}
const BLOCK_CMD_IDS = ['para', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'quote', 'code', 'bullet', 'ordered', 'task', 'hr', 'table', 'callout', 'mermaid']
for (const id of BLOCK_CMD_IDS) {
  EDITOR_COMMAND_DEFS.push({ id: 'editor.block.' + id, titleKey: 'cmd.editor.block.' + id, defaultKey: BLOCK_DEFAULT_KEYS[id] || null })
}

/** 注册用：按当前语言解析标题。语言切换后重新调用即可刷新注册表里的 title。 */
export function editorCommandDefs() {
  return EDITOR_COMMAND_DEFS.map((def) => ({ ...def, title: t(def.titleKey) }))
}

export const EDITOR_COMMANDS = EDITOR_COMMAND_DEFS

const PM_COMMANDS = {
  'editor.undo': undo,
  'editor.redo': redo,
  'editor.bold': toggleMark(schema.marks.strong),
  'editor.italic': toggleMark(schema.marks.em),
  'editor.code': toggleMark(schema.marks.code),
  'editor.strike': toggleMark(schema.marks.strike),
  'editor.mathInline': insertMath('math_inline'),
  'editor.mathBlock': insertMath('math_block'),
  'editor.foldSection': foldSectionCommand,
  'editor.link': insertLink,
  'editor.deleteLine': deleteLine,
  'editor.footnote': insertFootnote,
  'editor.footnoteDelete': deleteFootnote,
  // 选区高亮（p5plan §6.4）：命令面板 / 快捷键入口，默认黄色（与工具栏第一色一致）。
  // 增删改语义在 highlight-mark.js：整段已是黄色则取消，异色则替换。
  'editor.highlight': (state, dispatch) => setHighlightMark(state, dispatch, 'yellow'),
}

PM_COMMANDS['editor.headingUp'] = headingStep(-1)
PM_COMMANDS['editor.headingDown'] = headingStep(1)
PM_COMMANDS['editor.exitBlock'] = exitCode
for (const id of BLOCK_CMD_IDS) {
  if (id === 'table') continue // 特例：先弹 N×M 选择器，见下
  PM_COMMANDS['editor.block.' + id] = BLOCK_COMMANDS[id]
}
// 表格：先选范围（Word 式 10×8 网格）再插入。dispatch=undefined 是「菜单项能否置灰」
// 的查询，直接放行；插入取挑选时刻的最新 state——选择器开着的时候用户可能又打了字，
// 命令求值时那份 state 已过期。Esc / 点外面关掉选择器即什么都不插。
PM_COMMANDS['editor.block.table'] = (state, dispatch, view) => {
  if (!dispatch || !view) return true
  showTableSizePicker(view, {
    pos: state.selection.from,
    onPick: (rows, cols) => {
      insertTable(view.state, view.dispatch, rows, cols)
      view.focus()
    },
  })
  return true
}

// 「默认键 ∪ 覆盖」→ 编辑器 keymap 插件；固定别名/结构键始终保留。
// virtualApi：虚拟模式（超大文档窗口化）下 undo/redo 走 master 历史（实例闭包注入），
// 窗口 state 不挂 history 插件，直接用 prosemirror-history 的 undo 会静默无操作。
function buildEditorKeymap(overrides, virtualApi) {
  const map = {
    'Enter': nlEnter,
    'Shift-Enter': nlHardBreak,
    Backspace: nlBackspace,
    Delete: nlDelete,
  }
  const historyCmd = (id) => (state, dispatch, view) => {
    if (virtualApi) {
      const done = id === 'editor.undo' ? virtualApi.undo() : virtualApi.redo()
      if (done) return true
    }
    return id === 'editor.undo' ? undo(state, dispatch, view) : redo(state, dispatch, view)
  }
  map['Shift-Mod-z'] = historyCmd('editor.redo')
  const ov = overrides && typeof overrides === 'object' ? overrides : {}
  for (const def of EDITOR_COMMANDS) {
    const chosen = Object.prototype.hasOwnProperty.call(ov, def.id) ? ov[def.id] : def.defaultKey
    if (chosen == null || chosen === '') continue // 空串 = 解绑
    const norm = normalizeBinding(chosen)
    if (!norm) continue // 非法或结构键目标：忽略
    map[norm] = def.id === 'editor.undo' || def.id === 'editor.redo' ? historyCmd(def.id) : PM_COMMANDS[def.id]
  }
  return keymap(map)
}

/**
 * 创建编辑器实例。
 * @param {object} opts
 * @param {HTMLElement} opts.mountEl 编辑器挂载容器
 * @param {() => {vaultRoot:string, mdRel:string}} opts.getVault 当前库根与当前文档相对路径
 * @param {(name:string)=>void} opts.onOpenWiki 点击 [[链接]]
 * @param {(tags:string[])=>void} opts.onMetaChange 大纲/标签变化回调
 * @param {(dirty:boolean)=>void} opts.onDirty 脏标记回调
 * @param {() => void} [opts.onFrontmatterChange] frontmatter 变化（打开/编辑）回调，供属性面板刷新
 */
export function createEditor(opts) {
  let dirty = false
  // 内容版本：每次正文 / frontmatter / 源码改动都 +1。保存是异步的，取快照到写盘回来
  // 之间用户还能打字；写盘结束后只有版本没变才允许 markSaved 清脏，否则那批新编辑
  // 会被误标成已保存（关窗 / 切文档时不再提示）。换文档归零，避免旧版本撞上新文档。
  let editVersion = 0
  askLinkUrl = typeof opts.onAskLinkUrl === 'function' ? opts.onAskLinkUrl : null
  let fmRaw = null // 当前文档 YAML frontmatter 原文（不含围栏）；null=无
  // 源码模式（CodeMirror）：与 WYSIWYG 整篇互切
  let sourceMode = false
  let rawSource = null // 打开时或最近一次源码编辑时的全文
  let rawDoc = null // 由这份原文解析出的不可变模型。只查看源码时保留它，撤销后可逐字还原。
  let src = null // 懒建的 CodeMirror 封装实例
  let srcLoading = null
  let sourceTransition = 0
  let sourceSynced = false // 只看源码再返回时，保留原编辑器的历史。换笔记必定重置。
  let documentId = 0
  let wantsEditable = true // 空态（没打开文档）时为 false；懒建的 CM 也要继承它
  let srcChangeTimer = null
  let sourceNavigation = null
  let readingWatcher
  // 专注/打字机模式插件（初始态由 main.js 从 localStorage 传入）
  const modes = createModesPlugin({ focus: !!opts.initialFocus, typewriter: !!opts.initialTypewriter })
  // 虚拟模式状态：非 null 时 view.state 是窗口 state，编辑经内核回灌 master（超大文档专用）。
  // 声明在最前：下面各插件的坐标钩子都以闭包读它（调用时已初始化）。
  let virtual = null
  let stopVirtualScroll = null
  function detachVirtualScroll() {
    stopVirtualScroll?.()
    stopVirtualScroll = null
  }

  // 标题折叠（仅渲染层）：换文档时由 setMarkdown 清空，源码模式往返则保留。
  // 虚拟模式下折叠集合存 master 坐标（窗口标题 pos + 内核 delta），重切失位自然失效。
  const foldCoord = {
    get delta() {
      return virtual ? virtual.delta : 0
    },
  }
  const fold = createFoldPlugin({ coord: foldCoord })

  // —— 行内输入规则：[[目标]] / #标签 / $公式$ 触发即转成节点，**粗** 等强调落定即换标记 ——
  const inputRulesPlugin = new Plugin({
    props: {
      handleTextInput(view, from, to, text) {
        const state = view.state
        const sel = state.selection
        if (!sel.empty) return false
        const $head = sel.$head
        if (!$head.parent || !$head.parent.isTextblock) return false
        // 代码块里敲的字符是代码内容：行内规则（# 标签 / ]] / $ / 强调）若在这里把文本换成
        // 节点，会被 schema 拒掉（code_block 的 content 是 text*、marks 只有 code），
        // PM 修补后块内容整个消失——敲 `#include ` 想补完指令，半行进击作废
        if ($head.parent.type.name === 'code_block') return false
        const blockFrom = $head.start()
        const caret = $head.pos
        const before = state.doc.textBetween(blockFrom, caret, '\u0000', '\u0000')

        // [[...]]：补全右侧 ]] 时替换
        if (text === ']') {
          const m = /\[\[([^\[\]]+)\]\]$/.exec(before + text)
          if (m) {
            const startAbs = caret - (m[0].length - text.length)
            if (startAbs >= blockFrom) {
              const node = schema.nodes.wikiLink.create({ target: m[1].trim(), label: null })
              const tr = state.tr.replaceWith(startAbs, caret, node)
              tr.setSelection(TextSelection.create(tr.doc, startAbs + node.nodeSize))
              view.dispatch(tr.scrollIntoView())
              return true
            }
          }
          return false
        }

        // #tag：输入空格时把紧邻的 #word 转为标签节点，并保留空格
        if (text === ' ') {
          const m = /(^|[\s(])#([A-Za-z0-9_\-/]+)$/.exec(before)
          if (m) {
            const hashIdx = caret - m[2].length - 1 // '#' 的绝对位置
            if (hashIdx >= blockFrom) {
              const node = schema.nodes.tag.create({ tag: m[2] })
              const tr = state.tr.replaceWith(hashIdx, caret, [node, schema.text(' ')])
              tr.setSelection(TextSelection.create(tr.doc, hashIdx + node.nodeSize + 1))
              view.dispatch(tr.scrollIntoView())
              return true
            }
          }
        }

        // $...$：补上尾 $$时把整段射为行内数学（与 [[...]] 同构机制）
        if (text === '$') {
          const m = /\$([^$\n]+)\$$/.exec(before + text)
          if (m) {
            const startAbs = caret - (m[0].length - text.length)
            if (startAbs >= blockFrom) {
              const node = schema.nodes.math_inline.create({ latex: m[1] })
              const tr = state.tr.replaceWith(startAbs, caret, node)
              tr.setSelection(TextSelection.create(tr.doc, startAbs + node.nodeSize))
              view.dispatch(tr.scrollIntoView())
              return true
            }
          }
          return false
        }

        // **粗** / *斜* / ~~删~~ / __粗__ / _斜_：结束符落定即换成带标记文本（输入即渲染）。
        // 规则表与「先过解析器确认再换」的判定在 inline-input-rules.js，那边可单测。
        if (text === '*' || text === '~' || text === '_') {
          const tr = emphasisInputTr(state, $head, before, text)
          if (tr) {
            view.dispatch(tr.scrollIntoView())
            return true
          }
          return false
        }
        // 块级输入规则：`- ` / `1. ` / `[ ] ` 敲完空格就地转列表（Typora 手感）；
        // 行首 ``` / ```lang 的空格就地转代码块。规则在 block-input-rules.js，纯逻辑可单测。
        if (text === ' ') {
          const tr = listInputTr(state, $head, before, text) || fenceInputTr(state, $head, before, text)
          if (tr) {
            view.dispatch(tr.scrollIntoView())
            return true
          }
        }
        return false
      },
    },
  })

  // 命令与紧邻的键入分开撤销。虚拟模式的历史位于全文模型。
  function dispatchStandalone(tr) {
    const master = virtual
    if (master) master.closeHistoryGroup()
    view.dispatch(closeHistory(tr))
    if (master) master.closeHistoryGroup()
    else view.dispatch(closeHistory(view.state.tr))
  }

  // A native Picker can outlive the original tab. Only insert into the
  // captured, unchanged editor and keep the entire batch in one undo step.
  function addImages(view, pos, files) {
    const ctx = opts.getVault()
    if (!ctx?.images?.insert) {
      if (files) insertImageFiles(view, pos, files, opts)
      return false
    }
    if (!wantsEditable || !ctx.mdRel) return true
    const doc = view.state.doc, version = editVersion, id = documentId
    const source = sourceMode ? src : null
    const selection = source?.getSelection()
    const current = () => {
      if (view.isDestroyed || !wantsEditable || documentId !== id || sourceMode !== !!source ||
          doc !== view.state.doc || version !== editVersion) return false
      const now = opts.getVault()
      return now?.vaultRoot === ctx.vaultRoot && now.mdRel === ctx.mdRel && now.attachDir === ctx.attachDir
    }
    void ctx.images.insert(ctx, files, current, links => {
      if (source) {
        const text = links.map(rel => '![](' + rel.replace(/[()\\]/g, c => '\\' + c) + ')').join('\n')
        source.insertAt(selection.from, text)
        return
      }
      const tr = view.state.tr
      const nodes = links.map(rel => view.state.schema.nodes.image.create({ src: rel, alt: '', title: null }))
      tr.insert(Math.min(pos, doc.content.size), nodes)
      dispatchStandalone(tr.scrollIntoView())
    })
    return true
  }

  // —— 粘贴图片 ——
  const pasteImagesPlugin = new Plugin({
    props: {
      handlePaste(view, event) {
        const files = imageFiles(event.clipboardData)
        if (!files.length) return false
        addImages(view, view.state.selection.from, files)
        return true
      },
    },
  })

  // 编辑器 keymap：由「默认键 ∪ 覆盖」动态生成（标记 __nlKeymap，供热重配时原地替换）
  // 虚拟模式（超大文档窗口化）下 undo/redo 走 master 历史经 virtualApi 分流
  // 窗口输入、直接操作全文的撤销和查找替换都必须更新保存版本。
  function editVirtual(apply, selectionSet = false) {
    if (!virtual) return false
    const before = virtual.doc
    const result = apply(virtual)
    if (virtual.doc !== before) {
      editVersion++
      sourceSynced = false
      opts.onEdit?.()
      if (!dirty) {
        dirty = true
        opts.onDirty?.(true)
      }
      emitMeta(view, opts, virtual.doc)
      opts.onDocChange?.(virtual.doc, before)
    }
    if (selectionSet || virtual.doc !== before) opts.onSelectionChange?.(view.state)
    return result
  }
  const virtualApi = {
    undo: () => editVirtual(v => v.undo()),
    redo: () => editVirtual(v => v.redo()),
  }
  const nlKeymapPlugin = buildEditorKeymap(opts.keymapOverrides || {}, virtualApi)
  nlKeymapPlugin.__nlKeymap = true
  // Mod-a 让路（返回 false 即不消费，事件继续冒泡到应用级分发器）：全选由 main.js 的
  // app.selectAll 统一接，它在表格 / 代码块这类容器里先只选这一层。baseKeymap 那条
  // selectAll 留着的话会在编辑器里抢先整篇全选并 preventDefault，分段这一档永远轮不到。
  const base = keymap({ ...baseKeymap, 'Mod-a': () => false })

  // 插件全集：普通模式窗口 doc = 整篇。虚拟模式的窗口 state 复用同一批插件但去掉
  // history（历史在 master 上）——装饰/交互插件对窗口 doc 计算即天然「按窗口区间」，
  // 全篇级功能（大纲/查找/序列化）由 master 承担。
  const historyPlugin = history()
  historyPlugin.__nlHistory = true
  const allPlugins = [
    historyPlugin,
    createSuggestPlugin({
      getDocs: opts.suggestDocs || (() => []),
      getTags: opts.suggestTags || (() => []),
    }),
    createSlashMenuPlugin(),
    tableKeymap(),
    nlKeymapPlugin,
    base,
    inputRulesPlugin,
    pasteImagesPlugin,
    highlightPlugin(),
    emojiPlugin(opts.getFeatures),
    tocPlugin(opts.getFeatures),
    csvPlugin(opts.getFeatures),
    bibtexPlugin(),
    qdPlugin(opts.getFeatures, opts.evalQd, opts.getQdScope),
    mermaidPlugin(),
    footnotePlugin(),
    // 查找装饰的窗口化：钩子动态判模式（普通模式返回 null，行为与原先一致）。
    // 源码态返回 isSource：PM 被 display:none 藏起来，它那份 inline 装饰既看不见、位置也是
    // 纯文本偏移（PM 坐标体系外），所以那边一律不铺，高亮交给 CodeMirror 自己。
    findPlugin(() => {
      if (sourceMode) return { isSource: true }
      return virtual
        ? {
            getDoc: () => virtual.doc,
            toWin: (p) => virtual.masterToWinPos(p),
            previousWindow: virtual.winState,
            range: virtual.masterWinRange(),
          }
        : null
    }),
    modes.plugin,
    fold.plugin,
    // 行号装订线的全文前缀：虚拟模式行号从窗口前的估算行数续起
    createLineNumbersPlugin(opts.getFeatures, {
      getStartN: () => (virtual ? virtual.linePrefix(virtual.i0) : 0),
      estimatedLines: () => virtual ? virtual.blockCount * Math.max(1, Math.round(virtual.estimateHeight / virtual.lineHeight)) : 0,
      beforeResize: opts.readNavigation ? preserveGutterPosition : undefined,
    }),
    ...tablePlugins(),
    // 块间隙光标：表格 / 代码块 / 公式在文末时给它下方一个可点可打字的位置，
    // 不改文档所以不判脏；放在表格插件之后，让列宽拖拽先取得鼠标事件
    gapCursor(),
  ]
  const windowPlugins = allPlugins.filter((p) => !p.__nlHistory)

  const state = EditorState.create({ schema, doc: parseMarkdown(''), plugins: allPlugins })

  function copiedSlice(slice) {
    if (virtual && view.state.selection instanceof AllSelection &&
        virtual.masterState.selection instanceof AllSelection) return virtual.masterState.selection.content()
    return slice
  }

  const view = new EditorView(opts.mountEl, {
    state,
    handleKeyDown(v, event) {
      // Native jumps can leave the heading behind the sticky toolbar. A
      // virtual window also needs its master selection moved to the edge.
      if (sourceMode || event.isComposing || v.composing || event.shiftKey || event.altKey ||
          !(event.ctrlKey || event.metaKey) || !['Home', 'End'].includes(event.key)) return false
      const end = event.key === 'End'
      if (virtual) jumpToPos(end ? virtual.doc.content.size : 0, true)
      else {
        const doc = v.state.doc
        const sel = Selection.findFrom(doc.resolve(end ? doc.content.size : 0), end ? -1 : 1, true)
        if (!sel) return false
        const open = unfoldCovering(v.state, sel.head)
        if (open) v.dispatch(open)
        v.dispatch(v.state.tr.setSelection(sel))
      }
      const pane = editorPane()
      if (pane) pane.scrollTop = end ? pane.scrollHeight : 0
      if (!virtual) revealRichCaret()
      return true
    },
    transformCopied: copiedSlice,
    clipboardTextSerializer: slice => clipboardText(slice, '\n\n'),
    // 富文本粘贴先摘结构垃圾（复制按钮、行号装订线、空段落串联）再进 schema 解析；
    // 纯文本粘贴不走这条，Ctrl+Shift+V 在 main.js 另有通路
    transformPastedHTML(html) {
      const { html: clean, report } = cleanPastedHtmlWithReport(html)
      if (report) {
        // 这一段是同步 API，而说明对话框是异步的：先让粘贴落地，再弹一次说明。
        // 降级只改这次插入的内容，用户按 Ctrl+Z 可整段撤销（粘贴是一个事务）。
        setTimeout(() => {
          if (typeof opts.onPasteDegraded === 'function') opts.onPasteDegraded(report)
        }, 0)
      }
      return clean
    },
    nodeViews: {
      math_inline: mathInlineView,
      math_block: mathBlockView,
      html_block: makeHtmlBlockView(() => opts.getVault()),
      image: makeImageNodeView(() => opts.getVault()),
    },
    dispatchTransaction(tr) {
      if (virtual) {
        // 虚拟路径：窗口 tr 转交内核（回灌 master + 同步窗口，onChange 里 view.updateState）。
        // master 是唯一事实源：脏标记 / 元数据 / 回调全部基于 master doc。
        editVirtual(v => v.applyWindowTr(tr), tr.selectionSet || tr.storedMarksSet)
        return
      }
      const prevDoc = view.state.doc
      const next = view.state.apply(tr)
      view.updateState(next)
      if (tr.docChanged) {
        editVersion++
        sourceSynced = false
        opts.onEdit?.()
        if (!dirty) {
          dirty = true
          opts.onDirty && opts.onDirty(true)
        }
        emitMeta(view, opts)
        opts.onDocChange && opts.onDocChange(next.doc, prevDoc)
      }
      // 光标换块也要上报：mac「段落」菜单的勾跟着选区走（去抖与签名比对在 main.js）
      if (tr.selectionSet || tr.docChanged || tr.storedMarksSet) opts.onSelectionChange && opts.onSelectionChange(next)
    },
  })

  // [[链接]] hover 悬浮预览（仅存在 vault 时才有意义，卡片自己判取 ctx）
  const wikiHover = attachWikiHover(view.dom, () => opts.getVault())

  // 表格单元格右键：增删行列 / 对齐 / 切换表头 / 删表（复用 .cv-menu 样式）
  attachTableContextMenu(view)

  // 代码块右上角语言标签：点击弹可搜索语言列表（Typora 式，语言存围栏 info string 不入正文）
  attachCodeLangPicker(view)
  // 目录块标题文案随语言走（切语言后新开编辑器 / 重渲时取新词）
  setTocTitle(t('feature.tocTitle'))

  function readingTop(pane) {
    let edge = pane.getBoundingClientRect().top
    for (const tool of pane.querySelectorAll(':scope > .nl-pane-strip, :scope > .nl-fmt-bar, .nl-find-bar.show')) {
      if (tool.offsetHeight) edge = Math.max(edge, tool.getBoundingClientRect().bottom)
    }
    return edge
  }
  function revealHeading() {
    const pane = editorPane()
    if (!pane?.clientHeight) return
    const el = caretElementOf(view, view.state.selection.from)?.closest('h1,h2,h3,h4,h5,h6')
    if (!el) return
    // PM only scrolls the caret. Leave the complete heading and the start
    // of the section visible below the pane's sticky controls.
    const bounds = pane.getBoundingClientRect()
    const edge = readingTop(pane)
    const r = el.getBoundingClientRect()
    if (r.top < edge || r.bottom > bounds.bottom - 64) pane.scrollTop += r.top - edge - 12
  }

  // 跳转到文档内某 pos：大纲与 #锚点 链接共用。目标被折在某节里时先展开，否则跳过去看不见。
  // 虚拟模式下 pos 是 master 坐标：目标已在窗内先按窗口坐标展开折叠，再由内核移窗落选区。
  function jumpToPos(pos, focus = !opts.readNavigation?.()) {
    if (sourceMode && opts.sourceMeta) {
      if (!sourceNavigation || !src) return
      src.setSelection(pos)
      if (focus) src.focus()
      return
    }
    // Touches on outline and chapter links are reading actions. Position
    // the model selection without summoning the keyboard over the section.
    if (!focus && view.hasFocus()) view.dom.blur()
    if (virtual) {
      const wp = virtual.masterToWinPos(pos)
      if (wp != null) {
        const open = unfoldCovering(view.state, wp, foldCoord)
        if (open) view.dispatch(open)
      }
      virtual.jumpToPos(pos)
      if (focus) view.focus()
      // scrollIntoView 量坐标，无布局环境（jsdom）会炸——防御性跳过，真浏览器不受影响
      try {
        view.dispatch(view.state.tr.scrollIntoView())
        revealHeading()
      } catch (_) {
        /* no layout */
      }
      return
    }
    const open = unfoldCovering(view.state, pos)
    if (open) view.dispatch(open)
    const $to = view.state.doc.resolve(Math.min(pos + 1, view.state.doc.content.size))
    let sel = $to.parent.isTextblock ? TextSelection.create(view.state.doc, $to.pos) : null
    // 无正文的原子块（html_block）：pos+1 落在块之间放不进光标，改选中整块——滚动与高亮都靠 nodeView 的 selectNode
    if (!sel) {
      const node = view.state.doc.nodeAt(pos)
      if (node && NodeSelection.isSelectable(node)) sel = NodeSelection.create(view.state.doc, pos)
    }
    if (!sel) return
    view.dispatch(view.state.tr.setSelection(sel).scrollIntoView())
    if (focus) view.focus()
    revealHeading()
  }

  function jumpToAnchor(raw) {
    if (!raw || (sourceMode && !opts.sourceMeta)) return false
    let name = raw
    try { name = decodeURIComponent(raw) } catch { /* A literal percent in a title is valid. */ }
    // All offsets passed to jumpToPos refer to the complete document, even
    // when a large note currently displays only a few paragraphs.
    const map = sourceMode ? sourceInfo().anchors : buildAnchorMap(virtual?.doc || view.state.doc)
    const pos = map.get(name) ?? map.get(anchorSlug(name))
    if (pos == null) return false
    jumpToPos(pos)
    return true
  }

  // 点击 [[链接]]：拦截跳转（链接节点 contenteditable=false）
  view.dom.addEventListener('click', (e) => {
    // 任务列表勾选框：CSS ::before 画的，DOM 里没有 <input>（content hole 必须是 li 唯一子节点），
    // 故按 li 的 padding 区几何自己判定命中。命中范围与 style.css 的 14px 框 + top:0.32em 对齐。
    const task = e.target.closest('li.nl-task')
    if (task) {
      const r = task.getBoundingClientRect()
      const top = r.top + parseFloat(getComputedStyle(task).fontSize) * 0.32
      if (e.clientX >= r.left && e.clientX <= r.left + 20 && e.clientY >= top && e.clientY <= top + 20) {
        const pos = Math.max(0, view.posAtDOM(task, 0) - 1)
        const node = view.state.doc.nodeAt(pos)
        if (node && node.type.name === 'list_item') {
          e.preventDefault()
          e.stopPropagation()
          view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: !node.attrs.checked }))
          view.focus()
          return
        }
      }
    }
    const wiki = e.target.closest('.nl-wiki')
    if (wiki) {
      e.preventDefault()
      opts.onOpenWiki && opts.onOpenWiki(wiki.getAttribute('data-target'), { newPane: e.ctrlKey || e.metaKey })
      return
    }
    // 点击文档内 #锚点 链接（docx 交叉引用等产出）：按共享 slug 规则反查标题并跳转。
    // 与站点导出（发 heading id）同一套 heading-anchor 规则，故同一 slug 三处必达。
    const a = e.target.closest('a')
    if (a) {
      const href = a.getAttribute('href') || ''
      if (href.startsWith('#')) {
        e.preventDefault() // 阻止 webview 走原生锚点导航（会改 URL / 空白跳转）
        jumpToAnchor(href.slice(1))
        // 无匹配标题：仅拦下默认行为，不跳转（等同普通无效锚点）
      }
    }
  })

  // 岛状块（contenteditable=false 且 nodeView/装饰把事件全挡）：PM 收不到 mousedown，
  // 于是 WebKit 自己决定选区——mac 打包版实测一次单击把文档起点到该岛整段选中。
  // 捕获阶段掐掉原生选区，再按落点自己选中原子块（preventDefault 不吞 click，
  // html_block 的单击改源码、csv/mermaid 的单击出码照旧；这些岛内若真需要选字复制，
  // 代价是走就地编辑态，而不是让 mac 每次单击都选中半篇）。
  const PM_BLIND_ISLANDS = '.nl-math, .nl-html-block, .nl-csv, .nl-mermaid, .nl-qd'
  view.dom.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
      if (!e.target.closest) return
      if (e.target.closest('a[href], button, input, textarea, select, [contenteditable="true"]')) return
      const island = e.target.closest(PM_BLIND_ISLANDS)
      if (!island || !view.dom.contains(island)) return
      e.preventDefault()
      const at = view.posAtCoords({ left: e.clientX, top: e.clientY })
      if (!at) return
      const { state } = view
      const inside = at.inside > -1 ? state.doc.nodeAt(at.inside) : null
      const sel =
        inside && NodeSelection.isSelectable(inside)
          ? NodeSelection.create(state.doc, at.inside)
          : TextSelection.near(state.doc.resolve(Math.min(Math.max(at.pos, 0), state.doc.content.size)))
      view.dispatch(state.tr.setSelection(sel).scrollIntoView())
      view.focus()
    },
    true,
  )

  // 拖拽图片到编辑器
  view.dom.addEventListener('dragover', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.files).some(isImage)) e.preventDefault()
  })
  view.dom.addEventListener('drop', (e) => {
    const files = imageFiles(e.dataTransfer)
    if (!files.length) return
    e.preventDefault()
    const pos = view.posAtCoords({ left: e.clientX, top: e.clientY })
    addImages(view, pos ? pos.pos : view.state.selection.from, files)
  })

  // —— 源码模式（CodeMirror 6，懒加载）与 WYSIWYG 的双向同步 ——
  // 虚拟模式序列化 master（唯一事实源；窗口 doc 只是切片，绝不能进序列化）
  function serializedBody(doc = virtual ? virtual.doc : view.state.doc) {
    let body = serializeMarkdown(doc)
    if (opts.preserveParagraphSpaces && (rawSource?.includes(' \n') || rawSource?.endsWith(' '))) {
      body = opts.preserveParagraphSpaces(splitFrontmatter(rawSource).body, body)
    }
    return body
  }
  // 仅在需要保存或切换模式时比较模型，键入过程中不遍历全文。
  // 只编辑属性时沿用正文，反过来也保留原有的 YAML 结束围栏和排版。
  function getSaveMarkdown() {
    if (sourceMode && src) return src.getDoc()
    return serializeForSave(virtual ? virtual.doc : view.state.doc)
  }
  function serializeForSave(doc) {
    const modelDirty = !rawDoc || rawSource == null || !doc.eq(rawDoc)
    const raw = splitFrontmatter(rawSource)
    if (!modelDirty && raw.yaml === fmRaw) return rawSource
    const body = resolveSourceText({
      modelDirty, rawSource: raw.body, serialized: modelDirty ? serializedBody(doc) : null,
    })
    if (raw.yaml != null && raw.yaml === fmRaw) {
      const prefix = rawSource.slice(0, rawSource.length - raw.body.length)
      return prefix + (body && !prefix.endsWith('\n') ? '\n' : '') + body
    }
    return joinFrontmatter(fmRaw, body)
  }
  function currentThemeName() {
    return document.documentElement.getAttribute('data-theme') || 'light'
  }
  // 源码全文里正文的起始偏移（frontmatter 前缀长度）：位置映射以正文为坐标系，
  // splitFrontmatter 的 body 是入参的后缀，故长度差即前缀长（带 BOM 时也恰好对得上）
  function bodyOffset(text) {
    return text.length - splitFrontmatter(text).body.length
  }
  async function createSrc() {
    const mod = await import('./source-editor.js')
    if (view.isDestroyed) return null
    const loaded = await mod.createSourceEditor({ mountEl: opts.sourceMountEl, theme: currentThemeName(), onChange: onSourceChange })
    if (view.isDestroyed) {
      loaded.destroy()
      return null
    }
    src = loaded
    // 空态期间第一次进源码：CM 是此刻才建的，此前 setEditable(false) 碰不到它
    src.setEditable(wantsEditable)
    return src
  }
  function ensureSrc() {
    if (src) return src
    return srcLoading ??= createSrc().finally(() => { srcLoading = null })
  }
  function beginTransition(current) {
    const id = documentId, version = editVersion, turn = ++sourceTransition
    return () => !view.isDestroyed && id === documentId && version === editVersion &&
      turn === sourceTransition && (!current || current())
  }
  function sourceInfo() {
    if (!sourceNavigation) {
      try { sourceNavigation = opts.sourceMeta(src.getDoc()) }
      catch { sourceNavigation = { outline: [], tags: [], anchors: new Map() } }
    }
    return sourceNavigation
  }
  function refreshSourceInfo() {
    if (sourceMode && opts.sourceMeta) opts.onMetaChange?.(sourceInfo())
  }
  function onSourceChange(text) {
    sourceNavigation = null
    rawSource = text
    rawDoc = null
    sourceSynced = false
    editVersion++ // 源码里打字同样是内容改动，保存期间的新输入不能被旧保存清脏
    opts.onEdit?.()
    if (!dirty) { dirty = true; opts.onDirty && opts.onDirty(true) }
    opts.onSourceHistoryChange?.()
    if (srcChangeTimer) clearTimeout(srcChangeTimer)
    srcChangeTimer = setTimeout(() => {
      if (!sourceMode) return
      refreshSourceInfo()
      opts.onSourceTextChange?.(text)
    }, 200)
  }
  // 当前所见即所得选区，以 DOM 选区为准。PM 的 state 选区靠 selectionchange 异步回同步，
  // 方向键之后立刻按 Ctrl+E 时可能还没跟上，用户看见的光标才是要映射的位置；
  // DOM 选区不在编辑器内（焦点在别处）时才回退 state。
  function currentSel() {
    const sel = window.getSelection()
    // A chapter jump while reading does not focus the contenteditable.
    // Its native range can still point to the old link or the first title.
    // Ctrl+E can be the first keyboard event after a touch jump, so the
    // current input device alone cannot tell us if that range is stale.
    if (sel && sel.rangeCount && (view.hasFocus() || !opts.readNavigation)) {
      const r = sel.getRangeAt(0)
      if (view.dom.contains(r.startContainer) && view.dom.contains(r.endContainer)) {
        try {
          const a = view.posAtDOM(r.startContainer, r.startOffset)
          const b = view.posAtDOM(r.endContainer, r.endOffset)
          if (a >= 0 && b >= 0) return { from: Math.min(a, b), to: Math.max(a, b) }
        } catch (_) {
          /* 落到回退 */
        }
      }
    }
    const s = view.state.selection
    return { from: s.from, to: s.to }
  }
  // 光标对齐：映射失败（异常节点、极端文本）不阻断切换，退回原来的行为（光标落文档开头）。
  // 虚拟模式：映射底座是 master doc，窗口选区先 +delta 转 master 坐标（夹进实块区间）。
  function mapSelToSource(text) {
    try {
      const doc = virtual ? virtual.doc : view.state.doc
      let sel = currentSel()
      if (virtual) {
        if (view.state.selection instanceof AllSelection) return [bodyOffset(text), text.length]
        const r = virtual.masterWinRange()
        const mFrom = Math.min(Math.max(sel.from, 1), virtual.winState.doc.content.size - 1) + virtual.delta
        const mTo = Math.min(Math.max(sel.to, 1), virtual.winState.doc.content.size - 1) + virtual.delta
        sel = { from: Math.max(r ? r.start : 0, Math.min(mFrom, doc.content.size)), to: Math.max(r ? r.start : 0, Math.min(mTo, doc.content.size)) }
      }
      const mapper = createPosMapper({ doc, serialize: serializeMarkdownMapped, source: text, base: bodyOffset(text) })
      return [mapper.pmToSrc(sel.from), mapper.pmToSrc(sel.to)]
    } catch (_) {
      return null
    }
  }
  function mapSelFromSource(text, doc, body) {
    if (!src) return null
    try {
      const range = src.getSelection()
      const mapper = createPosMapper({ doc, serialize: serializeMarkdownMapped, source: text, base: text.length - body.length })
      return TextSelection.between(doc.resolve(mapper.srcToPm(range.from)), doc.resolve(mapper.srcToPm(range.to)))
    } catch (_) {
      return null
    }
  }
  // 两个编辑器共用的外层滚动容器是所在窗格 .nl-pane（分栏后每个窗格各滚各的）。
  // CM 和 PM 自己的 scrollIntoView 在这里都不可靠：CM 写的是 .cm-scroller
  // （本应用 overflow:visible，不滚），PM 要求 DOM 选区已经在编辑器内。
  function editorPane() {
    return opts.mountEl && opts.mountEl.closest ? opts.mountEl.closest('.nl-pane') : null
  }
  // Keep one text offset per live tab, without retaining any editor state,
  // document text or selection range. If the user scrolled away from the
  // caret, use the first visible line instead of following the hidden caret.
  function readingPosition() {
    const pane = editorPane()
    if (!pane?.clientHeight) return null
    const top = readingTop(pane), bottom = pane.getBoundingClientRect().bottom
    if (sourceMode) return { mode:'source', pos:src.readingOffset(top, bottom) }
    let pos = view.state.selection.head
    const r = view.coordsAtPos(pos)
    if (r.top < top || r.bottom > bottom || r.bottom <= r.top) {
      // The editor's horizontal padding can return a gap between blocks
      // with no measurable caret. Sample inside the text column.
      const rect = view.dom.getBoundingClientRect()
      const at = view.posAtCoords({ left:(rect.left + rect.right) / 2, top:top + 16 })
      if (!at) return null
      const place = view.state.doc.resolve(at.pos)
      const nearby = place.parent.inlineContent ? null : Selection.findFrom(place, 1, true) || Selection.findFrom(place, -1, true)
      pos = nearby?.head ?? at.pos
    }
    return { mode:virtual ? 'virtual' : 'rich', pos:virtual ? virtual.winToMasterPos(pos) : pos }
  }
  function restoreReading(position) {
    const pane = editorPane()
    if (!pane) return
    if (opts.watchReading) {
      readingWatcher ??= opts.watchReading(pane, () => {
        if (!wantsEditable || view.isDestroyed) return null
        if (sourceMode) {
          if (!opts.sourceMountEl?.offsetWidth || src.isComposing()) return null
          return documentId + ':source:' + editVersion + ':' + src.getSelection().from
        }
        if (virtual || !view.dom.clientWidth || view.composing) return null
        return documentId + ':rich:' + editVersion + ':' + view.state.selection.head
      }, readingPosition, mark => {
        if (mark.mode === 'source') src.revealPosition(mark.pos)
        else revealRichCaret(mark.pos)
      })
      readingWatcher.reset()
    }
    pane.scrollTop = 0
    if (!Number.isInteger(position?.pos) || position.pos < 0) return
    const { mode, pos } = position
    if (sourceMode) {
      if (mode === 'source') src.setSelection(pos)
      return
    }
    if (virtual) {
      if (mode !== 'virtual' || pos > virtual.doc.content.size) return
      virtual.jumpToPos(pos)
    } else {
      if (mode !== 'rich' || pos > view.state.doc.content.size) return
      const at = view.state.doc.resolve(pos)
      const sel = Selection.findFrom(at, 1, true) || Selection.findFrom(at, -1, true)
      if (!sel) return
      view.dispatch(view.state.tr.setSelection(sel))
    }
    revealRichCaret()
    revealHeading()
  }
  // After restoring a long tab, the line-number column can gain several
  // digits in the next frame. On a phone even one extra wrap per paragraph
  // can move the requested chapter thousands of lines off screen. Anchor
  // the visible caret (or the passage being read) across that width change.
  // Virtual windows have their own block-based resize handling.
  function preserveGutterPosition() {
    const pane = editorPane()
    if (sourceMode || virtual || !pane?.scrollTop || view.composing) return
    const pos = readingPosition()?.pos
    if (pos == null) return
    const before = view.coordsAtPos(pos).top
    return () => {
      const delta = view.coordsAtPos(pos).top - before
      if (delta) pane.scrollTop += delta
    }
  }
  function revealRichCaret(pos = view.state.selection.head) {
    const pane = editorPane()
    if (!pane?.clientHeight) return
    // coordsAtPos 返回的是边界，不带 DOMRect 的 width 和 height。
    let r
    try { r = view.coordsAtPos(pos) }
    catch { r = caretElementOf(view, pos)?.getBoundingClientRect() }
    if (!r || r.bottom <= r.top) return
    const pr = pane.getBoundingClientRect()
    const start = readingTop(pane)
    const margin = Math.max(0, Math.min(64, (pr.bottom - start) / 4))
    let top = pane.scrollTop
    if (r.top < start + margin) top -= start + margin - r.top
    else if (r.bottom > pr.bottom - margin) top += r.bottom - (pr.bottom - margin)
    const max = Math.max(0, pane.scrollHeight - pane.clientHeight)
    pane.scrollTop = Math.max(0, Math.min(top, max))
  }
  // EditorView.domAtPos 返回节点与偏移量。文本节点需取父元素才能测量。
  function caretElementOf(v, pos) {
    let node = null
    try {
      node = v.domAtPos(pos).node
    } catch (_) {
      return null
    }
    if (!node) return null
    if (node.nodeType === 3) node = node.parentNode
    return node && node.nodeType === 1 ? node : null
  }
  async function enterSource(current) {
    if (sourceMode) return true
    wikiHover.dismiss()
    const valid = beginTransition(current)
    // 加载完成前保持原编辑区可见。期间换篇、输入或切换窗格时放弃这次切换。
    await ensureSrc()
    if (!valid() || sourceMode) return sourceMode
    const text = getSaveMarkdown()
    const range = mapSelToSource(text)
    if (opts.mountEl) opts.mountEl.classList.add('hidden')
    if (opts.sourceMountEl) opts.sourceMountEl.classList.remove('hidden')
    if (!sourceSynced) src.setDoc(text)
    sourceSynced = true
    sourceMode = true
    sourceNavigation = null
    refreshSourceInfo()
    readingWatcher?.reset()
    // 光标对齐：把 WYSIWYG 当前选区换算成源码偏移带过去（原文字节 / 重新序列化都覆盖）
    if (range) src.setSelection(range[0], range[1])
    src.focus()
    opts.onFrontmatterChange && opts.onFrontmatterChange()
    return true
  }
  async function exitSource(current) {
    if (!sourceMode) return false
    const valid = beginTransition(current)
    const text = src ? src.getDoc() : rawSource || ''
    const { yaml: fm, body } = splitFrontmatter(text)
    // 大文档（虚拟模式或没有虚拟但解析通道可用）：回 WYSIWYG 走 Rust 后台解析重建
    // master，不在主线程 parseMarkdown 整篇——那正是当初超大文档退源码态的原因。
    // 没有解析通道（纯 web / Rust 不认的构造）时维持源码态不动。
    const large = virtual != null || body.length > 2 * 1024 * 1024
    if (large && typeof opts.parseLargeMd === 'function' && !sourceSynced) {
      let doc
      try {
        const res = await opts.parseLargeMd(body)
        if (!valid() || !sourceMode) return sourceMode
        if (res?.supported && res.doc) doc = Node.fromJSON(schema, res.doc)
      } catch (error) {
        if (!valid() || !sourceMode) return sourceMode
        if (!opts.onLargeFallback) throw error
        opts.onLargeFallback(true)
        return true
      }
      if (doc) {
        fmRaw = fm
        enterVirtual(doc)
        sourceSynced = true
        rawSource = text
        // 光标对齐：映射底座 master doc（srcToPm 出 master 坐标），跳转落窗口
        const sel = mapSelFromSource(text, virtual.doc, body)
        if (sel) virtual.jumpToPos(sel.from)
        view.focus()
        if (sel) revealRichCaret()
        return false
      }
      opts.onLargeFallback?.(false)
      return true // 留在源码态（开关态由调用方按返回值同步）
    }
    const doc = sourceSynced ? (virtual ? virtual.doc : view.state.doc) : parseMarkdown(body)
    // 光标对齐：源码选区 → 新文档里的对应位置（退出后选区和滚动都落在原处）
    const sel = mapSelFromSource(text, doc, body)
    fmRaw = fm
    if (!sourceSynced) {
      view.updateState(EditorState.create({ schema, doc, plugins: virtual ? allPlugins : view.state.plugins }))
      virtual = null
      rawDoc = doc
      rawSource = text
    }
    sourceSynced = true
    sourceMode = false
    readingWatcher?.reset()
    if (opts.sourceMountEl) opts.sourceMountEl.classList.add('hidden')
    if (opts.mountEl) opts.mountEl.classList.remove('hidden')
    emitMeta(view, opts, doc)
    opts.onFrontmatterChange && opts.onFrontmatterChange()
    if (virtual) {
      if (sel) virtual.jumpToPos(sel.from)
      view.focus()
      if (sel) revealRichCaret()
      return false
    }
    if (sel) {
      // 先 focus 再 setSelection + scrollIntoView：PM 的 scrollToSelection 要求 DOM 选区已经
      // 在编辑器内，此刻它还在 CodeMirror 里，顺序反了它直接返回、不滚动，表现是退回来光标
      // 位置对但视图停在文档开头。
      view.focus()
      view.dispatch(view.state.tr.setSelection(sel).scrollIntoView())
      // 按光标本身的矩形定位，避免长段落的下沿把光标挤出视口。
      revealRichCaret()
    } else {
      view.focus()
    }
    return false
  }

  /** 进入虚拟模式：masterDoc 是完整 PM doc（含 spacer 派生由内核完成）。
   *  窗口 state 复用交互插件（输入规则/快捷键/粘贴/表格/装饰），去掉 history——
   *  undo/redo 在 master 历史上，经 virtualApi 分流。装饰插件对窗口 doc 计算，
   *  即为「按窗口区间」的天然窗口化；全篇级功能读 master。 */
  function enterVirtual(masterDoc) {
    detachVirtualScroll()
    // 行高取编辑器实际值（行号前缀估算用）；读不到用默认 24
    let lineHeight = 24
    try {
      lineHeight = parseFloat(getComputedStyle(view.dom).lineHeight) || 24
    } catch (_) {
      /* jsdom 等无布局环境用默认 */
    }
    virtual = new VirtualEditor(masterDoc, {
      windowSize: 60,
      overscan: 8,
      lineHeight,
      plugins: windowPlugins,
      onChange(winState) {
        view.updateState(winState)
      },
    })
    // 虚拟编辑器会将文档重建到包含 spacer 的 schema，比较时两端必须用同一个 schema。
    rawDoc = virtual.doc
    fold.api.reset()
    sourceMode = false
    if (opts.sourceMountEl) opts.sourceMountEl.classList.add('hidden')
    if (opts.mountEl) opts.mountEl.classList.remove('hidden')
    view.updateState(virtual.winState)
    stopVirtualScroll = watchVirtualPane(view, virtual)
    emitMeta(view, opts, virtual.doc)
    opts.onFrontmatterChange && opts.onFrontmatterChange()
  }
  function setSourceTheme(name) { if (src) src.setTheme(name) }

  function loadSourceText(md) {
    detachVirtualScroll()
    clearTimeout(srcChangeTimer)
    // 新篇直接在源码中打开时也要丢弃旧的虚拟窗口和隐藏的富文本历史。
    view.updateState(EditorState.create({ schema, plugins: virtual ? allPlugins : view.state.plugins }))
    virtual = null
    fmRaw = splitFrontmatter(md).yaml
    src.setDoc(md)
    sourceMode = true
    sourceNavigation = null
    refreshSourceInfo()
    dirty = false
    opts.onDirty?.(false)
    opts.onFrontmatterChange?.()
    opts.onSourceTextChange?.(md)
  }

  return {
    view,
    readingPosition,
    restoreReading,
    destroy() {
      wikiHover.destroy()
      readingWatcher?.destroy()
      detachVirtualScroll()
      clearTimeout(srcChangeTimer)
      src?.destroy()
      view.destroy()
    },
    setMarkdown(md, { restoreRich = false } = {}) {
      wikiHover.dismiss()
      detachVirtualScroll()
      clearTimeout(srcChangeTimer)
      documentId++
      fold.api.reset() // 换文档：旧的折叠位置与新文档无关，一律清空
      editVersion = 0
      sourceSynced = false
      rawSource = md
      rawDoc = null
      if (sourceMode && src && !restoreRich) {
        // 源码态下打开/重载文件：原文直接进 CodeMirror，不重解析模型
        loadSourceText(md)
        return
      }
      // 剥离开头 frontmatter，只把正文交给模型；原始 yaml 存于 fmRaw 供原样补回
      const { yaml: fm, body } = splitFrontmatter(md)
      const doc = parseMarkdown(body)
      if (sourceMode) {
        sourceMode = false
        opts.sourceMountEl?.classList.add('hidden')
        opts.mountEl?.classList.remove('hidden')
      }
      fmRaw = fm
      // 虚拟模式换普通文档：丢弃内核，回到完整插件（含 history）的常规 state
      view.updateState(
        EditorState.create({ schema, doc, plugins: virtual ? allPlugins : view.state.plugins }),
      )
      virtual = null
      rawDoc = view.state.doc
      dirty = false
      opts.onDirty && opts.onDirty(false)
      emitMeta(view, opts)
      opts.onFrontmatterChange && opts.onFrontmatterChange()
    },
    // 直接把原文装进 CodeMirror 源码态，全程不建 ProseMirror 模型 / 不铺 WYSIWYG DOM。
    // 超大 markdown（main.js 按体积阈值判定）走这条：PM 无虚拟化，10MB 整篇铺 DOM 会卡数分钟
    // 并触发装订线全文强制布局假死；CM 是虚拟化的，秒开。与 enterSource 的区别：enterSource 从
    // 当前 PM 模型序列化取文，本方法从原始 md 直取，适用于尚未建模型的初次装载。
    async loadAsSource(md, current) {
      wikiHover.dismiss()
      const id = ++documentId
      await ensureSrc()
      if (view.isDestroyed || documentId !== id || (current && !current())) return false
      fold.api.reset()
      editVersion = 0
      sourceSynced = false

      rawSource = md
      rawDoc = null
      if (opts.mountEl) opts.mountEl.classList.add('hidden')
      if (opts.sourceMountEl) opts.sourceMountEl.classList.remove('hidden')
      loadSourceText(md)
      return true
    },
    getSaveMarkdown,
    serializeForSave,
    getMarkdown() {
      // 源码态返回 CodeMirror 全文（原文，不被重新序列化）；WYSIWYG 态序列化补回 frontmatter
      return sourceMode && src ? src.getDoc() : joinFrontmatter(fmRaw, serializedBody())
    },
    /** 虚拟模式入口（超大文档）：main.js 拿 Rust 解析产物后调它。
     *  rawText 用于回填 fmRaw 与 rawSource；docJson 是与 schema 对齐的 PM JSON。 */
    enterVirtualJson(docJson, rawText) {
      wikiHover.dismiss()
      documentId++
      editVersion = 0
      sourceSynced = false

      fmRaw = rawText != null ? splitFrontmatter(rawText).yaml : null
      rawSource = rawText != null ? rawText : null
      enterVirtual(Node.fromJSON(schema, docJson))
      dirty = false
      opts.onDirty && opts.onDirty(false)
    },
    isVirtual() {
      return virtual != null
    },
    canReuseVirtual() {
      return virtual != null && sourceSynced
    },
    /** 查找栏钩子（main.js 建 createFindBar 时传入；函数每次调用动态判模式）。
     *  三种口径，命中坐标系各不同：
     *   · 源码态（kind: 'source'）   → 命中是 CodeMirror 纯文本偏移，高亮 / 定位 / 替换全交给 CM
     *   · 虚拟模式（kind: 'virtual'）→ 命中在 master，装饰与跳转按窗口
     *   · 普通模式（null）           → 走 PM 原生路径，行为与原先逐字一致 */
    getFindHooks() {
      return () => {
        if (sourceMode && src)
          return {
            kind: 'source',
            getText: () => src.getDoc(),
            getSelectionText: () => src.getSelectionText(),
            setMarks: (matches, activeIndex) => src.setFindMarks(matches, activeIndex),
            reveal: (from, to, margin) => src.revealRange(from, to, margin),
            replace: (ranges, text, allow) => src.replaceRanges(ranges, text, allow),
            collapse: () => src.collapseSelection(),
            focus: () => src.focus(),
          }
        return virtual
          ? {
              kind: 'virtual',
              getDoc: () => virtual.doc,
              toWin: (p) => virtual.masterToWinPos(p),
              // The find bar owns focus and scrolls the hit itself. Focusing
              // the editor now would replace the hit with the next keystroke.
              jumpTo: (p) => virtual.jumpToPos(p),
              // 命中已在窗内但被折叠藏起来：按窗口坐标展开（折叠集合存 master 坐标，经 foldCoord 对账）
              unfoldAt: (p) => {
                const open = unfoldCovering(view.state, p, foldCoord)
                if (open) view.dispatch(open)
              },

              getMasterState: () => virtual.masterState,
              applyMasterTr: (tr) => editVirtual(v => v.applyMasterTr(tr), tr.selectionSet),
            }
          : null
      }
    },
    // frontmatter：读原始文本 + 解析后的对象；解析失败/非对象时降级为 {}（不抛，原文仍在 raw）
    // 源码态从 CodeMirror 全文现取 fm（原文里的 --- 块），WYSIWYG 态取 fmRaw
    getFrontmatter() {
      const raw = sourceMode && src ? splitFrontmatter(src.getDoc()).yaml : fmRaw
      if (raw == null) return { raw: null, data: {} }
      let data = {}
      try {
        const d = yaml.load(raw)
        if (d && typeof d === 'object' && !Array.isArray(d)) data = d
      } catch (_) {
        data = {}
      }
      return { raw, data }
    },
    // 面板编辑后写回：raw=null 表示移除 frontmatter；置脏并触发自动保存与面板刷新
    setFrontmatter(raw) {
      if (sourceMode && src) {
        src.replaceRange(0, bodyOffset(src.getDoc()), joinFrontmatter(raw, ''), false)
        opts.onFrontmatterChange && opts.onFrontmatterChange()
        return
      }
      editVersion++ // 属性面板写回的 frontmatter 也是内容，旧保存快照不能覆盖它的脏标记
      sourceSynced = false
      fmRaw = raw == null ? null : String(raw)
      opts.onEdit?.()
      dirty = true
      opts.onDirty && opts.onDirty(true)
      opts.onFrontmatterChange && opts.onFrontmatterChange()
    },
    // 当前内容版本，保存开始时取快照；写盘期间的版本变化由 markSaved 比对出来
    getVersion() {
      return editVersion
    },
    /** 写盘成功后调。version 是取 Markdown 快照时记下的版本；期间又编辑过就不清脏，
     *  返回 false 让调用方保留未保存标记。不传 version 是旧的无条件清脏语义（显式弃稿等路径）。 */
    markSaved(version) {
      if (version != null && version !== editVersion) return false
      dirty = false
      opts.onDirty && opts.onDirty(false)
      return true
    },
    // 重发一次大纲 / 标签元数据（分栏后焦点切回本窗格时，面板要从这个实例重新取数）
    refreshMeta() {
      if (sourceMode && opts.sourceMeta) refreshSourceInfo()
      else emitMeta(view, opts, virtual ? virtual.doc : undefined)
    },
    focus() {
      if (sourceMode && src) src.focus()
      else view.focus()
    },
    // 没有文档打开时由 main.js 的 showPaneEmpty 关掉编辑：ProseMirror 仍可聚焦输入，
    // 空态提示盖在正文上就成了「水印和文字重叠」，写进去的内容也无处保存。
    // 源码态的 CodeMirror 同一开关，退出源码 / 装载文档时再打开。
    setEditable(enabled) {
      wantsEditable = !!enabled
      if (!wantsEditable) sourceTransition++
      view.setProps({ editable: () => wantsEditable })
      if (src) src.setEditable(wantsEditable)
    },
    // —— 选区高亮（p5plan §6.4）：浮动工具栏的取数口与动作口 ——
    // 一次拿全：DOM 选区的 PM 区间不直接给工具栏，位置用视口矩形、现状用 marks 判定。
    // 选区不在编辑器内（焦点在侧栏 / 对话框）或已折叠 → null，工具栏据此隐藏。
    currentSelectionRect() {
      // 剪切完成时浏览器可能仍短暂保留旧的 DOM 选区，以当前模型的空选区为准。
      if (sourceMode || !wantsEditable || view.isDestroyed || view.state.selection.empty) return null
      // Selecting an image atom creates a non-collapsed DOM range, but
      // there is no text for the highlight or selection-writing tools.
      if (view.state.selection.node?.type.name === 'image') return null
      const sel = window.getSelection()
      if (!sel || !sel.rangeCount) return null
      const r = sel.getRangeAt(0)
      if (!r || r.collapsed) return null
      if (!view.dom.contains(r.commonAncestorContainer)) return null
      const rect = r.getBoundingClientRect()
      if (!rect || (rect.width === 0 && rect.height === 0)) return null
      const { from, to } = currentSel()
      if (to <= from) return null
      const doc = view.state.doc
      return { rect, has: selectionHasHighlight(doc, from, to), color: highlightColorAt(doc, from) }
    },
    // 应用 / 取消高亮：整段已是该色则取消，异色先清后上（不会两种底色叠着）
    applyHighlightColor(color) {
      return setHighlightMark(view.state, (tr) => view.dispatch(tr), color)
    },
    clearHighlight() {
      const { from, to } = view.state.selection
      if (view.state.selection.empty || !selectionHasHighlight(view.state.doc, from, to)) return false
      view.dispatch(view.state.tr.removeMark(from, to, schema.marks.highlight).scrollIntoView())
      return true
    },
    // 热重配编辑器 keymap：原地替换 __nlKeymap 插件（保留其它插件与顺序），令重绑即时生效
    setKeymapOverrides(overrides) {
      const next = buildEditorKeymap(overrides, virtualApi)
      next.__nlKeymap = true
      const replace = list => {
        const idx = list.findIndex(p => p.__nlKeymap)
        if (idx >= 0) list[idx] = next
        else list.splice(list.length - 1, 0, next)
      }
      replace(allPlugins)
      replace(windowPlugins)
      const list = view.state.plugins.slice()
      replace(list)
      const state = view.state.reconfigure({ plugins: list })
      if (virtual) virtual.winState = state
      view.updateState(state)
    },
    // 面板/设置页/原生菜单「主动执行」一条编辑命令：聚焦后对当前 state 求值 PM 命令
    historyState() {
      if (sourceMode && src) return src.historyState()
      const state = virtual ? virtual.masterState : view.state
      return { undo: undoDepth(state) > 0, redo: redoDepth(state) > 0 }
    },
    runEditorCommand(id) {
      // 空态下编辑器不可编辑：菜单 / 命令面板仍能把命令派到这里，别让它们改动
      // 一篇根本不存在的文档（编辑器的 keydown 链在 editable=false 时已经不走）
      if (!view.editable) return false
      // 源码态下可见的是 CodeMirror：撤销/重做归它自己的历史，动 PM 等于改错对象
      if (sourceMode && src) {
        if (id === 'editor.undo') return src.undo()
        if (id === 'editor.redo') return src.redo()
        return false
      }
      // 虚拟模式：撤销/重做在 master 历史上
      if (virtual && (id === 'editor.undo' || id === 'editor.redo')) {
        view.focus()
        return id === 'editor.undo' ? virtualApi.undo() : virtualApi.redo()
      }
      const fn = PM_COMMANDS[id]
      if (!fn) return false
      view.focus()
      const ok = fn(view.state, view.dispatch, view)
      if (ok) view.focus()
      return !!ok
    },
    // 插入图片（Ctrl+Shift+I）：隐藏 file input 选图，之后与拖拽 / 粘贴同一条落库路径
    pickAndInsertImages() {
      if (addImages(view, view.state.selection.from, null)) return
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.multiple = true
      input.style.display = 'none'
      input.addEventListener('cancel', () => input.remove(), { once: true })
      input.addEventListener('change', () => {
        const files = Array.from(input.files || [])
        if (files.length) insertImageFiles(view, view.state.selection.from, files, opts)
        input.remove()
      })
      document.body.appendChild(input)
      input.click()
    },
    // A clipboard request can outlive a selection, a tab, or the entire pane.
    // Capture coordinates in the visible editor and never delete a later range.
    clipboardSelection() {
      const id = documentId, version = editVersion
      const source = sourceMode ? src : null
      const doc = view.state.doc
      const range = source ? source.getSelection() : view.state.selection
      const { from, to } = range
      const current = () => {
        if (view.isDestroyed || !wantsEditable || documentId !== id || version !== editVersion ||
            sourceMode !== !!source || doc !== view.state.doc) return false
        if (!source) return range.eq(view.state.selection)
        const now = source.getSelection()
        return now.from === from && now.to === to
      }
      return {
        current,
        empty: source ? from === to : range.empty,
        text: () => source ? source.getSelectionText() : clipboardText(copiedSlice(range.content()), '\n'),
        remove() {
          if ((source ? from === to : range.empty) || !current()) return
          if (source) source.replaceRange(from, to, '')
          else dispatchStandalone(view.state.tr.deleteSelection())
        },
      }
    },
    selectSource() { if (sourceMode && src) src.selectAll() },
    // 粘贴为纯文本（Ctrl+Shift+V）：不带任何格式插入，换行转硬换行（保留视觉分行）
    insertPlainText(text) {
      if (!wantsEditable) return
      const t = String(text ?? '').replace(/\r\n?/g, '\n')
      if (!t) return
      if (sourceMode && src) {
        const { from, to } = src.getSelection()
        src.replaceRange(from, to, t)
        return
      }
      view.focus()
      const tr = view.state.tr
      // A code block accepts only text. A hard_break would split the block
      // and move the remaining lines (including the suffix) outside it.
      const { $from, $to } = tr.selection
      if ($from.sameParent($to) && $from.parent.type.spec.code) {
        dispatchStandalone(tr.insertText(t).scrollIntoView())
        return
      }
      const currentSchema = view.state.schema
      const frag = []
      t.split('\n').forEach((line, i) => {
        if (i > 0) frag.push(currentSchema.nodes.hard_break.create())
        if (line) frag.push(currentSchema.text(line))
      })
      tr.replaceSelection(new Slice(Fragment.from(frag), 0, 0))
      dispatchStandalone(tr.scrollIntoView())
    },
    focusEditor() {
      if (sourceMode && src) src.focus()
      else view.focus()
    },
    // 写作统计：源码态按 CodeMirror 全文计数；WYSIWYG 取文档纯文本（块间用 \n 分隔）。
    // 虚拟模式取 master 纯文本（窗口 doc 只是切片，统计要全篇）。
    // leafText 不能给统一占位串：那会把 wikilink 目标与别名、行内/块级公式、图片 alt、#标签
    // 全抹掉（getText 同时喂写作统计与 AI 文档上下文 buildDocContext / read_current_doc，
    // 丢了这些模型就看不见）——按节点类型回代表文字，无正文的原子标记回空串。
    getText() {
      if (sourceMode && src) return src.getDoc()
      const doc = virtual ? virtual.doc : view.state.doc
      const leafText = (node) => {
        switch (node.type.name) {
          case 'wikiLink': return String(node.attrs.label || node.attrs.target || '')
          case 'tag': return '#' + String(node.attrs.tag || '')
          case 'math_inline':
          case 'math_block': return String(node.attrs.latex || '')
          case 'image': return String(node.attrs.alt || '')
          case 'hard_break': return '\n'
          default: return '' // anchor / footnote_ref 等无正文的原子标记
        }
      }
      return doc.textBetween(0, doc.content.size, '\n', leafText)

    },
    // 源码模式：整篇切换 WYSIWYG <-> Markdown 原文（CodeMirror，懒加载）
    isSourceMode() { return sourceMode },
    isComposing() { return sourceMode ? !!src?.isComposing() : view.composing },
    // 当前块类型（mac「段落」菜单的勾）；源码态可见的是 CodeMirror，无块可言
    activeBlock() { return sourceMode ? null : activeBlockKey(view.state) },
    // 格式按钮条的按下态：有选区看选区内是否含该 mark，光标态看光标处生效 mark
    activeMarks() {
      if (sourceMode) return []
      const { from, $from, to, empty } = view.state.selection
      const out = []
      for (const name of ['strong', 'em', 'code', 'strike', 'link']) {
        const type = view.state.schema.marks[name]
        if (!type) continue
        const on = empty ? !!type.isInSet(view.state.storedMarks || $from.marks()) : view.state.doc.rangeHasMark(from, to, type)
        if (on) out.push(name)
      }
      return out
    },
    enterSource,
    exitSource,
    toggleSource(current) { return sourceMode ? exitSource(current) : enterSource(current) },
    setSourceTheme,
    // 专注 / 打字机模式开关（main.js 驱动并持久化）
    setFocusMode(on) { modes.api.setFocus(on) },
    setTypewriterMode(on) { modes.api.setTypewriter(on) },
    jumpToPos, // 大纲面板复用同一跳转（含折叠展开 + 落光标 + 滚动）
    jumpToAnchor,
  }
}

// 剪贴板的纯文本格式也要带上内联节点的实际信息，尤其是剪切后唯一的副本。
// 浏览器原有的 HTML 格式仍由 ProseMirror 提供。
function clipboardText(slice, separator) {
  return slice.content.textBetween(0, slice.content.size, separator, node => {
    if (node.type.name === 'hard_break') return '\n'
    if (node.type.name === 'nl_spacer') return ''
    const schema = node.type.schema
    const block = node.isInline ? schema.nodes.paragraph.create(null, node) : node
    return serializeMarkdown(schema.topNodeType.create(null, block))
  })
}

function isImage(file) {
  return file && file.type && file.type.startsWith('image/')
}

// —— 图片显示：markdown 里存的是相对当前文档的路径（如 ./assets/x.png），
// 而 Tauri webview 直接 <img src=相对> 会解析到应用自身 origin 而 404。
// NodeView 通过 Rust read_image_data_uri 读字节转 data: URL（最稳，不依赖 asset 协议/scope/跨域）。
// 序列化仍用原始相对 src（attrs 不变），故写盘/往返无损。结果按绝对键缓存，切文件不重读。
const imgDataCache = new Map() // key(vault|md|src) -> dataUri

const IMG_W_MIN = 40

// HTML 块：把 attrs.source 净化后就地渲染成真实元素。源码只存属性，序列化原样写回，
// 净化结果不落盘——换一台机器、改一次白名单都不动用户文件。
// 单击块体就地改源码（textarea 长在块自己的位置上），失焦 / Esc 写回，改空即删块。
// 块内图片的相对路径交给 html-block-images.js 读库内字节，不与 markdown 图片两套口径。
function makeHtmlBlockView(getVault) {
  return (node, view, getPos) => htmlBlockView(node, view, getPos, getVault)
}

function htmlBlockView(node, view, getPos, getVault) {
  const dom = document.createElement('div')
  dom.className = 'nl-html-block'
  dom.setAttribute('contenteditable', 'false')
  let cur = node
  let editing = false
  const paint = (n) => {
    const src = n.attrs.source || ''
    dom.setAttribute('data-source', src)
    const safe = sanitizeHtml(src)
    if (safe) {
      dom.classList.remove('nl-html-raw', 'nl-html-hidden')
      if (getVault()?.images) {
        // A template is inert. Remove external src attributes before any
        // element can issue a network request, including during preview.
        const template = document.createElement('template')
        template.innerHTML = safe
        hydrateBlockImages(template.content, getVault, imgDataCache)
        dom.replaceChildren(template.content)
      } else {
        dom.innerHTML = safe
        hydrateBlockImages(dom, getVault, imgDataCache)
      }
    } else if (!src.replace(/<!--[\s\S]*?-->/g, '').trim()) {
      // 纯注释块（README / 文章末尾的 <!-- links --> 之类）：Typora 不显示，这里也不占位
      dom.classList.remove('nl-html-raw')
      dom.classList.add('nl-html-hidden')
      dom.textContent = ''
    } else {
      // 其余整块被白名单挡光（纯 <script> / <style>）：退回显示源码，别静默丢内容
      dom.classList.remove('nl-html-hidden')
      dom.classList.add('nl-html-raw')
      dom.textContent = src
    }
  }
  const exitEdit = (commit) => {
    if (!editing) return
    const ta = dom.querySelector('textarea')
    const src = ta ? ta.value : ''
    editing = false
    dom.classList.remove('nl-html-edit')
    if (commit && src !== (cur.attrs.source || '') && typeof getPos === 'function') {
      const pos = getPos()
      const n = pos == null ? null : view.state.doc.nodeAt(pos)
      if (n && n.type === schema.nodes.html_block) {
        const tr = view.state.tr
        if (src.trim()) tr.setNodeMarkup(pos, undefined, { ...n.attrs, source: src })
        else tr.delete(pos, pos + n.nodeSize)
        view.dispatch(tr)
        return // 块被删则本 nodeView 随之销毁，否则 update() 会用新源码重绘
      }
    }
    paint(cur)
  }
  const enterEdit = () => {
    if (editing) return
    const src = cur.attrs.source || ''
    editing = true
    dom.classList.add('nl-html-edit')
    dom.innerHTML = ''
    const ta = document.createElement('textarea')
    ta.className = 'nl-html-src'
    ta.spellcheck = false
    ta.value = src
    ta.rows = Math.max(2, src.split('\n').length)
    // 有多少行给多高：不封顶、不出滚动条。长行会折，只按行数算高度会截掉下半截，
    // 所以再按实测内容高给一次（拿不到布局高度时留着 rows 兜底）。
    const grow = () => {
      ta.style.height = 'auto'
      const h = ta.scrollHeight
      if (h > 0) ta.style.height = h + 'px'
    }
    ta.addEventListener('input', grow)
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        // 直接走退出路径，不等真失焦（无头环境与 webview 里 focus 未必在 textarea 上）；exitEdit 自带 editing 守卫
        exitEdit(true)
      }
    })
    ta.addEventListener('blur', () => exitEdit(true))
    dom.appendChild(ta)
    grow()
    ta.focus()
  }
  dom.addEventListener('click', (e) => {
    // 块内链接不跟（与编辑器其余链接一致，免得 webview 整页跳走），单击只用来就地改源码
    if (e.target.closest('a[href]')) e.preventDefault()
    // 点在图片上只看图（同 GitHub），不把整块切成源码
    if (openIslandImage(e.target.closest('img'), getVault)) return
    enterEdit()
  })
  paint(node)
  const ctx = getVault()
  const stopRefresh = ctx?.images?.onRenew(ctx.vaultRoot, () => {
    if (!editing && dom.isConnected) paint(cur)
  })
  const imgWatcher = retryWhenVisible(dom, getVault, imgDataCache, hydrateBlockImages)
  return {
    dom,
    // 块内事件（含编辑时 textarea 的键盘输入）一律交给我们自己，PM 不接管
    stopEvent: () => true,
    ignoreMutation: () => true,
    destroy() {
      stopRefresh?.()
      imgWatcher.disconnect()
    },
    update(n) {
      if (n.type !== cur.type) return false
      const changed = n.attrs.source !== cur.attrs.source
      cur = n
      if (changed && !editing) paint(n)
      return true
    },
    selectNode() {
      dom.classList.add('ProseMirror-selectednode')
    },
    deselectNode() {
      dom.classList.remove('ProseMirror-selectednode')
    },
  }
}

function makeImageNodeView(getVault) {
  return (node, view, getPos) => {
    const img = document.createElement('img')
    // 包一层 host：加载失败时在原地显示「未找到图片：<路径>」提示（而非空白框）
    const host = document.createElement('span')
    host.className = 'nl-img-host'
    // 右下角把手：按住直接拖宽，双击回原尺寸；宽度是节点属性，落进 Markdown 而非 DOM
    const grip = document.createElement('span')
    grip.className = 'nl-img-grip'
    host.appendChild(img)
    host.appendChild(grip)
    let last = node
    const apply = (n) => {
      last = n
      if (n.attrs.alt) img.setAttribute('alt', n.attrs.alt)
      else img.removeAttribute('alt')
      if (n.attrs.title) img.setAttribute('title', n.attrs.title)
      else img.removeAttribute('title')
      if (n.attrs.align) host.setAttribute('data-align', n.attrs.align)
      else host.removeAttribute('data-align')
      img.style.width = n.attrs.width ? n.attrs.width + 'px' : ''
      loadImgSrc(img, host, n.attrs.src, getVault)
    }
    const writeWidth = (w) => {
      if (typeof getPos !== 'function') return
      const pos = getPos()
      if (pos == null) return
      const cur = view.state.doc.nodeAt(pos)
      if (!cur || cur.attrs.width === w) return
      view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, width: w }))
    }
    apply(node)
    const ctx = getVault()
    const stopRefresh = ctx?.images?.onRenew(ctx.vaultRoot, () => {
      if (img.isConnected) apply(last)
    })
    // 冷启动读图落空（库还没就绪 / 读盘临时失败）时，滚进视口补一趟，不留永久空白
    const imgWatcher = retryWhenVisible(host, getVault, imgDataCache, () => apply(last))
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      grip.classList.add('dragging')
      host.classList.add('is-resizing')
      const base = img.getBoundingClientRect().width
      const slot = host.parentElement ? host.parentElement.getBoundingClientRect().width : base
      const startX = e.clientX
      let w = Math.round(base)
      const max = Math.max(IMG_W_MIN, Math.round(slot))
      const move = (ev) => {
        w = Math.max(IMG_W_MIN, Math.min(max, Math.round(base + (ev.clientX - startX))))
        img.style.width = w + 'px'
      }
      const up = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', up)
        grip.classList.remove('dragging')
        host.classList.remove('is-resizing')
        writeWidth(w) // 松手才落一次事务：拖动过程只改样式，不进 undo 栈
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', up)
    })
    grip.addEventListener('dblclick', (e) => {
      e.preventDefault()
      e.stopPropagation()
      img.style.width = ''
      writeWidth(null)
    })
    return {
      dom: host,
      ignoreMutation: () => true,
      // 把手上的指针事件不交给编辑器：否则按下即选中图片并起文本拖拽
      stopEvent(e) {
        return e.target === grip || grip.contains(e.target) || !!img.__prompt?.contains(e.target)
      },
      update(next) {
        if (next.type.name !== 'image') return false
        apply(next)
        return true
      },
      destroy() {
        stopRefresh?.()
        imgWatcher.disconnect()
      },
      selectNode() {
        host.classList.add('ProseMirror-selectednode')
      },
      deselectNode() {
        host.classList.remove('ProseMirror-selectednode')
      },
    }
  }
}

// 异步把 src 装到 img 上；用 img.__key 防止 update 竞态下旧请求覆盖新图。
// 加载失败：隐藏破图，在 host 内显示「未找到图片：<src>」提示（hover 有完整路径）。
function loadImgSrc(img, host, src, getVault) {
  // 每次（重）加载先清除上一次的缺失态
  host.classList.remove('is-missing')
  const oldHint = host.querySelector('.nl-img-hint')
  if (oldHint) oldHint.remove()
  img.classList.remove('nl-img-missing')
  const ctx = getVault()
  if (ctx?.images && /^https?:/i.test(src)) {
    img.__key = null
    img.removeAttribute(PENDING_ATTR)
    ctx.images.defer(img, src)
    return
  }
  ctx?.images?.clear(img)
  if (img.__rel !== src) img.removeAttribute('src')
  img.__rel = src

  if (!src) {
    img.removeAttribute('src')
    img.removeAttribute(PENDING_ATTR)
    img.__key = null
    return
  }
  // 远程 / 内联 / 剪贴板 blob：直接透传。no-referrer 防外链图床拒图（Gitee 对 localhost 等
  // 非本站 Referer 直接 403）；本地图走 data URI，无影响
  if (/^(https?:|data:|blob:)/i.test(src)) {
    img.__key = null
    img.removeAttribute(PENDING_ATTR)
    img.referrerPolicy = 'no-referrer'
    img.src = src
    return
  }
  if (!ctx || !ctx.vaultRoot || !ctx.mdRel) {
    img.src = src // 未打开库：无从解析，原样交给浏览器
    img.__key = null
    img.setAttribute(PENDING_ATTR, src) // 库就绪后滚进视口要能补上
    return
  }
  const cache = ctx.images?.cache || imgDataCache
  const key = ctx.images?.key(ctx, src) || ctx.vaultRoot + '|' + ctx.mdRel + '|' + src
  if (ctx.images && img.__key !== key) img.removeAttribute('src')
  img.__key = key
  const cached = cache.get(key)
  if (cached) {
    img.src = cached
    img.removeAttribute(PENDING_ATTR)
    return
  }
  readImageDataUri(ctx.vaultRoot, ctx.mdRel, src)
    .then((uri) => {
      cache.set(key, uri)
      if (img.__key === key) {
        img.src = uri
        img.removeAttribute(PENDING_ATTR)
      }
    })
    .catch(() => {
      if (img.__key !== key) return
      img.removeAttribute('src')
      img.setAttribute(PENDING_ATTR, src) // 保住原路径，滚进视口再补一趟
      img.classList.add('nl-img-missing')
      host.classList.add('is-missing')
      const hint = document.createElement('span')
      hint.className = 'nl-img-hint'
      hint.setAttribute('contenteditable', 'false')
      hint.textContent = t('msg.imgNotFound', { src })
      hint.title = src
      host.appendChild(hint)
    })
}

// 插入行内/块级公式：有选区就用选区内容作为 latex，否则给一个占位例子
function insertMath(kind) {
  return (state, dispatch) => {
    const sel = state.selection
    let latex = ''
    if (!sel.empty) {
      latex = state.doc.textBetween(sel.from, sel.to, ' ', ' ').trim()
    }
    if (!latex) latex = kind === 'math_inline' ? 'e^{i\\pi}+1=0' : '\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}'
    const node = schema.nodes[kind].create({ latex })
    let tr
    if (kind === 'math_block') {
      // 块级：插到当前 block 后，确保不处于 textblock 中
      const $head = sel.$head || state.doc.resolve(sel.head)
      const at = $head.end($head.depth === 0 ? 0 : $head.depth - 1)
      tr = state.tr.insert(at, node)
    } else {
      tr = state.tr.replaceSelectionWith(node)
    }
    dispatch(tr.scrollIntoView())
    return true
  }
}

function imageFiles(dt) {
  if (!dt || !dt.files) return []
  return Array.from(dt.files).filter(isImage)
}

async function insertImageFiles(view, pos, files, opts) {
  const notify = typeof opts.onNotify === 'function' ? opts.onNotify : null
  const ctx = opts.getVault()
  if (!ctx.vaultRoot || !ctx.mdRel) {
    // 未打开知识库/文档时，退化为直接插入原始对象 URL（不落库）；全部图片并入一个
    // 事务，Ctrl+Z 一步撤完（QA GU-027：逐张 dispatch 撤销要按次数按，观感即「撤不掉」）
    const tr = view.state.tr
    let at = Math.min(pos, view.state.doc.content.size)
    for (const f of files) {
      const url = URL.createObjectURL(f)
      const node = schema.nodes.image.create({ src: url, alt: '', title: null })
      tr.insert(at, node)
      at += node.nodeSize
    }
    view.dispatch(tr.scrollIntoView())
    if (notify) notify(t('status.imgInserted', { n: files.length }))
    return
  }
  const nodes = []
  let failed = 0
  for (const f of files) {
    try {
      // 设置里指定了「附件存档目录」就统一归档到那儿（ctx.attachDir 由 main.js 现读设置给出），
      // 没指定则维持既有行为：写本文档同级的 assets/（两条都返回相对本文档的链接）
      const rel = ctx.attachDir
        ? await saveAttachmentFromFile(ctx.vaultRoot, ctx.attachDir, ctx.mdRel, f)
        : await saveImageFromFile(ctx.vaultRoot, ctx.mdRel, f)
      nodes.push(schema.nodes.image.create({ src: rel, alt: '', title: null }))
    } catch (err) {
      failed++
      console.error(t('msg.imgSaveFailed'), err)
    }
  }
  if (nodes.length) {
    const tr = view.state.tr
    let at = Math.min(pos, view.state.doc.content.size)
    for (const node of nodes) {
      tr.insert(at, node)
      at += node.nodeSize
    }
    view.dispatch(tr.scrollIntoView())
  }
  if (notify) {
    if (failed) notify(t('status.imgInsertFailed', { n: failed }))
    else if (nodes.length) notify(t('status.imgInserted', { n: nodes.length }))
  }
}

// —— 插入 / 编辑链接（Ctrl+K）——
// 所见即所得里没有直接改 href 的入口，URL 由 main.js 注入的弹窗问（onAskLinkUrl）。
// 纯编辑器（无注入）时退化为「不问 URL 直接建 / 解除」，供测试与复用。
let askLinkUrl = null

function markInRange(state, from, to, type) {
  let found = null
  state.doc.nodesBetween(from, to, (node) => {
    if (found || !node.isText) return
    const m = node.marks.find((x) => x.type === type)
    if (m) found = m
  })
  return found
}

function insertLink(state, dispatch, view) {
  const { from, to, empty } = state.selection
  const type = schema.marks.link
  const existing = empty
    ? state.selection.$from.marks().find((m) => m.type === type) || null
    : markInRange(state, from, to, type)
  if (!askLinkUrl) {
    // 已有链接且无询问入口：解除链接；否则套一个空 href
    applyLinkUrl(view, from, to, empty, existing ? '' : 'https://')
    return true
  }
  Promise.resolve(askLinkUrl(existing ? existing.attrs.href || '' : '')).then((url) => {
    applyLinkUrl(view, from, to, empty, url)
  })
  return true // 已接管：不让按键继续走 webview 默认行为
}

// url = null 取消（不动文档）；'' 解除链接；其余新建或改址。空选区插「链接文字」骨架并选中。
function applyLinkUrl(view, from, to, empty, url) {
  if (url === null) return
  const cur = view.state
  const size = cur.doc.content.size
  const f = Math.max(0, Math.min(from, size))
  const to2 = Math.max(f, Math.min(to, size)) // 局部名避开 i18n 的 t
  const type = schema.marks.link
  const tr = cur.tr
  if (url === '') {
    tr.removeMark(f, to2, type)
    view.dispatch(tr.scrollIntoView())
    view.focus()
    return
  }
  if (empty) {
    const text = t('editor.linkText')
    tr.insertText(text, f)
    tr.addMark(f, f + text.length, type.create({ href: url, title: null }))
    tr.setSelection(TextSelection.create(tr.doc, f, f + text.length))
  } else {
    tr.addMark(f, to2, type.create({ href: url, title: null }))
  }
  view.dispatch(tr.scrollIntoView())
  view.focus()
}

// 删除当前行 / 段落（Ctrl+D）：整项删列表项，否则删最近的文本块（段落 / 标题 / 引用内段落）。
// 文档只剩一个块时不删节点（PM 不允许空 doc），改为清空其内容，留下一个空段落。
function deleteLine(state, dispatch) {
  const $ = state.selection.$head
  if (!$) return false
  for (let d = $.depth; d >= 1; d--) {
    const n = $.node(d)
    if (n.type.name !== 'list_item' && !n.isTextblock) continue
    if (!dispatch) return true
    const only = d === 1 && $.node(0).childCount === 1
    const tr = state.tr
    if (only) {
      tr.delete($.start(d), $.end(d))
    } else {
      tr.delete(Math.max(0, $.before(d)), Math.min(state.doc.content.size, $.after(d)))
      const pos = Math.min(Math.max(0, $.before(d)), tr.doc.content.size)
      tr.setSelection(TextSelection.near(tr.doc.resolve(pos)))
    }
    dispatch(tr.scrollIntoView())
    return true
  }
  return false
}

// docOverride：虚拟模式下传 master doc（大纲/标签跨整篇；pos 为 master 坐标，
// 跳转经实例 jumpToPos 的虚拟分支映射进窗口）
function emitMeta(view, opts, docOverride) {
  if (!opts.onMetaChange) return
  const outline = []
  const tags = []
  const seen = new Set()
  ;(docOverride || view.state.doc).forEach((node, pos) => {
    // 空标题（只有记号、没有文字）不进大纲：列出来是一行不可跳转的空项
    if (node.type.name === 'heading' && node.textContent.trim()) {
      outline.push({ level: node.attrs.level, text: node.textContent, pos })
    }
    // 大纲穿透：WordPress / 导出器写的正文里标题是字面 HTML，节点是无内容原子块，descendants 走不进去
    if (node.type.name === 'html_block') {
      for (const h of htmlHeadings(node.attrs.source)) outline.push({ level: h.level, text: h.text, pos })
    }
    node.descendants((child) => {
      if (child.type.name === 'tag' && !seen.has(child.attrs.tag)) {
        seen.add(child.attrs.tag)
        tags.push(child.attrs.tag)
      }
    })
  })
  opts.onMetaChange({ outline, tags })
}
