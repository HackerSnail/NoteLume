// ai-settings.js —— 「AI 设置」面板：接口地址 / API Key / 模型名（OpenAI 兼容）
//
// 持久化并进 settings.json 的 ai 段（settings-store.js 读写）；归一化与预设表在
// ai-tasks.js（纯逻辑，Node 单测）。Key 按接口地址的 host:port 分格存在 ai.keys，
// 切服务商互不影响。Rust 侧不存任何配置，调用时前端经 IPC 传参。

// 模态壳沿用 appearance-settings.js / clip-settings.js 的模式。

import { t, onLocaleChange } from './i18n.js'
import { setIcon } from './icons.js'
import { normalizeAiConfig, validateAiConfig, isHttpUrl, aiKeyHost, AI_LIMITS, AI_CTX_WINDOW_MAX, AI_PRESETS, chatModelsOnly, isNonChatModel, ollamaFlowFor, ollamaUsable, aiEgressVars, AI_TOOL_CAP_MODES } from './ai-tasks.js'
import { TOOL_RESULT_MAX_CHARS } from './ai-agent.js'
import { ollamaProbe, openUrl, aiModelsList } from './tauri-bridge.js'


/**
 * 「AI 设置」面板。
 * @param {object} deps
 * @param {() => object} deps.getAi 当前 AI 设置（main.js 从 settings.json 归一化后给出）
 * @param {(next: object) => void} deps.apply 应用改动：main.js 负责写 settings.json 的 ai 段
 * @param {() => Promise} [deps.flush] 立即落盘（不等防抖）
 * @param {(msg: string) => void} deps.setStatus
 * @param {object} [deps.ollamaPull] 本机模型拉取编排（createOllamaPull 实例，进度可订阅）
 * @param {(status: object) => Promise<object>} [deps.ollamaGuide] 四档首启引导（main.js 一份，别抄两遍）
 * @param {(status: object) => void} [deps.noteOllamaStatus] 把探测结果回推给 main.js 的缓存（Agent 能力门控要读它）
 */
export function createAiSettings(deps) {
  const { getAi, apply, flush, setStatus, ollamaPull, ollamaGuide, noteOllamaStatus } = deps
  const platformAi = deps.platformAi

  let overlay = null
  let bodyEl = null
  let statusEl = null
  let offLocale = null
  let draft = null // 打开时拷一份；「保存」才 apply，关闭不提交
  let models = [] // 自动检测到的模型列表（aiModelsList / GET /models）
  let modelsLoading = false
  let modelRequest = 0
  let modelsError = ''
  let modelRowEl = null // 模型行控制容器（下拉 / 手输 + 刷新钮）
  let modelInputEl = null // 模型名输入框：下拉选中后回填它
  let modelPickEl = null // 候选下拉所在那一行（拉到列表才显示）
  let modelPickSel = null // 候选下拉本体：手输改了值要同步它的选中态
  let modelStatusEl = null // 模型行下方的状态行（拉取中 / 失败）
  let apiKeyInputEl = null // Key 输入框：改地址后按新地址那一格回填
  let baseUrlInputEl = null // 接口地址输入框：点「自定义」后把光标交给它
  let presetBtnEls = [] // 预设行的 [id, button]，选中态按当前地址同步
  let customMemory = null // 面板这一次会话里「自定义」那格的地址与模型名
  let ollamaWrapEl = null // 本机 Ollama 那一块的容器（探测与拉取进度都只重画这一块）
  let ollamaState = null // 最近一次 ollamaProbe 结果（{ state, models }）
  let pullError = null // A later probe or provider change supersedes this attempt.
  let offPull = null // 拉取进度订阅的退订
  let egressListEl = null // 「数据流向」两行：只改文本，地址敲完不会重画整个面板
  let egressWhereEl = null

  // —— 地址与 Key 是一对 ——
  // Key 存在 ai.keys 里按 host:port 分格，切服务商不会把上一家的 Key 带过去。
  // draft.apiKey 始终是当前地址那一格的镜像，调用方与落盘口径都照旧读它。

  /** 当前地址落在哪一格：等于某个预设就是它，其余（含空地址）都算自定义 */
  function activePresetId(url) {
    const v = String(url || '').trim()
    const hit = AI_PRESETS.find((p) => p.baseUrl === v)
    return hit ? hit.id : 'custom'
  }

  function syncPresetActive() {
    const id = activePresetId(draft && draft.baseUrl)
    for (const [btnId, el] of presetBtnEls) el.classList.toggle('active', btnId === id)
  }
  const localPreset = () => platformAi?.localModels && activePresetId(draft?.baseUrl) === 'ollama'

  /** 改地址时换到那一格的 Key；地址还没填合法就敲的 Key 归到新地址 */
  function syncKeyWithBaseUrl(nextUrl) {
    const prevHost = aiKeyHost(draft.baseUrl)
    const pending = prevHost ? '' : draft.apiKey
    // 从「自定义」那格切走前把它记下：切到某家预设再点回「自定义」不该是空白的
    // （设置里那份还在，不落盘也该看得见）。点「自定义」清成空地址不算切走。
    if (prevHost && activePresetId(draft.baseUrl) === 'custom' && activePresetId(nextUrl) !== 'custom') {
      customMemory = { baseUrl: draft.baseUrl, model: draft.model }
    }
    draft.baseUrl = nextUrl
    const host = aiKeyHost(nextUrl)
    if (!host) {
      draft.apiKey = pending
    } else {
      if (pending && !draft.keys[host]) draft.keys[host] = pending
      draft.apiKey = draft.keys[host] || ''
    }
    if (apiKeyInputEl) apiKeyInputEl.value = draft.apiKey
  }

  function setApiKey(value) {
    draft.apiKey = value
    const host = aiKeyHost(draft.baseUrl)
    if (host) {
      const val = String(value || '').trim()
      if (val) draft.keys[host] = val
      else delete draft.keys[host]
    }
  }


  function section(titleKey) {
    const head = document.createElement('div')
    head.className = 'nl-ap-head'
    head.textContent = t(titleKey)
    bodyEl.appendChild(head)
  }

  function hint(key, vars) {
    const p = document.createElement('div')
    p.className = 'nl-ap-hint'
    p.textContent = t(key, vars)
    bodyEl.appendChild(p)
    return p
  }

  function textRow(labelKey, value, onChange, opts = {}) {
    const row = document.createElement('div')
    row.className = 'nl-ap-row'
    const label = document.createElement('span')
    label.className = 'nl-ap-label'
    label.textContent = t(labelKey)
    const input = document.createElement('input')
    input.type = opts.password ? 'password' : 'text'
    input.className = 'nl-ap-text'
    input.value = value
    if (opts.placeholder) input.placeholder = opts.placeholder
    input.autocomplete = 'off'
    input.spellcheck = false
    input.setAttribute('aria-label', t(labelKey))
    input.addEventListener('change', () => onChange(input.value))
    row.append(label, input)
    bodyEl.appendChild(row)
    return input
  }

  // —— 模型名：可手输，拉到 /models 时另起一行给一个候选下拉 ——
  async function loadModels() {
    const request = ++modelRequest
    const url = (draft && draft.baseUrl || '').trim()
    const requested = draft
    const key = draft?.apiKey
    const local = localPreset()
    if (!isHttpUrl(url)) {
      models = []
      modelsError = ''
      modelsLoading = false
      renderModelRow()
      return
    }
    modelsLoading = true
    modelsError = ''
    if (local) pullError = null
    renderModelRow()
    if (local) paintOllama()
    let list = []
    let status = null
    try {
      // Only the dedicated local preset can query the native Ollama API.
      // No API key or provider endpoint accompanies the local request.
      if (local) status = await ollamaProbe()
      const r = local ? status.models : await aiModelsList(url, key || '')
      list = Array.isArray(r) ? r.map((x) => String(x || '').trim()).filter(Boolean) : []
      // 聚合服务的 /models 里混着向量与重排模型，按名称升序自动填第一个会填到它们身上；
      // 候选只留对话模型（全表都是非对话模型时保留原样，不给空候选）
      list = chatModelsOnly([...new Set(list)].sort((a, b) => a.localeCompare(b)))
    } catch (e) {
      if (request !== modelRequest || requested !== draft || url !== draft.baseUrl.trim() || key !== draft.apiKey) return
      modelsError = (e && e.message) || String(e)
    }
    if (request !== modelRequest || requested !== draft || url !== draft.baseUrl.trim() || key !== draft.apiKey) return
    modelsLoading = false
    if (local) {
      ollamaState = status
      noteOllamaStatus?.(status || { state: 'stopped', models: [] })
      const suggested = AI_PRESETS.find(p => p.id === 'ollama')?.model
      if (list.length && draft.model === suggested && !list.includes(draft.model)) draft.model = list[0]
      paintOllama()
    }
    // 草稿里的模型不在列表（手动留的旧值 / 预设默认值）时也算一个候选，别从候选里消失
    if (!local && draft.model && !list.includes(draft.model)) list.unshift(draft.model)
    // 有列表而草稿为空：填第一个，省一次输入
    if (!draft.model && list.length) draft.model = list[0]
    models = list
    renderModelRow()
  }

  /** 手输敲了列表里没有的名字：下拉退回占位项，不谎报选中了某个模型 */
  function syncPick() {
    if (modelPickSel) modelPickSel.value = models.includes(draft.model) ? draft.model : ''
  }

  // 候选下拉单独占一行，拉到列表才出现：点开就是全部模型，选一项同时回填输入框。
  function renderModelPick() {
    if (!modelPickEl) return
    modelPickEl.innerHTML = ''
    modelPickSel = null
    modelPickEl.classList.toggle('hidden', !models.length)
    if (!models.length) return
    const sel = document.createElement('select')
    sel.className = 'nl-ap-select'
    sel.setAttribute('aria-label', t('ai.set.model'))
    const ph = document.createElement('option')
    ph.value = ''
    ph.textContent = t('ai.set.modelPick')
    sel.appendChild(ph)
    for (const m of models) {
      const o = document.createElement('option')
      o.value = m
      o.textContent = m
      sel.appendChild(o)
    }
    sel.addEventListener('change', () => {
      if (!sel.value) return
      draft.model = sel.value
      if (modelInputEl) modelInputEl.value = sel.value
      // 从候选里选了一个对话模型，非对话模型的提醒跟着收掉
      syncModelStatus()
    })
    if (modelsLoading) sel.disabled = true
    modelPickEl.appendChild(sel)
    modelPickSel = sel
    syncPick()
  }

  // 状态行优先级：拉取中 > 拉取失败 > 当前模型名看着不是对话模型。最后一条是给用户
  // 提个醒：选了 embedding 模型发 /chat/completions 只会回 400「Model does not exist」，
  // 看着像接口连不上。
  function syncModelStatus() {
    if (!modelStatusEl) return
    const hint = !modelsLoading && !modelsError && isNonChatModel(draft.model) ? t('ai.set.modelNonChat') : ''
    modelStatusEl.textContent = modelsLoading
      ? t('ai.set.modelsLoading')
      : (modelsError ? (platformAi ? modelsError : t('ai.set.modelFail')) : hint)
    modelStatusEl.classList.toggle('err', !modelsLoading && (!!modelsError || !!hint))
    modelStatusEl.classList.toggle('hidden', !modelStatusEl.textContent)
  }

  function renderModelRow() {
    if (!modelRowEl) return
    modelRowEl.innerHTML = ''
    const label = document.createElement('span')
    label.className = 'nl-ap-label'
    label.textContent = t('ai.set.model')
    modelRowEl.appendChild(label)

    // 输入框随时可敲；候选另起一行常显一个原生下拉（拉到 /models 才出这一行）。
    // 旧版两处都不对：拉取失败时把草稿里那个名字塞成唯一选项的下拉，看着可选实际改不动；
    // 换成 datalist 后 WKWebView 基本不弹候选表，选项等于没了。
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'nl-ap-text'
    input.value = draft.model || ''
    input.placeholder = 'deepseek-chat'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.setAttribute('aria-label', t('ai.set.model'))
    input.addEventListener('change', () => { draft.model = input.value; syncPick(); syncModelStatus() })
    if (modelsLoading) input.disabled = true
    modelRowEl.appendChild(input)
    modelInputEl = input

    // 刷新：改完地址 / Key 后手动重拉（模型启动晚了、首次打开时还没起来）
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'nl-ks-btn'
    btn.style.padding = '4px 7px'
    setIcon(btn, 'reload')
    btn.title = t('ai.set.modelRefresh')
    btn.setAttribute('aria-label', t('ai.set.modelRefresh'))
    if (platformAi) btn.disabled = modelsLoading
    btn.addEventListener('click', () => loadModels())
    modelRowEl.appendChild(btn)

    renderModelPick()

    if (modelStatusEl) {
      syncModelStatus()
    }
  }

  // —— 本机 Ollama：状态一行 + 零模型时一键拉取（进度只重画这一块，不打断地址框输入）——

  function paintOllama() {
    if (!ollamaWrapEl) return
    ollamaWrapEl.innerHTML = ''
    const flow = ollamaFlowFor(ollamaState)
    const task = ollamaPull?.current()
    const cur = !platformAi || task?.state === 'pulling' ? task : pullError
    if (platformAi && !localPreset() && cur?.state !== 'pulling') return
    const head = document.createElement('div')
    head.className = 'nl-ap-row'
    const label = document.createElement('span')
    label.className = 'nl-ap-label'
    label.textContent = t('ai.set.ollama')
    const btns = document.createElement('div')
    btns.className = 'nl-ai-presets'
    const add = (key, fn) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'nl-ks-btn'
      b.textContent = t(key)
      b.addEventListener('click', fn)
      btns.appendChild(b)
    }
    // 拉取中只给「取消」（同一个模型同时间只能拉一份，重复点没意义）
    if (cur && cur.state === 'pulling' && ollamaPull) add('common.cancel', () => ollamaPull.stop())
    else if (flow.kind === 'pull' && ollamaPull && !modelsLoading) add('ollama.pullBtn', async () => {
      if (platformAi) {
        const original = draft, previous = ollamaState
        if (!await platformAi.confirmPull(flow.model) || original !== draft || !localPreset() ||
            previous !== ollamaState || modelsLoading) return
      }
      await ollamaPull.start(flow.model)
    })
    else if (platformAi) {
      if (!modelsLoading) add('ollama.retryBtn', loadModels)
    }
    else if (flow.kind === 'install') add('ollama.installBtn', () => openUrl('https://ollama.com/download').catch(() => {}))
    else if (flow.kind === 'start') add('ollama.retryBtn', () => probeOllama())
    head.append(label, btns)
    ollamaWrapEl.appendChild(head)
    const line = document.createElement('div')
    line.className = 'nl-ap-hint'
    line.textContent = platformAi && !cur && (modelsLoading || !ollamaState)
      ? (modelsLoading ? t('ai.set.modelsLoading') : modelsError || platformAi.localHint()) : ollamaStatusText(flow, cur)
    if (platformAi) {
      ollamaWrapEl.className = 'oh-local-models'
      line.setAttribute('role', 'status')
    }
    ollamaWrapEl.appendChild(line)
    if (platformAi && cur?.state === 'pulling') {
      const progress = document.createElement('progress')
      progress.max = 100
      if (cur.pct) progress.value = cur.pct
      progress.setAttribute('aria-label', t('ollama.pullBtn') + ' · ' + cur.model)
      ollamaWrapEl.appendChild(progress)
    }
  }

  function ollamaStatusText(flow, cur) {
    if (cur && cur.state === 'pulling') {
      const status = cur.status?.trim() || ''
      const pct = cur.pct ? (status ? ' ' : '') + cur.pct + '%' : ''
      return t('ollama.pullProgress', { model: cur.model, status, pct })
    }
    if (cur && cur.state === 'done') return t('ollama.pullDone', { model: cur.model })
    if (cur && cur.state === 'error') {
      // 取消走面板上已有的「已停止」文案，只有真失败才拼服务端原文
      if (cur.error === 'cancelled') return t('ai.stopped')
      return t('ollama.pullFail', { err: cur.error || t('common.unknownErr') })
    }
    switch (flow.kind) {
      case 'ready': return t('ai.set.ollamaReady', { n: (ollamaState && ollamaState.models ? ollamaState.models.length : 0) })
      case 'pull': return t('ai.set.ollamaNoModels')
      case 'start': return t('ai.set.ollamaStopped')
      default: return t('ai.set.ollamaMissing') // install 与探测抛错（null）都是「没检测到」
    }
  }

  async function probeOllama() {
    let st = null
    try { st = await ollamaProbe() } catch { st = null }
    ollamaState = st
    // 回推一份给 main.js：Agent 能力门控读的是那个缓存，不是面板里这一行
    if (typeof noteOllamaStatus === 'function') noteOllamaStatus(st)
    paintOllama()
  }

  /**
   * 「数据流向」两行：与「零锁定」同口径的说明。数字全部从 `aiEgressVars` 来（那里又取自
   * 真实生效的截断常量），文案不写死数字——改了截断值说明自己跟着变，不会出现两套口径。
   * 本机回环与远程地址两套措辞：填 DeepSeek 这类远程服务时，笔记内容就是经网络发出去的，
   * 这句话得写在设置页上而不是埋在文档里。
   */
  function paintEgress() {
    if (!egressListEl || !egressWhereEl) return
    const vars = { ...aiEgressVars(draft), tool: TOOL_RESULT_MAX_CHARS }
    egressListEl.textContent = t('ai.set.dataFlow', vars)
    egressWhereEl.textContent = t(vars.local ? 'ai.set.dataFlowLocal' : 'ai.set.dataFlowRemote', vars)
  }


  function render() {
    modelRequest++
    modelsLoading = false
    models = []
    modelsError = ''
    bodyEl.innerHTML = ''
    section('ai.set.section')

    // 预设：一键填地址 + 模型名（输入框的 change 监听读 DOM，先改 DOM 值再同步草稿）
    // 预设：一键填地址 + 模型名。当前地址落在哪一格，哪颗就一直是选中态；
    // 都不等于就是「自定义」（清空两项，等用户手填自己的兼容接口）。

    const presetRow = document.createElement('div')
    presetRow.className = 'nl-ap-row'
    const presetLabel = document.createElement('span')
    presetLabel.className = 'nl-ap-label'
    presetLabel.textContent = t('ai.set.presets')
    const btns = document.createElement('div')
    btns.className = 'nl-ai-presets'
    presetBtnEls = []

    for (const p of AI_PRESETS) {
      if (platformAi && p.id === 'ollama' && !platformAi.localModels) continue
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'nl-ks-btn'
      b.textContent = t('ai.set.preset.' + p.id)
      b.addEventListener('click', async () => {
        // 选 Ollama 预设且此前拒过引导：再走一遍四档引导（没装 / 没起 / 零模型各走各的），
        // 探测仍不可达就不把地址填进去——填了也是个连不上的配置
        if (!platformAi && p.id === 'ollama' && localStorage.getItem('nl-ollama-skip') === '1') {
          localStorage.removeItem('nl-ollama-skip')
          let st = null
          try { st = await ollamaProbe() } catch { st = null }
          ollamaState = st
          if (typeof ollamaGuide === 'function') st = await ollamaGuide(st)
          if (!ollamaUsable(st)) return
        }
        // 先换地址再改模型名：换地址时要把「自定义」那格此刻的模型名记下来，顺序反了就记成预设的
        syncKeyWithBaseUrl(p.baseUrl)

        draft.model = p.model
        render()
      })
      btns.appendChild(b)
      presetBtnEls.push([p.id, b])
    }
    const customBtn = document.createElement('button')
    customBtn.type = 'button'
    customBtn.className = 'nl-ks-btn'
    customBtn.textContent = t('ai.set.preset.custom')
    customBtn.addEventListener('click', () => {
      if (!draft.baseUrl || activePresetId(draft.baseUrl) === 'custom') {
        // 已经在自定义：已填的内容不动，只把光标交给地址框
        if (baseUrlInputEl) baseUrlInputEl.focus()
        return
      }
      const mem = customMemory
      if (mem && mem.baseUrl) {
        syncKeyWithBaseUrl(mem.baseUrl) // Key 按 host 回填，那一格切走时没删
        draft.model = mem.model || ''
      } else {
        draft.model = ''
        syncKeyWithBaseUrl('') // 地址清空后当前 Key 归回原格留着，这一格从空开始
      }
      render()
      if (baseUrlInputEl) baseUrlInputEl.focus()
    })
    btns.appendChild(customBtn)
    presetBtnEls.push(['custom', customBtn])
    presetRow.append(presetLabel, btns)
    bodyEl.appendChild(presetRow)
    syncPresetActive()
    hint('ai.set.presetHint')

    // 本机 Ollama 那一块：先按上一次探测结果画出来，再异步重探一次补上
    ollamaWrapEl = document.createElement('div')
    bodyEl.appendChild(ollamaWrapEl)
    if (!platformAi) {
      paintOllama()
      probeOllama()
    } else if (platformAi.localModels) {
      ollamaState = null
      pullError = null
      paintOllama()
    }

    const refreshChoices = () => {
      modelRequest++
      models = []
      modelsError = ''
      modelsLoading = false
      if (platformAi) {
        renderModelRow()
        if (platformAi.localModels) { ollamaState = null; pullError = null; paintOllama() }
      } else loadModels()
    }
    baseUrlInputEl = textRow('ai.set.baseUrl', draft.baseUrl, (v) => {
      syncKeyWithBaseUrl(v); syncPresetActive(); refreshChoices(); paintEgress()
      platformAi?.controls(bodyEl, draft)
    }, {
      placeholder: 'https://api.deepseek.com/v1',
    })
    apiKeyInputEl = textRow('ai.set.apiKey', draft.apiKey, (v) => {
      setApiKey(v)
      refreshChoices()
      platformAi?.controls(bodyEl, draft)
    }, { password: true })
    if (platformAi) {
      const clear = document.createElement('button')
      clear.type = 'button'
      clear.className = 'nl-ks-btn oh-clear-key'
      clear.textContent = platformAi.clearLabel()
      clear.addEventListener('click', () => {
        apiKeyInputEl.value = ''
        setApiKey('')
        refreshChoices()
        platformAi.controls(bodyEl, draft)
      })
      apiKeyInputEl.parentElement.append(clear)
      hint('ai.set.keyHint').textContent = platformAi.keyHint()
      apiKeyInputEl.onfocus = () => { if (draft.apiKey.startsWith('nlkey:')) apiKeyInputEl.select() }
    } else hint('ai.set.keyHint')

    // 模型名：输入框可直接敲，下面一行是候选下拉。外层 wrap 纵放：控制行 + 下拉行 + 状态行。
    const modelWrap = document.createElement('div')
    modelWrap.className = 'nl-ap-model'
    modelRowEl = document.createElement('div')
    modelRowEl.className = 'nl-ap-row'
    modelWrap.appendChild(modelRowEl)
    modelPickEl = document.createElement('div')
    modelPickEl.className = 'nl-ap-row nl-ap-model-pick hidden'
    modelWrap.appendChild(modelPickEl)
    modelStatusEl = document.createElement('div')
    modelStatusEl.className = 'nl-ap-hint hidden'
    modelWrap.appendChild(modelStatusEl)
    bodyEl.appendChild(modelWrap)
    renderModelRow()
    if (platformAi) platformAi.controls(bodyEl, draft)
    else hint('ai.set.hint')
    if (!platformAi) loadModels() // 鸿蒙上仅在用户点刷新时请求模型列表

    // 上下文窗口（token）：圆环分母。留空 = 用保守参考值 32K；本地小窗口模型（Ollama 常见
    // 2048/4096）填上后，圆环会在超限前转热报警，不再谎报余量。
    textRow('ai.set.context', draft.contextTokens ? String(draft.contextTokens) : '', (v) => {
      draft.contextTokens = Math.min(AI_CTX_WINDOW_MAX, Math.max(0, Math.floor(Number(v) || 0)))
    }, { placeholder: String(32768) })
    hint('ai.set.contextHint')

    // 语音识别模型：AI 面板麦克风按钮走服务商 ASR 时用的 model 参数（/audio/transcriptions）。
    // 留空 = 不走服务商，语音输入回落系统原生识别（Windows）；填了才需要服务商支持音频接口。
    if (!platformAi) {
      textRow('ai.set.asrModel', draft.asrModel, (v) => { draft.asrModel = v }, {
        placeholder: 'FunAudioLLM/SenseVoiceSmall',
      })
      hint('ai.set.asrModelHint')
    }

    // 工具调用能力档位：Agent 模式要不要给这个模型发 tools。自动档只在本机 Ollama 报出
    // capabilities 时才下结论，远程服务一律按现状发；猜错了用户能在这里强制改回来
    const capRow = document.createElement('div')
    capRow.className = 'nl-ap-row'
    const capLabel = document.createElement('span')
    capLabel.className = 'nl-ap-label'
    capLabel.textContent = t('ai.set.toolsCap')
    const capSel = document.createElement('select')
    capSel.className = 'nl-ap-select'
    capSel.setAttribute('aria-label', t('ai.set.toolsCap'))
    for (const m of AI_TOOL_CAP_MODES) {
      const o = document.createElement('option')
      o.value = m
      o.textContent = t('ai.set.toolsCap.' + m)
      if (m === (draft.toolsCap || 'auto')) o.selected = true
      capSel.appendChild(o)
    }
    capSel.addEventListener('change', () => { draft.toolsCap = capSel.value })
    capRow.append(capLabel, capSel)
    bodyEl.appendChild(capRow)
    if (platformAi) {
      hint('ai.set.toolsCapHint').textContent = platformAi.toolsHint()
      return
    }
    hint('ai.set.toolsCapHint')

    // 数据流向：列全每次请求会带出去的内容，再按地址是不是回环给一句结论
    section('ai.set.egressSection')
    egressListEl = hint('ai.set.dataFlow')
    egressWhereEl = hint('ai.set.dataFlow')
    paintEgress()

  }

  function buildDom() {
    overlay = document.createElement('div')
    overlay.className = 'nl-prompt-overlay nl-ap-overlay'

    const box = document.createElement('div')
    box.className = 'nl-prompt nl-ap'

    const head = document.createElement('div')
    head.className = 'nl-ap-top'
    const title = document.createElement('div')
    title.className = 'nl-prompt-title'
    setIcon(title, 'sparkle', '')
    title.appendChild(document.createTextNode(t('ai.set.title')))
    const saveBtn = document.createElement('button')
    saveBtn.type = 'button'
    saveBtn.className = 'nl-ks-btn'
    saveBtn.textContent = t('common.save')
    saveBtn.addEventListener('click', save)
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'nl-ks-btn'
    closeBtn.textContent = t('common.close')
    closeBtn.addEventListener('click', close)
    head.append(title, saveBtn, closeBtn)

    bodyEl = document.createElement('div')
    bodyEl.className = 'nl-ap-body'

    box.append(head, bodyEl)
    statusEl = document.createElement('div')
    statusEl.className = 'nl-panel-status'
    box.appendChild(statusEl)
    overlay.appendChild(box)
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) close()
    })
  }

  function showStatus(msg, isErr) {
    if (!statusEl) return
    statusEl.textContent = msg
    statusEl.classList.toggle('err', !!isErr)
  }

  async function save() {
    const { ok, errors, cfg } = validateAiConfig(draft)
    if (!ok) {
      const field = ['baseUrl', 'apiKey', 'model'].find((k) => errors[k])
      const msg = errors[field] === 'badUrl'
        ? t('ai.set.errBaseUrl')
        : t('ai.set.errTooLong', { field: t('ai.set.' + field), max: AI_LIMITS[field] })
      showStatus(msg, true)
      setStatus(msg)
      return
    }
    if (platformAi) {
      if (overlay.inert) return
      overlay.inert = true
      try {
        draft = await platformAi.save(cfg, bodyEl, getAi(), apply)
        apiKeyInputEl.value = draft.apiKey
        modelsLoading = false
        renderModelRow()
        platformAi.controls(bodyEl, draft)
      } catch (err) {
        showStatus(err.message, true)
        return
      } finally { overlay.inert = false }
    } else apply(cfg)
    if (!platformAi && flush && (await flush()) === false) {
      showStatus(t('settings.writeFailed'), true)
      return
    }
    showStatus(t('ai.set.saved'))
    setStatus(t('ai.set.saved'))
  }

  function onEsc(e) {
    if (e.key === 'Escape') {
      if (platformAi && document.querySelector('dialog[open]')) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  }

  function open() {
    if (!overlay) buildDom()
    if (overlay.parentNode) return
    draft = normalizeAiConfig(getAi())
    showStatus('')
    customMemory = null // 每次打开都从设置重读，会话内的暂存不跨面板留

    document.body.appendChild(overlay)
    document.addEventListener('keydown', onEsc, true)
    offLocale = onLocaleChange(() => {
      if (overlay.parentNode) render()
    })
    // 拉取进度：面板开着就重画那一块；拉完顺手重拉模型列表，新模型直接可选
    if ((!platformAi || platformAi.localModels) && ollamaPull && !offPull) {
      offPull = ollamaPull.subscribe(() => {
        const c = ollamaPull.current()
        if (platformAi) pullError = c?.state === 'error' && localPreset() ? c : null
        paintOllama()
        // 拉完重拉模型列表与新模型的能力表，Agent 门控下一轮就能认出它支持不支持 tools
        if (c && c.state === 'done') {
          if (!platformAi) { loadModels(); probeOllama() }
          else if (localPreset()) loadModels()
        }
      })
    }

    render()
  }

  function close() {
    if (platformAi && overlay?.inert) return
    modelRequest++
    document.removeEventListener('keydown', onEsc, true)
    if (offLocale) {
      offLocale()
      offLocale = null
    }
    // 只摘本面板的进度订阅；拉取本身在 ollamaPull 里接着跑，重开面板还能看到进度
    if (offPull) {
      offPull()
      offPull = null
    }

    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay)
    if (platformAi) {
      if (apiKeyInputEl) apiKeyInputEl.value = ''
      draft = null
    }
  }

  return { open, close }
}
