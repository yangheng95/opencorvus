# OpenCorvus Harness 第三十轮 Astra 实机深度审计（Slices DQ–DT，端口 `18871`–`18885`）与源码根因优化方案

## 1. Recall（原始要求、硬约束、实机基线与全仓检索回溯）

- **用户原始要求**：继续指挥 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）实机测试 OpenCorvus Harness 中的破碎感、矛盾感及历史债，并基于代码、实机运行证据与共享机制横向审计直接对源码完成根因优化、验证、精确提交与远端推送。
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成根因、数据流与控制流分析、共享机制横向审计并将方案落盘至 `specs/records/2026-12/**` 及双索引 `specs/README.md` / `specs/records/2026-12/README.md`，验证 `bun run check:architecture-index` 后再实施改动。
  2. 所有大语言模型（Large Language Model，LLM）交互保持严格流式（`nonStreamingCount = 0`）；禁止在 `packages/opencorvus/src/server/routes/**` 中直接引入存储层 `Database` 事务，事务边界必须沉淀在服务层。
  3. 每项能力只保留单一当前实现与单一事实来源，禁止后备路径（fallback）、双源状态与遮蔽症状的补丁。
  4. 非用户界面（User Interface，UI）改动配备聚焦正向契约测试，禁止新增或保留纯负向断言测试；禁止新增、修改或运行任何 UI 自动化测试。
  5. 所有 UI 改动均接入现有中英文界面语言且**严禁触碰预存脏基线文件与并发兄弟任务文件**；UI 验收必须启动真实编译产物 `/ui/`，以 Windows Node.js Playwright 有头可见（`headless: false`，`--force-device-scale-factor=1`）模式覆盖 EN/ZH、Light/Dark、100%/125%、`1100×760` 与 `1440×900` 视口，并逐张打开截图人工视觉复核。
  6. 仅使用精确路径提交（`git commit --only -- ...`），严禁 `--no-verify`、`git reset`、`git clean`、变基（rebase）或强制推送（force push）；推送前执行 `git fetch origin main && git merge origin/main --no-edit` 并完整通过 `.husky/pre-push` 门禁。
- **基线与隔离端口**：
  - 审计启动基线提交：`bd8a0a953`（审计期间主线合入文档记录至 `e91969a60`，本轮全部 14 项问题所涉源码均与基线一致且 100% 洁净）。
  - 隔离端口：审计切片占用 `18871`–`18874`（服务端）与 `18881`–`18884`（严格流式本地模拟 LLM），复验专用端口 `18875` / `18885`；审计结束后 8 个审计端口已全部验证 `OK`（空闲可重新绑定）。
  - 预存脏基线与兄弟并发文件（全程严禁修改/暂存/回退）：`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`.json`，以及兄弟任务 `r32` 正在修改的 `cli/cmd/{fork,session-history,session}.ts`、`cli/config-path.ts`、`cli/execution/{run,target}.ts`、部分 `server/routes/*.ts` 与部分 `overlay/src/styles/surfaces/*.css`。
- **四路并行只读 Astra 实机审计总览（全部 100% 严格流式）**：
  - **Slice DQ（`18871`/`18881`，运行时/冷恢复/项目注册/技能与并发生命周期）**：490 次超文本传输协议（Hypertext Transfer Protocol，HTTP）请求、3,319 条服务端推送事件（Server-Sent Events，SSE）帧、6 次冷重启、48/48 SQLite 一致性与外键检查通过、302/302 严格流式（`nonStreamingCount = 0`）；Wave 181 复核 6/8 通过（`DM-01`/`DM-03` 在真实冷崩溃停止下复现共享根因 `DQ-01`）；确认 3 项 `[CLEAN]` 根因（`DQ-01`–`DQ-03`）。
  - **Slice DR（`18872`/`18882`，HTTP/软件开发工具包 Software Development Kit，SDK/命令行界面 Command-Line Interface，CLI/WebSocket/智能体客户端协议 Agent Client Protocol，ACP/模型上下文协议 Model Context Protocol，MCP）**：311 HTTP、69 实时 SDK、72 CLI、3 WebSocket、25 ACP、157 MCP 请求、98/98 严格流式（`nonStreamingCount = 0`）；Wave 181 `DN-03`/`DN-04`/`DP-01`/`DO-02-BE`/`DO-03-BE` 通过，`DN-01`/`DN-02` 检出同源残留（`DR-03`/`DR-01`）；确认 3 项 `[CLEAN]` 根因（`DR-01`–`DR-03`）。
  - **Slice DS（`18873`/`18883`，工作台主界面/Mission 看板/工作台账 Work Ledger/设置与 13 类交互产物）**：655 组截图与 JSON 收据、1,427 次交互操作、16/16 桌面矩阵（EN/ZH × Light/Dark × 100%/125% × `1100×760`/`1440×900`）、103/103 严格流式（`nonStreamingCount = 0`）、0 页面错误、0 控制台错误；Wave 182 `DO-01`–`DO-05` 全部 5/5 在 16/16 矩阵通过；确认 3 项 `[CLEAN]` 根因（`DS-01`–`DS-03`），6 张实机缺陷截图已人工视觉复核。
  - **Slice DT（`18874`/`18884`，右侧工作台/隔离浏览器/文件与表格编辑器/Markdown/分屏/Side Chat/终端）**：377 组截图与 JSON 收据、1,861 次交互操作、16/16 桌面矩阵、88/88 严格流式（`nonStreamingCount = 0`）、0 页面错误；Wave 182 `DP-01`（策略代次）、`DP-02`、`DP-03`（`327×220`）、`DP-07` 通过，检出 `DP-04`/`DP-05`/`DP-06` 残留与 2 项新缺陷（`DT-01`–`DT-05`），8 张实机缺陷截图已人工视觉复核。

---

## 2. 共享机制横向审计结论（14 项 `[CLEAN]` 根因）

### 2.1 冷恢复停止归因共享机制（`DQ-01`，覆盖 Task 与 Mission 全入口）
- **全仓搜索调用点**：检索 `terminalizeRecoveredIncompleteAssistant` / `.terminalize(` / `completeInterruptedAssistant` / `settleRecoveredAssistant` 全仓共 7 处生产调用点：
  1. `packages/opencorvus/src/task-api/cancellation.ts:647`（待结 Task 停止波次结算）——**受影响**：未携带已接受取消上下文，先触发通用 `terminalize` 将开放回复写成 `ProcessExecutionInterruptedError` 并发布 `terminal/error`，导致随后 `publishTaskAgentCancellationStatusesAfterSettlement` 跳过已终态轮次。
  2. `packages/opencorvus/src/mission/execution-close-effects.ts:63,124,196`（Mission 中止/归档/删除关闭期结算）——**同源受影响**：同样在已确认用户关闭/中止语境下调用通用 `terminalize` 却未传递取消上下文，导致冷崩溃后的 Mission 关闭轮次同样会把未完成回复误判为 `ProcessExecutionInterruptedError` / `terminal/error`。
  3. `packages/opencorvus/src/engine/host-recovery.ts:652`、`engine/task-root-ingress-scan.ts:283`、`engine/abandoned-dispatch.ts:434`、`mission/process-recovery.ts:440`、`session/loop.ts:354`、`session/loop-compaction-control.ts:283`——无已接受取消波次，属于真实进程崩溃恢复，应继续保留 `ProcessExecutionInterruptedError` 与 `terminal/error`（明确排除，不误改）。
- **单一事实源设计**：在 `session/assistant-commits.ts` 的 `completeInterruptedAssistant` / `settleRecoveredAssistant` 及 `session/interrupted-assistant-recovery.ts` 的 `terminalizeRecoveredIncompleteAssistant` 上统一支持可选 `cancelled?: { reason: string; cancellation?: ExecutionCancellationOrigin }`：
  - 保留 `settleAbandonedProviderActivity` 写入的 `ProviderActivityOutcomeTable` 中断诊断记录；
  - 当传入 `cancelled` 时，仅因本轮崩溃抛弃产生的 `ProcessExecutionInterruptedError` 不得压过已接受的操作员取消，保留真正先于崩溃落盘的非中断错误或已有终态，否则写入 `MessageAbortedError`（携带 `cancellation` 溯源），并由 `interrupted-assistant-recovery.ts` 发布 `terminal/aborted`（携带 `final_message_id`）；
  - `task-api/cancellation.ts` 与 `mission/execution-close-effects.ts` 同步传入同一 `cancelled` 上下文。

### 2.2 实例热缓存仓库身份指纹（`DQ-02`）
- **根因**：`packages/opencorvus/src/project/instance-admission.ts:97-115` 的 `captureDotGitFingerprint` 将易变的 `.git/HEAD` 文件 `dev:ino:birthtimeNs` 纳入仓库身份指纹。常规 `git branch -m` / `git checkout` / `git switch` 会原子替换 `.git/HEAD` 导致 inode 翻转，误触 `disposeInvalidDirectory` 并阻塞排队等待活跃提示释放租约，使 `POST /session/:id/abort` 被自己待中止的流式提示死等阻塞。
- **根治**：移除 `.git/HEAD` 的文件 stat；目录型 `.git` 仅以 `.git` 目录 `dev:ino:birthtimeNs`、`.git/opencorvus` 标记文件 `dev:ino:birthtimeNs` 与规范内容、以及 `.git/commondir` 内容作为仓库身份，链接工作树保留 `.git` gitfile stat 与 `gitdir:` 指针内容。常规分支重命名/切换零误报，真实目录或 `.git` 替换（`DM-07`）仍严格返回 `409 ProjectRegisteredDirectoryConflictError`。

### 2.3 Skill 卸载与会话覆盖挂载一致性（`DQ-03`）
- **根因**：
  1. `skill/manager-sources.ts:224` 在规划卸载影响时，若项目配置未出现 `skill_mounts`/`primary_assistant_capabilities`/`skill_policy` 则直接跳过项目，完全忽略存活根会话 `session.metadata.configOverlay.skill_mounts` 中的 `default/skill/<name>` 绑定；
  2. `skill/publication-recovery.ts:754-830` 的可恢复卸载日志仅覆盖全局与项目配置文件，不清理受影响存活会话的 `configOverlay.skill_mounts`；
  3. `skill/mounts.ts:677-685` 的 `assertOverrideTarget` 即便在 `PATCH /skill/mount` 传入 `override: null`（清除覆盖）时也硬性要求该 Skill 仍处于已安装状态，导致已卸载残留无法自愈。
- **根治**：
  1. 在 `session/session-config.ts` 提供受同一 `configOverlayLocks` 与 `Database.immediateTransaction` 保护的存活根会话 `skill_mounts` 检索与可回滚叶子修补原语；
  2. 将受影响的存活根会话覆盖纳入 `prepareSkillRemoval` / `applyRemovalEffect` / `settleRemoval` 同一次可恢复日志原子提交与回滚流程（仅在无其他来源提供该 Skill 时移除其 `default/skill/<name>` 叶子，保留历史消息与执行记录）；
  3. 在 `skill/mounts.ts` 允许 `override: null` 清除已存在的过期挂载覆盖，无需目标 Skill 仍处于安装态（对并不存在的非法引用仍返回 `400 not_installed`）。

### 2.4 OpenAPI 可选 JSON 体与服务端校验器单一契约（`DR-01`）
- **根因**：`server/openapi.ts:511-546` 规定“无必填属性的 JSON 对象 Schema 视为可选请求体”，SDK 与 ACP 因此对 `/session/:id/fork` 等 5 条路由省略请求体（发送 0 字节 `application/json`）；而 `server/validator.ts:164-169` 的 `parseOptionalEmptySchema` 仅测试 `schema.safeParse(undefined)`，对未显式 `.optional()` 的全可选严格对象 Schema 误判失败返回 `400 Malformed JSON in request body`。
- **根治**：在 `server/validator.ts` 单一源头将 `parseOptionalEmptySchema` 对齐 OpenAPI 契约：先尝试 `schema.safeParse(undefined)`，失败时再尝试 `schema.safeParse({})`；任何存在必填字段、`refine` 非空约束、非对象或数组 Schema 仍严格拒收 0 字节体，无需修改任何兄弟并发路由文件即可统一覆盖全部 5 条及以上同类路由。

### 2.5 CLI 带默认值字符串选项缺失参数防护（`DR-02`）
- **根因**：`cli/run-options.ts` 中的 `format`、`color`（及 `preset`、`permission-mode` 等字符串选择项）与 `cli/cmd/export.ts` 的 `format` 遗漏 `requiresArg: true`，导致裸传 `--format` 时 Yargs 在校验前自动填入默认值并直接启动真实 LLM 轮次。
- **根治**：在洁净文件 `cli/run-options.ts`、`cli/cmd/export.ts` 与 `cli/cmd/session.ts` 中为 `format`、`color`、`preset`、`permission-mode`、`max-count` 及所有非省略式值参数补充 `requiresArg: true`（保留设计允许空值的 `--resume` 与 `--title`）。

### 2.6 JS SDK 全动词统一 Header 合并（`DR-03`）
- **根因**：`packages/sdk/js/script/build.ts:396-414` 的 `patchGeneratedSdkHeaders` 仅改写含 `"Content-Type"` 字面量的操作；所有无 `"Content-Type"` 的 `GET`/`DELETE` 操作仍生成 `{ url, ...options, ...params }`，当调用方传入类型化 `"x-opencorvus-directory"` 时 `params.headers` 整体覆盖 `options.headers`（丢弃 `If-None-Match`、`Authorization` 等 `Headers`/元组/普通对象头）。
- **根治**：在 `packages/sdk/js/script/build.ts` 中对每一个带有 `...options, ...params` 的生成方法统一注入 `headers: mergeHeaders(options?.headers, params.headers)`（保留已有 `Content-Type` 方法的三参合并），并重新生成 `packages/sdk/js/src/gen/sdk.gen.ts`，保证 `client defaults < options.headers < params.headers` 在全 HTTP 动词与全部 `HeadersInit` 形态下一致成立。

### 2.7 隔离浏览器会话级授权回环来源持久化（`DT-01`）
- **根因**：`browser-use/service.ts:287-308,325-329,395-399` 仅在 `action.kind === "navigate"`（以及 `open`/`new_tab`）时传入 `operatorOrigins(url)`；`back`、`forward`、`reload` 及点击/标签切换/DevTools 等非 navigate 请求下发空 `trusted_loopback_origins: []` 覆盖工进程 `session.networkPolicy`，触发 `worker-entry.tabs.ts` 以 `ERR_BLOCKED_BY_CLIENT` 阻断先前已授权的本地回环页面并落入 `chrome-error://chromewebdata/`。
- **根治**：在 `BrowserRuntimeHost`（`browser-use/runtime-host.ts`）的单一会话归属表上维护当前浏览器会话已显式授权的 `trustedLoopbackOrigins` 集合（随会话关闭或工进程退出自动清理，跨会话零泄漏）；在 `BrowserUseService` 每次构建网络策略时合并会话已授权来源与本次请求的 `operatorOrigins(url)`，并每次重新经过 `selfControlPlaneOrigins()` 与 `config.blocked_origins` / `config.allowed_origins` 策略过滤，仅在 `assertBrowserUrlAllowed` 校验通过后才记录新增的显式回环来源。由此 `back`/`forward`/`reload` 及页内导航无缝保持合法授权，未授权回环端口、配置封禁来源及自控平面仍严格阻断。

### 2.8 Overlay 桌面端 7 项 `[CLEAN]` 根因（零修改脏 i18n 与兄弟 CSS 文件）
- **`DS-01`**：Mission 删除确认弹窗（`MissionBoard.model.ts`、`services/mission-deletion.ts`、`app/ledger-missions.ts`）捕获已消歧的 `displayTitle`（含 `(#short4)`）与项目名/目录上下文，统一渲染至删除确认正文与成功提示。
- **`DS-02`**：Work Ledger 运行中 Mission 的 **Stop** 与 **Archive** 确认（`work-ledger/row-actions.ts`、`work-ledger/rows.tsx`、`work-ledger/model.ts`、`app/ledger-missions.ts`）统一传入已消歧的 `presentationTitle`（含 `(#short4)`）与项目上下文；运行中 Mission 归档确认改用现有归档标题（去除句末标点）并清晰说明停止运行工作与归档只读/可恢复语义，不再复用 `"Stop this Mission?"` 标题。
- **`DS-03`**：Settings → Providers 状态警示徽章（`settings.09-providers.css`）在 `.provider-auth-status` 改为左起对齐、自动换行、弹性高度（`justify-content: flex-start; text-align: start; white-space: normal; overflow-wrap: anywhere; height: auto;`），消除居中溢出导致的左右两端裁切，短徽章保持原有胶囊观感，长告警在 `1100×760` 常态与武装删除态完整可读。
- **`DT-02`**：File Editor 冲突反馈与紧凑 CSV 表格可见性（`FileEditorPane.tsx`、`workspace.03b-editor-code.css`）：将 `.file-editor-error.file-editor-compare-feedback` 移至 `{renderFileEditorBody(controller, props)}` 之上（紧贴头部操作区），并在后加载的洁净样式文件 `workspace.03b-editor-code.css` 中对分屏下 `.file-editor-body:has(.file-editor-table-preview)` 取消导致外层滚出视口的 `264px` 强硬最小高度，压缩紧凑态冲突条内边距并保留单一表体滚动区，确保最小分屏高度与 125% 缩放下冲突提示、全部恢复按钮与完整第 1 行数据同时清晰可见。
- **`DT-03`**：Markdown Document Outline 跳转（`FileEditorPane.preview-navigation.ts:202-209`）在 Markdown 符号跳转成功执行时同步调用 `reportMarkdownSectionNavigation("found")`，立即清除过期的缺失锚点错误横幅，与本地锚点链接及 Markdown Contents 路径保持单源一致。
- **`DT-04`**：Side Chat 底部状态文案（`SideChatPanel.tsx:557-560`）将本地化状态文本包入 `<span class="side-chat-status__text" title={statusText()}>{statusText()}</span>`，复用现有 `.side-chat-status > span:last-child` 省略号样式并提供悬停完整提示，零触碰兄弟占用的 `side-chat.css`。
- **`DT-05`**：右侧停靠栏分屏分隔条精度统一（`right-dock/split-interactions.ts`、`store/right-dock.ts`、`services/right-dock-persistence.ts`）：以单一千分位精度策略（下界向上取千分位 `Math.ceil(raw * 1000) / 1000`、上界向下取千分位 `Math.floor(raw * 1000) / 1000`）统一计算物理可达边界、持久化限幅、网格轨道与无障碍属性 `aria-valuemin`/`aria-valuenow`/`aria-valuemax`，确保到达物理端点时恒满足 `valuenow === valuemin` 或 `valuenow === valuemax`。

---

## 3. 分波次实施与验收计划

| 波次 | 编号 | 严重度 | 改动范围（全部 `[CLEAN]`） | 验收标准 |
|---|---|---|---|---|
| **Wave 183** | `DQ-01` | P1 | `session/assistant-commits.ts`、`session/interrupted-assistant-recovery.ts`、`task-api/cancellation.ts`、`mission/execution-close-effects.ts` | Orchestrator/Worker 冷停止落盘 `MessageAbortedError` + `terminal/aborted`，保留 provider 中断诊断与既有终态 |
| **Wave 183** | `DQ-02` | P1 | `project/instance-admission.ts` | 活跃流式提示下 `git branch -m` 不触发热缓存销毁，中止立即成功；真实目录/仓库替换仍返回 `409` |
| **Wave 183** | `DQ-03` | P2 | `session/session-config.ts`、`skill/manager-sources.ts`、`skill/publication-recovery.ts`、`skill/mounts.ts` | `POST /skill/remove` 原子清理存活会话残留挂载且支持可回滚；`PATCH /skill/mount` `override: null` 可清除过期挂载 |
| **Wave 183** | `DR-01` | P1 | `server/validator.ts` | 0 字节 `application/json` 在全部全可选对象 Schema 路由（含 `/session/:id/fork`、`/lsp/problems`、`/session/:id/config`、`/browser/:id/tabs`、`/browser/:id/devtools/clear`）通过，必填/约束 Schema 仍 400 |
| **Wave 183** | `DR-02` | P1 | `cli/run-options.ts`、`cli/cmd/export.ts`、`cli/cmd/session.ts` | 裸 `--format` / `--color` / `--max-count` 等直接校验失败退出，不误用默认值启动 LLM 轮次 |
| **Wave 183** | `DR-03` | P2 | `packages/sdk/js/script/build.ts`、`packages/sdk/js/src/gen/sdk.gen.ts` | 全 HTTP 动词（GET/DELETE/POST/PATCH）合并 `options.headers`（普通对象/`Headers`/元组）与类型化 `params.headers`，保留 `If-None-Match` -> `304` |
| **Wave 183** | `DT-01` | High | `browser-use/runtime-host.ts`、`browser-use/service.ts` | 隔离浏览器对已授权本地回环页执行 Back/Forward/Reload 成功加载不报 `ERR_BLOCKED_BY_CLIENT`；未授权回环端口、封禁来源与控制平面仍严格阻断 |
| **Wave 184** | `DS-01` | High | `MissionBoard.model.ts`、`services/mission-deletion.ts`、`app/ledger-missions.ts` | 删除重名 Mission 确认弹窗展示 `(#short4)` 与项目名/路径（EN/ZH 可见 Chromium 截图核验） |
| **Wave 184** | `DS-02` | Medium | `work-ledger/row-actions.ts`、`work-ledger/rows.tsx`、`work-ledger/model.ts`、`app/ledger-missions.ts`、`app/work-ledger-actions.ts` | Work Ledger 运行中重名 Mission 的 Stop 与 Archive 确认均含 `(#short4)` 与项目上下文，且 Archive 弹窗展示归档标题与语义 |
| **Wave 184** | `DS-03` | Medium | `styles/surfaces/settings.09-providers.css` | Providers 警告徽章在 `1100×760` 常态与武装删除态完整折行无左右裁切 |
| **Wave 184** | `DT-02` | High | `FileEditorPane.tsx`、`styles/surfaces/workspace.03b-editor-code.css` | CSV 冲突保存后冲突说明、全部恢复操作按钮与表头+完整第 1 行在紧凑分屏（100%/125%，EN/ZH）均立即可见 |
| **Wave 184** | `DT-03` | Medium | `FileEditorPane.preview-navigation.ts` | Markdown Document Outline 跳转后立即清除缺失锚点错误提示 |
| **Wave 184** | `DT-04` | Low | `SideChatPanel.tsx` | 短窄 Side Chat 开启高推理时状态文案以省略号洁净截断并具备 `title` 完整提示 |
| **Wave 184** | `DT-05` | Low | `right-dock/split-interactions.ts`、`store/right-dock.ts`、`services/right-dock-persistence.ts` | 水平与垂直分屏拖拽/键盘至物理端点时 `aria-valuenow === aria-valuemin` 或 `aria-valuemax` |

---

## 4. Delivery Ledger（交付与验证台账）

- **Wave 183 提交（后端、CLI、隔离浏览器与 JS SDK — 7 项 `[CLEAN]` 根因）**：`26cefac97`（22 files changed, +1379/-51）
  - 正向契约测试：`packages/opencorvus/test/round30-backend-astra-remediation.test.ts`（6/6 PASS，46 expect() calls）、`packages/opencorvus/test/round29-backend-astra-remediation.test.ts`（12/12 回归 PASS）、`packages/sdk/js/test/round30-sdk-headers-merge.test.ts` + `round29-sdk-headers-304.test.ts`（7/7 PASS，39 expect() calls）。
  - 静态与拓扑检查：`packages/opencorvus` / `packages/sdk/js` / `packages/transport-protocol` `tsc --noEmit` 全部 0 错误；`bun run check:module-topology -- --working-tree` 通过（13,392 条边，0 循环强连通分量）。
- **Wave 184 提交（Overlay 桌面界面 — 7 项 `[CLEAN]` 根因，零修改脏 i18n 与兄弟 CSS 文件）**：`d4e3b4a0b`（14 files changed, +192/-42）
  - 编译与规范检查：`packages/overlay` `tsc --noEmit`、`check:i18n`（6,101 top-level keys）、`vite build`（`main-CnJjvTxO.js`）、`check:renderer-surface`、`check:css-tokens`（15,663 引用 / 138 样式表 / 996 TS/TSX 全部合规）全绿。
  - 有头可见 Chromium 实机复验（端口 `18875`/`18885`，Node.js `playwright@1.65.2`，`headless: false`，`--force-device-scale-factor=1`，`pageErrors = 0`，`nonStreamingCount = 0`）：13 张高分辨率实机截图全部经人工视觉逐张核验通过（`DS-01` EN/ZH 删除弹窗含 `(#short4)` 与项目目录；`DS-02` Stop/Archive 含 `(#short4)` 与项目目录且 Archive 独立标题/按钮去句号；`DS-03` 1100×760 125% 常态与删除武装态长警示徽章完整折行零双端裁切；`DT-01` 真实 `Isolated browser` `/one`→`/two`→Back→Forward→Reload `hits=3` 零 `ERR_BLOCKED_BY_CLIENT`；`DT-02` 220px 125% EN 与 319px 100% ZH 紧凑分屏冲突置顶且全部恢复按钮与 CSV 表头/首行可见；`DT-03` Document Outline 跳转 `Point 8` 立即清除缺失锚点横幅；`DT-04` 窄分屏高推理 Side Chat 状态条单元素省略号截断且具 `title` 提示、`statusOverflowX = 0`；`DT-05` 水平分屏端点 `min 35 / now 35 / max 66` 与 `now 66 / max 66`、垂直分屏端点 `min 25 / now 25 / max 75` 严格一致）。
- **端口与工作区洁净核查**：全部 10 个第三十轮隔离端口 `18871–18875` / `18881–18885` 均已验证空闲（`OK`）；预存 6 项脏基线文件及并发兄弟任务改动均原样保留未混入提交。
- **索引与门禁**：`bun run check:architecture-index` 全绿；随后经 `git fetch origin main && git merge origin/main --no-edit` 合并远端并完整通过 `.husky/pre-push` 推送至 `origin/main`。
