import test from 'node:test'
import assert from 'node:assert/strict'
import { clipFolder, clipImage, clipUrl, formatClip, previewClipPath, relatedClips, sharedClip } from '../clip-format.js'
import { NotebookIndex } from '../notebook.js'

const now = new Date(2026, 11, 28, 9, 10, 11)
const config = { filename: '{{date}}-{{title}}', folder: 'Clippings', autoLink: true, maxLinks: 5, defaultClipTag: true }
const fields = { title: '周一的思考', url: 'https://example.invalid/story', markdown: '记录要点\n\n- 正文', tags: ['读书'] }
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const format = (p = {}, cfg = {}, list, tpl) => formatClip({ ...fields, ...p }, { ...config, ...cfg }, list, tpl, now)

test('shared text can suggest a title or a link, never a file, template or destination', () => {
  const text = '# 标题\n\n内容\n'
  const malicious = { text, id: 50, folder: 'other', template: 'private.md', tags: ['extra'], url: 'file:///a' }
  assert.deepEqual(sharedClip(malicious), { title: '标题', markdown: text, url:'', clipType:'selection' })
  assert.deepEqual(sharedClip({ text:'https://example.invalid/a(b)' }), {
    title:'example.invalid', url:'https://example.invalid/a%28b%29', markdown:'', clipType:'page',
  })
  assert.equal(sharedClip({text, title:'从浏览器分享'}).title, '从浏览器分享')
  for (const text of ['https://u:p@example.invalid/a', 'file:///outside', 'javascript:alert(1)']) {
    assert.throws(() => sharedClip({text, link:true}), {code:'clip_url'})
  }
  assert.throws(() => sharedClip({text:'\0'}), {code:'clip_empty'})
  assert.throws(() => sharedClip({text:'字'.repeat(70000)}), {code:'too_large'})
})

test('preview uses the first free sibling just like the exclusive native writer', () => {
  const path = '资料/周一.md'
  const entries = [{ path }, { path: '资料/周一-2.md', type: 'folder' }, { path: '资料/周一-4.md' }]
  assert.equal(previewClipPath(path, entries.values()), '资料/周一-3.md')
  assert.equal(previewClipPath('其他/周一.md', entries), '其他/周一.md')
  const full = Array.from({ length: 999 }, (_, i) => ({ path: i ? '资料/周一-' + (i + 1) + '.md' : path }))
  assert.throws(() => previewClipPath(path, full), { code: 'exists' })
})

test('article, highlight, URL-only and custom templates render with the desktop naming and date convention', () => {
  const { clip } = format()
  assert.equal(clip.path, 'Clippings/2026-12-28-周一的思考.md')
  assert.match(clip.content, /^---\ntitle: 周一的思考\nsource: https:\/\/example.invalid\/story\nauthor: \npublished_at: \nclipped_at: 2026-12-28T09:10:11[+-]\d\d:\d\d\ntags: \[clip, 读书\]\ntemplate: article\n---\n\n# 周一的思考\n\n记录要点\n\n- 正文\n$/)
  assert.match(format({ clipType: 'selection' }).clip.content, /> 摘录自 \[example.invalid\]/)
  const link = format({ title: '', url: 'https://example.invalid/link(1)', markdown: '' })
  assert.ok(link.clip.content.includes('[example.invalid](https://example.invalid/link%281%29)'))
  const custom = format({ tags: ['CLIP', '中文'] }, { filename: '{{year}} {{title}}.md' }, [], {
    path: 'Templates/网页.md',
    text: '# {{ title }} · {{template}}\n\n> {{description}}\n\n{{content}}\n\n{{hashtags}} · {{unknown}}',
  })
  assert.equal(custom.clip.path, 'Clippings/2026 周一的思考.md')
  assert.equal(custom.clip.content, '# 周一的思考 · 网页\n\n记录要点\n\n- 正文\n\n#CLIP #中文 · {{unknown}}')
})

test('related notes are capped, stable, and resolve from a nested clipping folder without appending duplicate headings', () => {
  const index = new NotebookIndex('/vault')
  index.add('主题/周一.md', '# 周一的思考\n#读书')
  index.add('读书.md', '# 读书\n#读书')
  index.add('无关.md', '# well\n这里没有')
  index.rebuild()
  const { clip, linked } = format({ folder: '资料/网页' }, { maxLinks: 1 }, index.docs.values(),
    { path: 'Templates/网页.md', text: '{{content}}\n\n## 相关笔记\n\n## 备注' })
  assert.equal(linked, 1)
  assert.equal(clip.content.match(/## 相关笔记/g).length, 1)
  assert.ok(clip.content.includes('- [[/主题/周一|周一的思考]]'))
  index.add(clip.path, clip.content)
  index.rebuild()
  assert.deepEqual(index.docs.get(clip.path).outgoing, ['主题/周一.md'])
  assert.deepEqual(relatedClips(index.docs.values(), fields, 0), [])
})

test('images use existing paste names, reuse equal bytes, and only replace matching destinations', () => {
  const url = 'https://example.invalid/a.png'
  const screenshot = { dataUri: png }
  const { clip } = format({ screenshot, markdown: '![缩略图](' + url + ') ' + url + '?x',
    images: [{ url, dataUri: png }] }, { localizeImages: true })
  assert.equal(clip.assets.length, 1)
  assert.equal(clip.assets[0].data, png.split(',')[1])
  assert.match(clip.assets[0].name, /^pasted-[\da-f]+\.png$/)
  assert.equal(clip.content.split('./assets/' + clip.assets[0].name).length, 3)
  assert.ok(clip.content.endsWith(url + '?x\n'))
  assert.match(clip.content, /template: shot/)
  const { clip: plain } = format({ screenshot }, {}, [], { path: 'Templates/x.md', text: '{{title}}' })
  assert.ok(plain.content.includes('![' + fields.title + '](./assets/'))
  const broken = format({ markdown: '![图](' + url + ')', images: [{ url, dataUri: 'data:image/svg+xml;base64,AAAA' }] },
    { localizeImages: true })
  assert.equal(broken.missing, 1)
  assert.ok(broken.clip.content.includes(url))
  assert.equal(broken.clip.assets.length, 0)
})

test('invalid sources, oversized expansion, deceptive folders, active images and empty captures fail closed', () => {
  for (const raw of ['file:///docs/note.md', 'javascript:alert(1)', 'https://a:b@example.invalid', 'https:relative', 'data:,test']) {
    assert.throws(() => clipUrl(raw), { code: 'clip_url' })
  }
  for (const raw of ['/etc', '../bad', '.git', 'ok/.notelume-plugins', 'x\\y', 'file://data', 'a//b', 'A/../z', 'a\u202eb']) {
    assert.throws(() => clipFolder(raw), { code: 'escape' })
  }
  assert.throws(() => clipImage('data:image/png;base64,PHN2Zy8+'), { code: 'clip_image' })
  assert.throws(() => format({ url: '', markdown: '' }), { code: 'clip_empty' })
  assert.throws(() => format({ markdown: 'A'.repeat(1024 * 1024) }, {}, [],
    { path: 'Templates/big.md', text: '{{content}}'.repeat(100) }), { code: 'too_large' })
  assert.throws(() => format({ markdown: '甲'.repeat(1024 * 1024) }), { code: 'too_large' })
  const { clip } = format({ title: '标题\n---\nurl: 改写', tags: ['x, y', 'a]'], byline: '作者\n---' })
  assert.equal(clip.content.match(/^---$/gm).length, 2)
  assert.ok(clip.content.includes('tags: [clip, "x, y", "a]"]'))
  const long = format({ title: '🌱'.repeat(200) }).clip.path
  assert.ok(Buffer.byteLength(long.split('/').at(-1)) <= 244)
})
