// highlight-toolbar.js —— 选区浮动工具栏（p5plan §6.4 + AI 排）
//
// 选中正文文字后贴在选区上方，两排放置：第一排高亮（七个预设色走 --highlight-*
// 变量跟主题换色 + 自选色 + 清除高亮），第二排 AI 任务（润色 / 续写 / 翻译 /
// 摘要 / 自定义提示词，点开结果浮层）。点预设色块若选区已是该色则取消（toggle 语义，
// 与加粗一致）。
//  · 按钮统一 mousedown + preventDefault：点下去不抢编辑器的 DOM 选区，否则一碰就散。
//  · 定位容器是 .editor-pane（与查找栏同层，position:relative 且是滚动容器），
//    滚动时按 scrollTop / scrollLeft 补正；上方放不下贴选区下方。
//  · 自选色：按钮点开挂在 body 上的调色板（fixed 定位，优先展在按钮上方），常用色
//    点一下直接上色；只有点面板里的「自制颜色…」才唤起原生 input[type=color] 取色框。
//    原生取色框不改变 PM 的 state 选区，change 时照常对 view.state.selection 生效。
//  · AI 动作由调用方注入（aiActions / onAi）：本模块不关心模型配置，点了就走。

import { HL_PRESETS } from './editor-schema.js'
import { setIcon } from './icons.js'
import { t } from './i18n.js'

/** 自选色调色板（三排：暖色 / 冷色 / 浅色，与七个预设色同一 7 列节奏），点一下直接上色 */
export const HL_CUSTOM_PALETTE = [
  '#ffd400', '#ffb300', '#ff9100', '#ff7043', '#ff5252', '#ff4081', '#e040fb',
  '#b388ff', '#7c4dff', '#536dfe', '#2196f3', '#00bcd4', '#00bfa5', '#4caf50',
  '#fff59d', '#ffe0b2', '#ffcdd2', '#e1bee7', '#bbdefb', '#b2dfdb', '#c8e6c9',
]

const HEX6_RE = /^#[0-9a-f]{6}$/i

/**
 * @param {object} deps
 * @param {HTMLElement} deps.paneEl 定位容器（.editor-pane）
 * @param {() => ({rect:DOMRect, has:boolean, color:string|null}|null)} deps.readState 当前选区状态；null = 不显示
 * @param {(color:string) => void} deps.applyColor 应用（或取消）一个高亮色
 * @param {() => void} deps.clear 清除选区内高亮
 * @param {() => Array<{id:string, label:string, icon:string}>} [deps.aiActions] 第二排 AI 任务清单
 * @param {(taskId:string) => void} [deps.onAi] 点 AI 任务的回调（调用方负责关浮窗与检查配置）
 */
export function createHighlightToolbar(deps) {
  const { paneEl, readState, applyColor, clear } = deps
  let bar = null
  let swatches = []
  let clearBtn = null
  let customInput = null // 原生取色器：隐藏着，只有「自制颜色…」才点它
  let customBtn = null // 自选色按钮：点开调色板
  let customDot = null // 按钮上的色点（当前自定义色 / 彩虹圈）
  let pop = null // 调色板面板（挂在 body）
  let popGrid = null
  let popCustom = null
  let popCustomLabel = null
  let paletteBtns = []
  let aiBtns = []
  let observer = null

  function build() {
    bar = document.createElement('div')
    bar.className = 'nl-hl-bar'
    bar.setAttribute('role', 'toolbar')
    bar.setAttribute('aria-label', t('hl.bar'))

    const row1 = document.createElement('div')
    row1.className = 'nl-hl-row'
    bar.appendChild(row1)

    swatches = HL_PRESETS.map((name) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'nl-hl-swatch'
      b.dataset.color = name
      b.title = t('hl.' + name)
      b.setAttribute('aria-label', t('hl.' + name))
      const dot = document.createElement('span')
      dot.className = 'nl-hl-dot'
      dot.style.background = 'var(--highlight-' + name + ')'
      b.appendChild(dot)
      // 保住编辑器选区：按下不移动焦点，click 时才动手
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', () => {
        closePalette()
        applyColor(name)
        sync()
      })
      row1.appendChild(b)
      return b
    })

    const sep = document.createElement('span')
    sep.className = 'nl-hl-sep'
    row1.appendChild(sep)

    // 原生取色器藏起来：不参与排版、点不到，只有调色板里的「自制颜色…」会 .click() 它
    customInput = document.createElement('input')
    customInput.type = 'color'
    customInput.className = 'nl-hl-custom'
    customInput.value = '#ffd400'
    customInput.tabIndex = -1
    customInput.setAttribute('aria-hidden', 'true')
    customInput.addEventListener('change', () => {
      applyColor(customInput.value)
      closePalette()
      sync()
    })
    row1.appendChild(customInput)

    // 自选色按钮：打开常用色调色板（直接点色块就上色，自制色才进原生取色框）
    customBtn = document.createElement('button')
    customBtn.type = 'button'
    customBtn.className = 'nl-hl-custom-btn'
    customBtn.title = t('hl.custom')
    customBtn.setAttribute('aria-label', t('hl.custom'))
    customBtn.setAttribute('aria-haspopup', 'dialog')
    customBtn.setAttribute('aria-expanded', 'false')
    customDot = document.createElement('span')
    customDot.className = 'nl-hl-custom-dot'
    customBtn.appendChild(customDot)
    customBtn.addEventListener('mousedown', (e) => e.preventDefault())
    customBtn.addEventListener('click', () => {
      if (pop && !pop.hidden) closePalette()
      else openPalette()
    })
    row1.appendChild(customBtn)

    clearBtn = document.createElement('button')
    clearBtn.type = 'button'
    clearBtn.className = 'nl-hl-clear'
    clearBtn.textContent = t('hl.clear')
    clearBtn.addEventListener('mousedown', (e) => e.preventDefault())
    clearBtn.addEventListener('click', () => {
      closePalette()
      clear()
      sync()
    })
    row1.appendChild(clearBtn)

    // 第二排：AI 任务（清单由调用方注入；无配置时也渲染，点了让调用方引导去设置）
    if (typeof deps.aiActions === 'function' && typeof deps.onAi === 'function') {
      const row2 = document.createElement('div')
      row2.className = 'nl-hl-row nl-hl-ai'
      row2.setAttribute('aria-label', t('ai.title'))
      bar.appendChild(row2)
      aiBtns = deps.aiActions().map((a) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'nl-hl-ai-btn'
        b.title = a.title || a.label
        b.setAttribute('aria-label', a.title || a.label)
        setIcon(b, a.icon || 'sparkle', a.label)
        b.addEventListener('mousedown', (e) => e.preventDefault())
        b.addEventListener('click', () => deps.onAi(a.id))
        row2.appendChild(b)
        return b
      })
    }

    paneEl.appendChild(bar)
  }

  function buildPalette() {
    pop = document.createElement('div')
    pop.className = 'nl-hl-pop'
    pop.hidden = true
    pop.setAttribute('role', 'dialog')
    pop.setAttribute('aria-label', t('hl.custom'))

    popGrid = document.createElement('div')
    popGrid.className = 'nl-hl-pop-grid'
    popGrid.setAttribute('role', 'group')
    popGrid.setAttribute('aria-label', t('hl.palette'))
    paletteBtns = HL_CUSTOM_PALETTE.map((hex) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'nl-hl-pop-swatch'
      b.dataset.hex = hex
      b.title = hex
      b.setAttribute('aria-label', hex)
      b.style.background = hex
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', () => {
        applyColor(hex)
        closePalette()
        sync()
      })
      popGrid.appendChild(b)
      return b
    })
    pop.appendChild(popGrid)

    // 自制颜色：点它才唤起原生取色框
    popCustom = document.createElement('button')
    popCustom.type = 'button'
    popCustom.className = 'nl-hl-pop-custom'
    popCustom.title = t('hl.customPick')
    popCustom.setAttribute('aria-label', t('hl.customPick'))
    const ring = document.createElement('span')
    ring.className = 'nl-hl-pop-ring'
    popCustomLabel = document.createElement('span')
    popCustomLabel.textContent = t('hl.customPick')
    popCustom.append(ring, popCustomLabel)
    popCustom.addEventListener('mousedown', (e) => e.preventDefault())
    popCustom.addEventListener('click', () => {
      if (customInput) customInput.click()
    })
    pop.appendChild(popCustom)
  }

  function placePalette() {
    const r = customBtn.getBoundingClientRect()
    const pw = pop.offsetWidth
    const ph = pop.offsetHeight
    let left = r.left + r.width / 2 - pw / 2
    left = Math.max(6, Math.min(left, window.innerWidth - pw - 6))
    const frame = paneEl.closest('#app')?.getBoundingClientRect()
    const minTop = (frame?.top || 0) + 6
    const maxBottom = (frame?.bottom || window.innerHeight) - 6
    let top = r.top - ph - 8
    if (top < minTop) top = r.bottom + 8
    top = Math.max(minTop, Math.min(top, maxBottom - ph))
    pop.style.left = Math.round(left) + 'px'
    pop.style.top = Math.round(top) + 'px'
  }

  function openPalette() {
    if (!pop) buildPalette()
    if (!pop.parentNode) document.body.appendChild(pop)
    pop.hidden = false
    customBtn.setAttribute('aria-expanded', 'true')
    refreshPaletteActive()
    placePalette()
    document.addEventListener('pointerdown', onDocDown, true)
    window.addEventListener('resize', closePalette)
  }

  function closePalette() {
    if (!pop || pop.hidden) return
    pop.hidden = true
    if (customBtn) customBtn.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', onDocDown, true)
    window.removeEventListener('resize', closePalette)
  }

  function onDocDown(e) {
    if (!pop || pop.hidden) return
    if (pop.contains(e.target) || (customBtn && customBtn.contains(e.target))) return
    closePalette()
  }

  function currentHex(color) {
    return typeof color === 'string' && HEX6_RE.test(color) ? color.toLowerCase() : ''
  }

  function refreshPaletteActive() {
    if (!paletteBtns.length) return
    const st = readState()
    const hex = currentHex(st && st.color)
    for (const b of paletteBtns) b.classList.toggle('active', !!hex && b.dataset.hex === hex)
  }

  function place(rect) {
    const pane = paneEl.getBoundingClientRect()
    // 标签条和格式栏在正文上方吸顶，不能让选区工具条挡住它们。
    let top = pane.top
    for (const header of paneEl.querySelectorAll(':scope > .nl-pane-strip, :scope > .nl-fmt-bar')) {
      if (header.offsetHeight) top = Math.max(top, header.getBoundingClientRect().bottom)
    }
    const bw = bar.offsetWidth
    const bh = bar.offsetHeight
    let x = rect.left + rect.width / 2 - bw / 2
    x = Math.max(pane.left + 6, Math.min(x, pane.right - bw - 6))
    let y = rect.top - bh - 8
    if (y < top + 4) y = rect.bottom + 8
    y = Math.max(top + 4, Math.min(y, pane.bottom - bh - 4))
    // 容器是滚动容器：坐标换算成内容坐标（与查找栏同一套补正）
    bar.style.left = x - pane.left + paneEl.scrollLeft + 'px'
    bar.style.top = y - pane.top + paneEl.scrollTop + 'px'
  }

  function refreshActive(st) {
    for (const b of swatches) b.classList.toggle('active', st.color === b.dataset.color)
    clearBtn.disabled = !st.has
    const hex = currentHex(st.color)
    // 当前选区是某个 hex 时：取色器记住它、按钮色点显示它、调色板里对应的色块点亮
    if (hex) customInput.value = hex
    customDot.style.background = hex
    for (const b of paletteBtns) b.classList.toggle('active', !!hex && b.dataset.hex === hex)
  }

  /** 语言切换：文案直接重取，不重建 DOM（可见状态下位置与激活态不动） */
  function relabel() {
    if (!bar) return
    bar.setAttribute('aria-label', t('hl.bar'))
    swatches.forEach((b) => {
      b.title = t('hl.' + b.dataset.color)
      b.setAttribute('aria-label', t('hl.' + b.dataset.color))
    })
    customBtn.title = t('hl.custom')
    customBtn.setAttribute('aria-label', t('hl.custom'))
    clearBtn.textContent = t('hl.clear')
    if (pop) {
      pop.setAttribute('aria-label', t('hl.custom'))
      popGrid.setAttribute('aria-label', t('hl.palette'))
      popCustom.title = t('hl.customPick')
      popCustom.setAttribute('aria-label', t('hl.customPick'))
      popCustomLabel.textContent = t('hl.customPick')
    }
    if (typeof deps.aiActions === 'function') {
      const acts = deps.aiActions()
      aiBtns.forEach((b, i) => {
        const a = acts[i]
        if (!a) return
        b.title = a.title || a.label
        b.setAttribute('aria-label', a.title || a.label)
        setIcon(b, a.icon || 'sparkle', a.label)
      })
    }
  }

  function onScroll() {
    closePalette()
    if (bar.classList.contains('show')) sync()
  }

  /** 每次选区变化（PM 事务 / 语言切换）后调用：按 readState 决定显隐与位置 */
  function sync() {
    if (!bar) build()
    const st = readState()
    if (!st || !st.rect) {
      hide()
      return
    }
    if (!bar.classList.contains('show')) {
      bar.classList.add('show')
      paneEl.addEventListener('scroll', onScroll)
      document.addEventListener('keydown', onEsc, true)
      if (typeof ResizeObserver !== 'undefined') {
        observer ??= new ResizeObserver(onScroll)
        observer.observe(paneEl)
      }
    }
    place(st.rect)
    refreshActive(st)
  }

  function onEsc(e) {
    if (e.key !== 'Escape') return
    if (pop && !pop.hidden) {
      e.preventDefault()
      e.stopPropagation()
      closePalette()
      return
    }
    if (bar.classList.contains('show')) {
      e.preventDefault()
      e.stopPropagation()
      hide()
    }
  }

  function hide() {
    if (!bar) return
    closePalette()
    bar.classList.remove('show')
    observer?.disconnect()
    paneEl.removeEventListener('scroll', onScroll)
    document.removeEventListener('keydown', onEsc, true)
  }

  function destroy() {
    hide()
    pop?.remove()
    bar?.remove()
  }
  return { sync, hide, relabel, destroy }
}
