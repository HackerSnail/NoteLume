# M06 · Linux ARM64、国产发行版与图形会话

> [适配总览](2026-12-27-platform-adaptation-design.md) · P1 · 设计提案 · 2026-12-27

## 目标与支持粒度

让 ARM64 笔记本和国产 Linux 桌面用户可以安装、中文输入、打开现有目录并升级。发行版名称本身不足以判断兼容性。每个结果记录系统完整版本、桌面环境、CPU 与 ABI、glibc、WebKitGTK、显示会话、输入法、包格式和应用版本。只有实际验证过的组合进入下载页。

`.github/workflows/build.yml` 的 Linux 打包在 Ubuntu 22.04 容器内运行，现有 x86_64 AppImage 检查所带二进制和库的 GLIBC 符号。deb/rpm 依赖宿主系统库。`src-tauri/src/lib.rs` 已设置 WebKit 的 DMA-BUF 和合成兼容选项，排查黑屏时要先记下现值。

## 样机和包的先后顺序

| 顺序 | 目标样本 | 产物和退出条件 |
|---|---|---|
| 1 | Ubuntu 22.04 x86_64 对照组与 ARM64 原生桌面，另选一台较新发行版 ARM64 设备 | 先验证 ARM64 deb，再试 AppImage。只有实际产出并验签 AppImage 才登记 `linux-aarch64` |
| 2 | Debian 系、Fedora 或 openSUSE，各选实际可用架构 | 逐项验收 deb 或 rpm，记录软件源能否满足 GTK、WebKitGTK、托盘与音频依赖 |
| 3 | 统信 UOS、银河麒麟桌面、deepin，先选可获得的 x86_64 与 ARM64 版本 | 每个版本独立出结果。仅 AppImage 通过就只列该格式。缺依赖时不要求用户替换系统 glibc |
| 4 | 龙芯 LoongArch64 等其他 ABI | 探索项，先确认机器 ABI、Rust 目标、WebKitGTK、系统库和打包器完整可用。缺任一项就保留诊断和网页备选 |

以上为候选样本，不假定每个发行版都提供所有架构或两类显示会话。国产处理器按实际架构选择包，不以品牌推断兼容性。[Rust 目标列表](https://doc.rust-lang.org/rustc/platform-support.html)仅用来筛选工具链。

## 构建和运行边界

- 选择 ARM64 原生运行器和同架构基础镜像，仿真限构建预检。[Tauri AppImage 指南](https://v2.tauri.app/distribute/appimage/)列出 ARM 打包约束，不能在 x86 宿主只换 Rust target 就视为完成。固定基础镜像摘要和工具版本，为两种架构隔离缓存。
- 分别核对 ELF 机器类型、解释器、GLIBC / GLIBCXX 符号及动态库可解析性。沿用当前 x86_64 的 2.35 基线，ARM64 基线由目标最旧镜像和真实依赖重新测定。AppImage 解包后检查嵌套库，deb/rpm 在干净系统检查依赖解析、桌面条目、MIME 图标和卸载。
- Wayland、X11 与 XWayland 分栏记录。检查首屏、滚动、中文候选定位、跨屏缩放、拖放、文件选择、剪贴板、打印、托盘与唤回。每个样本先跑当前兼容配置，再在独立测试进程比较默认渲染。不得为解决某一显卡问题全局关闭安全机制。
- 托盘不可用时保留可见窗口或明确退出，禁止关闭后无法找回。无音频输入或密钥环时分别走显式禁用和 [M04](2026-12-27-credentials-ai-design.md) 会话方案。文件监听不可靠时提供手动重扫，保存继续核对版本。
- AppImage 缺少挂载条件时给出可验证的系统包或受测的解包运行方式。系统包交由对应渠道更新。受限桌面另评估 [M17](2026-12-27-desktop-channels-design.md) 的 Portal 方案。

## Phase 0 与失败处置

准备同一份含中文路径、图片、Git 仓库和 Canvas 的测试库。每种拟发布组合至少完成一次普通用户安装、离线启动、拼音选词、外部修改冲突、保存重开、关联打开与旧版升级。模拟黑屏、缺少 WebKitGTK、缺 FUSE、家目录只读和托盘缺失，必须能定位问题且原库无变化。

结果分为“完整通过、限定包格式、受限功能、阻断、未测”。记录可复现步骤与脱敏日志。若 ARM64 的 AppImage 未通过，允许先独立评估 deb，不改现有 x86_64 的更新清单。关联 [M02](2026-12-27-desktop-update-design.md)、[M03](2026-12-27-input-accessibility-design.md) 和 [M13](2026-12-27-large-vault-design.md)。
