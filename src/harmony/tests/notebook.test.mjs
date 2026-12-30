import { test } from 'node:test'
import assert from 'node:assert/strict'
import { treeOf, relativeTo, NotebookIndex, sourceMeta } from '../notebook.js'

test('source headings, tags and duplicate anchors use document offsets after frontmatter', () => {
  for (const newline of ['\n', '\r\n']) {
    const text = [
      '\uFEFF---', '# 注释', 'title: 标题', '...', '# 行程', '', '## 渡口', '',
      '> ## 渡口', '', '~~~markdown', '## 渡口', '#代码', '~~~', '',
      '沿岸出发 ⛰️ #户外/徒步', '', '**渡口**', '-----', '',
      '<a id="word_ref"></a>桥边', '', '## Late **Start**', '',
    ].join(newline)
    const { outline, tags, anchors } = sourceMeta(text)
    assert.deepEqual(outline.map(h => [h.text, h.level]), [['行程',1],['渡口',2],['渡口',2],['Late Start',2]])
    assert.deepEqual(tags, ['户外/徒步'])
    assert.equal(anchors.get('渡口'), text.indexOf('## 渡口'))
    assert.equal(anchors.get('渡口-1'), text.indexOf('**渡口**'))
    assert.equal(outline[2].sourceAnchor, '渡口-1')
    assert.equal(anchors.get('late-start'), text.indexOf('## Late'))
    assert.equal(anchors.get('word_ref'), text.indexOf('<a id='))
    assert.equal(anchors.has('渡口-2'), false)
  }
})

test('source navigation does not inherit data from a previous tab without headings', () => {
  assert.deepEqual(sourceMeta('只有正文。'), {outline: [], tags: [], anchors: new Map()})
  assert.deepEqual(sourceMeta('河岸\n====\n').outline, [{text:'河岸',level:1,pos:0,sourceAnchor:'河岸'}])
  assert.deepEqual(sourceMeta('    # 代码\n\n正文').outline, [])
})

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

test('editor markup, quoted properties and raw section links use the same note identity throughout export', () => {
  const idx = new NotebookIndex('/NoteLume')
  idx.add('记录/出发.md', [
    '\uFEFF---', '# 注释', 'tags: ["路, 标", "冬季", 2026]', '...', '~~~md',
    '# 假标题', '#错误 [[例子]]', '~~~', '## 行程', '# 山里',
    '[[终点#车站|车票]] [[终点]] #TRIP/冬天 ![[山.png]]',
    '行内 ' + '\x60#示范 [[例子]]\x60' + ' [回到文首](#开头) [目录](<#目录>) \\#转义',
  ].join('\r\n'))
  idx.add('记录/终点.md', '# 车票\n\n本周 #trip/冬天')
  idx.add('记录/终点.markdown', '## 另一个终点')
  idx.add('例子.md', '# 单独的文档')
  idx.rebuild()
  const info = idx.query('get_doc_info', { path: '记录/出发.md' })
  assert.equal(info.title, '山里')
  assert.deepEqual(info.tags.sort(), ['路, 标', '冬季', '2026', 'TRIP/冬天'].sort())
  assert.deepEqual(info.outgoing, ['记录/终点.md'])
  assert.deepEqual(info.unresolved, [])
  assert.equal(idx.query('query_backlinks', { path: '记录/终点.md' }).length, 1)
  assert.deepEqual(idx.query('query_backlinks', { path: '例子.md' }), [])
  assert.equal(idx.resolve('记录/出发.md', '终点.markdown#章节'), '记录/终点.markdown')
  assert.equal(idx.resolve('记录/出发.md', '../../例子'), null)
  assert.equal(idx.query('query_tag', { tag: ' #Trip/冬天 ' }).length, 2)
  assert.deepEqual(idx.query('build_site_graph', {}).wiki[0],
    { from: '记录/出发.md', target: '终点#车站', to: '记录/终点.md' })
})

test('bad YAML and empty tags do not mask other notes or leak into a bare # search', () => {
  const idx = new NotebookIndex('/NoteLume')
  idx.add('空.md', '---\ntags: [alpha, false, null, {}]\n---\n仅属性')
  idx.add('一.md', '---\ntags: [\n---\n## 仍然可以查找\n\n#可见')
  idx.rebuild()
  assert.deepEqual(idx.search('#').map(item => item.path), ['一.md'])
  assert.equal(idx.search('仍然')[0].matchedBy, 'title')
  assert.deepEqual(idx.query('query_tag', {tag:'alpha'}), [{path:'空.md',title:'空'}])
  assert.deepEqual(idx.docs.get('一.md').tags, ['可见'])
})

test('setext headings are indexed and a link to the same note is only retained for export', () => {
  const idx = new NotebookIndex('/NoteLume')
  idx.add('日记/001.md', '木桥与小径\r\n====\r\n\r\n继续向北。')
  idx.add('日记/002.md', '河畔\n---\n\n晴。')
  idx.add('日记/003.md', '~~~md\n这是示例\n===\n~~~')
  idx.add('日记/004.md', '# 行程\n\n[[004#返程]] [[001]]\n\n## 返程')
  idx.rebuild()
  assert.equal(idx.search('木桥')[0].matchedBy, 'title')
  assert.equal(idx.docs.get('日记/002.md').title, '河畔')
  assert.equal(idx.docs.get('日记/003.md').title, '003')
  assert.deepEqual(idx.query('query_backlinks', {path:'日记/004.md'}), [])
  assert.deepEqual(idx.docs.get('日记/004.md').outgoing, ['日记/001.md'])
  assert.deepEqual(idx.query('build_site_graph', {}).wiki[0],
    {from:'日记/004.md', target:'004#返程', to:'日记/004.md'})
})
