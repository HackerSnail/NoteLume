import { splitFrontmatter } from '../frontmatter.js'
import { renderSite } from '../site-export.js'
import { buildSlidesHtml, buildVaultSlidesHtml } from '../slides-export.js'
import { stripMarkdownExtension } from '../doc-name.js'

// Only renderer-created image attributes are replaceable. The per-export
// marker is independent of the vault name, filenames and document text.
export async function portableHtml({ source, id, format, path, text, vaultName, options, shell,
  expand, cancelled = () => false, progress = () => {}, mathCss = async () => '' }) {
  if (!/^[0-9a-f]{32}$/.test(id)) throw 'operation'
  const marker = 'nl-image-' + id + '-'
  const entries = new Map()
  const imgByBase = new Map()
  for (const e of source.entries) {
    if (e.fileKind !== 'image') continue
    entries.set(e.path, e.stamp)
    const base = e.path.split('/').at(-1).toLowerCase()
    // An ambiguous basename must not pick a different note's attachment.
    imgByBase.set(base, imgByBase.has(base) ? null : e.path)
  }
  const imageSet = new Set(entries.keys())
  const refs = []
  const context = rel => ({
    selfRel: rel,
    fromDir: rel.split('/').slice(0, -1).join('/'),
    imageSet, imgByBase,
    imageUrl(path) {
      if (!entries.has(path) || !entries.get(path)) throw 'conflict'
      const token = marker + refs.length
      refs.push({ path, stamp: entries.get(path) })
      return token
    },
  })
  const guard = () => { if (cancelled()) throw 'cancelled' }
  async function prepare(rel, raw) {
    guard()
    const { body } = splitFrontmatter(raw)
    return expand ? (await expand(body, rel)).expanded : body
  }
  let html, name
  if (format === 'vaultSlides') {
    const docs = source.graph.docs
    if (!docs.length) throw 'archive_empty'
    const prepared = []
    for (const { rel, title } of docs) {
      guard()
      progress(prepared.length + 1, docs.length, rel)
      const md = await prepare(rel, source.read(rel))
      prepared.push({ title: title || rel, md, context: context(rel) })
      if (!(prepared.length % 16)) await new Promise(resolve => setTimeout(resolve, 0))
    }
    guard()
    name = vaultName + '.slides.html'
    html = buildVaultSlidesHtml(prepared, { ...options, title: vaultName })
  } else {
    const md = await prepare(path, text)
    const base = stripMarkdownExtension(path.split('/').at(-1))
    if (format === 'slides') {
      name = base + '.slides.html'
      html = buildSlidesHtml(md, { ...options, title: base, context: context(path) })
    } else if (format === 'html') {
      name = base + '.html'
      const title = md.match(/^#\s+(.+)$/m)?.[1] || base
      html = shell(title, renderSite(md, context(path)), options.headingNumbering, options.listNumbering)
    } else throw 'unsupported'
  }
  guard()
  const styles = /class="katex(?:\s|")/.test(html) ? '<style>' + await mathCss() + '</style>' : ''
  html = offlinePage(html, styles)
  const parts = [], images = []
  let start = 0
  for (const match of html.matchAll(new RegExp('src="(' + marker + '(\\d+))"', 'g'))) {
    const offset = match.index + 5
    const ref = refs[Number(match[2])]
    if (!ref) throw 'operation'
    parts.push(html.slice(start, offset))
    images.push(ref)
    start = offset + match[1].length
  }
  parts.push(html.slice(start))
  if (images.length !== refs.length || parts.some(part => part.includes(marker))) throw 'operation'
  guard()
  await source.verify()
  guard()
  return { name, parts, images }
}

export function offlinePage(html, styles = '') {
  return html.replace(/<link rel="stylesheet" href="https:\/\/cdn\.jsdelivr\.net\/npm\/katex@[^"]+\/dist\/katex\.min\.css">/, () => styles)
}
