# OpenCorvus Harness 第三十七轮隔离工作树 Astra 实机深度审计与源码优化方案（Slices EM–EP · Waves 191–192）

## 1. Recall（原始要求、硬约束与全仓调查基线）

- **用户原始要求**：继续在新 worktree（工作树）指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据调查直接对源码进行优化。
- **隔离审计与同步基线**：
  - 隔离工作树：`D:\myhexin-local\opencorvus-wt-r37-em-ep`（实机四切片审计起点为 `78e261b82750b065ac958705f8c215a6224e45a5`，全部四切片结束时 `git status --short` 严格为空；方案落盘与实施前已同步检出至基线 `9fe60ad14`，合入主工作目录时与最新主线 `HEAD` 完整对账去重并保留全部并发兄弟提交与工作区改动）。
  - 主交付工作区：`D:\myhexin-local\opencorvus`（分支 `main`，保留全部并发兄弟任务未提交改动；最终全部提交与推送严格从主工作目录按精确路径/精确 hunk 执行）。
  - 专用端口：`19711`–`19714`（审计服务端）/ `19721`–`19724`（严格流式模拟模型服务），复验专用端口 `19715` / `19725`。
- **实机审计总览（4 切片只读 Astra 实机运行）**：
  - **严格流式 Large Language Model（LLM，大语言模型）协议**：**494 / 494** 次流式请求（`nonStreamingCount = 0`），覆盖 `EM`（134）、`EN`（224）、`EO`（105）、`EP`（31）。
  - **可见桌面截图与人工高分辨率视觉复核**：共采集 **463** 张原始 Portable Network Graphics（PNG，便携式网络图形）截图（`EO` 248 张 + `EP` 215 张），覆盖 `12/12` 桌面语言/主题/缩放组合与 `19/19` 设置视图；人工高分辨率复核 19 张代表性缺陷原图（`EO` 10 张 + `EP` 9 张）。
  - **切片运行计量**：
    - `EM`（端口 `19711`/`19721`）：457 次 Hypertext Transfer Protocol（HTTP，超文本传输协议）请求、3,144 帧 Server-Sent Events（SSE，服务端推送事件）、331+1 次 Structured Query Language（SQL，结构化查询语言）探针、10/10 `integrity_check = ok` 与 `foreign_key_check = 0`、6 次冷重启、134/134 严格流式，确认 13 项缺陷（`EM-01`–`EM-13`）。
    - `EN`（端口 `19712`/`19722`）：719 次 HTTP、44 次 Command-Line Interface（CLI，命令行界面）调用、30 次 JavaScript Software Development Kit（JS SDK，JavaScript 软件开发工具包）调用、438 帧 Agent Client Protocol（ACP，代理客户端协议）JavaScript Object Notation Remote Procedure Call（JSON-RPC）通信、392 次 Model Context Protocol（MCP，模型上下文协议）请求、224/224 严格流式，确认 6 项缺陷（`EN-01`–`EN-06`）。
    - `EO`（端口 `19713`/`19723`）：Windows Node.js 有头 Chromium（`headless: false`，`deviceScaleFactor: 1`），248 张原图、0 个 `pageerror`、105/105 严格流式，确认 13 项缺陷（`EO-01`–`EO-13`）。
    - `EP`（端口 `19714`/`19724`）：Windows Node.js 有头 Chromium（`headless: false`，`deviceScaleFactor: 1`），215 张原图、42 个流式交互产物、0 个 `pageerror`、31/31 严格流式，确认 12 项缺陷（`EP-01`–`EP-12`）。
- **硬约束**：
  - 单一事实来源与单一当前实现；禁止 fallback（后备路径）、旧协议兼容层、影子状态、合成消息与非流式 LLM 调用。
  - 严格遵守主工作目录脏文件隔离栅栏：不触碰主工作区并发兄弟未提交文件与无关 hunk（含 `en-US.json`、`zh-CN.json`、`memory/project/lease.ts`、`server/routes/rsi.ts`、`server/routes/vcs.ts` 等），不改动 `describeRoute` / `openapi.json` 以免与并发分支路由同步冲突。
  - 仅新增聚焦的行为正向契约测试；禁止新增纯负向断言测试、静态字符串/哈希检查测试，严禁任何 User Interface（UI，用户界面）自动化测试（Document Object Model [DOM，文档对象模型]、组件渲染、Playwright 断言、快照或像素差异）；所有 UI 改动均使用 Windows Node.js 有头 Chromium（`headless: false`）在独立端口 `19715`/`19725` 实机截图并人工高分辨率视觉复核。

## 2. 全量 44 项缺陷在 `9fe60ad14` 基线与脏文件栅栏下的最终分诊

### 2.1 已在 `78e261b82..9fe60ad14` 合并提交中根治（2 项，基线核实完成）

- **`EM-02`（P1）**：`packages/opencorvus/src/quicknote/routes.ts` 已在 `9fe60ad14` 改为对写操作透传 `PersistedProjectContext.currentProject().id`、读操作透传 `Instance.project.id`。
- **`EN-02`（P1）**：`packages/opencorvus/src/session/rewind.ts` 已在 `9fe60ad14` 增加 `extractCheckpointOwnedToolPaths` 与 `hasMissingCheckpointOwnedMutation`，对导入后缺失本地文件检查点的会话如实返回 `completeness: "partial"` 与 `uncheckpointedFiles`。

### 2.2 Wave 191 — 后端、协议与运行时 `[CLEAN]` 根因修复（9 项）

| 编号 | 级别 / 类别 | 现象与根因 | 单一事实来源优化方案 | 触及文件 |
|---|---|---|---|---|
| **EM-03** | P1 · Bug | 重放旧 `mission.abort` 幂等键会关闭新重开的 Mission；`server/routes/mission.ts` 仅传随机追踪 ID，且 `mission/execution-closure.ts` 未按显式幂等键查询既有闭环记录 | 路由层区分显式 `resolveIdempotentRequestID(c)` 与请求追踪 ID；`closeMissionExecutionOperation` 在事务内优先按显式幂等键匹配既有 `mission.execution.closing` / `closed` 记录，已匹配时直接返回原闭环结果而不伤及后续新开轮次，输入或目标冲突则报错；横向对齐 `mission.abort`、`mission.archive`、`mission.delete` | `packages/opencorvus/src/server/routes/mission.ts`, `packages/opencorvus/src/mission/execution-closure.ts`, `packages/opencorvus/src/mission/execution-closure-facts.ts` |
| **EM-04** | P2 · Bug | 项目记忆整理器（或流中物理删会话的调用）记账 `provider_usage_event` 时丢弃 `project_id`；`memory/project-memory-organizer.ts` 已设 `omitSessionAttribution: true` 且未透传 `projectID`，`session/llm.ts` 与 `llm/api.ts` 也未把入场确认的 `projectID` 传给 `UsageLedger.record` | 在 `LLM.StreamInput`、`session/llm.ts` 与 `llm/api.ts` 透传流准入时锁定的不可变 `projectID`（会话流优先 `input.projectID ?? current?.projectID`，项目记忆整理显式传入 `projectID`），使 `UsageLedger.record` 即使在无会话归属或流中删会话场景仍保持真实 `project_id` | `packages/opencorvus/src/memory/project-memory-organizer.ts`, `packages/opencorvus/src/session/llm.ts`, `packages/opencorvus/src/llm/api.ts` |
| **EM-05** | P2 · Bug | 有序 Mission 关闭并发触发恢复扫描时，被 `TaskControlDriver` 误判为恢复故障并触发退避；`engine/host-recovery.ts` 未消化租约持有期抛出的 `MissionExecutionClosingError`，且 `mission/process-recovery.ts` 在 `receipt.completion` 因有序关闭中断时将其升级为普通异常 | `reconcileMissionRetention` 捕获 `MissionExecutionClosingError` 视作合法的租约占用待交接（零故障计数，返回 `wakeAt: ownerExpiresAt`）；`recoverMissionProcessSession` 在唤醒完成失败或取消时复查 `currentMissionExecutionClosure(sessionID)`，若已进入 `closing` / `closed` 则收敛返回 `{ status: "closure_settled" }` | `packages/opencorvus/src/engine/host-recovery.ts`, `packages/opencorvus/src/mission/process-recovery.ts` |
| **EM-06** | P3 · 矛盾 | 物理执行 6 次流式尝试后，`LLMActivityError` 报告 `attempts=5`；`llm/activity.ts` 把 0 基下标 `attempt` 直接传给异常构造器，而终态遥测使用 `attempt + 1` | 统一物理已启动次数 `attemptsStarted = attempt + 1` 传入 `LLMActivityError`（覆盖重试耗尽、Retry-After 超预算拒收、以及 `beforeRetry` 清理失败三条路径），与终态事件口径一致 | `packages/opencorvus/src/llm/activity.ts` |
| **EM-12** | P3 · 历史债 | 物理删除 Session 后，`session_peer_change` 表中残留该会话的 `refresh` / `assistant` 行 | 在 `session/session-mutations.ts` 的物理删除事务内按 `project_id` 与被删 `session_id` 集合清理 `session_peer_change`（SQLite `sqlite_sequence` 独立维护 `AUTOINCREMENT` 单调高水位，不影响活跃对端读游标） | `packages/opencorvus/src/session/session-mutations.ts`, `packages/opencorvus/src/bus/peer-change.ts` |
| **EN-01** | P1 · Bug | ACP 会话附加的 MCP 工具在 `capability_search` 中可见并可搜索，但激活执行时因 `CapabilityRevealAuthorizationError` 失败；`catalog-mcp-publications.ts` 用 `host-session-mcp:acp:...` 发布了父级，而 `conversation/capability.ts` 仅授权 `mcp-config` 静态配置服务器 | 在 `HostSessionMcpRuntime` 暴露当前会话已附加服务器及准确 `owner_ref` 快照；在 `ConversationCapability.harnessGrants`、`MissionSkillRuntime.harnessGrants` 与 `resolveOccurrenceHarnessGrants`（含原生 `coding` 分支）统一按权限与 `domain.disabled` 策略授予批准的会话附加 MCP 服务器 `mcp_server` 父级执行权，并由 `catalog-mcp-publications.ts` 共享同一事实来源 | `packages/opencorvus/src/mcp/host-session-runtime.ts`, `packages/opencorvus/src/conversation/capability.ts`, `packages/opencorvus/src/session/conversation-turn-adapter.ts`, `packages/opencorvus/src/mission-skill/runtime.ts`, `packages/opencorvus/src/tool/catalog-mcp-publications.ts` |
| **EN-03** | P2 · 矛盾 | ACP 拒绝修改归档会话模型/变体（`ArchivedSessionMutationError`），但 HTTP 与 JS SDK `PATCH /session/:id/config` 允许持久化修改 | 在 `session/session-config.ts` 的 `prepareConfigOverlayMergeInProject` / `mergeConfigOverlayInProject` 增加 `rejectArchived` 原子守卫（校验前与事务提交内双重核查 `time_archived`），在公共路由 `PATCH /:sessionID/config` 开启并抛出既有 HTTP 409 命名错误 `ArchivedSessionMutationError`，同时保留内部 `replaceRootPromptProfile` 修复路径 | `packages/opencorvus/src/session/session-config.ts`, `packages/opencorvus/src/server/routes/session/query.ts` |
| **EN-04** | P2 · 割裂 | 畸形 `.ignore` 规则使原生 `project-index` 以退出码 3（`error=ignore-policy`）失败，`file/project-index.ts` 抛未命名 `Error`，导致 `/find/file` 返回不透明 HTTP 500 `UnknownError` | 在 `file/project-index.ts` 声明结构化 `ProjectIgnorePolicyError`（解析 `error=ignore-policy` 的 `root` 与 `detail`），并在 `server/error-handler.ts` 映射为 HTTP 400 | `packages/opencorvus/src/file/project-index.ts`, `packages/opencorvus/src/server/error-handler.ts` |
| **EN-05** | P3 · 割裂 | ACP `session/set_config_option` 传入未知模型（如 `enmock/missing`）时仅返回泛化 `-32602 Invalid params`，丢失 HTTP/CLI/SDK 返回的 `ProviderModelNotFoundError` 诊断 | 在 `acp/agent.ts` 的 `setSessionConfigOption` 未命中可用模型表时，基于已拉取的 `providers` 目录与 `fuzzysort` 候选建议构造标准 `Provider.ModelNotFoundError` 并经 `mapAcpInvalidParamsError` 投射至 `-32602` 错误 `data` | `packages/opencorvus/src/acp/agent.ts` |

### 2.3 Wave 192 — Overlay 桌面界面 `[CLEAN]` 零 i18n 冲突根因修复（14 项缺陷 / 13 组洁净改动）

| 编号 | 级别 / 类别 | 现象与根因 | 零 i18n 冲突单一事实来源方案 | 触及文件 |
|---|---|---|---|---|
| **EO-02** | Medium · 矛盾 | 未配置默认模型时，`StatusCard` 已提示需要模型但仍启用 **Check now** 按钮，点击产生必然拒绝的操作记录 | 当 `evaluationModelMissing()` 为真时，将 **Go to model settings** 提升为主操作（`variant="solid" tone="accent"`），禁用并拦截 **Check now / Optimize now** 按钮 | `packages/overlay/src/components/settings/rsi-genome/StatusCard.tsx` |
| **EO-03** | Medium · 矛盾 | 后端离线后，Evolution 概览仍显示"正在读取自进化版本、技能与验证记录…"；`GenomeView.tsx` 把 `retired` 与 `refreshing` 合并渲染同一加载文案 | 分离 `overviewState().status === "refreshing"` 与 `"retired"`：仅 `refreshing` 显示 `rsi.loading`，`retired` 按 `connectionPresentation` 渲染既有离线/连接中本地化提示（`connection.banner_backend_offline` / `connection.banner_backend_connecting`） | `packages/overlay/src/components/settings/rsi-genome/GenomeView.tsx` |
| **EO-04** | Medium · 无障碍 | 离线/重连顶部横幅在 100% 与 125% 缩放下直接遮挡右侧停靠栏标题与离线徽章；`conn-banner.css` 仅为 `.chat-header` 预留 `--ui-conn-banner-clearance` | 在 `conn-banner.css` 中将相同的测量净空规则统一扩展至 `.right-dock-header` 与 `.rsi-dock-header.oc-surface-header` | `packages/overlay/src/styles/surfaces/conn-banner.css` |
| **EO-06** | Low · 割裂 | 仅修改每日预算使运行详情中的"当前版本"从 `初始版本 · #3` 变为 `初始版本 · #4`，因 `controller.ts` 把易变策略 `deployment.revision` 拼入版本值 | 将 `rsi.info.version` 严格绑定至 `shortSha(pointer.activeCommit)`，不再把策略修订号拼装成版本变更 | `packages/overlay/src/components/settings/rsi-genome/controller.ts` |
| **EO-07** | Medium · 割裂 | 已安装专家团详情中的"设为项目默认专家团"操作未标明目标项目名，重名 `atlas` 工作区下无法一眼辨别生效对象 | 新增公共 `disambiguatedProjectLabel` 并在 `catalog.ts` 暴露 `currentScope`，在 `InstalledDetail.tsx` 与 `actions.ts` 展示目标项目徽章（`data-ui="expert-squad-target-project"`）、按钮 `title`/`aria-label` 与成功提示项目名（复验过程中同步在隔离基线发现 `POST /expert-squad/repair-bundled` 缺 JSON 头导致 400 的回归，合入主线前核实该项已在 `de1cbd57a` 根治） | `packages/overlay/src/utils/project-directory.ts`, `packages/overlay/src/components/settings/expert-squad/catalog.ts`, `packages/overlay/src/components/settings/expert-squad/InstalledDetail.tsx`, `packages/overlay/src/components/settings/expert-squad/actions.ts` |
| **EO-09** | Medium · Bug | `memory.write` 同键覆写项目笔记后，折叠再重开该项仍展示旧缓存内容；`MemoryPanel.reads.ts` 见到 `"ready"` 即短路跳过请求 | `toggleMemoryDetail` 重新展开时以 `revalidate: true` 与按文件序列守卫拉取最新详情，并原子刷新列表项摘要与时间戳（保留已展示内容防闪烁） | `packages/overlay/src/components/MemoryPanel.reads.ts` |
| **EO-11** | Low · 割裂 | Quick Open（`Ctrl+P`）与 Evolution 右侧停靠栏对重名项目 `north\atlas` 与 `south\atlas` 均只显示 `atlas` | 结合 `workLedgerProjects()` 计算最短碰撞父目录，统一经 `disambiguatedProjectLabel` 呈现 `atlas · north` / `atlas · south` | `packages/overlay/src/components/quick-open-controller.ts`, `packages/overlay/src/components/RsiRightDock.tsx` |
| **EO-12** | Low · 无障碍 | Usage 按小时柱状图键盘按 `Home`/`End` 时，边界时间刻度标签（如 `03:00 PM`）被横向滚动容器截断成 `00 PM` | 新增纯模块 `usage-axis-ticks.ts` 并在 `usage-charts.tsx` / `usage.04-activity.css` 监听横向 `scroll` 与 `ResizeObserver`，仅渲染完整落入可视桶区间的刻度并对首尾刻度执行内收对齐（`start`/`end`） | `packages/overlay/src/components/settings/usage-axis-ticks.ts`, `packages/overlay/src/components/settings/usage-charts.tsx`, `packages/overlay/src/styles/surfaces/usage.04-activity.css` |
| **EP-02 & EP-06** | High Bug + Medium 割裂 | 125% 缩放下 Markdown Split 在 `403px` 宽跳变双栏致源码仅剩 `140px` 宽，且嵌套 45% 分屏下 `.cm-editor` 塌缩至 `0px` 高 | 在 `workspace.02-editor-shell.css` 将双栏断点由 `400px` 提升至 `560px`（保持窄幅垂直堆叠可读宽度），并在 `max-height: 460px` 下为 `.file-editor-body[data-md-split="true"]` 与 `.file-editor-body` 保留正的最小可读高度（`112px`/`184px` 按 `--ui-scale` 缩放），彻底消除 `0px` 塌缩 | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css` |
| **EP-05** | Medium · 无障碍 | 嵌套分屏下终端查找栏折行显示命中计数后，高亮匹配行被外层分屏底边裁切；`terminal/views.tsx` 仅观测 `.terminal-panel__pane` 且未在堆叠分屏中滚入搜索窗格 | 直接用 `ResizeObserver`（`WeakSet`）观测 `.terminal-panel__search-bar` 与 `.terminal-panel__pane-header`，补齐 `characterData: true`，将 `stageFloor` 提升至 `Math.ceil(44 * scale)`，并在垂直堆叠分屏中当聚焦窗格开启或展开搜索栏时自动将其滚入 `.terminal-panel__panes` 可视区 | `packages/overlay/src/components/terminal/views.tsx` |
| **EP-07** | Medium · 割裂 | CSV/TSV 多行单元格第 3 行命中过滤词时，2 行截断样式把命中词完全隐藏 | 在 `artifact-table.ts` 导出共享匹配函数 `matchesArtifactTableCell`，在 `TableArtifact.tsx` 为命中当前搜索词的嵌入多行单元格标注 `data-filter-match="true"` 并在 `workspace.03a-editor-preview.css` 解除 2 行截断 | `packages/overlay/src/services/artifact-table.ts`, `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`, `packages/overlay/src/styles/surfaces/workspace.03a-editor-preview.css` |
| **EP-08** | Medium · 割裂 | 窄短分屏下 Git Review 选中文件后，Diff 区域完全位于视口折线下方，点击记录看不见对比内容 | 在 `FileChangesView.tsx` / `file-changes-model.tsx` 绑定 `refs.diffPaneEl`，当用户主动选择记录且处于窄堆叠布局时将对比面板平滑滚入可视区域 | `packages/overlay/src/components/file-changes-model.tsx`, `packages/overlay/src/components/FileChangesView.tsx` |
| **EP-11** | Low · 无障碍 | Light 主题终端调色板将 6 组亮色 ANSI（`91`–`96`）完全复制为普通色（`31`–`36`），丧失亮度区分 | 在 `services/theme.ts` 为 Light 主题 6 组 `brightRed`–`brightCyan` 分配独立色值（`#b0003a`、`#1d6300`、`#6e4c00`、`#004e9e`、`#910a7a`、`#005b52`），全部满足 `check:css-tokens` Web Content Accessibility Guidelines（WCAG，网页内容无障碍指南）AA `>= 4.59:1` 全背景对比度约束 | `packages/overlay/src/services/theme.ts` |

### 2.4 明确顺延项（19 项，零冲突保留，留待并发兄弟提交落定或专项迭代）

- **并发兄弟工作区已就地修复（3 项，勿重复改写）**：`EM-01`（`memory/project/lease.ts`）、`EO-01`（`server/routes/rsi.ts`、`rsi-gateway-conversation.ts`、`gateway-controller.ts`）、`EP-01`（`server/routes/vcs.ts`）。
- **受主工作区脏文件（`en-US.json`、`zh-CN.json`、`experimental.ts`）或 OpenAPI / SDK 协议契约变更约束（15 项）**：`EM-07`（依赖脏 `experimental.ts`）、`EM-08`（需要数据库迁移新增独立追加时间列）、`EM-09`/`EM-10`/`EM-11`/`EM-13`（需同步变更 OpenAPI 响应契约与 SDK）、`EN-06`（8 组 CLI 命令注册表跨命令统一重构）、`EO-05`/`EO-08`/`EO-10`/`EO-13`/`EP-04`/`EP-09`/`EP-10`/`EP-12`（需新增或修改双语 `i18n` 文案或同步 OpenAPI 契约）。
- **宿主终端专题（1 项）**：`EP-03`（Windows PowerShell PSReadLine 2.0.0 ConPTY 宽化重绘光标坐标问题，需独立 Pseudo-Terminal [PTY，伪终端] 专题验证）。

## 3. 验证与交付计划

1. **后端与纯逻辑正向契约测试**：
   - `packages/opencorvus/test/round37-worktree-slices-em-en-remediation.test.ts`（覆盖 `EM-03`、`EM-04`、`EM-05`、`EM-06`、`EM-12`、`EN-01`、`EN-03`、`EN-04`、`EN-05` 全部 9 项真实路径契约）。
   - `packages/overlay/test/round37-eo-ep-contracts.test.ts`（仅纯 TypeScript 逻辑，覆盖 `EP-11` 16 色不重复与对比度、`EP-07` 多行匹配判定、`EO-11`/`EO-07` 碰撞目录消歧、`EO-12` 可见轴刻度筛选；零 DOM/UI 自动化测试）。
2. **静态门禁与构建**：`packages/opencorvus` 与 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:architecture-index`、`check:control-lease-owners`、`api:routes-check`、以及 `packages/overlay build`（`build:vite && check:renderer-surface`）。
3. **可见有头 Chromium 实机视觉复核（端口 `19715` / `19725`）**：
   - 复用 `%TEMP%\oc-r37-eo` 与 `%TEMP%\oc-r37-ep` 实机夹具，在独立端口 `19715`/`19725`（严格 `nonStreamingCount = 0`）通过 Windows Node.js Playwright（`headless: false`，`deviceScaleFactor: 1`）逐项捕获修复后界面原图并人工高分辨率逐图审阅。
4. **交付闭环**：回填交付台账（提交哈希与视觉复核清单），洁净合入主工作区 `D:\myhexin-local\opencorvus` 后复跑核心测试与门禁，按 Wave 191 / Wave 192 / Spec 精确提交、`git fetch && git merge origin/main` 并经完整 `.husky/pre-push` 推送至 `origin/main`，最后清理临时工作树与 `%TEMP%\oc-r37-*`。

## 4. 交付与验证台账

### 4.1 主工作区精确提交清单（`D:\myhexin-local\opencorvus` · `main`）

- **Wave 191（后端、协议与运行时 9 项根因修复 + 9 项正向契约测试）**：`073c8f749`（`fix(opencorvus): remediate Round 37 Wave 191 backend/protocol/runtime Astra findings (EM-03..EM-06, EM-12, EN-01, EN-03..EN-05)`，22 files changed, +1058/-39；共享脏文件 `server/error-handler.ts` 与 `server/routes/mission.ts` 仅提交本轮精确 hunk，兄弟未提交改动原样保留）。
- **Wave 192（Overlay 桌面界面 14 项缺陷 / 13 组零 i18n 冲突修复 + 纯 TypeScript 契约测试）**：`920f4192f`（`fix(overlay): remediate Round 37 Wave 192 desktop UI Astra findings (EO-02..EO-04, EO-06..EO-07, EO-09, EO-11..EO-12, EP-02, EP-05..EP-08, EP-11)`，23 files changed, +563/-99；共享脏文件 `workspace.02-editor-shell.css` 仅提交本轮精确 hunk，兄弟未提交改动原样保留）。

### 4.2 实机测试、静态门禁与构建结果

- **后端正向契约测试（主工作区复跑）**：`bun test --cwd packages/opencorvus --timeout 120000 test/round37-worktree-slices-em-en-remediation.test.ts` -> **9 pass / 0 fail（54 `expect()` calls）**。
- **Overlay 纯 TypeScript 契约测试（主工作区复跑）**：`bun test --cwd packages/overlay test/round37-eo-ep-contracts.test.ts` -> **4 pass / 0 fail（26 `expect()` calls）**。
- **静态门禁（主工作区复跑 + 隔离洁净工作树全量复验）**：
  - `bun run check:module-topology` -> **通过**（2168 modules, 0 static/server cycles, 11 clean imports passed）。
  - `bun run --cwd packages/opencorvus check:control-lease-owners` -> **通过**（21 owners, 23 acquire sites）。
  - `bun run --cwd packages/overlay check:i18n` -> **通过**（2 locales, 6107 top-level keys）。
  - `bun run --cwd packages/overlay check:css-tokens` -> **通过**（15790 references valid；Dark 16 色与 Light 16 色 ANSI 全背景对比度均 `>= 4.59:1`）。
  - `packages/opencorvus typecheck` 与 `packages/overlay typecheck`：隔离洁净工作树 **0 errors**；主工作区复跑本轮 45 个触及文件 **0 errors**（仅报兄弟未提交脏文件 `src/session/index.ts` 与 `src/app/dock.ts` 相关类型错误，未合入提交）。
  - `bun run --cwd packages/overlay build`（`build:vite && check:renderer-surface`）与 `bun run api:routes-check`（隔离洁净工作树）-> **全部通过**。
  - `bun run check:architecture-index` -> **通过**。

### 4.3 可见有头 Chromium 高分辨率视觉复核清单（15 张实机复验原图，13/13 组全部通过）

全部使用 Windows Node.js 有头 Chromium（`headless: false`，`deviceScaleFactor: 1`，独立端口 `19715`/`19725`）采集并逐图以高分辨率人工审阅确认：

1. `v-eo02-model-disabled.png` — `EO-02`：无默认模型时 **Go to model settings** 提升为实色强调主按钮，**Check now** 禁用拦截。
2. `v-eo03-eo04-offline-dock.png` — `EO-03` & `EO-04`：`.conn-banner` 完整位于 `.chat-header` 与 `.rsi-dock-header` 上方零遮挡；Evolution 离线主体显示本地化琥珀色离线警示，不再误显加载中。
3. `v-eo06-runtime-version.png` — `EO-06`：Runtime Details 中 `Active version: Initial Version` 不再随预算修订追加 `#3`/`#4` 后缀。
4. `v-eo07-squad-target.png` — `EO-07`：重名工作区下 `Installed Expert Squads -> Base` 详情直接展示消歧目标徽章 `atlas · south` 与 `Set Project Default · atlas · south` 提示/无障碍标签。
5. `v-eo09-memory-reopened.png` — `EO-09`：折叠重开更新后的 `Atlas close checklist` 立即展示新写入正文 `Atlas close UPDATED to 18:30`，无需重新检索。
6. `v-eo11-quick-open-south.png` — `EO-11`（Quick Open）：范围胶囊清晰呈现 `atlas · south`。
7. `v-eo11-dock-south.png` — `EO-11`（Evolution 右侧停靠栏）：标题清晰呈现 `atlas · south`。
8. `v-eo12-today-end.png`、`v-eo12-today-home.png`、`v-eo12-usage-end.png`、`v-eo12-usage-home.png` — `EO-12`：`1024×700 @ 125%` 键盘 `End`/`Home` 滚动后小时与年度时间轴首尾刻度内收对齐，零半截字符裁切。
9. `v-ep06-md-stacked.png` — `EP-06`：`1100×760 @ 125%` 下 `notes.md` Split 保持垂直堆叠全宽显示。
10. `v-ep02-md-nested-45.png` — `EP-02`：45% 嵌套分屏下 `notes.md` 源码与预览保留可读行高，零 `0px` 塌缩。
11. `v-ep08-review-reveal.png` — `EP-08`：45% 嵌套分屏 `Review -> Git` 点击 `notes.md` 后自动将 Diff 面板滚入顶部可视区。
12. `v-ep05-term-search-45.png` — `EP-05`：45% 嵌套分屏拆开双终端并在下方终端 `Ctrl+F` 搜索 `Users`，查找栏折行显示 `1 of 1 highlighted` 后 `.terminal-panel__panes` 自动滚入，完整呈现 56px 终端区与高亮 `Users` 命中框，零裁切。
13. `v-ep07-csv-multiline-match.png` — `EP-07`：`ports.csv` 过滤 `复核` 后 3 行单元格完整展开（`北岸, 信号` / `next reading` / `复核`），命中第 3 行清晰可见。
14. `v-ep11-terminal-palette-light.png` — `EP-11`：Light 主题终端实机渲染 `N31 B91`–`N36 B96`，6 组亮色 ANSI 与普通色视觉清晰区分且全背景达标 WCAG AA。
