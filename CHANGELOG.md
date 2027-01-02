# 更新日志

本文从 `0.0.35beta` 的完整功能基线开始，逐版本记录新增、调整与修复，也保留已删除发布页和未公开候选的记录。历史日期取自保留的版本源码，原始发布状态以相应回执为准。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)；产品版本使用 `0.0.35beta` 形式，代码元数据使用对应的 SemVer（Semantic Versioning，语义化版本）形式 `0.0.35-beta`。

## 未发布

## 0.3.22 - 2027-01-02

### zh-CN

#### 升级前请读

- 从 0.3.21 升级沿用 v45 数据库，应用会按需重建产物空间的搜索索引。保留现有数据即可。
- 桌面端仍会自动检查版本。请在侧栏或“设置 → 关于”点击“下载并安装更新”，签名验证通过后再确认重启。

#### 新增

- 在 Word 文档中查看审阅批注，跳转到批注对应的原文。聊天和多步任务读取文档时，也能将批注与原文中的段落或表格单元格关联起来。
- 启动已保存的多步任务时，可以在输入框补充说明和附件，与原请求一起发送。子任务有问题待回答或权限待审批时，可从父任务对话中处理。
- 已完成回复中链接的已保存文件也可以在产物空间中搜索。导入项目技能时可以选择文件或文件夹。

#### 调整

- 打开项目时按需加载任务看板。刷新活动工作时只更新相关项目，减少跨项目重复加载。
- 清空排队消息、停止工作项和手动运行定时任务时，会核对你刚才查看的版本。内容或执行轮次变化后，需要重新确认，避免误删新消息或停止后续任务。

#### 修复

- 切换项目后，草稿会恢复原来的聊天或多步任务模式。其他窗口切换模式或升级本地存储时，尚未发送的输入会保留。
- 修复文件在磁盘上被修改或移走后，聊天无法使用编辑器当前文本的问题。审阅已移动的文件时，批注会保留新旧路径和选中的一侧。
- 修复电子表格首次点击或重新打开后无法直接输入、复制时取错工作表内容，以及更改 Office 搜索词后难以继续跳转的问题。

### en-US

#### Before upgrading

- Upgrading from 0.3.21 keeps database schema v45. OpenCorvus rebuilds the Space search index as needed. Keep your existing data.
- The desktop app still checks for updates automatically. Choose **Download and install** in the sidebar or **Settings → About**, then confirm the restart after signature verification.

#### Added

- View Word review comments and jump to the annotated text. Chat and Mission can associate comments with their source paragraphs or table cells when reading a document.
- Add instructions and attachments in the composer when starting a saved Mission. They are sent with the original request. You can also handle questions and permission requests from child tasks in the parent conversation.
- Find saved files linked from completed replies in Space. Project skill imports now offer both file and folder pickers.

#### Changed

- The Mission board loads on demand. Refreshing active work updates only the relevant projects, reducing repeated loading across projects.
- Clearing queued messages, stopping a work item and starting a scheduled task manually now use the version you reviewed. If the content or execution has changed, you can review it again before proceeding.

#### Fixed

- Project drafts reopen in their original Chat or Mission mode. Unsent input survives mode changes and local storage upgrades in another window.
- Chat can use the current editor text when the file on disk changes or moves. Comments on moved files preserve both paths and the selected side of the review.
- Spreadsheet cells accept input on the first click and after reopening. Copying uses the active sheet, and search navigation remains usable after changing an Office search query.

## 0.3.21 - 2027-01-02

### zh-CN

#### 升级前请读

- 使用 0.3.20 的桌面用户可以从侧栏或“设置 → 关于”点击“下载并安装更新”。签名验证通过后，请确认重启。应用仍只自动检查版本，下载由你发起。
- 从 0.3.20 升级沿用 v45 数据库，无需清空数据。

#### 新增

- 发送或编辑排队消息前，可以先预览附件。还可以按文件名查找对话中的原始附件，从回答里直接打开引用的压缩包成员。
- 工作列表会显示对话中待回答的问题和待处理的审批。聊天和多步任务都可以修改项目的问题有效期。

#### 调整

- 从阅读器或产物空间引用文件时，会把原件附到当前对话。引用已发布产物时也会带上发布内容。
- 打开任务列表时只读取首条消息中的原始请求，减少重复扫描长对话。工作列表刷新时会保留项目搜索内容。

#### 修复

- 离开页面时会提醒保存尚未提交的任务修改和排队消息编辑。切换项目或转换项目时，文件保存结果和草稿会归到对应项目。
- 粘贴文件夹时会保留其中可用的文件，粘贴表格后追加的指令也会保留。修复聊天和多步任务读取带批注的电子表格及独立网页中内嵌图片的问题。
- 修复复制补丁时丢失文件移动信息、批量替换重试时丢失排除项，以及桌面端项目文件下载和压缩包保存结果提示不准确的问题。

### en-US

#### Before upgrading

- On desktop version 0.3.20, choose **Download and install** from the sidebar or **Settings → About**. Confirm the restart after signature verification. The app continues to check for updates automatically and waits for you to start the download.
- Upgrading from 0.3.20 keeps database schema v45. Keep your existing data.

#### Added

- Preview attachments in queued messages before editing or sending them. Find original conversation attachments by filename and open cited files inside archives directly from answers.
- The work list now shows pending questions and approvals for conversations. Both Chat and Mission let you edit the project’s question expiry setting.

#### Changed

- Quoting a file from the reader or Space attaches the original to the active conversation. Quotes from published artifacts include the published content.
- The Mission list reads the opening message to retrieve the original request, reducing repeated scans of long conversations. Work list refreshes preserve project searches.

#### Fixed

- Leaving a page prompts you to save pending edits to missions and queued messages. Drafts and file save results stay with the correct project when switching or converting projects.
- Pasting folders keeps usable files, and instructions following pasted tables are preserved. Chat and Mission can read annotated workbooks and images embedded in standalone HTML documents.
- Copied patches preserve file moves, and retrying a partial replacement retains excluded results. Desktop project downloads work again and archive notifications reflect the actual save outcome.

## 0.3.20 - 2027-01-01

### zh-CN

#### 升级前请读

- **从 0.3.20 开始，桌面端只自动检查新版本。** 旧版客户端获取本次更新时仍可能自动下载。安装 0.3.20 后，发现下一个版本时会先显示提示，等你点击才下载安装包。
- 首次启动会自动备份旧数据库并升级到 v45。已有问答内容会保留，无需清空数据库。

#### 新增

- 桌面端可以在独立窗口中打开工作区。各窗口可以分别浏览项目和对话，并共用本地服务。
- 侧栏更新图标和“设置”中的“关于”页面都提供“下载并安装更新”。下载并验证签名后，应用会询问是否重启安装。取消重启后，在本次运行期间可以继续安装同一份已验证的更新。

#### 调整

- 正式版仍只接收版本更高的正式版，测试版仍可接收版本更高的测试版或正式版。点击“检查更新”只会刷新版本信息。
- 手动压缩对话时，桌面端会等待服务端完成处理。继续追问已解决的任务时，会重新请求验收。

#### 修复

- 修复附件所在文件夹消失时聊天和任务草稿丢失的问题。项目文件被替换后，重新加载文件时保留正在编辑的草稿。
- 修复问答提交时自定义文本与选项同名可能丢失原文的问题。改进电子表格编辑提交、文档批注恢复和对话分支产物识别，修复编辑 Markdown 清单后文件快捷键失效的问题。

### en-US

#### Before upgrading

- **Starting with 0.3.20, the desktop app automatically checks for updates and waits for you to start the download.** Earlier clients may still download this release automatically. The new behavior applies to the next update after you install 0.3.20.
- On first launch, OpenCorvus backs up the previous database and upgrades it to v45. Existing answers are preserved. Keep your current database.

#### Added

- Open a workspace in a separate desktop window. Each window has independent navigation for projects and conversations and shares the local service.
- Choose **Download and install** from the sidebar update icon or the About page in Settings. After downloading and verifying the signature, OpenCorvus asks you to confirm the restart. If you cancel, the verified package stays ready for the rest of the session while the release is unchanged.

#### Changed

- Stable builds still offer only newer stable releases. Beta builds can offer newer beta or stable releases. **Check for updates** only refreshes version information.
- Manual conversation compaction now waits for the server to finish. Follow-up requests on resolved missions prompt for fresh acceptance.

#### Fixed

- Chat and Mission drafts survive missing attachment folders. Reloading a replaced project file preserves active edits.
- Custom answers keep their original text when it matches an option. Spreadsheet edits, document annotations and artifacts from conversation branches are handled more reliably. File shortcuts keep working after edits to Markdown checklists.

## 0.3.19 - 2026-12-31

### zh-CN

#### 升级前请读

- 从 0.3.18 升级时，数据库结构保持在 v44，无需清空数据。桌面端下载完成后，请确认重启以完成安装。
- 自行调用会话压缩接口的客户端需要使用通用请求标识。请在请求体中提供 `requestID`，或使用 `Idempotency-Key` 等受支持的请求头。取消指定压缩请求时可传入 `expectedCompactionRequestID`。

#### 新增

- 命令行新增 `project list` 和 `squad list`。本地运行和连接已有服务时都可以查看项目与专家团清单，并用 `--json` 导出结果。
- 在服务商设置中测试连接时，可以核对已配置的模型，并查看当前服务商的测试结果。移除仍被定时任务使用的服务商时，可以直接跳转到相关任务。

#### 调整

- 在 Git 审阅中处理完一个文件后，列表和差异视图都会移到下一个待决定的文件。折叠分组后仍可使用审阅控件。
- 用量面板把尚无定价的用量单独列出，费用合计只计入已有价格的部分。
- 任务看板显示更完整的交付摘要。编辑任务后，即使卡片移出了当前筛选范围，也可以查看保存结果。

#### 修复

- 修复恢复项目或重新连接时对话失焦、旧布局覆盖新布局的问题。已结束的对话可以从用户消息分叉并编辑，父对话菜单也会显示更新后的分支名称。
- 修复子智能体在同一项目的其他工作树中提问时，从父项目回复或跳过问题可能失败的问题。重启后，仍在等待答复或授权的任务可以继续处理。
- 修复排队消息的附件可能被提前清理的问题。重复导入技能时会指出已安装文件的位置，便于找到原件。

### en-US

#### Before upgrading

- Upgrading from 0.3.18 keeps database schema v44. Keep your existing data and confirm the restart once the desktop update finishes downloading.
- Clients that call the session summarization endpoint directly should supply the shared request identity. Send `requestID` in the body or use a supported header such as `Idempotency-Key`. To cancel a specific compaction, pass `expectedCompactionRequestID`.

#### Added

- Use `project list` and `squad list` to inspect projects and expert squads locally or on an attached server. Both commands support `--json` output.
- Connection tests in provider settings can verify configured models and show results for the selected provider. When a scheduled task blocks provider removal, you can open the task directly.

#### Changed

- After a Git review decision, both the file list and the diff view advance to the next undecided file. Review controls remain accessible when groups are collapsed.
- The usage panel lists unpriced usage separately. Cost totals include only usage with a known price.
- Mission boards show fuller delivery summaries and keep the save result in view when an edit moves a card outside the current filter.

#### Fixed

- Restoring a project or reconnecting now keeps the active conversation in focus and preserves newer layouts. You can fork and edit a user message after the turn ends, and the parent menu reflects renamed forks.
- Replies and skips from the parent project now reach questions asked by a subagent in another worktree of that project. Missions awaiting answers or permissions remain actionable after restart.
- Queued messages retain their attachments until processing. Duplicate skill imports now identify the installed file so you can locate the original.

## 0.3.18 - 2026-12-30

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.18 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 本版本保持第二代数据库（OCV2）v44 结构不变，从 0.3.16 或 0.3.17 升级无需执行数据库迁移；从 0.3.15 或更早版本升级仍会自动备份原库并执行非破坏性 OCV2 自动升级，原有会话、任务、模型配置与产物全部保留。

#### 调整

- **新建对话全链路性能大幅优化**：重构全局技能目录扫描与指纹缓存、`.git/info` 元数据与当前分支纯文件系统快路径、工作树/项目垃圾回收启动延迟、`InstanceBootstrap` 并行初始化，以及前端项目扩展非阻塞加载与新会话冗余查询跳过，将新建 Chat 首开与切换耗时从数秒级显著压缩。
- **对话与 Mission 转录界面精简**：在 Chat、Mission、子任务、子智能体与侧聊视图中统一隐藏内部 `Delegated message`（交接消息）与 `Control context`（调度上下文），同时保留压缩交接与定时任务说明披露；将左下角消息状态与操作栏收敛为仅在任务或对话完成时于末尾显示一次，不再在每个分段或运行过程中反复出现。
- **契约与双语接口文档同步**：补齐 `summarize` 502 `ContextOverflowError`、`POST /task` 409 `OwnedPromptControllersError`、`x-opencorvus-compaction-request` 头、历史提交只读差异视图、`LocalEnvironmentConfig` 与多处 400/409 响应契约，并同步更新 OpenAPI 3.1.1、JavaScript SDK 与中英双语 API 文档。

#### 修复

- **修复打开 Mission 子任务报 HTTP 500 导致看不到消息的问题**：将未结算派发成员停止时间查询从不存在的 `protocol_event.time_created` 修正为规范列 `protocol_event.emitted_at`（收敛至 `dispatchStopSettledAt` 单源实现），恢复运行中与已停止 Mission 子任务的对话与看板正常加载。
- **修复 macOS 删除项目弹出 HTTP 409 `ProjectDeletePendingError`**：在项目删除的受管工作树与工作区子项清理中，对磁盘上已缺失且未记账的目录按已收敛处理，不再在 `runtime-settlement` 阶段阻断项目删除。
- **核心运行时、安全边界与恢复稳定性（Rounds 23、27、28、49–52）**：统一控制面与浏览器预览 SSRF 策略并封堵 `.git` 内部边界写入；恢复 `write`/`edit`/`apply_patch` 新建文件语义同时保留只读与受管附件守卫；按模型 `capabilities.toolcall` 门控工具声明与 `toolChoice`；统一独立会话/Mission/Task 三类 `question` 工具冷重启恢复；修复 `import --new-id` 完整引用重映射、已归档会话变更 409 围栏、Rewind 检查点 SHA-256 校验、Mission 归档/恢复幂等与 RFC 5545 夏令时校验、持续目标 UTF-16 代理对安全截断、通道附件安全 MIME 与 `CSP sandbox`、UTF-8 BOM 保留以及 QuickNote/Artifact Space/记忆的 NFC 与字面子串检索。
- **桌面工作台双语、缩放与交互修复**：优化 `@` 提及/模型选择器/`/` 斜杠菜单在标题栏与矮视口下的防遮挡定位，修复侧聊文本选择与划词引用 `Escape` 行为、版本对比横向滚动、Markdown 分栏+大纲 `Ctrl+H` 查找替换、多步任务未保存确认焦点隔离、定时任务编辑器内联校验去重、分屏终端关闭提示，以及 `100%`–`160%` 缩放下服务商、Usage、Artifact Space、CSV/XLSX/PDF/Git Review 与通知托盘的裁切和重叠问题。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.18 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- The OCV2 database schema remains at v44, so upgrading from 0.3.16 or 0.3.17 requires no database migration. Upgrading from 0.3.15 or earlier continues to back up your database automatically and run non-destructive OCV2 migrations while preserving all sessions, tasks, provider configurations, and artifacts.

#### Changed

- **Significantly Faster New Chat Creation**: Eliminated multi-second New Chat latency via parallel skill scanning with byte-exact fingerprint-validated caching, pure-filesystem `.git/info` metadata and `HEAD` branch fast paths, deferred startup garbage collection, parallel `InstanceBootstrap` subsystem mounting, non-blocking overlay extension reloads, and removal of redundant post-creation `GET /session/:id` fetches.
- **Cleaner Chat & Mission Transcript Chrome**: Hidden internal `Delegated message` and `Control context` disclosures across Chat, Mission, Task, Subagent, and Side Chat views (while preserving compaction handoff and scheduled automation disclosures), and restricted the bottom-left turn status and action bar to appear only once when the task or conversation completes rather than under every intermediate segment or during execution.
- **API Contract & Bilingual Docs Parity**: Synchronized OpenAPI 3.1.1, the JavaScript SDK, and bilingual API reference documentation for `summarize` 502 `ContextOverflowError`, `POST /task` 409 `OwnedPromptControllersError`, scoped `x-opencorvus-compaction-request`, read-only commit diff inspection, `LocalEnvironmentConfig`, and tightened 400/409 schemas.

#### Fixed

- **Fixed Mission Child Task HTTP 500 Preventing Message Display**: Replaced the invalid `protocol_event.time_created` reference in unsettled dispatch member resolution with the canonical `protocol_event.emitted_at` column via a shared `dispatchStopSettledAt` query, restoring conversation and board loading for both running and stop-settled Mission child tasks.
- **Fixed macOS HTTP 409 `ProjectDeletePendingError` When Deleting Projects**: Treated already-missing unjournaled managed worktree and workspace child directories as already retired during `runtime-settlement` so project deletion completes cleanly.
- **Core Runtime, Security & Recovery Hardening (Rounds 23, 27, 28 & 49–52)**: Unified SSRF policies across the control plane and Browser Preview and blocked `.git` internal writes; restored `allowMissing` file creation for `write`/`edit`/`apply_patch` while keeping read-only and managed-attachment guards; gated tool declarations and `toolChoice` on `capabilities.toolcall`; unified cold-restart `question` recovery across Standalone, Mission, and Task scopes; and fixed `import --new-id` reference remapping, archived-session mutation 409 guards, Rewind checkpoint SHA-256 verification, Mission archive/restore idempotency and RFC 5545 DST validation, Continuous Goal UTF-16 truncation, safe channel attachment MIME/`CSP sandbox` headers, UTF-8 BOM preservation, and NFC/literal search across QuickNote, Artifact Space, and Memory.
- **Desktop Workbench Bilingual, Zoom & Interaction Fixes**: Fixed titlebar and short-viewport positioning for `@` mentions, model selectors, and `/` slash menus; restored Side Chat text selection and quotation `Escape` handling; added horizontal scrolling for Compare Versions and full `Ctrl+H` find/replace in split Markdown + outline view; isolated focus on unsaved Mission leave confirmations; deduplicated inline Scheduled Automation validation; and resolved `100%`–`160%` zoom clipping and overlap across Providers, Usage charts, Artifact Space, CSV/XLSX/PDF/Git Review, split terminals, and the notification tray.

## 0.3.17 - 2026-12-30

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.17 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 本版本紧急修复了 0.3.16 在 macOS 上启动内嵌后端时触发 `ReferenceError: SharedArrayBuffer is not defined` 崩溃的问题；受影响的 macOS 用户请直接下载安装 0.3.17（仍要求 **macOS 13.0 Ventura 及以上**）。
- 本版本保持第二代数据库（OCV2）v44 结构不变，从 0.3.16 升级无需执行数据库迁移；从 0.3.15 或更早版本升级仍会自动备份原库并执行非破坏性 OCV2 自动升级，原有会话、任务、模型配置与产物全部保留。

#### 调整

- **macOS Hardened Runtime 引擎授权与签后验收收口**：新增仓库权威授权清单 `script/macos-engine-entitlements.plist`，仅向 Bun（`opencorvus`）与内嵌 Node.js（`browser-runtime-node/node`）授予兼容 Apple Notarization 的最小 3 项强化运行时授权（`allow-jit`、`allow-unsigned-executable-memory`、`disable-library-validation`），保持 `OpenCorvus.app` 宿主、辅助工具与 `.node`/`.dylib` 共享库为纯净 Hardened Runtime；同时在签名校验中逐架构切片读取并核验 XML 授权清单，将 Overlay、CLI 与压缩归档的首次运行与冒烟验收统一后移至 macOS 签名之后。
- **多轮后端契约收口与 OpenAPI 3.1.1 / SDK / 双语接口文档同步**：统一回退（Rewind）预览资格判定（显式披露外部改盘、备份不完整与 `skippedFiles`/`partial`/`coverageIncomplete`）、收紧可选 JSON 请求体与 HTTP 项目目录绝对路径校验、将 `code_intel` 统一为动作区分联合 Schema 并对齐 JSON Schema Draft 7、补充定时任务绑定的服务商删除冲突保护（`409 ProviderInUseByAutomationError`）与 MCP 资源模板发现，同步刷新 OpenAPI 3.1.1、JavaScript SDK 与中英双语 API 文档。

#### 修复

- **修复 macOS 0.3.16 启动崩溃**：根治因未嵌入 Hardened Runtime 引擎授权导致 macOS 上 `opencorvus` 与 `browser-runtime-node/node` 禁用 JIT 并抛出 `ReferenceError: SharedArrayBuffer is not defined`、以及 ad-hoc 签名下 Library Validation 拦截内嵌 `.node`/`.dylib` 原生模块加载的问题。
- **核心运行时、恢复与工具链路稳定性（Rounds 23–26、39–48）**：修复独立会话待答 `question` 冷崩溃恢复、Mission 子任务失败投影与归档/恢复/停止幂等键隔离、队列化 Task 模型隔离、已删会话与 Rollout 导入边界校验、压缩被拒草稿污染与 `ContextOverflowError` 序列化、策略钩子阻塞持续目标持久化、嵌入式 TypeScript 诊断失效与 UTF-16/UTF-8 编码读取、`webfetch` 嵌套/合并单元格 HTML 表格解析、通道与 Gateway 空白目标校验、ACP 持久化模型/变体与会话级 MCP 校验，以及 CLI 未知参数归一化与退出码一致性问题。
- **桌面工作台双语、缩放与分屏交互修复**：修复全链路 SSE 断连退避与离线恢复、`enabled_providers` 白名单投影、侧聊/命令面板/Quick Open/归档/设置/服务商/技能市场/邮箱/多步任务看板/定时任务弹窗的焦点恢复与 `Escape` 行为，以及 100%–150% 缩放和窄分屏下 CSV、XLSX、DOCX、PDF、PPTX、Markdown、Diff、K 线图、时间轴、SVG 灯箱与终端查找的裁切、重叠与键盘导航问题。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.17 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- This release fixes the macOS 0.3.16 startup crash where the managed backend exited with `ReferenceError: SharedArrayBuffer is not defined`. Affected macOS users should install 0.3.17 directly (**macOS 13.0 Ventura or later** remains required).
- The OCV2 database schema remains at v44, so upgrading from 0.3.16 requires no database migration. Upgrading from 0.3.15 or earlier continues to back up your database automatically and run non-destructive OCV2 migrations while preserving all sessions, tasks, provider configurations, and artifacts.

#### Changed

- **macOS Hardened Runtime Engine Entitlements & Post-Sign Verification**: Added the canonical notarization-safe entitlements manifest (`script/macos-engine-entitlements.plist`) granting `allow-jit`, `allow-unsigned-executable-memory`, and `disable-library-validation` exclusively to the Bun (`opencorvus`) and bundled Node.js (`browser-runtime-node/node`) hosts while keeping `OpenCorvus.app`, helper binaries, and `.node`/`.dylib` libraries under clean Hardened Runtime. Added per-slice XML entitlement verification (`codesign --display --entitlements - --xml`) and moved Overlay, CLI, and archive runtime smoke/first-run checks to execute after macOS signing.
- **Backend Contract Hardening & OpenAPI 3.1.1 / SDK / Bilingual Docs Sync**: Unified rewind preview eligibility reporting (distinguishing external disk changes and incomplete backups via `skippedFiles`, `partial`, and `coverageIncomplete`), tightened optional JSON request bodies and absolute project directory validation, converged `code_intel` onto a Draft-7-compatible discriminated-union schema, added scheduled-automation provider deletion guards (`409 ProviderInUseByAutomationError`) and MCP resource template discovery, and synchronized OpenAPI 3.1.1, the JavaScript SDK, and bilingual API reference documentation.

#### Fixed

- **Fixed macOS 0.3.16 Startup Crash**: Resolved the missing Hardened Runtime engine entitlements that disabled JIT and caused `ReferenceError: SharedArrayBuffer is not defined` on macOS startup, as well as Library Validation rejections when `dlopen()` loaded bundled `.node`/`.dylib` native addons under ad-hoc signing.
- **Core Runtime, Recovery & Tooling Stability (Rounds 23–26 & 39–48)**: Fixed cold-crash recovery for pending standalone `question` tools, Mission child-Task failure projection and archive/restore/stop idempotency boundaries, queued Task model isolation, deleted-session and Rollout import guards, rejected-compaction transcript isolation and `ContextOverflowError` round-tripping, policy-hook continuous-goal block persistence, embedded TypeScript diagnostic invalidation and UTF-16/UTF-8 file reading, `webfetch` nested/merged HTML table extraction, blank channel/Gateway destination validation, ACP persisted model/variant and session-scoped MCP validation, and CLI unknown-argument normalization.
- **Desktop Workbench Bilingual, Zoom & Split-Pane Fixes**: Fixed shared SSE exponential backoff and offline recovery, `enabled_providers` whitelist projection, focus retention and `Escape` return-focus across Side Chat, Command Palette, Quick Open, Archive, Settings, Providers, Skill Market, Mailbox, Mission Board, and Automations, and resolved clipping, overlap, and keyboard navigation regressions across CSV, XLSX, DOCX, PDF, PPTX, Markdown, Diff, candlestick charts, Timeline, SVG lightboxes, and split terminals at `100%`–`150%` zoom.

## 0.3.16 - 2026-12-30

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.16 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 自 0.3.16 起，macOS 桌面安装包统一启用 Hardened Runtime 签名，并将最低系统版本要求提升至 **macOS 13.0（Ventura）及以上**。
- 从 0.3.15 或更早的第二代数据库（OCV2）版本升级时，应用会自动备份原库并执行非破坏性 OCV2 v38–v44 自动升级（涵盖派发结算目标工作器取消终态、项目与会话删除引用及稀疏协议事件索引、已删项目代次的跨进程失效通知退隐、QuickNote 乐观并发修订号、嵌套权限所属父级 ToolPart 标识、快照导入已派发 Mission 草稿创建回执，以及跨重试与冷恢复的物理模型调用尝试序数持久化），原有会话、任务、模型配置与产物全部保留，无需手动清理数据。

#### 新增

- **作用域感知的安全预设、沙箱与网络控制面板**：设置界面新增双语安全预设、工作区沙箱边界与网络出站控制项，并同步补齐预览对比、能力与桌面就绪度诊断、上下文溯源与部分上下文遥测、欢迎页错误恢复以及 `opencorvus skill list` 命令行（CLI）查询子命令。
- **附件删除引用冲突保护与操作者鉴权**：新增 `attachment.delete` 端点及活动引用冲突校验，强化公开读端点的操作者鉴权与已合并分支安全清理能力，并输出类型化的终端启动回执。
- **离线 3D 模型解码与侧聊体验扩展**：内置自托管 `model-viewer` Draco/Basis 离线解码器以支持无网环境下渲染 3D 产物，新增侧聊（Side Chat）斜杠命令补全以及 12 色主题感知图表调色板。

#### 调整

- **原生打包、安全策略与内置专家团升级**：统一 macOS Hardened Runtime 签名与最低 13.0 系统要求，收紧默认跨源资源共享（CORS）与流式来源策略，去重打包期 Playwright 依赖至根 `node_modules`；整合菜单栏新建对话入口并移除冗余 `Quick Chat` 菜单项；将内置 `squad-sdk` 专家团更新至修订号 `2026.12.28.2`。
- **多代理契约收敛与 OpenAPI / SDK / 双语文档全量同步**：以规范的 Delivery Slice 与 Requirement 事实替代硬编码 Completion Decision 验收界面与契约；为破坏性回退强制启用预览令牌校验；统一事件定时任务视图、生命周期与 RFC 5545 重复规则校验；隔离实时 MCP App 交互与不可变助手发布记录；将工作树、分叉与幂等会话标识绑定项目代次并解耦 `BusyError` 保持模块拓扑零循环；同步 487 个操作的 OpenAPI 规范、JavaScript SDK（含全形态 Unicode `x-opencorvus-directory` 目录头提升、按 HTTP 方法限定二进制 Blob 解码、245 处操作 `mergeHeaders` 保全及 OpenAPI 3.1 `prefixItems` 变长元组）与中英双语 API 参考文档。
- **桌面工作台双语、多缩放比例与无障碍对比度全面打磨**：针对深浅双主题、中英双语及 `100%`–`160%` 缩放比例系统优化 Quick Open（支持 TypeScript/Markdown/JSON 语法符号与 URL/指针交互）、Git 差异审阅、Markdown/CSV/XLSX/DOCX/PDF/HTML/SVG/Mermaid/Cytoscape 预览器、任务看板、邮箱、定时任务、服务商与技能市场设置及分屏终端，并修复 10 个表面样式表中的 43 处设计 Token 与层级规范违例。

#### 修复

- **核心运行时、恢复与并发稳定性**：修复冷重启后的后台子代理/权限/阶段中断恢复、项目元数据刷新死锁、并发删除项目/会话/使命的 409/410 收敛与服务端推送事件（SSE）退隐、LSP 与 TypeScript 工作区诊断阻塞事件循环导致的跨项目卡顿、记忆整理退避与跨项目租约隔离、压缩零缩减终态误报错误、Shell 与工作树回退补丁归属以及只读 HTTP/CLI/ACP 路径误创建幽灵项目注册等后端根因缺陷。
- **渠道、MCP、ACP、技能与命令行边界**：修复通道附件 RFC 9110 媒体类型与入站校验、MCP 连通性实时探测与冷连接作用域工具目录重准备、ACP 已归档会话保护/0 字节可选体/基础模型变体清除与会话级 MCP 隔离、跨项目技能与 Mission Skill 冲突及严格 Base64/ZIP 校验，以及 CLI 布尔选项、重复标志、`pr` 编号与非交互退出码诊断问题。
- **桌面界面交互、焦点与窄分屏布局**：修复各类弹窗、命令面板、模型选择器、目录与日期选择器、差异检视、编辑器、终端、邮箱与任务面板中的焦点丢失、焦点陷阱与 `Escape` 回焦异常；消除窄/短分屏下侧聊、CSV、XLSX、DOCX、PDF、Markdown、时间轴与隔离浏览器预览的裁切、重叠与 0px 塌缩，并抑制离线重连期间的误报控制台错误与响应式状态泄漏。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.16 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- Starting with 0.3.16, macOS desktop installers use unified Hardened Runtime signing and require **macOS 13.0 (Ventura) or later**.
- Upgrading from 0.3.15 or an earlier OCV2 release automatically backs up your database and applies non-destructive OCV2 v38–v44 migrations (adding targeted worker cancellation outcomes on dispatch settlement, project/session deletion reference and sparse protocol event indexes, peer-change retirement for physically deleted project generations, QuickNote optimistic concurrency revisions, owning parent ToolPart identity on nested permission requests, dispatched Mission draft creation receipts on snapshot import, and persistent physical provider activity attempt ordinals across retries and recovery). All existing sessions, tasks, provider configurations, and artifacts are preserved with no manual cleanup required.

#### Added

- **Scope-Aware Security Preset, Sandbox & Network Controls**: Added bilingual Settings controls for security presets, workspace sandbox boundaries, and network egress policies, alongside preview comparisons, computer/capability readiness diagnostics, context provenance and partial context telemetry, welcome recovery, and the `opencorvus skill list` CLI subcommand.
- **Attachment Deletion Conflict Guards & Operator-Authenticated Publications**: Added `attachment.delete` with active reference conflict protection, operator authentication on publication reads, merged-branch cleanup, and typed terminal launch receipts.
- **Offline 3D Model Decoders & Side Chat Enhancements**: Self-hosted `model-viewer` Draco and Basis decoders for offline 3D rendering, added Side Chat slash command completion, and introduced a 12-color theme-aware chart palette.

#### Changed

- **Native Packaging, Security Policy & Built-in Expert Squad Updates**: Unified macOS Hardened Runtime signing with a macOS 13.0 minimum version, tightened default CORS and stream origin policies, deduplicated packaged Playwright dependencies into root `node_modules`, consolidated the native `New Chat` menu by retiring the redundant `Quick Chat` item, and updated the built-in `squad-sdk` Expert Squad to revision `2026.12.28.2`.
- **Multi-Agent Contract Convergence & OpenAPI / SDK / Bilingual Docs Parity**: Replaced hardcoded Completion Decision acceptance UI and contracts with canonical Delivery Slice and Requirement facts; enforced preview tokens on destructive rewinds; unified event-schedule views, lifecycle, and RFC 5545 recurrence validation; separated live MCP App interactions from immutable assistant publications; bound worktree, fork, and idempotent session IDs to project generations while extracting `BusyError` to preserve zero module cycles; and synchronized the 487-operation OpenAPI specification, JavaScript SDK (with Unicode `x-opencorvus-directory` header hoisting, HTTP-method-scoped binary blob responses, `mergeHeaders` preservation across all 245 operations, and OpenAPI 3.1 `prefixItems` variadic tuples), and bilingual API reference docs.
- **Desktop Workbench Bilingual, Multi-Zoom & Accessibility Polish**: Refined Quick Open (syntax-aware TypeScript/Markdown/JSON symbols and URL/pointer handling), Git Diff Review, Markdown/CSV/XLSX/DOCX/PDF/HTML/SVG/Mermaid/Cytoscape previewers, Mission Board, Mailbox, Scheduled Automations, Provider & Skill Market settings, and split terminals across dark/light themes, EN/ZH locales, and `100%`–`160%` zoom, resolving 43 CSS design-token, typography, z-index, and spacing violations across 10 surface stylesheets.

#### Fixed

- **Core Runtime, Recovery & Concurrency Stability**: Fixed cold-restart subagent, permission, and phase-bearing interruption recovery; project metadata refresh deadlocks; concurrent project/session/mission deletion 409/410 convergence and SSE stream retirement; cross-project stalls caused by synchronous LSP/TypeScript diagnostic loops; memory organizer retry backoff and lease isolation; compaction `no_reduction` error misclassification; shell/worktree rewind patch attribution; and ghost project registration across read-only HTTP, CLI, and ACP paths.
- **Channels, MCP, ACP, Skills & CLI Hardening**: Fixed RFC 9110 channel attachment media-type and ingress validation; live MCP connect probing and cold-start scoped tool catalog re-preparation; ACP archived-session guards, 0-byte optional-body routes, base-model variant clearing, and session-scoped MCP isolation; cross-project Skill/Mission Skill collisions and strict Base64/ZIP validation; and strict CLI boolean, duplicate-flag, PR-number, and non-TTY exit-code diagnostics.
- **Desktop UI Interaction, Focus & Narrow Split-Pane Resilience**: Fixed focus traps, focus drops, and `Escape` return-focus regressions across dialogs, Command Palette, Model Selector, pickers, Git Review, editors, terminals, Mailbox, and Mission panels; eliminated narrow/short split-pane clipping, overlap, and 0px collapses across Side Chat, CSV, XLSX, DOCX, PDF, Markdown, Timeline, and isolated Browser Preview; and eliminated offline/reconnect console error noise and reactive state leaks.

## 0.3.15 - 2026-12-28

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.15 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 从 0.3.14 或更早的第二代数据库（OCV2）版本升级时，应用会自动备份原库并执行非破坏性 OCV2 v36–v37 自动升级（为定时任务运行回执补充可逆的 `target_archived` 归档处置并收敛历史侧聊继承消息引用，同时加固 `memory_chunk` 复合外键完整性并新增不可变的渠道投递拒收记录表 `channel_delivery_rejection`），原有会话、任务、模型配置与产物全部保留，无需手动清理数据。

#### 调整

- **记忆整理自动复用对话模型并保持内部等待态静默**：统一项目记忆（`MEMORY.MD`）、跨会话执行过程摘要（rollout）、全局个人偏好与欢迎建议的模型解析链，在未配置顶层默认模型时自动复用当前会话、角色或消息已选定的可运行对话模型并消除旧会话队头阻塞；全项目确实尚未配置任何可用模型时仅在后台静默等待并于配置变更后自动恢复，不再向界面弹出误导性的“缺少整理记忆模型”警告横幅或注入助手提示词。
- **内置专家团规范与运行时并发/边界加固（Slices CG–CR & Audit Batch 2–5）**：同步修订 `advanced`、`dynamic`、`research-studio` 与 `squad-sdk` 四个内置专家团的编排提示词、技能与报告 Schema（发布修订号推进至 `2026.12.28.1`）；在后端实施单任务并行度预算控制、项目被动只读注册边界收口、专家团密钥分类防升迁保护、不可变侧聊继承前缀、压缩上下文取消保全、任务保留边界与严格分页/查询/JSON 重复键校验，并同步刷新 OpenAPI 契约、JavaScript SDK 与双语接口文档。
- **桌面工作台预览、缩放与焦点交互全面打磨**：改进图表直出 PNG 与 Vega 键盘高亮遍历、Cytoscape 关系图标签边界与暗色同心选区环、HTML 预览同文档锚点导航与实时草稿指示、无尺寸属性 `viewBox` SVG 预览、Mermaid 不透明边标签底衬、嵌入式与分栏 CSV 粘性翻页及单一滚动容器、Univer 电子表格渲染生命周期门控、110% 窄分栏编辑器查找替换布局、运行中多步任务归档确认、统一设置草稿保留与中文专家团错误提示，以及全表面弹窗/队列/终端/邮箱/任务列表的键盘焦点恢复与重名消歧。

#### 修复

- 修复已有对话模型但未单独设置顶层 `config.model` 时后台记忆整理报错并向用户暴露 `memory.notice_unavailable` 横幅的问题，以及对尚未注册的项目目录被动读取 `GET /experimental/project-memory` 触发外键约束返回 HTTP 500 的问题。
- 修复冷恢复权限中止/归档收敛异常、工作树与分支副本回放/删除/脏状态提示遗漏、压缩快照空库恢复 `orderKey` 异常、已删除会话或任务的跨进程服务端推送事件（SSE）重复广播与流未终止、连续目标预算守卫缺口、文件重定位 409 与精确替换偏移，以及技能挂载表面诊断和自动发现模型计数偏差等后端根因缺陷。
- 修复 Git 全量差异读取在 `TextDiffView` 中触发响应式递归、队列/多步任务/邮箱/定时任务/已安装技能面板的焦点丢失或误触发、模型服务商展开卡片按 `Escape` 未回退至搜索框、折叠/展开代码编辑器及文档引用后光标与滚动位置跳变等前端交互缺陷。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.15 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- Upgrading from 0.3.14 or an earlier OCV2 release automatically backs up your database and applies non-destructive OCV2 v36–v37 migrations (extending scheduled automation run receipts with reversible `target_archived` dispositions, reconciling historical side-chat inherited message references, hardening `memory_chunk` composite foreign-key ownership integrity, and adding the immutable `channel_delivery_rejection` audit table). All existing sessions, tasks, provider configurations, and artifacts are preserved with no manual cleanup required.

#### Changed

- **Unified Conversation-Model Resolution & Quiet Memory Organizer Unavailability**: Unified model resolution across Project `MEMORY.MD`, session rollout extraction, global personal preferences, and welcome suggestions so memory organizers automatically reuse runnable session, role, or per-message conversation models without head-of-line blocking when top-level `config.model` is unset; genuine missing-model states now wait silently in the background and resume on configuration changes instead of surfacing misleading user banners or injecting warnings into assistant prompts.
- **Built-in Expert Squad Revisions & Runtime Boundary Hardening (Slices CG–CR & Audit Batch 2–5)**: Updated orchestration prompts, skills, and report schemas across the four built-in Expert Squads (`advanced`, `dynamic`, `research-studio`, `squad-sdk`, stamped to revision `2026.12.28.1`); enforced per-Task parallelism budgets, read-only project registration boundaries, Expert Squad secret-classification safeguards, immutable side-chat inherited prefixes, cancellation-safe compaction context preservation, retention boundaries, and strict paging/query/duplicate-JSON-key validation, synchronized with OpenAPI, the JavaScript SDK, and bilingual API reference docs.
- **Workbench Previewers, Compact Layouts & Keyboard Focus Polish**: Improved direct chart PNG blob export and Vega keyboard frame traversal, Cytoscape label bounds and dark concentric selection rings, same-document HTML preview anchor navigation and live draft indicators, `viewBox`-only SVG previews, opaque Mermaid edge-label backing, sticky compact CSV pagination with a single scroll owner, Univer spreadsheet rendered-lifecycle gating, narrow split-editor find/replace layout, running-Mission archive confirmation, unified Settings draft retention and localized Chinese squad manifest errors, and keyboard focus handoffs and duplicate-name disambiguation across dialogs, docks, terminals, Mailbox, and Mission lists.

#### Fixed

- Fixed background memory organization failing with `MissingModelConfigError` and surfacing the `memory.notice_unavailable` warning banner when a runnable conversation model was already selected without top-level `config.model`, and fixed passive `GET /experimental/project-memory` reads on unregistered project directories returning HTTP 500 due to a foreign-key write.
- Fixed cold-recovered permission stop/archive convergence, worktree/fork replay and dirty-deletion guidance, empty-store compacted snapshot `orderKey` restoration, duplicate cross-process deletion Server-Sent Events (SSE) and unterminated deleted-task streams, continuous-goal budget guards, file relocation 409 and exact replacement offsets, skill surface diagnostics, and discovered provider model count parity.
- Fixed reactive recursion in `TextDiffView` full-version Git diff loading, focus drops across QueueDock, Mission, Mailbox, Scheduled Automations, and Installed Skills panels, expanded Provider cards failing to return to search on `Escape`, and caret/scroll jumps when collapsing code editors or returning from expanded document quotes.

## 0.3.14 - 2026-12-28

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.14 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- `0.3.13` 发布尝试在 macOS Intel 打包阶段因系统 SQLite 3.43 外键校验语法不兼容未公开上线，已由本版本完整接替；从 0.3.12 或更早的第二代数据库（OCV2）版本直接升级到 0.3.14 时，应用会自动备份原库并执行全部非破坏性 OCV2 v29–v35 自动升级，原有会话、任务、模型配置与产物全部保留，无需手动清理数据。

#### 调整

- **桌面工作台交互与窄屏体验深化（Slices CE–CF）**：改进定时任务标题换行与未保存专家团关闭拦截、优化选择器焦点移交与快速打开（Quick Open）`Alt+Enter` 行为、完善专家团导入错误摘要与自进化详情展开、补齐收件箱/终端/产物空间焦点恢复、交互提问输入、差异视图平移/分屏及窄屏电子表格行显露与翻页体验。
- **产物空间大对话引用与表格检视器视口保护**：扩大超长对话在产物空间中的交付引用检索窗口，并在表格检视器中稳定保留当前行视口位置。

#### 修复

- 修复 macOS Intel 系统自带 SQLite 3.43 不支持 `group_concat(... ORDER BY ...)` 导致 `darwin-x64` 构建前数据库外键映射校验失败的问题，改为全 SQLite 版本通用的排序与内存分组校验。
- 修复专家团确定性 ZIP 归档（`ExpertSquadArchive.createDeterministicZip`）在本地时区与 UTC 之间写入不同 MS-DOS 时间的跨时区哈希漂移，并同步更新官网专家团市场静态分发目录摘要。
- 修复发布校验与跨平台测试在 Linux / Windows 下的边界问题（包括跨平台 `bash`/`git` 调度测试与 SDK 打包清理测试的顶层目录约束），并保持官网部署与生产服务器已安装的根备份脚本契约对齐。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.14 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- The `0.3.13` release attempt remained unpublished after macOS Intel packaging hit a system SQLite 3.43 foreign-key check syntax incompatibility and is superseded by this release. Upgrading directly from 0.3.12 or an earlier OCV2 release automatically backs up your database and applies all non-destructive OCV2 v29–v35 migrations with no manual cleanup required.

#### Changed

- **Workbench Interaction & Narrow-Viewport Polish (Slices CE–CF)**: Improved scheduled automation header wrapping, unsaved Expert Squad close guards, picker focus handoffs, Quick Open `Alt+Enter` handling, manifest import error summaries, RSI operation disclosures, inbox/terminal/Artifact Space focus restoration, question input handling, diff pan/split behavior, and narrow workbook reveal and paging.
- **Large-Conversation Artifact Quoting & Table Viewport Stability**: Extended Artifact Space quote delivery windows for large conversations and preserved the active row viewport inside the Table Inspector.

#### Fixed

- Fixed macOS Intel (`darwin-x64`) packaging failing on Apple's system SQLite 3.43 due to unsupported `group_concat(... ORDER BY ...)` syntax in the database foreign-key mapping check by sorting in SQL and grouping composite columns portably in JavaScript.
- Fixed timezone-dependent MS-DOS header timestamps in `ExpertSquadArchive.createDeterministicZip` by binding canonical UTC date components across all host timezones, and refreshed the website Expert Squad static distribution catalog digest.
- Fixed cross-platform CI release-dispatch bash/git path resolution and SDK cleanup test package directory constraints, and kept the website candidate backup script aligned with the installed production root contract.

## 0.3.13 - 2026-12-28

### zh-CN

#### 升级前请读

- 本版本在发布流水线（`52227873165`）的 macOS Intel 打包阶段因系统 SQLite 3.43 语法不兼容中止，未公开上线安装包或推进桌面更新通道，完整变更已合并由 `0.3.14` 正式发布。
- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.13 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 从 0.3.12 或更早的第二代数据库（OCV2）版本升级时，应用会自动备份原库并执行非破坏性 OCV2 v29–v35 自动升级（涵盖产物空间结构化副标题指标与变更日志、技能基线载荷规范化、事件策略拦截终态回执、引擎产物媒体类型排序规范化、模型用量事件项目与活动步骤归属回填，以及已中止/失败未计量请求持久化与服务商/模型/智能体维度回填），原有会话、任务、模型配置与产物全部保留，无需手动清理数据。

#### 新增

- **产物空间（Artifact Space）结构化指标与直链导航**：新增结构化副标题指标（`subtitle_metrics_json`）与变更 revision 日志（`artifact_space_change`），支持完整 URL 状态持久化、前进/后退历史导航与直连网络态提示，并收紧任务产物定位器与独立会话归档一致性。
- **Jupyter 预览、整表复制与多格式图表导出**：新增原生 Jupyter Notebook（`.ipynb`）预览支持、CSV 表格一键整表复制、统一图表多格式下载导出以及全局消息搜索与统一快捷键。
- **模型用量多维归属与未计量尝试透明统计**：用量事件新增持久化 `project_id`、`provider_activity_id` 与 `step_ordinal` 归属索引并自动回填历史记录（OCV2 v33/v35），同时新增未计量尝试表（`provider_unmeasured_attempt`，OCV2 v34/v35）透明记录已中止与失败的模型请求及其服务商/模型/智能体维度，配合桌面端用量页响应卡片呈现。
- **JavaScript SDK（`@opencorvus-ai/sdk`）二进制下载与跨项目隔离增强**：基于 OpenAPI `format: "binary"` 自动推导 `parseAs: "blob"` 解码并透传二进制请求体，同步为全部 16 个 Task 读取端点透传 `?directory=` 跨项目作用域参数，对齐全量 483 个接口的双语 OpenAPI 参考文档。

#### 调整

- **核心运行时与多代理权威收敛**：全面收口公共会话对 Task 根会话与 Mission 会话的修改、归档与中止权威边界（统一返回 409 冲突）；将归档状态冻结校验前置至模型/附件预检之前；为任务/使命/草稿/唤醒路由统一 `x-opencorvus-request-id` 请求幂等键校验；加固未决权限期间的收件箱唤醒守卫、崩溃安全推理草稿检查点、僵尸待机工作器回收及工作树项目态 MCP 绑定与快照暂存保护。
- **终端、Rust 监管器与命令行加固**：增强 Windows ConPTY 终端启动期输入缓冲与预提示符捕获；统一 Rust 桌面监管器与 Tauri 伴生进程的 IPv6 / 随机端口绑定、进程存活检测与升级防死锁逻辑；隔离每进程开发日志并收紧命令行（CLI）布尔/JSON 解析与错误输出契约。
- **桌面界面层级、窄屏适配与键盘无障碍优化**：将自进化（RSI）演进气泡重锚至聊天顶栏下方右上角并提供会话级非破坏性关闭按钮，同时在斜杠/引用菜单激活时提升输入区层级防遮挡；优化窄视口（`410px`–`560px`）下的任务看板、模型用量 2 列堆叠卡片、专家团详情、任务技能调用、Markdown 双栏分屏、表格工具栏与左下角提醒避让；全表面补齐模态框、MCP 表单、新建任务、模型选择器、Git 差异/丢弃抽屉、电子表格公式栏、演示文稿与时间轴的键盘焦点恢复与输入法组合（IME）守卫。

#### 修复

- 修复 Question、Provider、技能挂载与 MCP 运行时字典在保留属性名（如 `toString`、`constructor`、`__proto__`）上发生的原型链查找异常，并为 `/skill/mount*` 路由补齐专家团标识校验；修复已删除 Mission 唤醒泄漏墓碑内部会话 ID 的问题，以及产物空间读取查询被误做凭据脱敏改写和忽略空字节过滤的问题。
- 修复自定义模型发现、压缩错误/模型校验、受保护记忆 403 契约、工作树分叉产物引用重绑、Git 回退回执按 patch 分片归属、崩溃恢复未闭合文本/推理分片与跨目录文件改写偏移等高危后端缺陷。
- 修复 MCP 连接卡片因 `<Show>` 布尔强转导致原始上游错误详情无法展开、未改动编辑草稿按 `Escape` 残留、属性删行焦点丢失、模型选择器连按三次 `Escape` 才能关闭且分组头不吸顶、Univer 电子表格被动抢占焦点、非活跃标签与弹窗延迟触发 LSP 悬浮提示、停靠栏标签在 300px 附近换行抖动以及自动生成 SDK 文件的格式漂移问题。

### en-US

#### Before upgrading

- This release attempt stopped during macOS Intel packaging in workflow run `52227873165` due to a system SQLite 3.43 syntax incompatibility and remained an unpublished draft; all changes are publicly delivered in `0.3.14`.
- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.13 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- Upgrading from 0.3.12 or an earlier OCV2 release automatically backs up your database and performs non-destructive OCV2 v29–v35 migrations (adding Artifact Space structured subtitle metrics and change revision log, canonicalizing historical skill surface baselines, extending event job fire receipts with `policy_blocked`, canonicalizing engine artifact media-type ordering, backfilling per-project and activity/step provider usage attribution while sealing open timed parts, and adding durable unmeasured provider attempt tracking with provider/model/agent dimensions). All existing sessions, tasks, provider configurations, and artifacts are preserved with no manual cleanup required.

#### Added

- **Artifact Space Structured Metrics & Navigation**: Added structured subtitle metrics (`subtitle_metrics_json`), a durable `artifact_space_change` revision log, full URL state persistence, Back/Forward history navigation, direct dashboard/network status handling, and stricter task locator and standalone archive coherence.
- **Jupyter `.ipynb` Preview, Full CSV Copy & Unified Chart Downloads**: Added native Jupyter notebook (`.ipynb`) previewing, one-click full-table CSV copy, unified multi-format chart exports, and global message search with consistent shortcuts.
- **Multi-Dimensional Usage Attribution & Unmeasured Attempt Visibility**: Added durable `project_id`, `provider_activity_id`, and `step_ordinal` attribution with automatic backfill on `provider_usage_event` (OCV2 v33/v35) and a new `provider_unmeasured_attempt` table (OCV2 v34/v35) transparently tracking aborted and failed model attempts with provider, model, and agent dimensions across Usage summaries and narrow-viewport cards.
- **JavaScript SDK (`@opencorvus-ai/sdk`) Binary & Cross-Project Parity**: Automatically derived `parseAs: "blob"` for all OpenAPI `format: "binary"` download endpoints with binary body passthrough, transmitted `?directory=` across all 16 Task record read routes, and synchronized the 483-operation bilingual OpenAPI reference documentation.

#### Changed

- **Runtime Authority & Concurrency Consolidation**: Enforced unified 409 execution authority on Task root and Mission sessions across public `/session/:id` update, archive, and abort endpoints; checked archive freeze gates ahead of model/upload validation; unified `x-opencorvus-request-id` conflict handling across task, mission, draft, and wake endpoints; and hardened inbox wake guards behind undecided permissions, crash-safe reasoning draft checkpointing, dead standby worker cleanup, and worktree project-scoped MCP binding and snapshot staging.
- **Terminal, Rust Supervisor & CLI Hardening**: Added Windows ConPTY startup input buffering and pre-prompt capture, aligned IPv6 / port-0 binding and liveness/promotion-deadlock fixes across the Rust process supervisor and Tauri sidecar, isolated per-process dev logs, and tightened CLI JSON/boolean/error output contracts.
- **Desktop Layering, Narrow-Viewport Density & Keyboard Accessibility**: Re-anchored RSI evolution bubbles to the top-right below the chat header with a non-destructive session snooze button while raising the composer above passive bubbles when slash/mention menus are active; eliminated clipping and overlap on narrow viewports (`410px`–`560px`) across Mission Board, Usage Models (2-column stacked metric cards), Expert Squad detail, Mission Skills, Markdown split view, table toolbars, and bottom-left notice clearance; and unified focus restoration and IME guards across dialogs, MCP forms, Mission Create/Draft, Model Selector, Git diff/discard drawers, Spreadsheet formula bars, Presentations, and Timelines.

#### Fixed

- Fixed prototype-chain lookup crashes on reserved property keys (`toString`, `constructor`, `__proto__`) across Question, Provider, Skill Mount, and MCP runtime dictionaries, added `ExpertSquadIDSchema` validation to `/skill/mount*`, prevented tombstoned internal session IDs from leaking on deleted Mission wakes, and removed credential redaction from read-side Artifact Space search while short-circuiting NUL-byte queries.
- Fixed backend edge cases across compaction error/model validation, protected memory 403 contracts, forked artifact tool-result rebinding, patch-keyed Git rewind receipts, crash-recovered open text/reasoning parts, and CRLF/indented patch offsets.
- Fixed hidden MCP raw error details caused by `<Show>` boolean coercion, untouched MCP edit drafts persisting on `Escape`, focus loss when deleting MCP property rows, the 3-Escape Model Selector trap and non-sticky provider headers, passive Univer spreadsheet focus theft, delayed LSP hovers leaking onto inactive tabs/dialogs, 300px dock-tab wrap oscillation, and generated SDK formatting drift.

## 0.3.12 - 2026-12-26

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.12 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 从 0.3.11 或更早的第二代数据库（OCV2）版本升级时，应用会自动备份原库并执行非破坏性 OCV2 v28 升级（新增 Artifact Space 产物聚合索引表、用户置顶表与 FTS5 全文检索索引，并自动无损回填历史会话与任务中的全部有效产物），原有会话、任务、模型配置与产物全部保留，无需手动清理数据。

#### 新增

- 新增一级主工作面 **Artifact Space（产物空间）**（支持侧栏「产物空间」入口与 `?surface=space` 深链恢复），跨项目、跨会话统一聚合展示所有生成产物：自动合并 `work_artifact_deliver` 交付的 Office 预览、可编辑原件与封面缩略图，涵盖全部 20 种交互式渲染器（含 `mcp-app@1`）、任务快照资源及助手生成文件，并将浏览器/桌面自动截图独立分流避免主画廊刷屏。
- 产物空间提供画廊/列表双视图切换、多维筛选（全部项目/指定项目、9 大品类、置顶、含已归档、含分支副本）、中英文与非 ASCII 全文检索、最新/更新/名称复合游标分页（「加载更多」）、可展开详情检视器、置顶收藏、下载可编辑原件、一键跳转回源对话/任务/Mission（子代理产物自动联动展开右侧成员会话抽屉）以及「引用到对话继续迭代」，并在右侧停靠栏「交付物」提供快捷入口；底层复用 `/work-ledger/events` 服务端推送事件（SSE）实现跨端增删改与置顶实时同步。
- 全链路新增 **推理强度（Reasoning Effort / `variant`）** 配置与界面：支持在设置页「常规」配置全局默认推理强度，并在 Chat、Work、Mission 与 Task 输入框直接按需切换当前模型的推理强度；同步打通后端配置、会话/任务创建与执行路由、提供商协议变换、Tauri 原生设置持久化及 OpenAPI / SDK 契约。

#### 调整

- 将「技能与专家团（Skills & Squads）」选择器收归输入框 `+` 菜单，精简输入工具栏视觉干扰并保持行内引用体验一致。
- 采用「方向 A」黑白建筑层级配色与信号蓝活跃态体系：降低工具执行过程态的视觉噪音、强化失败摘要的真实可读性，并在折叠态工具行移除冗余外挂来源串、统一来源行排版；同时使左下角通知托盘自适应侧栏宽度。
- 为分段控件、下拉/组合框与勾选/开关控件补齐只读态（`data-readonly`）统一视觉反馈与禁用光标，并统一文档内查找（`Ctrl/Cmd+F`、`F3`、`Enter`/`Shift+Enter`）与 `Escape` 键盘交互守卫。

#### 修复

- 修复冷启动时持久化的过期 `workspaceTaskID` 触发 `WorkspaceLocationError` 的启动故障，支持自动自愈并在同项目切换与任务删除时及时清理失效任务指针。
- 系统性加固叠加层（Overlay）跨预览器、浏览器停靠栏、交互产物、文件差异、Git 提交、快速打开（Quick Open）、LSP 诊断、任务追踪（Trace）、配置写回与对话框表面的异步取消（`AbortSignal`）透传、权限代次退场守卫、连接态 DOM 焦点恢复与未处理 Promise 收敛，并清理已结束的权限/提问弹窗忽略记录，防止切页、卸载或外部删除会话后出现幽灵状态与陈旧错误覆盖。
- 修复产物空间在软删除任务/会话、物理删除会话、删除单个文件 `Part` 或消息、更新 Engine Artifact 资源、会话分支复制与非 ASCII 名称排序分页中的边界一致性问题，确保多页加载后刷新不截断且失效检视器自动关闭。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.12 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- Upgrading from 0.3.11 or an earlier OCV2 release automatically backs up your database and performs a non-destructive OCV2 v28 migration (adding Artifact Space aggregation index, pin, and FTS5 full-text search tables and automatically backfilling existing session and task artifacts). All existing sessions, tasks, provider configurations, and artifacts are preserved with no manual cleanup required.

#### Added

- Added the top-level **Artifact Space** workspace surface (accessible from the primary sidebar and restorable via `?surface=space` deep links) aggregating generated deliverables across registered projects, sessions, subagents, side chats, Missions, and Tasks: merges `work_artifact_deliver` Office previews, editable source downloads, and cover thumbnails into single entries, indexes all 20 interactive renderers (including `mcp-app@1`), Task snapshot resources, and assistant-created files, and separates browser/desktop screenshots into their own filter tab.
- Added Gallery/List view switching, multi-facet filtering (project, 9 categories, pinned, archived, fork copies), bilingual full-text search, compound cursor pagination ("Load more"), an expandable Inspector reusing native artifact/Office/file previewers, pinning, source downloads, one-click navigation back to the originating conversation, Mission, or Task (automatically opening the right-dock subagent drawer for child artifacts), "Quote in chat to continue", a Right Dock Deliveries shortcut, and live Server-Sent Events (SSE) synchronization over `/work-ledger/events`.
- Added end-to-end **Reasoning Effort (`variant`)** configuration and UI: configure a global default in Settings → General and override per-model reasoning effort directly from the composer across Chat, Work, Mission, and Task flows, wired through backend configuration, execution routes, provider protocol transforms, Tauri native settings persistence, and regenerated OpenAPI / SDK contracts.

#### Changed

- Moved the **Skills & Squads** selector into the composer `+` menu to declutter the composer toolbar while keeping inline reference selection intact.
- Applied Direction A monochrome hierarchy with signal-blue active accents, quieter tool process colors, and truthful failure summaries; hid trailing `SourceParts` on collapsed tool rows with cleaner source row layout, and sized the bottom-left rail notice tray to follow the sidebar column width.
- Added consistent read-only (`data-readonly`) visual states across segmented, select, combobox, checkbox, switch, and radio controls, and unified document-find and `Escape` / IME keyboard guards.

#### Fixed

- Fixed cold-start `WorkspaceLocationError` caused by stale persisted `workspaceTaskID` pointers by self-healing invalid pointers on startup and clearing task pointers across same-project navigation and deletion.
- Hardened Overlay async `AbortSignal` forwarding, retired-authority error guards, connected-DOM focus restoration, unhandled promise convergence, and interaction-dialog dismissal pruning across previewers, the browser dock, artifacts, diff/VCS commit flows, Quick Open, LSP diagnostics, task trace, config/MCP/skill services, and conversation/Mission surfaces.
- Fixed Artifact Space edge cases across soft-deleted tasks/sessions, physical session deletion, `Session.removePart`/`Session.removeMessage` cleanup, Engine Artifact resource reconciliation, session fork `work_office` metadata parity, non-ASCII Unicode `sort="name"` cursor pagination, multi-page reload window preservation, and automatic closure of ghost Inspectors when an artifact's source is deleted externally.

## 0.3.11 - 2026-12-25

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.11 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 从 0.3.10 或更早的第二代数据库（OCV2）版本升级时，应用会自动备份原库并执行非破坏性 OCV2 v27 升级（新增自进化操作回执序列并自动清理过时触发器与重建派生索引），原有会话、任务、模型配置与产物全部保留，无需手动清理数据。

#### 新增

- 设置页「模型服务商」为自定义模型新增独立的「最大输入（`limit.input`）」编辑项，与「上下文长度（`limit.context`）」「最大输出（`limit.output`）」三列并行配置、校验、单独清除与补丁保存，并在上下文预算与悬浮状态栏中精确计算可用容量。
- 新增页面级原生免插件直连桥接（Native CDP Bridge），在复用 Chrome / Edge 144+ 已登录标签页时自动过滤冻结或休眠标签页，防止握手阻塞；右侧「浏览器」停靠栏改为按需展示并统一实时连接视图。
- 技能发现接口与「已安装技能」面板新增 9 类结构化告警元数据与 `remote`/`external` 来源标记；桌面启动恢复页为 `DATABASE_ARCHIVE_PENDING` 新增中英双语专用引导，清晰区分待续恢复日志与已保存备份目录。
- 浏览器插件状态投影完整接入后端 7 态端口同步契约（`pending`、`synced`、`mismatch`、`superseded`、`failed`、`not_installed`、`unpaired`），在设置页、安装提示与停靠栏提供一致的双语恢复引导。

#### 调整

- 全面加固核心运行时与并发可靠性：收口提示词执行、待机唤醒、上下文压缩、调度器事务时钟租约、任务事件重放水位（任务水合携带配对 `lastLiveSequence` 与 `liveEpoch`）、受限令牌沙箱与持久终端生命周期；同步更新 OpenAPI 与支持标准流式服务端推送事件（SSE）的 JavaScript SDK。
- 优化桌面端交互与本地化一致性：为终端、搜索框、表单与对话框补齐输入法组合（IME）守卫及焦点归属恢复，为无边框编辑器控件补齐清晰的键盘聚焦态（`focus-visible`）；统一复数计数权威与实时语言切换反馈，跨窗口工作台账未读水位按服务与账号身份单调合并；改进官网落地页底部行动区默认可见性、首屏章节无障碍状态及架构探索器对比度与标签排版。
- 加固 Rust 桌面监管器、原生预览地址内部主机名校验（与共享 `transport-protocol` 校验对齐）、原生服务实例代次（`occurrenceId`）校验、桌面更新下载进度代次归属与本地连接凭据保护。

#### 修复

- 修复数据库升级重建派生索引前未先清理过时触发器可能导致的校验受阻，修正 FTS5 全文检索表物理所有权与 `--rebuild-fts` 准入，以及项目身份收敛与删除后 `memory_fts` 归属漂移和同名重建项目误继承旧定时任务的问题。
- 修复快速切换项目时浏览器模式写入串写到错误项目及静默吞错的问题、原生预览首次挂载提交非法内部地址后地址栏锁死的问题、瞬态状态探测失败误断开活跃浏览器连接的问题、模型发现将 `limit.input` 误折入 `limit.context` 的问题，以及流式模型路由覆写调用方每请求选项（如原生压缩 `store` / `compactionTrigger`）和延迟冻结请求上下文的竞态。
- 修复 Mission 关闭遗留已入队未回复调度唤醒、配置反转误重放过期目标、MCP 刷新取消后仍轮询及共享应用事件流重连绑定已退役首产物、持久终端容量驱逐忽略已关闭会话、文件编辑格式化回滚误覆盖外部写入、混合换行精确替换偏移、工作树回收忽略本地被忽略用户文件，以及自进化跨页签已结算快照过期与取消操作 ID 漂移等问题。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.11 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- Upgrading from 0.3.10 or an earlier OCV2 release automatically backs up your database and performs a non-destructive OCV2 v27 migration (adding self-evolution operation receipt revisions and clearing stale triggers before rebuilding derived indexes). All existing sessions, tasks, provider configurations, and artifacts are preserved with no manual cleanup required.

#### Added

- Added an independent **Max input (`limit.input`)** field alongside **Context window (`limit.context`)** and **Max output (`limit.output`)** in Settings → Providers for custom models, supporting independent editing, validation, clearing, patch-only saves, and accurate context-budget calculations across discovery and the Floating Status HUD.
- Added a filtering page-level Native CDP Bridge for Chrome / Edge 144+ Native Connect that bypasses frozen or sleeping tabs to prevent attach deadlocks, paired with a streamlined on-demand Browser right dock.
- Added structured discovery warning metadata (9 warning kinds plus `remote` and `external` provenance) in the Skill discovery API and Installed Skills UI, and added dedicated bilingual `DATABASE_ARCHIVE_PENDING` startup recovery copy distinguishing pending archive journals from saved backup directories.
- Wired all seven backend browser-extension `portSync` states (`pending`, `synced`, `mismatch`, `superseded`, `failed`, `not_installed`, `unpaired`) into localized setup and recovery guidance across Settings, prompts, and the right dock.

#### Changed

- Hardened core runtime concurrency and ownership across prompt execution, standby wakes, context compaction, transactional scheduler leases, paired task hydration watermarks (`lastLiveSequence` / `liveEpoch`), restricted-token sandboxes, and persistent shells; regenerated OpenAPI and the WHATWG-streaming JavaScript SDK with strict typing across all runtime and script trees.
- Improved desktop interaction quality and bilingual consistency: added IME composition guards and generation-aware focus restoration across terminal, search, forms, and dialogs; added consistent `focus-visible` states on borderless editor controls; unified plural count interpolation and reactive locale switching; made cross-window Work Ledger unread watermarks monotonic per server/account identity; and improved website landing CTA default visibility, chapter accessibility (`aria-current`), and architecture explorer contrast.
- Hardened the Rust desktop supervisor, shared native preview internal-host validation (`transport-protocol`), required native server `occurrenceId` verification, download-occurrence ownership for desktop update progress, and local connection credential handling.

#### Fixed

- Fixed database migrations failing to drop stale triggers before rebuilding derived indexes, aligned FTS5 table physical ownership and `--rebuild-fts` admission, synchronized `memory_fts` across project convergence and deletion with canonical ownership checks, and retired deleted projects' automations so recreated project IDs cannot inherit old schedules.
- Fixed browser-mode updates leaking across project switches with suppressed errors, native preview address bars remaining stuck after rejected initial mounts, transient status failures disconnecting live browser sessions, custom model discovery collapsing `limit.input` into `limit.context`, and streaming language route resolution overwriting per-request model options (such as native compaction `store` / `compactionTrigger`) or snapshotting request context after awaiting route resolution.
- Fixed Mission closure leaving committed unanswered scheduler wakes stranded, config reversals replaying superseded peer targets, cancelled MCP auth refresh waiters continuing to poll, shared MCP App streams pinning reconnects to a retired first artifact, persistent shell capacity eviction skipping closed shells, file-mutation formatter rollbacks clobbering external writes, mixed-newline exact replacement offsets, worktree garbage collection ignoring user-owned ignored files, and stale settled RSI snapshots or drifting cancel operation IDs across tabs.

## 0.3.10 - 2026-12-24

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.10 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 从 0.3.9 或更早的第二代数据库（OCV2）版本升级时，原有会话、任务、模型配置与产物全部保留，无需手动清理数据。

#### 新增

- 设置页「模型服务商」支持为自定义模型直接配置与编辑上下文长度（`limit.context`）和最大输出上限（`limit.output`），提供正整数校验与补丁式保存（保留未触及的 `limit.input` 与其他扩展字段）。
- 模型发现接口（`/models`）新增对上游网关已声明上限元数据的自动提取，兼容 OpenAI 兼容端点与 Google Gemini 返回的上下文与最大输出字段，并在设置页点击「发现模型」时自动回填当前为空的模型上限字段（不覆盖用户已手填或已保存的值）。

#### 调整

- 统一设置页、任务技能、专家团市场、归档与定时任务面板的卡片平面样式与选中筛选/页签边框对比度，去除服务商密钥输入区冗余嵌套边框，并拓宽左下角外部 MCP 提示行布局。
- 优化任务看板顶栏的响应式排布，将「列表 / 看板」切换与刷新按钮收归独立操作组，并增强新建任务弹窗中工作类型分段控件的边框与分隔线辨识度。
- 修正右侧工具栏空状态标题（区分「打开工具」与「已打开的工具」），同步更新任务验收说明与 Multica 专家团导入确认弹窗的本地化表述。

#### 修复

- 修复自定义模型显式配置大于 `64,000` 的输出上限（如 `128,000`）时仍被客户端硬截断至 `64,000` 的问题，以及未声明 `limit.output` 的非 Anthropic 自定义模型被错误发送硬编码 `max_tokens: 64000` 导致小窗口网关拒收的问题（内置目录模型与 Anthropic Messages 仍保留安全上限保护）。
- 修复任务进程恢复（`mission.process_recovery`）与调度消息唤醒恢复（`SchedulerMessageDeliveryService`）在并发恢复与关闭边界下的双主竞态：排除由活跃未答复调度唤醒接管的未完成助手记录，加入事务内提示所有权复核与有界冲突重试，并在命中恢复围栏或关闭态时平滑让渡收敛。
- 修复输入框模型选择器在未显式选中覆盖模型时，按钮提示、账号用量浮层与下拉列表高亮未对齐当前生效模型（`effectiveModel`）的问题，以及切换项目目录周期（`directoryEpoch`）后本地服务商发现状态与提示弹层未同步刷新关闭的问题。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.10 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- Upgrading from 0.3.9 or an earlier OCV2 release preserves existing sessions, tasks, provider configurations, and artifacts with no manual data cleanup required.

#### Added

- Added per-model context window (`limit.context`) and max output token (`limit.output`) editing in Settings → Providers for custom endpoints, with positive-integer validation and patch-only saves that preserve untouched `limit.input` and extra metadata.
- Extended `/models` discovery to extract declared context, input, and output token limits from OpenAI-compatible and Google Gemini gateways into `modelMetadata`, automatically filling blank limit fields on discovery without overwriting saved or user-entered values.

#### Changed

- Unified flat card surfaces and crisper active filter/tab border contrast across Settings, Mission Skills, Squad Market, Archive, and Scheduled Tasks, removed redundant nested borders around provider API key inputs, and widened external MCP rail notice items.
- Improved Mission Board toolbar responsiveness by grouping the List/Board toggle with the refresh action, and strengthened border and divider contrast on the Create Mission work-type segmented control.
- Separated the empty Right Dock launcher title from the active tools header and refined localized copy for task acceptance guidance and Multica squad imports.

#### Fixed

- Fixed explicit custom model `limit.output` values above `64,000` (such as `128,000`) being silently capped to `64,000`, and stopped sending hardcoded `max_tokens: 64000` for undeclared non-Anthropic custom models while preserving catalog caps and Anthropic Messages fallback safety.
- Fixed dual-owner recovery races between Mission process recovery and `SchedulerMessageDeliveryService`: excluded unfinished assistant messages owned by active unanswered `scheduler.message` wakes from process recovery, added bounded transactional owner/frontier conflict retries, and gracefully settled closing occurrences and recovery fences.
- Fixed the composer model selector chip title, account usage tooltip, and active option highlight not tracking the resolved `effectiveModel`, and refreshed local provider discovery and banner state across project `directoryEpoch` changes.

## 0.3.9 - 2026-12-24

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.9 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 从 0.3.8 或更早的第二代数据库（OCV2）版本升级时，原有会话、任务、配置与产物全部保留，无需手动清理数据。
- 使用 Chrome 144+ 或 Edge 144+ 的用户现在可以直接选用「原生直连（免插件）」复用已登录浏览器，无需安装插件或开启浏览器开发者模式；旧版 Chromium 浏览器或需要单标签精细暂停控制时，仍可继续使用真实浏览器插件。

#### 新增

- 新增 Chrome / Edge 144+ **原生免插件直连模式（`remote_debugging`）**：通过回环端口探活自动发现本机默认配置目录下的 `DevToolsActivePort`（不触发弹窗），直连其 WebSocket 调试通道复用已登录网页；首次连接由浏览器弹出官方「允许」确认框，断开会话仅关闭 OpenCorvus 创建的标签页，绝不关闭用户浏览器或已有网页。
- 设置页「浏览器与桌面」、左下角提醒弹层与右侧「浏览器」停靠栏新增「免插件直连（推荐）」与「浏览器插件」统一连接向导：检测到本机浏览器已开启远程调试时支持一键启用并在右侧栏实时投屏；启用成功后左下角提醒自动退场。
- 浏览器扩展安装新增本机 Chromium 浏览器自动检测与拉起接口（`POST /global/browser-extension/open-browser`），支持按 Chrome / Edge 界面差异自适应展示操作步骤与平台快捷键。

#### 调整

- 重构真实浏览器插件安装与使用体验：简化为防误操作的 3 步向导，将扩展页地址复制与第 3 步插件目录路径复制彻底隔离，扩展文件管理改为折叠高级项；服务端启动时自动将已安装插件的 `relay-config.json` 对齐至当前监听端口（保留原令牌）；打开文件夹直接高亮选中插件目录本体；扩展工具栏弹窗精简为状态开关、可操控网页列表与直达 OpenCorvus 入口。
- 改进审查与工作区叠加层体验：打开代码审查时保留当前会话作用域，环境浮层展示对话工具编辑摘要并在关闭状态下保持新鲜度刷新，模型选择器将当前活跃服务商置顶并自动滚动定位，同时统一关于页卡片表面样式、悬浮状态栏与自进化分段控件静息边框，并补齐本地模型发现认证方式的双语本地化。
- 当自定义模型未声明上下文窗口上限时，记忆整理、上下文诊断与悬浮状态栏统一回退至运行时默认上下文预算，避免用量比例显示缺失。

#### 修复

- 修复点击安装浏览器插件后因剪贴板被第 1 步覆盖、目录路径静态冻结或 Windows 目录句柄占用导致「生成的路径不存在」的问题，加入 Windows 句柄争用原地原子写入回退与写后 9 文件物理完整性核验，并修正数据保护清单中的目录名笔误。
- 修复 Windows 下旧进程编号（PID）被高权限或系统进程复用时，`OpenProcess` 权限受限导致进程归属误判为 `unknown_live` 而长期阻塞的问题，改为查询内核 `SystemProcessInformation` 活跃进程表核验线程数与精确创建时间。
- 修复 Windows 新版 Git 环境下自进化（RSI）纯对象库 `git fast-import` 因默认 `core.protectNTFS` 拒绝带引号虚拟路径的问题，以及异步钩子延迟上报故障时在已清理激活记录上触发外键约束异常未捕获的问题。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.9 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- Upgrading from 0.3.8 or an earlier OCV2 release preserves existing sessions, tasks, settings, and artifacts with no manual data cleanup required.
- Chrome 144+ and Edge 144+ users can now choose **Native Connect** (`remote_debugging`) to reuse their signed-in browser with zero plugins and no Developer mode. Older Chromium browsers—or workflows that want toolbar-level pause and single-tab borrowing—continue to work with the Real Browser Plugin.

#### Added

- Added zero-extension **Native Connect (`remote_debugging`)** for Chrome 144+ and Edge 144+: automatically detects live `DevToolsActivePort` listeners in default browser profiles via non-intrusive loopback TCP probing and connects directly over WebSocket CDP without requiring HTTP `/json/version`. Chrome shows its native Allow prompt on first attach, and disconnecting closes only tabs created by OpenCorvus while leaving the browser and existing tabs untouched.
- Unified the real-browser connection flow across Settings, the bottom-left setup notice, and the right Browser dock with a clean **Native Connect (Recommended)** vs. **Browser Plugin** switcher, automatic detection banners with one-click activation, automatic prompt retirement once active, and direct live streaming in the right dock.
- Added local Chromium browser detection and focus launching (`POST /global/browser-extension/open-browser`) to adapt setup steps, switch locations, and OS shortcuts automatically for Chrome and Edge.

#### Changed

- Rebuilt browser plugin setup into a foolproof 3-step flow that isolates extension-URL copying from final folder-path copying, collapses advanced actions (`Download .zip`, token rotation, uninstall) under a disclosure, auto-syncs `relay-config.json` to the active server port on startup while preserving the pairing token, highlights the extension folder itself when revealed in the file manager, and simplifies the extension toolbar popup with an "Open OpenCorvus" shortcut while filtering out internal browser tabs.
- Refined Overlay review, environment, and settings surfaces: preserved session scope when opening Change Review, surfaced chat tool-edit summaries and background freshness updates in the Environment popover, improved popover keyboard focus and active model scrolling/pinning, aligned About cards and resting control borders, and localized provider discovery authentication methods in both languages.
- Unified fallback to the runtime default `ContextBudget` when custom models do not declare a context window limit across memory organization, context diagnostics, and the Floating Status HUD.

#### Fixed

- Fixed "path does not exist" failures during browser plugin setup caused by clipboard clobbering, frozen data-directory paths, and Windows directory handle contention by adding dynamic path normalization, Windows lock-safe atomic updates, post-write verification of all 9 extension files, and fixing the protected extension directory name typo.
- Fixed Windows cross-privilege PID reuse deadlocks where stale process ownership projected as `unknown_live` when `OpenProcess` lacked access by querying the kernel `SystemProcessInformation` active process table for live thread counts and exact creation timestamps.
- Fixed Windows `git fast-import` path rejection (`core.protectNTFS`) in pure object-store self-evolution (RSI) Genome commits, and hardened async Genome hook fault recording against purged activation foreign-key errors and unhandled background rejections.

## 0.3.8 - 2026-12-24

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版，测试版可以接收更高版本的测试版或正式版。安装 0.3.8 后会继续跟随正式通道，更新下载完成后请确认重启以安装。
- 从 0.3.7 或更早的第二代数据库（OCV2）版本升级时（包括此前因缺少非唯一查询索引而受阻的 v20 至 v26 数据库），应用会自动备份原库、补齐可重建的查询索引/视图/触发器并平滑完成升级，原有会话、任务与产物全部保留。
- 从 0.1.63、0.2.0beta 或更早版本升级前，请先备份数据目录并保留旧版。应用会将旧库归档到 `legacy-backups/` 并创建空库，历史会话不会自动导入。

#### 新增

- 新增只读数据库健康诊断命令 `opencorvus db doctor` 与非破坏性修复升级命令 `opencorvus db repair`（支持 `--rebuild-fts` 重建全部全文检索索引）。
- 桌面端启动页新增实时数据库升级阶段进度展示（备份、逐版本迁移、结构与索引检查、完整性校验），以及按故障类型区分的双语恢复卡片（进程占用、版本超前、升级受阻、读写异常、启动超时）。
- 桌面端失败恢复卡片新增“打开备份目录”与需二次确认的“归档旧库并全新启动”入口：归档仅将原库及日志原样移动至 `recovery-backups/`，不删除用户数据。

#### 调整

- 将 SQLite 数据库结构校验拆分为权威对象（表、列、唯一索引）与可声明式自愈对象（非唯一查询索引、视图、触发器），派生查询索引差异可在启动与升级时自动修复；同时缓存目标结构快照并跳过冷启动冗余内存重放以缩短启动耗时。
- 桌面监管器在数据库备份与迁移活跃期间由固定 30 秒超时改为动态看门狗（空闲 30 秒、活跃数据库阶段单步 180 秒、总计上限 600 秒）；升级独占锁超时临时提升至 15 秒，允许回滚日志模式数据库（含从备份恢复的文件）安全切入 WAL 模式后完成升级，并按升级标签将 `migration-backups/` 限制为保留最新 2 份以防止磁盘堆积。
- 主窗口已展示启动恢复卡片时不再重复弹出原生系统错误框与通知；`overlay-startup.log` 超过 512 KiB 自动轮转至 `overlay-startup.prev.log`。
- 将依赖覆盖中的 `axios` 更新至 `1.23.0`，修复安全公告 `GHSA-26pv-57r2-4g6r`。

#### 修复

- 修复从较早 OCV2 版本（如缺少新增查询索引的 v20）升级时反复回滚失败的问题，以及回滚日志模式旧库重建后立即执行检查点触发锁冲突的问题。
- 修复 Windows 下后端更新启动回执与桌面监管器高频轮询并发导致的共享冲突（`EPERM`/`EACCES`/`EBUSY` 与文件共享锁），避免打断正在升级或刚监听成功的服务。
- 修复独占锁争用时迁移清理误报为 `SCHEMA_MIGRATION_FAILED` 并额外等待 15 秒的问题；升级期间发生只读、磁盘空间或 I/O 等物理存储异常时保留真实 SQLite 错误码与备份路径，为锁占用诊断补全数据库路径，在安全归档中一并移动 `opencorvus.db-journal`，为同版本大修补发校验心跳，并清理失败启动页隐藏状态的无障碍朗读残留。
- 修复执行胶囊对大型工作区计算 SHA-256 树摘要时内存占用过高的问题，改为 `O(256 KiB)` 固定分块流式计算。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases, while beta builds can receive newer beta or stable releases. Installing 0.3.8 keeps you on the stable channel; confirm the restart after the download finishes to install the update.
- Upgrading from 0.3.7 or an earlier OCV2 release—including databases previously blocked by missing non-unique query indexes between versions 20 and 26—now automatically backs up the database, heals reconcilable indexes, views, and triggers, and completes the upgrade while preserving existing sessions, tasks, and artifacts.
- If you are upgrading from 0.1.63, 0.2.0beta, or earlier, back up your data directory and keep the previous version. The app archives the legacy database in `legacy-backups/` and starts with an empty database; earlier sessions are not imported automatically.

#### Added

- Added `opencorvus db doctor` for read-only database health and schema diagnostics, and `opencorvus db repair` (with `--rebuild-fts`) for non-destructive upgrades and index repairs.
- Added live startup and database migration stage progress on the desktop splash screen (backup, per-version upgrade step, schema check, integrity verification) along with structured bilingual recovery cards for locked databases, newer versions, blocked migrations, read/write failures, and startup timeouts.
- Added an "Open backups" action and a confirmation-gated "Archive and start fresh" recovery flow that moves database files intact into `recovery-backups/` without deleting user data.

#### Changed

- Split SQLite schema verification into authoritative objects (tables, columns, unique indexes) and reconcilable declarative objects (non-unique indexes, views, triggers) so derived index drift self-heals during startup and upgrades; cached the target schema snapshot and skipped redundant cold-start memory replays.
- Replaced the fixed 30-second startup readiness limit during active database migrations with a dynamic watchdog (30s idle, 180s per active database stage, 600s total cap), raised the temporary upgrade lock timeout to 15 seconds, automatically transitioned rollback-journal databases (including restored backups) into WAL mode before upgrading, and capped `migration-backups/` retention to the latest 2 snapshots per upgrade tag.
- Suppressed duplicate native OS error dialogs and notifications when the in-window recovery screen is already visible, and rotated `overlay-startup.log` at 512 KiB into `overlay-startup.prev.log`.
- Updated the `axios` dependency override to `1.23.0` to resolve security advisory `GHSA-26pv-57r2-4g6r`.

#### Fixed

- Fixed repeated upgrade rollbacks from earlier OCV2 versions (such as v20 databases missing newly added non-unique query indexes) and fixed rollback-mode legacy database rebuilds failing on immediate WAL checkpointing.
- Fixed Windows concurrent startup-receipt replacement and polling sharing violations (`EPERM`/`EACCES`/`EBUSY` and file sharing locks) that could abort healthy startups or in-progress migrations.
- Fixed exclusive-lock contention during upgrade cleanup being misclassified as `SCHEMA_MIGRATION_FAILED` or stalling an additional 15 seconds, preserved physical SQLite read-only/disk/I/O error codes alongside pre-upgrade backup paths, attached the database path to raw busy-lock diagnostics, included `opencorvus.db-journal` during database archival, emitted verification heartbeats after heavy current-version repairs, and cleared hidden status text from failed-screen accessibility descriptions.
- Fixed high memory usage when computing SHA-256 tree digests for large execution-capsule workspaces by streaming files in bounded 256 KiB chunks.

## 0.3.7 - 2026-12-24

### zh-CN

#### 升级前请读

- 桌面正式版只接收更高版本的正式版。测试版可以接收更高版本的测试版或正式版。0.3.1-beta 已能直接更新到 0.3.6，本次安装 0.3.7 后会继续跟随正式通道。更新下载完成后，请确认重启以安装。
- 从 0.3.6 或更早的第二代数据库（OCV2）版本升级时，应用会自动备份数据库并迁移到第 26 版，新增自进化预算结算表与运行索引；原有会话、任务和产物均会保留。
- 如果你用自定义客户端调用电脑操作接口，请把窗口编号当作十进制字符串传递，避免较大的编号丢失精度。
- 从 0.1.63、0.2.0beta 或更早版本升级前，请先备份数据目录并保留旧版。应用会将旧库归档到 `legacy-backups/` 并创建空库，历史会话不会自动导入。

#### 新增

- 自定义模型端点可以选择通信协议，也可以为单个模型指定不同协议。重新发现模型时会保留手动配置。
- 支持通过兼容的 OpenAI Responses 模型执行原生电脑操作。需要确认的操作会逐项请求授权。浏览器扩展尚未安装时，应用会在初始设置后提示安装。
- 单选问题可以附加文字说明。多工具执行记录支持分两层展开，便于先查看步骤，再阅读具体输入与结果。
- 自进化预算账本支持补录延迟计费回执与超支确认，资格评估新增初始会话记忆可选项。

#### 调整

- 重新整理右侧工作区、文件标签和底部提醒，统一暗色与亮色主题下输入框、下拉选择、分段控件、开关按压态及禁用按钮的边框与对比度。设置中按 Esc 会先关闭正在编辑的表单。
- 改进全文搜索与代码审阅体验：长代码行自动围绕首个匹配词窗口化显示，行内操作按钮改为悬停浮层以保留完整匹配与替换预览；对话搜索与文件变更卡片按当前界面语言展示内置角色名称。
- 优化图表、表格、网络图、地图与三维模型等交互式产物的布局、缩放护栏和滚轮交互；改进 Markdown 任务复选框、引用块与代码差异工具栏样式，以及窄窗口中的终端搜索和悬浮状态栏显示。
- 桌面通知按系统权限及应用设置发送。更新了文件存储、沙箱路径解析和依赖版本；官网首页更新为多领域自进化演示视频。

#### 修复

- 修复工具返回的图片在部分模型上无法读取、流式回复中断后状态不准确，以及重放会话时部分工具结果关联错误的问题。
- 修复发送后附件残留、切换会话时提交状态混淆、选择专家团时持续加载，以及 Git 审查中分支和暂存状态显示滞后的问题。
- 修复主输入框多行内容滚动到底部时顶部半行裁切、Windows 下读取文件工具行显示反斜杠路径，以及模型服务商展开配置后密钥输入框聚焦边框与「断开连接」危险按钮样式失效的问题。
- 加固自进化引擎与多标签页同步的可靠性、扩展性及生命周期治理，修复验证器注册表、预算统计与工作区回收中的边界问题。
- 修复 Windows 多个进程同时写入命令历史时，短暂的目录占用导致写入失败的问题；同一项目的多个任务并行启动时，Git 检查点会在项目锁保护下读取初始文件，减少并行扫描互相中断的情况。

### en-US

#### Before upgrading

- Stable desktop builds receive only newer stable releases. Beta builds can receive a newer beta or stable release. The 0.3.1-beta client can already update directly to 0.3.6. Installing 0.3.7 keeps you on the stable channel. Confirm the restart after the download finishes to install the update.
- Upgrading from 0.3.6 or an earlier OCV2 release automatically backs up the database and migrates it to schema version 26 with self-evolution budget resolution records and runtime indexes. Existing sessions, tasks, and artifacts are preserved.
- Custom clients that use the computer control API should pass window identifiers as decimal strings to preserve precision.
- If you are upgrading from 0.1.63, 0.2.0beta or earlier, back up your data directory and keep the previous version. The app archives the old database in `legacy-backups/` and starts with an empty database. Earlier sessions are not imported automatically.

#### Added

- Choose a protocol for a custom model endpoint and override it for individual models. Rediscovering models preserves manual settings.
- Compatible OpenAI Responses models can use native computer actions. Steps that require approval prompt you individually. After setup, the app can also prompt you to install the browser extension.
- Add a note to a single-choice answer. Expand a group of tool calls to see the steps, then open a step to inspect its input and result.
- Self-evolution budget ledgers now support settling late priced receipts and recording audited overrun acknowledgements, and qualification setup adds an opt-in control for initial session memory.

#### Changed

- Reorganized the right dock, file tabs, and notices while aligning resting, hover, focus, active-toggle, and disabled styling across dark and light themes for forms, dialogs, segmented controls, and Settings panels. Pressing Esc in Settings dismisses the active form first.
- Improved workspace search and change review: long matched lines now window around the first match, row actions reveal on hover without stealing horizontal width from matches or replacement previews, and conversation search and file change cards localize built-in role labels.
- Refined layout, wheel-zoom guards, and controls for interactive artifacts (charts, spreadsheets, networks, maps, and 3D views), polished Markdown task checkboxes, blockquotes, and diff toolbars, and tightened terminal search and floating status HUD layout for narrow windows.
- Desktop notifications respect system permissions and app settings. Updated file storage, sandbox path handling, and dependencies, and refreshed the website homepage with multi-domain self-evolution demos.

#### Fixed

- Fixed missing images in tool results for some models, incorrect states after interrupted streams and mismatched tool results during session replay.
- Fixed lingering attachments after sending, submission state when switching sessions, stalled expert squad selection and stale branch and staging indicators in Git review.
- Fixed top-line text clipping when scrolling a multi-line composer draft, Windows backslash paths in `Read file` tool rows, and suppressed focus borders and danger styling on expanded provider configuration rows.
- Hardened self-evolution reliability, scalability, lifecycle governance, and cross-tab synchronization, fixing edge cases in verifier dispatch, budget accounting, and workspace reclamation.
- Fixed command history writes on Windows when several processes briefly contend for the same lock directory, and protected initial Git checkpoint scans under the project lock when tasks start concurrently in the same project.

## 0.3.6 - 2026-12-22

### zh-CN

#### 升级前请读

- 升级前请等任务完成产物写入，再退出旧版。新版将写入锁移到了项目的专用锁目录。新旧版本同时向一个项目写入产物时，彼此可能无法识别对方持有的锁。
- 工作簿预览改用了新的分页规则。已有文件会保留，重新验收时请按新版预览复核分页。
- **从 0.1.63、0.2.0beta 或更早版本升级前，请先备份数据目录并保留旧版。** 应用会将旧库归档到 `legacy-backups/` 并创建空库，历史会话不会自动导入。

#### 新增

- 批量放弃 Git 文件改动时，如果中途遇到冲突，调用方现在可以获得逐文件的处理结果，区分已完成、发生冲突和状态待确认的路径。请刷新 Git 状态后再重试。
- 网页复刻项目现在会一并保留原页面的样式、脚本和长属性值，便于核对生成项目的来源。原始脚本作为参考材料保存。

#### 调整

- 工作簿打印使用实际捕获的页面尺寸，减少预览与导出结果在页边缘的偏差。多个进程准备同一份 Office 运行文件时，会复用已经校验的下载。
- 命令行仅在执行有效命令时初始化运行环境。查看帮助或版本信息时，启动所需的准备工作更少。

#### 修复

- 修复只有待处理事件的项目在服务重启或空闲资源释放后可能无法继续运行的问题。合并同一项目的重复记录时，会保留渠道消息的投递历史。
- 修复沙箱分段读取文件时中文等多字节字符可能损坏的问题。文件写入后校验失败时，应用会尝试恢复原内容，并报告需要手动检查的文件。
- 修复切换服务连接后，旧收件箱的删除确认或已读操作可能作用于新连接的问题。
- 修复 Windows 上短暂的文件占用可能中断项目删除或阻止旧运行文件回收的问题。修复 Linux 和 macOS 上深层项目目录可能导致 Office 命令启动失败的问题。

### en-US

#### Before upgrading

- Let tasks finish writing artifacts, then quit the previous version before upgrading. Artifact locks now live in the project's dedicated lock directory. Old and new versions writing to the same project may miss each other's locks.
- Workbook previews use new pagination rules. Existing files are preserved. Check page breaks in a fresh preview when reviewing a workbook again.
- **If you use 0.1.63, 0.2.0beta or an earlier release, back up your data directory and keep the old app before upgrading.** OpenCorvus archives the legacy database in `legacy-backups/` and creates an empty database. Historical sessions are not imported automatically.

#### Added

- If a conflict interrupts a multi-file Git discard, callers now receive per-file results identifying completed paths, conflicts and paths whose state needs checking. Refresh Git status before retrying.
- Webpage replication projects now retain the original styles, scripts and long attribute values alongside the generated project. Source scripts are kept as reference material.

#### Changed

- Workbook printing uses the actual captured page dimensions to reduce differences between preview and export at page edges. Processes preparing the same Office runtime file now share a verified download.
- The command-line interface initializes the runtime only for valid commands, reducing the work needed to display help or version information.

#### Fixed

- Projects with only pending events can resume after a service restart or idle cleanup. Merging duplicate project records now preserves channel delivery history.
- Fixed corruption of Chinese and other multibyte characters when the sandbox reads a file in chunks. If verification fails after a file write, OpenCorvus attempts to restore the original contents and reports files that need manual review.
- Fixed an issue where confirming a mailbox deletion or marking messages as read after switching connections could affect the new connection.
- Fixed cases where brief file contention on Windows could interrupt project deletion or prevent old runtime files from being reclaimed. Fixed Office command startup failures in deeply nested Linux and macOS project directories.

## 0.3.5 - 2026-12-21

### zh-CN

#### 升级前请读

- 从 0.3.3 升级时，应用会自动备份第二代数据库（OCV2）并迁移到第 25 版。首次启动会为任务看板建立事件索引，历史记录较多时可能需要多等一会儿。原始会话、任务和产物都会保留。
- **从 0.1.63、0.2.0beta 或更早版本升级前，请先备份数据目录并保留旧版。** 应用会把旧库归档到 `legacy-backups/` 并创建空库，历史会话不会自动导入。

#### 新增

- 本版包含未公开的 [0.3.4 候选版](https://github.com/yangheng95/opencorvus/tree/v0.3.4) 的改进。渠道服务重启后可查询发送结果不明确的消息分段，并按服务商回执确认投递，减少重复发送。

#### 调整

- 任务看板按需读取事件摘要，限制一次加载的预览内容。长时间运行时，应用会释放多余的空闲对话资源，保留会话历史。
- 提高亮色和暗色主题中错误卡片与辅助文字的对比度。长对话再次压缩时，按本次实际替换的历史内容估算节省的空间。

#### 修复

- 修复 Windows 在全新环境中构建桌面端和命令行安装包时，因未预先准备进程监管程序而中断的问题。
- 修复系统时钟回拨后，已交还的调度租约可能推迟任务重试或让旧执行者误写处理结果的问题。
- 修复保存同一地址的连接设置后，桌面端可能丢失对本地服务的管理权，以及上次启动进度干扰本次启动显示的问题。
- 修复 GitHub Copilot 的流式回复意外中断时，未收全的工具调用可能被当作已完成的问题。

### en-US

#### Before upgrading

- When upgrading from 0.3.3, OpenCorvus automatically backs up your second-generation database (OCV2) and migrates it to revision 25. The first launch builds an event index for Task boards and may take longer with a large history. Sessions, tasks and original artifacts are preserved.
- **If you use 0.1.63, 0.2.0beta or an earlier release, back up your data directory and keep the old app before upgrading.** OpenCorvus archives the legacy database in `legacy-backups/` and creates an empty database. Historical sessions are not imported automatically.

#### Added

- This version includes the improvements from the unpublished [0.3.4 candidate](https://github.com/yangheng95/opencorvus/tree/v0.3.4). After a restart, channel services can look up message parts with an uncertain delivery status and confirm delivery against provider receipts, reducing the risk of duplicate sends.

#### Changed

- Task boards now read event summaries on demand and limit the amount of preview data loaded at once. Long-running sessions release excess idle resources while keeping conversation history.
- Error cards and secondary text have higher contrast in both themes. When compacting a conversation again, OpenCorvus estimates the space saved from the history actually being replaced.

#### Fixed

- Fixed a Windows build failure that interrupted desktop and command-line packaging on clean systems because the process supervisor was not ready.
- Fixed a scheduling issue where a clock rollback could delay a retry or let a previous worker record an outcome after returning its lease.
- Fixed cases where saving connection settings for the same address could cause the desktop app to lose control of its local service or an earlier startup attempt could interfere with current progress.
- Fixed an issue where an interrupted GitHub Copilot stream could leave a partial tool call marked as complete.

## 0.3.4 - 2026-12-21

### zh-CN

#### 发布状态

- [0.3.4 候选版](https://github.com/yangheng95/opencorvus/tree/v0.3.4) 因 Windows 桌面端和命令行打包失败而保留为草稿，未公开发布安装包。以下内容记录该候选版的计划改动。

#### 升级前请读

- 从 0.3.3 升级时，应用会自动备份第二代数据库（OCV2）并迁移到第 25 版。首次启动会为任务看板建立事件索引，历史记录较多时可能需要多等一会儿。原始会话、任务和产物都会保留。
- **从 0.1.63、0.2.0beta 或更早版本升级前，请先备份数据目录并保留旧版。** 应用会把旧库归档到 `legacy-backups/` 并创建空库，历史会话不会自动导入。

#### 新增

- 渠道服务重启后可查询发送结果不明确的消息分段，并按服务商回执确认投递，减少重复发送。

#### 调整

- 任务看板按需读取事件摘要，限制一次加载的预览内容。长时间运行时，应用会释放多余的空闲对话资源，保留会话历史。
- 提高亮色和暗色主题中错误卡片与辅助文字的对比度。长对话再次压缩时，按本次实际替换的历史内容估算节省的空间。

#### 修复

- 修复系统时钟回拨后，已交还的调度租约可能推迟任务重试或让旧执行者误写处理结果的问题。
- 修复保存同一地址的连接设置后，桌面端可能丢失对本地服务的管理权，以及上次启动进度干扰本次启动显示的问题。
- 修复 GitHub Copilot 的流式回复意外中断时，未收全的工具调用可能被当作已完成的问题。

### en-US

#### Release status

- The [0.3.4 candidate](https://github.com/yangheng95/opencorvus/tree/v0.3.4) remains a draft after Windows desktop and command-line packaging failed. No installers were published. The notes below describe the planned changes.

#### Before upgrading

- When upgrading from 0.3.3, OpenCorvus automatically backs up your second-generation database (OCV2) and migrates it to revision 25. The first launch builds an event index for Task boards and may take longer with a large history. Sessions, tasks and original artifacts are preserved.
- **If you use 0.1.63, 0.2.0beta or an earlier release, back up your data directory and keep the old app before upgrading.** OpenCorvus archives the legacy database in `legacy-backups/` and creates an empty database. Historical sessions are not imported automatically.

#### Added

- After a restart, channel services can look up message parts with an uncertain delivery status and confirm delivery against provider receipts, reducing the risk of duplicate sends.

#### Changed

- Task boards now read event summaries on demand and limit the amount of preview data loaded at once. Long-running sessions release excess idle resources while keeping conversation history.
- Error cards and secondary text have higher contrast in both themes. When compacting a conversation again, OpenCorvus estimates the space saved from the history actually being replaced.

#### Fixed

- Fixed a scheduling issue where a clock rollback could delay a retry or let a previous worker record an outcome after returning its lease.
- Fixed cases where saving connection settings for the same address could cause the desktop app to lose control of its local service or an earlier startup attempt could interfere with current progress.
- Fixed an issue where an interrupted GitHub Copilot stream could leave a partial tool call marked as complete.

## 0.3.3 - 2026-12-21

### zh-CN

#### 升级前请读

- 从 0.2.4 或 0.3.1beta 升级时，应用会自动备份第二代数据库（OCV2），保留会话和任务并迁移到第 24 版。渠道回复会按消息分段保存发送状态和服务商回执。
- **从 0.1.63、0.2.0beta 或更早版本升级前，请先备份数据目录并保留旧版。** 应用在 `legacy-backups/` 中归档旧库后会创建空库，历史会话不会自动导入。

#### 新增

- 本版包含未公开的 [0.3.2 候选版](https://github.com/yangheng95/opencorvus/tree/v0.3.2) 的功能。智能体可按个人和项目习惯检查交付结果，默认每轮最多自动返工两次。检查和返工可能产生额外模型费用，可在设置中改为仅提醒或关闭。
- 自进化面板支持查看日常任务中提炼的技能与专家团，跟踪隔离回放、审批和回滚。右侧工作台新增浏览器实时预览与调试、编辑器诊断和跳转、Git 分项暂存与储藏、分屏终端。命令行支持多行输入、图片粘贴、补全和分页查看差异。

#### 调整

- 评估项目技能时，在相同项目记忆条件下对比执行结果，判断技能是否带来额外收益。对话状态栏显示生成速度和缓存命中情况。
- 日志以摘要记录二进制数据，并限制过长的错误文本，减少长任务的日志占用。

#### 修复

- 修复 Word 文档和 Excel 工作簿在内容相同的情况下，因预览图表边缘的绘制差异被误判为已变更、导致交付失败的问题。交付前仍会逐页复验。
- 修复从欢迎页首次发送消息可能中断、空闲会话显示忙碌和 macOS 上数据库升级备份失败的问题。丢弃文件改动或操作储藏前会检查审阅后是否发生变化，发现冲突时保留新改动。

### en-US

#### Before upgrading

- When upgrading from 0.2.4 or 0.3.1beta, OpenCorvus backs up your second-generation database (OCV2) and migrates it to revision 24, preserving sessions and tasks. Channel replies now record delivery status and provider receipts for each message part.
- **If you use 0.1.63, 0.2.0beta or earlier, back up your data directory and keep the old app before upgrading.** OpenCorvus archives the legacy database in `legacy-backups/` and creates an empty database. Historical sessions are not imported automatically.

#### Added

- This version includes the features of the unpublished [0.3.2 candidate](https://github.com/yangheng95/opencorvus/tree/v0.3.2). Agents can review work against saved personal and project preferences and make up to two corrections per turn by default. Reviews and corrections may incur additional model charges. You can switch to warnings only or turn reviews off in Settings.
- The self-evolution panel shows skills and Expert Squads derived from daily work, isolated replays, approvals and rollbacks. The right dock adds live browser previews and debugging, editor diagnostics and navigation, selective Git staging and stashes, and split terminals. The command line supports multiline input, image pasting, completion and paged diffs.

#### Changed

- Project skills are evaluated against a baseline with the same project memory to measure the benefit of the skill itself. The conversation status bar shows generation speed and cache hits.
- Logs summarize binary data and limit long error messages to reduce disk usage during extended tasks.

#### Fixed

- Fixed a delivery failure where differences in how chart edges were drawn could cause an unchanged Word document or Excel workbook to be flagged as modified. Delivery still checks every preview page.
- Fixed interrupted first messages from the welcome page, idle sessions appearing busy and database backup failures during upgrades on macOS. File discards and stash operations now check for changes since review and preserve newer work when there is a conflict.

## 0.3.2 - 2026-12-21

### zh-CN

#### 发布状态

- [0.3.2 候选版](https://github.com/yangheng95/opencorvus/tree/v0.3.2) 因 Office 预览复验失败保留为草稿，未公开发布安装包。下列内容记录该候选版的计划改动。

#### 升级前请读

- 从 0.2.4 或 0.3.1beta 升级时，应用会自动备份第二代数据库（OCV2）并迁移到第 24 版，保留会话与任务。新增的渠道投递记录会保存消息分段和服务商回执。
- **从 0.1.63、0.2.0beta 或更早版本升级前，请单独备份数据目录并保留旧版。** 首次打开旧数据库时，应用会在同目录的 `legacy-backups/` 中保存快照，然后新建空库。历史会话不会自动导入。

#### 新增

- 交付前，智能体可以按已记录的个人和项目习惯检查执行结果。默认每轮最多自动返工两次，仍未满足的要求会随回复列出。检查和返工会增加模型用量，可能产生费用。可在设置中切换为仅提醒或关闭。
- 自进化面板可查看从日常任务中提炼的技能与专家团，跟踪隔离回放、审批和回滚。技能详情会标明适用范围，符合条件的项目技能可提议推广到全局。
- 右侧工作台支持实时浏览器预览与调试、编辑器诊断和跳转、Git 分项暂存与储藏，以及分屏终端。命令行支持多行输入、粘贴图片、智能补全和分页查看差异。

#### 调整

- 对话状态栏显示生成速度与缓存命中情况。工作区搜索在结果被截断时更清楚地呈现整份文件的替换范围和部分完成的结果。
- 多渠道回复按项目、对话和消息分段记录发送状态，区分待发送、结果待确认和已确认的投递。

#### 修复

- 在丢弃文件改动或应用、弹出、删除储藏前重新核对内容。文件或储藏在审阅后发生变化时会报告冲突，避免误删新改动。
- 修复从欢迎页首次发送消息可能中断、空闲会话显示忙碌、浏览器预览切换时旧结果覆盖新内容，以及在 macOS 上升级数据库可能因备份失败而回滚的问题。

### en-US

#### Release status

- The [0.3.2 candidate](https://github.com/yangheng95/opencorvus/tree/v0.3.2) remains a draft after Office preview revalidation failed. Its installers were not published. The following notes describe the planned changes.

#### Before upgrading

- When you upgrade from 0.2.4 or 0.3.1beta, OpenCorvus backs up your second-generation database (OCV2) and migrates it to revision 24, preserving sessions and tasks. The new delivery records store message parts and provider receipts.
- **If you use 0.1.63, 0.2.0beta or earlier, back up your data directory and keep the old app before upgrading.** On first opening a legacy database, OpenCorvus saves a snapshot in the adjacent `legacy-backups/` directory and creates an empty database. Historical sessions are not imported automatically.

#### Added

- Agents can check completed work against saved personal and project preferences. By default, an agent can make up to two corrections per turn and reports any remaining issues in its reply. Reviews and corrections use additional model calls and may incur charges. You can switch to warnings only or turn reviews off in Settings.
- The self-evolution panel shows skills and Expert Squads derived from daily work. You can follow isolated replays, approvals and rollbacks, see where each skill applies and propose eligible project skills for global use.
- The right dock adds live browser previews and debugging, editor diagnostics and navigation, selective Git staging and stashes, and split terminals. The command line adds multiline input, image pasting, completion and paged diffs.

#### Changed

- The conversation status bar shows generation speed and cache hits. Workspace search clarifies the scope of whole-file replacements when results are truncated and keeps partial results visible.
- Channel replies now track each message part by project and conversation, distinguishing pending sends, uncertain outcomes and confirmed deliveries.

#### Fixed

- OpenCorvus rechecks files before discarding changes and verifies stashes before applying, popping or dropping them. If the item changed after review, the action reports a conflict to protect newer work.
- Fixed interrupted first messages from the welcome page, idle sessions appearing busy, stale browser results overwriting newer previews and database backup failures that could roll back upgrades on macOS.

## 0.3.1beta - 2026-12-21

### zh-CN

#### 升级前请读

- 已在使用第二代数据库（OCV2）的用户（包括 0.2.2beta、0.2.3beta 与 0.2.4），升级时应用会自动备份并将数据库迁移至 OCV2 v23（新增持久化的模型上下文协议应用调用绑定并清理废弃表），完整保留历史会话与任务数据。
- **从 0.1.63、0.2.0beta 或更早版本直接升级时，历史会话不会自动导入。** 请先单独备份数据目录并保留旧版。首次打开旧库时，应用会在数据库旁的 `legacy-backups/` 保存快照，再创建空库。

#### 新增

- 本版包含未公开候选 [0.3.0beta](https://github.com/yangheng95/opencorvus/tree/v0.3.0-beta) 的全部改动。新增自进化（Recursive Self-Improvement，简称 RSI）能力与专属右侧停靠栏，支持基于 Gateway 基因组从日常工作流沉淀技能与全属性专家团、隔离回放验证、可配置时间窗整理与内置系统工具保护。
- 右侧工作台全面升级：内置 Chromium 实时浏览器预览与 AI DevTools 抽屉（控制台、网络、元素拾取、性能监控），支持一键安装真实浏览器扩展通过本地 Chrome DevTools Protocol（CDP）中继接管真实标签页；编辑器支持 TypeScript 诊断、悬停提示、跳转定义与问题面板；Git 面板支持细粒度暂存、提交日志与储藏；终端支持分屏伪终端（Pseudo Terminal，简称 PTY）、OSC 133/633 命令块、命令片段与本地端口同步。
- 命令行界面（Command-Line Interface，简称 CLI）全面升级：支持多行文档式输入、粘贴卡片、剪贴板图片与智能补全，新增语义化 Markdown 渲染、统一实时投影、差异分页器、独立工作树斜杠工作流、无头自动化 v2、Git 审阅与中英双语一致体验。
- 对话状态栏新增实时 Token 生成速率（`token/s`）计量与缓存命中展示。

#### 调整

- 右侧工作台与编辑器操作栏统一视觉规范，简化自进化面板为通俗摘要，将本地模型与认证发现提示收敛至左下角悬浮气泡。
- 只读会话配置校验复用热服务商目录缓存，优化事件总线（Bus）本地实时投影与持久化保留策略，降低高并发与长程运行时的延迟和内存占用。
- 加固原生进程监督器、桌面端侧车生命周期、多渠道运行时、工作树并发回收、定时任务重试预算与模型上下文协议（Model Context Protocol，简称 MCP）分页和连接边界。

#### 修复

- 恢复桌面端工作台对 `@codemirror/autocomplete` 的直接依赖声明，修复干净隔离依赖环境中五平台桌面端安装包 Rollup 打包解析失败的问题。
- 修复 macOS 升级 OCV2 数据库备份阶段因预创建空快照文件导致 `VACUUM INTO` 报错回滚的问题。
- 修复 503 重试及删除消息/部件时，跨会话记忆失效流程尝试原地更新受不可变任务源触发器保护的 `message` 行导致 SQLite 报错的问题。
- 修复实例销毁（`Instance.dispose`）期间未等待在途异步状态初始化完成且配置观察者重复初始化触发 `State key is being disposed` 崩溃的问题。
- 将跨会话记忆表、欢迎建议缓存与自进化（RSI）表完整纳入项目身份收敛契约，支持迁移同步重建全文检索索引（FTS5）并保护不可变审计链。
- 修复安装脚本在 macOS Bash 3.2 下遇到含单引号安装路径时破坏 `.bashrc`/`.zshrc` 的问题，修复 POSIX 宿主误判 Windows 持久 Shell 路径的问题，并确保托管服务进程启动失败退出时即时回收无标准输入输出（stdio）的后代进程以保留真实退出码。
- 修复从欢迎页首次发送消息时输入组件重建静默中断提交、空闲待命会话误报 `Busy`、本地实时事件投影在提交后占用数据库副作用句柄、初次事件流（Server-Sent Events，简称 SSE）连接自取消模型投影以及无目录重置重复请求全局配置等稳定性问题。

### en-US

#### Before upgrading

- Users already on the second-generation database (OCV2, including 0.2.2beta, 0.2.3beta and 0.2.4) are automatically backed up and migrated in place to OCV2 v23 (adding durable Model Context Protocol App call bindings and retiring legacy unused tables), preserving existing sessions and task history.
- **Direct upgrades from 0.1.63, 0.2.0beta or earlier versions do not automatically import session history.** Back up your data directory separately and keep the older app available. On first opening a legacy database, the app saves a snapshot in `legacy-backups/` beside the database and initializes a fresh OCV2 database.

#### Added

- This release includes all changes from the unpublished [0.3.0beta candidate](https://github.com/yangheng95/opencorvus/tree/v0.3.0-beta). Added Self-Evolution (Recursive Self-Improvement, RSI) with a dedicated Right Dock panel, Gateway Git genome tracking, skill and full-attribute Expert Squad distillation from daily workflows, isolated replay verification, configurable curation windows and built-in system tool protection.
- Upgraded the Right Dock workbench: integrated live Chromium preview with an AI DevTools drawer (Console REPL, Network, Element Picker and Performance) plus one-click installation of the Real Browser Chrome extension with local Chrome DevTools Protocol (CDP) tab relay; added TypeScript diagnostics, hover, go-to-definition and a Problems panel to the editor; added fine-grained Git staging, commit log and stash management; added split-pane Pseudo Terminal (PTY) tabs, OSC 133/633 command blocks, saved snippets and dev-server port sync.
- Overhauled the Command-Line Interface (CLI) with a multi-line document composer, paste chips, clipboard images, smart completion, semantic Markdown rendering, unified live projection, diff pager, fresh worktree slash workflows, headless automation v2, Git review and bilingual parity.
- Added real-time token throughput (`token/s`) and cache-hit metrics to the conversation status HUD.

#### Changed

- Unified Right Dock controls and editor toolbars to a cleaner design language, simplified the Self-Evolution panel into plain-language summaries and moved local provider/auth discovery notifications into a bottom-left floating bubble.
- Reused warm provider validation catalogs for read-only session config lookups and streamlined local live Bus projections with bounded history retention to reduce latency and memory overhead.
- Hardened the native process supervisor, desktop sidecar lifecycle, channel runtime concurrency, worktree reclamation, automation retry budgets and Model Context Protocol (MCP) pagination and connection boundaries.

#### Fixed

- Restored the direct `@codemirror/autocomplete` dependency in Overlay so clean-install desktop builds resolve CodeMirror deduplication across all five platforms.
- Fixed macOS OCV2 database upgrade backup rollbacks caused by pre-creating an empty snapshot file before executing `VACUUM INTO`.
- Fixed `SessionRolloutMemory` invalidation attempting an illegal `UPDATE message` rejected by immutable task-root SQLite triggers during HTTP 503 retries and message or part deletions.
- Fixed `Instance.dispose()` racing in-flight async state initializers and peer config observers during teardown (`State key is being disposed`).
- Registered cross-session memory, welcome suggestion cache and Self-Evolution (RSI) tables in project identity convergence with Full-Text Search (FTS5) re-indexing and immutable audit preservation.
- Fixed the shell installer corrupting `.bashrc`/`.zshrc` under macOS Bash 3.2 when the install path contains single quotes, fixed POSIX persistent-shell detection misclassifying Windows shell paths, and ensured managed server startup exits immediately reap lingering ignored-stdio descendants without masking the original exit code.
- Fixed welcome-screen first-message submission aborts on composer remount, false `Busy` rejections on completed idle-standby sessions, post-commit `Database.effect` retention in local live Bus projections, initial Server-Sent Events (SSE) model projection self-cancellation and redundant global config fetches during directory-free resets.

## 0.3.0beta - 2026-12-20

### zh-CN

#### 发布状态

- [此候选](https://github.com/yangheng95/opencorvus/tree/v0.3.0-beta) 在干净依赖环境中构建桌面端界面时缺少 `@codemirror/autocomplete` 直接依赖导致打包失败，安装包未公开。改动由 0.3.1beta 延续。

#### 升级前请读

- 已在使用第二代数据库（OCV2）的用户（包括 0.2.2beta、0.2.3beta 与 0.2.4），升级时应用会自动备份并将数据库迁移至 OCV2 v23（新增持久化的模型上下文协议应用调用绑定并清理废弃表），完整保留历史会话与任务数据。
- **从 0.1.63、0.2.0beta 或更早版本直接升级时，历史会话不会自动导入。** 请先单独备份数据目录并保留旧版。首次打开旧库时，应用会在数据库旁的 `legacy-backups/` 保存快照，再创建空库。

#### 新增

- 新增自进化（RSI）能力与专属右侧停靠栏，支持基于 Gateway 基因组从日常工作流沉淀技能与全属性专家团、隔离回放验证、可配置时间窗整理与内置系统工具保护。
- 右侧工作台全面升级：内置 Chromium 实时浏览器预览与 AI DevTools 抽屉（控制台、网络、元素拾取、性能监控），支持一键安装真实浏览器扩展通过本地 Chrome DevTools Protocol（CDP）中继接管真实标签页；编辑器支持 TypeScript 诊断、悬停提示、跳转定义与问题面板；Git 面板支持细粒度暂存、提交日志与储藏；终端支持分屏伪终端（PTY）、OSC 133/633 命令块、命令片段与本地端口同步。
- 命令行界面（CLI）全面升级：支持多行文档式输入、粘贴卡片、剪贴板图片与智能补全，新增语义化 Markdown 渲染、统一实时投影、差异分页器、独立工作树斜杠工作流、无头自动化 v2、Git 审阅与中英双语一致体验。
- 对话状态栏新增实时 Token 生成速率（`token/s`）计量与缓存命中展示。

#### 调整

- 右侧工作台与编辑器操作栏统一视觉规范，简化自进化面板为通俗摘要，将本地模型与认证发现提示收敛至左下角悬浮气泡。
- 只读会话配置校验复用热服务商目录缓存，优化事件总线（Bus）本地实时投影与持久化保留策略，降低高并发与长程运行时的延迟和内存占用。
- 加固原生进程监督器、桌面端侧车生命周期、多渠道运行时、工作树并发回收、定时任务重试预算与模型上下文协议（MCP）分页和连接边界。

#### 修复

- 修复从欢迎页首次发送消息时，创建会话切换首页状态导致输入组件重建并静默中断提交、留下空白草稿会话的问题。
- 修复已完成轮次的会话处于空闲待命态时误报 `Busy` 阻断消息修改与独立压缩的问题，以及本地实时事件投影在提交后占用数据库副作用句柄导致 `Database.close()` 失败的问题。
- 修复初次事件流（SSE）连接自取消模型投影、无目录切换时重复请求全局配置、流式执行中按精确轮次中止、文件破坏性操作实体身份校验以及任务失败/空闲收敛未及时触发调度唤醒等多项稳定性问题。

### en-US

#### Release status

- [This candidate](https://github.com/yangheng95/opencorvus/tree/v0.3.0-beta) failed desktop Overlay packaging in clean dependency builds due to a missing direct `@codemirror/autocomplete` dependency. Its installers were not published. The changes carry forward to 0.3.1beta.

#### Before upgrading

- Users already on the second-generation database (OCV2, including 0.2.2beta, 0.2.3beta and 0.2.4) are automatically backed up and migrated in place to OCV2 v23 (adding durable Model Context Protocol App call bindings and retiring legacy unused tables), preserving existing sessions and task history.
- **Direct upgrades from 0.1.63, 0.2.0beta or earlier versions do not automatically import session history.** Back up your data directory separately and keep the older app available. On first opening a legacy database, the app saves a snapshot in `legacy-backups/` beside the database and initializes a fresh OCV2 database.

#### Added

- Added Self-Evolution (Recursive Self-Improvement, RSI) with a dedicated Right Dock panel, Gateway Git genome tracking, skill and full-attribute Expert Squad distillation from daily workflows, isolated replay verification, configurable curation windows and built-in system tool protection.
- Upgraded the Right Dock workbench: integrated live Chromium preview with an AI DevTools drawer (Console REPL, Network, Element Picker and Performance) plus one-click installation of the Real Browser Chrome extension with local Chrome DevTools Protocol (CDP) tab relay; added TypeScript diagnostics, hover, go-to-definition and a Problems panel to the editor; added fine-grained Git staging, commit log and stash management; added split-pane Pseudo Terminal (PTY) tabs, OSC 133/633 command blocks, saved snippets and dev-server port sync.
- Overhauled the Command-Line Interface (CLI) with a multi-line document composer, paste chips, clipboard images, smart completion, semantic Markdown rendering, unified live projection, diff pager, fresh worktree slash workflows, headless automation v2, Git review and bilingual parity.
- Added real-time token throughput (`token/s`) and cache-hit metrics to the conversation status HUD.

#### Changed

- Unified Right Dock controls and editor toolbars to a cleaner design language, simplified the Self-Evolution panel into plain-language summaries and moved local provider/auth discovery notifications into a bottom-left floating bubble.
- Reused warm provider validation catalogs for read-only session config lookups and streamlined local live Bus projections with bounded history retention to reduce latency and memory overhead.
- Hardened the native process supervisor, desktop sidecar lifecycle, channel runtime concurrency, worktree reclamation, automation retry budgets and Model Context Protocol (MCP) pagination and connection boundaries.

#### Fixed

- Fixed a welcome-screen regression where sending the first message from the homepage remounted the composer on session creation and silently aborted submission, leaving an empty draft session.
- Fixed false `Busy` rejections on completed idle-standby sessions during external message/part edits and standalone compaction, and fixed local live Bus projections keeping an active post-commit `Database.effect` handle across `Database.close()`.
- Fixed initial Server-Sent Events (SSE) model projection self-cancellation, redundant global config requests during directory-free workspace resets, occurrence-scoped mid-stream stop handling, destructive file-entry identity checks and task failure/idle settlement wakeups.

## 0.2.4 - 2026-12-18

### zh-CN

#### 升级前请读

- **从上一正式版 0.1.63、0.2.0beta 或更早版本升级时，历史会话不会自动导入。** 请先单独备份数据目录并保留旧版。首次打开旧库时，应用会在数据库旁的 `legacy-backups/` 保存快照，再创建空库。需要查阅旧会话时，请用旧版打开备份副本。
- 已在使用第二代数据库（OCV2）的用户，包括 0.2.2beta 和 0.2.3beta 用户，升级时应用会自动备份并迁移现有数据库，保留会话。

#### 新增

- 聊天和工作模式支持预测下一条消息。在「设置 → 常规」中开启后，回复结束时空输入框可显示建议。按 Tab 填入可编辑草稿，按 Esc 忽略，发送由你确认。此功能默认关闭，开启后会使用当前模型处理本次对话，可能产生额外费用。
- 可从已有会话分叉，引用项目中的历史消息，在新会话里接续项目记忆。全局记忆可跨项目保存语言和工作偏好。可发现外部技能，并选择导入模型上下文协议（MCP）服务。
- 可以从历史消息查看当时读取的图片，按原图像素范围裁剪。对比不同分辨率的图片时，可以定位两张原图中的对应区域，检查具体颜色和透明度变化。

#### 调整

- 输入区可查看上下文占用、剩余空间和子智能体用量。后续消息可排队，也可以在执行中补充指示。持续目标按实际回复顺序判断何时继续。
- 长会话按需读取历史和附件。项目记忆搜索先按相关性排序再限制条数，图片检查可复用已经核实的图像和网格，减少重复处理。

#### 修复

- 修复重启后部分已完成的等待仍显示为待处理，以及取消、重试或重新打开任务时，迟到的结果可能归入错误轮次的问题。
- 修复回退会话后子会话仍显示旧内容、压缩后上下文用量不准确，以及恢复历史后附件可能指向其他版本的问题。
- 修正透明图片的颜色和对比度测量，以及高倍放大时选区边缘的像素偏差。

### en-US

#### Before upgrading

- **Upgrades from the previous stable release 0.1.63, from 0.2.0beta or from earlier versions do not automatically import session history.** Back up your data directory separately and keep the older app. On first opening a legacy database, the app saves a snapshot in `legacy-backups/` beside the database, then creates an empty database. To read older sessions, use the older app with a copy of the backup.
- If you already use the second-generation database (OCV2), including on 0.2.2beta and 0.2.3beta, the app automatically backs up and migrates your database, preserving your sessions.

#### Added

- Chat and Work can suggest your next message. Enable predictions under Settings → General to see suggestions in the empty composer after a reply. Press Tab to insert an editable draft or Esc to dismiss it. You decide when to send. Predictions are off by default and may incur extra charges because they use the current model to process the conversation.
- Fork a conversation, reference earlier project messages and pick up project memory in a new session. Global memory can carry language and working preferences across projects. Discover external skills and choose which Model Context Protocol (MCP) servers to import.
- Inspect the image version read in a past message and crop by original pixel bounds. When comparing images at different resolutions, locate corresponding regions in both originals and inspect exact color and opacity changes.

#### Changed

- The composer shows context usage, remaining space and per-agent usage. Queue follow-up messages or add instructions while work is running. Continuous goals use the order of completed replies to decide when to resume.
- Long conversations load history and attachments on demand. Project memory search ranks matches by relevance before limiting results. Image inspections reuse verified images and grids to reduce repeat work.

#### Fixed

- Resolved waits could still appear pending after a restart. Late results could be attributed to the wrong run after cancellation, retry or reopening a task.
- Fixed stale child conversations after rewind, inaccurate context usage after compaction and incorrect attachment versions when restoring history.
- Corrected color and contrast measurements for transparent images and pixel boundaries at high zoom levels.

## 0.2.3beta - 2026-12-17

### zh-CN

#### 升级前请读

- 从 0.2.2beta 升级时，应用会备份并迁移现有的第二代数据库（OCV2），保留会话。**从 0.2.0beta 或更早版本直接升级时，历史会话不会自动导入。** 请先备份数据目录并保留旧版。应用会把旧库快照存入数据库旁的 `legacy-backups/`，再创建空库。

#### 新增

- 新会话可以从项目内的会话摘要接续工作。全局记忆可在不同项目间沿用语言、工作方式等用户偏好，设置中可分别管理。
- 可发现 Claude、Codex、DeepSeek Harness 等工具目录中的技能和命令。发现外部模型上下文协议（MCP）服务后，可查看配置并选择导入到项目或全局。
- 从历史消息打开图片时，可检查当时读取的版本。新增 `vision_inspect` 图像检查工具，以及 `archify`、`open-design`、`nuwa` 和 `vision-toolkit` 内置技能。

#### 调整

- 长会话按消息位置分页加载，压缩时减少重复保存的工具报告。图片对比复用已解码的内容，减少重复处理。
- 服务商设置页重新整理了分组和对齐。项目预览中打开原图再返回时，保留原页面和链接位置。

#### 修复

- 修正任务到期唤醒已被接收、重启后仍显示等待的问题。取消子任务时保留首次取消原因，重开会话时保留已确定的执行结果。
- 修正压缩后上下文用量的计算位置，以及回退会话后历史分页范围不准确的问题。
- 将桌面端和官网使用的 Vite 分别更新至 6.4.6 和 8.3.8，修复[开发服务器的安全问题](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)。

### en-US

#### Before upgrading

- Upgrading from 0.2.2beta backs up and migrates the existing second-generation database (OCV2), preserving your sessions. **Direct upgrades from 0.2.0beta or earlier do not automatically import session history.** Back up your data directory and keep the older app available. The app saves a snapshot in `legacy-backups/` beside the database, then creates an empty database.

#### Added

- New sessions can pick up work from summaries of earlier sessions in the same project. Global memory can carry preferences such as language and working style across projects. You can manage these separately in settings.
- Discover skills and commands in directories used by Claude, Codex, DeepSeek Harness and other tools. Review discovered Model Context Protocol (MCP) servers and choose whether to import them into project or global settings.
- Open an image from a past message to inspect the version read at the time. New built-ins include the `vision_inspect` image inspection tool and the `archify`, `open-design`, `nuwa` and `vision-toolkit` skills.

#### Changed

- Long conversations load by message position and retain fewer duplicate tool reports during compaction. Image comparisons reuse decoded content to reduce repeated work.
- Provider settings have clearer grouping and alignment. Returning from a full-size image in a project preview preserves the original page and link position.

#### Fixed

- Tasks whose scheduled wake was already accepted could still appear to be waiting after a restart. Cancelling a child task now preserves the first cancellation reason, and reopening a session retains settled outcomes.
- Corrected context usage accounting after compaction and the range of history shown after rewinding a conversation.
- Updated Vite to 6.4.6 for the desktop app and 8.3.8 for the website to address a [development server security issue](https://github.com/advisories/GHSA-p4f5-76q4-ffq7).

## 0.2.2beta - 2026-12-16

### zh-CN

#### 升级前请读

- **从 0.2.0beta 或更早版本升级后，历史会话不会自动导入。** 请先单独备份数据目录，保留旧版以便查阅。首次打开旧库时，应用在数据库旁的 `legacy-backups/` 保存快照，随后按第二代数据库格式（OCV2）创建空库。已有 OCV2 数据库按版本迁移。

#### 新增

- 本版包含未公开候选 [0.2.1beta](https://github.com/yangheng95/opencorvus/tree/v0.2.1-beta) 的改动。可从会话分叉、查看项目历史引用和子智能体的上下文用量，在浏览器实时视图中跟进操作，在工作台侧栏阅读原件、比较图片、浏览幻灯片和核对表格公式。
- 新增游戏开发专家团，分工覆盖玩法规划、模拟逻辑、素材研究、视听实现、平衡调整、试玩和交付审查。

#### 调整

- 新的持续目标按当前会话配置选用模型和推理强度。恢复已接纳的请求时保留原选择。长会话压缩减少重复的工具记录，并限制从分支继承的前缀占用。

#### 修复

- 修复 Windows 桌面端和命令行在创建工作会话时无法加载内置命令查找线程的问题。
- 修正系统时钟回拨时的工具完成时间和事件顺序。会话关闭时收尾仍在进行的工具调用，排队的控制请求等待当前压缩交接。

### en-US

#### Before you upgrade

- **Upgrades from 0.2.0beta or earlier do not import past conversations.** Back up your data directory separately and keep the previous app to consult your history. When first opening an older database, the app saves a snapshot in `legacy-backups/` alongside it, then creates an empty database in the second-generation format (OCV2). Existing OCV2 databases migrate in place.

#### Added

- This release includes the changes from the unpublished [0.2.1beta candidate](https://github.com/yangheng95/opencorvus/tree/v0.2.1-beta). Fork a conversation, open project history citations, inspect each subagent’s context usage, and follow browser actions live. The workbench reader lets you inspect originals, compare images, browse slides and check spreadsheet formulas.
- Added the Game Development Studio squad for gameplay planning, simulation, asset research, audiovisual work, balancing, playtesting and delivery review.

#### Changed

- New continuous goals use the current session’s model and reasoning settings. Previously accepted requests retain their selection on recovery. Long conversations compact duplicate tool records and limit the space used by inherited history.

#### Fixed

- Fixed a Windows startup failure that prevented the desktop app and command line from loading the embedded executable lookup worker when creating a Work session.
- Tool completion times and event order stay consistent when the system clock moves backward. Open tool calls settle during session shutdown, and queued controls wait for the active compaction handoff.

## 0.2.1beta - 2026-12-16

### zh-CN

#### 发布状态

- [此候选](https://github.com/yangheng95/opencorvus/tree/v0.2.1-beta) 的 Windows 首次会话检查失败，安装包未公开。改动由 0.2.2beta 延续。

#### 升级前请读

- **从 0.2.0beta 或更早版本升级后，历史会话不会自动导入。** 首次打开旧数据库时，OpenCorvus 会先把快照保存到数据库同级的 `legacy-backups/`，再按第二代数据库格式（OCV2）创建空库。需要继续查看旧会话的用户，请在升级前另行备份数据目录并保留旧版。已使用 OCV2 的数据库会自动逐版迁移。

#### 新增

- 可从已有对话分叉，查看来源会话，并选择在独立的 Git 工作树中继续。项目历史引用可直接打开对应消息，核对当时的原文。
- 输入区的上下文用量条按完整窗口容量显示各类内容占用和剩余空间，还能逐个查看子智能体的上下文构成。
- 浏览器实时视图可查看智能体当前操作的页面。浏览器与计算机控制工具接入原生扩展宿主，相关选项可在设置中管理。
- 工作台侧栏支持搜索和阅读 PDF 文档及 Office 原件，浏览演示文稿缩略图，查看并复制电子表格公式。逗号或制表符分隔的文本草稿可按表格排序，并跳回对应源码。
- 同组图片支持连续浏览和联动对照。文件版本替换后，可在审阅时分别打开前后两份原件。

#### 调整

- 文件读取和路径查找支持批量请求，图片可按区域读取。部分只读工具可在流式响应期间并行执行，批量操作之间也可接收用户引导。
- 专家团包 2026.12.14.1 中，`advanced` 与 `frontend-replica` 使用已授权的原生 Browser Use 工具，视觉审查仍需通过 Browser Preview 登记证据。`squad-sdk` 说明了如何将经确认的本地模型上下文协议（Model Context Protocol，MCP）服务映射到原生工具。已有任务继续使用创建时锁定的专家团版本。

#### 修复

- 排队输入保留指定的模型变体。修复暂停、重排或恢复时队列编辑位置跳动，以及子会话删除后遗留的通知阻塞持续目标的问题。
- 修复长会话待机后遗漏压缩结果、进度预览出错时丢失命令结果的问题。
- 修复工作区网页预览中的相对链接、脚本模块和项目图片加载问题。首次提交后保留项目文件与未保存的编辑。
- 修复原生程序启动时因 Markdown 解析依赖访问浏览器文档对象而退出的问题。

### en-US

#### Release status

- [This candidate](https://github.com/yangheng95/opencorvus/tree/v0.2.1-beta) failed the first-session check on Windows. Its installers were not published. The changes carry forward to 0.2.2beta.

#### Before you upgrade

- **Upgrades from 0.2.0beta or earlier do not import past conversations.** When OpenCorvus first opens an older database, it saves a snapshot in `legacy-backups/` beside the database, then creates an empty database in the second-generation format (OCV2). If you need to consult past conversations, make a separate copy of your data directory and keep the previous app version before upgrading. Existing OCV2 databases migrate in place.

#### Added

- Fork a conversation, trace it back to its source, and optionally continue in a separate Git worktree. Open a project history citation to read the original message.
- The composer shows how much of the full context window each category uses and how much room remains. You can also inspect each subagent’s context separately.
- Browser Live View shows the page an agent is using. Browser and computer controls now run through the native extension host and can be managed in Settings.
- Search and read original PDF and Office files in a side panel, browse slide thumbnails, and inspect or copy spreadsheet formulas. Sort comma- or tab-separated drafts as tables and jump back to the corresponding source.
- Browse grouped images and compare them with linked views. When reviewing a file replacement, open the original files from both sides of the change.

#### Changed

- File reads and path searches accept batches, and image reads can target a region. Some read-only tools can run concurrently while a response streams. Users can steer work between operations in a batch.
- In Expert Squad revision 2026.12.14.1, `advanced` and `frontend-replica` use authorized native Browser Use tools while retaining Browser Preview evidence requirements. The `squad-sdk` guide explains how confirmed local Model Context Protocol (MCP) services map to native tools. Existing tasks keep their original squad revision.

#### Fixed

- Queued messages retain the requested model variant. Queue editing keeps its selection across pauses, reordering and resumption. Stale notifications from deleted child sessions no longer block continuous goals.
- Long sessions can pick up completed compaction results after standby. Command results survive progress preview errors.
- Workspace web previews resolve relative links, script modules and project images. Project files and unsaved edits survive the first submission.
- Fixed a native startup failure caused by a Markdown dependency accessing the browser document.

## 0.2.0beta - 2026-12-12

### zh-CN

#### 新增

- 输入区状态停靠栏展示缓存命中、上下文占用、模型、活跃智能体与用量，可展开当前会话或今日全局诊断；持续目标支持胶囊入口和就地编辑。
- 会话增加持久双通道消息队列：排队输入按独立轮次执行，中途引导在安全步骤边界送达；支持编辑、调整顺序、移除、提升与暂停后继续，并同步队列面板、API（Application Programming Interface，应用程序接口）和 SDK（Software Development Kit，软件开发工具包）。
- 记忆工具可检索本项目历史用户输入，并按真实会话与消息标识读取前后文；支持压缩前记录与归档会话，返回有界、脱敏的历史证据。
- 工作区 HTML（HyperText Markup Language，超文本标记语言）文件与代码、文件作品支持源码和沙箱实时预览切换，草稿修改可即时预览，表单可交互，并改善深色主题画布与全屏布局。
- Office 增加带真实页码的文档目录预览、横向文档与合并表格、宽表冻结列、堆叠和分析图表、基准线与趋势线，以及幻灯片旋转元素；同步生成、检查与技能说明。
- 上下文压缩保留用户原始消息身份与近期关键输入，由宿主准备摘要材料并流式生成续写检查点；超大历史可分段折叠。
- 提供可配置的操作系统沙箱、域名访问策略和 allow/ask/deny 权限规则；复合 Shell 命令按实际语法解析，拒绝规则优先。
- 支持11类生命周期钩子、命令或 HTTP 回调，以及工具执行前的参数更新和真实回调输出。Stop 绑定真实轮次完成；项目钩子使用全局信任清单，HTTP 回调默认检查私网目标与解析结果并拒绝重定向。
- 查看、读取和停止会话所属后台进程，并可向启用输入管道的进程写入标准输入或发送 EOF；支持显式保留 Shell 环境。可配置语言服务器提供代码查询和编辑后诊断。
- 提供在独立工作线程中运行的 QuickJS WebAssembly 脚本沙箱，支持 JavaScript/TypeScript，通过原权限系统组合5个只读代码与文件工具，每次脚本最多100次工具调用。
- 命令行可选择 `cli-minimal` 运行配置，按需省略完整工作环境的后台服务。默认 `studio-full` 提供完整工作环境。
- 文件编辑支持有界增量检查点，可回退文件并从对应对话处分叉；项目可配置工作区记忆写回。新增会话上下文与回退 API，并同步 SDK 和文档。
- 文件编辑器提供完整路径复制；未保存文件的离开与比较决策可直接保存草稿副本，并显示实际副本位置。
- 文件预览支持 JSON 树阅读，在保留原始文件内容的同时展开结构。
- 文件比较可下载当前选中的前后版本文本；带原名的附件链接可直接发起下载，作品下载提供已发起反馈。
- 原生替换操作展示实际成功与失败结果，帮助核对保存、重命名及历史版本替换后的文件状态。
- 表格正文增加使用原标题命名的独立阅读焦点；键盘可直接进入正文并使用浏览器原生滚动，再进入原列头排序控件。
- 命令行新增 `opencorvus session rollout` 会话检查子命令；`edit` 工具结果附带有界统一差异片段，便于直接核对单次改动。

#### 调整

- 全面应用极简圆角单色界面、精雕单色品牌徽标与即时弹出交互：主题收敛为浅色（Light）、深色（Dark）与跟随系统（System），升级黑曜石/钛白三切面单色徽标与中西文屏显字体回退链（优先调用 PingFang SC、HarmonyOS Sans SC、MiSans），去除侧栏导航、新建对话、设置搜索、更新日志次级动作与首页固有宽度起步胶囊的冗余静止线框，并为输入区（Composer）恢复细腻悬浮微层次；将顶栏工作区环境浮层重构为零布局回流的纯合成层悬浮面板，结合按项目作用域保留的 VCS（Version Control System，版本控制系统）/工作树/分支/文件空闲预热、桌面原生命令菜单后台预热、并行化 Git 源路径扫描以及模型选择器与遥测浮层无闪烁静默刷新，实现全站弹出层瞬时稳定展开；消除 Chat 模式与 Mission 模式之间的对话轮次智能体角色头部与多色角色图标分化，将 Mission 与专家团中的子智能体弱化为无外框的紧凑行内图标加名称（点击仍可在右侧面板查看完整子会话），正常完成轮次可展开完整过程，交付物面板按纯净文件名与相对目录降噪呈现。
- 工具执行升级为两阶段“流式后执行”管线；权限授权升级至 v3 规范化模式匹配（`allow_task`/`allow_project`）并保留历史 v2 账本兼容；编码默认工具面收敛至14项核心通用工具并按需通过 `capability_search` 揭示扩展能力，退役重复 `planner` 工具同时保留只读 `TaskPlan` 历史与 OpenAPI 连续性；生命周期钩子与扩展服务统一经扩展宿主分派。
- 定时任务的模型选择可按服务商检索，工具摘要使用当前界面语言并保留真实配置身份。
- 权限请求和历史提供原始操作、参数、作用对象与数量，断连记录明确说明恢复状态。切换权限模式后，存量会话的下一次调用按新设置生效，历史审计事实保留。
- 官网与双语仓库门面升级：首屏重构为高对比单色体系、实时多专家团交付舞台与四维实测指标带，新增三方品类定位对比（交互式编程助手、开发框架与 OpenCorvus 长程 Harness），提纯旗舰案例画廊交互与可展开委托规格；同步提供 Meridian Systematic 投研终端、双专家团自述系统论文（19 页 PDF 与 9,061 条可溯源主张网页）与可玩《黑曜防线》游戏案例，并升级深浅色自适应透明矢量品牌头图。
- 稳定跨轮提示词、工具顺序和会话环境；按服务商协议投影动态状态，改善缓存复用并提供缓存健康与上下文诊断。通用提示词遵循目标仓库自身的兼容与迁移规范，工具和记忆策略以实际声明为准。
- 能力结果默认显示摘要并可展开完整原文；上下文压缩交接使用更紧凑的披露。界面设计与实施专家可按需加载前端设计及网页作品专业技能。
- 智能体的文件编辑使用 `edit` 和 `write`。原 `apply_patch` 调用仍可在历史会话中查看，现有工具配置和自动化可改用当前文件编辑工具。
- 工具结果可直接打开完整已保存原文，结构化 JSON 更易阅读；复制保留原始字节，Markdown 标题保留作者大小写，历史剪枝展示实际计数。无原文读取恢复权限时，返回 UTF-8 安全首尾预览、省略数量和缩窄查询建议。

#### 修复

- 流式会话在可恢复的中断后按已有工具事实继续，保留取消及重试上限；脱离当前唤醒的工作进程不再误继承该唤醒的中止。
- 统一子代理的启动、继续、分叉与取消。单轮中止作用于所属会话，任务级停止或显式级联会按子会话归属清理。
- 项目实例关闭时按注册顺序逆序清理插件和钩子的订阅。后台进程输出保留分片边界处的完整 Unicode 字符，并按实际 UTF-8 字节数报告输出大小。
- 支持从已登记但已缺失的项目目录删除任务及关联会话，保持该目录的缺失状态。删除 Mission 期间的唤醒返回明确的已关闭错误，Mission 活动游标根据已提交的执行进展更新。
- 文件编辑工具明确标记新建与修改，让文件差异面板展示正确状态。
- 避免同一来源反复触发压缩，收敛编排上下文引用；修正文件检查点的并发与同毫秒顺序，以及文件回退重复应用。
- 会话压缩按即将发送的完整流式请求估算上下文用量。已覆盖的用户输入保留在摘要前，未覆盖和新输入继续按原顺序交接。
- 待机会话在持久消息、控制请求或租约状态发生变化时收到唤醒，减少空闲时的数据库轮询。
- 全局聊天的并发重试返回同一会话和首条消息，避免重复接纳输入导致请求失败。
- 工作台和归档搜索使用统一的任务更新时间排序，分页可以继续读取其余项目。
- 全权模式下，浏览器、电脑及专家团提供的 MCP（Model Context Protocol，模型上下文协议）工具通过统一的执行权限路径保留回执，支持既有的中断恢复。
- Linux RPM 安装包使用原生预发布版本顺序，支持从 Beta 升级到同版本正式包。桌面运行时的 Cookie 库升级到 0.18.3。
- 修复映射 IPv6 地址的私网访问判断、权限等待的实例生命周期和事件流结束后的监听清理。语言服务器共享并发启动，并在握手、查询或诊断完成后才按空闲期限回收。
- 表格生成合并同表列宽回查，减少原生进程反复冷启动；Office 渲染记录真实完成阶段。原生验收保留失败输入并覆盖完整四阶段生命周期，生产资源限制保持。
- 项目记忆中的待送达请求或其他会话目标只作为背景；本轮执行以实际送达对话和执行合同为准。
- 定时触发历史区分不可变创建时间 createdAt 与实际首次执行 startedAt；尚未执行时 startedAt 为 null，重试保留首次尝试时间，多个目标保留各自运行时间。
- 内建记忆读取、搜索和列表、定时任务列表/历史/事件查询，以及本地 skill/mission_skill 文档读取按只读观察分类；修改、破坏性操作和外部同名工具继续使用各自实际权限。
- 问题回复保留稳定选项值和自定义文本中的空白、换行；模型结果以 JSON 字符串表示自定义回答，明确转义的还原方法。
- 紧凑来源保留原始空白身份，对话气泡显示规范排队输入数量；侧聊引用和原始操作记录保持实际来源。
- 停止消息按界面语言提示并保留完整诊断；已打开的任务摘要与邮箱相对时间持续更新。
- 从 PDF 返回时恢复规范查找意图，同时保持已保存页面位置。
- 同名附件保留原始预览标签，避免把不同上传混为同一文件。
- 创建和编辑 Mission 草稿时保留项目上下文，避免控件失去实际项目归属。
- 表格列宽保留可读内容尺寸，原生与原件表共用正文阅读区域的命名和焦点边界。
- 将选择器解析器 css-what 固定为8.1.0、protobufjs固定为7.6.6，修复本轮锁定依赖审计报告的五项安全告警；真实优化与协议往返检查进入现有 CI。
- 脚本工具统一保存与预览结果；具备原文恢复权限时保留完整结果和日志。真实错误诊断、虚拟机超时、取消和资源错误按实际合同结清，长行预览明确边界。结果截断和 MCP（Model Context Protocol，模型上下文协议）上下文剪枝保留业务失败事实，避免把展示完成误写成业务成功。
- 历史会话检索使用带行标识的全文索引，完整响应预算同时覆盖正文和标题等元数据；保留可核对的原始身份并明确缩减范围。
- 已准入的取消请求即使超过请求等待期也继续完成执行结清，修正停止后界面仍报告运行的状态收敛。保持停止期间的排队顺序和编辑后的多行原文、首尾空白；摘要检查点不会提前结束当前轮次，队列清空后释放待机实例租约。
- 修复排队读锁取消后的唤醒、代理连接单次退役、渠道队列与会话绑定、HTTP 回调读取和流式响应清理，收紧路径、密钥、模板解析与网络策略边界。
- 合并重复 Git 状态扫描，减轻慢仓库对对话加载的阻塞；改善工具错误标签与完整诊断，支持复制和导出原始失败详情。文件导航遇到正在执行的操作时说明原因，工作详情导轨与压缩交接正文按共享图标几何对齐。
- 保持排队、待机续接与待送达交接期间的会话活跃态连续性；队列重试失败时保持停泊而不丢弃草稿，将编辑后的排队输入同步写入项目记忆；在取消期间重放显式唤醒、保留原引导身份、正确结清中途引导回复并遵守最终步工具调用。
- 保护已中止轮次的状态与投影不被后续状态覆盖；将后台进程实时输出进展及新用户输入与重复工具调用循环区分开；保持文件编辑按字面替换并区分未回答交接与用户同意。
- 保留聊天段落与列表项中的作者换行；居中悬浮遥测 HUD（Heads-Up Display，平视状态栏）并从编排器会话解析任务遥测；重连后按精确回复核销已接纳输入告警、保持对话框入场居中与问题操作栏稳定、在底部接纳回复后自动恢复对话流跟随滚动；折行显示长定时任务最近运行摘要、本地化专家团徽章、隐藏子代理卡片未完成原始 JSON、修复 Mission 草稿按钮拉伸与陈旧保存回执、确定性关闭禁用态提示浮层，并跳过非市场内置专家团的远端详情请求。

#### 升级影响与已知限制

- 这是 0.2 系列的预发布版本。Beta 安装包使用独立桌面更新通道；稳定通道用户可从版本发布页主动下载 Beta 安装包。
- 在具备受支持宿主后端的环境中，默认操作系统沙箱模式调整为 `workspace-write`（Windows 默认模式保护进程内文件写入并在 Shell 执行处平滑降级，显式指定沙箱模式保持 fail-closed；Windows 尚不提供内核级文件系统隔离，不能把路径检查当作同等安全边界）。域名策略也不代表完整网络隔离。仓库本地钩子须在用户全局 trusted_hook_projects 中授信，项目不能自行授信；内网 HTTP 钩子须显式设置 allow_private_network: true。脚本沙箱不提供宿主进程、环境、模块加载或直接文件/网络 API；WASM 线性内存上限64 MiB，栈上限1 MiB。
- 外观主题收敛为浅色、深色与跟随系统三项；已退役的 `planner` 工具继续保留只读 `TaskPlan` 历史记录与 OpenAPI 兼容接口。
- 代码智能需要可用且已配置的语言服务器；检查点数量有界，不代替项目备份。缓存效果依赖服务商、请求与历史变化，不保证固定命中率。
- 数据库自动升级至版本21，保留用户数据和历史任务结清事实，并为现有会话回填按顺序追加的事件日志。本版也加入历史全文索引与持久消息队列。请勿用旧版程序写入已升级的数据目录。升级后刷新旧页面，混合版本编辑未单独验收。
- 使用定时触发历史 API 的客户端须接收 createdAt 和可空 startedAt，Run 自身时间语义保持。任务客户端改用派生的 running/inactive 活动状态。跨任务作品引用采用 task_artifact 并提供精确定位信息。
- 阅读状态继续使用按真实服务、资源与发布内容隔离的有界进程内记忆，不保证页面刷新或进程重启恢复；下载已发起提示不等于已证明浏览器落盘完成。
- 调度中止仍是协作式，忽略信号的物理执行保留所有权直至结清；本版时间投影修正不代表新增执行调度或强制终止能力。
- Office 保持既有新建与检查范围；1904日期系统可检查但不能预览，新建使用1900。既有 Linux 字体、蜡烛图和 ZIP 资源预算限制保持。
- 界面证据限定已记录的桌面交互，不代表所有主题、读屏器、比例或原生窗口组合；macOS 安装包仍为临时签名，未经 Apple 公证。官网案例是有范围的研究记录，不是所有任务的性能保证。
- 旧剪贴板异常、桌面健康探测超时及 macOS 原生 OfficeCLI、Windows HTML 渲染无输出超时的底层原因仍未定案；新的安全修复和后续验收通过不能代替这些根因调查。
- 历史检索只提供背景证据，不授予本轮操作权限；结果受32 KiB（Kibibyte，1024字节单位）完整响应预算约束。中途引导等待安全步骤边界，不强制中断当前模型流或工具；停止默认保留尚未准入的队列供显式继续。没有原文读取恢复权限的超长工具结果只保留明确标记的首尾预览，未保存的中段须以更窄查询重新获取。

### en-US

#### Added

- The composer status dock shows cache hits, context usage, model, active agents and usage, with diagnostics for the current session or today across sessions. Continuous goals gain a pill entry and inline editing.
- Add a durable dual-lane session inbox: queued inputs run as separate turns, while steering arrives at safe step boundaries. Edit, reorder, remove, promote and resume parked items through the queue panel, API and SDK.
- Search this project's historical user inputs and read surrounding context using actual session and message identities, including pre-compaction records and archived sessions. Results are bounded, redacted historical evidence.
- Switch workspace HTML files and code/file artifacts between source and live sandbox previews, including draft updates and interactive forms. Improve dark-theme canvas readability and full-screen layout.
- Add document TOC previews with actual page numbers, landscape documents and merged tables, frozen spreadsheet columns, stacked and analytical charts, reference lines and trendlines, and rotated slide elements. Align generation, inspection and skill documentation.
- Context compaction retains original user-message identities and recent key inputs. The host prepares a streaming continuation summary and folds exceptionally large histories in segments.
- Configure OS sandboxing, domain-access policies and allow/ask/deny permission rules. Parse compound shell syntax and give denial rules precedence.
- Configure 11 lifecycle hook events with command or HTTP callbacks, pre-tool argument updates and actual callback output. Bind Stop to actual turn completion, use a global trust list for project hooks, and check private HTTP targets and resolved addresses while rejecting redirects by default.
- Inspect, read and stop session-owned background processes. Write to standard input or send EOF to processes started with input piping. Explicitly persist shell environments and use configured language servers for code queries and diagnostics after edits.
- Run JavaScript/TypeScript in a QuickJS WebAssembly sandbox on a separate worker thread, combining five read-only code/file tools through existing permissions with at most 100 tool calls per script.
- Use the optional `cli-minimal` command-line runtime profile to start core services only. The default `studio-full` profile provides the full workspace.
- Use bounded incremental file checkpoints to rewind files and fork the corresponding conversation. Configure workspace-memory writeback. Add session context and rewind APIs with matching SDK and documentation.
- Copy full paths from file editors. Unsaved-file departure and comparison decisions can save draft copies directly and show the actual saved location.
- Read JSON file previews as expandable trees while retaining the original file content.
- Download the selected before/after comparison text. Named attachment links initiate downloads directly, and artifact downloads report initiation.
- Native replacement actions display their actual success or failure outcomes, helping reconcile files after saving, renaming and historical replacement.
- Table bodies have a separate reading focus named with the original title. Enter the body to use native browser scrolling, then continue to the existing sortable column headers.
- Add the `opencorvus session rollout` CLI subcommand and append a bounded unified diff snippet to `edit` tool output for direct verification of each edit.

#### Changed

- Converge the interface to a refined monochrome design system, faceted monochrome brand emblem and instant-open floating surfaces across Light, Dark and System themes: prioritize precision CJK/Latin screen fonts (`PingFang SC`, `HarmonyOS Sans SC`, `MiSans`), eliminate redundant resting wireframe borders across rail navigation, New Chat, settings search, release-notes actions and intrinsic-width home starter chips, restore subtle tactile micro-elevation on the composer, convert the workspace Environment popover into a zero-reflow GPU-composited overlay backed by scoped idle prewarming (VCS, worktrees, branches, root files, and Tauri native command menus), parallelized Git source-path reads, and flicker-free silent model/telemetry refreshes, unify Chat and Mission conversation turns without per-role headers or role-costume icons, de-emphasize Mission and Expert Squad subagents to borderless inline icon-plus-name chips (opening full transcripts in the right dock on demand), expand completed turns cleanly, and de-noise project deliverables to clean filenames and relative paths.
- Modernize tool execution into a two-phase stream-then-execute pipeline; upgrade permission grants to normalized v3 rules (`allow_task`/`allow_project`) while preserving historical v2 ledger compatibility; slim the default coding tool surface to 14 universal tools with on-demand `capability_search` reveal, retire the duplicate `planner` tool while retaining read-only `TaskPlan` history and OpenAPI continuity, and unify lifecycle hook and service dispatch through the extension host.
- Search scheduled-task models by provider. Tool summaries follow the interface language and retain the actual configuration identity.
- Permission requests and history expose original operations, arguments, resources and counts; disconnected records explain their recovery state. Permission-mode changes apply to the next invocation in existing sessions while retaining historical audit facts.
- Upgrade the public website and bilingual repository storefront with a monochrome brand palette, interactive Hero Mission Stage, four-metric engineering proof bar, three-way category positioning matrix (interactive copilots vs DIY agent SDKs vs OpenCorvus long-horizon harness), streamlined flagship case disclosures, and theme-adaptive transparent vector README banners—alongside the live Meridian Systematic quant terminal, 19-page self-authored systems paper, and playable Obsidian Bastion game.
- Stabilize prompts, tool ordering and session environments across turns, projecting dynamic state according to provider protocols. Improve cache reuse and expose cache-health and context diagnostics. Universal prompts follow the target repository's compatibility and migration rules, with tool and memory guidance grounded in actual declarations.
- Show capability summaries with expandable complete originals and use compact disclosures for compaction handoffs. Interface-design and implementation specialists can load professional frontend-design and web-artifact skills on demand.
- Agent file editing uses `edit` and `write`. Historical `apply_patch` calls remain visible in conversations, and existing configurations and automations can use the current file-editing tools.
- Open complete saved tool results directly, improve structured JSON reading, preserve raw copied content and authored Markdown heading case, and disclose actual history-pruning counts. Without original-file recovery permission, return UTF-8-safe head/tail previews, omitted counts and narrower-query guidance.

#### Fixed

- Resume recoverable streaming-session interruptions from existing tool facts, honoring cancellation and bounded retries. Detached workers no longer inherit cancellation from the wake they have left.
- Unify subagent launch, resume, fork and cancellation. A single-turn abort applies to its owning session. Task-level stops and explicit cascading stops apply to the associated child sessions.
- Clean up plugin and hook subscriptions in reverse registration order when a project instance closes. Background process output preserves complete Unicode characters across chunk boundaries and reports the actual UTF-8 byte count.
- Delete tasks and associated sessions even after the registered project directory has disappeared, leaving the directory absent. Report a closed Mission when a wake races with deletion, and update the Mission activity cursor from committed execution progress.
- Report whether the edit tool created or modified a file so the file diff shows the correct status.
- Stop repeated compaction of the same source and bound orchestrator context references. Correct concurrent checkpoint capture, same-millisecond ordering and overlapping file rewinds.
- Estimate compaction using the complete prepared streaming request. Covered user inputs precede the checkpoint, and uncovered and new inputs retain their original order.
- Wake standby sessions when durable messages, control requests or leases change, reducing idle database polling.
- Converge concurrent Global Chat retries on the same session and first message, preventing failures caused by admitting the input twice.
- Use the same task update time for sorting and pagination across Work Ledger and Archive search.
- Preserve execution receipts and interruption recovery for browser, computer and Expert Squad Model Context Protocol (MCP) tools in Full access mode.
- Encode prerelease versions in Linux RPM metadata so the matching stable package sorts after the Beta. Update the desktop runtime's cookie library to 0.18.3.
- Correct private-network checks for IPv4-mapped IPv6 addresses, permission-wait instance lifetimes and event-stream listener cleanup. Language servers share concurrent startup and become eligible for idle shutdown after handshakes, queries and diagnostic waits settle.
- Batch column-width readback per worksheet to reduce repeated native cold starts, and report actual completed Office-rendering stages. Native qualification retains failure inputs and budgets the complete four-stage lifecycle while keeping production resource limits.
- Treat remembered pending inputs and other sessions' goals as background. The delivered conversation and execution contract establish the current turn's work.
- Separate immutable Fire creation time, createdAt, from its first actual execution, startedAt. Unstarted fires return null; retries retain the first attempt, and target runs retain their own timestamps.
- Classify built-in memory reads/search/lists, scheduled-task lists/history/events, and local skill/mission_skill document loading as observations. Mutations, destructive actions and same-name external tools retain their concrete permission effects.
- Retain stable question-option values and whitespace/newlines in custom answers. Model results represent custom answers as JSON strings and describe how to recover their escaped text.
- Retain original whitespace identity in compact sources and show canonical queued-input counts in conversation bubbles. Side-chat quotations and original-operation records retain their actual provenance.
- Localize stopped-message guidance while preserving full diagnostics. Keep open work summaries and mailbox relative ages current.
- Restore canonical PDF find intent on return while retaining the saved page position.
- Retain original preview labels for same-name attachments, preserving the identity of distinct uploads.
- Retain project context in Mission creation and draft-edit controls.
- Preserve readable table column widths. Native and original-file tables share named body reading regions and visible focus boundaries.
- Pin css-what to 8.1.0 and protobufjs to 7.6.6, addressing the five security advisories reported against this locked graph. Real optimizer and protocol round-trip checks join the existing CI.
- Unify script-result saving and previews, retaining complete results and logs when original-file recovery is permitted. Settle actual error diagnostics, VM timeouts, cancellation and resource errors through their concrete contracts, and disclose long-line preview boundaries. Truncated results and pruned MCP context retain business failures instead of equating presentation completion with business success.
- Use rowid-keyed full-text history indexes and budget complete responses, including titles and other metadata. Retain verifiable original identities and disclose reduced fields.
- Complete settlement of admitted cancellations even after the request wait expires, correcting stopped work that continued to appear active. Preserve queue order during Stop and edited multiline text with leading/trailing whitespace. Keep compaction checkpoints within their actual turn, and release standby instance leases once the queue drains.
- Correct cancelled-reader lock wakeups, single-flight proxy retirement, channel queues and session bindings, HTTP-hook body limits and stream cleanup; tighten path, credential, template-parser and network-policy boundaries.
- Deduplicate Git status scans to reduce slow-repository conversation-loading delays. Improve tool error labels and allow copying and exporting complete failure diagnostics. Explain when active operations block file navigation and align work-detail rails and compaction handoffs with shared icon geometry.
- Keep session activity continuous across next-turn, standby-continue and pending-delivery handoffs; keep inbox retries parked without clearing drafts and carry edited queued inputs into project memory; replay explicit wakes through cancellation, retain original steering identity, settle steered replies and honor final-step tool calls.
- Guard aborted turn status and projection against overwriting terminal state; distinguish live background process output progress and new user inputs from repeated tool-call loops; keep file edits literal and distinguish unanswered handoffs from user consent.
- Preserve authored line breaks in chat paragraphs and list items; center the floating telemetry HUD and resolve Task HUD telemetry from the orchestrator session; reconcile accepted input warnings with exact replies after reconnect, keep dialogs centered during entry with stable question actions, and resume transcript follow after accepting a reply at the bottom; wrap long scheduled last-run summaries, localize Expert Squad badges, suppress partial pending raw JSON in subagent cards, fix Mission draft button stretching and stale saved receipts, deterministically dismiss disabled tooltips, and skip non-market IDs when querying Expert Squad market details.

#### Upgrade impact and known limitations

- This is a prerelease of the 0.2 series. Beta installers use the dedicated desktop update channel, and stable-channel users can download the beta installer from its release page.
- Default OS sandbox mode is now `workspace-write` when a supported host backend is available (on Windows, default mode protects in-process file writes while degrading shell execution gracefully until an explicit sandbox mode is requested; explicit sandbox modes remain fail-closed, and path checks are not equivalent to kernel-level filesystem isolation). Domain policies do not imply complete network isolation. Repository-local hooks require user-global trusted_hook_projects approval and cannot self-authorize; private-network HTTP hooks require explicit allow_private_network: true. The script sandbox exposes no host process/environment, module loader or direct file/network APIs; WASM linear memory is capped at 64 MiB and the stack at 1 MiB.
- Theme choices are now converged to Light, Dark and System; the retired `planner` tool retains read-only `TaskPlan` history and OpenAPI compatibility.
- Code intelligence requires available, configured language servers. Bounded checkpoints do not replace project backups. Cache effectiveness depends on providers, requests and history changes; no fixed hit rate is guaranteed.
- The database automatically migrates to version 21, preserving user data and historical task settlement facts while backfilling an ordered, append-only event log for existing sessions. This release also adds full-text history indexes and the durable inbox. Do not write upgraded data directories with older binaries. Refresh older pages after upgrading. Mixed-version editing has not been separately qualified.
- Fire-history API clients must accept createdAt and nullable startedAt. Individual Run timestamps keep their meaning. Task clients use derived running/inactive activity. Cross-task artifact references use task_artifact with an exact locator.
- Reading state remains bounded process memory scoped to the actual service, resource and published content; refresh/restart restoration is not guaranteed. Download initiation feedback does not prove completion on the browser's filesystem.
- Scheduler cancellation remains cooperative. Physical work ignoring cancellation retains ownership until settlement; corrected time projection adds neither a new scheduler nor forced termination.
- Office retains its declared authoring/inspection scope. The 1904 date system is inspectable but unsupported for preview; new workbooks use 1900. Existing Linux-font, candlestick and ZIP resource-budget limitations remain.
- Interface evidence covers recorded desktop interactions, not every theme, screen reader, scale or native-window combination. macOS installers remain ad-hoc signed without Apple notarization. Website cases are scoped research records, not performance guarantees for every task.
- The underlying causes of older clipboard anomalies, desktop health-probe timeouts and macOS native OfficeCLI / Windows HTML-renderer inactivity timeouts remain undetermined. New security fixes and later passing checks do not replace those investigations.
- Historical retrieval supplies background evidence, never authorization for the current turn, within a complete 32 KiB response budget. Steering waits for a safe step boundary and does not force-abort active streams or tools. Stop preserves unadmitted queued inputs by default for explicit resumption. Oversized tool results without original-file recovery permission retain only clearly marked head/tail previews; unsaved middle content requires a narrower query.

## 0.1.63 - 2026-12-08

### zh-CN

#### 新增

- 用量页面可导出当前所选期间的模型明细 CSV，保留原始调用数、令牌数、费用与计价覆盖数据，并附期间、时区及起止时间；列名随界面语言切换。
- 树状作品支持组合多个搜索词，在同一节点的名称、说明与元数据中查找，并保留真实祖先路径。
- 网络图可按节点原始标识、名称、分组和元数据组合检索，继续定位真实节点及相邻关系。
- 时间线详情展示活动和分组的原始标识，便于区分同名记录并核对原始数据。

#### 调整

- 原生代码、差异、Notebook 与终端阅读器共享当前代码字体来源；终端无障碍名称和输出提示随界面语言更新。
- 改善深色界面的交互提示、命令菜单、输入区、侧聊、邮箱、任务看板及设置对比度，统一强调色前景与小型图标按钮的视觉层次。
- 通用定时调度增加每轮默认五分钟的中止信号期限，并记录被合并的触发与超时事实。两个具有内部进度围栏的长生命周期协调轮询继续由其自身执行期限控制。
- 工具重复检测扩展至一至四个调用组成的相同输入周期，超过六轮时给出明确反馈；仍按会话隔离并在两分钟无新调用后重置。

#### 修复

- 原生“跳转到行”对话框在语言切换后保留已输入值及校验状态，重复快捷键回到现有输入框。
- 同名文件的编辑器、预览和关闭操作提供实际路径身份；移动文件后的搜索刷新保留当前操作应有的焦点归属。
- 修正原生列表的分页边界导航及包含特殊字符的选项焦点定位。
- 对话源码定位按实际目标的测量结果完成滚动结算，避免虚拟列表后续测量覆盖阅读落点。
- 已保存的会话文件差异随实时事件及重新连接更新，优先打开可读比较并尊重读者主动选择。快照功能仍须显式启用。
- 对话导出保留上传附件原名；已完成工具产生的图片进入 Markdown 和离线 ZIP，按原始媒体声明识别图片类型。
- 终端作品在尺寸变化、切换工作或项目返回时保留适用的逻辑行阅读位置与跟随意图，修正原生视口重排后的陈旧滚动位置。
- 已发布音视频在离开并返回项目后恢复各自的原生播放秒数；退役时暂停，返回后由用户主动播放。
- Provider 审计保留取得响应前失败的固定异常类别及已知传输错误码，包括当前 Windows 运行时实际提供的 ConnectionRefused 原值，便于区分有证据的网络失败与未知原因。
- 网页读取工具明确拒绝零、负数和非有限的超时值，合法正数秒数仍使用原默认值和上限。

#### 升级影响与已知限制

- 数据库保持版本 15，既有自动迁移保留用户数据。升级后刷新旧页面；混合版本编辑未单独验收。
- 阅读状态仍为按真实服务、资源与发布内容隔离的有界进程内记忆，不保证刷新或重启恢复。音视频恢复针对已取得元数据且时长有限的已发布资源，不保证直播、未知时长或跨刷新恢复。
- 已保存的文件比较依赖显式设置 snapshot=true，默认关闭；实时更新不会补造从未捕获的历史快照。
- 调度超时请求协作中止，不强制宣称底层执行已结束；忽略中止的执行保持所有权直至物理结清。工具周期检测只覆盖声明的长度、阈值和输入一致范围。
- Office 仍按声明的新建与检查范围交付，1904 日期系统可检查但不支持预览，新建使用 1900；部分 Linux 字体可能丢失 PDF 可提取文字。蜡烛图和 ZIP 继续采用既有时间戳及资源预算。
- 界面复核以已记录的桌面 Web 交互为范围，不代表全部主题、比例、读屏和原生窗口组合；macOS 安装包仍为临时签名，未经 Apple 公证。
- 旧剪贴板异常、桌面健康探测超时及一次 macOS 原生 OfficeCLI 列检查无输出的底层原因仍未定案。传输诊断改进或后续检查通过不等于这些历史问题全部根治。

### en-US

#### Added

- Export model usage for the currently selected period as CSV, retaining exact call, token, cost and pricing-coverage values together with the period, time zone and interval boundaries. Column labels follow the interface language.
- Search tree artifacts with multiple terms across each node's name, description and metadata while retaining its real ancestor path.
- Search network nodes by original identity, name, group and metadata, retaining navigation to the actual nodes and their neighboring relationships.
- Timeline details show original event and group identifiers, helping distinguish same-name records and reconcile source data.

#### Changed

- Native code, diff, Notebook and terminal readers share the current code-font source. Terminal accessible names and output notices follow the interface language.
- Improve contrast across dark interaction notices, command menus, composers, side chats, mailbox cards, mission boards and settings; align accent foregrounds and small icon-button hierarchy.
- General scheduled runs now receive a default five-minute abort-signal deadline, with diagnostics for coalesced ticks and timeouts. Two long-lived orchestration polls retain their existing internal progress fences instead.
- Repeated-tool detection covers cycles of one to four calls with identical inputs, reporting cycles exceeding six repetitions. History remains session-scoped and resets after two minutes without another call.

#### Fixed

- Preserve entered values and validation state in native Go to line dialogs across language changes; repeated shortcuts focus the existing input.
- Expose actual path identity for same-name file editors, previews and close actions. Preserve the current operation's focus ownership when search results refresh after a file move.
- Correct native list page-boundary navigation and focus lookup for option keys containing special characters.
- Settle conversation-source navigation against the measured target so later virtual-list measurements preserve the reading destination.
- Update saved session file comparisons through live events and reconnect snapshots, prefer readable comparisons and retain explicit reader selections. Snapshot capture still requires explicit configuration.
- Retain uploaded attachment names in conversation exports. Include completed-tool images in Markdown and offline ZIP exports using their original media declarations.
- Retain applicable logical-line reading positions and follow intent in terminal artifacts across resizing, work switches and project returns; correct stale native viewport positions after reflow.
- Restore native playback seconds for published audio and video when returning to a project. Retired readers pause, and playback resumes only through user action.
- Retain fixed exception categories and known transport error codes in Provider audits when fetching fails before a response, including the current Windows runtime's literal ConnectionRefused code, separating recorded network facts from unknown causes.
- Reject zero, negative and non-finite web-fetch timeouts explicitly. Valid positive seconds retain the existing default and upper bound.

#### Upgrade impact and known limitations

- The database remains at version 15 with data-preserving automatic migrations. Refresh older pages after upgrading; mixed-version editing has not been separately qualified.
- Reading state remains bounded process memory scoped to the actual service, resource and published content; refresh or restart restoration is not guaranteed. Media restoration covers published resources with loaded metadata and finite duration, not live streams, unknown duration or cross-refresh recovery.
- Saved file comparisons require explicit snapshot=true configuration and are disabled by default. Live updates do not reconstruct historical snapshots that were never captured.
- Scheduler timeouts request cooperative cancellation; they do not establish that physical execution has ended. An execution ignoring cancellation retains ownership until it settles. Tool-cycle detection covers only its declared lengths, threshold and input-equality scope.
- Office remains within its declared authoring and inspection scope. The 1904 date system is inspectable but unsupported for preview; new workbooks use 1900. Some Linux fonts may lose extractable PDF text. Candlesticks and ZIP files retain their existing timestamp and resource budgets.
- Interface qualification covers recorded desktop Web interactions, not every theme, scale, screen-reader or native-window combination. macOS installers remain ad-hoc signed and are not Apple-notarized.
- The underlying causes of older clipboard anomalies, desktop health-probe timeouts and one macOS native OfficeCLI column inspection producing no output remain undetermined. Better transport diagnostics or later passing checks do not establish that all historical issues are resolved.

## 0.1.62 - 2026-12-07

### zh-CN

#### 新增

- 工作台首页提供品牌引导、带示例的工作起步卡片和模型连接入口，更清楚地区分开始对话、持续目标与服务商准备。
- 专家团市场提供可搜索、按 Code/Work 筛选的卡片画廊和详情预览；服务商设置突出已连接与热门入口，保留完整目录。
- 外观设置提供主题预览卡片，以及紧凑、标准、舒适三个界面比例快捷项（90%、100%、110%），沿用现有偏好保存机制。
- 带动画的 3D 模型提供暂停和继续按钮，暂停时仍可旋转、缩放与重置镜头。
- 原生工作簿提供撤销、重做和键盘可操作的缩放控件；工作表栏操作具有随界面语言切换的无障碍名称。
- 时间线可定位当前所选活动，网络图可在保持当前倍率时居中所选节点或边。

#### 调整

- 统一七套主题下的工作台、设置、卡片、操作按钮、提示、选中标签和边框层次，改善深浅主题中的强调色可读性、路径截断和代码选择可见性。
- 返回同一作品时，代码、双栏差异、图表、流程图、PDF 与 Notebook 保留各自适用的阅读状态；按真实服务、资源和发布内容隔离，复用现有有界内存来源。
- 定时任务的手动运行入口、运行中工作链接、进度与后续计划提示更明确；运行时仍可查看当前工作，返回定义后继续观察真实结果。
- 图表交付提示明确要求正数、负数与零值标签可读，避免文字与柱体同色，并为极值标签留出空间；保持作者数据与图表含义。

#### 修复

- 混合分组时间线为未分组的普通活动提供明确分组，背景区间保留原有语义，避免合法活动被原生视图遗漏。
- 日期列保留数字占位值的真实类型，不再把数字强行解释为日期；地图命名跳过空白属性，继续选择实际有内容的标签。
- 当前工作从运行转为静止时重新核对已打开文件；外部文本更新通过原生编辑事务映射阅读位置与选区，避免无关更新把阅读带回文件开头。
- 代码与 Notebook 单元在真实工作切换后保留搜索、选区、滚动和换行意图；Notebook 正文具有可聚焦的命名阅读区域。
- 双栏差异保留成对阅读状态，原生折叠上下文可共同展开；切换自动换行后，插入、删除、不等长内容和尾部仍按真实差异块对齐。
- 项目首页及其它没有活动会话的表格也能保存当前资源的筛选、排序和页码；CSV 原文与表格切换保留各自阅读状态。
- PDF 在预览对话框中正确适配可用高度，保留页码、缩放意图和旋转；交付物标题与操作在阅读正文时保持可用。
- 嵌入式幻灯片调整宽度后继续使用幻灯片模式；导出 Markdown 时把讲者备注作为原文保留，避免 Markdown 标记改变内容。
- 展开的音频使用完整工作区宽度定位播放位置，视频在可用工作区高度内完整呈现。
- 图表通过真实 Blob 下载原生 PNG，并使用完整作者标题命名；作品、工作表及对话导出保留标题中各个路径样式片段，安全转换分隔符。
- 恢复图表交互时读取实际原生输入数据和交互信号，保留筛选与选择，同时让新容器尺寸和当前主题继续决定布局。
- 原生表格拖动控件在结束或取消后释放监听器；Office 工作簿静态预览保留真实标题，避免交互工作表栏遮挡末尾数据。
- 离开并返回定时任务设置时保留尚未完成的手动操作归属，持续刷新真实运行结果；耗尽的计划明确显示后续运行状态。
- 持续集成在每个作业的独立目录提前准备一次锁定的 Office 渲染浏览器，隔离业务测试复用同一依赖，避免重复冷下载占用单文件验收期限。

#### 升级影响与已知限制

- 数据库仍为版本 15，既有自动迁移保留用户数据。升级后刷新旧页面；旧版与新版混合编辑未单独验收。
- 阅读状态与草稿是有界的进程内记忆，不保证刷新或重启恢复；双栏差异的跨宽度重排不保证任意源码内容锚点保持。
- Office 保持声明的新建与检查范围；1904 日期系统可检查但预览不支持，新建报表使用 1900。部分 Linux 字体输出仍可能丢失 PDF 可提取文字。
- 蜡烛图仍使用正整数 Unix 秒且最大为 8640000000000；ZIP 保持 64 MiB、2000 成员和单成员 4 MiB 预算，原件继续按声明字符集解码。
- 本轮界面复核以桌面 Web 工作台和已记录交互为范围，不代表所有主题、比例与原生窗口组合均已验收；macOS 安装包仍为临时签名，尚未经过 Apple 公证。
- 旧剪贴板值异常、桌面健康探测超时，以及一次 macOS 原生 OfficeCLI 列检查无输出的底层原因仍未定案；不因本轮界面改进或重新验收通过而宣称这些历史问题全部根治。

### en-US

#### Added

- The workbench home presents branded onboarding, example-led starter cards and a model-connection entry, making chat, continuous goals and provider preparation easier to find.
- Browse a searchable Expert Squad card gallery with Code/Work filters and detail previews. Provider settings highlight connected and popular entries while retaining the complete catalog.
- Appearance settings offer theme preview cards and Compact, Standard and Comfortable scale presets at 90%, 100% and 110%, using the existing preference-saving mechanism.
- Animated 3D models provide Pause and Resume controls; rotation, zoom and Reset camera remain available while paused.
- Native workbooks expose Undo, Redo and keyboard-operable zoom controls. Worksheet-bar actions have accessible names in the current interface language.
- Locate the currently selected timeline event, or center selected network nodes and edges while keeping the current zoom level.

#### Changed

- Align workbench and settings cards, actions, feedback, selected tabs and borders across seven themes, improving accent contrast, path truncation and code-selection visibility in light and dark appearances.
- Returning to the same publication restores the applicable reading state for code, paired diffs, charts, diagrams, PDFs and Notebooks. Existing bounded memory remains scoped to the actual service, resource and published content.
- Scheduled-task manual runs, links to running work, progress and future-run information are clearer. Open the current work during execution and return to its definition to continue observing the real result.
- Chart-delivery guidance explicitly covers readable positive, negative and zero-value labels, contrasting text and bars, and space for extreme labels while retaining authored data and meaning.

#### Fixed

- Give ordinary ungrouped events a visible group in mixed-group timelines, retaining background-range semantics so valid events remain visible in the native view.
- Preserve the actual type of numeric placeholders in date columns instead of coercing them to dates. Skip blank map properties when choosing a meaningful feature label.
- Recheck open files when current work becomes inactive. Map reading positions and selections through native text updates so unrelated external changes preserve the current reading location.
- Retain search, selections, scroll and wrapping intent for code and Notebook cells across actual work switches. Notebook body content has a named, focusable reading region.
- Retain paired diff reading state and expand native collapsed context together. Wrapping changes preserve alignment for insertions, deletions, unequal source lengths and trailing content.
- Keep filters, sorting and pages for the current table resource even on a project home without an active conversation. Preserve independent reading positions when switching between CSV source and table views.
- Fit PDFs within preview-dialog height while retaining page, zoom intent and rotation. Keep delivery-preview titles and actions available while reading the body.
- Keep embedded presentations in slide mode after width changes. Preserve speaker notes literally in Markdown exports so Markdown syntax cannot reinterpret their content.
- Use the full expanded workspace width for audio seeking and fit video within the available workspace height.
- Download native chart PNGs through real Blob resources and name them from complete authored titles. Artifact, worksheet and conversation exports retain every path-like title segment while safely converting separators.
- Restore chart interactions from actual native input data and signals, retaining filters and selections while current container dimensions and theme determine layout.
- Release native spreadsheet drag listeners after completion or cancellation. Keep real captions in static Office workbook previews while preventing the interactive worksheet bar from covering final rows.
- Retain pending manual-run ownership when leaving and returning to scheduled-task settings, refresh actual progress, and clarify future-run status for exhausted schedules.
- Prepare the pinned Office-rendering browser once in each CI job's own directory before isolated business checks, keeping repeated cold downloads outside individual acceptance deadlines.

#### Upgrade impact and known limitations

- The database remains at version 15 with data-preserving automatic migrations. Refresh older pages after upgrading; mixed-version editing has not been separately qualified.
- Reading state and drafts use bounded process memory; restoration after refresh or restart is not guaranteed. Paired-diff reflow across different widths does not guarantee arbitrary source-content anchors.
- Office support remains within its declared authoring and inspection scope. The 1904 date system is inspectable but unsupported for preview; new workbooks use 1900. Some Linux font output may still lose extractable PDF text.
- Candlesticks still use positive integer Unix-second timestamps up to 8640000000000. ZIP limits remain 64 MiB, 2000 members and 4 MiB per member; decode originals using their declared charset.
- Interface qualification covers the desktop Web workbench and recorded interactions, not every combination of theme, scale and native window. macOS installers remain ad-hoc signed and are not Apple-notarized.
- The underlying causes of older clipboard-value anomalies, desktop health-probe timeouts and one macOS native OfficeCLI column inspection producing no output remain undetermined. Interface improvements or a later passing check do not establish that all these historical issues are resolved.

## 0.1.61 - 2026-12-05

### zh-CN

#### 新增

- 工具面板提供独立的「交付物」入口，集中打开当前会话和 Task 已发布的文件与交互作品，并区分任务验收内容。
- 网络图可查看所选节点与边的完整身份、属性、方向和权重，支持上一个/下一个匹配节点、Enter/Shift+Enter 导航及清除选择。
- 目录树支持方向键、Home/End、Enter/空格导航和展开；长名称、说明及属性在原节点内完整换行阅读。
- 文档作品提供章节目录，复用文件编辑器的真实标题导航；缺失章节保留明确提示。
- 地图与蜡烛图提供显式的完整数据取景按钮，调整原生视图后可恢复全范围。
- 独立表格可一键清除搜索与排序并回到第一页，恢复完整原始视图。

#### 调整

- 切换工作后返回时间线、蜡烛图、地图、3D 模型和网络图时恢复其当前阅读视图；状态按服务身份和发布内容隔离。
- 代码与差异两侧保留各自的搜索选项，终端与网络图保留查询内容；目录树和网络图使用统一 Unicode 搜索折叠，原数据保持原文。
- ZIP 成员搜索支持空格分隔的多个词，成员路径需同时匹配全部词；英文文件/文件夹计数和只读原文预览标识更清楚。
- Windows 进程依赖遵循明确的单程序名或路径加独立参数合同；把程序和参数合成一个 command 字符串会返回 ENOENT，应拆为程序与参数列表。

#### 修复

- Task 稀疏历史按连续已覆盖尾部推进分页游标，保留受保护主消息时仍能读取中间历史；补载消息后同步恢复对应交付物。
- 输入获得持久接纳回执后及时释放输入框，工作继续执行时可发送后续消息，并保留较新草稿与原有作用域隔离。
- 接近对话底部的历史定位在真实可达滚动边界完成，避免等待超出页面高度的位置而阻塞后续滚动。
- Agent 活动摘要先解析完整 Markdown 再限制显示长度，避免在截断的链接或标记中产生误导内容。
- Write、Edit 和 ApplyPatch 的真实工具结果返回格式化前后差异，说明实际提交到磁盘的内容；已记录的文件修改显示来源与不完整原因。
- 延迟加载的工具证据完整读取后才合并文件修改；长来源说明旁仍保留文件身份，并提示较早未加载消息可能包含更多修改。
- 仪表盘保留极小数值的有效数字，筛选项明确区分数字、文本、布尔值、空值与空文本。
- 工作簿导出按真实单元格类型保留布尔值，读取原生富文本值时保留有效换行；子编辑器消费 Alt 组合键后不再误激活菜单。
- 表格翻页保持未变的筛选与排序输入身份，工具正文展开状态随真实更新刷新，避免错误复位或显示过期内容。
- 时间线隐藏时保留原生测量，溢出的分组可滚动浏览，Ctrl 加滚轮继续控制时间缩放。
- 网络图在原生投影中隔离节点与边的内部身份，保留原始 ID 和端点；修复同名节点/边相互混淆。
- 新发布的蜡烛图对超出可表示日期范围的时间返回原始行号、时间与上限；历史原件在作品内解释错误并继续提供完整下载，其它作品保持可读。
- 修复 Vega-Lite 图例选择带显式 clear 设置时的编译和清除行为；嵌套作品展开时，Escape 先关闭作品工作区再关闭所属对话框。
- CSV/TSV 文本排序按符号、数量级和有效数字精确比较，支持超出有限十进制库指数范围的科学计数法，保留原字符串、零和等值项的稳定次序。
- Notebook 导出的图片输出使用可显示的 Markdown 图片引用，并保留同目录原件资源。
- cross-spawn 更新至 7.1.1，修复 Windows 命令参数解释漏洞；minimatch 更新至 11.0.10，修复共享匹配缓存的选项原型处理漏洞。
- 完整 Windows 测试采用独立的四小时预算；MCP 测试回执原子发布，调度测试使用真实已保存到期时间，流式重试测试只缩短故意停顿尝试的期限。

#### 升级影响与已知限制

- 数据库仍为版本 15，既有自动迁移保留用户数据；升级后刷新旧页面，旧版与新版混合编辑未单独验收。
- 阅读视图、搜索选项和编辑草稿属于有界内存状态，不保证页面刷新或跨应用重启恢复。
- 蜡烛图仍要求每个时间一个区间，时间为正整数 Unix 秒且不超过 8640000000000；历史超界数据保留原件，不猜测单位或替换数值。
- 原件解码按声明字符集处理；ZIP 保持 64 MiB、2000 成员和单成员 4 MiB 预算。
- Office 保持声明的新建与检查范围；1904 日期系统可检查但预览不支持，新建报表使用 1900 系统。部分 Linux 字体生成 PDF 后仍可能丢失可提取文字；macOS 安装包为临时签名，尚未经过 Apple 公证。
- 旧剪贴板值异常和桌面健康探测超时的具体根因仍未确定；本版工作簿复制修复不代表这些历史问题已全部解决。

### en-US

#### Added

- Open published files and interactive artifacts from a dedicated Deliverables entry in the tools panel, separate from Task acceptance criteria.
- Inspect selected network nodes and edges with their complete identities, properties, direction and weight. Navigate matching nodes with previous/next controls or Enter/Shift+Enter, and clear selections explicitly.
- Navigate and expand trees with arrow keys, Home/End and Enter/Space. Read complete long labels, descriptions and properties within their original nodes.
- Document artifacts offer a section outline using the same real heading navigation as the file editor, with explicit feedback for missing sections.
- Maps and candlestick charts provide explicit controls to fit all authored data after native view changes.
- Reset a standalone table's search, sorting and page in one action to restore its original view.

#### Changed

- Restore the current reading view when returning to timelines, candlesticks, maps, 3D models and networks, scoped to the service authority and published content.
- Retain independent code and diff-side search options, plus terminal and network queries. Trees and networks share Unicode search folding while preserving the original data.
- Search ZIP member paths using space-separated terms that must all match. Clarify English file/folder counts and identify read-only original-text previews.
- Windows process dependencies require a single program name or path with separate arguments. A combined command string returns ENOENT; split it into the program and argument list.

#### Fixed

- Advance sparse Task-history cursors from the continuously covered suffix, keeping gaps reachable alongside protected primary messages. Restore associated deliverables after loading older messages.
- Release the composer after durable input acceptance so follow-up messages remain available while work continues, preserving newer drafts and their original scope.
- Settle history navigation at the page's actual reachable scroll limit instead of waiting for a position beyond its height.
- Parse complete Markdown before bounding Agent activity previews, avoiding misleading fragments of links or formatting.
- Return formatter changes in actual Write, Edit and ApplyPatch results so the committed disk content is visible. Recorded file changes show their source and incomplete-evidence reason.
- Compose file changes after deferred tool evidence has fully loaded. Keep filenames readable beside long details and explain that unloaded older messages may contain more changes.
- Preserve significant digits for tiny dashboard values and distinguish numeric, text, Boolean, null and empty-text filter choices.
- Export workbook Booleans using their real cell type and preserve meaningful line breaks from native rich text. An Alt chord consumed by a child editor no longer activates the menu accidentally.
- Keep unchanged table-filter and sorting inputs stable during pagination, and update expanded tool content from the current state.
- Preserve timeline measurements while hidden, allow browsing overflowing groups, and retain Ctrl-wheel time zoom.
- Give network nodes and edges separate native identities while retaining original IDs and endpoints, correcting collisions between equally named elements.
- Report unsupported candlestick dates with the original row, timestamp and supported maximum during publication. Historical originals display a local explanation and retain complete downloads without obscuring other artifacts.
- Correct Vega-Lite legend compilation and clearing with explicit clear settings. Escape dismisses an expanded artifact workspace before its enclosing dialog.
- Compare CSV/TSV numeric text by sign, magnitude and significant digits, including exponents beyond finite decimal-library ranges, while retaining original strings, zero and stable equal-value order.
- Export Notebook image outputs as visible Markdown image references with their original companion resources.
- Update cross-spawn to 7.1.1 for the Windows command-argument vulnerability and minimatch to 11.0.10 for shared matcher-cache option prototype handling.
- Give complete Windows tests a separate four-hour budget. Publish MCP test receipts atomically, drive scheduler checks from persisted due times, and shorten stream-retry deadlines only for deliberately stalled attempts.

#### Upgrade impact and known limitations

- The database remains at version 15 with data-preserving automatic migrations. Refresh older pages after upgrading; mixed-version editing has not been separately qualified.
- Reading views, search options and editing drafts use bounded in-memory state; restoration after a page refresh or application restart is not guaranteed.
- Candlesticks still require one interval per positive integer Unix-second timestamp, up to 8640000000000. Historical out-of-range data retains its original source without guessing units or replacing values.
- Decode originals using their declared charset. ZIP limits remain 64 MiB, 2000 members and 4 MiB per member.
- Office support remains within its declared authoring and inspection scope. The 1904 date system is inspectable but unsupported for preview; new workbooks use 1900. Some Linux font output may still lose extractable PDF text. macOS installers use ad-hoc signatures and are not Apple-notarized.
- The causes of older clipboard-value anomalies and desktop health-probe timeouts remain undetermined; workbook-copy fixes do not establish that all such historical issues are resolved.

## 0.1.60 - 2026-12-04

### zh-CN

#### 新增

- 地图点位、路线和区域可通过原生点击或键盘图例打开完整属性，长详情在当前地图内滚动；目录树可展开节点属性并检索其真实内容，保留作者提供的键、值及空值。
- 终端日志提供上一个匹配、Shift+Enter 和本地化结果计数，窗口尺寸变化后刷新原生搜索结果。
- 独立表格可另行导出完整的当前筛选与排序结果，不受分页限制；原件下载继续保留原始数据。

#### 调整

- 快照文档中的相对图片、文件、章节和代码行列链接在同一不可变来源内解析，打开文件时直接定位被引用内容。
- 文本原件按声明字符集阅读并保留原始下载字节；模型行内文本仍遵循严格 UTF-8，其他编码可使用完整原件材料化检查。
- 可编辑代码和工作簿在阅读器回收、视图切换或语言往返后恢复当前内存草稿；复制和导出使用当前编辑内容。
- 项目修改提示统一说明角色权限和原始用户限制；用户明确禁止或延后 Git 提交时保留该边界，不将默认提交纪律扩展为远端推送或发布授权。
- Office 文档方法将目标语言中的完整表头纳入列宽复核；制作新修订时保留源数值和技术标识。

#### 修复

- JSON 阅读保留长整数、小数、指数和负零的原文，以及数字键与重复成员顺序；支持单首 UTF-8 字节序标记，下载原件不重写。
- 蜡烛图按真实时间取景和显示最新区间，复制与导出仍保留源顺序；新发布遇到重复时间时返回明确时间及行号，历史重复记录显示冲突说明。
- Mermaid 使用与发布一致的源码长度上限，主题变化时保留已显示图形和阅读位置，渲染失败准确显示错误。
- 3D 模型加载失败和图形上下文丢失获得明确反馈；复位恢复完整视图，原生方向提示和播报区域随界面语言更新。交接说明覆盖原生旋转、缩放、重置相机及自动取景。
- Task 交付中的 ZIP 支持成员阅读和稳定的表格阅读状态；局部原件渲染失败保留其他资源的正常阅读。
- 启动时先完成显式入口和项目作用域准入，避免把已保存的目录偏好提前用于项目读取。
- 展开的原件内容使用工具栏下方可用空间；内嵌原件宽度、属性工具栏及差异查找命中的折叠上下文保持可读。
- 无效 UTF-8 与不足以容纳一个完整字符的字节预算返回不同的错误，避免把编码故障误报为预算不足。
- 包工具连续收到主机操作请求和提前结束结果时，按消息顺序接纳操作，等待已接纳效果结算后返回明确协议错误；行为不再取决于进程输出如何分块。
- Mermaid 使用的 DOMPurify 更新至 3.5.0，纳入上游模板清理与重解析修复并通过当前锁定依赖安全审计。
- 完整记录的新建文件及后续连续编辑可合并为一份创建对比，显示最终净增删行数，并保留每次工具操作的原始来源。
- 更新浏览器自动化运行时与原生 Office 验收浏览器，纳入 macOS 系统字体打印修复，保留工作簿 PDF 的中文书签和对应页面。
- 重复精确加载已可直接使用的通用工具时复用同一永久定义，避免误报扩展预算超限。
- 工作簿检查提供原始 1900/1904 日期系统，避免将日期序号误读后写入新报表；保留原数值、编号和空白。
- 切换对话后返回演示文稿时，恢复页码、分步显示、备注开关及备注阅读位置，并按发布内容与服务身份隔离。
- 有界阅读缓存优先保留刚更新的代码、工作簿、卡片和阅读位置，避免新增条目时误淘汰最近修改的状态。

#### 升级影响与已知限制

- 数据库保持版本 15，既有自动迁移继续保留用户数据；本版不要求清库。升级后刷新旧页面，混用旧版与新版编辑未单独验收。
- 代码与工作簿草稿、演示文稿阅读位置属于有界内存状态，不保证刷新或跨应用重启恢复；不可变历史发布内容保持不变。
- 蜡烛图每个时间只能表示一个区间；同时间的独立观测应使用表格，不自动合并或改写时间。
- 原件解码不猜测字符集；ZIP 仍受 64 MiB、2000 成员及单成员 4 MiB 预算约束。
- Office 仍限于声明的新建与检查范围，不保证完整客户端或像素一致；1904 日期系统原件可检查，预览验证返回明确的不支持错误，新建报表使用 1900 系统。预览取决于实际浏览器，旧版 Chromium 可能需要升级以包含 macOS 字体修复。部分 Linux 系统字体生成的 PDF 文本提取仍可能缺字，不保证全部内容可完整复制或搜索。macOS 安装包继续临时签名，尚未经过 Apple 公证。
- 旧剪贴板值异常及桌面健康探测超时的具体根因仍未确定，本版不宣称修复；无明确时区的旧日志仍显示未知。

### en-US

#### Added

- Open complete map-point, route and region properties with native clicks or keyboard legends, and scroll long details inside the current map. Expand and search tree-node properties while retaining authored keys, values and empty values.
- Terminal logs offer previous-match navigation, Shift+Enter and localized result counts. Native search results refresh after the viewport changes size.
- Standalone tables can export all currently filtered and sorted results, across pages. Original downloads continue to preserve the source data.

#### Changed

- Resolve relative images, files, sections and code locations inside the same immutable document snapshot. File links reveal the cited content directly.
- Read original text using its declared charset while preserving downloaded bytes. Model inline text remains strict UTF-8; other encodings can be inspected through complete materialized originals.
- Editable code and workbooks restore their current in-memory drafts after reader recycling, view changes and language changes. Copy and export use the current edits.
- Shared project-mutation guidance respects role permissions and explicit operator restrictions. A request to forbid or defer Git commits takes precedence; default commit discipline grants no remote-push or publication authority.
- Office document guidance checks column widths against complete headers in the target language, preserving source values and technical identifiers when authoring a revision.

#### Fixed

- Preserve the original spelling of JSON large integers, decimals, exponents and negative zero, along with numeric-key and duplicate-member order. Accept one leading UTF-8 byte-order mark without rewriting downloads.
- Render candlestick intervals chronologically and show the latest real interval while copy and export preserve source order. New publications report duplicate times with exact row numbers; historical conflicts remain readable as explicit errors.
- Give Mermaid the same source-length limit as publication. Preserve the displayed diagram and reading position during theme changes and report rendering errors accurately.
- Report 3D model loading failures and graphics-context loss. Reset restores the complete view; native direction prompts and announcement-region names follow the interface language. Model handover guidance covers native rotation, zoom, Reset camera and automatic framing.
- Read ZIP members in Task deliveries and retain table-reading state. A local resource-rendering failure leaves other resources available.
- Admit the explicit startup location and Project scope before using a saved directory preference for project reads.
- Fit expanded original content below its controls. Keep embedded-source widths, property toolbars and collapsed context revealed by diff search readable.
- Distinguish invalid UTF-8 from a byte budget too small for one complete character, so encoding failures are not reported as budget errors.
- Admit package-tool Host requests in wire order when an early result follows in the same output chunk. Settle admitted effects before returning the protocol error, consistently across process-output chunk boundaries.
- Update Mermaid's DOMPurify dependency to 3.5.0 with the upstream template-sanitization and reparse fixes and a fresh audit of the locked dependency graph.
- Combine a fully recorded file creation and its subsequent continuous edits into one creation comparison, with final net line counts and the original tool-operation provenance.
- Update the browser automation runtime and native Office qualification browser with the macOS system-font printing fix, preserving workbook PDF bookmark text and target pages.
- Reuse the same permanent definition when an already available routine tool is revealed again, avoiding an incorrect extension-budget error.
- Expose the original 1900/1904 workbook date system during inspection so date serials are interpreted correctly in new reports, preserving source values, identifiers and empty cells.
- Restore slide and fragment positions, speaker-note visibility and note-reading position when returning from another conversation, scoped to the published artifact and service identity.
- Retain recently refreshed code, workbook, card and reading-position entries within the existing cache bounds, so adding another entry does not evict the most recently updated state.

#### Upgrade impact and known limitations

- Database version remains 15, with existing automatic migrations preserving user data. No database reset is required. Refresh old pages after upgrading; editing with mixed versions has not been separately qualified.
- Code and workbook drafts and presentation reading positions use bounded in-memory state, without recovery guarantees across refreshes or application restarts. Immutable historical publications remain unchanged.
- Each candlestick time represents one interval. Use a table for distinct observations sharing a time; timestamps and intervals are not silently merged or rewritten.
- Original decoding does not guess charsets. ZIP limits remain 64 MiB, 2,000 entries and 4 MiB per member.
- Office remains limited to its declared authoring and inspection profiles, without full client or pixel-compatibility guarantees. Sources using the 1904 date system remain inspectable; preview validation returns an explicit unsupported error, and newly authored reports use the 1900 system. Previews use the actual browser; older Chromium versions may need an update for the macOS font fix. PDF text extraction with some Linux system fonts can still lose characters; complete copying and search are not guaranteed. macOS installers remain ad-hoc signed and have not been notarized by Apple.
- The earlier stale-clipboard result and desktop health-probe timeouts remain unexplained and are not claimed fixed. Old log timestamps without an explicit zone remain unknown.

## 0.1.59 - 2026-12-03

### zh-CN

#### 新增

- 网络图搜索显示匹配数和明确的空结果，保留相邻节点与边作为阅读上下文；适应画布或搜索后的自动取景随窗口尺寸更新，手动平移和缩放保留自己的视角。
- PDF 支持 F3、Shift+F3 及 Ctrl/Cmd+G 重复查找；工作簿预览提供原生工作表书签，演示文稿概览显示真实页面内容并支持键盘进入阅读。
- 预置浏览器角色可直接读取指定元素的完整文字；页面概览明确说明摘要范围，适合阅读长正文和精确工具结果。

#### 调整

- 原件阅读遵循字节序标记及已声明字符集，文本下载补全缺失的字符集信息，保留原文件字节。内嵌 CSV/TSV 表格共用原件操作栏。
- 表格按声明的数字、布尔、日期或自然文本语义排序，保留长编号的精确顺序；仪表板明确标记空分类，图表宽度使用实际可用空间。
- 工具输入保留多行排版，窄栏操作控件自然换行。Notebook 长代码获得可读高度，短单元紧凑显示，仍保留原生查找和滚动。
- 分组时间线显示所属组并保持键盘焦点，适应范围包含时间点文字；演示表格保留原生键盘阅读，跳转取消后继续停留在当前工作区。

#### 修复

- MCP 工具从真实执行开始保留规范身份；工具返回执行错误时正确显示失败，同时保留原始协议结果、输出和附件。
- 已取消 Task 的主对话及成员执行显示使用真实终止边界，停止遗留计时；保留历史消息、早先错误、完成结果及重开后的独立轮次。
- 产物引用错误准确说明当前物理执行轮次的范围，便于在新的输入或唤醒后重新获取引用；审阅角色可加载已授权的产物检查技能。
- PDF 页面完整绘制后再显示，加载期间提供本地化反馈；保留 Word/PDF 原生目录并正确导航同页目标。
- 保留图表和 Mermaid 的实际源码与渲染错误，失败详情在尺寸变化后仍可读；图表下载支持键盘原生激活。
- Office 预览保留标准文档模式，改善工作簿、文档和演示的真实布局；源码开发模式可准备并使用经清单验证的固定 Office 运行时。
- 地图正确取景跨越正负 180° 经线的相邻位置，同时保留线和面的完整覆盖以及原始坐标与导出。
- 同步六个预置专家团的浏览器权限修订及生成内容，避免发布包和官网的不可变版本冲突。
- 发布草稿使用完整的 GraphQL 清单校验唯一版本与真实所属流程，避免把遗漏的草稿误判为不存在并重复创建。
- 更新 fast-xml-parser 至 5.12.1，修复默认 XML 属性扫描在长空白输入上造成的二次时间拒绝服务（[GHSA-7cfw-w2rf-f3jc](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc)）。

#### 升级影响与已知限制

- 数据库保持版本 15，保留用户数据并继续使用已有自动迁移。升级后刷新旧页面，旧版与新版混用编辑未单独验收。
- Office 仍限于已声明的新建与检查范围，不保证完整 Office 客户端功能或像素一致；预览布局身份已更新，旧验证收据需重新验证和审阅，历史原件与图像不改写。
- 原件解码不猜测字符集；文本修改仍要求可无损写入的 UTF-8 来源。ZIP 的 64 MiB、2000 成员及单成员 4 MiB 预算保持。
- 原件文本复制早先出现的剪贴板旧值异常根因仍未知，本版不宣称已修复。无明确时区的旧日志仍显示未知。
- macOS 安装包继续使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Network search reports match counts and explicit empty results while retaining neighboring nodes and edges for context. Fit and search framing adapt to size changes; manual panning and zooming preserve the chosen camera.
- Repeat PDF searches with F3, Shift+F3 and Ctrl/Cmd+G. Workbook previews offer native worksheet bookmarks, and presentation overviews show actual slide content with keyboard reading.
- Built-in browser roles can read complete text from selected elements directly. Page observations explain their bounded summary scope for long-form reading and precise tool results.

#### Changed

- Read originals using their byte-order mark and declared charset. Text downloads supply missing charset metadata while preserving original bytes. Embedded CSV/TSV tables share the original file's controls.
- Sort tables using declared numeric, boolean, date or natural-text semantics, preserving exact long identifiers. Dashboards label empty categories and size charts from actual available space.
- Preserve multiline tool input and wrap controls in narrow panes. Notebook code uses readable heights for long cells and compact layouts for short cells, retaining native search and scrolling.
- Grouped timelines identify the selected group and retain keyboard focus; fitted bounds include point labels. Presentation tables retain native keyboard reading, and canceling a jump keeps the current workspace open.

#### Fixed

- Preserve canonical MCP tool identity from the start of actual execution. Display tool execution errors accurately while retaining the original protocol result, output and attachments.
- End canceled Task conversation and member execution displays at the real terminal boundary. Preserve historical messages, earlier errors, completed results and independent executions after reopening.
- Explain the current physical-turn scope in Artifact reference errors so new inputs or wakes can obtain fresh references. Authorized reviewers can load the shared Artifact inspection skill.
- Reveal PDF pages after rendering completes, with localized loading feedback. Retain native Word/PDF outlines and navigate targets on the same page correctly.
- Preserve actual chart and Mermaid source and render errors, keeping diagnostics readable after resizing. Chart downloads support native keyboard activation.
- Preserve standards mode in Office previews for workbook, document and presentation layout. Source development can prepare and use the pinned, manifest-verified Office runtime.
- Fit neighboring map positions across the antimeridian while preserving the complete coverage of lines and polygons, original coordinates and exports.
- Synchronize the browser capability revisions and generated content of six built-in Expert Squads, preventing immutable package-version conflicts during website publication.
- Verify draft releases through one complete GraphQL inventory, preserving unique version and workflow ownership instead of treating an omitted draft as absent and creating it again.
- Update fast-xml-parser to 5.12.1 to fix quadratic-time denial of service from long whitespace runs in the default XML attribute scanner ([GHSA-7cfw-w2rf-f3jc](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc)).

#### Upgrade impact and known limitations

- Database version remains 15. Existing automatic migrations preserve user data. Refresh old pages after upgrading; editing with mixed old and new versions has not been separately qualified.
- Office remains limited to its declared authoring and inspection profiles, without full Office-client or pixel-level compatibility guarantees. Preview layout identities have changed: revalidate and review older receipts; historical originals and images remain unchanged.
- Original decoding does not guess charsets. Text modification still requires losslessly writable UTF-8 sources. ZIP limits remain 64 MiB, 2,000 entries and 4 MiB per member.
- The earlier stale-clipboard result from copying original text remains unexplained and is not claimed fixed. Old log timestamps without an explicit zone remain unknown.
- macOS installers remain ad-hoc signed and have not been notarized by Apple.

## 0.1.58 - 2026-12-02

### zh-CN

#### 新增

- ZIP 预览可按原始路径查找成员，并直接阅读支持的文本、CSV/TSV、PDF 及 PNG/JPEG 原件；同名成员按各自在归档中的位置区分，保留原字节下载。
- JSON Lines/NDJSON 原件可按原行阅读，保留其声明类型、长编号及原始换行，工具结果和支持的 ZIP 文本成员复用同一文本策略。
- 支持的浏览器可将 JPEG 预览复制为 PNG 图片并粘贴使用，原始 JPEG 下载保留原字节。
- PDF 提供原生目录导航、区分大小写、整词及重音精确匹配选项，适合页面模式支持 PageUp/PageDown。图片阅读支持顺时针和逆时针旋转，Markdown 文档可通过标题目录定位。
- Word 原生交付支持明确的表格列宽及单层编号、项目符号列表；演示文稿保留原生演讲者备注，并可检查已有演示的内容。
- 工作簿支持绑定真实单元格的原生柱形、折线和数值双轴散点图，以及负数红字格式。代码和比较视图可切换折行，冲突草稿可另存为项目内副本。

#### 调整

- 原始 CSV/TSV 可按表格阅读，保留长编号、精确文本和换行；表格导出明确完整数据范围及文本转义。读取支持带字节序标记的 UTF-8/UTF-16 原件，原始下载保持不变。
- 比较查找覆盖完整两侧版本，连续修改按实际来源组合；不完整的组合比较明确说明缺少的证据，失败补丁已完成的部分仍可审阅。
- 工作簿预览按真实网格定位图表，保留原生 PDF 字号；时间线说明所显示时区。日志显示本地日期、时区、秒与毫秒，排序按真实时刻，复制保留完整原始时间。
- 启动页面提前恢复已保存语言，挂载失败后保留恢复入口；优化短 PDF、文本及对齐 Markdown 的阅读密度，侧栏定位只展开目标所需范围。

#### 修复

- 补丁移动保护已存在的目标文件，修改和删除前重验原始版本，避免覆盖协作者的新内容；严格拒绝有损文本解码，给出当前语言的明确编码错误。
- Windows 命令保留 MSYS 和 WSL 各自的程序参数、原始作用域及标准流编码，普通与有准入步骤的任务共用真实进程监督路径。
- 修复 SVG 及已有图片附件呈现、相对和自定义文件链接、粘贴搜索/替换值后首次定位，以及对话离线包中同一字节的多个交付名称。
- 将 glob 更新至 14.0.6、cross-spawn 更新至 7.1.0，分别修复忽略规则展开开销及 Windows 批处理参数注入问题（[GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c)、[GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)）。
- 将 minimatch 更新至 11.0.8、ws 更新至 8.23.0，修复长通配模式编译开销、文件名字面转义和恶意 Ping 引起的自动回应队列内存耗尽（[模式合并](https://github.com/advisories/GHSA-cf2h-pxjq-68xw)、[字面转义](https://github.com/advisories/GHSA-c859-jr93-m5j4)、[回应队列](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)）。
- 修正恢复、错误、Office 与数据库测试夹具的当前合同；缩短隔离测试临时路径，避免 Linux 原生文档检查中的浏览器套接字超限。没有可运行 WSL 发行版的主机明确跳过对应专用测试。
- 原生办公资格检查失败时保留自有原件、审阅图、收据与日志，便于核对失败现场。
- 结构化工具图片与文本结果首次发布时保留明确的原文件名；已保存的匿名原件身份保持原记录。
- 工作簿静态审阅图的行列标题按真实网格呈现，修复固定标题在截图滚动时产生绘制差异、导致交付重新审阅失败的问题。

#### 升级影响与已知限制

- 数据库保持版本 15，保留用户数据；从更早版本升级仍使用已有自动迁移和备份。升级后刷新旧标签页，旧版与新版混用编辑未单独验收。
- ZIP 预览上限为 64 MiB、2000 个成员及单成员 4 MiB；加密成员及未支持格式保留下载边界，不提供通用解压编辑。阅读旋转不修改图片原件；文本修改仍要求可无损写入的 UTF-8 来源。
- Office 仍限于已声明的新建文档、演示和工作簿范围；编号列表每组从 1 开始，散点图使用声明的原生数值点。不保证 Microsoft Office 全功能或像素一致，原生编辑后的动态数组缓存过期仍由检查器报告。
- 不带明确时区的旧日志时间显示为未知，不猜测或重写历史。macOS 安装包仍使用临时签名，尚未经过 Apple 公证。
- 原件文本复制曾出现成功提示但剪贴板仍为旧值；后续对照通过，早先异常根因尚未定位，不能视为已修复。
- 工作簿预览布局身份已更新，升级前的验证收据需重新验证并审阅后再交付；已保存原件、附件和历史图像不改写。

### en-US

#### Added

- Find ZIP members by original path and read supported text, CSV/TSV, PDF and PNG/JPEG originals directly. Duplicate names retain their distinct archive positions and original-byte downloads.
- Read JSON Lines/NDJSON originals as authored lines, retaining declared types, long identifiers and original line endings. Tool results and supported ZIP text members use the same text policy.
- Copy JPEG previews as PNG clipboard images in supported browsers and paste them into another conversation. Original JPEG downloads retain their exact bytes.
- Navigate native PDF outlines, choose case-sensitive, whole-word and diacritic matching, and use PageUp/PageDown in fitted-page mode. Rotate images clockwise or counterclockwise and navigate rendered Markdown through its heading outline.
- Author Word tables with explicit native column widths and single-level numbered or bullet lists. Preserve native speaker notes in presentations and inspect existing presentation content.
- Deliver native workbook column, line and numeric XY scatter charts linked to actual cells, with red negative-number formats. Toggle wrapping in code and comparison views, and save conflicted drafts as project copies.

#### Changed

- Read original CSV/TSV as tables while retaining long identifiers, exact text and line breaks. Table exports explain complete-data scope and text escaping. Read BOM-marked UTF-8/UTF-16 originals without changing their downloaded bytes.
- Search both complete comparison versions and compose continuous changes from their actual sources. Explain incomplete comparison evidence and retain completed sections of failed patches for review.
- Anchor workbook previews to actual grid geometry and retain native PDF typography. Identify the displayed timeline zone. Show local log dates, zones, seconds and milliseconds, sort by real instants, and copy complete original timestamps.
- Restore the saved language before startup rendering and retain recovery controls after mounting errors. Improve compact PDF, text and aligned Markdown reading; sidebar location reveals only the required target scope.

#### Fixed

- Protect occupied patch move destinations and recheck original revisions before changes or deletions to preserve collaborators' edits. Reject lossy source decoding with clear localized encoding errors.
- Preserve the distinct MSYS and WSL command-argument protocols, original program scope and stream encoding on Windows. Ordinary and admission-controlled tasks share the actual supervised process path.
- Correct SVG and stored-image attachment rendering, relative and custom file links, first navigation after pasting search/replacement values, and multiple delivery names for identical bytes in offline conversation bundles.
- Update glob to 14.0.6 and cross-spawn to 7.1.0 to address amplified ignore-pattern processing and Windows batch argument injection respectively ([GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c), [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)).
- Update minimatch to 11.0.8 and ws to 8.23.0, fixing expensive long-pattern compilation, literal-filename escaping and memory exhaustion from queued automatic Ping responses ([pattern merging](https://github.com/advisories/GHSA-cf2h-pxjq-68xw), [literal escaping](https://github.com/advisories/GHSA-c859-jr93-m5j4), [response queues](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)).
- Align recovery, error, Office and database fixtures with current contracts. Shorten isolated test temporary paths to fit Linux browser sockets during native document checks. Hosts without a runnable WSL distribution explicitly skip its dedicated tests.
- Retain owned originals, review images, receipts and logs when native Office qualification fails so the failure can be investigated.
- Preserve explicit filenames when structured image and text tool results are first published. Existing anonymous originals retain their saved identities.
- Keep workbook review-image row and column headings in their actual grid positions, fixing viewport-dependent sticky-header painting that changed fresh images and blocked delivery.

#### Upgrade impact and known limitations

- The database remains at version 15 and retains user data; upgrades from earlier versions use the existing automatic migrations and backups. Refresh old tabs after upgrading. Mixed editing with old and new versions was not separately qualified.
- ZIP previews accept up to 64 MiB, 2000 members and 4 MiB per member. Encrypted members and unsupported formats retain their download boundary; general extraction and editing are not provided. Reading rotation preserves image originals, and text mutations still require lossless UTF-8 sources.
- Office remains limited to the declared new-document, presentation and workbook profiles. Each numbered list starts at 1; scatter charts use the declared native numeric points. Full Microsoft Office functionality and pixel fidelity are not guaranteed, and the checker still reports stale dynamic-array caches after native edits.
- Historical log times without an explicit zone remain unknown rather than being guessed or rewritten. macOS installers still use ad hoc signatures and have yet to be notarized by Apple.
- An original-text copy showed a success notice while the clipboard retained its old value. Later controlled runs passed; the earlier cause remains undiagnosed and is not claimed fixed.
- The workbook preview layout identity has changed. Validate and review pre-upgrade receipts again before delivery; saved originals, attachments and historical images are not rewritten.

## 0.1.57 - 2026-11-30

### zh-CN

#### 新增

- PDF 阅读支持整篇查找、跨页命中导航、密码解锁、旋转及适合宽度/整页；正文附件、文件侧栏与展开视图共用阅读能力，各自保留当前阅读状态。
- Word 原生交付支持可编辑表格、跨页表头及明确的段前分页。工作簿支持原生求和、计数、平均值和最值，跨工作表来源、分类与最多两个条件，以及数值阈值比较。
- 对话可导出带原始引用附件的 ZIP 离线包，同时保留完整 JSON 记录。读取工具可明确将已有普通文件发布为不可变可下载快照，支持交付已有压缩包等二进制文件。
- 演示预览显示当前页的演讲者备注；代码预览提供查找与行定位，差异预览的两个版本可分别查找并显示匹配反馈。

#### 调整

- 工作簿保留真实数值并支持原生数值格式、汇总单元格独立格式及列宽；图表支持原生标签位置，原文本中的换行、制表符与首引号按格式合同保留。
- 长文本按明确的行列游标续读，严格解码原始文本并验证完整输入；已有项目 Office 文件可快照后使用原生检查能力，较大的检查结果可继续分段读取。
- 统一 Unicode 大小写匹配与原文位置映射，完善模型选择、对话/结构化结果、文件及审阅搜索的键盘定位；图表无障碍名称、记忆工具摘要和读取反馈跟随界面语言。

#### 修复

- 保留可空工具参数、结构联合及有限字面值的真实语义，修复嵌套联合输入还原与结构化答复结束状态；原规范校验继续给出明确错误。
- 启动阶段收到明确的临时过载流错误时，在尚未暴露输出或执行工具的条件下按原预算恢复；已有部分输出、来源、未知事件或工具执行时保留原失败，避免重复执行。流验证错误显示可读的真实原因。
- 记忆检索可召回中文短词和原文件标题，摘录映射实际原文；整理失败后正确释放自身已过期尝试并保留待重试输入，保护后继持有者与其它项目。
- 命令回执分别保留标准输出和标准错误；后台命令在返回前已退出时，准确报告退出码与已结算状态，避免同时提示仍在运行或要求停止历史进程。
- 修正 PDF 导出文字的语义映射、复制与查找，保留真实字符；修复图表时间/日期及交互后的布局、展开作品退出后的原生焦点，以及包含复杂反斜杠的行内代码呈现。
- 保留附件原始身份、媒体与下载名称；同一字节以不同名称交付时，下载保留本次明确名称。对话 Markdown 中的附件引用正确解析，离线包中的正文引用指向对应本地原件。

#### 升级影响与已知限制

- 数据库从版本 13 自动升级至 15，按现有框架备份并保留语义记忆与索引身份；无需清空数据。升级后刷新旧标签页，旧版与新版同时编辑升级后的数据未单独验收。
- Office 能力仍限定于声明的新建演示、段落/表格文档和工作簿范围，不承诺 Microsoft Office 客户端全功能或像素一致。原生工具编辑后的动态数组缓存可能过期，检查器会报告；这类编辑副本不作为合格交付。
- 文件快照只证明所发布字节的身份，不验证归档内容或业务正确性。ZIP 包内的附件可离线读取，普通 Markdown 的服务附件链接及外部网页仍需要其原服务；非常大文件及所有外部客户端未逐一验收。
- macOS 安装包仍使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Find throughout a PDF, navigate matches across pages, unlock password-protected files, rotate pages and fit width or whole pages. Message attachments, the file sidebar and expanded views share the reader while retaining independent reading state.
- Author editable Word tables with repeating table headers across pages and explicit paragraph page starts. Workbooks support native sums, counts, averages and extrema, cross-sheet sources, categories, up to two conditions and numeric threshold comparisons.
- Export conversations as an offline ZIP with original referenced attachments and the complete JSON record. Read can explicitly publish an existing regular file as an immutable downloadable snapshot, including existing archives and other binary files.
- Read the current slide's speaker notes. Find text and navigate to lines in code previews; search either version of a diff with explicit match feedback.

#### Changed

- Preserve workbook numeric values with native number formats, independent aggregate-cell formats and column widths. Charts support native label placement; line breaks, tabs and leading apostrophes retain their declared text semantics.
- Continue long text with explicit line and column cursors, strictly decode original text and validate complete input. Snapshot existing project Office files for native inspection and continue reading large inspection results in pages.
- Use shared Unicode case matching and original-position mapping. Improve keyboard navigation in model, conversation, structured-result, file and review searches. Chart accessibility names, memory-tool summaries and reading feedback follow the interface language.

#### Fixed

- Preserve the real meaning of nullable tool parameters, structural unions and finite literal domains. Correct nested-union input materialization and structured-answer completion while retaining canonical validation errors.
- Recover declared temporary overload errors during stream startup within the existing budget, only before exposing output or executing a tool. Preserve the original failure after partial output, sources, unknown events or tool execution to protect against duplicate execution. Show readable stream-validation causes.
- Recall Chinese terms and original file titles in memory searches with excerpts mapped to actual source text. Release an expired attempt after its own known organizer failure while retaining retry input and protecting successor owners and other projects.
- Retain standard output and standard error separately in command receipts. Report the observed exit code and settled state when a background command exits before returning, without directing users to stop its historical process.
- Correct semantic text mapping, copying and finding in PDF exports. Fix chart time/date handling and post-interaction layout, native focus after leaving expanded artifacts, and inline code containing compound backslash escapes.
- Retain original attachment identity, media type and download names, including distinct explicit delivery names for the same bytes. Resolve attachment references correctly in conversation Markdown and map offline-bundle reading links to the corresponding local originals.

#### Upgrade impact and known limitations

- The database upgrades automatically from version 13 to 15 with the existing backup framework, retaining semantic memory and indexed identities; no data reset is required. Refresh old tabs after upgrading. Concurrent editing of upgraded data with old and new versions was not separately qualified.
- Office remains limited to the declared new-presentation, paragraph/table-document and workbook profiles. Full Microsoft Office client functionality and pixel fidelity are not guaranteed. Native edits can leave dynamic-array caches stale; the checker reports these, and such edited copies are not qualified deliverables.
- A file snapshot establishes the published bytes' identity, not archive safety or business correctness. Bundled ZIP attachments can be read offline; ordinary Markdown service links and external pages still require their original services. Very large files and every external client were not individually qualified.
- macOS installers still use ad hoc signatures and have yet to be notarized by Apple.

## 0.1.56 - 2026-11-28

### zh-CN

#### 新增

- 从交付文件浏览其来源快照，在同一阅读上下文中查看原始文件、代码和表格；单份交付预览显示准确的快照身份。
- 工作簿可按当前工作表内容调整列宽。表格支持跨列多词检索，时间线事件支持键盘浏览；蜡烛图可查看逐条原始行情记录并区分缺失成交量。
- 长流程图支持原始大小、适合窗口及键盘滚动，并可下载保留原生文字和当前主题背景的独立 SVG 矢量图。

#### 调整

- DOCX 段落文档使用统一的 A4 分页预览，标题与后续首段保持在同页。演示文稿预览按源文件的物理字号呈现，图表支持明确的原生字号控制；最终交付绑定实际审阅的渲染图。
- 原始附件在明确激活下载时获取，保留真实文件名、图片和 PDF 身份；长对话下载名称在安全长度内保留可区分的标题片段。
- 保留图表选区、作者配置、主题背景及布局变化后的阅读状态。表格、树和看板在正文与交付预览间保留查询、分支选择、页码和筛选；关闭项目交付预览后回到原键盘位置。

#### 修复

- Task 在原物理执行进程已确死后及时恢复原输入，并保留有效执行者及效果核对边界；初始化前的读取不会把尚未准入的输入当作已完成。保留真实模型流错误，按实际输入验证事件区分工具参数错误与执行失败。
- 保存编辑草稿后可继续原来的文件操作，修复首次接续改名被后台磁盘检查抢先而提示忙碌的问题。重新进入项目、返回文件页、外部编辑或切换分支后，文件、Git 状态和搜索按当前项目重新核对；同名、空白及嵌套文件路径更易区分。
- 定时运行历史、旁聊列表、归档、邮箱与全局搜索跟进其真实来源及重连后的变化；后台刷新失败时保留已读内容。多步任务列表保留空项目筛选，并优先展示参与搜索命中的子任务。
- 保存的会话比较保留真实快照证据，不再将缺少依据的旧记录显示为已验证比较。Windows 同项目不同路径拼写的启动草稿合并到同一范围，保留不同输入内容。
- 完善地图点几何、网络标签、时间线秒数、表格数值精度、终端末次搜索与退出码、笔记本输出通道及工具失败摘要；导出失败显示可操作的原因，筛选后的完整数据下载有明确说明。

#### 升级影响与已知限制

- 数据库保持版本 13。旧会话比较记录自动迁移到版本化格式，无法补证的历史比较标为未知；浏览器项目草稿自动升级并保留已有输入。升级后请刷新旧版标签页，旧版与新版混用编辑未单独验收。
- Office 交付仍限于当前声明的新建演示、段落文档及字面单元格工作簿，不承诺 Microsoft Office 像素一致或所有原生编辑功能。流程图导出不嵌入字体；所有图形语法与外部软件导入未逐一验收。
- macOS 安装包使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Browse a delivered file's source snapshot, keeping original files, code and tables in the same reading context. Individual delivery previews identify their exact snapshot.
- Fit workbook columns to the current sheet's content. Search tables with terms spanning multiple columns, navigate timeline events by keyboard, and inspect individual candlestick records with missing volume distinguished from zero.
- Read long diagrams at their original size or fit them to the window, use keyboard scrolling, and download standalone SVG files with native text and the current theme's painted background.

#### Changed

- Use one A4 pagination engine for DOCX paragraph previews and keep headings with their following paragraph. Presentation previews retain physical source font sizes, charts accept explicit native font controls, and final delivery binds the renders that were actually reviewed.
- Fetch original attachments on explicit download activation, retaining actual filenames and image/PDF identities. Long conversation downloads retain distinguishing title segments within a safe filename budget.
- Retain chart selections, authored configuration, theme backgrounds and reading state across layout changes. Tables, trees and dashboards retain queries, branch choices, pages and filters between conversation and delivery previews. Closing a project delivery preview restores its original keyboard position.

#### Fixed

- Recover original Task input promptly after its physical executor is proven dead, while protecting live executors and unresolved effects. Reads before full initialization retain input awaiting runtime admission. Preserve actual model stream errors and distinguish invalid tool input from execution failure using validation events.
- Continue the original file action after saving an editor draft, fixing the first rename being rejected as busy when a background disk check started first. Recheck files, Git status and search under the current project after reopening, returning to a file, external edits or branch changes. Distinguish duplicate, whitespace-sensitive and nested paths.
- Refresh scheduled run history, side chats, Archive, Mailbox and global search from their actual sources and after reconnection. Retain readable content when a background refresh fails. Mission lists retain empty-project filters and prioritize child tasks contributing to a search match.
- Retain actual snapshot evidence in saved conversation comparisons instead of presenting unproven historical entries as verified. Merge equivalent Windows project launcher draft scopes while preserving distinct authored input.
- Correct map point geometry, network labels, timeline seconds, table precision, terminal final search matches and exit status, notebook output channels and tool failure summaries. Export errors explain the actionable cause, and filtered views clearly identify complete-data downloads.

#### Upgrade impact and known limitations

- The database remains at version 13. Historical conversation comparisons migrate automatically to a versioned format; comparisons whose evidence cannot be established remain marked unknown. Browser project drafts upgrade while retaining existing input. Refresh old tabs after upgrading; mixed editing across old and new versions was not separately qualified.
- Office delivery remains limited to the declared new presentations, paragraph documents and literal-cell workbooks. Microsoft Office pixel fidelity and every native editing feature are not guaranteed. Diagram exports do not embed fonts; all diagram syntax and external import applications were not individually qualified.
- macOS installers ship with ad hoc signatures and have yet to be notarized by Apple.

## 0.1.55 - 2026-11-25

### zh-CN

#### 新增

- 可直接从侧栏任务行重命名任务，停止确认显示准确项目位置；归档删除和停止操作使用目标任务自己的项目。
- 资源管理器工具栏提供刷新入口。原文件被移动或删除后，可将保留的编辑草稿另存为项目内副本。

#### 调整

- 改进更新日志、归档、提供商、技能、专家团、定时任务和笔记完整结果列表的键盘浏览、分页与焦点可见性；Escape 可返回现有搜索条件，详情从概览开始，返回后保留准确列表位置。
- 笔记搜索按不同文件分配结果名额，并显示真实匹配原文；对话搜索保留刷新前结果与当前匹配，更新日志搜索直接预览命中内容。
- 侧栏和全局搜索展示可区分的完整标题，展开入口显示隐藏记录数量；键盘聚焦的项目和工作预览保持可读。用量图表区分微小变化方向、接近零或完整的占比，放大时保留数值和表格标题。
- 浏览器草稿和设置按实际编辑范围保存，避免不同标签页的独立输入、语言、主题或项目模式互相覆盖；重新进入项目时恢复已保存的输入模式。

#### 修复

- 将文档主题的 i18next 依赖统一为修复版，消除旧传递依赖中的资源深合并拒绝服务漏洞（[GHSA-6jcc-5g8w-32mx](https://github.com/advisories/GHSA-6jcc-5g8w-32mx)）。
- 项目与全局配置、归档、定时定义及其项目名和会话标题在其他在线页面更新后，当前活跃视图自动重读；实时连接恢复后补读当前状态，保留尚未提交的表单输入和原修订冲突校验。
- 文件在另一页保存、切换分支、移动上级目录或重新连接后，编辑器和资源管理器重新核对磁盘。保留未保存正文，正确更新缺失和变更提示，比较中的过期磁盘快照有明确标识。
- 在资源管理器中重命名已打开的文件或其父目录后，保持原文件树与准确新行的焦点；显式打开文件时仍进入编辑器。
- 专家团、会话配置、通道目录和项目归档使用准确的项目读取范围，避免无关的工作区初始化阻止读取；实际执行仍保留原运行准备校验。本地开发安装的受管通道重启采用当前项目已接受的配置计划，避免配置仍在而连接被清空。
- Git 提交和推送绑定确认时的真实分支；分支在其他页面改变时要求重新确认。环境面板跟进分支、文件保存及工作树列表变化；保存回执或提交说明重新生成失败时，保留作者后续编辑及手写正文。
- 右侧工具从溢出菜单切换后及时交接焦点，当前文件标签支持查找和跳行快捷键；菜单与工具提示跟随真实键盘或鼠标焦点，减少错误的预览和快捷键目标。
- 实时连接重试复用当前工作区与恢复流程，避免重载整个页面而丢失正在阅读和编辑的上下文。

#### 升级影响与已知限制

- 浏览器草稿和设置首次打开时自动迁移到版本化事务存储。升级后请刷新仍打开的旧版标签页；旧版与新版页面混用编辑未单独验收。
- 文件树的“保存并继续改名”首次可能提示编辑器忙碌。正文已保存后，可在磁盘检查结束后重试原改名；该首次接续尚未修复。
- 直接调用 Git 提交或推送接口的客户端需随当前软件开发工具包升级，并提供确认时的 `expectedBranch` 字段（允许 `null`）。
- 数据库保持版本 13，保留已有项目、会话和任务数据。macOS 安装包使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Rename tasks directly from sidebar rows and see the exact project location in stop confirmations. Archive deletion and stop actions use the target task's own project.
- Refresh Explorer from its toolbar. When an original file has moved or been deleted, save the retained editor draft as a new copy within the project.

#### Changed

- Improve keyboard browsing, paging and visible focus across complete release history, Archive, Provider, Skill, Expert Squad, schedule and note result lists. Escape returns to the existing query, details open at their overview, and returning preserves the exact list position.
- Allocate note search results to distinct files and show the original matching passage. Conversation search keeps its results and current match during refresh, and release search previews matching content.
- Show distinguishing full titles in sidebar and global search, count hidden records in disclosure controls, and keep focused project and work previews readable. Usage charts identify small change directions and near-zero or complete shares, retaining values and table headers at higher zoom.
- Save browser drafts and preferences by the actual edited scope, preserving independent input, language, theme and project mode changes across tabs. Restore the saved input mode when re-entering a project.

#### Fixed

- Unify the documentation theme's i18next dependency on the patched version, removing the resource deep-merge denial-of-service vulnerability in the older transitive dependency ([GHSA-6jcc-5g8w-32mx](https://github.com/advisories/GHSA-6jcc-5g8w-32mx)).
- Active views reread project and global configuration, Archive, schedule definitions, project names and conversation titles after changes in other online pages. Reconnecting refreshes current state while retaining unsaved forms and their original revision conflict checks.
- Recheck disk contents after another page saves a file, a branch changes, an ancestor directory moves or the connection returns. Preserve unsaved text, update missing-file and disk-change feedback, and identify stale disk snapshots in comparisons.
- Keep Explorer and the exact renamed row focused after renaming an open file or its parent directory. Explicitly opening a file still reveals its editor.
- Read Expert Squad catalogs, session configuration, channel catalogs and project archives under the exact project identity, avoiding unrelated workspace initialization. Execution retains its runtime preparation checks. In local development installations, managed channel restart uses the project's accepted configuration plan instead of clearing a configured connection.
- Bind Git commits and pushes to the branch confirmed for that action, asking for confirmation again after a peer branch change. Environment panels follow branch, file-save and worktree-list updates. Save receipts and failed commit-message regeneration preserve later edits and authored subjects.
- Hand off focus promptly after choosing an overflow tool. Active file tabs support Find and Go to Line, and menus and tooltips follow the actual keyboard or pointer focus so previews and shortcuts target the intended item.
- Retry live connections through the current workspace recovery flow, retaining reading and editing context instead of reloading the entire page.

#### Upgrade impact and known limitations

- Browser drafts and preferences migrate automatically into versioned transactional storage on first opening. Refresh old tabs after upgrading; mixed editing between old and new page versions was not separately qualified.
- Saving an edited file and continuing a rename from Explorer can initially report the editor as busy. The saved text is retained; retry the rename after the disk check settles. This first continuation remains unresolved.
- Clients calling Git commit or push endpoints directly must update with the current Software Development Kit and supply the confirmed `expectedBranch` field, which accepts `null`.
- The database remains at version 13, retaining existing projects, conversations, and tasks. macOS installers ship with ad hoc signatures and have yet to be notarized by Apple.

## 0.1.54 - 2026-11-24

### zh-CN

#### 新增

- 文件比较显示原行、新行和实际比较的版本，区分编辑基准、磁盘快照与当前草稿。日志折叠行直接显示请求方法、路径和状态，并支持按当前语言的摘要搜索，原始字段与复制内容保持完整。

#### 调整

- 归档、更新日志、技能、专家团、笔记和多步任务看板搜索支持用方向键连续浏览结果。文件审阅的筛选与结果区保持可见，普通结果列表可从搜索框进入并滚动到当前焦点；长列表首末跳转保留真实焦点，明确选择后更新准确预览。
- 专家团设置明确配置的安装范围，区分筛选空结果和仍可继续加载的目录；已读完当前内置清单时结束该筛选的续页。配置动作保留焦点和就地反馈，窄栏详情标签完整换行。
- 文件比较使用同一阅读滚动区，同名文件结果完整显示区分路径。审阅窄栏为文件名保留空间，单来源长列表集中显示来源；阅读说明以浮层打开，保留列表和比较区域的大小。PDF（Portable Document Format，便携文档格式）和日志阅读区可用键盘聚焦、滚动，笔记来源标签随界面语言显示。

#### 修复

- 文件审阅的 Page Up 和 Page Down 按当前可视区域翻页，修复复合记录键引起的选择器错误。普通和虚拟列表保留准确焦点，放大后的短视口也能逐项来回浏览，明确选择后才切换预览。
- 修复键盘上下文菜单使用过期选区、首个可用动作未获得焦点，以及菜单回车的默认动作立即关闭新确认框的问题；取消后返回准确的文件行或任务卡。
- 打开已保存的多步任务草稿时，从正文开头呈现；保存回执显示服务确认的当前名称。返回同一草稿时保留阅读位置，从看板打开后直接进入可读区域。
- 从常用定时模式进入高级编辑时接续当前日期、时间、时区和星期，保留已手写的高级规则；将明确的高级周规则简化为每周时保留其实际星期。
- 资源管理器标签上的查找快捷键聚焦当前文件搜索，Escape 可从结果返回查询；文件工具栏和预览中的跳行快捷键使用同一个编辑器入口。

#### 升级影响与已知限制

- 数据库保持版本 13，保留已有项目、会话和任务数据。macOS 安装包使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- File comparisons show old and new line numbers and identify the actual compared versions: editor base, disk snapshot and current draft. Collapsed logs summarize request methods, paths and status, support searching the current language's summary, and retain original fields and copied content.

#### Changed

- Browse Archive, release history, Skill, Expert Squad, note and Mission board search results with consecutive arrow keys. File review keeps filters and results visible; ordinary result lists accept focus from Search and scroll the focused row into view. First/last jumps in long lists retain real focus and update the exact preview after explicit selection.
- Expert Squad settings explain the installation scope and distinguish empty filtered results from catalogs with more entries to load. Stop continuing a built-in filter once its current inventory is complete. Configuration actions retain focus and local feedback, and detail tabs wrap in narrow panels.
- Read file comparisons in one scroll region and see the full distinguishing path for same-named file results. Narrow review panes reserve room for file names and show a shared source once for single-source long lists. The Reading guide opens in a popover that retains list and comparison sizes. PDF (Portable Document Format) and log reading regions support keyboard focus and scrolling. Note source labels follow the interface language.

#### Fixed

- Page Up and Page Down move through file review by the current viewport, fixing selector errors caused by compound record keys. Ordinary and virtual lists keep the exact focused row, including short viewports at higher zoom; previews change after explicit selection.
- Use the current selection for keyboard context menus, focus the first enabled action, and keep confirmations open when invoked with Enter. Cancelling returns to the exact file row or task card.
- Open saved Mission drafts at the beginning of their text and show the server-confirmed current name in save receipts. Retain the reading position when returning to the same draft and focus the reading region after opening it from the board.
- Carry the current date, time, time zone and weekday into advanced schedule editing while preserving authored advanced rules. Retain the actual weekday when simplifying an unambiguous advanced weekly rule.
- Explorer's Find shortcut focuses the selected file search, and Escape returns from results to its query. Go-to-line shortcuts in the file toolbar and preview use the same editor entry point.

#### Upgrade impact and known limitations

- The database remains at version 13, retaining existing projects, conversations, and tasks. macOS installers ship with ad hoc signatures and have yet to be notarized by Apple.

## 0.1.53 - 2026-11-23

### zh-CN

#### 新增

- 文件工作台支持跳转到行，PDF（Portable Document Format，便携文档格式）阅读器支持直接输入页码。资源管理器可搜索项目文件夹和项目内完整路径、复制完整路径，并打开文件所在目录。
- 在当前项目技能库和对话能力设置中搜索已安装技能；记忆设置支持按项目名称或目录查找，日志搜索显示已加载内容的匹配数量。
- 归档、更新日志、多步任务技能与专家团搜索支持从搜索框用方向键进入结果，输入区引用也能保持可见的键盘选择。

#### 调整

- 图像预览按当前窗口适应完整图片并显示固有尺寸；PDF 缩放、Markdown 源码与预览切换保留阅读位置。文本比较明确标出纯换行格式变化，不能预览的文件在下载前显示实际字节数。
- 项目选择、任务卡、设置范围和草稿决定显示足以区分同名项目的位置；记忆笔记保留完整标题与准确的删除目标。改进窄桌面的设置标题、用量图和菜单缩放操作；高缩放下设置页签独立滚动，搜索与返回保持可见。
- Shell 阅读视图优先呈现实际命令输出，静默命令明确显示无输出；仍可查看和复制包含退出记录的完整原始回执。

#### 修复

- 修复 Bash/Zsh 会话 Shell 的多行命令、项目初始化脚本和启动别名被额外解释而改变的问题，保留原命令、实际退出码和重放身份。
- 专家团市场按当前查询的真实词语证据筛选和排序，减少无关长文片段产生的推荐，并保留名称拼写容错和双语查询。
- 新建、重命名、移动和复制遇到文件冲突后保留输入并支持原处修正；多步任务草稿发生并发修改时，可在原编辑框审阅已保存版本并继续自己的修改。
- 修复离线收件箱误显示为空、日志刷新失败后丢失已读内容，以及定时建议时间和保存时区的显示问题。改进对话查找的作者与空白匹配、无效行号纠正、对话框关闭和模型上下文协议（MCP）新增表单的焦点交接，避免导航提示遮挡前台菜单。
- 发布流程等待精确配对官网首次可读取时，允许在原始发布预算内继续观察刚分派运行的短暂 404；保留运行身份校验与后续明确错误。

#### 升级影响与已知限制

- 数据库保持版本 13，保留已有项目、会话和任务数据。macOS 安装包使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Go to a line in the file workbench and enter a page number in the PDF (Portable Document Format) reader. Explorer can search project folders and full paths within the project, copy full paths, and open a file's containing folder.
- Search installed skills in the current project library and conversation capability settings. Find memory projects by name or directory, and see the number of matches in loaded logs.
- Use arrow keys to enter Archive, release history, Mission Skill and Expert Squad search results. Keyboard selection in Composer references stays visible.

#### Changed

- Image previews fit the current window and show intrinsic dimensions. PDF zoom and switching between Markdown source and preview retain the reading position. Text comparisons identify changes limited to line endings, and files without a preview show their actual byte size before download.
- Project pickers, task cards, Settings scopes and draft decisions show enough of the location to distinguish projects with the same name. Memory notes retain full titles and identify the exact deletion target. Improve narrow desktop Settings headers, usage charts and menu zoom controls. At high zoom, Settings tabs scroll independently while Search and Back remain visible.
- Shell reading views show actual command output first and explicitly identify silent commands. The complete original receipt, including exit information, remains available to view and copy.

#### Fixed

- Preserve multiline programs, project setup scripts and startup aliases in Bash/Zsh Session shells by removing an extra interpretation step. Original commands, observed exit codes and replay identity are retained.
- Filter and rank Expert Squad Market results using real word evidence for the current query, reducing unrelated recommendations from long documents while retaining name typo tolerance and bilingual queries.
- Keep file creation, rename, move and copy inputs available for correction after conflicts. When a Mission draft changes concurrently, review the saved version in the same editor before continuing with your own changes.
- Distinguish an offline Mailbox from an empty result, retain loaded logs after refresh failures, and correct suggested schedule times and saved time zone display. Improve conversation search authors and whitespace matching, invalid line number correction, focus after closing dialogs or opening Model Context Protocol (MCP) add forms, and navigation hints overlapping foreground menus.
- Within the original release budget, continue observing a briefly unavailable newly dispatched website run until that exact paired run first becomes readable. Run identity checks and subsequent explicit errors retain their contracts.

#### Upgrade impact and known limitations

- The database remains at version 13, retaining existing projects, conversations, and tasks. macOS installers ship with ad hoc signatures and have yet to be notarized by Apple.

## 0.1.52 - 2026-11-22

### zh-CN

#### 新增

- Markdown 中的项目文件链接可以打开对应文件并跳转到标题，返回时恢复原来的阅读位置。历史消息中的本地文件夹和文本引用也可在工作台打开。
- 多步任务草稿支持按请求正文搜索，并在全局搜索和侧栏提示中预览请求。新建多步任务时显示已选专家团的名称。

#### 调整

- 编辑器连接保留斜杠命令参数中的空格及附件上下文，支持读取跨项目的持久会话历史，并按原会话范围恢复模型身份。远端提示内容按原始命令协议处理。
- 图像预览支持键盘操作，完整显示图像并在缩放时保留正在查看的位置。文件查找显示无匹配和无效正则表达式的具体反馈。
- 改进窄文件栏、资源管理器展开和查找快捷键的体验，以及草稿保存、清除筛选和退出设置后的键盘焦点。记忆设置显示正文与元数据，并区分同名项目。文件搜索显示区分同名结果所需的目录。设置搜索会标明因正在打开而保留、但不属于搜索结果的页面。用量区间简化重复的日期和时区，继续明确显示跨日端点及偏移变化。

#### 修复

- 附件上传、历史重放和下载保留原始字节、文件名、媒体类型、字符编码及来源。编辑器传入的空文件和未声明媒体类型的资源可正常保留，图像与文本预览依据已确认的内容显示。
- 修复反向代理和带路径前缀部署下的默认服务器发现、项目请求作用域与实时连接路由。命令行网络选项按明确输入生效，等价服务器地址的保存保留当前工作区。
- 修复执行目录与所属项目目录不同时取消任务和删除会话失败的问题；取消和恢复继续使用原任务的项目身份。
- 归档工作显示只读的持续目标说明，工作侧栏准确区分创建和开始时间。更新 Hono、Astro 及相关适配器以修复已公布的安全漏洞。

#### 升级影响与已知限制

- 数据库保持版本 13，保留已有项目、会话和任务数据。macOS 安装包使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Open project files from Markdown links at the linked heading, then return to the previous reading position. Local folder and text references in message history can also open in the workbench.
- Search saved Mission drafts by request text and preview requests in global search and sidebar tooltips. Mission creation shows the selected Expert Squad names.

#### Changed

- Editor connections preserve whitespace in slash command arguments and attached context, paginate persisted conversations across projects, and restore model identity in the original session scope. Remote prompt content follows the original command protocol.
- Use image previews from the keyboard, view the complete image, and keep the viewed point stable while zooming. File search provides specific feedback for no matches and invalid regular expressions.
- Improve narrow file headers, Explorer opening and find shortcuts, and keyboard focus after saving drafts, clearing filters, and leaving Settings. Memory settings show content with metadata and distinguish projects with the same name. Explorer search shows enough of the directory to distinguish files with the same name. Settings search labels the open page when it is retained outside the search results. Usage intervals compact repeated dates and time zones while preserving day boundaries and offset changes.

#### Fixed

- Attachment uploads, history replay, and downloads preserve original bytes, filenames, media types, text encodings, and sources. Empty editor resources and resources without a declared media type are retained, and image and text previews follow the confirmed content.
- Correct default server discovery, project request scope, and live connection routing behind reverse proxies and deployment path prefixes. Explicit command-line network options take effect, and saving an equivalent server address retains the current workspace.
- Fix task cancellation and conversation deletion when the execution directory differs from the owning project. Cancellation and recovery retain the original task's project identity.
- Archived work shows read-only continuous goal guidance, and the sidebar distinguishes creation and start times. Update Hono, Astro, and their related adapters to address published security advisories.

#### Upgrade impact and known limitations

- The database remains at version 13, retaining existing projects, conversations, and tasks. macOS installers ship with ad hoc signatures and have yet to be notarized by Apple.

## 0.1.51 - 2026-11-12

### zh-CN

#### 新增

- 定时任务详情显示实际绑定的项目和会话，以及完整的高级时间规则。侧栏显示当前会话的本地文本草稿，并支持从键盘重命名。
- 桌面版支持为模型上下文协议（MCP）连接授权。编辑器连接可以看到当前项目和已接入服务提供的命令。

#### 调整

- 新建对话、工作和多步任务，以及继续任务和手动运行定时任务时，应用按已接纳的请求恢复结果。网络响应中断后，重试可取回原结果，减少重复创建和执行。
- 定时任务编辑、启停、删除和归档操作会核对实际目标与最新结果。网络暂时中断时，应用保留可确认的状态并提供重读入口。
- 搜索、资源管理器、用量和模型目录刷新时，保留最近一次确认的内容、阅读位置或键盘选择，并区分读取失败与真正的空结果。

#### 修复

- MCP 新建、删除、连接和调用使用原始连接名及所属项目。多个连接的名称近似时，授权和工具调用仍指向准确的连接。禁用一个依赖连接后仍可打开专家团设置。
- 修复编辑器远端 MCP 连接的传输选择，按编辑器声明使用流式 HTTP 或服务器发送事件（SSE）。
- 多个后端同时读取同一份 MCP 配置时，保留新连接已经确认的授权，避免旧配置操作让它失效。
- 修复旧配置读取覆盖已保存内容、并发保存回执覆盖新编辑的问题。专家团市场和技能目录刷新后能保留已确认的安装结果和选中目标。
- 修复文本预览、文件比较、原始文件下载及多步任务附件的错误恢复，改进同名项目、会话和工具标签的区分。更新 Effect 和 XML 解析依赖以修复已公布的漏洞。

#### 升级影响与已知限制

- 数据库会自动从版本 10 升级到 13，保留已有记录，并新增全局对话和工作创建、多步任务草稿创建及任务跟进请求的回执记录。
- macOS 安装包使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Scheduled task details show the bound project and conversation and the complete advanced schedule. The conversation sidebar shows local text drafts and supports keyboard renaming.
- The desktop app supports authorization for Model Context Protocol (MCP) connections. Editors can see commands from the current project and its attached services.

#### Changed

- Starting a chat, work item, or Mission, following up on a task, and running a schedule manually can recover the result of an accepted request. Retrying after an interrupted response can retrieve that result and reduce duplicate work.
- Scheduled task edits, status changes, deletions, and archive actions verify the target and current result. If the response is interrupted, the app retains confirmed state and offers a fresh read.
- Search, Explorer, usage, and model catalogs retain recently confirmed content, reading position, or keyboard selection during refresh. They distinguish a failed read from an empty result.

#### Fixed

- MCP creation, removal, connection, and tool calls use the original connection name and its project. Authorization and tools reach the correct connection when names are similar. Expert Squad settings remain available when a required connection is disabled.
- Remote MCP connections from editors honor the declared transport, using Streamable HTTP or Server-Sent Events (SSE) as requested.
- When multiple backends read the same MCP configuration, an older configuration operation no longer invalidates the authorization already confirmed for the new connection.
- Preserve committed settings when an older read arrives and preserve newer edits when save responses overlap. Expert Squad and skill catalogs retain confirmed installs and the selected item through refresh.
- Improve recovery for text previews, file comparisons, original downloads, and Mission attachments. Clarify which project, conversation, or tool tab an action targets when names match. Update Effect and the XML parser to address published advisories.

#### Upgrade impact and known limitations

- The database automatically upgrades from version 10 to 13, retaining existing records and adding receipts for global Chat and Work creation, Mission draft creation, and task follow-up requests.
- macOS installers ship with ad hoc signatures and have yet to be notarized by Apple.

## 0.1.50 - 2026-11-10

### zh-CN

#### 新增

- 应用设置的版本历史支持按标准日期或当前界面语言显示的日期搜索，也可和版本号、日志关键词组合使用。
- 多步任务技能支持组合搜索名称、说明、来源与工具。打开详情再返回时，保留搜索、来源筛选和原技能的位置。

#### 调整

- 通道目录区分读取中、读取失败和目录实际为空，支持在原位查看诊断并重试。授权模式和操作记录在刷新时保留当前上下文。能力分配的保存结果无法确认时，可以重新读取当前分配。
- 保存通道公网地址时可以继续编辑。前一次保存完成后会提示哪些更改仍未保存，并保留较新的草稿。
- 项目摘要显示完整项目名。手填工作目录的等待状态可以取消。归档操作已成功但列表刷新失败时，可以单独重试刷新。

#### 修复

- 工作列表读取超时后可以用原查询重试。改进命令搜索、计划任务、邮箱、日志与记忆的重试和键盘焦点，并在刷新日志时保留阅读位置。
- 文本预览区分读取失败和字符编码错误。原文件下载和 Markdown 本地图像重试保留当前目标。项目记忆和原始笔记读取失败后可以从原处重试。
- 已安装专家团的分页和详情读取失败时保留已读目录，并提供重试。多步任务技能详情保留打开时的技能身份，目录刷新后仍能辨认原条目。

#### 升级影响与已知限制

- 数据库保持版本 10。macOS 安装包使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Search release history in Settings by a `YYYY-MM-DD` date or the date shown in the current language. Combine a date with a version or keywords from the notes.
- Search Mission Skills across names, descriptions, sources, and tools. Returning from a skill keeps the query, source filter, and position in the list.

#### Changed

- The channel catalog distinguishes loading, failed reads, and an empty catalog, with diagnostics and retry available in place. Authorization settings and records preserve context during refresh. When a capability assignment cannot be confirmed, you can reread the current assignments.
- Keep editing a channel's public address while a save is in progress. When the earlier save completes, the newer draft stays in the field and the app indicates that it still needs saving.
- Project summaries show full project names. You can cancel a pending check when entering a workspace directory. If an archive action succeeds and the list refresh fails, you can retry the refresh on its own.

#### Fixed

- Retry a timed-out work list with the original query. Improve retry and keyboard focus in command search, scheduled tasks, the mailbox, logs, and memory. Refreshing logs preserves the reading position.
- Text previews distinguish read failures from character encoding errors. Retrying an original download or a local Markdown image keeps the current target. Retry project memory and original note reads in place.
- Installed Expert Squads retain the loaded catalog when a page or detail read fails, with a retry for the failed read. A Mission Skill detail keeps the identity of the skill you opened through a catalog refresh.

#### Upgrade impact and known limitations

- Database version remains 10. macOS installers ship with ad hoc signatures and have yet to be notarized by Apple.

## 0.1.49 - 2026-11-09

### zh-CN

#### 新增

- 可以用方向键进入文件和设置的搜索结果，也可以在长 Markdown 内容中按章节跳转。
- 项目文件树显示实际磁盘目录和已展开的空文件夹，重试读取后可继续用键盘浏览。

#### 调整

- 批量复制和移动前展示实际来源与目标，区分搜索结果之外的选中项。完成后展开实际目标目录，并将键盘焦点留在操作结果附近。
- 计划任务的日历、时间和日期范围跟随界面语言。专家团市场采用统一的翻页方式，并显示安装范围及可重试的目录诊断。
- 连接设置显示真实健康状态、当前核心版本和代理所属项目。用量统计按所选时段显示数据，错误提示可展开查看原始原因。

#### 修复

- 修复切换项目、读取重试、归档恢复和关闭菜单时的键盘焦点丢失。文件树的根目录重试同步重新读取已展开的子目录。
- 项目菜单和开始工作按钮明确标出目标项目，同名项目会补充父目录以便区分。
- 在浏览器里手动切换工作目录或选择匿名项目的转换位置时，先核对服务器上的目录。路径无效时保留原表单和项目，便于直接纠正。
- 文件读取、图像预览、项目提升和传输失败提供更准确的错误。项目归档包含当前文件，正确处理已删除的跟踪文件。
- 计划修改绑定当前会话，记忆内容更新校验项目归属。技能市场保留具备明确来源能力的候选。
- 发布监控在同一截止时间内重试 GitHub 的临时只读错误，并按当前健康响应合同修正并发项目接纳测试。

#### 升级影响与已知限制

- 数据库保持版本 10。接入文件读取、附件下载或匿名项目提升接口的自定义客户端可同步升级软件开发工具包，以读取更具体的错误类型。
- macOS 使用临时签名，尚未经过 Apple 公证。

### en-US

#### Added

- Use the arrow keys to enter file and settings search results, and jump between sections in long Markdown documents.
- The project file tree shows directories on disk and expanded empty folders. Keyboard navigation remains available after retrying a read.

#### Changed

- Review the effective sources and destinations before a batch copy or move, including selections outside the search results. Completed transfers reveal the destination and keep keyboard focus near the result.
- Scheduled task calendars, times, and date ranges follow the interface language. The Expert Squad market uses shared pagination and shows installation scope and retryable catalog diagnostics.
- Connection settings report actual health, the current Core version, and the project that owns the proxy settings. Usage charts follow the selected period and diagnostics expose the original error.

#### Fixed

- Restore keyboard focus after project changes, read retries, archive restores, and menu dismissal. Retrying the root of the file tree also rereads expanded child directories.
- Project menus and start-work buttons identify the target project and include the parent folder when names match.
- When entering a directory in the browser to switch workspaces or convert an anonymous project, OpenCorvus checks the directory on the server first. Invalid paths keep the form open and leave the current project selected so you can correct the entry.
- Report more precise errors for file reads, image previews, project promotion, and transfers. Project archives include the files currently present and handle deleted tracked files.
- Bind plan edits to the calling session, validate project ownership before updating memory, and retain Skill Market candidates with explicit source capabilities.
- Keep release monitoring active within the original deadline after temporary GitHub read errors, and align the concurrent project admission tests with the current health response contract.

#### Upgrade impact and known limitations

- Database version remains 10. Custom clients using file reads, attachment downloads, or anonymous project promotion can upgrade the software development kit to receive the more specific error types.
- macOS builds ship with ad hoc signatures only.

## 0.1.48 - 2026-11-07

### zh-CN

#### 新增

- 文件工作台标题显示所属项目的真实目录，方便区分同名项目中的文件。

#### 调整

- 文件、提问和来源预览使用原生单选控件；专家团说明、公共链接和文件操作提示跟随当前界面语言。
- 五个内置专家团的公开中文说明以新修订交付，保留官网已有不可变版本。

#### 修复

- 打开来源文件前先完成弹窗关闭，保留摘录和比较区域的阅读位置；未保存更改的决定按钮更明确，冲突解决后及时收起对应记录并恢复比较焦点。
- 专家团引用和提及保留服务端已经确认的匹配，避免本地再次筛选时遗漏中文说明和完整目录匹配。
- 会话快照验收与真实执行证据状态一致；跨进程构建和重置恢复验收按实际就绪、进程退出及数据库收敛验证，修复三平台持续集成的过期断言和竞争假设。
- 官网内置工具数量同步当前工具目录的 71 项。

#### 升级影响与已知限制

- 数据库仍为版本 10，保留用户数据和现有迁移；本次不改变执行、恢复或模型调用协议。
- macOS 仍为临时签名，未经过 Apple 公证。

### en-US

#### Added

- Show the owning project's real directory in file workbench headings to distinguish files from identically named projects.

#### Changed

- Use native radio controls in file, question and source previews. Localize Expert Squad descriptions, public links and file action hints with the current interface language.
- Deliver revised Chinese descriptions for five built-in Expert Squads as new revisions while retaining existing immutable website revisions.

#### Fixed

- Complete source-dialog dismissal before opening its file, preserve reading positions in excerpts and comparisons, clarify unsaved-change decisions, and retire resolved conflict records while restoring comparison focus.
- Retain producer-confirmed Expert Squad reference and mention matches so local filtering preserves Chinese-description and complete-directory matches.
- Align session snapshot checks with recorded execution evidence. Verify cross-process bundling and reset recovery against actual readiness, process exit and database settlement, correcting outdated assertions and race assumptions in three-platform continuous integration.
- Synchronize the website's built-in tool count with the current catalog of 71 tools.

#### Upgrade impact and known limitations

- Database version remains 10, retaining user data and existing migrations. Execution, recovery and model request protocols remain unchanged.
- macOS builds still use ad hoc signing and are not notarized by Apple.

## 0.1.47 - 2026-11-06

### zh-CN

#### 新增

- 提问支持逐题清空已选答案，同时保留其他题目的草稿；题目进度、提交后的回答数量和留空项说明更清楚。
- 文件审阅可以收起记录列表以扩大比较正文；打开原始修改记录时默认展开最新一条，并展示其在完整记录中的位置。

#### 调整

- 来源摘录标明读取位置，可直接打开磁盘上的当前文件；对话修改后刷新已打开的文件，区分当时摘录、原始比较与当前正文。
- 文件筛选同时匹配原路径、重命名目标与规范路径；同名项目显示真实目录，重命名记录保留完整路径，比较区改善换行、间距和窄侧栏阅读。
- 提问、任务操作、协调请求、技能发现、产物查询与读取摘要按真实请求和数量显示；成员活动预览保留列表、表格等原文结构，并说明证据的阅读范围。
- 持续目标说明创建与打开方式，预算、空目标及完成依据的校验反馈定位到对应输入；系统原因、用量数字和键盘提示使用当前界面语言。
- 活动状态依据实际执行记录显示；仅有历史消息而缺少执行证据时明确标注，保留原始工作身份、作者与历史内容。

#### 修复

- 同一会话释放排队输入时，接纳集合包含这一批全部已可见的新输入，修复混合标记输入遗漏；保留原失败重试批次及同轮冻结的接纳事实。
- 大型工具结果在原传输上限内优先保留完整文件修改摘要，避免多文件或长重命名路径导致已记录修改信息丢失；完整原结果仍按原入口读取。
- 缺失文件读取使用统一的结构化错误，在界面显示本地化说明并保留真实路径及原始诊断。
- 折叠选择及时保存；工作菜单恢复正确的键盘焦点归属；含糊的斜线文本保留为代码，避免被误解释为命令。

#### 升级影响与已知限制

- 数据库保持版本 10，保留用户数据和现有自动迁移；不会补造历史接纳记录、执行状态或来源内容。
- 自定义客户端与 SDK（Software Development Kit，软件开发工具包）集成应同步升级，以识别新的 `unobserved` 执行证据状态。已记录的页面和流式复核覆盖对应场景，尚未覆盖混合输入的全部 Task/Mission 编排、崩溃恢复及自动压缩组合。
- macOS 仍为临时签名，未经过 Apple 公证。

### en-US

#### Added

- Clear an individual question answer while preserving drafts for the other questions. Clarify question progress, submitted answer counts and unanswered items.
- Hide the record list to give file comparisons more space. Open the latest original change by default and show its position within the complete record list.

#### Changed

- Identify recorded source-excerpt locations and open the current file on disk directly. Refresh open files after conversation edits while distinguishing saved excerpts, original comparisons and current content.
- Match original, renamed and canonical paths in file filters. Show real directories for identically named projects, retain complete rename paths and improve comparison wrapping, spacing and narrow-panel reading.
- Describe questions, task operations, coordination requests, skill discovery and artifact queries or reads using their actual requests and counts. Preserve list and table structure in member previews and explain the scope of their evidence.
- Explain continuous-goal creation and opening. Associate budget, empty-objective and completion-evidence validation with the relevant input. Localize system reasons, usage numbers and keyboard guidance.
- Derive activity status from recorded execution evidence. Identify historical messages without execution evidence while retaining original work identities, authors and content.

#### Fixed

- Accept every newly visible input in the batch released from a session queue, fixing omissions when delivery markers differ. Preserve exact failed retry batches and the accepted inputs frozen for a turn.
- Prioritize complete recorded file-change summaries within the existing tool transport limit, retaining multi-file and long rename details. Complete original results remain available through the existing reader.
- Use the shared structured missing-file error, with localized explanations that retain the real path and original diagnostic.
- Persist folding choices promptly, restore keyboard focus ownership in work menus and retain ambiguous slash text as code rather than treating it as a command.

#### Upgrade impact and known limitations

- Database version remains 10, retaining user data and existing automatic migrations. Historical acceptance records, execution states and source content are not reconstructed.
- Update custom clients and SDK integrations together to recognize the new `unobserved` execution-evidence status. Recorded manual pages and streaming checks cover their specific scenarios, not every Task/Mission orchestration, crash-recovery or automatic-compaction combination with mixed input batches.
- macOS remains ad hoc signed without Apple notarization.

## 0.1.46 - 2026-11-05

### zh-CN

#### 新增

- 提问历史按题展示原题文、原选项与说明，区分当时的单选、多选及自定义回答方式；保留原问题背景和原回答位置。

#### 调整

- 待答提问明确单选、多选与纯文字填写方式，说明补充文字会和所选项一起发送；填写进度仍按题计算。
- 来源区明确读取或引用的资料与实际修改文件分开计数；展开和收起入口说明只作用于其余来源，保留首条预览与复制总量。
- 文件读取正文使用当前语言显示实际行数或读取范围，和工具摘要共用已记录事实；完整原始读取说明可单独展开。
- 设置页的网络代理和桌面通知说明使用更清楚的当前语言表述。
- 历史构建文件按范围读取时先释放输出读取，再完成子进程清退，继续验证原始 Git 内容和项目归属。

#### 修复

- 设置页面按需加载失败时显示明确错误和重试入口，在原页面重新加载模块；加载期间提供提示，可继续切换其他设置页。
- 首页输入框已有未发送内容时，选择示例先展示实际示例并确认替换；保留或按 Esc 取消后继续保留草稿，空输入框仍可直接填入示例。
- 历史提问详情保留每题完整选项和说明，修复旧聚合展示只列题文、遗漏选项的问题。

#### 升级影响与已知限制

- 数据库保持版本 10，保留用户数据及现有自动迁移；本版界面改进不改变已保存的问题、回答或文件内容。
- 已补验工具结果在恢复连接后的显式重试，读取同一已保存结果；未把自动恢复算作按钮成功。实际页面和流式验收仅覆盖已记录场景，不保证全部模型、历史及并发组合。
- macOS 仍为临时签名，未经过 Apple 公证。

### en-US

#### Added

- Show retained questions individually with their original text, options and descriptions, identifying single choice, multiple choice and custom-answer support while preserving request context and answer positions.

#### Changed

- Explain single-choice, multiple-choice and text-only answers, including how additional text is sent with selected options. Progress continues to count questions.
- Clarify that read or referenced sources and changed files have separate counts. Expand and collapse controls identify additional sources while retaining the first preview and total copy count.
- Localize actual read counts and ranges in file-result bodies using the same recorded facts as tool summaries. Keep the complete original read note separately expandable.
- Use clearer localized descriptions for settings proxies and desktop notifications.
- Release the output reader before joining child-process cleanup for historical Build ranges, retaining original Git content and project ownership checks.

#### Fixed

- Show explicit errors and retry for settings modules that fail to load, reloading the module within the same page. Provide loading feedback and allow switching to another settings page.
- Preview and confirm a Home example before replacing unsent text. Keeping the draft or cancelling with Escape preserves it; empty inputs still accept examples directly.
- Retain complete original options and descriptions in question history, fixing the earlier combined display that showed question text but omitted options.

#### Upgrade impact and known limitations

- Database version remains 10, retaining user data and existing automatic migrations. These interface improvements preserve saved questions, answers and file content.
- Explicit tool-result retry after reconnection has now been reviewed against the same saved result; automatic recovery was not counted as a successful button click. Manual pages and streaming checks establish their recorded scope, not every model, history or concurrency combination.
- macOS remains ad hoc signed without Apple notarization.

## 0.1.45 - 2026-11-05

### zh-CN

#### 新增

- 新的文本文件读取来源保存读取时的有界摘录，可分别查看当时内容与磁盘上的当前文件，后续修改不会改写已保存的摘录。

#### 调整

- 审阅明确原行、新行、变更类型、总量与筛选结果；重命名记录同时显示原路径和目标路径，打开文件使用已记录的目标。
- 文件交付阅读保留当前选择和浏览状态；读取失败提供清楚的诊断与显式重试，比较预览可在原位置恢复。
- 模型服务商设置优先呈现已有配置，说明当前项目或全局的配置保存范围，以及登录和密钥的共享范围；模型不可用时提供当前语言的设置引导。
- 侧栏创建时间排序与所选方向一致，组织方式说明覆盖真实项目范围，工作项数量明确包含子任务；对话、项目入口和工具摘要接入当前界面语言。
- 原生发布准备仅排除历史验收产物，保留产品、当前架构和必要记录，减少无关检出输入；原有检查与一小时发布总时限保持。

#### 修复

- 关闭或按 Esc 收起提问弹窗后保留当前作答草稿；新问题按用户实际选择计算进度，未触碰的选项不会计为已回答。
- 已回答提问在重新打开、刷新和重新连接后从原始请求与终态事实恢复；部分回复保留原题目位置，并明确显示未提供回答的项。
- 长提问与大文件补丁的有界工具记录保留真实数量和目标身份，展开或刷新后摘要一致；审阅按需读取完整原始修改详情。
- 已配置的终端方案和默认项在项目重新打开时保持，仅为尚未配置终端的项目初始化系统默认，修复按外观推断配置归属导致的改写。
- 普通对话审阅空状态、修改记录筛选数量、文件操作名称和错误恢复提示与当前真实来源一致。
- 工具结果读取失败时提供直接重试入口和完整诊断，读取已保存的结果，并保留对话阅读。

#### 升级影响与已知限制

- 数据库保持版本 10，保留用户数据与既有自动迁移。新的来源摘录只适用于新文本读取，历史来源不会补造摘录。
- 自定义界面或 SDK（Software Development Kit，软件开发工具包）集成应同步升级，以读取完整的已终态提问快照。实际页面与流式复核仅证明各自验收范围，不保证全部模型、历史和并发组合均已覆盖。
- 工具结果重试入口已复核断连状态；在线恢复时观察到自动重读，尚未单独验证在线点击成功。
- macOS 仍为临时签名，未经过 Apple 公证。

### en-US

#### Added

- Save a bounded excerpt with new text-file read sources, allowing the recorded content and current file on disk to be viewed separately. Later edits retain the saved excerpt.

#### Changed

- Clarify original and new line numbers, operation types, totals and filtered results in Review. Rename records show both paths and open the recorded destination.
- Retain file-delivery selection and browsing state. Failed reads provide clear diagnostics and explicit retry, and comparison previews can recover in place.
- Prioritize configured model providers and explain project or global configuration storage and shared sign-in and key scope. Unavailable-model guidance follows the current interface language.
- Align sidebar creation-time sorting with the selected direction, explain the actual scope of organization modes, and identify work counts as including subtasks. Localize conversation and project entry points and tool summaries.
- Exclude historical evidence artifacts from native release preparation while retaining product inputs, current architecture and required records. Preserve the existing checks and one-hour release budget.

#### Fixed

- Retain the current answer draft when a question dialog is dismissed or closed with Escape. Count progress from actual user choices, keeping untouched options unanswered.
- Restore answered questions after reopening, refreshing and reconnecting from their original requests and terminal facts. Partial replies retain question positions and explicitly identify unanswered items.
- Preserve genuine counts and target identity in bounded records of long questions and large file patches. Summaries remain consistent after expansion and refresh, and Review loads the complete original change details on demand.
- Preserve configured terminal profiles and the selected default when reopening a project. Initialize system defaults only when profiles are unconfigured, fixing configuration rewrites caused by guessing ownership from appearance.
- Align conversation Review empty states, filtered record counts, file-operation labels and recovery guidance with the actual selected source.
- Provide direct retry and complete diagnostics for failed tool-result reads, reading the saved result while retaining conversation reading.

#### Upgrade impact and known limitations

- Database version remains 10, retaining user data and existing automatic migrations. Saved source excerpts apply to new text reads; historical sources are not backfilled.
- Custom interfaces or SDK (Software Development Kit) integrations should upgrade together to consume complete resolved-question snapshots. Manual pages and streaming checks establish their specific reviewed scope, not coverage of every model, history and concurrent combination.
- The tool-result retry control was reviewed while disconnected. Online recovery performed an automatic reread; a separate successful online button click was not verified.
- macOS remains ad hoc signed without Apple notarization.

## 0.1.44 - 2026-11-04

### zh-CN

#### 新增

- 首页创建持续目标时显示当前项目和模型；未选择模型时明确显示继承配置，全局入口说明开始时会创建新项目。
- 文件浏览工具显示当前项目名称和完整目录，隐藏侧栏或切换同名文件时仍可辨认文件归属。

#### 调整

- 项目侧栏提供独立的展开箭头和项目名称入口；收起、展开分组保留当前对话与未发送草稿，点击名称打开对应项目，菜单和定位操作保持连续的键盘焦点。
- 文件来源提供明确的“来源摘录”入口和更宽的代码阅读弹窗，说明保存时的摘录与磁盘当前文件的区别。
- 官网构建沿用产品源码的稀疏检出，减少历史验收材料对发布时间的影响；原有构建上限和一小时发布总时限保持。
- Linux x64 原生构建及 Linux 单元验收固定使用 Ubuntu 24.04，匹配 Office 预览浏览器与原生 RPM 校验器的系统基线，避免运行器自动升级导致构建失败。

#### 修复

- 会话从自动跟随转入阅读时保持来源按钮位置稳定，修复切换项目后首次点击来源文件未触发打开的已复现场景；保留键盘打开、历史阅读和未保存草稿的导航确认。
- 阅读历史后发送被接纳的新消息会回到当前工作并恢复跟随，保持已打开的来源文件，便于继续阅读真实流式输出。
- 审阅中清除无匹配的筛选后，焦点回到文件列表，可直接使用方向键和回车继续选择文件。
- 新建空 Markdown 文件后直接进入源码编辑并接续编辑焦点；初始视图依据首次成功读取的真实内容决定，非空文档仍默认预览，保存、重载和取消离开保留原有行为。

#### 升级影响与已知限制

- 数据库保持版本 10，保留用户数据与既有自动迁移；仅支持旧数据库结构的程序不能打开版本 10 数据库。
- 来源阅读与提交后恢复跟随已通过有界真实流式复核；通用帧率、全部模型与历史以及所有并发交互仍在已验收范围之外。
- macOS 仍为临时签名，未经过 Apple 公证。

### en-US

#### Added

- Show the current project and model when starting a continuous goal from Home. An empty model selection explicitly inherits configuration, and the global entry explains that starting creates a new project.
- Display the current project name and full directory in the file browser, keeping ownership visible with the sidebar hidden or similarly named files in different projects.

#### Changed

- Separate project disclosure arrows from project-name navigation. Collapsing or expanding a group retains the current conversation and unsent draft; names open the corresponding project, with continuous keyboard focus for menus and location actions.
- Label saved file excerpts explicitly and use a wider code-reading dialog, explaining the difference between the recorded excerpt and the current file on disk.
- Use the existing sparse product-tree checkout for website builds, reducing historical evidence transfer during publication while retaining the original build limit and one-hour release budget.
- Pin Linux x64 native builds and Linux unit validation to Ubuntu 24.04, matching the Office preview browser and native RPM checker system baseline and avoiding build failures after runner image upgrades.

#### Fixed

- Keep source controls stable as a conversation leaves automatic following for reading, fixing the reproduced first-click failure after a project switch. Retain keyboard opening, history reading and unsaved-draft navigation confirmation.
- Return to the current work and resume following after a new message is accepted while reading history, keeping the open source file visible during live output.
- Return focus to the Review file list after clearing filters with no matches, so arrow keys and Enter can immediately select files.
- Open newly created empty Markdown files directly in Source with editor focus. Choose the initial view from the first successful content read; nonempty documents still start in Preview, retaining existing save, reload and leave-cancellation behavior.

#### Upgrade impact and known limitations

- Database version remains 10, retaining user data and existing automatic migrations. Applications that only support earlier schemas cannot directly open database version 10.
- Source reading and resumed following passed bounded live streaming review. General frame rates, every model and history, and all concurrent interactions remain outside the verified scope.
- macOS remains ad hoc signed without Apple notarization.

## 0.1.43 - 2026-11-03

### zh-CN

#### 新增

- Review 可打开工具记录的原始创建版本，区分历史版本与当前磁盘文件，并保留原文件身份。

#### 调整

- 审阅明确说明类型未定的修改记录，筛选无结果时可一次清除条件并恢复文件列表。
- 聊天文件汇总明确标为修改记录；审阅说明区分历史路径、当前磁盘读取和交付文件，保留原有筛选、比较及项目归属。
- 收件箱在项目切换、搜索、刷新及批量选择时保持明确的项目和消息归属，搜索中也可完成所选消息操作；交付文件与工具步骤的中英说明更易辨认。

#### 修复

- 文件搜索使用稳定的候选和同分顺序，明确提示返回范围；当前文件移动或删除时提供带路径的错误说明及重试。
- Office 工作簿预览保留单元格文字，原生 Office 文件下载明确声明附件类型，保留原件和历史版本。
- Mission 可在恢复同一任务时显式补交授权的跨任务证据，复用已导入对象，并在耐久收据中记录实际映射；重试和重启保留原有交付，自动数据迁移保留历史收据。
- 压缩助手的每次请求显示现有配置的步骤上限、已完成和剩余步骤；保存工作笔记后仍保留真实执行进度，帮助在原有余量内完成普通摘要。真实摘要校验及工具耗尽错误保持。

#### 升级影响与已知限制

- 数据库自动迁移至版本 10，保留既有数据与历史收据；升级后的数据库不能直接由旧版本程序打开。
- 压缩助手仍使用原配置的步骤上限和真实摘要校验，不保证任意模型或历史都能收敛；聚焦测试及隔离长会话复核只证明各自验收范围。
- macOS 仍为临时签名，未经过 Apple 公证。

### en-US

#### Added

- Open the original creation version recorded by a tool in Review, distinguishing historical content from the current disk file while retaining original file identities.

#### Changed

- Explain unknown change types in Review and clear combined filters to recover the file list when no entries match.
- Label conversation file summaries as recorded changes. Review explains historical paths, current disk reads and delivered files while preserving filtering, comparisons and project ownership.
- Keep project and message ownership clear across Mailbox project changes, search, refresh and bulk selection, including actions on selected search results. Improve localized file-delivery and tool-step labels.

#### Fixed

- Stabilize file-search candidates and tie ordering, and explain result limits. Moved or deleted current files show their paths and an actionable retry.
- Preserve cell text in workbook previews and explicitly identify native Office downloads as attachments while retaining original files and historical versions.
- Missions can explicitly deliver authorized cross-Task evidence when resuming the same Task, reusing exact existing imports and recording actual mappings in the durable receipt. Retries and restarts retain the accepted delivery; automatic data migration preserves historical receipts.
- Show the compaction helper's configured step allowance, completed steps and remaining steps in each request. Saved working notes retain actual execution progress so the helper can plan its ordinary summary within the existing allowance. Genuine-summary validation and explicit exhaustion errors remain authoritative.

#### Upgrade impact and known limitations

- Automatically migrate the database to version 10 while preserving existing data and historical receipts. Older application versions cannot directly open the upgraded database.
- Compaction retains its configured step limit and genuine-summary validation. Convergence depends on the model and history; focused tests and an isolated retained-history run establish only their stated scope.
- macOS remains ad hoc signed without Apple notarization.

## 0.1.42 - 2026-11-02

### zh-CN

#### 新增

- 多步任务提供宽列表、看板切换和状态导航，支持按原请求、结果及子任务查找，并从卡片直接打开对应子任务。
- 项目选择支持按名称和路径查找；归档及全局工作检索使用项目当前名称，保留原目录和工作身份。

#### 调整

- 优化执行记录、工具操作、来源分组和交付文件的可读名称，完整原始标识可展开查看；Markdown 表格、长目标输入和只读代码预览更便于阅读。
- 定时任务明确显示时间语境；Notebook 标明阅读模式，代码单元查找及应用内展开保留原内容。演示文稿的翻页、跳页、暂停恢复和快捷键帮助跟随当前语言，切换语言保留当前页。
- 发布全流程总时限调整为 60 分钟，覆盖排队、重试、原生构建、自动更新和配对官网部署；重试仍从最初运行创建时间计时。

#### 修复

- 默认页按真实保存的工作和项目恢复；保存任务不在活动列表首屏时仍精确读取，明确启动与网址定位保持优先。
- 多步任务的新建和编辑保护未保存文字，校验提示跟随当前语言；保存草稿后可直达该草稿，筛选条件保留。
- 归档多步任务可阅读原始请求；任务完成进度、失败或取消结果、受阻事项分别按真实数据呈现，避免把执行结束当作任务完成。
- 浮动选项和作品菜单保留正确的对话框归属；同名项目、文件预览与交付记录更易辨认，原文件和快照身份保持。

#### 升级影响与已知限制

- 数据库保持版本 9，保留用户数据和既有自动迁移。新增请求文本为公开工作记录的可选字段；本版不改变任务调度或模型权限。
- macOS 仍为临时签名，未经过 Apple 公证。界面体验及聚焦测试仅证明各自验证范围，不代表全部模型任务或后台测试已通过。

### en-US

#### Added

- Switch between a wide Mission list and board, navigate by status, search saved requests, results and child Tasks, and open the corresponding child Task directly from a card.
- Search project choices by name or path. Archived and global work searches use current project names while retaining original directories and work identities.

#### Changed

- Improve readable names for execution records, tool operations, grouped sources and delivered files, with full original identifiers available in details. Make Markdown tables, long Goal fields and read-only code previews easier to read.
- Clarify scheduled-task time context and Notebook reading mode. Code-cell search and in-app expansion retain original content. Presentation navigation, jump controls, pause/resume and shortcut help follow the current language while preserving the current slide.
- Set the whole-release budget to 60 minutes, including queues, retries, native builds, desktop updates and the paired website deployment. Retries retain the original run creation time.

#### Fixed

- Restore the default page from the actual saved work and project. Read saved Tasks precisely even outside the first active-list page, preserving explicit launch and URL navigation intent.
- Protect unsaved Mission creation and editing text, keep validation feedback in the current language, and open saved drafts directly while retaining filters.
- Read original requests in archived Missions. Present completed progress, failed or cancelled outcomes and unmet requirements from their actual data, distinguishing execution termination from Task completion.
- Keep floating choices and artifact menus within their owning dialogs. Distinguish same-name projects, file previews and delivery records while preserving original file and snapshot identities.

#### Upgrade impact and known limitations

- Database version remains 9, retaining user data and existing automatic migrations. Request text is an optional public work-record field; this release does not change Task scheduling or model permissions.
- macOS remains ad hoc signed without Apple notarization. Manual interface reviews and focused tests establish their stated scope, rather than acceptance of every model task or backend test.

## 0.1.41 - 2026-11-02

### zh-CN

#### 新增

- 项目首页和全局命令提供文件入口；文件列表支持方向键浏览、准确滚动和当前工作定位，Markdown 预览可直接查找。
- Review 可独立查看工具记录的原始文件比较；少量文件收拢清单空间，多文件仍可单独滚动阅读。
- 持续目标可从会话头部和命令搜索发现，预算详情说明自动轮次、模型请求、用量归属及继续执行的关系。

#### 调整

- 统一桌面紧凑字号、控件与面板对齐，恢复首页输入区居中；图片、Office 和交互产物使用应用内普通预览窗。
- 命令、模型、Provider 和计划任务支持更清晰的多词查找与项目识别，语言选择保留本地化名称和原生语言名称。
- 完善 agent 的验证指引：按原始输入合同检查合法值，区分策略质量与可行性，并将自产测试的覆盖声明绑定到实际执行和最终交付消费。相关真实样本只证明各自验证范围。

#### 修复

- 发送输入保留到真实消息接受后再清理；失败重试、重复 Side Chat 创建、主稿交接及 Mission 停止沿同一请求身份处理，保护后续新稿。
- 保留已发布附件原件，统一文本类型识别；同名附件、历史来源和媒体显示更易区分，上传限制在等待期间即可说明。
- 修复同名产物下载、当前工作表导出及 Notebook、演示媒体的文件身份和 Markdown 引用编码；项目文件链接只解码一次，来源阅读保留原文件与定位。
- 项目转换时暂停旧读取，计划任务保留规范项目身份、作者和未显示的选择；项目配置事件与会话配置事件分别发布。
- 修正语言资源加载测试对并发顺序的过期假设，并在 Windows 持续集成检出前启用 Git 长路径支持，保留完整证据文件。

#### 升级影响与已知限制

- 数据库保持版本 9，保留用户数据和既有自动迁移；仅交付已提交改动，研究结果与未完成的真实执行矩阵不代表全部功能验收。
- macOS 仍为 ad hoc 签名，未经过 Apple 公证。未公开失败候选的草稿、标签及对应发布运行会清退，历史更新日志、Git 提交和成功版本保留。

### en-US

#### Added

- Open project files from Home or global commands. Browse file lists with arrow keys, preserve scrolling and locate current work; search directly in Markdown previews.
- Inspect original tool-recorded file comparisons separately in Review. Short file inventories reclaim reading space while longer inventories retain independent scrolling.
- Discover continuous goals from conversation headers and command search. Budget details explain automatic turns, model requests, usage attribution and continuation.

#### Changed

- Align compact desktop typography, controls and panels, and center the Home composer again. Images, Office files and interactive artifacts open in ordinary in-app preview windows.
- Improve multi-term search and project identification in commands, model and Provider selection, and scheduled tasks. Language choices show localized and native names.
- Refine agent verification guidance around contract-permitted inputs, comparative quality and feasibility, and evidence that self-checks actually exercised the final deliverable. Real evaluation samples establish their stated scope only.

#### Fixed

- Retain input until durable message acceptance. Bind failed retries, repeated Side Chat creation, main-draft handoff and Mission stop to their actual request identities while preserving newer drafts.
- Retain published attachment originals and share text-type recognition. Distinguish duplicate filenames, historical sources and media, and report upload limits while uploads are pending.
- Preserve download identities for same-name artifacts, current spreadsheet exports and Notebook/presentation media references. Encode Markdown media references correctly, decode project file links once and retain source identity and location.
- Suspend stale readers during project conversion. Preserve canonical project identity, authorship and hidden selections in scheduled tasks, and publish project configuration events separately from Session configuration events.
- Correct stale locale-loading tests that assumed concurrent request order, and enable Git long-path support before Windows CI checkout while retaining complete evidence files.

#### Upgrade impact and known limitations

- Database version remains 9, retaining user data and existing automatic migrations. Include committed changes only; research results and unfinished real execution matrices do not establish acceptance of every product capability.
- macOS remains ad hoc signed without Apple notarization. Unpublished failed candidates have their drafts, tags and associated publication runs removed; historical changelogs, Git commits and successful versions remain.

## 0.1.40 - 2026-10-31

### zh-CN

#### 新增

- 文件工作台支持 Markdown 源码与预览切换，保留未保存草稿；文档内相对链接和图片按原文档目录读取，保持项目访问边界。
- 资源管理器工具栏提供新建文件入口。查看磁盘冲突后可返回原编辑器继续处理，保留草稿和实际文件身份。
- Sources 支持查找已保存来源、揭示原位置、阅读和复制真实文件摘要；保留同名来源各自的身份及目录上下文。
- 首页直接提供持续目标入口，目标与可选预算可在提交前复核；已有完成详情和新建目标入口保持清晰。

#### 调整

- Review 可直接打开当前文件，保留审阅状态与来源上下文；来源查找和原消息定位沿同一阅读操作保存落点。
- 持续目标预算和校验反馈更清楚，指南与当前首页入口一致；归档暂停与完成状态分别说明。
- 待机对话可从菜单明确停止后台运行并保留历史；匿名项目转换受运行保护阻止时，显示可操作的停止指引。

#### 修复

- 修复匿名项目转换为命名项目后，历史来源文件和摘要失去访问的问题；以已提交的迁移回执保持原来源授权与实际新目录。
- 修复 Unicode 大小写折叠使来源查找位置偏移的问题，保留原字符串位置；从消息查找返回后保持实际来源与精确落点。
- 修复文档预览的相对资源解析目录和图片显示，阅读 Markdown 时保留编辑草稿、当前文件及原始资源路径。
- 更新 follow-redirects、glob 和 minimatch，处理新依赖通告中的重定向凭据、取消后遍历及模式扩增风险；在真实依赖消费者中验证重定向、文件匹配、归档和清理。
- 更新冷启动配置检查的验收入口，分别验证执行路由的明确配置错误与项目元数据的独立可读性，保持原生产路由权限。

#### 升级影响与已知限制

- 延续数据库9的版本化自动迁移，保留用户数据，无需清空数据库。只纳入已提交改动；独立基准研究结果不代表全部产品或所有使用场景均已验收。
- macOS 仍为临时签名（ad hoc），未包含 Apple 公证。失败的未公开发布候选会清理草稿、标签和对应发布运行，历史更新日志及成功版本保留。

### en-US

#### Added

- Switch Markdown files between source and preview while retaining unsaved drafts. Resolve document-relative links and images from the original document directory within existing Project access boundaries.
- Create files from the Explorer toolbar. Return from a disk-conflict comparison to the original editor with its draft and actual file identity preserved.
- Find saved Sources, reveal original locations, and read or copy actual file excerpts while retaining distinct identities and directory context for similarly named entries.
- Start a continuous goal directly from Home and review its objective and optional budgets before submission, with clear completed-goal details and next-goal entry points.

#### Changed

- Open current files directly from Review while retaining review state and source context. Source searches and original-Message navigation retain their landing through the same reading operation.
- Clarify continuous-goal budgets and validation feedback, align the guide with the current Home entry, and distinguish archive pauses from completion.
- Explicitly stop an idle conversation's background runtime from its menu while retaining history, and show actionable stop guidance when runtime ownership protects anonymous-Project conversion.

#### Fixed

- Preserve access to historical source files and excerpts after promoting an anonymous Project, using its committed promotion receipt to retain source authority and the actual destination directory.
- Preserve original string offsets when Unicode case folding changes search length. Retain the actual source and precise landing when returning from Message search.
- Resolve relative resources and display images correctly in document previews while retaining editor drafts, current files and original resource paths.
- Update follow-redirects, glob and minimatch for newly reported credential-redirect, cancelled-traversal and pattern-amplification issues. Verify redirects, file matching, archives and cleanup through real installed consumers.
- Exercise cold configuration validation through execution routes while independently verifying readable Project metadata, preserving the existing production route authorities.

#### Upgrade impact and known limitations

- Retain versioned automatic migration to database version 9 without resetting user data. Include committed changes only; separate benchmark research results do not establish acceptance for every product feature or scenario.
- macOS remains ad hoc signed without Apple notarization. Unpublished failed candidates have their drafts, tags and associated publication runs removed; historical changelogs and successful versions remain.

## 0.1.39 - 2026-10-30

### zh-CN

#### 新增

- Task 和 Mission 支持查找并定位真实参与者的原始消息，包含原需求、成员原文和结构化停止原因；查找保留来源身份与已有阅读上下文。
- 从归档库直接打开原 Chat、Work、Task 和 Mission，保留真实标题、历史消息、来源文件、完成事实及归档状态；明确恢复后才恢复原操作入口。
- 在消息中折叠查看已发送的文本、代码和 JSON 附件，按需打开共享只读阅读器并下载原件。待发送长文本使用可用阅读高度，保留完整文档和关闭入口。
- 全局搜索支持按名称、标识或目录打开已有项目，显示完整路径并支持键盘选择。记忆与上下文可直接选择只有 Chat 的项目，阅读真实 MEMORY.MD、版本及更新时间。

#### 调整

- Task 启动、完成、失败及验收快照使用私有 Git 引用，保留用户原分支、暂存和工作副本；后续快照保留明确声明的验收文件，终态证据读取实际对象。
- 默认展开侧栏时，Mission 看板的五列仍可阅读；创建表单区分搜索命中的专家团与已保留选择，滚动表单中的选中项获得正确焦点。
- 已归档对话按实际对象投影为只读阅读；原已完成持续目标保留完整证据和使用量，目标保存与后续读取错误分别反馈。

#### 修复

- 更新 Hono Node 适配器、Seroval 和 Vite 的同主版本安全补丁，修复实际锁定依赖审计发现的静态路径绕过、序列化注入及拒绝服务问题。
- 修复目录元数据补充后原 Task 续跑误报用户原文损坏；依据同一真实工具请求和结果核对身份、作者、范围及原文，保留既有消息和数据。
- 已完成的业务错误结算原调度唤醒并保留可见失败；未完成或进程中断仍按原执行轮次恢复，避免同一投递持续产生失败回复。
- 执行者改动文件后请求协调时保留真实差异，Review 续跑可读取原执行轮次的变化；必需观测失败保留明确的部分完成结果。
- 长时间工具按实际已武装的执行期限保持活性，取消传递到真实工具请求和子进程，修复正常长任务被静默观察期限误停的问题。
- 修复附件读取失败后丢失消息的问题，并保留原件下载恢复入口；UTF-16 文本正确显示中文和表情，无法解码时显示明确提示。
- 项目、Chat、Work、Task 与 Mission 改名等待真实保存；失败保留输入、原名称和技术详情，超长及空标题显示对应提示。已确认的 Task 改名不被后续列表读取错误误报为写入失败。
- 修复标题栏、侧栏及菜单启动弹窗时的焦点交接和错误反馈；项目置顶、匿名命名和移除后返回当前可见入口，匿名置顶项目进入正确分区。
- Escape 先清空非空搜索或关闭当前提示与弹层，再响应外层退出；用量保留所选区间。键盘移除主对话或侧聊引用后返回原输入框，保留草稿。
- 当前模型不可用时仍可打开首个侧聊或复制原对话历史，实际发送和持续目标续跑继续校验执行模型。
- 持续目标的暂停、恢复和预算原因随当前语言显示；已完成目标的原始证据即使等于系统原因代码，也按原文展示。
- Windows 文件、目录及 junction 仅改名称大小写时正确保存，保留不同目录项之间的覆盖保护；原生辅助程序并发准备使用安全发布，修复拒绝访问。
- 修复全新源码的资源生成准备顺序，将软件开发工具包（Software Development Kit，SDK）编译纳入同一生成事务；工具运行时支持源码条件选中的 TypeScript 模块。
- Linux 原生构建使用保留上游许可证的 GLib 0.18.5 源码，合入官方字符串迭代器指针修复；Docker 读取根配置的 Bun 版本并使用当前构建输入，统一实际生产依赖。

#### 升级影响与已知限制

- 延续数据库9的版本化自动迁移，保留用户数据，无需清空数据库。本次清理未公开失败候选的 GitHub 草稿、标签及所属失败发布运行；已公开历史版本和历史更新日志保留。
- macOS 仍为临时签名（ad hoc），未包含 Apple 公证。此前 GLib 通告已通过官方修复的生产回补处理；截至本次准备，GitHub 未关闭 Dependabot 告警为0，该快照不代表未来依赖不会出现新通告。

### en-US

#### Added

- Find and locate original Messages from real Task and Mission participants, including initial requirements, member text and structured stop reasons, while retaining source identity and reading context.
- Open original Chat, Work, Task and Mission history directly from Archive, retaining real titles, Messages, source files, completion facts and archive state. Restore explicitly to regain the original controls.
- Inspect sent text, code and JSON attachments through compact message disclosures, loading the shared read-only viewer on demand with original downloads. Pending long text uses the available reading height while retaining the full document and Close action.
- Find existing Projects by name, identifier or directory with full paths and keyboard selection. Memory & Context includes Chat-only Projects and displays their actual MEMORY.MD, revision and update time.

#### Changed

- Retain Task startup, completion, failure and acceptance snapshots through private Git refs while preserving the user's branch, staging and working files. Later snapshots retain declared acceptance artifacts, and terminal evidence reads the actual snapshot object.
- Keep all five Mission board lanes readable beside the default expanded sidebar. Creation forms distinguish matching Expert Squads from retained selections and focus the selected item correctly inside scrolling forms.
- Project archived conversations as read-only views of their actual owner. Completed continuous goals retain original evidence and usage; saving a goal and subsequently reading its state report their own outcomes.

#### Fixed

- Apply same-major security patches to the Hono Node adapter, Seroval and Vite, addressing static-path bypass, serialization injection and denial-of-service issues found by the actual locked-dependency audit.
- Resume original Tasks after catalog metadata is attached without false retained-text integrity errors. Validate identity, author, range and verbatim text against the same original Tool request and result, preserving existing Messages and data.
- Settle scheduler wakes after completed business errors while preserving visible failures. Unfinished and process-interrupted replies retain occurrence-bound recovery, preventing repeated failed replies for the same delivery.
- Preserve file changes when a Build worker requests coordination after editing. Review retains the original physical-turn diff across continuation; required observation failures keep their explicit partial outcome.
- Keep long-running Tools active under their actual armed execution deadline and propagate cancellation to the real Tool request and child process, fixing premature termination by a quiet-observation timeout.
- Retain Messages when an attachment read fails and expose original-download recovery. Decode UTF-16 text with Chinese characters and emoji correctly and show explicit encoding errors.
- Wait for actual Project, Chat, Work, Task and Mission rename saves. Retain input, original names and diagnostics on failure, validate empty or long titles, and preserve acknowledged Task renames when a later list refresh fails.
- Fix focus handoffs and error feedback across header, sidebar, menu and dialog actions. Return pin, anonymous-name and removal actions to the visible Project entry; place pinned anonymous Projects in the correct section.
- Escape clears a nonempty search or dismisses the current tooltip and popup before the surrounding surface closes, while Usage retains its selected interval. Removing a quotation by keyboard returns focus to its main or side-chat composer without losing the draft.
- Open the first side chat or copy retained conversation history when the current model is unavailable. Sending and continuous-goal continuation retain their execution-model checks.
- Localize continuous-goal pause, resume and budget reasons while preserving original user/model evidence. Completed evidence remains verbatim even when it matches a system reason identifier.
- Save case-only Windows file, directory and junction renames while retaining conflicts between distinct entries. Publish concurrently prepared native helpers safely to avoid access-denied failures.
- Fix fresh-source resource-generation ordering and compile the Software Development Kit (SDK) within the same generation transaction. Tool runtimes support TypeScript modules selected by the source condition.
- Build Linux against the licensed GLib 0.18.5 source with the official string-iterator pointer fix. Docker uses the root Bun version and current build inputs through the same production dependency source.

#### Upgrade impact and known limitations

- Retain the versioned automatic database migration to version 9 without resetting user data. Remove unpublished failed candidates' GitHub drafts, tags and their failed publication runs; retain published historical versions and their changelog.
- macOS remains ad hoc signed without Apple notarization. The earlier GLib advisory is addressed by the production backport of its official fix. GitHub has zero open Dependabot alerts at preparation time; this snapshot does not predict future advisories.


## 0.1.38 - 2026-10-29

### zh-CN

#### 调整

- 历史用户消息中的 PDF 默认以原文件名折叠显示，按需展开共享阅读器及原件下载，便于同时阅读正文与回复。
- 官网发布辅助作业仅检出完整产品代码与所需配置，省去历史规格和验收资料下载；保留三平台专家包归档校验、签名及原40分钟联合发布期限。

#### 修复

- 修复项目重命名被不可用模型阻止的问题；首页与侧栏同步使用项目显示名称，名称修改保留当前项目身份。
- 六处 CI 提权调用显式保留协议策略所需的非敏感标记；正式发布准备和 CI 检查通过真实 sudo 与 apt-config 核对生效的 IPv4 配置，补齐普通进程测试遗漏的提权边界。

- 创建下一持续目标时，保留取消后的目标、预算和展开状态；查看已完成目标详情或指南后重新进入，草稿与输入区入口一致。
- 在 GitHub Actions 的统一 Ubuntu 依赖配置中明确使用互联网协议第四版（IPv4），避免不可达 IPv6 路径中断原生包构建；普通宿主继续使用其原有网络配置。
- 原生打包、格式生成与传输辅助作业省去历史规格资料检出；依赖缓存只以根工作区锁文件确定身份，完整准备、签名和原联合发布期限保持。

- PDF 翻页或缩放达到边界后保持键盘焦点，Tab 可继续导航；归档页说明与空状态统一使用“对话”，覆盖 Chat 和 Work。
- 来源摘录在侧栏宽度变化、收起重开后保留正在阅读的文字位置，避免换行后跳过内容。
- 修复官网 Windows 归档校验作业下载大量无关资料，挤占安装包公开后官网部署剩余时间的问题。

#### 升级影响与已知限制

- 延续0.1.35的功能与数据库9自动迁移，保留用户数据，无需清空数据库。macOS 仍为临时签名，未包含 Apple 公证；原生 glib 中危通告 GHSA-wrw7-89jp-8q8g 仍未解决。

### en-US

#### Changed

- Show PDFs in user messages as compact filename disclosures. Expand the shared reader and original download on demand while keeping the conversation readable.
- Website release helper jobs check out all product code and required configuration while excluding historical specifications and verification evidence. Three-platform Expert Squad archive checks, signing, and the original 40-minute combined release deadline remain required.

#### Fixed

- Fix project rename failing when its execution model is unavailable. Home and the sidebar share the project display name while retaining its identity.
- Preserve the non-sensitive protocol policy marker across all six CI privilege boundaries. Native release preparation and CI check the effective IPv4 configuration through real sudo and apt-config, covering the boundary omitted by ordinary-process tests.

- Retain the next continuous goal’s objective, budgets, and disclosure state after closing the form. Reopening through completed-goal details or the composer restores the same draft.
- Select Internet Protocol version 4 (IPv4) in the shared Ubuntu dependency configuration for GitHub Actions, keeping unreachable IPv6 routes from interrupting native packaging. Ordinary hosts retain their existing network configuration.
- Exclude historical specification evidence from native packaging, format, and transfer helper checkouts. Key the dependency cache from the root workspace lockfile while retaining full preparation checks, signing, and the original combined release deadline.

- Retain keyboard focus at PDF page and zoom limits, allowing Tab navigation to continue. Archive descriptions and empty states consistently refer to conversations, covering both Chat and Work.
- Preserve the current text position in source excerpts when sidebars resize or excerpts reopen, keeping line wrapping changes from skipping content.
- Correct the Windows website archive job's unnecessary evidence downloads, which consumed the deployment time remaining after native publication.

#### Upgrade impact and known limitations

- Retain the features and automatic database migration to version 9 from 0.1.35, preserving user data without a database reset. macOS remains ad hoc signed without Apple notarization. The medium-severity native glib advisory GHSA-wrw7-89jp-8q8g remains unresolved.

## 0.1.37 - 2026-10-29

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

- 本候选未公开安装包，保留0资源草稿。Intel 原生预检与主分支依赖缓存保存成功；正式运行在复核 sudo 环境传递边界后主动取消，既有普通进程测试不足以证明该边界。不把取消记为原生编译失败或40分钟到期。

#### 调整

- 历史用户消息中的 PDF 默认以原文件名折叠显示，按需展开共享阅读器及原件下载，便于同时阅读正文与回复。
- 官网发布辅助作业仅检出完整产品代码与所需配置，省去历史规格和验收资料下载；保留三平台专家包归档校验、签名及原40分钟联合发布期限。

#### 修复

- 创建下一持续目标时，保留取消后的目标、预算和展开状态；查看已完成目标详情或指南后重新进入，草稿与输入区入口一致。
- 在 GitHub Actions 的统一 Ubuntu 依赖配置中明确使用互联网协议第四版（IPv4），避免不可达 IPv6 路径中断原生包构建；普通宿主继续使用其原有网络配置。
- 原生打包、格式生成与传输辅助作业省去历史规格资料检出；依赖缓存只以根工作区锁文件确定身份，完整准备、签名和原联合发布期限保持。

- PDF 翻页或缩放达到边界后保持键盘焦点，Tab 可继续导航；归档页说明与空状态统一使用“对话”，覆盖 Chat 和 Work。
- 来源摘录在侧栏宽度变化、收起重开后保留正在阅读的文字位置，避免换行后跳过内容。
- 修复官网 Windows 归档校验作业下载大量无关资料，挤占安装包公开后官网部署剩余时间的问题。

#### 升级影响与已知限制

- 延续0.1.35的功能与数据库9自动迁移，保留用户数据，无需清空数据库。macOS 仍为临时签名，未包含 Apple 公证；原生 glib 中危通告 GHSA-wrw7-89jp-8q8g 仍未解决。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

- No installers were published; the empty draft is retained. Intel native preflight and the main-branch dependency cache succeeded. The formal run was cancelled during review of the sudo environment boundary, which ordinary-process tests did not prove. This was neither a native compilation failure nor a 40-minute expiry.

#### Changed

- Show PDFs in user messages as compact filename disclosures. Expand the shared reader and original download on demand while keeping the conversation readable.
- Website release helper jobs check out all product code and required configuration while excluding historical specifications and verification evidence. Three-platform Expert Squad archive checks, signing, and the original 40-minute combined release deadline remain required.

#### Fixed

- Retain the next continuous goal’s objective, budgets, and disclosure state after closing the form. Reopening through completed-goal details or the composer restores the same draft.
- Select Internet Protocol version 4 (IPv4) in the shared Ubuntu dependency configuration for GitHub Actions, keeping unreachable IPv6 routes from interrupting native packaging. Ordinary hosts retain their existing network configuration.
- Exclude historical specification evidence from native packaging, format, and transfer helper checkouts. Key the dependency cache from the root workspace lockfile while retaining full preparation checks, signing, and the original combined release deadline.

- Retain keyboard focus at PDF page and zoom limits, allowing Tab navigation to continue. Archive descriptions and empty states consistently refer to conversations, covering both Chat and Work.
- Preserve the current text position in source excerpts when sidebars resize or excerpts reopen, keeping line wrapping changes from skipping content.
- Correct the Windows website archive job's unnecessary evidence downloads, which consumed the deployment time remaining after native publication.

#### Upgrade impact and known limitations

- Retain the features and automatic database migration to version 9 from 0.1.35, preserving user data without a database reset. macOS remains ad hoc signed without Apple notarization. The medium-severity native glib advisory GHSA-wrw7-89jp-8q8g remains unresolved.

## 0.1.36 - 2026-10-29

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

- 本候选未公开。原生 x64 RPM 依赖安装遇到 IPv6 无路由错误；原运行完整失败集合重试仍触发最初40分钟截止，保留25资源草稿与原运行记录，不作为完整发布。

#### 调整

- 历史用户消息中的 PDF 默认以原文件名折叠显示，按需展开共享阅读器及原件下载，便于同时阅读正文与回复。
- 官网发布辅助作业仅检出完整产品代码与所需配置，省去历史规格和验收资料下载；保留三平台专家包归档校验、签名及原40分钟联合发布期限。

#### 修复

- PDF 翻页或缩放达到边界后保持键盘焦点，Tab 可继续导航；归档页说明与空状态统一使用“对话”，覆盖 Chat 和 Work。
- 来源摘录在侧栏宽度变化、收起重开后保留正在阅读的文字位置，避免换行后跳过内容。
- 修复官网 Windows 归档校验作业下载大量无关资料，挤占安装包公开后官网部署剩余时间的问题。

#### 升级影响与已知限制

- 延续0.1.35的功能与数据库9自动迁移，保留用户数据，无需清空数据库。macOS 仍为临时签名，未包含 Apple 公证；原生 glib 中危通告 GHSA-wrw7-89jp-8q8g 仍未解决。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

- This candidate was not published. Native x64 RPM dependency setup encountered an unreachable IPv6 route. A complete failed-job retry in the original run still reached its original 40-minute deadline. Its 25-asset draft and run records are retained; this was not a completed release.

#### Changed

- Show PDFs in user messages as compact filename disclosures. Expand the shared reader and original download on demand while keeping the conversation readable.
- Website release helper jobs check out all product code and required configuration while excluding historical specifications and verification evidence. Three-platform Expert Squad archive checks, signing, and the original 40-minute combined release deadline remain required.

#### Fixed

- Retain keyboard focus at PDF page and zoom limits, allowing Tab navigation to continue. Archive descriptions and empty states consistently refer to conversations, covering both Chat and Work.
- Preserve the current text position in source excerpts when sidebars resize or excerpts reopen, keeping line wrapping changes from skipping content.
- Correct the Windows website archive job's unnecessary evidence downloads, which consumed the deployment time remaining after native publication.

#### Upgrade impact and known limitations

- Retain the features and automatic database migration to version 9 from 0.1.35, preserving user data without a database reset. macOS remains ad hoc signed without Apple notarization. The medium-severity native glib advisory GHSA-wrw7-89jp-8q8g remains unresolved.

## 0.1.35 - 2026-10-29

### zh-CN

#### 发布状态

- 五平台安装包、29项独立资源和稳定更新已公开；配对官网在原40分钟期限内未完成，联合发布验收失败，保留原公开版本与运行记录。

#### 新增

- 对话内查找支持定位原始消息、保留搜索上下文和键盘焦点；可导出原始会话及便于阅读的 Markdown，无需先配置可用模型。
- CSV 交付可直接查看为可搜索表格；JSON、表格、时间线和图表完善类型、筛选、复制与全屏阅读，返回后保留原阅读位置。来源分组支持批量复制位置，交付文件可直接揭示并打开。
- 输入区支持核对待发送附件、只读预览、下载原件及键盘移除；本地附件引用无需启动模型运行。补齐本地 MCP 服务的连接、断开与项目归属反馈，并在搜索中提供关闭项目入口。

#### 调整

- 包含0.1.34未公开候选的全部改进，并退休与当前草稿编辑合同冲突的过期界面模拟检查；保留原文可编辑和引用修正体验。
- 持续目标入口和作用范围更加清楚，完成目标详情更简洁；编辑预算保留原暂停决定。Mission 正式完成或受阻结果进入统一工作列表，控制器原始指令默认折叠，保留真实活动和执行身份。
- 运行控件以实际保存结果更新并行度；连续键盘编辑保持焦点，保存失败显示原位反馈和完整详情。设置导航、搜索、菜单快捷键和表单操作补齐双语说明。

#### 修复

- 修复旧完成调用提前结束已有后续输入的任务：完成事务保留已接纳消息的原队列与执行轮次，处理后续输入后才写入最终完成决定，显式取消保持原语义。
- 修复 Evolution 历史与晋升准入遗漏已消费 Candidate 导入别名的问题。历史在当前项目和原目录上界内保留完整冻结引用；实时准入与新鲜性校验共用精确上下文，保留历史身份及新增测量和 Review 的差异检查。
- Task 完成与 Mission 交接统一按交付意图区分业务产物与验收证据。交给用户或后继 Task 的结构化 Artifact 即使没有文件资源，也可声明为显式交付；实际文件格式要求和原完成权威导入保持。
- 修正16个内置专家团共26处 Skill 加载指令，使用真实技能名称；受影响包更新为 `2026.10.28.1`，同步完整修订登记，保留已有 Task 固定的历史包。澄清任务中的本地工程权限，遵守用户真实限制和对外操作的独立授权。
- 修复 PDF 阅读空白、附件预览关闭后的布局及 SVG 全图显示；图库、消息和下载使用同一原件身份，SVG 的安全显示派生与原始文件分开。完善附件名称、跨工作区草稿交接、文件路径匹配与冲突时的磁盘/草稿对比。
- 修复无效引用转义造成的发送停滞和会话历史读取失败，保留可编辑原文及修正提示；自动标题优先显示引用之后的实际任务正文。Mission 和普通对话上下文按真实引用展示，Task 保留实际固定专家包。
- 修复已复制交互产物的身份保留和侧边对话错误归属；停止后保留响应详情并支持同会话继续。归档恢复保留已加载分页，全局邮箱搜索和跨项目阅读保持原上下文，异步读取返回真实错误。
- 更新共享 `qs`、原生加密、证书及异步运行依赖，移除旧 `rand` 依赖链。更新器固定官方 ZIP 9 修复提交及其所需 Tauri 2.12 依赖，保持现有更新签名合同。

#### 升级影响与已知限制

- 数据库通过既有版本化自动迁移升级到9，保留用户数据，并为历史复制的交互产物恢复独立身份；本版不要求清空数据库。已固定 Task 的专家包版本保持原身份。
- 源码构建需 Rust 1.90 以上，并能访问更新器固定的 Git 来源。macOS 仍为临时签名（ad hoc），未包含 Apple 公证；原生 `glib` 中危通告 GHSA-wrw7-89jp-8q8g 仍未解决。

### en-US

#### Publication status

- Native installers for all five platforms, 29 independent assets, and the stable update channel were published. The paired website did not complete within the original 40-minute deadline; combined release validation failed. The public version and original run records remain available.

#### Added

- Find text within conversations, jump to original Messages, and retain search context and keyboard focus. Export original conversations or readable Markdown without first configuring an available model.
- Inspect CSV deliveries as searchable tables. JSON, tables, timelines and charts improve typed values, filtering, copying and fullscreen reading while preserving reading positions. Copy all locations in an expanded source group and reveal delivered files directly.
- Review pending attachments with read-only previews, original-file downloads and keyboard removal. Capture local attachment references without starting a model run. Manage local MCP connections with project-scoped feedback, and find the close-project action through search.

#### Changed

- Include all improvements from the unpublished 0.1.34 candidate and retire obsolete UI simulation checks that conflict with current draft editing. Editable originals and reference-correction behavior remain intact.
- Clarify continuous-goal entry points and scope, simplify completed details, and preserve pauses when editing budgets. Show accepted or blocked Mission outcomes in the unified Work Ledger; collapse original controller instructions by default while retaining real activity and execution identity.
- Update concurrency controls from actual saved configuration. Repeated keyboard edits retain focus; failed saves expose local feedback and full details. Improve bilingual settings guidance, search, menu shortcuts and form interactions.

#### Fixed

- Older completion calls preserve accepted successor input in its original queue and execution epoch. Final completion is recorded after that input is handled; explicit cancellation retains its own semantics.
- Preserve consumed Candidate import aliases in Evolution history and promotion admission. Frozen history retains the complete reference context within its original Project and catalog bound; live admission and freshness share exact context while retaining historical identity and checks for new measurements and Reviews.
- Distinguish intended business outputs from acceptance-only evidence in Task completion and Mission handoffs. Structured Artifacts intended for the user or a downstream Task can be explicit deliverables without file resources. Requested file formats and completion-authority import rules remain intact.
- Correct 26 Skill-loading instructions across 16 built-in Expert Squads to use declared Skill names. Affected packages advance to `2026.10.28.1` with the complete revision registry; existing Tasks keep their pinned packages. Clarify local engineering authority while preserving actual user restrictions and independent authorization for external effects.
- Repair blank PDF reading, attachment-preview close layouts and SVG full-image display. Galleries, Messages and downloads share the original resource identity, with safe SVG display derivatives kept separate. Preserve attachment names and cross-workspace drafts, match portable file paths and compare disk and draft versions after conflicts.
- Repair malformed reference escapes that stalled submission and history loading, preserving editable originals and actionable guidance. Automatic titles focus on task text after opening references. Mission and conversation context uses actual references; Tasks retain their assigned Expert Squad revision.
- Preserve copied interactive artifacts and side-chat error ownership. Retain stopped response details and continue within the same conversation. Archive restoration keeps loaded pages; global mailbox search and cross-project reading retain context, and asynchronous reads return their real errors.
- Update shared `qs`, native encryption, certificate and async-runtime dependencies, and retire the legacy `rand` dependency chain. Pin the official ZIP 9 updater fix and its required Tauri 2.12 dependencies while retaining update-signature contracts.

#### Upgrade impact and known limitations

- Existing versioned automatic migrations advance the database to 9, preserving user data and restoring independent identities for historical copied interactive artifacts. No database reset is required. Tasks keep their pinned Expert Squad revision.
- Source builds require Rust 1.90 or later and access to the updater's pinned Git source. macOS remains ad hoc signed without Apple notarization. Native `glib` advisory GHSA-wrw7-89jp-8q8g remains unresolved.


## 0.1.34 - 2026-10-29

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

- 本候选未公开：正式构建准备已通过，但同源 CI 发现过期的界面模拟测试合同，流水线随后主动取消。标签、草稿及历史日志保留；本候选未交付公开安装包。改进继续进入0.1.35。

#### 新增

- 对话内查找支持定位原始消息、保留搜索上下文和键盘焦点；可导出原始会话及便于阅读的 Markdown，无需先配置可用模型。
- CSV 交付可直接查看为可搜索表格；JSON、表格、时间线和图表完善类型、筛选、复制与全屏阅读，返回后保留原阅读位置。来源分组支持批量复制位置，交付文件可直接揭示并打开。
- 输入区支持核对待发送附件、只读预览、下载原件及键盘移除；本地附件引用无需启动模型运行。补齐本地 MCP 服务的连接、断开与项目归属反馈，并在搜索中提供关闭项目入口。

#### 调整

- 持续目标入口和作用范围更加清楚，完成目标详情更简洁；编辑预算保留原暂停决定。Mission 正式完成或受阻结果进入统一工作列表，控制器原始指令默认折叠，保留真实活动和执行身份。
- 运行控件以实际保存结果更新并行度；连续键盘编辑保持焦点，保存失败显示原位反馈和完整详情。设置导航、搜索、菜单快捷键和表单操作补齐双语说明。

#### 修复

- 修复旧完成调用提前结束已有后续输入的任务：完成事务保留已接纳消息的原队列与执行轮次，处理后续输入后才写入最终完成决定，显式取消保持原语义。
- 修复 Evolution 历史与晋升准入遗漏已消费 Candidate 导入别名的问题。历史在当前项目和原目录上界内保留完整冻结引用；实时准入与新鲜性校验共用精确上下文，保留历史身份及新增测量和 Review 的差异检查。
- Task 完成与 Mission 交接统一按交付意图区分业务产物与验收证据。交给用户或后继 Task 的结构化 Artifact 即使没有文件资源，也可声明为显式交付；实际文件格式要求和原完成权威导入保持。
- 修正16个内置专家团共26处 Skill 加载指令，使用真实技能名称；受影响包更新为 `2026.10.28.1`，同步完整修订登记，保留已有 Task 固定的历史包。澄清任务中的本地工程权限，遵守用户真实限制和对外操作的独立授权。
- 修复 PDF 阅读空白、附件预览关闭后的布局及 SVG 全图显示；图库、消息和下载使用同一原件身份，SVG 的安全显示派生与原始文件分开。完善附件名称、跨工作区草稿交接、文件路径匹配与冲突时的磁盘/草稿对比。
- 修复无效引用转义造成的发送停滞和会话历史读取失败，保留可编辑原文及修正提示；自动标题优先显示引用之后的实际任务正文。Mission 和普通对话上下文按真实引用展示，Task 保留实际固定专家包。
- 修复已复制交互产物的身份保留和侧边对话错误归属；停止后保留响应详情并支持同会话继续。归档恢复保留已加载分页，全局邮箱搜索和跨项目阅读保持原上下文，异步读取返回真实错误。
- 更新共享 `qs`、原生加密、证书及异步运行依赖，移除旧 `rand` 依赖链。更新器固定官方 ZIP 9 修复提交及其所需 Tauri 2.12 依赖，保持现有更新签名合同。

#### 升级影响与已知限制

- 数据库通过既有版本化自动迁移升级到9，保留用户数据，并为历史复制的交互产物恢复独立身份；本版不要求清空数据库。已固定 Task 的专家包版本保持原身份。
- 源码构建需 Rust 1.90 以上，并能访问更新器固定的 Git 来源。macOS 仍为临时签名（ad hoc），未包含 Apple 公证；原生 `glib` 中危通告 GHSA-wrw7-89jp-8q8g 仍未解决。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

- This candidate was not published. Native preparation passed, but CI for the same source exposed an obsolete UI simulation contract and the release run was deliberately cancelled. Its tag, draft and written history are retained; no public installers were delivered. The improvements continue in 0.1.35.

#### Added

- Find text within conversations, jump to original Messages, and retain search context and keyboard focus. Export original conversations or readable Markdown without first configuring an available model.
- Inspect CSV deliveries as searchable tables. JSON, tables, timelines and charts improve typed values, filtering, copying and fullscreen reading while preserving reading positions. Copy all locations in an expanded source group and reveal delivered files directly.
- Review pending attachments with read-only previews, original-file downloads and keyboard removal. Capture local attachment references without starting a model run. Manage local MCP connections with project-scoped feedback, and find the close-project action through search.

#### Changed

- Clarify continuous-goal entry points and scope, simplify completed details, and preserve pauses when editing budgets. Show accepted or blocked Mission outcomes in the unified Work Ledger; collapse original controller instructions by default while retaining real activity and execution identity.
- Update concurrency controls from actual saved configuration. Repeated keyboard edits retain focus; failed saves expose local feedback and full details. Improve bilingual settings guidance, search, menu shortcuts and form interactions.

#### Fixed

- Older completion calls preserve accepted successor input in its original queue and execution epoch. Final completion is recorded after that input is handled; explicit cancellation retains its own semantics.
- Preserve consumed Candidate import aliases in Evolution history and promotion admission. Frozen history retains the complete reference context within its original Project and catalog bound; live admission and freshness share exact context while retaining historical identity and checks for new measurements and Reviews.
- Distinguish intended business outputs from acceptance-only evidence in Task completion and Mission handoffs. Structured Artifacts intended for the user or a downstream Task can be explicit deliverables without file resources. Requested file formats and completion-authority import rules remain intact.
- Correct 26 Skill-loading instructions across 16 built-in Expert Squads to use declared Skill names. Affected packages advance to `2026.10.28.1` with the complete revision registry; existing Tasks keep their pinned packages. Clarify local engineering authority while preserving actual user restrictions and independent authorization for external effects.
- Repair blank PDF reading, attachment-preview close layouts and SVG full-image display. Galleries, Messages and downloads share the original resource identity, with safe SVG display derivatives kept separate. Preserve attachment names and cross-workspace drafts, match portable file paths and compare disk and draft versions after conflicts.
- Repair malformed reference escapes that stalled submission and history loading, preserving editable originals and actionable guidance. Automatic titles focus on task text after opening references. Mission and conversation context uses actual references; Tasks retain their assigned Expert Squad revision.
- Preserve copied interactive artifacts and side-chat error ownership. Retain stopped response details and continue within the same conversation. Archive restoration keeps loaded pages; global mailbox search and cross-project reading retain context, and asynchronous reads return their real errors.
- Update shared `qs`, native encryption, certificate and async-runtime dependencies, and retire the legacy `rand` dependency chain. Pin the official ZIP 9 updater fix and its required Tauri 2.12 dependencies while retaining update-signature contracts.

#### Upgrade impact and known limitations

- Existing versioned automatic migrations advance the database to 9, preserving user data and restoring independent identities for historical copied interactive artifacts. No database reset is required. Tasks keep their pinned Expert Squad revision.
- Source builds require Rust 1.90 or later and access to the updater's pinned Git source. macOS remains ad hoc signed without Apple notarization. Native `glib` advisory GHSA-wrw7-89jp-8q8g remains unresolved.


## 0.1.33 - 2026-10-27

### zh-CN

#### 调整

- 正式 CI（Continuous Integration，持续集成）在原生验收之后传输完整安装器、更新签名、CLI（Command Line Interface，命令行界面）归档及资格回执；调试保留完整输出。Intel Mac 预检可保存同一 Rust 依赖缓存，正式构建恢复缓存；五平台检查、源码归属和从创建起计算的40分钟联合期限保持。
- 专家团选择显示当前已选数量和完整说明，区分已安装搜索结果与市场结果，双语提示跟随界面语言；包作者的原始描述保持原文。

#### 修复

- 上传选择与最终发布器共用现有资产命名及完整性契约，覆盖使用连字符的 RPM（Red Hat Package Manager，红帽软件包管理器）文件名；上传前验证每个平台的完整安装器和更新签名，修复0.1.32在原生检查通过后遗漏RPM导致发布失败的问题。发布控制步骤减少无关规格截图资料的传输，产品构建和官网验收仍完整执行。
- 定时任务“立即运行”沿服务端真实执行回执等待结算，不再被通用15秒请求超时提前报错；运行反馈、执行身份和历史一致，完成后可进入真实结果对话。暂停状态明确为“自动运行已暂停”，保留单次手动运行及用户原暂停决定。
- 搜索入口、分组与空结果明确包含工作记录，重命名和归档菜单准确说明操作对象；中英文保留原查询与归档状态。
- 模型不可用的冷项目仍可创建、编辑和重开未执行的 Mission 草稿，并完成标题与固定操作；真正执行继续校验原模型。Chat、Work 和 Mission 的固定操作验证真实项目归属。
- Mission 草稿中央标题与页头、侧栏读取同一当前目录事实，改名后保持一致；请求失败显示可读反馈和完整详情，保留已输入名称与需求。
- 专家团查询和清除查询保留用户明确选择，包括主动取消全部选择；输入搜索词不会自动勾选候选。零选择、已安装范围无匹配和真正无兼容候选提供准确双语说明，保存与重开保留原草稿身份和固定专家团快照。

#### 升级影响与已知限制

- 本版本从已公开的0.1.31继续交付，纳入0.1.32未公开候选的定时、搜索和发布修复。31的原联合运行超时，官网已由后续普通部署恢复31；32因上传遗漏RPM未公开。历史标签、草稿和日志保留。[31的完整产品变化与升级说明](https://opencorvus.com/zh-cn/changelog/0.1.31/)仍适用。
- 数据库结构不变；受支持基线继续自动迁移至版本8并保留备份。Mission 本批验收覆盖草稿作者操作和固定快照，不扩大为执行、并发恢复或已固定快照与当前生效配置完全一致的声明。投影子任务完整物理停止和长对话压缩的既有边界保持。
- macOS 仍使用临时签名（ad hoc），未包含 Apple 公证。原生 Rust 的 `glib`（中危，GHSA-wrw7-89jp-8q8g）与 `rand`（低危，GHSA-cq8v-f236-94qc）通告仍未关闭。

### en-US

#### Changed

- Transfer the complete qualified installers, updater signatures, CLI (Command Line Interface) archives and qualification receipts after native acceptance in canonical CI (Continuous Integration). Debug builds retain complete outputs. Intel Mac preflight can save the same Rust dependency cache for canonical builds to restore, retaining all five platforms, source ownership and the original 40-minute combined deadline.
- Show the current expert-squad selection count and complete descriptions, distinguishing installed search results from marketplace results. Interface prompts follow English or Chinese while package authors' original descriptions retain their text.

#### Fixed

- Use the existing asset-name and completeness contract for both upload selection and final publication, including hyphenated RPM (Red Hat Package Manager) filenames. Validate each platform's full installer and updater-signature set before transfer, fixing the missing RPM that stopped 0.1.32 after native checks succeeded. Publication control steps reduce transfers of unrelated specification screenshots; product builds and website acceptance retain their complete checks.
- Keep scheduled Run now requests attached to the server's actual execution receipt instead of prematurely reporting failure at the generic 15-second request timeout. Running feedback, identity and history agree, with navigation to the actual result conversation after settlement. Describe paused schedules as Automatic runs paused while retaining one-time manual execution and the user's pause decision.
- Include work records explicitly in search entry points, groups and empty results. Rename and archive actions identify their actual object in both languages, preserving the query and archive state.
- Allow cold projects without an available model to create, edit and reopen unexecuted Mission drafts and manage titles and pins. Execution still validates the original model. Chat, Work and Mission pin operations verify actual project ownership.
- Read the central Mission draft title from the same current catalog fact as the header and sidebar, keeping renames consistent. Request failures show readable feedback and complete details while retaining the entered name and requirements.
- Preserve explicit expert-squad choices when searching or clearing a query, including a deliberate empty selection. Typing a query no longer selects a candidate. Distinguish zero selection, no installed match and unavailable compatible candidates in both languages; saving and reopening retain the draft identity and frozen squad snapshot.

#### Upgrade impact and known limitations

- This version follows the publicly available 0.1.31 and includes the scheduled-control, search and release fixes from the unpublished 0.1.32 candidate. The original 31 combined run expired; a later ordinary deployment restored its website. Version 32 remained unpublished after upload omitted RPM. Historical tags, drafts and logs remain. [The complete 31 product and upgrade notes](https://opencorvus.com/changelog/0.1.31/) still apply.
- Database structure is unchanged; supported baselines still migrate automatically to version 8 with retained backups. Mission acceptance covers draft authoring and frozen snapshots, without extending the claim to execution, concurrent recovery or equivalence between frozen and currently effective squad configuration. Existing physical-stop and long-conversation compaction limitations remain.
- macOS retains ad hoc signing without Apple notarization. Native Rust advisories for `glib` (medium, GHSA-wrw7-89jp-8q8g) and `rand` (low, GHSA-cq8v-f236-94qc) remain open.

## 0.1.32 - 2026-10-27

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

- 未公开候选。五平台原生构建与验收成功，但正式运行40387163641的上传规则遗漏连字符RPM，发布器按完整安装器契约拒绝，草稿保持未公开；原标签、空草稿和失败日志保留，后续由0.1.33修复。

#### 调整

- 正式 CI（Continuous Integration，持续集成）只传输已通过检查的安装包、CLI（Command Line Interface，命令行界面）归档及资格回执，减少不会公开的裸程序和解包目录副本；调试构建保留完整产物，安装器、归档内容和签名合同保持。
- Intel Mac 原生预检可保存同一生产构建的 Rust 依赖缓存，正式发布恢复该缓存；原五平台验收、源码归属和从创建起计算的40分钟联合期限保持。

#### 修复

- 定时任务的“立即运行”持续等待服务端真实执行回执，避免原15秒通用请求期限使较长执行过早报告失败；执行中的反馈、原运行身份及历史结果保持一致，完成后可打开对应真实会话。
- 暂停状态明确表示“自动运行已暂停”，仍可手动执行一次；中英状态和本地化日期按当前界面语言显示，保留原计划与暂停决定。
- 搜索入口、分类和空结果明确包括工作记录，重命名与归档动作按实际对象命名；中英界面保留同一查询和原归档状态。
- 补齐 Intel Mac 准备阶段一直无法建立依赖缓存的问题，并精简原生验收后的发布传输，为资源公开、更新结算和配对官网保留执行时间。

#### 用户影响与已知限制

- `0.1.31` 已公开五平台安装包、CLI 和签名更新，但配对官网在联合期限内未完成，下载清单仍停留在旧版；本版本继续完成该联合交付，保留31的真实发布及原始日志。[31的完整产品变化与升级说明](https://opencorvus.com/zh-cn/changelog/0.1.31/)仍适用，26或31用户均可升级。
- 本次不改变数据库结构；受支持基线继续自动迁移到版本8并保留备份。专家团冻结修订、投影子任务完整物理停止及长对话压缩的既有边界保持，未声称全部解除。
- macOS 仍为临时签名（ad hoc），未包含 Apple 公证。原生 Rust 的 `glib`（中危，GHSA-wrw7-89jp-8q8g）与 `rand`（低危，GHSA-cq8v-f236-94qc）通告仍未关闭；本次不升级这两项。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

- Unpublished candidate. All five native builds and acceptance checks succeeded, but canonical run 40387163641 omitted hyphenated RPM files during upload. The publication stager rejected the incomplete installer set, leaving the draft unpublished. The original tag, empty draft and failure logs remain; 0.1.33 carries the fix forward.

#### Changed

- Transfer only qualified installers, CLI (Command Line Interface) archives and qualification receipts in canonical CI (Continuous Integration), reducing copies of bare executables and unpacked directories that are not public assets. Debug builds retain complete outputs; installer contents, archives and signing contracts remain unchanged.
- Allow Intel Mac native preflight to save the same producer's Rust dependency cache for canonical builds to restore. Retain all five native platforms, source ownership and the original 40-minute combined budget measured from creation.

#### Fixed

- Keep scheduled Run now requests attached to the server's actual execution receipt instead of prematurely reporting failure at the generic 15-second request timeout. Running feedback, execution identity and history stay consistent, with navigation to the actual result conversation after settlement.
- Describe paused schedules as Automatic runs paused while retaining one-time manual execution. English/Chinese state and local dates follow the current interface language, preserving the schedule and the user's pause decision.
- Include work records explicitly in search entry points, groups and empty results, with rename/archive actions naming their actual object. Both languages retain the same query and original archive state.
- Restore the missing Intel Mac dependency-cache preparation path and reduce post-qualification transfer work, leaving time for asset publication, update settlement and paired website deployment.

#### Upgrade impact and known limitations

- `0.1.31` publicly delivered all five native installers, CLI archives and signed updates, but its paired website missed the combined deadline and retained the older download manifest. This release continues that combined delivery while retaining the actual 31 publication and logs. [The complete 31 product and upgrade notes](https://opencorvus.com/changelog/0.1.31/) still apply; users on 26 or 31 can upgrade.
- Database structure is unchanged; supported baselines still migrate automatically to version 8 with retained backups. Existing frozen Squad revisions, complete physical stopping of projected child work and long-conversation compaction limitations remain without a claim of complete resolution.
- macOS retains ad hoc signing without Apple notarization. Native Rust advisories for `glib` (medium, GHSA-wrw7-89jp-8q8g) and `rand` (low, GHSA-cq8v-f236-94qc) remain open; this release does not upgrade those dependencies.

## 0.1.31 - 2026-10-27

### zh-CN

#### 新增

- 支持生成经过格式验证的 DOCX、XLSX 工作产物，并保存、预览和下载原始 Office 文件；附件可保存为项目文件，保存结果进入真实文件变更记录。
- 项目文件提供原件下载，包括 ZIP、图片、PDF、文本、JSON 和零字节文件；没有可用模型的冷启动项目也可下载，保留原始字节及中文文件名。
- 网页抓取来源提供可读摘录，正文和附件共用真实内容身份，便于在 Sources 中查看与继续读取原文。

#### 调整

- 持续目标统一从 Chat/Work 输入区加号菜单和 `/goal` 进入；可打开已有目标，预算保持可选，创建与编辑保留草稿、当前会话和焦点。执行结束后及时刷新真实用量与状态。
- 修订 Data Analysis、Viral Content、Commercial Legal、HR Operations、Tax Compliance、Sales Strategy、Omnichannel Distribution、Marketing Growth 和 SEO/GEO 九个专家团的前驱输入与终稿交付合同。Data Analysis、HR Operations、Sales Strategy 为 `2026.10.24.3`，Marketing Growth、SEO/GEO 为 `2026.10.24.2`，其余四包为 `2026.10.24.1`。发布器使用 `predecessor_artifact_locators` 和精确 Engine Artifact 前驱，保留原文件语义证据与用户指定的规范交付路径。
- Evolution Lab `2026.10.24.7` 按产物分支声明输入，统一发布、测量与资源还原时的完整读取和身份验证；机会、归因、候选、审阅与评分的实际证据进入来源图，保留附加语义来源与跨 Task 原生产者。增长类发布器验证完整字节、版本、领域内容及生产者。
- Review Debug `2026.10.23.1` 与 Evolution 因果调查角色采用通用委派模板；Squad SDK `2026.10.23.2` 明确强制输出合同，可移植模板 `2026.10.24.1` 使用当前 Host 发布接口并纳入原生执行和类型检查。包修订与运行时共用版本递增规则，避免 UTC 日期落后时倒退版本。
- 文件冲突先显示可读原因，再提供完整路径和诊断；终端工具明确展示真实退出码，长输出、折叠摘要及交给模型的结果保留同一退出事实。Read/Bash 说明明确二进制格式支持范围与 UTF-8 输出要求。

#### 修复

- 文件原件不可用、保存失败和版本冲突提供清晰恢复说明，保留当前草稿与完整诊断；切换语言后反馈和确认框即时使用当前界面语言。
- Ubuntu 显式包安装与第三方安装器的后代 APT 共用官方 HTTPS 归档和同一临时配置，保留机器目录、发行版、组件与签名声明。Playwright 的 Linux 系统依赖沿原安装器进入该上下文，浏览器下载保留原用户缓存，修复区域镜像慢下载造成的准备超时；原平台与发布期限保持。
- 文件保存、创建、上传、复制、移动和删除独立于执行模型准入，复用同一插件初始化并保留版本冲突、格式化和项目边界；模型不可用的冷项目也能完成这些操作。
- Shell 保留用户原始命令、中文实时及记录输出、实际退出码和规范取消结果；直接执行、停止及恢复发布真实生命周期，完成记录可重新打开。
- 资源管理器的菜单、标签及环境入口统一名称，与文件阅读页明确区分；文件关闭动作准确命名，查找关闭按钮支持可见键盘焦点，已完成目标使用紧凑摘要并保留详情。
- Git 新标签与分支按实际目标远端的已发布边界检查新提交，同时完整检查发布快照、暂存区和新历史中的中间版本，修复已公开历史占位文本误阻断标签推送。
- 停止入口、已接收取消的持续清理和冷恢复不再依赖执行模型可用；正常执行仍验证原模型，清理沿同一控制驱动保留请求、物理结算和领域终态。
- 补齐 Task 主编排答复与合法完成控制回执的关系，修复已验证真实用例的重复答复和语义预算耗尽；保留已经可见的原消息，不以显示去重掩盖实际输出。
- 更正 macOS 打包工具的机器版本预检，并按 Tauri 配置目录读取磁盘映像图标；两种原生 Mac 的完整生产验证覆盖该路径。
- 模型不可用时仍可归档和恢复 Chat、Work、Task 与 Mission；归档保留原取消与物理结算，恢复保留停止轮次、暂停目标及原始历史。
- macOS 磁盘映像改由 create-dmg 1.3.0 生成，采用上游对系统忙状态的有限重试；Tauri 继续生成和签名应用及更新档案。打包后实际验证映像、只读挂载的应用签名和版本，并释放挂载，保留原安装窗口布局。
- 官网跨平台归档验证复用原隔离后端测试 runner，在功能测试开始前准备 Windows 进程监督器。发布重试使用同一运行的完整失败集合，重启截止观察者并复用成功资源，原40分钟时钟保持。
- 持续目标在说明页往返后保留预算与完成依据。模型不可用时仍可保存、暂停和完成目标，真实执行准入失败会将对应目标收敛为明确阻塞；恢复继续使用原目标和累计用量，保留用户较新的暂停及领域关闭决定。
- 修复包工具 RPC（Remote Procedure Call，远程过程调用）等待超时及 Host 效果尚未结算就返回的问题。物理退出、输出关闭、请求清理与 Host 工作共同完成后交付结果；共享进程监督器使用原有完整5秒处置期限，避免并行1秒时钟误报正确退出。
- 修复配置同步与 MCP 初始化之间的锁顺序死锁、跨项目更新的重复事件，以及失败恢复后下一次配置丢失凭据的问题。独立后台协调取得自己的写入权限，按当前规范配置结算凭据，保留有序事件与原重试合同。
- 配置写入保留自定义来源优先级、项目工作树身份和候选插件/Skill 校验；已提交但运行时协调失败的配置仍保留保存事实，并可继续恢复。模型目录按真实归属投影，角色模型覆盖复用统一解析器，解除辅助角色与 Provider 运行时的循环依赖。
- 修复文本写入差异、目录别名并发写入及格式化后过早报告保存完成的问题。后续编辑依据工具实际读到的字节，外部修改会返回真实冲突；格式化、附件物化和文件复制均保留最终保存事实。
- Task 根会话在用量与预测触发的压缩中保留同一活跃激活、消息及工具事实。默认保尾预算正确处理首个大执行消息；Task、Mission 和普通 Session 沿真实锚点压缩并保留后续输入与新增工具结果身份。Host 缺少持久回复的错误按基础故障结算，Task 可继续接收输入。
- 修复外部压缩租约等待中的唤醒区分、消息移交后的延迟增量，以及执行恢复中的重复效果风险。持久回执、原始消息和真实续轮身份共同用于恢复；已完成工作轮次按实际结果收尾，启动时先准备运行时再暴露可执行输入。
- Question 与 Permission 的人类回复、原终态和记忆登记按同一真实投递结算；早到审批、晚到请求和消费后通知恢复保持原来源、项目及 Task 归属。历史权限与效果回执通过版本化迁移恢复，无法满足迁移完整性合同时保留数据库和备份并返回明确错误。
- 独立旁聊按已结算回复选择复制边界，维护助手不再扩大历史范围，真实工具控制终态可继承；Mission 普通 fork 沿原权限合同拒绝。取消任务、工具与审批时保留真实取消原因，已结束消息的待审批请求及时收敛。
- 修复主会话、成员会话及旁聊在重连、恢复、字体缩放、面板调整和来源加载时的读位、选中项与焦点丢失；成员历史使用统一 Part 顺序。代码复制保留字面实体，展开工具结果可完整滚动，恢复提示和实际业务失败分开呈现。
- 修复 PDF 页导航与页面几何初始化、PDF/图片预览原件下载和产物下载反馈；下载与保存保留项目边界、真实文件名及原始错误。
- 修复 Linux/macOS 字面反斜杠文件的物理路径身份、Git 暂存快照读取及别名工作树恢复；离线启动或原启动目录不可用时，工作区按已保存身份恢复。已登记工作树复用真实 Git 发现结果。
- 独立 Shell 在真实子进程和输出完成后释放自己的执行所有权，连续命令、重启重放和服务关闭可正常收尾；有用户输入接续时仍由原会话循环接管。
- 更新受影响的网络、构建和解析依赖，修复实际 BiDi/GitLab 的 Zod 调用契约；此前运行时与依赖修复已通过三平台完整 CI（Continuous Integration，持续集成），新增目标控制修复通过聚焦测试和真实页面及模型执行验证，发布工具链使用原生构建与安装校验。

#### 用户影响与已知限制

- 本版本继承0.1.27至0.1.30未公开候选的全部产品改动，并纳入后续已验证修复。此前候选因磁盘映像、工具预检及显式/第三方Ubuntu依赖下载失败未完成发布，原标签、草稿和失败记录保留；可安装版本从0.1.26升级到本版本。
- 投影子任务的完整物理停止仍缺完整验收；中文 Shell 已有指定 Windows 实际用例，不能扩称覆盖所有宿主与命令环境。冷项目文件操作的成功也不代表全部调度与恢复路径已验收。
- macOS 安装包沿用现有临时签名（ad hoc），未包含 Apple 公证；更新档案继续使用项目原有更新密钥签名。
- 受支持基线内的数据库自动升级到当前声明的版本8，保留用户数据并在迁移前生成可独立读取的数据库备份；升级失败保留原库、版本和备份路径。非空且尚无受支持基线的旧库仍需明确授权维护。数据库备份不包含项目文件、附件及配置，这些文件仍需一起备份。
- 已绑定 Task 保持冻结的专家团包修订；新安装与明确授权更新才采用上述新合同。已有模型、项目和历史消息保持原始身份。
- 0.1.26 披露的长对话压缩语义限制尚无本版本全面解除的验收证据，仍保留该边界。二进制终端处理依赖已安装工具，模型生成的编码或命令参数仍可能需要纠正。
- 原生 Rust 依赖 `glib`（中危，GHSA-wrw7-89jp-8q8g）和 `rand`（低危，GHSA-cq8v-f236-94qc）仍有未关闭通告；历史取证锁文件也记录相同依赖。本次未升级这两项，JavaScript 审计通过不表示所有生态告警归零。

### en-US

#### Added

- Generate format-validated DOCX and XLSX work artifacts, with original Office file saving, preview and download. Attachments can be saved into projects, and accepted saves appear in the actual file-change history.
- Download original project files, including ZIP, images, PDF, text, JSON and empty files. Cold projects can download without an available model, preserving exact bytes and Unicode filenames.
- Read excerpts from fetched web sources. Source bodies and attachments share the identity of the actual fetched content for inspection and further reading in Sources.

#### Changed

- Manage continuous goals through the Chat/Work composer plus menu and `/goal`, including existing goals. Budgets remain optional; creation and editing retain drafts, conversation ownership and focus. Settled execution refreshes actual usage and status.
- Update predecessor inputs and final delivery contracts for Data Analysis, Viral Content, Commercial Legal, HR Operations, Tax Compliance, Sales Strategy, Omnichannel Distribution, Marketing Growth and SEO/GEO. Data Analysis, HR Operations and Sales Strategy use `2026.10.24.3`; Marketing Growth and SEO/GEO use `2026.10.24.2`; the other four use `2026.10.24.1`. Publishers use `predecessor_artifact_locators` and exact Engine Artifact predecessors while retaining original-file evidence and the user's canonical delivery path.
- Evolution Lab `2026.10.24.7` declares inputs per artifact branch and shares complete reads and identity checks across publishing, measurement and resource restoration. Opportunity, attribution, candidate, review and scoring evidence enters the source graph with additional semantic sources and original producers across Tasks. Growth publishers verify complete bytes, version, domain content and producer.
- Review Debug `2026.10.23.1` and Evolution causal investigators use the general delegation template. Squad SDK `2026.10.23.2` specifies required outputs; portable template `2026.10.24.1` uses the current Host publication interface with native execution and type validation. Revision generation shares the runtime's monotonic version rule when the UTC date trails an existing revision.
- File conflicts show a readable reason before full paths and diagnostics. Terminal results expose the actual exit code in expanded output, collapsed summaries and model-visible results. Read/Bash instructions clarify binary format coverage and UTF-8 output.

#### Fixed

- Explain recovery for unavailable original files, save failures and revision conflicts while retaining drafts and complete diagnostics. Feedback and confirmation dialogs follow the current interface language after a language change.
- Share one temporary APT configuration and official HTTPS archives between direct Ubuntu package installation and descendant APT processes in third-party installers, retaining machine directories, suites, components and signing keys. Linux Playwright system dependencies enter that context through the original installer while browser downloads retain the runner user cache. This repairs regional-mirror preparation stalls without changing platform coverage or release deadlines.
- Save, create, upload, copy, move and delete files independently of execution-model admission, sharing plugin initialization while retaining revision conflicts, formatting and project boundaries. Cold projects can perform these operations when their model is unavailable.
- Preserve original user Shell commands, live and recorded Unicode output, actual exit codes and canonical cancellation results. Direct execution, stopping and recovery publish real lifecycle facts, and completed records can be reopened.
- Give Explorer one name across menus, tabs and environment entries, distinct from File readers. File-close actions identify their file, search closing has visible keyboard focus, and completed goals use compact summaries while retaining details.
- Determine newly published Git commits against the actual target remote while checking complete release tips, staged data and intermediate new versions. Previously published placeholder text no longer incorrectly blocks new tags.
- Keep Stop, continued cleanup of accepted cancellations and cold recovery available independently of execution-model admission. Actual execution still validates its model; cleanup retains request identities, physical settlement and domain terminal facts through the same control driver.
- Align Task orchestrator replies with valid completion receipts, repairing repeated replies and semantic-budget exhaustion in the verified real case. Already visible original messages remain intact.
- Correct machine-version preflight and resolve disk-image icons from the Tauri configuration directory, with the production path qualified on both Mac architectures.
- Archive and restore Chat, Work, Task and Mission when their configured model is unavailable. Archiving retains cancellation and physical settlement; restore preserves stopped occurrences, paused goals and original history.
- Produce macOS disk images with create-dmg 1.3.0 and its bounded upstream retries for system-busy failures. Tauri still produces and signs the app and updater archive. Packaging verifies the image, mounts it read-only to check the app signature and version, and detaches its mount while retaining the installer layout.
- Run website archive qualification through the existing isolated backend runner, preparing the Windows process supervisor before functional tests start. Retry the complete failed-job set in the same release run to restart deadline observation and reuse successful assets without resetting the original 40-minute clock.
- Retain continuous-goal budgets and completion evidence across guide navigation. Goals remain editable, pausable and completable when the model is unavailable; actual execution admission settles the affected goal as explicitly blocked. Resume retains goal identity and accumulated usage while preserving newer user pauses and domain closure decisions.
- Fix package-tool RPC (Remote Procedure Call) timeouts and results returned before Host effects settled. Results wait for physical exit, output closure, request cleanup and Host work. The shared process supervisor uses the existing complete five-second disposal deadline instead of incorrectly failing valid exits against a separate one-second clock.
- Fix lock-order deadlocks between configuration synchronization and MCP initialization, duplicate cross-project events, and credential loss on a subsequent configure after failed recovery. Independent background reconciliation obtains its own mutation authority, settles credentials against canonical configuration and preserves ordered events and retry contracts.
- Preserve custom configuration source precedence, project worktree identity and candidate plugin/Skill validation. Committed configuration remains saved when runtime reconciliation fails and can recover later. Model catalog projection follows actual ownership; role overrides share one model-reference resolver without the auxiliary-role/Provider dependency cycle.
- Fix text-write comparisons, concurrent writes through directory aliases and save receipts returned before formatting completed. Later edits use the bytes actually observed by tools and report real conflicts after external changes. Formatting, attachment materialization and file copying retain the final saved facts.
- Retain the same active Task activation, messages and tool facts through usage-triggered and predictive compaction. Tail budgets handle a first large execution message; Task, Mission and ordinary Session compaction preserves actual anchors, later input and new tool-result identities. Missing durable Host replies settle through the infrastructure-failure path while the Task can accept further input.
- Fix wakeup distinction while waiting for external compaction leases, delayed increments after message handoff and duplicate-effect risks during recovery. Durable receipts, original messages and actual continuation identities drive recovery. Settled worker occurrences close from real results, and runtime admission precedes exposing executable root input.
- Settle Question and Permission human replies, original terminal states and memory registration through the same actual delivery. Early approvals, late requests and consumed-notification recovery retain source, project and Task ownership. Versioned migrations recover historical permission/effect receipts or retain the database and backup with an explicit error when migration integrity contracts cannot be satisfied.
- Select independent side-chat copy boundaries from settled replies without including maintenance-assistant history. Actual tool-control terminal states are inherited, while ordinary Mission forks retain the existing permission rejection. Task, tool and approval cancellation preserves its real cause and retires pending requests for concluded messages.
- Preserve reading positions, selections and focus across reconnects, recovery, font scaling, panel resizing and source loading in main, member and side conversations. Member history uses canonical Part order. Code copying retains literal entities, expanded tool output scrolls completely, and recovery notices remain distinct from business failures.
- Fix PDF navigation and page-geometry initialization, original PDF/image downloads and artifact download feedback. Downloads and saves preserve project boundaries, actual filenames and original errors.
- Fix physical identities for literal backslash filenames on Linux/macOS, staged Git snapshot reads and aliased-worktree recovery. Offline startup and unavailable launch directories restore workspaces from their saved identities. Registered worktrees reuse actual Git discovery results.
- Release standalone Shell execution ownership after the real process and output settle, allowing consecutive commands, restart replay and clean shutdown. New user input still resumes through the original session loop.
- Update affected network, build and parsing dependencies and repair the actual BiDi/GitLab Zod contracts. Earlier runtime and dependency fixes passed complete three-platform CI (Continuous Integration); the added goal controls passed focused tests, real-page review and actual model execution. The release toolchain uses native build and installer qualification.

#### Upgrade impact and known limitations

- This version includes all product changes from the unpublished 0.1.27 through 0.1.30 candidates and subsequent verified repairs. Disk-image, tool-preflight and direct or third-party Ubuntu dependency-download failures prevented those complete releases; original tags, drafts and failure records remain. Installations upgrade from 0.1.26 to this version.
- Complete physical stopping of projected child work retains an outstanding validation boundary. Chinese Shell output has verified Windows cases, without claiming all hosts and command environments. Successful cold-project file operations do not qualify every scheduling or recovery path.
- macOS packages retain the existing ad hoc code signing and are not Apple-notarized. Updater archives continue to use the project's existing update-signing key.
- Supported baseline databases automatically migrate to the currently declared version 8, preserving user data and producing an independently readable database backup before migration. Failures retain the original database, version and backup path. Nonempty legacy databases without a supported baseline still require explicitly authorized maintenance. Project files, attachments and configuration require their own accompanying backups.
- Bound Tasks retain their frozen Expert Squad revisions. New installations and explicitly authorized updates adopt the new contracts. Existing model, project and historical-message identities remain intact.
- The long-conversation compaction semantics limitation disclosed in 0.1.26 has not received evidence of complete resolution in this version. Binary terminal processing depends on installed tools; model-generated encoding choices or command arguments can still require correction.
- Native Rust dependencies `glib` (medium, GHSA-wrw7-89jp-8q8g) and `rand` (low, GHSA-cq8v-f236-94qc) retain open advisories; historical evidence lockfiles also contain these dependencies. This release does not upgrade them. Passing the JavaScript audit does not mean every ecosystem advisory is cleared.

## 0.1.30 - 2026-10-27

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

- 未公开候选。Linux双架构GUI预检及正式完整安装行通过，但40364673269的Linux x64 CLI第三方APT未继承来源配置，10分钟依赖安装超时；原运行取消，标签、草稿和成功产物保留，由0.1.31继续修复并交付。

#### 新增

- 支持生成经过格式验证的 DOCX、XLSX 工作产物，并保存、预览和下载原始 Office 文件；附件可保存为项目文件，保存结果进入真实文件变更记录。
- 项目文件提供原件下载，包括 ZIP、图片、PDF、文本、JSON 和零字节文件；没有可用模型的冷启动项目也可下载，保留原始字节及中文文件名。
- 网页抓取来源提供可读摘录，正文和附件共用真实内容身份，便于在 Sources 中查看与继续读取原文。

#### 调整

- 持续目标统一从 Chat/Work 输入区加号菜单和 `/goal` 进入；可打开已有目标，预算保持可选，创建与编辑保留草稿、当前会话和焦点。执行结束后及时刷新真实用量与状态。
- 修订 Data Analysis、Viral Content、Commercial Legal、HR Operations、Tax Compliance、Sales Strategy、Omnichannel Distribution、Marketing Growth 和 SEO/GEO 九个专家团的前驱输入与终稿交付合同。Data Analysis、HR Operations、Sales Strategy 为 `2026.10.24.3`，Marketing Growth、SEO/GEO 为 `2026.10.24.2`，其余四包为 `2026.10.24.1`。发布器使用 `predecessor_artifact_locators` 和精确 Engine Artifact 前驱，保留原文件语义证据与用户指定的规范交付路径。
- Evolution Lab `2026.10.24.7` 按产物分支声明输入，统一发布、测量与资源还原时的完整读取和身份验证；机会、归因、候选、审阅与评分的实际证据进入来源图，保留附加语义来源与跨 Task 原生产者。增长类发布器验证完整字节、版本、领域内容及生产者。
- Review Debug `2026.10.23.1` 与 Evolution 因果调查角色采用通用委派模板；Squad SDK `2026.10.23.2` 明确强制输出合同，可移植模板 `2026.10.24.1` 使用当前 Host 发布接口并纳入原生执行和类型检查。包修订与运行时共用版本递增规则，避免 UTC 日期落后时倒退版本。
- 文件冲突先显示可读原因，再提供完整路径和诊断；终端工具明确展示真实退出码，长输出、折叠摘要及交给模型的结果保留同一退出事实。Read/Bash 说明明确二进制格式支持范围与 UTF-8 输出要求。

#### 修复

- Ubuntu 原生构建统一使用 Canonical 官方 HTTPS 归档，保留原发行版、组件与签名声明，解决区域镜像缓慢下载导致的准备超时；平台集合和原40分钟发布期限保持。
- 文件保存、创建、上传、复制、移动和删除独立于执行模型准入，复用同一插件初始化并保留版本冲突、格式化和项目边界；模型不可用的冷项目也能完成这些操作。
- Shell 保留用户原始命令、中文实时及记录输出、实际退出码和规范取消结果；直接执行、停止及恢复发布真实生命周期，完成记录可重新打开。
- 资源管理器的菜单、标签及环境入口统一名称，与文件阅读页明确区分；文件关闭动作准确命名，查找关闭按钮支持可见键盘焦点，已完成目标使用紧凑摘要并保留详情。
- Git 新标签与分支按实际目标远端的已发布边界检查新提交，同时完整检查发布快照、暂存区和新历史中的中间版本，修复已公开历史占位文本误阻断标签推送。
- 停止入口、已接收取消的持续清理和冷恢复不再依赖执行模型可用；正常执行仍验证原模型，清理沿同一控制驱动保留请求、物理结算和领域终态。
- 补齐 Task 主编排答复与合法完成控制回执的关系，修复已验证真实用例的重复答复和语义预算耗尽；保留已经可见的原消息，不以显示去重掩盖实际输出。
- 更正 macOS 打包工具的机器版本预检，并按 Tauri 配置目录读取磁盘映像图标；两种原生 Mac 的完整生产验证覆盖该路径。
- 模型不可用时仍可归档和恢复 Chat、Work、Task 与 Mission；归档保留原取消与物理结算，恢复保留停止轮次、暂停目标及原始历史。
- macOS 磁盘映像改由 create-dmg 1.3.0 生成，采用上游对系统忙状态的有限重试；Tauri 继续生成和签名应用及更新档案。打包后实际验证映像、只读挂载的应用签名和版本，并释放挂载，保留原安装窗口布局。
- 官网跨平台归档验证复用原隔离后端测试 runner，在功能测试开始前准备 Windows 进程监督器。发布重试使用同一运行的完整失败集合，重启截止观察者并复用成功资源，原40分钟时钟保持。
- 持续目标在说明页往返后保留预算与完成依据。模型不可用时仍可保存、暂停和完成目标，真实执行准入失败会将对应目标收敛为明确阻塞；恢复继续使用原目标和累计用量，保留用户较新的暂停及领域关闭决定。
- 修复包工具 RPC（Remote Procedure Call，远程过程调用）等待超时及 Host 效果尚未结算就返回的问题。物理退出、输出关闭、请求清理与 Host 工作共同完成后交付结果；共享进程监督器使用原有完整5秒处置期限，避免并行1秒时钟误报正确退出。
- 修复配置同步与 MCP 初始化之间的锁顺序死锁、跨项目更新的重复事件，以及失败恢复后下一次配置丢失凭据的问题。独立后台协调取得自己的写入权限，按当前规范配置结算凭据，保留有序事件与原重试合同。
- 配置写入保留自定义来源优先级、项目工作树身份和候选插件/Skill 校验；已提交但运行时协调失败的配置仍保留保存事实，并可继续恢复。模型目录按真实归属投影，角色模型覆盖复用统一解析器，解除辅助角色与 Provider 运行时的循环依赖。
- 修复文本写入差异、目录别名并发写入及格式化后过早报告保存完成的问题。后续编辑依据工具实际读到的字节，外部修改会返回真实冲突；格式化、附件物化和文件复制均保留最终保存事实。
- Task 根会话在用量与预测触发的压缩中保留同一活跃激活、消息及工具事实。默认保尾预算正确处理首个大执行消息；Task、Mission 和普通 Session 沿真实锚点压缩并保留后续输入与新增工具结果身份。Host 缺少持久回复的错误按基础故障结算，Task 可继续接收输入。
- 修复外部压缩租约等待中的唤醒区分、消息移交后的延迟增量，以及执行恢复中的重复效果风险。持久回执、原始消息和真实续轮身份共同用于恢复；已完成工作轮次按实际结果收尾，启动时先准备运行时再暴露可执行输入。
- Question 与 Permission 的人类回复、原终态和记忆登记按同一真实投递结算；早到审批、晚到请求和消费后通知恢复保持原来源、项目及 Task 归属。历史权限与效果回执通过版本化迁移恢复，无法满足迁移完整性合同时保留数据库和备份并返回明确错误。
- 独立旁聊按已结算回复选择复制边界，维护助手不再扩大历史范围，真实工具控制终态可继承；Mission 普通 fork 沿原权限合同拒绝。取消任务、工具与审批时保留真实取消原因，已结束消息的待审批请求及时收敛。
- 修复主会话、成员会话及旁聊在重连、恢复、字体缩放、面板调整和来源加载时的读位、选中项与焦点丢失；成员历史使用统一 Part 顺序。代码复制保留字面实体，展开工具结果可完整滚动，恢复提示和实际业务失败分开呈现。
- 修复 PDF 页导航与页面几何初始化、PDF/图片预览原件下载和产物下载反馈；下载与保存保留项目边界、真实文件名及原始错误。
- 修复 Linux/macOS 字面反斜杠文件的物理路径身份、Git 暂存快照读取及别名工作树恢复；离线启动或原启动目录不可用时，工作区按已保存身份恢复。已登记工作树复用真实 Git 发现结果。
- 独立 Shell 在真实子进程和输出完成后释放自己的执行所有权，连续命令、重启重放和服务关闭可正常收尾；有用户输入接续时仍由原会话循环接管。
- 更新受影响的网络、构建和解析依赖，修复实际 BiDi/GitLab 的 Zod 调用契约；此前运行时与依赖修复已通过三平台完整 CI（Continuous Integration，持续集成），新增目标控制修复通过聚焦测试和真实页面及模型执行验证，发布工具链使用原生构建与安装校验。

#### 用户影响与已知限制

- 本版本继承0.1.27、0.1.28和0.1.29未公开候选的全部产品改动，并纳入后续已验证的控制修复。前三次候选分别因磁盘映像、工具版本预检及Ubuntu依赖下载失败未完成发布，原标签、草稿和失败记录保留；可安装版本从0.1.26升级到本版本。
- 投影子任务的完整物理停止仍缺完整验收；中文 Shell 已有指定 Windows 实际用例，不能扩称覆盖所有宿主与命令环境。冷项目文件操作的成功也不代表全部调度与恢复路径已验收。
- macOS 安装包沿用现有临时签名（ad hoc），未包含 Apple 公证；更新档案继续使用项目原有更新密钥签名。
- 受支持基线内的数据库自动升级到当前声明的版本8，保留用户数据并在迁移前生成可独立读取的数据库备份；升级失败保留原库、版本和备份路径。非空且尚无受支持基线的旧库仍需明确授权维护。数据库备份不包含项目文件、附件及配置，这些文件仍需一起备份。
- 已绑定 Task 保持冻结的专家团包修订；新安装与明确授权更新才采用上述新合同。已有模型、项目和历史消息保持原始身份。
- 0.1.26 披露的长对话压缩语义限制尚无本版本全面解除的验收证据，仍保留该边界。二进制终端处理依赖已安装工具，模型生成的编码或命令参数仍可能需要纠正。
- 原生 Rust 依赖 `glib`（中危，GHSA-wrw7-89jp-8q8g）和 `rand`（低危，GHSA-cq8v-f236-94qc）仍有未关闭通告；历史取证锁文件也记录相同依赖。本次未升级这两项，JavaScript 审计通过不表示所有生态告警归零。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

- Unpublished candidate. Both Linux GUI preflights and canonical installer rows passed, but third-party APT in the Linux x64 CLI of run 40364673269 did not inherit the source configuration and exceeded its ten-minute dependency step. The run was cancelled; its tag, draft and successful artifacts remain, with 0.1.31 continuing the repair and delivery.

#### Added

- Generate format-validated DOCX and XLSX work artifacts, with original Office file saving, preview and download. Attachments can be saved into projects, and accepted saves appear in the actual file-change history.
- Download original project files, including ZIP, images, PDF, text, JSON and empty files. Cold projects can download without an available model, preserving exact bytes and Unicode filenames.
- Read excerpts from fetched web sources. Source bodies and attachments share the identity of the actual fetched content for inspection and further reading in Sources.

#### Changed

- Manage continuous goals through the Chat/Work composer plus menu and `/goal`, including existing goals. Budgets remain optional; creation and editing retain drafts, conversation ownership and focus. Settled execution refreshes actual usage and status.
- Update predecessor inputs and final delivery contracts for Data Analysis, Viral Content, Commercial Legal, HR Operations, Tax Compliance, Sales Strategy, Omnichannel Distribution, Marketing Growth and SEO/GEO. Data Analysis, HR Operations and Sales Strategy use `2026.10.24.3`; Marketing Growth and SEO/GEO use `2026.10.24.2`; the other four use `2026.10.24.1`. Publishers use `predecessor_artifact_locators` and exact Engine Artifact predecessors while retaining original-file evidence and the user's canonical delivery path.
- Evolution Lab `2026.10.24.7` declares inputs per artifact branch and shares complete reads and identity checks across publishing, measurement and resource restoration. Opportunity, attribution, candidate, review and scoring evidence enters the source graph with additional semantic sources and original producers across Tasks. Growth publishers verify complete bytes, version, domain content and producer.
- Review Debug `2026.10.23.1` and Evolution causal investigators use the general delegation template. Squad SDK `2026.10.23.2` specifies required outputs; portable template `2026.10.24.1` uses the current Host publication interface with native execution and type validation. Revision generation shares the runtime's monotonic version rule when the UTC date trails an existing revision.
- File conflicts show a readable reason before full paths and diagnostics. Terminal results expose the actual exit code in expanded output, collapsed summaries and model-visible results. Read/Bash instructions clarify binary format coverage and UTF-8 output.

#### Fixed

- Use Canonical official HTTPS archives for Ubuntu native prerequisites while retaining declared suites, components and signing keys. This addresses regional-mirror download stalls without changing platform coverage or the original 40-minute release deadline.
- Save, create, upload, copy, move and delete files independently of execution-model admission, sharing plugin initialization while retaining revision conflicts, formatting and project boundaries. Cold projects can perform these operations when their model is unavailable.
- Preserve original user Shell commands, live and recorded Unicode output, actual exit codes and canonical cancellation results. Direct execution, stopping and recovery publish real lifecycle facts, and completed records can be reopened.
- Give Explorer one name across menus, tabs and environment entries, distinct from File readers. File-close actions identify their file, search closing has visible keyboard focus, and completed goals use compact summaries while retaining details.
- Determine newly published Git commits against the actual target remote while checking complete release tips, staged data and intermediate new versions. Previously published placeholder text no longer incorrectly blocks new tags.
- Keep Stop, continued cleanup of accepted cancellations and cold recovery available independently of execution-model admission. Actual execution still validates its model; cleanup retains request identities, physical settlement and domain terminal facts through the same control driver.
- Align Task orchestrator replies with valid completion receipts, repairing repeated replies and semantic-budget exhaustion in the verified real case. Already visible original messages remain intact.
- Correct machine-version preflight and resolve disk-image icons from the Tauri configuration directory, with the production path qualified on both Mac architectures.
- Archive and restore Chat, Work, Task and Mission when their configured model is unavailable. Archiving retains cancellation and physical settlement; restore preserves stopped occurrences, paused goals and original history.
- Produce macOS disk images with create-dmg 1.3.0 and its bounded upstream retries for system-busy failures. Tauri still produces and signs the app and updater archive. Packaging verifies the image, mounts it read-only to check the app signature and version, and detaches its mount while retaining the installer layout.
- Run website archive qualification through the existing isolated backend runner, preparing the Windows process supervisor before functional tests start. Retry the complete failed-job set in the same release run to restart deadline observation and reuse successful assets without resetting the original 40-minute clock.
- Retain continuous-goal budgets and completion evidence across guide navigation. Goals remain editable, pausable and completable when the model is unavailable; actual execution admission settles the affected goal as explicitly blocked. Resume retains goal identity and accumulated usage while preserving newer user pauses and domain closure decisions.
- Fix package-tool RPC (Remote Procedure Call) timeouts and results returned before Host effects settled. Results wait for physical exit, output closure, request cleanup and Host work. The shared process supervisor uses the existing complete five-second disposal deadline instead of incorrectly failing valid exits against a separate one-second clock.
- Fix lock-order deadlocks between configuration synchronization and MCP initialization, duplicate cross-project events, and credential loss on a subsequent configure after failed recovery. Independent background reconciliation obtains its own mutation authority, settles credentials against canonical configuration and preserves ordered events and retry contracts.
- Preserve custom configuration source precedence, project worktree identity and candidate plugin/Skill validation. Committed configuration remains saved when runtime reconciliation fails and can recover later. Model catalog projection follows actual ownership; role overrides share one model-reference resolver without the auxiliary-role/Provider dependency cycle.
- Fix text-write comparisons, concurrent writes through directory aliases and save receipts returned before formatting completed. Later edits use the bytes actually observed by tools and report real conflicts after external changes. Formatting, attachment materialization and file copying retain the final saved facts.
- Retain the same active Task activation, messages and tool facts through usage-triggered and predictive compaction. Tail budgets handle a first large execution message; Task, Mission and ordinary Session compaction preserves actual anchors, later input and new tool-result identities. Missing durable Host replies settle through the infrastructure-failure path while the Task can accept further input.
- Fix wakeup distinction while waiting for external compaction leases, delayed increments after message handoff and duplicate-effect risks during recovery. Durable receipts, original messages and actual continuation identities drive recovery. Settled worker occurrences close from real results, and runtime admission precedes exposing executable root input.
- Settle Question and Permission human replies, original terminal states and memory registration through the same actual delivery. Early approvals, late requests and consumed-notification recovery retain source, project and Task ownership. Versioned migrations recover historical permission/effect receipts or retain the database and backup with an explicit error when migration integrity contracts cannot be satisfied.
- Select independent side-chat copy boundaries from settled replies without including maintenance-assistant history. Actual tool-control terminal states are inherited, while ordinary Mission forks retain the existing permission rejection. Task, tool and approval cancellation preserves its real cause and retires pending requests for concluded messages.
- Preserve reading positions, selections and focus across reconnects, recovery, font scaling, panel resizing and source loading in main, member and side conversations. Member history uses canonical Part order. Code copying retains literal entities, expanded tool output scrolls completely, and recovery notices remain distinct from business failures.
- Fix PDF navigation and page-geometry initialization, original PDF/image downloads and artifact download feedback. Downloads and saves preserve project boundaries, actual filenames and original errors.
- Fix physical identities for literal backslash filenames on Linux/macOS, staged Git snapshot reads and aliased-worktree recovery. Offline startup and unavailable launch directories restore workspaces from their saved identities. Registered worktrees reuse actual Git discovery results.
- Release standalone Shell execution ownership after the real process and output settle, allowing consecutive commands, restart replay and clean shutdown. New user input still resumes through the original session loop.
- Update affected network, build and parsing dependencies and repair the actual BiDi/GitLab Zod contracts. Earlier runtime and dependency fixes passed complete three-platform CI (Continuous Integration); the added goal controls passed focused tests, real-page review and actual model execution. The release toolchain uses native build and installer qualification.

#### Upgrade impact and known limitations

- This version includes all product changes from the unpublished 0.1.27, 0.1.28 and 0.1.29 candidates, plus the subsequently verified control repairs. Disk-image, tool-preflight and Ubuntu dependency-download failures prevented those complete releases; original tags, drafts and failure records remain. Installations upgrade from 0.1.26 to this version.
- Complete physical stopping of projected child work retains an outstanding validation boundary. Chinese Shell output has verified Windows cases, without claiming all hosts and command environments. Successful cold-project file operations do not qualify every scheduling or recovery path.
- macOS packages retain the existing ad hoc code signing and are not Apple-notarized. Updater archives continue to use the project's existing update-signing key.
- Supported baseline databases automatically migrate to the currently declared version 8, preserving user data and producing an independently readable database backup before migration. Failures retain the original database, version and backup path. Nonempty legacy databases without a supported baseline still require explicitly authorized maintenance. Project files, attachments and configuration require their own accompanying backups.
- Bound Tasks retain their frozen Expert Squad revisions. New installations and explicitly authorized updates adopt the new contracts. Existing model, project and historical-message identities remain intact.
- The long-conversation compaction semantics limitation disclosed in 0.1.26 has not received evidence of complete resolution in this version. Binary terminal processing depends on installed tools; model-generated encoding choices or command arguments can still require correction.
- Native Rust dependencies `glib` (medium, GHSA-wrw7-89jp-8q8g) and `rand` (low, GHSA-cq8v-f236-94qc) retain open advisories; historical evidence lockfiles also contain these dependencies. This release does not upgrade them. Passing the JavaScript audit does not mean every ecosystem advisory is cleared.

## 0.1.29 - 2026-10-26

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

- 未公开候选。两Mac预检通过，但正式运行40324840467的Linux x64依赖下载触发15分钟准备超时；原运行取消，标签、草稿和成功产物保留，后续0.1.30继承以下产品改动。

#### 新增

- 支持生成经过格式验证的 DOCX、XLSX 工作产物，并保存、预览和下载原始 Office 文件；附件可保存为项目文件，保存结果进入真实文件变更记录。
- 项目文件提供原件下载，包括 ZIP、图片、PDF、文本、JSON 和零字节文件；没有可用模型的冷启动项目也可下载，保留原始字节及中文文件名。
- 网页抓取来源提供可读摘录，正文和附件共用真实内容身份，便于在 Sources 中查看与继续读取原文。

#### 调整

- 持续目标统一从 Chat/Work 输入区加号菜单和 `/goal` 进入；可打开已有目标，预算保持可选，创建与编辑保留草稿、当前会话和焦点。执行结束后及时刷新真实用量与状态。
- 修订 Data Analysis、Viral Content、Commercial Legal、HR Operations、Tax Compliance、Sales Strategy、Omnichannel Distribution、Marketing Growth 和 SEO/GEO 九个专家团的前驱输入与终稿交付合同。Data Analysis、HR Operations、Sales Strategy 为 `2026.10.24.3`，Marketing Growth、SEO/GEO 为 `2026.10.24.2`，其余四包为 `2026.10.24.1`。发布器使用 `predecessor_artifact_locators` 和精确 Engine Artifact 前驱，保留原文件语义证据与用户指定的规范交付路径。
- Evolution Lab `2026.10.24.7` 按产物分支声明输入，统一发布、测量与资源还原时的完整读取和身份验证；机会、归因、候选、审阅与评分的实际证据进入来源图，保留附加语义来源与跨 Task 原生产者。增长类发布器验证完整字节、版本、领域内容及生产者。
- Review Debug `2026.10.23.1` 与 Evolution 因果调查角色采用通用委派模板；Squad SDK `2026.10.23.2` 明确强制输出合同，可移植模板 `2026.10.24.1` 使用当前 Host 发布接口并纳入原生执行和类型检查。包修订与运行时共用版本递增规则，避免 UTC 日期落后时倒退版本。
- 文件冲突先显示可读原因，再提供完整路径和诊断；终端工具明确展示真实退出码，长输出、折叠摘要及交给模型的结果保留同一退出事实。Read/Bash 说明明确二进制格式支持范围与 UTF-8 输出要求。

#### 修复

- 更正 macOS 打包工具的机器版本预检，并按 Tauri 配置目录读取磁盘映像图标；正式候选前通过两种原生 Mac 的完整生产验证。
- 模型不可用时仍可归档和恢复 Chat、Work、Task 与 Mission；归档保留原取消与物理结算，恢复保留停止轮次、暂停目标及原始历史。
- macOS 磁盘映像改由 create-dmg 1.3.0 生成，采用上游对系统忙状态的有限重试；Tauri 继续生成和签名应用及更新档案。打包后实际验证映像、只读挂载的应用签名和版本，并释放挂载，保留原安装窗口布局。
- 官网跨平台归档验证复用原隔离后端测试 runner，在功能测试开始前准备 Windows 进程监督器。发布重试使用同一运行的完整失败集合，重启截止观察者并复用成功资源，原40分钟时钟保持。
- 持续目标在说明页往返后保留预算与完成依据。模型不可用时仍可保存、暂停和完成目标，真实执行准入失败会将对应目标收敛为明确阻塞；恢复继续使用原目标和累计用量，保留用户较新的暂停及领域关闭决定。
- 修复包工具 RPC（Remote Procedure Call，远程过程调用）等待超时及 Host 效果尚未结算就返回的问题。物理退出、输出关闭、请求清理与 Host 工作共同完成后交付结果；共享进程监督器使用原有完整5秒处置期限，避免并行1秒时钟误报正确退出。
- 修复配置同步与 MCP 初始化之间的锁顺序死锁、跨项目更新的重复事件，以及失败恢复后下一次配置丢失凭据的问题。独立后台协调取得自己的写入权限，按当前规范配置结算凭据，保留有序事件与原重试合同。
- 配置写入保留自定义来源优先级、项目工作树身份和候选插件/Skill 校验；已提交但运行时协调失败的配置仍保留保存事实，并可继续恢复。模型目录按真实归属投影，角色模型覆盖复用统一解析器，解除辅助角色与 Provider 运行时的循环依赖。
- 修复文本写入差异、目录别名并发写入及格式化后过早报告保存完成的问题。后续编辑依据工具实际读到的字节，外部修改会返回真实冲突；格式化、附件物化和文件复制均保留最终保存事实。
- Task 根会话在用量与预测触发的压缩中保留同一活跃激活、消息及工具事实。默认保尾预算正确处理首个大执行消息；Task、Mission 和普通 Session 沿真实锚点压缩并保留后续输入与新增工具结果身份。Host 缺少持久回复的错误按基础故障结算，Task 可继续接收输入。
- 修复外部压缩租约等待中的唤醒区分、消息移交后的延迟增量，以及执行恢复中的重复效果风险。持久回执、原始消息和真实续轮身份共同用于恢复；已完成工作轮次按实际结果收尾，启动时先准备运行时再暴露可执行输入。
- Question 与 Permission 的人类回复、原终态和记忆登记按同一真实投递结算；早到审批、晚到请求和消费后通知恢复保持原来源、项目及 Task 归属。历史权限与效果回执通过版本化迁移恢复，无法满足迁移完整性合同时保留数据库和备份并返回明确错误。
- 独立旁聊按已结算回复选择复制边界，维护助手不再扩大历史范围，真实工具控制终态可继承；Mission 普通 fork 沿原权限合同拒绝。取消任务、工具与审批时保留真实取消原因，已结束消息的待审批请求及时收敛。
- 修复主会话、成员会话及旁聊在重连、恢复、字体缩放、面板调整和来源加载时的读位、选中项与焦点丢失；成员历史使用统一 Part 顺序。代码复制保留字面实体，展开工具结果可完整滚动，恢复提示和实际业务失败分开呈现。
- 修复 PDF 页导航与页面几何初始化、PDF/图片预览原件下载和产物下载反馈；下载与保存保留项目边界、真实文件名及原始错误。
- 修复 Linux/macOS 字面反斜杠文件的物理路径身份、Git 暂存快照读取及别名工作树恢复；离线启动或原启动目录不可用时，工作区按已保存身份恢复。已登记工作树复用真实 Git 发现结果。
- 独立 Shell 在真实子进程和输出完成后释放自己的执行所有权，连续命令、重启重放和服务关闭可正常收尾；有用户输入接续时仍由原会话循环接管。
- 更新受影响的网络、构建和解析依赖，修复实际 BiDi/GitLab 的 Zod 调用契约；此前运行时与依赖修复已通过三平台完整 CI（Continuous Integration，持续集成），新增目标控制修复通过聚焦测试和真实页面及模型执行验证，发布工具链使用原生构建与安装校验。

#### 用户影响与已知限制

- 本版本包含0.1.27和0.1.28未公开候选的全部产品改动。前两次候选分别因macOS Intel磁盘映像和工具版本预检失败未完成发布，原标签、草稿和失败记录保留；可安装版本从0.1.26升级到本版本。
- macOS 安装包沿用现有临时签名（ad hoc），未包含 Apple 公证；更新档案继续使用项目原有更新密钥签名。
- 受支持基线内的数据库自动升级到当前声明的版本8，保留用户数据并在迁移前生成可独立读取的数据库备份；升级失败保留原库、版本和备份路径。非空且尚无受支持基线的旧库仍需明确授权维护。数据库备份不包含项目文件、附件及配置，这些文件仍需一起备份。
- 已绑定 Task 保持冻结的专家团包修订；新安装与明确授权更新才采用上述新合同。已有模型、项目和历史消息保持原始身份。
- 0.1.26 披露的长对话压缩语义限制尚无本版本全面解除的验收证据，仍保留该边界。二进制终端处理依赖已安装工具，模型生成的编码或命令参数仍可能需要纠正。
- 原生 Rust 依赖 `glib`（中危，GHSA-wrw7-89jp-8q8g）和 `rand`（低危，GHSA-cq8v-f236-94qc）仍有未关闭通告；历史取证锁文件也记录相同依赖。本次未升级这两项，JavaScript 审计通过不表示所有生态告警归零。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

- Unpublished candidate. Both Mac preflights passed, but Linux x64 prerequisite downloads exceeded the 15-minute preparation limit in canonical run 40324840467. The run was cancelled; its tag, draft and successful artifacts remain. Version 0.1.30 includes these product changes.

#### Added

- Generate format-validated DOCX and XLSX work artifacts, with original Office file saving, preview and download. Attachments can be saved into projects, and accepted saves appear in the actual file-change history.
- Download original project files, including ZIP, images, PDF, text, JSON and empty files. Cold projects can download without an available model, preserving exact bytes and Unicode filenames.
- Read excerpts from fetched web sources. Source bodies and attachments share the identity of the actual fetched content for inspection and further reading in Sources.

#### Changed

- Manage continuous goals through the Chat/Work composer plus menu and `/goal`, including existing goals. Budgets remain optional; creation and editing retain drafts, conversation ownership and focus. Settled execution refreshes actual usage and status.
- Update predecessor inputs and final delivery contracts for Data Analysis, Viral Content, Commercial Legal, HR Operations, Tax Compliance, Sales Strategy, Omnichannel Distribution, Marketing Growth and SEO/GEO. Data Analysis, HR Operations and Sales Strategy use `2026.10.24.3`; Marketing Growth and SEO/GEO use `2026.10.24.2`; the other four use `2026.10.24.1`. Publishers use `predecessor_artifact_locators` and exact Engine Artifact predecessors while retaining original-file evidence and the user's canonical delivery path.
- Evolution Lab `2026.10.24.7` declares inputs per artifact branch and shares complete reads and identity checks across publishing, measurement and resource restoration. Opportunity, attribution, candidate, review and scoring evidence enters the source graph with additional semantic sources and original producers across Tasks. Growth publishers verify complete bytes, version, domain content and producer.
- Review Debug `2026.10.23.1` and Evolution causal investigators use the general delegation template. Squad SDK `2026.10.23.2` specifies required outputs; portable template `2026.10.24.1` uses the current Host publication interface with native execution and type validation. Revision generation shares the runtime's monotonic version rule when the UTC date trails an existing revision.
- File conflicts show a readable reason before full paths and diagnostics. Terminal results expose the actual exit code in expanded output, collapsed summaries and model-visible results. Read/Bash instructions clarify binary format coverage and UTF-8 output.

#### Fixed

- Correct machine-version preflight and resolve disk-image icons from the Tauri configuration directory, with complete native qualification on both Mac architectures before the formal candidate.
- Archive and restore Chat, Work, Task and Mission when their configured model is unavailable. Archiving retains cancellation and physical settlement; restore preserves stopped occurrences, paused goals and original history.
- Produce macOS disk images with create-dmg 1.3.0 and its bounded upstream retries for system-busy failures. Tauri still produces and signs the app and updater archive. Packaging verifies the image, mounts it read-only to check the app signature and version, and detaches its mount while retaining the installer layout.
- Run website archive qualification through the existing isolated backend runner, preparing the Windows process supervisor before functional tests start. Retry the complete failed-job set in the same release run to restart deadline observation and reuse successful assets without resetting the original 40-minute clock.
- Retain continuous-goal budgets and completion evidence across guide navigation. Goals remain editable, pausable and completable when the model is unavailable; actual execution admission settles the affected goal as explicitly blocked. Resume retains goal identity and accumulated usage while preserving newer user pauses and domain closure decisions.
- Fix package-tool RPC (Remote Procedure Call) timeouts and results returned before Host effects settled. Results wait for physical exit, output closure, request cleanup and Host work. The shared process supervisor uses the existing complete five-second disposal deadline instead of incorrectly failing valid exits against a separate one-second clock.
- Fix lock-order deadlocks between configuration synchronization and MCP initialization, duplicate cross-project events, and credential loss on a subsequent configure after failed recovery. Independent background reconciliation obtains its own mutation authority, settles credentials against canonical configuration and preserves ordered events and retry contracts.
- Preserve custom configuration source precedence, project worktree identity and candidate plugin/Skill validation. Committed configuration remains saved when runtime reconciliation fails and can recover later. Model catalog projection follows actual ownership; role overrides share one model-reference resolver without the auxiliary-role/Provider dependency cycle.
- Fix text-write comparisons, concurrent writes through directory aliases and save receipts returned before formatting completed. Later edits use the bytes actually observed by tools and report real conflicts after external changes. Formatting, attachment materialization and file copying retain the final saved facts.
- Retain the same active Task activation, messages and tool facts through usage-triggered and predictive compaction. Tail budgets handle a first large execution message; Task, Mission and ordinary Session compaction preserves actual anchors, later input and new tool-result identities. Missing durable Host replies settle through the infrastructure-failure path while the Task can accept further input.
- Fix wakeup distinction while waiting for external compaction leases, delayed increments after message handoff and duplicate-effect risks during recovery. Durable receipts, original messages and actual continuation identities drive recovery. Settled worker occurrences close from real results, and runtime admission precedes exposing executable root input.
- Settle Question and Permission human replies, original terminal states and memory registration through the same actual delivery. Early approvals, late requests and consumed-notification recovery retain source, project and Task ownership. Versioned migrations recover historical permission/effect receipts or retain the database and backup with an explicit error when migration integrity contracts cannot be satisfied.
- Select independent side-chat copy boundaries from settled replies without including maintenance-assistant history. Actual tool-control terminal states are inherited, while ordinary Mission forks retain the existing permission rejection. Task, tool and approval cancellation preserves its real cause and retires pending requests for concluded messages.
- Preserve reading positions, selections and focus across reconnects, recovery, font scaling, panel resizing and source loading in main, member and side conversations. Member history uses canonical Part order. Code copying retains literal entities, expanded tool output scrolls completely, and recovery notices remain distinct from business failures.
- Fix PDF navigation and page-geometry initialization, original PDF/image downloads and artifact download feedback. Downloads and saves preserve project boundaries, actual filenames and original errors.
- Fix physical identities for literal backslash filenames on Linux/macOS, staged Git snapshot reads and aliased-worktree recovery. Offline startup and unavailable launch directories restore workspaces from their saved identities. Registered worktrees reuse actual Git discovery results.
- Release standalone Shell execution ownership after the real process and output settle, allowing consecutive commands, restart replay and clean shutdown. New user input still resumes through the original session loop.
- Update affected network, build and parsing dependencies and repair the actual BiDi/GitLab Zod contracts. Earlier runtime and dependency fixes passed complete three-platform CI (Continuous Integration); the added goal controls passed focused tests, real-page review and actual model execution. The release toolchain uses native build and installer qualification.

#### Upgrade impact and known limitations

- This version includes all product changes from the unpublished 0.1.27 and 0.1.28 candidates. Their macOS Intel disk-image and tool-version preflight failures prevented complete releases; original tags, drafts and failure records remain. Installations upgrade from 0.1.26 to this version.
- macOS packages retain the existing ad hoc code signing and are not Apple-notarized. Updater archives continue to use the project's existing update-signing key.
- Supported baseline databases automatically migrate to the currently declared version 8, preserving user data and producing an independently readable database backup before migration. Failures retain the original database, version and backup path. Nonempty legacy databases without a supported baseline still require explicitly authorized maintenance. Project files, attachments and configuration require their own accompanying backups.
- Bound Tasks retain their frozen Expert Squad revisions. New installations and explicitly authorized updates adopt the new contracts. Existing model, project and historical-message identities remain intact.
- The long-conversation compaction semantics limitation disclosed in 0.1.26 has not received evidence of complete resolution in this version. Binary terminal processing depends on installed tools; model-generated encoding choices or command arguments can still require correction.
- Native Rust dependencies `glib` (medium, GHSA-wrw7-89jp-8q8g) and `rand` (low, GHSA-cq8v-f236-94qc) retain open advisories; historical evidence lockfiles also contain these dependencies. This release does not upgrade them. Passing the JavaScript audit does not mean every ecosystem advisory is cleared.

## 0.1.28 - 2026-10-26

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

- 未公开候选。原生运行40280133409的工具预检将实际横幅输出误按纯版本解析，macOS ARM64在编译前失败；原标签、草稿和失败记录保留，后续0.1.29修正机器接口并继承以下产品改动。

#### 新增

- 支持生成经过格式验证的 DOCX、XLSX 工作产物，并保存、预览和下载原始 Office 文件；附件可保存为项目文件，保存结果进入真实文件变更记录。
- 项目文件提供原件下载，包括 ZIP、图片、PDF、文本、JSON 和零字节文件；没有可用模型的冷启动项目也可下载，保留原始字节及中文文件名。
- 网页抓取来源提供可读摘录，正文和附件共用真实内容身份，便于在 Sources 中查看与继续读取原文。

#### 调整

- 持续目标统一从 Chat/Work 输入区加号菜单和 `/goal` 进入；可打开已有目标，预算保持可选，创建与编辑保留草稿、当前会话和焦点。执行结束后及时刷新真实用量与状态。
- 修订 Data Analysis、Viral Content、Commercial Legal、HR Operations、Tax Compliance、Sales Strategy、Omnichannel Distribution、Marketing Growth 和 SEO/GEO 九个专家团的前驱输入与终稿交付合同。Data Analysis、HR Operations、Sales Strategy 为 `2026.10.24.3`，Marketing Growth、SEO/GEO 为 `2026.10.24.2`，其余四包为 `2026.10.24.1`。发布器使用 `predecessor_artifact_locators` 和精确 Engine Artifact 前驱，保留原文件语义证据与用户指定的规范交付路径。
- Evolution Lab `2026.10.24.7` 按产物分支声明输入，统一发布、测量与资源还原时的完整读取和身份验证；机会、归因、候选、审阅与评分的实际证据进入来源图，保留附加语义来源与跨 Task 原生产者。增长类发布器验证完整字节、版本、领域内容及生产者。
- Review Debug `2026.10.23.1` 与 Evolution 因果调查角色采用通用委派模板；Squad SDK `2026.10.23.2` 明确强制输出合同，可移植模板 `2026.10.24.1` 使用当前 Host 发布接口并纳入原生执行和类型检查。包修订与运行时共用版本递增规则，避免 UTC 日期落后时倒退版本。
- 文件冲突先显示可读原因，再提供完整路径和诊断；终端工具明确展示真实退出码，长输出、折叠摘要及交给模型的结果保留同一退出事实。Read/Bash 说明明确二进制格式支持范围与 UTF-8 输出要求。

#### 修复

- macOS 磁盘映像改由 create-dmg 1.3.0 生成，采用上游对系统忙状态的有限重试；Tauri 继续生成和签名应用及更新档案。打包后实际验证映像、只读挂载的应用签名和版本，并释放挂载，保留原安装窗口布局。
- 官网跨平台归档验证复用原隔离后端测试 runner，在功能测试开始前准备 Windows 进程监督器。发布重试使用同一运行的完整失败集合，重启截止观察者并复用成功资源，原40分钟时钟保持。
- 持续目标在说明页往返后保留预算与完成依据。模型不可用时仍可保存、暂停和完成目标，真实执行准入失败会将对应目标收敛为明确阻塞；恢复继续使用原目标和累计用量，保留用户较新的暂停及领域关闭决定。
- 修复包工具 RPC（Remote Procedure Call，远程过程调用）等待超时及 Host 效果尚未结算就返回的问题。物理退出、输出关闭、请求清理与 Host 工作共同完成后交付结果；共享进程监督器使用原有完整5秒处置期限，避免并行1秒时钟误报正确退出。
- 修复配置同步与 MCP 初始化之间的锁顺序死锁、跨项目更新的重复事件，以及失败恢复后下一次配置丢失凭据的问题。独立后台协调取得自己的写入权限，按当前规范配置结算凭据，保留有序事件与原重试合同。
- 配置写入保留自定义来源优先级、项目工作树身份和候选插件/Skill 校验；已提交但运行时协调失败的配置仍保留保存事实，并可继续恢复。模型目录按真实归属投影，角色模型覆盖复用统一解析器，解除辅助角色与 Provider 运行时的循环依赖。
- 修复文本写入差异、目录别名并发写入及格式化后过早报告保存完成的问题。后续编辑依据工具实际读到的字节，外部修改会返回真实冲突；格式化、附件物化和文件复制均保留最终保存事实。
- Task 根会话在用量与预测触发的压缩中保留同一活跃激活、消息及工具事实。默认保尾预算正确处理首个大执行消息；Task、Mission 和普通 Session 沿真实锚点压缩并保留后续输入与新增工具结果身份。Host 缺少持久回复的错误按基础故障结算，Task 可继续接收输入。
- 修复外部压缩租约等待中的唤醒区分、消息移交后的延迟增量，以及执行恢复中的重复效果风险。持久回执、原始消息和真实续轮身份共同用于恢复；已完成工作轮次按实际结果收尾，启动时先准备运行时再暴露可执行输入。
- Question 与 Permission 的人类回复、原终态和记忆登记按同一真实投递结算；早到审批、晚到请求和消费后通知恢复保持原来源、项目及 Task 归属。历史权限与效果回执通过版本化迁移恢复，无法满足迁移完整性合同时保留数据库和备份并返回明确错误。
- 独立旁聊按已结算回复选择复制边界，维护助手不再扩大历史范围，真实工具控制终态可继承；Mission 普通 fork 沿原权限合同拒绝。取消任务、工具与审批时保留真实取消原因，已结束消息的待审批请求及时收敛。
- 修复主会话、成员会话及旁聊在重连、恢复、字体缩放、面板调整和来源加载时的读位、选中项与焦点丢失；成员历史使用统一 Part 顺序。代码复制保留字面实体，展开工具结果可完整滚动，恢复提示和实际业务失败分开呈现。
- 修复 PDF 页导航与页面几何初始化、PDF/图片预览原件下载和产物下载反馈；下载与保存保留项目边界、真实文件名及原始错误。
- 修复 Linux/macOS 字面反斜杠文件的物理路径身份、Git 暂存快照读取及别名工作树恢复；离线启动或原启动目录不可用时，工作区按已保存身份恢复。已登记工作树复用真实 Git 发现结果。
- 独立 Shell 在真实子进程和输出完成后释放自己的执行所有权，连续命令、重启重放和服务关闭可正常收尾；有用户输入接续时仍由原会话循环接管。
- 更新受影响的网络、构建和解析依赖，修复实际 BiDi/GitLab 的 Zod 调用契约；此前运行时与依赖修复已通过三平台完整 CI（Continuous Integration，持续集成），新增目标控制修复通过聚焦测试和真实页面及模型执行验证，发布工具链使用原生构建与安装校验。

#### 用户影响与已知限制

- 本版本包含0.1.27未公开候选的全部产品改动。0.1.27因macOS Intel磁盘映像失败未完成发布，原标签、草稿和失败记录保留；可安装版本从0.1.26升级到本版本。
- 受支持基线内的数据库自动升级到当前声明的版本8，保留用户数据并在迁移前生成可独立读取的数据库备份；升级失败保留原库、版本和备份路径。非空且尚无受支持基线的旧库仍需明确授权维护。数据库备份不包含项目文件、附件及配置，这些文件仍需一起备份。
- 已绑定 Task 保持冻结的专家团包修订；新安装与明确授权更新才采用上述新合同。已有模型、项目和历史消息保持原始身份。
- 0.1.26 披露的长对话压缩语义限制尚无本版本全面解除的验收证据，仍保留该边界。二进制终端处理依赖已安装工具，模型生成的编码或命令参数仍可能需要纠正。
- 原生 Rust 依赖 `glib`（中危，GHSA-wrw7-89jp-8q8g）和 `rand`（低危，GHSA-cq8v-f236-94qc）仍有未关闭通告；历史取证锁文件也记录相同依赖。本次未升级这两项，JavaScript 审计通过不表示所有生态告警归零。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

- Unpublished candidate. Native run 40280133409 interpreted the tool banner as a pure version, failing macOS ARM64 before compilation. The original tag, draft and failure records remain; 0.1.29 corrects the machine interface and includes these product changes.

#### Added

- Generate format-validated DOCX and XLSX work artifacts, with original Office file saving, preview and download. Attachments can be saved into projects, and accepted saves appear in the actual file-change history.
- Download original project files, including ZIP, images, PDF, text, JSON and empty files. Cold projects can download without an available model, preserving exact bytes and Unicode filenames.
- Read excerpts from fetched web sources. Source bodies and attachments share the identity of the actual fetched content for inspection and further reading in Sources.

#### Changed

- Manage continuous goals through the Chat/Work composer plus menu and `/goal`, including existing goals. Budgets remain optional; creation and editing retain drafts, conversation ownership and focus. Settled execution refreshes actual usage and status.
- Update predecessor inputs and final delivery contracts for Data Analysis, Viral Content, Commercial Legal, HR Operations, Tax Compliance, Sales Strategy, Omnichannel Distribution, Marketing Growth and SEO/GEO. Data Analysis, HR Operations and Sales Strategy use `2026.10.24.3`; Marketing Growth and SEO/GEO use `2026.10.24.2`; the other four use `2026.10.24.1`. Publishers use `predecessor_artifact_locators` and exact Engine Artifact predecessors while retaining original-file evidence and the user's canonical delivery path.
- Evolution Lab `2026.10.24.7` declares inputs per artifact branch and shares complete reads and identity checks across publishing, measurement and resource restoration. Opportunity, attribution, candidate, review and scoring evidence enters the source graph with additional semantic sources and original producers across Tasks. Growth publishers verify complete bytes, version, domain content and producer.
- Review Debug `2026.10.23.1` and Evolution causal investigators use the general delegation template. Squad SDK `2026.10.23.2` specifies required outputs; portable template `2026.10.24.1` uses the current Host publication interface with native execution and type validation. Revision generation shares the runtime's monotonic version rule when the UTC date trails an existing revision.
- File conflicts show a readable reason before full paths and diagnostics. Terminal results expose the actual exit code in expanded output, collapsed summaries and model-visible results. Read/Bash instructions clarify binary format coverage and UTF-8 output.

#### Fixed

- Produce macOS disk images with create-dmg 1.3.0 and its bounded upstream retries for system-busy failures. Tauri still produces and signs the app and updater archive. Packaging verifies the image, mounts it read-only to check the app signature and version, and detaches its mount while retaining the installer layout.
- Run website archive qualification through the existing isolated backend runner, preparing the Windows process supervisor before functional tests start. Retry the complete failed-job set in the same release run to restart deadline observation and reuse successful assets without resetting the original 40-minute clock.
- Retain continuous-goal budgets and completion evidence across guide navigation. Goals remain editable, pausable and completable when the model is unavailable; actual execution admission settles the affected goal as explicitly blocked. Resume retains goal identity and accumulated usage while preserving newer user pauses and domain closure decisions.
- Fix package-tool RPC (Remote Procedure Call) timeouts and results returned before Host effects settled. Results wait for physical exit, output closure, request cleanup and Host work. The shared process supervisor uses the existing complete five-second disposal deadline instead of incorrectly failing valid exits against a separate one-second clock.
- Fix lock-order deadlocks between configuration synchronization and MCP initialization, duplicate cross-project events, and credential loss on a subsequent configure after failed recovery. Independent background reconciliation obtains its own mutation authority, settles credentials against canonical configuration and preserves ordered events and retry contracts.
- Preserve custom configuration source precedence, project worktree identity and candidate plugin/Skill validation. Committed configuration remains saved when runtime reconciliation fails and can recover later. Model catalog projection follows actual ownership; role overrides share one model-reference resolver without the auxiliary-role/Provider dependency cycle.
- Fix text-write comparisons, concurrent writes through directory aliases and save receipts returned before formatting completed. Later edits use the bytes actually observed by tools and report real conflicts after external changes. Formatting, attachment materialization and file copying retain the final saved facts.
- Retain the same active Task activation, messages and tool facts through usage-triggered and predictive compaction. Tail budgets handle a first large execution message; Task, Mission and ordinary Session compaction preserves actual anchors, later input and new tool-result identities. Missing durable Host replies settle through the infrastructure-failure path while the Task can accept further input.
- Fix wakeup distinction while waiting for external compaction leases, delayed increments after message handoff and duplicate-effect risks during recovery. Durable receipts, original messages and actual continuation identities drive recovery. Settled worker occurrences close from real results, and runtime admission precedes exposing executable root input.
- Settle Question and Permission human replies, original terminal states and memory registration through the same actual delivery. Early approvals, late requests and consumed-notification recovery retain source, project and Task ownership. Versioned migrations recover historical permission/effect receipts or retain the database and backup with an explicit error when migration integrity contracts cannot be satisfied.
- Select independent side-chat copy boundaries from settled replies without including maintenance-assistant history. Actual tool-control terminal states are inherited, while ordinary Mission forks retain the existing permission rejection. Task, tool and approval cancellation preserves its real cause and retires pending requests for concluded messages.
- Preserve reading positions, selections and focus across reconnects, recovery, font scaling, panel resizing and source loading in main, member and side conversations. Member history uses canonical Part order. Code copying retains literal entities, expanded tool output scrolls completely, and recovery notices remain distinct from business failures.
- Fix PDF navigation and page-geometry initialization, original PDF/image downloads and artifact download feedback. Downloads and saves preserve project boundaries, actual filenames and original errors.
- Fix physical identities for literal backslash filenames on Linux/macOS, staged Git snapshot reads and aliased-worktree recovery. Offline startup and unavailable launch directories restore workspaces from their saved identities. Registered worktrees reuse actual Git discovery results.
- Release standalone Shell execution ownership after the real process and output settle, allowing consecutive commands, restart replay and clean shutdown. New user input still resumes through the original session loop.
- Update affected network, build and parsing dependencies and repair the actual BiDi/GitLab Zod contracts. Earlier runtime and dependency fixes passed complete three-platform CI (Continuous Integration); the added goal controls passed focused tests, real-page review and actual model execution. The release toolchain uses native build and installer qualification.

#### Upgrade impact and known limitations

- This version includes all product changes from the unpublished 0.1.27 candidate. Its macOS Intel disk-image failure prevented a complete release; the original tag, draft and failure records remain. Installations upgrade from 0.1.26 to this version.
- Supported baseline databases automatically migrate to the currently declared version 8, preserving user data and producing an independently readable database backup before migration. Failures retain the original database, version and backup path. Nonempty legacy databases without a supported baseline still require explicitly authorized maintenance. Project files, attachments and configuration require their own accompanying backups.
- Bound Tasks retain their frozen Expert Squad revisions. New installations and explicitly authorized updates adopt the new contracts. Existing model, project and historical-message identities remain intact.
- The long-conversation compaction semantics limitation disclosed in 0.1.26 has not received evidence of complete resolution in this version. Binary terminal processing depends on installed tools; model-generated encoding choices or command arguments can still require correction.
- Native Rust dependencies `glib` (medium, GHSA-wrw7-89jp-8q8g) and `rand` (low, GHSA-cq8v-f236-94qc) retain open advisories; historical evidence lockfiles also contain these dependencies. This release does not upgrade them. Passing the JavaScript audit does not mean every ecosystem advisory is cleared.

## 0.1.27 - 2026-10-26

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

- 未公开候选。原生运行40272814683在macOS Intel创建DMG时失败，同运行重试未能在原40分钟截止完成；原标签、草稿和成功资源保留。后续0.1.28继承以下产品变更。

#### 新增

- 支持生成经过格式验证的 DOCX、XLSX 工作产物，并保存、预览和下载原始 Office 文件；附件可保存为项目文件，保存结果进入真实文件变更记录。
- 项目文件提供原件下载，包括 ZIP、图片、PDF、文本、JSON 和零字节文件；没有可用模型的冷启动项目也可下载，保留原始字节及中文文件名。
- 网页抓取来源提供可读摘录，正文和附件共用真实内容身份，便于在 Sources 中查看与继续读取原文。

#### 调整

- 持续目标统一从 Chat/Work 输入区加号菜单和 `/goal` 进入；可打开已有目标，预算保持可选，创建与编辑保留草稿、当前会话和焦点。执行结束后及时刷新真实用量与状态。
- 修订 Data Analysis、Viral Content、Commercial Legal、HR Operations、Tax Compliance、Sales Strategy、Omnichannel Distribution、Marketing Growth 和 SEO/GEO 九个专家团的前驱输入与终稿交付合同。Data Analysis、HR Operations、Sales Strategy 为 `2026.10.24.3`，Marketing Growth、SEO/GEO 为 `2026.10.24.2`，其余四包为 `2026.10.24.1`。发布器使用 `predecessor_artifact_locators` 和精确 Engine Artifact 前驱，保留原文件语义证据与用户指定的规范交付路径。
- Evolution Lab `2026.10.24.7` 按产物分支声明输入，统一发布、测量与资源还原时的完整读取和身份验证；机会、归因、候选、审阅与评分的实际证据进入来源图，保留附加语义来源与跨 Task 原生产者。增长类发布器验证完整字节、版本、领域内容及生产者。
- Review Debug `2026.10.23.1` 与 Evolution 因果调查角色采用通用委派模板；Squad SDK `2026.10.23.2` 明确强制输出合同，可移植模板 `2026.10.24.1` 使用当前 Host 发布接口并纳入原生执行和类型检查。包修订与运行时共用版本递增规则，避免 UTC 日期落后时倒退版本。
- 文件冲突先显示可读原因，再提供完整路径和诊断；终端工具明确展示真实退出码，长输出、折叠摘要及交给模型的结果保留同一退出事实。Read/Bash 说明明确二进制格式支持范围与 UTF-8 输出要求。

#### 修复

- 修复包工具 RPC（Remote Procedure Call，远程过程调用）等待超时及 Host 效果尚未结算就返回的问题。物理退出、输出关闭、请求清理与 Host 工作共同完成后交付结果；共享进程监督器使用原有完整5秒处置期限，避免并行1秒时钟误报正确退出。
- 修复配置同步与 MCP 初始化之间的锁顺序死锁、跨项目更新的重复事件，以及失败恢复后下一次配置丢失凭据的问题。独立后台协调取得自己的写入权限，按当前规范配置结算凭据，保留有序事件与原重试合同。
- 配置写入保留自定义来源优先级、项目工作树身份和候选插件/Skill 校验；已提交但运行时协调失败的配置仍保留保存事实，并可继续恢复。模型目录按真实归属投影，角色模型覆盖复用统一解析器，解除辅助角色与 Provider 运行时的循环依赖。
- 修复文本写入差异、目录别名并发写入及格式化后过早报告保存完成的问题。后续编辑依据工具实际读到的字节，外部修改会返回真实冲突；格式化、附件物化和文件复制均保留最终保存事实。
- Task 根会话在用量与预测触发的压缩中保留同一活跃激活、消息及工具事实。默认保尾预算正确处理首个大执行消息；Task、Mission 和普通 Session 沿真实锚点压缩并保留后续输入与新增工具结果身份。Host 缺少持久回复的错误按基础故障结算，Task 可继续接收输入。
- 修复外部压缩租约等待中的唤醒区分、消息移交后的延迟增量，以及执行恢复中的重复效果风险。持久回执、原始消息和真实续轮身份共同用于恢复；已完成工作轮次按实际结果收尾，启动时先准备运行时再暴露可执行输入。
- Question 与 Permission 的人类回复、原终态和记忆登记按同一真实投递结算；早到审批、晚到请求和消费后通知恢复保持原来源、项目及 Task 归属。历史权限与效果回执通过版本化迁移恢复，无法满足迁移完整性合同时保留数据库和备份并返回明确错误。
- 独立旁聊按已结算回复选择复制边界，维护助手不再扩大历史范围，真实工具控制终态可继承；Mission 普通 fork 沿原权限合同拒绝。取消任务、工具与审批时保留真实取消原因，已结束消息的待审批请求及时收敛。
- 修复主会话、成员会话及旁聊在重连、恢复、字体缩放、面板调整和来源加载时的读位、选中项与焦点丢失；成员历史使用统一 Part 顺序。代码复制保留字面实体，展开工具结果可完整滚动，恢复提示和实际业务失败分开呈现。
- 修复 PDF 页导航与页面几何初始化、PDF/图片预览原件下载和产物下载反馈；下载与保存保留项目边界、真实文件名及原始错误。
- 修复 Linux/macOS 字面反斜杠文件的物理路径身份、Git 暂存快照读取及别名工作树恢复；离线启动或原启动目录不可用时，工作区按已保存身份恢复。已登记工作树复用真实 Git 发现结果。
- 独立 Shell 在真实子进程和输出完成后释放自己的执行所有权，连续命令、重启重放和服务关闭可正常收尾；有用户输入接续时仍由原会话循环接管。
- 更新受影响的网络、构建和解析依赖，修复实际 BiDi/GitLab 的 Zod 调用契约；JavaScript 依赖完整审计及三平台完整 CI（Continuous Integration，持续集成）通过。

#### 用户影响与已知限制

- 受支持基线内的数据库自动升级到当前声明的版本8，保留用户数据并在迁移前生成可独立读取的数据库备份；升级失败保留原库、版本和备份路径。非空且尚无受支持基线的旧库仍需明确授权维护。数据库备份不包含项目文件、附件及配置，这些文件仍需一起备份。
- 已绑定 Task 保持冻结的专家团包修订；新安装与明确授权更新才采用上述新合同。已有模型、项目和历史消息保持原始身份。
- 0.1.26 披露的长对话压缩语义限制尚无本版本全面解除的验收证据，仍保留该边界。二进制终端处理依赖已安装工具，模型生成的编码或命令参数仍可能需要纠正。
- 原生 Rust 依赖 `glib`（中危，GHSA-wrw7-89jp-8q8g）和 `rand`（低危，GHSA-cq8v-f236-94qc）仍有未关闭通告；历史取证锁文件也记录相同依赖。本次未升级这两项，JavaScript 审计通过不表示所有生态告警归零。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

- Unpublished candidate. Native run 40272814683 failed while creating the macOS Intel DMG, and its retry did not complete within the original 40-minute deadline. The tag, draft and successful assets remain. Version 0.1.28 inherits the product changes below.

#### Added

- Generate format-validated DOCX and XLSX work artifacts, with original Office file saving, preview and download. Attachments can be saved into projects, and accepted saves appear in the actual file-change history.
- Download original project files, including ZIP, images, PDF, text, JSON and empty files. Cold projects can download without an available model, preserving exact bytes and Unicode filenames.
- Read excerpts from fetched web sources. Source bodies and attachments share the identity of the actual fetched content for inspection and further reading in Sources.

#### Changed

- Manage continuous goals through the Chat/Work composer plus menu and `/goal`, including existing goals. Budgets remain optional; creation and editing retain drafts, conversation ownership and focus. Settled execution refreshes actual usage and status.
- Update predecessor inputs and final delivery contracts for Data Analysis, Viral Content, Commercial Legal, HR Operations, Tax Compliance, Sales Strategy, Omnichannel Distribution, Marketing Growth and SEO/GEO. Data Analysis, HR Operations and Sales Strategy use `2026.10.24.3`; Marketing Growth and SEO/GEO use `2026.10.24.2`; the other four use `2026.10.24.1`. Publishers use `predecessor_artifact_locators` and exact Engine Artifact predecessors while retaining original-file evidence and the user's canonical delivery path.
- Evolution Lab `2026.10.24.7` declares inputs per artifact branch and shares complete reads and identity checks across publishing, measurement and resource restoration. Opportunity, attribution, candidate, review and scoring evidence enters the source graph with additional semantic sources and original producers across Tasks. Growth publishers verify complete bytes, version, domain content and producer.
- Review Debug `2026.10.23.1` and Evolution causal investigators use the general delegation template. Squad SDK `2026.10.23.2` specifies required outputs; portable template `2026.10.24.1` uses the current Host publication interface with native execution and type validation. Revision generation shares the runtime's monotonic version rule when the UTC date trails an existing revision.
- File conflicts show a readable reason before full paths and diagnostics. Terminal results expose the actual exit code in expanded output, collapsed summaries and model-visible results. Read/Bash instructions clarify binary format coverage and UTF-8 output.

#### Fixed

- Fix package-tool RPC (Remote Procedure Call) timeouts and results returned before Host effects settled. Results wait for physical exit, output closure, request cleanup and Host work. The shared process supervisor uses the existing complete five-second disposal deadline instead of incorrectly failing valid exits against a separate one-second clock.
- Fix lock-order deadlocks between configuration synchronization and MCP initialization, duplicate cross-project events, and credential loss on a subsequent configure after failed recovery. Independent background reconciliation obtains its own mutation authority, settles credentials against canonical configuration and preserves ordered events and retry contracts.
- Preserve custom configuration source precedence, project worktree identity and candidate plugin/Skill validation. Committed configuration remains saved when runtime reconciliation fails and can recover later. Model catalog projection follows actual ownership; role overrides share one model-reference resolver without the auxiliary-role/Provider dependency cycle.
- Fix text-write comparisons, concurrent writes through directory aliases and save receipts returned before formatting completed. Later edits use the bytes actually observed by tools and report real conflicts after external changes. Formatting, attachment materialization and file copying retain the final saved facts.
- Retain the same active Task activation, messages and tool facts through usage-triggered and predictive compaction. Tail budgets handle a first large execution message; Task, Mission and ordinary Session compaction preserves actual anchors, later input and new tool-result identities. Missing durable Host replies settle through the infrastructure-failure path while the Task can accept further input.
- Fix wakeup distinction while waiting for external compaction leases, delayed increments after message handoff and duplicate-effect risks during recovery. Durable receipts, original messages and actual continuation identities drive recovery. Settled worker occurrences close from real results, and runtime admission precedes exposing executable root input.
- Settle Question and Permission human replies, original terminal states and memory registration through the same actual delivery. Early approvals, late requests and consumed-notification recovery retain source, project and Task ownership. Versioned migrations recover historical permission/effect receipts or retain the database and backup with an explicit error when migration integrity contracts cannot be satisfied.
- Select independent side-chat copy boundaries from settled replies without including maintenance-assistant history. Actual tool-control terminal states are inherited, while ordinary Mission forks retain the existing permission rejection. Task, tool and approval cancellation preserves its real cause and retires pending requests for concluded messages.
- Preserve reading positions, selections and focus across reconnects, recovery, font scaling, panel resizing and source loading in main, member and side conversations. Member history uses canonical Part order. Code copying retains literal entities, expanded tool output scrolls completely, and recovery notices remain distinct from business failures.
- Fix PDF navigation and page-geometry initialization, original PDF/image downloads and artifact download feedback. Downloads and saves preserve project boundaries, actual filenames and original errors.
- Fix physical identities for literal backslash filenames on Linux/macOS, staged Git snapshot reads and aliased-worktree recovery. Offline startup and unavailable launch directories restore workspaces from their saved identities. Registered worktrees reuse actual Git discovery results.
- Release standalone Shell execution ownership after the real process and output settle, allowing consecutive commands, restart replay and clean shutdown. New user input still resumes through the original session loop.
- Update affected network, build and parsing dependencies and repair the actual BiDi/GitLab Zod contracts. The complete JavaScript dependency audit and complete three-platform CI (Continuous Integration) pass.

#### Upgrade impact and known limitations

- Supported baseline databases automatically migrate to the currently declared version 8, preserving user data and producing an independently readable database backup before migration. Failures retain the original database, version and backup path. Nonempty legacy databases without a supported baseline still require explicitly authorized maintenance. Project files, attachments and configuration require their own accompanying backups.
- Bound Tasks retain their frozen Expert Squad revisions. New installations and explicitly authorized updates adopt the new contracts. Existing model, project and historical-message identities remain intact.
- The long-conversation compaction semantics limitation disclosed in 0.1.26 has not received evidence of complete resolution in this version. Binary terminal processing depends on installed tools; model-generated encoding choices or command arguments can still require correction.
- Native Rust dependencies `glib` (medium, GHSA-wrw7-89jp-8q8g) and `rand` (low, GHSA-cq8v-f236-94qc) retain open advisories; historical evidence lockfiles also contain these dependencies. This release does not upgrade them. Passing the JavaScript audit does not mean every ecosystem advisory is cleared.

## 0.1.26 - 2026-10-14

### zh-CN

#### 新增

- Chat、Task 与 Mission 支持持续目标模式，保留目标、状态和执行进展；重开与进程恢复沿同一持久化目标继续。

#### 调整

- 原始压缩证据提供可分页的事实目录树；读取完整用户文本、工具输入输出、失败诊断及调用来源时保留原消息身份和可用响应预算。连续压缩继续引用原始持久化事实。
- Git 源条目读取与暂存共用物理条目定义，正确处理链接、文件/目录类型变化和真实索引事务；生成提交信息时缺少模型配置会显示可操作的设置入口。
- 整合十项 Dependabot 依赖升级，并更新工具目录、权限执行结果与进程恢复的后端契约验证。

- 归档页支持搜索全部已归档工作；查询覆盖未加载的分页记录，清除搜索恢复列表，恢复记录后保留当前查询。

- 更新日志按界面语言显示独立的中文或英文正文、摘要、搜索结果、日期和官网链接；历史版本保留原始日期、来源和发布状态。
- 待办状态与优先级、专家团演进统计、提交说明和用量单位使用现有国际化目录，日期与数字格式跟随界面语言。

#### 修复

- 通道页的保存、加载和教程错误使用当前语言摘要，并可展开原始详情；错误持续保留供查阅。公网地址保存失败后保留输入草稿，修正问题后可直接重试。

- 生产专家团与可移植模板的包修订 `2026.10.14.1`（2026-10-14）统一使用集合委派，单成员使用一成员集合；修复 OpenAI 单步工具调用策略下独立成员被逐轮串行安排的问题。平台 `orchestrator-base` 能力集同步改用集合委派，引用它的冻结包使用当前平台定义；已绑定任务保留原包字节、显式能力引用与历史，已安装包通过现有授权更新流程接受新修订。

- 通道目录说明、编辑字段和提示跟随当前界面语言，技术示例保持原值，并分别呈现配置与运行状态。通道 API 使用 labelKey 与 example/hint 占位结构，客户端应使用同步更新的 SDK。

- 清空或删除配置后，界面接收完整服务器快照并同步移除旧字段；修复通道公网地址清空后重新显示旧值的问题，保留原项目和请求归属。

- 通道公共 URL 在保存前执行字段校验，非法输入保留草稿并显示当前语言的行内错误；修正地址及大小写 HTTP(S) 可正常保存。

- 网络设置中的校验、保存与删除反馈跟随当前界面语言；切换语言时保留原草稿和错误，原始失败详情可展开查看。

- 代理测试期间编辑连接草稿后，迟到的结果按原草稿退休；测试按钮仍等待真实请求结束再恢复，可继续测试当前输入。

- 命令面板使用 Chat/Work 的统一体验图标，并在工作项提示中显示类型与项目；同项目同名记录可清楚区分，原始标题和选择目标保持。

- 正常助手消息完成时同步关闭已成功工具的权限续行；静默写入、导入与相同完成重放共用原事务。退休写入失败保留真实错误并回滚本次消息发布，已提交的工具结果继续可恢复。

- 工作记录和归档搜索支持真实的 Work 会话类型，改名后的会话仍可按类型查找；命令面板使用服务器接受的工作项，保留 Mission 子项和本地命令的原筛选规则。

- 权限执行开始与原进程租约同时提交；另一个后端恢复时确认原执行者确已退出，避免活跃工具的真实结果被抢写为未知。恢复按原项目、尝试和租约收敛，租约自然到期不被当作进程死亡。

- 问题选项的短标题与说明分行显示，并为实际选择控件提供独立名称和描述；说明可原生点击选择。键盘选择保留侧聊标题、目标和输入区的位置，现有技能与连接复选框使用当前语言名称。

- 定时任务的日期、基础重复频率和星期跟随当前界面语言；列表、详情与搜索共用摘要，高级日历规则保留完整原表达式。

- IPv6 模型服务商的自动标识保留压缩零段的位置，两个非零段相同但零段位置不同的地址可分别保存。已保存的服务商标识保持不变。

- 新增本地模型服务商时，自动标识保留完整 IP、localhost 或 IPv6 地址及非默认端口，同一地址的不同端口可分别保存；编辑已有服务商时保持原标识。

- 侧聊自动重连时使用当前连接状态显示提示，原断流诊断保留在日志；真正的会话与操作失败继续显示。重连后的同一问题保留可编辑草稿和原回答归属。

- 问题历史按当前语言显示空标题和真实终态，区分到期与基础设施关闭；原问题正文、答案和时间保持，切换语言后历史提示同步更新。

- Skill 安装与 MCP 新增失败时，提示和原诊断显示在当前表单的提交区域，保留输入与原提交焦点；收起表单后仍可查看诊断，迟到响应遵循原项目归属。

- 本地 Skill 来源的目录缺失、路径为文件或目录为空时返回明确的 400 错误，包含路径与原因；有效目录及目录链接继续按原配置与目录发现流程安装。

- Skill 与 MCP 资源操作使用当前语言的简短摘要，原始诊断和可用的真实请求 ID 可展开查看；关闭反馈保留表单输入，目录警告沿同一反馈状态呈现。

- 服务商行的模型数量、摘要和搜索使用同一公开目录，正确显示空声明或部分覆盖继承的模型；编辑继续保留原配置覆盖。目录读取失败时显示本地化未知状态，成功重读后恢复。

- 服务商全局凭据保存跨项目完成后，当前面板按实际服务商清除过期连接测试；项目配置保持目录范围，并行服务商测试独立收敛。此项覆盖当前前端实际收到的接受回执。

- 服务商连接测试从有效目录选择默认模型，空模型声明继续可测试；零有效模型与配置不可用保持明确原因。结果使用当前语言摘要、实际模型身份和可展开的原始模型回复或完整诊断；保存配置、Key、删除及目录刷新后退休对应旧结果和在途回写。

- 同页重连保留待答问题的自定义草稿，主会话与侧聊使用完整待答快照和同一请求身份。回答、拒绝、超时及基础设施结束按原始事实收敛；延迟问题事件和 Task 恢复不会重新打开已结束请求。

- Git 检查点保持原工作目录和冻结仓库身份，修复 Windows 长目录显式 Git 参数导致的基线失败；操作系统原生进程目录限制仍需单独处理。

- 独立 Chat 与侧聊显示真实待批准权限，冷加载和重连恢复同一请求；实时事件保留原请求说明和时间，取消或失效按真实账本清理卡片。回复后仅刷新仍被选中的原 Task。

- 拒绝工具操作后，将真实工具错误交给下一次流式模型请求形成正常回复，修复会话停止在 tool-calls 并报缺持久回复的问题；删除旧 continue_loop_on_deny 停止选项，现有权限和取消契约保持。

- Task 看板的 HTTP 条件校验使用完整响应投影，修复状态、身份、项目名称或任务标题变化仍返回旧 304 的问题；响应正文与 ETag 使用同一份快照。

- 服务商保存配置后立即重读当前目录，即使没有填写密钥；已提交但协调失败的配置保留保存事实，密钥、清理和目录问题分阶段显示。原操作完成不会覆盖取消重开或跨作用域后的新表单。已提交配置回执的完整快照不再进入错误详情或持久诊断，业务读取仍保留原配置。

- 服务商允许保存空模型声明，并可稍后添加或发现模型；名称、地址和环境变量编辑保留当前声明及并行新增模型。项目覆盖删除可恢复全局模型，仍被引用的自定义模型保持明确错误。配置合并正确持久化空对象并归一化嵌套删除标记。

- 配置语法错误仅显示错误码与行列位置，避免将配置全文及展开的环境变量或文件内容带入诊断；保留配置路径、原解析顺序和读写语义。服务商操作使用简短的当前语言摘要与可展开详情，准确保留已保存及后续失败的事实，两个刷新入口各自恢复。

- 零模型服务商正确显示已保存或已配置的 API Key；凭据、配置或目录读取失败时显示状态暂不可用，恢复后重新确认。行内与编辑输入使用同一事实，OAuth 登录不会被误当作 API Key，模型选择继续只显示真实可用模型。

- 已保存密钥的服务商可在尚未配置模型时发现模型；OpenCorvus 实时目录刷新可恢复空模型目录或已被模型筛选清空的目录。全局与项目地址按各自配置解析，模型选择仍只显示真实可用模型。

- 表格的工作表标签、侧栏和通知名称随界面语言切换；已打开的保护范围列表同步更新标题与正文，并保留工作表编辑、侧栏选项和宽度。

- 鼠标点击表格侧栏按钮并交回编辑焦点时保留聊天读位，修复普通视图跳回上方导致点击未完成的问题；现有内部导航、编辑和当前视图 CSV 导出继续可用。

- 表格原生按钮保留激活前的键盘焦点，可通过Tab、Enter和Space操作权限详情、范围弹窗、缩放与工作表菜单；原有菜单执行后的编辑回焦继续有效。

- 修复深色主题下保护范围卡片悬停时浅底白字难以阅读的问题；编辑、删除悬停区和规则说明使用既有主题配色，普通与全屏视图保留当前规则及界面语言。

- 表格范围选择与删除确认框的关闭名称跟随当前界面语言；已打开的范围框切换中英文时保留草稿、布局及原有鼠标和键盘关闭行为。

- 稀疏项目配置继续继承未声明的全局设置，修复保存无关字段会覆盖提示配置、授权模式和嵌套默认值的问题；明确项目覆盖保持有效，读取、保存候选与可写源使用同一配置契约，已保存的任务与权限策略保持其原事实。

- 表格权限面板的新增详情和确认返回列表保留当前语言标题；范围校验信息随语言切换更新，原范围、说明和权限选项继续保留。

- 可编辑表格明确提示编辑仅保留在当前视图，离开或折叠前可下载修改后的工作表；说明 CSV 仅保留单元格值。提示随语言切换，全屏仍保留完整工作表操作区域。

- 服务商搜索的显示数量与实际行集合一致，修复已配置项被目录重复计入总数的问题；服务商、发现模型、模型选择与用量统计共用模型数量翻译，英文单模型使用正确单数，发现成功提示跟随当前界面语言。

- 修复电子表格全屏时工作表菜单、颜色对话框、缩放菜单和提示不可见的问题；子菜单重复打开保持可用，关闭父菜单后同步收起。全屏与语言切换保留当前工作簿及编辑导出。

- 修复 MCP 合法空文件、音频内容和资源链接导致整个工具结果失败的问题。音频保存为附件并保留当前模型传输限制；资源链接保留原始引用信息。

- Venice 流式请求使用正确的用量参数，并保留每次调用的显式选择；修复 Token 总量重复计入输出、缓存输入重复计费和推理分量丢失的问题。历史账本保留原记录，不重算。
- 关闭或重启服务时先取消所有项目的后台工作，再等待其物理清理完成，修复 Memory 整理等后台任务反向等待停机取消而卡住的问题。

- 修复原生服务在工具等待批准时关闭超时的问题；关闭与重启共用真实取消和监听器排空流程，失败回滚保留原归属，并维持5秒超时失败退出的边界。

- 通用 MCP 工具保留结构化结果正文，超限时可保存完整文件并继续读取；合法空文本资源不会再使整个结果失败。

- 用户附加的 MCP 资源保留合法空文本和零字节文件，混合内容按原顺序呈现；普通 Chat 续聊正确绑定所属项目的附件，保留原始引用、文件名与严格字节校验。

- 电子表格产物的类型名称与工作表菜单跟随界面语言；切换语言保留当前编辑值、公式结果和选区，导出继续使用当前工作簿。

- Provider 表单的地址错误、保存和发现入口使用同一校验，修复已标为无效的地址仍可添加的问题；仅编辑其他字段时保留当前声明的地址与模型配置。

- 修复全屏产物中按 Enter、空格或向下键打开下载菜单时页面卡死的问题；关闭菜单后可继续键盘操作，保留文件阅读位置。

- 用量热力图可用键盘逐桶查看完整时间区间、时区偏移和 Token 数值；加载时保留检查入口，修复快速刷新后按 Tab 丢失焦点的问题。
- 能力搜索完成事务保留模型工具请求的原始元数据，修复 OpenAI 等带注释请求在成功搜索后被误判为不可变事实冲突的问题。
- 投影包工具和 MCP 工具保留已验证的执行授权，超限结果可按原有合同保存到所属 Task/Session 的完整输出文件。
- 产物复制与下载的忙碌状态保留键盘焦点，完成后可继续操作；类型徽标跟随界面语言，原始标题、文件名和内容保持不变。
- 网页读取保留 Markdown 硬换行、代码缩进、空行和原生文本的换行符，避免通用空白清理改变正文含义；输出预算按实际保留内容计量。
- PDF 阅读器支持网页引用与文档内部链接，键盘可聚焦和打开；跳转遵循文档目的地并显示本地化失败提示，缩放、旋转和文字选择共用原页面几何。
- 用量统计正确覆盖半小时夏令时和午夜切换的自然周期，修复部分调用漏入时间桶、错分到上一周期或周期终点越界的问题。
- 用量周期选择和刷新保留键盘焦点，可连续切换周期并继续操作；加载时显示当前请求状态。
- 网络代理设置保留用户名和密码的首尾空格及字面百分号，修复保存或发起请求时认证信息被改写的问题。此前已被裁剪并保存的内容需要重新输入。
- 清空代理认证字段后保存会移除当前配置中的旧值，修复清空密码后又被回填的问题。
- 搜索框清除后可直接继续键盘输入；清除操作遵守输入框的禁用状态，并保留页面原有的搜索行为。
- 文件读取和技能附属文件的长行截断保留完整 Unicode 字符，修复边界处的 emoji 或补充平面汉字变成乱码的问题。
- 修复英文版本搜索结果的单复数，以及更新日志固定使用中文语言属性和官网入口的问题。
- 修复官网文档切换语言后返回首页又恢复旧语言偏好的问题；文档与其他官网页面共用同一语言偏好。
- 补齐中文文档代码框的终端标题、复制提示和反馈；源文件 URL 使用对应文档集合的语言。
- 模型服务商的地址校验说明改为页面可见的本地化提示。

#### 用户影响与已知限制

- 已建立受支持数据库基线的数据使用版本化自动迁移，升级前创建备份并保留历史、原批准和结果。尚未版本化的旧库返回 `SCHEMA_BASELINE_REQUIRED` 并保留数据，需要独立且明确授权的维护；程序不会自动删除旧库。
- 压缩的原始证据保留和预算处理已有改进，但长用户文本、多次授权修订与连续压缩的真实模型测试仍有失败，不保证模型准确沿用最新指令，也不宣称已达到 Codex 等效或无损语义压缩。
- Linux/macOS 上，Bun 运行时仍可能错误解析包含字面反斜杠的合法文件名，影响路径读取与实体身份校验；[上游问题仍在处理](https://github.com/oven-sh/bun/issues/33403)。保留原测试与诊断，不将 Windows 验收当作跨平台问题已修复。

### en-US

#### Added

- Continuous goals are available in Chat, Task and Mission, retaining the goal, status and execution progress. Reopening and process recovery continue from the same persisted goal.

#### Changed

- Original compaction evidence has a paged factual directory tree. Reading complete user text, tool inputs and outputs, failure diagnostics and call provenance preserves source-message identities and the available response budget. Repeated compaction continues to refer to the original persisted facts.
- Git source reading and staging share physical entry identities, including links, file/directory type changes and actual index transactions. Commit-message generation shows an actionable settings entry when model configuration is missing.
- Integrated ten Dependabot dependency upgrades and aligned backend checks for tool catalogs, permission execution results and process recovery.

- Search all archived work from Settings, including records beyond the loaded page. Clearing search restores the list, and restoring a record keeps the current query.

- Release notes use independently authored English or Chinese bodies, summaries, search results, dates and website links according to the interface language. Historical dates, sources and release status are retained.
- Todo statuses and priorities, squad-evolution statistics, commit labels and usage units use the existing translation catalogs. Dates and numbers follow the interface language.

#### Fixed

- Channel save, load and tutorial errors use the current interface language with expandable original details that remain available for review. A failed public base URL save preserves the authored draft for correction and retry.

- Production Expert Squads and the portable template use collection dispatch in package revision `2026.10.14.1` (2026-10-14), including one-member collections. This fixes independent workers being scheduled serially under OpenAI's per-step tool-call policy. The platform `orchestrator-base` capability set also grants collection dispatch, and frozen packages referencing it resolve the current platform definition. Bound Tasks retain their original package bytes, explicit capability references and history; installed packages receive the revision through the existing authorized update flow.

- Channel descriptions, editor fields and hints follow the current interface language while preserving technical examples and separate configuration/runtime states. The channel API now uses labelKey and example/hint placeholder descriptors; clients should use the updated SDK.

- Complete server configuration snapshots now retire removed fields in the interface, fixing a cleared channel public URL reappearing while preserving project and request ownership.

- Channel public URLs are validated before saving, retaining invalid drafts with a localized inline error. Corrected addresses and case-insensitive HTTP(S) schemes remain supported.

- Network validation, save and delete feedback follows the current interface language. Switching languages preserves the original draft and error, with original failure details available in the existing disclosure.

- Editing a proxy draft retires an in-flight test's result for the previous draft. The test button still recovers after the actual request settles, allowing the current input to be tested again.

- The command palette uses the shared Chat/Work experience icons and shows each work item's type beside its project, making equal titles within one project distinguishable while preserving original titles and selection targets.

- Completed assistant messages now retire successful permission continuations in the same transaction, including silent writes, imports and identical completion replay. Retirement failures propagate and roll back that Message publication while preserving previously committed Tool results for recovery.

- Work Ledger and Archive searches match the canonical Work conversation experience after renaming. The command palette uses accepted server items while retaining its Mission descendant and local action filters.

- Permission execution starts and its original process lease commit together. Recovery verifies that the original executor has exited before settling an unfinished attempt, preserving live tools' real results. Recovery retains the exact project, attempt and lease; natural lease expiry is not treated as process death.

- Question options show separate short labels and descriptions with distinct input names and supplemental descriptions. Descriptions support native click selection. Keyboard selection preserves the Side Chat header, goal and composer positions, and existing skill and connection checkboxes use names in the current language.

- Scheduled task dates, basic recurrence descriptions and weekday names follow the current interface language. Lists, details and search share the same summary, while advanced calendar rules retain their complete original expression.

- IPv6 provider IDs preserve the position of compressed zero segments, so addresses with the same nonzero groups in different positions can be saved separately. Existing provider IDs remain unchanged.

- New local model providers derive their IDs from the complete IP, localhost or IPv6 address and non-default port, allowing services on different ports to be saved separately. Editing retains the existing provider ID.

- Side Chat reconnect feedback follows the current connection while preserving the original interruption diagnostic in logs. Session and action failures remain visible, and the same Question retains its editable draft and answer owner after recovery.

- Question history localizes empty titles and actual terminal outcomes, distinguishing deadlines from infrastructure closure. Original questions, answers and times are preserved, and history labels update with the current language.

- Failed Skill installations and MCP additions show feedback and original diagnostics beside the current form controls, retaining input and submit focus. Closing the form retains its diagnostic, and late responses keep their original project ownership.

- Local Skill sources report a typed 400 error with their path and reason for missing, non-directory or empty directories. Valid directories and directory links retain the existing installation and discovery flow.

- Skill and MCP resource actions show localized summaries and expandable original diagnostics, including the actual request ID when available. Dismissing feedback retains form input, and directory warnings use the same feedback state.

- Provider model counts, summaries and search use the public catalog, including models inherited by empty or partial configuration. Editing retains the original overrides. Catalog read failures show a localized unknown state until a successful reload.

- Accepted global provider credential saves retire the affected connection test across project navigation. Project configuration retains its directory scope, and parallel provider tests settle independently. This covers accepted responses received by the current frontend.

- Provider connection tests select the default model from the effective catalog, including inherited models with an empty declaration, and distinguish unavailable configurations from zero models. Results show localized summaries, actual model identity and expandable original model output or complete diagnostics; accepted configuration, key, deletion and catalog changes retire the corresponding observations and late completions.

- Reconnecting the same page preserves custom drafts for pending questions in the main conversation and Side Chat. Complete pending snapshots retain request identity; original answers, rejection, expiry and infrastructure termination converge without delayed events or Task recovery reopening a resolved request.

- Git checkpoints preserve the original workspace and frozen repository identity while fixing baseline failures from explicit Git directory arguments on Windows long paths. The native operating-system process-directory limit remains a separate limitation.

- Standalone Chat and Side Chat show real pending permissions and restore the same requests after cold loading or reconnection. Live events preserve the original request summary and time; ledger-backed cancellation or staleness retires the card. Replies refresh a Task only while its original selection remains current.

- A denied Tool action passes its real error to the next streamed model request for a normal reply, fixing Sessions that stopped at tool-calls and reported a missing durable reply. The former continue_loop_on_deny stop option is removed; permission and cancellation contracts remain intact.

- Task Board HTTP validators identify the complete response projection, fixing stale 304 responses after state, identity, project-name or Task-title changes. The body and ETag use the same materialized snapshot.

- Provider configuration saves immediately reread the current catalog, including saves without a key. Committed configurations retain their saved outcome when reconciliation fails, with credential, cleanup and read issues reported separately. Older completions preserve reopened forms and returning scopes. Full committed-configuration snapshots stay out of error details and retained diagnostics while business consumers keep the original configuration.

- Providers accept empty model declarations so models can be added or discovered later. Name, endpoint and environment edits preserve current declarations and concurrent additions. Removing a project override can restore global models; referenced custom models retain their explicit error contract. Configuration merges persist empty objects and normalize nested deletion markers.

- Configuration syntax errors report codes and line/column positions without copying the full configuration or expanded environment/file values into diagnostics. Paths, parser order and read/write semantics are retained. Provider operations use short localized summaries with expandable details, preserve saved and follow-up failure facts, and recover each refresh independently.

- Providers with no models correctly show saved or configured API keys. Credential, configuration or catalog read failures show an unavailable status until a successful read. Inline and edit inputs share the same fact; OAuth sign-in is distinct from API-key configuration, and model selection retains usable models only.

- Providers with saved keys can discover models before any model has been configured. OpenCorvus live refresh can restore empty catalogs or catalogs fully filtered by model settings. Global and project discovery use their own configured endpoints, while model selection continues to show runnable models.

- Spreadsheet sheet-tab, Sidebar and notification names follow the interface language. Open protection-range lists refresh their title and content while retaining workbook edits, selected panel options and width.

- Mouse clicks on spreadsheet Sidebar buttons retain the Chat reading position when focus returns to the editor, fixing incomplete clicks caused by the ordinary view scrolling upward. Existing internal navigation, editing and current-view CSV export remain usable.

- Native spreadsheet buttons retain keyboard focus before activation, enabling Tab, Enter and Space for permission details, range dialogs, zoom and sheet menus. Existing editor focus after menu actions remains effective.

- Fixed unreadable white text on light hover backgrounds in dark spreadsheet protection cards. Edit/Delete hover regions and rule descriptions use existing theme colours, retaining current rules and interface language in ordinary and fullscreen views.

- Spreadsheet range and deletion dialogs use the current interface language for their close names. Open range dialogs retain drafts, layout, and existing mouse and keyboard close actions when switching English and Chinese.

- Sparse project configuration inherits undeclared global settings, fixing unrelated saves that overwrote prompt selection, authorization mode and nested defaults. Explicit project overrides remain effective; reads, write candidates and writable sources share one contract, while existing task and permission records retain their original facts.

- Spreadsheet permission details opened from Add and lists returned from Confirm retain current-language titles. Range validation messages update with the language while preserving entered ranges, descriptions and permission choices.

- Editable spreadsheets now explain that edits stay in the current view and that changed sheets should be downloaded before leaving or collapsing it. The localized note clarifies that CSV retains cell values and leaves the workbook usable in fullscreen.

- Provider search counts use the actual row collections, fixing configured entries being counted again in the catalog total. Provider rows, discovery, model selection and usage share model-count translations; a single model uses the correct English singular, and discovery receipts follow the current interface language.

- Fixed spreadsheet sheet menus, color dialogs, zoom menus and tooltips being hidden in fullscreen. Repeated submenu activation stays usable, and closing its parent also closes the submenu. Fullscreen and language changes retain the current workbook and edited exports.

- Fixed valid empty files, audio content and resource links failing whole MCP tool results. Audio is retained as an attachment with the current model transport limits, and resource links preserve their original reference fields.

- Venice streaming requests use the correct usage parameter and preserve explicit per-call choices. Fixed output counted twice in Token totals, cache input charged twice, and missing reasoning components. Historical ledger records are retained without recalculation.
- Service shutdown and restart cancel background work across all Projects before joining its physical cleanup, fixing background work such as Memory organization waiting for cancellation from a later shutdown stage.

- Fixed native server shutdown timing out while tools await approval. Shutdown and restart share actual cancellation and listener drainage, preserve ownership during rollback, and retain the five-second failed-exit boundary.

- Generic MCP tools preserve structured result content, including full-file recovery for oversized output. Valid empty text resources no longer fail the whole result.

- User-attached MCP resources retain valid empty text and zero-byte files, with mixed content in its original order. Chat follow-ups correctly bind attachments to their owning project while preserving references, filenames and strict byte validation.

- Spreadsheet artifact type labels and sheet menus follow the interface language. Language changes retain edited cells, formula results and selection, and exports continue to use the current workbook.

- Provider address feedback, saving and discovery use the same validation, fixing invalid addresses being added despite a visible error. Editing other fields preserves the current endpoint and model definition.

- Fixed page freezes when opening fullscreen artifact download menus with Enter, Space or Arrow Down. Keyboard interaction continues after closing the menu, and file reading position is preserved.

- Usage heatmap intervals are accessible by keyboard with complete event times, time-zone offsets and Token counts. The inspection entry stays available while loading, fixing focus loss when pressing Tab immediately after refresh.
- Capability-search completion preserves the original tool-request metadata, fixing immutable-fact conflicts after successful searches for annotated requests such as OpenAI tool calls.
- Projected package and MCP tools retain their validated execution authority so oversized results can be saved to the owning Task and Session output directory.
- Artifact copy and download controls retain keyboard focus while busy for continued operation. Type badges follow the interface language while original titles, filenames and content retain their identity.
- Web fetching preserves Markdown hard breaks, code indentation, blank lines and native text line endings. Generic whitespace cleanup no longer changes content meaning, and output budgets count the retained content.
- PDF previews support web references and internal document links with keyboard focus and activation. Navigation follows the document destination, reports failures in the interface language, and shares page geometry with zoom, rotation and text selection.
- Usage covers natural periods across half-hour daylight-saving and midnight transitions, fixing calls missing from time buckets, assigned to the previous period, or counted beyond the period end.
- Usage period controls and refresh retain keyboard focus for consecutive actions. Loading shows the current request state.
- Network proxy settings preserve leading and trailing spaces and literal percent signs in usernames and passwords, fixing credentials being changed when saved or used. Values already trimmed and saved must be entered again.
- Saving cleared proxy authentication fields removes the old values from the current configuration instead of restoring them in the form.
- Clearing a search field returns focus for continued typing. Clear actions follow the input's disabled state and retain each page's existing search behavior.
- Long-line truncation in file reads and Skill supporting files preserves complete Unicode characters, fixing corrupted emoji and supplementary-plane characters at the boundary.
- Fixed singular and plural English release-search counts and Chinese-only language attributes and website links in release notes.
- Fixed documentation language changes reverting to an earlier preference on return to the homepage. Documentation and other website pages share one language preference.
- Added Chinese terminal titles, copy hints and feedback for documentation code frames. Source-file URLs use the language of their document collection.
- Provider address validation now shows a visible, localized explanation in the form.

#### User impact and known limitations

- Supported database baselines use automatic versioned migrations with a pre-upgrade backup, retaining history, original approvals and results. An unversioned legacy database returns `SCHEMA_BASELINE_REQUIRED` and keeps the data for separately authorized maintenance; the application does not automatically delete old databases.
- Original evidence retention and compaction budgeting have improved, but real-model tests still fail on long user text, repeated authorization revisions and consecutive compaction. Accurate continuation from the latest instruction is not guaranteed, and Codex parity or lossless semantic compression is not claimed.
- On Linux and macOS, the Bun runtime can still misresolve valid filenames containing literal backslashes, affecting path reads and physical identity checks. [The upstream issue remains open](https://github.com/oven-sh/bun/issues/33403). Original tests and diagnostics are retained; Windows acceptance does not establish a cross-platform fix.

## 0.1.25 - 2026-10-12

### zh-CN

本版汇总自上一个公开正式版 **0.1.23** 以来的产品更新。重点是长会话与子 agent 的阅读体验、来源和文件预览、Mission 与定时任务、编辑数据保护，以及专家团调度和模型配置。0.1.24 是未公开的候选版本；以下完整列出本次正式升级的变化。

#### 新增

- **Mission 草稿编辑**：创建后可以修改待执行请求、取消修改或保存后重新查看。保存会核对当前草稿；另一处已经更新时给出冲突提示，并保留本次输入，避免旧页面覆盖新请求。
- **来源独立复制**：Sources 条目可直接复制完整网页链接，或文件路径与行号；流式回复继续增长时保留已经显示的复制反馈。
- **从来源打开图片和 PDF**：图片来源进入图片预览，PDF 来源进入分页阅读界面；PDF 支持选择和复制文字，并在返回时保留阅读位置。解码失败会展示明确提示和恢复入口。
- **本地搜索结果定位**：代码搜索命中可作为文件来源打开到实际文件与行号；结果数量、上下文和路径来自真实搜索结果。
- **已加载日志搜索**：日志查看器支持在当前已加载记录中查找文字，过滤后的显示与复制使用同一组结果，保留原始日志及级别。这不是全历史日志检索。
- **可选 Parallel Search 配置指南**：中英文 MCP（Model Context Protocol，模型上下文协议）文档增加匿名搜索与网页抓取示例，包含 `streamable-http`、`oauth: false`、Fast 模式和限流处理。已通过真实无凭据连接验证搜索后抓取结果网页。

#### 调整

##### 专家团与任务执行

- **预置工作流改为可选参考**：专家团保留明确的角色身份和能力范围，调度者根据实际任务与交付证据选择专家、并行拆分、调整顺序、继续调查或安排复核；不再要求机械执行预设图的所有节点。
- **默认选团先查找再生成**：没有手动指定专家团时，原生助手和 Mission 先搜索、查看已有专家团；没有高度匹配候选时，再由内置 Dynamic 按当前任务组织专家。手动选择优先，已创建 Task 保持自己的固定包身份。
- **同一专家可以承担多次独立执行**：按真实任务、会话和派发身份区分工作，支持直接派发和继续已有工作；完成判定围绕实际交付与核查证据。
- **已授权通用 Skill 直接可用**：通用 Skill 加载工具进入常驻工具集合，减少模型知道能力存在却无法直接加载的情况；专业扩展仍通过既有能力目录取得。

##### 会话与工作区

- **统一长文本渲染路径**：Markdown 解析移入独立工作线程，流式增长的段落、列表、表格与代码块使用同一解析路径；实时事件采用支持即时输出的流式压缩。
- **来源信息重新分层**：主对话、侧边对话和子 agent 停靠区统一展示来源标题、网站、章节、文件名及行号；完整摘录进入可阅读的正文区域，减少狭窄提示框和重复位置标签带来的阅读负担。
- **任务活动显示对应真实执行**：区分工具参数准备、执行、停止、失败和完成；同一回复接收的多个输入按实际执行批次呈现，并保留完成耗时。

#### 修复

##### 长会话、侧边对话与子 agent

- 修复已完成的长 Markdown 在切回页面后仍停留于 `Rendering…`、内容高度恢复不正确，以及来源展开时正文或控件反复重建的已验证场景。
- 修复打开来源、向上阅读、切换任务、关闭重开停靠区后被拉回底部或丢失阅读锚点的问题；保留来源展开状态、摘录与工具正文滚动位置及键盘焦点。
- 修复关闭侧边对话再打开时历史内容或引用关系缺失、查找失败后缺少重试入口的问题；提交接受与面板关闭按实际请求结算。
- 修复断线重连、错过增量和回放快照后正文前缀丢失，以及已完成子会话的正文、来源成员或空文本状态恢复错误的问题。
- 修复已结束输入残留为 Pending、停止后活动状态含糊，以及完成时间被后续渲染覆盖的问题。
- 改善键盘阅读：表格、代码来源、只读文件和差异视图可获得焦点；Home/End、列表选择、菜单关闭与工具页签切换保留对应的阅读和焦点位置。

##### 网页来源、文件和预览

- 修复来源使用抓取地址替代真实页面标题、章节片段丢失、国际化网址不可读、长链接遮蔽网站身份及重复标题的问题；展示名称与实际导航地址分别保留。
- 修复 Windows 完整路径、附件原名、精确文件名、混合换行文件的行号定位和整文件引用高亮残留问题；普通代码术语和裸文件名保持字面含义。
- 修复空文本附件加载后仍显示占位、已加载文件重载失败缺少诊断，以及预览继续显示旧内容的问题；只读来源与可编辑文件状态更加明确。
- 修复文件树和差异预览在实时更新时丢失选中项、焦点或预览内容的问题；目录首次读取、失败与恢复具有明确状态。
- 修复已有图表产物进入全屏后仍被原始宽度限制、中文字体与应用不一致的问题；紧凑视图和全屏继续使用同一份真实产物。

##### 编辑、设置与模型配置

- 修复文件和产物的未保存内容在导航、重载、外部更新或晚到响应后被覆盖的问题；文件保存快捷键恢复实际写入行为，版本冲突保留用户输入并提示处理。
- 修复设置搜索临时切换页面时销毁正在编辑的定时任务或网络配置草稿的问题；清空搜索可回到保留的编辑状态。
- 修复只修改 Provider（模型服务提供方）显示名却丢失环境变量、模型能力、限制或其他配置的问题。模型 ID 按完整值保存，例如 `qwen3-next:80b` 不再被截成 `qwen3-next`。
- 修复模型发现请求在表单关闭、重开或切换项目后，把旧结果写入新表单的问题；已保存但暂不在当前目录中的模型和推理选项仍可辨认，并能明确恢复为项目默认。
- 修复模型配置不可用时，历史会话、事件、文件、Git 信息和工作树也无法只读访问的问题；执行所需配置错误与已有工作数据的读取分开处理。
- 修复连接草稿保存、服务地址校验和恢复入口的问题；保留有效的地址路径和空用户名语义，操作结果归属实际连接与工作区。
- 改善窄桌面窗口下输入区和控件的可达性；全局搜索可找到 Mission，从设置跳转到目标会话时正确进入工作界面。界面语言、编辑器文案、侧栏宽度、浏览器标签与外部地址按其实际状态保留。

##### Mission、定时任务与运行恢复

- 修复首次派发消费 Mission 草稿后，同一个请求重试被误判为没有草稿，或影响后来新草稿的问题；请求重放对应原来已经接受的执行。
- 修复定时任务只改名称却改动起始日期、执行星期或下一次时间的问题；开始日期、星期、时间与时区显式保存，UTC 日历在摘要中显示正确时区，复杂规则保持原值。
- 修复任务上下文压缩后原始请求和参与者证据边界丢失、重复纳入来源，以及协调者读取不到早期 worker 正文的问题；继续执行使用真实持久化消息和来源。
- 修复 Windows 独立服务重启时，旧进程退出连带终止已准备好的替代进程的问题；原生前台请求的超时、退出原因和物理进程结算按实际归属处理。
- 修复专家团安装范围、内置身份、固定 Task 选团和不可变包发布中的一致性问题；嵌入专家团进入本地化搜索，已完成的包发布及时收敛。

##### 工具结果、错误与交付

- 修复工具参数被通用转换改变原始类型的问题，按工具声明保留字符串、数字、布尔值等真实输入；文件和 Skill 的分页返回实际读取范围及完整行数。
- 修复 UTF-8 文本按字节截断时切断字符、纯文本网页结构被破坏，以及 HTML/XHTML 内容类型识别错误的问题。
- 修复工具摘要丢失实际读取名称、路径或失败正文的问题；保留搜索服务诊断、完整多行错误和失败历史，错误详情支持鼠标及键盘复制。
- 修复流式服务错误只剩难懂内部信息、Sources 后缺少会话失败原因，以及没有实际内容仍展示空交付卡的问题。
- 修复官网读取 Dynamic 内置专家团时使用错误目录，恢复全部五个内置专家团的归档和 Registry 数据生成；支持合法省略静态工作流的包，完成对应生产构建与数据库生命周期验证。

#### 用户影响与已知限制

- **升级前备份运行数据。** 本版调整了存储结构和专家团调度契约。不兼容旧数据库会以 `SCHEMA_RESET_REQUIRED` 拒绝启动，需要用户显式重建；当前没有自动历史迁移，不要在未保留副本时重建。
- **自定义集成需核对任务创建参数。** 低层 SDK（Software Development Kit，软件开发工具包）、HTTP `task.create` 及 `panel_create_task` 需要明确传入选定专家团的 `promptProfile`；CLI（Command Line Interface，命令行接口）使用 `--expert-squad` 指定专家团。默认助手的自动选团流程不等于低层接口隐式替调用方选团。自定义专家团的预置工作流现在可以省略。
- Sources 和长会话已完成多轮真实流式与页面验收，但复杂长会话的连续渲染和页面切换仍有持续调查，不将所有闪烁、跳动场景视为已经解决。
- Parallel Search 是用户自行启用的第三方服务。匿名模式限流较低，触发限流后应等待再试；额度与认证方式以服务商当前说明为准。
- v0.1.24 因官网构建失败在公开前停止。本版五个平台的原生构建与安装包验收通过，正式产物和更新通道已发布；联合流水线在官网阶段超过 40 分钟上限，官网后来通过独立完整部署补齐。公开交付已核验，原联合流水线仍保留超时取消结果。

#### 版本范围

- 以上按 [v0.1.23 到 v0.1.25 的实际源码变化](https://github.com/yangheng95/opencorvus/compare/v0.1.23...v0.1.25)整理；验收、文档和生成提交没有被计作独立功能。v0.1.25 之后继续开发的改动不属于本版。

### en-US

This release brings together product updates since the previous public stable release, **0.1.23**. It focuses on reading long conversations and agent work, sources and file previews, Missions and scheduled tasks, protection for edits, Expert Squad dispatch, and model configuration. Version 0.1.24 was an unpublished candidate; the complete changes in this stable upgrade are listed below.

#### Added

- **Mission draft editing**: edit a pending request after creation, discard edits, or save and review it. Saving checks the current draft; a concurrent update produces a conflict notice and preserves your input so an older page cannot overwrite a newer request.
- **Copy individual sources**: Sources entries can copy a complete web URL or file path and line range. Copy feedback remains visible as the streamed answer grows.
- **Open source images and PDFs**: image sources open in the image preview and PDF sources open in the paginated reader. PDFs support text selection and copying, and retain the reading position on return. Decoding errors provide a clear explanation and recovery action.
- **Locate local search results**: code-search matches can open their actual file and line. Counts, context and paths come from the real search results.
- **Search loaded logs**: find text in currently loaded log records. The filtered display and copy action use the same results while preserving original records and levels. This does not search the complete log history.
- **Optional Parallel Search setup guide**: English and Chinese Model Context Protocol (MCP) documentation adds anonymous search and page-fetch examples, including `streamable-http`, `oauth: false`, Fast mode and rate-limit handling. Real credential-free connections verified searching and then fetching a result page.

#### Changed

##### Expert Squads and task execution

- **Preset workflows are optional references**: squads retain explicit roles and capability boundaries. The coordinator uses the actual request and delivery evidence to select experts, divide work, change order, continue investigation or request review, without mechanically running every node in a preset graph.
- **Search before generating a default squad**: when no squad is selected manually, the native assistant and Missions search and inspect existing squads first. Built-in Dynamic organizes a squad for the request when no close match exists. Manual selection takes precedence, and existing Tasks retain their fixed package identity.
- **Multiple independent executions by one expert**: work is distinguished by its actual Task, Session and dispatch identity. Direct dispatch and continuing existing work are supported; completion depends on actual delivery and review evidence.
- **Authorized general Skills are directly available**: the general Skill loader is included in the resident tool set, reducing cases where a model knows a capability exists but cannot load it directly. Specialized extensions still use the existing capability catalog.

##### Conversations and workspace

- **One long-text rendering path**: Markdown parsing runs in a worker. Growing paragraphs, lists, tables and code blocks use the same parser; live events use streaming compression that can produce immediate output.
- **Clearer source hierarchy**: main conversations, side conversations and agent docks consistently show source titles, websites, sections, filenames and line ranges. Full excerpts open as readable body content, reducing cramped tooltips and repeated location labels.
- **Activity follows actual execution**: preparation of tool arguments, execution, stopping, failure and completion are distinguished. Multiple inputs received during one reply appear in their actual execution batches and retain completion duration.

#### Fixed

##### Long conversations, side conversations and agents

- Fixed verified cases where completed long Markdown remained at `Rendering…` after returning to a page, content height restored incorrectly, or expanding sources repeatedly rebuilt text and controls.
- Fixed jumps to the bottom or lost reading anchors after opening sources, reading upwards, switching Tasks, or reopening docks. Source expansion, excerpt and tool-body scroll positions, and keyboard focus are retained.
- Fixed missing history or reference relationships after reopening side conversations, and missing retry actions after lookup failures. Submission acceptance and panel closure settle against the actual request.
- Fixed lost text prefixes after reconnection, missed deltas and replay snapshots, and incorrect restoration of completed agent text, source membership or empty text states.
- Fixed finished inputs remaining Pending, unclear activity after stopping, and completion timestamps being overwritten by later rendering.
- Improved keyboard reading: tables, code sources, read-only files and diff views can receive focus. Home/End, list selection, menu closure and tool-tab switches retain the appropriate reading and focus positions.

##### Web sources, files and previews

- Fixed fetched addresses replacing actual page titles, missing section fragments, unreadable international URLs, long links hiding website identity, and repeated titles. Display names and actual navigation addresses are retained separately.
- Fixed Windows absolute paths, original attachment names, exact filenames, line positioning in mixed-line-ending files, and stale whole-file reference highlights. Ordinary code terms and bare filenames retain their literal meaning.
- Fixed placeholders remaining after empty text attachments loaded, missing diagnostics after file reload failures, and previews retaining old content. Read-only sources and editable file states are clearer.
- Fixed lost selections, focus or previews during live file-tree and diff updates. Initial directory loading, failure and recovery have explicit states.
- Fixed existing chart artifacts remaining constrained to their original width in fullscreen and Chinese fonts differing from the app. Compact and fullscreen views use the same actual artifact.

##### Editing, settings and model configuration

- Fixed unsaved file and artifact edits being overwritten by navigation, reloads, external changes or late responses. File-save shortcuts perform actual writes; version conflicts retain input and explain how to proceed.
- Fixed settings search destroying scheduled-task and network drafts when temporarily switching pages. Clearing search returns to the preserved editing state.
- Fixed changes to a Provider display name losing environment variables, model capabilities, limits or other settings. Full model IDs are retained: `qwen3-next:80b` is no longer truncated to `qwen3-next`.
- Fixed model-discovery responses writing old results into a new form after closure, reopening or a project switch. Saved models and reasoning options temporarily absent from the catalog remain identifiable and can explicitly return to the project default.
- Fixed unavailable model configuration preventing read-only access to historical conversations, events, files, Git information and worktrees. Configuration errors required for execution are separated from reading existing work data.
- Fixed connection-draft saving, service-address validation and recovery actions. Valid address paths and empty usernames are retained, and results belong to the actual connection and workspace.
- Improved access to inputs and controls in narrow desktop windows. Global search finds Missions, and settings navigation opens the correct conversation workspace. Interface language, editor text, sidebar width, browser tabs and external addresses are retained according to their actual state.

##### Missions, scheduled tasks and runtime recovery

- Fixed retrying an accepted first dispatch after it consumed a Mission draft being mistaken for a missing draft or affecting a later draft. Request replay refers to the execution already accepted.
- Fixed renaming scheduled tasks changing their start date, weekdays or next run. Start date, weekdays, time and timezone are saved explicitly; UTC calendars show their timezone and complex rules retain their original values.
- Fixed lost original requests and participant-evidence boundaries after context compaction, duplicate sources, and coordinators losing access to earlier worker text. Continuation uses actual persisted messages and sources.
- Fixed the old Windows service taking down a prepared replacement when it exited during a standalone-service restart. Native request timeouts, exit reasons and physical process settlement retain their actual ownership.
- Fixed squad installation scope, built-in identity, fixed Task selection and immutable package publication consistency. Embedded squads participate in localized search, and completed package publication settles promptly.

##### Tool results, errors and delivery

- Fixed generic conversion changing original tool argument types. Strings, numbers, booleans and other inputs retain the tool's declared contract. File and Skill pagination reports actual read ranges and complete line counts.
- Fixed byte truncation splitting UTF-8 characters, damaged plain-text web structure, and incorrect HTML/XHTML content-type handling.
- Fixed tool summaries losing actual read names, paths or failure text. Search-service diagnostics, complete multiline errors and failed history are retained; error details support pointer and keyboard copying.
- Fixed streamed service errors showing only opaque internal information, missing conversation failure reasons after Sources, and empty delivery cards when there was no actual content.
- Fixed the website reading built-in Dynamic from the wrong directory. All five built-in squad archives and Registry data generation were restored. Packages can legally omit a static workflow, with corresponding production-build and database-lifecycle validation completed.

#### User impact and known limitations

- **Back up runtime data before upgrading.** Storage structure and squad-dispatch contracts changed. Incompatible databases refuse startup with `SCHEMA_RESET_REQUIRED` and require an explicit rebuild. There is no automatic historical migration; do not rebuild without retaining a copy.
- **Check task-creation arguments in custom integrations.** The low-level Software Development Kit (SDK), HTTP `task.create` and `panel_create_task` require the selected squad's `promptProfile` explicitly. The command-line interface (CLI) selects a squad with `--expert-squad`. Automatic selection in the default assistant does not imply implicit selection in low-level calls. Custom squads may now omit preset workflows.
- Sources and long conversations have undergone multiple real streaming and page checks. Continuous rendering and switching in complex long conversations remain under investigation; not every flicker or jump is considered resolved.
- Parallel Search is an optional third-party service enabled by users. Anonymous access has low rate limits. Wait before retrying when limited; quotas and authentication follow the service provider's rules.
- Version 0.1.24 stopped before public release because the website build failed. This version passed native builds and installer acceptance on all five platforms, and published its official artifacts and update channel. The combined pipeline exceeded its 40-minute limit at the website stage; a separate complete deployment subsequently delivered the site. Public delivery was verified, while the original timeout/cancellation result remains recorded.

#### Version scope

- These notes are based on [actual source changes from v0.1.23 to v0.1.25](https://github.com/yangheng95/opencorvus/compare/v0.1.23...v0.1.25). Validation, documentation and generation commits are not counted as separate features. Development after v0.1.25 is outside this release.

## 0.1.24 - 2026-10-12

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

#### 新增

- 来源条目新增独立复制按钮，可复制完整网页链接或文件路径与行号；代码搜索结果可直接定位到对应文件来源。
- 文件来源支持图片和 PDF 预览，PDF 可选择和复制文字；完整来源摘录可在正文区域展开阅读。
- Mission 草稿支持编辑，日志查看支持在已加载记录中搜索。
- 中英文 MCP（Model Context Protocol，模型上下文协议）指南新增可选 Parallel Search 匿名配置示例，说明搜索、网页抓取、Fast 模式和免费档限流，并通过真实无凭据调用验证。

#### 调整

- 优化主对话、侧边对话和子 agent 停靠区的来源布局，保留网页域名、章节、文件名和行号，改善长链接与国际化文字的可读性。
- 专家团按任务实际需要安排执行，优先查询已有专家团；安装范围、选中身份和任务委派保持明确归属。
- 已授权的通用 Skill 加载工具直接提供给模型，文件与 Skill 分页返回实际读取范围和完整行数。
- Markdown 渲染移至独立工作线程，增长中的列表、表格和代码块使用统一解析路径；实时事件支持即时流式压缩。

#### 修复

- 修复流式更新、展开来源、切换会话和关闭重开停靠区时，正文或来源控件反复重建、阅读位置丢失的问题；保留滚动、键盘焦点和展开状态。
- 修复重连或遗漏增量后正文前缀、已完成子会话和来源成员恢复不完整的问题；同一回复接收的多个输入按实际执行批次展示，避免额外的永久 Pending 活动。
- 修复部分来源标题、附件名称、Windows路径、章节片段和重复位置标签显示错误；保留真实导航地址与文件路径语义。
- 改善流式服务错误与工具失败的可读提示，保留完整诊断；错误详情支持单击和键盘复制，历史导入保留完整失败记录。
- 修复模型配置不可用时历史会话、文件、Git信息和工作树无法只读访问的问题，并提供明确的重试与恢复提示。
- 修复工具参数原始类型、UTF-8字符截断、网页纯文本结构及HTML媒体类型处理，减少读取结果失真。
- 修复任务压缩上下文的来源边界、原始参与者证据、后台提示释放和恢复归属；改进Mission派发、定时计划、原生进程退出和截止时间结算。
- 修复文件与产物编辑草稿在导航、重载或外部更新后被覆盖，以及设置选择、界面语言、侧栏宽度和浏览器标签状态丢失的问题。

#### 用户影响与已知限制

- 本版包含存储结构与专家团调度契约调整。升级前请备份现有运行数据；不兼容的旧数据库会以 `SCHEMA_RESET_REQUIRED` 明确拒绝启动，需要用户显式重建，当前不提供自动历史迁移。不要在未保留数据副本时执行重建。
- Sources与阅读保持已完成多轮真实页面验证；复杂长会话的连续流式渲染仍需持续回归，不承诺所有闪烁场景均已消除。
- Parallel Search仍由用户自行启用，匿名服务有较低限流；遇到限流应等待后重试，额度与认证方式以服务商说明为准。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

#### Added

- Individual source-copy buttons copy complete web URLs or file paths and line ranges; code-search results open the corresponding file source.
- File sources support image and PDF previews, PDF text selection and copying, and full source excerpts in the message body.
- Mission drafts can be edited, and the log viewer can search loaded records.
- English and Chinese MCP guides add optional anonymous Parallel Search examples for search, page fetching, Fast mode and free-tier rate limits, verified with real credential-free requests.

#### Changed

- Improved source layouts in main conversations, side conversations and agent docks while retaining domains, sections, filenames and line ranges, and improving long-link and international-text readability.
- Squads organize execution for the actual Task and search existing squads first. Installation scope, selected identity and delegation have explicit ownership.
- Authorized general Skill loaders are directly available to models. File and Skill pagination returns actual ranges and complete line counts.
- Markdown rendering runs in a worker; growing lists, tables and code blocks use one parser. Live events support immediate streaming compression.

#### Fixed

- Fixed repeated reconstruction and lost reading positions when streaming, expanding sources, switching conversations or reopening docks; scrolling, focus and expansion are retained.
- Fixed incomplete restoration of text prefixes, completed agent sessions and source membership after reconnection or missed deltas. Inputs to one reply appear in actual execution batches without permanent extra Pending activity.
- Fixed some source titles, attachment names, Windows paths, section fragments and repeated location labels while retaining actual navigation and path semantics.
- Improved streamed service and tool failure messages with full diagnostics. Error details support pointer and keyboard copying; history imports preserve complete failures.
- Fixed unavailable model configuration blocking read-only history, files, Git information and worktrees, with clear retry and recovery actions.
- Fixed original tool argument types, UTF-8 truncation, web plain-text structure and HTML media-type handling to reduce distortion in reads.
- Fixed source boundaries in compacted Task context, original participant evidence, background prompt release and recovery ownership. Improved Mission dispatch, schedules, native process exits and deadline settlement.
- Fixed file and artifact drafts being overwritten during navigation, reloads or external updates, and lost settings selection, interface language, sidebar widths and browser-tab state.

#### User impact and known limitations

- Storage and squad-dispatch contracts changed. Back up runtime data before upgrading. Incompatible databases return `SCHEMA_RESET_REQUIRED` and require an explicit rebuild; automatic historical migration is unavailable. Retain a data copy before rebuilding.
- Sources and reading retention passed multiple real page checks. Continuous streaming in complex long conversations still needs regression work; not every flicker is guaranteed resolved.
- Parallel Search is optional and anonymous access has low rate limits. Wait before retrying when limited; quotas and authentication follow the service provider's rules.

## 0.1.23 - 2026-09-30

### zh-CN

#### 新增

- 官网新增按版本浏览的更新日志及单版详情，补齐从 0.0.35beta 到 0.1.22 的历史与原始来源。
- 设置新增更新日志：默认查看当前安装版本，搜索历史版本与功能内容，离线阅读完整说明，并从关于页直接进入。

#### 调整

- 每次发布要求先编写更新日志；GitHub Release 和网站使用根目录的同一份版本说明，保留发布归属与原始来源。
- 项目环境概览采用圆角面板和独立操作菜单，按变更、分支、子 agent、来源排列；显示真实角色头像与统计，保留项目工具和交付物入口。

#### 修复

- 设置、计划任务和专家团页面挂载到常驻导航旁的同一页面容器，左侧导航始终可见，切回对话或 Mission Board 时正确关闭设置并更新选中状态。
- 设置搜索由统一导航状态管理，重新选择当前页面会清空旧搜索，避免仍停留在其他搜索结果页。
- 环境概览关闭时同步释放操作菜单和目录／分支菜单；长名称截断、收起后的变更统计及深浅主题保持一致。

### en-US

#### Added

- Added website version history and individual release pages, covering versions 0.0.35beta through 0.1.22 and their original sources.
- Added release notes in Settings, starting with the installed version, with history/content search, complete offline notes and a direct About-page entry.

#### Changed

- Releases require authored notes first. GitHub Releases and the website use the same root version notes, retaining publication ownership and original sources.
- The project environment overview uses rounded panels and a separate action menu, ordered by changes, branch, agents and sources. It shows actual role avatars and counts and retains project tools and delivery entries.

#### Fixed

- Settings, scheduled tasks and squad pages share the page container beside persistent navigation. Left navigation remains visible; returning to a conversation or Mission Board closes Settings and updates selection correctly.
- Settings search uses unified navigation state. Selecting the current page clears old search instead of retaining another results page.
- Closing the environment overview releases action, directory and branch menus. Long-name truncation, collapsed change counts and light/dark themes are consistent.

## 0.1.22 - 2026-09-30

### zh-CN

#### 新增

- 新增独立侧边对话与消息引用，文件编辑器按实际文件语言加载语法高亮。

#### 调整

- Base 普通交付由任务负责人直接执行，再由独立测试方核验原始要求；来源调查与并行交付保留各自的委托工作流。
- 工具结果使用最近一次真实调用名称作为统一展开入口，移除重复嵌套的工具计数外层，改善主对话与侧边对话的间距。

#### 修复

- 修复子任务暂停等待 Mission 时仍显示运行中的问题，暂停、唤醒和重连会同步更新任务与 Mission 的活动状态。
- 改善 handoff 上下文的阅读布局，展开和收起时保留当前阅读位置。
- 修复上下文压缩检查点校验和请求预算处理，统一 Task 证据读取与根工具执行。
- 补齐电脑操作按需指南与有序动作说明，分离桌面端 MCP 载荷服务契约。
- 修正网站中文 Base 工作流元数据，使其与当前单一独立测试节点一致，恢复市场生成与 Registry 生命周期检查。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/1de814728820f3d00579e8293b26f832bf604550) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/b255ed5b6787d863b167ecc9d65cfe3fe6e8e6cb...1de814728820f3d00579e8293b26f832bf604550)。

### en-US

#### Added

- Added independent side conversations and message references. The file editor loads highlighting for the actual file language.

#### Changed

- Base's ordinary delivery is performed directly by the Task owner and checked against original requirements by an independent tester. Source investigation and parallel delivery retain their delegated workflows.
- Tool results use the latest actual call name as a single expansion entry, removing repeated nested tool-count wrappers and improving main/side conversation spacing.

#### Fixed

- Fixed paused child Tasks waiting for a Mission still appearing active. Pause, wake and reconnection synchronize Task and Mission activity.
- Improved handoff-context reading layouts while retaining reading position on expansion and collapse.
- Fixed compaction-checkpoint validation and request-budget handling, unifying Task evidence reading and root-tool execution.
- Completed on-demand computer-use guidance and ordered action instructions, separating the desktop MCP payload-service contract.
- Corrected Chinese website Base metadata to match its single independent-test node, restoring market generation and Registry lifecycle checks.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/1de814728820f3d00579e8293b26f832bf604550) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/b255ed5b6787d863b167ecc9d65cfe3fe6e8e6cb...1de814728820f3d00579e8293b26f832bf604550).

## 0.1.21 - 2026-09-29

### zh-CN

#### 修复

- 修复原生安装包已生成，却在可选缓存保存或上传收尾阶段提前超时的问题；独立打包任务的基础设施时限与整次 40 分钟发布期限一致。
- 安装包传输保留原始文件并避免重复压缩，完整平台矩阵、签名更新和网站部署继续由同一发布流程验收。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/b255ed5b6787d863b167ecc9d65cfe3fe6e8e6cb) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/97a3a6807fe40fc045a354c17c99b256a2f0f2a8...b255ed5b6787d863b167ecc9d65cfe3fe6e8e6cb)。

### en-US

#### Fixed

- Fixed native installers finishing but optional cache saving or upload cleanup timing out early. Standalone packaging infrastructure limits match the overall 40-minute release deadline.
- Installer transfer retains original files without repeated compression. The complete platform matrix, signed updates and website deployment remain validated by the same release process.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/b255ed5b6787d863b167ecc9d65cfe3fe6e8e6cb) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/97a3a6807fe40fc045a354c17c99b256a2f0f2a8...b255ed5b6787d863b167ecc9d65cfe3fe6e8e6cb).

## 0.1.20 - 2026-09-29

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

#### 调整

- 调整工作区导航和用量统计的信息布局，统一常用入口、选中状态与阅读层级。

#### 修复

- JSON 和 Markdown 预览的复制、下载保留原始内容与实际文件名，不再导出用于展示的包装文本。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/97a3a6807fe40fc045a354c17c99b256a2f0f2a8) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/386c280caffe4de04b38069ff0918d77ab6a5059...97a3a6807fe40fc045a354c17c99b256a2f0f2a8)。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

#### Changed

- Improved workspace navigation and usage-statistics hierarchy, unifying common actions, selection and reading levels.

#### Fixed

- JSON and Markdown preview copy/download preserve original content and actual filenames rather than exporting presentation wrappers.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/97a3a6807fe40fc045a354c17c99b256a2f0f2a8) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/386c280caffe4de04b38069ff0918d77ab6a5059...97a3a6807fe40fc045a354c17c99b256a2f0f2a8).

## 0.1.19 - 2026-09-29

### zh-CN

#### 发布状态

- 2026-10-30：该未公开候选的 GitHub 草稿、标签及所属失败发布运行已清理。以下保留原历史结果，草稿保留描述属于清理前状态。

#### 新增

- 为交互产物提供复制、按实际格式下载和打开操作；代码、表格和 MCP（Model Context Protocol，模型上下文协议）应用保留真实内容与资源下载入口。

#### 调整

- 重整工具调用、结构化输出与交付卡片，支持原始内容、全文展开和复制；文件名、格式与交付操作更突出。
- 统一设置、权限历史、右侧停靠区和输入栏的布局与主题；简化多层选择菜单，并保存项目内的选择。

#### 修复

- 修复环境状态跨目录残留、GitHub CLI 状态误报、二进制文件的虚假行数，以及非 Git 目录反复查询工作树的问题。
- 项目启动只读取目录状态，Git 初始化由显式操作触发；活动会话占用项目时明确报告 Git 身份变更冲突。
- 修复完成后的报告跟进与历史交付展示，保留每次执行轮次的实际文件；MCP 卡片在晚打开或断线恢复后读取最新持久化结果。
- 改进 Harbor 评测中的工作区归属、原生桥接就绪、时钟传递和失败/用量证据记录。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/386c280caffe4de04b38069ff0918d77ab6a5059) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/cca50888d07198ba68e4493ed29821eef088d170...386c280caffe4de04b38069ff0918d77ab6a5059)。

### en-US

#### Publication status

- 2026-10-30: The unpublished candidate's GitHub draft, tag and failed publication run were removed. The original outcome remains below; references to retained drafts describe the state before cleanup.

#### Added

- Added copy, actual-format download and open actions for interactive artifacts. Code, spreadsheets and MCP apps retain actual content and resource-download actions.

#### Changed

- Reorganized tool calls, structured output and delivery cards with raw content, full expansion and copying. Filenames, formats and delivery actions are more prominent.
- Unified settings, permission history, right docks and composer layout/themes. Simplified nested selectors and retained project selection.

#### Fixed

- Fixed directory-crossing environment state, inaccurate GitHub CLI status, invented binary-file line counts and repeated worktree queries in non-Git directories.
- Project startup only reads directory state; Git initialization requires an explicit action. Git identity changes report conflicts when active conversations use the project.
- Fixed post-completion report follow-ups and historical delivery display, retaining actual files for each execution. Late-opened or recovered MCP cards read the latest persisted result.
- Improved workspace ownership, native-bridge readiness, clock transfer and failure/usage evidence in Harbor evaluation.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/386c280caffe4de04b38069ff0918d77ab6a5059) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/cca50888d07198ba68e4493ed29821eef088d170...386c280caffe4de04b38069ff0918d77ab6a5059).

## 0.1.18 - 2026-09-29

### zh-CN

#### 修复

- 修复电脑休眠或长时间暂停后，后端因进程心跳过期而持续拒绝多项目请求的问题。进程存活统一依据操作系统进程号与启动身份，项目关闭、重开和时间变化不会撤销仍存活进程的身份。
- 遗弃任务恢复核对原执行进程是否实际退出；已有终态结果可直接补齐投递。缺少物理身份的历史未完成记录会明确报告证据不足，保留原数据。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/cca50888d07198ba68e4493ed29821eef088d170) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/b1d01e71e7c56a62cd97baf3bb3bc11bf173fff9...cca50888d07198ba68e4493ed29821eef088d170)。

### en-US

#### Fixed

- Fixed expired process heartbeats causing persistent rejection of multi-project requests after sleep or long pauses. Liveness uses the operating-system process ID and start identity; project closure, reopening and clock changes do not revoke a live process's identity.
- Abandoned-task recovery checks actual original-process exit. Existing terminal results can complete delivery. Historical unfinished records lacking physical identity report insufficient evidence and retain original data.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/cca50888d07198ba68e4493ed29821eef088d170) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/b1d01e71e7c56a62cd97baf3bb3bc11bf173fff9...cca50888d07198ba68e4493ed29821eef088d170).

## 0.1.17 - 2026-09-28

### zh-CN

#### 修复

- 修复 Bun 依赖缓存恢复/保存的收尾行为，让已完成的原生构建按既定整体期限结算，不被可选缓存操作阻断。
- 延续此前候选的完整产品改动，完成原生安装包、签名更新通道和网站的一体发布。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/b1d01e71e7c56a62cd97baf3bb3bc11bf173fff9) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/f4be7e43b3ae0c8c0afcb7d5e708e071ac5e74f8...b1d01e71e7c56a62cd97baf3bb3bc11bf173fff9)。

### en-US

#### Fixed

- Fixed Bun dependency-cache restore/save cleanup so completed native builds settle within the existing overall deadline without optional cache operations blocking them.
- Retained the preceding candidate's complete product changes and delivered native installers, signed update channels and the website together.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/b1d01e71e7c56a62cd97baf3bb3bc11bf173fff9) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/f4be7e43b3ae0c8c0afcb7d5e708e071ac5e74f8...b1d01e71e7c56a62cd97baf3bb3bc11bf173fff9).

## 0.1.16 - 2026-09-28

### zh-CN

#### 修复

- 改善 macOS Intel 发布任务的缓存处理，为安装包完成后的上传与网站部署保留整体发布预算。
- 保留原生打包失败诊断，继续使用同一平台矩阵与发布身份校验。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/f4be7e43b3ae0c8c0afcb7d5e708e071ac5e74f8) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/dd999804c984360146231386550c2cf17e7ab0e0...f4be7e43b3ae0c8c0afcb7d5e708e071ac5e74f8)。

### en-US

#### Fixed

- Improved macOS Intel release caching, retaining overall release time for uploads and site deployment after installers finish.
- Preserved native packaging failure diagnostics and the same platform matrix and release-identity validation.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/f4be7e43b3ae0c8c0afcb7d5e708e071ac5e74f8) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/dd999804c984360146231386550c2cf17e7ab0e0...f4be7e43b3ae0c8c0afcb7d5e708e071ac5e74f8).

## 0.1.15 - 2026-09-28

### zh-CN

#### 新增

- 为专家团演化增加隔离诊断入口，固定模型目录、试验对象和测量来源，并提供完整的工具请求检查记录。

#### 调整

- 演化比较保留未发布、不可用和无法判定的结果；每次试验归入明确的比较槽，推广决定重新核对当前审查证据。
- 数据分析团队把报告发布参数统一为一个结构化产物，保留来源和正式发布授权。

#### 修复

- Mission 验收与后续修正读取当前 Task 的完成、产物和审查证据，保留仍未满足的要求，避免早期摘要覆盖后续事实。
- 产物发布按包内声明的生产者权限执行；反复导入、测量别名与用量回执保留精确来源和执行身份。
- 修复 AutomationBench 时钟解析、冻结试验、评分输入和跨 Task 测量证据读取中的归属问题。记录的评测结果不作为普遍性能提升保证。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/dd999804c984360146231386550c2cf17e7ab0e0) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/b9a72f4134de3a582dcf55cb09b6c1b299f8b3d1...dd999804c984360146231386550c2cf17e7ab0e0)。

### en-US

#### Added

- Added isolated squad-evolution diagnostics with fixed model catalogs, experiment subjects and measurement sources, and complete tool-request inspection records.

#### Changed

- Evolution comparisons retain unpublished, unavailable and inconclusive outcomes. Each experiment has an explicit comparison slot; promotion rechecks current review evidence.
- The data-analysis team uses one structured artifact for report publication parameters, retaining sources and formal publication authorization.

#### Fixed

- Mission acceptance and follow-up correction read current Task completion, artifacts and reviews, retaining unmet requirements rather than replacing later facts with early summaries.
- Artifact publication follows the package's declared producer permissions. Reimports, measurement aliases and usage receipts retain exact sources and execution identities.
- Fixed ownership in AutomationBench clock parsing, frozen trials, scoring inputs and cross-Task measurement reads. Recorded evaluation results are not a general performance guarantee.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/dd999804c984360146231386550c2cf17e7ab0e0) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/b9a72f4134de3a582dcf55cb09b6c1b299f8b3d1...dd999804c984360146231386550c2cf17e7ab0e0).

## 0.1.14 - 2026-09-24

### zh-CN

#### 调整

- 重新设计“关于”和“用量统计”设置页：集中展示版本与连接状态、突出周期用量总数，技术详情与快捷键仍可展开查看。
- Chat 会话输入栏不再显示项目当前专家团名称；Mission 与 Task 仍显示对应身份，引用查看入口保留。
- 将 Provider 菜单中的模型刷新明确标为“刷新 OpenCorvus 模型”，说明它需要单独配置 OpenCorvus Provider 凭据。

#### 修复

- 修复子 Agent 下拉选择器在活动更新时自动收起，并缩短进展卡片预览；完整会话仍可打开。
- 修复 Work Ledger 行操作可能误触停止任务的问题：菜单触发区保持稳定，停止 Chat、Mission 或 Task 前显示对应名称的确认对话框。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/b9a72f4134de3a582dcf55cb09b6c1b299f8b3d1) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/6ebed7625c8db3780652deb48e2f6329725b4aac...b9a72f4134de3a582dcf55cb09b6c1b299f8b3d1)。

### en-US

#### Changed

- Redesigned About and Usage Settings around version/connection status and period usage totals, with expandable technical details and shortcuts.
- Chat composers no longer display the project's current squad name. Missions and Tasks retain their corresponding identity and reference entry.
- Model refresh in the Provider menu explicitly says Refresh OpenCorvus models and explains that separate OpenCorvus Provider credentials are required.

#### Fixed

- Fixed agent selectors closing during activity updates and shortened progress-card previews while retaining complete conversation access.
- Fixed Work Ledger row actions accidentally stopping work. Menu triggers remain stable, and stopping a Chat, Mission or Task shows a confirmation naming the item.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/b9a72f4134de3a582dcf55cb09b6c1b299f8b3d1) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/6ebed7625c8db3780652deb48e2f6329725b4aac...b9a72f4134de3a582dcf55cb09b6c1b299f8b3d1).

## 0.1.13 - 2026-09-23

### zh-CN

#### 新增

- 新增 Inspect AutomationBench 评测接入和专用专家团，使用官方场景状态与评分规则，并保留明确的运行、调用和验收证据。

#### 调整

- 将待办读写、任务列表/状态/看板/计划查询、交互回应、工作区定位的 10 个工具入口合并为 4 个；Chat 工具声明从 39 项降到 33 项，Mission 从 39 项降到 34 项。
- 同步专家团作者说明、交互与接口契约，以及中英文工具迁移文档。直接引用旧工具名称或分别配置待办权限的集成需更新为新名称和参数。

#### 修复

- 桌面端启动、恢复可见和运行期间会检查正式更新通道，并自动下载及验证新版本；安装仍需确认重启。修复重复检查或安装失败后丢失已验证安装包状态，以及 Windows 安装程序启动失败时直接退出而未报告错误的问题。
- 改进 macOS 安装包失败诊断，并避免 Windows 依赖缓存的收尾步骤让已打包成功的发布任务超时。
- 新对话记住最近选择的模型，减少重复选择。
- 修复 Chat 和 Mission 的通用预置工具被额外白名单隐藏的问题；已授权的搜索、记忆、计划、定时和任务控制工具直接提供给模型，专业与扩展能力继续按需加载。
- 修复 Inspect 评测的项目配置入口、长完成摘要读取、流式活动观察、轮询时限校验和评分策略检查；同轮评测固定专家团源版本，避免后续样本读到变化中的配置。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/6ebed7625c8db3780652deb48e2f6329725b4aac) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/5c615ae5c84ac65348914a753c4fcbd53c2bd962...6ebed7625c8db3780652deb48e2f6329725b4aac)。

### en-US

#### Added

- Added Inspect AutomationBench integration and a dedicated squad, using official scenario state and scoring rules with explicit runtime, call and acceptance evidence.

#### Changed

- Consolidated ten tool entries for todos, task lists/status/boards/schedules, interaction responses and workspace locations into four. Chat declarations decreased from 39 to 33 tools and Mission declarations from 39 to 34.
- Updated squad-author guidance, interaction/API contracts and bilingual migration docs. Integrations referring to old tool names or separate todo permissions must adopt the new names and parameters.

#### Fixed

- Desktop startup, return to visibility and runtime check the stable update channel and automatically download/verify new versions; installation still requires restart confirmation. Fixed lost verified-installer state after repeated checks or installation failure, and Windows exiting silently when installer launch failed.
- Improved macOS installer-failure diagnostics and prevented Windows dependency-cache cleanup from timing out successfully packaged releases.
- New conversations remember the most recently selected model.
- Fixed extra allowlists hiding authorized general Chat and Mission tools. Search, memory, planning, scheduling and task controls are directly available; specialized extensions remain on demand.
- Fixed Inspect project configuration, long completion-summary reads, streaming observation, poll-limit validation and scoring-policy checks. Each evaluation round fixes its squad source version so later samples cannot read changing configuration.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/6ebed7625c8db3780652deb48e2f6329725b4aac) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/5c615ae5c84ac65348914a753c4fcbd53c2bd962...6ebed7625c8db3780652deb48e2f6329725b4aac).

## 0.1.12 - 2026-09-22

### zh-CN

#### 调整

- 新增暖白、鼠尾草绿、雾蓝和石墨紫四套主题，覆盖工作区、设置、弹框与菜单，并支持保存偏好及内容明暗适配。
- 子 Agent 进展改为单列自然高度，由外层对话统一滚动与跟随；统一弹框、菜单和选择浮层的层级、边距与短暂开合效果，并改善截图面板与图片预览工具栏。
- 发布总时限扩展到 40 分钟，原生包、桌面更新、官网部署和最终状态汇总共享同一计时；明确触发后的无人值守执行与失败边界。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/5c615ae5c84ac65348914a753c4fcbd53c2bd962) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/6817a581e55eaff616c1a731869309849f2926d8...5c615ae5c84ac65348914a753c4fcbd53c2bd962)。

### en-US

#### Changed

- Added Warm White, Sage Green, Mist Blue and Graphite Violet themes across workspace, settings, dialogs and menus, with saved preferences and light/dark content adaptation.
- Agent progress uses natural-height single columns with conversation-owned scrolling/following. Unified overlay levels, spacing and brief transitions; improved screenshot panels and image-preview toolbars.
- Extended the shared release deadline to 40 minutes for native packages, desktop updates, website deployment and final status. Clarified unattended execution and failure boundaries after dispatch.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/5c615ae5c84ac65348914a753c4fcbd53c2bd962) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/6817a581e55eaff616c1a731869309849f2926d8...5c615ae5c84ac65348914a753c4fcbd53c2bd962).

## 0.1.11 - 2026-09-22

### zh-CN

#### 调整

- 重整工作区的基础组件、明暗主题、间距与图层，统一侧栏、输入区、Mission 看板、消息面板和设置页的视觉层级。
- 使用静态背景与半透明表面呈现轻盈玻璃质感，移除输入区轮播提示和持续脉冲效果。
- 设置内容统一为单栏；专家团与 Mission 技能采用列表进入详情、返回列表的交互，保留筛选与独立启用状态。
- 精简工具与来源展示，工具引用改为可展开的紧凑文本；Chat / Work 的项目范围与完整路径按需展开。
- 改善对话与专家协作的阅读布局，压缩重复边框、头像、标签和说明文字。

#### 修复

- 修正侧栏图标与文字、首页标题与输入区的对齐，以及设置详情残留的分栏边框与缩进。
- 改进发送失败和资源加载错误的内联提示，保留可展开、可复制的完整诊断信息。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/6817a581e55eaff616c1a731869309849f2926d8) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/8bd7c75332676b44312159210904c1ff67604cc4...6817a581e55eaff616c1a731869309849f2926d8)。

### en-US

#### Changed

- Reworked workspace primitives, light/dark themes, spacing and layers, aligning the hierarchy of sidebar, composer, Mission Board, messages and Settings.
- Static backgrounds and translucent surfaces create a light glass appearance; removed rotating composer hints and continuous pulse effects.
- Settings use one column. Squad and Mission Skills use list-to-detail navigation with filters and independent enabled states retained.
- Simplified tools and sources with compact expandable tool references. Chat/Work project scope and full paths expand on demand.
- Improved conversation and expert-collaboration reading by reducing repeated borders, avatars, labels and explanatory text.

#### Fixed

- Corrected alignment of sidebar icons/text and home headings/composers, and residual split borders and indentation in Settings details.
- Improved inline send/resource errors with expandable, copyable full diagnostics.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/6817a581e55eaff616c1a731869309849f2926d8) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/8bd7c75332676b44312159210904c1ff67604cc4...6817a581e55eaff616c1a731869309849f2926d8).

## 0.1.10 - 2026-09-21

### zh-CN

#### 修复

- 二进制发布自动等待网站部署及公网下载清单校验；整轮共享 30 分钟期限，重试不重置计时。
- 修复 RPM 验收错误比较 Tauri 恢复后的编译文件，按实际包格式标记绑定不可变编译输入。
- 修复流式发布中止后已落盘内容漏登记的问题，重试清理覆盖本轮完整内容。
- 研究决策整合者使用普通工作者执行契约汇总研究证据，避免误进入要求 RequirementSet 输入的架构投影流程。

- 正常关闭已结算的数据库连接时允许仍被查询对象持有的已完成语句释放，重置和重建仍保留严格关闭检查。

- 修复 RPM 打包依赖在短写时重复计算整个缓冲区哈希的问题，消除随包体积平方增长的额外工作并修正备用载荷摘要；新增真实 RPM 文件安装与摘要验收。

- 修复工作者续调时只能继承旧输入的问题；可在同一会话中显式更新本轮目标选择，并同步模型上下文、工具校验和执行记录。
- 修复运行器拒绝更新工作量审查目标的问题，保留工作流、会话和前驱身份校验。
- 修正过期的协调指令，改善调度标识和消息读取错误提示。
- 修复任务控制验收把首个工作者的完成事件误当作最终验收事件的问题。
- 本地安装包的内置服务与桌面元数据统一使用产品版本，避免服务显示分支开发版本号。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/8bd7c75332676b44312159210904c1ff67604cc4) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/161bf0bfff0ff6deaa3e5d369f72a3ee26a5202a...8bd7c75332676b44312159210904c1ff67604cc4)。

### en-US

#### Fixed

- Binary publication waits for website deployment and public download-manifest validation. The whole run shares a 30-minute deadline that retries do not reset.
- Fixed RPM acceptance comparing the wrong compiled file after Tauri restoration; immutable compilation inputs are bound according to the actual package-format marker.
- Fixed persisted content missing registration after interrupted streaming publication; retry cleanup covers all content in the current run.
- The research-decision integrator summarizes evidence under the ordinary worker contract instead of entering architecture projection that requires RequirementSet input.
- Normal closure of settled database connections permits completed statements still held by queries to release. Reset/rebuild retain strict closure checks.
- Fixed RPM dependencies repeatedly hashing entire buffers on short writes, removing quadratic work and correcting the alternate payload digest. Added actual RPM installation and digest acceptance.
- Fixed continued workers being limited to old inputs. Current target selection can be explicitly updated in the same Session and reflected in model context, tool validation and execution records.
- Fixed runners rejecting workload-review target updates while retaining workflow, Session and predecessor checks.
- Corrected stale coordination instructions and improved dispatch identifiers and message-read errors.
- Fixed task-control acceptance treating the first worker's completion as final acceptance.
- Embedded services and desktop metadata in local packages use the product version rather than a development-branch version.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/8bd7c75332676b44312159210904c1ff67604cc4) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/161bf0bfff0ff6deaa3e5d369f72a3ee26a5202a...8bd7c75332676b44312159210904c1ff67604cc4).

## 0.1.9 - 2026-09-20

### zh-CN

#### 修复

- 修复 Windows 开发服务器监听目录时，浏览器截图及任务产物发布因移动父目录而出现 `EPERM` 的问题；统一由清单原子提交确认发布，保留原有完整性、归属和清理约束。
- 修复已引用产物的清单或快照丢失后，产物目录仍错误显示完整的问题；损坏的持久引用返回明确错误，尚未提交的准备目录仍保持不可见。
- 修复 Advanced 专家团中实现、测试和界面完整性审查角色缺少 Browser MCP 能力的问题；新版本使用明确的角色授权，已有任务的冻结授权保持不变。
- 能力恢复提示根据当前实际可调用工具指向协调、提问或设置入口，区分角色授权、操作批准、认证和执行故障。
- 同步专家团生成的版本记录，修复持续集成中的生成产物不一致。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/161bf0bfff0ff6deaa3e5d369f72a3ee26a5202a) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/36772e0533f65c645a0067909835aeb075fb4900...161bf0bfff0ff6deaa3e5d369f72a3ee26a5202a)。

### en-US

#### Fixed

- Fixed `EPERM` when Windows development-directory watching conflicted with moving parent directories during browser screenshot or Task artifact publication. Manifest atomic commit confirms publication while retaining integrity, ownership and cleanup constraints.
- Fixed artifact directories appearing complete after referenced manifests/snapshots went missing. Corrupt persisted references return explicit errors; uncommitted preparation directories remain invisible.
- Fixed missing Browser MCP capabilities for Advanced implementation, testing and UI-integrity roles. New versions have explicit role grants; existing Tasks retain frozen authorization.
- Capability recovery points to coordination, questions or settings using currently callable tools, distinguishing role grants, approval, authentication and execution faults.
- Synchronized generated squad revision records, fixing inconsistent generated content in continuous integration.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/161bf0bfff0ff6deaa3e5d369f72a3ee26a5202a) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/36772e0533f65c645a0067909835aeb075fb4900...161bf0bfff0ff6deaa3e5d369f72a3ee26a5202a).

## 0.1.8 - 2026-09-20

### zh-CN

#### 修复

- 修复 Mission 无法使用已编写 Task 分配，以及工作者继续执行时输入与恢复责任不一致的问题。
- 保留任务的原始需求附件和来源，修复浏览器 Node 运行时存活判断与断线 MCP 会话恢复。
- 修复 Windows 启动回执、取消和超时原因在实际进程收敛前被提前报告的问题。
- 同步当前专家团版本与验收契约，避免无效哈希比较或缺少原始证据的重试被当成交付验收。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/36772e0533f65c645a0067909835aeb075fb4900) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/581feef4e29295568e908eb06b8e4964d978087f...36772e0533f65c645a0067909835aeb075fb4900)。

### en-US

#### Fixed

- Fixed Missions being unable to use authored Task assignments and inconsistent inputs/recovery responsibility for continued workers.
- Preserved original requirement attachments and sources; fixed browser Node liveness and disconnected MCP session recovery.
- Fixed Windows startup receipts, cancellation and timeout reasons being reported before actual process settlement.
- Synchronized squad versions and acceptance contracts so invalid hash comparisons or retries lacking original evidence cannot count as delivery acceptance.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/36772e0533f65c645a0067909835aeb075fb4900) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/581feef4e29295568e908eb06b8e4964d978087f...36772e0533f65c645a0067909835aeb075fb4900).

## 0.1.7 - 2026-09-20

### zh-CN

#### 修复

- 修复旧格式内置专家团无法读取或更新、已安装列表出现大量 unrecognized_keys 的问题；内置团队更新到当前包，原内容保留备份，第三方自定义包按其实际契约处理。
- 修复 Windows 并发测试目录清理和共享依赖准备顺序；Linux 安装包按 DEB、RPM、AppImage 格式使用可独立核验的打包任务。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/581feef4e29295568e908eb06b8e4964d978087f) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/a6e0ae3c25ea47024b796b0661d976c8fdfcf31e...581feef4e29295568e908eb06b8e4964d978087f)。

### en-US

#### Fixed

- Fixed older built-in squads being unreadable/unupdatable and installed lists reporting many `unrecognized_keys`. Built-ins update to current packages with original content backed up; third-party packages follow their actual contracts.
- Fixed concurrent Windows test-directory cleanup and shared dependency preparation order. Linux DEB, RPM and AppImage packaging uses independently verifiable jobs.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/581feef4e29295568e908eb06b8e4964d978087f) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/a6e0ae3c25ea47024b796b0661d976c8fdfcf31e...581feef4e29295568e908eb06b8e4964d978087f).

## 0.1.6 - 2026-09-19

### zh-CN

#### 修复

- 修复 Mission 携带已上传文件或文件夹发送消息时的 `unrecognized_keys` 错误；首次发送与后续回复统一按接口契约提交附件引用。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/a6e0ae3c25ea47024b796b0661d976c8fdfcf31e) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/6775a92aa80f0436fabd49f97a4380e38200b5c9...a6e0ae3c25ea47024b796b0661d976c8fdfcf31e)。

### en-US

#### Fixed

- Fixed `unrecognized_keys` when Missions send uploaded files/folders. First sends and follow-ups use the same attachment-reference API contract.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/a6e0ae3c25ea47024b796b0661d976c8fdfcf31e) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/6775a92aa80f0436fabd49f97a4380e38200b5c9...a6e0ae3c25ea47024b796b0661d976c8fdfcf31e).

## 0.1.5 - 2026-09-19

### zh-CN

#### 修复

- 修复重复打开 Provider（模型服务商）登录时，同一有效授权被误报为冲突；取消授权码输入时释放待处理流程，并改善真实并发冲突提示。
- 托管服务启动回执从持久化文件状态确认，修复文件通知丢失后已启动进程仍被判定启动超时的问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/6775a92aa80f0436fabd49f97a4380e38200b5c9) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/3010ea34c1b99fe35bf9f36840f5dfb9000f5b7a...6775a92aa80f0436fabd49f97a4380e38200b5c9)。

### en-US

#### Fixed

- Fixed reopening Provider login reporting conflicts for the same valid authorization. Cancelling authorization-code input releases the pending flow, with clearer actual concurrent-conflict messages.
- Managed-service startup receipts confirm persisted state, fixing ready processes being reported timed out after missed file notifications.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/6775a92aa80f0436fabd49f97a4380e38200b5c9) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/3010ea34c1b99fe35bf9f36840f5dfb9000f5b7a...6775a92aa80f0436fabd49f97a4380e38200b5c9).

## 0.1.4 - 2026-09-19

### zh-CN

#### 新增

- 官网新增按任务输入、调用模型和协作关系呈现的案例画廊，并将案例、机制与研究资料整理为中英文博客。

#### 调整

- 精简首页内容，突出长程任务与专家团协作；改进协作图、导航和原有产品视觉。
- 子 agent 流式更新保持会话卡片稳定；缩紧停靠区标签间距，调整宽度后仍能看到当前选中会话。
- 原生发布与网站部署使用明确的触发选项，保持正式版安装包版本一致。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/3010ea34c1b99fe35bf9f36840f5dfb9000f5b7a) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/f0d1063affc2e3bedb94fee6ce909e4b20ab9db8...3010ea34c1b99fe35bf9f36840f5dfb9000f5b7a)。

### en-US

#### Added

- Added a website case gallery showing actual Task inputs, models and collaboration, and organized cases, mechanisms and research into bilingual blogs.

#### Changed

- Simplified the homepage around long-horizon work and squad collaboration, improving collaboration graphs, navigation and established product visuals.
- Streaming agent updates keep Session cards stable. Dock labels use tighter spacing, and resizing retains the selected conversation in view.
- Native releases and website deployments use explicit dispatch options and consistent stable-installer versions.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/3010ea34c1b99fe35bf9f36840f5dfb9000f5b7a) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/f0d1063affc2e3bedb94fee6ce909e4b20ab9db8...3010ea34c1b99fe35bf9f36840f5dfb9000f5b7a).

## 0.1.3 - 2026-09-19

### zh-CN

#### 新增

- 提供连接已有服务的 Mission、Task、Work Ledger、Question 与 Permission 命令行入口，支持结构化 JSON 输出、分页和交互回复。

#### 调整

- 发布正式版 `0.1.3`，使用 stable 桌面更新通道。此前 beta 安装使用独立通道，可通过本版安装包切换到正式版。
- 改进子 agent 消息停靠区的阅读布局，弱化交接提示并隐藏无动作回执。

#### 修复

- 专家团已授权的平台基础工具直接进入初始能力面，保留 Skill 与 MCP 的按需加载；明确主目录执行与托管工作树的 `merge_back` 交付契约。
- 修复全局清理等待定时任务释放项目租约、而取消信号尚未发送所导致的循环等待。
- 修复交互测试绕过不可变 Task 归属事件的问题，以及子 agent 实时消息来源为空时的处理。
- 命令行无损传递问题回答和远端项目路径，正确输出 JSON、Ledger 游标与 Task 取消中的状态。
- Windows 构建提前检查被占用的可执行文件，准确覆盖 Cargo 实际写入路径。

#### 安全

- 将网站传递依赖 `devalue` 更新到 `5.9.2`，修复 GHSA-9rgm-9g3h-6x36。

#### 升级

- 本版相对 `0.1.2-beta` 未修改数据库结构定义。更早 beta 数据库若报告 `SCHEMA_RESET_REQUIRED`，仍需按该版本边界显式处理旧数据；Provider 配置应保留。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/f0d1063affc2e3bedb94fee6ce909e4b20ab9db8) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/57077bf019e5a427e6a37c6d850f926fd47a2665...f0d1063affc2e3bedb94fee6ce909e4b20ab9db8)。

### en-US

#### Added

- Added Mission, Task, Work Ledger, Question and Permission CLI entries for existing services, with structured JSON output, pagination and interaction responses.

#### Changed

- Published stable `0.1.3` on the stable desktop update channel. Earlier beta installations use a separate channel; this installer can switch them to stable.
- Improved agent-message dock reading, reducing handoff emphasis and hiding receipts without actions.

#### Fixed

- Authorized platform primitives enter squads' initial capability surface, with Skills and MCP loaded on demand. Clarified main-directory execution and managed-worktree `merge_back` delivery.
- Fixed cleanup waiting for scheduled tasks to release project leases before sending cancellation, which caused a circular wait.
- Fixed interactive tests bypassing immutable Task ownership events and handling of empty source data in live agent messages.
- CLI responses preserve question answers and remote project paths and correctly output JSON, Ledger cursors and Task cancellation state.
- Windows builds check occupied executables early across the files Cargo actually writes.

#### Security

- Updated website transitive dependency `devalue` to `5.9.2`, fixing GHSA-9rgm-9g3h-6x36.

#### Upgrade

- Database schema definitions are unchanged from `0.1.2-beta`. Earlier beta databases reporting `SCHEMA_RESET_REQUIRED` still require explicit handling under that version boundary. Retain Provider configuration.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/f0d1063affc2e3bedb94fee6ce909e4b20ab9db8) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/57077bf019e5a427e6a37c6d850f926fd47a2665...f0d1063affc2e3bedb94fee6ce909e4b20ab9db8).

## 0.1.2beta - 2026-09-18

### zh-CN

#### 修复

- 修复 Project 删除后遗留的 Question、Permission 与内联交互失去 Task 归属并使 Work Ledger 整体返回 500；Task-root reducer、删除、重启恢复与交互写入现在使用同一不可变归属契约。
- 修复带 worker descriptor 的 Project 无法删除，以及删除后 Overlay 继续使用失效目录请求 Provider 和 Work Ledger 的问题。
- 修复 Windows 已终止进程仍被判定为活动 owner，阻塞运行时恢复与清理的问题。
- 修复 Side Dock 切换子 agent 后仍显示旧子会话的问题。
- 移除附件目录的数据库 authority marker；附件归属由当前数据库和 Project 事实直接校验，不再因重建数据库留下跨库锁。

#### 升级与已知限制

- 本版数据库结构指纹发生变化。旧 beta 任务数据库会返回 `SCHEMA_RESET_REQUIRED`，需要显式重置后使用；这是预发布数据边界，不是保留任务数据的原地迁移。Provider 配置存放在独立配置面，应在重置时保留。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/57077bf019e5a427e6a37c6d850f926fd47a2665) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/9faeb1c7ba879c94e38b25a0b2614398cc5a795b...57077bf019e5a427e6a37c6d850f926fd47a2665)。

### en-US

#### Fixed

- Fixed Question, Permission and inline interactions losing Task ownership after Project deletion and causing Work Ledger to return 500. Task-root reducers, deletion, restart recovery and interaction writes use one immutable ownership contract.
- Fixed deletion of Projects with worker descriptors and Overlay requests for Providers/Work Ledger retaining invalid directories after deletion.
- Fixed terminated Windows processes still appearing as active owners and blocking runtime recovery/cleanup.
- Fixed Side Dock retaining the old agent Session after selection changed.
- Removed attachment-directory database authority markers. Attachment ownership is validated from current database and Project facts, without cross-database locks surviving rebuilds.

#### Upgrade and known limitations

- The database schema fingerprint changed. Old beta Task databases return `SCHEMA_RESET_REQUIRED` and require explicit reset. This is a prerelease data boundary, not an in-place migration preserving tasks. Provider settings live separately and should be retained during reset.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/57077bf019e5a427e6a37c6d850f926fd47a2665) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/9faeb1c7ba879c94e38b25a0b2614398cc5a795b...57077bf019e5a427e6a37c6d850f926fd47a2665).

## 0.1.1beta - 2026-09-17

### zh-CN

#### 修复

- 修复任务委托准备失败后的执行收敛、关闭期间的任务接纳顺序和首次委托前的 Mission 验收责任绑定。
- 修复永久工具再次被搜索揭示后，能力投影重复导致后续模型步骤失败的问题。
- 修复原生包连续加载动态插件，以及工具输入进度重连和终态任务耗时显示的问题。
- 降低数据库调度证据校验的 SQL 嵌套深度，修复系统 SQLite 创建数据库时的解析栈溢出。
- 启动失败在进程及输出流收敛后保留有界诊断，首次使用检查失败时保留隔离现场。
- 修复 OAuth 回调身份探测超时后仍返回空响应时，被误判为外来服务并轮换回调地址的问题。

#### 升级与已知限制

- 本版数据库结构指纹发生变化，旧 beta 任务数据库会返回 `SCHEMA_RESET_REQUIRED`，需要显式重置后使用。程序不会自动迁移或删除旧数据；Provider 配置应单独保留。
- 历史上出现过单次模型响应持续生成工具参数、迟迟无法结束的情况，根因仍在调查。此前候选构建通过的真实任务验收也不能证明该问题已根治。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/9faeb1c7ba879c94e38b25a0b2614398cc5a795b) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/d1f974e58306ea3058e356192e2ffd2de910cafe...9faeb1c7ba879c94e38b25a0b2614398cc5a795b)。

### en-US

#### Fixed

- Fixed execution settlement after delegation preparation failures, Task admission ordering during shutdown and Mission acceptance ownership before first delegation.
- Fixed permanent tools being rediscovered and duplicated capability projection breaking later model steps.
- Fixed repeated native-package dynamic-plugin loading, tool-input progress reconnection and terminal Task duration display.
- Reduced SQL nesting in dispatch-evidence validation, fixing parser-stack overflow when system SQLite creates a database.
- Startup failures retain bounded diagnostics after process/output settlement; failed first-use checks retain their isolated environment.
- Fixed OAuth callback identity probes returning empty responses after timeout being mistaken for foreign services and rotating callback addresses.

#### Upgrade and known limitations

- The database fingerprint changed. Old beta Task databases return `SCHEMA_RESET_REQUIRED` and require explicit reset. No automatic migration or deletion occurs; retain Provider configuration separately.
- A historical model response kept generating tool arguments without ending. Its cause remained under investigation. Real Task acceptance in earlier candidates did not prove this resolved.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/9faeb1c7ba879c94e38b25a0b2614398cc5a795b) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/d1f974e58306ea3058e356192e2ffd2de910cafe...9faeb1c7ba879c94e38b25a0b2614398cc5a795b).

## 0.1.0beta - 2026-09-16

### zh-CN

本版本纳入当前运行时与专家团改进，并修复全新安装环境的 Work/Chat 创建失败，继续使用 beta 更新通道。

#### 修复

- 全局配置文件缺失、为空或只有空白时，由统一配置边界补齐默认值，修复首页创建 Work、Chat 时的 500 错误。
- 用户原始要求在任务委托与模型输入中保留真实来源，终态任务证据可按精确消息身份读取，初始消息偏移采用统一契约。
- 改进运行时恢复、消息发送回执与任务证据读取，保留当前分支的执行收敛修复。

#### 调整

- Base 专家团补齐源数据发现、完整事实覆盖、执行结果和外部修改验收的提示词约束。
- 新增原生二进制首次使用检查：隔离无凭据运行目录，通过真实 HTTP（Hypertext Transfer Protocol，超文本传输协议）创建 Work/Chat，并在重启后核对持久化会话；桌面内嵌后端和命令行包共用此检查。
- 纳入 AutomationBench 的 Harbor 运行适配与验收记录；这些记录不等同于本次发布的新模型评测结论。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/d1f974e58306ea3058e356192e2ffd2de910cafe) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/5b11c32e5b5e914cfda9979b12d67c6ed1170714...d1f974e58306ea3058e356192e2ffd2de910cafe)。

### en-US

This version includes runtime and squad improvements and fixes Work/Chat creation on fresh installations. It continues to use the beta update channel.

#### Fixed

- Unified configuration initialization supplies defaults for absent, empty or whitespace-only global files, fixing 500 errors when creating Work/Chat from Home.
- Original requirements retain actual sources in delegation/model inputs. Terminal Task evidence can be read by exact message identity, and initial-message offsets use one contract.
- Improved runtime recovery, send receipts and Task evidence reads, retaining the branch's execution-settlement fixes.

#### Changed

- Base prompts require source-data discovery, complete fact coverage, execution outcomes and acceptance of external changes.
- Added native-binary first-use checks: isolated credential-free roots create Work/Chat through real HTTP and verify persisted Sessions after restart. Embedded desktop backends and CLI packages share this check.
- Included AutomationBench Harbor adapters and acceptance records; these records are not new model-evaluation conclusions for this release.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/d1f974e58306ea3058e356192e2ffd2de910cafe) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/5b11c32e5b5e914cfda9979b12d67c6ed1170714...d1f974e58306ea3058e356192e2ffd2de910cafe).

## 0.0.64beta - 2026-09-11

### zh-CN

本版本汇集 `0.0.63-beta` 之后的运行时、授权与网站改进，继续使用 beta 更新通道。

#### 调整

- 初始工具列表直接暴露已授权且当前可执行的常规工具；专业扩展能力继续通过能力搜索发现，工具清单与实际授权保持一致。
- Provider（模型服务商）物理请求身份贯穿流式调用、错误记录与工作台诊断，便于追踪实际请求使用的模型。
- 网站新增中英文工作台入门指引、可下载示例、产品演示与标注为 PoC（Proof of Concept，概念验证）及 Under Construction 的论文 PDF。

#### 修复

- 修复 OAuth（开放授权）处理中活动交换的持久化与租约续期，以及设备码和浏览器授权的截止时间处理。
- 生命周期事务在读取状态前取得 SQLite 写入保留，覆盖调度、任务文件引用、完成结算及消息确认等共享路径。
- 统一文件、预览与项目目录的精确路径身份，修复 Windows 原子重命名与活动读取冲突，并等待异步日志写入完成。

#### 安全

- 将 `qs`、`svgo` 与 `@ai-sdk/provider-utils` 分别锁定到 `6.16.0`、`4.1.0` 与 `4.0.38`，采用上游对查询数组限额、SVG（Scalable Vector Graphics，可缩放矢量图形）清理及响应读取限额的修复；`@ai-sdk/provider` 同步到配套的 `3.0.14`，统一适配器错误类型。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/5b11c32e5b5e914cfda9979b12d67c6ed1170714) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/752d8b3d27dfc3a95ba7ef2956efd69250683fa7...5b11c32e5b5e914cfda9979b12d67c6ed1170714)。

### en-US

This beta-channel version combines runtime, authorization and website improvements after `0.0.63-beta`.

#### Changed

- Initial tool lists directly expose authorized, currently executable ordinary tools. Specialized extensions use capability search; declarations match actual grants.
- Physical Provider request identity follows streaming calls, errors and workspace diagnostics, making the actual requested model traceable.
- Added bilingual workspace guides, downloadable examples, product demos, and a paper PDF labeled Proof of Concept (PoC) and Under Construction.

#### Fixed

- Fixed persistence and lease renewal of active OAuth exchanges, and deadlines for device-code and browser authorization.
- Lifecycle transactions reserve SQLite writes before reading state across dispatch, Task file references, completion and message acknowledgement.
- Unified exact file/preview/project-directory identity, fixed Windows atomic-renaming conflicts with active reads, and waited for asynchronous logs to finish.

#### Security

- Pinned `qs`, `svgo` and `@ai-sdk/provider-utils` to `6.16.0`, `4.1.0` and `4.0.38` for upstream query-array limits, SVG sanitization and response-read limits. Matching `@ai-sdk/provider` `3.0.14` unifies adapter error types.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/5b11c32e5b5e914cfda9979b12d67c6ed1170714) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/752d8b3d27dfc3a95ba7ef2956efd69250683fa7...5b11c32e5b5e914cfda9979b12d67c6ed1170714).

## 0.0.63beta - 2026-09-07

### zh-CN

本版本替代已生成二进制但网站未完成激活的 `0.0.62-beta`。旧 tag 与 Release 保持不可变；本版本在新的 source identity 上重新执行完整原生矩阵、更新清单和网站发布。数据库继续只接受当前 pre-release schema epoch，不增加历史 migration、兼容 reader 或线上注册表绕行。

#### 修复

- 修复 Evolution Lab 内容变化后仍复用旧 package revision 的生成闭包：canonical generator 现在发布新的内部 revision，并同步 payload 与 revision registry；发布工作流在取得 tag/draft owner 前执行同一 fixed-point 检查，内容不同的 immutable revision 仍由网站数据库严格拒绝。
- 修复 Worktree population 失败及命名 stale reclaim 在持有自身目录 acquisition 时调用移除、因而把自己误判为 active owner 的收敛矛盾；唯一精确 acquisition 现在原子转换为 removal ownership，并在移除后继续保护同一创建区间，真实 peer acquisition 仍优先阻止删除。
- 修复 Task 创建与转储校验混用 root Session 逻辑目录、process binding 物理目录的问题，以及 macOS `/tmp` 与 `/private/tmp` 指向同一物理根时的 process-binding 冲突；接受快照、物理执行 authority 与后续 Project relocation 各自保持单一事实来源。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/752d8b3d27dfc3a95ba7ef2956efd69250683fa7) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/63b52453f233ba6b1eeeac6bd2eb8c7007c6af3a...752d8b3d27dfc3a95ba7ef2956efd69250683fa7)。

### en-US

This version replaces `0.0.62-beta`, whose binaries were generated but whose website was not activated. The old tag and Release remain immutable. A new source identity reruns the complete native matrix, update manifests and website publication. The database accepts only the current prerelease schema epoch, without historical migrations, compatibility readers or a live-Registry bypass.

#### Fixed

- Fixed Evolution Lab generation reusing old package revisions after content changed. The canonical generator publishes a new internal revision and synchronizes payload/Registry. Publication checks the same fixed point before tag/draft ownership; the website database still rejects different content under one immutable revision.
- Fixed failed worktree population and stale-name reclamation treating their own directory acquisition as a live owner during removal. Exact acquisitions atomically convert to removal ownership and continue protecting the same creation interval; real peers still prevent deletion.
- Fixed Task creation/dump validation mixing root Session logical directories with process-binding physical directories, and macOS `/tmp` versus `/private/tmp` bindings for the same physical root. Acceptance snapshots, physical execution authority and later Project relocation each retain one source of truth.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/752d8b3d27dfc3a95ba7ef2956efd69250683fa7) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/63b52453f233ba6b1eeeac6bd2eb8c7007c6af3a...752d8b3d27dfc3a95ba7ef2956efd69250683fa7).

## 0.0.62beta - 2026-09-06

### zh-CN

本版本在 `0.0.61-beta` 的不可变发布基础上同步最新源码，修复干净环境的发布前检查，并重新发布完整桌面端、命令行、更新清单和公开网站。数据库继续采用当前 pre-release schema epoch：不新增历史 migration 或兼容 reader，不兼容的旧数据库需要显式重置。

#### 调整

- 已知的精确能力引用可以直接分组 reveal；未知能力仍通过 Search-native 目录发现，所有授权、冻结输入和 receipt replay 约束保持不变。
- Light 专家团在不可变 package 内容中声明完整的调度、报告读取、完成、方法 Skill 与文件读取 locator；清单仍是唯一授权来源，提示词引用不会新增 grant。
- 发布工作流在原生矩阵编译前取得唯一 tag/draft owner，失败重跑只恢复同一 workflow-run/source 的发布身份，不会创建或接管另一运行的草稿。

#### 修复

- 修复 Dynamic 专家团内容与 revision 记录漂移，确保 canonical generator 在干净 runner 上保持零差异。
- 修复 Architect 与跨进程 workflow-node 测试夹具未建立真实 Task-root ingress、Orchestrator Tool occurrence 和 dispatch-lineage 顺序的问题，使 CI 验证当前数据库约束而不是旧的宽松夹具。
- 修复网站 package-tool 源码 export 解析、公开工具事实、下载页面缓存验证器和 immutable Squad 路径匹配；普通刷新会读取当前发布版本，同时内容寻址资源继续使用长期 immutable 缓存。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/63b52453f233ba6b1eeeac6bd2eb8c7007c6af3a) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/22ce8838a043c3cd8c0a0107ef5cee2aa238c059...63b52453f233ba6b1eeeac6bd2eb8c7007c6af3a)。

### en-US

This version updates source from immutable `0.0.61-beta`, fixes clean-environment release checks and republishes desktop/CLI packages, update manifests and the website. The database keeps the current prerelease schema epoch. No historical migration or compatibility reader is added; incompatible databases require explicit reset.

#### Changed

- Known exact capability references can be revealed in groups. Unknown capabilities use the search-native catalog, retaining authorization, frozen inputs and receipt replay.
- Light's immutable package declares full dispatch, report-read, completion, method-Skill and file-read locators. Its manifest is the sole grant source; prompt references do not add grants.
- Publication acquires unique tag/draft ownership before native compilation. Retries restore only the same workflow-run/source identity and cannot create or take over another run's draft.

#### Fixed

- Fixed Dynamic package-content/revision drift so canonical generation has no changes on clean runners.
- Fixed Architect and cross-process workflow-node fixtures lacking real Task-root ingress, orchestrator tool occurrences and dispatch-lineage ordering; CI checks current database constraints.
- Fixed website package-tool export parsing, public tool facts, download-page validators and immutable Squad-path matching. Normal refresh reads the current release while content-addressed resources retain long immutable caching.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/63b52453f233ba6b1eeeac6bd2eb8c7007c6af3a) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/22ce8838a043c3cd8c0a0107ef5cee2aa238c059...63b52453f233ba6b1eeeac6bd2eb8c7007c6af3a).

## 0.0.61beta - 2026-09-05

### zh-CN

这是承接此前未公开候选的版本，保留其功能并完成发布控制面的修复。

#### 修复

- 草稿发布从完整 Release inventory（发布清单）读取并校验唯一的工作流运行/源码归属；存在同一归属草稿时恢复它，刚创建的草稿采用有界可见性重试。
- 重跑同一发布继续使用既有身份，避免重复草稿和由此引起的安装包上传失败。

#### 调整

- 汇入 0.0.55beta 至 0.0.60beta 已实现的渲染安全、全局对话、Light 咨询、动态团队、运行时与调度改进；对应改动在各候选记录中分别说明。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/22ce8838a043c3cd8c0a0107ef5cee2aa238c059) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/988128d4e455c099f3959818645b551bfa35dbd9...22ce8838a043c3cd8c0a0107ef5cee2aa238c059)。

### en-US

This version carries forward unpublished candidates' functionality and fixes the release control plane.

#### Fixed

- Draft publication reads complete Release inventory and validates unique workflow-run/source ownership. Matching drafts are resumed, with bounded visibility retries for newly created drafts.
- Retries reuse the existing publication identity, preventing duplicate drafts and resulting upload failures.

#### Changed

- Includes rendering security, global Chat, Light consultation, Dynamic squads, runtime and dispatch improvements implemented in 0.0.55beta through 0.0.60beta, recorded separately in their candidate entries.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/22ce8838a043c3cd8c0a0107ef5cee2aa238c059) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/988128d4e455c099f3959818645b551bfa35dbd9...22ce8838a043c3cd8c0a0107ef5cee2aa238c059).

## 0.0.60beta - 2026-09-05

### zh-CN

这是未公开候选；当时原生矩阵完成，草稿可见性与重复记录问题阻断了后续发布。

#### 修复

- 将草稿发布归属查询改为可读取 draft（草稿）的完整发布清单，修复只面向公开 Release 的标签查询无法读取新草稿的问题。
- 原生产物继续绑定既有精确标签和源码，后续版本进一步修复草稿创建后的可见性与续跑。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/988128d4e455c099f3959818645b551bfa35dbd9) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/0a4d4180f9cbf8a9c27a8f3c67b72a7609ed466e...988128d4e455c099f3959818645b551bfa35dbd9)。

### en-US

This was an unpublished candidate. The native matrix completed, but draft visibility and duplicate records blocked later publication.

#### Fixed

- Draft ownership uses complete inventory including drafts, fixing public-Release-only tag lookups being unable to read new drafts.
- Native artifacts retain their existing exact tag/source binding; later versions further fix post-creation visibility and continuation.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/988128d4e455c099f3959818645b551bfa35dbd9) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/0a4d4180f9cbf8a9c27a8f3c67b72a7609ed466e...988128d4e455c099f3959818645b551bfa35dbd9).

## 0.0.59beta - 2026-09-05

### zh-CN

这是未公开候选，记录 0.0.58beta 之后的运行时与调度改动；发布汇总在读取新草稿时失败。

#### 调整

- Task、Mission、Session、等待与定时任务使用持久化执行轮次、精确请求归属和租约/结算记录处理接纳、唤醒、重试与恢复。
- 并行工作者的最终报告按明确消息集合批量读取；Light 咨询按分配的来源和工具预算组织调查与最终报告。

#### 修复

- 修复终态 Task 关闭尾部、等待信号、定时任务重试与信箱投递中的重复、遗漏和错误接管。
- 能力搜索公开有界覆盖范围，统一空筛选和已激活 Skill 引用的读取；Mission 完成核对精确证据与实际最终回复。

#### 性能

- 等待、定时与恢复查询采用索引和有界分页/批量处理，减少随定义和历史记录增长的重复读取。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/0a4d4180f9cbf8a9c27a8f3c67b72a7609ed466e) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/42e6d28c7cc565f2cbe00fbfb0ba1966db9eb67a...0a4d4180f9cbf8a9c27a8f3c67b72a7609ed466e)。

### en-US

This unpublished candidate records runtime/dispatch changes after 0.0.58beta. Release aggregation failed while reading the new draft.

#### Changed

- Tasks, Missions, Sessions, waits and schedules use durable execution rounds, exact request ownership and lease/settlement records for admission, wakes, retries and recovery.
- Parallel workers' final reports are read in batches by explicit message sets. Light consultations organize investigation and reporting within assigned source/tool budgets.

#### Fixed

- Fixed duplicate, missing and wrongly claimed terminal-Task shutdown tails, wait signals, schedule retries and mailbox delivery.
- Capability search exposes bounded coverage and unifies empty filters and active-Skill reads. Mission completion checks exact evidence and actual final replies.

#### Performance

- Wait, schedule and recovery queries use indexes and bounded paging/batching to reduce repeated reads as definitions and history grow.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/0a4d4180f9cbf8a9c27a8f3c67b72a7609ed466e) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/42e6d28c7cc565f2cbe00fbfb0ba1966db9eb67a...0a4d4180f9cbf8a9c27a8f3c67b72a7609ed466e).

## 0.0.58beta - 2026-08-29

### zh-CN

这是未公开候选，承接前一候选的架构与能力改进。

#### 新增

- 新增 Dynamic 动态专家团，按当前请求生成成员分工和工作流说明，供运行时组织工作。

#### 修复

- 原生 Overlay 打包选择工作区 source export condition（源码导出条件），修复干净 runner 无法解析 SDK、util 与 plugin 源码导出的问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/42e6d28c7cc565f2cbe00fbfb0ba1966db9eb67a) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/fc390c86cb18f4d7ba74b3e763070c7b81ef1361...42e6d28c7cc565f2cbe00fbfb0ba1966db9eb67a)。

### en-US

This unpublished candidate carries forward the previous candidate's architecture and capability improvements.

#### Added

- Added Dynamic squads that generate roles and workflow guidance for the current request, allowing the runtime to organize work.

#### Fixed

- Native Overlay packaging selects workspace source export conditions, fixing clean runners being unable to resolve SDK, util and plugin source exports.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/42e6d28c7cc565f2cbe00fbfb0ba1966db9eb67a) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/fc390c86cb18f4d7ba74b3e763070c7b81ef1361...42e6d28c7cc565f2cbe00fbfb0ba1966db9eb67a).

## 0.0.57beta - 2026-08-29

### zh-CN

#### 调整

- 将下一次原生打包候选统一为 0.0.57-beta，沿用 0.0.56beta 及其编号候选的产品功能和发布恢复改动。
- 本次版本提交集中在版本投影，没有单独增加产品功能；随后干净环境打包暴露的源码导出问题在 0.0.58beta 修复。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/fc390c86cb18f4d7ba74b3e763070c7b81ef1361) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/f55fef191afd74352611da0235938a011d6d7766...fc390c86cb18f4d7ba74b3e763070c7b81ef1361)。

### en-US

#### Changed

- Unified the next native-packaging candidate as 0.0.57-beta, retaining product and release-recovery changes from 0.0.56beta and its numbered candidates.
- This version commit updates version projections without separate product features. Source-export problems exposed by later clean packaging were fixed in 0.0.58beta.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/fc390c86cb18f4d7ba74b3e763070c7b81ef1361) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/f55fef191afd74352611da0235938a011d6d7766...fc390c86cb18f4d7ba74b3e763070c7b81ef1361).

## 0.0.56beta.1 - 2026-08-29

### zh-CN

#### 修复

- 改善 beta 发布的草稿与重跑处理，保留成功构建的产物并让失败阶段可恢复；更新相应版本与生成投影。
- 沿用 0.0.56beta 的功能基线，后续候选继续处理依赖与原生打包问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/f55fef191afd74352611da0235938a011d6d7766) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/8691c972d18486f8c5848b869b184d9c7e6395cb...f55fef191afd74352611da0235938a011d6d7766)。

### en-US

#### Fixed

- Improved beta drafts and retries, retaining successfully built artifacts and recovering failed stages; synchronized version and generated projections.
- Retained the 0.0.56beta feature baseline. Later candidates continued dependency/native-packaging repairs.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/f55fef191afd74352611da0235938a011d6d7766) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/8691c972d18486f8c5848b869b184d9c7e6395cb...f55fef191afd74352611da0235938a011d6d7766).

## 0.0.56beta - 2026-08-29

### zh-CN

这是集中整合架构与能力改进的候选版本；其改动随后进入后续公开版本。

#### 新增

- 新增全局 Chat，支持在项目任务之外开展持续对话；新增运行时 Skill Market 与 Inspect AI benchmark（评测）接入。
- 新增 Light 轻量咨询团队，用于只读咨询、证据调查、比较和规划。

#### 调整

- 统一 Task、Mission、Session、Provider、MCP、调度、持久化与桌面工作台的责任与组合边界，清理重复状态和废弃入口。
- 任务、需求、验收、产物与工具结果通过类型化事实和精确来源交接，专业能力按已授权的引用提供。

#### 修复

- 修复跨项目初始化和身份归属、原生 OpenAI 工具调用序列化、MCP 会话运行时归属，以及 Mission 验收和唤醒恢复的多个共享问题。
- 原生 SDK、util、plugin 和依赖投影与候选版本同步；安装预检使用实际打包输出。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/8691c972d18486f8c5848b869b184d9c7e6395cb) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/22832f8fb97df24a50c14145fc03bf995db54e42...8691c972d18486f8c5848b869b184d9c7e6395cb)。

### en-US

This candidate consolidates architecture and capability improvements subsequently included in public releases.

#### Added

- Added global Chat outside project Tasks, the runtime Skill Market and Inspect AI benchmark integration.
- Added Light for read-only consultation, evidence investigation, comparison and planning.

#### Changed

- Unified responsibility/composition boundaries for Task, Mission, Session, Provider, MCP, dispatch, persistence and desktop workspace, removing duplicate state and retired entries.
- Tasks, requirements, acceptance, artifacts and tool results exchange typed facts and exact sources; specialized capabilities use authorized references.

#### Fixed

- Fixed shared issues in cross-project initialization/ownership, native OpenAI tool-call serialization, MCP session runtime ownership and Mission acceptance/wake recovery.
- Synchronized native SDK, util, plugin and dependency projections with the candidate version; installation preflight checks actual packaged output.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/8691c972d18486f8c5848b869b184d9c7e6395cb) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/22832f8fb97df24a50c14145fc03bf995db54e42...8691c972d18486f8c5848b869b184d9c7e6395cb).

## 0.0.55beta - 2026-08-25

### zh-CN

#### 新增

- 官网新增可展开的长程 Mission 案例与协作关系图，呈现 DeBERTa CUDA 研究产物和 AutomationBench 的原始证据入口。

#### 安全

- 移除桌面渲染器暴露在 window 上的实时设置、应用与看板状态，以及明文服务密码和业务写入函数；生产代码改用类型化模块依赖。
- 清理依赖这些全局对象的调试入口，收紧渲染器可直接读写的业务边界。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/22832f8fb97df24a50c14145fc03bf995db54e42) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/b10c5ebc407b6fcefb93a44a27db6b162379c1ea...22832f8fb97df24a50c14145fc03bf995db54e42)。

### en-US

#### Added

- Added expandable long-horizon Mission cases and collaboration graphs on the website, showing DeBERTa CUDA research artifacts and original AutomationBench evidence entries.

#### Security

- Removed live settings, app/board state, plaintext service passwords and mutation functions exposed on the renderer's window. Production uses typed module dependencies.
- Removed debugging entries relying on those globals and tightened direct renderer read/write boundaries.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/22832f8fb97df24a50c14145fc03bf995db54e42) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/b10c5ebc407b6fcefb93a44a27db6b162379c1ea...22832f8fb97df24a50c14145fc03bf995db54e42).

## 0.0.54beta - 2026-08-25

### zh-CN

本版本为共享 LLM 流停滞恢复增加明确上限，并修复公开网站“页面显示新版、主按钮却未绑定精确新版安装包”的下载交互；桌面端、命令行二进制和网站使用同一份 `0.0.54-beta` 发布事实。

#### 调整

- LLM 首字节等待缩短为 90 秒；首字节或流式空闲超时各只重试一次，使同一停滞请求链在十分钟内以具名错误收敛，不再重复等待长超时。
- 网站下载菜单逐项显示架构、格式、当前版本和精确文件名；Windows 主按钮明确标出 EXE，避免与同架构 MSI 混淆。

#### 修复

- 修复首次标题生成在执行轮次开始后、主会话处理器启动前可能无限等待的问题；标题、项目记忆整理和提交信息生成现在统一使用共享的首字节、语义空闲与总时限契约。标题继承所属执行轮次的取消信号，项目记忆整理和提交信息生成继承各自调用方的取消信号。
- 修复浏览器不提供高熵架构提示时，Windows 主按钮仍停留在 GitHub Release 页面、却显示为直接下载的问题；当发布清单证明该平台只有一个架构时，按钮现在绑定清单排序的当前 EXE。
- 修复无法安全判定平台或架构时仍把 Release 链接包装成下载动作的问题；此时主按钮会展开当前版本的显式选择菜单。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/b10c5ebc407b6fcefb93a44a27db6b162379c1ea) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/23df4780d31336c97bfaaa2460e8747be70f0d7f...b10c5ebc407b6fcefb93a44a27db6b162379c1ea)。

### en-US

This version bounds shared stalled-LLM-stream recovery and fixes website downloads showing the new release without binding the primary button to its exact installer. Desktop, CLI and website use the same `0.0.54-beta` release facts.

#### Changed

- LLM first-byte waiting is 90 seconds. First-byte or streaming-idle timeouts retry once each, settling one stalled chain within ten minutes with a named error instead of repeated long waits.
- Download menus show architecture, format, current version and exact filename. Windows primary buttons explicitly say EXE to distinguish MSI on the same architecture.

#### Fixed

- Fixed first-title generation waiting indefinitely after execution began but before the main Session processor started. Titles, project-memory organization and commit messages share first-byte, semantic-idle and overall deadlines. Titles inherit execution cancellation; memory/commit generation inherit caller cancellation.
- Fixed Windows buttons pointing to GitHub Releases while appearing to download directly when high-entropy architecture hints were unavailable. If the manifest proves one platform architecture, the button binds the current EXE in manifest order.
- Fixed Release links being presented as downloads when platform/architecture could not be safely identified. The primary button then opens explicit current-version choices.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/b10c5ebc407b6fcefb93a44a27db6b162379c1ea) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/23df4780d31336c97bfaaa2460e8747be70f0d7f...b10c5ebc407b6fcefb93a44a27db6b162379c1ea).

## 0.0.53beta - 2026-08-24

### zh-CN

本版本修复长时间运行任务的唤醒、活动续期与恢复终态收敛，同时恢复桌面端右侧工作区、工作台重命名和工具详情交互，并同步发布桌面端、命令行二进制和公开网站。

#### 调整

- 延迟唤醒现在公开稳定的持久化结算事实；长时间 Tool 执行会根据真实流式输出和持久化进度续期，不再被固定的绝对暂停时限误判为失活。
- 临时 Provider 诊断在进入持久化日志和错误边界前统一脱敏，避免上游请求上下文被意外记录。

#### 修复

- 修复恢复执行的 Task occurrence 在子 Session 已终止后仍无法收敛父级终态的问题。
- 修复 Overlay 右侧 Dock 的切换与新增菜单交互、Work Ledger 双击重命名，以及工具披露需要点击两次才能展开的问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/23df4780d31336c97bfaaa2460e8747be70f0d7f) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/d2b6fef84c158f3e92479f15da3ecd6cb82facd1...23df4780d31336c97bfaaa2460e8747be70f0d7f)。

### en-US

This version fixes long-running Task wakes, activity renewal and recovery settlement, restores right workspace panels, workbench renaming and tool details, and publishes desktop/CLI packages and the website together.

#### Changed

- Deferred wakes expose stable durable settlement. Long tools renew activity from actual streaming output and persisted progress, avoiding fixed absolute pause limits incorrectly declaring them inactive.
- Temporary Provider diagnostics are redacted before persisted logs/errors to avoid recording upstream request context.

#### Fixed

- Fixed resumed Task occurrences failing to settle parent terminal state after child Sessions terminated.
- Fixed right Dock switching/add menus, Work Ledger double-click renaming and tool disclosures requiring two clicks.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/23df4780d31336c97bfaaa2460e8747be70f0d7f) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/d2b6fef84c158f3e92479f15da3ecd6cb82facd1...23df4780d31336c97bfaaa2460e8747be70f0d7f).

## 0.0.52beta - 2026-08-22

### zh-CN

本版本收敛专家团工作流的公开投影、交付结算与独立验收权威链路，并同步发布桌面端、命令行二进制和公开网站。

#### 调整

- 公开 Market 与双语架构文档现在投影 Base 的 2 条、Advanced 的 6 条当前工作流；注册表、生成目录与详情页使用同一份当前 package 事实。
- Base、Advanced 与生成专家团模板的独立验收改为从原始要求和有限权威来源重建 action matrix，并按实体、规则与实际效果逐行核对。

#### 修复

- 修复调度器在 Agent Session 已完成、但父级尚未收到终态投递时缺少持久化结算事实的问题；协议现在公开可复核的 Session delivery settlement。
- 修复验收链在接收交付声明时可能丢失权威来源和效果证据，导致后续接受判断无法证明原始要求的问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/d2b6fef84c158f3e92479f15da3ecd6cb82facd1) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/06ccca072ae3dac3522438628c8ef77176c74b93...d2b6fef84c158f3e92479f15da3ecd6cb82facd1)。

### en-US

This version aligns public squad-workflow projection, delivery settlement and independent acceptance authority, publishing desktop/CLI packages and the website together.

#### Changed

- Market and bilingual architecture docs project Base's two and Advanced's six current workflows. Registry, generated catalogs and details use the same current package facts.
- Independent acceptance for Base, Advanced and generated squad templates reconstructs action matrices from original requirements and bounded authorities and checks each entity, rule and actual effect.

#### Fixed

- Fixed missing durable settlement when an Agent Session completed but the parent had not received terminal delivery. The protocol exposes reviewable Session delivery settlement.
- Fixed lost authority/effect evidence while receiving delivery claims, which prevented later acceptance from proving original requirements.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/d2b6fef84c158f3e92479f15da3ecd6cb82facd1) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/06ccca072ae3dac3522438628c8ef77176c74b93...d2b6fef84c158f3e92479f15da3ecd6cb82facd1).

## 0.0.51beta - 2026-08-22

### zh-CN

本版本继续修复多 Agent Harness 的调度、工具分配和外部业务系统验收质量，并同步发布桌面端、命令行二进制和公开网站。

#### 调整

- Base 与 Advanced 会先把验收标准拆成稳定编号，并按真实 Tool 能力把规划、执行和独立验收交给对应 Agent；只读 Agent 不再接收本地客户端、命令或外部状态变更。
- 对由当前政策、流程、模板或历史记录决定的批量业务操作，执行 Agent 会先冻结有限权威来源清单，再建立逐实体、逐规则、逐效果的 action matrix；Tester 会从原始要求和当前权威源独立重建并逐行核对。
- 可移植 Expert Squad 模板同步采用有限来源闭包、同效果表示证明和独立验收契约，避免新生成的专家团重复旧缺陷。

#### 修复

- 修复同一编排 Turn 内先更新 Goal、随后并行 dispatch 时，后续 Tool 会因决策身份漂移而被拒绝的问题；重启恢复继续使用持久化的同一决策集合。
- 修复运行时 prompt 标签、Prompt composition 指纹和实际 Agent/Session 归因可能不一致，导致 Provider 调用证据无法稳定复核的问题。
- 修复 `squad-sdk` 当前包字节仍声明旧 revision，以及 revision digest 读取平台相关 checkout 换行符、使 Windows 与 Linux 对同一提交生成不同基线的问题；生成器现在与 package payload 共用 UTF‑8/LF 规范字节。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/06ccca072ae3dac3522438628c8ef77176c74b93) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/a7f173cb69b488b72448ef35e5a87745bc4f6503...06ccca072ae3dac3522438628c8ef77176c74b93)。

### en-US

This version continues multi-agent Harness dispatch/tool allocation and external-business acceptance improvements, publishing desktop/CLI packages and the website together.

#### Changed

- Base and Advanced assign stable requirement IDs and allocate planning, execution and independent acceptance according to actual tool capability. Read-only agents no longer receive local-client, command or external-mutation work.
- For bulk business operations governed by policies, processes, templates or history, execution freezes a bounded authority inventory and builds an entity/rule/effect action matrix. Testers reconstruct it independently from original requirements and current authorities and check every row.
- Portable squad templates use the same bounded sources, effect-equivalence proof and independent-acceptance contract to prevent newly generated squads repeating old defects.

#### Fixed

- Fixed updating a Goal then dispatching in parallel in one orchestration Turn causing later tools to be rejected for decision-identity drift. Restart recovery retains the same durable decision set.
- Fixed inconsistent runtime prompt labels, prompt-composition fingerprints and actual Agent/Session attribution making Provider evidence unstable.
- Fixed `squad-sdk` current package bytes declaring an old revision and revision digests depending on checkout line endings, yielding different Windows/Linux baselines. Generator and package payload use the same canonical UTF-8/LF bytes.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/06ccca072ae3dac3522438628c8ef77176c74b93) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/a7f173cb69b488b72448ef35e5a87745bc4f6503...06ccca072ae3dac3522438628c8ef77176c74b93).

## 0.0.50beta - 2026-08-21

### zh-CN

本版本修复多 Agent Harness 在外部业务系统交付中的 Skill 投影与独立验收链路，并同步发布桌面端、命令行二进制和公开网站。

#### 调整

- Advanced 对外部系统的变更统一绑定到 `planned-delivery` 工作流；执行变更的 Agent 不再用自己的交付物充当独立验收，Tester 会从原始要求和权威数据源重新观察结果。
- Base 同步明确：变更执行者发布的 Artifact 是交付声明，不是独立验收证据。

#### 修复

- 修复 `universal-build` 能解析 Expert Squad Skill、却不出现在 Skill mount matrix 中的双源问题；matrix 现在同时覆盖 scheduler-only 与 package-projected Agent，并标明能力由 package 还是 platform 提供。
- 修复 Advanced 外部系统任务可能直接派给通用 worker、绕过计划交付和独立测试的问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/a7f173cb69b488b72448ef35e5a87745bc4f6503) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/0a6c203a320e411b16aac804db164498a9a56b97...a7f173cb69b488b72448ef35e5a87745bc4f6503)。

### en-US

This version fixes multi-agent Harness Skill projection and independent acceptance for external-system deliveries, publishing desktop/CLI packages and the website together.

#### Changed

- Advanced binds external mutations to `planned-delivery`. Executors do not use their own artifacts as independent acceptance; testers observe outcomes again from original requirements and authoritative sources.
- Base likewise treats executor-published artifacts as delivery claims rather than independent acceptance evidence.

#### Fixed

- Fixed `universal-build` resolving Squad Skills without appearing in the Skill mount matrix. The matrix covers scheduler-only and package-projected agents and identifies package versus platform capabilities.
- Fixed Advanced external work being assigned directly to a generic worker, bypassing planned delivery and independent testing.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/a7f173cb69b488b72448ef35e5a87745bc4f6503) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/0a6c203a320e411b16aac804db164498a9a56b97...a7f173cb69b488b72448ef35e5a87745bc4f6503).

## 0.0.49beta - 2026-08-19

### zh-CN

本版本把公开站与 README 的主张收敛到长程任务与自进化上，并汇总自 `0.0.48beta` 发布以来的用户可见改动。

#### 新增

- 落地页新增三段：**长程工作在哪里断**（跑不彻底、结果不能核对、工作流永远不会变好，各自对应真实机制）、
  **专家团组合起来**（以「从调研资料到一篇可投的论文」为案例，6 支专家团 / 33 个具名角色，另附三组已集成组合）、
  **会修订自己的专家团**（反馈修订与度量式活动两条路径，以及「没有你的确认就不安装」的边界）。
- 新增三篇双语文档：`concepts/long-horizon`、`concepts/squad-composition`、`expert-squads/evolution`。
- 双语 README 同步换主张，并新增同样的三节内容。
- 专家团组合的支数与角色数改为构建期从已发布目录解析（`squad-compositions.generated.ts`），
  文案里不再出现手抄的计数。

#### 调整

- 落地页与 README 的定位从「开箱即用的多 Agent Harness」改为「面向长程任务的 Harness」。
- 内置工具数量按注册表更正为 43（此前 README 多处写作 42）。

#### 修复

- 修复 Work Ledger 行内固定项没有带上所属 Project。
- 修复 Release 标签打在派发时的分支头部而不是实际构建出的那个提交上。
- 修复 Mission 收不到自己已完成子任务的消息：两处解码用的 schema 要求存储层放在 SQL 列里的字段，
  判定永远不可能成立。
- 修复子 Agent 在多个界面里各出现一次：同一个会话的多轮执行收敛为一条记录，查找也不再返回最旧的那次。
- 修复重试被租约拖住：记录「500 毫秒后重试」却仍持有两分钟租约时，实际要等两分钟；租约现在可以提前到期。
- 修复 macOS 红绿灯按钮与窗口顶栏没有对齐。
- `artifact_publish` 的 JSON 解析错误改为报出行号、列号与出错处的原文摘录，不再报字节偏移
  —— CJK 载荷下字节偏移与作者能数的位置相差三倍。

#### 移除

- 删除无人引用的落地页文案模块 `packages/web/src/content/landing.ts`。

#### 性能

- Overlay 不再在每一个流式片段到达时重新推导整段会话。
- Overlay 启动包从 2.89 MB 降到 1.70 MB：七个 artifact 渲染器与代码编辑器改为按需加载。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/0a6c203a320e411b16aac804db164498a9a56b97) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/ffa867ae02f9d0a1b9f6ab4cafd0432f0f2a4f5d...0a6c203a320e411b16aac804db164498a9a56b97)。

### en-US

This version focuses public-site/README claims on long-horizon work and evolution and combines user-visible changes since `0.0.48beta`.

#### Added

- Added three landing sections: **Where long-horizon work breaks** (unfinished work, unverifiable results and unchanging workflows, each tied to an actual mechanism); **Compose Expert Squads** (from research to a submission-ready paper, six squads/33 named roles and three integrated compositions); and **Squads that revise themselves** (feedback and measured-campaign paths, with installation requiring your confirmation).
- Added bilingual `concepts/long-horizon`, `concepts/squad-composition` and `expert-squads/evolution` docs.
- Bilingual READMEs adopt the same positioning and three sections.
- Squad/role counts are derived at build time from the published catalog in `squad-compositions.generated.ts` instead of copied counts in prose.

#### Changed

- Landing/README positioning changed from an out-of-the-box multi-agent Harness to a Harness for long-horizon work.
- Corrected built-in tool counts to the Registry's 43, previously shown as 42 in several README passages.

#### Fixed

- Fixed pinned Work Ledger rows losing their Project.
- Fixed release tags using the branch head at dispatch instead of the actual built commit.
- Fixed Missions missing completed-child messages because two decoding schemas required fields stored separately in SQL columns and could never match.
- Fixed repeated agent entries across interfaces: multiple executions of one Session become one record, and lookup returns the current rather than oldest execution.
- Fixed retries retaining two-minute leases after recording a 500-millisecond retry; leases can expire earlier.
- Fixed macOS window controls misaligned with the titlebar.
- `artifact_publish` JSON errors show line, column and a source excerpt instead of byte offsets, which differ by a factor of three for CJK text.

#### Removed

- Removed the unreferenced landing-copy module `packages/web/src/content/landing.ts`.

#### Performance

- Overlay no longer rederives the entire conversation for every streamed fragment.
- Startup bundle size fell from 2.89 MB to 1.70 MB by loading seven artifact renderers and the code editor on demand.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/0a6c203a320e411b16aac804db164498a9a56b97) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/ffa867ae02f9d0a1b9f6ab4cafd0432f0f2a4f5d...0a6c203a320e411b16aac804db164498a9a56b97).

## 0.0.48beta - 2026-08-19

### zh-CN

本版本汇总自 `0.0.46beta` 发布以来的全部用户可见改动。`0.0.47beta` 发布过二进制，但没有单列条目，其改动一并计入本节。

#### 新增

- 落地页 hero 之下改为播放一段真实运行录屏：滚入视口才开始下载和播放，滚出即暂停，`prefers-reduced-motion` 下不自动播放，读者按过播放器后由读者说了算。它取代了原先二十张交付物截图的轮播。
- 专家团详情页可直接唤起桌面端安装（`opencorvus://expert-squad/install`），ZIP 下载降为次选路径；客户端仍会重新校验重定向、字节长度与 SHA-256，并要求显式作用域。
- Overlay 侧边栏可一键下载并安装更新，且只在确有可用更新时出现。
- Overlay 输入区的专家团选择器接入专家团市场：输入两个字符即可搜索未安装的专家团，并就地装入当前 Project。
- 进化面板可回到目标持有过的任意修订，反馈可直接修订清单。
- 编排器名册展示每个投影 worker 实际可调用的 Tool 集合。
- 关于面板写明作者与联系方式；README 与落地页 FAQ 说明运行时与桌面端都出自本仓库，底层没有第三方 agent 引擎。

#### 调整

- 通用公开 `/session` 面收紧为：Mission Session 只能经 Mission 授权访问。
- 桌面更新清单改为描述本次实际构建出的平台，不再因为缺少某个平台而拒绝整个 Release。
- 进化实验室的候选作者提示词补上「一次修订如何改变行为」，此前每次修订只会在既有指令旁追加一句对冲表述，导致两个对照臂无法区分。

#### 修复

- 修复 VS Code Dark 等主题下 K 线图渲染为空白：主题把颜色写成 `color-mix()`，图表库只认旧式语法，颜色改在边界处解析回 `rgba()`。
- 修复浅色主题下终端选中色丢失强调色（同一根因，同一处解析器）。
- 修复图表导出菜单常驻展开，恢复为点击展开。
- 修复 Mission Board 侧边栏行的悬浮提示与其它导航行样式不一致。
- 修复 Overlay 只从协议信封取回 Session 身份、丢掉 Task 身份，导致 `review.stream.*` 找不到可投影的 Task。
- 修复公开站页脚的访问统计：改为按页面访问计数，删除按浏览器 opt-in 的令牌、Cookie 与同意标记，不再存任何与读者相关的东西。
- 修复手动触发的 Release 把紧凑版本号（`0.0.48beta`）原样传给打包任务，导致十个平台全部以 `Invalid OPENCORVUS_VERSION` 失败。
- 修复落地页 hero 的第二段录制永远不会播放。
- 修复更新安装失败后卡在 `DESKTOP_UPDATE_NOT_DOWNLOADED`：宿主在两条失败路径上都归还已准备好的安装包，客户端重试将重新下载。
- 修复单个构建机停滞就丢弃全部九个已完成平台、整个 Release 无从重跑的问题。
- 修复打包的 Work Artifact 验收先把助手消息置为完成再追加 Tool Part，导致 CLI 归档任务的生命周期检查失败。
- 修复仓库工具文件放在专家团授权根目录下会让生成流程抛错。
- 修复原生命令种类枚举存在手抄副本。
- 修复两个内置专家团在已发布版本号下更换了工具字节，导致站点注册表导入失败。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/ffa867ae02f9d0a1b9f6ab4cafd0432f0f2a4f5d) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/10b548e8c35e0858b58292c0fa871c7d4f32fb53...ffa867ae02f9d0a1b9f6ab4cafd0432f0f2a4f5d)。

### en-US

This entry combines all user-visible changes since `0.0.46beta`. Version `0.0.47beta` published binaries without a separate entry at the time; its changes are included here.

#### Added

- Replaced the twenty-artifact screenshot carousel below the hero with an actual runtime recording. It downloads/plays only in view, pauses out of view, respects reduced motion and retains viewer playback choices.
- Squad details open desktop installation directly through `opencorvus://expert-squad/install`, with ZIP downloads secondary. Clients still verify redirects, byte length and SHA-256 and require explicit scope.
- Sidebar update download/install appears only when an update is available.
- Composer squad selection searches uninstalled market squads after two characters and installs into the current Project.
- Evolution can return to any revision previously held by its target and revise manifests through feedback.
- Orchestrator rosters show tools actually callable by each projected worker.
- About shows author/contact information; README/landing FAQs explain that the runtime and desktop come from this repository without a third-party agent engine underneath.

#### Changed

- Mission Sessions on the public `/session` surface require Mission authorization.
- Desktop manifests describe platforms actually built instead of rejecting a whole Release for a missing platform.
- Evolution candidate-author prompts explain how a revision changes behavior, correcting revisions that merely added hedging beside existing instructions and left comparison arms indistinguishable.

#### Fixed

- Fixed blank candlestick charts in themes such as VS Code Dark by resolving `color-mix()` colors to `rgba()` at the chart boundary.
- Fixed terminal selections losing accent colors in light themes through the same color resolver.
- Chart export menus expand on click rather than remaining open.
- Aligned Mission Board sidebar tooltips with other navigation rows.
- Fixed Overlay losing Task identity from protocol envelopes and preventing `review.stream.*` Task projection.
- Website footer statistics count page visits, removing browser opt-in tokens, cookies and consent markers and retaining no reader-specific data.
- Fixed manual releases passing compact versions such as `0.0.48beta` unchanged into packaging and all ten platforms failing with `Invalid OPENCORVUS_VERSION`.
- Fixed the second hero recording never playing.
- Fixed failed update installation remaining at `DESKTOP_UPDATE_NOT_DOWNLOADED`. Hosts return prepared installers on both failure paths; retry downloads again.
- Fixed one stalled builder discarding nine completed platforms and making the Release impossible to resume.
- Fixed packaged Work Artifact acceptance completing assistant messages before adding Tool Parts, causing CLI archive lifecycle checks to fail.
- Fixed repository tool files under squad-authorized roots making generation throw.
- Removed hand-copied native-command kind enumerations.
- Fixed two built-in squads changing tool bytes under published versions and breaking website Registry import.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/ffa867ae02f9d0a1b9f6ab4cafd0432f0f2a4f5d) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/10b548e8c35e0858b58292c0fa871c7d4f32fb53...ffa867ae02f9d0a1b9f6ab4cafd0432f0f2a4f5d).

## 0.0.47beta - 2026-08-19

### zh-CN

#### 新增

- 从输入栏的专家团选择器进入市场；专家团演化可查看已有版本，并通过反馈修订清单。

#### 调整

- 编排器获得当前工作者真实可调用能力的投影，完善验收、产物和审查阶段的交接。
- 当时的发布流程保留成功平台的文件，并在说明中列出缺失平台；完整矩阵要求在后续发布流程中继续收敛。

#### 修复

- 修复 Mission 与其 Task 的公开会话通信、验收助手执行收敛及运行时恢复。
- 对 Linux 打包依赖安装设置有界等待和镜像重试，避免单一依赖下载无限阻塞发布。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/10b548e8c35e0858b58292c0fa871c7d4f32fb53) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/9d41a3f3c02782e668efa7792014e0589db24d07...10b548e8c35e0858b58292c0fa871c7d4f32fb53)。

### en-US

#### Added

- Composer squad selection opens the market; evolution shows existing versions and revises manifests from feedback.

#### Changed

- Orchestrators receive workers' actual callable-capability projections, improving acceptance, artifact and review handoffs.
- Publication retained successful-platform files and listed missing platforms; later processes continued work toward a complete matrix.

#### Fixed

- Fixed public Session communication between Missions and Tasks, acceptance-assistant settlement and runtime recovery.
- Linux packaging dependencies use bounded waits and mirror retries rather than indefinitely blocking releases on one download.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/10b548e8c35e0858b58292c0fa871c7d4f32fb53) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/9d41a3f3c02782e668efa7792014e0589db24d07...10b548e8c35e0858b58292c0fa871c7d4f32fb53).

## 0.0.46beta - 2026-08-18

### zh-CN

#### 调整

- 官网收敛为落地页与专家团市场，统一双主题、布局和设计组件，并将旧入口重定向到当前位置。
- 恢复桌面更新入口与侧栏操作，统一模型搜索和 Provider 选择。

#### 修复

- 改善 Task 恢复、运行时故障和专家团演化的责任边界；修复上下文压缩与产物因果关系、工作树会话归属和共享数据库启动。
- 修复重复项目删除、Mission 唤醒来源投影及破坏性操作的交互处理。
- 修复任务流切换、启动页任务布局、子 agent 停靠区实时跟随，以及稀疏 K 线首次插入不可见的问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/9d41a3f3c02782e668efa7792014e0589db24d07) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/df953b97cc96c43dcff96114fb826176ea9bf2cd...9d41a3f3c02782e668efa7792014e0589db24d07)。

### en-US

#### Changed

- Consolidated the public site into landing and squad-market surfaces, unifying dual themes, layouts and design components and redirecting old entries.
- Restored desktop updates and sidebar actions and unified model search/Provider selection.

#### Fixed

- Improved responsibility boundaries for Task recovery, runtime faults and squad evolution. Fixed compaction/artifact causality, worktree Session ownership and shared database startup.
- Fixed repeated Project deletion, Mission wake-source projection and destructive-action interactions.
- Fixed Task-stream switching, start-page Task layout, agent-dock live following and invisible first insertion of sparse candlesticks.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/9d41a3f3c02782e668efa7792014e0589db24d07) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/df953b97cc96c43dcff96114fb826176ea9bf2cd...9d41a3f3c02782e668efa7792014e0589db24d07).

## 0.0.45beta - 2026-08-15

### zh-CN

#### 调整

- 执行状态以不可变运行事实为依据，统一任务决策、接纳、取消和关闭的责任边界。

#### 修复

- 修复 Task 根执行的多步骤回复、决策修正、并行接纳、无动作暂停与信箱重放的收敛。
- 修复 Task 向 Mission 发布、项目删除与数据库约束、权限继续执行中的故障处理。
- 网站部署等待实际就绪后再结算，避免服务尚未可用便报告部署完成。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/df953b97cc96c43dcff96114fb826176ea9bf2cd) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/f2d4e0dc0a4808972641eb43c65f3d9c77a7130e...df953b97cc96c43dcff96114fb826176ea9bf2cd)。

### en-US

#### Changed

- Execution state uses immutable runtime facts with unified decision, admission, cancellation and shutdown ownership.

#### Fixed

- Fixed settlement for multistep root replies, decision correction, parallel admission, pauses without actions and mailbox replay.
- Fixed Task-to-Mission publication, Project deletion/database constraints and faults during permission continuation.
- Website deployment waits for actual readiness before reporting completion.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/df953b97cc96c43dcff96114fb826176ea9bf2cd) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/f2d4e0dc0a4808972641eb43c65f3d9c77a7130e...df953b97cc96c43dcff96114fb826176ea9bf2cd).

## 0.0.44beta.1 - 2026-08-15

### zh-CN

#### 修复

- 隔离 OfficeCLI 的打包启动检查，修复原生包验收受宿主办公工具环境干扰的问题；检查仍针对实际随包运行时。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/f2d4e0dc0a4808972641eb43c65f3d9c77a7130e) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/9392dee6db6d9721dcbc174f80c5bc385883bb84...f2d4e0dc0a4808972641eb43c65f3d9c77a7130e)。

### en-US

#### Fixed

- Isolated OfficeCLI packaged startup checks from host office-tool environments while still checking the actual bundled runtime.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/f2d4e0dc0a4808972641eb43c65f3d9c77a7130e) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/9392dee6db6d9721dcbc174f80c5bc385883bb84...f2d4e0dc0a4808972641eb43c65f3d9c77a7130e).

## 0.0.44beta - 2026-08-15

### zh-CN

#### 调整

- 默认启用浏览器和电脑操作能力，实际调用仍受角色授权与操作权限约束。
- 会话显示当前公开提示词消息，便于检查模型获得的真实上下文。

#### 修复

- 修复已提交请求决策、取消、项目删除、Mission 关闭和记忆订阅的归属与结算。
- 引用文件保留在右侧停靠区，修复被替代的 Mission 发送请求和命令截止时间原因的展示。
- 原生归档按精确源码/产物身份完成，打包与单元检查采用各自清晰的执行边界。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/9392dee6db6d9721dcbc174f80c5bc385883bb84) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/5a0f972b1dde004b64572c877caa2f973de82062...9392dee6db6d9721dcbc174f80c5bc385883bb84)。

### en-US

#### Changed

- Browser/computer capabilities are enabled by default; actual calls remain subject to role grants and operation permissions.
- Sessions show current public prompt messages so actual model context can be inspected.

#### Fixed

- Fixed ownership/settlement of accepted-request decisions, cancellation, Project deletion, Mission closure and memory subscriptions.
- Referenced files remain in the right dock; fixed superseded Mission send requests and command deadline reasons.
- Native archives bind exact source/artifact identities, with clear independent packaging and unit-check execution boundaries.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/9392dee6db6d9721dcbc174f80c5bc385883bb84) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/5a0f972b1dde004b64572c877caa2f973de82062...9392dee6db6d9721dcbc174f80c5bc385883bb84).

## 0.0.43beta - 2026-08-14

### zh-CN

#### 新增

- 引入统一产物 Harness，连接类型化内容、快照、工具来源与独立验收；完善任务与 Mission 的证据交接。

#### 调整

- 统一 Mission、Task、调度投递、权限和项目记忆的持久化身份，减少重复控制状态。

#### 修复

- 修复任务执行轮次、Mission 关闭/恢复唤醒、进程归属、并发数据库初始化和精确请求重试。
- Task 与 Work Ledger 终态时间按一致事实投影；缺失或无法取得的验收证据得到明确结算。
- 修复 Windows 原生工具依赖与跨平台打包的多个阻塞，保留真实失败诊断。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/5a0f972b1dde004b64572c877caa2f973de82062) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/640984800e06cb368ac562284638a5c0fe05635e...5a0f972b1dde004b64572c877caa2f973de82062)。

### en-US

#### Added

- Added a unified artifact Harness connecting typed content, snapshots, tool sources and independent acceptance, improving Task/Mission evidence handoffs.

#### Changed

- Unified persisted Mission, Task, dispatch delivery, permission and project-memory identities, reducing duplicate control state.

#### Fixed

- Fixed execution rounds, Mission closure/recovery wakes, process ownership, concurrent database initialization and exact request retries.
- Task/Work Ledger terminal times project consistent facts; missing or unavailable acceptance evidence settles explicitly.
- Fixed several Windows native-tool and cross-platform packaging blockers while retaining actual failure diagnostics.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/5a0f972b1dde004b64572c877caa2f973de82062) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/640984800e06cb368ac562284638a5c0fe05635e...5a0f972b1dde004b64572c877caa2f973de82062).

## 0.0.42beta - 2026-08-12

### zh-CN

#### 新增

- 提供项目记忆与权限模式的界面入口；新增 Provider 用量看板和模型服务计量信息。
- 官网专家团 Registry（注册表）使用数据库发布，生成内容、精确版本与签名资源按同一份事实提供。
- Mission 创建可获得市场专家团建议，Provider 凭据输入得到明确提示。

#### 修复

- 统一权限、项目与记忆的责任边界，修复无执行方唤醒、定时运行回复结算及持久化唤醒竞争。
- 修复运行时存活、交付汇总、网站精确标签源码和发布检查；改善公开导航、品牌图标与下载入口。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/640984800e06cb368ac562284638a5c0fe05635e) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/9652cff4da8e45e547b4a85a5e4c93570cf1a10e...640984800e06cb368ac562284638a5c0fe05635e)。

### en-US

#### Added

- Added Project memory and permission-mode interfaces, Provider usage dashboards and model-service metering.
- The website squad Registry publishes through a database, serving generated content, exact versions and signed resources from the same facts.
- Mission creation receives market-squad suggestions and explicit Provider-credential guidance.

#### Fixed

- Unified permission, Project and memory ownership, fixing wakes without executors, scheduled-reply settlement and durable wake races.
- Fixed runtime liveness, delivery aggregation, exact-tag website source and release checks; improved navigation, brand icons and downloads.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/640984800e06cb368ac562284638a5c0fe05635e) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/9652cff4da8e45e547b4a85a5e4c93570cf1a10e...640984800e06cb368ac562284638a5c0fe05635e).

## 0.0.40beta - 2026-08-11

### zh-CN

#### 新增

- 扩充多个专业领域的专家团，覆盖业务、研究、工程和行业分析；完善自包含团队的创作与质量契约。
- 官网提供同步版本的下载页、外部 Agent 宿主说明和可选播放的 Mission 概念演示。

#### 调整

- 精简公开产品路径，改进响应布局、字体和导航；桌面端可复制有来源依据的诊断信息。

#### 修复

- 修复调度执行归属、持久恢复、提示词清理与 Windows 输出中断后的 Mission 继续执行。
- 任务标识更紧凑，仍保留精确持久化身份与可追溯关系。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/9652cff4da8e45e547b4a85a5e4c93570cf1a10e) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/6f8e5be59af0724b361afe31a3965955985b9128...9652cff4da8e45e547b4a85a5e4c93570cf1a10e)。

### en-US

#### Added

- Expanded professional squads for business, research, engineering and industry analysis and strengthened self-contained squad authoring/quality contracts.
- Added synchronized-version downloads, external-agent-host guidance and an optional Mission concept demo.

#### Changed

- Simplified public product paths and improved responsive layout, typography and navigation. Desktop can copy diagnostics backed by sources.

#### Fixed

- Fixed dispatch ownership, durable recovery, prompt cleanup and Mission continuation after Windows output interruption.
- Task identifiers are more compact while retaining exact persisted identities and traceable relationships.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/9652cff4da8e45e547b4a85a5e4c93570cf1a10e) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/6f8e5be59af0724b361afe31a3965955985b9128...9652cff4da8e45e547b4a85a5e4c93570cf1a10e).

## 0.0.39beta - 2026-08-10

### zh-CN

#### 新增

- 新增托管专家团市场与统一来源，扩展研究、办公及业务团队；网站研究来源持久化供后续引用与核对。

#### 修复

- 修复任务取消、项目刷新后的能力检查、运行时状态隔离和本地恢复打包。
- 调整专家团产物与研究路径契约，控制目录检索的上下文范围并修复有顺序要求的交付发布。

#### 移除

- 关闭当时不再使用的 LSP（Language Server Protocol，语言服务器协议）运行路径。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/6f8e5be59af0724b361afe31a3965955985b9128) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/2c86f25c1264b99eea8b4890fca7c357b1d78e48...6f8e5be59af0724b361afe31a3965955985b9128)。

### en-US

#### Added

- Added a hosted squad market with unified sources and more research, office and business squads. Website research sources persist for later citation/review.

#### Fixed

- Fixed cancellation, capability checks after Project refresh, runtime state isolation and local recovery packaging.
- Improved squad-artifact/research-path contracts, bounded directory-search context and corrected ordered delivery publication.

#### Removed

- Disabled the then-unused Language Server Protocol (LSP) runtime path.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/6f8e5be59af0724b361afe31a3965955985b9128) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/2c86f25c1264b99eea8b4890fca7c357b1d78e48...6f8e5be59af0724b361afe31a3965955985b9128).

## 0.0.38beta - 2026-08-09

### zh-CN

#### 新增

- 增加 Provider 错误凭据脱敏契约，防止 API Key 和 Bearer Token 进入诊断消息与响应正文。

#### 调整

- 将 workspace 的 Bun 类型依赖和独立决策站点的包管理器规范统一到 Bun `1.3.14`，重新生成依赖锁定结果并移除旧 Bun 类型 package。
- 退役旧 benchmark 执行树及其专用测试与 CI job，把仍在使用的浏览器停滞检测迁移到当前脚本路径，并保留 Host MCP（Model Context Protocol，模型上下文协议）的真实连接统计契约。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/2c86f25c1264b99eea8b4890fca7c357b1d78e48) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/3522bc534c9762a462fb51daacef5b788a1219a9...2c86f25c1264b99eea8b4890fca7c357b1d78e48)。

### en-US

#### Added

- Added Provider-error credential redaction to keep API keys and Bearer tokens out of diagnostics and response bodies.

#### Changed

- Aligned workspace Bun types and the standalone decision site's package-manager declaration with Bun `1.3.14`, regenerated locks and removed the old Bun-types package.
- Retired the old benchmark execution tree, dedicated tests and CI job. Moved remaining browser-stall detection to current scripts while retaining Host MCP actual-connection statistics.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/2c86f25c1264b99eea8b4890fca7c357b1d78e48) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/3522bc534c9762a462fb51daacef5b788a1219a9...2c86f25c1264b99eea8b4890fca7c357b1d78e48).

## 0.0.37beta - 2026-08-09

### zh-CN

#### 新增

- 增加签名桌面热更新通道，并由发布矩阵统一生成和发布跨平台更新清单。
- 建立根更新日志，并在发布流程和中英文 README 中提供唯一入口。

#### 调整

- 在中英文 README 顶部加入下载入口，直接指向按平台选择桌面安装包和命令行运行时的说明。

#### 修复

- 在共享启动流程中显式初始化原生 Task 进程模式，保持命令行与桌面打包运行一致。
- 打开模型选择框时刷新模型，进入 Providers 时刷新 Provider；刷新失败写入应用日志并保留界面可用性。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/3522bc534c9762a462fb51daacef5b788a1219a9) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/565ef8d79b048e4b30c13b633f7fa76b0f51a4fd...3522bc534c9762a462fb51daacef5b788a1219a9)。

### en-US

#### Added

- Added signed desktop updates with cross-platform manifests generated/published by the release matrix.
- Established the root changelog as the single release-process and bilingual-README entry.

#### Changed

- Added download links atop both READMEs, pointing to platform-specific desktop-installer/CLI-runtime guidance.

#### Fixed

- Shared startup explicitly initializes native Task process mode for consistent CLI/desktop behavior.
- Opening model selection refreshes models; entering Providers refreshes Providers. Failures enter app logs without disabling the UI.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/3522bc534c9762a462fb51daacef5b788a1219a9) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/565ef8d79b048e4b30c13b633f7fa76b0f51a4fd...3522bc534c9762a462fb51daacef5b788a1219a9).

## 0.0.36beta - 2026-08-08

### zh-CN

#### 修复

- 在严格 CSP（Content Security Policy，内容安全策略）下正确渲染 Vega 交互图表。
- 修复干净构建环境的测试准备与发布触发条件，统一候选版本投影。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/565ef8d79b048e4b30c13b633f7fa76b0f51a4fd) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/08381d24b36f5c743d5eb71144fe56ea92513caa...565ef8d79b048e4b30c13b633f7fa76b0f51a4fd)。

### en-US

#### Fixed

- Vega interactive charts render correctly under strict Content Security Policy (CSP).
- Fixed clean-build test preparation and release triggers and unified candidate-version projections.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/565ef8d79b048e4b30c13b633f7fa76b0f51a4fd) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/08381d24b36f5c743d5eb71144fe56ea92513caa...565ef8d79b048e4b30c13b633f7fa76b0f51a4fd).

## 0.0.35beta.4 - 2026-08-08

### zh-CN

#### 修复

- 按 SemVer（Semantic Versioning，语义化版本）正确标记 beta 预发布，避免候选版本被当成正式版本。
- 桌面、命令行与原生元数据统一使用本次编号候选。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/08381d24b36f5c743d5eb71144fe56ea92513caa) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/2d3ec81e426d5e40419cfe88fe6394a7410f7501...08381d24b36f5c743d5eb71144fe56ea92513caa)。

### en-US

#### Fixed

- Correctly marks beta prereleases under Semantic Versioning (SemVer) so candidates are not treated as stable releases.
- Desktop, CLI and native metadata use this same numbered candidate.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/08381d24b36f5c743d5eb71144fe56ea92513caa) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/2d3ec81e426d5e40419cfe88fe6394a7410f7501...08381d24b36f5c743d5eb71144fe56ea92513caa).

## 0.0.35beta.3 - 2026-08-08

### zh-CN

#### 修复

- Windows 归档验收从实际本地打包目录读取文件，修复校验时路径与目录归属不一致的问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/2d3ec81e426d5e40419cfe88fe6394a7410f7501) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/b1cedfa539eb5533c98acf2e3d51479173bb6060...2d3ec81e426d5e40419cfe88fe6394a7410f7501)。

### en-US

#### Fixed

- Windows archive acceptance reads actual local packaged files, fixing mismatched paths and directory ownership during validation.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/2d3ec81e426d5e40419cfe88fe6394a7410f7501) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/b1cedfa539eb5533c98acf2e3d51479173bb6060...2d3ec81e426d5e40419cfe88fe6394a7410f7501).

## 0.0.35beta.2 - 2026-08-08

### zh-CN

#### 修复

- Windows 原生包携带真实的 ripgrep 可执行文件，修复把错误内容当成搜索运行时打包的问题。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/b1cedfa539eb5533c98acf2e3d51479173bb6060) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/81fb867782966a14f2a5b9b94cd3007c2ff63c62...b1cedfa539eb5533c98acf2e3d51479173bb6060)。

### en-US

#### Fixed

- Windows native packages include the actual ripgrep executable rather than packaging incorrect content as the search runtime.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/b1cedfa539eb5533c98acf2e3d51479173bb6060) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/81fb867782966a14f2a5b9b94cd3007c2ff63c62...b1cedfa539eb5533c98acf2e3d51479173bb6060).

## 0.0.35beta.1 - 2026-08-08

### zh-CN

#### 修复

- 恢复桌面停止控制和排队活动展示，明确对话工具的执行授权，改善 Provider 取消后的运行结算。
- 原生消费者构建前先生成 SDK（Software Development Kit，软件开发工具包）；桌面与命令行平台矩阵携带已验证的 Bun 编译运行时。
- 修复 GitHub Actions 工作流与独立安装包分发，补齐 Hermes 和 OpenClaw 的 Skill 控制说明。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/81fb867782966a14f2a5b9b94cd3007c2ff63c62) · [本版提交记录](https://github.com/yangheng95/opencorvus/compare/65d0bfc983ca7ed301a83354f27e5cf5f1b19a19...81fb867782966a14f2a5b9b94cd3007c2ff63c62)。

### en-US

#### Fixed

- Restored desktop stopping/queued activity, clarified conversation-tool authorization and improved runtime settlement after Provider cancellation.
- Generates the SDK before native consumers build. Desktop/CLI matrices include the verified compiled Bun runtime.
- Fixed GitHub Actions workflows and standalone-installer distribution, and completed Hermes/OpenClaw Skill controls.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/81fb867782966a14f2a5b9b94cd3007c2ff63c62) · [Commits in this version](https://github.com/yangheng95/opencorvus/compare/65d0bfc983ca7ed301a83354f27e5cf5f1b19a19...81fb867782966a14f2a5b9b94cd3007c2ff63c62).

## 0.0.35beta - 2026-08-07

### zh-CN

本版本是历史记录的完整功能基线。以下集中说明当时仓库已有的产品能力；后续版本再逐项记录变化。实际运行取决于配置的模型、已安装工具、权限和持续在线的运行时。

#### 对话、长程任务与组织协作

- 提供桌面工作台、项目内对话与流式模型交互，可查看用户消息、agent 回复、工具调用和结果。
- Mission 把较大目标拆为责任明确的 Task，保留需求、决策、交互、上下文、依赖与交付记录；每个 Task 使用固定专家团和声明工作流。
- 独立工作可并行推进，依赖工作通过已验收的类型化产物交接；规划、实现、研究、测试与审阅可以组成同一交付链。
- Task 支持消息跟进、取消、重试、重新规划与恢复；周期性任务保留运行历史，后台运行依赖本地或托管服务持续在线。

#### 专家团、工作方法与演化

- 专家团把专业角色、指令、Skill、工具、MCP（Model Context Protocol，模型上下文协议）服务器与工作流封装为自包含能力包，可为项目选择、配置与安装。
- 已有编码、前端复刻/创新、审查调试、深度研究、股票研究、专家团创作与 Evolution Lab 等团队及相应方法；研究团队覆盖规划、来源、写作、知识整理与引文审阅，股票团队覆盖事实、基本面、估值、论点和报告。
- Squad SDK（Software Development Kit，软件开发工具包）支持创建、校验、版本化和安装自定义团队；算法及外部 agent 通过明确适配器、契约、证据和产物参与协作。
- Evolution Lab 提供候选团队修订、试验、观察、评价与反馈的工作方式；用户可审阅变更，试验结果和来源保留用于比较。
- Skill 可按角色与任务使用；支持与外部宿主、Hermes、OpenClaw 的既有 Skill 入口协作。

#### 模型、工具与实际执行

- 可连接多种 Provider（模型服务商）和模型，管理模型选择、服务配置与认证；兼容的 Provider 插件参与流式工具调用。
- 提供文件读取/写入/编辑、补丁、目录与代码搜索、命令执行、规划、待办、提问、等待和记忆等基础能力，工具执行受实际角色授权与权限约束。
- 实验性 LSP（Language Server Protocol，语言服务器协议）工具提供定义、引用、符号和调用层次查询；需要启用当时的实验开关、获得工具授权，并具备对应语言服务器。后续版本将这一路径退役。
- 浏览器能力覆盖页面操作、网页搜索/获取、截图与可观察的浏览器证据；Computer Use（电脑操作）连接宿主应用，供已授权角色执行桌面操作。
- 可执行本地代码和仓库工作，管理项目目录、Git 与隔离工作树；外部编码执行器可接入 Codex 和 Claude Code 等受支持工具。
- MCP 支持外部工具与交互应用，Agent Client Protocol（智能体客户端协议）和插件入口连接其他 agent 能力；未配置的执行器或集成须先满足实际环境条件。

#### 产物、编辑与可审阅交付

- 保存类型化、内容寻址产物及精确谱系、来源和验收证据；研究、规划、开发与独立审阅可以引用同一份可核对交付。
- 文件与目录可作为请求附件和产物引用；对话、Mission、Task 与右侧面板呈现相应上下文和交付内容。
- 工作台具备源文件编辑器与终端，以及 Markdown、HTML、PDF（Portable Document Format，便携式文档格式）、代码、图表、地图、关系图和交互应用等阅读表面。
- 提供 OfficeCLI 办公能力以及可编辑文档、表格、演示文稿的产物处理；表格、幻灯片、图表与图形可在相应交互组件中查看和操作。
- 独立验收可检查实现、运行时、视觉、来源与产物；缺少证据、需要权限或遇到真实阻塞时保留明确状态，交付记录可追溯各阶段贡献。

#### 持久化、记忆、权限与观察

- Task、需求、调度谱系、交互、产物、验收证据、Session 状态和项目知识持久化到本地 SQLite，支持重启后的运行读取与恢复。
- 项目/会话范围与全局记忆、偏好用于后续工作；上下文压缩和会话记录帮助长程任务保留必要信息。
- Question（问题）和 Permission（权限）支持人工回应，工具与外部操作按批准范围执行；操作者反馈可进入后续 Task 工作。
- 记录模型调用、工具活动、token（令牌）与费用统计，并提供日志、诊断、模型与 MCP 状态检查；这些观察用于追查实际执行。

#### 桌面、服务、频道与开发接入

- 提供 Tauri 原生桌面壳和本地网页工作台；仓库具备 Windows x64、macOS x64/ARM64、Linux x64/ARM64 的桌面与命令行打包入口，以及各平台安装格式说明。
- 无头 HTTP（Hypertext Transfer Protocol，超文本传输协议）API（Application Programming Interface，应用程序编程接口）管理 Task 生命周期，并通过 SSE（Server-Sent Events，服务器发送事件）提供进度流。
- 命令行提供服务启动、模型/认证、MCP、会话导入导出、统计、配置检查和 doctor 诊断；JavaScript SDK 与 GitHub Action 为开发及仓库自动化提供入口。
- Slack 网关可从话题串启动工作、同步进展、处理 allow/always/reject 权限回应并传递跟进消息；仓库还有 Telegram、Discord、飞书、WhatsApp、Google Chat、Microsoft Teams、Line、Matrix、Mattermost、Signal、企业微信和钉钉适配器，使用前需配置相应服务。
- 提供中英文说明、开发/构建/打包指引、配置与集成文档；项目以 MIT 许可证开放源码。

#### 版本边界

- 本记录描述 0.0.35beta 的源码能力基线，历史安装文件是否仍可下载以对应发布页面为准。后续新增的签名桌面更新、托管市场、全局 Chat、侧边对话和引用功能分别记录在其实际版本中。

#### 记录依据

- [版本源码](https://github.com/yangheng95/opencorvus/tree/65d0bfc983ca7ed301a83354f27e5cf5f1b19a19) · [初始中英文说明](https://github.com/yangheng95/opencorvus/blob/65d0bfc983ca7ed301a83354f27e5cf5f1b19a19/README.zh-CN.md)。

### en-US

This is the complete historical feature baseline. The following describes capabilities already present in this version; later entries record subsequent changes. Actual execution depends on configured models, installed tools, permissions and an online runtime.

#### Conversations, long-horizon work and collaboration

- Desktop workspace, project conversations and streamed model interactions display user messages, agent replies, tool calls and results.
- Missions divide larger goals into Tasks with explicit responsibility, retaining requirements, decisions, interactions, context, dependencies and delivery records. Each Task uses a fixed squad and declared workflow.
- Independent work proceeds in parallel; dependent work exchanges accepted typed artifacts. Planning, implementation, research, testing and review can form one delivery chain.
- Tasks support follow-ups, cancellation, retries, replanning and recovery. Recurring work retains history; background execution requires an online local or managed service.

#### Expert Squads, methods and evolution

- Squads package professional roles, instructions, Skills, tools, MCP servers and workflows as self-contained capabilities selected/configured/installed for projects.
- Existing squads cover coding, frontend replication/innovation, review/debugging, deep research, stock research, squad authoring and Evolution Lab. Research roles cover planning, sources, writing, knowledge organization and citation review; stock roles cover facts, fundamentals, valuation, theses and reports.
- Squad SDK supports creating, validating, versioning and installing custom squads. Algorithms/external agents participate through explicit adapters, contracts, evidence and artifacts.
- Evolution Lab provides candidate revisions, trials, observation, evaluation and feedback. Users review changes, and experiment results/sources remain for comparison.
- Skills are used by role/Task and integrate with existing external-host, Hermes and OpenClaw Skill entries.

#### Models, tools and execution

- Multiple Providers/models, model selection, service settings and authentication are supported. Compatible Provider plugins participate in streamed tool calls.
- File read/write/edit, patches, directory/code search, commands, planning, todos, questions, waiting and memory are subject to actual role grants and permission boundaries.
- Experimental LSP tools query definitions, references, symbols and call hierarchies, requiring the then-current experiment flag, grants and language servers. Later releases retired this path.
- Browser capabilities cover page actions, web search/fetching, screenshots and observable browser evidence. Computer Use connects host applications for authorized desktop actions.
- Local code/repository work manages directories, Git and isolated worktrees. External coding executors integrate supported tools such as Codex and Claude Code.
- MCP supports external tools/interactive apps, and Agent Client Protocol/plugin entries connect other agent capabilities. Unconfigured executors/integrations require their actual environment prerequisites.

#### Artifacts, editing and reviewable delivery

- Typed, content-addressed artifacts retain exact lineage, sources and acceptance evidence. Research, planning, development and independent review can cite the same verifiable delivery.
- Files/directories serve as request attachments and artifact references; conversations, Missions, Tasks and right panels show the corresponding context and outputs.
- The workspace includes a source editor and terminal, with Markdown, HTML, Portable Document Format (PDF), code, charts, maps, relationship graphs and interactive-app readers.
- OfficeCLI and editable document/spreadsheet/presentation artifact processing are available. Sheets, slides, charts and graphics can be viewed/operated in their components.
- Independent acceptance checks implementation, runtime, visuals, sources and artifacts. Missing evidence, required permissions and actual blockers retain explicit states; delivery records trace stage contributions.

#### Persistence, memory, permissions and observation

- Tasks, requirements, dispatch lineage, interactions, artifacts, acceptance evidence, Session state and project knowledge persist in local SQLite for reading/recovery after restart.
- Project/Session and global memory/preferences inform later work. Compaction and Session records retain information required for long-horizon work.
- Questions and Permissions support human responses; tools/external operations follow approved scope. Operator feedback can enter subsequent Task work.
- Model calls, tool activity, tokens and cost are recorded alongside logs, diagnostics and model/MCP checks to investigate actual execution.

#### Desktop, services, channels and developer integration

- Tauri desktop shell and local web workspace are available. The repository provides desktop/CLI packaging for Windows x64, macOS x64/ARM64 and Linux x64/ARM64, with platform-format guidance.
- Headless HTTP APIs manage Task lifecycle and provide progress through Server-Sent Events (SSE).
- CLI supports services, models/authentication, MCP, Session import/export, statistics, configuration checks and doctor diagnostics. JavaScript SDK and GitHub Actions support development/repository automation.
- Slack gateways start work from threads, synchronize progress, process allow/always/reject permission responses and send follow-ups. Adapters for Telegram, Discord, Feishu, WhatsApp, Google Chat, Microsoft Teams, Line, Matrix, Mattermost, Signal, WeCom and DingTalk require service configuration before use.
- English/Chinese guides cover development, builds, packaging, configuration and integrations. The project is open source under the MIT license.

#### Version boundary

- These notes describe the 0.0.35beta source capability baseline. Historical installer availability follows its release page. Signed desktop updates, hosted markets, global Chat, side conversations and references are recorded in the later versions that actually introduced them.
#### Record sources

- [Version source](https://github.com/yangheng95/opencorvus/tree/65d0bfc983ca7ed301a83354f27e5cf5f1b19a19) · [Original bilingual guide](https://github.com/yangheng95/opencorvus/blob/65d0bfc983ca7ed301a83354f27e5cf5f1b19a19/README.zh-CN.md).
