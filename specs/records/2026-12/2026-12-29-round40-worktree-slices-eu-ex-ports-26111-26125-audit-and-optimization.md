# OpenCorvus Harness 第四十轮隔离工作树 Astra 实机深度审计（Slices EU–EX，端口 `26111`–`26125`）与源码根因优化方案

## 1. Recall（原始要求、硬约束、实机基线、视觉复核与全仓检索回溯）

- **用户原始要求**：`继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **工作树隔离与基线**：
  - 经用户明确授权创建锁定隔离工作树 `D:\myhexin-local\opencorvus-wt-r40-26111`（临时分支 `tmp/r40-26111-eu-ex`，审计基线 `d17b55555`，实机审计完成后快进同步至最新主线 `4263d08f9` 以对账同期合入改动并消除过期冲突）。
  - 专属隔离端口段：`26111`–`26114`（审计服务端）与 `26121`–`26124`（严格流式本地模拟大语言模型 Large Language Model，LLM），复验专用端口 `26115` / `26125`；审计结束后全部 8 个审计端口均核验空闲、零残留进程、工作树 `git status --short` 为空。
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成四路实机审计、全部用户界面（User Interface，UI）缺陷高分辨率截图人工审阅、共享机制横向审计与方案落盘（`specs/records/2026-12/**` 及双索引 `specs/README.md`、`specs/records/2026-12/README.md`），校验 `bun run check:architecture-index` 后再修改源码。
  2. 所有 LLM 交互保持严格流式（`nonStreamingCount === 0`）；每项能力仅保留单一当前实现与单一事实来源，禁止后备路径（fallback）、旧协议兼容层、影子状态、host 端流程门与合成消息。
  3. 非 UI 改动配备聚焦正向契约测试，禁止纯负向断言测试；过期测试按当前契约修复或删除；禁止新增、修改或运行任何 UI 自动化测试。
  4. UI 验收必须启动真实编译产物 `/ui/`（`packages/overlay/dist-vite`），使用 Windows Node.js Playwright 有头可见 Chromium（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）逐张打开高分辨率截图人工视觉复核；桌面端聚焦，不主动扩展移动端。
  5. 同一交付分支仅由主工作目录 `D:\myhexin-local\opencorvus` 精确提交并经 `git fetch origin && git merge --no-edit origin/main` 与完整 `.husky/pre-push` 推送，严禁覆盖主工作区预存无关脏改动，严禁 `--no-verify`、`git reset`、`git clean`、变基（rebase）或强制推送（force push）；核实提交进入本地和远端主线后再清理临时工作树与临时分支。
- **四路并行只读 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）实机审计总览（全部 100% 严格流式，总计 542/542 流式请求、`nonStreamingCount === 0`）**：
  - **Slice EU（`26111`/`26121`，执行运行时/持久化/冷恢复/回放导出导入/记忆整理/工作树/用量）**：76 组探针、648 次超文本传输协议（Hypertext Transfer Protocol，HTTP）尝试、219 帧服务端推送事件（Server-Sent Events，SSE）、9 组 SQLite `integrity_check=ok` & `foreign_key_check=[]`、**320/320 严格流式**；确认 7 项根因含 2 项 P1（`EU-01`–`EU-07`）。
  - **Slice EV（`26112`/`26122`，命令行界面 Command-Line Interface，CLI / HTTP / OpenAPI / JavaScript 软件开发工具包 Software Development Kit，SDK / 智能体客户端协议 Agent Client Protocol，ACP / 模型上下文协议 Model Context Protocol，MCP / 伪终端 Pseudoterminal，PTY / RSI / 浏览器工进程）**：97 CLI、235 HTTP、79 JS SDK、40 ACP、34 MCP、18 PTY、10 浏览器工进程、**64/64 严格流式**；确认 3 项根因（`EV-01`–`EV-03`）。
  - **Slice EW（`26113`/`26123`，桌面 Web UI 核心工作流与全部 19 项设置页）**：16/16 桌面矩阵（EN/ZH × Light/Dark × `1440×900`/`1100×760` × 100%/125%，外加 `1024×768`）、304/304 设置页访问、666 张 PNG 截图、974 次交互、0 页面错误、**102/102 严格流式**；确认 4 项根因（`EW-01`–`EW-04`），全部关键截图已人工高分辨率 `read_file` 复核。
  - **Slice EX（`26114`/`26124`，桌面 Web UI 右侧工作台/编辑器/多格式查看器/13 类交互产物+Univer/Git 审阅/终端/Side Chat/隔离浏览器 DevTools）**：16/16 分屏矩阵、13/13 交互产物 + Univer、287 张 PNG 截图、640 次交互、0 页面错误、**56/56 严格流式**；确认 6 项根因含 1 项 High（`EX-01`–`EX-06`），全部关键截图已人工高分辨率 `read_file` 复核。
- **对账 `d17b55555..4263d08f9` 最新主线提交与主工作区脏文件边界后的收口裁决（共 20 项发现 -> 1 项脏词典显式顺延 + 19 项本轮全量根治与加固）**：
  - **同期主线部分缓解但仍需本轮单源根治**：`EX-02`/`EX-03`（`4f8ac1c4b` 调整了 `workspace.03b-editor-code.css` 的最小高度与 `width: 156px`，但未设置 `flex: 0 0` 仍会被 `.msg-artifact-table__toolbar .search-field` 的 `flex-shrink: 1` 压至 `0 px`，且阅读态短分屏滚动仍需收口）；`EX-05`（`0a6498d00` 缩短了英文主刻度格式为 `ddd D MMM`，但 `computeReadableTimelineAxis` 仍仅测量次刻度未测量主刻度宽度，窄检视器与 `125%` 缩放下中英文主日期仍可能碰撞）。
  - **因主工作区预存脏双语词典显式顺延（1 项）**：`EW-04`（归档搜索正文匹配需更新搜索占位符并新增匹配来源本地化文案，涉及主工作区预存脏文件 `packages/overlay/src/i18n/{en-US,zh-CN}.json`）。
  - **本轮在隔离工作树全量根治并验证（19 项）**：Wave 195（后端/持久化/记忆/工作树/RSI OpenAPI/工具/LLM/浏览器工进程 11 项 + 纯净 `HEAD` OpenAPI/JS SDK 同步）与 Wave 196（Overlay 桌面界面 9 项，零触碰 `en-US.json`/`zh-CN.json` 与脏文件 `messages.06-artifact-shell.css`、`server/routes/browser.ts`、`server/routes/experimental.ts`）。

---

## 2. 共享机制横向审计与单源根治设计（19 项）

### 2.1 Wave 195 — 后端、持久化、记忆、工作树、OpenAPI、工具、LLM 与浏览器工进程（11 项 + 契约同步）

1. **`EU-01`（P1 · Bug）缺首行 Rollout JSONL 向已有会话追加 51 条孤立事件并破坏后续导出/还原**：
   - **根因**：`packages/opencorvus/src/session/event-log.ts:207` 仅在 `messages.length > 0` 时写入 `[ROLLOUT_HYDRATION_KEY]`；`session/rollout-hydration.ts:233-234,675-679` 将缺失 bundle 的输入直接视为 `messages: []` 并提前返回 `undefined`，跳过 `emptyRolloutProject`、序号连续性、事件总数与全部 `ref_id`/`message_id`/`part_id` 校验，致使任意截断/无头 JSONL（JSON Lines）直接向已填充会话追加孤立事件。
   - **单源根治**：`exportJsonl` 对所有非空事件日志（含零消息会话）统一在 `events[0]` 写入完整 v4 `[ROLLOUT_HYDRATION_KEY]`（`event_count`、`messages`、`resources`、`outputs`）；`parseRolloutHydrationMessages` 强制要求每个非空导入都在首事件携带合法 bundle 并校验连续序号、事件计数与所有引用；`prepareRolloutImport` 与 `importJsonl` 事务内无条件强制 `emptyRolloutProject`，绝不允许向非空会话追加事件。同步按当前契约更新两处过期单测（`harness-round12-message-store-file-index-micro-compaction-event-log-code-intel-schema.test.ts` 与 `r16-be-ownership.test.ts`）。
2. **`EU-02`（P1 · Bug）中断的 Rollout 附件发布在数据库提交前落盘无元数据裸体文件，触发 HTTP 500 `UnknownError`**：
   - **根因**：`session/rollout-hydration.ts:694-696` 与 `session/rollout-resources.ts:278-286` 在 SQLite 写事务外逐个调用 `AttachmentStore.write`，且 `storage/attachment-store.ts:478-493`（`readVerifiedReference`）在仅存在裸体字节而缺失 `.metadata.json` 时抛出原始 `ENOENT` 而非 `NotFoundError`。
   - **单源根治**：改造 `prepareRolloutResources` / `prepareRolloutImport` / `SessionEventLog.importJsonl` 直接复用既有 `AttachmentStore.restoreSnapshot(projectID, resources, commit)`，在单次排序成对锁与 SQLite `immediateTransaction` 提交边界内完成附件发布；同时在 `AttachmentStore.readVerifiedReference` 与 `readReference` 中将“存在裸体但缺失 `.metadata.json`（`ENOENT`/`ENOTDIR`）”统一判定为未提交的未发布状态返回 `NotFoundError`（HTTP 404），完整保留对损坏元数据的诊断错误（保持 `attachment-publication-retention.test.ts` 契约不变）。
3. **`EU-03`（P2 · Bug）Rollout 导入静默替换非法 UTF-8 字节并折叠重复 JSON 键导致历史篡改**：
   - **根因**：`cli/cmd/session-history.ts:224` 使用宽松 `fs.readFile(filePath, "utf8")` 将非法字节静默替换为 `U+FFFD`；`session/event-log.ts:228` 直接 `JSON.parse` 静默覆盖重复对象键。
   - **单源根治**：`SessionImportRolloutCommand` 使用 `new TextDecoder("utf-8", { fatal: true }).decode(bytes)` 严格校验 UTF-8；`SessionEventLog.parseJsonl` 在 `JSON.parse` 前调用仓库既有共享检测函数 `findDuplicateJsonObjectKey(raw)`，发现重复键立即抛出带行号与键路径的 `RolloutImportError`。
4. **`EU-04`（P2 · Contradiction）合法完整 Fork 会话导出的 Rollout 被自身导入器拒绝**：
   - **根因**：`session/fork-history.ts` 忠实复制历史未结工具请求并标注 `copySources`，但 `session/rollout-hydration.ts:409-415` 在 `prepareRolloutMessages` 中无条件拒绝所有 `!req.outcome` 的工具请求，未区分本地未结工具与已具 `copySources` 的历史快照证据。
   - **单源根治**：在 `prepareRolloutMessages` 中允许具历史复制谱系（`msg.data.role === "assistant" && msg.data.copySources !== undefined`）的冻结工具请求不带 `outcome` 导入（保持无执行权与冷恢复排除契约），同时继续严格拒绝本地非复制消息上的未结工具请求。
5. **`EU-05`（P2 · Bug）失败的全局与项目记忆整理在无关空会话创建或项目打开时立即重发相同模型请求**：
   - **根因**：`memory/global-user-memory.ts` 与 `memory/project-memory-organizer.ts` 失败释放租约写入 `retry_wait` 时未持久化失败输入摘要与最早重试时间戳，导致 `cross-session-coordinator.ts` 与 `scheduleOrganizerRun` 在空会话创建或项目重开时反复立即提交完全相同的请求。
   - **单源根治**：在 `GlobalEnvelopeSchema`（`memory/global-user-memory-facts.ts`）与 `DocumentEnvelope`（`memory/project/contracts.ts`）持久化可选 `retryBackoff: { inputDigest, retryAfter }`；自动触发入口（`cross-session-coordinator.ts`、`scheduleOrganizerRun`、`cli/server-runtime.ts` 传入 `automatic: true`）在 `status === "retry_wait"` 且同一 `inputDigest` 未到 `retryAfter` 时直接调度定时器并返回 `retry_wait`；输入变化（新摘要）、到达 `retryAfter` 或显式手动整理（`POST /global/user-memory/organize` / `POST /experimental/project-memory/organize`，默认 `automatic: false`）均立即执行并清退避。
6. **`EU-06`（P3 · Fragmentation）Rollout 时间线与会话用量统计口径未区分且缺少目的细分**：
   - **根因**：`session/event-log-scorecard.ts` 汇总历史助手事件令牌，而 `usage/index.ts`（`UsageStats.forSession`）汇总本地服务商凭据账单（含归属会话的记忆提取等辅助调用），两者既未标注作用域也不区分前台/压缩/辅助调用。
   - **单源根治**：在 `SessionEventTimeline` 增加显式 `scope: "historical_assistant_events"` 并在 `cli/cmd/session-history.ts` 文本输出中明确标注历史助手事件口径；在 `UsageStats.Summary` 增加可选的账单凭据驱动 `purposeBreakdown`（`foreground` / `compaction` / `helper` 调用数与总令牌数），严格维持 `ProviderUsageEventTable` 单一账本权威。
7. **`EU-07`（P3 · Fragmentation）工作树删除吞掉 `ProjectDirectoryAdmission.ClosedError` 退化为泛化 HTTP 400**：
   - **根因**：`worktree/removal.ts:148-158` 捕获 `ProjectDirectoryAdmission.ClosedError` 后仅返回 `"admission_closed"` 丢弃原因与操作标识，`worktree/project-api.ts:169` 与 `worktree/removal.ts:547` 将其转为 `WorktreeRemoveFailedError`（HTTP 400）。
   - **单源根治**：在 `removeManagedProjectWorktreeDirectory` 保留原始 `admissionError`，由 `project-api.ts` 与 `removeWithAcquisition` 直接向上抛出 `ProjectDirectoryAdmission.ClosedError`，并在 `server/error-handler.ts` 将 `ProjectDirectoryAdmissionClosedError` 映射为结构化 HTTP 409。
8. **`EV-01`（P2 · Contradiction）18 处 RSI 基因组 POST 路由在 OpenAPI 与 JS SDK 中误标为可选请求体**：
   - **根因**：`server/routes/rsi.ts:132-182` 自建 JSON 校验包装器时未写入 `server/validator.ts` 的 `jsonBodyRequired` 元数据符号，导致 `server/openapi.ts` 与生成 SDK 均将其标为可选体，但运行时必返 400。
   - **单源根治**：在 `server/validator.ts` 导出共享 `attachJsonBodyRequiredMetadata(middleware, schema)` 并在 `server/validator.ts` 与 `server/routes/rsi.ts` 共用，精确恢复 18 处必选请求体契约同时保持空体配置接口可选。
9. **`EV-02`（P3 · Bug）工作树根目录下的 `glob` 与 `list` 工具完成与重放后标题变为空字符串 `""`**：
   - **根因**：`tool/glob.ts:83` 与 `tool/ls.ts:165` 直接使用 `path.relative(Instance.worktree, target)`，目标即工作树根目录时返回 `""`。
   - **单源根治**：两处统一规范为 `path.relative(Instance.worktree, target) || "."`，确保实时输出、持久化消息与 ACP 重放标题一致。
10. **`EV-03`（P3 · Fragmentation）受控服务商连接拒绝额外向控制台打印原始 Vercel AI SDK 异常堆栈**：
    - **根因**：`llm/api.ts:103-110` 在调用方未提供 `onError` 时未向 `streamTextBase` 传入默认 `onError`，导致 `ai@7.1.18` 回落执行 `console.error(error)` 打印完整请求体、响应头与堆栈。
    - **单源根治**：在 `llm/api.ts` 为未提供 `onError` 的调用方注入使用项目结构化 `Log.create({ service: "llm-api" }).debug(...)` 的默认 `onError` 回调，抑制原始 `console.error` 泄露并完全保留流错误分片投递与会话自定义钩子。
11. **`EX-01-BE`（High · Bug）浏览器工进程未向 DevTools 与视频流投影 `tab.navigation` 文档代次**：
    - **根因**：`browser-use/worker-entry.tabs.ts:310` 已在每次主文档导航/重载递增 `tab.navigation`，但 `worker-entry.operator.ts`、`worker-entry.cast.ts`、`browser-receipts.ts` 与 `browser-use/protocol.ts`（`BrowserOperatorPage` / `BrowserScreencastFrameSchema`）未携带该字段。
    - **单源根治**：在不改动脏文件 `server/routes/browser.ts` 的前提下，通过 `browser-use/protocol.ts`、`browser-receipts.ts`、`worker-entry.operator.ts` 与 `worker-entry.cast.ts` 将可选非负整数 `navigation` 透传至帧流、DevTools 快照与元素检视响应。
- **纯净 HEAD 契约同步**：重生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts` 与双语 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`，验证 `api:routes-check` 与 `docs:check` 全绿。

### 2.2 Wave 196 — Overlay 桌面端界面（9 项，零修改 `en-US.json`/`zh-CN.json` 与脏样式文件）

12. **`EW-01`（Medium · Bug）Usage 月视图键盘 `End` 触发子网格列宽重算致焦点柱与浮窗滚出视口**：
    - **根因**：`styles/surfaces/usage.04-activity.css:13-32,154-164` 使用 `width: max-content` 与 `subgrid` 共享列宽，`white-space: nowrap` 刻度标签在滚动重算可见范围时撑宽全部 31 列（1357 px -> 1562 px），使 `End` 滚距不足。
    - **单源根治**：在 `usage.04-activity.css` 令 `.usage-activity__labels span` 以 `inline-size: 0; overflow: visible; display: inline-flex;` 脱离列宽计算，并为非年视图设定稳定的 `--usage-column-min: calc(20px * var(--ui-scale))`，同时在 `usage-charts.tsx` 刻度变化或滚动尺寸变化后确保当前聚焦柱处于可见视口内。
13. **`EW-02`（Medium · Contradiction）配置禁用的服务商测试后显示红色 `Connection failed` 徽章**：
    - **根因**：`components/settings/providers/model.ts:328-339` 将任何测试错误或 `ok === false` 一律映射为红色 `provider.test.failed`，未识别后端结构化 `code: "provider_disabled"`。
    - **单源根治**：在 `services/llm.ts` 与 `providers/model.ts` 提取错误结果中的结构化 `code`（兼容 `ProviderConnectionTestResult` 与 `ApiError` JSON 响应体），当 `code === "provider_disabled"` 时返回中性徽章 `{ tone: "neutral", label: t("channel.status.disabled") }`（复用既有双语词典 `"Disabled"`/`"已禁用"`，零改词典）。
14. **`EW-03`（Medium · Bug）同时选区引用表格与 KaTeX 公式时破坏表格列结构并向模型发送畸形文本**：
    - **根因**：`components/QuotationSelection.tsx:10-50` 含公式分支遍历克隆片段时保留 HTML 结构节点间的缩进空白并忽略 `TD`/`TH` 制表符分隔，将单元格拆成逐行孤立文本并插入空行。
    - **单源根治**：抽离纯函数 `utils/quotation-selection.ts`（`serializeQuotationFragment`）替代原脆弱遍历：原地替换 `[data-math-source]` 并移除 `.katex-mathml`，过滤表格/列表结构容器间的排版空白（完整保留 `PRE`/`CODE` 内缩进），以 `\t` 连接同行 `TD`/`TH` 单元格、以 `\n` 分隔行与块元素，主聊与 Side Chat 共享同一单源序列化器。
15. **`EX-01-UI`（High · Bug）隔离浏览器同地址重载后 DevTools 将旧页面批注与新页面元素拼接发送至对话**：
    - **根因**：`components/BrowserDockLive.session.ts` 与 `components/BrowserDevToolsDrawer.tsx` 仅按 `(target, tabId, url)` 与 `(selector, tag, id)` 判定文档/元素变化，同 URL 重载后复用同一 `h1` 选择器导致旧草稿批注挂到新订单。
    - **单源根治**：接入 `EX-01-BE` 透传的 `navigation` 文档代次：在 `services/browser.ts`、`BrowserDockLive.session.ts`（同步约束 `frameDocument` 退出旧文档排队输入）与 `BrowserDevToolsDrawer.tsx` 监听文档 `navigation` 变化，一旦文档重载（`navigation` 变更）立即清空未发送的旧批注与元素选择并要求重新附着。
16. **`EX-02`（Medium · Bug）短分屏只读 CSV 预览裁切分页栏且分页后焦点离开可视区**：
    - **根因**：`styles/surfaces/workspace.02-editor-shell.css:315-328` 仅对编辑态 `[data-editing="true"]` 放开 `.file-editor-body` 纵向滚动；阅读态在极矮分屏下仍可能裁切底部注释与分页器，且翻页按钮未滚入可见区。
    - **单源根治**：在 `workspace.02-editor-shell.css`、`workspace.03a-editor-preview.css` 与 `workspace.03b-editor-code.css` 使阅读态与编辑态在短分屏共享单一清晰的纵向滚动边界（toolbar + 表头 + 至少可见行 + 分页栏完整可达），并在 `TableArtifact.tsx` 翻页操作后将聚焦分页按钮滚入最近滚动容器可视区。
17. **`EX-03`（Medium · Bug）短分屏与冲突态 CSV 工具栏搜索框被压至 `0 px` 仍可隐形筛选**：
    - **根因**：`workspace.03a-editor-preview.css:195` 与 `workspace.03b-editor-code.css:525` 仅写 `width: calc(156px * var(--ui-scale))`，未覆盖 `messages.06-artifact-shell.css:371` 的 `flex: 1 1 calc(200px * var(--ui-scale))`，导致 `flex-shrink: 1` 将输入框压扁为 `0 px`。
    - **单源根治**：在干净的 `workspace.03a-editor-preview.css` 与 `workspace.03b-editor-code.css` 为 `.file-editor-table-preview .msg-artifact-table__toolbar .search-field` 显式设置 `flex: 0 0 calc(156px * var(--ui-scale)); min-width: calc(156px * var(--ui-scale));`（不触碰脏文件 `messages.06-artifact-shell.css`），使搜索框始终可见可编辑且由工具栏横向滚动承接剩余按钮。
18. **`EX-04`（Medium · Bug）窄短 TypeScript 编辑器展开查找替换并滚底后 `Replace all` 盖住匹配计数栏**：
    - **根因**：`workspace.03b-editor-code.css:291` 的高特异性规则（`(0,5,0)`，`max-height: min(72%, ...)`）压过第 337 行 `@container file-editor-body (height < 240px)` 的低特异性 `max-height: none`（`(0,3,0)`），同时后者设 `overflow-y: visible`，致替换按钮溢出覆盖底部状态栏 17 px。
    - **单源根治**：在 `@container file-editor-body (height < 240px)` 匹配同等选择器特异性（`.file-editor-body:is([data-md-split="true"], :has(.cm-search)) .file-editor-code .cm-panels:has(.cm-search)`），彻底清除 `72%` 上限并由 `.file-editor-code` 单一承接滚动，消除一切重叠。
19. **`EX-05`（Low · Bug）Artifact Space 窄时间线检视器中主刻度日期标签可能横向重叠**：
    - **根因**：`services/artifact-timeline.ts:248-285` 与 `TimelineArtifact.tsx:58-79` 的 `computeReadableTimelineAxis` 仅测量次刻度样本（如 `23:59`），未测量主刻度日期标签（如 `Tue 22 Dec` / `12月22日 周二`）在对应主间隔内的像素宽度。
    - **单源根治**：在 `artifact-timeline.ts` 新增 `timelineAxisMajorSampleLabel` 与 `timelineAxisMajorIntervalMs`，让 `computeReadableTimelineAxis` 同时校验次刻度与主刻度像素阈值，由 `TimelineArtifact.tsx` 传入双层测量函数，彻底消除窄宽与 `125%` 缩放下的主日期碰撞。
20. **`EX-06`（Low · Bug）隔离浏览器顶部元素高亮黑标签遮挡被检视标题文字**：
    - **根因**：`components/BrowserDockLive.tsx:307` 仅以 `box().top < 24` 将标签切至 `data-inside="true"`，直接盖住元素左上角文字，忽略框下方的充裕空白。
    - **单源根治**：在 `BrowserDockLive.tsx` 与 `styles/surfaces/inspector.05.01-browser.live.css` 引入三态外置优先定位（`above` -> 下方空间充足时选 `below` -> 仅上下均不足时退回 `inside`），确保顶部标题元素高亮标签清晰停靠于元素下方不遮文字。

---

## 3. 验证与交付计划

1. **后端/协议/记忆/工作树/LLM 正向契约测试**：新增 `packages/opencorvus/test/round40-worktree-slices-eu-ev-remediation.test.ts`（正向契约断言覆盖 `EU-01..07`、`EV-01..03`、`EX-01-BE`），并回归 `compaction-open-message.test.ts`、`attachment-publication-retention.test.ts`、`harness-round12-...test.ts`、`r16-be-ownership.test.ts` 与 `packages/overlay/test/round40-ew-ex-contracts.test.ts`（纯 TypeScript 逻辑单测，零 UI/DOM 自动化）。
2. **全量静态门禁与纯净 HEAD OpenAPI/SDK/文档校验**：`packages/opencorvus` / `packages/sdk/js` / `packages/overlay` `tsc --noEmit`、`packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check`、`check:module-topology`、`check:architecture-index`、`check:i18n`、`check:css-tokens`、`packages/overlay build`（含 `check:renderer-surface`）。
3. **真实可见有头 Chromium 实机视觉复核（端口 `26115`/`26125`）**：Windows Node.js Playwright（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）连接工作树编译产物 `/ui/`，逐项复验 `EW-01..03`、`EX-01..06` 并逐张 `read_file(MediaResolution="high")` 人工视觉复核，`nonStreamingCount === 0` 且端口/进程零残留。
4. **主工作目录汇入、精确提交、远端合并推送与临时工作树清理**：核查主工作目录最新脏文件边界，在 `D:\myhexin-local\opencorvus` 完成分波次精确提交、纯净 `HEAD` SDK 同步、`git fetch origin && git merge --no-edit origin/main` 与完整 `.husky/pre-push` 推送，确认提交进入本地与远端 `origin/main` 后清理临时工作树 `D:\myhexin-local\opencorvus-wt-r40-26111` 与分支 `tmp/r40-26111-eu-ex`。

## 4. Delivery Ledger（交付与验证台账）

- **交付结论**：20 项实机确认发现中，**19 项**（Wave 195 后端/持久化/记忆/工作树/OpenAPI/工具/LLM/浏览器工进程 11 项 + 纯净 `HEAD` OpenAPI/JS SDK/双语 API 文档同步；Wave 196 Overlay 桌面界面 9 项，含跨前后端的 `EX-01`）已在隔离工作树全量根因修复并通过正向契约测试、全量静态门禁与可见有头 Chromium 实机高分辨率截图视觉复核；**1 项**（`EW-04` 归档正文搜索来源展示）因涉及主工作区预存脏双语词典 `packages/overlay/src/i18n/{en-US,zh-CN}.json` 按零冲突边界显式顺延。
- **Wave 195 后端、协议与契约同步验证**：
  - `packages/opencorvus/test/round40-worktree-slices-eu-ev-remediation.test.ts`：**11/11 通过（54 项断言）**，正向覆盖 `EU-01`（零消息 v4 回放导出导入、缺首行 bundle 拒绝、非空目标拒绝）、`EU-02`（未发布裸体附件 404 与 `AttachmentStore.restoreSnapshot` 事务提交/回滚原子性）、`EU-03`（重复 JSON 键拒绝与 CLI 致命 UTF-8 校验）、`EU-04`（含 `copySources` 的 fork 历史未结工具请求往返导入与本地未结工具拒绝）、`EU-05`（全局与项目自动记忆整理失败持久化 `retryBackoff` 退避且显式手动整理立即放行并清退避）、`EU-06`（时间线 `scope: "historical_assistant_events"` 与会话用量 `purposeBreakdown` 细分）、`EU-07`（工作树删除透传 `ProjectDirectoryAdmissionClosedError` 并映射 HTTP 409）、`EV-01`（18 处 `/gateway/rsi/*` 与 `/global/rsi/*` OpenAPI 必选请求体）、`EV-02`（工作树根目录 `glob`/`list` 标题 `"."`）、`EV-03`（`streamText` 默认结构化错误日志回调消除原始 `console.error` 泄露）、`EX-01-BE`（`BrowserOperatorPage`、`BrowserScreencastFrame` 与 `pageInfo` 透传 `navigation`）。
  - 回归验证：`attachment-publication-retention.test.ts`（8/8 通过）、`compaction-open-message.test.ts`（全部通过）、`r16-bf-memory.test.ts`（4/4 通过）、`r16-be-ownership.test.ts` 回放用例与 `harness-round12-...test.ts` `R12-3 & R12-4` 回放导入用例均按当前 v4 契约通过。
  - 静态门禁与契约同步：`packages/opencorvus typecheck`（0 错误）、`check:module-topology`（2168 模块，静态/服务端环 0）、`packages/sdk/js build`、`docs:api`、`api:routes-check`（73 文件 14 流全部干净）、`docs:check`（487 项操作 29 组）、`packages/sdk/js typecheck`、`check:architecture-index` 全绿。
- **Wave 196 Overlay 桌面界面验证与高分辨率视觉复核（端口 `26115`/`26125`，严格流式 `nonStreamingCount === 0`，`pageErrors: []`）**：
  - 纯 TypeScript 契约测试 `packages/overlay/test/round40-ew-ex-contracts.test.ts`：**4/4 通过（14 项断言）**；静态门禁与生产构建：`check:i18n`（2 语言 6107 键）、`check:css-tokens`（15798 引用、296 全局令牌、138 样式表）、`packages/overlay typecheck`、`packages/overlay build`（含 `check:renderer-surface`）全绿。
  - 真实编译产物 `/ui/`（`packages/overlay/dist-vite`）+ Windows Node.js Playwright 有头可见 Chromium（`headless: false`、`deviceScaleFactor: 1`）逐项高分辨率 `read_file` 审图确认：
    - `EW-01`（`ew01-usage-end.png`）：`1024×768` Dark 125% 月度图 `Home -> End` 滚动前后 `scrollWidth` 恒定 `940 px`（零漂移），`Dec 31` 焦点柱（`927..947 px`）及浮窗完全位于 `355..959 px` 可视区内。
    - `EW-02`（`ew02-disabled-provider.png`）：`r40v_disabled` 测试后（`mockDelta: 0`）卡片呈现中性 `Disabled` 徽章与琥珀色警告条 `"Enable this provider before testing the connection."`，彻底消除红色 `"Connection failed"` 矛盾。
    - `EW-03`（`ew03-table-math-quote.png`）：混选标题 + 表格 + 行内公式引用呈现 5 行紧凑预览，制表符列结构完整（`Metric\tQ3\tQ4` / `Revenue\t120\t145` / `Margin\t42%\t46%`），保留公式源码 `\Delta = 25`，零多余空行。
    - `EX-01`（`ex01-before-reload.png`、`ex01-after-reload.png`）：隔离浏览器 `/rotation` 检视 `#order-heading`（`Order 101`）并填写批注 `"Order 101 needs the invoice"` 后点击重载至同地址 `Order 102`，经 2 秒轮询窗口确认旧高亮、旧选择器与旧批注均自动解绑清空（`rotationDetached: true`），面板恢复 `"Pick an element on the page or enter a CSS selector."`。
    - `EX-02` & `EX-03`（`ex03-csv-search-visible.png`、`ex02-csv-pagination-visible.png`）：`1100×760` `zh-CN` Dark 125% 上下短分屏 CSV 工具栏搜索框可见可用（`148×30 px`），翻页至 `2 / 9` 后分页栏与聚焦的 `下一页` 按钮清晰可见。
    - `EX-04`（`ex04-ts-replace-no-overlap.png`）：`1100×760` `en-US` Light 125% 下方 `235 px` 窄短 TypeScript 编辑器展开查找替换并滚底，`Replace all` 底部 `638 px` 位于 `290 matches` 状态栏顶 `645 px` 之上（`overlapPx: 0`）。
    - `EX-05`（`ex05-space-inspector.png`、`ex06-highlight-below.png`、`err3-EX05.png`）：Artifact Space 窄检视器与窄对话列自动升档至 `Dec 2026` + `22..26`（`overlaps: 0`），宽对话列保留 `Tue 22 Dec..Fri 25 Dec` + `00:00/12:00` 清晰可读。
    - `EX-06`（`ex06-highlight-below.png`）：顶部 `Order 101` 标题元素高亮标签自动下置（`data-placement="below"`，`clearsBoxContent: true`），正文零遮挡。
- **清理核验**：`26111`–`26125` 端口零 `Listen` 监听，测试后主工作目录保留所有预存无关脏改动，完成精确提交、纯净 `HEAD` SDK/文档同步、远端合并与 `.husky/pre-push` 推送后已移除临时工作树 `D:\myhexin-local\opencorvus-wt-r40-26111` 与分支 `tmp/r40-26111-eu-ex`。
