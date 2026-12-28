import { treeOf } from './notebook.js'
import { offlinePage } from './portable.js'

// The output directory is virtual. It is never a Picker path or the notebook.
// A dedicated notes/ prefix keeps index.md and search.md distinct from the
// generated site pages while retaining relative links between nested notes.
export async function writeArchive({ source, format, generate, step, vaultRoot, cancelled = () => false, setStatus, mathCss }) {
  const site = format === 'site'
  const prefix = site ? 'notes/' : ''
  const outDir = 'archive'
  const strip = path => {
    if (!path.startsWith(prefix)) throw 'escape'
    return path.slice(prefix.length)
  }
  const graph = {
    docs: source.graph.docs.map(d => ({ ...d, rel: prefix + d.rel })),
    wiki: source.graph.wiki.map(w => ({ ...w, from: prefix + w.from, to: w.to ? prefix + w.to : null })),
  }
  if (!graph.docs.length) throw 'archive_empty'
  const guard = () => { if (cancelled()) throw 'cancelled' }
  let failure
  let math = false
  async function write(request) {
    guard()
    if (failure) throw failure
    try { await step(request) }
    catch (reason) { failure = reason; throw reason }
  }
  const io = {
    strict: true,
    buildGraph: () => graph,
    // Only output pages and their navigation links get the synthetic prefix.
    // Source files, attachment lookup and Quarkdown keep the vault-relative path.
    sourceRel: strip,
    scanTree: () => treeOf(source.entries),
    readMd: (_, path) => { guard(); return source.read(strip(path)) },
    writeFile: async (path, content) => {
      if (!path.startsWith(outDir + '/')) throw 'escape'
      if (site && path.endsWith('.html') && mathCss) {
        math ||= /class="katex(?:\s|")/.test(content)
        content = offlinePage(content)
      }
      if (site && path === outDir + '/assets/site.css' && math) content += '\n' + await mathCss()
      return write({ op: 'text', path: path.slice(outDir.length + 1), content })
    },
    copyAssets: async (_, paths) => {
      for (let i = 0; i < paths.length; i += 48) {
        await write({ op: 'images', paths: paths.slice(i, i + 48) })
      }
    },
  }
  guard()
  await step({ op: 'begin', format })
  let finished = false
  try {
    const result = await generate({ vaultRoot, outDir, io, setStatus })
    guard()
    if (failure) throw failure
    if (result.failed || result.ok !== graph.docs.length) throw 'archive_incomplete'
    await source.verify()
    guard()
    const saved = await step({ op: 'finish' })
    finished = true
    return saved ? result : null
  } finally {
    if (!finished) await step({ op: 'abort' }).catch(() => {})
  }
}
