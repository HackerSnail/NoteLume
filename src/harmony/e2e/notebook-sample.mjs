// Plain Markdown shared between the mocked bridge and the on-device file picker.
export function notebookSample(count) {
  if (!Number.isSafeInteger(count) || count < 3) throw new Error('Use at least three notes')
  const docs = [
    { name:'欢迎使用 NoteLume.md', text:'# 沿途\n\n[[线路/冬季/河湾#出发|下一站]] #行程' },
    { name:'线路/冬季/河湾.md', text:'\uFEFF---\ntags: ["木桥, 旧址", 游记]\n---\n# 河湾\n\n## 出发\n\n从小港口 Harbor 沿小径前往[[山口]]。 #行程\n\n~~~md\n#样例 [[示范]]\n~~~' },
    { name:'线路/冬季/山口.markdown', text:'# 山口\n\n北面可以看到草甸。 #远山' },
  ]
  while (docs.length < count) {
    const id = docs.length
    docs.push({name:'日记/记录 '+id+'.md',text:'# 徒步 '+id+'\n\n林间小路。 #日记'})
  }
  return docs
}
