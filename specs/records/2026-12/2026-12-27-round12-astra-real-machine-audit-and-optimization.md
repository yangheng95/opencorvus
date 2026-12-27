# Round 12 Astra 实机深度审计与源码优化方案

- **日期**：2026-12-27
- **审计轮次**：Round 12（4 路独立只读 Astra 切片 `AQ` / `AR` / `AS` / `AT` + `AO-09` 可见 Chromium 实机补验）
- **审计基线与并发状态**：起始主线 `40e72f045`，回传汇总时推进至 `2733b19d1`；全部 **39 项**确认缺陷中，Overlay 全部 **16/16 项**与后端绝大多数根因文件均处于 `[CLEAN]` 状态；当前有 7 个后端文件正由并行任务持有（`provider/auth.ts`、`server/routes/{attachment,global-provider-routes,mission-skill,provider}.ts`、`server/routes/session/{lifecycle,messages}.ts`，其中并行差异已直接修复 `AR-03`），严格遵守零越界原则不触碰他人脏文件。
- **隔离审计端口**：`18431`（Slice AQ）、`18432`（Slice AR）、`18433`（Slice AS）、`18434`（Slice AT），全部已实证 `0 LISTENING`；本轮修复后可见 Chromium 实机视觉复核端口：`18435`。

---

## Recall（实施前完整上下文、证据与硬约束）

### 1. 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. 硬约束与共性横向审计（`AGENTS.md`）
1. **先读源码、横向审计并落盘方案，再改代码**：全部核心后端与 Overlay 根因文件及关键原始截图已由主 Agent 实读核验，方案落盘于 `specs/records/2026-12/` 后再实施。
2. **单一事实来源**：禁止 fallback、旧协议兼容层、双读写、影子状态、显式 `any` 或 TypeScript 抑制；严禁使用 `--no-verify`、rebase、force-push 或新增 UI 自动化测试。
3. **关键共性横向审计结论**：
   - **项目实例与任务控制面 AB-BA 永久死锁横向审计（`AR-01` P1）**：横向检索全仓全部 12 处 `reenterActiveInstance(` 调用点，发现两类截然不同的语义混用：
     - 真正脱离调用方租约的后台火忘入口（如 `task-root-ingress-delivery.ts:396`、`scheduler/event-service.ts:608`、`question/index.ts:347`、`session/background-wakeup.ts:58`、`memory/*`）必须使用 `reenterActiveInstance` 脱离即将关闭的调用方租约；
     - 而在同一项目已有活跃 serving 租约内被**同步 `await`** 的内层调用点——`engine/task-root-ingress-scan.ts:475`（`scanTaskControlPlane`）、`engine/host-recovery.ts:146`（`scanMissionExecution`）以及 `plugin/host/mount.ts:210`（`registerExtensionHostHookDispatcher`）——调用 `reenterActiveInstance` 会经 `runOutsideInstanceContext` 擦除 `leaseContext`，导致在 `runTeardownTurn` 挂起于 `entry.teardownParks` 时，外层租约等待内层完成、内层等待 `teardownParks` 排空，形成经典 AB-BA 永久死锁并拖垮 `POST /shutdown` 120 秒异常退出。将这三处同步内层重入统一收敛为保留 `leaseContext` 的 `Instance.tryProvideActive(...)`（复用其内置 `inheritedLease?.key === key` 快速路径，仍保持 `entry.initialized` 与 `assertContextHealthy` 校验，零新增双源）。
   - **HTTP 取消信号传播与销毁后复活横向审计（`AR-04` P2）**：横向检索全部 22 处 `Instance.provideProjectIdentity` 调用点与 `server/http-app.ts:230-238`。为 `Instance.provideProjectIdentity` 补齐可选 `signal?: AbortSignal`（透传至 `waitForIdentityAdmission` 与 `awaitWithAbort`），并在 `http-app.ts` 同步将 `c.req.raw.signal` 传入 `provideProjectIdentity` 与 `provide`，杜绝已取消客户端请求在 `POST /instance/dispose` 后立刻复活刚销毁的项目实例。
   - **Provider 原型链键查找与保留键移除横向审计（`AQ-01` P1 / `AQ-05` P2）**：横向审计 `provider/account-usage.ts`、`provider/provider-state.ts`、`provider/provider-catalog.ts`、`provider/operations.ts`、`provider/removal.ts` 与 `auth/index.ts`。对所有按 `providerID` 索引的普通对象字典（`STRATEGIES`、`state.database`、`state.providers`、`state.credentialSources`、`config.provider`、`ModelsDev.get()`）统一改用 `Object.hasOwn` / `Map` 安全查找，并在 `removeProvider()` 入口前置 `Auth.ProviderKeySchema`（拒绝 `__proto__`/`constructor`/`prototype` 保留键）抛出 400 `InvalidProviderKeyError`，统一覆盖 `/global/providers/:id` 与 `/provider/:id` 两条入口。（并行任务正在修改 `provider/auth.ts`、`global-provider-routes.ts`、`provider.ts`，不越界触碰。）
   - **配置替换错误与全局配置目录防误注册横向审计（`AQ-03` P1 / `AQ-04` P2）**：`ConfigPaths.substitute` 对未设置 `{env:VAR}` 改抛 `ConfigPaths.InvalidError`，并在 `server/routes/config.ts` 与 `server/routes/global.ts` 统一格式化 `Config.InvalidError`（`issues` 为空时保留 `error.data.message`）；在 `project/project-identity.ts` 的 `assertDirectoryIntegrity` 拒绝将 `Global.Path.config` 及其子目录注册为项目工作区（`DirectoryIntegrityError` 400），并在 `config/global-write.ts` 跳过已存在的误注册全局配置目录记录，避免旧库已被污染时永久阻断 `PATCH /global/config`。
   - **自动化调度目标资格统一收口横向审计（`AR-05` P2）**：在 `scheduler/automation/commands.ts`（创建/更新）与 `scheduler/automation/targets.ts` + `dispositions.ts`（运行期解析与兜底处置）统一校验会话目标不得为已归档会话（`time_archived != null`）或非可执行容器会话（`kind === "root"`），创建期拒绝（400/409）、运行期归档后优雅终止为终态 `target_deleted` 处置，杜绝对归档或根容器会话发起真实 Agent 轮次。
   - **Overlay 浮层层级、窄屏容器流与焦点回落横向审计（`AS-01..06` / `AT-01..10`）**：将 `RsiEvolutionBubbleHost` 整体门控在 Settings 与 `#rsiDock` 打开期间隐藏且降低 `z-index` 低于 `--ui-z-dialog`（`AT-01`），补齐 Gap 气泡布局与关闭按钮（`AT-08`）及键盘关闭焦点交接（`AT-09`）；统一修复窄屏（`410×720@125%`）下的 Artifact Space 检视器单栏下钻（`AS-01`）、Settings Channel / Providers / Memory 换行与最小宽度约束（`AT-02`/`AT-03`/`AT-04`）、`ConnectionBanner` 视口边界约束（`AT-07`）、`#rsiDock` 过期选择器 `> .conversation-workspace`（`AT-06`）、`SessionForkLineagePill` 与折叠 `RailNoticeTray` 窄屏排版（`AT-10`）；统一修复 Right Dock 徽章标签 0px 塌缩（`AS-02`）、FileEditor 对比弹窗关闭回焦（`AS-03`）、ArtifactSpace 单选按钮 Esc 穿透（`AS-04`）、ChangesPanel 建分支失败关闭菜单并回焦（`AS-05`）、`FloatingStatusHud` 无名 dialog 补全已有本地化 `aria-label`（`AS-06`）以及 RSI Dock 从 Missions/Space 关闭时的可见触发器回焦（`AT-05`）。
4. **验证标准**：
   - 后端改动编写聚焦正向契约测试，禁止负向断言测试；
   - 严禁新增、修改或运行任何 UI 自动化测试；
   - Overlay 16/16 项 UI 改动必须在独立端口 `18435` 启动真实服务与可见 Chromium（`headless: false`，Node.js Playwright），并由主 Agent 逐张通过 `read_file` 人工视觉复核确认后再提交，结束后确认 `18431–18435` 全部 `0 LISTENING`。

### 3. 四路 Astra 实机只读审计取证摘要

| 切片 | 审计规模与取证报告 | 隔离清理 | 确认缺陷 |
|---|---|---|---|
| **Slice AQ**（`18431`） | 431 HTTP、10 CLI、6 SQLite、1 次冷重启（[aq/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r12-astra/aq/report.md)） | `18431=0` | **12 项**（P1 × 3、P2 × 7、P3 × 2） |
| **Slice AR**（`18432`） | 677 HTTP/SSE、54 CLI、2 轮 SQLite、2 次冷重启（[ar/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r12-astra/ar/report.md)） | `18432=0` | **11 项**（P1 × 3、P2 × 6、P3 × 2） |
| **Slice AS**（`18433`） | 可见 Chromium 72 张截图（中英双语、1440/1024/410px，[as/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r12-astra/as/report.md)） + **`AO-09` 实机复验 PASS** | `18433=0` | **6 项**（P1 × 1、P2 × 5），6/6 `[CLEAN]` |
| **Slice AT**（`18434`） | 可见 Chromium 85 张截图（中英双语、1440/1280/410px@125%，[at/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r12-astra/at/report.md)） | `18434=0` | **10 项**（P1 × 4、P2 × 5、P3 × 1），10/10 `[CLEAN]` |

> 主 Agent 已通过 `read_file` 人工复核 10 张关键原始证据截图：`as/shots/{52_en_dark_410_100_space_overlap,56_en_dark_1440_dock_tab_label_collapsed,59_en_dark_1440_create_branch_error_settled}.png` 与 `at/shots/{p3-04-en-dark-410-125pct-settings-channel,p3-04-en-dark-410-125pct-settings-providers,p3-04-en-dark-410-125pct-settings-memory,p2-25-en-dark-410-125pct-connection-banner,p2-20-zh-light-410-125pct-rsi-dock,p2-18-zh-light-410-100pct-fork-child,p2-22-zh-light-410-125pct-settings-channel}.png`。

---

## 分阶段实施与并发零碰撞矩阵

### Phase A：后端核心执行 / 配置 / 扩展 / 终端 / 调度（零碰撞 `[CLEAN]` 文件）

| 编号 | 级别 | 涉及干净文件 | 根因修复设计 |
|---|---|---|---|
| `AR-01` | P1 | `engine/task-root-ingress-scan.ts`、`engine/host-recovery.ts`、`plugin/host/mount.ts` | 同步内层扫描/钩子重入改用保留 `leaseContext` 的 `Instance.tryProvideActive`，避免剥离已有租约导致与 `runTeardownTurn` 形成 AB-BA 永久死锁 |
| `AR-02` | P1 | `system-terminal/index.ts` | 修复 Windows `buildCommand` 三处引号 bug：交互 `start` 补齐 `windowsVerbatimArguments: true` 与外层引号、外部 `cmd.exe /s` 包裹外层引号、外部 `powershell.exe` 移除 `windowsVerbatimArguments: true` 防止剥离内嵌双引号 |
| `AQ-01` | P1 | `provider/account-usage.ts`、`provider/provider-state.ts`、`provider/provider-catalog.ts`、`provider/operations.ts` | 所有按 `providerID` 索引查找改用 `Object.hasOwn` / `Map` 杜绝 `toString`/`constructor`/`__proto__` 原型链崩溃（`provider/auth.ts` 与两处路由由并行任务持有，暂不越界） |
| `AQ-02` | P1 | `expert-squad/configuration.ts`、`expert-squad/manager/uninstall.ts`、`server/routes/squad-updates.ts` | `ExpertSquadConfigurationStore` 新增跨进程加锁 `remove(identity)`，在 `uninstallPackage` 卸载完成后精确清除该 `(scope, projectID, namespace, id)` 密钥与配置项，杜绝重装静默复活 |
| `AQ-03` | P1 | `config/paths.ts`、`server/routes/config.ts`、`server/routes/global.ts` | 未设 `{env:VAR}` 改抛 `ConfigPaths.InvalidError`；`PATCH /config` 与 `PATCH /global/config` 统一在 `issues` 为空时保留 `error.data.message`，消除 500 与空 `"config: "`/`"global config: "` |
| `AQ-04` | P2 | `project/project-contracts.ts`、`project/project-identity.ts`、`config/global-write.ts` | `assertDirectoryIntegrity` 拒绝将 `Global.Path.config` 及其子目录作为项目工作区（400 `ProjectDirectoryIntegrityError`）；`globalProjectDirectories` 防御跳过指向全局配置目录的历史脏记录 |
| `AQ-05` | P2 | `provider/removal.ts`、`server/error-handler.ts` | `removeProvider` 入口前置校验 `Auth.ProviderKeySchema`（拒绝保留键并抛 400 `InvalidProviderKeyError`），不先改配置也不再返回矛盾 `committed_with_residue`/`committed` |
| `AQ-06` | P2 | `auth/index.ts` | 为 `Auth.External.methodID` 与 `Auth.WellKnown.{key,token}` 补齐非空白与 `notRedactedSentinel` 约束 |
| `AQ-07` | P2 | `mission-skill/roots.ts`、`server/error-handler.ts` | 新增结构化 `MissionSkillRoots.RootError`（映射 400），捕获重叠根与 `EEXIST`/`ENOTDIR` 文件碰撞，替代未捕获 500 |
| `AQ-08` | P2 | `expert-squad/package-archive-input.ts` | 严格校验 RFC 4648 base64 语法，并拒绝携带 Unix 符号链接/特殊文件模式位（`0o120000` 等）的 ZIP 条目 |
| `AQ-09` | P2 | `server/routes/squad-route-operations.ts`、`squad-archives.ts`、`squad-updates.ts` | `assertEmptyJsonBody` 无论 `Content-Type` 均检查原始请求体（拒绝任意非空/非 `{}` 载荷）并按调用操作名返回准确错误提示 |
| `AQ-10` | P2 | `continuous-goal/schema.ts` | 为 `requestID`、`goalID`、`expectedRevision` 与 `owner.id` 补齐 `.regex(/\S/).trim().min(1)` 约束 |
| `AQ-11` | P3 | `packages/transport-protocol/src/attachment-resource.ts` | 严格收紧 `AttachmentDownloadFilenameSchema` 拒绝纯空白、路径分隔符 `/`/`\`、控制字符及 `.`/`..`（`server/routes/attachment.ts` 暂由并行任务持有，上传侧不越界） |
| `AQ-12` | P3 | `server/routes/documentation.ts`、`server/routes/squad-updates.ts` | OpenAPI `info.version` 改从 `packages/opencorvus/package.json` 权威版本读取；修正 `install-payload` 过期描述（`session_share` 退表因并行存在 `v32` 迁移草案，本轮不并发抢号） |
| `AR-04` | P2 | `project/instance-api.ts`、`project/instance-admission.ts`、`server/http-app.ts` | `provideProjectIdentity` 支持 `signal?: AbortSignal` 并透传至等待队列，`http-app.ts` 将 `c.req.raw.signal` 传入 `provideProjectIdentity` 与 `provide` |
| `AR-05` | P2 | `scheduler/automation/{commands,targets,dispositions}.ts` | 统一拒绝已归档与 `kind === "root"` 会话作为自动化目标（创建/更新校验 + 运行期目标与终态处置收口） |
| `AR-06` | P2 | `session/fork-session.ts` | 在 `fork` 元数据记录并比对 `requestedTitle` 重放意图，标题冲突返回 409 `SessionForkReplayConflictError` |
| `AR-07` | P2 | `pty/index.ts`、`server/routes/pty.ts`、`server/routes/terminal.ts` | `Pty.create` 透传上游 `NamedError`（如 409 `NonCanonicalConfigFileError`），路由放行 `Pty.CreateFailedError` 至统一错误处理器，并在 OpenAPI 补齐 409 响应 |
| `AR-08` | P2 | `server/routes/work-ledger.ts` | `/selection/:kind/:id` 移除冗余必填 `?directory=` 查询校验改用 `Instance.directory`，兼容 `x-opencorvus-directory` 请求头 |
| `AR-09` | P2 | `memory/global-user-memory-facts.ts` | `globalDocumentContent`/`globalNoteContent` 拒绝 NUL 等非法控制字符；`addNote` 拒绝脱敏后仅剩空白或 `<redacted>` 的空语义笔记 |
| `AR-10` | P3 | `cli/cmd/debug/ripgrep.ts` | 真正执行 `--query` 路径过滤并正确处理 `--limit`（支持 `0` 且校验非负整数） |
| `AR-11` | P3 | `cli/network.ts`、`pty/index.ts`、`server/routes/pty.ts` | `resolveNetworkOptions` 同步校验 `0..65535` 整数端口；`Pty.Input` 增补 `.strict()`；`PUT /pty/{ptyID}` 显式声明 `required: true`（注：`SessionArchiveTimestamp` 依据 `test/server/side-chat.test.ts:84` 既有契约显式测试 `time: { archived: 0 }` 而保持 `.nonnegative()`；`session/lifecycle.ts` 由并行任务持有，不越界） |
| *并行协同* | P1 | `server/routes/session/messages.ts`（`AR-03`）、`provider/auth.ts`（`AQ-01` 子集） | `AR-03` 已在当前并行未提交修改中将 `sessionID` 替换为 `Identifier.schema("session")`；本轮严格不越界修改他人脏文件 |

### Phase B：Overlay 工作台与设置 UI 根因修复（全部 16/16 项零碰撞 `[CLEAN]`，零修改脏 `i18n/*.json`）

| 编号 | 级别 | 涉及干净文件 | 根因修复设计 |
|---|---|---|---|
| `AS-01` | P1 | `styles/surfaces/artifact-space.css` | `@container artifact-space (max-width: 560px)` 下 `[data-inspector-open="true"]` 切换为单栏检视器下钻并收紧 `.artifact-space__grid` 轨道为 `minmax(min(100%, calc(244px * var(--ui-scale))), 1fr)` |
| `AS-02` | P2 | `styles/surfaces/workspace.05-dock-tabs.css`、`components/right-dock/controller.ts` | 带文本徽章的 tab shell 增大 `min-width`，`reflow()` 逐个读取每个 tab 的计算 `minWidth`，杜绝 0px 标签塌缩 |
| `AS-03` | P2 | `components/FileEditorPane.comparison.tsx` | 移除 `adoptedComparisonGeneration` 门控，任何方式关闭对比弹窗均稳定回焦 `file-editor-leave-cancel` 或 `file-editor-more` |
| `AS-04` | P2 | `components/ArtifactSpace.tsx` | 收窄 Esc 排除选择器，仅排除文本输入型 `input`，放行 `SegmentedControl` 单选按钮 Esc 关闭检视器 |
| `AS-05` | P2 | `components/ChangesPanel.tsx` | 创建分支失败时关闭 `branchMenuOpen` 并回焦 `branchTriggerRef`，让面板错误横幅完整露出且焦点不落 `BODY` |
| `AS-06` | P2 | `components/FloatingStatusHud.tsx` | 复用现有 `floating_hud.*` 键为 Usage 与 Context 弹层补齐 `aria-label` |
| `AT-01` | P1 | `components/RsiEvolutionBubbleHost.tsx`、`styles/surfaces/settings.13-gateway.css` | Settings 或 `#rsiDock` 打开时整体隐藏 `.rsi-evolution-bubble-stack`，并将层级降至 `calc(var(--ui-z-dialog) - 1)` 杜绝遮挡弹窗与拦截点击 |
| `AT-02` | P1 | `styles/surfaces/settings.04-extensions-channels.css` | `.channel-row-actions` 改为 `flex: 0 1 auto; min-width: 0; max-width: 100%` 且窄屏左对齐折行，消除 54 按钮裁切 |
| `AT-03` | P1 | `styles/surfaces/settings.09-providers.css` | `.provider-search` 最小宽改用 `min(100%, calc(200px * var(--ui-scale)))`，`.provider-head-actions` 允许 `max-width: 100%` 折行，消除工具栏 `+270px` 溢出 |
| `AT-04` | P1 | `styles/surfaces/settings.03-memory-knowledge.css` | `.memory-global-note-form` 开启 `flex-wrap: wrap` 并为 `.oc-text-field` 设置最小折行基准 `flex: 1 1 min(100%, calc(180px * var(--ui-scale)))`，根治 28px 塌缩 |
| `AT-05` | P2 | `app/overlay-state.tsx` | 关闭 RSI 停靠栏时按可见/连通/非 inert 顺序选取触发器（`chat-header-rsi-dock-toggle` -> `work-ledger-rsi`），修复 Missions/Space 下焦点掉 `BODY` |
| `AT-06` | P2 | `styles/surfaces/workspace.05-dock-tabs.css` | 修正窄屏规则 `> .chat` 为 `> .conversation-workspace`，消除 `#rsiDock` 后方 41 个隐匿可 Tab 控件与头部裁切 |
| `AT-07` | P2 | `styles/surfaces/conn-banner.css` | 为 `.conn-banner` 添加 `max-width: calc(100vw - 2 * var(--ui-gap-md))`、弹性文本与窄屏折行，消除左右裁切 |
| `AT-08` | P2 | `components/RsiEvolutionBubbleHost.tsx` | 用 `.rsi-evolution-bubble-head`（含 `.rsi-evolution-bubble-badges` 与右上角关闭按钮）、独立粗体 `.rsi-evolution-bubble-title` 及 `.rsi-evolution-bubble-actions` 规范化 Gap 气泡结构，并复用 `common.close` 调用 `acknowledgeGap()` |
| `AT-09` | P2 | `components/RsiBubbleCards.tsx`、`components/RsiEvolutionBubbleHost.tsx` | 将键盘关闭气泡后的焦点交接下沉至 SolidJS 真实卸载时机（`onCleanup` 与响应式 `rsiInbox().gap` 卸载监听复用单一 `restoreBubbleDismissFocus`），修复 `dismissRsiEvents`/`acknowledgeGap` 异步 IndexedDB 写入导致的卸载前早退，卸载后焦点平滑交接至同栈下一控件或可见 RSI 触发器 |
| `AT-10` | P3 | `styles/surfaces/header.css`、`styles/surfaces/conn-banner.css` | 窄屏 `<= 520px` 隐藏 `SessionForkLineagePill` 文字片段保留 `28px` 图标胶囊；折叠 `RailNoticeTray` 窄屏转纵向圆角卡片，并为 `.rsi-dock[data-open="true"]` 补齐 `88px` 底部留白 |
| *视觉复核增补* | P2 | `styles/primitives/feedback.css` | 在 `18435` 窄屏 `410×720@125%` 实机截图中发现 `.oc-feedback` 缺少 `flex-wrap: wrap` 与 `min-inline-size`，导致未选项目提示文字被右侧按钮挤压至每行 2 字符；补充 `flex-wrap: wrap` 与 `min-inline-size: min(100%, calc(160px * var(--ui-scale)))` 后彻底消除挤压且不改变桌面端单行排布 |

---

## 验证与交付账本

### 1. 交付提交记录
- **Phase A 后端根因修复 + 工具链补丁 + 正向契约测试**：[`12fdd9bd4`](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/harness-round12-aq-ar-astra-remediation.test.ts)（`44 files changed, 795 insertions(+), 108 deletions(-)`）
  - 覆盖 22/23 项后端缺陷中的干净根因文件（`AQ-01..12`、`AR-01..02`、`AR-04..11`；并行协同保留未触碰：`AR-03` `server/routes/session/messages.ts` 已被并行修改收口、`AQ-01` 剩余 3 个并行持有文件 `provider/auth.ts`/`global-provider-routes.ts`/`provider.ts`、`AQ-11` 上传侧 `server/routes/attachment.ts`、`AQ-12` `session_share` 退表让位并行 `v32` 迁移、`AR-11` `server/routes/session/lifecycle.ts`）。
  - 同步根治工具链 P0 补丁错位：`patches/rrule@2.8.1.patch` 第 592 行 hunk 偏移修正（`+3453` → `+3465`），消除 `Invalid UNTIL value: FREQ=DAILY`。
- **Phase B Overlay 全量 16/16 UI 缺陷修复 + `.oc-feedback` 窄屏折行修复**：`011e5346d`（`17 files changed, 263 insertions(+), 66 deletions(-)`）
  - 全量覆盖 `AS-01..06`、`AT-01..10` 与 `feedback.css` 窄屏折行修复（含复核期间解锁为 `[CLEAN]` 的 `FloatingStatusHud.tsx` `AS-06` 与 `overlay-state.tsx` `AT-05`），零修改并行持有的 `i18n/*.json`。
- **OpenAPI / TypeScript SDK / 双语 `api.mdx` 一致性核验**：
  - 在隔离的 `HEAD` 快照中重跑 `packages/sdk/js/script/build.ts` 与 `packages/opencorvus/script/docs/render-api-md.ts`，确认与主线已同步版本（`479f719b9` / `e7b7dfc0e`）字节级一致（`0` 差异）。

### 2. 自动化正向契约测试与静态检查证据
- `bun test --cwd packages/opencorvus test/harness-round12-aq-ar-astra-remediation.test.ts test/harness-round10-ai-aj-astra-remediation.test.ts test/automation-fire-times.test.ts test/round37-terminal-env-bus-skilllock.test.ts --timeout 60000`：**22 pass / 0 fail（165 expect()）**
- `bun test --cwd packages/opencorvus test/cli/network-options.test.ts`：**5 pass / 0 fail**
- `bun run --cwd packages/transport-protocol typecheck`：**PASS（0 errors）**
- `bun run ./packages/opencorvus/script/check/module-topology.ts --working-tree`：**PASS（2090 modules, 12169 static edges, 0 static cycles, 0 server cycles）**
- `bun run check:package-topology`：**PASS（10 workspace packages, 0 cycles）**
- `bun run --cwd packages/opencorvus check:control-lease-owners`：**PASS（21 owners, 23 acquire sites）**
- `bun run --cwd packages/overlay check:i18n`：**PASS（2 locales, 5987 top-level keys）**
- `bun run --cwd packages/overlay check:css-tokens`：**PASS（15152 references, 288 acyclic global tokens, 138 stylesheets）**
- `bun run --cwd packages/overlay typecheck` & `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：**PASS**
- `bun run api:routes-check --treeish HEAD`：**PASS（7 rules, 70 files, 14 streams）**
- `bun run docs:check --treeish HEAD`：**PASS（483 ops, 29 groups）**
- `bun ./packages/opencorvus/script/generate-website-boundary.ts --check`：**PASS（86 declarations, 11 runtime exports, 0 changed）**

### 3. 端口 `18435` 可见 Chromium 实机视觉复核证据（共 17 张截图，全部经 `read_file` 人工复核）
- `AS-01`（`08-as01-space-narrow-en-410.png`）：`410×720` 下 `.artifact-space__canvas` `display: none`，检视器单栏全宽 `394px`，`jumpHitOk: true`，零重叠裁切。
- `AS-02`（`07-as02-dock-tab-label-1440.png`）：`Requirements 0/4` 计算 `minWidth: 132px` 正确溢入 `... 3` 菜单，`Review`（`32px`）与 `Windows PowerShell`（`70px`）标题清晰可见，零 `0px` 塌缩。
- `AS-03`（`05-as03-editor-compare-focus-1440.png`）：点击 Close 按钮与按 `Escape` 关闭文件版本对比弹窗后焦点均稳定回归 `BUTTON [data-ui="file-editor-more"]`（可见清晰焦点环）。
- `AS-04`（`as04` 实测）：Artifact Space List 单选框获焦时按 `Escape` 成功关闭检视器并将焦点还回来源卡片按钮（`inspectorOpenAfterListRadioEscape: false`）。
- `AS-05`（`06-as05-create-branch-error-1440.png`）：新建重名分支 `main` 返回 `412` 后分支菜单自动关闭、错误横幅完整露出且焦点回归 `BUTTON [data-ui="changes-branch-switcher"]`。
- `AS-06`（`16-as06-hud-context-aria.png`）：上下文构成弹层 `role="dialog"` 具名 `aria-label="Context composition"` 且开启即获焦。
- `AT-01` / `AT-08` / `AT-09`（`01-at08-rsi-gap-bubble-1440.png`、`14-at08-at09-rsi-gap-bubble.png`）：Settings 与 `#rsiDock` 打开期间 `bubbleStackCount: 0`（`zIndex: 9999 < dialogZ: 10000`）；Gap 气泡具备顶部 `(i)` + 右上角 `Close` + 粗体标题 + `Open Self-Evolution` 按钮；键盘 `Enter` 关闭 Gap 气泡与自进化气泡后焦点均稳定交接至 `BUTTON [data-ui="chat-header-rsi-dock-toggle"]`（零回落 `BODY`）。
- `AT-02` / `AT-03` / `AT-04` + `.oc-feedback`（`02a-feedback-narrow-wrap-en-410-125.png`、`02b-at02-settings-channel-en-410-125.png`、`03-at03-settings-providers-en-410-125.png`、`04-at04-settings-memory-en-410-125.png`、`09-at02-settings-channel-zh-410-125.png`、`10-at03-settings-providers-zh-410-125.png`）：中英双语 `410×720@125%` 下 Channel / Providers / Memory 全部 `overflowPx: 0, clippedCount: 0`，Memory 输入框宽度 `211px`、说明高度 `82px`、`.oc-feedback` 窄屏无字符挤压。
- `AT-05`（`17-at05-space-rsi-close-focus.png`）：在 Space 页面打开并关闭 `#rsiDock` 后，焦点稳定落回可见侧边栏 `BUTTON [data-ui="work-ledger-rsi"]`（可见清晰焦点环）。
- `AT-06` / `AT-10`（`11-at10-fork-pill-zh-410.png`、`12-at06-at10-rsi-dock-zh-410-125.png`、`15-at10-fork-pill-narrow-410.png`）：`410×720@125%` 打开 `#rsiDock` 时 `#conversationWorkspace` `display: none`、`tabbableInConv: 0`、`rsiPaddingBottom: 88px`、`RailNoticeTray` 纵向圆角堆叠；`410px` 下分支溯源徽章收敛为 `28px` 纯图标胶囊且零头部按钮裁切。
- `AT-07`（`13-at07-conn-banner-en-410-125.png`）：离线 `ConnectionBanner` 在 `410×720@125%` 下居中 `left: 8, right: 402, width: 394`，文本折行、按钮全部在视口内（`retryRight: 394`）。
- **端口清理实证**：`18431`–`18435` 全部核实 `0 LISTENING`。
