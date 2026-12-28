# Round 23 OpenCorvus Harness 实机审计与单源根因优化（Slices CO–CR，端口 18711–18725）

> 状态：已完成并实机复验（Wave 169 后端 + Wave 170 界面均已精确提交并完成验证）
> 创建日期：2026-12-28
> 对应波次：Wave 169（Backend 与共享契约）、Wave 170（Overlay Web UI 体验、焦点与预览/图表/表格导出交互）
> 隔离实机审计端口：Slices CO–CR `18711–18714`（流式 Mock `18721–18724`）；实机复验端口：`18715` / `18725`

## Recall

### 用户原始要求
- 持续指挥 Astra（`codex-cli 0.177.0`、`gpt-6.3-astra`、`xhigh`）对 OpenCorvus Harness 进行隔离实机只读审计，深挖代码库与真实运行链路中的破碎感、矛盾感和历史债，并直接对源码实施单源根因优化。

### 验收指标与硬约束
1. **单事实来源（Single Source of Truth）**：修复真实根因，不加后备路径、旧协议兼容层、双读写或影子状态；所有大语言模型（Large Language Model，LLM）交互必须严格流式（`nonStreamingCount = 0`）。
2. **工作区并发隔离（`AGENTS.md` 第六节）**：本轮执行期间存在并行会话的未提交工作区改动，严格只修改 `[CLEAN]` 文件，绝不触碰、覆盖或暂存任何并行脏文件（`packages/opencorvus/src/server/error-handler.ts`、`packages/opencorvus/src/server/routes/session/lifecycle.ts`、`packages/opencorvus/src/server/routes/session/messages.ts`、`packages/opencorvus/src/session/index.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts` 等），对强依赖并行脏文件的 4 项（及 `CO-13` 中 `messages.ts` 子项）明确标记 `[DEFERRED-DIRTY]` 并留待主线合并后再做。
3. **测试与视觉验收纪律（`AGENTS.md` 第三、四节）**：
   - 后端改动覆盖聚焦正向契约测试（禁止负向断言测试）；通过 `tsc --noEmit`、`bun run check:module-topology`、路由契约检查与 API 文档检查。
   - 用户界面（User Interface，UI）改动禁止编写或运行任何 UI 自动化测试；必须使用独立端口 `18715` + 流式 Mock `18725`（`nonStreamingCount = 0`），通过 Node.js Playwright 启动可见桌面端 Chromium（`headless: false`）在真实编译产物 `http://127.0.0.1:18715/ui/` 上完成交互复验并逐张人工视觉核验截图（禁止单独启动 Vite）。
4. **提交与推送纪律**：精确路径提交（Wave 169 后端、Wave 170 界面、Spec 归档与双 README 索引），先 `git fetch origin main && git merge origin/main --no-edit`（禁止 rebase / force push），再经完整 `.husky/pre-push` 门禁推送（禁止 `--no-verify`）。

### 已读资料与实机只读审计摘要（Slices CO–CR）
- **Slice CO**（后端全链路 `18711`/`18721`）：849 次超文本传输协议（Hypertext Transfer Protocol，HTTP）调用、4,375 条服务器推送事件（Server-Sent Events，SSE）、420 次流式 LLM 调用（`nonStreamingCount = 0`）、214 次只读 SQLite 核查、49 次命令行界面（Command-Line Interface，CLI）运行、7 次冷重启；Round 22 回归 5/6 通过（`CK-04` 空键名重复键 `""` 漏检 -> `CO-05`），共确认 **13 项发现（`CO-01`–`CO-13`：8 P2、5 P3）**。
- **Slice CP**（后端全局任务、Provider、Skill、目录、专家团 `18712`/`18722`）：808 次 HTTP、21 条 SSE / 641 事件、189 次流式 LLM（`nonStreamingCount = 0`）、50 次只读 SQLite、13 次 CLI、3 次冷重启；Round 22 回归 5/7 通过（`CK-03` Task body `requestID` 缺 200 字符上限 -> `CP-01`），共确认 **6 项发现（`CP-01`–`CP-06`：3 P2、3 P3）**。
- **Slice CQ**（桌面端可见 Chromium 交互与无障碍焦点 `18713`/`18723`）：**Round 22 回归 7/7 全部通过**，551 组截图/文档对象模型（Document Object Model，DOM）采集、871 次真实交互、178 次流式 LLM（`nonStreamingCount = 0`）、0 次 `pageErrors`，共确认 **8 项发现（`CQ-01`–`CQ-08`：4 Medium、4 Low，全部 `[CLEAN]`）**，8 张核心缺陷截图均已完成视觉核验。
- **Slice CR**（桌面端可见 Chromium 预览/图表/表格/高缩放分栏 `18714`/`18724`）：**Round 22 回归 5/5 全部通过**，365 组截图/DOM 采集、1,046 次真实交互、72 次流式 LLM（`nonStreamingCount = 0`）、2 次 `pageErrors`（均源自 `CR-03`），共确认 **4 项发现（`CR-01`–`CR-04`：1 High、3 Medium，全部 `[CLEAN]`）**，6 张核心缺陷截图均已完成视觉核验。

### 全仓搜索结论与共享机制横向核查
- **重复 JSON 键检测（`CO-05`）**：全仓共 6 处消费点（`server/json-duplicate-key.ts`、`server/validator.ts` ×3、`cli/cmd/import.ts`、`server/routes/rsi.ts`、`server/routes/squad-route-operations.ts`），全部 `[CLEAN]` 且均误用真值判断 `if (duplicateKey)` 导致根级重复空键 `""` 漏检，同时 `filter(part.length > 0)` 丢弃空父键路径。
- **会话删除事件广播（`CO-01`、`CO-02`）**：`task-api/retention.ts`、`task-api/retention-boundaries.ts`、`protocol/store.ts`、`server/routes/global-events.ts`、`server/routes/app.ts` 全部 `[CLEAN]`。根因是 `global-events.ts` 250ms 轮询器仅挂在 `/global/event` 生命周期上，且在 `Bus` 持久 outbox 异步排空前直接以无 `occurrenceID` 信封向 `GlobalBus` 补发，而本地 SSE 监听器收到 `Bus` 带 `occurrenceID` 投递后无条件再次写出，造成并发删除 100% 双播，且单独订阅 `/event` 无法感知跨进程 CLI 删除。
- **取消压缩上下文丢失（`CO-04`）**：`session/compaction.ts` 与 `session/loop-compaction-control.ts` 全部 `[CLEAN]`。根因是 `SessionCompaction.process` 在流中止时用降级后的 `Message.AbortedError` 丢弃了 `abort.reason`（含完整 `sessionID`/`source`/`requestID` 的 `ExecutionCancellationError`），且 `executeCompactionControl` 落盘 `SessionControl.fail` 时未向 `compactionControlFailurePayload` 传入 `{ sessionID, controlID }`。在源头修复即可令首次响应、即时重放与冷重启重放完全一致，无需改动脏文件 `messages.ts`。
- **专家团替换依赖提示（`CP-06`）**：全仓仅 `expert-squad/manager/uninstall.ts`（2 处卸载）与 `server/routes/squad-route-operations.ts`（`assertReplacementSkillMountsCompatible` 替换、`replacePackageReferences` 卸载后清理）调用 `squadRemovalDirectories`，全部 `[CLEAN]`。

---

## 裁决与实施清单

### Wave 169 — Backend 与共享契约（14 项全量修复 + 1 项洁净半部 + 4 项并行脏文件延后）

| 编号 | 级别 | 洁净度 | 根因与单源修复方案 | 目标文件 |
|---|---|---|---|---|
| `CO-01` | P2 | `[CLEAN]` | 在物理/逻辑删除事务中绑定确定性 `occurrenceID` 并存入 `session.deleted` 协议事件 payload；统一外部删除发现与本地 `Bus` 投递经过同一按 `occurrenceID` / `sessionID` 去重且携带 `occurrenceID` 的共享发布器，彻底消除单次删除双播。 | `packages/opencorvus/src/protocol/store.ts`, `packages/opencorvus/src/task-api/retention.ts`, `packages/opencorvus/src/task-api/retention-boundaries.ts`, `packages/opencorvus/src/server/routes/global-events.ts` |
| `CO-02` | P2 | `[CLEAN]` | 将跨进程删除轮询器生命周期抽象为共享订阅句柄，同时由 `/global/event` 与项目级 `/event` 引用计数持有，按监听器既有 `directory` 过滤分发。 | `packages/opencorvus/src/server/routes/global-events.ts`, `packages/opencorvus/src/server/routes/app.ts` |
| `CO-03` | P2 | `[DEFERRED-DIRTY]` | 需修改 `server/routes/session/messages.ts`（并行会话未提交修改中），本轮不碰脏文件，延后处理。 | — |
| `CO-04` | P2 | `[CLEAN]` | 在 `SessionCompaction.process` 中当流因 `ExecutionCancellationError` 中止时保留真实取消错误而非降级为无上下文的 `Message.AbortedError`；在 `loop-compaction-control.ts` 中向 `compactionControlFailurePayload` 传入 `{ sessionID, controlID }` 并在 `findCompactionCancelledError` 中补齐空 `sessionID` 与缺失 `controlID`。 | `packages/opencorvus/src/session/compaction.ts`, `packages/opencorvus/src/session/loop-compaction-control.ts` |
| `CO-05` | P2 | `[CLEAN]` | `findDuplicateJsonObjectKey` 保留空父键路径并确保所有 6 处消费点一律使用 `duplicateKey !== undefined` 判定，使根级 `{"":1,"":2}` 及嵌套空键在 CLI `import` 与全部 HTTP JSON 路由均返回 400/导入失败。 | `packages/opencorvus/src/server/json-duplicate-key.ts`, `packages/opencorvus/src/server/validator.ts`, `packages/opencorvus/src/cli/cmd/import.ts`, `packages/opencorvus/src/server/routes/rsi.ts`, `packages/opencorvus/src/server/routes/squad-route-operations.ts` |
| `CO-06` | P2 | `[DEFERRED-DIRTY]` | 需修改 `session/index.ts`、`server/routes/session/lifecycle.ts`、`server/error-handler.ts`（均处于并行脏状态），本轮延后。 | — |
| `CO-07` | P2 | `[DEFERRED-DIRTY]` | 需修改 `server/error-handler.ts`（并行脏状态），本轮延后。 | — |
| `CO-08` | P3 | `[DEFERRED-DIRTY]` | 需修改 `session/index.ts` 与 `server/routes/session/lifecycle.ts`（并行脏状态），本轮延后。 | — |
| `CO-09` | P3 | `[CLEAN]` | 将 `POST /permission/:requestID/reply` 公共请求体 schema 设为 `.strict()`，拒绝未知字段。 | `packages/opencorvus/src/server/routes/permission.ts` |
| `CO-10` | P2 | `[CLEAN]` | `POST /permission/grants/:grantID/revoke` 在执行撤销前通过 `validateOptionalJsonRequestBody(c.req.raw, z.object({}).strict())` 拒绝畸形/重复键/非空请求体。 | `packages/opencorvus/src/server/routes/permission.ts` |
| `CO-11` | P3 | `[CLEAN]` | 为 `GET /permission`、`/permission/grants`、`/permission/history` 添加 `validator("query", z.object({}).strict())`（框架对项目目录路由自动放行单值 `directory`）。 | `packages/opencorvus/src/server/routes/permission.ts` |
| `CO-12` | P3 | `[CLEAN]` | 在 `POST`/`PATCH /continuous-goal/:kind/:ownerID` 调用现有干净导出的 `resolveIdempotentRequestID(c, body.requestID)`，拒绝空白/超长/与请求体冲突的 `x-opencorvus-request-id` 请求头。 | `packages/opencorvus/src/server/routes/continuous-goal.ts` |
| `CO-13` | P3 | `[PARTIAL-CLEAN]` | 将 `server/routes/file.ts` 全部查询与请求体 schema（及 `file/replace-plan.ts` 嵌套目标对象）收紧为 `.strict()`；`GET /session/:id/message` 位于脏文件 `messages.ts`，子项延后。 | `packages/opencorvus/src/server/routes/file.ts`, `packages/opencorvus/src/file/replace-plan.ts` |
| `CP-01` | P2 | `[CLEAN]` | 在单一共享源 `CreateTaskInputShape.requestID` 增加 `.max(200)`，同时约束 `POST /task` 与 `POST /global/tasks`。 | `packages/opencorvus/src/engine/model-task.ts` |
| `CP-02` | P2 | `[CLEAN]` | 在 `provider/operations.ts` 定义单一严格的 `ProviderConnectionTestInput`（`.strict()` 且 `modelID` 为可选非空非空白字符串），统一接入 `POST /provider/:id/test` 与 `POST /global/providers/:id/test`（同时保留空请求体 `{}`/无 body 支持）。 | `packages/opencorvus/src/provider/operations.ts`, `packages/opencorvus/src/server/routes/provider.ts`, `packages/opencorvus/src/server/routes/global-provider-routes.ts` |
| `CP-03` | P2 | `[CLEAN]` | 将 `SkillManager.InstallInput` 与 `SkillManager.RemoveInput` 设为 `.strict()`，拒绝未知参数（如 `dryRun: true`）。 | `packages/opencorvus/src/skill/manager.ts` |
| `CP-04` | P3 | `[CLEAN]` | `POST /global/user-memory/organize` 使用 `validateOptionalJsonRequestBody(c.req.raw, z.object({}).strict())` 拒绝畸形/重复键/非空请求体。 | `packages/opencorvus/src/server/routes/global-memory.ts` |
| `CP-05` | P3 | `[CLEAN]` | 为全部未校验查询参数的只读目录路由添加严格查询校验：`/skill`, `/skill/installed`, `/skill/issues`, `/skill/directories`, `/mcp`, `/mcp/project`, `/mcp/tools`, `/gateway/stats`（严格化）, `/gateway/capabilities`, `/channel`, `/channel/runtime`, `/provider`, `/global/providers`。 | `packages/opencorvus/src/server/routes/skill.ts`, `mcp.ts`, `gateway.ts`, `channel.ts`, `provider.ts`, `global-provider-routes.ts` |
| `CP-06` | P3 | `[CLEAN]` | 为 `squadRemovalDirectories` 增加显式 `operation: "uninstall" | "replace"` 参数，被 Mission 依赖阻塞替换时返回精确的替换拒绝提示，不再误导用户删除 Mission。 | `packages/opencorvus/src/mission/squad-dependencies.ts`, `packages/opencorvus/src/server/routes/squad-route-operations.ts` |

### Wave 170 — Overlay Web UI（12/12 全部 `[CLEAN]`，零改动脏文件 `i18n/*.json`）

| 编号 | 级别 | 洁净度 | 根因与单源修复方案 | 目标文件 |
|---|---|---|---|---|
| `CR-04` | High | `[CLEAN]` | 在 HTML 预览内嵌点击脚本拦截同文档锚点链接（`href="#..."`），`preventDefault()` 后安全解码片段并定位目标元素（`id` / `a[name]` 或 `#`/`#top` 滚回顶部），执行 `scrollIntoView` 与焦点切换，彻底消除 `srcdoc` 跳离空白与未保存表单丢失。 | `packages/overlay/src/services/project-html.preview.ts` |
| `CR-01` | Medium | `[ALREADY-FIXED-ON-MAIN / VERIFIED]` | 审查源码证实该缺陷已在主线 `68d5597f2` 通过 `LocalizedVegaView.toPngBlob` 与 `chart-exports.ts` 直接 Canvas Blob 编码修复；本轮于 `18715`/`18725` 实机复验确认成功导出 `47,675` 字节合法 PNG（头部 `89504e470d0a1a0a`），零报错。 | `packages/overlay/src/components/interactive-artifact/chart-exports.ts`（`68d5597f2` 已修，本轮实机复验） |
| `CR-02` | Medium | `[CLEAN]` | 抬高并统一窄列纵向分栏 Markdown 紧凑工具栏容器高度阈值（覆盖 `1440×900` `110%` 缩放下约 `383px` 高度，统一设为 `max-height: 460px`），确保预览主标题、聚焦的 Replace 输入框、焦点环与命中源行完整无裁切。 | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`, `packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css` |
| `CR-03` | Medium | `[CLEAN]` | 在 `univer-spreadsheet-adapter.js` 中等待 Univer `Rendered` 生命周期/渲染单元就绪后再向外标记 ready 并启用缩放控件，同时保证界面缩放百分比标签仅在真实缩放生效后同步更新，消除未就绪点击导致的 `d8` 未捕获异常与标签失真。 | `packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js`, `packages/overlay/src/components/interactive-artifact/SpreadsheetArtifact.tsx` |
| `CQ-01` | Medium | `[CLEAN]` | 在 `MissionCard` 中对同卡内重名子 Task 自动追加稳定的短 ID 后缀（同时体现于可见文案与 `aria-label`），Board 与 List 视图一致。 | `packages/overlay/src/components/mission-card.tsx` |
| `CQ-02` | Medium | `[CLEAN]` | 在 `mailbox-model.tsx` 构建单一规范的邮件项标识（含时间戳并在同标题碰撞时附加短 ID），复用于行级 `select`/`expand`/`open`/`delete` 无障碍名与单条删除确认文案。 | `packages/overlay/src/components/mailbox-model.tsx`, `packages/overlay/src/components/MailboxPanel.tsx` |
| `CQ-03` | Medium | `[CLEAN]` | 当定时任务因时钟触发开始运行、导致已获焦的「立即运行」按钮被原生禁用时，平稳将焦点转交至详情页返回按钮/稳定标题容器，不夺取用户已主动移走的焦点。 | `packages/overlay/src/components/settings/AutomationDetail.tsx` |
| `CQ-04` | Medium | `[CLEAN]` | 为 `RsiGatewayConversationModal` 传入按作用域实时查询当前「立即检查 / 状态动作」按钮的 `returnFocusTarget` 解析器，即使状态卡片重渲染替换旧 DOM 节点，按 `Escape` 关闭弹窗仍能准确归还焦点。 | `packages/overlay/src/components/rsi/RsiGatewayConversationModal.tsx`, `packages/overlay/src/components/rsi/StatusCard.tsx`, `packages/overlay/src/components/rsi/RsiPanel.tsx`（按实读确定精确承载点） |
| `CQ-05` | Low | `[CLEAN]` | 挂载本地技能成功后，若焦点正位于即将变为禁用态的挂载按钮上，立即将焦点转交至同一技能行的折叠摘要按钮，避免落回 `BODY`。 | `packages/overlay/src/components/settings/InstalledSkillList.tsx` |
| `CQ-06` | Low | `[CLEAN]` | 为已展开的技能行中「删除」与「复制路径」按钮构造包含技能名的规范 `aria-label`（不再仅复用无上下文的动作词）。 | `packages/overlay/src/components/settings/InstalledSkillList.tsx` |
| `CQ-07` | Low | `[CLEAN]` | 为 Evolution Editable Files 每行「View / Edit」按钮绑定包含 `entry.path` 的可访问名称。 | `packages/overlay/src/components/rsi/AssetEditor.tsx` |
| `CQ-08` | Low | `[CLEAN]` | 从产物空间跳转至已归档源对话（输入框禁用）且滚动定格后，若焦点落空至 `BODY`，将焦点交给已定位的源消息卡片容器或归档横幅恢复按钮。 | `packages/overlay/src/app/artifact-space-actions.ts`, `packages/overlay/src/components/conversation/virtualized-cards.tsx`, `packages/overlay/src/components/ChatComposer.tsx`（按实读确定最小单源接入点） |

---

## 验证计划
1. **Wave 169 后端**：新增聚焦正向契约测试 `packages/opencorvus/test/round23-backend-astra-remediation.test.ts`（零负向断言测试）；运行目标单测、`packages/opencorvus` `tsc --noEmit`、`bun run check:module-topology`、`./packages/opencorvus/script/check/routes.ts`、`./packages/opencorvus/script/docs/render-api-md.ts --check`（如需同步 OpenAPI/API 文档则仅同步 Wave 169 触及路由）。
2. **Wave 170 界面**：运行 `bun run --cwd packages/overlay typecheck`、`check:i18n` 与 `build`；随后以 Node.js Playwright 启动可见桌面端 Chromium（`headless: false`）在隔离端口 `18715` + 流式 Mock `18725` 的真实编译产物 `/ui/` 上逐一实机复验全部 12 项 UI 修复（验证 `nonStreamingCount = 0`、`pageErrors = 0`），并逐张调用 `read_file` 人工视觉复核所有复验截图。

---

## 交付账本（Delivery Ledger）

### 精确提交记录
- **Wave 169（后端与共享契约）**：`eeb5cde7b` — `fix(opencorvus): resolve Round 23 Astra Slices CO-CP backend findings (Wave 169)`（33 个文件；覆盖 `CO-01`、`CO-02`、`CO-04`、`CO-05`、`CO-09`–`CO-12`、`CO-13` 文件/检索洁净半部、`CP-01`–`CP-06` 及对应 OpenAPI 与双语 `api.mdx` 精准同步；`CO-03`/`CO-06`/`CO-07`/`CO-08` 及 `CO-13` `messages.ts` 子项因实施时并行脏文件冲突显式保留 `[DEFERRED-DIRTY]`，未触碰任何无关并行改动）。
- **Wave 170（Overlay Web UI）**：`c8d23ba43` — `fix(overlay): resolve Round 23 Astra Slices CQ-CR UI, preview, zoom, and focus findings (Wave 170)`（15 个文件；零改动脏 `i18n/*.json`；覆盖 `CR-02`、`CR-03`、`CR-04`、`CQ-01`–`CQ-08` 全部 11 项代码修复 + 实机复验主线 `68d5597f2` 已修的 `CR-01`，共 12/12 实机全绿）。

### 后端与构建验证证据
- `bun test --cwd packages/opencorvus test/round23-backend-astra-remediation.test.ts`：**11 pass / 0 fail / 80 `expect()`**（正向契约测试全通过）。
- 回归套件 `test/server-project-event-sse-acceptance.test.ts`、`test/provider-connection-test.test.ts`、`test/permission-ledger-facts.test.ts`：全部通过。
- `bun run --cwd packages/opencorvus typecheck`：退出码 `0`。
- `bun run check:module-topology`：退出码 `0`（`2,147` 模块、`13,139` 边、`0` 环）。
- `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay check:i18n && bun run --cwd packages/overlay build`：退出码 `0`（`6,052` i18n 键、renderer surface 检查通过）。

### 实机可见桌面端 Chromium 复验与视觉复核清单（端口 `18715` / `18725`）
- **运行基线**：Node.js Playwright 启动可见桌面端 Chromium（`headless: false`）直连编译产物 `http://127.0.0.1:18715/ui/` 与隔离流式模拟端 `http://127.0.0.1:18725/v1`；**`nonStreamingCount = 0`**、**`pageErrors = 0`**、**`consoleErrors = 0`**、收尾端口 **`18715:OK 18725:OK`**。
- **12/12 项实机复验与逐图人工视觉复核**：
  1. `CR-01`（`v-cr01-chart-png.png`）：实机点击 Download -> `Astra chart.png`，成功下载 `47,675` 字节 PNG（魔数 `89504e470d0a1a0a`），四柱渲染清晰、零错误。
  2. `CR-02`（`v-cr02-split-110.png`、`v-cr02-replace-110.png`）：`1440×900` 深色 `110%` 窄分栏（`310×383 px`）半高 Markdown 分栏外溢为 `0`，主标题与预览完整可见；`Ctrl+F` -> `Section 12` -> `Ctrl+H` 打开替换框后命中行 `## Section 12`、聚焦 `Replace` 输入框及焦点环完整无裁切，外溢仍为 `0`。
  3. `CR-03`（`v-cr03-sheet-zoom-110.png`）：重入会话后只读表格刚就绪立即点击 `Fit columns to content` + `Zoom in`，`pageErrors = 0`（零 `d8` 异常），页脚显示 `110%` 且网格真实放大（可视行数由 18 行变为 16 行）。
  4. `CR-04`（`v-cr04-anchor.png`）：`report.html` 预览输入 `"Round23 live memo"` 后键盘激活 `<a href="#end">`，iframe 仍保持 `about:srcdoc`、表单值未丢失、`scrollY = 4038` 且焦点移至 `<h2 id="end">`。
  5. `CQ-01`（`v-cq01-missions-board.png`）：同 Mission 下两枚重名子 Task 均清晰展示并朗读稳定后缀 `Atlas report (#KA1S)` / `Atlas report (#jeHZ)`。
  6. `CQ-02`（`v-cq02-mailbox-delete.png`）：同主题两条收件箱通知的所有行动作 `aria-label` 与单条删除弹窗文案均统一携带时间戳（碰撞时附短 ID）区分。
  7. `CQ-03`（`v-cq03-automation-focus.png`）：整分时钟真实触发定时任务进入 `Running`、`Run now` 变为原生禁用态时，焦点从 `automation-run-now` 平稳交接至返回按钮 `automation-back`（未落空至 `BODY`）。
  8. `CQ-04`（`v-cq04-rsi-escape.png`）：Evolution 面板点击 `Check now` 打开网关对话弹窗后按 `Escape`，即便状态卡片刷新重渲染，焦点仍精准归还至当前活动的 `Check now` 按钮。
  9. `CQ-05` & `CQ-06`（`v-cq05-06-skills.png`）：在 Skill Library 展开 `cq-atlas` 与 `cq-berry` 后，全部 8 个行内动作按钮（`Mount`、`Update from server`、`Delete`、`Copy path`）均带各自技能名无重复；键盘触发挂载后焦点零窗口平滑交接至 `cq-berry` 原生 `<summary>`（截图可见清晰蓝色焦点框）。
  10. `CQ-07`（`v-cq07-rsi-assets.png`）：Evolution `Editable files (28)` 全部 28 枚 `View / Edit` 按钮均携带各自 `entry.path` 可访问名称。
  11. `CQ-08`（`v-cq08-space-archived.png`）：从产物空间跳转至已归档对话时，焦点精准落在已定位的源产物卡片（`SECTION.msg-artifact`，带归档横幅与恢复按钮），不再落空至 `BODY`。

