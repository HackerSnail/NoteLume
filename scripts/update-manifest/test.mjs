// 离线调用项目锁定的 Tauri CLI 签名，再从隔离目录运行与发行作业相同的 Rust 程序。
// 只对小段测试文本签名。测试私钥只留在进程内存，不打印、不落盘、不读取发行密钥。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const cli = resolve(here, '../../src/node_modules/@tauri-apps/cli/tauri.js')
const out = resolve(process.env.CARGO_TARGET_DIR || join(here, 'target'))
const program = join(out, 'release', 'notelume-update-manifest' + (process.platform === 'win32' ? '.exe' : ''))
const version = '0.3.5'
const repo = 'example/NoteLume'
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^TAURI_SIGNING_/i.test(k)))
const root = mkdtempSync(join(tmpdir(), 'notelume-manifest-'))
let passed = 0

function signer(args, secret) {
  const result = spawnSync(process.execPath, [cli, 'signer', ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, NO_COLOR: '1', TAURI_SIGNING_PRIVATE_KEY: secret || '', TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' },
  })
  if (result.status !== 0) throw new Error('Tauri signer ' + args[0] + ' failed')
  return result.stdout
}

function keys() {
  const lines = signer(['generate', '--ci', '--password', '']).split(/\r?\n/)
  const secret = lines[lines.indexOf('Private: (Keep it secret!)') + 1]
  const pubkey = lines[lines.indexOf('Public:') + 1]
  if (!secret || !pubkey || secret === pubkey) throw new Error('Cannot read disposable signing keys')
  return { secret, pubkey }
}

function run() {
  const { secret, pubkey } = keys()
  function signed(file, bytes, release = version) {
    const path = join(root, file)
    writeFileSync(path, bytes)
    signer(['sign', ...(release ? ['--app-version', release] : []), path], secret)
    return readFileSync(path + '.sig', 'utf8').trim()
  }
  const targets = [
    ['windows-x86_64', 'NoteLume-Windows', 'NoteLume-Windows-updater', 'NoteLume_0.3.5_x64-setup.exe'],
    ['linux-x86_64', 'NoteLume-Linux-AppImage', 'NoteLume-Linux-updater', 'NoteLume_0.3.5_amd64.AppImage'],
    ['darwin-aarch64', 'NoteLume-macOS-ARM64-updater', 'NoteLume-macOS-ARM64-updater', 'NoteLume_aarch64.app.tar.gz'],
    ['darwin-x86_64', 'NoteLume-macOS-Intel-updater', 'NoteLume-macOS-Intel-updater', 'NoteLume_x64.app.tar.gz'],
  ].map(([key, pkgDir, sigDir, name]) => {
    const bytes = 'signed sample ' + key
    const signature = signed(name, bytes)
    return { key, name, bytes, signature, pkg: pkgDir + '/nested/' + name, sig: sigDir + '/' + name + '.sig' }
  })
  const [win, linux, arm, intel] = targets
  const originals = new Map(targets.flatMap(t => [[t.pkg, t.bytes], [t.sig, t.signature + '\r\n']]))
  originals.set('NoteLume-Linux-deb/sample.deb', 'manual')
  originals.set('NoteLume-Linux-rpm/sample.rpm', 'manual')
  originals.set('NoteLume-macOS-ARM64/NoteLume_0.3.5_aarch64.dmg', 'manual')
  originals.set('NoteLume-macOS-Intel/NoteLume_0.3.5_x64.dmg', 'manual')

  function check(label, change, expected, options = {}) {
    const cwd = mkdtempSync(join(root, 'case-'))
    const files = new Map(originals)
    change(files)
    mkdirSync(join(cwd, 'src-tauri'))
    const config = { version, plugins: { updater: { pubkey: options.pubkey || pubkey } } }
    writeFileSync(join(cwd, 'src-tauri/tauri.conf.json'), JSON.stringify(config))
    mkdirSync(join(cwd, 'artifacts'))
    for (const [name, bytes] of files) {
      const file = join(cwd, 'artifacts', name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes)
    }
    const manifest = join(cwd, 'latest.json')
    if (options.stale) writeFileSync(manifest, 'keep')
    const result = spawnSync(program, [], {
      cwd, encoding: 'utf8',
      env: { ...env, UPDATER_SIGNING: 'enabled', GITHUB_REF_NAME: 'v' + version, GITHUB_REPOSITORY: repo, ...options.env },
    })
    if (result.error) throw result.error
    assert.equal(result.signal, null, label)
    if (expected instanceof RegExp) {
      assert.equal(result.status, 1, label)
      assert.match(result.stderr, expected, label + '\n' + result.stderr)
      if (options.stale) assert.equal(readFileSync(manifest, 'utf8'), 'keep')
      else assert.equal(existsSync(manifest), false, label)
    } else {
      assert.equal(result.status, 0, label + '\n' + result.stderr)
      if (expected === 'manual') {
        assert.match(result.stdout, /::warning::/)
        assert.equal(existsSync(manifest), false)
      } else {
        const platforms = {}
        for (const t of targets) {
          const url = 'https://github.com/' + repo + '/releases/download/v' + version + '/' + t.name
          platforms[t.key] = { url, signature: t.signature }
          const digest = createHash('sha256').update(t.bytes).digest('hex')
          assert.ok(result.stdout.includes(t.key + ' ' + t.name + ' ' + Buffer.byteLength(t.bytes) + ' bytes sha256=' + digest))
        }
        assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')), { version, platforms })
      }
    }
    passed++
    console.log('ok', passed, label)
  }

  const same = () => {}
  const unsigned = files => { for (const t of targets) files.delete(t.sig) }
  const disabled = { env: { UPDATER_SIGNING: 'disabled' } }
  check('四种目标，跨目录配对，排除手动下载包，固定标签链接', same, 'signed')
  for (const t of targets) {
    check(t.key + ' 漏包', f => f.delete(t.pkg), /缺少指定附件/)
    check(t.key + ' 漏签名', f => f.delete(t.sig), /缺少指定附件/)
    check(t.key + ' 改动已签字节', f => f.set(t.pkg, t.bytes + '!'), /验签失败/)
  }
  check('已启用签名但全部签名缺失', unsigned, /缺少指定附件/)
  check('明确禁用签名时只生成手动下载草稿', unsigned, 'manual', disabled)
  check('禁用签名但混入签名件', same, /签名作业状态/, disabled)
  check('签名作业未报告状态', same, /签名作业状态/, { env: { UPDATER_SIGNING: '' } })
  check('空附件目录', f => f.clear(), /未收集到发行附件/)
  check('签名为空白', f => f.set(win.sig, ' \n'), /包或签名为空/)
  check('空安装包', f => f.set(linux.pkg, ''), /包或签名为空/)
  check('损坏签名', f => f.set(intel.sig, 'invalid!'), /验签失败/)
  check('其他密钥签发', same, /验签失败/, { pubkey: keys().pubkey })
  check('同名旧版本签名', f => f.set(arm.sig, signed(arm.name, arm.bytes, '0.3.4')), /version:/)
  check('缺少受信版本字段', f => f.set(arm.sig, signed(arm.name, arm.bytes, null)), /version:/)
  check('macOS 两架构同时调换包及有效签名', f => {
    f.set(arm.pkg, intel.bytes).set(arm.sig, intel.signature)
    f.set(intel.pkg, arm.bytes).set(intel.sig, arm.signature)
  }, /file:/)
  check('签名文件放错分组', f => {
    f.delete(win.sig)
    f.set('NoteLume-Windows/' + win.name + '.sig', win.signature)
  }, /缺少指定附件/)
  check('Windows 同目录出现旧包', f => f.set(win.pkg.replace('0.3.5', '0.3.4'), 'old'), /额外或错误架构/)
  check('Windows 错架构', f => {
    f.delete(win.pkg)
    f.set(win.pkg.replace('x64', 'arm64'), win.bytes)
  }, /额外或错误架构/)
  check('Linux 错架构', f => {
    f.delete(linux.pkg)
    f.set(linux.pkg.replace('amd64', 'aarch64'), linux.bytes)
  }, /额外或错误架构/)
  check('macOS 同名重复包', f => f.set('extra/' + arm.name, arm.bytes), /重名/)
  check('签名文件在子目录重复', f => f.set('extra/' + win.name + '.sig', win.signature), /重名/)
  check('多余签名', f => f.set('extra/wrong.sig', win.signature), /额外或错误架构/)
  check('附件中夹带同名清单', f => f.set('extra/latest.json', '{}'), /重名/)
  check('上一次生成的清单不能被覆盖', same, /已有 latest.json/, { stale: true })
  check('标签与应用版本不符', same, /标签必须/, { env: { GITHUB_REF_NAME: 'v0.3.6' } })
  check('仓库名不能拼入任意 URL', same, /仓库名无效/, { env: { GITHUB_REPOSITORY: 'a/b?x' } })
}

try {
  run()
  console.log('Manifest checks passed:', passed)
} finally {
  rmSync(root, { recursive: true, force: true })
}
