import { defineConfig, normalizePath } from 'vite'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const local = rel => normalizePath(fileURLToPath(new URL(rel, import.meta.url)))
const mathModule = 'virtual:notelume-math-css'

// Build the optional offline stylesheet from the same installed KaTeX
// version as the editor. Only an export containing math loads this chunk.
function portableMath() {
  const path = name => local('../node_modules/katex/' + name)
  const license = readFileSync(path('LICENSE'), 'utf8')
  const css = readFileSync(path('dist/katex.min.css'), 'utf8').replace(
    /src:url\((fonts\/KaTeX_[\w-]+\.woff2)\)[^;}]+/g, (_, font) =>
      'src:url(data:font/woff2;base64,' + readFileSync(path('dist/' + font)).toString('base64') + ') format("woff2")')
  if (!css.includes('data:font/woff2') || css.includes('url(fonts/')) throw new Error('Unexpected KaTeX font layout')
  return 'export default ' + JSON.stringify('/* ' + license + ' */\n' + css)
}
// Always build the original index.html, including the SVG sprite and all
// editor mounts. Keep the Harmony platform boundary out of desktop builds.
const adapters = new Map([
  ['@tauri-apps/plugin-dialog', 'dialog.js'],
  ['@tauri-apps/plugin-clipboard-manager', 'host.js'],
  ['@tauri-apps/api/window', 'host.js'],
  ['@tauri-apps/api/webview', 'host.js'],
  ['@tauri-apps/api/path', 'host.js'],
  ['@tauri-apps/api/event', 'events.js'],
  ['./platform.js', 'platform.js'],
  ['./plugin-loader.js', 'plugin-manager.js'],
  ['./update-manager.js', 'updates.js'],
  ['./window-drag.js', 'host.js'],
  ['./titlebar.js', 'host.js'],
])

export default defineConfig({
  root: local('../'),
  base: './',
  publicDir: false,
  worker: { format: 'iife', rollupOptions: { output: { inlineDynamicImports: true } } },
  build: {
    target: 'es2022',
    outDir: local('../../src-tauri-ohos/dist/'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
  plugins: [{
    name: 'notelume-harmony',
    enforce: 'pre',
    generateBundle() {
      const license = local('node_modules/@jitl/quickjs-singlefile-browser-release-sync/LICENSE')
      this.emitFile({ type: 'asset', fileName: 'assets/QuickJS-LICENSE.txt', source: readFileSync(license, 'utf8') })
    },
    load(id) {
      if (id === '\0' + mathModule) return portableMath()
    },
    resolveId(id, importer = '') {
      if (id === mathModule) return '\0' + id
      if (!/\/(main|about-dialog|tauri-bridge|tauri-drag-open|ai-inline|ai-panel)\.js$/.test(importer) || importer.includes('/harmony/')) return
      if (id === '@tauri-apps/api/core') return local('commands.js')
      if (adapters.has(id)) return local(adapters.get(id))
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        if (!html.includes('src="/main.js"')) throw new Error('NoteLume entry not found')
        return html.replace('src="/main.js"', 'src="/harmony/main.js"')
          .replace('data-theme="light"', 'data-theme="vampire" data-tauri-platform="harmony"')
          .replace('initial-scale=1.0', 'initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content')
          .replace(/<script>[\s\S]*?<\/script>/, '')
      },
    },
  }],
})
