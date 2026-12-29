# Round 38（隔离工作树 · Slices EQ–ET · 端口 `25211`–`25225`）Astra 实机深度审计与单源源码根因优化方案

- **日期**：2026-12-29
- **隔离工作树**：经用户明确授权创建全新洁净工作树 `D:\myhexin-local\opencorvus-wt-r38-25211`（分支 `wt/r38-25211`，审计基线 `ad9c26846`，随后快进至最新 `origin/main` `4263d08f9` 作为实施基线）；全部实机审计、源码修复、正向契约测试与可见有头 Chromium 视觉复核均在隔离工作树内完成，随后汇入主工作目录 `D:\myhexin-local\opencorvus` 核对并发边界、统一提交、推送 `origin/main` 并清理临时工作树。
- **审计执行者**：4 路并行只读 `codex exec -m gpt-6.3-astra`（`codex-cli 0.177.0` / `xhigh`），全部退出码 `0`、仓库 `0` 写入、`0` 端口残留、**535 / 535 次大语言模型（Large Language Model，LLM）请求全部为严格流式（`stream: true`，`nonStreamingCount = 0`）**。

---

## 一、Recall（原始要求、硬约束、四路实机证据、22 图视觉复核与横向共享机制审计）

### 1.1 用户原始要求与硬约束

- **用户原始要求**：
  > `继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成四路实机审计、全部用户界面（User Interface，UI）缺陷截图人工高分辨率审阅、源码根因与共享机制横向审计，并将方案落盘至 `specs/records/2026-12/**` 及双索引 `specs/README.md` / `specs/records/2026-12/README.md`，通过 `bun run check:architecture-index` 后再修改任何源码。
  2. 每项能力仅保留单一当前实现与单一事实来源；禁止后备路径（fallback）、旧协议兼容层、影子状态、流程门（gate）、合成/隐藏消息与非流式 LLM 调用。
  3. 非 UI 改动必须配备聚焦的正向行为契约测试，禁止新增或保留以“不发生/不存在/不调用”为核心断言的纯负向测试；禁止新增、修改或运行任何 UI 自动化测试。
  4. 所有 UI 改动必须构建真实 Overlay 并在 **Windows Node.js 可见有头 Chromium（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）** 连接真实隔离服务 `/ui`（端口 `25215`/`25225`）逐张人工高分辨率审阅修复后截图。
  5. 同一交付分支仅由主工作目录 `D:\myhexin-local\opencorvus` 提交与推送；严禁覆写主工作目录中并发兄弟任务持有的未提交文件；推进前拉取合并 `origin/main` 并完整通过 `.husky/pre-push`（严禁 `--no-verify`、`git reset`、`git clean`、变基 rebase 或强制推送 force push），确认全部交付提交进入 `origin/main` 后清理临时工作树与分支。

### 1.2 四路并行只读 Astra 实机审计总览（端口段 `25211`–`25224`，全部 exit 0，0 仓改动，0 端口残留）

| Slice | 隔离端口 | 实机覆盖与严格流式统计 | 确证发现 | 原始报告路径（scratch） |
|---|---|---|---|---|
| **EQ** | `25211` / `25221` | 696 次超文本传输协议（Hypertext Transfer Protocol，HTTP）、804 帧服务端推送事件（Server-Sent Events，SSE）、2 次冷重启恢复、28 次 SQLite `PRAGMA integrity_check=ok` & `foreign_key_check=0`、**210 / 210 严格流式（`nonStreamingCount = 0`）** | `EQ-01`（1 P2） | `scratch/r38/slice-eq/report.md` |
| **ER** | `25212` / `25222` | 957 次 HTTP、64 次命令行界面（Command-Line Interface，CLI）、168 帧真实智能体客户端协议（Agent Client Protocol，ACP）JSON-RPC、14 个真实 stdio / Streamable HTTP 模型上下文协议（Model Context Protocol，MCP）进程、33 次 JavaScript 软件开发工具包（Software Development Kit，SDK）调用、2 个真实 Windows 伪终端（Pseudo-Terminal，PTY）、**113 / 113 严格流式（`nonStreamingCount = 0`）** | `ER-01`–`ER-07`（2 P1 / 3 P2 / 2 P3） | `scratch/r38/slice-er/report.md` |
| **ES** | `25213` / `25223` | Windows Node.js 可见有头 Chromium，54 张三视口×三缩放×双语明暗主矩阵截图、14 张缺陷 PNG、真实 400/409/429/500/503 与离线/断流恢复、0 未捕获页错、**139 / 139 严格流式（`nonStreamingCount = 0`）** | `ES-01`–`ES-08`（1 High / 4 Medium / 3 Low） | `scratch/r38/slice-es/report.md` |
| **ET** | `25214` / `25224` | Windows Node.js 可见有头 Chromium，18 组主矩阵、342 次 19 个设置页签巡检、198 次 11 类产物检视器打开、8 张缺陷 PNG、0 未捕获页错、**73 / 73 严格流式（`nonStreamingCount = 0`）** | `ET-01`–`ET-05`（2 High / 2 Medium / 1 Low） | `scratch/r38/slice-et/report.md` |

- **人工高分辨率视觉复核已逐张完成（共 22 张缺陷 PNG，全部经 `read_file` `MediaResolution="high"` 确认）**：
  - Slice ES（14 张）：`ES-01-slash-en.png`、`ES-01-slash-zh.png`、`ES-01-mention-overlap.png`、`ES-02-retry-503.png`、`ES-02-retry-429.png`、`ES-02-retry-500.png`、`ES-03-search-zh.png`、`ES-03-search-raw.png`、`ES-04-active-only.png`、`ES-05-file.png`、`ES-05-symbol.png`、`ES-06-settlement.png`、`ES-07-title.png`、`ES-08-requirement.png`。
  - Slice ET（8 张）：`ET-01-conflict-stage.png`、`ET-01-rejected-keys.png`、`ET-02-time-apply.png`、`ET-02-time-keyboard.png`、`ET-03-replace-overlap.png`、`ET-04-evolution-range.png`、`ET-05-worktree-heading.png`、`ET-05-worktree-dialog.png`。

### 1.3 快进合入最新 `origin/main`（`4263d08f9`）与并发边界核查

将隔离工作树快进至最新 `origin/main`（`4263d08f9`）并比对主工作目录当前未提交改动后，21 项审计发现明确归类如下：
- **已在最新 `main`（`4263d08f9`..`0920d9570`）收敛（3 项 + `ES-02` 部分样式，保留回归验证与增量根治）**：
  - `ER-01`（全局 Provider 删除误将合并后的 `Config.snapshotForProject` 当作项目独立供给）：已由 `c5a72dcb1` 在 `provider/removal.ts` 改为基于候选 `Config.Source` 校验所有活跃项目/会话定时任务；本轮补齐正向行为契约回归测试锁定该不变量。
  - `ES-01` 主路径（`/` 与 `@` 弹层被 `.chat-textarea-wrap` / `.chat-composer-stack` 裁切）：已由 `0a6498d00` 迁移至 `<Portal>` + `position: fixed`；但代码复核发现其 `availableHeightOnFrame` 在 `!listbox` 时提前返回，导致空态/加载态/错误态（无 `.composer-mention-listbox` 节点时）跳过 `position: fixed` 锚定，作为 **`ES-01b`** 纳入本轮修复。
  - `ET-03`（窄短分屏代码编辑器查找栏 `全部替换` 按钮重叠覆盖状态行）：已由并发交付 `761c2d691` 在 `workspace.03b-editor-code.css` 第 338 行通过更高特异性选择器 `.file-editor-code .file-editor-view .cm-editor .cm-panels:has(.cm-search)` 收敛，汇入主线时显式采纳主线单源实现、不重复提交冲突样式。
  - `ES-02` 前端换行与重试静默脉冲部分已由 `cd750ea12` 合入 `conversation.02-agent-rail.css`；本轮保留其未覆盖的两处净增根治：后端 `processor-provider-step.ts` 对 `event.backoffMs` 取整消除 16 位浮点尾数，以及前端 `conversation.02-agent-rail.css` 将思考脉动动画 `@keyframes conversation-thinking-breath` 谷值不透明度由 `0.48` 提升至 `0.78`（明暗双主题均满足 WCAG AA `>= 4.65:1`）并锁定重试文本前景色 `var(--text-soft)`。
- **主工作目录兄弟并发任务已处于同位置修改中或涉及脏词典文件，显式暂缓不重复覆写（4 项）**：
  - `ER-02`（`packages/opencorvus/src/file/paths.ts` 孤立 UTF-16 代理项校验）：主工作目录兄弟任务已在 `paths.ts:348` 新增 `if (!name.isWellFormed())`，不重复编辑冲突文件。
  - `ET-01`（`packages/opencorvus/src/server/routes/vcs.ts` `POST /vcs/stage` 切换 `StageInput`）：主工作目录兄弟任务已在 `vcs.ts:93` 修改同位置，不重复编辑。
  - `ET-02`（`packages/overlay/src/styles/surfaces/automations.02-runs-temporal.css` 时间选择器 `flex` 列布局）：主工作目录兄弟任务已在 `automations.02-runs-temporal.css:136-157` 修改同位置，不重复编辑。
  - `ET-05`（`packages/overlay/src/i18n/zh-CN.json` `worktree` -> `工作树`）：词典文件当前由主工作目录兄弟任务持有脏态，严禁触碰 `i18n/*.json`。
- **产品设计边界而非缺陷（2 项，文档说明）**：
  - `ES-04`（收件箱当前界面仅提供 `active` 视图）与 `ES-05`（`@` 引用目录按 `packages/transport-protocol/src/visible-mentions.ts` 明确限定 `skill` / `mission-skill` / `squad`）属既有产品范围定义；修复 `ES-01b` 后空查询提示可完整悬浮显示。

---

## 二、共享机制横向审计与单源根治设计（13 项净增 `[CLEAN]` 根治，零 `i18n/*.json` 冲突）

### 2.1 Wave A — 后端、SSE 生命周期、输入契约、OpenAPI、ACP、专家团与配置清理（6 项 `[CLEAN]` + `ER-01` 回归）

1. **`EQ-01`（P2 Bug）项目删除后已建立的 Task SSE 流（`GET /task/:taskID/events`）持续发送心跳跨越项目代次重建**：
   - **全仓 SSE 横向审计**：逐一核查 `packages/opencorvus/src/server/routes/` 全部 12 处 `streamGlobalSSE` 入口：`app.ts`（`/event`）由 `createProjectEventSSEListener` 关闭，`interactive-artifact.ts`（MCP App 流）与 `session/events.ts`（`/:sessionID/events` 及浏览器/桌面控制流）均经 `SessionWakeHub.subscribe({ sources: ["deleted"] })` 响应 `project.deleted`，`global-events.ts` 与 `work-ledger.ts` 为跨项目全局流；唯独 `task-event-stream.ts` 仅监听 `ProtocolStore.subscribeEvents`（项目删除时 `retention-operations.ts:229` 提前返回，不追加 `task.deleted`）和 `SessionWakeHub.subscribePeerConversation`（不监听 `project.deleted`）。
   - **单源根治**：在 `packages/opencorvus/src/server/routes/task-event-stream.ts` 中定义单一项目存活判定 `isProjectGenerationActive()`（校验 `Project.occurrence(task.project_id)?.generation === occurrence.generation && !isTaskDeleted(taskID)`），订阅 `GlobalBus` 的 `Project.Event.Deleted`（匹配 `occurrence.project.id`）并在 `project.deleted`、外部库变更、建连完成及心跳边界均执行存活校验；一旦项目删除或代次失效，立即 `catchUp()`、`await writer.idle()` 并 `cleanup({ closeStream: true })`，彻底消除删除后心跳残留。

2. **`ER-03`（P2 Contradiction）会话与任务标题写入放行 NUL 字节（`\u0000`）与 SQLite `GLOB` 搜索截断矛盾**：
   - **共享机制横向审计**：全仓检索 `nonBlankUnicodeString` 仅 4 处调用（`Session.TitleSchema`、任务/定时任务/Mission 标题与请求文案、`native-control` 标识、`inbox-replay` `requestID`），均不允许也不应包含 NUL 字节（`\u0000`）。SQLite 的 C 字符串 `length()` 与 `GLOB` 在 `\u0000` 处截断，`packages/util/src/unicode-search.ts:76-81` 对含 NUL 查询显式返回永不匹配模式 `[]`。
   - **单源根治**：在 `packages/opencorvus/src/util/unicode-schema.ts` 的 `nonBlankUnicodeString` 中统一拒绝 `\u0000`（`!value.includes("\u0000")`，具名错误文案 `"Must not contain NUL bytes"`），同时覆盖 `Session.TitleSchema`、Mission 标题、Task 请求及 `requestID` 等全部共享入口，使写入契约与 SQLite 搜索契约完全一致。

3. **`ER-04`（P2 Contradiction）`GET /find/file` 503 OpenAPI 与 SDK 契约缺失 `ProjectIndexUnavailableError`**：
   - **全仓检索**：`ProjectIndexUnavailableError`（`runtime/project-index.ts`）由 `file/indexing.ts:87`（`GET /find/file`，`operationId: "find.files"`）与 `file/project-directory-tree.ts` 触发，`server/error-handler.ts:282` 已映射为 HTTP `503`，但 `server/openapi.ts:479` 为所有项目路由注入 503 时仅声明 `PluginInitializationUnavailableError`。
   - **单源根治**：在 `packages/opencorvus/src/server/openapi.ts`（主目录洁净）注册 `ProjectIndexUnavailableError` 组件分支并合并进 `operationId === "find.files"` 的 `503` 响应联合体，同步重新生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts` 与中英文 `api.mdx`。

4. **`ER-05`（P2 Fragmentation）ACP 会话附加远程 MCP 非法 HTTP Header 名返回 `-32603 Internal error` 而非 `-32602 Invalid params`**：
   - **根因与根治**：`packages/opencorvus/src/acp/mcp-servers.ts` 已在 `validateNameValueList` 中为 `env` 接入 `McpConfigSchema.McpEnvName`，但 `headers`（line 128）仍未校验。扩展 `validateNameValueList` 支持 `validateHeaderName: true`，复用单一权威正则 `McpConfigSchema.McpHeaderName` 与 `McpConfigSchema.McpHeaderValue`，同时按 HTTP 大小写不敏感语义拒绝重复 Header 名，在连接前即返回结构化 `-32602 Invalid params`。

5. **`ER-06`（P3 Fragmentation）同一 `PackageUpdateServerNotConfiguredError` 在 `POST /skill/update` 与 `POST /expert-squad/update` 暴露不同错误名**：
   - **单源根治**：在 `packages/opencorvus/src/server/error-handler.ts` 中统一将 `PackageUpdateServerNotConfiguredError` 与 `PackageUpdateFetchError` 映射为 HTTP `400`；在 `packages/opencorvus/src/server/routes/squad-route-operations.ts` 的 `packageRoute` 中放行两类 `PackageUpdateClient` 错误不再包装为 `ExpertSquadPackageError`；在 `packages/opencorvus/src/server/routes/squad-updates.ts` 的 `POST /update` 400 OpenAPI 响应中显式声明三者联合，与 `POST /skill/update` 保持单一错误契约。

6. **`ER-07`（P3 Historical Debt）删除 Provider 后历史兼容字段 `small_model` 仍残留在公开配置中**：
   - **单源根治**：在 `packages/opencorvus/src/provider/removal.ts` 的 `removalPatch` 中检测历史字段 `current.small_model`，若其 `parseModelReference(current.small_model).providerID === providerID`，同步写入 `patch.small_model = null` 并在回执 `removedReferences` 中记录 `["small_model"]`（同时令 `sourceOwnsProvider` 识别该清理依赖），彻底清除已删除 Provider 的悬挂配置引用。

### 2.2 Wave B — Overlay 桌面界面（7 项 `[CLEAN]` 根治，零 `i18n/*.json` 改动）

7. **`ES-01b`（High Bug）`<Portal>` 版 `ComposerCommandMenu` 与 `ComposerMentionMenu` 在空态/加载态/错误态下跳过 `position: fixed` 定位导致弹层飞出视口**：
   - **根治**：在 `packages/overlay/src/components/ComposerCommandMenu.tsx` 与 `ComposerMentionMenu.tsx` 中，将 `position: fixed; left; bottom; width; zIndex` 锚定逻辑与 `availableMenuHeight` 预算移至 `if (!listbox) return` 之前，确保无选项（`"No matching references"` / `"没有匹配的引用"`）、加载态与错误态均紧贴输入框上方准确悬浮可见；同时在空态重置 `--composer-mention-shift-y: 0px`。

8. **`ES-02`（Medium Bug）流式重试诊断文本无换行溢出截断、浮点毫秒冗余且脉动动画对比度跌破 WCAG AA（`2.51:1` / `3.35:1`）**：
   - **根治**：
     - 后端 `packages/opencorvus/src/session/processor-provider-step.ts:374`：对 `event.backoffMs` 取整（`Math.round(event.backoffMs)`），消除 16 位浮点尾数；
     - 前端 `packages/overlay/src/styles/surfaces/conversation.02-agent-rail.css`：为 `.conversation-thinking[data-retry="true"] .conversation-thinking__text` 启用 `white-space: normal; overflow-wrap: anywhere; max-width: 100%; animation: none; color: var(--text-soft);` 确保长重试诊断完整换行且明暗对比度恒定 `>= 7.4:1`；并将普通思考脉动 `@keyframes conversation-thinking-breath` 谷值从 `0.48` 提升至 `0.78`（明暗模式均 `>= 4.65:1`，满足 WCAG AA）。

9. **`ES-03`（Medium Contradiction）收件箱搜索发送原始子串至服务端导致界面显示的本地化来源（`任务控制` / `Task control`）、分类与摘要无法命中**：
   - **根治**：在 `packages/overlay/src/utils/mailbox-presentation.ts` 中新增单源纯函数 `resolveMailboxServerSearchQuery(query, translate)`：拆分查询词项后，对比有限本地化 UI 元数据集合（全部 `sourceKeys` 本地化值、全部 `mailbox.category.*` 本地化值、全部系统摘要本地化文本模板），仅将非本地化 UI 元数据的词项下推至 `GET /mailbox?search=...`（若词项全部命中本地化标签则返回 `""` 拉取候选页并由现有 `matchesMailboxSearch` 精确过滤），彻底消除搜索界面可见文案反得零结果的矛盾，同时保留纯原始词项的服务端下推效率且零双重请求。

10. **`ES-06`（Low Bug）中文收件箱展开无输出系统结算项暴露英文 `"Task settled without visible text output."`**：
    - **根治**：在 `packages/overlay/src/utils/mailbox-presentation.ts` 的 `isMachineTaskSettlementBody` 中同时识别 `/^Task settled without visible text output\.?$/i`，在本地化摘要 `"任务「...」已完成本轮处理。"` 下抑制重复机器英文正文。

11. **`ES-07`（Low Historical Debt）系统通知与任务同名时重复打印任务标题三次**：
    - **根治**：在 `packages/overlay/src/components/MailboxPanel.tsx:433` 复用行 463/488 既有判定 `<Show when={item().taskTitle && item().taskTitle !== item().subject}>`，仅当主题与任务标题不同（如作者消息）时显示独立 `.mailbox-item__task` 标签，消除三重复写。

12. **`ES-08`（Low Historical Debt）展开短需求时在完整可见标题下方再次重复打印完全相同的描述**：
    - **根治**：在 `packages/overlay/src/components/RequirementsPanel.tsx` 的 `RequirementItem` 中对 `.req-summary` 挂载轻量 `ResizeObserver` 检测是否实际发生溢出截断（`scrollWidth > clientWidth + 1`），仅在标题被截断时在展开区内渲染 `.req-desc`，短需求展开直接展示类型、关联切片计数与引用按钮，消除相邻重复行且无长文截断损失。

13. **`ET-03`（Medium Bug）窄短分屏代码编辑器查找栏 `全部替换` 按钮重叠覆盖状态行**：
    - **根治**：`packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css` 第 293 行 `.file-editor-body:is([data-md-split="true"], :has(.cm-search)) .file-editor-code .cm-panels:has(.cm-search)` 特异性（`0,4,0`）高于第 339 行 `@container file-editor-body (height < 240px)` 内 `.file-editor-code .cm-panels:has(.cm-search)`（`0,3,0`），导致 `max-height: 72%` 与 `overflow-y: visible` 同时生效、子按钮溢盖状态栏。在 `@container file-editor-body (height < 240px)` 中对齐同特异性选择器解除 `max-height: none`（仅改动 339 行附近，与主目录兄弟任务 156–230 行完全不相交），令外层 `.file-editor-code` 统一承载滚动、彻底消除按钮与状态栏重叠。

14. **`ET-04`（Medium Contradiction）自进化侧栏分隔条宣告不可达的调整范围（`aria-valuemin/now/max = 460/460/1440`）**：
    - **根治**：在 `packages/overlay/src/utils/layout-tokens.ts` 中新增单源纯函数 `rsiDockResizeBounds` 与升级 `rsiDockGeometry`，按 `workspace.05-dock-tabs.css` 相同的真实工作区宽度、聊天最小宽度与 `46%` 约束计算可达闭区间 `[min, max]`；在 `packages/overlay/src/app/layout.ts` 的拖拽、键盘 `ArrowLeft`/`ArrowRight`/`Home`/`End`、双击预设及 `renderRsiDockHandleSemantics` 中统一使用该可达区间，当 `max <= min`（无可用伸缩空间）时输出 `aria-valuemin === aria-valuenow === aria-valuemax` 并标记 `aria-disabled="true"`，杜绝写入不可达 `--rsi-dock-width: 1440px`。

---

## 三、验证与验收计划

1. **后端正向行为契约测试**：新增 `packages/opencorvus/test/round38-worktree-25211-remediation.test.ts`（严格正向契约断言，零纯负向测试），覆盖 `EQ-01`（项目删除后既有 Task SSE 流零心跳立即关闭）、`ER-01`（全局删除校验活跃项目/会话定时任务回归）、`ER-03`（含 `\u0000` 标题在写入边界返回明确 400 校验错误、合法标题完整可搜）、`ER-04`（OpenAPI `find.files` 503 包含 `ProjectIndexUnavailableError` 且缺二进制返回 503 契约对齐）、`ER-05`（ACP MCP 非法/重复 HTTP Header 返回 `-32602` 与精确路径）、`ER-06`（`POST /expert-squad/update` 与 `POST /skill/update` 统一返回 `PackageUpdateServerNotConfiguredError` 400）、`ER-07`（删除 Provider 同步清除 `small_model` 并记入 `removedReferences`）及 `ES-02`（后端重试退避毫秒取整）。
2. **Overlay 纯逻辑正向契约测试**：新增 `packages/overlay/test/round38-contracts.test.ts`（纯 TS 逻辑，零 DOM/UI 自动化），覆盖 `ES-03`（`resolveMailboxServerSearchQuery` 本地化词项识别与混合查询下推）、`ES-06`（`"Task settled without visible text output."` 识别与抑制）与 `ET-04`（`rsiDockResizeBounds` / `rsiDockGeometry` 在宽屏与 `1024×768 150%` 锁定态下的可达区间与 `resizable` 判定）。
3. **协议同步与静态门禁**：执行 `bun run ./packages/sdk/js/script/build.ts && bun run docs:api`，验证三包 `typecheck`、`api:routes-check --treeish HEAD`、`docs:check`、`check:module-topology`、`check:package-topology`、`check:control-lease-owners`、`check:architecture-index`、`packages/overlay` `check:i18n` / `check:css-tokens` / `build` / `check-renderer-public-surface` 全绿。
4. **Windows Node.js 可见有头 Chromium 实机视觉复核（端口 `25215` / `25225`）**：连接新编译 Overlay `/ui`（`headless: false`、`deviceScaleFactor: 1`、`X-Opencorvus-Overlay-Ui-Source: directory`、`nonStreamingCount = 0`），逐项实机复验并人工高分辨率审阅 `ES-01` / `ES-01b`（`/` 列表、`@archify` 与 `@nonexistent` 空态悬浮）、`ES-02`（`1024×768 150%` 浅色中文 503 重试换行与对比度）、`ES-03` + `ES-06` + `ES-07`（中文搜索 `任务控制` 命中、无英文尾句、无三重复写标题）、`ES-08`（短需求展开不重复描述）、`ET-03`（`1024×768` 窄短分屏代码查找 `全部替换` 零重叠状态行）与 `ET-04`（`1024×768 150%` Evolution 分隔条 `aria-valuemin === aria-valuenow === aria-valuemax` 且 `aria-disabled="true"`）。
5. **主工作目录汇入、推送 `origin/main` 与清理工作树**：核对主工作目录并发边界（零覆写兄弟改动），精确提交并经完整 `.husky/pre-push` 推送至 `origin/main`，确认入库后移除 `D:\myhexin-local\opencorvus-wt-r38-25211` 与 `wt/r38-25211`。

---

## 四、实施与验证交付账本

### 4.1 源码净增交付清单（13 项 `[CLEAN]` 单源根治 + `ER-01` 回归测试，零 `i18n/*.json` 冲突）

| 编号 | 模块与源码路径 | 单源根因改动摘要 |
|---|---|---|
| `EQ-01` | `packages/opencorvus/src/server/routes/task-event-stream.ts` | 订阅 `GlobalBus` `Project.Event.Deleted` 并统一通过 `isProjectGenerationActive()` 在删除、外部数据库提交、建连与心跳边界校验代次与存活，删除后立即排空关闭 SSE 流（全仓 12 处 `streamGlobalSSE` 入口横向审计仅此一处缺口） |
| `ER-03` | `packages/opencorvus/src/util/unicode-schema.ts`、`packages/opencorvus/src/session/index.ts` | `nonBlankUnicodeString` 与 `nonBlankUntrimmedUnicodeString` 统一拒收 `\u0000`（`"Must not contain NUL bytes"`），`Session.create.schema.shape.title` 直接复用消除重复校验器，与 SQLite `GLOB` 契约完全对齐 |
| `ER-04` | `packages/opencorvus/src/server/openapi.ts` + 同步生成的 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` | 注册 `ProjectIndexUnavailableError` 并合并至 `find.files`（`GET /find/file`）`503` 响应联合体，保持 OpenAPI、JavaScript SDK 与双语文档单一真相 |
| `ER-05` | `packages/opencorvus/src/acp/mcp-servers.ts` | ACP 远程 MCP `headers` 接入 `McpConfigSchema.McpHeaderName` / `McpHeaderValue` 校验并按大小写不敏感拒收重复 Header，前置返回 `-32602 Invalid params` |
| `ER-06` | `packages/opencorvus/src/server/error-handler.ts`、`server/routes/squad-route-operations.ts`、`server/routes/squad-updates.ts` | 将 `PackageUpdateServerNotConfiguredError` 与 `PackageUpdateFetchError` 统一映射为 HTTP `400`、`packageRoute` 直接透传并在 `POST /expert-squad/update` 400 OpenAPI 联合体中显式声明，与 `POST /skill/update` 保持同一错误契约 |
| `ER-07` | `packages/opencorvus/src/provider/removal.ts` | 删除 Provider 时同步清空命中该 Provider 的历史兼容字段 `small_model` 并在 `removedReferences` 中记录 `["small_model"]` |
| `ES-01b` | `packages/overlay/src/components/ComposerCommandMenu.tsx`、`ComposerMentionMenu.tsx` | 将 `<Portal>` 的 `position: fixed; left; bottom; width; zIndex` 锚定与高度预算移至 `if (!listbox) return` 之前，确保空态/加载态/错误态准确悬浮于输入框上方不飞出视口 |
| `ES-02` | `packages/opencorvus/src/session/processor-provider-step.ts`、`packages/overlay/src/styles/surfaces/conversation.02-agent-rail.css` | 后端 `Math.round(event.backoffMs)` 消除 16 位浮点毫秒噪声；前端保留主线重试换行与静默规则并追加重试前景色 `var(--text-soft)` 及普通思考脉动 `@keyframes conversation-thinking-breath` 谷值 `0.48 -> 0.78`（明暗模式均达标 WCAG AA `>= 4.65:1`） |
| `ES-03` + `ES-06` | `packages/overlay/src/utils/mailbox-presentation.ts`、`packages/overlay/src/components/mailbox-model.tsx` | 新增单源纯函数 `resolveMailboxServerSearchQuery(query, translate)` 过滤本地化 UI 元数据词项并保留原始词项服务端下推；`isMachineTaskSettlementBody` 同步识别抑制英文机器句 `"Task settled without visible text output."` |
| `ES-07` | `packages/overlay/src/components/MailboxPanel.tsx` | `.mailbox-item__task` 复用既有 `<Show when={item().taskTitle && item().taskTitle !== item().subject}>`，消除同名通知三重复写标题 |
| `ES-08` | `packages/overlay/src/components/RequirementsPanel.tsx` | 对 `.req-summary` 挂载轻量 `ResizeObserver`（`scrollWidth > clientWidth + 1`），仅在标题实际截断时展开渲染 `.req-desc` |
| `ET-04` | `packages/overlay/src/utils/layout-tokens.ts`、`packages/overlay/src/app/layout.ts` | 新增单源纯函数 `rsiDockResizeBounds` 对齐 `workspace.05-dock-tabs.css` 真实 `46%` 宽度上限；拖拽、键盘 `Home`/`End`/方向键、双击与 ARIA 语义统一读取可达区间，无伸缩余量时输出 `aria-valuemin === aria-valuenow === aria-valuemax` 且 `aria-disabled="true"` |

### 4.2 正向行为契约测试与静态工程门禁实证

- **后端正向契约测试**：`bun test packages/opencorvus/test/round38-worktree-25211-remediation.test.ts` — **6 / 6 PASS（45 expect）**（覆盖 `EQ-01`、`ER-01` & `ER-07`、`ER-03`、`ER-04`、`ER-05`、`ER-06`），无纯负向测试；回归 `round35-worktree-24211-remediation.test.ts` **9 / 9 PASS**。
- **Overlay 纯逻辑正向契约测试**：`bun test packages/overlay/test/round38-contracts.test.ts packages/overlay/test/round35-contracts.test.ts` — **5 / 5 PASS（36 expect）**（纯 TS 契约测试，零 UI 自动化）。
- **协议同步与三包类型/静态门禁全绿**：
  - `packages/sdk/js` / `packages/opencorvus` / `packages/overlay` 三包 `typecheck` 全部通过；
  - `bun run api:routes-check --treeish HEAD`、`bun run docs:check`、`bun run check:module-topology`（0 cycles）、`bun run check:package-topology`、`bun run check:control-lease-owners`、`bun run check:architecture-index` 全部通过；
  - `packages/overlay` `check:i18n`（6107 keys）、`check:css-tokens`、`build`（生成全新 `dist-vite`）、`check-renderer-public-surface` 全部通过。

### 4.3 Windows Node.js 可见有头 Chromium 修复后逐张人工高分辨率视觉复核（端口 `25215`/`25225`）

- **真实运行面**：`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`、`GET /ui/` 返回 `200` 且 **`X-Opencorvus-Overlay-Ui-Source: directory`**、**`pageErrors = 0`**、严格流式 Mock LLM **`nonStreamingCount = 0`**（全过程零端口残留、临时目录均已清理）。
- **全部修复后截图均经 `read_file`（`MediaResolution="high"`）人工复核通过**：
  - **`ES-01`（`/` 列表 & `@` 匹配列表）**：`post-ES-01-slash-en.png`（`position: fixed`，`rect: (470, 530, 420, 241)`，`listHeight: 138px`，`bottom: 771 <= textareaTop: 779`）与 `post-ES-01-mention-match.png`（`optionCount: 8`，`rect: (470, 401, 420, 370)`，`bottom: 771 <= textareaTop: 779`），零裁切零遮挡输入框。
  - **`ES-01b`（`@atlas.ts` 空态悬浮）**：`post-ES-01b-mention-empty.png`（`position: fixed`，`rect: (470, 670, 420, 101)`，`emptyVisible: true`，`aboveComposer: true`，显示 `"No matching references"`），修复了 `!listbox` 提前返回导致的锚定缺失。
  - **`ES-02`（`1024×768 150%` 浅色中文实时 503 重试与恢复）**：`post-ES-02-retry-503-zh-150.png`（`text: "等待重试 (#1) · 将在 02:20:54 重试 · server_5xx: backoff 2335ms; last heartbeat first-byte@2026-12-29T18:20:51.968Z"`，`hasDecimalMs: false`、`whiteSpace: "normal"`、`animationName: "none"`、`opacity: "1"`、`color: "rgb(82, 82, 91)"` 对比度 `7.57:1`、`spanRight: 913 <= shellRight: 1012`，随后自动流式恢复 `ES-02-recovered: true`，`streamingCount: 6, nonStreamingCount: 0`）。
  - **`ES-03` + `ES-06` + `ES-07`（中文浅色收件箱三合一验证）**：`post-ES-03-06-07-mailbox-zh.png`（搜索可见标签 `任务控制` 命中 `1` 条；元信息栏仅展示 `状态` 与 `任务控制`，`duplicateTaskTitleRendered: false`；展开正文仅展示 `"任务「Atlas delivery」已完成本轮处理。"`，`hasEnglishSettlementLeak: false`）。
  - **`ES-08`（短需求展开不重复描述）**：`post-ES-08-requirements-short.png`（`REQ 01 "Describe Atlas directory coverage"` `summaryTruncated: false`、`duplicateDescRendered: false`，展开仅展示 `EXPLICIT | 1 slice | Reference in chat`）。
  - **`ET-04`（`1024×768 150%` 浅色中文自进化分隔条可达区间与 `Home` 键验证）**：`post-ET-04-evolution-resizer-150.png`（聚焦分隔条按 `Home` 后 `aria-valuemin="459"`、`aria-valuenow="459"`、`aria-valuemax="459"`、`aria-disabled="true"`，`dockWidthPx: 459`，`--rsi-dock-width: 459px`，彻底消除虚报 `1440px`）。

