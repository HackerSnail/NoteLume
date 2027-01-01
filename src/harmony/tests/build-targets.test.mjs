import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { brotliCompressSync } from 'node:zlib'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { stageTestProject, ciBundle, kaihongBundle } from '../../../src-tauri-ohos/tools/kaihong.mjs'
import { signCiDebug } from '../../../src-tauri-ohos/tools/signature.mjs'
import { verifyHap, checkEmbedded } from '../../../src-tauri-ohos/tools/verify.mjs'

const tools = fileURLToPath(new URL('../../../src-tauri-ohos/tools/', import.meta.url))
const template = join(tools, 'build-profile.template.json')
const read = file => JSON.parse(readFileSync(file, 'utf8'))

test('desktop, editor and HarmonyOS use the same application version', () => {
  const repo = join(tools, '../..')
  const version = read(join(repo, 'package.json')).version
  const ohos = join(repo, 'src-tauri-ohos/gen/ohos')
  for (const file of ['src/package.json', 'src-tauri/tauri.conf.json', 'src-tauri-ohos/tauri.conf.json']) {
    assert.equal(read(join(repo, file)).version, version, file)
  }
  assert.equal(read(join(ohos, 'AppScope/app.json5')).app.versionName, version)
  for (const dir of ['.', 'entry', 'entry/src/main/cpp/types/libnotelume_ohos']) {
    assert.equal(read(join(ohos, dir, 'oh-package.json5')).version, version, dir)
  }
  for (const dir of ['src-tauri', 'src-tauri-ohos']) {
    const manifest = readFileSync(join(repo, dir, 'Cargo.toml'), 'utf8')
    const pkg = manifest.split('[package]')[1]?.split(/\r?\n\[/)[0]
    assert.equal(pkg?.match(/^version\s*=\s*"([^"]+)"/m)?.[1], version, dir + '/Cargo.toml')
  }
})

function fixture(t) {
  const root = realpathSync(tmpdir())
  const dir = mkdtempSync(join(root, 'notelume-test-targets-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(dir)), root)
    assert.ok(basename(dir).startsWith('notelume-test-targets-'))
    rmSync(dir, { recursive: true, force: true })
  })
  const project = join(dir, 'main')
  for (const name of ['AppScope/app.json5', 'AppScope/resources/base/element/string.json',
    'hvigor/hvigor-config.json5', 'hvigorfile.ts', 'oh-package.json5',
    'entry/src/main/ets/entryability/StoreUpdate.ets', 'entry/build-profile.json5', 'entry/hvigorfile.ts', 'entry/oh-package.json5',
    'ability/src/main/module.json5', 'ability/index.ets', 'ability/hvigorfile.ts', 'ability/oh-package.json5',
    'ability/build-profile.json5', 'ability/LICENSE', 'local.properties', 'entry/libs/x86_64/old.so']) {
    mkdirSync(dirname(join(project, name)), { recursive: true })
    writeFileSync(join(project, name), name === 'AppScope/app.json5' ? '{"app":{"bundleName":"com.huangzhanyi.notelume"}}' : 'fixture')
  }
  const privateProfile = join(project, 'build-profile.json5')
  const signed = read(template)
  signed.app.signingConfigs.push({ name: 'local' })
  writeFileSync(privateProfile, JSON.stringify(signed))
  return { project, dir, privateProfile, signed }
}

test('staging either test target twice leaves the main project, local profiles and old libraries alone', t => {
  const { dir, project, privateProfile, signed } = fixture(t)
  for (const [ci, bundle, version] of [[true, ciBundle, '6.0.0(20)'], [false, kaihongBundle, '6.1.0(23)']]) {
    const dest = join(dir, ci ? 'ci' : 'kaihong')
    for (let i = 0; i < 2; i++) stageTestProject(project, dest, template, ci)
    const profile = read(join(dest, 'build-profile.json5'))
    const product = profile.app.products[0]
    assert.equal(product.compatibleSdkVersion, version)
    assert.equal(product.targetSdkVersion, version)
    assert.deepEqual(profile.app.signingConfigs, [])
    assert.equal(read(join(dest, 'AppScope/app.json5')).app.bundleName, bundle)
    assert.equal(existsSync(join(dest, 'local.properties')), false)
    assert.equal(existsSync(join(dest, 'entry/libs/x86_64/old.so')), false)
    assert.equal(readFileSync(join(dest, 'entry/src/main/ets/entryability/StoreUpdate.ets'), 'utf8'),
      readFileSync(join(tools, 'KaihongUpdate.ets'), 'utf8'))
    assert.deepEqual(read(privateProfile), signed)
    assert.equal(read(join(project, 'AppScope/app.json5')).app.bundleName, 'com.huangzhanyi.notelume')
  }
  assert.throws(() => stageTestProject(project, join(dir, 'bad'), privateProfile, true), /签名/)
  assert.ok(!existsSync(join(dir, 'bad')))
  assert.throws(() => stageTestProject(project, project, template, true), /主工程/)
  assert.deepEqual(read(privateProfile), signed)
})

test('the native size preview can only wrap the page of its own Kaihong test project', t => {
  const { dir, project } = fixture(t)
  const page = 'entry/src/main/ets/pages/Index.ets'
  const main = 'struct Index {\n  build() {\n    Stack() {}\n  }\n}\n'
  mkdirSync(dirname(join(project, page)), {recursive:true})
  writeFileSync(join(project, page), main)
  const preview = join(dir,'preview')
  for (let i=0; i<2; i++) stageTestProject(project,preview,template,false,true)
  assert.equal(readFileSync(join(project,page),'utf8'), main)
  const wrapped = readFileSync(join(preview,page),'utf8')
  assert.match(wrapped, /build\(\) \{\s+Stack\(\) \{\s+KaihongPreview\(\)/)
  assert.equal(wrapped.match(/KaihongPreview\(\)/g).length, 1)
  assert.ok(existsSync(join(preview,'entry/src/main/ets/pages/KaihongPreview.ets')))
  assert.equal(read(join(preview,'AppScope/app.json5')).app.bundleName, kaihongBundle)
  assert.throws(()=>stageTestProject(project,join(dir,'bad'),template,true,true), /尺寸预览/)
  const normal = join(dir,'kaihong')
  stageTestProject(project,normal,template)
  assert.equal(readFileSync(join(normal,page),'utf8'), main)
  assert.equal(existsSync(join(normal,'entry/src/main/ets/pages/KaihongPreview.ets')), false)
})

test('CLI refuses mixed, release and device actions on CI before loading the SDK', () => {
  for (const [args, msg] of [
    [['build', '--ci', '--kaihong'], /不能同时/],
    [['build', '--preview-sizes'], /仅支持/],
    [['build', '--ci', '--preview-sizes'], /仅支持/],
    [['build', '--kaihong', '--preview-sizes', '--release'], /不能发布/],
    [['build', '--release', '--ci'], /不能发布/],
    [['build', '--arch', 'mips64'], /--arch 只支持/],
    [['build', '--ci', '--arch', 'x86_64'], /--ci 只支持 arm64/],
    [['build', '--kaihong', '--arch', 'arm64'], /--kaihong 只支持 x86_64/],
    [['verify-release', '--kaihong'], /不能发布/],
    [['run', '--ci'], /仅支持/],
    [['sign', '--ci'], /仅支持/],
  ]) {
    const result = spawnSync(process.execPath, [join(tools, 'deveco.mjs'), ...args], { encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 1)
    assert.match(result.stderr, msg)
  }
  assert.throws(() => verifyHap('none', { ci: true, kaihong: true }), /Ambiguous/)
})

test('embedded verification requires the current streams, asset bytes and HTML entry points', t => {
  const { dir } = fixture(t)
  const assets = ['assets/entry.js','assets/entry.css','assets/QuickJS-LICENSE.txt']
  const content = ['export default 7', 'body { color: orange }', 'license text',
    '<script src="./assets/entry.js"></script><link href="./assets/entry.css">']
  const output = join(dir, 'CARGO outputs')
  const cache = 'build/notelume-harmony-1c2f/out/tauri-codegen-assets'
  mkdirSync(join(output,cache), { recursive: true })
  mkdirSync(join(dir,'assets'))
  const deps = [], streams = []
  for (const [i,name] of [...assets,'index.html'].entries()) {
    const blob = cache + '/' + String(i).repeat(64) + '.' + name.split('.').at(-1)
    deps.push('path\\ with\\ spaces/' + (i%2 ? blob.replaceAll('/', '\\') : blob))
    const compressed = brotliCompressSync(Buffer.from(content[i]))
    writeFileSync(join(output,blob),compressed)
    streams.push(compressed)
    writeFileSync(join(dir,name),name==='index.html' ? '<html>'+content[i]+'</html>' : content[i])
  }
  writeFileSync(join(output,'libnotelume_ohos.d'), 'out: '+deps.join(' ')+'\n')
  const lib = Buffer.concat([Buffer.from(assets.join(' ')), ...streams])
  checkEmbedded(lib,output,dir,assets)
  assert.throws(()=>checkEmbedded(lib.subarray(0,-2),output,dir,assets), /missing embedded bytes/)
  writeFileSync(join(dir,assets[2]), 'outdated license')
  assert.throws(()=>checkEmbedded(lib,output,dir,assets), /differs for assets\/QuickJS-LICENSE/)
  writeFileSync(join(dir,assets[2]), content[2])
  writeFileSync(join(dir,'index.html'), content[3].replace('entry.js','old.js'))
  assert.throws(()=>checkEmbedded(lib,output,dir,assets), /entry points/)
  assert.throws(()=>verifyHap('none',{embeddedTarget:dir}), /matching frontend/)
})

test('debug signer checks identity, API, architecture and bytes before invoking a signing tool', t => {
  const { dir } = fixture(t)
  const unsigned = join(dir, 'fixture.hap')
  writeFileSync(unsigned, 'test only')
  const metadata = { debug: true, bundle: ciBundle, minApi: 20, targetApi: 20,
    abis: ['arm64-v8a'], path: unsigned, sha256: createHash('sha256').update('test only').digest('hex') }
  const attempt = override => signCiDebug({ env: {}, dir, unsigned, signed: join(dir, 'out.hap'), metadata: { ...metadata, ...override } })
  assert.throws(() => attempt({}), /OHOS_SDK_TEST_PASSWORD/)
  for (const override of [{ debug: false }, { bundle: 'com.huangzhanyi.notelume' }, { bundle: kaihongBundle },
    { minApi: 26 }, { targetApi: 23 }, { abis: ['x86_64'] }, { abis: ['arm64-v8a', 'x86_64'] }, { path: 'other' }]) {
    assert.throws(() => attempt(override), /API 20 ARM64/)
  }
  writeFileSync(unsigned, 'different')
  assert.throws(() => attempt({}), /API 20 ARM64/)
  assert.ok(!existsSync(join(dir, 'out.hap')))
})
