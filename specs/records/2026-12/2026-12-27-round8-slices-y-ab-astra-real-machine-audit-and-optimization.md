# OpenCorvus Harness 第八轮 Astra 实机深度测试（Slices Y–AB，端口 17951–17955，44 项实证缺陷 / 31 项零冲突根治）与源码根因优化方案

> **日期**：2026-12-27  
> **状态**：已完成（四路隔离 Astra 实机深测 44 项实证缺陷；31 项零冲突缺陷分三阶段全部根治，含全部 4 项 P1、20 项 P2、7 项 P3；全部聚焦正向契约测试、仓库质量门禁及端口 `17955` 可见有头 Chromium 双语双主题 10 张截图人工逐图复核通过）  
> **实机取证基线**：`585f9cbf3` → `d1007bdd2`（继 Round 7 之后，全面实测浏览器预览与 SSRF 边界、会话执行/中止/快照回退、沙箱与 Office 交付、多项目隔离与持久化删库、Mission/调度/RSI/记忆、全量 CLI/SDK/ChannelRuntime/ACP/原生 Rust，以及可见有头 Chromium 下的干净 Overlay 交互面）  
> **执行引擎**：主协调器架构裁决、源码核验与人工逐图视觉复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深测（独立端口 `17951`–`17954`，完全隔离 `OPENCORVUS_HOME`，共执行 **1,000+ 次 HTTP / SSE / WebSocket / CLI / SDK / Channel / ACP / Rust / SQLite 实机探针 + 9 次冷重启 + 383 张可见有头 Chromium PNG 截图**，零仓内写入、零残留进程与端口、零凭据泄露）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路 Astra 实机深度审计总览与并发隔离裁决
| 切片 | 端口 | 模式与量化实证 | 覆盖子系统 | 确证缺陷 | 并行脏文件/协议/迁移隔离延后 | 本轮零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice Y** | `17951` | 252 HTTP / 3 SSE / 3 WS / 49 SQLite / 2 冷重启（0 残留） | 浏览器预览与 SSRF、会话中止/队列/快照/回退、沙箱与文件/Office 交付 | **8**（1 P1 / 6 P2 / 1 P3） | `Y-04`（`file/read.ts`、`file/contracts.ts` 并行脏）、`Y-06`/`Y-08`（涉及 OpenAPI/SDK 契约同步，避让并行路由修改） | **`Y-01`, `Y-02`, `Y-03`, `Y-05`, `Y-07`**（5 项：**1 P1** / 4 P2） |
| **Slice Z** | `17952` | 717 HTTP / 4 SSE / 257 SQLite / 5 冷重启 / 23 外键检查（0 残留，已删复制 `auth.json`） | 多项目隔离与删库、Mission/调度/事件订阅、RSI 基因组、记忆、配置脱敏、数据库维护、隔离 Provider 预检 | **9**（2 P1 / 3 P2 / 4 P3） | `Z-05`（需刷新上游 OAuth 凭据并协调 catalog 契约）、`Z-09`（全局任务只读路由协议决策） | **`Z-01`, `Z-02`, `Z-03`（基线验证）, `Z-04`, `Z-06`, `Z-07`, `Z-08`**（7 项：**2 P1** / 2 P2 / 3 P3） |
| **Slice AA** | `17953` | 91 CLI / 43 SDK / 3 ChannelRuntime / 11 ACP / 37 Rust / 2 冷重启（0 残留） | 全量 CLI 矩阵、实时 SDK、ChannelRuntime & ChannelConfig、ACP Stdio、Hooks 与原生 Rust 二进制 | **15**（0 P1 / 8 P2 / 7 P3） | `AA-01`（需新增服务端持久镜像进度表，属 schema 迁移设计）、`AA-09`（`cli/run-error.ts` 并行脏）、`AA-10`–`AA-13`（CLI/SDK 路由与文档契约决策） | **`AA-02`, `AA-03`, `AA-04`, `AA-05`, `AA-06`, `AA-07`, `AA-08`, `AA-14`, `AA-15`**（9 项：7 P2 / 2 P3） |
| **Slice AB** | `17954` | Node.js 可见 Chromium（`headless: false`），**383 张 PNG 截图**（`zh-CN` 浅色 `1440×900` + `en-US` 深色 `1280×720` + 90%/100%/110% 缩放，0 残留） | 主页/项目/会话、输入框与驻留队列、Mission/看板、RSI 自进化、干净设置面、文件/Git 工作台、内置浏览器与富预览 | **12**（1 P1 / 9 P2 / 2 P3） | `AB-04`（并行轨道已在 `channel-public-url-draft.ts` 收敛）、`AB-10`（`BrowserPreviewPanel.stage.tsx` 与 `web-embed-probe.ts` 并行脏） | **`AB-01`（收口于干净共享 `Dialog.tsx`/`AppDialogHost.tsx`）, `AB-02`, `AB-03`, `AB-05`, `AB-06`, `AB-07`（基线验证）, `AB-08`, `AB-09`, `AB-11`, `AB-12`**（10 项：**1 P1** / 7 P2 / 2 P3） |
| **合计** | — | **1,000+ 后端/跨包探针 + 9 次冷重启 + 383 屏可见截图** | 全仓无死角实机体检 | **44 项（4 P1 / 26 P2 / 14 P3）** | 13 项清晰登记延后 | **本轮零冲突根治 31 项（全部 4 P1 / 20 P2 / 7 P3）** |

### 3. 横向共性根因审计结论（遵循 `AGENTS.md` 第一节）
- **调度/删除/多项目终态收敛共性故障（`Z-01` P1 + `Z-02` P1 + `Z-04` P2）**：
  - 按 `AGENTS.md` 强制要求横向审计全部生产入口（`project/delete.ts`、`scheduler/automation/commands.ts`、`scheduler/mission-reservation.ts`、`scheduler/event-definitions.ts`、`scheduler/event-acceptance.ts`、`scheduler/automation/recurring.ts`、`scheduler/automation/delay.ts`、`scheduler/automation/failure.ts`）：
  - ① `retireProjectAutomationsInTransaction` 仅扫描 `AutomationProjectTargetTable`，遗漏了指向被删项目会话的 `scope = 'session'` 自动化；而 `schedulerMissionReservationReader` 仅凭存活 `SessionTable` 判定任务归属，导致项目删除后已落盘的历史 `mission_closed` 运行记录反过来触发异常，永久击穿其他正常项目的 `GET /global/automations` 列表与删除接口。
  - ② `schedulerMissionReservationInTransaction` 对尚未派发（草稿态）的 Mission 直接抛出未捕获 `Error`，在 `event-acceptance.ts` 的批事务内整批回滚其他正常兄弟事件订阅，并在定时/延迟路径耗尽 5 次重试。
  - ③ 统一收敛至单一权威状态机：历史 Mission 身份以不可变 `ProtocolEventTable` 校验为据（兼容已删除会话的历史收据）；删项目同步退役归属会话目标自动化；未派发 Mission 草稿定义为显式变体 `mission_not_opened`（携带权威 `missionID`），创建/更新阶段以 `ZodError` 拒绝，批事件接收仅跳过草稿目标不回滚兄弟订阅，执行期抛出 `MissionExecutionWakeNotOpenedError` 并在 `failure.ts` 首次尝试即非重试终结；暂停目标已失效的自动化放行 `allowMissingTarget`。
- **跨边界双重校验器分裂（`Z-03` P2 + `Y-02` P2 + `Y-05` P2 + `Y-07` P2 + `AA-03`/`AA-15` + `AB-06` P2）**：
  - 预览可用性改用手动逐跳同源与非禁端口重定向校验（最多 10 跳，`Y-02`）；`webfetch` 复用 `AttachmentStore.validateUploadImageBytes` 拦截损坏光栅图（`Y-05`）；`BrowserPreviewViewport` 直接在 Schema 校验 `MAX_VISION_IMAGE_DIMENSION` / `MAX_VISION_IMAGE_PIXELS`（`Y-07`）；Hook 拒绝纯分隔符 `" | | "` 并在 `changedHookRisk` 识别可执行/阻断 Hook 相对重排（`AA-03`/`AA-15`）；RSI 预算前端校验对齐服务端 `100,000` 上限（`AB-06`）。
- **Windows 文件系统大小写/符号链接与嵌套弹窗焦点所有权（`Y-01` P1 + `Y-03` P2 + `AB-01` P1 + `AB-09` P2）**：
  - `snapshot/index.ts` 在 Windows 下先按单 patch 内小写物理键配对 `before`/`after` 拼写并清理旧拼写，消除大小写重命名恢复删文件（`Y-01`）；`restoreSnapshotSymlink` 原生恢复 `120000` 符号链接并执行 `lstat`/`readlink` 核验，失败显式抛 `SnapshotIntegrityError` 拒绝静默文本降级（`Y-03`）；`Dialog.tsx`/`AppDialogHost.tsx` 维护开放模态栈对下层弹窗置 `inert` 并确保焦点进入顶层 `#appDialog`（`AB-01`）。

### 4. 硬约束与共享工作区零冲突围栏
- 严格避让共享工作区全部并行脏文件与并行轨道新建测试/规格文件（不触碰 `harness-round8-astra-remediation.test.ts` 与 `2026-12-27-round8-astra-real-machine-audit-and-optimization.md`，所有新增测试与规格均采用唯一命名）。
- 不改写 OCV2 v1–v30 数据库迁移；零 `any`、零 TypeScript 抑制；模块循环 `0/0/0`、包循环 `0`、Knip 生产 `0`、Rust `clippy -D warnings` `0`；非 UI 改动配聚焦正向契约测试（无负向测试、无 UI 自动化测试）；Overlay 重建后于隔离端口 `17955` 以 Node.js 可见有头 Chromium（`headless: false`）双语双主题复验并人工逐张查看全部 10 张截图。

---

## 分阶段根因修复方案与交付验收台账

### 1. 分阶段覆盖明细
- **Phase 1（核心后端 — 提交 `94c28109b`，18 文件）**：`Y-01` & `Y-03`（`snapshot/index.ts`）、`Y-02`（`browser-preview/liveness.ts`）、`Y-05`（`tool/webfetch.ts`）、`Y-07`（`browser-preview/viewport.ts`）、`Z-01` / `Z-02` / `Z-04`（`scheduler/{mission-reservation,automation/commands,automation/recurring,automation/delay,automation/failure,event-definitions,event-acceptance}.ts`）、`Z-06`（`mission/retention.ts`）、`Z-07`（`scheduler/recurrence.ts`）、`Z-08`（`rsi/{event-feed,gateway-daemon}.ts`）、`AA-03` & `AA-15`（`hooks/matcher.ts`）、`AA-08`（`cli/cmd/config.ts`），以及新增唯一正向契约测试 `packages/opencorvus/test/harness-round8-slices-y-ab-remediation.test.ts`（另 `Z-03` 经源码核验已在基线 `config/core.ts` 复用 `ProviderError.isCredentialKey` 收敛）。
- **Phase 2（跨包渠道配置/运行时 & 原生 Rust — 提交 `30ce56789`，12 文件）**：`AA-02`（`channel-runtime/src/{adapters/matrix,bootstrap}.ts` 原子持久化与冷重启恢复 Matrix `next_batch` 游标）、`AA-04`（`channel-config/src/resolve.ts` & `channel-runtime/src/adapters/mattermost.ts` HTTP(S) 端点 URL 校验）、`AA-05`（`channel-runtime/src/adapters/listener-owner.ts` 永久 `409 JSON` 负载冲突投影）、`AA-06`（`mattermost.ts` 严格字符串字段校验返回 `400 JSON`）、`AA-07`（`native/process-supervisor/src/windows/{protocol,supervise}.rs` & `packages/util/src/windows-supervisor-receipts.ts` 显式区分 `cancellation_reason` 与自然退出）、`AA-14`（`native/project-index/src/main.rs` 严格 CLI 参数解析，拒绝未知/多余参数退出码 `2`），及 3 份新增正向契约测试（`round8-endpoint-validation.test.ts`、`round8-channel-coherence.test.ts`、`round8-windows-supervisor-receipts.test.ts`）。
- **Phase 3（Overlay UI — 提交 `8c9987cae`，10 文件，零触碰脏 `i18n`）**：`AB-01`（`ui/Dialog.tsx` + `AppDialogHost.tsx` 模态栈 `inert` 与顶层聚焦）、`AB-02`（`GlobalPreferencesSection.tsx` 权威作用域草稿跨页保留）、`AB-03`（`mission-create-model.tsx` 异步加载专家团不再清除离开确认）、`AB-05`（`QueueDock.tsx` + `QueueDock.state.tsx` 编辑态禁用 `Clear` + 绑定会话与修订的计条确认弹窗）、`AB-06`（`rsi-genome/state.ts` 预算上限 `100,000` 对齐服务端）、`AB-08`（`BrowserPreviewPanel.core.ts` `batch()` 原子导航消除双次 `web-embed-probe`）、`AB-09`（`FileEditorPane.draft-actions.ts` 还原后聚焦活动编辑器 `.cm-content`）、`AB-11` & `AB-12`（`BrowserPreviewPanel.navigation.ts` 拒绝卡禁用缩放 + 紧凑一致外链标签与完整无障碍名称），另 `AB-07` 已由基线 `isSameOriginBrowserUrl` 并在端口 `17955` 实测确认零自源快捷芯片。

### 2. 交付与验收台账

| 阶段 | 提交 SHA | 覆盖项 | 验收实证 | 状态 |
| --- | --- | --- | --- | --- |
| **Round 8 四路 Astra 实机审计** | — | Slices Y–AB 共 44 项实证缺陷（1,000+ 探针 + 9 次冷重启 + 383 屏可见截图，0 残留、0 仓内写入） | 主协调器完成源码核验与 12 张主证截图人工复核 | **已完成** |
| **Phase 1（核心后端 15 项）** | `94c28109b` | `Y-01`, `Y-02`, `Y-03`, `Y-05`, `Y-07`, `Z-01`, `Z-02`, `Z-03`（基线验证）, `Z-04`, `Z-06`, `Z-07`, `Z-08`, `AA-03`, `AA-08`, `AA-15` | `harness-round8-slices-y-ab-remediation.test.ts` **6/6 PASS（41 expects）**；既有 5 套件（`declarative-hooks` / `scheduler-recurrence-contract` / `saved-session-snapshot-comparison` / `on-demand-snapshot` / `webfetch-body`）**61/61 PASS（284 expects）**；`packages/opencorvus` `typecheck` **0 errors**；`check:module-topology` **0/0/0 循环（12,313 edges）**；`check:dead-code`（Knip）**0 告警** | **已完成** |
| **Phase 2（跨包渠道 & 原生 Rust 6 项）** | `30ce56789` | `AA-02`, `AA-04`, `AA-05`, `AA-06`, `AA-07`, `AA-14` | `channel-config` 正向测试 **2/2 PASS（10 expects）** + `tsc` **0 errors**；`channel-runtime` 全量 43 文件 **237/237 PASS（745 expects）** + `tsgo` **0 errors**；`util` 正向测试 **1/1 PASS（5 expects）** + `tsc` **0 errors**；Rust `process-supervisor` `clippy -D warnings` **0** + `cargo test` **23/23 PASS**；Rust `project-index` `clippy -D warnings` **0** + `cargo test` **5/5 PASS** | **已完成** |
| **Phase 3（Overlay UI 10 项）** | `8c9987cae` | `AB-01`, `AB-02`, `AB-03`, `AB-05`, `AB-06`, `AB-07`（基线验证）, `AB-08`, `AB-09`, `AB-11`, `AB-12` | `packages/overlay` `tsc --noEmit` **0 errors**、`check:i18n` **PASS（2 locales / 5,874 keys）**、`build`（Vite + `check:renderer-surface`）**PASS**；隔离端口 `17955` **Node.js 可见有头 Chromium（`headless: false`）** 全量 **10/10 复验通过**（`pageErrors: 0`、`consoleErrors: 0`、`17955` 零监听残留），主协调器通过 `read_file` 人工逐张复核全部 10 张截图（`r8-v01`–`r8-v10`，含 `en-US` 浅色 `1440×900` 与 `zh-CN` 深色 `1280×720`） | **已完成** |
| **全仓仓库门禁与文档收口** | *(本提交)* | 37 个受控 TS/TSX 文件 `0 any / 0 抑制`；`check:package-topology`（10 packages / 0 cycles）、`check:database-migrations`（OCV2 v30 / 117 映射 / 278 索引 / 132 FK）、`check:control-lease-owners`（21/23）、`check:architecture-index` 全绿；13 项涉并行脏文件/协议/迁移项清晰登记延后 | 合流 `origin/main` 并完整通过 `.husky/pre-push` 推送 | **已完成** |
