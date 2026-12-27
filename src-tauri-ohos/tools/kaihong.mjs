// Reuse the same ArkTS and Rust sources, with a distinct API 23 development identity.
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const kaihongBundle = 'app.notelume.kaihong'

export function stageKaihong(source, dest, template) {
  // No local.properties, IDE caches, old libraries, or real signing settings.
  for (const path of [
    'AppScope', 'hvigor/hvigor-config.json5', 'hvigorfile.ts', 'oh-package.json5',
    'entry/src', 'entry/build-profile.json5', 'entry/hvigorfile.ts', 'entry/oh-package.json5',
    'ability/src', 'ability/index.ets', 'ability/hvigorfile.ts', 'ability/oh-package.json5',
    'ability/build-profile.json5', 'ability/LICENSE'
  ]) cpSync(join(source, path), join(dest, path), { recursive: true })
  cpSync(new URL('./KaihongUpdate.ets', import.meta.url), join(dest, 'entry/src/main/ets/entryability/StoreUpdate.ets'))

  const read = file => JSON.parse(readFileSync(file, 'utf8'))
  const write = (name, value) => writeFileSync(join(dest, name), JSON.stringify(value, null, 2) + '\n')
  const profile = read(template)
  const product = profile.app.products[0]
  product.compatibleSdkVersion = product.targetSdkVersion = '6.1.0(23)'
  write('build-profile.json5', profile)
  const app = read(join(source, 'AppScope/app.json5'))
  app.app.bundleName = kaihongBundle
  write('AppScope/app.json5', app)
  write('AppScope/resources/base/element/string.json', { string: [{ name: 'app_name', value: 'NoteLume Dev' }] })
}
