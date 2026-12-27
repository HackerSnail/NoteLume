# M10 · 移动端系统分享与文件打开

> [适配总览](2026-12-27-platform-adaptation-design.md) · P1 · 设计提案 · 2026-12-27

## 用户路径和边界

用户从浏览器分享链接、从相册分享两张图、从文件管理器点开 `.md`。应用可能尚未运行，已有库也可能已撤权。接收阶段只保证接住内容，写入笔记库由主应用在预览确认后完成。系统回执区分“已收进待处理”和“已保存到目标库”。

这是 [Android G](2026-11-08-android-mobile-design.md) 与 [苹果移动端 L](2026-11-08-ios-mobile-design.md) 后续分享接收能力，以及 [鸿蒙手机 H](2026-11-08-harmonyos-tauri-design.md) 的独立扩展。首批接收纯文本、HTTP(S) 链接、Markdown、JPEG、PNG。多附件按组预览。暂缓任意目录、插件、压缩包、自动抓取网页和直接改外部原件。

## 平台入口

| 平台 | 接收与暂存 | 需要单独证明的事情 |
|---|---|---|
| Android | Kotlin 入口处理 `ACTION_SEND`、`ACTION_SEND_MULTIPLE` 与打开文件的 `ACTION_VIEW`。通过 ContentResolver 读取有授权的 `content://` 流 | 冷启动和已有 Activity 分别接收。URI 不转成本地路径，不假定分享方提供持久授权。参考 [Android 接收分享数据](https://developer.android.google.cn/develop/ui/compose/sharing/receive?hl=zh-cn) |
| iPhone / iPad | Swift Share Extension 用项目提供者复制数据到 [App Group](https://developer.apple.com/documentation/xcode/configuring-app-groups) 容器。系统文件打开走主应用文档入口 | 扩展和主应用分别签名验证。扩展不启动整个编辑器，不依赖唤醒主应用。[Share Extension](https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/Share.html) 负责接收，对外分享另走系统分享面板 |
| 鸿蒙 | 在签名样机上验证 Want、分享接收契约、临时 URI 与生命周期，再由 ArkTS 桥复制 | 记录可用系统能力和实际授权时长。单个文件的访问权不能升级为整库授权，不改变 H 的 API 26.0.0 手机基线 |
| 网页 / PWA | 仅在宿主支持且已验证时注册分享目标，其他环境用选择文件或粘贴 | 深链只定位界面，不接受绝对路径、目标库命令、凭据或任意写入参数。见 [M07](2026-12-27-browser-pwa-design.md) |

## 收件箱事务

1. 原生入口产生 `receiptId`，保存 `sourceKind, receivedAt, items[{kind, displayName, bytes, digest, localRef}], state`。外部文件名只作显示。优先使用系统交付标识关联重入，缺失时对短时重复内容提示用户确认，不能凭内容相同永久去重。
2. 复制到应用私有暂存区，流式检查实际类型、解码尺寸、字节和剩余空间。建议首轮每组最多 10 项、总计 32 MiB，设备更低限制优先。先写临时数据，清单最后提交。扩展被终止或某项超限时标明失败项，部分成功的组不自动入库。
3. 收件箱状态为 `receiving → ready → importing → imported`，另有 `needsSource`、`retryable`、`discarded`。临时授权到期而未复制完成时提示重新分享。复制完成后即释放临时访问权，禁止长期保存原外部 URI 当作可读文件。
4. 主应用展示来源、文件清单、目的库、目录和标题。未开库可先收取，待解锁或选库后再确认。默认新建笔记或导入副本，追加到当前笔记必须展示明确目标。链接只存文本，不把分享的数据当成脚本或指令。
5. 确认时绑定 `vaultId + grantEpoch + destination + receiptId`。导入按 [M01](2026-12-27-vault-save-design.md) 排他创建附件，最后提交引用正文。追加需校验当前版本。切库、撤权、冲突或中断时保留待处理项。重启检查已创建路径和摘要，再决定继续或提示用户，不能重复追加段落。
6. 成功后提供“打开笔记”，清理暂存副本。失败只清理由该操作创建且未被引用的附件。未处理项可手动删除或导出，长期滞留提示清理。私有收件箱排除在库索引、遥测与同步之外，锁屏通知隐藏正文。

## Phase 0

每端用本地文件管理器、浏览器和照片应用，分别测试冷启动、前台、锁屏、接收中杀进程、来源撤权、两次回调、同名附件、目标已存在、空间不足及确认前后切库。检查系统已报告接收的内容能在重启后找回，失败不修改旧文件，同一回执只落一次，第二次有意分享相同内容仍可导入。

签名、共享容器或临时权限未通过的平台保留主应用手动导入，不注册失效的系统入口。[M09](2026-12-27-clip-browsers-design.md) 可以复用该收件箱，导出和发送见 [M18](2026-12-27-portable-export-design.md)。
