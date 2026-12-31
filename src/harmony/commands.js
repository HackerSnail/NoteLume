// The only adapter between desktop command shapes and a Picker-authorized
// session. A virtual path never grants access. Rust rechecks the generation.
import { invoke as tauriInvoke } from '@tauri-apps/api/core'
export { Channel, Resource } from '@tauri-apps/api/core'
import { attachmentLink, base64ToBytes, pastedImageName } from '../attachments.js'
import { msg, seedNotes } from './messages.js'
import { NotebookIndex, relativeTo, treeOf } from './notebook.js'
import { publish } from './events.js'
import { createAiTransport, migrateCredentials } from './ai.js'
import { syncGit } from './git-sync.js'

let call = tauriInvoke
export const native = !!window.__TAURI_INTERNALS__
let vault, index, watcher, fingerprint = '', indexing
let canvases = new Map()
export const root = () => vault?.root
export const local = () => vault?.session.vaultId === 'scratch'
export const activeVault = () => vault
export const canvasRevision = path => canvases.get(path)
export const privateDaily = 'notelume://daily'
export const system = (action, args = {}) => call('harmony_system', { action, args })
export async function writeClipboardText(content) {
  if (!native) return navigator.clipboard.writeText(content)
  if (!content || document.hidden) throw new Error(msg('cancelled'))
  try { await system('copyText', { content }) }
  catch (code) { throw new Error(explain(code)) }
}
export const dirName = path => path.split('/').slice(0, -1).join('/')
const combine = (...pieces) => pieces.filter(Boolean).join('/')
export const aiRequest = async (current, request) => {
  if (!native) throw 'preview'
  if (request.op !== 'cancel') assertActive(current)
  try {
    return await call('harmony_ai', { session: current.session, request })
  } catch (reason) {
    if (reason === 'permission_lost' && current === vault) loseAccess(current)
    throw reason
  }
}
export const ai = createAiTransport({
  active: activeVault, send: aiRequest, explain, publish: event => publish('nl:ai-event', event),
  publishPull: event => publish('nl:ollama-pull', event),
})

export function explain(reason) {
  const code = String(reason?.message || reason)
  if (code.startsWith('ai_') || code.startsWith('archive_') || code.startsWith('clip_') || code.startsWith('qd_') || code === 'cancelled') return msg(code)
  if (code.startsWith('git_') || code.startsWith('image_')) return msg(code)
  if (code === 'busy') return msg('save_busy')
  if (['backup', 'uncertain', 'operation', 'unavailable', 'clipboard_error', 'clipboard_large'].includes(code)) return msg(code)
  if (['bridge', 'io', 'permission_lost', 'unsupported', 'stale', 'conflict', 'not_found', 'exists',
    'escape', 'encoding', 'too_large', 'draft_conflict', 'storage', 'preview', 'wrong_vault'].includes(code)) return msg(code)
  return code
}

function activate(data) {
  ai.cancelAll()
  stopWatch()
  const id = data.session.vaultId
  const name = id === 'scratch' ? 'NoteLume' : data.name.replace(/[/\\:]/g, '_')
  // Re-granting a folder must keep the old conditional write baseline of
  // an open board. Never rebase an unsaved board to the new on-disk bytes.
  if (id !== vault?.session.vaultId) canvases = new Map()
  vault = { ...data, root: id === 'scratch' ? '/NoteLume' : combine('/NoteLume', id, name) }
  index = new NotebookIndex(vault.root)
  fingerprint = ''
  indexing = null
  publish('nl:grant-changed', {})
  return vault.root
}

export async function initialize() {
  if (!native) {
    // Never silently divert writes to web storage in a packaged app.
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) throw new Error(msg('bridge'))
    call = (await import('./preview.js')).preview
  }
  document.documentElement.dataset.device = await call('harmony_info')
  const saved = await call('open_vault', { action: 'resume' })
  activate(saved || await call('open_scratch', { seed: seedNotes() }))
}

export async function switchVault(action, allowOnce) {
  if (!native && action === 'select') throw new Error(msg('preview'))
  try {
    ai.cancelAll()
    if (action === 'disconnect' || action === 'scratch') {
      if (action === 'disconnect') await call('open_vault', { action })
      return activate(await call('open_scratch', { seed: seedNotes() }))
    }
    const data = await call('open_vault', { action })
    if (data) return activate(data)
  } catch (e) {
    if (e === 'temporary_available' && (action === 'select' || action === 'reconnect')) {
      return switchVault(await allowOnce?.() ? 'once' : 'cancel')
    }
    if (e !== 'cancelled') throw new Error(explain(e))
  }
  return null
}

function assertActive(current) {
  if (!current || vault !== current) throw 'stale'
  if (current.revoked) throw 'permission_lost'
}

// A second Picker grant for the same path is still a new session. Capture
// the actual grant while an importer is waiting for its review dialog.
export function captureAccess(current = vault) {
  return () => {
    try { assertActive(current) }
    catch (code) { throw Object.assign(new Error(explain(code)), { code }) }
  }
}

function loseAccess(current) {
  if (current !== vault || !current || current.revoked) return
  current.revoked = true
  stopWatch()
  indexing = null
  index = new NotebookIndex(current.root)
  ai.cancelAll()
  publish('nl:access-lost', {})
}
async function scoped(current, command, args = {}) {
  assertActive(current)
  let result
  try { result = await call(command, { ...args, session: current.session }) }
  catch (reason) {
    if (reason === 'permission_lost') loseAccess(current)
    throw reason
  }
  assertActive(current)
  return result
}
const files = (action, args = {}, current = vault) => scoped(current, 'vault_files', { request: { action, ...args } })
export const archiveStep = (current, id, step) => scoped(current, 'export_archive', { id, step })
export const saveHtml = (current, id, html) => scoped(current, 'export_html', { id, html })
export const savePdf = (current, name, landscape) => scoped(current, 'export_pdf', { name, landscape })
export const printImage = (current, path) => files('readImage', { path }, current)
export function clipDocuments(current) {
  assertActive(current)
  return index.docs.values()
}
export const vaultEntries = current => files('entries', {}, current)
export const clipInbox = (current, request) => scoped(current, 'clip_inbox', { request })
export async function commitClip(current, id, { clip, linked }) {
  const path = await scoped(current, 'commit_clip', { clip, id })
  index.add(path, clip.content)
  index.rebuild()
  publish('nl:vault-changed', { vaultRoot: current.root, kind: 'clip', path })
  publish('nl:clip-saved', { vaultRoot: current.root, path, linked })
  return path
}
const snapshot = (current, action, path, content) => scoped(current, 'note_history', { action, path, content })
const read = (current, rel) => scoped(current, 'read_md_file', { rel })

function signature(entries) {
  return entries.map(e => e.path + '\0' + (e.stamp || '')).sort().join('\n')
}
async function scan(current) {
  const entries = await files('entries', {}, current)
  fingerprint = signature(entries)
  return entries
}

function buildIndex(current) {
  const next = new NotebookIndex(current.root)
  const job = { next }
  current.indexFailed = false
  indexing = job
  job.done = readIndex(current, job).catch(reason => {
    // A failed refresh must not make the previous set of names searchable
    // again. A superseded read, on the other hand, no longer owns the index.
    if (indexing !== job || current !== vault) return
    index = new NotebookIndex(current.root)
    current.indexFailed = true
    throw reason
  }).finally(() => {
    if (indexing === job) indexing = null
  })
  return job.done
}

async function readIndex(current, job) {
  const { next } = job
  const pending = (await scan(current)).filter(e => e.fileKind === 'md').map(e => e.path)
  let position = 0
  while (position < pending.length) {
    if (indexing !== job) return
    const batch = await files('batch', { paths: pending.slice(position, position + 48) }, current)
    if (indexing !== job) return
    if (!Array.isArray(batch) || !batch.length || batch.length > 48) throw 'io'
    for (const doc of batch) {
      if (!doc || doc.path !== pending[position++] || (doc.content !== null && typeof doc.content !== 'string')) throw 'io'
      next.add(doc.path, doc.content)
    }
  }
  if (indexing !== job || current !== vault) return
  next.rebuild()
  index = next
  return index.query('get_index_status', {})
}

// A full export cannot depend on whichever search index was ready at click
// time. Read a complete snapshot and reject unreadable or concurrently edited
// documents instead of silently dropping them from the archive.
export async function exportSnapshot(current, cancelled = () => false, includeDocs = true) {
  const entries = await files('entries', {}, current)
  const pending = includeDocs ? entries.filter(e => e.fileKind === 'md').map(e => e.path) : []
  const docs = new NotebookIndex(current.root)
  let position = 0
  while (position < pending.length) {
    if (cancelled()) throw 'cancelled'
    const batch = await files('batch', { paths: pending.slice(position, position + 48) }, current)
    if (!batch.length) throw 'io'
    for (const item of batch) {
      if (item.path !== pending[position++] || typeof item.content !== 'string') throw 'encoding'
      docs.add(item.path, item.content)
    }
  }
  docs.rebuild()
  return {
    graph: docs.query('build_site_graph', {}),
    entries,
    read: path => {
      const note = docs.docs.get(path)
      if (!note) throw 'not_found'
      return note.content
    },
    async verify() {
      const relevant = items => includeDocs ? items : items.filter(e => e.fileKind === 'image')
      if (signature(relevant(entries)) !== signature(relevant(await files('entries', {}, current)))) throw 'conflict'
    },
  }
}

function stopWatch() {
  if (watcher) {
    clearInterval(watcher.timer)
    window.removeEventListener('focus', watcher.check)
    watcher = null
  }
}

function startWatch(current) {
  stopWatch()
  let active = false
  async function check() {
    if (document.hidden || active || current !== vault) return
    active = true
    try {
      const last = fingerprint
      const entries = await files('entries', {}, current)
      if (current !== vault || fingerprint !== last || watcher?.check !== check) return
      const next = signature(entries)
      if (next !== last) {
        fingerprint = next
        publish('nl:vault-changed', { vaultRoot: current.root, kind: 'refresh' })
      }
    } catch (reason) {
      if (reason === 'permission_lost') loseAccess(current)
    } finally { active = false }
  }
  watcher = { check, timer: local() ? null : setInterval(check, 4500) }
  window.addEventListener('focus', check)
}

async function readDoc(current, path) {
  if (/\.canvas$/i.test(path)) {
    return (await files('readCanvas', { path }, current)).content
  }
  return (await read(current, path)).text
}

// An attachment scan, AI context read, or a cancelled tab switch must never
// replace the version that protects the open board from external edits.
export async function readCanvasForEdit(vaultRoot, path) {
  const current = vault
  if (!current || current.root !== vaultRoot) throw new Error(explain('stale'))
  const { content, revision } = await invoke('peek_canvas', { vaultRoot, path })
  return {
    content,
    accept() {
      captureAccess(current)()
      canvases.set(path, revision)
    },
  }
}

async function create(current, path, content) {
  if (!/\.(md|markdown)$/i.test(path)) path += '.md'
  if (dirName(path)) await files('mkdir', { path: dirName(path) }, current)
  await scoped(current, 'write_md_file', {
    input: { rel: path, text: content, expectedDiskVersion: null, editVersion: 0 },
  })
  notifyCreated(current)
  return path
}

function notifyCreated(current) {
  // The recovery dialog creates a copy without requesting a tree refresh.
  // Local drafts have no external watcher. Coalesce with regular New File.
  const before = fingerprint
  setTimeout(() => {
    if (vault === current && fingerprint === before) {
      publish('nl:vault-changed', { vaultRoot: current.root, kind: 'create' })
    }
  }, 180)
}

const indexOps = new Set(['get_index_status', 'query_outgoing', 'query_backlinks', 'get_doc_info',
  'list_all_tags', 'query_tag', 'search_vault', 'get_graph_data', 'resolve_wiki_link',
  'update_index_doc', 'remove_index_doc'])
const shared = new Set(['read_settings_json', 'patch_settings_json', 'set_ui_lang', 'md_to_pm_json',
  'write_note_draft', 'finish_note_draft', 'read_note_draft', 'forget_note_draft', 'list_note_drafts'])

// Pre-0.3.4 Harmony builds used path-keyed drafts. Present those versions in
// the same recovery dialog and require the exact token for manual removal.
async function drafts(cmd, args, current) {
  if (cmd === 'list_note_drafts') {
    const result = await call(cmd, args)
    for (const path of current?.drafts || []) {
      try {
        const draft = await scoped(current, 'read_draft', { rel: path })
        if (draft) result.items.push({ id: 'legacy/' + current.session.vaultId + '/' + path,
          vaultRoot: current.root, path, token: draft.revision, updatedAt: 0 })
      } catch { result.unreadable++ }
    }
    return result
  }
  if (!args.id?.startsWith('legacy/')) return call(cmd, args)
  const prefix = 'legacy/' + current.session.vaultId + '/'
  if (!args.id.startsWith(prefix)) throw 'stale'
  const path = args.id.slice(prefix.length)
  const d = await scoped(current, 'read_draft', { rel: path })
  if (!d || d.revision !== args.token) throw 'draft_conflict'
  if (cmd === 'forget_note_draft') return scoped(current, 'update_draft', { rel: path, expected: args.token, draft: null })
  return { id: args.id, vaultRoot: current.root, path, baseRevision: d.base, content: d.text, updatedAt: 0 }
}

async function dispatch(cmd, a) {
  const current = vault
  if (cmd === 'open_daily_note' || cmd === 'save_daily_note') {
    const shared = a.vaultRoot === privateDaily
    if (!shared && a.vaultRoot !== current.root) throw 'stale'
    const request = cmd === 'open_daily_note'
      ? { action: 'openDaily', path: a.path, seed: a.seed }
      : { action: 'saveDaily', path: a.path, expected: a.expected, content: a.content }
    const result = await scoped(current, shared ? 'private_daily' : 'vault_files', { request })
    if (result !== false && (!shared || local())) {
      publish('nl:vault-changed', { vaultRoot: current.root, kind: 'daily', path: (shared ? 'Daily/' : '') + a.path })
    }
    return result
  }
  if (a.vaultRoot && current?.root !== a.vaultRoot) throw 'stale'
  if (['list_note_drafts', 'read_note_draft', 'forget_note_draft'].includes(cmd)) return drafts(cmd, a, current)
  if (cmd === 'read_settings_json' && native) {
    const doc = await call(cmd, a)
    // Upgrade any keys entered before the native AI bridge existed. New
    // settings can contain only host-bound references, including patches.
    return migrateCredentials(doc, request => aiRequest(current, request), changes => call('patch_settings_json', { changes }))
  }
  if (shared.has(cmd)) return call(cmd, a)
  if (cmd === 'qd_eval') {
    if (!native || current?.revoked || !current) return call(cmd, { md: a.md, session: null, dir: null })
    let dir = null
    if (a.docDir) {
      if (a.docDir !== current.root && !a.docDir.startsWith(current.root + '/')) throw 'stale'
      dir = a.docDir.slice(current.root.length + 1)
    }
    return scoped(current, cmd, { md: a.md, dir })
  }
  if (cmd === 'ai_chat_cancel') return ai.cancel(a.reqId)
  if (cmd !== 'stop_vault_watcher') assertActive(current)
  if (cmd === 'build_site_graph') return (await exportSnapshot(current)).graph
  if (indexOps.has(cmd)) {
    if (cmd === 'get_index_status' && indexing) return { vaultRoot: current.root, ready: false, docs: indexing.next.docs.size }
    if (current.indexFailed) {
      if (cmd === 'get_index_status') return { vaultRoot: current.root, ready: false, docs: 0, failed: true }
      // Even a successful save only accounts for one file. Keep the failed
      // status until a complete rescan replaces it.
      if (cmd === 'update_index_doc' || cmd === 'remove_index_doc') return
      throw 'io'
    }
    // A click can arrive before the final batch or during a rescan. An empty
    // old index must never offer to create an existing note in another folder.
    if (cmd === 'resolve_wiki_link') {
      while (indexing) {
        await indexing.done
        assertActive(current)
      }
      if (!index.ready) throw 'io'
    }
    const edit = cmd === 'update_index_doc' || cmd === 'remove_index_doc'
    if (indexing && edit) {
      // Re-scan after edits that overlap a batched read.
      void buildIndex(current).catch(() => {})
      return
    }
    const result = index.query(cmd, a)
    if (edit) publish('nl:index-updated', {})
    return result
  }
  const { args, path } = a
  if (cmd.startsWith('git_') && cmd !== 'git_r_have' && cmd !== 'git_r_info' && a.vaultRoot !== current.root) throw 'stale'
  switch (cmd) {
    case 'reveal_in_folder':
      assertActive(current)
      if (typeof a.rel !== 'string') throw 'escape'
      publish('nl:locate', { rel: a.rel, vault: current })
      return
    case 'pick_nearby': return scoped(current, cmd, { rel: a.rel })
    case 'qd_package_install': return scoped(current, cmd, { reference: a.reference })
    case 'qd_vault_files': {
      current.qdFiles = await scoped(current, cmd, { enabled: a.enabled === true })
      publish('nl:qd-access', {})
      return current.qdFiles
    }
    case 'scan_vault': return treeOf(await scan(current))
    case 'scan_attachment_files': return (await scan(current)).filter(e => e.type === 'file')
    case 'read_md_file': return readDoc(current, path)
    // A recovery preview must never advance the active board's write precondition.
    case 'peek_canvas': return files('readCanvas', { path }, current)
    case 'read_note_with_version': {
      const file = await read(current, path)
      return { rootId: current.session.vaultId, content: file.text, revision: file.diskVersion }
    }
    case 'save_note_if_current': return scoped(current, cmd, { args })
    case 'create_md_file': return create(current, args.path, args.content || '')
    case 'create_canvas': case 'write_md_file': {
      if (!/\.canvas$/i.test(path)) throw 'operation'
      const expected = cmd === 'create_canvas' ? null : canvases.get(path)
      if (expected === undefined) throw 'conflict'
      const revision = await files('writeCanvas', { path, content: a.content, expected }, current)
      canvases.set(path, revision)
      if (cmd === 'create_canvas') notifyCreated(current)
      return revision
    }
    case 'create_dir': return files('mkdir', { path })
    case 'rename_item': {
      await files('rename', { from: a.from, to: a.to }, current)
      for (const [old, version] of [...canvases]) {
        if (old === a.from || old.startsWith(a.from + '/')) {
          canvases.delete(old)
          canvases.set(a.to + old.slice(a.from.length), version)
        }
      }
      return
    }
    case 'delete_file': case 'trash_attachment':
      return files('trash', { path, stamp: a.stamp, folder: !!a.folder })
    case 'list_trash': return files('listTrash')
    case 'restore_trash': {
      const target = await files('restoreTrash', { path, id: a.id, stamp: a.stamp, name: a.name }, current)
      publish('nl:vault-changed', { vaultRoot: current.root, kind: 'restore', path: target || path })
      return target || path
    }
    case 'file_metadata': return files('metadata', { path })
    case 'backup_write': return snapshot(current, 'write', args.path, args.content)
    case 'list_backups': return snapshot(current, 'list', a.docRel)
    case 'read_backup': return snapshot(current, 'read', a.backupRel)
    case 'rebuild_index': return buildIndex(current)
    case 'start_vault_watcher': return startWatch(current)
    case 'stop_vault_watcher': return stopWatch()
    case 'doc_preview': return (await readDoc(current, path)).slice(0, a.maxChars)
    case 'read_image_data_uri': {
      const raw = a.src.split(/[?#]/)[0]
      let src
      try { src = decodeURIComponent(raw) } catch { src = raw }
      const rel = relativeTo(a.mdRel || '', src)
      if (!rel) throw 'escape'
      return files('readImage', { path: rel })
    }
    case 'import_vault_file': {
      if (!args.name || /[\\/]/.test(args.name)) throw 'escape'
      return files('import', { path: combine(args.destDirRel, args.name), data: args.dataBase64 })
    }
    case 'save_image_bytes': {
      const name = pastedImageName(base64ToBytes(args.dataBase64), args.ext)
      const path = combine(dirName(a.mdRel), 'assets', name)
      return attachmentLink(a.mdRel, await files('import', { path, data: args.dataBase64 }))
    }
    case 'open_url': case 'open_external_url': return system('url', { url: a.url })
    case 'docx_preview': return call('preview_word', { args })
    case 'docx_commit':
      if (args.vaultRoot !== current.root) throw 'stale'
      return scoped(current, cmd, { args })
    case 'export_docx':
      if (args.vaultRoot !== current.root) throw 'stale'
      return scoped(current, cmd, { ir: args.ir, ticket: args.outPath })
    case 'export_file': return system('export', { ticket: args.absPath, content: args.content })
    case 'fetch_remote_image_data_uri':
    case 'save_image_from_data_uri':
    case 'copy_image_data_uri': {
      if (!native) throw 'preview'
      if (cmd === 'fetch_remote_image_data_uri') return scoped(current, cmd, { url: a.url })
      if (cmd === 'save_image_from_data_uri' && !path) throw 'operation'
      return scoped(current, 'image_output', { dataUri: a.dataUri, ticket: cmd === 'save_image_from_data_uri' ? path : null })
    }
    case 'desktop_update_blocked': return false // UIAbility is a singleton. Updates use AppGalleryKit.
    case 'take_launch_paths': return []
    case 'sync_shortcut_name': case 'tray_set_recent': return // Managed by the launcher.
    case 'list_plugins': return native ? files('listPlugins', {}, current) : { packages: [], legacyFlat: [] }
    case 'read_plugin': return files('readPlugin', { path: a.pluginRel, manifest: a.manifestRaw }, current)
    case 'git_r_have': return null
    case 'git_r_info': return { engine: 'builtin', builtinReady: native, gitVersion: null }
    case 'git_r_fetch': case 'git_r_pull_ff': case 'git_r_push': case 'git_r_pull_merge': {
      if (!native) throw 'preview'
      const operation = { git_r_fetch: 'fetch', git_r_pull_ff: 'pull', git_r_push: 'push', git_r_pull_merge: 'merge' }[cmd]
      return syncGit({ operation, remote: a.remote, vault: local() ? msg('scratch') : current.name, explain,
        send: (command, payload) => scoped(current, command, payload) })
    }
    case 'git_r_remote_list': case 'git_r_remote_add': case 'git_r_remote_set_url':
    case 'git_r_upstream': case 'git_r_ahead_behind':
    case 'git_open': case 'git_init': case 'git_log': case 'git_status': case 'git_diff_file':
    case 'git_config_identity': case 'git_commit_all': case 'git_r_commit_files': case 'git_r_merge_state':
    case 'git_r_branch_list': case 'git_r_branch_create': case 'git_r_checkout': case 'git_r_revert':
    case 'git_discard': {
      if (!native) throw 'preview'
      const result = await scoped(current, 'local_git', { action: cmd, args: args || a })
      if (cmd === 'git_open' || cmd === 'git_init') {
        return { ...result, repoPath: result.isRepo ? current.root : null }
      }
      if (['git_r_checkout', 'git_r_revert', 'git_discard'].includes(cmd)) {
        publish('nl:vault-changed', { vaultRoot: current.root, kind: 'git' })
      }
      return result
    }
    case 'ollama_probe': return ai.probe()
    case 'ollama_pull': return ai.pull(a)
    case 'ai_models_list': return ai.models(a)
    case 'ai_chat_stream': {
      if (!native) throw 'preview'
      if (!current.aiEndpoint || args.baseUrl !== current.aiEndpoint || (args.apiKey || '') !== current.aiKey) throw 'ai_consent'
      return ai.chat(args)
    }
    case 'ai_skills_scan': return []
    case 'ai_chat_read': case 'ai_chat_save':
      return scoped(current, 'chat_archive', { name: a.name, data: a.json })
    default: throw 'unavailable'
  }
}

export async function invoke(cmd, args = {}) {
  const current = vault
  try { return await dispatch(cmd, args || {}) }
  catch (reason) {
    if (reason === 'permission_lost') loseAccess(current)
    const error = new Error(explain(reason))
    if (typeof reason === 'string') error.code = reason
    throw error
  }
}
