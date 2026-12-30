import { isMdDocName, stripMarkdownExtension } from '../doc-name.js'
import { splitFrontmatter } from '../frontmatter.js'
import { tokenizer } from '../editor-schema.js'
import { slugAllInOrder } from '../heading-anchor.js'
import { load as loadYaml } from 'js-yaml'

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

function propertyTags(yaml, tags) {
  if (!yaml) return
  try {
    const fields = loadYaml(yaml)
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return
    for (const [key, value] of Object.entries(fields)) {
      if (!/^tags?$/i.test(key)) continue
      for (const item of Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [value]) {
        if (typeof item !== 'string' && typeof item !== 'number') continue
        const name = String(item).trim().replace(/^#+/, '')
        if (name) tags.add(name)
      }
    }
  } catch {
    // Invalid YAML must not hide the note or its Markdown from the index.
  }
}

// Source offsets belong to CodeMirror, not the hidden ProseMirror document.
// Use the editor's block and inline rules so code examples, quoted Markdown
// and YAML comments do not turn into navigable headings.
export function sourceMeta(text) {
  const { body } = splitFrontmatter(text)
  const outline = [], tags = new Set(), anchors = new Map()
  if (!body.includes('#') && !body.includes('<a ') && !/^ {0,3}(?:=+|-+)[ \t]*\r?$/m.test(body)) {
    return { outline, tags: [], anchors }
  }
  const tokens = tokenizer.parse(body, {})
  const headings = [], explicit = []
  const start = text.length - body.length
  let line = 0, pos = start
  function lineStart(n) {
    // Footnote tokens may be moved to the end of the parsed stream.
    if (n < line) { line = 0; pos = start }
    while (line < n) {
      const next = text.indexOf('\n', pos)
      if (next < 0) return text.length
      pos = next + 1
      line++
    }
    return pos
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type !== 'inline') continue
    const before = tokens[i - 1]
    const heading = before?.type === 'heading_open' && before.level === 0
    let title = ''
    for (const child of token.children || []) {
      if (child.type === 'tag') tags.add(child.attrGet('tag'))
      if (child.type === 'anchor' && token.map) explicit.push([child.attrGet('id'), lineStart(token.map[0])])
      if (heading && (child.type === 'text' || child.type === 'code_inline')) title += child.content
    }
    if (heading) headings.push({ level: Number(before.tag.slice(1)), text: title, pos: lineStart(before.map[0]) })
  }
  const slugs = slugAllInOrder(headings.map(h => h.text))
  headings.forEach((h, i) => {
    // An outline row can outlive its source offsets until the next debounced
    // update. Resolve it by the same duplicate-aware anchor as a wiki link.
    if (h.text.trim()) outline.push({ ...h, sourceAnchor: slugs[i] })
    if (slugs[i]) anchors.set(slugs[i], h.pos)
  })
  for (const [id, start] of explicit) if (id && !anchors.has(id)) anchors.set(id, start)
  return { outline, tags: [...tags], anchors }
}

function parseDoc(path, content) {
  const { body, yaml } = splitFrontmatter(content)
  const tags = new Set(), links = new Set()
  let title, heading
  // Use the same Markdown tokens as the editor. Code, link destinations and
  // embedded images are not tags or outgoing note references. Keep the full
  // target (including #section) because the site exporter looks it up verbatim.
  if (body.includes('#') || body.includes('[[') || /\n {0,3}(?:=+|-+)[ \t]*\r?$/m.test(body)) {
    const tokens = tokenizer.parse(body, {})
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token.type !== 'inline') continue
      if (tokens[i - 1]?.type === 'heading_open' && token.content.trim()) {
        heading ??= token.content.trim()
        if (tokens[i - 1].tag === 'h1') title ??= token.content.trim()
      }
      for (const child of token.children || []) {
        if (child.type === 'tag') tags.add(child.attrGet('tag'))
        if (child.type === 'wiki_link') {
          const target = child.attrGet('target')
          if (target && !target.startsWith('#')) links.add(target)
        }
      }
    }
  }
  propertyTags(yaml, tags)
  const summary = body.slice(0, 1024).replace(/\s+/g, ' ').trim().slice(0, 240)
  return { path, title: title || heading || stem(path), tags: [...tags], links: [...links], content, summary }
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
    const target = link.split(/[|#]/)[0].trim()
    const name = stripMarkdownExtension(target)
    if (!name) return null
    const relative = relativeTo(from, target)
    if (!relative) return null
    return (this.docs.has(relative) && relative) || this.paths.get(stripMarkdownExtension(relative)) ||
      (this.docs.has(target) && target) || this.paths.get(name) || this.aliases.get(name) || null
  }

  rebuild() {
    this.paths.clear()
    this.aliases.clear()
    this.back.clear()
    for (const path of this.docs.keys()) {
      const key = stripMarkdownExtension(path)
      if (!this.paths.has(key) || /\.md$/i.test(path)) this.paths.set(key, path)
      const name = stem(path)
      this.aliases.set(name, this.aliases.has(name) ? null : path)
    }
    for (const doc of this.docs.values()) {
      doc.outgoing = []
      doc.unresolved = []
      for (const name of doc.links) {
        const path = this.resolve(doc.path, name)
        if (!path) { doc.unresolved.push(name); continue }
        if (path === doc.path || doc.outgoing.includes(path)) continue
        doc.outgoing.push(path)
        if (!this.back.has(path)) this.back.set(path, [])
        this.back.get(path).push(hit(doc))
      }
    }
    this.ready = true
  }

  search(query, limit = 60) {
    const q = query.trim().toLowerCase()
    if (!q || limit <= 0) return []
    const tagTerm = q.replace(/^#+/, '')
    const hits = { title: [], tag: [], content: [] }
    for (const doc of this.docs.values()) {
      const tag = tagTerm && doc.tags.some(t => t.toLowerCase().includes(tagTerm))
      const offset = doc.content.toLowerCase().indexOf(q)
      const matchedBy = doc.title.toLowerCase().includes(q) ? 'title' : tag ? 'tag' : offset >= 0 ? 'content' : null
      if (!matchedBy) continue
      const start = Math.max(0, offset - 35)
      const snippet = (start ? '…' : '') + doc.content.slice(start, start + 90).replace(/\s+/g, ' ')
      hits[matchedBy].push({ ...hit(doc), matchedBy, snippet })
    }
    return Object.values(hits).flatMap(group => group.sort((a, b) => byName.compare(a.path, b.path))).slice(0, limit)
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
      case 'query_tag': {
        const tag = args.tag.trim().replace(/^#+/, '').toLowerCase()
        return [...this.docs.values()].filter(d => d.tags.some(t => t.toLowerCase() === tag))
          .map(hit).sort((a, b) => byName.compare(a.path, b.path))
      }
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
