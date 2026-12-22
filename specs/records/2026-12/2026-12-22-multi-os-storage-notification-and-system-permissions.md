# 多操作系统存储、通知与系统隐私权限审计及根因修复方案

## Recall

- **用户原始要求**（接续前序 `检查并修复多os的权限配置的问题` / 提交 `16845636a`）：
  `存储和通知等权限呢`
- **任务目标与范围**：
  全面审计并修复 OpenCorvus 在 Windows（`win32`）、macOS（`darwin`）与 Linux（`linux`）三大操作系统（Operating System，OS）上的宿主级权限配置与边界问题，覆盖：
  1. **桌面通知权限与原生投递**（Tauri 桌面宿主与浏览器宿主）；
  2. **本地存储与文件系统权限**（POSIX，Portable Operating System Interface，可移植操作系统接口 目录/敏感文件权限位、全局配置、SQLite 数据库与预写日志、日志文件、Overlay 运行时目录与设置、跨 OS 路径展开）；
  3. **其他系统与隐私权限**（macOS TCC，Transparency, Consent, and Control，透明、同意与控制 `Info.plist` 用途声明、Computer Use 跨 OS 权限健康状态投影、Linux/Windows Deep Link 协议注册失败容错）。
- **硬约束**：
  - 严格遵守 `AGENTS.md`：单源事实、零 fallback/兼容垫片、零 UI 自动化测试、非 UI 改动配聚焦正向契约测试、UI 改动同时接入中英文多语言并做可见桌面 GUI（Graphical User Interface，图形用户界面）真实页面截图人工视觉复核、保留共享工作区无关改动、禁止 `--no-verify` / `git reset` / `rebase` / `force push`。
  - 遵循 `specs/current/architecture/02-data.md`、`04-extensions.md`、`05-config.md`、`07-panel.md` 声明契约，不破坏现有公开接口或 Rust 依赖锁（`packages/overlay/script/check-rust-dependencies.ts`）。
- **已读核心资料与全仓搜索证据**：
  - 通知链路：`packages/overlay/src/services/{tauri-transport.ts,desktop-notifications.ts,host-transport.ts}`、`packages/overlay/test/notification-host-transports.test.ts`、`packages/overlay/src-tauri/src/{notification.rs,commands.rs,lifecycle.rs,main.rs}`、`packages/overlay/src-tauri/capabilities/default.json`、`@tauri-apps/plugin-notification/dist-js/index.js`、`tauri-plugin-notification-2.3.3/src/{lib.rs,desktop.rs,commands.rs,init-iife.js}`、`winrt-toast-reborn-0.3.8/src/{register.rs,manager.rs}`、`specs/current/architecture/07-panel.md#L7143-L7152`。
  - 存储与文件权限：`packages/util/src/{runtime-paths.ts,runtime-directories.ts}`、`packages/opencorvus/src/global/index.ts`、`packages/opencorvus/src/config/{file.ts,global-write.ts,project-write.ts}`、`packages/opencorvus/src/storage/{db.ts,db-pragmas.ts,schema-migration.ts,attachment-store.ts}`、`packages/opencorvus/src/util/{filesystem.ts,process-lock.ts,log.ts}`、`packages/overlay/src-tauri/src/{paths.rs,settings.rs,os.rs,occurrence.rs,supervisor/spawn.rs,main.rs}`、`packages/overlay/src/services/{browser-record-storage.ts,overlay-settings-storage.ts}`、`specs/current/architecture/{02-data.md,05-config.md}`。
  - 系统隐私 / Computer Use / 打包：`packages/overlay/src-tauri/{tauri.conf.json,tauri.macos.conf.json,Cargo.toml,build.rs}`、`packages/overlay/script/{dmg-bundler.ts,installer-bundler.ts,check-rust-dependencies.ts}`、`tauri-plugin-deep-link-2.4.9/src/lib.rs`、`packages/opencorvus/src/computer-use/{backend.ts,service.ts}`、`packages/opencorvus/src/server/routes/computer.ts`、`packages/overlay/src/services/computer.ts`、`packages/overlay/src/components/settings/BrowserComputerPanel.tsx`、`specs/current/architecture/04-extensions.md#L1777-L1786`。
  - 实测证据：Windows 11 本机注册表已存在 `HKCU\Software\Microsoft\Windows\CurrentVersion\PushNotifications\ToastEnabled=1` 及 `HKCU\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\ai.opencorvus.overlay`；实测 `@trycua/cua-driver` `health_report` 返回 `{ overall, driver_version, platform, checks: [{ name, status, message, data? }] }`，包含 `tcc_accessibility`、`tcc_screen_recording`、`ax_capability`、`screen_capture_capability` 等明确检查项。

---

## 一、深度问题分析与影响面

### 1. 桌面通知权限在 Windows 必然被误判为 `denied` 且阻断全部原生通知（P0）

- **可观察现象**：
  1. 在 Windows Tauri 桌面端，`tauri-plugin-notification@2.3.3` 在 WebView（Web View，嵌入式网页视图）注入的 `src/init-iife.js` 将 `__TEMPLATE_windows__` 替换为 `true`：
     `("default" !== window.Notification.permission || true) ? Promise.resolve("granted" === window.Notification.permission) : invoke("plugin:notification|is_permission_granted")`
     页面启动时 `permissionValue` 初始为 `"default"`，条件恒为 `true`，直接返回 `false`，随后执行 `setNotificationPermission("denied")`，把 `window.Notification.permission` 永久写死为 `"denied"`。
  2. `packages/overlay/src/services/tauri-transport.ts` 在 Tauri 宿主中调用 `@tauri-apps/plugin-notification` 的 `isPermissionGranted()` / `requestPermission()`（其底层先读 `window.Notification.permission`），导致：
     - `notification.permission` 在 Windows 桌面端始终返回 `"denied"`；
     - `ensureDesktopNotificationPermission()` 见到 `"denied"` 后短路，永不请求权限，设置面板显示“系统通知权限状态为 已拒绝”；
     - `notification.send` 因 `!(await tauriIsNotificationPermissionGranted())` 始终返回 `false`，完全阻断所有对原生 `overlay_notification_send` 的调用。
  3. 当 WebView 未提供 `window.Notification` 时，`@tauri-apps/plugin-notification` 直接读取 `window.Notification.permission` 抛出 `TypeError`。
  4. 浏览器宿主 `webRequestNotificationPermission()` 在 `!webNotificationApiAvailable()` 时返回 `"denied"`，与 `webNotificationPermission()` 返回的 `"unsupported"` 不一致。
  5. `packages/overlay/src-tauri/src/lifecycle.rs` 在后端启动失败通知时直接调用 `app.notification().builder()...show()`，绕过了 `notification.rs` 在 Windows 上注册 AUMID（Application User Model ID，应用用户模型标识）并通过 `winrt-toast-reborn` 提交的唯一路径。
- **直接触发点与数据流根因**：
  - Tauri 桌面端本已使用 Rust 侧原生通知命令，却在权限查询/申请阶段继续依赖前端 `window.Notification` / `@tauri-apps/plugin-notification` JS 垫片，形成双源耦合并直接命中上游 `2.3.3` 的 Windows 初始化缺陷。
  - `lifecycle.rs` 保留了第二条系统通知发送路径。
- **旧路径未根治原因**：
  - 先前修复了 Windows 投递端（`overlay_notification_send` 改用 `winrt-toast-reborn`），但未把权限查询/申请与启动失败通知收敛到同一 Rust 原生模块，且单测通过 mock `HostNotification` 遮蔽了真实的 `init-iife.js` 污染行为。

### 2. POSIX（macOS / Linux）存储目录、全局配置、数据库与日志权限过宽（P1）

- **可观察现象**：
  - `packages/util/src/runtime-directories.ts` 初始化用户级运行时目录（`root`/`bin`/`cache`/`config`/`data`/`log`/`state`/`tmp`/`overlay`/`overlay/embedded`/`overlay/webview`）及托管临时目录根时未设置 `mode: 0o700`。
  - `packages/opencorvus/src/config/global-write.ts` 与 `file.ts` 写入全局 `opencorvus.jsonc`（可含代理密码、MCP 鉴权头、Channel 令牌）未设置 `0o600`。
  - `packages/opencorvus/src/storage/db.ts` 与 `schema-migration.ts` 创建数据目录/备份目录未设 `0o700`，创建 `opencorvus.db` 及 `-wal`/`-shm`（含完整对话记录、工具输出与权限账本）未收紧为 `0o600`。
  - `packages/opencorvus/src/util/log.ts` 创建日志目录与日志文件（含轮转段）未设 `0o700` / `0o600`。
  - `packages/overlay/src-tauri/src/{main.rs,settings.rs,lifecycle.rs,occurrence.rs,supervisor/spawn.rs}` 创建 `webview` 数据目录、`overlay.jsonc`（含明文服务密码）父目录、日志目录及日志文件/进程记录文件均未显式设置 POSIX `0o700` / `0o600`。
- **数据流根因**：
  - 虽然 `auth.json`、`mcp/auth.ts`、`oauth-flow-store.ts`、`extension-bundle.ts`、`native-control-peer.ts` 等凭据子模块已显式采用 `0o700`/`0o600`，但基础运行时目录层、全局配置、SQLite 主库与日志层遗漏了权限位约束，导致在默认 `umask 0o022` 的多用户 macOS/Linux 主机上目录为 `0o755`、文件为 `0o644`，其他本地用户可读。
- **影响面区分**：
  - 项目内 `.opencorvus/opencorvus.jsonc`（`project-write.ts`）位于用户工作树内并可能随 Git 协作共享，不强制改为 `0o600`；仅全局用户私有运行时目录与敏感文件收紧为 `0o700` / `0o600`。
  - 外部系统临时目录（如 `/tmp`）绝不执行 `chmod`，仅对 OpenCorvus 自身拥有的运行时目录与新建托管目录应用 `0o700`。

### 3. macOS 缺少 `Info.plist` 隐私用途声明（P1）

- **可观察现象**：
  - `packages/overlay/src-tauri/` 缺少 `Info.plist`。
  - 应用真实访问用户 `~/Downloads`（WebView 下载直写）、`~/Desktop`/`~/Documents` 工作区、本地/局域网后端（macOS Sequoia 15+ 本地网络隐私管控）以及 `@trycua/cua-driver` 桌面自动化（AppleEvents / Accessibility / Screen Recording）。
- **影响面**：
  - 缺少 Apple 官方隐私用途说明键时，macOS TCC 弹窗缺乏清晰用途说明，或在本地网络/AppleEvents/受保护目录场景下直接拒绝。
  - Tauri v2 构建会自动将 `src-tauri/Info.plist` 合并进最终 `.app/Contents/Info.plist`，不会覆盖自动生成的 `CFBundleIdentifier`、`CFBundleShortVersionString` 与 `CFBundleURLTypes`。

### 4. Linux / Windows Deep Link 注册失败导致桌面端启动崩溃（P1）

- **可观察现象与根因**：
  - `packages/overlay/src-tauri/src/main.rs:158-161` 在启动 `.setup(...)` 中对 `app.deep_link().register_all()` 使用 `?` 传播错误。
  - `tauri-plugin-deep-link@2.4.9` 在 Linux 上硬依赖写入 `~/.local/share/applications` 并执行外部命令 `update-desktop-database` 与 `xdg-mime`，在 Windows 上硬依赖写入 `HKCU\Software\Classes\<scheme>`。在无 `xdg-utils`/`desktop-file-utils`、只读目录、NixOS/容器或受限组策略环境中，会直接中止整个应用启动。

### 5. `expand_home_path` 跨 OS 分隔符与前导分隔符逃逸缺陷（P1）

- **可观察现象与根因**：
  - `packages/overlay/src-tauri/src/os.rs:31-47` 对 `~/` 与 `~\` 剥离后直接 `dir.join(rest)`。
  - 在 POSIX 上 `~\Desktop\report.pdf` 会保留字面反斜杠；更严重的是 `~//etc/passwd` 或 `~/\etc/passwd` 会因 `rest` 以路径分隔符开头导致 Rust `Path::join` 丢弃 `home` 前缀直接解析为根目录路径。

### 6. Computer Use 跨 OS 权限诊断未正确投影到设置界面（P1）

- **可观察现象与根因**：
  - 后端 `GET /computer/health` 返回真实结构 `{ overall, driver_version, platform, checks: [{ name, status, message, data? }] }`，包含 macOS 的 `tcc_accessibility`、`tcc_screen_recording`、Linux 的 `screen_capture_capability`、Windows 的 `ax_capability` / `screen_capture_capability`。
  - 前端 `packages/overlay/src/services/computer.ts` 定义了与接口不符的虚构字段（`accessibility_granted` / `screen_recording_granted`），且 `BrowserComputerPanel.tsx:454-490` 完全不检查 `overall` 和 `checks`：只要 HTTP 200 返回，即使 macOS 缺少辅助功能/录屏权限或 Linux 缺少 Wayland 截屏门户，界面仍然显示绿色“已就绪 / Ready”并隐藏真实诊断原因。

### 7. 已核查且按设计保留的边界（不适用改动项）

- **浏览器宿主存储**：`browser-record-storage.ts` / `overlay-settings-storage.ts` 使用同源 IndexedDB，符合 `05-config.md` 声明；无需额外兼容层。
- **文件保存与目录选择弹窗**：`os.rs` 的 `save_file` / `pick_dir` 走原生系统文件选择器，由 OS 授予用户所选路径权限。
- **凭据存储既有加固**：`auth.json`、`mcp/auth.ts`、`oauth-flow-store.ts`、`models.ts`、`native-control-peer.ts`、`extension-bundle.ts` 已采用 `0o600`（及相关 `0o700` 目录）。
- **Computer Use 后端 `requireScreenCapture`**：按 `specs/current/architecture/04-extensions.md#L1777` 保持仅对 Linux 截屏调用做 `screen_capture_capability` 预检，不新增 host 端流程门阻断 macOS 首次 TCC 授权触发。

---

## 二、实施方案

1. **通知单一事实源（Rust + TS）**：
   - `packages/overlay/src-tauri/src/notification.rs`：新增 `notification_permission` 与 `notification_request_permission`（Windows 读取真实注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\PushNotifications\ToastEnabled` 与 `HKCU\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\<AUMID>\Enabled`，显式为 `0` 时返回 `"denied"`，否则返回 `"granted"`；非 Windows 走 `app.notification().permission_state()` / `request_permission()` 并规范映射为 `"granted" | "denied" | "default"`）；公开 `send_overlay_system_notification` 供 `lifecycle.rs` 复用。
   - `packages/overlay/src-tauri/src/commands.rs` & `main.rs`：注册 `overlay_notification_permission`、`overlay_notification_request_permission`。
   - `packages/overlay/src-tauri/src/lifecycle.rs`：改用 `crate::notification::send_overlay_system_notification`，消除双路通知。
   - `packages/overlay/src/services/tauri-transport.ts`：Tauri 宿主移除 `@tauri-apps/plugin-notification` JS 垫片调用，统一经 `invokeTauri` 调用上述 3 个原生命令；浏览器宿主 `webRequestNotificationPermission` 在缺失 `Notification` API 时返回 `"unsupported"`。
2. **存储与敏感文件 POSIX 权限加固**：
   - `packages/util/src/runtime-directories.ts`：`OWNED_RUNTIME_DIRECTORIES` 初始化传 `mode: 0o700` 且在 POSIX 上 `chmod(0o700)`；托管临时目录创建传 `mode: 0o700`。
   - `packages/opencorvus/src/config/{file.ts,global-write.ts}`：为 `writeConfigFile` / `withConfigFileLock` 增加可选 `mode`，全局配置写入及全局配置迁移传入 `0o600`。
   - `packages/opencorvus/src/storage/{db.ts,schema-migration.ts}`：数据目录与备份目录设 `0o700`，SQLite 主库及 `-wal`/`-shm` 在 POSIX 上收紧为 `0o600`。
   - `packages/opencorvus/src/util/log.ts`：日志目录设 `0o700`，创建与轮转后的日志文件在 POSIX 上收紧为 `0o600`。
   - `packages/overlay/src-tauri/src/{paths.rs,main.rs,settings.rs,lifecycle.rs,occurrence.rs,supervisor/spawn.rs}`：在 `paths.rs` 提供统一 `ensure_private_dir`（POSIX `0o700`）与 `harden_private_file`（POSIX `0o600`），覆盖 `webview_dir`、`overlay.jsonc`、启动日志、sidecar 目录/日志与 `process-occurrences`。
3. **macOS `Info.plist`、路径展开与 Deep Link 容错**：
   - 新增 `packages/overlay/src-tauri/Info.plist`，仅包含 Apple 官方隐私用途描述键（`NSDesktopFolderUsageDescription`、`NSDocumentsFolderUsageDescription`、`NSDownloadsFolderUsageDescription`、`NSLocalNetworkUsageDescription`、`NSAppleEventsUsageDescription`、`NSAccessibilityUsageDescription`、`NSScreenCaptureUsageDescription`）。
   - 修复 `packages/overlay/src-tauri/src/os.rs` 中 `expand_home_path` 跨分隔符规范化并防止 `~//` 逃逸出主目录。
   - 修改 `packages/overlay/src-tauri/src/main.rs` 中 `deep_link().register_all()` 为非致命诊断日志输出。
4. **Computer Use 跨 OS 权限诊断对齐与界面呈现**：
   - `packages/overlay/src/services/computer.ts`：更新 `ComputerHealthReport` 与 `ComputerHealthCheck` 类型对齐真实 `/computer/health` 响应，导出纯函数 `summarizeComputerHealth(report)` 提取 `overall` 及非通过检查项诊断。
   - `packages/overlay/src/components/settings/BrowserComputerPanel.tsx` & `packages/overlay/src/i18n/{en-US.json,zh-CN.json}`：当存在失败/告警权限检查（如 macOS `tcc_accessibility`/`tcc_screen_recording`、Linux `screen_capture_capability`）或 `overall !== "ok"` 时，以警告徽标与多语言诊断文案清晰展示缺失权限与原始检查信息，而非误报“已就绪”。

---

## 三、验证与验收计划

1. **聚焦正向单元测试（非 UI）**：
   - `packages/overlay/test/notification-host-transports.test.ts`：验证 Tauri 原生通知权限/请求/发送命令不受 `window.Notification` 污染或缺失影响，以及浏览器宿主 `unsupported`/`granted`/`denied` 契约。
   - `packages/overlay/test/computer-health-contract.test.ts`：验证 `summarizeComputerHealth` 在 Windows 正常、macOS 缺失 `tcc_accessibility`/`tcc_screen_recording`、Linux 缺失 `screen_capture_capability` 与自定义 `overall` 退化时的精确分类输出，并校验 `packages/overlay/src-tauri/Info.plist` XML 结构与隐私键完整性。
   - `packages/util/test/runtime-directories.test.ts`：验证运行时目录初始化和托管临时目录（及 POSIX `0o700` 权限检查）。
   - `packages/opencorvus/test/security/multi-os-storage-permissions.test.ts`：验证全局配置、SQLite 数据库/备份与日志初始化行为及 POSIX `0o700`/`0o600` 权限。
   - Rust `cargo test`（`packages/overlay/src-tauri`）：验证 `notification::tests`（Windows 权限评估矩阵与非 Windows `PermissionState` 映射）、`os::tests`（`expand_home_path` 跨分隔符与防逃逸）、`paths::tests`（私有目录/文件辅助函数）、`settings::tests` 与 `lifecycle::tests`。
2. **静态与文档检查**：
   - `packages/overlay`：`typecheck`、`check:i18n`、`check:css-tokens`、`build:vite`；
   - `packages/opencorvus`：`typecheck`；
   - 根目录：`check:architecture-index`、`check:module-topology`、`docs:check`。
3. **可见桌面 GUI 真实页面视觉验收（`AGENTS.md` §四）**：
   - 启动隔离开发环境服务并在 Windows 上通过 Node.js Playwright（`headless: false`）打开可见桌面窗口访问 `http://localhost:<port>/ui`；
   - 进入 Settings -> General（通知开关区域）与 Settings -> Browser & Computer（原生驱动健康状态，分别检验正常就绪与模拟权限缺失退化态，并覆核中英文双语），保存截图并使用 `read_file` 人工视觉复核布局、对齐、可读性与状态清晰度。

---

## 四、实测与验证记录

- **GUI 验收额外捕获并修复的根因缺陷**：
  - 首轮真实可见浏览器打开 `Browser & Desktop`（未选择项目目录）时触发 ErrorBoundary（`ProjectDirectoryRequiredError: Project-scoped route GET /computer/health requires a configured directory`），根因是 `BrowserComputerPanel.tsx` 中 `createMemo` 直接读取 `health()` 在资源报错时向外重抛异常，且 `createResource` 未将 `directory()` 作为前置条件。
  - 修复为 `createResource` 依赖 `appStore.connected && directory()`、`healthSummary` 在 `health.loading || health.error` 时提前返回 `null`、`Recheck` 按钮同步受 `!directory()` 约束，并在首轮视觉复核后去除多条诊断拼接产生的 `.;` 标点连写。
- **通过的验证清单**：
  - Rust 单元测试（`packages/overlay/src-tauri`）：`notification::tests`（4/4）、`paths::tests`（3/3）、`os::tests::expand_home_path_handles_tilde_prefixes`（1/1）、`lifecycle::tests`（4/4）、`settings::tests`（19/19），共 31 项全部通过。
  - TypeScript 聚焦正向单测：
    - `packages/overlay/test/notification-host-transports.test.ts`（7/7）
    - `packages/overlay/test/computer-health-contract.test.ts`（3/3，含 `Info.plist` 7 项 Apple 官方隐私键结构校验）
    - `packages/overlay/test/host-transport-capabilities.test.ts`（2/2）
    - `packages/util/test/runtime-directories.test.ts`（4/4）
    - `packages/util/test/runtime-paths.test.ts`（4/4）
    - `packages/opencorvus/test/security/multi-os-storage-permissions.test.ts`（1/1，隔离运行）
  - 静态检查与构建：`packages/overlay` `typecheck`、`check:i18n`（2 locales）、`check:css-tokens`、`build:vite`；`packages/opencorvus` `typecheck`；根目录 `check:architecture-index`、`check:module-topology`、`docs:check` 全部通过。
  - 可见桌面浏览器（Node.js Playwright，`headless: false`）人工视觉复核：确认无项目目录打开 `Browser & Desktop` 零崩溃；Windows 实时 `/computer/health` 显示绿色 `Ready`（`v0.47.24, win32`）；macOS 缺失 `tcc_accessibility`/`tcc_screen_recording` 模拟退化态在中英文（`en-US` / `zh-CN`）均正确呈现琥珀色 `Attention needed` / `需要授权或检查` 徽标与详细警告卡片；`General` 桌面通知行无回归。

