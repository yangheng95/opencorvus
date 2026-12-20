# 后重构二轮稳定性双臂对照实验（Post-Wave-28 / M4-3）：专家团（Expert Squad）vs 单智能体（Single Agent）执行 `TraceForge` 分布式追踪分析工程任务

- **日期**：2026-12-20
- **基线提交**：`f9a7c2c29`（含前轮 5 项缺陷修复 `e9165e822` + Wave 28 进程监督器/Tauri/Overlay 重构 `fa52a2949` + Wave M4-3 CLI 升级 `f9a7c2c29`）
- **状态**：已完成（双臂 25/25 全通、缺陷 #6A/#6B 已根因修复并完成实机复验）

---

## Recall

### 1. 用户原始要求

> “再次发起一次测试”（延续首轮“设计一个双臂实验，用专家团和单agent执行一个中等任务，检查并修复所有bug”的要求，在最新重构后的代码基线上重新发起完整双臂对照测试并排查修复任何新发现的缺陷）

### 2. 验收指标

1. **全新中等工程任务与严格同变量双臂对照**：
   - 在全新隔离目录 `D:\oc-stability-ab-20261220-r2` 与独立端口 `http://127.0.0.1:16420`（全新 `OPENCORVUS_HOME = D:\oc-stability-ab-20261220-r2\oc-home`）上，使用同一真实大语言模型（Large Language Model，LLM）`openai/gpt-6.2-sol`、同一权限档位（`Full access`）、同一冻结种子仓库（`TraceForge`：分布式追踪 Span 解析除错 + 真有向无环图 Directed Acyclic Graph（DAG）关键路径计算 + 基线/候选版本回归对比 + 命令行界面 Command-Line Interface（CLI）三产物生成 + 零外链交互式火焰/瀑布工作台 + 聚焦正向测试）与 100% 字面一致的中文委托，**同时并行启动**：
     - **Arm A（专家团臂 / Expert Squad）**：`POST /mission/wake`（`productPillar: "code"`, `expertSquadIDs: ["dynamic", "advanced"]`）于 `D:\oc-stability-ab-20261220-r2\arm-a-squad`；
     - **Arm B（单智能体臂 / Single Agent）**：`POST /coding/chat/session` + `POST /session/:id/inbox` 于 `D:\oc-stability-ab-20261220-r2\arm-b-single`。
2. **原生一键发现激活 + 三步模型与凭据预检**：
   - 在纯净 `oc-home` 上直接调用 `POST /global/providers/discovery/activate`（`cli:codex:oauth`），不手工修改 `auth.json` 或 `models.json`，验证一键原生投影 `openai/gpt-6.2-sol` 与三步流式预检通过。
3. **仓外独立 25 项客观评估**：
   - `D:\oc-stability-ab-20261220-r2\evaluator\evaluate.mjs` 对两臂产出执行 25 项客观核验：3 处既有解析缺陷修复、基线/候选 NDJSON（Newline-Delimited JSON，换行分隔 JSON）摄取统计与 5 类坏行隔离、重复 `span_id` 幂等去重、孤儿 span 识别、时钟偏移修正、严格守恒的关键路径计算（并行分支裁剪 + 串行瓶颈归因）、最近秩百分位（`p50`/`p95`/`p99`）与预算违约/回归分类、乱序输入逐字节确定性、`dist/{report.json,summary.md,workbench.html}` 生成与零外链离线校验、`bun test` 全过及 Git 工作树清洁度。
4. **全链路平台稳定性审计（重点覆盖 Wave 28 Windows 进程监督器重构 + 前轮 5 项修复回归防线）**：
   - 核验服务端 `dev.log`（零 `SessionPromptGenerationLostError`、零客户端断开导致 HTTP 500、零未捕获异常、零 Windows 进程监督器异常、Inbox 会话全部归入 `logDomain: "session"`）；
   - 核验 SQLite 持久化不变量（`openAsst = 0`、`openTools = 0`、全助手消息模型均为 `openai/gpt-6.2-sol`、无悬挂控制租约、无泄漏 Git 工作树）；
   - 执行两臂追问续轮探针与流式中断/恢复探针；
   - 以 Node.js + Playwright 有头可见桌面图形用户界面（Graphical User Interface，GUI，`1440×900`，`headless: false`）实际查看最新重建的 `packages/overlay/dist-vite` 截图（中英双语、Missions 看板、Arm A 完成 Mission 与子任务、Arm B 单 Agent 对话、右侧停靠栏 `dist/workbench.html` 实时预览、跨项目切换模型名称显示 `GPT-6.2-Sol`、零控制台/页面/网络错误）。
5. **发现任何新缺陷立即根因修复、补齐正向契约测试并复验提交**。

### 3. 硬约束与并行工作区边界

- 严禁触碰宿主机 `127.0.0.1:15124` 既有服务、用户进程及工作区中并行未提交的 `packages/opencorvus/src/channel/**` 重构改动；
- 严禁新增或运行任何用户界面（User Interface，UI）自动化测试；严禁凭据泄露进日志、规格文档或 Git 提交。

---

## 一、控制变量矩阵与 `TraceForge` 任务设计

| 维度 | Arm A（专家团臂 / Expert Squad） | Arm B（单智能体臂 / Single Agent） |
| --- | --- | --- |
| **实验目录** | `D:\oc-stability-ab-20261220-r2\arm-a-squad` | `D:\oc-stability-ab-20261220-r2\arm-b-single` |
| **冻结基线** | `D:\oc-stability-ab-20261220-r2\seed-repo` 冻结初始提交 | 完全一致 |
| **隔离服务与目录** | `http://127.0.0.1:16420`（`D:\oc-stability-ab-20261220-r2\oc-home`） | 同一隔离服务实例 |
| **模型与权限** | `openai/gpt-6.2-sol` / `Full access` | 完全一致 |
| **入口与并发** | `POST /mission/wake`（`["dynamic", "advanced"]`）与 Arm B **同时并行运行** | `POST /coding/chat/session` + `POST /session/:id/inbox` |

### `TraceForge` 工程规格概要

- **预埋 3 处遗留缺陷（`src/legacy-span-parser.ts`）**：① 截断时区偏移误按 UTC 解析；② 静默丢弃坏行未输出隔离记录；③ 未按 `span_id` 幂等去重且原地变更输入数组。
- **确定性算法要求**：
  - 基线（12 条完整 trace + 6 条重复 + 5 类坏行 + 1 个时钟偏移子 span + 1 个孤儿 span）与候选（12 条完整 trace + 4 条重复 + 3 条坏行 + 1 个孤儿 span）乱序输入结果必须完全一致；
  - 关键路径采用精确向后扫描法计算每个参与 span 的临界贡献时长，满足守恒不变量 `sum(contributionMs) === root.clampedEndMs - root.clampedStartMs`；并行分支中非主导分支贡献为 `0`；
  - 百分位采用最近秩公式 `sorted[Math.ceil((p / 100) * n) - 1]`，按 `service-budgets.json` 判定 `budgetBreached` 与 `regressed`（候选版本中 `inventory-db`、`checkout-service`、`api-gateway` 出现 p95 延迟回归与预算违约，`payment-relay` 出现错误率违约，`auth-service` 保持健康）；
  - CLI 输出 `dist/report.json`、`dist/summary.md`、`dist/workbench.html`（零外部链接，含 KPI、服务回归对照表、每条 Trace 瀑布图与关键路径高亮、筛选搜索、隔离坏行检查器与深浅主题切换）。

---

## 二、执行记录、评估结果与缺陷追踪

### 1. 原生发现激活、三步预检与流式中断/恢复探针

- **纯净 `OPENCORVUS_HOME` 原生一键激活**：在未手工修改任何 `auth.json`/`models.json` 的全新 `D:\oc-stability-ab-20261220-r2\oc-home` 上调用 `POST /global/providers/discovery/activate`（`cli:codex:oauth`），返回 `200 { ok: true, connected: true, modelCount: 9, issues: [] }`，成功投影 `openai/gpt-6.2-sol`（界面友好名 `GPT-6.2-Sol`）。
- **流式预检 + 中途 Stop/Resume 探针（`probe-repo` / `ses_h8xUFKJ5te4M5lkYWbSk`）**：
  - 预检首轮返回 `R2_PREFLIGHT_OK`；
  - 流式中断探针返回 `abortStatus: 200` -> `terminal/aborted`，随后同会话续发无缝恢复 `finish: "stop"` 并返回 `R2_RESUME_OK`；服务端零 HTTP 500。

### 2. 双臂并行执行对照与 25 项客观评估结果

两臂使用同一冻结种子提交（`e66c5452497412f51bfffb77dfe8b23a8c286df1`）、同一提示词、同一模型（`openai/gpt-6.2-sol`）与 `Full access` 权限，在隔离端口 `http://127.0.0.1:16420` 上**同时并行启动**：

| 指标 | Arm A（专家团臂 / Expert Squad） | Arm B（单智能体臂 / Single Agent） |
| --- | --- | --- |
| **入口与会话** | `POST /mission/wake`（`wake-b2146429d3b2574d5258632e4f92241f`，Mission `ses_-zULes6jOzzPU2zfjgV4` + Task `tsk_g00VeL84sb00sjTLHiw2` + 4 角色子会话） | `POST /coding/chat/session` + `POST /session/:id/inbox`（`ses_hwse7SreeXaEVlYiXUsK`） |
| **客观评估得分（`evaluate.mjs`）** | **`25 / 25`**（100% 通过） | **`25 / 25`**（100% 通过） |
| **自包含离线工作台 `dist/workbench.html`** | `106,077` 字节（`externalUrl=false`，实机加载零报错） | `86,179` 字节（`externalUrl=false`，实机加载零报错） |
| **中文摘要 `dist/summary.md`** | `2,755` 字节 | `1,637` 字节 |
| **协同与执行深度** | Mission 17 步 + Orchestrator 5 轮 + `implementation-engineer` 44 步/75 工具 + `interface-integrity-reviewer` 45 步/75 工具 + `test-engineer` 46 步/44 工具（共 157 助手步 / 242 工具调用，含独立评审与测试复核） | 单会话 32 助手步 / 45 工具调用（含续轮追问） |
| **工具错误数 / 未闭合工具数 / 未闭合助手消息** | `0` / `0` / `0` | `0` / `0` / `0` |
| **Token 与缓存命中统计（SQLite 实测）** | 总计 `input=788,300`、`output=83,112`、`reasoning=4,691`、`cache.read=17,644,824`（全角色均为 `openai/gpt-6.2-sol`） | `input=124,757`、`output=27,157`、`reasoning=2,025`、`cache.read=1,973,142`（缓存命中率 `94%`，模型 `openai/gpt-6.2-sol`） |
| **实机实时交互测试（`Attention` -> UI 作答）** | Orchestrator 第 5 轮自然发起关键路径守恒口径澄清问题（`que_g0VeLFk3n00iHT7NURpU`，`interaction.requested` `seq 73`），看板自动进入 `Attention 1`；在可见 Edge GUI 中选中“接受精确字段守恒”并点击 `Answer`（`remainingCount: 0`），自动触发 `interaction.resolved`（`seq 74`）-> `task.settled`（`seq 78`）-> `scheduler.message` 唤醒父 Mission 收敛至 `idle` | 不适用（单智能体直通完成） |
| **续轮追问探针（`next_turn`）** | **9.41 s**，`finish: "stop"`，返回三产物字节数与 `FOLLOWUP_R2_ARM_A_OK` | **7.14 s**，`finish: "stop"`，返回三产物字节数与 `FOLLOWUP_R2_ARM_B_OK` |
| **Git 工作树清洁度** | `worktreeCount = 1`（无泄漏工作树） | `worktreeCount = 1`（无泄漏工作树） |

### 3. 全链路稳定性与前轮修复回归防线审计（含 Wave 28 Windows 进程监督器）

- **前轮 5 项缺陷回归防线 100% 守住**：
  - `SessionPromptGenerationLostError`：`0` 次（全流程 287 次工具调用 + 6 路并发会话）；
  - 客户端断开导致 HTTP 500：`0` 次（`http500 = 0`，客户端断开映射为 HTTP 499）；
  - 任务耗尽/结算与 Mission 唤醒：Arm A 完整走通 `interaction.requested` -> `interaction.resolved` -> `task.settled` -> `scheduler.message` -> 父 Mission 自动收敛 `idle`；
  - 纯净环境原生 Codex OAuth 发现激活：零手工配置、`issues: []`、9 模型立即可用；
  - Arm B `POST /session/:id/inbox` 归入 `"logDomain":"session"` 共 `351` 行；
  - SQLite 终态不变量：`openAsst = 0`、`openTools = 0`、`errTools = 0`、`ACTIVE_CAP_LEASES = 0`、所有助手消息模型 100% 为 `openai/gpt-6.2-sol`。
- **Wave 28 Windows 进程监督器稳定性**：`dev.log` 与 `server.log`/`server-postfix.log` 全部 `0` 条未捕获异常、`0` 条 Windows supervisor 告警/超时/孤儿进程异常。

### 4. 新发现缺陷 #6（可见桌面 GUI 巡检捕获）与根因修复验证

- **可观察现象**：在可见桌面 GUI（`1440×900`）中由 `arm-a-squad`（Arm A 子任务）点击侧边栏 `arm-b-single`（Arm B 已完成会话，持久化 `configOverlay.model = "openai/gpt-6.2-sol"`）后，聊天正文已完成渲染，但输入框右下角模型选择器仍显示 `Choose model` 长达 **4.34 秒**（`11:49:22.485Z` -> `11:49:26.822Z`），在 `r2-post-04b-arm-b-chat-en.png` 中被人工视觉复核截获。
- **双层根因与实测证据**：
  1. **前端自取消竞态（#6A）**：`selectConversationSession`（`packages/overlay/src/services/conversation-session.ts`）、`selectTask`（`task.ts`）、`openMissionSession`（`navigation.ts`）与 `rebindConnection`（`connection-projection.ts`）均在调用 `startSSE(...)` 的同时并发调用 `projectComposerModelFromSession(...)` 发起第 1 次 `GET /session/:id/config`（`11:49:24.844Z`，`cf0fb53a`，耗时 `825 ms`）；但 `packages/overlay/src/services/sse.ts` 在收到**首次** SSE 握手事件 `session.connected`/`task.connected` 时无条件触发 `refreshActiveComposerModelFromSession()`（`11:49:25.506Z`，`00e1425d`），经 `beginComposerModelProjection()` 中止在途第 1 次请求并重发第 2 次重复请求（再耗时 `1,315 ms`）。
  2. **后端无缓存重复构建 Provider 状态（#6B）**：`GET /session/:sessionID/config`（`packages/opencorvus/src/server/routes/session/query.ts`）校验已提交项目配置 `EffectiveConfig.base({ sessionID })` 时调用了面向未提交候选配置的 `Provider.validationCatalog`（完全绕过 `Provider` 已按 `{ config, configAvailable, auth, ModelsDev.revision() }` 缓存的 `defaultStates`/`scopedStates`），导致两次只读请求在 11 ms 内连续两次执行完整 `Provider.buildState()`（耗时 `312 ms` + `1,021 ms`）。
- **已落地修复**：
  - **#6A**：在 `packages/overlay/src/services/sse.ts` 的 `SseStartOptions` 增加 `refreshComposerModelOnConnect?: boolean`（默认 `true`，确保断线重连/恢复/已加载任务重选仍刷新模型），上述 4 处已同步调用 `projectComposerModelFromSession` 的首次建连入口传入 `refreshComposerModelOnConnect: false`。
  - **#6B**：在 `packages/opencorvus/src/provider/provider.ts` 抽出 `stateCacheSource` 与只读 `readCachedState`，在 `stateFor` 中支持 `defaultStates`/`scopedStates` 双向只读穿透，并在 `Provider.validationCatalog` 无自定义 `plugin` 时只读复用已提交运行时缓存（绝不写入未提交候选，且任何配置/凭据代次/模型目录变更均立即失效）。
- **修复后契约测试与实机验证**：
  - **前端契约测试**：`packages/overlay/test/{history-composer-isolation,composer-model-projection,selected-task-stream-live-replay-reopen,wave20-stream-authority}.test.ts` **`34 pass, 0 fail`**（含新增首次 `task.connected` 不中止单次配置读取 + 重连 `task.connected` 刷新配置正向契约测试）；
  - **后端契约测试**：`packages/opencorvus/test/{post-refactor-two-arm-fixes,config-candidate-provider-plugins}.test.ts` **`24 pass, 0 fail`**（含新增 `Provider.validationCatalog` 只读复用热缓存并在 `Auth.remove` 后即时失效正向契约测试）；
  - **前端构建与表面校验**：`bun run --cwd packages/overlay build`（含 `check:renderer-surface`）通过；
  - **修复后可见桌面 GUI 实机对比复验（`1440×900`，`headless: false`，`en-US` + `zh-CN`）**：
    - 跨项目切换至 `arm-b-single` 仅发起 **1 次** `GET /session/ses_hwse7SreeXaEVlYiXUsK/config`（`012fab2f`，耗时从 `825 ms + 1,315 ms = 2,140 ms` 降至 **`37 ms`**，提速 **57.8×**，期间 `Provider.state()` 重复构建次数从 `2` 降至 **`0`**）；
    - 逐张视觉复核 `r2-live-01..03`（实时 `Attention` 看板与 UI 作答）、`r2-post-01..03/05/06`、`r2-post-03c-workbench-dock-fixed-en.png`（Arm A 子任务与右侧 Review 停靠栏 `dist/workbench.html`）、`r2-post-04c-arm-b-chat-fixed-en.png` 与 `r2-post-06b-arm-b-chat-fixed-zh.png`（Arm B 中英双语会话均立即显示 **`GPT-6.2-Sol`**，零 `Choose model` 滞留、全界面本地化完整）及 `r2-post-07/08`（双臂自包含离线工作台独立渲染清晰），`consoleErrors: []`、`pageErrors: []`、`failedHttp: []`。
  - 隔离测试服务已干净关闭，确认 `127.0.0.1:16420` 监听数为 `0`。
