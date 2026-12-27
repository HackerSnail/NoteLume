import { test } from 'node:test'
import assert from 'node:assert/strict'
import { treeOf, relativeTo, NotebookIndex } from '../notebook.js'

test('file tree keeps empty folders, stable paths, images and natural ordering', () => {
  const root = treeOf([
    { type: 'file', path: '文档/子/图.png', fileKind: 'image' },
    { type: 'folder', path: '文档' }, { type: 'folder', path: '空目录' },
    { type: 'file', path: '10.md', fileKind: 'md' }, { type: 'file', path: '2.md', fileKind: 'md' },
  ])
  assert.deepEqual(root.slice(-2).map(n => n.name), ['2.md', '10.md'])
  assert.deepEqual(root.find(n => n.name === '空目录').children, [])
  assert.equal(root.find(n => n.name === '文档').children[0].children[0].path, '文档/子/图.png')
})

test('relative references cannot walk outside a selected library', () => {
  assert.equal(relativeTo('a/b/c.md', '../img.jpg'), 'a/img.jpg')
  assert.equal(relativeTo('a/b/c.md', '..\\..\\image.jpg'), 'image.jpg')
  assert.equal(relativeTo('a/b/c.md', '/image.jpg'), 'image.jpg')
  assert.equal(relativeTo('a/b/c.md', '../../../escape.md'), null)
  assert.equal(relativeTo('a/b/c.md', '/../../escape.md'), null)
})

test('links, tags, frontmatter and reverse links follow index changes', () => {
  const idx = new NotebookIndex('/NoteLume')
  idx.add('a/起点.md', '---\ntags: [主题, 随笔]\n---\n# 入口\n[[下一篇#章节|继续]] [[下一篇]] [[还没有]] #主题 #学习/中文')
  idx.add('a/下一篇.markdown', '# 结尾\n[[起点]]')
  idx.add('b/下一篇.md', '# 另一篇\n')
  idx.add('bad.md', null)
  idx.add('canvas.canvas', '# N/A')
  idx.rebuild()
  assert.equal(idx.resolve('a/起点.md', '下一篇'), 'a/下一篇.markdown')
  assert.equal(idx.resolve('other.md', '下一篇'), null)
  assert.equal(idx.resolve('a/起点.md', '../b/下一篇'), 'b/下一篇.md')
  const info = idx.query('get_doc_info', { path: 'a/起点.md' })
  assert.deepEqual(info.outgoing, ['a/下一篇.markdown'])
  assert.deepEqual(info.unresolved, ['还没有'])
  assert.deepEqual(new Set(info.tags), new Set(['主题', '学习/中文', '随笔']))
  assert.deepEqual(idx.query('query_backlinks', { path: 'a/下一篇.markdown' }), [{ path: 'a/起点.md', title: '入口' }])
  assert.deepEqual(idx.query('get_graph_data', {}).edges.map(e => e.w), [2])
  idx.query('update_index_doc', { path: 'a/起点.md', content: '# 已改名' })
  assert.deepEqual(idx.query('query_backlinks', { path: 'a/下一篇.markdown' }), [])
  assert.deepEqual(idx.query('list_all_tags', {}), [])
  idx.query('remove_index_doc', { path: 'b/下一篇.md' })
  assert.equal(idx.resolve('other.md', '下一篇'), 'a/下一篇.markdown')
  assert.deepEqual(idx.query('get_index_status', {}), { vaultRoot: '/NoteLume', docs: 2, ready: true })
})

test('500 notes have bounded results and title, tag, content ranking', () => {
  const idx = new NotebookIndex('/NoteLume')
  for (let i = 0; i < 498; i++) idx.add(i + '.md', '# 测试 ' + i + '\n\n内容中包含鸿蒙 [[标题]]')
  idx.add('标签.md', '# 关键词\n\n#鸿蒙')
  idx.add('标题.md', '# 鸿蒙笔记')
  idx.rebuild()
  assert.equal(idx.docs.size, 500)
  assert.equal(idx.query('query_backlinks', { path: '标题.md' }).length, 498)
  const hits = idx.query('search_vault', { query: '鸿蒙', limit: 3 })
  assert.deepEqual(hits.map(h => h.matchedBy), ['title', 'tag', 'content'])
  assert.equal(idx.query('search_vault', { query: '#鸿蒙' })[0].path, '标签.md')
  assert.deepEqual(idx.search('   '), [])
})
