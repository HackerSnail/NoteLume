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
