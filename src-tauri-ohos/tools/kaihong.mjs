// Isolated test builds share ArkTS and Rust sources, never signing profiles.
import { cpSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const kaihongBundle = 'app.notelume.kaihong'
export const ciBundle = 'app.notelume.ci'

export function stageTestProject(source, dest, template, ci = false) {
  const read = file => JSON.parse(readFileSync(file, 'utf8'))
  const profile = read(template)
  if (profile.app.signingConfigs.length || profile.app.products.some(p => p.signingConfig)) {
    throw new Error('测试模板不能包含签名配置。')
  }
  if (realpathSync(source) === (existsSync(dest) ? realpathSync(dest) : resolve(dest))) {
    throw new Error('不能将主工程作为测试工程的输出目录。')
  }
  // No local.properties, IDE caches, old libraries, or real signing settings.
  for (const path of [
    'AppScope', 'hvigor/hvigor-config.json5', 'hvigorfile.ts', 'oh-package.json5',
    'entry/src', 'entry/build-profile.json5', 'entry/hvigorfile.ts', 'entry/oh-package.json5',
    'ability/src', 'ability/index.ets', 'ability/hvigorfile.ts', 'ability/oh-package.json5',
    'ability/build-profile.json5', 'ability/LICENSE'
  ]) cpSync(join(source, path), join(dest, path), { recursive: true })
  cpSync(new URL('./KaihongUpdate.ets', import.meta.url), join(dest, 'entry/src/main/ets/entryability/StoreUpdate.ets'))

  const write = (name, value) => writeFileSync(join(dest, name), JSON.stringify(value, null, 2) + '\n')
  const product = profile.app.products[0]
  product.compatibleSdkVersion = product.targetSdkVersion = ci ? '6.0.0(20)' : '6.1.0(23)'
  write('build-profile.json5', profile)
  const app = read(join(source, 'AppScope/app.json5'))
  app.app.bundleName = ci ? ciBundle : kaihongBundle
  write('AppScope/app.json5', app)
  write('AppScope/resources/base/element/string.json', { string: [{ name: 'app_name', value: ci ? 'NoteLume CI' : 'NoteLume Dev' }] })
}
