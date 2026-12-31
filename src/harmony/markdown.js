// Mirrors the native vault's MAX_NOTE and encodeNote(text, format, true).
// Check the inserted bytes before building a potentially enormous repeat,
// then check the serialized result including the original BOM and line ends.
const maxNote = 8 * 1024 * 1024
export function fitsNote(text, format, copies = 1) {
  const normalized = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
  const available = maxNote - (format?.bom ? 3 : 0)
  if (normalized.length * copies > available) return false
  let size = new TextEncoder().encode(normalized).byteLength
  if (format?.eol === '\r\n') {
    for (let i = normalized.indexOf('\n'); i >= 0; i = normalized.indexOf('\n', i + 1)) size++
  }
  return size * copies <= available
}

// Markdown parsing drops a lone space after a paragraph. Keep it if a
// different paragraph was edited. Never guess across structural changes,
// add hard breaks, or rewrite whitespace inside code, math or HTML blocks.
export function preserveParagraphSpaces(raw, body) {
  if (!raw || !body || raw === body || !/ (?:\n\n|\n?$)/.test(raw)) return body
  const fence = /^[ \t>]*(?:```|~~~|\$\$|<)/m
  if (fence.test(raw) || fence.test(body)) return body
  const before = raw.replace(/\n$/, '').split('\n\n')
  const after = body.replace(/\n$/, '').split('\n\n')
  if (before.length !== after.length) return body
  let restored = false
  for (let i = 0; i < after.length; i++) {
    const paragraph = after[i]
    if (before[i].length !== paragraph.length + 1 || !before[i].endsWith(' ')) continue
    if (!/^[\p{L}\p{N}]/u.test(paragraph) || /\s$|\n/.test(paragraph)) continue
    if (before[i] !== paragraph + ' ') continue
    after[i] = before[i]
    restored = true
  }
  return restored ? after.join('\n\n') + (body.endsWith('\n') ? '\n' : '') : body
}
