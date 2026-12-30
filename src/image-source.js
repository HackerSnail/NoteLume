// A rendered <img> often has a data URI instead of its original Markdown
// path. Derive the filename from the reference and the type from the bytes.
const extensions = {
  png: 'png', jpeg: 'jpg', jpg: 'jpg', gif: 'gif', webp: 'webp',
  'svg+xml': 'svg', bmp: 'bmp', 'x-icon': 'ico', avif: 'avif',
}

export function imageFileName(src, uri) {
  const type = /^data:image\/([a-z0-9.+-]+);base64,/i.exec(uri)?.[1].toLowerCase()
  const ext = Object.hasOwn(extensions, type) ? extensions[type] : 'png'
  let leaf = ''
  if (src && !/^(data|blob):/i.test(src)) {
    leaf = src.split(/[?#]/, 1)[0].split(/[\\/]/).at(-1)
    try { leaf = decodeURIComponent(leaf) } catch { /* A literal percent sign is legal. */ }
  }
  leaf = leaf.replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const matches = part => part?.toLowerCase() === ext || (ext === 'jpg' && /^jpeg$/i.test(part))
  const suffix = leaf.match(/\.([a-z0-9]{1,8})$/i)?.[1]
  let stem = leaf.replace(/\.[a-z0-9]{1,8}$/i, '').trim()
  if (!matches(suffix) && matches(stem.match(/\.([a-z0-9]+)$/i)?.[1])) stem = stem.slice(0, stem.lastIndexOf('.'))
  stem = stem.replace(/[.\s]+$/g, '') || 'image'
  // Leave room for the extension and Picker-added collision numbers even
  // for filenames composed entirely of four-byte Unicode code points.
  stem = Array.from(stem).slice(0, 58).join('')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(stem)) stem = '_' + stem
  return stem + '.' + (matches(suffix) ? suffix : ext)
}
