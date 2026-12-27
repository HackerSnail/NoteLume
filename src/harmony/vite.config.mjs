import { defineConfig, normalizePath } from 'vite'
import { fileURLToPath } from 'node:url'

const local = rel => normalizePath(fileURLToPath(new URL(rel, import.meta.url)))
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
  ['./update-manager.js', 'updates.js'],
  ['./window-drag.js', 'host.js'],
  ['./titlebar.js', 'host.js'],
])

export default defineConfig({
  root: local('../'),
  base: './',
  publicDir: false,
  build: {
    target: 'es2022',
    outDir: local('../../src-tauri-ohos/dist/'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
  plugins: [{
    name: 'notelume-harmony',
    enforce: 'pre',
    resolveId(id, importer = '') {
      if (!/\/(main|about-dialog|tauri-bridge|tauri-drag-open)\.js$/.test(importer) || importer.includes('/harmony/')) return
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
