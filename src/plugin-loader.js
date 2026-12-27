// plugin-loader.js —— 批次 F1：文件夹化插件包 + manifest 权限同意（软闸门）
// 插件 = <vault>/.notelume-plugins/<id>/{manifest.json, main.js}，运行在主线程、无沙箱（用户自担风险）。
// 加载时先读校验过的源码快照，确认后才执行这一份代码。
// 授权和会话检查仍不提供运行沙箱（隔离见 F3）。编辑器 keymap/inputRule 仍用
// state.reconfigure 运行时热注入；schema（node/mark spec）创建后不可变，扩展节点属 F2。
import { listPlugins, readPlugin } from './tauri-bridge.js'
import { setIcon } from './icons.js'
import { keymap } from 'prosemirror-keymap'
import { Plugin } from 'prosemirror-state'
import { schema } from './editor-schema.js'
import { parseAndValidateManifest, needsConsent, newPerms, scopeMeta } from './plugin-manifest.js'
import { pluginConsentDialog } from './plugin-consent-dialog.js'
import { t } from './i18n.js'

const DISABLED_KEY = 'nl-disabled-plugins'
// 旧版仅凭插件 ID 授权，无法确认来源和代码，升级后须重新询问。
const CONSENT_KEY = 'nl-plugin-consent:v2:'

function loadDisabled() {
  try {
    return new Set(JSON.parse(localStorage.getItem(DISABLED_KEY) || '[]'))
  } catch (_) {
    return new Set()
  }
}
function saveDisabled(set) {
  localStorage.setItem(DISABLED_KEY, JSON.stringify([...set]))
}
function loadConsent(scope) {
  try {
    const item = JSON.parse(localStorage.getItem(CONSENT_KEY + scope) || 'null')
    if (Array.isArray(item?.perms) && item.perms.every((p) => typeof p === 'string')) return item
  } catch (_) { /* 不信任损坏记录 */ }
  return null
}

function saveConsent(rec) {
  const record = { perms: rec.permissions, fingerprint: rec.fingerprint, at: Date.now() }
  localStorage.setItem(CONSENT_KEY + rec.scope, JSON.stringify(record))
}

// 把插件源码转成可 import 的模块
async function importFromSource(src) {
  const blob = new Blob([src], { type: 'text/javascript' })
  const url = URL.createObjectURL(blob)
  try {
    return await import(/* @vite-ignore */ url)
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }
}

export function createPluginManager(deps) {
  // 分栏后编辑器实例随焦点窗格变（P5 §6.1）：view 不缓存实例，经 getView 现取，
  // 插件看到 / 操作的永远是焦点窗格
  const { getView, panelEl, setStatus, getVaultRoot, commandRegistry } = deps
  const importModule = deps.importModule || importFromSource
  let session = null

  function active(s, root = getVaultRoot()) {
    return !!s && s === session && !s.controller.signal.aborted && root === s.root && getVaultRoot() === s.root
  }

  function scopedView(s) {
    function currentView() {
      if (!active(s)) throw new Error(t('plugin.needVault'))
      return getView()
    }
    return {
      get state() { return currentView().state },
      dispatch(tr) { currentView().dispatch(tr) },
      updateState(state) { currentView().updateState(state) },
    }
  }

  let loaded = [] // 记录：每个插件包一项，见 reload 内字段
  let legacyFlat = [] // 顶层游离 .js/.mjs（旧版平铺，提示迁移）
  let injectedView = null // 从原先注入的窗格移除插件
  const commands = new Map() // name -> { owner, fn, ctx }
  const hooks = { onEditorReady: [], onDocChange: [], onFileOpen: [], onSave: [] }
  let busy = false
  let notice = null // 面板顶部的可见结果/错误条：setStatus 只进 console，用户看不到

  function liveView() {
    return getView ? getView() : null
  }

  // 把插件命令并入统一命令注册表（面板可列、设置页可绑；id 命名空间 plugin.<owner>.<name>）
  function syncPluginCommand(owner, name, fn, ctx) {
    if (!commandRegistry) return
    const ownerSession = session
    const id = 'plugin.' + String(owner).replace(/\s+/g, '_') + '.' + String(name).replace(/\s+/g, '_')
    commandRegistry.register({
      id,
      title: `${owner}：${name}`,
      category: 'plugin',
      // 无默认键：插件自身声明的 keymap 仍走 PM 注入；这里默认只供面板/设置页绑定与执行
      run: () => {
        if (!active(ownerSession)) return
        try {
          fn(ctx)
        } catch (e) {
          setStatus(t('plugin.cmdFailed', { err: (e && e.message) || e }))
          console.error(e)
        }
      },
    })
  }

  function makeContext(plugin, acc) {
    const { view, session: ownerSession } = acc
    return {
      id: plugin.id || acc.file,
      name: plugin.name || acc.file,
      view,
      schema,
      get state() {
        return view.state
      },
      dispatch(tr) {
        view.dispatch(tr)
      },
      setStatus,
      registerCommand(name, fn) {
        if (!active(ownerSession)) return
        commands.set(name, { owner: this.name, fn, ctx: this })
        syncPluginCommand(this.name, name, fn, this)
      },
      registerKeymap(binding, fn) {
        acc.keyBindings.push([binding, fn])
      },
      registerInputRule(fn) {
        acc.inputRules.push(fn)
      },
      registerNodeSpec() {
        console.warn(t('plugin.warnNodeSpec'))
      },
      registerMarkSpec() {
        console.warn(t('plugin.warnMarkSpec'))
      },
    }
  }

  function dispose() {
    const last = session
    session = null
    last?.controller.abort()
    commands.clear()
    if (commandRegistry) commandRegistry.removeWhere((c) => c.category === 'plugin')
    for (const k of Object.keys(hooks)) hooks[k] = []
    if (injectedView && !injectedView.isDestroyed) {
      const v = injectedView
      const plugins = v.state.plugins.filter((p) => !p.__nlPlugin)
      v.updateState(v.state.reconfigure({ plugins }))
    }
    injectedView = null
    loaded = []
    legacyFlat = []
    notice = null
    busy = false
    renderPanel()
  }

  async function importPackage(rec, source, acc) {
    if (!active(acc.session)) return
    try {
      const mod = await importModule(source)
      if (!active(acc.session)) return
      let plugin = mod && mod.default ? mod.default : mod
      if (typeof plugin === 'function') plugin = plugin()
      if (!plugin || typeof plugin !== 'object') throw new Error(t('plugin.defaultExport'))
      rec.plugin = plugin
      rec.running = true
      acc.file = rec.name
      const ctx = makeContext(plugin, acc)

      if (typeof plugin.onInit === 'function') plugin.onInit(ctx)
      if (!active(acc.session)) return
      // 静态声明式 commands / keymap
      if (plugin.commands) {
        for (const [name, fn] of Object.entries(plugin.commands)) {
          if (typeof fn === 'function') {
            commands.set(name, { owner: ctx.name, fn, ctx })
            syncPluginCommand(ctx.name, name, fn, ctx)
          }
        }
      }
      if (plugin.keymap) {
        for (const [b, fn] of Object.entries(plugin.keymap)) {
          if (typeof fn === 'function') acc.keyBindings.push([b, fn])
        }
      }
      for (const h of ['onEditorReady', 'onDocChange', 'onFileOpen', 'onSave']) {
        if (typeof plugin[h] === 'function') hooks[h].push(plugin[h].bind(plugin))
      }
    } catch (e) {
      rec.running = false
      rec.error = (e && e.message) || String(e)
    }
  }

  async function reload(manual = false, onlyId = null) {
    if (busy && manual && active(session)) return
    dispose()
    const vaultRoot = getVaultRoot()
    const s = { root: vaultRoot, controller: new AbortController() }
    session = s
    busy = true
    renderPanel()
    try {
      if (!vaultRoot) {
        notice = { text: t('plugin.needVault'), kind: 'warn' }
        return
      }
      const view = scopedView(s)
      const acc = { keyBindings: [], inputRules: [], session: s, view }
      const list = await listPlugins(vaultRoot)
      if (!active(s)) return
      legacyFlat = list.legacyFlat || []
      const disabled = loadDisabled()
      const pending = []
      for (const pkg of list.packages) {
        if (!active(s)) return
        const rec = {
          dirName: pkg.dirName,
          baseDir: pkg.baseDir || '.notelume-plugins',
          id: pkg.dirName,
          name: pkg.dirName,
          version: '',
          author: '',
          description: '',
          main: 'main.js',
          permissions: [],
          manifestError: null,
          error: null,
          plugin: null,
          running: false,
          enabled: !disabled.has(pkg.dirName),
          consentRefused: false,
        }
        loaded.push(rec)

        const m = parseAndValidateManifest(pkg.manifestRaw, pkg.dirName)
        if (!m.ok) {
          rec.manifestError = m.error
          rec.enabled = !disabled.has(pkg.dirName)
          continue
        }
        rec.id = m.id
        rec.name = m.name
        rec.version = m.version
        rec.author = m.author
        rec.description = m.description
        rec.main = m.main
        rec.permissions = m.permissions
        rec.enabled = !disabled.has(m.id)
        if (!rec.enabled) continue
        if (!pkg.mainExists) {
          rec.error = t('plugin.mainMissing')
          continue
        }
        rec.entry = rec.baseDir + '/' + rec.dirName + '/' + rec.main
        try {
          const snapshot = await readPlugin(vaultRoot, rec.entry, pkg.manifestRaw)
          if (!active(s)) return
          if (!snapshot?.scope || !snapshot.fingerprint || typeof snapshot.source !== 'string') {
            throw new Error(t('plugin.mainMissing'))
          }
          const { scope, fingerprint, source } = snapshot
          Object.assign(rec, { scope, fingerprint })
          const consent = loadConsent(scope)
          if (consent?.fingerprint === fingerprint && !needsConsent(rec.permissions, consent)) {
            await importPackage(rec, source, acc)
          } else if (onlyId && rec.id !== onlyId) {
            rec.consentRefused = true
          } else {
            pending.push({ rec, source, added: newPerms(rec.permissions, consent) })
          }
        } catch (e) {
          rec.error = e?.message || String(e)
        }
      }
      if (!active(s)) return
      if (pending.length) {
        const agreed = await pluginConsentDialog({
          vaultRoot,
          signal: s.controller.signal,
          items: pending.map(({ rec, added }) => ({
            name: rec.name, version: rec.version, author: rec.author, entry: rec.entry,
            permissions: rec.permissions, added,
          })),
        })
        if (!active(s)) return
        if (agreed) {
          for (const { rec, source } of pending) {
            if (!active(s)) return
            saveConsent(rec)
            await importPackage(rec, source, acc)
          }
        } else {
          for (const { rec } of pending) rec.consentRefused = true
          notice = { text: t('plugin.stateNoConsent'), kind: 'warn' }
        }
      }
      if (!active(s)) return

      // 3) 组装并注入 PM 插件（keymap / inputRule）
      const extras = []
      if (acc.keyBindings.length) {
        const map = {}
        for (const [b, fn] of acc.keyBindings) {
          map[b] = (state, dispatch, v) => {
            if (!active(s) || v !== liveView()) return false
            try {
              return fn(state, dispatch, v)
            } catch (e) {
              console.error(t('plugin.warnKeymap'), e)
              return false
            }
          }
        }
        const kp = keymap(map)
        kp.__nlPlugin = true
        extras.push(kp)
      }
      if (acc.inputRules.length) {
        const rules = acc.inputRules
        const ip = new Plugin({
          props: {
            handleTextInput(v, from, to, text) {
              if (!active(s) || v !== liveView()) return false
              for (const fn of rules) {
                try {
                  if (fn(v, from, to, text)) return true
                } catch (e) {
                  console.error(t('plugin.warnInputRule'), e)
                }
              }
              return false
            },
          },
        })
        ip.__nlPlugin = true
        extras.push(ip)
      }
      if (extras.length) {
        const v = liveView()
        if (v) {
          const base = v.state.plugins.filter((p) => !p.__nlPlugin)
          v.updateState(v.state.reconfigure({ plugins: [...base, ...extras] }))
          injectedView = v
        }
      }

      for (const fn of hooks.onEditorReady) {
        if (!active(s)) return
        try {
          fn(view, schema)
        } catch (e) {
          console.error(t('plugin.warnEditorReady'), e)
        }
      }
      const runningCount = loaded.filter((r) => r.running).length
      const countText = t('plugin.loadedCount', { run: runningCount, total: loaded.length })
      setStatus(countText)
      if (manual && !notice) {
        notice = {
          text: loaded.length ? countText : t('plugin.noneFound'),
          kind: loaded.length ? 'ok' : 'warn',
        }
      }
    } catch (e) {
      if (!active(s)) return
      const msg = t('plugin.dirReadFailed', { err: (e && e.message) || e })
      notice = { text: msg, kind: 'err' }
      console.error(e)
    } finally {
      if (session === s) {
        busy = false
        renderPanel()
      }
    }
  }

  // —— 生命周期分发（由 main.js 调用）——
  function fireDocChange(doc, prev, root) {
    if (!active(session, root)) return
    for (const fn of hooks.onDocChange) {
      try {
        fn(doc, prev)
      } catch (e) {
        console.error(t('plugin.warnDocChange'), e)
      }
    }
  }
  function fireFileOpen(path, content, root) {
    if (!active(session, root)) return
    for (const fn of hooks.onFileOpen) {
      try {
        fn(path, content)
      } catch (e) {
        console.error(t('plugin.warnFileOpen'), e)
      }
    }
  }
  function fireSave(path, content, root) {
    if (!active(session, root)) return
    for (const fn of hooks.onSave) {
      try {
        fn(path, content)
      } catch (e) {
        console.error(t('plugin.warnSave'), e)
      }
    }
  }

  function toggle(id) {
    const disabled = loadDisabled()
    if (disabled.has(id)) disabled.delete(id)
    else disabled.add(id)
    saveDisabled(disabled)
    reload()
  }

  function resetConsent(id) {
    const rec = loaded.find((r) => r.id === id)
    if (!active(session) || !rec?.scope) return
    localStorage.removeItem(CONSENT_KEY + rec.scope)
    return reload(false, id)
  }

  // 重新读取当前包，展示本次即将执行的入口对应的权限。
  function regrant(id) {
    if (!active(session) || !loaded.some((r) => r.id === id && r.enabled)) return
    return reload(false, id)
  }

  function runCommand(name) {
    if (!active(session)) return
    const entry = commands.get(name)
    if (!entry) {
      setStatus(t('plugin.unknownCmd', { name }))
      return
    }
    try {
      entry.fn(entry.ctx)
    } catch (e) {
      setStatus(t('plugin.cmdFailed', { err: (e && e.message) || e }))
      console.error(e)
    }
  }

  // —— 面板渲染 ——
  function renderPanel() {
    if (!panelEl) return
    panelEl.innerHTML = ''

    const head = document.createElement('div')
    head.className = 'plugin-head'
    const reloadBtn = document.createElement('button')
    reloadBtn.className = 'plugin-reload'
    setIcon(reloadBtn, 'reload', t('plugin.reloadBtn'))
    reloadBtn.disabled = busy
    reloadBtn.addEventListener('click', () => reload(true))
    head.appendChild(reloadBtn)
    const hint = document.createElement('span')
    hint.className = 'muted'
    hint.textContent = t('plugin.dropHint')
    head.appendChild(hint)
    panelEl.appendChild(head)

    if (notice) {
      const banner = document.createElement('div')
      banner.className = 'plugin-banner' + (notice.kind === 'err' ? ' err' : notice.kind === 'warn' ? ' warn' : '')
      banner.setAttribute('role', 'status')
      banner.textContent = notice.text
      panelEl.appendChild(banner)
    }

    if (legacyFlat.length) {
      const warn = document.createElement('div')
      warn.className = 'nl-plugin-legacy'
      warn.textContent = t('plugin.legacyWarn', { names: legacyFlat.join('、') })
      panelEl.appendChild(warn)
    }

    if (!loaded.length) {
      const empty = document.createElement('div')
      empty.className = 'link-empty'
      empty.textContent = t('plugin.noneFound')
      panelEl.appendChild(empty)
      return
    }

    loaded.forEach((rec) => {
      const row = document.createElement('div')
      row.className = 'plugin-item'

      const chk = document.createElement('input')
      chk.type = 'checkbox'
      chk.checked = rec.enabled
      chk.title = rec.enabled ? t('plugin.tipDisable') : t('plugin.tipEnable')
      chk.addEventListener('change', () => toggle(rec.id))
      row.appendChild(chk)

      const info = document.createElement('div')
      info.className = 'plugin-info'
      const nm = document.createElement('div')
      nm.className = 'plugin-name'
      nm.textContent = rec.name
      const subBits = []
      if (rec.version) subBits.push('v' + rec.version)
      if (rec.author) subBits.push(rec.author)
      if (subBits.length) {
        const s = document.createElement('span')
        s.className = 'nl-plugin-sub'
        s.textContent = ' ' + subBits.join(' · ')
        nm.appendChild(s)
      }
      info.appendChild(nm)
      // 权限 chip（有效清单才显示；基线恒显「仅编辑器功能」）
      if (!rec.manifestError) {
        const chips = document.createElement('div')
        chips.className = 'nl-plugin-perms'
        chips.appendChild(chipEl(t('plugin.editorOnly'), false))
        for (const p of rec.permissions) {
          const meta = scopeMeta(p)
          chips.appendChild(chipEl(meta.label, !!meta.danger))
        }
        info.appendChild(chips)
      }

      const st = document.createElement('div')
      st.className = 'plugin-status'
      let statusText = ''
      let statusIcon = ''
      if (rec.manifestError) {
        st.classList.add('err')
        statusText = rec.manifestError
        statusIcon = 'warning'
      } else if (!rec.enabled) {
        statusText = t('plugin.stateDisabled')
      } else if (rec.error) {
        st.classList.add('err')
        statusText = rec.error
        statusIcon = 'warning'
      } else if (rec.consentRefused) {
        statusText = t('plugin.stateNoConsent')
      } else if (rec.running) {
        statusText = t('plugin.stateEnabled')
      } else {
        statusText = t('plugin.statePending')
      }
      setIcon(st, statusIcon, statusText)
      st.title = rec.dirName
      info.appendChild(st)
      row.appendChild(info)

      // 动作按钮：未授予→授予；运行中→重设权限
      if (rec.consentRefused && rec.enabled) {
        const g = document.createElement('button')
        g.className = 'plugin-cmd'
        g.textContent = t('plugin.grantBtn')
        g.addEventListener('click', () => regrant(rec.id))
        row.appendChild(g)
      } else if (rec.running) {
        const r = document.createElement('button')
        r.className = 'plugin-cmd'
        r.textContent = t('plugin.resetBtn')
        r.title = t('plugin.resetTip')
        r.addEventListener('click', () => resetConsent(rec.id))
        row.appendChild(r)
      }

      // 该插件注册的命令按钮
      const cmds = [...commands.entries()].filter(([, v]) => v.owner === rec.name)
      if (cmds.length && rec.running) {
        const cw = document.createElement('div')
        cw.className = 'plugin-cmds'
        cmds.forEach(([name]) => {
          const b = document.createElement('button')
          b.className = 'plugin-cmd'
          b.textContent = name
          b.addEventListener('click', () => runCommand(name))
          cw.appendChild(b)
        })
        row.appendChild(cw)
      }
      panelEl.appendChild(row)
    })
  }

  function chipEl(label, danger) {
    const s = document.createElement('span')
    s.className = 'nl-plugin-chip' + (danger ? ' danger' : '')
    s.textContent = label
    return s
  }

  renderPanel()
  return { reload, dispose, fireDocChange, fireFileOpen, fireSave, runCommand, toggle, regrant, resetConsent }
}
