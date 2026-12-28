import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { stageTestProject, ciBundle, kaihongBundle } from '../../../src-tauri-ohos/tools/kaihong.mjs'
import { signCiDebug } from '../../../src-tauri-ohos/tools/signature.mjs'
import { verifyHap } from '../../../src-tauri-ohos/tools/verify.mjs'

const tools = fileURLToPath(new URL('../../../src-tauri-ohos/tools/', import.meta.url))
const template = join(tools, 'build-profile.template.json')
const read = file => JSON.parse(readFileSync(file, 'utf8'))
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
    writeFileSync(join(project, name), name === 'AppScope/app.json5' ? '{"app":{"bundleName":"app.notelume.harmony"}}' : 'fixture')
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
    assert.equal(read(join(project, 'AppScope/app.json5')).app.bundleName, 'app.notelume.harmony')
  }
  assert.throws(() => stageTestProject(project, join(dir, 'bad'), privateProfile, true), /签名/)
  assert.ok(!existsSync(join(dir, 'bad')))
  assert.throws(() => stageTestProject(project, project, template, true), /主工程/)
  assert.deepEqual(read(privateProfile), signed)
})

test('CLI refuses mixed, release and device actions on CI before loading the SDK', () => {
  for (const [args, msg] of [
    [['build', '--ci', '--kaihong'], /不能同时/],
    [['build', '--release', '--ci'], /不能发布/],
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

test('debug signer checks identity, API, architecture and bytes before invoking a signing tool', t => {
  const { dir } = fixture(t)
  const unsigned = join(dir, 'fixture.hap')
  writeFileSync(unsigned, 'test only')
  const metadata = { debug: true, bundle: ciBundle, minApi: 20, targetApi: 20,
    abis: ['arm64-v8a'], path: unsigned, sha256: createHash('sha256').update('test only').digest('hex') }
  const attempt = override => signCiDebug({ env: {}, dir, unsigned, signed: join(dir, 'out.hap'), metadata: { ...metadata, ...override } })
  assert.throws(() => attempt({}), /OHOS_SDK_TEST_PASSWORD/)
  for (const override of [{ debug: false }, { bundle: 'app.notelume.harmony' }, { bundle: kaihongBundle },
    { minApi: 26 }, { targetApi: 23 }, { abis: ['x86_64'] }, { abis: ['arm64-v8a', 'x86_64'] }, { path: 'other' }]) {
    assert.throws(() => attempt(override), /API 20 ARM64/)
  }
  writeFileSync(unsigned, 'different')
  assert.throws(() => attempt({}), /API 20 ARM64/)
  assert.ok(!existsSync(join(dir, 'out.hap')))
})
