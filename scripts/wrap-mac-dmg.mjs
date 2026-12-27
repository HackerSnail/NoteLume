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
// Tauri build 出的 .app.tar.gz 是补签名前的旧 app，.sig 也是按旧 app 算的。
// 所以本脚本先 codesign --deep 重签 .app，再直接 tar 打包并用 `tauri signer sign`
// 重新签名，最后才组 dmg。具体原因与步骤见下方第 ② 步。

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
// 应用名与可执行文件名的大小写可能不同，按包内声明查找主程序。
const executable = execFileSync('/usr/libexec/PlistBuddy',
  ['-c', 'Print :CFBundleExecutable', join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim()
if (!executable || executable === '.' || executable === '..' || executable.includes('/')) {
  throw new Error('应用未声明有效的 CFBundleExecutable')
}
const arches = execFileSync('lipo', ['-archs', join(app, 'Contents', 'MacOS', executable)], { encoding: 'utf8' })
  .trim().split(/\s+/)
// CI 每个更新目标只允许一个架构。单独在本机构建时仍可打 universal 包。
if (process.env.UPDATER_TARGET) {
  const expected = { 'darwin-aarch64': 'arm64', 'darwin-x86_64': 'x86_64' }[process.env.UPDATER_TARGET]
  if (!expected || arches.length !== 1 || arches[0] !== expected) {
    throw new Error(`macOS 应用架构 ${arches.join(' ')} 与更新目标 ${process.env.UPDATER_TARGET} 不匹配`)
  }
}
const arch = arches.length > 1 ? 'universal' : (arches[0] === 'x86_64' ? 'x64' : 'aarch64')
const dmgDir = join(bundle, 'dmg')
const dmg = join(dmgDir, `NoteLume_${version}_${arch}.dmg`)

// ① 先补 ad-hoc 签名（Tauri 出的是 linker-signed，直接分发报「已损坏」）。
execFileSync('codesign', ['--force', '--deep', '-s', '-', app], { stdio: 'inherit' })

// ② 重签 .app 之后再打 updater 归档。
//    不再用 `tauri bundle` 二次打包：它会按 target 里的产物重新组装一遍 .app，把这里刚补的
//    ad-hoc 签名覆盖回 linker-signed；而且签名私钥只注入在 Build 步骤，Wrap 步骤拿不到，
//    二次打包出的 tar.gz 没有 .sig。旧实现还把这一步吞进 try/catch，CI 全绿但 mac 归档/签名
//    实际缺失，latest.json 里 darwin 被静默跳过。
//    现在直接用 tar 把重签后的 .app 压成归档，再用 `tauri signer sign` 显式签名；
//    归档名带架构（NoteLume_<arch>.app.tar.gz），避免两个 darwin 架构传 Release 撞名覆盖。
const macosDir = join(bundle, 'macos')
const archTag = arch === 'universal' ? 'universal' : arch
const cli = join(root, 'src', 'node_modules', '@tauri-apps', 'cli', 'tauri.js')

if (process.env.TAURI_SIGNING_PRIVATE_KEY) {
  if (!existsSync(cli)) {
    console.error(`找不到 tauri CLI：${cli}`)
    process.exit(1)
  }

  // 清掉第一次 build 留下的旧归档/签名（基于补签名前的 .app，且文件名不带架构）。
  for (const stale of readdirSync(macosDir)) {
    if (/\.app\.tar\.gz(\.sig)?$/.test(stale)) rmSync(join(macosDir, stale), { force: true })
  }

  const archiveName = `NoteLume_${archTag}.app.tar.gz`
  const archivePath = join(macosDir, archiveName)

  // 归档内顶层必须是 NoteLume.app：把 cwd 指到 macos 目录再打包，成员名才不带路径前缀。
  // COPYFILE_DISABLE=1 关掉 macOS tar 自动写入的 ._ 扩展属性文件。
  execFileSync('tar', ['-czf', archiveName, 'NoteLume.app'], {
    cwd: macosDir,
    stdio: 'inherit',
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  })

  // 私钥/密码从环境变量继承（CI 在 Wrap 步骤注入 TAURI_SIGNING_PRIVATE_KEY[_PASSWORD]）。
  // --app-version 把版本绑进签名的 trusted comment，与 `tauri build` 自动签名行为一致。
  execFileSync(
    'node',
    [cli, 'signer', 'sign', '--app-version', version, archivePath],
    { stdio: 'inherit' },
  )

  // CI 上缺归档或缺 .sig 直接失败，不能再静默跳过（否则 latest.json 缺平台却显示成功）。
  if (!existsSync(archivePath) || !existsSync(`${archivePath}.sig`)) {
    console.error(`updater 归档或签名缺失：${archiveName}(.sig)`)
    process.exit(1)
  }
  console.log(`updater 归档已签名：${archiveName} + .sig`)
} else {
  // 本地未配 updater 密钥：保留 tauri build 的原始产物，不删不重建，仅提示；不阻断 dmg 收尾。
  console.warn('未设置 TAURI_SIGNING_PRIVATE_KEY，跳过 updater 归档重打包与签名（本地构建可忽略）。')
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
