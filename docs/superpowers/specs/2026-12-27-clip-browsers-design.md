# M09 · Firefox 与 Safari 网页剪藏

> [适配总览](2026-12-27-platform-adaptation-design.md) · P1 · 设计提案 · 2026-12-27

## 从一次剪藏到一次落库

用户在 Firefox 选中一段文字，点击剪藏，桌面应用刚好退出。重开后应能看见目的库和待发送内容，重试一次只生成一份笔记。Safari 另需通过苹果宿主传递数据。先做 Firefox 桌面版，Safari 分 macOS、iOS/iPadOS 两轮验收。

`extension/manifest.json` 是 Manifest V3，使用 `background.service_worker` 和 `<all_urls>`。`extension/background.js` 直接使用 `chrome.*`，现有[安装说明](../../../extension/README.md)覆盖 Chrome 和 Edge。`src-tauri/src/webclip.rs` 监听回环地址，检查 Host 和存在时的 Origin，未配置配对令牌。`moz-extension://` 能通过当前来源判断，只说明接收端识别该前缀。

## 一个内容模型，分开打包

| 目标 | 宿主与权限 | 首轮承诺范围 |
|---|---|---|
| Chrome / Edge | 保留 MV3 worker，用现有提取结果作对照。评估将广泛站点访问缩到用户触发的当前标签与选定目的地址 | 正文、选区、截图、菜单和快捷键回归 |
| Firefox 桌面 | 生成独立清单与后台脚本入口，适配 `browser.*`、Promise、存储及菜单事件，按实际目标版本验证生命周期 | 正文、选区优先。可见区域捕获、裁剪和缩放一致后再开放截图 |
| Safari macOS | 用 Xcode 宿主打包 Web Extension，验证签名、网站权限与原生消息通道 | 优先交给宿主收件箱，通道不可用时允许复制 Markdown 或导出文件 |
| Safari 移动端 | 独立验证扩展启用、内容脚本权限和共享容器 | 优先走 [M10](2026-12-27-share-inbox-design.md) 的收件箱，不尝试连接用户电脑的回环地址 |

保留 Defuddle、Readability、Turndown 与现有模板字段。提取器只返回结构化结果，浏览器适配器负责注入、截图与提示，传输层负责目的地。后台重启后从持久队列恢复，不依赖悬挂的全局变量。受限页面、拒绝权限和跨站子帧不绕过浏览器限制。截图失败时须由用户选择改为文字。

## 配对与交付

1. 桌面端只监听 `127.0.0.1`，继续显示实际端口。拟新增协议版本和一次性配对流程，用户在应用中发起，扩展输入短时码，应用确认客户端和目标库。限制尝试次数、有效期和重用，按安装实例发放可撤销且仅允许剪藏的凭据。再次连接先用配对时保存的服务身份和随机挑战核验对端，再发送凭据或正文。身份变化要求重新配对，禁止遍历局域网。
2. 版本探测只返回产品标识与协议能力，库信息和模板选项需已授权。新版 `POST /clip` 必须校验凭据、目的库、Host 和适用的来源，缺少 Origin 时仍需有效配对凭据。旧版无凭据扩展明确提示升级，启用新版后禁用旧写入口。Safari 原生消息单独核对宿主身份，不扩大 HTTP 允许来源。
3. 凭据按 [M04](2026-12-27-credentials-ai-design.md) 隔离。扩展不把凭据和待发正文放进 `storage.sync` 或页面脚本。无安全持久化时只保留会话凭据。队列默认本机、短期、可查看和清空，隐私浏览不持久保存。云端另选 [K 的 HTTPS /api/clip](2026-11-08-cloud-parity-design.md)，工作区令牌与本机配对完全分开，失败不切其他目的地。
4. 拟为载荷增加 `clipId, destinationId, payloadDigest`。接收端先持久登记操作号和预留相对路径，按 [M01](2026-12-27-vault-save-design.md) 写附件及正文，提交回执后才显示成功。重发相同载荷返回原结果，同号不同内容拒绝。进程重启时核对日志和目标摘要，换库、未开库或撤销配对均暂停。
5. 沿用请求体 8 MiB、Markdown 2 MiB、单图 5 MiB 上限，同时核对编码后总大小。截图以现有最长边 2000 像素、压缩目标 3.5 MiB 为对照。图片本地化默认遵守用户选择，不附带浏览器登录信息，不自动抓取内网、文件或未授权站点。超限允许用户删图重试并生成新操作号。

## Phase 0 与验收

共用一套普通文章、选区、含图页面、提取失败页和受限页样本，核对标题、来源、正文、相对资源链接与现有 `src/tests/clip-*.test.mjs`。再测后台回收、回执丢失、多个 NoteLume 实例、换库、过期配对和未知来源。判据为每个成功 ID 只生成一份笔记，拒绝请求零落库，未发送数据可撤回。Safari 没有签名宿主实测前只记录候选状态。

参考 [WebExtensions 后台声明](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background) 和 [Safari Web Extensions](https://developer.apple.com/documentation/safariservices/safari-web-extensions)。商店审核、签名和可分发版本分别记录。
