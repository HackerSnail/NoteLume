import { isMdDocName, stripMarkdownExtension } from '../doc-name.js'

export const stem = rel => stripMarkdownExtension(rel.split('/').at(-1))
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export function treeOf(entries) {
  const root = { children: [] }
  const folders = new Map([['', root]])
  const ensure = path => {
    if (folders.has(path)) return folders.get(path)
    const parts = path.split('/'), name = parts.pop()
    const node = { name, path, type: 'folder', children: [] }
    folders.set(path, node)
    ensure(parts.join('/')).children.push(node)
    return node
  }
  for (const item of entries) {
    if (item.type === 'folder') { ensure(item.path); continue }
    const parts = item.path.split('/'), name = parts.pop()
    ensure(parts.join('/')).children.push({ ...item, name, children: null })
  }
  for (const { children } of folders.values()) children.sort((a, b) =>
    a.type === b.type ? byName.compare(a.name, b.name) : a.type === 'folder' ? -1 : 1)
  return root.children
}

export function relativeTo(from, target) {
  const dirs = target.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const part of target.replaceAll('\\', '/').split('/')) {
    if (part === '..') {
      if (!dirs.length) return null
      dirs.pop()
    } else if (part && part !== '.') dirs.push(part)
  }
  return dirs.join('/')
}

function parseDoc(path, content) {
  const title = content.match(/^#\s+(.+?)\s*$/m)?.[1] || stem(path)
  const body = content.replace(/^---\r?\n[\s\S]*?\n---\s*(?:\n|$)/, '')
  const tags = new Set(Array.from(body.matchAll(/(?:^|[\s([，。；、：])#([\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*)/gu), m => m[1]))
  if (body !== content) {
    const raw = content.slice(0, content.length - body.length).match(/^tags?:[ \t]*(.+(?:\r?\n[ \t]+-[ \t]+.+)*|(?:\r?\n[ \t]+-[ \t]+.+)+)/mi)?.[1]
    for (const tag of (raw || '').replace(/^\s*-\s+/gm, '').split(/[,\n]/)) {
      const name = tag.trim().replace(/^[\s["'#]+|[\s\]"']+$/g, '')
      if (name) tags.add(name)
    }
  }
  const links = Array.from(body.matchAll(/\[\[([^\]\n]+)\]\]/g), m => m[1].split(/[|#]/)[0].trim()).filter(Boolean)
  return { path, title, tags: [...tags], links, content, summary: body.replace(/\s+/g, ' ').trim().slice(0, 240) }
}

const hit = ({ path, title }) => ({ path, title })
export class NotebookIndex {
  docs = new Map()
  paths = new Map()
  aliases = new Map()
  back = new Map()
  ready = false
  constructor(root) { this.root = root }

  add(path, text) {
    if (isMdDocName(path) && typeof text === 'string') this.docs.set(path, parseDoc(path, text))
  }

  resolve(from, link) {
    const name = stripMarkdownExtension(link.split(/[|#]/)[0].trim())
    if (!name) return null
    return this.paths.get(relativeTo(from, name)) || this.paths.get(name) || this.aliases.get(name) || null
  }

  rebuild() {
    this.paths.clear()
    this.aliases.clear()
    this.back.clear()
    for (const path of this.docs.keys()) {
      this.paths.set(stripMarkdownExtension(path), path)
      const name = stem(path)
      this.aliases.set(name, this.aliases.has(name) ? null : path)
    }
    for (const doc of this.docs.values()) {
      doc.outgoing = []
      doc.unresolved = []
      for (const name of new Set(doc.links)) {
        const path = this.resolve(doc.path, name)
        if (!path) { doc.unresolved.push(name); continue }
        if (doc.outgoing.includes(path)) continue
        doc.outgoing.push(path)
        if (!this.back.has(path)) this.back.set(path, [])
        this.back.get(path).push(hit(doc))
      }
    }
    this.ready = true
  }

  search(query, limit = 60) {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const hits = { title: [], tag: [], content: [] }
    for (const doc of this.docs.values()) {
      const tag = doc.tags.some(t => t.toLowerCase().includes(q.replace(/^#/, '')))
      const offset = doc.content.toLowerCase().indexOf(q)
      const matchedBy = doc.title.toLowerCase().includes(q) ? 'title' : tag ? 'tag' : offset >= 0 ? 'content' : null
      if (!matchedBy) continue
      const start = Math.max(0, offset - 35)
      const snippet = (start ? '…' : '') + doc.content.slice(start, start + 90).replace(/\s+/g, ' ')
      hits[matchedBy].push({ ...hit(doc), matchedBy, snippet })
    }
    return Object.values(hits).flat().slice(0, limit)
  }

  query(cmd, args) {
    const { path } = args
    const doc = this.docs.get(path)
    switch (cmd) {
      case 'get_index_status': return { vaultRoot: this.root, ready: this.ready, docs: this.docs.size }
      case 'update_index_doc': this.add(path, args.content); this.rebuild(); return
      case 'remove_index_doc': this.docs.delete(path); this.rebuild(); return
      case 'resolve_wiki_link': {
        const target = this.resolve(args.refRel, args.name)
        return { exists: !!target, path: target }
      }
      case 'query_outgoing': return (doc?.outgoing || []).map(p => hit(this.docs.get(p)))
      case 'query_backlinks': return this.back.get(path) || []
      case 'get_doc_info': {
        if (!doc) return null
        const { content, links, ...info } = doc
        return info
      }
      case 'list_all_tags': {
        const counts = new Map()
        for (const { tags } of this.docs.values()) for (const tag of tags) counts.set(tag, (counts.get(tag) || 0) + 1)
        return Array.from(counts, ([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || byName.compare(a.tag, b.tag))
      }
      case 'query_tag': return [...this.docs.values()].filter(d => d.tags.includes(args.tag)).map(hit)
      case 'search_vault': return this.search(args.query, args.limit)
      case 'get_graph_data': {
        const edges = new Map()
        for (const { path, outgoing } of this.docs.values()) for (const dest of outgoing) {
          if (path === dest) continue
          const [s, t] = [path, dest].sort(), k = s + '\0' + t
          edges.set(k, { s, t, w: 1 + (edges.get(k)?.w || 0) })
        }
        return { nodes: Array.from(this.docs.values(), hit), edges: [...edges.values()] }
      }
      case 'build_site_graph': {
        const docs = [], wiki = []
        for (const { path: from, title, links } of this.docs.values()) {
          docs.push({ rel: from, title })
          for (const target of links) wiki.push({ from, target, to: this.resolve(from, target) })
        }
        return { docs, wiki }
      }
      default: throw new Error('Unsupported index operation ' + cmd)
    }
  }
}
