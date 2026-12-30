// attachment-cleanup.js —— 「未引用附件」扫描面板：扫描 → 人工复核 → 删除进回收站 → 删除日志
//
// 设计口径（与 Obsidian 的 Clear Unused Attachment 一类插件对齐，但按本仓库的规矩改造）：
//   · **删除前一定过人的眼睛**：扫描结果只列候选，勾选 + 确认框两道之后才真删。判定再保守也
//     只是「大概率」，把不可逆动作交给用户拍板；文件进的是系统回收站，仍可从那儿捞回来。
//   · **候选默认勾满**（与那套插件的观感一致），但确认框里写明条数，且「全选」可一键反选。
//   · **进度画在面板里**：仓库的 setStatus 早就不上屏了（只剩 console 与 mac 菜单重建），
//     扫描动辄上千篇文档，用户必须看得见它还在跑。
//   · **忽略名单落 settings.json**（attachments.ignored），不是 localStorage：它是应用配置
//     （`<app_config_dir>/settings.json`，全局单文件），**不随知识库移动** —— 多库时按相对路径
//     命中，A 库忽略过的路径会让 B 库的同名附件一起跳过（评审 2026-12-09 第 7 条）。
//     设置页有「已忽略的附件 · 全部恢复」入口，文案里点明了这一点。
//   · 有文档读不出来时，清单只供查看。确认后重新逐篇核对，再移入回收站。
//   · 扫描前先把脏窗格刷盘（第 3 条）：readMd 读磁盘正文，未保存的编辑只在内存里。
//   · 面板自己不做 I/O：scan 的 io 与删除链路都由 main.js 注入（同 git-panel / snapshot-panel 模式），
//     这样 jsdom 里能整体打桩跑，不必真起 Tauri。
//
// 入口：命令 `app.cleanAttachments`（菜单条 / 命令面板），见 main.js 的装配处。

import { t, onLocaleChange } from './i18n.js'
import { setIcon } from './icons.js'
import { scanUnusedAttachments, toggleIgnored } from './attachments.js'

/**
 * @param {object} deps
 * @param {() => {folder:string, showDeleteLog:boolean, ignored:string[]}} deps.getAttachments
 * @param {(patch:object) => void} deps.setAttachments  只写增量，交给 main.js 归一并落盘
 * @param {() => string|null} deps.getVaultRoot
 * @param {{scanTree:Function, readMd:Function}} deps.io
 * @param {(rels:string[], root:string, stamps:Map, isCurrent:Function) => Promise<string[]>} deps.onDelete
 * @param {(msg:string, title:string) => Promise<boolean>} deps.confirm
 * @param {(rel:string, vaultRoot:string) => void} [deps.preview]
 * @param {(msg:string) => void} [deps.setStatus]
 */
export function createAttachmentCleanup(deps) {
  const { getAttachments, setAttachments, getVaultRoot, io, onDelete, confirm, beforeScan } = deps
  const setStatus = deps.setStatus || (() => {})

  let overlay = null
  let bodyEl = null
  let statusEl = null
  let offLocale = null
  let runToken = 0 // 关掉面板 / 重开一次就让上一轮扫描的回调失效
  let scanning = false
  // 面板状态：phase = scanning | list | log | empty
  let view = { phase: 'scanning', candidates: [], selected: new Set(), failed: [], docs: 0, attachments: 0, log: [], logFailed: [] }

  function el(tag, cls, text) {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    // 只认字符串：textContent = 元素会被强制转成 "[object HTMLSpanElement]"
    if (typeof text === 'string') n.textContent = text
    return n
  }

  /** 一行「文件名」：左侧 label + 右侧可选的小按钮 */
  function fileRow(rel, extraBtn) {
    const row = el('div', 'nl-ap-row')
    row.appendChild(el('span', 'nl-ap-label', rel))
    if (extraBtn) row.appendChild(extraBtn)
    return row
  }

  function setStatusText(msg, isErr) {
    if (!statusEl) return
    statusEl.textContent = msg || ''
    statusEl.className = 'nl-panel-status' + (isErr ? ' err' : '')
  }

  // —— 候选行：勾选框 + 相对路径 + 行尾「忽略此文件」——
  function candidateRow(a) {
    const row = el('div', 'nl-ap-row')
    const box = el('input')
    box.type = 'checkbox'
    box.setAttribute('aria-label', a.rel)
    box.disabled = !!view.failed.length || scanning
    box.checked = view.selected.has(a.rel)
    box.addEventListener('change', () => {
      if (box.checked) view.selected.add(a.rel)
      else view.selected.delete(a.rel)
      paintFooter()
    })
    const label = el('span', 'nl-ap-label', a.rel)
    const ignore = el('button', 'nl-git-mini', t('att.ignore'))
    ignore.disabled = !!view.failed.length
    ignore.addEventListener('click', () => {
      if (scanning || view.failed.length) return
      // 传整份新名单（不是「加一项」的增量）：main.js 那边照常归一化 + JSON 比对后落盘
      setAttachments({ ignored: toggleIgnored(getAttachments().ignored, a.rel, true) })
      view.selected.delete(a.rel)
      view.candidates = view.candidates.filter((c) => c.rel !== a.rel)
      render()
      setStatusText(t('att.ignoredOne', { rel: a.rel }))
    })
    if (deps.preview) {
      const select = el('label', 'nl-att-select')
      select.append(box, label)
      const preview = el('button', 'nl-git-mini nl-att-preview')
      preview.type = 'button'
      preview.title = t('att.preview') + ' · ' + a.rel
      preview.setAttribute('aria-label', preview.title)
      setIcon(preview, 'image')
      preview.onclick = () => {
        if (!scanning && view.vaultRoot === getVaultRoot()) deps.preview(a.rel, view.vaultRoot)
      }
      row.append(select, preview, ignore)
    } else row.append(box, label, ignore)
    return row
  }

  function paintFooter() {
    if (!footerDel) return
    footerAll.textContent = t(view.selected.size === view.candidates.length ? 'att.unselectAll' : 'att.selectAll')
    footerAll.disabled = scanning
    footerDel.disabled = scanning || !!view.failed.length || view.selected.size === 0
    footerDel.textContent = view.selected.size
      ? t('att.deleteSelectedN', { n: view.selected.size })
      : t('att.deleteSelected')
  }

  let footerDel = null, footerAll = null

  function render() {
    if (!bodyEl) return
    bodyEl.innerHTML = ''
    footerDel = footerAll = null
    if (view.phase === 'error') return

    if (view.phase === 'scanning') {
      bodyEl.appendChild(el('div', 'nl-ap-hint', t('att.scanning')))
      return
    }

    if (view.phase === 'log') {
      bodyEl.appendChild(el('div', 'nl-ap-hint', t('att.logDone', { n: view.log.length })))
      for (const rel of view.log) bodyEl.appendChild(fileRow(rel))
      // 没删成功的单独列出来并逐条标「未删除」：日志是给用户核对结果的，
      // 把失败项混进「已移入回收站」的名单里等于骗他文件已经不在了（评审第 6 条）
      for (const rel of view.logFailed || []) {
        bodyEl.appendChild(fileRow(rel, el('span', 'nl-ap-val', t('att.logFailedMark'))))
      }
      bodyEl.appendChild(el('div', 'nl-ap-hint', t('att.logHint')))
      return
    }

    if (view.phase === 'empty') {
      if (!view.failed.length) bodyEl.appendChild(el('div', 'nl-ap-hint', t('att.none')))
      const stat = el('div', 'nl-ap-hint', t('att.stats', { docs: view.docs, attachments: view.attachments }))
      bodyEl.appendChild(stat)
      if (view.failed.length) bodyEl.appendChild(el('div', 'nl-ap-hint', t('att.failedDocs', { n: view.failed.length })))
      return
    }

    bodyEl.appendChild(
      el('div', 'nl-ap-hint', view.failed.length
        ? t('att.failedDocs', { n: view.failed.length })
        : t('att.intro', { n: view.candidates.length, attachments: view.attachments })),
    )
    for (const a of view.candidates) bodyEl.appendChild(candidateRow(a))
    bodyEl.appendChild(el('div', 'nl-ap-hint', t('att.scopeHint')))
    if (view.failed.length) return

    // 底部按钮行：全选 / 删除所选 / 取消
    const row = el('div', 'nl-prompt-row')
    footerAll = el('button', 'nl-ks-btn')
    footerAll.addEventListener('click', () => {
      if (scanning) return
      if (view.selected.size === view.candidates.length) view.selected.clear()
      else for (const a of view.candidates) view.selected.add(a.rel)
      render()
    })
    footerDel = el('button', 'nl-ks-btn', '')
    footerDel.addEventListener('click', () => { void doDelete() })
    const cancel = el('button', 'nl-ks-btn', t('common.cancel'))
    cancel.addEventListener('click', close)
    row.append(footerAll, footerDel, cancel)
    bodyEl.appendChild(row)
    paintFooter()
  }

  async function doDelete() {
    if (scanning || view.phase !== 'list' || view.failed.length) return
    const token = runToken
    const { vaultRoot } = view
    const isCurrent = () => token === runToken && vaultRoot === getVaultRoot()
    const rels = [...view.selected]
    if (!rels.length) return
    const stamps = new Map(view.candidates.map((a) => [a.rel, a.stamp]))
    scanning = true
    paintFooter()
    try {
      if (!isCurrent()) throw new Error(t('att.changed'))
      if (!(await confirm(t('att.deleteConfirm', { n: rels.length }), t('att.deleteTitle')))) return
      if (!isCurrent()) throw new Error(t('att.changed'))
      setStatusText(t('att.scanning'))
      const latest = await readInventory(vaultRoot, token)
      const eligible = new Map(latest.candidates.map((a) => [a.rel, a.stamp]))
      if (latest.failed.length || !isCurrent() || rels.some((rel) =>
        !view.selected.has(rel) || !eligible.has(rel) || eligible.get(rel) !== stamps.get(rel))) {
        throw new Error(t('att.changed'))
      }
      setStatusText(t('att.deleting', { n: rels.length }))
      const failedRels = await onDelete(rels, vaultRoot, stamps, isCurrent)
      if (token !== runToken) return
      const failedList = Array.isArray(failedRels) ? failedRels : []
      view.log = rels.filter((r) => !failedList.includes(r))
      view.logFailed = failedList
      view.phase = 'log'
      if (getAttachments().showDeleteLog === false) {
        close()
        return
      }
      // 日志态只留一个「关闭」：删除已完成，没有再删一次的入口
      renderLog()
      setStatusText('')
      // 部分失败照常出日志（删成功的那部分是真的删了），把失败条数补在面板底部
      if (failedList.length) setStatusText(t('att.deletePartial', { n: failedList.length }), true)
    } catch (e) {
      if (token !== runToken) return
      view.phase = 'error'
      render()
      setStatusText(t('att.deleteFailed', { err: (e && e.message) || e }), true)
    } finally {
      if (token === runToken) {
        scanning = false
        paintFooter()
      }
    }
  }

  // 删除后的面板：日志内容 + 单个关闭按钮（与列表态分开，免得留着可再次删除的按钮）
  function renderLog() {
    render()
    const row = el('div', 'nl-prompt-row')
    const closeBtn = el('button', 'nl-ks-btn', t('common.close'))
    closeBtn.addEventListener('click', close)
    row.appendChild(closeBtn)
    bodyEl.appendChild(row)
  }

  async function readInventory(vaultRoot, token) {
    const check = () => {
      if (token !== runToken || vaultRoot !== getVaultRoot()) throw new Error(t('att.changed'))
      if (deps.hasUnsavedChanges?.()) throw new Error(t('att.unsaved'))
    }
    if (beforeScan && (await beforeScan()) === false) throw new Error(t('att.unsaved'))
    check()
    const result = await scanUnusedAttachments({
      vaultRoot, io, ignored: getAttachments().ignored || [],
      onProgress: (done, total) => {
        check()
        setStatusText(t('att.progress', { done, total }))
      },
    })
    check()
    return result
  }

  async function scan() {
    const token = ++runToken
    const vaultRoot = getVaultRoot()
    scanning = !!vaultRoot
    view = { phase: vaultRoot ? 'scanning' : 'error', vaultRoot, candidates: [], selected: new Set(), failed: [] }
    render()
    if (!vaultRoot) return setStatusText(t('att.noVault'), true)
    setStatusText(t('att.scanning'))
    try {
      const r = await readInventory(vaultRoot, token)
      if (token !== runToken) return
      const { candidates, failed } = r
      view = {
        phase: candidates.length ? 'list' : 'empty',
        vaultRoot, candidates, failed, docs: r.scanned, attachments: r.attachments,
        selected: new Set(failed.length ? [] : candidates.map((c) => c.rel)),
      }
      setStatusText(failed.length
        ? t('att.failedDocs', { n: failed.length })
        : t('att.scanDone', { attachments: r.attachments, n: candidates.length }), !!failed.length)
    } catch (e) {
      if (token !== runToken) return
      view.phase = 'error'
      setStatusText(t('att.scanFailed', { err: e?.message || e }), true)
    } finally {
      if (token === runToken) {
        scanning = false
        render()
      }
    }
  }

  function buildDom() {
    overlay = el('div', 'nl-prompt-overlay nl-ap-overlay nl-att-overlay')
    const box = el('div', 'nl-prompt nl-ap')
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-label', t('att.title'))
    const head = el('div', 'nl-ap-top')
    head.appendChild(el('div', 'nl-prompt-title', t('att.title')))
    const closeBtn = el('button', 'nl-ks-btn', t('common.close'))
    closeBtn.addEventListener('click', close)
    head.appendChild(closeBtn)
    bodyEl = el('div', 'nl-ap-body')
    statusEl = el('div', 'nl-panel-status')
    box.append(head, bodyEl, statusEl)
    overlay.appendChild(box)
    overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close() })
  }

  function onEsc(e) {
    if (e.key === 'Escape') {
      if (document.querySelector('dialog[open],.nl-imgv:not(.hidden)')) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  function open() {
    if (!overlay) buildDom()
    if (overlay.parentNode) {
      // 已经开着：再点一次入口就重扫，不叠第二个模态
      void scan()
      return
    }
    document.body.appendChild(overlay)
    document.addEventListener('keydown', onEsc, true)
    offLocale = onLocaleChange(() => { if (overlay.parentNode) render() })
    void scan()
  }

  function close() {
    runToken++ // 让在跑的那一轮扫描和确认结果失效
    scanning = false
    document.removeEventListener('keydown', onEsc, true)
    if (offLocale) { offLocale(); offLocale = null }
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay)
  }

  return { open, close, isScanning: () => scanning }
}
