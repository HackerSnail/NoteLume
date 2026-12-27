// delete-guard.js —— 删除磁盘文件 / 文件夹后的「自动保存别把它写回来」判定
//
// 左栏删除只动磁盘：顶部标签页、编辑区、光标一概留着（两处各管各的）。但自动保存写盘走
// write_md_file，Rust 侧写前会 create_dir_all(parent)——不拦的话，待触发的那次自动保存
// 会把刚删掉的目录和文件原地重建回来，等于删了个寂寞。
//
// 判定只看路径：与删掉的那项相同，或位于被删目录之内，都算「已从库中删除」。
// 比较前统一分隔符、去掉首尾多余的斜杠，兼容 Windows 传进来的反斜杠。

function norm(p) {
  return String(p == null ? '' : p)
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
}

/** 库内相对路径归一化（判等 / 判前缀前统一走这里） */
export function normalizeRel(p) {
  return norm(p)
}

/** rel 是否落在被删项 base（文件或目录）的范围内 */
export function isUnderRemovedPath(rel, base) {
  const r = norm(rel)
  const b = norm(base)
  if (!r || !b) return false
  return r === b || r.startsWith(b + '/')
}

/** 从一批相对路径里挑出受影响的（保持原顺序，返回原项） */
export function pickAffected(rels, base) {
  return (rels || []).filter((r) => isUnderRemovedPath(r, base))
}
