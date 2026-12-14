// scripts/wrap-mac-dmg.mjs —— mac 打包的收尾：补 ad-hoc 签名 + 把「打开说明.txt」装进 dmg 卷宗
//
// 挂在 package.json 的 postbuild 上：`npm run build` 出完 bundle 自动跑这一趟，
// 所以任何人、任何时候打出来的 dmg 都带着那份说明（Tauri 自己的 bundle_dmg.sh 只装 app 与
// Applications 软链，加不了第三个文件，故在它之后按 stage 重卷一次）。非 mac 直接退出 0。
//
// 顺序不能反：先 codesign 再组卷——npm run build 的产物是 linker-signed，直接分发报「已损坏」；
// 说明文件在签名之后放进 stage，不参与签名校验。
//
// updater 归档（.app.tar.gz + .sig）必须在本脚本补完 ad-hoc 签名之后再生成：
// Tauri build 出的 .app.tar.gz 是补签名前的旧 app，.sig 也是按旧 app 算的，
// 正好是这里要治的「已损坏」。所以本脚本先 codesign --deep 重签 .app，
// 再由 CLI 重新打归档并重新签 .sig（sign_file 与 bundler 用的是同一套），
// 最后才组 dmg。

import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, rmSync, existsSync, statSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') process.exit(0)

const root = dirname(dirname(fileURLToPath(import.meta.url)))
// 可选参数：bundle 目录（相对仓库根）。交叉编译时 tauri 把产物放在 target/<triple>/release/bundle，
// 传那个路径进来收尾；本机架构构建（本地 npm run build 与 CI 各格）走默认的 target/release/bundle。
const bundle = process.argv[2]
  ? resolve(root, process.argv[2])
  : join(root, 'src-tauri', 'target', 'release', 'bundle')
const app = join(bundle, 'macos', 'NoteLume.app')
if (!existsSync(app) || !statSync(app).isDirectory()) {
  console.error(`找不到 ${app}，先跑 npm run build`)
  process.exit(1)
}

const version = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version
// 卷宗名里的架构段跟着产物走：本地与 CI 的 arm64 包是 aarch64，Intel runner 上打出来的是 x64，
// 两种都在 CI 的上传 glob 里，名字写死一种会把另一台机器的包覆盖成错的型号
const arches = execFileSync('lipo', ['-archs', join(app, 'Contents', 'MacOS', 'NoteLume')], { encoding: 'utf8' })
  .trim().split(/\s+/)
const arch = arches.length > 1 ? 'universal' : (arches[0] === 'x86_64' ? 'x64' : 'aarch64')
const dmgDir = join(bundle, 'dmg')
const dmg = join(dmgDir, `NoteLume_${version}_${arch}.dmg`)

// ① 先补 ad-hoc 签名（Tauri 出的是 linker-signed，直接分发报「已损坏」）。
execFileSync('codesign', ['--force', '--deep', '-s', '-', app], { stdio: 'inherit' })

// ② 重签 .app 之后再重建 updater 归档：删除旧的 .app.tar.gz / .sig（基于补签名前的旧 app），
//    再让 CLI 重新走一次 bundle 打包，把补签名后的 .app 打成 .app.tar.gz 并用 updater
//    私钥重新签 .sig。缺签名密钥（本地未配 updater 密钥）时跳过这一步，不阻断 dmg 收尾；
//    CI 已在 build 步骤从 secrets 注入私钥。
//    归档名必须带架构：Tauri 生成的 tar.gz 名固定为 NoteLume.app.tar.gz，不带架构，
//    两个 darwin 架构传 Release 会撞名互相覆盖，导致一个架构下到另一个架构的包。
//    重建后按架构改名为 NoteLume_<arch>.app.tar.gz（.sig 同步改名配对）。
const macosDir = join(bundle, 'macos')
for (const stale of readdirSync(macosDir)) {
  if (/\.app\.tar\.gz(\.sig)?$/.test(stale)) rmSync(join(macosDir, stale), { force: true })
}
const cli = join(root, 'src', 'node_modules', '@tauri-apps', 'cli', 'tauri.js')
if (existsSync(cli)) {
  try {
    // 重新 bundle 只出 app（bundles: app），CLI 会按补签名后的 .app 重建 tar.gz 归档，
    // 并在私钥可用时生成对应的 .sig；归档/签名都绑定当前版本号。
    execFileSync('node', [cli, 'bundle', '--bundles', 'app'], { stdio: 'inherit' })

    // 归档/签名按架构改名，避免两个 darwin 架构在 Release 上撞名覆盖。
    const archTag = arch === 'universal' ? 'universal' : arch
    const archived = readdirSync(macosDir)
      .find((f) => /^NoteLume\.app\.tar\.gz$/.test(f))
    if (archived) {
      const srcArchive = join(macosDir, archived)
      const dstArchive = join(macosDir, `NoteLume_${archTag}.app.tar.gz`)
      const srcSig = `${srcArchive}.sig`
      const dstSig = `${dstArchive}.sig`
      cpSync(srcArchive, dstArchive)
      rmSync(srcArchive, { force: true })
      if (existsSync(srcSig)) {
        cpSync(srcSig, dstSig)
        rmSync(srcSig, { force: true })
      }
    }
  } catch (err) {
    console.warn('updater 归档重建跳过（可能未配置 TAURI_SIGNING_PRIVATE_KEY）：', err.message)
  }
} else {
  console.warn('找不到 tauri CLI，跳过 updater 归档重建')
}

const stage = join(root, 'tmp', 'dmg-stage')
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
cpSync(app, join(stage, 'NoteLume.app'), { recursive: true })
execFileSync('ln', ['-s', '/Applications', join(stage, 'Applications')])
cpSync(join(root, 'docs', 'macOS打开说明.txt'), join(stage, '打开说明.txt'))
for (const junk of walk(stage, '.DS_Store')) rmSync(junk, { force: true }) // 卷宗里不留 Finder 垃圾

function walk(dir, name) {
  const hits = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) hits.push(...walk(p, name))
    else if (entry.name === name) hits.push(p)
  }
  return hits
}

mkdirSync(dmgDir, { recursive: true })
// Tauri 那份既没补签名也没带说明，重卷前清掉，卷宗目录里只留这一份（CI 的上传 glob 收 *.dmg）
for (const stale of readdirSync(dmgDir)) if (/^NoteLume_.*\.dmg$/.test(stale)) rmSync(join(dmgDir, stale), { force: true })

execFileSync('hdiutil', ['create', '-volname', 'NoteLume', '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg], { stdio: 'inherit' })
console.log(dmg)
