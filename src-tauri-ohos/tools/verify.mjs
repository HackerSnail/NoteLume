import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import assert from 'node:assert/strict'
import { kaihongBundle } from './kaihong.mjs'
import { verifySignature } from './signature.mjs'

const project = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'))

// The outer archive is the source of truth: a successful ArkTS task alone can
// produce a tiny HAP without the native library that RustAbility loads.
export function verifyHap(path, { kaihong = false, intermediates } = {}) {
  const abis = kaihong ? ['x86_64'] : ['arm64-v8a', 'x86_64']
  const api = kaihong ? 23 : 26
  // A HAP is a zip archive. GNU tar (first on PATH inside Git Bash) cannot
  // read zip and treats "C:\" as a remote host, so use the libarchive build
  // that ships with Windows. macOS ships bsdtar as /usr/bin/tar.
  const bsdtar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  const tar = (...args) => execFileSync(bsdtar, args, { maxBuffer: 128 * 1024 * 1024, windowsHide: true })
  const names = tar('-tf', path).toString().trim().split(/\r?\n/)
  assert.equal(names.length, new Set(names).size, 'Duplicate HAP entry')
  assert.ok(names.every(name => !name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..')))
  const read = entry => {
    assert.equal(names.filter(name => name === entry).length, 1, 'Missing or duplicate ' + entry)
    return tar('-xOf', path, entry)
  }
  const { app, module } = JSON.parse(read('module.json'))
  const pack = JSON.parse(read('pack.info'))
  const config = project('tauri.conf.json')
  const packageVersion = project('../package.json').version
  assert.equal(app.bundleName, kaihong ? kaihongBundle : config.identifier)
  assert.equal(app.versionName, config.version)
  assert.equal(app.versionName, packageVersion)
  assert.equal(app.versionCode, project('gen/ohos/AppScope/app.json5').app.versionCode)
  assert.equal(app.compileSdkType, 'HarmonyOS')
  for (const kind of ['min', 'target']) {
    assert.equal(app[kind + 'APIVersion'], kaihong ? 60100023 : 260000026)
    assert.equal(app[kind + 'MinorAPIVersion'], 0)
    assert.equal(app[kind + 'PatchAPIVersion'], 0)
  }
  assert.equal(module.name, 'entry')
  assert.equal(module.mainElement, 'EntryAbility')
  assert.deepEqual(module.deviceTypes.toSorted(), ['2in1', 'phone'])
  assert.deepEqual(module.requestPermissions.map(p => p.name), ['ohos.permission.FILE_ACCESS_PERSIST'])
  assert.equal(pack.summary.app.bundleName, app.bundleName)
  assert.deepEqual(pack.summary.app.version, { name: app.versionName, code: app.versionCode })
  assert.equal(pack.summary.modules.length, 1)
  assert.equal(pack.packages.length, 1)
  assert.deepEqual(pack.packages[0].deviceType.toSorted(), ['2in1', 'phone'])
  const summary = pack.summary.modules.find(m => m.distro.moduleName === 'entry')
  assert.equal(summary.apiVersion.compatible, api)
  assert.equal(summary.apiVersion.target, api)
  assert.deepEqual(summary.deviceType.toSorted(), ['2in1', 'phone'])
  assert.ok(read('ets/modules.abc').length > 0, 'No ArkTS bytecode')
  const arches = { 'arm64-v8a': 183, x86_64: 62 }
  assert.deepEqual(names.filter(name => name.endsWith('/libnotelume_ohos.so')).sort(),
    abis.map(abi => 'libs/' + abi + '/libnotelume_ohos.so'))
  for (const abi of abis) {
    const lib = read('libs/' + abi + '/libnotelume_ohos.so')
    if (intermediates) assert.ok(lib.equals(readFileSync(join(intermediates, abi, 'libnotelume_ohos.so'))),
      'Packaged library differs from build output for ' + abi)
    assert.equal(lib.subarray(0, 6).toString('hex'), '7f454c460201', 'Expected a 64-bit little-endian ELF')
    assert.equal(lib.readUInt16LE(18), arches[abi], 'Wrong ABI for ' + abi)
    assert.ok(!lib.includes(Buffer.from('\x00libz.so\x00')), abi + ' must use the bundled zlib for Git')
    for (const name of ['tauriOhosPluginInitialize', 'tauriOhosPluginResponse', 'tauriOhosPluginClose', 'read_md_file', 'write_md_file']) {
      assert.ok(lib.includes(name), abi + ' missing ' + name)
    }
  }
  return {
    path, bundle: app.bundleName, version: app.versionName, versionCode: app.versionCode,
    debug: !!app.debug, devices: module.deviceTypes, sdk: app.compileSdkVersion, minApi: api, targetApi: api, abis,
    sha256: createHash('sha256').update(readFileSync(path)).digest('hex')
  }
}

// A single signed universal HAP covers both storefront device types. This
// inventory is for release review, never a desktop Tauri updater feed.
export function writeReleaseInventory(env, path, output) {
  const pinned = env.NOTELUME_RELEASE_CERT_SHA256?.replaceAll(':', '').toLowerCase()
  assert.match(pinned || '', /^[a-f0-9]{64}$/, 'Set NOTELUME_RELEASE_CERT_SHA256 to the trusted release certificate fingerprint')
  const info = verifyHap(path)
  assert.equal(info.debug, false, 'Debug package is not a release')
  assert.equal(verifySignature(env, path), pinned, 'Wrong signing certificate')
  assert.equal(verifyHap(path).sha256, info.sha256, 'Package changed during verification')
  const data = { ...info, path: basename(path), signingCertificate: pinned }
  writeFileSync(output, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
  return data
}
