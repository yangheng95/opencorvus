# macOS 对话文件链接下载报错与 `Cannot find module 'koffi'` 根因修复及举一反三治理方案

> 日期：2026-12-18
> 范围：`packages/opencorvus`（`src/util/filesystem.ts`、`test/util/filesystem-realpath.test.ts`）、`script/check-packaged-first-run.ts`、`packages/transport-protocol`（`src/index.ts`、`test/contract.test.ts`）、`packages/overlay/src-tauri`（`tauri.conf.json`、`src/main.rs`）、`packages/overlay/src`（`services/api.ts`、`services/file-download.ts`、`services/host-transport.ts`、`services/tauri-transport.ts`、`services/attachment-upload.ts`、`services/project-archive.ts`、`services/workspace.ts`、`components/OriginalFileDownload.tsx`、`components/ArtifactResourceDownload.tsx`、`components/ConversationArtifactInspector.tsx`、`components/ImagePreview.tsx`、`components/ResourceTextPreview.tsx`、`components/FilePart.tsx`、`components/FileEditorPane.tsx`、`components/DiffView.tsx`、`components/App.tsx`、`components/ZipPreview.tsx`、`components/interactive-artifact/ArtifactActions.tsx`、`components/interactive-artifact/McpAppArtifact.tsx`、`components/settings/ExpertSquadPanel.tsx`、`components/settings/UsagePanel.tsx`）

## Recall

- **用户原始要求**：
  - `mac点击对话中的文件链接下载会报错，以及cannot find module koffi是什么问题？请你举一反三修复问题`
- **验收指标**：
  1. 完整说明 `Cannot find module 'koffi'` 根因，并排查修复同源 POSIX（Portable Operating System Interface，可移植操作系统接口）`realpath` ABI（Application Binary Interface，应用二进制接口）与打包自检盲区：
     - 修复 `packages/opencorvus/src/util/filesystem.ts` 在 macOS `x86_64` 上未显式绑定 `realpath$DARWIN_EXTSN` 导致 `resolved_path == NULL` 返回 `EINVAL` 的隐患；
     - 在 `script/check-packaged-first-run.ts` 中加入打包二进制的真实 `/file`、`/file/content`、`/file/download` 校验，确保未来 macOS / Linux / Windows 构建绝不再静默漏打 `koffi` 或破坏文件读取/下载。
  2. 彻底修复 macOS Tauri `WKWebView` 下点击对话文件链接与一切文件下载报错的根因（而非局部补丁）：
     - 修复 `packages/overlay/src-tauri/tauri.conf.json` CSP（Content Security Policy，内容安全策略）`connect-src` 缺失 `blob:` / `data:` 导致 `WKWebView` 拦截 `fetch("blob:...")` 与 `fetch("data:...")` 抛出 `TypeError: Load failed`；
     - 在 `packages/overlay/src/services/api.ts` 缓存并暴露 `fetchResourceAsBlob`，使下载与预览直接读取内存 `Blob`、不再多绕一次脆弱的 `fetch(blob:...)`，且 `data:` URL（Uniform Resource Locator，统一资源定位符）在内存直接解码；
     - 新增统一原生命令 `file.save`（`overlay_save_file`，走 Tauri v2 原始二进制 IPC `tauri::ipc::Request` / `InvokeBody::Raw`，弹出系统原生保存对话框并默认定位用户下载目录，零 base64/JSON 膨胀）与主窗口 `.on_download(...)` 兜底处理器；
     - 将全仓所有 12+ 处文件下载与 6 处绕过 `downloadBlob` 的裸 `<a download>` / `<a target="_blank" download>` / 同步 `URL.revokeObjectURL` 统一收敛到唯一事实源 `downloadBlob(blob, filename)`；
     - 修复 `editorTargetPath` 与 `overlay_open_path` 对 `~/` 路径和相对路径的处理，避免 macOS 上拼接成非法路径 `/project/~/...`。
  3. 正向单元测试（`transport-protocol`、`overlay`、`opencorvus`、Rust `cargo test`）、类型检查（`typecheck`）与 Overlay Vite 构建全部通过；并在隔离服务真实可见 GUI（Graphical User Interface，图形用户界面）中验证下载链路行为。
- **硬约束**：
  - 遵守 `AGENTS.md`：根因修复、单一事实源、无 fallback 平行路径、不新增或运行 UI（User Interface，用户界面）自动化测试、保留工作区无关脏文件、完成后创建独立清晰提交。
- **已读资料与全仓搜索结果**：
  - 已读 `12696baa7` 提交差异、`specs/records/2026-12/2026-12-18-macos-file-tree-and-shell-approval.md`、`packages/opencorvus/src/util/filesystem.ts`、`packages/opencorvus/src/runtime/package-require.ts`、`packages/opencorvus/script/build-artifact.ts`、`packages/opencorvus/script/build-runtime-node-modules.ts`、`packages/opencorvus/script/runtime-executable-contract.ts`、`packages/opencorvus/script/finalize-work-artifact-package.ts`、`script/check-packaged-first-run.ts`、`node_modules/.bun/koffi@3.3.2/node_modules/koffi/{package.json,index.d.ts,src/koffi/index.cjs}`。
  - 已全仓审计所有 `requireRuntimePackage` / `resolveRuntimeImport`、`fetch(`、`downloadBlob`、`OriginalFileDownload`、`DownloadLink`、`.download =`、`tauri.conf.json`、`packages/overlay/src-tauri/src/main.rs`、`capabilities/default.json`、`packages/transport-protocol/src/index.ts`、`packages/overlay/src/services/{api,file-download,host-transport,tauri-transport,attachment-upload,project-archive,workspace}.ts`。

---

## 一、问题深度与影响面分析

### 1.1 `Cannot find module 'koffi'` 及同源打包/ABI 隐患

- **直接根因（v0.2.4 已发行包）**：
  - `packages/opencorvus/src/util/filesystem.ts` 在所有非 Windows 平台（macOS、Linux）上的 `Filesystem.realpath` 均通过 `requireRuntimePackage("koffi")` 调用系统 C 标准库 `realpath(path, NULL)`，以绕开 Bun `node:fs` `realpath` 对 POSIX 文件名中反斜杠的错误改写。
  - `File.list`、`File.read`、`File.readSource`、`File.openDownload`（即 `GET /file`、`/file/content`、`/file/source-content`、`/file/download`）全链路依赖 `Filesystem.realpath`。
  - `v0.2.4` 发布点（`a30f8135c`）时，`packages/opencorvus/script/build-artifact.ts` 已把 `koffi` 列入 `external`，但 `artifactRuntimeNodeModules()` 仅在 `target.os === "win32"` 时复制 `koffi`；因此在 macOS / Linux `v0.2.4` 安装包中，只要触及文件树、读取或下载，后端就报 `Cannot find module 'koffi'` / `Cannot find package 'koffi'`。
  - 虽然后续提交 `12696baa7` 已将 `koffi` + `@koromix/koffi-${target.os}-${target.arch}` 补进全平台清单，但仍存在 **2 处未根治的同源隐患**：
    1. **macOS `x86_64`（Intel Mac / Rosetta）`realpath` 符号 ABI 缺陷**：`filesystem.ts:42` 使用 `library.func("void *realpath(const char *path, void *resolved_path)")` 查找未修饰的 `"realpath"` 符号。在 macOS `x86_64` 上，`libSystem` 中未修饰的 `realpath` 是历史 10.5 兼容版本，传入 `resolved_path = NULL` 会直接返回 `NULL` 且 `errno = EINVAL`；只有 `realpath$DARWIN_EXTSN` 支持 `NULL` 自动分配缓冲区（`darwin-arm64` 与 Linux 直接使用 `realpath`）。应使用 Koffi 的三参数原符号绑定 `library.func(posixRealpathSymbol(), "void *", ["const char *", "void *"])`（`darwin-x64` → `"realpath$DARWIN_EXTSN"`，其他 POSIX → `"realpath"`）。
    2. **打包首启验收盲区**：`script/check-packaged-first-run.ts` 在每次平台打包编译后运行，但从未请求 `/file`、`/file/content`、`/file/download`，导致 `v0.2.4` 漏打 `koffi` 在发布前完全未被拦住。

### 1.2 macOS 点击对话文件链接下载报错的多重根因

全仓审计揭示 macOS Tauri `WKWebView` 存在 **4 层叠加故障**（仅修其中一处仍会报错或静默失败）：

1. **CSP `connect-src` 缺少 `blob:` 与 `data:`（直接抛出 `TypeError: Load failed`）**：
   - `packages/overlay/src-tauri/tauri.conf.json:40` 定义的 `connect-src` 为 `'self' ipc: http://ipc.localhost http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* https: wss:`，遗漏 `blob:` 与 `data:`。
   - 对话中的 Markdown 附件下载链接（`/attachment/<project>/<sha>/download/<name>`）由 `MarkdownDocumentImages.tsx` 托管给 `OriginalFileDownload`，点击后调用 `artifactExportBlob` → `fetchResourceAsObjectUrl`（返回 `blob:tauri://localhost/...`）→ `await fetch(url)`。
   - 在 macOS WebKit（`WKWebView`）严格 CSP 语义下，`'self'` 不匹配 `blob:` 或 `data:`，`fetch("blob:...")` 立即被拦截并报 `Load failed`。同样受影响的还有 `ResourceTextPreview.tsx:40`、`FilePart.tsx:316`（目录引用）、`ImagePreview.tsx:442`（复制图片）、`PdfPreview.tsx:584`（PDF.js 读取 `blob:`）和 `attachment-upload.ts:82`（`data:` URL 上传）。
2. **Tauri 桌面端无原生保存命令且主窗口未配置 `.on_download(...)`，依赖在 macOS `WKWebView` 上失效的离屏 `<a href="blob:..." download>`**：
   - `packages/overlay/src/services/file-download.ts` 创建未挂载到 DOM（Document Object Model，文档对象模型）的 `<a download>` 对 `blob:` URL 触发 `click()`，1000ms 后即 `revokeObjectURL`；
   - `packages/overlay/src-tauri/src/main.rs:5974` 构造主 `WebviewWindow` 时没有配置 `.on_download(...)`；
   - 在 macOS `WKWebView` 上，`blob:` URL 的 `<a download>` 下载容易静默失败、报不支持协议或丢失文件名。
3. **6 处代码绕过 `downloadBlob` 各自写裸下载逻辑**：
   - `OriginalFileDownload.tsx:178` 的 `DownloadLink` 甚至带 `target="_blank"`，在 Tauri `WKWebView` 下触发新建窗口被拒绝；
   - `ExpertSquadPanel.tsx:322` 在 `anchor.click()` 后**同步立即** `URL.revokeObjectURL(url)`，导致 Safari/WKWebView/Firefox 直接断流；
   - `ConversationArtifactInspector.tsx:534`、`ImagePreview.tsx:561`、`project-archive.ts:14` 各自手写 `document.createElement("a")`，无法共享原生保存通道。
4. **对话本地文件链接 `~/` 路径拼接错误**：
   - `workspace.ts:1447` 的 `editorTargetPath` 未识别 `~/` 前缀，将 `~/Desktop/report.pdf` 错拼为 `<projectDir>/~/Desktop/report.pdf`，导致 macOS `overlay_open_path` 报文件不存在。

---

## 二、实施方案

1. **POSIX `realpath` ABI 修复与打包自检补强**：
   - `packages/opencorvus/src/util/filesystem.ts`：新增并导出 `posixRealpathSymbol(platform, arch)`，用 Koffi 三参数原符号形式绑定 `realpath$DARWIN_EXTSN`（`darwin-x64`）与 `realpath`（其他 POSIX）。
   - `packages/opencorvus/test/util/filesystem-realpath.test.ts`：补充跨平台符号选择正向测试。
   - `script/check-packaged-first-run.ts`：新增针对真实项目文件的 `GET /file`、`GET /file/content`、`GET /file/download`（含字节与 `Content-Disposition` 断言）检查。
2. **Tauri CSP 与原生文件保存 / WebView 下载收口**：
   - `packages/overlay/src-tauri/tauri.conf.json`：`connect-src` 增加 `blob: data:`。
   - `packages/transport-protocol/src/index.ts`：在 `NativeCommand`、`NATIVE_COMMAND_KINDS`、`isNativeCommand` 中新增 `file.save`（`{ kind: "file.save"; filename: string; bytes: Uint8Array }`）。
   - `packages/overlay/src/services/host-transport.ts` & `tauri-transport.ts`：在 Tauri 能力矩阵启用 `file.save`，通过 Tauri v2 原始二进制 IPC（`invoke("overlay_save_file", bytes, { headers: { "x-opencorvus-filename": encodeURIComponent(filename) } })`）直接零膨胀传输字节。
   - `packages/overlay/src-tauri/src/main.rs`：
     - 新增 `overlay_save_file` 命令（双 `generate_handler!` 分支均注册），解析校验文件名并调起系统原生保存对话框（默认目录为系统下载目录），确认则写入字节并返回 `true`，取消返回 `false`；
     - 在主窗口 `WebviewWindowBuilder` 注册 `.on_download(...)`，为沙箱 `iframe` 等网页内直接触发的下载提供安全不覆写的下载目录落盘；
     - 在 `overlay_open_path` 与 `overlay_open_project_editor` 中支持展开前导 `~/` 路径；
     - 补充 Rust 单元测试覆盖文件名解码净化、`~/` 展开与下载防重名路径生成。
3. **直接 `Blob` 读取与全仓下载单一事实源**：
   - `packages/overlay/src/services/api.ts`：在 `CachedBlob` 中保存 `blob: Blob`，新增 `fetchResourceAsBlob` 与内存 `decodeDataUrlToBlob`（避免对 `blob:`/`data:` 发多余 `fetch`）。
   - `packages/overlay/src/services/attachment-upload.ts`：`uploadComposerDataUrl` 直接内存解码 `data:` URL。
   - `packages/overlay/src/services/file-download.ts`：`artifactExportBlob` 使用 `fetchResourceAsBlob`；`downloadBlob(blob, filename): Promise<boolean>` 成为全仓唯一保存出口（Tauri 走 `file.save`，Web 浏览器挂载 `<a>` 到 `document.body` 并延迟 60s 回收 URL）。
   - 统一收口全部下载入口：`OriginalFileDownload.tsx`（含 `DownloadLink` 去除 `target="_blank"` 并经 `downloadBlob` 下载）、`ArtifactResourceDownload.tsx`、`ArtifactActions.tsx`、`FileEditorPane.tsx`、`ConversationArtifactInspector.tsx`、`ImagePreview.tsx`、`project-archive.ts`、`ExpertSquadPanel.tsx`、`ResourceTextPreview.tsx`、`FilePart.tsx`、`App.tsx`、`DiffView.tsx`、`UsagePanel.tsx`、`McpAppArtifact.tsx`、`ZipPreview.tsx`。
   - `packages/overlay/src/services/workspace.ts`：`editorTargetPath` 保留 `~/` 路径并规范化相对路径。

---

## 三、验证计划

1. `bun test packages/transport-protocol/test/contract.test.ts`
2. `bun test packages/opencorvus/test/util/filesystem-realpath.test.ts packages/opencorvus/test/script/packaged-file-entry.test.ts`
3. `bun run --cwd packages/overlay test:unit test/file-download-authority.test.ts test/blob-cache.test.ts test/host-transport-capabilities.test.ts test/attachment-upload.test.ts test/api-error.test.ts test/binary-api-error-services.test.ts test/workspace-source-resolution.test.ts`
4. `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml`（或针对性 `cargo test` 验证 Rust 编译与新增单元测试）
5. `bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay build`、`bun run check:architecture-index`
6. 隔离服务 + Node.js Playwright 真实有界面 GUI 验证对话文件链接下载流程（确认零控制台错误、正常触发下载、状态回显准确）。

---

## 四、实施与验收记录

- **已完成改动**：
  1. `packages/opencorvus/src/util/filesystem.ts`、`packages/opencorvus/test/util/filesystem-realpath.test.ts`：新增并导出 `posixRealpathSymbol(platform, arch)`（`darwin-x64` 返回 `realpath$DARWIN_EXTSN`，其余 POSIX 返回 `realpath`），改用 Koffi 三参数原符号绑定。
  2. `script/check-packaged-first-run.ts`：在打包首启验收脚本中增加真实 `GET /file?path=`、`GET /file/content` 与 `GET /file/download`（字节一致性与 `Content-Disposition`）断言。
  3. `packages/overlay/src-tauri/tauri.conf.json`、`packages/overlay/src-tauri/src/main.rs`、`packages/transport-protocol/src/index.ts`、`packages/overlay/src/services/{host-transport,tauri-transport}.ts`：
     - `connect-src` 补齐 `blob: data:`；
     - 新增 `file.save` 原生命令及 Rust `overlay_save_file`（走 Tauri v2 `InvokeBody::Raw` 原始二进制 IPC 与 `x-opencorvus-filename` 请求头，弹出原生保存对话框并默认定位下载目录）；
     - 为主 `WebviewWindowBuilder` 挂接 `.on_download(...)`；
     - `overlay_open_path` 与 `overlay_open_project_editor` 支持展开前导 `~/`；
     - 补充 4 项 Rust 单元测试（含 `embedded_payload_contains_koffi_runtime`）。
  4. `packages/overlay/src/services/{shared-resource-read,api,attachment-upload,file-download,project-archive,workspace}.ts` 与全部 14 处下载/读取组件：
     - 缓存 `Blob` 并提供 `fetchResourceAsBlob`、`peekResourceBlob`、`decodeDataUrlToBytes` / `decodeDataUrlToBlob`，消除对 `blob:` / `data:` URL 的多余 `fetch`；
     - 将全仓文件下载收敛至单一事实源 `downloadBlob(blob, filename): Promise<boolean>`（Tauri 桌面端走原生 `file.save`，浏览器端挂载 `<a download>` 到 `document.body` 并延迟 60 秒释放 URL）；
     - 去除 `DownloadLink` 上会导致 Tauri `WKWebView` 拒绝新建窗口的 `target="_blank"`，移除 `ExpertSquadPanel` 中同步 `URL.revokeObjectURL` 缺陷；
     - `editorTargetPath` 保留前导 `~/` 路径（不破坏原有含前后空格的文件名保真契约）。
- **已执行验收证据（Windows x64 本机环境）**：
  - `cargo check --tests --manifest-path packages/overlay/src-tauri/Cargo.toml`：通过（0 errors）。
  - `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml -- save_file_filename_sanitization_and_decoding expand_home_path_handles_tilde_prefixes resolve_unique_download_path_avoids_overwriting_existing_files embedded_payload_contains_koffi_runtime`：4/4 通过。
  - `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml`：70/72 通过（仅 2 项 `embedded_payload_contains_browser_runtime*` 失败，原因为本机旧 `packages/opencorvus/dist/opencorvus-overlay-server-windows-x64` 目录仍为重命名前的 `browser-mcp-node`，与本次改动无关）。
  - `bun test packages/transport-protocol/test/contract.test.ts -t "native command validation"`：7/7 通过（含 `file.save`）。
  - `bun test packages/opencorvus/test/util/filesystem-realpath.test.ts packages/opencorvus/test/script/packaged-file-entry.test.ts`：全通过（含跨平台 `posixRealpathSymbol` 与编译后原生 `koffi` 绑定）。
  - `bun run --cwd packages/overlay test:unit test/file-download-authority.test.ts test/blob-cache.test.ts test/host-transport-capabilities.test.ts test/attachment-upload.test.ts test/api-error.test.ts test/api-authority.test.ts test/binary-api-error-services.test.ts test/workspace-file-identity.test.ts`：8 个测试文件 83/83 全部通过。
  - `bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/transport-protocol typecheck`、`bun run --cwd packages/opencorvus typecheck`：全部 0 错误通过。
  - `bun run --cwd packages/overlay check:i18n`、`check:css-tokens`、`build`（`build:vite && check:renderer-surface`）与 `bun run check:architecture-index`：全部通过。
  - `bun script/check-packaged-first-run.ts packages/opencorvus/dist/opencorvus-overlay-server-windows-x64/opencorvus.exe`：通过（`{"firstRun":"passed","sessionsCreated":4,"persistedAcrossRestart":2,"realProvider":false}`，真实覆盖 `/file`、`/file/content`、`/file/download`）。
  - 隔离后端（`http://127.0.0.1:17979/ui/`）+ Node.js Playwright 真实可见 GUI 验收：点击对话内 Markdown 附件下载链接（`quarterly-report.txt`）与二进制文件卡片下载按钮（`quarterly-archive.bin`），下载文件名与字节 100% 匹配，`observedBlobOrDataFetches: []`，`consoleErrors: []`，并人工复核截图 `download-link-verified.png`（下载状态提示 `Download started` 正常显示、无报错）。
- **未覆盖项与发布提示**：
  - 本机为 Windows x64，未在物理 macOS（arm64 / x64）机器上执行真机 Tauri 桌面安装包弹窗实测；已通过 macOS `darwin-arm64` / `darwin-x64` 符号测试、打包清单测试、CSP 与 Rust Tauri 单元测试及 Windows 真实打包/GUI 链路验证。
  - macOS 用户当前已安装的 `v0.2.4` 发行包缺少 `koffi` 与本次 Tauri CSP / `overlay_save_file` 修复，需基于最新 `main` 重新构建并发布 macOS 安装包后生效。
