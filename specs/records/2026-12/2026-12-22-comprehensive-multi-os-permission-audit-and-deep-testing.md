# 多操作系统权限安全全链路深度审计、根因修复与全面测试方案

## Recall

- **用户原始要求**：`不要挤牙膏，深入全面的测试`（承接前序两轮请求 `检查并修复多os的权限配置的问题` 与 `存储和通知等权限呢`）。
- **目标与验收指标**：
  1. 停止碎片化修补，对多操作系统（Operating System，OS：Windows、macOS、Linux）下的全部权限、安全边界、存储、通知、网络代理、沙盒、桌面宿主、子 WebView（Web 视图）、浏览器控制、电脑操作（Computer Use）与 HTTP/WebSocket（超文本传输协议 / 套接字）服务端边界执行横向全链路审计；
  2. 一次性修复全部已确认的真实根因缺陷，保持单一事实来源（Single Source of Truth），不引入后备路径（fallback）、兼容层或影子状态；
  3. 编写并运行深层、真实、非表面 mock（模拟）的端到端与契约测试：覆盖真实本地 HTTP 服务与代理、真实 SSRF（Server-Side Request Forgery，服务端请求伪造）重定向与 DNS（Domain Name System，域名系统）重绑定拦截、真实 Windows ProcessSupervisor（进程监管器）低完整性只读令牌与受限令牌执行、真实文件系统符号链接/联接点逃逸与路径遍历、通道附件隔离与签名、计算机操作策略、桌面宿主与全量 Rust 测试套件、以及变更界面后的真实可见桌面端 GUI（Graphical User Interface，图形用户界面）截图复核；
  4. 所有静态检查、架构检查、文档检查通过后，仅提交本任务改动（保留共享工作区无关更改），拉取合并远端并自动推送。
- **硬约束**：
  - 遵循仓库根 `AGENTS.md`：先审计并落盘方案再改代码；仅编写正向契约与真实行为测试，禁止新增/修改/运行任何 UI 自动化测试；禁止无目标运行全量 `bun test`；修改 UI 时必须在 Windows 上以 Node.js 启动可见 Playwright（`headless: false`）查看真实截图；不覆盖共享工作区他人改动（当前 `specs/records/2026-12/README.md` 存在并行任务的一行未暂存修改，须完整保留）。
- **已读核心资料与全仓搜索结果**：
  - 沙盒与网络：`packages/opencorvus/src/sandbox/index.ts`、`packages/opencorvus/src/sandbox/network-proxy.ts`、`packages/opencorvus/src/sandbox/bwrap-proxy-bridge.ts`、`packages/opencorvus/src/tool/webfetch.ts`
  - 原生 Windows 进程监管器：`packages/opencorvus/src/shell/process-supervisor/{windows-helper.ts,windows-spawn.ts}`、`packages/opencorvus/native/process-supervisor/src/windows/{token.rs,spawn.rs,job.rs}`
  - 浏览器与电脑操作安全：`packages/opencorvus/src/browser-use/{security.ts,extension-bundle.ts,extension-relay.ts}`、`packages/opencorvus/src/browser/runtime/index.ts`、`packages/opencorvus/src/computer-use/{safety.ts,protocol.ts,service.ts}`
  - 服务端、文件、附件与通道：`packages/opencorvus/src/server/{server.ts,cors.ts,stream-socket.ts}`、`packages/opencorvus/src/server/routes/{file.ts,attachment.ts,export.ts,browser-extension.ts}`、`packages/opencorvus/src/file/paths.ts`、`packages/opencorvus/src/util/{filesystem.ts,file-access.ts,log.ts}`、`packages/opencorvus/src/storage/attachment-store.ts`、`packages/opencorvus/src/channel/attachment.ts`、`packages/channel-runtime/src/stt/providers/local-cli.ts`、`packages/opencorvus/src/mcp/{stdio-transport.ts,oauth-callback.ts}`、`packages/opencorvus/src/pty/{index.ts,host.ts}`
  - Tauri 桌面宿主与前端设置：`packages/overlay/src-tauri/{tauri.conf.json,capabilities/default.json}`、`packages/overlay/src-tauri/src/{os.rs,notification.rs,paths.rs,payload.rs,update.rs}`、`packages/overlay/src-tauri/src/preview/{mod.rs,navigation.rs,scope.rs,guest_runtime.rs,tests.rs}`、`packages/overlay/src/services/{tauri-transport.ts,desktop-notifications.ts}`、`packages/overlay/src/utils/external-url.ts`、`packages/overlay/src/components/settings/{GeneralPanel.tsx,BrowserComputerPanel.tsx}`
  - 全仓调用点检索：`isPrivateOrLoopbackHost`、`isLoopbackHost`、`browserOriginDecision`、`DEFAULT_SENSITIVE_APP_DENYLIST`、`DEFAULT_SENSITIVE_APPS`、`evaluateWindowPolicy`、`overlay_open_url`、`expandHomePrefix`、`parse_browser_preview_navigation_url`、`evaluate_windows_notification_permission`、`connect-src`。

---

## 一、问题深度分析与全仓影响面矩阵

| # | 严重度 | 现象与直接触发点 | 数据/控制流根因 | 旧路径未根治原因 | 影响范围（定义 / 调用点 / 契约 / 风险） |
|---|---|---|---|---|---|
| 1 | **严重（Critical）** | `browser-use` 的 SSRF 拦截可被 IPv4-mapped IPv6（`http://[::ffff:127.0.0.1]/`、`http://[::ffff:169.254.169.254]/`）、展开形式 IPv6（`[0:0:0:0:0:ffff:7f00:1]`、`[0:0:0:0:0:0:0:1]`）、`fe90::/10` 链路本地地址及尾部点号（`localhost.`、`evil.com.`）绕过；`channel/attachment.ts` 把 `http://[::1]:4096` 误判为公网地址 | `browser-use/security.ts`、`sandbox/network-proxy.ts`、`channel/attachment.ts` 各自维护一套私网/回环主机判定逻辑（双源/三源漂移）；IPv6 仅靠前缀字符串匹配而未做规范化展开；`browserOriginDecision` 与 `extensionTabAllowed` 未去除 DNS 尾部点号；`channel/attachment.ts` 的 `Set` 存 `"::1"` 但 `URL.hostname` 返回 `"[::1]"` | 历史演进中各模块独立手写正则和字符串匹配，未收敛到单一 IP/主机分类器 | `sandbox/network-proxy.ts`、`sandbox/index.ts`、`browser-use/security.ts`、`browser-use/extension-bundle.ts`、`channel/attachment.ts`、`webfetch.ts`；高危 SSRF 与策略绕过风险 |
| 2 | **高（High）** | Tauri 桌面宿主执行 `open-url` 时可直接拉起 `file://`、`ms-msdt:`、`search-ms:`、`smb://`、`javascript:` 或含内嵌凭据 URL | `tauri-transport.ts` 仅在浏览器宿主分支调用 `externalUrl(command.url)`，Tauri 分支直接转发原始 URL 给 Rust `os::open_url`；Rust 端仅校验非空后直接交由 OS opener（`ShellExecuteW` / `open` / `xdg-open`）执行 | 早期注释误认为 OS opener 会拒绝危险 scheme（实际 Windows/macOS/Linux OS opener 会执行本地文件或高危自定义协议处理器） | `packages/overlay/src/services/tauri-transport.ts`、`packages/overlay/src-tauri/src/os.rs`；同时修复 `os::sanitize_download_filename` 遗漏 Windows 保留设备名（`CON`/`NUL`/`PRN`/`AUX`/`COM1`-`9`/`LPT1`-`9`） |
| 3 | **高（High）** | Tauri 浏览器预览子 WebView（挂载于主窗口 `main`）允许初始加载或通过重定向跳转至 `http://tauri.localhost`、`http://ipc.localhost`、`tauri://localhost`、`file://` 等特权/非 Web 目标 | `preview/navigation.rs` 仅限制 `http`/`https`，未封锁 Tauri 内部特权主机 `tauri.localhost`/`ipc.localhost`；`preview/mod.rs` 的 `WebviewBuilder` 仅配置 `on_new_window(Deny)`，缺失 `on_navigation` 拦截器 | 只校验了主动调用 `sync`/`navigate_url` 的入口，未在子 WebView 导航生命周期持续守卫 | `packages/overlay/src-tauri/src/preview/{navigation.rs,mod.rs,tests.rs}`；跨平台尤其是 Windows（主应用源为 `http://tauri.localhost`）特权边界风险 |
| 4 | **高（High）** | `~//etc/passwd` 或 `~/\Windows\System32` 传入 `Filesystem.expandHomePrefix` 或 `Sandbox.resolveSandboxConfiguredPath` 时逃逸出用户主目录并解析到系统根目录 | 仅执行 `slice(2)` 去除 `~/` 或 `~\`，保留后续前导 `/` 或 `\`；传入 `path.resolve(home, "/etc/passwd")` 时 `path.resolve` 丢弃 `home` 直接解析为根路径 | 上轮仅修复了 Rust `os::expand_home_path`，未同步审计 TypeScript 侧两处同语义实现 | `packages/opencorvus/src/util/filesystem.ts`、`packages/opencorvus/src/sandbox/index.ts` 及全部 `expandHomePrefix` 调用点（`bash.ts`、`config/paths.ts`、`skill.ts`、`session/instruction.ts` 等） |
| 5 | **高（High）** | Computer Use（电脑操作）的 `app_allowlist` 在窗口 `appName` 为空时失效（fail-open）；自控防护漏匹配 `opencorvus_overlay` / `OpenCorvusDesktop`；默认敏感应用黑名单跨 OS 覆盖不全且前后端双源漂移 | `safety.ts:88` 写成 `if (config.app_allowlist.length > 0 && normalizedApp)`；`SELF_APP_PATTERNS` 用 `\bopencorvus\b`（下划线和紧邻字母不构成词边界）；未剥离 `.exe`/`.app` 后缀做跨 OS 匹配；`protocol.ts` 与 `BrowserComputerPanel.tsx` 各维护不同默认列表 | 前后端未对齐默认名单，且边界条件（空 `appName`、下划线/驼峰进程名、跨平台后缀、macOS/Linux 系统认证弹窗进程名）缺少系统测试 | `packages/opencorvus/src/computer-use/{safety.ts,protocol.ts}`、`packages/overlay/src/components/settings/BrowserComputerPanel.tsx` |
| 6 | **中高（Medium-High）** | 剩余 5 处私有存储路径在 POSIX 上未加固 `0o700`/`0o600`；`channel/attachment.ts` 模块加载时静态固化 `Global.Path.data` 导致运行时隔离失效 | `browser/runtime/index.ts`（`chrome-cdp-profile` 含登录态 Cookie）、`storage/attachment-store.ts`（用户上传附件与截图）、`channel/attachment.ts`（通道附件）、`channel-runtime/src/stt/providers/local-cli.ts`（语音临时音频）、`overlay/src-tauri/src/payload.rs`（内嵌服务目录与租约目录）未设置/加固私有权限；`channel/attachment.ts:11` 在顶层固化 `const dir = path.join(Global.Path.data, ...)` | 上轮仅加固了顶层 runtime 目录、数据库、日志和配置，未完全扫清二级持久化子系统 | 上述 5 个文件；在多用户 macOS/Linux 主机上存在 Cookie/附件/语音泄露风险，且 `Global.provideRoot` 下通道附件会误写入真实宿主目录 |
| 7 | **中（Medium）** | 服务端 CORS（Cross-Origin Resource Sharing，跨源资源共享）与 Tauri CSP（Content Security Policy，内容安全策略）不支持 IPv6 回环 `http://[::1]:<port>` | `server/cors.ts:33` 仅放行 `localhost` 与 `127.0.0.1`；`tauri.conf.json` `connect-src` 仅列 `127.0.0.1` 与 `localhost` | 历史仅按 IPv4 回环编写白名单，未考虑 `--hostname ::1` 场景 | `packages/opencorvus/src/server/cors.ts`、`packages/overlay/src-tauri/tauri.conf.json` |
| 8 | **中（Medium）** | Windows 企业组策略（Group Policy）禁用通知（`NoToastApplicationNotification = 1`）时权限探针仍误报 `"granted"` | `notification.rs` 仅检查 `ToastEnabled` 与单应用 `Enabled`，未读取 `HKCU`/`HKLM` 下的 `Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications\NoToastApplicationNotification` | 上轮首次引入 Windows 注册表探测，尚未覆盖企业组策略键值 | `packages/overlay/src-tauri/src/notification.rs` |
| 9 | **中高（Medium-High，实测新发现）** | `GET /file/content` 与 `GET /file` 遇到空字节（`hello.txt\0.png`）或绝对路径时返回未捕获 HTTP 500 而非规范 400 `FileInvalidPathError` | `file/read.ts`（`File.read`）与 `file/indexing.ts`（`File.list`）未复用 `file/paths.ts` 的 `assertAllowedFilePath`，直接把未校验路径传给 `fs.realpath` 触发 `ERR_INVALID_ARG_VALUE` | `openDownload`/`writeText`/`stat` 已迁移至 `assertAllowedFilePath`，唯独 `read` 与 `list` 遗留手写 `isPathAllowed` | `packages/opencorvus/src/file/read.ts`、`packages/opencorvus/src/file/indexing.ts`；接口契约破坏与异常泄露风险 |

- **已审计并排除缺陷的区域**：
  - `packages/opencorvus/src/server/stream-socket.ts`：单次随机 ticket、同 Origin 绑定、超时回收与 `isAllowedRequestOrigin` 校验完整。
  - `packages/opencorvus/src/server/routes/{file.ts,attachment.ts,export.ts,browser-extension.ts}`：`File` 路由使用 canonical realpath 与项目根隔离；`AttachmentRoutes` 按 SHA-256 发布回执与主动内容（如 SVG）强制 `application/octet-stream` 下载；`BrowserExtensionRoutes` 限制本机中继与非跨站请求；`ExtensionBundle` 已采用 `0o700` 目录与 `0o600` 令牌文件。
  - `packages/opencorvus/native/process-supervisor/src/windows/{token.rs,job.rs,spawn.rs}`：Windows 沙盒正确调用 `CreateRestrictedToken(DISABLE_MAX_PRIVILEGE)`、低完整性 `SECURITY_MANDATORY_LOW_RID`（只读模式）、完整 `JOBOBJECT_BASIC_UI_RESTRICTIONS` 与 `KILL_ON_JOB_CLOSE`；本轮将编写**真实 Windows 进程执行测试**直接验证内核级效果。
  - `packages/opencorvus/src/mcp/{stdio-transport.ts,oauth-callback.ts}` 与 `packages/opencorvus/src/pty/index.ts`：MCP（Model Context Protocol，模型上下文协议）stdio 经 `ProcessSupervisor` 监管启动且 OAuth 回调具备防 CSRF（Cross-Site Request Forgery，跨站请求伪造）state 持久校验与 HTML 转义；PTY（Pseudo-Terminal，伪终端）严格绑定当前项目目录。
  - 调度/队列/唤醒/恢复/终态收敛：本任务范围不涉及调度或终态收敛异常，已明确排除。

---

## 二、统一修复方案

1. **统一单一来源的主机与 IP 分类器**：
   - 在 `packages/opencorvus/src/sandbox/network-proxy.ts` 实现完整的 RFC 规范 IPv6 展开与解析器（支持 `::` 压缩、前导零、内嵌 IPv4 尾部、IPv4-mapped `::ffff:0:0/96`、RFC 2765 SIIT `::ffff:0:0:0/96`、回环 `::1`、未指定 `::`、链路本地 `fe80::/10`、唯一本地 `fc00::/7`、IPv4 私网/回环/CGNAT/链路本地/零网段、`.localhost`、`.local` 及尾部点号剥离），并同时导出 `isLoopbackHost` 与 `isPrivateOrLoopbackHost`（亦通过 `Sandbox` 命名空间导出）。
   - `packages/opencorvus/src/browser-use/security.ts` 直接复用 `sandbox/network-proxy.ts` 的 `isLoopbackHost` 与 `isPrivateOrLoopbackHost`，删除重复脆弱实现；`browserOriginDecision` 规范化剥离主机与规则中的尾部点号（保持自包含以便嵌入扩展 Service Worker）。
   - `packages/opencorvus/src/browser-use/extension-bundle.ts` 的 `extensionTabAllowed` 兼容 `localhost.` 尾部点号。
   - `packages/opencorvus/src/channel/attachment.ts` 改用 `isLoopbackHost(url.hostname)` 判定回环地址。
2. **双端一致的外部链接与下载文件名安全门禁**：
   - `packages/overlay/src/services/tauri-transport.ts` 在 Tauri 分支同样通过 `externalUrl(command.url).href` 校验后再调用 `overlay_open_url`。
   - `packages/overlay/src-tauri/src/os.rs` 新增 `validate_external_open_url`（仅允许 `http`/`https`、禁止 `username`/`password`），在 `open_url` 入口强制执行；同步强化 `sanitize_download_filename` 对 Windows 保留设备名（`CON`/`PRN`/`AUX`/`NUL`/`COM1`–`COM9`/`LPT1`–`LPT9`，含带扩展名形式）的过滤。
3. **Tauri 浏览器预览子 WebView 导航边界**：
   - `packages/overlay/src-tauri/src/preview/navigation.rs` 导出 `is_allowed_browser_preview_navigation_url` 并在 `parse_browser_preview_navigation_url` 中拒绝 Tauri 内部主机（`tauri.localhost`、`ipc.localhost` 及其尾部点号/大小写变体）。
   - `packages/overlay/src-tauri/src/preview/mod.rs` 为子 WebView 绑定 `.on_navigation(|url| is_allowed_browser_preview_navigation_url(url))`，阻断运行时重定向至 `tauri://`、`http://tauri.localhost`、`http://ipc.localhost`、`file://` 及高危自定义协议。
4. **修复 `~//` 与 `~/\` 主目录前缀展开逃逸**：
   - `packages/opencorvus/src/util/filesystem.ts`（`expandHomePrefix`）与 `packages/opencorvus/src/sandbox/index.ts`（`resolveSandboxConfiguredPath`）在匹配 `~/` 或 `~\` 后剥离全部前导 `/` 与 `\`，若剩余为空直接返回主目录，彻底杜绝 `path.resolve(home, "/etc/passwd")` 根目录覆盖。
5. **加固 Computer Use 安全策略并统一前后端默认黑名单**：
   - `packages/opencorvus/src/computer-use/safety.ts`：`app_allowlist` 非空时对空 `appName` 采用 fail-closed 拒绝；`SELF_APP_PATTERNS` 匹配包含 `opencorvus` 的应用/进程名（覆盖 `opencorvus_overlay`、`OpenCorvusDesktop`、`opencorvus-overlay.exe`）；规则匹配同时归一化可选 `.exe` / `.app` 后缀。
   - `packages/opencorvus/src/computer-use/protocol.ts` 与 `packages/overlay/src/components/settings/BrowserComputerPanel.tsx` 统一跨三端默认敏感应用/系统提权弹窗黑名单（包含 `1Password`、`Bitwarden`、`KeePass`、`KeePassXC`、`LastPass`、`Dashlane`、`Keychain Access`、`Credential Manager`、`SecurityAgent`、`CoreServicesUIAgent`、`UserAccountControl`、`consent`、`CredentialUIBroker`、`polkit-gnome-authentication-agent`、`polkit-kde-authentication-agent`、`gcr-prompter`、`seahorse`）。
6. **补齐全部二级存储 POSIX 权限与通道附件隔离**：
   - `packages/opencorvus/src/browser/runtime/index.ts`、`packages/opencorvus/src/storage/attachment-store.ts`、`packages/opencorvus/src/channel/attachment.ts`（同步改为动态 `Global.Path.data` 并按目录切换重置 `opendir` 游标）、`packages/channel-runtime/src/stt/providers/local-cli.ts`、`packages/overlay/src-tauri/src/payload.rs` 全部加固私有目录 `0o700` 与敏感文件 `0o600`（Windows 保持兼容无异常）。
7. **补齐 IPv6 回环 CORS 与 CSP**：
   - `packages/opencorvus/src/server/cors.ts` 放行 `http://[::1]`（含端口）；`packages/overlay/src-tauri/tauri.conf.json` 的 `connect-src` 增加 `http://[::1]:* ws://[::1]:*`。
8. **Windows 通知组策略校验**：
   - `packages/overlay/src-tauri/src/notification.rs` 支持同时读取 `HKCU` 与 `HKLM` 下 `Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications\NoToastApplicationNotification`，任一为 `1` 时准确返回 `"denied"`。
9. **统一文件读取/列表路由路径边界校验**：
   - `packages/opencorvus/src/file/read.ts`（`File.read`）与 `packages/opencorvus/src/file/indexing.ts`（`File.list`）统一复用 `assertAllowedFilePath`，将空字节、绝对路径与越界逃逸一致映射为 HTTP 400 `FileInvalidPathError`。

---

## 三、深度全面测试矩阵（真实运行 + 契约 + 跨端 + 视觉）

1. **新增深度综合测试套件 `packages/opencorvus/test/security/multi-os-comprehensive-deep.test.ts`**：
   - **真实 HTTP 服务端与套接字集成测试**（启动真实 `Server.listen` / `Server.App()` 监听回环端口）：
     - Basic Auth 强校验（缺失/错误凭据返回 401，正确凭据返回 200）；
     - CORS 与 Origin 守卫（放行 `http://localhost:*`、`http://127.0.0.1:*`、`http://[::1]:*`、`tauri://localhost`、`http://tauri.localhost`，拒绝恶意外部 Origin 返回 403，拒绝伪造子域与凭据 Origin）；
     - WebSocket Stream 升级安全（拒绝跨站 Origin、拒绝缺失/篡改/重放 ticket）；
     - `/file/content`、`/file/download`、`/file/item` 真实路由防穿越测试（`../`、绝对路径、工作区内符号链接/联接点指向外部敏感文件、空字节、Windows 保留设备名 `CON`/`NUL`）；
     - `/attachment` 上传、SHA-256 校验、主动内容 SVG 强制 `application/octet-stream` 与 `attachment` 下载、以及项目存储目录与文件的 POSIX 权限检查；
     - `/channel/attachment` 在 `Global.provideRoot` 隔离根目录下的发布、HMAC 签名校验、篡改签名拒绝、过期拒绝、`http://[::1]:4096` 拒绝作为公网 URL、及私有目录/文件模式检查；
     - `/computer/health` 真实本机原生 `@trycua/cua-driver` 健康探针验证。
   - **真实实时 SSRF / 代理 / 重定向 / DNS 重绑定集成测试**（启动真实本地 `127.0.0.1` 靶标 HTTP 服务器 + 真实 `Sandbox.startSandboxNetworkProxy`）：
     - `Sandbox.isPrivateOrLoopbackHost`、`Sandbox.isLoopbackHost`、`assertBrowserUrlAllowed`、`browserOriginDecision`、`extensionTabAllowed` 对全套绕过载体（`[::ffff:127.0.0.1]`、`[::ffff:7f00:1]`、`[::ffff:169.254.169.254]`、`[0:0:0:0:0:ffff:7f00:1]`、`[::ffff:0:127.0.0.1]`、`[0:0:0:0:0:0:0:1]`、`[0:0:0:0:0:0:0:0]`、`[fe90::1]`、`[febf::1]`、`localhost.`、`sub.localhost.`、`printer.local.`、`evil.com.`、`file://`、`javascript:`）全部一致阻断；
     - 真实 `SandboxNetworkProxy` 拦截未放行域名、拦截 DNS 解析到 `127.0.0.1` / `::ffff:127.0.0.1` / `169.254.169.254` 的 DNS 重绑定请求、并放行合法公网 DNS 映射；
     - 真实 `Sandbox.fetchWithRedirectGuard` 拦截从公网域名 302 跳转至本地靶标服务器（`127.0.0.1`、`[::ffff:127.0.0.1]`、`localhost.`）。
   - **真实本机 Windows 内核进程沙盒 & 跨 OS 路径逃逸测试**：
     - 在 Windows 上通过真实 `ProcessSupervisor.spawnHostShell` + `windowsSandboxProfile: "low_integrity_read_only"` 实际启动子进程，实测其写入当前目录/临时目录被 Windows 内核 Mandatory Integrity Control 拒绝（拒绝访问），同时只读命令成功，并验证 `"restricted_token"` 正常执行；
     - `~//etc/passwd`、`~/\Windows\System32`、`~///secret` 在 `Filesystem.expandHomePrefix`、`Sandbox.assertFileWriteAllowed`、`Sandbox.buildSeatbeltProfile`、`Sandbox.buildBubblewrapArgs` 中全部严格锚定在用户主目录内，不可覆盖为系统根目录；
     - 真实文件系统符号链接/联接点逃逸、`.env` / `.git` / `.opencorvus` 保护、跨 OS（macOS Seatbelt / Linux Bubblewrap / Windows Restricted Token）边界全矩阵验证。
   - **Computer Use 深度策略测试**：
     - 空 `appName` 在非空 `app_allowlist` 下严格拒绝（fail-closed）；
     - 自控防护覆盖 `opencorvus`、`opencorvus_overlay`、`OpenCorvusDesktop`、`opencorvus-overlay.exe`、`process.pid`；
     - 跨 OS `.exe`/`.app` 后缀归一化与全平台 OS 提权弹窗（`consent.exe`、`CredentialUIBroker.exe`、`SecurityAgent`、`CoreServicesUIAgent`、`polkit-gnome-authentication-agent-1`、`gcr-prompter`、`seahorse`）全部拒绝。
2. **扩充 Overlay 与 Rust 原生深度测试**：
   - `packages/overlay/test/browser-open-url-transport.test.ts` 与 `packages/overlay/test/notification-host-transports.test.ts`：覆盖 Tauri 与浏览器双宿主的 `open-url` 恶意 scheme/凭据拒绝、通知权限与剪贴板契约。
   - 全量运行 `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml`（全部 Rust 单元测试，含新增 `os::validate_external_open_url`、Windows 保留文件名、`notification.rs` 组策略矩阵、`preview::navigation` Tauri 内部源阻断与 `on_navigation` 守卫）。
   - 全量运行 `cargo test --manifest-path packages/opencorvus/native/process-supervisor/Cargo.toml`（原生 Windows 进程监管器 Rust 测试套件！）。
3. **关联存量安全/权限/沙盒/文件/CORS/浏览器/电脑操作全套回归测试**：
   - 运行 `packages/opencorvus/test/` 下全部相关安全/沙盒/权限/文件/附件/CORS/浏览器/电脑操作测试、`packages/overlay/test/` 相关宿主与设置契约测试、`packages/util/test/runtime-*.test.ts`、`packages/channel-runtime/test/` STT 测试。
4. **静态检查与真实可见桌面端 GUI 复核**：
   - `typecheck`（`opencorvus`、`overlay`、`util`、`transport-protocol`）、`check:i18n`、`check:css-tokens`、`build:vite`、`check:architecture-index`、`check:module-topology`、`check:package-topology`、`docs:check`；
   - 因更新了 `BrowserComputerPanel.tsx` 的默认敏感应用黑名单展示，启动隔离服务并通过 Windows Node.js 可见 Playwright（`headless: false`）打开 `/ui` 设置页（中英文）真实交互并查看截图确认无报错与渲染异常。
