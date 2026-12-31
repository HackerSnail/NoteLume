// Prepare the exact bytes shown in the review. There are no file, network or
// clipboard reads in this module. It uses the desktop date and token syntax.
import { applyTemplate, builtinVars, formatDate } from '../template.js'
import { pastedImageName, base64ToBytes } from '../attachments.js'
import { stripMarkdownExtension } from '../doc-name.js'

const encoder = new TextEncoder()
const size = s => encoder.encode(s).length
const maxNote = 8 * 1024 * 1024
const maxImage = 5 * 1024 * 1024
const fail = code => { throw Object.assign(new Error(code), { code }) }
const clean = value => String(value || '').replace(/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
const label = value => clean(value).replace(/[\[\]|\\]/g, ' ').trim()
const yaml = value => /^[\p{L}\p{N}_./ -]+$/u.test(value) && !/^(?:null|yes|no|false|true|on|off|\d.*|- )$/i.test(value)
  ? value : value ? JSON.stringify(value) : ''
const localTimestamp = date => {
  const minutes = Math.abs(date.getTimezoneOffset())
  const pad = n => String(n).padStart(2, '0')
  return formatDate('YYYY-MM-DDTHH:mm:ss', date) + (date.getTimezoneOffset() > 0 ? '-' : '+') +
    pad(Math.floor(minutes / 60)) + ':' + pad(minutes % 60)
}

export function clipFolder(folder) {
  const path = String(folder || 'Clippings').trim()
  const parts = path.split('/')
  if (size(path) > 3600 || parts.length > 47 || parts.some(part => !part || size(part) > 255 ||
      /^[. ]|[. ]$|[\\:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(part))) fail('escape')
  return path
}

// Match commit_clip's numbering without reserving or creating any file.
// The native side checks again at publication, including concurrent creates.
export function previewClipPath(path, entries) {
  const taken = new Set(Array.from(entries, e => e.path))
  if (!taken.has(path)) return path
  const base = path.slice(0, -3)
  for (let n = 2; n <= 999; n++) {
    const candidate = base + '-' + n + '.md'
    if (!taken.has(candidate)) return candidate
  }
  fail('exists')
}

export function clipUrl(input) {
  const raw = String(input || '').trim()
  if (!raw) return null
  let parsed
  try { parsed = new URL(raw) } catch { fail('clip_url') }
  if (raw.length > 8192 || !/^https?:\/\//i.test(raw) || /[\s\\\x00-\x1f\x7f]/.test(raw) ||
      !['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) fail('clip_url')
  return { site: parsed.hostname, url: parsed.href.replaceAll('(', '%28').replaceAll(')', '%29') }
}

// Ignore every field other than text, optional title and the link flag.
// A share must never supply a template, destination or receiver queue ID.
export function sharedClip(input) {
  const text = input?.text
  if (typeof text !== 'string' || !text.trim() || text.includes('\0')) fail('clip_empty')
  const title = typeof input.title === 'string' ? clean(input.title) : ''
  if (size(title) + size(text) > 200 * 1024) fail('too_large')
  const raw = text.trim()
  const link = input.link === true || /^https?:\/\/\S+$/i.test(raw)
  const url = link ? clipUrl(raw) : null
  const fallback = url?.site || clean(raw.split(/\r?\n/, 1)[0]).replace(/^#+\s*/, '')
  const heading = Array.from(title && title !== raw ? title : fallback).slice(0, 80).join('')
  return {
    title: heading, url: url?.url || '', markdown: url ? '' : text,
    clipType: url ? 'page' : 'selection',
  }
}

function fileName(pattern, vars) {
  if (pattern.length > 1024) fail('too_large')
  const result = render(pattern, vars).split(/[\\/]/).at(-1).replace(/\.md$/i, '')
    .replace(/[:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '-').replace(/^[. ]+/, '')
  let n = 0, bytes = 0, out = ''
  for (const c of result) {
    bytes += size(c)
    if (++n > 80 || bytes > 240) break
    out += c
  }
  return (out.replace(/[. ]+$/, '') || 'untitled') + '.md'
}

// Check expansion BEFORE substituting large {{content}} tokens. A short
// vault template can otherwise multiply a multi-MB article into gigabytes.
function render(pattern, vars) {
  if (size(pattern) > 256 * 1024) fail('too_large')
  let total = size(pattern)
  const sizes = new Map()
  const body = []
  for (const line of pattern.split('\n')) {
    const alone = line.trim().match(/^(?:(?:>\s*|[-*+]\s+))?\{\{\s*(\w+)\s*\}\}$/)
    if (alone && Object.hasOwn(vars, alone[1]) && !String(vars[alone[1]]).trim()) {
      if (!body.at(-1)?.trim()) body.pop()
      continue
    }
    for (const [, key] of line.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) {
      if (!Object.hasOwn(vars, key)) continue
      if (!sizes.has(key)) sizes.set(key, size(String(vars[key])))
      total += sizes.get(key)
      if (total > maxNote) fail('too_large')
    }
    body.push(line)
  }
  return applyTemplate(body.join('\n'), vars)
}

const ignored = new Set('the and for with that this from have not are was were you your its our their but all can will just more some such than them then there here what when who how why into over under about after before between also each only very much many most like been being would could should'.split(' '))

function words(text) {
  const values = new Set()
  for (const run of text.slice(0, 800).toLowerCase().match(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) || []) {
    if (/^\p{Script=Han}/u.test(run)) {
      const cs = Array.from(run)
      for (let i = 1; i < cs.length && values.size < 64; i++) values.add(cs[i - 1] + cs[i])
    } else if (run.length >= 4 && !ignored.has(run)) values.add(run)
    if (values.size >= 64) break
  }
  return values
}

export function relatedClips(docs, fields, limit) {
  if (!limit) return []
  const tags = new Set(fields.tags.map(tag => tag.toLowerCase()))
  const tokens = words([fields.title, fields.site, fields.description].join(' '))
  if (!tags.size && !tokens.size) return []
  const scores = []
  for (const doc of docs) {
    if (/[#|\[\]\r\n]/.test(doc.path)) continue
    let score = doc.tags.filter(tag => tags.has(tag.toLowerCase())).length * 3
    if (tokens.size) {
      const title = words(doc.title)
      const body = doc.content.toLowerCase()
      for (const token of tokens) {
        if (title.has(token)) score += 2
        let from = 0
        for (let i = 0; i < 3; i++) {
          const at = body.indexOf(token, from)
          if (at < 0) break
          score++
          from = at + token.length
        }
      }
    }
    if (score) scores.push({ score, path: doc.path, title: doc.title })
  }
  return scores.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)).slice(0, Math.min(limit, 20))
}

function withLinks(body, links) {
  if (!links.length) return body
  const list = links.map(doc => '- [[/' + stripMarkdownExtension(doc.path) + '|' +
    (label(doc.title).slice(0, 240) || stripMarkdownExtension(doc.path)) + ']]').join('\n')
  const heading = '## 相关笔记'
  const rows = body.split('\n')
  const position = rows.findLastIndex(row => row.trim() === heading)
  if (position >= 0) rows.splice(position + 1, 0, '', list)
  else {
    if (rows.at(-1) === '') rows.pop()
    rows.push('', heading, '', list)
  }
  const result = rows.join('\n')
  return result.endsWith('\n') ? result : result + '\n'
}

export function clipImage(uri) {
  const prefix = /^data:image\/(png|jpe?g|gif|webp);base64,/i.exec(uri)
  if (!prefix) fail('clip_image')
  const data = uri.slice(prefix[0].length)
  if (data.length > Math.ceil(maxImage / 3) * 4) fail('too_large')
  if (!/^[a-z0-9+/]+={0,2}$/i.test(data) || data.length % 4) fail('clip_image')
  const bytes = base64ToBytes(data)
  if (bytes.length > maxImage) fail('too_large')
  const ext = prefix[1].toLowerCase().replace('jpeg', 'jpg')
  const head = String.fromCharCode(...bytes.slice(0, 16))
  if (!(ext === 'png' && head.startsWith('\x89PNG\r\n\x1a\n') && head.endsWith('IHDR') ||
    ext === 'jpg' && head.startsWith('\xff\xd8\xff') ||
    ext === 'gif' && /^GIF8[79]a/.test(head) ||
    ext === 'webp' && head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP')) fail('clip_image')
  return { name: pastedImageName(bytes, ext), data }
}

function builtin(vars, tags) {
  const source = vars.url ? '[' + label(vars.site) + '](' + vars.url + ')' : ''
  const lead = vars.template === 'shot' ? source && '截自 ' + source :
    vars.template === 'highlight' ? source && '摘录自 ' + source : vars.description
  return ['---', 'title: ' + yaml(vars.title), 'source: ' + vars.url, 'author: ' + yaml(vars.author),
    'published_at: ' + yaml(vars.published), 'clipped_at: ' + vars.clipped_at,
    'tags: [' + tags.map(yaml).join(', ') + ']', 'template: ' + vars.template, '---',
    '', '# ' + vars.title, '', ...(lead ? ['> ' + lead, ''] : []), vars.content, ''].join('\n')
}

// The caller provides the template only after resolving it against the
// actual template list for this vault. A payload may not request other files.
export function formatClip(input, config, docs = [], template = null, now = new Date()) {
  const src = clipUrl(input.url)
  const title = clean(input.title) || src?.site
  if (!title || size(title) > 4096) fail('clip_title')
  let body = String(input.markdown || '')
  if (body.includes('\0')) fail('encoding')
  if (size(body) > 2 * 1024 * 1024) fail('too_large')
  if (!body.trim() && !input.screenshot) {
    if (!src) fail('clip_empty')
    body = '[' + label(title) + '](' + src.url + ')'
  }
  const folder = clipFolder(input.folder || config.folder)
  const tags = Array.from(new Set((input.tags || []).map(tag => clean(tag).replace(/^#+/, '')).filter(Boolean)))
  if (tags.length > 128 || tags.some(tag => size(tag) > 512)) fail('too_large')
  const fields = { title, tags, description: clean(input.excerpt), site: clean(input.siteName) || src?.site || '' }
  const links = relatedClips(docs, fields, config.autoLink ? config.maxLinks : 0)
  if (config.defaultClipTag && !tags.some(tag => tag.toLowerCase() === 'clip')) tags.unshift('clip')
  const assets = new Map()
  const add = uri => {
    const item = clipImage(uri)
    if (assets.has(item.name) && assets.get(item.name).data !== item.data) fail('conflict')
    assets.set(item.name, item)
    return './assets/' + item.name
  }
  let shot = ''
  if (input.screenshot) {
    shot = '![' + label(title) + '](' + add(input.screenshot.dataUri) + ')'
    body = shot + (body.trim() ? '\n\n' + body.trim() : '')
  }
  let missing = 0
  if (config.localizeImages) {
    for (const image of (input.images || []).slice(0, 30)) {
      // Replace only an exact inline destination, never URL prefixes in
      // other links, metadata or prose. The host performs no network fetch.
      if (!/^https?:\/\/[^\s]+$/i.test(image.url)) continue
      if (!body.includes('](' + image.url + ')')) continue
      const escaped = image.url.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
      const pattern = new RegExp('(!\\[[^\\]\\r\\n]{0,2048}\\]\\()' + escaped + '\\)', 'g')
      if (!pattern.test(body)) continue
      if (!image.dataUri) { missing++; continue }
      let path
      try { path = add(image.dataUri) } catch { missing++; continue }
      body = body.replace(pattern, (_, start) => start + path + ')')
      if (size(body) > maxNote) fail('too_large')
    }
  }
  const kind = input.screenshot ? 'shot' : input.clipType === 'selection' ? 'highlight' : 'article'
  const vars = { ...builtinVars({ title, now }), url: src?.url || '', author: clean(input.byline),
    description: fields.description, site: fields.site, published_at: clean(input.published),
    published: clean(input.published), clipped_at: localTimestamp(now), tags: tags.join(', '),
    hashtags: tags.map(tag => '#' + tag).join(' '), content: body,
    template: template?.text.trim() ? stripMarkdownExtension(template.path.split('/').at(-1)) : kind }
  const path = folder + '/' + fileName(config.filename, vars)
  let content = template?.text.trim() ? render(template.text, vars) : builtin(vars, tags)
  if (shot && !content.includes(shot)) content += '\n\n' + shot + '\n'
  content = withLinks(content, links)
  if (!content.trim()) fail('clip_empty')
  if (size(content) > maxNote) fail('too_large')
  const referenced = [...assets.values()].filter(asset => content.includes('./assets/' + asset.name))
  return { clip: { path, content, assets: referenced }, linked: links.length, missing }
}
