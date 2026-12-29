# Round 20（隔离工作树 · Slices DQ–DT · 端口 19111–19114）Astra 实机全链路审计与根因优化方案

- **日期**：2026-12-29
- **工作树隔离**：经用户明确授权创建全新洁净工作树 `D:\myhexin-local\opencorvus-wt-dq-dt`（临时分支 `tmp/r20-dq-dt`，基线 `a35d3e52f`）；审计、修复、测试与实机验证均在隔离工作树内闭环，完成后统一汇入主工作目录 `D:\myhexin-local\opencorvus` 校验、提交、推送并清理临时工作树。
- **审计执行者**：4 个并行隔离的 `codex exec -m gpt-6.3-astra`（`xhigh`）只读实机进程（仓库 0 写入、0 端口残留、**372/372** 次 LLM（Large Language Model，大语言模型）请求均为 `stream: true`，`nonStreamingCount === 0`）。

---

## 一、Recall（原始约束、证据基线、视觉复核与横向共享机制审计）

### 1.1 用户原始要求与硬约束

- **用户指令**：`继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（来自 `AGENTS.md`）**：
  1. 先完成四路实机审计、全部 UI（User Interface，用户界面）缺陷截图人工高分辨率审阅、源码横向共享机制审计并落盘本 `Recall` 方案，再修改任何源码。
  2. 每项能力仅保留单一事实来源与单一当前实现；禁止 fallback（后备路径）、旧协议兼容层、影子状态、host 端流程门、合成消息与非流式 LLM 调用。
  3. 仅编写聚焦的正向契约测试（禁止纯负向断言测试）；禁止新增、修改或运行任何 UI 自动化测试（DOM（Document Object Model，文档对象模型）/组件渲染测试、Playwright test、快照、截图基线）。
  4. UI 修复必须构建真实 Overlay 并通过 **Windows Node.js 可见有头 Chromium（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）** 连接隔离 OpenCorvus 服务 `/ui`（端口 `19115`/`19125`）逐张人工高分辨率 `read_file` 复核修复后截图。
  5. 同一交付分支仅由主工作目录 `D:\myhexin-local\opencorvus` 提交与推送，保留主工作区所有无关脏改动，严格遵循 `git fetch origin && git merge --no-edit origin/main` 并经完整 `.husky/pre-push` 推送（严禁 `--no-verify`、`--force`、`git reset`、`git clean`、`rebase`），推送验证进入 `origin/main` 后核验并清理临时工作树。

### 1.2 四路 Astra 实机审计汇总（均 exit 0，0 仓内写入，0 端口残留）

| Slice | 隔离端口 | 实机覆盖与流式断言 | 发现编号 | 原始报告路径（scratch） |
|---|---|---|---|---|
| **DQ** | `19111` / `19121` | 660 HTTP（Hypertext Transfer Protocol，超文本传输协议）、1,646 合并 SSE（Server-Sent Events，服务端推送事件）帧、538 SQLite 探针、4 次强杀冷重启、26/26 完整性与外键检查通过、**102/102 `stream: true`** | `DQ-01`–`DQ-04`（3 P2 / 1 P3） | `scratch/r20-slice-dq/DQ-audit.md` |
| **DR** | `19112` / `19122` | 280 HTTP、35 JS SDK（Software Development Kit，软件开发工具包）、49 次 CLI（Command-Line Interface，命令行界面）、20 次真实 ACP（Agent Client Protocol，智能体客户端协议）JSON-RPC、2 个真实 Windows PTY（Pseudo-Terminal，伪终端）、260/260 响应模式校验、**43/43 `stream: true`** | `DR-01`–`DR-03`（2 P1 / 1 P3） | `scratch/r20-slice-dr/DR-audit.md` |
| **DS** | `19113` / `19123` | 432 HTTP、142 SQLite、255 条本地 stdio MCP（Model Context Protocol，模型上下文协议）日志与 5 次工具调用、149 次全 11 类声明式 Hook 执行、完整会话导出导入往返、**132/132 `stream: true`** | `DS-01`–`DS-05`（3 P2 / 2 P3） | `scratch/r20-slice-ds/DS-audit.md` |
| **DT** | `19114` / `19124` | Windows Node.js 可见有头 Chromium，36/36 双语明暗三视口三缩放矩阵、369 张 PNG 截图、3,665 浏览器请求、主审计 0 页错/0 控制台错、**95/95 `stream: true`** | `DT-01`–`DT-07`（2 High / 2 Medium / 3 Low） | `scratch/r20-slice-dt/DT-audit.md` |

- **已逐张人工 `read_file`（`MediaResolution=high`）复核的全部 10 张 `DT` 原始缺陷与对照截图**：
  1. `shots/bookmark-focus.png`（`DT-01` High）：浏览器预览菜单飞至左上角屏幕外 `[8, -162]`，焦点落于屏幕外 `y=-100` 且无焦点环。
  2. `shots/en-rail-wheel.png`、`shots/zh-rail-steady.png`（`DT-02` High）：`1280×720` 150% 双通知下左侧栏“设置”被腰斩，`PROJECTS` 滚动列表高度塌陷为 `0px` 不可滚动。
  3. `shots/zh-final-scheduled.png`、`shots/en-final-150-scheduled.png`（`DT-03` Medium）：`1024×768` 150% 定时任务列表循环规则被挤压至 `2px` 冒号细条（中文）与 `"E…"`（英文）。
  4. `shots/context.png`（`DT-04` Medium）：左下角在线状态为绿点 `Online`，上下文组成浮层却误报 `"Category breakdown unavailable while disconnected; showing last total estimate."`。
  5. `shots/table-window.png` 对照 `shots/chart-expanded.png`（`DT-05` Low）：Artifact Space 展开 Table 弹窗贴死左上角 `(0, 0)`，而 Chart 等其余产物正常居中。
  6. `shots/en-table-large.png`（`DT-06` Low）：Table 工具栏搜索框与 `"3 of 3 rows"` 零间距紧贴且贴边，因 `--ui-gap-2xs` 未定义（横向审计扫出全仓 5 个 CSS 文件共 16 处同源失效变量）。
  7. `shots/dirty.png`（`DT-07` Low）：CodeEditor 单次全部替换底部状态栏显示英文语法错误 `"Replaced 1 matches."`。

### 1.3 横向共享机制审计结论（遵循 `AGENTS.md` 第一节）

1. **OpenAPI 请求体必填性与 SDK/ACP 契约单源收口（`DR-01` P1、`DR-02` P1、`DR-03` P3）**：
   - `server/validator.ts` 对 `validator("json", schema)` 依据 `!parseOptionalEmptySchema(schema).ok` 判定外层 JSON 请求体是否必填；而 `server/openapi.ts:511-546` 错误地按内部是否存在必填属性 `hasRequiredSchemaFields(...)` 推断 `requestBody.required`，导致 6 个外层必填但全字段可选的路由（`POST /session/{sessionID}/fork`、`PATCH /config`、`PATCH /global/config`、`POST /experimental/workspace/{id}`、`POST /lsp/problems`、`POST /vcs/stash`）在 OpenAPI 缺失 `requestBody.required: true`，并导致 ACP `session/fork` 及对应 JS SDK 调用省略请求体而稳定触发 `400 Malformed JSON in request body`。**单源根治**：在 `validator.ts` 通过共享 Symbol 标记外层必填状态，`openapi.ts` 直接据此设置 `requestBody.required = true`；在 `packages/sdk/js/script/build.ts` 对 `requestBody.required === true` 且无必填内字段的平铺/空对象操作自动保底发送 `body: params.body ?? {}`；在 `acp/agent.ts` 显式传入 `body: {}` 并同步更新全部受影响调用点与 OpenAPI/SDK/API 文档。
   - `server/routes/vcs.ts:81-93` 中 `POST /vcs/stage` 误绑定窄校验 `Vcs.IndexInput` 而非 `Vcs.StageInput` 且缺失 `409 reviewConflictResponse` / `reviewedGitWrite`，直接阻断合并冲突解决确认。同步收紧 `GET /vcs/diff`（`z.strictObject`）、`GET /vcs`、`GET /vcs/status`、`GET /vcs/stash` 与 `GET /worktree`（`HttpEmptyQuery` + 补齐 400 响应声明）。
2. **执行核历史截断、子代理取消归因、Git 基线崩溃收敛与 Task 标题投影（`DQ-01`–`DQ-04`）**：
   - `DQ-01`：`session/session-history-selection.ts:70-98` 仅按 `index <= lastComplete` 切片，将先于 `replyA` 落盘但未被 `replyA` 受理的交错用户输入 `userB` 漏入已结算侧聊历史。**单源根治**：`selectSettledHistory` 与助手目标的 `historyThrough` 以已纳入助手消息实际受理/回复的输入集合（`parentID` + `Message.acceptedInputMessageIDs`）为成员依据，剔除未被该截断内助手受理的交错悬空用户输入。
   - `DQ-02`：`session/prompt/cancellation.ts` 补充 `"delegate_agent.cancel"` 与 `"delegate_agent.discard"` 规范来源；`tool/delegate-agent.ts` 将本次取消/丢弃调用的 `source`、`requestID: ctx.callID`、`messageID: ctx.messageID`、`toolCallID: ctx.callID` 与 `reason` 贯通传递至 `cancelManagedSubagent`/`discardManagedSubagent` -> `cancelManagedRun` -> `handle.cancel(origin)`，不再覆盖到初始 spawn 归因。
   - `DQ-03`：`engine/git.ts:95-115` 在已持有 Task checkpoint 租约与仓库树锁的前提下，若 `recoverPhysicalCheckpoint` 对 `stage === "baseline"` 返回空（物理锚点在崩溃前从未发布），证明该次基线请求已不可能被已死写入者补发；显式通过 `EngineGit.reconcileCheckpoint` 落盘结构化终态 `{ error, disposition: "baseline_unavailable", unrecoverable: true, time }`，停止后续每次唤醒无限重复 `unknown outcome`，绝不静默伪造新 HEAD 基线。
   - `DQ-04`：`server/active-project-session.ts` 的 `getActiveProjectSession`（供 `GET /session/:id` 与 `GET /session/:id/conversation` 共用）对 Task 根会话从唯一权威表 `EngineTaskTable` 投影当前 `title`，不增设第二写入方，保留历史输入与创建事实。
3. **技能移除会话覆盖清理、重试中断计量、MCP 并发绑定 409 与 Hook/文档契约（`DS-01`–`DS-05`）**：
   - `DS-01`：(a) `skill/mounts.ts:677-686` 允许 `input.override === null` 清理已失效挂载而不再要求被删 Skill 仍处于已安装状态；(b) `skill/manager-sources.ts` 与 `skill/publication-recovery.ts` 在移除 Skill 时把受影响项目中已存在 `metadata.configOverlay`（`skill_mounts`、`skill_policy`、`primary_assistant_capabilities`）的会话纳入同一移除计划并原子清理（含发布前失败对称回滚），杜绝跨项目遗留挂载锁死矩阵与专家团卸载。
   - `DS-02`：`session/provider-activity-facts.ts:95-145` 对所有已结算活动（含 `done`、`aborted`、`failed`）统一计算 `Math.max(0, totalAttempts - measuredAttempts)`，将前置失败/中断的未计量尝试写入 `ProviderUnmeasuredAttemptTable`（`outcome: event.outcome === "aborted" ? "aborted" : "failed"`），保留已计量 token 与费用不变。
   - `DS-03`：`mcp/contracts.ts` 为 `CatalogBindingStaleError` 增加 `toObject()`，`server/error-handler.ts` 将 `"McpCatalogBindingStaleError"` 映射为 HTTP `409`（并在 `routes/session/messages.ts` 补齐 409 文档），彻底消除并发 MCP 变更导致会话受理返回 `500 UnknownError`。
   - `DS-04`：`hooks/index.ts` 复用 `@opencorvus-ai/transport-protocol` 的唯一读取器 `mcpToolResultMetadata(out.metadata)`，在 `PostToolUse` 载荷中透传 `mcp_is_error` 布尔字段。
   - `DS-05`：修正 `specs/current/architecture/04-extensions.md:1538-1540` 与 `1806-1809`，移除与规范实现矛盾的空名及首尾空白名承诺。
4. **桌面端 Web UI 全链路 7 项根治 + 全仓失效 `--ui-gap-2xs` 清零（`DT-01`–`DT-07`）**：
   - `DT-01`：`styles/primitives/command-menu.css` 将 `.command-menu-host` 设为全视口边界（`inset: 0; width: 100vw; height: 100dvh; max-width: none; max-height: none;`）并补齐 `.native-menu-item:focus-visible` 清晰内描边焦点环，解决预览菜单飞出视口与不可见焦点问题。
   - `DT-02`：`styles/surfaces/work-ledger.css`、`sidebar.css` 与 `conn-banner.css` 使 `.work-ledger` 在高度受限时可整体平滑滚动（静态导航 `flex-shrink: 0`，项目滚动区保有可读最小高度），并为双通知托盘校正 `--rail-notice-tray-clearance: calc(96px * var(--ui-scale))`，确保 `1280×720` 150% 下设置项完整无裁切且全部项目可达可点。
   - `DT-03`：`styles/surfaces/automations.01-list-form.css` 将 `.automation-list-item__timing` 设为可折行并给予 `.automation-list-item__rule` 独立 `flex: 0 0 auto; max-width: 100%`，宽屏保持单行、窄屏/150% 整行折至第二行清晰可读。
   - `DT-04`：`utils/floating-status-telemetry.ts`、`FloatingStatusHud.model.ts`、`FloatingStatusHud.tsx`、`hud-readings.tsx` 与双语词典引入 `resolveContextBreakdownUnavailableKey({ connected, usedTokens })`，在线缺失分类占比时展示 `floating_hud.ctx.breakdown_pending`，仅在真实断连时提示连接中断。
   - `DT-05`：`styles/surfaces/artifact-space.css:954-1005` 将检视器内嵌 Table 样式限定在 `:not(:popover-open)`，展开弹窗由 `messages.06-artifact-shell.css` 居中网格规则统一接管。
   - `DT-06`：全仓替换全部 5 个 CSS 文件共 16 处未定义的 `--ui-gap-2xs` 为设计语言权威 token（`--ui-gap-xs` / `--ui-gap-sm` / `--ui-gap-3xs`），彻底恢复表格工具栏/分页栏与相关表面间距。
   - `DT-07`：`i18n/en-US.json` 将 `"code_editor.replaced_matches"` 修正为计数中性的 `"Matches replaced: $"`，同步消除状态栏与无障碍播报的单数复数语法错。

---

## 二、19 项发现实施清单（全部在洁净工作树实施，0 暂缓）

| # | ID | 严重度 | 类别 | 目标文件 |
|---:|---|---|---|---|
| 1 | **DR-01** | P1 | Bug | `packages/opencorvus/src/server/routes/vcs.ts`（+ OpenAPI/SDK/docs 同步） |
| 2 | **DR-02** | P1 | Contradiction | `packages/opencorvus/src/server/validator.ts`、`openapi.ts`、`acp/agent.ts`、`packages/sdk/js/script/build.ts`（+ OpenAPI/SDK/docs 同步） |
| 3 | **DR-03** | P3 | Fragmentation | `packages/opencorvus/src/server/routes/vcs.ts`、`experimental.ts` |
| 4 | **DQ-01** | P2 | Bug | `packages/opencorvus/src/session/session-history-selection.ts` |
| 5 | **DQ-02** | P2 | Contradiction | `packages/opencorvus/src/session/prompt/cancellation.ts`、`tool/delegate-agent.ts`、`session/subagent-worktree.ts`、`runtime/managed-subagents.ts`、`runtime/subagent-runtime.ts` |
| 6 | **DQ-03** | P2 | Historical Debt | `packages/opencorvus/src/engine/git.ts` |
| 7 | **DQ-04** | P3 | Fragmentation | `packages/opencorvus/src/server/active-project-session.ts` |
| 8 | **DS-01** | P2 | Bug | `packages/opencorvus/src/skill/mounts.ts`、`skill/manager-sources.ts`、`skill/publication-recovery.ts` |
| 9 | **DS-02** | P2 | Bug | `packages/opencorvus/src/session/provider-activity-facts.ts` |
| 10 | **DS-03** | P2 | Bug | `packages/opencorvus/src/mcp/contracts.ts`、`server/error-handler.ts`、`server/routes/session/messages.ts` |
| 11 | **DS-04** | P3 | Fragmentation | `packages/opencorvus/src/hooks/index.ts` |
| 12 | **DS-05** | P3 | Contradiction | `specs/current/architecture/04-extensions.md` |
| 13 | **DT-01** | High | Bug | `packages/overlay/src/styles/primitives/command-menu.css` |
| 14 | **DT-02** | High | Bug | `packages/overlay/src/styles/surfaces/work-ledger.css`、`sidebar.css`、`conn-banner.css` |
| 15 | **DT-03** | Medium | Bug | `packages/overlay/src/styles/surfaces/automations.01-list-form.css` |
| 16 | **DT-04** | Medium | Contradiction | `packages/overlay/src/utils/floating-status-telemetry.ts`、`components/hud-readings.tsx`、`components/FloatingStatusHud.model.ts`、`components/FloatingStatusHud.tsx`、`i18n/{en-US,zh-CN}.json` |
| 17 | **DT-05** | Low | Fragmentation | `packages/overlay/src/styles/surfaces/artifact-space.css` |
| 18 | **DT-06** | Low | Historical Debt | `packages/overlay/src/styles/surfaces/{artifact-space,inspector.02-browser-preview,side-chat,workspace.02-editor-shell,workspace.03a-editor-preview}.css` |
| 19 | **DT-07** | Low | Bug | `packages/overlay/src/i18n/en-US.json` |

---

## 三、验证与验收计划

1. **后端/SDK/Overlay 正向契约测试**：新增 `packages/opencorvus/test/round20-worktree-slices-dq-ds-remediation.test.ts` 与 `packages/overlay/test/round20-dt-contracts.test.ts`（纯 TS 逻辑、零 DOM/UI 自动化），并回归相关既有单测。
2. **OpenAPI / JS SDK / 双语 API 文档与静态工程门禁**：运行 `packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check`、`check:i18n`、`check:css-tokens`、`check:module-topology`、`check:architecture-index`、`turbo run typecheck`、`packages/overlay build`。
3. **真实可见有头 Chromium 实机视觉复核（端口 `19115`/`19125`）**：Windows Node.js Playwright（`headless: false`、`deviceScaleFactor: 1`）连接工作树实时服务 `/ui`，逐项复验 `DT-01`–`DT-07` 并人工 `read_file`（`high`）逐张核验修复后截图。
4. **汇入主工作目录提交推送与工作树清理**：核查主工作目录脏改动边界，将本轮经验证改动安全汇入主工作目录 `main`（不触碰任何无关改动），全量通过 `.husky/pre-push` 推送至 `origin/main` 后核实并清理临时工作树与临时分支。

---

## 四、实施与实机验证交付账本

### 4.1 正向契约测试、类型检查与静态工程门禁（隔离工作树 `D:\myhexin-local\opencorvus-wt-dq-dt` 全项通过）

- **后端/SDK/ACP/Hook/Skill 契约测试**：`bun test --cwd packages/opencorvus --timeout 120000 test/round20-worktree-slices-dq-ds-remediation.test.ts` -> **5 pass / 0 fail（54 expect() calls）**，覆盖 `DR-01`（`POST /vcs/stage` 412 未确认冲突 / 409 陈旧审阅 / 200 冲突解决）、`DR-02`（OpenAPI `requestBody.required` 派生与 JS SDK 零必填字段请求体保底 `{}`）、`DR-03`（严格查询参数校验）、`DQ-01`（`selectSettledHistory` / `historyThrough` 排除未受理交错用户输入并保留已受理 steering 批）、`DQ-02`（`delegate_agent.cancel` / `delegate_agent.discard` 取消来源与调用身份保真）、`DQ-03`（基线未发锚点崩溃收敛 `disposition: "baseline_unavailable"` / `unrecoverable: true`）、`DQ-04`（`updateTaskTitle` 后 `GET /session/:id` 与 `/conversation` 同步投影新标题）、`DS-01`（`SkillMount.setOverride(..., override: null)` 清理失效挂载及 Skill 移除同步清理会话 `metadata.configOverlay`）、`DS-02`（恢复后重试记录 5 条未计量失败尝试）、`DS-03`（`CatalogBindingStaleError` 映射 HTTP `409 McpCatalogBindingStaleError`）与 `DS-04`（声明式 `PostToolUse` 载荷携带 `mcp_is_error`）。
- **Overlay 纯逻辑契约测试**：`bun test --cwd packages/overlay test/round20-dt-contracts.test.ts` -> **1 pass / 0 fail（4 expect() calls）**（零 DOM/UI 自动化）。
- **三包完整 TypeScript 类型检查**：`packages/sdk/js`、`packages/opencorvus`、`packages/overlay` `tsc --noEmit` -> **0 errors**。
- **OpenAPI / JS SDK / 双语 API 文档同步与全仓架构门禁**：
  - `packages/sdk/js build` + `docs:api` + `api:routes-check`（**ok — 7 rules and route inventory clean across 73 files, 14 streams**）+ `docs:check`（**ok — 487 ops, 29 groups**）
  - `check:module-topology`（**ok — 2160 modules, 12864 static edges, static cycles 0; server cycles 0; 11 clean imports passed**）
  - `check:package-topology`（**ok — 10 workspace packages**）
  - `check:architecture-index`（**ok — 21 current documents indexed, 100 local Markdown targets verified**）
  - `check:control-lease-owners`（**passed — 21 owners, 23 acquire sites**）
  - `script/generate-website-boundary.ts --check`（**87 declarations, 11 runtime exports, 0 changed**）
  - `packages/overlay check:i18n`（**ok — 2 locales, 6099 top-level keys**）
  - `packages/overlay build` + `check:renderer-surface`（**passed — 1 assignment, 1 declared global**）

### 4.2 真实可见有头 Chromium 视觉复核（端口 `19115`/`19125`，`headless: false`，`deviceScaleFactor: 1`）

- 实时服务实测运行：`R20_UI_VERIFY_PASS`，`VERIFY_RC=0`，`RESIDUAL_PORTS=0`，`streamTrue: 7 / 7`，`streamViolations: 0`，`pageErrors: []`。
- 全部 7 张修复后实机截图均经人工 `read_file`（`MediaResolution=high`）逐张复核通过：
  1. `dt01-browser-menu-1440.png`（`DT-01`，`1440×900` 暗色 `en-US` 100%）：浏览器预览菜单完整居于视口内 `[1184, 116, 240×238]`，`Bookmark this page` 呈现清晰实线聚焦框（`outlineStyle: "solid"`，`hitInsidePopup: true`）。
  2. `dt02-sidebar-150-en.png`（`DT-02`，`1280×720` 浅色 `en-US` 150% 双通知堆叠）：左侧栏 `.work-ledger` 流畅滚动（`overflowY: "auto"`），`Settings` 与 `PROJECTS` 下 `aurora` 及会话行全部完整可见、可点击（`projectsScrollHeight: 180px`，`auroraHitInside: true`），无底栏通知遮挡。
  3. `dt03-scheduled-150-zh.png` & `dt03-scheduled-150-en.png`（`DT-03`，`1024×768` 150% 暗色中文 + 浅色英文）：定时任务列表计划规则折行至第二行完整显示（中文 `"高级计划"` `78/78px`，英文 `"Advanced schedule"` `174/174px`），0 截断。
  4. `dt04-context-online-en.png`（`DT-04`，`1440×900` 暗色 `en-US` 100%）：左下角 `Online` 在线状态下，上下文明细尚未就绪时诚实提示 `"Category breakdown is not available for this turn yet; showing latest total estimate."`，彻底消除断连误报。
  5. `dt05-06-table-expanded-150-en.png`（`DT-05` & `DT-06`，`1440×900` 浅色 `en-US` 150%）：Artifact Space 展开 Table 弹窗在视口正中对称居中 `[48, 72, 1344×756]`，工具栏内边距 `6px 12px`、搜索框与 `"3 of 3 rows"` 水平间距 `9px`，清晰舒适无碰撞。
  6. `dt07-editor-replace-one-en.png`（`DT-07`，`1440×900` 暗色 `en-US` 100%）：CodeEditor 单次全部替换底部反馈显示语法自然的 `"Matches replaced: 1."`。

### 4.3 主工作目录汇入与并行任务边界（遵循 `AGENTS.md` 第一节与第六节）

- **直接汇入 `main` 提交的 15 项零冲突根因修复**：`DQ-01`、`DQ-02`、`DQ-03`（在 `949b4786f` 之上对齐）、`DQ-04`、`DR-02`（`acp/agent.ts` 显式传入 `body: {}`，与主线 `996fc3578` 互补）、`DS-02`、`DS-03`（在 `949b4786f` 之上对齐）、`DS-04`、`DS-05`、`DT-01`、`DT-02`（`conn-banner.css` 双通知清让，与主线 `41de29134` 的 `work-ledger.css` 互补）、`DT-03`、`DT-04`、`DT-05`（在 `9ae98f5f4` 与 `41de29134` 之上对齐）、`DT-07`；另 `DT-06`（全仓 `--ui-gap-2xs` 清零）已由主线 `9ae98f5f4` 收口（实测 `main` 剩余 `0` 处）。
- **在隔离工作树已验证但主工作目录保留兄弟并行改动的 3 组重叠项**：
  1. `DR-01` / `DR-03`（`packages/opencorvus/src/server/routes/vcs.ts`、`packages/opencorvus/src/server/routes/experimental.ts` 及关联 OpenAPI/SDK/API 文档）：主工作目录上述路由文件及 `packages/sdk/js/src/gen/sdk.gen.ts` 当前存在兄弟任务未提交改动（含 `POST /vcs/stage` `Vcs.StageInput` + `409`、`DELETE /workspace/:id` `forceDirtyDigest` 与 Round 30 `mergeHeaders` 279 行 SDK 变更）。
  2. `DR-02` 后端校验与 SDK 生成器部分（`packages/opencorvus/src/server/validator.ts`、`packages/sdk/js/script/build.ts`、`packages/sdk/js/src/gen/sdk.gen.ts`）：主工作目录正由并行 Round 30 持有 `validator.ts` 全可选对象 0 字节体对齐与 `build.ts` 修改。
  3. `DS-01`（`packages/opencorvus/src/skill/{manager-sources,mounts,publication-recovery}.ts`）：主工作目录正由并行 Round 30 持有同语义 Skill 卸载清理存活会话覆盖及 `override: null` 清除过期挂载改动。
  - 以上 3 组重叠项均已在隔离工作树完整实现、通过 5/5 契约测试（54 断言）与全量 OpenAPI/SDK/docs 校验；按 `AGENTS.md` 第六节严禁覆盖兄弟未提交改动，主工作目录完整保留上述兄弟文件原样，不在本次提交中覆盖或混入。
