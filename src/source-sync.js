// source-sync.js —— 「进入源码模式时展示哪份文本」的纯判定（无 DOM / 无依赖，可 Node 单测）
//
// 保存与进入源码共用这份正文。编辑器内部行尾已统一为 LF。
export function resolveSourceText({ modelDirty, rawSource, serialized }) {
  if (!modelDirty && rawSource != null) return rawSource
  // 富文本不表示文件末尾的空行。保留原有数量，也不吃掉序列化器自己生成的换行。
  if (!serialized || !rawSource?.endsWith('\n')) return serialized
  const missing = trailingLines(rawSource) - trailingLines(serialized)
  return missing > 0 ? serialized + '\n'.repeat(missing) : serialized
}

function trailingLines(text) {
  let i = text.length
  while (i > 0 && text[i - 1] === '\n') i--
  return text.length - i
}
