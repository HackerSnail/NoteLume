// daily-capture.js —— 全局「今日速记」浮层
//
// 设计要点（回应"今日不该和知识库文件夹绑定"）：
//  · 与当前打开的知识库完全无关：所有库共用同一个"今日文件"；未开库也能用。
//  · 独立浮层 + 纯 <textarea>（不占用主 ProseMirror 编辑区、不切换工作根、互不打断）。
//  · 落盘为标准 markdown（普通 .md 文件，纯文件、无私有格式）。
//  · 存放目录 = 一个用户选定的**绝对路径**文件夹（存 localStorage，全局），
//    由 Rust 在目录内排他新建，保存前核对上次读到的内容。
//  · 停止输入 ~0.8s 自动保存；关闭 / Ctrl+S 立即保存；Esc 关闭。
import { openDailyNote, saveDailyNote, pickFolder, confirmDialog, messageDialog } from './tauri-bridge.js'
import { promptDialog } from './prompt-dialog.js'
import { setIcon } from './icons.js'
import { t } from './i18n.js'
import { formatDate, builtinVars, applyTemplate } from './template.js'

const LS_DIR = 'nl-daily-abs'
const LS_FMT = 'nl-daily-format'
const DEFAULT_FMT = 'YYYY-MM-DD'
const SEED = '# {{date}} {{weekday}}\n\n'

let overlay, ta, statusEl, dirLabelEl, discardBtn
let current = null, timer = null, saving = null, switching = false
let locationProvider
export function setDailyLocationProvider(provider) { locationProvider = provider }
let revision = 0
const getFmt = () => localStorage.getItem(LS_FMT) || DEFAULT_FMT
const dirName = (dir) => { const i = Math.max(dir.lastIndexOf('/'), dir.lastIndexOf('\\')); return i < 0 ? dir : (dir.slice(i + 1) || dir) }

// 计算今天的库内相对文件名（去掉路径分隔/非法字符，避免越界或非法名）
function dailyRel(fmt, now) {
  const name = formatDate(fmt || DEFAULT_FMT, now).replace(/[\\/:*?"<>|]/g, '-').replace(/^\.+/, '')
  return (name || 'daily') + '.md'
}

function setStatus(msg, icon) { if (statusEl) setIcon(statusEl, icon, msg) }

function ensureDom() {
  if (overlay) return
  overlay = document.createElement('div')
  overlay.className = 'nl-daily-overlay hidden'
  const box = document.createElement('div')
  box.className = 'nl-daily'

  const head = document.createElement('div')
  head.className = 'nl-daily-head'
  const title = document.createElement('span')
  title.className = 'nl-daily-title'
  setIcon(title, 'calendar', t('daily.title'))
  dirLabelEl = document.createElement('span')
  dirLabelEl.className = 'nl-daily-dir'
  const cfgBtn = document.createElement('button')
  cfgBtn.className = 'nl-daily-cfg'
  cfgBtn.title = t('daily.settingsTip')
  setIcon(cfgBtn, 'sliders')
  const closeBtn = document.createElement('button')
  closeBtn.className = 'nl-daily-close'
  closeBtn.title = t('daily.closeTip')
  setIcon(closeBtn, 'close')
  discardBtn = document.createElement('button')
  discardBtn.className = 'nl-ks-btn'
  discardBtn.textContent = t('daily.discard')
  discardBtn.hidden = true
  discardBtn.addEventListener('click', async () => {
    const note = current
    const draft = ta.value
    if (!note || saving || switching || !(await confirmDialog(t('daily.confirmDiscard'), t('daily.title')))) return
    if (current === note && !saving && !switching && draft === ta.value) hide()
  })
  head.append(title, dirLabelEl, discardBtn, cfgBtn, closeBtn)
  ta = document.createElement('textarea')
  ta.className = 'nl-daily-ta'
  ta.spellcheck = false
  ta.placeholder = t('daily.placeholder')

  statusEl = document.createElement('div')
  statusEl.className = 'nl-daily-status'

  box.append(head, ta, statusEl)
  overlay.appendChild(box)
  document.body.appendChild(overlay)

  closeBtn.addEventListener('click', close)
  cfgBtn.addEventListener('click', configure)
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close() })
  ta.addEventListener('input', onInput)
  // 捕获阶段拦下 Ctrl+S / Esc，避免冒泡到应用级快捷键（Ctrl+S 存主编辑区、会误触发脏检查）
  ta.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); flushDailyCapture() }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
  })
}

// 打开与换目录时先完整读取，读取失败保留旧浮层和原设置。
async function loadAndShow(dir, fmt) {
  const now = new Date()
  const rel = dailyRel(fmt, now)
  const seed = applyTemplate(SEED, builtinVars({ title: rel.replace(/\.md$/i, ''), filename: rel, now }))
  let content
  try {
    content = await openDailyNote(dir, rel, seed)
  } catch (e) {
    await messageDialog(t('daily.openFailed', { err: e?.message || e }))
    return false
  }
  ta.value = content
  revision++
  // textarea 把 CRLF / CR 统一显示为 LF。界面基线用来判断是否编辑，原始字节用于冲突检查。
  current = { dir, rel, saved: ta.value, original: content, eol: content.match(/\r\n?|\n/)?.[0] || '\n' }
  discardBtn.hidden = true
  dirLabelEl.textContent = (locationProvider?.label(dir) || dirName(dir)) + ' · ' + rel
  overlay.classList.remove('hidden')
  setStatus(t('daily.loadedToday', { rel }))
  setTimeout(() => { if (current) ta.focus() }, 0)
  return true
}

function cancelTimer() {
  clearTimeout(timer)
  timer = null
}

async function saveChanges(note) {
  // 等待期间仍可输入。每次只确认刚刚成功保存的快照，继续写到最新输入为止。
  while (note === current && ta.value !== note.saved) {
    const draft = ta.value
    const content = draft.replace(/\n/g, note.eol)
    try {
      const saved = await saveDailyNote(note.dir, note.rel, note.original, content)
      if (!saved) {
        setStatus(t('daily.conflict'), 'warning')
        discardBtn.hidden = false
        return false
      }
    } catch (e) {
      setStatus(t('daily.saveFailed', { err: e?.message || e }), 'warning')
      discardBtn.hidden = false
      return false
    }
    note.original = content
    note.saved = draft
    discardBtn.hidden = true
    setStatus(t('daily.savedAt', { time: new Date().toLocaleTimeString() }))
  }
  return true
}

export function flushDailyCapture() {
  cancelTimer()
  if (saving) return saving
  if (!current || ta.value === current.saved) return Promise.resolve(true)
  saving = saveChanges(current).finally(() => { saving = null })
  return saving
}

function onInput() {
  revision++
  setStatus(t('daily.editing'))
  cancelTimer()
  timer = setTimeout(flushDailyCapture, 800)
}

function hide() {
  cancelTimer()
  current = null
  overlay.classList.add('hidden')
}

async function close() {
  if (switching) return false
  if (!current) return true
  const note = current
  if (!(await flushDailyCapture())) return false
  if (current !== note || ta.value !== note.saved || switching) return false
  hide()
  return true
}

async function toggle() {
  if (switching) return
  if (current) return close()
  ensureDom()
  const dir = localStorage.getItem(LS_DIR)
  if (!dir || (locationProvider && !locationProvider.available(dir))) return configure(true)
  switching = true
  try { return await loadAndShow(dir, getFmt()) }
  finally { switching = false }
}

async function configure(openAfter = false) {
  if (switching) return
  ensureDom()
  switching = true
  try {
    const cur = localStorage.getItem(LS_DIR)
    if (!locationProvider && !(await confirmDialog(t('daily.configMsg', { dir: cur || t('daily.unset') }), t('daily.configTitle')))) return
    const dir = locationProvider ? await locationProvider.pick(cur) : (await pickFolder()) || cur
    if (!dir) return
    const chosen = await promptDialog({ title: t('daily.fmtTitle'), placeholder: t('daily.fmtPh'), defaultValue: getFmt() })
    if (locationProvider && chosen === null) return
    const fmt = chosen ?? getFmt()
    // 禁止在旧文档刷完和新文档读取完成之间输入，避免切换时吞掉最后一笔。
    ta.readOnly = true
    if (!(await flushDailyCapture())) return
    if ((current || openAfter === true) && !(await loadAndShow(dir, fmt))) return
    localStorage.setItem(LS_DIR, dir)
    localStorage.setItem(LS_FMT, fmt)
    setStatus(t('daily.dirSet', { dir: locationProvider?.label(dir) || dir }))
  } finally {
    ta.readOnly = false
    switching = false
  }
}

export const toggleDailyCapture = toggle
export const configureDailyCapture = configure
export const closeDailyCapture = close
export const isDailyCaptureOpen = () => !!current
export const dailyCaptureRevision = () => revision
export const hasUnsavedDailyCapture = () => switching || !!saving || (!!current && ta.value !== current.saved)
