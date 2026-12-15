// image-exts.js —— 图片附件扩展名白名单：**JS 侧唯一真源**
//
// 为什么单开一个模块：这份白名单原本在三个地方各抄了一份（tauri-bridge.js 的 IMG_EXT_SET、
// site-export.js 的 IMG_EXT、attachments.js 的 IMG_EXTS），改一处漏两处就会出现
// 「文件树认它是图片、导出时又不当图片」这类只见于边角的自相矛盾。
// 现在三处都从这里取；判定函数也一并收在这里，免得各写一份 lastIndexOf 口径。
//
// Rust 侧 src-tauri/src/lib.rs 的 IMG_EXTS 跨语言没法共享，**改这里必须同步改那边**
// （lib.rs:261 与它的 is_image()），反之亦然。两边的口径由 src/tests/attachments.test.mjs
// 里那条「九项与 Rust 同口径」的断言钉住。
export const IMG_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico', 'avif']

const IMG_EXT_SET = new Set(IMG_EXTS)

/** 取扩展名（小写，不含点）。隐藏名（.png）不算：点号必须在文件名里出现过至少一次。 */
export function extOfPath(p) {
  const n = String(p == null ? '' : p).toLowerCase()
  const base = n.slice(n.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1) : ''
}

/** 这个库内路径是不是图片附件（大小写不敏感；纯字符串判定，不碰文件系统） */
export function isImageRel(p) {
  return IMG_EXT_SET.has(extOfPath(p))
}
