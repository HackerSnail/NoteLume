import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Use the ArkTS sources from the same fork as the Rust lifecycle crate.
// The upstream demo C++ module and its sample permissions aren't part of the app.
export function stageAbility() {
  const root = fileURLToPath(new URL('../.deps/ability', import.meta.url))
  const dest = fileURLToPath(new URL('../gen/ohos/ability', import.meta.url))
  const write = (file, data) => writeFileSync(join(dest, file), JSON.stringify(data, null, 2) + '\n')
  mkdirSync(join(dest, 'src/main'), { recursive: true })
  for (const name of ['ets', 'resources']) {
    cpSync(join(root, 'native_ability/src/main', name), join(dest, 'src/main', name), { recursive: true })
  }
  for (const file of ['index.ets', 'hvigorfile.ts']) {
    copyFileSync(join(root, 'native_ability', file), join(dest, file))
  }
  // API 26 ArkTS rejects TypeScript parameter properties and untyped dialog buttons.
  // Apply only to the staged copy. Keep the original checkout untouched.
  const web = join(dest, 'src/main/ets/webview')
  for (const file of ['WebHost.ets', 'DefaultWebview.ets']) {
    const path = join(web, file)
    let text = readFileSync(path, 'utf8')
    if (file === 'WebHost.ets') {
      text = 'import { promptAction } from "@kit.ArkUI";\n' + text
        .replace(/constructor\(\s+public message:[\s\S]+?\) \{\}/, `message: string;
  value: string;
  finish: (value?: string) => void;
  constructor(message: string, value: string, finish: (value?: string) => void) {
    this.message = message;
    this.value = value;
    this.finish = finish;
  }`)
        .replace('data: PromptData;', 'data: PromptData = new PromptData("", "", () => {});')
        .replace(/constructor\(\s+private ui:[\s\S]+?\) \{/, `private ui: UIContext;
  private controller: webview.WebviewController;
  constructor(ui: UIContext, controller: webview.WebviewController) {
    this.ui = ui;
    this.controller = controller;`)
        .replace('const buttons = confirm', 'const buttons: promptAction.Button[] = confirm')
        .replace('  static handleBackPress()', `  static keyboardLimit(px: number): void {
    const host = WebHost.active;
    if (!host || !Number.isFinite(px)) return;
    host.controller.runJavaScript('window.noteLumeKeyboardLimit?.(' + Math.max(0, Math.round(px)) + ')').catch(() => {});
  }

  static notifyDocuments(): void {
    WebHost.active?.controller.runJavaScript('window.noteLumeOpenDocument?.()').catch(() => {});
  }

  static requestFileActions(): void {
    WebHost.active?.controller.runJavaScript('window.noteLumeFileActions?.()').catch(() => {});
  }

  static async reviewClose(ticket: string): Promise<boolean> {
    const host = WebHost.active;
    if (!host) return false;
    const result = await host.controller.runJavaScript(
      'Boolean(window.noteLumeRequestClose?.(' + JSON.stringify(ticket) + '))'
    );
    return host !== WebHost.active || result === 'true';
  }

  static async documentPdf(landscape: boolean): Promise<Uint8Array> {
    const host = WebHost.active;
    if (!host) throw new Error("No active document");
    const ready = await host.controller.runJavaScript(
      'Boolean(document.body.hasAttribute("data-paged-print") && document.querySelector("#print-root .pagedjs_page, #print-root .oh-print-board"))'
    );
    if (ready !== "true" || host !== WebHost.active) throw new Error("No printable pages");
    const config: webview.PdfConfiguration = {
      width: (landscape ? 297 : 210) / 25.4, height: (landscape ? 210 : 297) / 25.4,
      marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0, scale: 1, shouldPrintBackground: true
    };
    const pdf = await host.controller.createPdf(config);
    if (host !== WebHost.active) throw new Error("Document closed");
    return pdf.pdfArrayBuffer();
  }

  static async confirmPdf(): Promise<boolean> {
    const host = WebHost.active;
    if (!host) return false;
    const ready = await host.controller.runJavaScript('Boolean(window.noteLumePdfReady?.())');
    return ready === "true" && host === WebHost.active;
  }

  static handleBackPress()`)
      if (!text.includes('static async confirmPdf(')) throw new Error('WebHost PDF hook not found')
    } else {
      text = text.replace('constructor(private data: WebviewNodeData) {}',
        'private data: WebviewNodeData;\n  constructor(data: WebviewNodeData) { this.data = data; }')
    }
    writeFileSync(path, text)
  }
  copyFileSync(join(root, 'LICENSE'), join(dest, 'LICENSE'))
  write('oh-package.json5', {
    name: '@ohos-rs/ability', version: '0.4.0-beta.7', main: 'index.ets', license: 'MIT', dependencies: {}
  })
  write('build-profile.json5', { apiType: 'stageMode', targets: [{ name: 'default' }] })
  write('src/main/module.json5', { module: { name: 'ability', type: 'har', deviceTypes: ['phone', '2in1'] } })
}
