# OpenCorvus Harness 深度实机审计（Snapshot Root-Role Invariant / Session Create Replay 409 & OpenAPI Parity / Multi-Field Session Search / Markdown Dynamic Fence Export / Strict Message & History Paging Queries / Mission Recovery Habit-Guard Lineage / Crash-Durable Paid Step-Finish Parts / Interrupted Phase Classifier Parity / Discovery Provider Model Count Parity / Chart PNG Direct Blob Export / Cytoscape Label Bounds Refresh & Dark Concentric Selection Ring / Embedded CSV Single Scroll Owner / Expanded Provider Escape-to-Search / Opaque Mermaid Edge-Label Backing / Rounded Mission Card Focus Ring，Slices CO–CP + CO-2）源码优化与实机复验方案

> **日期**：2026-12-28  
> **审计基线**：`12e7e2b523f5941dc4bc714926e54ea566e5495b` → `36194dc121420ab32f92340469c5f283b98f72fe`（OpenCorvus `v0.3.14`，Windows 11 + PowerShell 7 + Bun `1.4.3` + Node.js `25.7.0`）  
> **审计模式**：三路并行只读 Astra（`gpt-6.3-astra`，`xhigh`）实机隔离审计（Slice CO / Slice CO-2 / Slice CP，端口 `18681`–`18686`，复验保留端口 `18687`）  
> **审计证据目录**：`C:\Users\hengu\.gemini\antigravity\brain\5cae261b-62bc-4f19-9e3c-90b1487ff6f7\scratch\slices-co-cp\`（`report-co.md`、`report-co2.md`、`report-cp.md`、534 张原始便携式网络图形〔Portable Network Graphics, PNG〕截图 `shots-cp/` 与全部 HTTP/CLI/SQLite/SSE 原始日志）

---

## 一、Recall（原始需求、硬约束与已核实事实）

### 1.1 用户原始要求

> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 硬约束清单（来自 `AGENTS.md`）

1. **单事实来源与根因修复**：每项能力只能有一个当前实现和一个事实来源；禁止后备路径（fallback）、旧协议兼容层、双读写、影子状态、绕行补丁或 TypeScript 抑制注释。
2. **共享机制横向审计**：针对调度、恢复、并发或终态收敛异常（`CO-01`、`CO-02`、`CO2-01`、`CO2-02`、`CO2-03`），必须覆盖全部生产入口、Chat/Task/Mission 轮次、重试与重启恢复。
3. **正向契约测试与零 UI 自动化测试**：非用户界面（User Interface, UI）修复必须配备聚焦正向契约测试；禁止新增或保留以“不发生/不存在/不包含”为核心断言的负向测试；严禁新增、修改或运行任何 UI 自动化测试。
4. **可见图形用户界面（Graphical User Interface, GUI）实机视觉验收**：所有 UI 改动必须通过 Windows Node.js Playwright 启动可见 Chromium（`headless: false`）访问服务端实际构建产物 `http://127.0.0.1:18687/ui/`（禁止独立 Vite），捕获完整视口 PNG 截图并由主 agent 逐张高清人工审图确认。
5. **共享工作区保护与精确提交**：全仓存在并发兄弟任务的未提交改动（含 `matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json` 及若干 `engine/`/`mcp/`/`pty/`/`overlay/` 文件），严禁触碰、暂存或回退任何无关文件；全部 37 个候选源码目标经碰撞检测 `TOTAL_CHECKED=37 DIRTY_MATCHES=0`（100% `[CLEAN]`）；所有改动按职责拆分精确提交，并在拉取合并 `origin/main` 后经完整 `.husky/pre-push` 自动推送（严禁 `git reset`、`git clean`、`git rebase`、`--force`、`--no-verify`）。
6. **凭据隔离**：复验严格隔离 `OPENCORVUS_HOME`，不写入 `auth.json`（`AUTH_FILES=0`），不将密钥写入任何日志、规格或提交。

### 1.3 三路只读实机审计汇总

| 切片 | 端口 | 覆盖范围与运行量 | 隔离校验 | 确证缺陷数 |
| --- | --- | --- | --- | ---: |
| **Slice CO**（后端记忆、导入导出、回放/回退、分页与非 Matrix 通道） | `18681`–`18682` | 747 次超文本传输协议（Hypertext Transfer Protocol, HTTP）请求、77 次命令行界面（Command-Line Interface, CLI）命令、40 次 SQLite 只读查询、74 帧服务器推送事件（Server-Sent Events, SSE）、2 次冷重启 | `REPO_WRITES=0`, `AUTH_FILES=0`, `PORT_18681/18682_LISTENERS=0` | **5 项**（`CO-01` High, `CO-02`–`CO-04` Medium, `CO-05` Low） |
| **Slice CO-2**（真实 `google/gemini-3.1-flash-lite-preview` 流式执行、压缩、回退、Mission 与强杀恢复） | `18683`–`18684` | 18 轮实时操作员交互、91 次计费调用（729,051 tokens / USD 0.136466600，9/9 会话与 SQLite 100% 对账一致）、4 次冷重启（含 2 次流中 `taskkill /F` 强杀）、0 次 HTTP 409 | `REPO_WRITES=0`, `AUTH_FILES=0`, `PORT_18683/18684_LISTENERS=0` | **3 项**（`CO2-01` High, `CO2-02`–`CO2-03` Medium） |
| **Slice CP**（可见 GUI Chromium 16 组合桌面矩阵） | `18685`–`18686` | 16/16 桌面组合矩阵（`1280×720`/`1440×900` × `zh-CN`/`en-US` × 浅/深色 × `100%`/`110%`）、8 份真实 `diagram@1`/`chart@1`/`code@1`/`document@1`/`dashboard@1`/`network@1` 产物、Mission 看板与草稿、Artifact Space、多格式预览与全量 13 个设置页、534 张原始 PNG 截图（主 agent 已全量高清复核全部 8 项代表性缺陷原图）、`pageerror=0` | `REPO_WRITES=0`, `AUTH_FILES=0`, `PORT_18685/18686_LISTENERS=0` | **8 项**（`CP-01`–`CP-04` P2, `CP-05`–`CP-08` P3） |

### 1.4 已读取核心源码与全仓检索结论

- **后端已读并核实**：`packages/opencorvus/src/cli/cmd/import.ts`、`session/index.ts`、`protocol/message-identity.ts`、`server/routes/session/lifecycle.ts`、`server/error-handler.ts`、`server/query-schema.ts`、`server/validator.ts`、`session/session-queries.ts`、`chat/session.ts`、`cli/execution/export.ts`、`conversation/history-window.ts`、`server/routes/session/messages.ts`、`mission/process-recovery.ts`、`session/habit-guard.ts`、`session/processor-stream-attempt.ts`、`session/processor-provider-step.ts`、`session/processor-tool-batch.ts`、`session/assistant-commits.ts`、`session/interrupted-assistant-recovery.ts`、`session/permission-continuation.ts`、`session/provider-activity-facts.ts`、`session/message-row-writers.ts`、`provider/discovery/probes.ts`。
- **前端已读并核实**：`packages/overlay/src/components/interactive-artifact/{localized-vega-view.ts,chart-exports.ts,ChartArtifact.tsx,NetworkArtifact.tsx,theme-color.ts,TableArtifact.tsx,DiagramArtifact.tsx}`、`components/WorkspaceTablePreview.tsx`、`components/settings/providers/{views.tsx,model.ts,provider-view-model.tsx}`、`components/ui/SearchField.tsx`、`styles/surfaces/{workspace.03a-editor-preview.css,messages.06-artifact-shell.css,mission-board.01-board.css}`，以及 Cytoscape `bounds.mjs`/`rendered-style.mjs`/`properties.mjs`/`canvas/index.mjs`。
- **全仓冲突检测**：全部 37 个候选文件 `TOTAL_CHECKED=37 DIRTY_MATCHES=0`（100% `[CLEAN]`）。

---

## 二、共享机制横向审计（按 `AGENTS.md` 第一节硬要求）

1. **会话类型与消息角色不变量横向审计（`CO-01`）**：
   - **生产入口**：CLI `opencorvus import`（`cli/cmd/import.ts`）与 `Session.importSnapshot`（`session/index.ts`）；消费入口：`GET /session/:id/conversation`、`GET /session/:id/conversation/history`、`protocol/message-identity.ts:overlayMeta`。
   - **根因**：`overlayMeta` 强制 `kind === "root"` 会话只能容纳 `role === "user"` 消息、`kind === "root"` 不得有 `parentID`、`role === "assistant"` 不得有 `author === "user"`，但 `Session.importSnapshot.schema` 未执行同一不变量校验，导致含 assistant 回复的 `root` 快照成功落盘后两个对话阅读接口永久 500。
   - **共性根治**：在 `protocol/message-identity.ts` 抽出单一权威校验函数 `validateSessionMessageRole`，由 `overlayMeta` 与 `Session.importSnapshot.schema` 共同调用，在写入附件或任何 SQLite 行前即以精确路径 `messages[i].info.role` 拒绝不合法快照。
2. **会话创建幂等重放冲突横向审计（`CO-02`）**：
   - **生产入口**：`POST /session`（含 `x-opencorvus-request-id` 头）汇入 `Session.createWithRequestID`（`session/index.ts:213-235`）。
   - **根因**：已存在同名 `requestID` 但 `kind`/`parentID`/`directory` 语义冲突时抛出裸 `Error`，被 `error-handler.ts` 降级为 HTTP 500 `UnknownError`，且 OpenAPI `POST /session` 未声明 `x-opencorvus-request-id` 请求头、409 冲突与 410 已删除响应。
   - **共性根治**：定义类型化错误 `SessionCreateReplayConflictError`（映射 409）并在 `POST /session` 路由声明头参数、409 与 410 契约，匹配 OpenAPI 与运行时单一事实来源。
3. **Mission 崩溃恢复交付复核血缘横向审计（`CO2-01`）**：
   - **生产入口**：Mission 强杀重启后 `mission/process-recovery.ts:312-341` 创建 `author: "OpenCorvus runtime recovery"` 的唤醒消息，并在 `extra.wake_reason` 持久化 `interruptedAssistantMessageIDs`；随后的交付复核与 hook 续跑经过 `session/habit-guard.ts:132-175,308-325,397-415`。
   - **根因**：`habit-guard.ts` 仅从当前唤醒/hook 链的 `acceptedInputMessageIDs` 中过滤 `isOriginalUserMessage`，对于进程恢复唤醒与后续 hook 续跑，该集合恒为空，导致复核提示中的 `userRequest` 为空串、错误拦截两次 17,500 字符完整回答并退化为 `OK`。
   - **共性根治**：在 `session/habit-guard.ts` 建立单一持久化交付血缘解析器 `resolveDeliveryLineage`，识别同会话同 Mission 下的 `mission.process_recovery` 唤醒消息并沿其 `interruptedAssistantMessageIDs` 递归追溯原中断助手的 `acceptedInputMessageIDs` 与前期已执行工具，统一供 `userRequest`、`persistedTurnIdentity.inputMessageIDs` 与工具账本使用，保留唤醒消息自身真实作者身份且不伪造用户消息。
4. **已计费 Provider 步骤持久化与中断阶段分类横向审计（`CO2-02` / `CO2-03`）**：
   - **生产入口**：Chat/Task/Mission 共享流式处理器（`processor-stream-attempt.ts`、`processor-provider-step.ts`、`processor-tool-batch.ts`）与共享崩溃恢复提交路径（`interrupted-assistant-recovery.ts`、`permission-continuation.ts`、`assistant-commits.ts`、`provider-activity-facts.ts`）。
   - **根因**：(a) `processor-stream-attempt.ts:628` 在存在待执行工具批次时将 `step-finish` part 滞留在进程内存等待工具结束后附着 `snapshot`，一旦在权限/问答/工具等待期间遭遇强杀，`step-finish` 永久丢失；(b) `assistant-commits.ts:130-135` 将被 `settleAbandonedProviderActivity` 终结的中断活动经通用 `Message.fromError(new Error(...))` 构造，抹除了 `phase: "provider_stream"`，而第 158 行在 provider 已完成且 `finish="tool-calls"`、缺 `step-finish` 时又把等待本地工具的助手误判为 `phase: "provider_stream"`。
   - **共性根治**：(a) 在 `finish-step` 接收当刻立即以稳定 `stepFinishPartID` 持久化 `step-finish` part（先于工具执行），工具批次完成后仅在 `captureStepEnd()` 产出 `snapshot` 时更新同一 part 行附着 `snapshot`；(b) 在 `settleRecoveredAssistant` 中依据持久化 `providerOutcomes` 一次性判定 `phase`（`allProviderActivitiesDone ? "post_provider_finalization" : "provider_stream"`），对 `ProcessExecutionInterruptedError` 统一通过类型化构造器携带该 `phase`，覆盖 Chat、Task 与 Mission 全路径。

---

## 三、全量根因修复方案（16 项实现覆盖全部 16 项确证发现）

### 3.1 后端、协议与 CLI 修复（9 项：`CO-01`–`CO-05`、`CO2-01`–`CO2-03`、`CP-05`）

| 编号 | 缺陷摘要 | 目标源码文件（100% `[CLEAN]`） | 单事实来源修复方案 |
| --- | --- | --- | --- |
| **CO-01** | 导入含 assistant 的 `root` 快照致对话读取 500 | `protocol/message-identity.ts`, `session/index.ts` | 抽出 `validateSessionMessageRole` 共用于 `overlayMeta` 与 `Session.importSnapshot.schema`，在落盘前以精确字段路径拒绝非法快照。 |
| **CO-02** | `POST /session` 重放不同语义返回 500 | `session/index.ts`, `server/routes/session/lifecycle.ts`, `server/error-handler.ts` | 抛出类型化 `SessionCreateReplayConflictError`（409），并在 `POST /session` OpenAPI 声明 `x-opencorvus-request-id` 头、409 与 410 响应。 |
| **CO-03** | 全局与侧栏会话搜索漏匹配 ID 或目录 | `session/session-queries.ts`, `chat/session.ts` | 抽出共享多字段搜索谓词 `literalSessionFieldsSearchCondition`（`title`、`id`、`directory`）统一用于 `/session/global`、`/coding/chat/sessions` 与 `/coding/work/sessions`。 |
| **CO-04** | Markdown 导出固定三反引号被内嵌代码块破坏 | `cli/execution/export.ts` | 新增 `formatMarkdownFencedBlock` 动态计算最长连续反引号长度 +1（最少 3 个），统一包裹 `code@1` 与 `diagram@1` 源码。 |
| **CO-05** | `/conversation/history` 与 `/message` 静默忽略错误分页参数 | `conversation/history-window.ts`, `server/routes/session/messages.ts` | 将 `ConversationHistoryFields` 与 `GET /:sessionID/message` query 契约改为 `z.strictObject`，以 400 拒绝未知分页键并保持合法分页与全量读取不变。 |
| **CO2-01** | Mission 进程恢复交付复核丢失原始操作员请求 | `session/habit-guard.ts` | 新增同会话同 Mission 持久化交付血缘解析器，沿 `mission.process_recovery` 唤醒的 `interruptedAssistantMessageIDs` 恢复原始操作员请求、引用白名单与前期工具账本。 |
| **CO2-02** | 工具等待期强杀丢失已计费 `step-finish` part | `session/processor-provider-step.ts`, `session/processor-stream-attempt.ts` | 在 `finish-step` 即刻落盘稳定 ID 的 `step-finish` part，工具批次结束后仅向同一 part 更新附着 `snapshot`。 |
| **CO2-03** | 中断恢复阶段分类倒置与缺失 | `session/assistant-commits.ts` | 基于持久化 `providerOutcomes` 单点判定 `phase`（`provider_stream` vs `post_provider_finalization`），并确保被终结的流式中断与已完成 provider 等待工具的中断均携带准确 `phase`。 |
| **CP-05** | 本地环境发现与可用供应商对同一 Google 显示 31/38 冲突模型数 | `provider/discovery/probes.ts` | 保持默认聊天筛选用于挑选 `firstModel`/`sampleModels`，但 `modelCount` 统一报告完整目录数 `allModels.length`，与 `Available providers` 单源一致。 |

### 3.2 前端桌面工作台修复（7 项：`CP-01`–`CP-04`、`CP-06`–`CP-08`，零改脏 i18n 文件）

| 编号 | 缺陷摘要 | 目标源码文件（100% `[CLEAN]`） | 单事实来源修复方案 |
| --- | --- | --- | --- |
| **CP-01** | **P2** 图表 PNG 下载恒报 `Invalid chart data URL` | `interactive-artifact/localized-vega-view.ts`, `interactive-artifact/chart-exports.ts`, `test/harness-slices-by-bz-ui-contracts.test.ts` | 在 `LocalizedVegaView` 提供单一 `toPngBlob(scaleFactor)` 编码入口（`toImageURL("png")` 复用之），`buildChartArtifactExports` 直接请求 `Blob` 交付下载服务并同步更新单测。 |
| **CP-02** | **P2** 选中网络节点后站名首尾字符被裁切 | `interactive-artifact/NetworkArtifact.tsx` | 字体缩放 `style.update()` 后同步调用 `elements.boundingBox({ useCache: false })` 强制重新测量文本宽度与重算 `labelBounds`，再执行 `graph.fit()` 与 `graph.forceRender()`。 |
| **CP-03** | **P2** 分屏 CSV 翻页后首条记录与表头停留在裁切区上方 | `styles/surfaces/workspace.03a-editor-preview.css`, `interactive-artifact/TableArtifact.tsx` | 为嵌入式表格收口单一纵向滚动归属（`.file-editor-table-preview` 不再叠加外层滚动，`.msg-artifact-table__scroll` 取消 156px 硬下限改为 `min-height: 0`），翻页时重置滚动容器顶部，表头与分页条始终可达。 |
| **CP-04** | **P2** Providers 搜索结果按 Enter 展开后按 Escape 直接退出设置页 | `settings/providers/views.tsx`, `settings/providers/provider-view-model.tsx` | 在展开面板 `.provider-row-key` 上绑定单源 Escape 处理：若无打开的弹出层且 API key 输入框无未保存草稿，交还焦点至搜索框并消费事件，不再冒泡关闭整个 Settings 弹窗。 |
| **CP-06** | **P3** Mermaid 流程图连接线穿透分支标签文字 | `interactive-artifact/DiagramArtifact.tsx` | 在共享 `mermaid.initialize` 的 `themeCSS` 中为 `.edgeLabel rect.background` 声明主题感知不透明底色（`opacity: 1`），随生成 SVG 自动作用于全部视图与 SVG 导出。 |
| **CP-07** | **P3** Mission 卡片键盘焦点框在圆角处断裂 | `styles/surfaces/mission-board.01-board.css` | 由父卡片 `.mission-board-card:has(> .mission-board-card__open:focus-visible)` 沿卡片圆角绘制内嵌焦点轮廓，保持 `Edit request`/`Start` 按钮独立焦点环不受影响。 |
| **CP-08** | **P3** 深色模式下未分组网络节点选中边框融入填充色 | `interactive-artifact/NetworkArtifact.tsx` | 使用 Cytoscape 原生 `outline-width` / `outline-color` / `outline-offset` 配合 `surface` 间隔色为 `node:selected` 绘制清晰同心选中外环，独立于节点分组填充色。 |

---

## 四、验证与验收计划

1. **后端正向契约与回归测试**：新增 `packages/opencorvus/test/harness-slices-co-cp-backend-remediation.test.ts` 覆盖全部 9 项后端/CLI/恢复/发现修复（零负向测试）；运行关联回归测试、`packages/opencorvus typecheck`、`check:module-topology`。
2. **前端纯逻辑正向单元测试**：更新 `test/harness-slices-by-bz-ui-contracts.test.ts` 并新增 `packages/overlay/test/harness-slices-co-cp-ui-contracts.test.ts`；运行 `test:unit`、`check:i18n`、`check:css-tokens` 与隔离快照 `packages/overlay typecheck`。
3. **干净 `HEAD` 快照 SDK/OpenAPI/Docs 同步与 Overlay 构建**：构建隔离 `HEAD` 快照，执行 `packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check` 与 `packages/overlay build`，同步 `CO-02` / `CO-05` 产生的 OpenAPI/SDK/文档变更。
4. **端口 `18687` 实机后端与可见 GUI Chromium（`headless: false`）视觉复验**：
   - 使用 `home-cp` 与 `work-cp/atlas-desk` 隔离副本（`AUTH_FILES=0`）在 `http://127.0.0.1:18687/ui/` 加载新构建产物，实机复验 `CO-01`–`CO-05`、`CP-01`–`CP-08`（含真实下载并校验两个图表 PNG 文件头 `\x89PNG`、选中 `Station A1` 无裁切且深色双环高亮、分屏 `stations.csv` 翻第 2 页立即完整可见表头与 `Harbor-051`、Providers 展开按 Escape 焦点精准返回搜索框且 Google 均显示 `38 models`、Mermaid 流程图 `Valid`/`Invalid` 不透明底色无穿透、Mission 卡片深色圆角完整焦点环），逐张高清人工审图确认，`pageErrors=0`、`consoleErrors=0`。
5. **台账回填、清理与推送**：回填第五节台账，清理临时快照与复验目录，拉取合并 `origin/main` 并经完整 `.husky/pre-push` 自动推送。

---

## 五、交付台账（实施与复验结果）

### 5.1 提交清单

| 阶段 | 提交哈希 | 说明 |
| --- | --- | --- |
| 方案落盘与索引注册 | `253b268ce` | 写入 Slices CO–CP + CO-2 方案规格并登记于 `specs/README.md` 与 `specs/records/2026-12/README.md` |
| 后端、协议、恢复与 CLI 修复（9 项） | `ad2dc8de5` | 19 文件（`CO-01`–`CO-05`、`CO2-01`–`CO2-03`、`CP-05` + `step-finish` 写一次 `snapshot` 附着与 `FileCheckpoints.mutationBatches` 上界修复 + 正向契约测试） |
| 前端桌面工作台修复（7 项） | `68d5597f2` | 13 文件（`CP-01`–`CP-04`、`CP-06`–`CP-08` + 纯逻辑单元测试） |
| OpenAPI / JS SDK / API 文档同步 | `1a6c9cebe` | 5 文件（`packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts`、中英文 `api.mdx`） |
| `CP-03` 实机视觉复核精修 | `45b51e762` | 4 文件（保留 `136px` 最小表格可视高度、粘性底部 `Previous/Next` 分页栏与翻页时外层滚动同步对齐至表头与首行顶部 + 单元测试） |

### 5.2 自动化校验与构建结果

- **后端正向契约与关联回归测试**：`bun test --cwd packages/opencorvus test/harness-slices-co-cp-backend-remediation.test.ts test/harness-slices-cc-cd-backend-remediation.test.ts test/provider/provider-discovery.test.ts test/session/habit-guard.test.ts` — **38 pass, 0 fail（215 expect() calls）**。
- **模块拓扑检查**：`bun run check:module-topology` — **通过（2,146 模块，12,644 静态边，0 静态环，0 动态环，11 clean imports）**。
- **前端纯逻辑正向单元测试与国际化校验**：`bun test --cwd packages/overlay test/harness-slices-by-bz-ui-contracts.test.ts test/harness-slices-co-cp-ui-contracts.test.ts` — **10 pass, 0 fail（49 expect() calls）**；`bun run --cwd packages/overlay check:i18n` — **通过（2 locales, 6,052 top-level keys）**。
- **类型检查、OpenAPI/SDK 与 Overlay 构建（干净 `HEAD` 快照）**：
  - `packages/opencorvus typecheck`：0 错误；
  - `packages/sdk/js build` + `packages/sdk/js typecheck`：通过；
  - `bun run docs:api` + `bun run api:routes-check`（7 rules, 73 files, 14 streams）+ `bun run docs:check`（483 ops, 29 groups）：全部通过；
  - `packages/overlay typecheck` + `packages/overlay build`（最终产物 `assets/main-CT23i8E3.js`，`renderer public surface check passed`）：全部通过。

### 5.3 端口 `18687` 实机后端与可见 GUI Chromium（`headless: false`）复验结果

- **复验脚本与报告**：`scratch/slices-co-cp/verify-18687.mjs` → `verify-18687-report.json`；服务端由干净 `HEAD` 快照直接提供构建产物 `http://127.0.0.1:18687/ui/`（实际加载 `assets/main-CT23i8E3.js`，未启动 Vite），隔离副本 `verify-home-cp`（`AUTH_FILES=0`，零 LLM 调用），退出 `POST /shutdown` 返回 `200 ok`、退出码 `0`，浏览器 `pageErrors=0`、`consoleErrors=0`。
- **后端实机验证**：
  - `CO-01`：CLI `import` 拒绝含 assistant 消息的 `root` 快照（`exitCode=1`，返回 `requires role=user`）；
  - `CO-02`：`POST /session` 同 `x-opencorvus-request-id` 重放一致载荷返回 `200` 且同一 ID，冲突 `kind` 返回 `409 SessionCreateReplayConflictError`；
  - `CO-03`：`/session/global?search=<id>` 与 `?search=atlas-desk` 分别精确命中（`byIdFound=true`, `byDirCount=5`）；
  - `CO-05`：`/conversation/history?tail_limit=2`、`/message?tail_limit=2`、`/message?before=...&limit=2` 均返回 `400`，合法 `/message?limit=2` 返回 `200`；
  - `CP-05`：`/provider` 与 `/provider/discovery` 对 Google 均报告 `38 models`（`match=true`）。
- **高清人工视觉审图清单（全部 9 张视口 PNG + 2 份真实下载 2× 图表 PNG 均已高清逐张复核）**：
  - `CP-01`：`verify-shots-cp/verify-cp01-tide-png.png`（下载 `Atlas tide.png`，`108,766` 字节，真实 `\x89PNG` 文件头，高清已检视）、`verify-shots-cp/verify-cp01-wind-png.png`（下载 `Atlas wind.png`，`71,016` 字节，真实 `\x89PNG` 文件头，高清已检视），零 `Action failed` 提示；
  - `CP-02` & `CP-08`：`verify-shots-cp/verify-cp02-cp08-network-dark.png`（选中 `Station A1` 展开底部详情条后，`Station A1`–`D2` 全部 8 站名完整无裁切，且 `Station A1` 外围显示清晰同心暗隙 + 高亮白环）；
  - `CP-03`：`verify-shots-cp/verify-cp03-csv-page2.png`（`1280×720` 深色 `110%` 右侧分屏 `191.5px` 窄窗内滚动至底部点击 `Next` 后，表头 `Station..Rainfall`、首行 `Harbor-051` 及粘性底部 `Previous 2 / 2 Next` 立即同屏完整可见，零人工回滚）；
  - `CP-04`：`verify-shots-cp/verify-cp04-provider-esc.png`（搜索 `google` → `ArrowDown` → `Enter` 展开后单次按 `Escape`，Settings 保持打开、Google 折叠收回且焦点精准返回搜索输入框）；
  - `CP-05`：`verify-shots-cp/verify-cp05-provider-counts.png`（搜索 `gemini-3.1-flash-lite-preview`，`Local Environment Discovery` 与 `Available providers` 两处 Google 同显 `38 models`）；
  - `CP-06`：`verify-shots-cp/verify-cp06-mermaid-flow-dark.png`（`zh-CN` 深色 `110%`，`.edgeLabel rect` `opacity=1`、`fill=rgb(25, 25, 28)`）与 `verify-shots-cp/verify-cp06-mermaid-flow-light.png`（`en-US` 浅色 `110%`，`opacity=1`、`fill=rgb(255, 255, 255)`），`Valid`/`Invalid` 均无连接线穿透；
  - `CP-07`：`verify-shots-cp/verify-cp07-mission-focus-dark.png` 与 `verify-shots-cp/verify-cp07-mission-focus-light.png`（`Harbor telemetry · Morning watch` 键盘焦点框沿 `17.6px` 圆角四角连续完整，零断裂）。

### 5.4 清理与隔离核验

- 临时快照与复验目录（`head-snapshot`、`verify-home-cp`、`verify-tmp-cp`）已清理，保留三路审计报告、原始截图 `shots-cp/`、复验截图 `verify-shots-cp/` 与 `verify-18687-report.json`。
- 全复验范围 `AUTH_FILES=0`，端口 `18681`–`18687` 监听数为 `0`，并发兄弟工作区文件 100% 保持原样未触碰。
