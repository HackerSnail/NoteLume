import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { ciBundle, kaihongBundle } from './kaihong.mjs'
import { verifySignature } from './signature.mjs'

const project = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'))

// Compare the actual Brotli streams, not just the file names in a library.
// The Cargo dependency list identifies exactly which blobs this build used.
// Scanning the cache directory would also include outputs from older builds.
// Read only well-formed cache names under the selected target, even when a
// dependency file contains absolute paths from a different build machine.
export function checkEmbedded(lib, output, frontend, assets) {
  const dep = readFileSync(join(output, 'libnotelume_ohos.d'), 'utf8')
  const pattern = /(?:^|[\\/])(build[\\/]notelume-harmony-[a-f0-9]+[\\/]out[\\/]tauri-codegen-assets[\\/][a-f0-9]{64}\.[a-zA-Z0-9]+)(?=\s|$)/gm
  const files = new Set([...dep.matchAll(pattern)].map(match => match[1].replaceAll('\\', '/')))
  assert.ok(files.size, 'Missing Tauri asset dependencies in ' + output)
  const content = new Map()
  const key = data => createHash('sha256').update(data).digest('hex')
  let index
  for (const file of files) {
    const compressed = readFileSync(join(output, file))
    assert.ok(compressed.length && lib.includes(compressed), 'Packaged library missing embedded bytes for ' + basename(file))
    const data = brotliDecompressSync(compressed, { maxOutputLength: 64 * 1024 * 1024 })
    if (file.endsWith('.html')) {
      assert.equal(index, undefined, 'Multiple embedded HTML entries')
      index = data.toString()
    } else {
      content.set(key(data), data)
    }
  }
  // Tauri serializes the HTML again when injecting its security policy.
  // Compare its entry points, and every file in assets/ byte for byte.
  const refs = html => [...html.matchAll(/(?:src|href)=["'](?:\.\/)?(assets\/[\w.-]+)["']/g)].map(m => m[1])
  const expected = refs(readFileSync(join(frontend, 'index.html'), 'utf8'))
  assert.ok(expected.some(name => name.endsWith('.js')) && expected.some(name => name.endsWith('.css')) &&
    expected.every(name => assets.includes(name)), 'Missing frontend entry points')
  assert.deepEqual(refs(index || ''), expected, 'Embedded HTML entry points differ')
  const matched = new Set()
  for (const name of assets) {
    const data = readFileSync(join(frontend, name))
    const hash = key(data)
    assert.ok(content.get(hash)?.equals(data), 'Embedded content differs for ' + name)
    matched.add(hash)
  }
  assert.equal(matched.size, content.size, 'Unexpected embedded frontend content')
}

// GNU tar cannot open a ZIP-based HAP. Pick a ZIP reader once, and do not
// fall back to another reader after an archive validation failure.
function archive(path) {
  const exec = (cmd, args) => execFileSync(cmd, args, {
    maxBuffer: 128 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  })
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : process.platform === 'darwin' ? '/usr/bin/tar' : 'bsdtar'
  try {
    exec(tar, ['--version'])
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return { list: () => exec('unzip', ['-Z1', path]), extract: name => exec('unzip', ['-p', path, name]) }
  }
  return { list: () => exec(tar, ['-tf', path]), extract: name => exec(tar, ['-xOf', path, name]) }
}

// The outer archive is the source of truth: a successful ArkTS task alone can
// produce a tiny HAP without the native library that RustAbility loads.
export function verifyHap(path, { kaihong = false, ci = false, abis, intermediates, frontend, embeddedTarget } = {}) {
  assert.ok(!(kaihong && ci), 'Ambiguous HAP target')
  assert.ok(!embeddedTarget || frontend, 'Embedded content check needs the matching frontend')
  const expectedAbis = abis || (kaihong ? ['x86_64'] : ci ? ['arm64-v8a'] : ['arm64-v8a', 'x86_64'])
  const api = kaihong ? 23 : ci ? 20 : 26
  const hap = archive(path)
  const names = hap.list().toString().trim().split(/\r?\n/)
  assert.equal(names.length, new Set(names).size, 'Duplicate HAP entry')
  assert.ok(names.every(name => !name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..')))
  const read = entry => {
    assert.equal(names.filter(name => name === entry).length, 1, 'Missing or duplicate ' + entry)
    return hap.extract(entry)
  }
  const { app, module } = JSON.parse(read('module.json'))
  const pack = JSON.parse(read('pack.info'))
  const config = project('tauri.conf.json')
  const packageVersion = project('../package.json').version
  assert.equal(app.bundleName, kaihong ? kaihongBundle : ci ? ciBundle : config.identifier)
  if (ci || kaihong) assert.equal(app.debug, true, 'Expected a test build')
  assert.equal(app.versionName, config.version)
  assert.equal(app.versionName, packageVersion)
  assert.equal(app.versionCode, project('gen/ohos/AppScope/app.json5').app.versionCode)
  assert.equal(app.compileSdkType, 'HarmonyOS')
  for (const kind of ['min', 'target']) {
    const version = app[kind + 'APIVersion']
    if (ci) assert.ok([20, 60000020].includes(version), 'Expected ' + kind + ' API 20')
    else assert.equal(version, kaihong ? 60100023 : 260000026)
    assert.equal(app[kind + 'MinorAPIVersion'] ?? (ci ? 0 : undefined), 0)
    assert.equal(app[kind + 'PatchAPIVersion'] ?? (ci ? 0 : undefined), 0)
  }
  assert.equal(module.name, 'entry')
  assert.equal(module.mainElement, 'EntryAbility')
  assert.equal(module.abilities.length, 1)
  const entry = module.abilities[0]
  assert.equal(entry.name, 'EntryAbility')
  assert.equal(entry.launchType, 'singleton')
  assert.equal(entry.exported, true)
  const shares = entry.skills.filter(s => s.actions.includes('ohos.want.action.sendData')).flatMap(s => s.uris)
  assert.deepEqual(shares, [
    { scheme:'file', utd:'general.plain-text', maxFileSupported:1 },
    { scheme:'file', utd:'general.hyperlink', maxFileSupported:1 },
    { type:'text/plain' }, { type:'text/uri-list' },
  ])
  const open = entry.skills.filter(s => s.actions.includes('ohos.want.action.viewData')).flatMap(s => s.uris)
  assert.equal(open.length, 4)
  assert.deepEqual(open.filter(u => u.utd), ['general.markdown', 'org.openxmlformats.wordprocessingml.document']
    .map(utd => ({ scheme: 'file', utd, linkFeature: 'FileOpen', maxFileSupported: 1 })))
  assert.deepEqual(open.filter(u => u.type), ['text/markdown', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
    .map(type => ({ scheme: 'file', type })))
  assert.deepEqual(module.deviceTypes.toSorted(), ['2in1', 'phone'])
  assert.deepEqual(module.requestPermissions.map(p => p.name).sort(), ['ohos.permission.FILE_ACCESS_PERSIST', 'ohos.permission.INTERNET'])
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
  // Tauri embeds Vite's content-hashed asset names into each native library.
  // The release verifier also runs on machines without a frontend build, so
  // compare to dist only when the caller supplies the corresponding output.
  const assets = frontend && readdirSync(join(frontend, 'assets'), { recursive: true, withFileTypes: true })
    .filter(file => file.isFile())
    .map(file => relative(frontend, join(file.parentPath, file.name)).replaceAll('\\', '/'))
  if (assets) {
    for (const pattern of [/^assets\/main-[\w-]+\.js$/, /^assets\/main-[\w-]+\.css$/,
      /^assets\/plugin-worker-[\w-]+\.js$/, /^assets\/QuickJS-LICENSE\.txt$/]) {
      assert.equal(assets.filter(name => pattern.test(name)).length, 1, 'Missing or ambiguous Vite asset ' + pattern)
    }
  }
  const arches = { 'arm64-v8a': 183, x86_64: 62 }
  assert.deepEqual([...new Set(names.filter(name => /^libs\/[^/]+\/.+\.so$/.test(name)).map(name => name.split('/')[1]))].sort(), [...expectedAbis].sort())
  assert.deepEqual(names.filter(name => name.endsWith('/libnotelume_ohos.so')).sort(),
    expectedAbis.map(abi => 'libs/' + abi + '/libnotelume_ohos.so').sort())
  for (const abi of expectedAbis) {
    const lib = read('libs/' + abi + '/libnotelume_ohos.so')
    if (intermediates) assert.ok(lib.equals(readFileSync(join(intermediates, abi, 'libnotelume_ohos.so'))),
      'Packaged library differs from build output for ' + abi)
    assert.equal(lib.subarray(0, 6).toString('hex'), '7f454c460201', 'Expected a 64-bit little-endian ELF')
    assert.equal(lib.readUInt16LE(18), arches[abi], 'Wrong ABI for ' + abi)
    assert.ok(!lib.includes(Buffer.from('\x00libz.so\x00')), abi + ' must use the bundled zlib for Git')
    for (const name of ['tauriOhosPluginInitialize', 'tauriOhosPluginResponse', 'tauriOhosPluginClose', 'read_md_file', 'write_md_file']) {
      assert.ok(lib.includes(name), abi + ' missing ' + name)
    }
    if (assets) {
      for (const name of ['index.html', ...assets]) {
        assert.ok(lib.includes(name), abi + ' missing current frontend asset ' + name)
      }
      if (embeddedTarget) {
        const arch = abi === 'arm64-v8a' ? 'aarch64' : 'x86_64'
        const output = join(embeddedTarget, arch + '-unknown-linux-ohos', app.debug ? 'debug' : 'release')
        checkEmbedded(lib, output, frontend, assets)
      }
    }
  }
  return {
    path, bundle: app.bundleName, version: app.versionName, versionCode: app.versionCode,
    debug: !!app.debug, devices: module.deviceTypes, sdk: app.compileSdkVersion, minApi: api, targetApi: api, abis: expectedAbis,
    ...(assets ? { frontendAssets: assets.length, editor: assets.find(name => /^assets\/main-.*\.js$/.test(name)) } : {}),
    ...(embeddedTarget ? { embeddedBytesVerified: true } : {}),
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
