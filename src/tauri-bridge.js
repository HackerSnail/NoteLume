// tauri-bridge.js —— 封装对 Rust 后端的调用（invoke）与系统对话框
// 参数命名遵循 Tauri v2 约定：Rust 里 snake_case -> JS 里 camelCase。

import { invoke as invokeNative, Channel, Resource } from '@tauri-apps/api/core'
import { open, save, confirm as dialogConfirm, message as dialogMessage } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import { t } from './i18n.js'
import { attachmentLink, base64ToBytes, pastedImageName } from './attachments.js'
import { IMG_EXTS, isImageRel } from './image-exts.js'
import { isMdDocName } from './doc-name.js'

// 由本窗口发出的文档、设置、导入导出、Git 等请求都经过这里。安装前不能漏掉在途请求。
// 更新本身单独调用，不把轮询和检查更新算作写入。
const pending = new Set()
let installing = false
async function invoke(cmd, args) {
  if (cmd === 'get_index_status') return invokeNative(cmd, args)
  if (installing) throw new Error(t('update.updating'))
  const request = invokeNative(cmd, args)
  pending.add(request)
  try { return await request }
  finally { pending.delete(request) }
}

// 保存收尾会异步刷新历史和 Git 面板。等当前一批及其派生请求结束，超时则留在编辑器。
export async function waitForDesktopWork(timeout = 1500) {
  let timer
  const limit = new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout) })
  try {
    while (pending.size) {
      if (!(await Promise.race([Promise.allSettled([...pending]), limit]))) return false
    }
    return true
  } finally { clearTimeout(timer) }
}

export const desktopUpdateBlocked = () => invokeNative('desktop_update_blocked')
export const checkDesktopUpdate = () => invokeNative('check_desktop_update')
export const releaseDesktopUpdate = (rid) => new Resource(rid).close()
export const downloadDesktopUpdate = (rid, onProgress) =>
  invokeNative('download_desktop_update', { rid, progress: new Channel(onProgress) })

export async function installDesktopUpdate(rid) {
  if (installing || pending.size) throw 'working'
  installing = true
  try { await invokeNative('install_desktop_update', { rid }) }
  finally { installing = false }
}

/** 打开文件夹选择器，返回选中的知识库根目录（取消返回 null） */
export async function pickFolder() {
  const picked = await open({ directory: true, multiple: false, title: t('dlg.pickFolder') })
  return typeof picked === 'string' ? picked : null
}

/** 打开单个文件选择器（Markdown / 画布），返回绝对路径（取消返回 null） */
export async function pickFile() {
  const picked = await open({
    directory: false,
    multiple: false,
    title: t('dlg.pickFile'),
    filters: [{ name: 'Markdown / Canvas', extensions: ['md', 'markdown', 'canvas'] }],
  })
  return typeof picked === 'string' ? picked : null
}

/** 打开 .docx 文件选择器（可多选），返回绝对路径数组（取消返回 []） */
export async function pickDocxFiles() {
  const picked = await open({
    directory: false,
    multiple: true,
    title: t('dlg.pickDocx'),
    filters: [{ name: 'Word', extensions: ['docx'] }],
  })
  if (!picked) return []
  return Array.isArray(picked) ? picked : [picked]
}

/** .docx → Markdown 只转不写预览：回 { md, plannedDocRel, title, images[], warnings[], stats } */
export function docxPreview(args) {
  return invoke('docx_preview', { args })
}

/** 校对确认后落库：写 .md + 按 sha256 去重落图，回 { docRel, writtenImages[], reusedImages[], updatedIndex } */
export function docxCommit(args) {
  return invoke('docx_commit', { args })
}

/** 批次 F ①：当前文档 Docx-IR → .docx（Rust 落盘到 outPath），回 { outPath, warnings, stats } */
export function exportDocx(args) {
  return invoke('export_docx', { args })
}

/** 在系统 temp 下建本次导入专属目录，返回绝对路径（独立解析模式：先落 temp、立即回显、用户自行决定保存） */
export function ensureTempImportDir() {
  return invoke('ensure_temp_import_dir')
}

/** 把 temp 导入目录整树递归拷贝到目标目录（保留相对路径、覆写同名，不删源）——独立模式下 Ctrl+S「另存为」时使用 */
export function relocateImport(fromRoot, toRoot) {
  return invoke('relocate_import', { fromRoot, toRoot })
}

/** 另存为对话框（导出用，P1） */
export async function pickSaveAs(defaultPath) {
  return await save({ defaultPath, title: t('dlg.saveFile') })
}

/** 原生确认框（Tauri webview 下比 window.confirm 更可靠） */
export async function confirmDialog(message, title) {
  return await dialogConfirm(message, { title: title || 'NoteLume' })
}

/** 原生提示框 */
export async function messageDialog(message, kind) {
  return await dialogMessage(message, { title: 'NoteLume', kind: kind || 'error' })
}

/** 扫描知识库文件树 */
export function scanVault(vaultRoot) {
  return invoke('scan_vault', { vaultRoot })
}

export function scanAttachmentFiles(vaultRoot) {
  return invoke('scan_attachment_files', { vaultRoot })
}

export function trashAttachment(vaultRoot, path, stamp) {
  return invoke('trash_attachment', { vaultRoot, path, stamp })
}

/** 双击 md 时一次取回「单文档 / 知识库」判定与同次扫描出的文件树 */
export function inspectMdOpenTarget(path) {
  return invoke('inspect_md_open_target', { path })
}

/** 纯判定：目录内 2 个及以上 md，或存在任意子文件夹 → 知识库 */
export function decideMdOpenMode({ mdCount = 0, hasSubdir = false } = {}) {
  return mdCount >= 2 || hasSubdir
}

/** 读取库内 md 内容 */
export function readMdFile(vaultRoot, path) {
  return invoke('read_md_file', { vaultRoot, path })
}

/** 正文和基线来自同一次读取。普通笔记的回写必须携带该基线。 */
export const readNoteWithVersion = (vaultRoot, path) => invoke('read_note_with_version', { vaultRoot, path })
export const saveNoteIfCurrent = (vaultRoot, args) => invoke('save_note_if_current', { vaultRoot, args })
export const writeNoteDraft = (draft, attempt = null) => invoke('write_note_draft', { draft, attempt })
export const finishNoteDraft = (id, keep) => invoke('finish_note_draft', { id, keep })
export const listNoteDrafts = () => invoke('list_note_drafts')
export const readNoteDraft = ({ id, token }) => invoke('read_note_draft', { id, token })
export const forgetNoteDraft = ({ id, token }) => invoke('forget_note_draft', { id, token })

/** 画布等原有写入路径。普通笔记使用 saveNoteIfCurrent。 */
export function writeMdFile(vaultRoot, path, content) {
  return invoke('write_md_file', { vaultRoot, path, content })
}

export function openDailyNote(vaultRoot, path, seed) {
  return invoke('open_daily_note', { vaultRoot, path, seed })
}

export function saveDailyNote(vaultRoot, path, expected, content) {
  return invoke('save_daily_note', { vaultRoot, path, expected, content })
}

/** 按界面语言修正桌面 / 开始菜单快捷方式名（中文 文溯，其它 NoteLume）。 */
export function syncShortcutName(lang) {
  return invoke('sync_shortcut_name', { lang })
}


/** Quarkdown 求值：源 md → { expanded, diagnostics }。无 Tauri（网页预览）时透传原文。
 *  docDir = 文档所在目录（绝对路径）：Data 模块文件类函数（.read / .listfiles…）相对它解析，
 *  不传则文件类函数在引擎里诊断降级。
 *  libsDir = 可加载库目录（库根 Libraries/）：include {名} 按文件名 stem 加载 .qd 库；
 *  包缓存目录由 Rust 侧从应用配置目录解析，前端不用传 */
export async function evalQd(md, docDir = null, libsDir = null) {
  if (!window.__TAURI_INTERNALS__) return { expanded: md, diagnostics: [] }
  return invoke('qd_eval', { md, docDir, libsDir })
}

/** 用系统默认浏览器打开站外链接（关于对话框的仓库 / LICENSE / Releases 按钮） */
export function openExternalUrl(url) {
  return invoke('open_external_url', { url })
}

/** 读系统剪贴板的纯文本：桌面走 clipboard-manager 插件（Rust 侧 arboard 直读），
 *  纯 web 预览没有 IPC 通道，才用网页 Clipboard API。
 *  不走 navigator.clipboard 的原因是权限条：WebView2 里 readText() 属受网页权限管的操作，
 *  每回右键「粘贴」/ Ctrl+Shift+V 就在窗口里弹一条「想要 查看复制到剪贴板的文本和图像」，
 *  要点一下「允许」才拿到文本（「阻止」或关掉则粘贴无声失败）。这条能力本来就已装好
 *  （Cargo.toml 的 tauri-plugin-clipboard-manager、lib.rs 的 init、capabilities 的
 *  clipboard-manager:allow-read-text），不必绕网页权限那一层。
 *  插件按懒加载进单独 chunk，纯 web 构建不为此多背一份依赖。
 *  剪贴板里只有图 / 没有文字时，arboard 报错而不是回空串，这里归成空串交给调用方那句
 *  「剪贴板是空的」提示，与网页 Clipboard API 那边的体感一致。 */
export async function readClipboardText() {
  if (!window.__TAURI_INTERNALS__) return await navigator.clipboard.readText()
  const { readText } = await import('@tauri-apps/plugin-clipboard-manager')
  try {
    return await readText()
  } catch (err) {
    const msg = String((err && err.message) || err || '')
    if (/empty|not available/i.test(msg)) return ''
    throw err
  }
}


/** 超大文档后台解析（虚拟化 Phase 1）：md → {supported, doc|null, reason?}。
 *  doc 是与 editor-schema.js 同构的 PM JSON，前端 Node.fromJSON 重建 master doc。
 *  supported:false 表示含 Rust 解析器未覆盖的构造，调用方回退 JS 解析（见 mdparse.rs）。 */
export function mdToPmJson(md) {
  return invoke('md_to_pm_json', { md })
}

/** 显式安装 Quarkdown 包（@scope/name:version，atoms 源），返回缓存入口文件路径 */
export function qdPackageInstall(reference) {
  return invoke('qd_package_install', { reference })
}

/** 文档所在目录（绝对）：vaultRoot + 库内相对路径的目录部分；根下文件的目录就是根本身 */
export function qdDocDir(vaultRoot, rel) {
  if (!vaultRoot || !rel) return null
  const n = String(rel).replace(/\\/g, '/')
  const i = n.lastIndexOf('/')
  const base = String(vaultRoot).replace(/[\\/]+$/, '')
  return i <= 0 ? base : base + '/' + n.slice(0, i)
}

/** 可加载库目录（绝对）：库根 Libraries/；无库时退文档所在目录下的 Libraries/（临时文档） */
export function qdLibsDir(vaultRoot, docDir) {
  const base = vaultRoot || docDir
  if (!base) return null
  return String(base).replace(/[\\/]+$/, '') + '/Libraries'
}

/** 解析 [[wikilink]]：返回 { exists, path } */
export function resolveWikiLink(vaultRoot, refRel, name) {
  return invoke('resolve_wiki_link', { vaultRoot, refRel, name })
}

/** 新建 md 文档：返回库内相对路径 */
export function createMdFile(vaultRoot, path, content) {
  return invoke('create_md_file', { vaultRoot, args: { path, content } })
}

/** 删除库内单个文件（md / canvas），限库内路径 */
export function deleteFile(vaultRoot, path) {
  return invoke('delete_file', { vaultRoot, path })
}

/** 新建文件夹（限库内） */
export function createDir(vaultRoot, path) {
  return invoke('create_dir', { vaultRoot, path })
}

/** 重命名 / 移动库内条目（文件或文件夹）：from 已存在，to 不存在 */
export function renameItem(vaultRoot, from, to) {
  return invoke('rename_item', { vaultRoot, from, to })
}

/** 在系统文件管理器中显示库内文件 / 文件夹（Windows 选中项，macOS Finder 反选，Linux 打开所在目录） */
export function revealInFolder(vaultRoot, rel) {
  return invoke('reveal_in_folder', { vaultRoot, rel })
}

/**
 * 系统拖入的路径探测：返回 { name, isDir }。
 * mac 打包版收不到 HTML5 drop，原生拖放事件只给绝对路径，是否目录由这里补。
 */
export function probeExternalDrop(path) {
  return invoke('probe_external_drop', { path })
}

// 图片白名单与判定：唯一真源在 image-exts.js（与 Rust lib.rs 的 IMG_EXTS 同口径，
// 跨语言没法共享，改动要手工同步）。这里保留 isImagePath 这个名字，既有调用点不动。
export { IMG_EXTS, isImageRel as isImagePath }

/** 判断一个外部拖入的文件是否可导入（Markdown、Canvas 和图片白名单）。 */
export function isImportableFileName(name) {
  const n = (name || '').toLowerCase()
  if (isMdDocName(n) || n.endsWith('.canvas')) return true
  return isImageRel(n) // 白名单判定同样走 image-exts.js 的唯一真源
}

/** 把系统拖入的浏览器 File 导入到库内目录（文档进目录、图片也同目录），返回库内相对路径 */
export async function importVaultFileFrom(vaultRoot, destDirRel, file) {
  const dataBase64 = await fileToBase64(file)
  return invoke('import_vault_file', { vaultRoot, args: { destDirRel, name: file.name, dataBase64 } })
}

/**
 * 保存剪贴板/拖拽的图片字节到库内 assets/，返回可写入 md 的相对链接。
 * file 为浏览器 File 对象。
 */
export async function saveImageFromFile(vaultRoot, mdRel, file) {
  const dataBase64 = await fileToBase64(file)
  const ext = extFromFile(file)
  return invoke('save_image_bytes', { vaultRoot, mdRel, args: { dataBase64, ext } })
}

/**
 * 把粘贴 / 拖入的图片落进「附件存档目录」（设置里指定的库内目录），返回可写入 md 的相对链接。
 * 与 saveImageFromFile 的分工：那个固定写**文档同级** assets/（这个功能加入之前的既有行为），
 * 这个写用户指定的统一目录；两者都返回「相对当前文档」的链接。
 *
 * 落盘复用 Rust 的 import_vault_file：建目录、文件名净化、库内越界校验、以及
 * 「同名同内容不重写 / 同名异内容追加内容指纹」都在那一边。内容指纹由 JS 侧
 * pastedImageName（attachments.js 的 fnv1a64）算出，与 Rust `fnv1a()` 同口径；
 * 扩展名白名单与 save_image_bytes 同口径：
 * 两边都不做魔数校验（页面侧已按 MIME 过滤过一轮），这里只是不让非图片混进来建目录。
 */
export async function saveAttachmentFromFile(vaultRoot, dirRel, mdRel, file) {
  const ext = extFromFile(file)
  if (!isImagePath('x.' + ext)) throw new Error('unsupported image type: ' + ext)
  const dataBase64 = await fileToBase64(file)
  // 命名与 Rust 的 save_image_bytes（文档同级 assets/ 那条路）统一成 `pasted-<内容指纹>`：
  // 要指纹就得先把 base64 解回字节。同名同内容在 import_vault_file 那侧直接不重写，去重照旧。
  const name = pastedImageName(base64ToBytes(dataBase64), ext)
  const rel = await invoke('import_vault_file', { vaultRoot, args: { destDirRel: dirRel, name, dataBase64 } })
  return attachmentLink(mdRel, rel)
}

export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result)
      // 去掉 data:...;base64, 前缀
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function extFromFile(file) {
  const name = file.name || ''
  const dot = name.lastIndexOf('.')
  if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toLowerCase()
  // 退化到 mime
  const sub = (file.type || '').split('/')[1] || 'png'
  return sub.replace(/[^a-z0-9]/g, '') || 'png'
}

// ==================== P1 新增：索引 / 双向链接 / 搜索 / 预览 / 备份 / 导出 ====================

/** 触发后台全量重建索引；立即返回，需轮询 getIndexStatus 判断就绪 */
export function rebuildIndex(vaultRoot) {
  return invoke('rebuild_index', { vaultRoot })
}

/** 查询索引状态：{ vaultRoot, docs, ready } */
export function getIndexStatus() {
  return invoke('get_index_status', {})
}

/** 引用当前文档的反向链接列表 */
export function queryBacklinks(path) {
  return invoke('query_backlinks', { path })
}

/** 当前文档指向出去的正向链接列表 */
export function queryOutgoing(path) {
  return invoke('query_outgoing', { path })
}

/** 拿一文档的索引快照（标题/标签/出链/摘要）——供悬浮预览使用 */
export function getDocInfo(path) {
  return invoke('get_doc_info', { path })
}

/** 文档属性面板用的文件元数据（创建/修改时间戳，毫秒；部分文件系统无 created） */
export function getFileMeta(vaultRoot, path) {
  return invoke('file_metadata', { vaultRoot, path })
}

/** 全局搜索：标题/标签/正文；返回 [{path,title,snippet,matchedBy}] */
export function searchVault(query, limit = 60) {
  return invoke('search_vault', { query, limit })
}

/** 全库标签计数：返回 [{tag, count}]（按出现次数降序） */
export function listAllTags() {
  return invoke('list_all_tags', {})
}

/** 含指定标签的文档：返回 [{path, title}] */
export function queryTag(tag) {
  return invoke('query_tag', { tag })
}

/** 读取一文档前 N 字的纯文本摘要（库内路径校验通过） */
export function docPreview(vaultRoot, path, maxChars = 240) {
  return invoke('doc_preview', { vaultRoot, path, maxChars })
}

/** 保存/新建后增量更新索引中的这条文档 */
export function updateIndexDoc(path, content) {
  return invoke('update_index_doc', { path, content })
}

/** 文件删除后从索引移除这条文档 */
export function removeIndexDoc(path) {
  return invoke('remove_index_doc', { path })
}

/** 写入一份带时间戳的库内备份副本，返回相对路径 */
export function backupWrite(vaultRoot, path, content) {
  return invoke('backup_write', { vaultRoot, args: { path, content } })
}

/** 列出某文档的历史备份（可选过滤），P2 版本快照 UI 会用 */
export function listBackups(vaultRoot, docRel) {
  return invoke('list_backups', { vaultRoot, docRel: docRel || null })
}

/** 读取一个快照全文（backupRel 必须位于 .notelume-backup/ 下） */
export function readBackup(vaultRoot, backupRel) {
  return invoke('read_backup', { vaultRoot, backupRel })
}

/** 列出当前库的插件包清单和旧式平铺文件。 */
export function listPlugins(vaultRoot) {
  return invoke('list_plugins', { vaultRoot })
}

/** 校验包路径与清单，返回待确认的源码、授权范围和内容指纹。 */
export function readPlugin(vaultRoot, pluginRel, manifestRaw) {
  return invoke('read_plugin', { vaultRoot, pluginRel, manifestRaw })
}

/** 读图片字节返回 data: URL（src 相对当前 md 或绝对，限库内） */
export function readImageDataUri(vaultRoot, mdRel, src) {
  return invoke('read_image_data_uri', { vaultRoot, mdRel, src })
}

/** 远程图取字节回 data: URL（各平台系统网络栈：Windows URLDownloadToFileW / 其他系统 curl，不带 Referer，绕开图床防盗链） */
export function fetchRemoteImageDataUri(url) {
  return invoke('fetch_remote_image_data_uri', { url })
}

/** 把 data: URL 的图片字节写到指定绝对路径（图片右键「另存为」） */
export function saveImageDataUri(path, dataUri) {
  return invoke('save_image_from_data_uri', { path, dataUri })
}

/** 导出到库外任意路径（由系统保存对话框给出） */
export function exportFile(absPath, content) {
  return invoke('export_file', { args: { absPath, content } })
}

/** P2：知识图谱数据 {nodes:[{path,title}], edges:[{s,t,w}]} */
export function getGraphData(vaultRoot) {
  return invoke('get_graph_data', { vaultRoot })
}

// ==================== 批次 C：整站导出 ====================

/** 一次拿全库站点图：{ docs:[{rel,title}], wiki:[{from,target,to}] }（rel 用 / 分隔） */
export function buildSiteGraph(vaultRoot) {
  return invoke('build_site_graph', { vaultRoot })
}

/** 把被引用到的图片按相同相对路径镜像复制到输出目录 */
export function copyVaultAssets(vaultRoot, rels, outDir) {
  return invoke('copy_vault_assets', { vaultRoot, args: { rels, outDir } })
}

// ==================== 批次 E（子项目 L）：本地 Git（只读 + 本地写，无远程/认证）====================

/** 探测库根所在仓库（向上 discover）：{ isRepo, repoPath, branch, hasHead } */
export function gitOpen(vaultRoot) {
  return invoke('git_open', { vaultRoot })
}

/** 工作树/暂存/HEAD 差异列表：[{ path, kind, staged }]（封顶 1000） */
export function gitStatus(vaultRoot) {
  return invoke('git_status', { vaultRoot })
}

/** 提交历史：[{ id, idShort, summary, authorName, authorEmail, time }] */
export function gitLog(vaultRoot, limit) {
  return invoke('git_log', { vaultRoot, limit: limit == null ? null : limit })
}

/** 单文件统一 diff 文本。against='HEAD'（含未跟踪）或某 commit id */
export function gitDiffFile(vaultRoot, path, against) {
  return invoke('git_diff_file', { vaultRoot, args: { path, against } })
}

/** 读提交身份：{ name, email } | null */
export function gitConfigIdentity(vaultRoot) {
  return invoke('git_config_identity', { vaultRoot })
}

/** 初始化仓库（无 .gitignore 时写一份排除 .notelume-backup/）：返回 GitRepoInfo */
export function gitInit(vaultRoot) {
  return invoke('git_init', { vaultRoot })
}

/** 一键提交全部（git add -A + commit）：name/email 省略则读配置。返回 { id, idShort } */
export function gitCommitAll(vaultRoot, message, name, email) {
  return invoke('git_commit_all', {
    vaultRoot,
    args: { message, name: name || null, email: email || null },
  })
}

// ==================== 批次 E（子项目 R1）：Git 远程（认证 + 快进 pull，shell out 系统 git）====================
// 应用绝不接触/存储任何凭据——认证全交系统 git（凭据助手 / ssh-agent / GCM）。
// 仅 --ff-only 快进 pull，非快进/分叉由前端按 stderr 关键字识别并引导（冲突解决属 R3）。

/** 探测系统 git：返回版本串（如 "git version 2.45.0"）或 null（未安装 → 前端隐藏同步区）
 *  Phase 4 后推荐改用 gitRInfo()，本函数仅保留向后兼容。*/
export function gitRHave() {
  return invoke('git_r_have', {})
}

/** Phase 4 新增：上报当前引擎与系统 git 版本。返回：
 *  { engine: "system"|"builtin", gitVersion: string|null, builtinReady: boolean }
 *  前端徽标与错误引导分派需。*/
export function gitRInfo() {
  return invoke('git_r_info', {})
}

/** 列现有远端：[{ name, url }]（每个 remote 取 fetch URL） */
export function gitRRemoteList(vaultRoot) {
  return invoke('git_r_remote_list', { vaultRoot })
}

/** 添加远端：git remote add <name> <url> */
export function gitRRemoteAdd(vaultRoot, name, url) {
  return invoke('git_r_remote_add', { vaultRoot, args: { name, url } })
}

/** 改远端地址：git remote set-url <name> <url> */
export function gitRRemoteSetUrl(vaultRoot, name, url) {
  return invoke('git_r_remote_set_url', { vaultRoot, args: { name, url } })
}

/** git fetch --prune [remote|--all]（非交互）。成功 resolve 为 stderr（进度/警告），失败 reject 附 git 原文 */
export function gitRFetch(vaultRoot, remote) {
  return invoke('git_r_fetch', { vaultRoot, remote: remote || null })
}

/** 上游名（如 origin/main）；无上游 → null */
export function gitRUpstream(vaultRoot) {
  return invoke('git_r_upstream', { vaultRoot })
}

/** 领先/落后：{ ahead, behind, upstream } | null（无上游） */
export function gitRAheadBehind(vaultRoot) {
  return invoke('git_r_ahead_behind', { vaultRoot })
}

/** 快进 pull（git pull --ff-only）：成功 resolve 为摘要文本；非零退出 reject 附 stdout+stderr（供关键字判定） */
export function gitRPullFf(vaultRoot) {
  return invoke('git_r_pull_ff', { vaultRoot })
}

// ==================== macOS 系统菜单栏 ====================

/** 把前端算好的菜单 spec 交给 Rust 落成原生菜单并挂上菜单栏；失败 reject 附原生错误原文 */
export function setMacMenu(spec) {
  return invoke('set_mac_menu', { spec })
}

/** 界面语言上报：后端命令错误 / docx 警告 / git 结果 / 托盘菜单按这个语言取词。boot 与切换语言时各调一次 */
export function setUiLang(lang) {
  return invoke('set_ui_lang', { lang })
}

/** macOS 菜单栏状态图标：把「最近打开」列表（rel 路径数组）同步到状态栏「打开最近」子菜单；非 mac 为空操作 */
export function traySetRecent(paths) {
  return invoke('tray_set_recent', { paths })
}

/** 读取应用设置，缺失返回 null。损坏的文件不能被默认值覆盖。 */
export function readSettingsJson() {
  return invoke('read_settings_json', {})
}

/** Rust 在同一把锁下读取最新文档并按路径更新。 */
export function patchSettingsJson(changes) {
  return invoke('patch_settings_json', { changes })
}

/** 剪藏设置保存后停旧起新本地 HTTP 服务，返回 { running, port } */
export function clipServerApply(clip) {
  return invoke('clip_server_apply', { clip })
}

/** 查询剪藏服务运行态：{ running, port }（设置面板打开时拉一次） */
export function clipServerStatus() {
  return invoke('clip_server_status', {})
}

/** P5 §6.6：取走启动参数（[{ path, isDir }]，取后即清）；无参数返回 [] */
export function takeLaunchPaths() {
  return invoke('take_launch_paths', {})
}

/** 拖入文件夹：另开一个窗口将该文件夹作为知识库打开，resolve 新窗口标签 */
export function openVaultWindow(path) {
  return invoke('open_vault_window', { path })
}

/** 新窗口 boot 时取自己该开的库路径；非拖入另开的窗口返回 null */
export function takeWindowVault() {
  return invoke('take_window_vault', {})
}

/** R2 新增：推当前分支→ upstream。System 走 `git push`；Builtin 走 git2 Remote::push。
 *  setUpstream=true 走首次推送：推当前分支到远端同名分支并建立上游。
 *  失败 reject，附 `[code]msg` 前串（no_upstream / non_fast_forward / auth / network /
 *  hostkey_mismatch / host_unknown / git_error），同 handleRemoteErr 分派表。*/
export function gitRPush(vaultRoot, setUpstream = false) {
  return invoke('git_r_push', { vaultRoot, setUpstream })
}

/** 面板翻新：放弃一个文件的未提交改动（未跟踪删文件、已跟踪恢复 HEAD 版）。前端已弹确认框。 */
export function gitDiscard(vaultRoot, path) {
  return invoke('git_discard', { vaultRoot, path })
}

/** 本地 + 远端分支清单（[{name, current, remote}]，本地在前远端在后）。 */
export function gitRBranchList(vaultRoot) {
  return invoke('git_r_branch_list', { vaultRoot })
}

/** 检出分支或提交；remote=true 表示 refName 是远端分支短名（origin/main）。 */
export function gitRCheckout(vaultRoot, refName, remote = false) {
  return invoke('git_r_checkout', { vaultRoot, refName, remote })
}

/** 新建分支（起点=当前 HEAD）并检出。 */
export function gitRBranchCreate(vaultRoot, name) {
  return invoke('git_r_branch_create', { vaultRoot, name })
}

/** 还原一个提交（等价 git revert --no-edit）。 */
export function gitRRevert(vaultRoot, hash) {
  return invoke('git_r_revert', { vaultRoot, hash })
}

/** 一个提交改动的文件清单（[{path, kind}]，kind 为 A/M/D/R/T）。 */
export function gitRCommitFiles(vaultRoot, hash) {
  return invoke('git_r_commit_files', { vaultRoot, hash })

}

/** R3 新增：合并拉取（不带 --ff-only）。resolve 为 `MERGED\n…` 或 `CONFLICTS\n…`；
 *  其他失败 reject 附 `[code]msg` 前串。 */
export function gitRPullMerge(vaultRoot) {
  return invoke('git_r_pull_merge', { vaultRoot })
}

/** R3 新增：列当前冲突文件（相对路径数组）。 */
export function gitRConflictFiles(vaultRoot) {
  return invoke('git_r_conflict_files', { vaultRoot })
}

/** R3 新增：解决单个冲突文件。args = { path, side }，side 为 'ours' | 'theirs'。 */
export function gitRResolve(vaultRoot, args) {
  return invoke('git_r_resolve', { vaultRoot, args })
}

/** R3 新增：是否处于 merge-in-progress（resolve 为 bool）。 */
export function gitRMergeState(vaultRoot) {
  return invoke('git_r_merge_state', { vaultRoot })
}

/** R3 新增：中止合并，回到 pull 前状态。 */
export function gitRAbortMerge(vaultRoot) {
  return invoke('git_r_abort_merge', { vaultRoot })
}

/** R3 新增：提交合并（冲突全解后生成 merge commit）。args = { message }。 */
export function gitRCommitMerge(vaultRoot, args) {
  return invoke('git_r_commit_merge', { vaultRoot, args })
}

/** Phase 4 新增：一次性信任陌生 SSH 主机。args = { host, keyType, keyB64 }（同错误里 payload 的三段）。
 *  成功后下一拨 fetch/pull 会命中 known_hosts 直接放行。*/
export function gitRTrustHost(args) {
  return invoke('git_r_trust_host', { args })
}

/** 文件系统监听：开始监听库根目录变动（外部增删改），自动刷新树 */
export function startVaultWatcher(vaultRoot) {
  return invoke('start_vault_watcher', { vaultRoot })
}

/** 文件系统监听：停止监听 */
export function stopVaultWatcher() {
  return invoke('stop_vault_watcher', {})
}

// ==================== AI（OpenAI 兼容接口，流式经 Rust 代理） ====================

/** 发起流式对话。args = { reqId, messages:[{role,content}], baseUrl, apiKey, model, temperature? }。
 *  Rust 连 base_url/chat/completions 解析 SSE，增量经 nl:ai-event 推回；立即返回，事件驱动结果。 */
export function aiChatStream(args) {
  return invoke('ai_chat_stream', { args })
}

/** 中止仍在跑的流式请求（按 reqId）。任务不存在返回 false，无副作用 */
export function aiChatCancel(reqId) {
  return invoke('ai_chat_cancel', { reqId: reqId || '' })
}

/** 订阅 AI 流式事件：payload = { reqId, kind:'chunk'|'done'|'error', delta?, error? }。
 *  返回退订函数。纯网页预览（无 Tauri）时给空实现。 */
export function aiChatListen(handler) {
  if (!window.__TAURI_INTERNALS__) return Promise.resolve(() => {})
  return listen('nl:ai-event', (e) => handler(e.payload))
}

/** 扫描本机其它 AI 软件安装的技能（~/.claude/skills 等）：[{id,name,description,source,path,content}] */
export function aiSkillsScan() {
  return invoke('ai_skills_scan', {})
}

/** 拉取 OpenAI 兼容服务的模型列表（GET /models）：string[]（按名称升序） */
export function aiModelsList(baseUrl, apiKey) {
  return invoke('ai_models_list', { baseUrl, apiKey: apiKey || null })
}

/** 探测本机 Ollama：{ state: 'ready'|'no_models'|'stopped'|'missing', models: string[] }（四档含义见 ai-tasks.ollamaFlowFor） */

export function ollamaProbe() {
  return invoke('ollama_probe', {})
}

/** 起一个 Ollama 模型拉取（POST /api/pull）；进度走 nl:ollama-pull 事件，可经 aiChatCancel(reqId) 中止 */
export function ollamaPull(reqId, model) {
  return invoke('ollama_pull', { reqId, model })
}

/** 订阅拉取事件：payload = { reqId, model, kind:'progress'|'done'|'error', status?, completed?, total?, error? }。
 *  返回退订函数（异步订阅，用法与 aiChatListen 同口径）；纯网页预览无 Tauri 时给空实现。 */
export function ollamaPullListen(handler) {
  if (!window.__TAURI_INTERNALS__) return Promise.resolve(() => {})
  return listen('nl:ollama-pull', (e) => handler(e.payload))
}

// ==================== 语音输入（录音与识别都在 Rust 侧，voice.rs） ====================

/** 开始录音（Rust 用 cpal 采默认输入设备，绕开 WebView2 的麦克风权限）。失败抛可读错误 */
export function aiRecStart() {
  return invoke('ai_rec_start', {})
}

/** 停止录音：返回 WAV 临时文件路径（送 aiAsrTranscribe 用完即删） */
export function aiRecStop() {
  return invoke('ai_rec_stop', {})
}

/** 丢弃进行中的录音 */
export function aiRecCancel() {
  return invoke('ai_rec_cancel', {})
}

/** 上传 WAV 到服务商的 OpenAI 兼容 /audio/transcriptions，返回识别文本 */
export function aiAsrTranscribe(baseUrl, apiKey, model, wavPath) {
  return invoke('ai_asr_transcribe', { baseUrl, apiKey: apiKey || null, model, wavPath })
}

/** 启动 Windows 原生听写（WinRT SpeechRecognizer 持续识别）；结果经 nl:dictation 事件流回 */
export function aiDictationStart(reqId, lang) {
  return invoke('ai_dictation_start', { reqId, lang })
}

/** 停止原生听写 */
export function aiDictationStop() {
  return invoke('ai_dictation_stop', {})
}

/** 探测系统对指定语言（BCP-47）有没有可用的识别引擎（缺语言包回 false） */
export function aiDictationProbe(lang) {
  return invoke('ai_dictation_probe', { lang })
}

/** 订阅原生听写事件：payload = { reqId, kind:'hypothesis'|'result'|'end'|'error', text? }。
 *  事件广播到所有窗口，调用方按自己的 reqId 过滤。返回退订函数；纯网页给空实现。 */
export function aiDictationListen(handler) {
  if (!window.__TAURI_INTERNALS__) return Promise.resolve(() => {})
  return listen('nl:dictation', (e) => handler(e.payload))
}


/** 用系统默认浏览器打开 http(s) 链接 */
export function openUrl(url) {
  return invoke('open_url', { url })
}

/** AI 会话存档：有知识库存 <vault>/.notelume-ai/chats/，无库存系统 temp/notelume-ai-chats/ */
export function aiChatSave(vaultRoot, name, json) {
  return invoke('ai_chat_save', { vaultRoot: vaultRoot || null, name, json })
}

/** 读取 AI 会话存档；不存在回 null */
export function aiChatRead(vaultRoot, name) {
  return invoke('ai_chat_read', { vaultRoot: vaultRoot || null, name })
}
