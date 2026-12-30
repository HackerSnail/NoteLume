// Run the actual Vite output through an isolated Chromium profile. No new
// npm packages, user browser sessions or DevEco installation are required.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve, extname, dirname, basename } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { once } from 'node:events'

const browser = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
].find(candidate => candidate && existsSync(candidate))
const dist = resolve('src-tauri-ohos/dist')
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' }

export async function launch(t) {
  if (!browser) throw new Error('Set CHROME_PATH to a Chromium executable')
  if (!existsSync(join(dist, 'index.html'))) throw new Error('Run npm run build:harmony:web first')
  const work = resolve('tmp/harmony-e2e')
  mkdirSync(work, { recursive: true })
  const dir = realpathSync(work)
  const profile = mkdtempSync(join(dir, 'profile-'))
  const server = createServer((req, res) => {
    const path = req.url === '/' ? '/index.html' : req.url
    if (!/^\/(index\.html|assets\/[a-zA-Z0-9_.-]+)$/.test(path) ||
        !types[extname(path)] || !existsSync(join(dist, path))) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'Content-Type': types[extname(path)], 'Cache-Control': 'no-store' })
    res.end(readFileSync(join(dist, path)))
  })
  let chrome, socket, id = 0
  const pending = new Map(), errors = []
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(key); reject(new Error(method + ' timed out')) }, 12000)
      const key = ++id
      pending.set(key, { resolve, reject, timer })
      socket.send(JSON.stringify({ id: key, method, params }))
    })
  }
  t.after(async () => {
    if (socket?.readyState === 1) {
      await Promise.race([send('Browser.close').catch(() => {}), pause(1000)])
      socket.close()
    }
    for (const job of pending.values()) clearTimeout(job.timer)
    if (chrome && chrome.exitCode === null && chrome.pid) {
      await Promise.race([once(chrome, 'exit'), pause(750)])
      if (chrome.exitCode === null) chrome.kill()
    }
    server.closeAllConnections()
    server.close()
    if (dirname(realpathSync(profile)) === dir && basename(profile).startsWith('profile-')) {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  chrome = spawn(browser, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--disable-background-networking', '--disable-sync', '--no-first-run', '--disable-gpu', '--disable-extensions',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-default-browser-check', '--lang=zh-CN', 'about:blank'],
  { windowsHide: true, stdio: 'ignore' })
  await once(chrome, 'spawn')
  const portFile = join(profile, 'DevToolsActivePort')
  // On Windows this file may exist before Chrome has released its write
  // handle. Wait for a complete port and the initial page, not just the file.
  let endpoint
  for (let i = 0; i < 150 && !endpoint && chrome.exitCode === null; i++) {
    try {
      const port = Number(readFileSync(portFile, 'utf8').split('\n')[0])
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
        endpoint = targets.find(target => target.type === 'page')?.webSocketDebuggerUrl
      }
    } catch (e) {
      if (!['EBUSY', 'ENOENT', 'ECONNREFUSED'].includes(e.code || e.cause?.code)) throw e
    }
    if (!endpoint) await pause(80)
  }
  if (!endpoint) throw new Error('Chromium did not open a debugging page')
  socket = new WebSocket(endpoint)
  socket.onmessage = event => {
    const reply = JSON.parse(event.data)
    if (reply.method === 'Runtime.exceptionThrown') {
      const detail = reply.params.exceptionDetails
      errors.push(detail.exception?.description || detail.text)
    }
    if (reply.method === 'Runtime.consoleAPICalled' && reply.params.type === 'error') errors.push(reply.params.args.map(arg => arg.value))
    const job = pending.get(reply.id)
    if (!job) return
    clearTimeout(job.timer)
    pending.delete(reply.id)
    if (reply.error) job.reject(new Error(reply.error.message))
    else job.resolve(reply.result)
  }
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  await send('Runtime.enable')
  await send('Page.enable')
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
  const until = async expression => {
    for (let i = 0; i < 125; i++) {
      if (await evaluate(expression)) return
      await pause(80)
    }
    throw new Error('Timed out waiting for ' + expression + ' ' + JSON.stringify(errors))
  }
  const viewport = async (width, height, mobile = width < 800, deviceScaleFactor = 1) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor, screenWidth: width, screenHeight: height })
    await pause(170)
  }
  async function open(extra = '') {
    const preview = readdirSync(join(dist, 'assets')).find(file => /^preview-.*\.js$/.test(file))
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: "localStorage.setItem('nl-lang', 'zh-CN'); window.fixturePreview = " + JSON.stringify('/assets/' + preview) + ';\n' + extra,
    })
    await send('Page.navigate', { url: origin + '/' })
    await until('!!document.querySelector("#editor .ProseMirror") && !!window.noteLumeBack')
  }
  const point = async selector => {
    const result = await evaluate('(() => {const e = document.querySelector(' + JSON.stringify(selector) +
      '); if (!e) return null; e.scrollIntoView({block:"nearest"}); const r=e.getBoundingClientRect(); return r.width && r.height && {x:r.left+r.width/2,y:r.top+r.height/2}})()')
    if (!result) throw new Error('Not visible: ' + selector)
    return result
  }
  const click = async (selector, touch = false) => {
    const p = await point(selector)
    if (touch) {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] })
      await pause(55)
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 })
      }
    }
    await pause(160)
  }
  async function key(key, modifiers = 0) {
    const windowsVirtualKeyCode = ({
      Tab:9, Enter:13, Escape:27, ' ':32, PageUp:33, PageDown:34, End:35, Home:36,
      ArrowLeft:37, ArrowUp:38, ArrowRight:39, ArrowDown:40, ContextMenu:93, F2:113, F10:121,
    })[key] ?? key.toUpperCase().charCodeAt(0)
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key, modifiers, windowsVirtualKeyCode })
    }
    await pause(120)
  }
  const shot = async name => {
    if (!/^[\w-]+$/.test(name)) throw new Error('Invalid name')
    const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    writeFileSync(join(dir, name + '.png'), Buffer.from(image.data, 'base64'))
  }
  const drop = async (selector, files) => {
    const p = await point(selector)
    const data = { files, items: [], dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await send('Input.dispatchDragEvent', { type, ...p, data })
      await pause(110)
    }
  }
  function fixture(name, data) {
    if (!/^[^\\/:\0.][^\\/:\0]*$/.test(name)) throw new Error('Invalid fixture')
    const path = join(profile, name)
    writeFileSync(path, data, { flag: 'wx' })
    return path
  }
  return { send, open, evaluate, until, click, key, viewport, shot, errors, drop, fixture }
}
