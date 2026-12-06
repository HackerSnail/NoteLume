/**
 * 临时文档按首行标题改名后的「保存到正式位置」提示（老师 2026-12-05 拍的板）：
 * 改名只解决了文件名难看，文件本身还在 `%TEMP%\NoteLume\scratch\`，系统清理临时目录会丢。
 *
 * 口径是「轻、可点、不打断」——所以不弹任何对话框，只在文件名旁挂一个按钮：
 * 常驻到用户处理为止，点了才走另存为；取消或失败就留着，用户可以再点。
 *
 * 为什么不叫「状态栏提示」：状态文字显示在 55d8aba 已经从界面上去掉了
 * （`setStatus` 现在只写 console + 重建 mac 菜单），这里沿用那条决策，不另起状态栏。
 */
export function createSaveHint({ el, onSave } = {}) {
  if (!el || typeof onSave !== 'function') {
    return { show() {}, hide() {}, visible: () => false, destroy() {} }
  }

  let shown = false
  let busy = false

  const hide = () => {
    if (!shown) return
    shown = false
    el.hidden = true
  }
  const show = () => {
    if (shown) return
    shown = true
    el.hidden = false
  }

  const onClick = async () => {
    if (busy) return // 连点只走一次另存为，避免叠出两个对话框
    busy = true
    el.disabled = true
    try {
      const ok = await onSave()
      // 成功才收：用户取消或写盘失败时提示继续留着，否则「会丢」的问题没被解决却消失了
      if (ok) hide()
    } catch (_) {
      // 另存为内部已经弹过错误框，这里只保证提示不消失、按钮恢复可点
    } finally {
      busy = false
      el.disabled = false
    }
  }

  el.addEventListener('click', onClick)

  return {
    show,
    hide,
    visible: () => shown,
    destroy() {
      el.removeEventListener('click', onClick)
    },
  }
}
