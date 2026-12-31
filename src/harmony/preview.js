// Browser-only preview for viewport and interaction tests. This is imported
// exclusively on loopback when there is no Tauri runtime.
const key = 'notelume.preview.v2'
const get = () => JSON.parse(localStorage.getItem(key) || 'null')
const save = data => localStorage.setItem(key, JSON.stringify(data))
const sha = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
  byte => byte.toString(16).padStart(2, '0')).join('')
const active = new Set()
const session = { vaultId: 'scratch', generation: 1 }
const time = () => Date.now()
const entry = (text, name) => ({ text, name, modified: time() })
const below = (name, path) => name === path || name.startsWith(path + '/')
const occupied = (data, path) => data.docs.some(d => below(d.name, path)) ||
  data.folders.some(folder => below(folder, path)) || Object.keys(data.images || {}).some(name => below(name, path))
const moveImages = (images, move) => Object.fromEntries(Object.entries(images || {}).map(([name, bytes]) => [move(name), bytes]))
function find(data, rel) {
  const file = data.docs.find(d => d.name === rel)
  if (!file) throw 'not_found'
  return file
}
function addSnapshot(data, path, content, previous) {
  const name = new Date().toTimeString().slice(0, 8).replaceAll(':', '-') + '-' + crypto.randomUUID() + '.md'
  const item = { rel: path, content, name, day: new Date().toISOString().slice(0, 10), path: 'history/' + name,
    legacy: false, previous }
  if (previous) data.history = data.history.filter(item => item.rel !== path || !item.previous)
  data.history.unshift(item)
  save(data)
  return item.path
}
let queue = Promise.resolve()
export function preview(cmd, args = {}) {
  const result = queue.then(() => handle(cmd, args))
  queue = result.catch(() => {})
  return result
}
async function handle(cmd, a) {
  const data = get()
  switch (cmd) {
    case 'harmony_info': return 'preview'
    case 'open_vault': return null
    case 'open_scratch': {
      const state = data || { docs: a.seed.map(([name, text]) => entry(text, name)), folders: [], history: [], drafts: [] }
      if (!data) save(state)
      return { session, files: state.docs.map(d => d.name), drafts: [] }
    }
    case 'read_md_file': {
      const file = find(data, a.rel)
      return { text: file.text, diskVersion: await sha(file.text) }
    }
    case 'write_md_file': {
      if (occupied(data, a.input.rel)) throw 'exists'
      data.docs.push(entry(a.input.text, a.input.rel))
      save(data)
      return { diskVersion: await sha(a.input.text) }
    }
    case 'commit_clip': {
      const { path, assets, content } = a.clip
      const folder = path.slice(0, path.lastIndexOf('/'))
      if (a.id != null || !folder || !path.endsWith('.md') || path.split('/').some(p => !p || p.startsWith('.'))) throw 'escape'
      let dest = path
      for (let n = 2; occupied(data, dest); n++) {
        dest = path.slice(0, -3) + '-' + n + '.md'
      }
      data.images ??= {}
      for (const image of assets) {
        const key = folder + '/assets/' + image.name
        if (data.images[key] && data.images[key] !== image.data) throw 'conflict'
        data.images[key] = image.data
      }
      if (!data.folders.includes(folder)) data.folders.push(folder)
      if (assets.length && !data.folders.includes(folder + '/assets')) data.folders.push(folder + '/assets')
      data.docs.push(entry(content, dest))
      save(data)
      return dest
    }
    case 'save_note_if_current': {
      const { path, expected, content, mode, rootId } = a.args
      if (rootId !== session.vaultId) throw 'stale'
      const file = data.docs.find(d => d.name === path)
      const current = file ? await sha(file.text) : null
      if (file && expected && file.text === content) return { status: 'saved', revision: current }
      if (current !== expected) return { status: 'conflict', current }
      if (file) {
        if (mode === 'replace') addSnapshot(data, path, file.text, false)
        addSnapshot(data, path, file.text, true)
        Object.assign(file, entry(content, path))
      } else data.docs.push(entry(content, path))
      save(data)
      return { status: 'saved', revision: await sha(content) }
    }
    case 'write_note_draft': {
      const { draft, attempt } = a
      const old = data.drafts.find(d => d.id === draft.id)
      if (old && !active.has(draft.id)) throw 'draft_conflict'
      const operation = attempt && { id: attempt.id, rootId: attempt.rootId, expected: attempt.expected,
        targetRevision: await sha(attempt.replacement ?? draft.content) }
      const record = { ...draft, operation, updatedAt: time() }
      if (old) Object.assign(old, record)
      else data.drafts.unshift(record)
      save(data)
      active.add(draft.id)
      return record.updatedAt
    }
    case 'finish_note_draft':
      if (active.delete(a.id) && !a.keep) {
        data.drafts = data.drafts.filter(d => d.id !== a.id)
        save(data)
      }
      return
    case 'list_note_drafts': {
      const items = await Promise.all(data.drafts.filter(d => !active.has(d.id)).map(async d => ({
        id: d.id, path: d.path, vaultRoot: d.vaultRoot, updatedAt: d.updatedAt, token: await sha(JSON.stringify(d)),
      })))
      return { items, unreadable: 0 }
    }
    case 'read_note_draft': case 'forget_note_draft': {
      const d = data.drafts.find(d => d.id === a.id)
      if (!d || active.has(d.id) || await sha(JSON.stringify(d)) !== a.token) throw 'draft_conflict'
      if (cmd === 'forget_note_draft') {
        data.drafts.splice(data.drafts.indexOf(d), 1)
        save(data)
      }
      return d
    }
    case 'note_history':
      if (a.action === 'list') return data.history.filter(h => h.rel === a.path)
      if (a.action === 'read') return data.history.find(h => h.path === a.path)?.content
      return addSnapshot(data, a.path, a.content, false)
    case 'private_daily':
    case 'vault_files': {
      if (cmd === 'private_daily') {
        const { action, path } = a.request
        if (!['openDaily', 'saveDaily'].includes(action)) throw 'operation'
        if (!/^[^./\\:][^/\\:]*\.(md|markdown)$/i.test(path)) throw 'escape'
        a = { ...a, request: { ...a.request, path: 'Daily/' + path } }
      }
      const { action, paths, path, from, to, content, expected } = a.request
      switch (action) {
        case 'readImage': {
          const value = data.images?.[path]
          if (!value) throw 'not_found'
          return 'data:image/' + path.split('.').at(-1).toLowerCase().replace(/^jpg$/, 'jpeg') + ';base64,' + value
        }
        case 'openDaily': {
          const old = data.docs.find(d => d.name === path)
          if (old) return old.text
          if (cmd === 'private_daily' && !data.folders.includes('Daily')) data.folders.push('Daily')
          data.docs.push(entry(a.request.seed, path))
          save(data)
          return a.request.seed
        }
        case 'saveDaily': {
          const old = data.docs.find(d => d.name === path)
          if (!old || (old.text !== expected && old.text !== content)) return false
          if (content !== old.text) addSnapshot(data, path, old.text, true)
          Object.assign(old, entry(content, path))
          save(data)
          return true
        }
        case 'entries': return [...data.folders.map(path => ({ type: 'folder', path })),
          ...data.docs.map(d => ({ type: 'file', fileKind: /\.canvas$/i.test(d.name) ? 'canvas' : 'md',
            path: d.name, stamp: String(d.modified) })),
          ...await Promise.all(Object.entries(data.images || {}).map(async ([path, bytes]) =>
            ({ path, type: 'file', fileKind: 'image', stamp: await sha(bytes) })))]
        case 'batch': return paths.map(path => ({ path, content: find(data, path).text }))
        case 'metadata': return { modified: find(data, path).modified }
        case 'mkdir': if (!data.folders.includes(path)) data.folders.push(path); save(data); return
        case 'rename': {
          if (occupied(data, to)) throw 'exists'
          if (below(to, from)) throw 'escape'
          const move = n => n === from || n.startsWith(from + '/') ? to + n.slice(from.length) : n
          data.folders = data.folders.map(move)
          for (const d of data.docs) d.name = move(d.name)
          data.images = moveImages(data.images, move)
          save(data)
          return
        }
        case 'trash': {
          const folder = !!a.request.folder
          const matches = n => n === path || (folder && n.startsWith(path + '/'))
          const image = Object.hasOwn(data.images || {}, path)
          if (folder ? !data.folders.includes(path) : !image && !data.docs.some(d => d.name === path)) throw 'not_found'
          if (image && a.request.stamp !== await sha(data.images[path])) throw 'conflict'
          const id = crypto.randomUUID()
          const item = { id, stamp: id, time: time(), path, folder }
          data.trash ??= []
          const images = Object.fromEntries(Object.entries(data.images || {}).filter(([name]) => matches(name)))
          data.trash.unshift({ item, images, docs: data.docs.filter(d => matches(d.name)), folders: data.folders.filter(matches) })
          for (const name of Object.keys(images)) delete data.images[name]
          data.docs = data.docs.filter(d => !matches(d.name))
          data.folders = data.folders.filter(n => !matches(n))
          save(data)
          return
        }
        case 'listTrash': return (data.trash || []).map(e => e.item)
        case 'restoreTrash': {
          const found = data.trash?.find(({ item }) => item.path === path && item.id === a.request.id && item.stamp === a.request.stamp)
          if (!found) throw 'conflict'
          const leaf = path.split('/').at(-1)
          const name = a.request.name ?? leaf
          if (!name || typeof name !== 'string' || /^[.]|[\\\/:\p{Cc}]/u.test(name) || new TextEncoder().encode(name).length > 255) throw 'escape'
          if (!found.item.folder && !name.toLowerCase().endsWith(leaf.slice(leaf.lastIndexOf('.')).toLowerCase())) throw 'unsupported'
          const target = path.slice(0, -leaf.length) + name
          if (new TextEncoder().encode(target).length > 4096) throw 'escape'
          if (occupied(data, target)) throw 'exists'
          const move = original => target + original.slice(path.length)
          data.docs.push(...found.docs.map(d => ({ ...d, name: move(d.name) })))
          data.folders.push(...found.folders.map(move))
          data.images = { ...data.images, ...moveImages(found.images, move) }
          data.trash.splice(data.trash.indexOf(found), 1)
          save(data)
          return target
        }
        case 'readCanvas': return { content: find(data, path).text, revision: await sha(find(data, path).text) }
        case 'writeCanvas': {
          const old = data.docs.find(d => d.name === path)
          if ((old ? await sha(old.text) : null) !== expected) throw 'conflict'
          if (old) Object.assign(old, entry(content, path))
          else data.docs.push(entry(content, path))
          save(data)
          return sha(content)
        }
      }
      throw 'preview'
    }
    case 'chat_archive': {
      if (a.data != null) localStorage.setItem('preview.chat.' + a.name, a.data)
      return localStorage.getItem('preview.chat.' + a.name)
    }
    case 'harmony_system':
      if (a.action === 'takeDocument') return null
      throw 'unsupported'
    default: throw 'preview'
  }
}
