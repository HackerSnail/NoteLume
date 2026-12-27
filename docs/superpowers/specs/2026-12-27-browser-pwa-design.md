# M07 · 浏览器、PWA 与 ChromeOS

> [适配总览](2026-12-27-platform-adaptation-design.md) · P1 · 设计提案 · 2026-12-27

## 用户能把笔记存到哪里

在借用的电脑上打开一篇 Markdown，用户应当先知道编辑结果会回到原文件、导出为副本，还是提交给云端工作区。三个模式分开选择，不因登录、安装 PWA 或权限变化而自动迁移资料。

| 模式 | 入口与适用设备 | 保存反馈 | 断网表现 |
|---|---|---|---|
| 文件副本 | 文件选择、拖入或解包导入。所有目标浏览器先验收这一条 | “草稿在本机”“已请求下载副本”。下载发起不能证明原件已被替换 | 已缓存应用可继续编辑本机副本，提示及时导出 |
| 授权目录 | 安全上下文、用户手势和目录选择能力均通过时提供，优先验证桌面 Chromium 与 ChromeOS | 授权、读回及版本核对完成后才显示“已保存到目录” | 仅处理仍可读写的本地文件，云盘占位或失去权限走另存 |
| 在线工作区 | 登录 [云端 K](2026-11-08-cloud-parity-design.md)，按成员角色访问 | 服务确认版本后显示“已保存到工作区” | K 首版只读缓存，断线时保护已输入的未确认内容，允许导出。主动离线编辑见 [M14](2026-12-27-offline-sync-design.md) |

Firefox、Safari、iPhone/iPad、Android 浏览器与各类内嵌 WebView 一律按实际能力探测。安装入口单独判断，缺少安装能力也应能在普通标签页使用。ChromeOS 上的 Android 应用仍走 [G 的 SAF](2026-11-08-android-mobile-design.md)，不共用网页的目录句柄。

## 构建边界

- 继续使用 JavaScript、ProseMirror 和 CodeMirror。浏览器本地模式可静态部署，云端使用 Rust + Axum + Tokio，构建、测试和运行均无 Java 依赖。沿用 K 的独立代码线，`origin/web` 仅作传输思路参考。`master` 的 `build:web` 产物不能作为已适配浏览器的证据。
- 从 `src/tauri-bridge.js`、`src/main.js`、`src/titlebar.js`、`src/tauri-drag-open.js`、`src/update-manager.js` 追踪直接和动态依赖。构建时映射命令、事件、窗口和文件能力，排除桌面更新、进程控制、无授权的剪贴板调用及原生拖入逻辑。CI 遇到未归类 Tauri 导入应报错。
- 拟用 `capabilities = {folderRead, folderWrite, exportCopy, durableDraft, install, cloudSession}` 驱动菜单、快捷键和实际处理器。读权限与写权限分开探测。无可用实现时明确返回 `unsupported`，不能给写入操作伪造成功回执。

## 文件与缓存生命周期

1. 用户主动选择目录后，探测枚举、读取及写入授权。若支持保存句柄，仅在用户选择“记住此设备”后存入 IndexedDB。重开时先查询权限，再由用户手势重新授权。重新选目录按 [M01](2026-12-27-vault-save-design.md) 复核，禁止按同名目录认领旧草稿。
2. 目录写入复核基线，无法可靠替换时默认导出副本。浏览器多标签之间按库和文件协调，广播仅传失效信息，后台页恢复时重新读取。外部编辑器仍按冲突处理。无文件夹能力时允许选择一组文件或 ZIP，路径预检见 [M12](2026-12-27-vault-migration-design.md)。
3. IndexedDB 存索引和草稿元数据，OPFS 可存大块副本。按来源、用户、工作区和文档隔离。先检查可用空间，可申请持久化，遭拒仍告知缓存可能被清除。存储将满先清可重建索引和缩略图，禁止自动淘汰唯一未导出的修改。隐私窗口及受管设备提供无持久化模式。
4. Service Worker 只预缓存按构建版本固定的应用壳。不缓存登录响应、授权 URL、AI 流、工作区正文或任意外站图片。新版本先完整下载，所有标签确认无未处理编辑、草稿迁移校验通过后再启用。失败保留旧壳与可导出草稿。退出账号清理该账号数据，若启用了离线队列先按 [M14](2026-12-27-offline-sync-design.md) 处理。
5. 正文、HTML 预览、SVG 与分享数据按不可信输入处理。限制脚本、嵌入和远程资源，隔离导出预览，禁止未受信插件访问当前源。离线打开本地副本不主动联网。敏感请求遵守 [M04](2026-12-27-credentials-ai-design.md)。

## Phase 0 和退出条件

在桌面 Chrome/Edge、Firefox、macOS Safari、iOS Safari、Android Chrome 及一台受管 Chromebook 上记录版本、实际能力、普通标签页和独立窗口结果。每一行均需完成中文输入、保存或导出、关闭再打开、撤销权限和低配额测试。目录能力另测同一文件双标签竞争，PWA 另测旧标签有未保存文档时发布新前端，以及断网重启。

若某浏览器仅通过副本测试，下载页只标注副本模式。若缓存更新造成旧草稿不可读，停止启用新版并提供恢复导出。参考 [目录选择器](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker)、[浏览器存储与清退](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria) 和 [Service Worker 生命周期](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)。
