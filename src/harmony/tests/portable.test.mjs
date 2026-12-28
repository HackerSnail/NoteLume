import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { portableHtml } from '../portable.js'

const dom = new JSDOM('<html><body></body></html>')
for (const key of ['DOMParser', 'Node', 'Element', 'HTMLElement']) globalThis[key] = dom.window[key]
function data() {
  const notes = new Map([
    ['甲/同名.md', '# 甲\n\n![插图](图%20A.png)\n\n![[图 A.png]]'],
    ['乙/同名.md', '# 乙\n\n<img src="图 A.png" width="120">\n\n![](../甲/图%20A.png)'],
  ])
  let verified = 0
  return {
    id: '1'.repeat(32), vaultName: '资料', path: '甲/同名.md', text: notes.get('甲/同名.md'),
    options: {}, shell: (title, body) => '<title>' + title + '</title>' + body,
    source: {
      entries: ['甲', '乙'].map(folder => ({ path: folder + '/图 A.png', stamp: folder, fileKind: 'image' })),
      read: rel => notes.get(rel),
      graph: { docs: [...notes.keys()].map(rel => ({ rel })) },
      verify: async () => { verified++ },
    },
    verified: () => verified,
  }
}

test('HTML, slides and vault slides preserve the source folder of each image, including repeated and wiki embeds', async () => {
  for (const format of ['html', 'slides', 'vaultSlides']) {
    const input = data()
    const out = await portableHtml({ ...input, format })
    const all = format === 'vaultSlides'
    assert.equal(out.name, all ? '资料.slides.html' : format === 'slides' ? '同名.slides.html' : '同名.html')
    assert.deepEqual(out.images.map(r => r.stamp), all ? ['甲', '甲', '乙', '甲'] : ['甲', '甲'])
    assert.equal(out.parts.length, out.images.length + 1)
    const html = out.parts.join('data:image/png;base64,AA==')
    assert.doesNotMatch(html, /nl-image-|cdn\.jsdelivr/)
    assert.equal(new JSDOM(html).window.document.querySelectorAll('img[src^="data:"]').length, out.images.length)
    assert.equal(input.verified(), 1)
  }
})

test('source, code examples, ambiguous names, external links and unreferenced images are not copied', async () => {
  const input = data()
  input.path = '丙/Test.md'
  input.text = '---\nsource: Secret\n---\n\n# New\n\n![](图%20A.png)\n\n![](https://test.invalid/photo.png)\n\n`![](../甲/图%20A.png)`'
  const result = await portableHtml({ ...input, format: 'html' })
  assert.equal(result.images.length, 0)
  assert.doesNotMatch(result.parts[0], /Secret/)
  assert.match(result.parts[0], /https:\/\/test.invalid\/photo.png/)
})

test('whole vault export stops before saving when cancelled, empty, stale or missing an image revision', async () => {
  for (const [code, alter] of [
    ['conflict', input => { input.source.verify = async () => { throw 'conflict' } }],
    ['cancelled', input => { input.cancelled = () => true }],
    ['archive_empty', input => { input.source.graph.docs = [] }],
    ['conflict', input => { input.source.entries[0].stamp = '' }],
  ]) {
    const input = data()
    alter(input)
    await assert.rejects(portableHtml({ ...input, format: 'vaultSlides' }), e => e === code)
  }
})

test('math stylesheet is loaded only for a document with formulas', async () => {
  let count = 0
  const config = { ...data(), format: 'slides', mathCss: async () => { count++; return '.katex{color:red}' } }
  await portableHtml(config)
  assert.equal(count, 0)
  config.text = '# 公式\n\n$x^2$'
  const out = await portableHtml(config)
  assert.equal(count, 1)
  assert.match(out.parts[0], /<style>\.katex\{color:red\}<\/style>/)
})
