// DevEco Studio or command-line-tools. Keep all environment changes local.
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareSources } from './sources.mjs'
import { prepareZlib } from './zlib.mjs'
import { stageAbility } from './ability.mjs'
import { verifyHap, writeReleaseInventory } from './verify.mjs'
import { stageTestProject, kaihongBundle, ciBundle } from './kaihong.mjs'
import { signCiDebug, signKaihong, verifySignature } from './signature.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const repo = dirname(root.replace(/[\\/]$/, ''))
const [action = 'doctor', ...args] = process.argv.slice(2)
const kaihong = args.includes('--kaihong')
const previewSizes = args.includes('--preview-sizes')
const ci = args.includes('--ci')
const archFlag = args.indexOf('--arch')
const requestedArch = archFlag >= 0 ? args[archFlag + 1] : null
const normalizedArch = requestedArch === 'arm64' || requestedArch === 'arm64-v8a' || requestedArch === 'aarch64'
  ? 'aarch64' : requestedArch === 'x86_64' ? 'x86_64' : requestedArch == null ? null : (() => {
    throw new Error('--arch 只支持 arm64 或 x86_64。')
  })()
if (normalizedArch && ci && normalizedArch !== 'aarch64') throw new Error('--ci 只支持 arm64。')
if (normalizedArch && kaihong && normalizedArch !== 'x86_64') throw new Error('--kaihong 只支持 x86_64。')
const template = join(root, 'tools/build-profile.template.json')
const mainProject = join(root, 'gen/ohos')
const project = ci ? join(root, 'gen/ci') : kaihong ? join(root, previewSizes ? 'gen/kaihong-preview' : 'gen/kaihong') : mainProject
const bundle = ci ? ciBundle : kaihong ? kaihongBundle : 'com.huangzhanyi.notelume'
const outputs = join(project, 'entry/build/default/outputs/default')
const unsigned = join(outputs, 'entry-default-unsigned.hap')
const signed = join(outputs, 'entry-default-signed.hap')
const tools = join(root, '.deps/tools')
const offline = args.includes('--offline')
const env = { ...process.env }
const exe = name => process.platform === 'win32' ? name + '.exe' : name
const devecoHome = env.DEVECO_STUDIO_HOME || env.DEV_ECO_STUDIO_INSTALL_PATH ||
  (env['DevEco Studio'] && dirname(env['DevEco Studio'])) || null
// 社区 Linux 镜像（LeenHawk/tauri-harmony）只有 command-line-tools，没有 DevEco Studio：
// 这层布局下由 SDK 根反推工具目录（tool/node、hvigor、ohpm 均在 command-line-tools 内）。
const cliRoot = !devecoHome && (env.HARMONY_TOOLS_DIR ? join(env.HARMONY_TOOLS_DIR, 'command-line-tools')
  : env.DEVECO_SDK_HOME ? dirname(env.DEVECO_SDK_HOME) : null)
const ide = devecoHome || cliRoot || join(env.ProgramFiles || 'C:/Program Files', 'Huawei/DevEco Studio')
const sdk = env.DEVECO_SDK_HOME || join(ide, 'sdk')
const ohos = join(sdk, 'default/openharmony')
const pick = (...candidates) => candidates.find(file => existsSync(file)) || candidates[0]
const node = cliRoot
  ? pick(join(cliRoot, 'tool/node/bin', exe('node')), join(cliRoot, 'tools/node/bin', exe('node')))
  : join(ide, 'tools/node', exe('node'))
const hvigor = cliRoot
  ? pick(join(cliRoot, 'hvigor/bin/hvigorw.js'), join(cliRoot, 'tools/hvigor/bin/hvigorw.js'))
  : join(ide, 'tools/hvigor/bin/hvigorw.js')
const ohpm = cliRoot
  ? pick(join(cliRoot, 'ohpm/bin/pm-cli.js'), join(cliRoot, 'tools/ohpm/bin/pm-cli.js'))
  : join(ide, 'tools/ohpm/bin/pm-cli.js')
const hdc = join(ohos, 'toolchains', exe('hdc'))
const javaHome = cliRoot ? (env.JAVA_HOME || '/usr/lib/jvm/default-java') : join(ide, 'jbr')
const selectedArches = ci ? ['aarch64'] : normalizedArch ? [normalizedArch] : kaihong ? ['x86_64'] : ['aarch64', 'x86_64']
const targets = selectedArches.map(arch => arch + '-unknown-linux-ohos')
const selectedAbis = selectedArches.map(arch => arch === 'aarch64' ? 'arm64-v8a' : 'x86_64')
const path = env.PATH || env.Path || ''
for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key]
Object.assign(env, {
  PATH: [join(tools, 'bin'), dirname(node), dirname(hvigor), dirname(ohpm), dirname(hdc),
    join(javaHome, 'bin'), path].join(delimiter),
  DEV_ECO_STUDIO_INSTALL_PATH: ide, DEVECO_SDK_HOME: sdk, JAVA_HOME: javaHome,
  OHOS_HOME: ohos, OHOS_NDK_HOME: ohos, OHOS_BASE_SDK_HOME: ohos,
  OHOS_NATIVE_HOME: join(ohos, 'native'), TAURI_APP_PATH: root, TAURI_FRONTEND_PATH: root,
  TAURI_OHOS_PROJECT_PATH: project, WRY_OHOS_LIBRARY: 'notelume_ohos',
  WRY_OHOS_PACKAGE: bundle, TAURI_OHOS_PACKAGE_UNESCAPED: bundle
})
if (offline) env.CARGO_NET_OFFLINE = 'true'
// Some Windows launchers set an empty temporary rustup home. Only fall back
// when it contains no toolchain. Never change the user's global defaults.
const hasToolchains = home => home && existsSync(join(home, 'toolchains')) &&
  readdirSync(join(home, 'toolchains')).some(name => existsSync(join(home, 'toolchains', name, 'bin', exe('rustc'))))
const userRustup = env.USERPROFILE && join(env.USERPROFILE, '.rustup')
if (env.RUSTUP_HOME && !hasToolchains(env.RUSTUP_HOME) && hasToolchains(userRustup)) env.RUSTUP_HOME = userRustup
env.CARGO_PROFILE_DEV_DEBUG ??= '0'
env.CARGO_BUILD_JOBS ??= '5'

function exec(file, params, cwd = root, capture = false, environment = env) {
  return execFileSync(file, params, {
    cwd, env: environment, windowsHide: true, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit'
  })?.trim()
}

// ohrs 1.5 puts an unquoted -I<SDK>/default/hms/... in TARGET_CFLAGS.
// cc-rs splits it at every space. Only the native subprocess needs an alias.
function nativeEnvironment() {
  if (process.platform !== 'win32' || !/\s/.test(sdk)) return env
  const parent = [join(root, '.deps'), tmpdir()].find(dir => !/\s/.test(dir))
  if (!parent) throw new Error('请指定不含空格的 TEMP 或 DEVECO_SDK_HOME 目录。')
  const target = realpathSync(sdk)
  const alias = join(parent, 'notelume-sdk-' + createHash('sha256').update(target).digest('hex').slice(0, 16))
  if (!existsSync(alias)) symlinkSync(target, alias, 'junction')
  if (realpathSync(alias) !== target) throw new Error('SDK 目录联接与当前安装不一致。')
  const base = join(alias, 'default/openharmony')
  return { ...env, DEVECO_SDK_HOME: alias, OHOS_HOME: base, OHOS_NDK_HOME: base,
    OHOS_BASE_SDK_HOME: base, OHOS_NATIVE_HOME: join(base, 'native') }
}
const run = (file, params) => exec(file, params, root, true)
const info = file => JSON.parse(readFileSync(file, 'utf8'))
function sdkInfo() {
  for (const file of [node, hvigor, ohpm, ...(ci ? [] : [hdc])]) {
    if (!existsSync(file)) throw new Error('找不到 ' + file + '。请将 DEVECO_STUDIO_HOME 指向安装目录。')
  }
  const data = info(join(sdk, 'default/sdk-pkg.json')).data
  const minApi = ci ? 20 : 26
  if (Number(data.apiVersion) < minApi) throw new Error('需要 HarmonyOS API ' + minApi + ' SDK（当前 ' + data.apiVersion + '）。')
  return data
}

function devices() {
  const lines = run(hdc, ['list', 'targets', '-v']).split(/\r?\n/)
  // "Ready" UART entries and "Offline" network entries aren't usable devices.
  return lines.filter(line => /\sConnected\s/i.test(line)).map(line => line.trim().split(/\s+/)[0])
}

function hdcCommand(params) {
  const output = run(hdc, params)
  if (/\[Fail\]|\berror\s*:|install failed|failed to/i.test(output)) throw new Error(output)
  return output
}

function selectDevice() {
  const candidates = devices()
  const flag = args.indexOf('--device')
  const target = flag >= 0 ? args[flag + 1] : candidates.length === 1 ? candidates[0] : null
  if (!candidates.length) throw new Error('HDC 未连接设备。请检查 USB 授权或使用 connect <IP:端口>。')
  if (!candidates.includes(target)) throw new Error('用 --device 指定已连接设备。' + candidates.join(', '))
  const send = (...params) => hdcCommand(['-t', target, ...params])
  const param = name => send('shell', 'param get const.' + name).trim()
  const info = { type: param('product.devicetype'), version: param('product.software.version'),
    api: Number(param('ohos.apiversion')), abi: param('product.cpu.abilist').split(/[, ]+/) }
  return { send, info }
}

function testVm() {
  const { send, info } = selectDevice()
  if (info.type !== 'pc' || info.api !== 23 || !info.abi.includes('x86_64') || !/^KaihongOS/i.test(info.version)) {
    throw new Error('请指定 API 23 x86_64 开鸿测试电脑。')
  }
  return { send, info }
}

function sign() {
  if (!kaihong) throw new Error('主包使用 DevEco 的本机签名配置。')
  const udid = env.KAIHONG_DEVICE_UDID || (() => {
    const { send } = testVm()
    return send('shell', 'bm get -u').match(/[a-f0-9]{64}/i)?.[0]
  })()
  const metadata = verifyHap(unsigned, { kaihong })
  signKaihong({ env, dir: join(root, '.deps/kaihong-sign'), unsigned, signed, metadata, udid })
  console.log(verifyHap(signed, { kaihong }))
}

function runOnDevice() {
  const { send, info } = kaihong ? testVm() : selectDevice()
  if (!existsSync(signed)) throw new Error(kaihong ? '请先执行 sign --kaihong。' : '请在 DevEco Studio 配置本机调试签名并重新构建。')
  const metadata = verifyHap(signed, { kaihong })
  if (!info.api || info.api < metadata.minApi) throw new Error('设备 API ' + info.api + ' 低于最低版本 ' + metadata.minApi)
  if (!info.abi.some(abi => metadata.abis.includes(abi))) throw new Error('设备架构与 HAP 不符。')
  verifySignature(env, signed)
  // Stop any running instance so the next start loads the library that was
  // just verified rather than one already mapped by a live process.
  send('shell', 'aa force-stop ' + metadata.bundle)
  const installed = send('install', '-r', signed)
  if (!/success/i.test(installed)) throw new Error('无法确认安装成功。' + installed)
  const launched = send('shell', 'aa start -a EntryAbility -b ' + metadata.bundle)
  if (!/success/i.test(launched)) throw new Error('无法确认启动成功。' + launched)
  console.log(installed, launched)
}

function ensureTools() {
  const installed = run('rustup', ['target', 'list', '--installed']).split(/\s+/)
  const missing = targets.filter(target => !installed.includes(target))
  if (offline && missing.length) throw new Error('离线环境缺少 Rust 目标 ' + missing.join(', '))
  if (missing.length) exec('rustup', ['target', 'add', ...missing])
  let ready = false
  try { ready = /\b1\.5\.0\b/.test(run('ohrs', ['--version'])) } catch {}
  if (!ready) {
    mkdirSync(tools, { recursive: true })
    exec('cargo', ['install', 'ohrs', '--version', '=1.5.0', '--locked', '--debug', '--root', tools])
  }
}

function stage() {
  sdkInfo()
  prepareSources({ offline })
  prepareZlib(offline)
  stageAbility()
  if (ci || kaihong) return stageTestProject(mainProject, project, template, ci, previewSizes)
  const profile = join(mainProject, 'build-profile.json5')
  if (!existsSync(profile)) copyFileSync(template, profile)
}

function prepare() {
  if (!existsSync(join(repo, 'src/harmony/node_modules/quickjs-emscripten-core/package.json'))) {
    throw new Error('请先执行 npm ci --prefix src/harmony --ignore-scripts 安装鸿蒙插件运行环境。')
  }
  stage()
  ensureTools()
  exec(node, [ohpm, 'install'], project)
}

function build() {
  prepare()
  const vite = join(repo, 'src/node_modules/vite/bin/vite.js')
  if (!existsSync(vite)) throw new Error('请先在仓库根目录执行 npm ci --prefix src。')
  exec(process.execPath, [vite, 'build', '--config', 'src/harmony/vite.config.mjs'], repo)
  // Build the selected ABI set from this exact frontend. A stale library left by
  // a previous target must never be mistaken for an up-to-date HAP.
  const release = args.includes('--release')
  const libs = join(project, 'entry/libs')
  // 每次构建只编当前选择的 ABI。CI 容器的 env.sh 一次只设置一个 TARGET_TRIPLE，
  // 本机未指定 --arch 时仍保持双 ABI 构建。
  const arches = selectedArches.map(arch => arch === 'aarch64' ? 'arm64' : 'x86_64')
  for (const abi of ['arm64-v8a', 'x86_64']) rmSync(join(libs, abi, 'libnotelume_ohos.so'), { force: true })
  exec('ohrs', ['build', ...arches.flatMap(arch => ['--arch', arch]), '--dist', libs,
    ...(release ? ['--release'] : []), '--', '--locked'], root, false, nativeEnvironment())
  for (const abi of selectedAbis) {
    if (!existsSync(join(libs, abi, 'libnotelume_ohos.so'))) throw new Error('缺少新构建的动态库 ' + abi)
  }
  rmSync(unsigned, { force: true })
  rmSync(signed, { force: true })
  exec(node, [hvigor, '--mode', 'module', '-p', 'module=entry@default', '-p', 'product=default',
    '-p', 'buildMode=' + (release ? 'release' : 'debug'), 'assembleHap', '--no-daemon'], project)
  const intermediates = join(project, 'entry/build/default/intermediates/stripped_native_libs/default')
  const metadata = verifyHap(unsigned, { kaihong, ci, abis: selectedAbis, frontend: join(root, 'dist'),
    intermediates: existsSync(intermediates) ? intermediates : undefined })
  console.log(metadata)
  if (ci) {
    // 有示例密钥库密码才做调试签名；没有就只出未签名包并警告，不阻塞冒烟闸口。
    if (!env.OHOS_SDK_TEST_PASSWORD) {
      console.warn('跳过 CI 调试签名：未设置 OHOS_SDK_TEST_PASSWORD（OpenHarmony 示例密钥库密码）。')
    } else {
      const fp = signCiDebug({ env, dir: join(root, '.deps/ci-sign'), unsigned, signed, metadata })
      console.log('CI 调试签名完成，证书 SHA-256 ' + fp)
      console.log(verifyHap(signed, { kaihong, ci, abis: selectedAbis }))
    }
  }
}

try {
  if (ci && kaihong) throw new Error('--ci 和 --kaihong 不能同时使用。')
  if (previewSizes && !kaihong) throw new Error('--preview-sizes 仅支持 --kaihong 调试工程。')
  if ((ci || kaihong) && (action === 'verify-release' || args.includes('--release'))) throw new Error('测试工程不能发布。')
  if (ci && !['doctor', 'setup', 'build', 'verify', 'test'].includes(action)) {
    throw new Error('--ci 仅支持 doctor、setup、build、verify 和 test。')
  }
  switch (action) {
    case 'doctor': {
      const data = sdkInfo()
      const product = join(ide, 'product-info.json')
      console.log(existsSync(product) ? 'DevEco Studio ' + info(product).version : 'Huawei command-line-tools', ide)
      console.log(data.displayName, data.version)
      console.log('Node', run(node, ['--version']), 'OHPM', run(node, [ohpm, '-v']), 'Hvigor', run(node, [hvigor, '-v']))
      console.log(run('rustc', ['--version']), run('rustup', ['target', 'list', '--installed']))
      if (!ci) console.log('HDC', run(hdc, ['-v']), devices())
      break
    }
    case 'setup': prepare(); break
    case 'build': build(); break
    case 'test':
      prepareSources({ offline })
      prepareZlib(offline)
      exec('cargo', ['test', '--locked', '--lib'])
      break
    case 'verify': {
      const file = args[0] && !args[0].startsWith('--') ? resolve(args[0]) : args.includes('--signed') ? signed : unsigned
      const embeddedTarget = args.includes('--embedded') ? resolve(root, env.CARGO_TARGET_DIR || 'target') : undefined
      const frontend = embeddedTarget || args.includes('--frontend') ? join(root, 'dist') : undefined
      console.log(verifyHap(file, { kaihong, ci, abis: selectedAbis, frontend, embeddedTarget }))
      if (args.includes('--signed')) console.log('签名证书 SHA-256', verifySignature(env, file))
      break
    }
    case 'verify-release':
      console.log(writeReleaseInventory(env, args[0] ? resolve(args[0]) : signed, resolve(args[1] || 'harmony-release.json')))
      break
    case 'sign': sign(); break
    case 'device-info': console.log(selectDevice().info); break
    case 'devices': console.log(devices()); break
    case 'connect':
      if (!/^([0-9]{1,3}\.){3}[0-9]{1,3}:\d{1,5}$/.test(args[0] ?? '')) throw new Error('请提供设备 IP:端口。')
      console.log(hdcCommand(['tconn', args[0]]))
      break
    case 'run': runOnDevice(); break
    case 'open': {
      stage()
      const ideExe = join(ide, 'bin/devecostudio64.exe')
      if (!existsSync(ideExe)) throw new Error('找不到 ' + ideExe)
      spawn(ideExe, [project], { env, stdio: 'ignore', detached: true }).unref()
      break
    }
    default: throw new Error('npm run harmony -- doctor|setup|build|verify|verify-release|test|devices|device-info|connect|sign|run|open [--offline] [--kaihong] [--ci] [--arch arm64|x86_64]')
  }
} catch (error) {
  // execFileSync reports stderr as a Buffer unless an encoding is set.
  const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : error.stderr
  console.error(String(stderr || '').trim() || error.message)
  process.exitCode = 1
}
