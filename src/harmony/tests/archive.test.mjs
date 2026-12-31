import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { writeArchive } from '../archive.js'
import { exportSite } from '../../site-export.js'
import { exportPlainMd } from '../../plain-export.js'

const dom = new JSDOM('<html><body></body></html>')
for (const key of ['DOMParser', 'Node', 'Element', 'HTMLElement']) globalThis[key] = dom.window[key]

function fixture(format = 'site') {
  const notes = new Map([['index.md', '# Home\n\n[[search]]\n\n![](images/photo.png)'],
    ['folder/search.md', '# Nested\n\n[[Home]]']])
  const requests = []
  const source = {
    graph: {
      docs: [{ rel: 'index.md', title: 'Home' }, { rel: 'folder/search.md', title: 'Nested' }],
      wiki: [{ from: 'index.md', target: 'search', to: 'folder/search.md' },
        { from: 'folder/search.md', target: 'Home', to: 'index.md' }],
    },
    read: path => notes.get(path),
    entries: [{ type: 'file', fileKind: 'image', path: 'images/photo.png' }],
    async verify() { requests.push({ op: 'verified' }) },
  }
  const options = { vaultRoot: '/NoteLume/test', source, format,
    generate: format === 'site' ? exportSite : exportPlainMd,
    async step(request) { requests.push(request); return true } }
  const page = name => requests.find(r => r.path === name)?.content
  return { requests, options, page }
}

test('site ZIP separates home from index.md, rewrites nested links and stages referenced assets', async () => {
  const { options, page, requests } = fixture()
  assert.equal((await writeArchive(options)).ok, 2)
  assert.match(page('index.html'), /notes\/index.html/)
  assert.match(page('notes/index.html'), /folder\/search\.html/)
  assert.match(page('notes/folder/search.html'), /\.\.\/index\.html/)
  assert.match(page('notes/index.html'), /images\/photo\.png/)
  assert.ok(page('assets/site.css'))
  assert.equal(JSON.parse(page('search-index.json'))[0].href, 'notes/index.html')
  assert.deepEqual(requests.find(r => r.op === 'images').paths, ['images/photo.png'])
  assert.deepEqual(requests.slice(-2).map(r => r.op), ['verified', 'finish'])
})

test('plain ZIP keeps paths and never treats a virtual output name as a real folder', async () => {
  const { options, page, requests } = fixture('markdown')
  assert.equal((await writeArchive(options)).ok, 2)
  assert.match(page('index.md'), /folder\/search\.md/)
  assert.match(page('folder/search.md'), /\.\.\/index\.md/)
  assert.deepEqual(requests.find(r => r.op === 'images').paths, ['images/photo.png'])
  assert.ok(requests.every(r => !r.path || !r.path.startsWith('/')))
})

test('site resolves root, parent and same-name images using the source note, without leaking its output prefix', async () => {
  const { options, page, requests } = fixture()
  const directories = []
  options.generate = args => exportSite({ ...args, evalMd: async (expanded, dir) => {
    directories.push(dir)
    return { expanded }
  } })
  options.source.entries.push(...['other/photo.png', 'folder/photo.png', 'folder/图 A.png', 'private-only/lone.png']
    .map(path => ({ type: 'file', fileKind: 'image', path })))
  options.source.read = path => path === 'index.md' ? '![[photo.png]]\n\n![](not-found/lone.png)'
    : '![[photo.png]]\n\n![](../images/photo.png)\n\n![](other/photo.png)\n\n![](/images/photo.png)\n\n![](图%20A.png)\n\n![](../../lone.png)'
  await writeArchive(options)
  assert.deepEqual(directories.sort(), ['/NoteLume/test', '/NoteLume/test/folder'])
  assert.match(page('notes/index.html'), /nl-wiki-missing/)
  assert.match(page('notes/folder/search.html'), /src="\.\/photo\.png"/)
  assert.match(page('notes/folder/search.html'), /src="\.\.\/other\/photo\.png"/)
  assert.equal(page('notes/folder/search.html').match(/src="\.\.\/images\/photo\.png"/g).length, 2)
  assert.deepEqual(requests.find(r => r.op === 'images').paths, ['folder/photo.png', 'images/photo.png', 'other/photo.png', 'folder/图 A.png'])
})

test('missing and ambiguous embeds do not stage unrelated attachments in either archive', async () => {
  for (const format of ['site', 'markdown']) {
    const { options, requests } = fixture(format)
    options.source.entries.push(...['secret/photo.png', 'other/private.jpg'].map(path => ({ type: 'file', fileKind: 'image', path })))
    options.source.read = () => '![[photo.png]]\n\n![[missing/private.jpg]]\n\n![](missing/private.jpg)\n\n![](../../private.jpg)'
    await writeArchive(options)
    assert.equal(requests.filter(r => r.op === 'images').length, 0)
  }
})

test('failed asset writes, source races and cancellation never invoke the save picker', async () => {
  for (const problem of ['assets', 'changed', 'stop', 'incomplete']) {
    const { requests, options } = fixture('markdown')
    if (problem === 'changed') options.source.verify = async () => { throw 'conflict' }
    if (problem === 'stop') options.cancelled = () => requests.length > 0
    if (problem === 'assets') options.step = async r => { requests.push(r); if (r.op === 'images') throw 'io' }
    if (problem === 'incomplete') options.generate = async () => ({ ok: 1, failed: 1 })
    await assert.rejects(writeArchive(options))
    assert.equal(requests.at(-1).op, 'abort')
    assert.ok(!requests.some(r => r.op === 'finish'))
  }
})

test('encoded image references resolve while code examples and remote URLs stay out of the ZIP', async () => {
  for (const format of ['site', 'markdown']) {
    const { options, requests } = fixture(format)
    options.source.entries.push({ type: 'file', path: 'images/插图 A.png' })
    options.source.read = rel => rel === 'index.md'
      ? '![图][p]\n\n[p]: images/插图%20A.png\n\n`![](images/photo.png)`\n\n~~~\n![](images/photo.png)\n~~~\n\n![](https://test.invalid/photo.png)'
      : 'plain'
    await writeArchive(options)
    assert.deepEqual(requests.find(r => r.op === 'images').paths, ['images/插图 A.png'])
  }
})
