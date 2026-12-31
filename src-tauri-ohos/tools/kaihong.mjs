// Isolated test builds share ArkTS and Rust sources, never signing profiles.
import { cpSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const kaihongBundle = 'app.notelume.kaihong'
export const ciBundle = 'app.notelume.ci'

export function stageTestProject(source, dest, template, ci = false, previewSizes = false) {
  if (ci && previewSizes) throw new Error('CI 工程不能使用尺寸预览。')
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
  cpSync(new URL('./KaihongShare.ets', import.meta.url), join(dest, 'entry/src/main/ets/entryability/SystemShare.ets'))

  if (previewSizes) {
    const dir = join(dest, 'entry/src/main/ets/pages')
    const index = join(dir, 'Index.ets')
    const page = readFileSync(index, 'utf8')
    const anchor = '  build() {'
    if (page.split(anchor).length !== 2) throw new Error('无法定位开鸿预览页入口。')
    cpSync(new URL('./KaihongPreview.ets', import.meta.url), join(dir, 'KaihongPreview.ets'))
    writeFileSync(index, "import { KaihongPreview } from './KaihongPreview'\n" + page.replace(anchor, [
      '  build() {', '    Stack() {', '      KaihongPreview() {', '        this.previewContent()', '      }',
      "    }.width('100%').height('100%')", '  }',
      '', '  @Builder', '  previewContent() {',
    ].join('\n')))
  }

  const write = (name, value) => writeFileSync(join(dest, name), JSON.stringify(value, null, 2) + '\n')
  const product = profile.app.products[0]
  product.compatibleSdkVersion = product.targetSdkVersion = ci ? '6.0.0(20)' : '6.1.0(23)'
  write('build-profile.json5', profile)
  const app = read(join(source, 'AppScope/app.json5'))
  app.app.bundleName = ci ? ciBundle : kaihongBundle
  write('AppScope/app.json5', app)
  const label = ci ? 'NoteLume CI' : previewSizes ? 'NoteLume Preview' : 'NoteLume Dev'
  write('AppScope/resources/base/element/string.json', { string: [{ name: 'app_name', value: label }] })
}
