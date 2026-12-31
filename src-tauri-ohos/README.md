# NoteLume 鸿蒙手机与电脑

主工程使用同一个 HAP 适配手机和电脑。页面复用桌面版的 [入口](../src/index.html)、[编辑器](../src/main.js)、主题和命令。鸿蒙的窗口、文件选择、分享等系统能力通过 ArkTS 接入，Rust 负责文件操作和版本校验。

| 用途 | 工程目录 | 包名 | 最低与目标 API | 架构 |
| --- | --- | --- | --- | --- |
| 手机及电脑主包 | `gen/ohos` | `com.huangzhanyi.notelume` | 26 | `arm64-v8a` 和 `x86_64` |
| 开鸿 PC 兼容测试 | `gen/kaihong` | `app.notelume.kaihong` | 23 | `x86_64` |
| CI 交叉编译检查 | `gen/ci` | `app.notelume.ci` | 20 | `arm64-v8a` |

三个包均声明 `phone` 和 `2in1`。两个测试工程由 CLI 从主工程生成，采用独立包名和应用数据目录。开鸿与 CI 包使用系统分享和市场更新的兼容实现，不能用于验收华为 Share Kit 或应用市场发布流程。

## 在 Windows 上开发

在仓库根目录打开 PowerShell。下面的命令也可以在其他终端中把 `npm.cmd` 换成 `npm`。本机验证过的环境包括 DevEco Studio 26.0.1.450、SDK 26.0.1.130、Node 26 和 Rust 1.99.1。另需 Git 和本机 Rust 编译环境。CLI 会从 DevEco Studio 找到 Node、Hvigor、OHPM、Java、HDC 和 SDK。自定义安装位置可通过 `DEVECO_STUDIO_HOME` 指定，独立 SDK 可通过 `DEVECO_SDK_HOME` 指定。

```powershell
npm.cmd ci --prefix src
npm.cmd ci --prefix src/harmony --ignore-scripts
npm.cmd run harmony -- doctor
npm.cmd run harmony -- setup
npm.cmd run harmony -- build
npm.cmd run harmony -- verify --embedded
```

首次准备会校验固定版本的源码归档、准备 Rust 目标和 `ohrs`，并执行 OHPM 安装。依赖就绪后可用 `npm.cmd run harmony -- build --offline` 复建。该选项禁止下载缺失的源码归档和 Cargo 依赖，OHPM 仍会执行安装检查。`npm.cmd run harmony -- open` 可在 DevEco Studio 中打开主工程。

各工程的 HAP 位于其 `entry/build/default/outputs/default/` 下。`verify` 会解包检查版本、设备类型、权限、文件打开与分享声明、ArkTS 字节码及各架构的原生库。`entry-default-unsigned.hap` 是未签名产物。安装须使用经验证的 `entry-default-signed.hap`。

`build` 和 `verify --frontend` 都会逐一检查每个架构的原生库是否包含当前 `dist/assets` 的资源名。改动界面后，建议紧接着执行 `verify --embedded`。它还会读取对应架构的 Cargo 依赖清单，在 HAP 的原生库中查找清单指向的 Brotli 数据流，解压后与前端资源逐字节比对。Tauri 会重写 HTML，因此只核对 `index.html` 引用的脚本和样式。若只拿到 HAP，可用 `verify` 检查包结构，或用 `verify --signed` 一并验签。

### 主包安装

在 DevEco Studio 中为主包配置本机调试签名并重新构建。在只有一台已连接设备时可以省略 `--device` 参数。运行前请先保存设备上打开的文档，`run` 会停止对应包的进程，再覆盖安装和启动。

```powershell
npm.cmd run harmony -- devices
npm.cmd run harmony -- device-info --device $target
npm.cmd run harmony -- build --offline
npm.cmd run harmony -- verify --signed
npm.cmd run harmony -- run --device $target
```

上面的 `$target` 取自 `devices` 返回的设备标识。网络调试可先执行 `npm.cmd run harmony -- connect $target`，设备标识使用 HDC 的 IP 和端口。

主工程的 `gen/ohos/build-profile.json5` 只在缺失时从模板创建。本机签名资料、证书和密码应留在版本控制之外。发布使用 `build --release`，随后为当前进程设置可信发布证书指纹 `NOTELUME_RELEASE_CERT_SHA256` 并执行 `verify-release`。该命令只接受签名匹配的非调试主包，默认新建 `harmony-release.json`。

### 开鸿与 CI

开鸿设备需开启 HDC 并授权。测试签名用到的 `OHOS_SDK_TEST_PASSWORD` 取自当前 OpenHarmony SDK 的示例密钥库，仅提供给构建进程。此凭据不能用于发布签名。开鸿签名命令会检查设备类型、系统版本、架构与设备标识。

GitHub Actions 的 Harmony 矩阵会拒绝未配置签名材料的运行。主包需要配置以下 Secrets：`OHOS_RELEASE_STORE_B64`、`OHOS_RELEASE_PROFILE_B64`、`OHOS_RELEASE_CERT_B64`、`OHOS_RELEASE_STORE_PASSWORD`、`OHOS_RELEASE_KEY_ALIAS`、`OHOS_RELEASE_KEY_PASSWORD` 和 `NOTELUME_RELEASE_CERT_SHA256`。前三项分别是 `.p12`、`.p7b`、`.cer` 的 Base64 内容，路径由工作流在临时目录中生成。

深开鸿包需要配置 `KAIHONG_DEVICE_UDID` 和 `OHOS_SDK_TEST_PASSWORD`。它使用 SDK 示例密钥库生成绑定该 UDID 的调试签名，profile 有效期不超过 30 天。私钥、证书、密码和 UDID 只放在 GitHub Secrets，不要提交到仓库。

```powershell
npm.cmd run harmony -- build --kaihong --offline
npm.cmd run harmony -- sign --kaihong --device $target
npm.cmd run harmony -- verify --kaihong --signed --embedded
npm.cmd run harmony -- run --kaihong --device $target

npm.cmd run harmony -- build --ci --offline
npm.cmd run harmony -- verify --ci --embedded
```

CI 构建在提供示例密钥库密码时还会生成独立调试签名包，可用 `npm.cmd run harmony -- verify --ci --signed` 验签。API 20 目标只检查编译与封装，不能证明手机运行正常。

### 在开鸿上预览不同窗口

如果开鸿电脑无法调整窗口大小，可在 `gen/kaihong-preview` 中生成预览包。先保留签过名的普通开鸿包，在应用中保存当前文档，再按顺序执行。

```powershell
npm.cmd run harmony -- build --kaihong --preview-sizes --offline
npm.cmd run harmony -- sign --kaihong --preview-sizes --device $target
npm.cmd run harmony -- verify --kaihong --preview-sizes --signed --embedded
npm.cmd run harmony -- run --kaihong --preview-sizes --device $target
```

在右侧切换 320、390、740 × 360 和 960 vp，检查同一 ArkWeb 页面在不同尺寸下的操作。系统键盘、文件选择器和设备能力仍由开鸿电脑提供。预览包与普通开鸿包共用包名和应用数据，测试时只打开专用样本库。完成后保存文档，运行 `npm.cmd run harmony -- run --kaihong --device $target` 覆盖安装原来的普通开鸿包。不要卸载应用。

## 双端操作与数据

- 电脑宽窗口使用文件树、标签页、编辑区和检查器。窄窗口和手机改用抽屉，可从顶部直接新建、保存和切换源码。长按文件、文件夹、标签或图片可打开操作菜单，鼠标仍可右键操作。返回键优先关闭最上层弹窗、图片或抽屉。
- 手机格式栏可撤销、重做和插图。横屏输入时，空间不足会暂时收起标签条，收起键盘后恢复。电脑可用编辑菜单和快捷键。只查看源码再返回会保留原来的撤销记录，切换文件会清空上一份记录。
- 单篇 Markdown 最大 8 MiB。超过 2,097,152 个 UTF-16 代码单元时默认用源码模式打开。开启「超大文件窗口化编辑」后，支持的文档会分段渲染。窗口改宽时尽量保留当前阅读段落。未渲染部分的换行数由已测行高估算，富文本边栏的数字可能随排版调整。全选复制、剪切、替换和保存使用完整正文。
- Ctrl+Home 和 Ctrl+End 可把长文光标移到开头或结尾。Ctrl+F 查找，Ctrl+H 替换。搜索会跨越尚未显示的段落。富文本查找按文本节点匹配，源码查找包括 Markdown 标记。全部替换后可以一次撤销。手机查找时用搜索栏占用格式栏的位置，窄屏横向输入时还会收起标签条。
- 在已打开的标签间切换时，会记住原文档的光标或可见段落。文件版本或笔记库变化后从开头打开。单处和全部替换都会检查保存后的 UTF-8 大小，计入 BOM 和换行符。超过 8 MiB 时保留原文和撤销记录。
- 普通长文在手机转屏、电脑调整宽度和行号栏变宽后保留可见文字的位置。若已滚动到光标以外，调节窗口只移动视口，仍可在原光标处继续输入。触控查找遇到系统未报告高度的浮动键盘时，会在较高的窗口中为结果预留下半屏。拖动浮动键盘后仍可能需要手动调整。
- 源码大纲从当前文本提取，排除代码块和文头属性。切换分栏、标签、画布或空页时，大纲和工具栏跟随活动文档。长大纲分段显示，支持上下方向键、Home、End、Page Up 和 Page Down。
- 文件栏支持按标题、标签和正文搜索。索引就绪后会自动执行此前输入的查询。可用上下键选择，回车打开。手机点检查器中的笔记标签会展示搜索结果，点反链或标签下的笔记会收起抽屉并打开正文。双链支持跳往指定章节，例如 `[[线路/河湾#出发|下一站]]`。
- 电脑或手机外接键盘时，按 Ctrl+Shift+F 进入全库搜索。搜索框留空，按 ↓ 进入文件树。↑ 和 ↓ 逐项浏览，← 和 → 收起、展开或进入相邻层级。Home、End 和 Page Up、Page Down 可在长列表中跳转。回车或空格打开文件，F2 重命名焦点所在项。搜索框有内容时，Esc 先清空搜索。
- 在文件树中按菜单键、Shift+Enter 或 Shift+F10 打开操作菜单，用方向键选择，回车确认，Esc 返回原来的行。开鸿上使用 Shift+F10 时，先松开 F10，再松开 Shift。
- 电脑窗口缩窄时，正在用键盘操作的文件树、搜索框、大纲、检查器或 AI 输入框会留在对应抽屉里。若在文件树中打开菜单或按 F2，改宽窗口后按 Esc 仍会回到原来的文件。展开窗口时若正在搜索或使用文件树，先前收起的电脑侧栏会重新展开。触控打开笔记后再缩窄窗口，仍显示正文。
- 整批索引读取失败时，搜索、标签和反链会清除过期数据。点击提示中的重试按钮即可重新索引，并自动应用原来的查询。
- 保存与切换源码沿用原文件的 BOM 和换行方式。富文本撤销回原文时保留列表标记、尾随空格和文件末尾空行。在源码里明确增删的末尾换行，切回富文本后也会保留。原文件混用多种换行时，改写前仍会提示确认。
- 菜单复制文本仅写入本机剪贴板。剪切会等待复制成功，选区、文档或授权发生变化时不再删除。选择菜单中的粘贴后，需要点系统粘贴按钮才会读取纯文本。可以取消、按返回键或 Esc 关闭。应用不申请常驻剪贴板读取权限。
- 首次使用可在本机草稿中写作。打开外部文件夹需要系统授权。若只获得本次授权，重启后需重新选择。授权丢失时保留编辑内容，重连后再核对磁盘版本。草稿和历史包含未加密的旧正文，卸载或清除应用数据前请导出要保留的内容。
- 删除移到当前库的 `.trash`，通过文件树搜索框旁的回收站恢复。同名时可为笔记、画布、图片或文件夹重新命名。恢复位置仍在原父目录，文件保留原扩展名，已存在的目录不会合并。
- 工具栏选图支持一次最多 8 张、合计 24 MiB。附件按内容去重，未引用附件可先预览再移入回收站。正文里的远程图片需要确认 HTTPS 地址才会下载。系统分享接收文字或链接，预览确认后才保存为剪藏。
- Markdown、Word 导入校对、Canvas、图谱、每日速记、模板、插件、Quarkdown 和单篇导出复用桌面工作流。整库站点与 Markdown 副本通过系统选择器另存为 ZIP。插件在隔离的 QuickJS 环境运行。系统窗口使用单实例，支持在应用内分栏和切换标签。
- 审核插件源码并启用后，注册了输入规则的插件会显示「本次允许自动替换刚输入的文字」。该选项默认关闭，停用或切换笔记库后重置。开启后，规则只能替换刚刚在普通富文本光标处输入的文字。组词、粘贴、代码块、源码模式和窗口化长文不触发规则。规则替换可以一步撤销。插件不能修改编辑器节点定义或直接使用系统网络和文件接口。
- Git 使用内置 libgit2。同步前显示地址、分支、方向和当前提交。支持 HTTPS，一次性用户名和令牌仅用于当前操作。本机匿名测试只允许 127.0.0.1 的非特权 HTTP 端口。暂不支持 SSH。合并时可逐文件选择完整版本，或打开 Markdown 全文手动编辑，手动编辑结果合计最多 8 MiB。提交前再次核验工作区和提交位置，取消保留本地文件。
- AI 服务需主动配置，密钥通过系统安全存储引用。文档和全库上下文可分别授权。本机 Ollama 的探测和模型下载均需手动触发，下载前会再次确认。设备需已有可用的本机服务，应用不安装服务程序。

## 测试与排查

在仓库根目录运行 `node src/harmony/e2e/device-fixtures.mjs`，每次都会在 `tmp/ohos-testdata/` 下创建一个新目录。将其中的 `IndexLab-200`、`IndexLab-500` 或 `MixedQA` 单独复制到测试设备，保留子目录和中文文件名。前两个库可用 `Harbor` 查找《河湾》，最后一个库用于混排、插图和长文保存测试。生成器不会访问设备或改动已有笔记库。

```powershell
npm.cmd run test:harmony
npm.cmd run harmony -- test --offline
npm.cmd run test:harmony:browser
npm.cmd run build:web
```

| 验证方式 | 覆盖范围 |
| --- | --- |
| 前端单元测试 | 笔记索引、剪藏、图片、草稿、AI、授权变化、回收站和导出 |
| 主机 Rust 测试 | 文件边界、保存冲突、回收站、Word、Git 传输与合并。Git 测试使用临时仓库和本机 Git 管道 |
| Chromium 交互测试 | Vite 构建产物、手机触控模拟、键鼠、横竖屏、撤销隔离、末尾换行、模拟系统桥。需安装 Chromium 内核浏览器，可用 `CHROME_PATH` 指定。截图输出到 `tmp/harmony-e2e/` |
| 开鸿 PC 虚拟机 | API 23 上的启动、授权、文件读写、软键盘、系统粘贴按钮、图片选择、回收站、Git 同步和分享请求。测试只使用专用样本库 |
| 商用设备 | 仍需在已签名的 API 26 手机及电脑验收系统分享、持久授权、窗口行为、真实输入法和应用市场更新 |

浏览器测试和所有 HAP 构建都会重建 `src-tauri-ohos/dist`，请串行执行。浏览器预览只在本机回环地址且没有原生桥时启用，测试数据保存在独立浏览器配置中。使用 `npm.cmd run dev:harmony:web` 可以单独查看界面。

本轮环境、测试包指纹、样本和未验证项目见[鸿蒙手机与电脑复核](../docs/测试交付物/2026-12-29-鸿蒙手机与电脑复核.md)。
