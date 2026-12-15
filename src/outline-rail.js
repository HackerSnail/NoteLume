// outline-rail.js —— 正文两侧的大纲悬浮条（紧凑短横 / 悬停展开 / 📌 固定）
//
// 与左栏「大纲」页签是两套入口：这条不占栏位——侧栏停在「文件」、甚至整栏收起、
// 只看正文时，大纲依然在，正好用上宽屏两侧的空白。设计口径（群反馈 2026-12-03）：
//   · 紧凑态 = 一列短横，层级靠长短与缩进区分；当前小节那条变蓝、变长
//   · 鼠标移到这条上才展开成带标题文字的纵向列表，条目按层级缩进
//   · 面板上的 📌 固定住，鼠标移开也不收
//   · 位置可放左侧或右侧，也可关掉（二选一，不同时出现）
//
// 纯逻辑（normalizeRailSide / activeIndex / compactRows）不碰 DOM，可 Node 单测。
import { t } from './i18n.js'
import { setIcon } from './icons.js'

/** 合法位置：'left' | 'right' | 'off'。默认右侧 —— 阅读是从左往右，右侧那条对视线打扰更小
 *  （2026-12-15 反馈：默认在左、且钉住时压正文，建议默认右） */
export const RAIL_SIDES = ['left', 'right', 'off']

/** 任何来源（localStorage 脏值 / 旧版本）归一成三选一，非法值落 right */
export function normalizeRailSide(raw) {
  return raw === 'left' || raw === 'off' ? raw : 'right'
}

/**
 * 当前读到的文档位置落在第几个标题下（二分：标题 pos 单调递增）。
 * @param {Array<{pos:number}>} items
 * @param {number} pos 视口顶部对应的文档位置
 * @returns {number} 下标；-1 = 还在第一个标题之前
 */
export function activeIndex(items, pos) {
  const list = Array.isArray(items) ? items : []
  const p0 = Number(pos)
  if (!list.length || !Number.isFinite(p0)) return -1
  const posOf = (it) => (it == null ? NaN : Number(it.pos))
  let lo = 0
  let hi = list.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const p = posOf(list[mid])
    if (!Number.isFinite(p)) {
      // 脏数据里真出现过 null / undefined 成员：取不到 pos 就不知道往哪半边收，
      // 二分到此为止，退回线性扫一遍（正常数据走不到这里，代价可以忽略）
      return lastAtOrBefore(list, p0, posOf)
    }
    if (p <= p0) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

function lastAtOrBefore(list, p0, posOf) {
  let ans = -1
  for (let i = 0; i < list.length; i++) {
    const p = posOf(list[i])
    if (Number.isFinite(p) && p <= p0) ans = i
  }
  return ans
}

/**
 * 这条该放哪一侧、x 落在哪（坐标都相对 host 左上角）。纯计算，方便单测。
 * 规则：优先用户选的那侧；那侧留白不够就换到另一侧；两侧都挤不下返回 null（调用方隐藏）。
 * @param {object} g
 * @param {'left'|'right'} g.side 用户选的位置
 * @param {number} g.hostLeft host 左边
 * @param {number} g.paneLeft / g.paneRight 窗格左右边界（不给出去）
 * @param {number} g.contentLeft / g.contentRight 正文框左右边界
 * @param {number} g.padLeft / g.padRight 正文框内边距（纯空白，可占用）
 * @param {boolean} g.hasGutter 左侧是否有行号装订线（占着那边距，不能占）
 * @param {number} g.railW / g.gap 条宽与离文字的最小间距
 * @param {number} g.panelW 展开面板宽度（决定面板能不能朝外放）
 * @returns {{side:'left'|'right', x:number, panelOut:boolean}|null} panelOut=面板朝外开（远离正文）
 */
export function railPlacement(g) {
  const minX = g.paneLeft - g.hostLeft + 2
  const maxX = g.paneRight - g.hostLeft - g.railW - 2
  const padL = g.hasGutter ? 0 : Number(g.padLeft) || 0
  const padR = Number(g.padRight) || 0
  const xLeft = g.contentLeft - g.hostLeft + padL - g.gap - g.railW // 右端离文字 gap
  const xRight = g.contentRight - g.hostLeft - padR + g.gap
  const fitLeft = xLeft >= minX
  const fitRight = xRight <= maxX
  const want = g.side === 'right' ? 'right' : 'left'
  // 面板朝哪边开：朝内（朝正文）会压住正文，而钉住时面板是常驻的 —— 2026-12-15 反馈的
  // 「钉住会遮挡正文内容」就是这条。所以那侧留白塞得下面板就朝外（远离正文），塞不下才退回朝内。
  const panelW = Number(g.panelW) || 0
  const pick = (side, x) => ({
    side,
    x,
    // 没给面板宽度（老调用 / 单测）时不声称能朝外：朝内是既有行为，保守一点
    panelOut: panelW > 0 && (side === 'left' ? x - minX >= panelW : maxX - x >= panelW),
  })
  if (want === 'left' && fitLeft) return pick('left', xLeft)
  if (want === 'right' && fitRight) return pick('right', xRight)
  // 首选那侧没空间：换到有空间的一侧，比直接消失有用
  if (fitLeft) return pick('left', xLeft)
  if (fitRight) return pick('right', xRight)
  return null
}

/**
 * 紧凑态要画哪几行：条目太多时优先留一二级标题，仍太多就等间隔采样，
 * 中间省掉的部分用「⋮」表示（gap > 0）。当前章节必须留在可见行里。
 * @param {Array<{level:number}>} items
 * @param {number} maxRows 竖向能放下的行数
 * @param {number} [act] 当前章节下标
 * @returns {Array<{index:number, gap:number}>} gap = 与上一行之间省略了几条
 */
export function compactRows(items, maxRows, act = -1) {
  const list = Array.isArray(items) ? items : []
  const n = list.length
  if (!n) return []
  const max = Math.max(1, Math.floor(Number(maxRows)) || 1)
  if (n <= max) return list.map((_, i) => ({ index: i, gap: 0 }))

  const lv = (i) => {
    const v = Math.floor(Number(list[i] && list[i].level))
    return Number.isFinite(v) ? Math.min(6, Math.max(1, v)) : 1
  }
  let picks = []
  for (let i = 0; i < n; i++) if (lv(i) <= 2) picks.push(i)
  if (!picks.length) picks = list.map((_, i) => i)
  if (picks.length > max) {
    // 等间隔采样：保证首尾在列，中间按比例取
    const step = (picks.length - 1) / (max - 1 || 1)
    const out = []
    for (let k = 0; k < max; k++) out.push(picks[Math.round(k * step)])
    picks = [...new Set(out)]
  }
  // 当前章节被采样漏掉时，替换最近的一行——否则滚动到某节，蓝条却不在列里
  const active = Math.floor(Number(act))
  if (Number.isFinite(active) && active >= 0 && active < n && !picks.includes(active)) {
    let best = 0
    for (let k = 1; k < picks.length; k++) {
      if (Math.abs(picks[k] - active) < Math.abs(picks[best] - active)) best = k
    }
    picks[best] = active
    picks = [...new Set(picks)].sort((a, b) => a - b)
  }
  return picks.map((i, k) => ({ index: i, gap: k ? i - picks[k - 1] - 1 : 0 }))
}

// —— 以下是 DOM 层 ——

const RAIL_W = 34 // 紧凑条自身宽度（含 hover 热区）
const GAP = 6 // 与正文文字的间距
const PANEL_W = 252 // 展开面板宽度（与 style.css 的 .nl-rail-panel width 同一口径）
const ROW_H = 9 // 紧凑态一行占高（条 2px + 间距）
const PIN_KEY = 'nl-outline-rail-pin'

/**
 * @param {object} deps
 * @param {HTMLElement} deps.host 定位宿主（.editor-pane，position:relative）
 * @param {() => HTMLElement|null} deps.getPaneEl 当前焦点窗格的滚动容器
 * @param {() => Array} deps.getItems 大纲条目（与左栏同源）
 * @param {() => object|null} deps.getView 当前窗格 ProseMirror 视图（用于算当前章节）
 * @param {(pos:number) => void} deps.jumpTo 点条目跳转
 * @param {() => string} deps.getSide 当前位置（'left'|'right'|'off'）
 * @param {() => boolean} [deps.isSourceMode] 是否在源码模式（那时整条隐藏）
 */
export function createOutlineRail(deps) {
  const { host, getPaneEl, getItems, getView, jumpTo, getSide, isSourceMode } = deps
  if (!host) return { sync() {}, setSide() {}, destroy() {} }

  const rail = document.createElement('div')
  rail.className = 'nl-rail'
  rail.hidden = true
  rail.setAttribute('role', 'navigation')
  rail.setAttribute('aria-label', t('outline.railTitle'))

  const ticks = document.createElement('div')
  ticks.className = 'nl-rail-ticks'
  const panel = document.createElement('div')
  panel.className = 'nl-rail-panel'
  const head = document.createElement('div')
  head.className = 'nl-rail-head'
  const title = document.createElement('span')
  title.className = 'nl-rail-title'
  title.textContent = t('outline.railTitle')
  const pin = document.createElement('button')
  pin.type = 'button'
  pin.className = 'nl-rail-pin'
  head.append(title, pin)
  const list = document.createElement('div')
  list.className = 'nl-rail-list'
  panel.append(head, list)
  rail.append(ticks, panel)
  host.appendChild(rail)

  let act = -1
  let lockAct = 0 // 点击跳转后的短暂锁：这期间不按滚动位置重算当前章节
  let rows = []
  let raf = 0
  let pinned = false
  try {
    pinned = localStorage.getItem(PIN_KEY) === '1'
  } catch (e) {
    /* 隐私模式：不记忆，本次照常 */
  }

  function setPinned(on) {
    pinned = !!on
    rail.classList.toggle('pinned', pinned)
    try {
      localStorage.setItem(PIN_KEY, pinned ? '1' : '0')
    } catch (e) {
      /* ignore */
    }
    syncPin()
    if (pinned) scrollActiveIntoView()
  }

  function syncPin() {
    pin.title = pinned ? t('outline.railUnpin') : t('outline.railPin')
    pin.setAttribute('aria-label', pin.title)
    pin.setAttribute('aria-pressed', pinned ? 'true' : 'false')
    setIcon(pin, 'pin', '')
  }

  pin.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    setPinned(!pinned)
  })

  // 指针进面板时把当前条目滚进视野（列表可能很长）
  rail.addEventListener('pointerenter', () => requestAnimationFrame(scrollActiveIntoView))

  function scrollActiveIntoView() {
    const cur = list.querySelector('.nl-rail-item.active')
    if (!cur) return
    try {
      cur.scrollIntoView({ block: 'nearest' })
    } catch (e) {
      /* 无布局环境 */
    }
  }

  /** 当前章节：取窗格顶部往下 1/5 处的文档位置（避开顶部工具栏遮挡区） */
  function computeActive() {
    const items = getItems() || []
    if (!items.length) return -1
    const view = getView && getView()
    const paneEl = getPaneEl && getPaneEl()
    if (!view || !view.posAtCoords || !paneEl) return act
    const rect = paneEl.getBoundingClientRect()
    if (!rect.height) return act
    const y = rect.top + Math.min(140, Math.max(40, rect.height * 0.2))
    let pos = null
    try {
      const found = view.posAtCoords({ left: rect.left + rect.width / 2, top: y })
      pos = found && Number.isFinite(found.pos) ? found.pos : null
    } catch (e) {
      return act // 源码模式 / 虚拟窗口坐标：保持上次结果
    }
    if (pos == null) return act
    const i = activeIndex(items, pos)
    return i < 0 ? 0 : i
  }

  function applyActive(next) {
    act = next
    for (const el of ticks.children) {
      el.classList.toggle('active', Number(el.dataset.i) === act)
    }
    for (const el of list.children) {
      el.classList.toggle('active', Number(el.dataset.i) === act)
    }
  }

  function paintActive() {
    // 刚点过条目：跳转触发的滚动会立刻把「当前章节」算回上一节（标题落在视图中间，
    // 比 1/5 那条线还低），用户刚点的那条高亮就被抢走。短暂锁定，让点击结果先站住。
    if (Date.now() < lockAct) return
    const next = computeActive()
    if (next === act) return
    applyActive(next)
    // 面板正开着（悬停或已固定）时，让当前条目跟着滚进来——否则长文档滚到下半截，
    // 列表还停在开头，用户看不到自己读到哪了
    if (pinned || rail.matches(':hover')) scrollActiveIntoView()
  }

  function schedulePaint() {
    if (raf) return
    raf = requestAnimationFrame(() => {
      raf = 0
      paintActive()
    })
  }

  function renderTicks(items) {
    const h = getPaneEl() ? getPaneEl().clientHeight : 0
    const maxRows = Math.max(6, Math.floor((h * 0.62) / ROW_H))
    rows = compactRows(items, maxRows, act)
    ticks.innerHTML = ''
    for (const row of rows) {
      const item = items[row.index] || {}
      if (row.gap > 0) {
        const gap = document.createElement('span')
        gap.className = 'nl-rail-gap'
        gap.textContent = '⋮'
        gap.setAttribute('aria-hidden', 'true')
        ticks.appendChild(gap)
      }
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'nl-rail-tick'
      b.dataset.i = String(row.index)
      b.style.setProperty('--lv', String(Math.min(6, Math.max(1, Math.floor(Number(item.level)) || 1))))
      b.title = item.text || t('outline.emptyTitle')
      b.setAttribute('aria-label', b.title)
      b.classList.toggle('active', row.index === act)
      b.addEventListener('click', () => jump(row.index))
      const bar = document.createElement('span')
      bar.className = 'nl-rail-bar'
      b.appendChild(bar)
      ticks.appendChild(b)
    }
  }

  function renderList(items) {
    list.innerHTML = ''
    items.forEach((item, i) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'nl-rail-item'
      b.dataset.i = String(i)
      b.style.setProperty('--lv', String(Math.min(6, Math.max(1, Math.floor(Number(item.level)) || 1))))
      b.textContent = item.text || t('outline.emptyTitle')
      b.title = b.textContent
      b.classList.toggle('active', i === act)
      b.addEventListener('click', () => jump(i))
      list.appendChild(b)
    })
  }

  function jump(i) {
    const items = getItems() || []
    const item = items[i]
    if (!item) return
    applyActive(i) // 立刻高亮，不等滚动事件
    lockAct = Date.now() + 500
    if (jumpTo) jumpTo(item.pos)
  }

  /**
   * 定位：量一遍几何，丢给 railPlacement 算。
   * 留白不够时允许占用正文自己的左右内边距（那是纯空白，压不到字）；
   * 行号装订线占着左边距，开了行号时左侧视为没空间。
   * 两侧都挤不下就返回 false，调用方隐藏——设计口径是「利用横屏两侧太空的空间」，
   * 硬挤会压到行号或首字，不如不显示。
   * @returns {boolean} 是否放得下
   */
  function layout() {
    const paneEl = getPaneEl && getPaneEl()
    if (!paneEl) return false
    const hostRect = host.getBoundingClientRect()
    const paneRect = paneEl.getBoundingClientRect()
    const contentEl = paneEl.querySelector('.editor') || paneEl
    if (!paneRect.width) return false
    const contentRect = contentEl.getBoundingClientRect()
    const cs = getComputedStyle(contentEl)
    const place = railPlacement({
      side: getSide ? getSide() : 'left',
      hostLeft: hostRect.left,
      paneLeft: paneRect.left,
      paneRight: paneRect.right,
      contentLeft: contentRect.left,
      contentRight: contentRect.right,
      padLeft: parseFloat(cs.paddingLeft),
      padRight: parseFloat(cs.paddingRight),
      hasGutter: contentEl.classList.contains('nl-has-gutter'),
      railW: RAIL_W,
      gap: GAP,
      panelW: PANEL_W,
    })
    if (!place) return false
    rail.dataset.side = place.side
    // 面板朝外 / 朝内：朝外是远离正文（钉住时常驻也不压字），见 railPlacement 的注释
    rail.dataset.panel = place.panelOut ? 'out' : 'in'
    rail.style.left = Math.round(place.x) + 'px'
    return true
  }

  /** 数据 / 位置 / 主题 / 编辑模式变化后整体重画 */
  function sync() {
    const side = getSide ? getSide() : 'left'
    const items = getItems() || []
    // 源码模式不出现：那时滚动的是 CodeMirror 的 .cm-scroller，标题位置是行号一套坐标，
    // 而跳转还是走 ProseMirror（被 display:none 藏着），亮着一条不会动、点也不跳的东西，
    // 不如整条收起来
    const inSource = !!(isSourceMode && isSourceMode())
    const show = side !== 'off' && !inSource && items.length >= 2
    if (!show) {
      rail.hidden = true
      ticks.innerHTML = ''
      list.innerHTML = ''
      rows = []
      return
    }
    act = computeActive()
    renderTicks(items)
    // 重画列表前记住滚动位置：固定着面板时正文一改动就重建，滚动条不能每次弹回顶部
    const keepTop = list.scrollTop
    renderList(items)
    list.scrollTop = keepTop
    syncPin()
    // 先量再决定要不要露面：两侧都没留白时整条隐藏，不跟行号抢地方
    rail.hidden = false
    const fits = layout()
    rail.hidden = !fits
  }

  function setSide() {
    sync()
  }

  // 滚动与尺寸变化都要重算：滚动改当前章节，尺寸改左右定位。
  // 滚动容器不一定是 .nl-pane 本身——源码模式滚的是里面 CodeMirror 的 .cm-scroller，
  // 长文档某些布局下也可能是 .editor；只认 .nl-pane 的话高亮就不跟着走了。
  // 改成「滚的是本窗格自己或它内部任何元素都算」。
  const onScroll = (e) => {
    if (rail.hidden) return
    const t = e.target
    const paneEl = getPaneEl && getPaneEl()
    if (!paneEl || !t || t.nodeType !== 1) return
    if (t !== paneEl && !paneEl.contains(t)) return
    schedulePaint()
  }
  document.addEventListener('scroll', onScroll, true)
  // 尺寸变了要整条重算：不仅是挪位置——先前因两侧没留白而隐藏的，窗口拉宽后要回来。
  // 拖窗口 / 拖分隔条会连发几十次 resize，走 rAF 合并到一帧，免得每来一次就重排一遍列表
  let syncRaf = 0
  function scheduleSync() {
    if (syncRaf) return
    syncRaf = requestAnimationFrame(() => {
      syncRaf = 0
      sync()
    })
  }
  let ro = null
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => scheduleSync())
    ro.observe(host)
  }
  window.addEventListener('resize', scheduleSync)

  syncPin()

  return {
    sync,
    setSide,
    /** 实际显示在哪一侧（'' = 当前没显示）：首选侧没空间时可能自动换边 */
    visibleSide() {
      return rail.hidden ? '' : rail.dataset.side || ''
    },
    destroy() {
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', scheduleSync)
      if (ro) ro.disconnect()
      if (raf) cancelAnimationFrame(raf)
      if (syncRaf) cancelAnimationFrame(syncRaf)
      if (rail.parentNode) rail.parentNode.removeChild(rail)
    },
  }
}
