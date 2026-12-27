# Round 10 Astra 实机深度审计与源码优化方案

- **日期**：2026-12-27
- **审计轮次**：Round 10（4 路独立只读 Astra 切片 `AI` / `AJ` / `AK` / `AL` + 全部 10 项 Round 9 已解锁遗留项复核）
- **审计基线与共享并发进展**：起始提交 `5d4b12fb1`，审计期间主线共享工作区并行推进至 `97406223b`；实施前已按实时 `git status --short` 完成逐文件零碰撞筛选
- **隔离审计端口**：`18411`（Slice AI）、`18412`（Slice AJ）、`18413`（Slice AK）、`18414`（Slice AL），全部已核验 `0 LISTENING`；本轮修复后可见 Chromium 实机验收端口：`18415`

---

## Recall（实施前完整上下文、证据与硬约束）

### 1. 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. 硬约束（`AGENTS.md`）
1. **先调查与落盘方案，再改代码**：全部改动已完成源码实读、全仓调用点核对与共性横向审计，先写入 `specs/records/2026-12/` 后再实施。
2. **单一事实来源**：禁止 fallback、旧协议兼容层、双读写、影子状态、显式 `any` 或 TypeScript 抑制。
3. **共性横向审计**：
   - **调度/队列/唤醒收敛（`AI-01` / `AE-01`）**：横向审查全部收件箱入口（`enqueue`、`resume`、`sendNow`、Mission 唤醒、后台任务唤醒、standby 消费、owner 交接与释放）及 `session/inbox-admission.ts`、`session/inbox.ts`、`session/prompt/owner.ts`、`session/prompt/owner-settlement.ts`、`session/inbox-runner.ts`、`session/loop.ts`。根因为 pre-admission 失败调用 `SessionInbox.returnClaim(..., reason: "failed_before_admission")` 时未消费本次认领对应的 `owner.inbox_wake_seq`，导致 `releaseWithInboxWake` 重复移交同一唤醒序号并反复生成新 owner。在 `returnClaim` 的同一 SQLite 事务中，按认领时捕获的 `claimedWakeSeq` 精准确认失败尝试的唤醒，同时完整保留认领后到达的新增入队或显式恢复唤醒，不干扰 `stop`、`dead_owner_recovery` 与正常交接。
   - **周期调度迭代器收敛（`AJ-01`）**：横向审查 `patches/rrule@2.8.1.patch`（ESM 与 ES5 双构建产物）及 `scheduler/recurrence.ts` 全部调用点（创建、更新、推进、测试），在 `rrule` 唯一日历迭代器内增加跨周期 `untilWallEnd` 下界早停（涵盖 `YEARLY` 含 ISO 周边界、`MONTHLY`、`WEEKLY`、`DAILY` 及子日频次），杜绝空日期集合（如 `BYMONTH=2;BYMONTHDAY=30;UNTIL=...`）同步遍历至 9999 年导致 113 秒事件循环阻塞。
   - **全文检索与 Provider 端点单一事实来源（`AJ-02` / `AJ-04` / `AJ-05` / `AL-01`）**：`memory/search.ts` 改用单参数 `json_each` 固定深度反连接（`NOT EXISTS`），消除 1,000 层 SQLite 表达式树溢出；Provider 端点校验同时覆盖 `provider.api`、`provider.options.baseURL`、`models.<id>.options.baseURL` 与 `models.<id>.provider.api`，统一拒绝带 `?query` / `#fragment` / 凭据的路径型基址；Overlay `provider-form.ts` 与 `views.tsx` 复用 `providerConfiguredApi` 读取 `options.baseURL || api` 并在保存改址时清除过时 `options.baseURL`，彻底消除 UI 展示地址与实际请求路径分裂。
4. **正向契约测试与可见 Chromium 视觉验收**：
   - 非 UI 改动仅编写聚焦正向契约测试，禁止负向断言测试；
   - 严禁新增、修改或运行任何 UI 自动化测试（DOM/组件/Playwright 断言/快照基线）；
   - UI 改动必须通过独立端口 `18415` 启动真实服务与可见 Chromium（`headless: false`，Node.js Playwright），通过 `read_file` 人工逐张复核全部验证截图，结束后停止隔离进程并确认 `18415` 端口 `LISTENING = 0`。
5. **共享工作区并发安全**：严格跳过并行任务当前持有的全部脏文件（包括 `file/index.ts`、`session/inbox-replay.ts`、`engine/host-recovery.ts`、`components/ui/Dialog.tsx`、`i18n/*.json` 等）；严禁 `git reset`、`git clean`、`--no-verify`、rebase 或新建分支/工作树；结束前分 Phase A / B / C 精确提交、拉取合并 `origin/main` 并自动推送。

### 3. 四路 Astra 实机只读审计取证摘要

| 切片 | 审计范围与规模 | 隔离清理 | 确认缺陷与 Round 9 遗留项复核 |
|---|---|---|---|
| **Slice AI**（`18411`） | 688 次 HTTP、14 次 Bun、187 次 SQLite、13 次冷重启（[ai/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r10-astra/ai/report.md)） | `18411` 0 LISTENING | **9 项**（P1 × 1、P2 × 3、P3 × 5）：`AE-01`/`AE-03`/`AE-09`/`AE-10` 复现为 `AI-01`/`AI-02`/`AI-06`/`AI-07`；`AE-08`(`U-18`) 已在 HEAD 修复；`AI-03` 为并行脏树问题暂缓 |
| **Slice AJ**（`18412`） | 475 次 HTTP、20 次 CLI、67 次 Bun、59 次 SQLite、6 次冷重启（[aj/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r10-astra/aj/report.md)） | `18412` 0 LISTENING | **11 项**（P1 × 1、P2 × 4、P3 × 6）：含 P1 空日期集合 RRULE 113 秒事件循环阻塞（`AJ-01`）与长技术词检索 500（`AJ-02`） |
| **Slice AK**（`18413`） | 可见 Chromium 206 张截图（`en-US` 深色 + `zh-CN` 浅色，1440/1280/1024/410px，[ak/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r10-astra/ak/report.md)） | `18413` 0 LISTENING | **7 项**（P2 × 2、P3 × 5）：`AG-01`(`AB-04`)/`AA-05`/`AB-06` 复现为 `AK-01`/`AK-03`/`AK-04`；`AB-07` 布局规则已在 HEAD 修复 |
| **Slice AL**（`18414`） | 可见 Chromium 347 张截图，覆盖 19 设置页、7 右侧工具、11 渠道表单、90%/110%/125% 缩放（[al/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r10-astra/al/report.md)） | `18414` 0 LISTENING | **14 项**（P1 × 1、P2 × 8、P3 × 5）：含 P1 Provider 界面保存地址与实际请求路径分裂（`AL-01`） |

> 主 Agent 已通过 `read_file` 人工复核 12 张核心原始证据图：`ak/shots/{en-bad-tree,en-doc145,en-new-empty,en-side-ready,en-wide-return,en-long-tooltip}.png` 与 `al/shots/{zh-provider-commit,en125-general,e100-browser-280,z110-port-rejected,en125-browser,z125-methods}.png`。

---

## 本轮实施范围与分阶段计划（共 37 项零碰撞根治，4 项并行暂缓）

### Phase A：后端 / 调度 / 检索 / 会话 / 附件 / Provider / OpenAPI（17 项零碰撞修复）

| 编号 | 级别 | 涉及干净文件 | 根因修复设计 |
|---|---|---|---|
| `AJ-01` | P1 | `patches/rrule@2.8.1.patch`（同步更新本地 `node_modules/rrule/dist/{esm/iter/index.js,es5/rrule.js}`） | 在 `rrule` 唯一迭代器循环顶部新增 `periodFloor >= untilWallEnd.getTime()` 早停判定（兼容 `YEARLY` ISO 周、`MONTHLY`、`WEEKLY`、`DAILY` 与子日频次及 DST/EXDATE），空日期集合在 `< 1 ms` 返回 `null` |
| `AI-01` (`AE-01`) | P1 | `session/inbox.ts`、`session/inbox-admission.ts` | `SessionInbox.claim` 返回认领瞬间捕获的 `claimedWakeSeq`；`SessionInbox.returnClaim` 在 `reason === "failed_before_admission"` 时，于同一事务内仅当 `owner.generation === activeClaim.ownerGeneration` 且 `owner.inbox_wake_seq === claimedWakeSeq` 时调用 `acknowledgeWake`，杜绝失败唤醒无限重用，同时保留认领后新入队或显式恢复的新唤醒 |
| `AI-02` (`AE-03`) | P2 | `server/query-schema.ts`、`server/routes/session/lifecycle.ts`、`session/index.ts` | 导出统一非负安全整数 `SessionArchiveTimestamp = z.number().int().nonnegative()`，同时用于 `PATCH /session/{id}` 归档写入前置校验（先校验后取消）、`Session.setArchived` 与 `ArchiveDeleteQuery` / `ArchiveDeleteBody`（允许 `0` 并拒绝负数/小数/超安全整数） |
| `AI-04` | P2 | `question/index.ts`、`question/types.ts` | 在 `validateQuestions` 中要求单个问题的 `options` 具备唯一 `value`，杜绝重复选项值导致禁用项遮蔽唯一可用项而无法作答 |
| `AI-05` | P3 | `session/inbox.ts`、`server/routes/session/inbox.ts` | 抽出纯事务态判定 `canEnqueueMissionSessionInTransaction`，`capabilitiesForSessionInTransaction` 与 `POST /session/{id}/inbox` 共用同一 Mission 写入资格判定（草稿与未打开态准确投影 `enqueue: false`） |
| `AI-06` (`AE-09`) / `AI-07` (`AE-10`) / `AI-08` | P3 × 3 | `server/routes/attachment.ts` | `POST /attachment/directory-reference` 与 `POST /attachment` 400 响应声明共享 `BAD_REQUEST_SCHEMA` 并返回标准 `badRequestBody`；上传与字节读取补全 `*/*` 媒体声明；`GET /:projectID/:name` 与 `/reference` 在存在与权限校验后支持 RFC 9110 `If-None-Match: *` 返回 `304 Not Modified` 并声明 `304` 响应 |
| `AI-09` | P3 | `server/routes/question.ts` | `POST /question/{requestID}/reject` 复用与 `reply` 相同的 400 响应联合类型（包含 `Question.AnswerValidationError.Schema`） |
| `AJ-02` | P2 | `memory/search.ts` | 将多技术词精确匹配从嵌套 `AND (GLOB OR GLOB)` 改为单绑定参数 `NOT EXISTS (SELECT 1 FROM json_each(?) tp WHERE NOT (mc.content GLOB tp.value OR mf.title GLOB tp.value))`，固定 O(1) 表达式树深度彻底根治长查询 500 |
| `AJ-04` / `AJ-05` | P2 × 2 | `config/model-reference-validation.ts`、`provider/operations.ts` | 统一路径型 Provider 端点校验拒绝 `?query`、`#fragment` 与内嵌凭据；补全 `models.<id>.provider.api` 的同源校验；`discoverProviderModels` 拒绝带查询/片段的非法 `api` 基址以与流式请求路径完全一致 |
| `AJ-06` | P3 | `scheduler/automation/commands.ts` | 为 `AutomationTargetSchema` 项目数组添加 `uniqueItems` 元数据并在 `CreateAutomationBody` 通过 schema-visible 结构表达 `scope` 与 `executionMode` 及 `reasoningEffort` 依赖说明 |
| `AJ-07` | P3 | `server/routes/config.ts` | `PATCH /config` 的 400 响应使用 `badRequestOrNamedErrorResponse(..., "ProviderModelNotFoundError")` |
| `AJ-08` | P3 | `server/routes/provider.ts` | `POST /provider/discover-models` 的 400 响应声明 `z.union([BAD_REQUEST_SCHEMA, DiscoverProviderModelsResult])` |
| `AJ-09` | P3 | `file/contracts.ts` | 将 `CreateRequest` 收敛为可辨识联合：仅 `type: "file"` 允许 `content`，`type: "directory"` 严格拒绝 `content`（返回 400） |
| `AJ-10` | P3 | `server/routes/panel.ts`、`tool/memory.ts` | `POST /panel/knowledge/memory/search` 请求体与 `MemoryTool` 各动作分支使用 `.strict()`，拒绝静默丢弃未声明的 `tags`/`kind` 等字段 |

### Phase B：Overlay 界面与交互体验（20 项零碰撞修复，零修改脏 `i18n/*.json`）

| 编号 | 级别 | 涉及干净文件 | 根因修复设计 |
|---|---|---|---|
| `AL-01` | P1 | `services/provider-form.ts`、`components/settings/providers/views.tsx` | 新增并共用 `providerConfiguredApi(config)` 读取 `options.baseURL || api`；表单初始化与列表展示统一读此值；保存改址时写入 `next.api` 并清除过时 `next.options.baseURL`，彻底消除界面地址与实际请求路径分裂 |
| `AK-01` (`AG-01`/`AB-04`) | P2 | `components/FileEditorPane.document-preview.ts`、`components/FileEditorPane.body.tsx` | 区分无预览与非法 JSON 解析失败；非法 JSON 在 Tree 视图下显式展示错误反馈（复用现有 `rsi.qualify.invalid`），禁止回落渲染空白 Markdown 区域 |
| `AK-02` | P2 | `components/ArtifactSpaceInspector.tsx`、`styles/surfaces/artifact-space.css` | 保持顶部操作/关闭条固定可见，将可变长标题元数据与操作栏约束高度或并入滚动主体，保证正文渲染区始终保有最小可见高度且可顺畅滚动 |
| `AL-02` | P2 | `utils/config-sidebar-resizer.ts`、`components/ConfigDialogHost.tsx`、`styles/surfaces/settings.06-navigation-layout.css` | 侧栏宽度上限按实际设置容器可用宽度动态约束，并在超窄视口（如 410px @ 125%）自动收敛侧栏宽度与内容区最小内边距，防止内容区塌缩成单字符竖列或被推出视口 |
| `AL-03` | P2 | `styles/surfaces/inspector.02-browser-preview.css`、`styles/surfaces/inspector.05.01-browser.css` | 在窄容器（如 280px 或 125% 350px 停靠栏）将浏览器工具栏切换为双行布局（导航 + 模式条一行、地址栏独占整行），保护地址输入框完整可编辑宽度且无重叠 |
| `AL-04` | P2 | `components/settings/ChannelsPanel.controller.tsx`、`components/settings/ChannelsPanel.tsx` | 保存失败或字段错误时将错误摘要滚动入视口，并将数值端口范围错误在提交前/拒绝后映射至对应输入框、标记 `aria-invalid` 并滚动聚焦 |
| `AL-05` | P2 | `components/settings/expert-squad/catalog-reads.ts`、`components/settings/expert-squad/actions.ts` | 切换至另一专家团前检测当前未保存配置草稿，弹出复用现有本地化确认对话框决定留守或明确放弃，不再静默清空 |
| `AL-06` / `AL-13` | P2 + P3 | `app/layout.ts`、`styles/surfaces/workspace.04-dock-foundation.css`、`styles/surfaces/workspace.01-foundation.css` | 读取真实分隔条宽度替代 `--oc-border-width`，使 `aria-valuemax` 与实际可达最大宽度完全一致；当工作区宽度不足以同时容纳双栏最小宽度时，停靠栏自动切换为单栏全宽呈现，消除 30px 残条 |
| `AL-07` | P2 | `components/settings/providers/provider-connections.ts` | 单次 `handleAuth` 捕获发起按钮元素，在多步弹窗及 `authing` 忙态结束后若仍在当前范围且焦点落至 `BODY`，恢复焦点回发起的 `Connect` 按钮 |
| `AL-08` | P2 | `components/settings/memory-context/GlobalPreferencesSection.tsx` | 新增快捷偏好后焦点返回输入框；删除快捷偏好后焦点移至相邻存活条目删除按钮或回落至输入框，不再落回 `BODY` |
| `AL-09` | P2 | `components/settings/skill-market/mcp-controller.ts`、`components/settings/skill-market/mcp-add-draft.ts`、`components/settings/skill-market/McpServers.tsx` | 新增/保存 MCP 连接关闭表单后，按项目与服务名定位已提交行的 `Edit` 按钮（或添加按钮）恢复焦点，不再落回 `BODY` |
| `AK-03` (`AA-05`) | P3 | `components/mission-create-model.tsx`、`components/MissionCreateDialog.tsx` | 区分“未选择项目（无可用项目）”与“草稿指向失效项目路径”：无项目时复用 `about.rt_tasks_no_project` 且仅展示一处提示，隐藏空 `Model:` 行 |
| `AK-04` (`AB-06`) / `AK-05` | P3 × 2 | `components/SideChatPanel.session.tsx`、`components/SideChatPanel.tsx` | 新建尚无侧聊轮次的线程在无已存位置时锚定顶部（`top: 0`）展示完整欢迎标题，待首轮侧聊到来再启用贴底跟随；确认删除侧聊后将焦点恢复至侧聊选择器或新建侧聊按钮 |
| `AK-06` | P3 | `components/settings/scheduled-automations/controller.ts`、`views.tsx`、`reads.ts` | 编辑取消返回详情页时，按动作标识（如 `"edit"`）解析详情页重新挂载后的 `refs.detailEditButton`，而非因旧节点卸载退回 `Back` 按钮 |
| `AK-07` | P3 | `styles/surfaces/work-ledger.css` | 移除 `[data-ui="work-row-summary-tooltip"]` 标题单行截断，采用与项目浮层一致的自动换行布局 |
| `AL-10` | P3 | `components/settings/providers/provider-connections.ts` | 内置认证方式选择器去除英文操作说明与中文提示的重复拼接（例如将 `Manually enter API Key` 直接本地化映射至现有 `llm.auth_type_api`），区分浏览器与无头模式 |
| `AL-12` | P3 | `components/settings/AppearancePanel.tsx` | 当有效缩放为非预设值（如 `125%`）时在缩放控件旁明确展示当前百分比（`formatPercent(Math.round(zoom * 100), 0)`） |
| `AL-14` | P3 | `styles/surfaces/inspector.07-search-terminal.css` | 在窄工具容器下允许 `.workspace-search-panel__meta` 换行且不再截断结果总数，保持完整命中统计可见 |

### 并行任务暂缓项（严格避让，不触碰脏文件）
- `AI-03`（仅存在于并行脏文件 `engine/host-recovery.ts` 与 `session/inbox-replay.ts`）、`AJ-03`（需改并行脏文件 `file/index.ts`）、`AJ-11`（需改并行脏文件 `file/index.ts`）、`AL-11`（需新增内置 `browser-use` 技能中文说明至并行脏文件 `i18n/*.json`）。

---

## 验证结果与交付记录

### 1. Phase A 后端与契约验证（提交 `ac4107b25`，24 文件）
- **新增正向契约测试** `bun test --cwd packages/opencorvus test/harness-round10-ai-aj-astra-remediation.test.ts --timeout 30000`：**6 pass / 0 fail**（44 assertions，14.42 s；含 `AJ-01` `BYMONTH=2;BYMONTHDAY=30;UNTIL=...` 实测 `30.83 ms` 对比修复前 `113 s`、含 `AI-01` 失败认领不重复唤醒、含 `AI-02` 归档时间戳 `0` 与非法值校验、含 `AI-04`/`AI-05`/`AI-06..09`/`AJ-02`/`AJ-04..10`）。
- **回归契约测试**：
  - `bun test --cwd packages/opencorvus ./test/server/archive-control-identity.test.ts --timeout 30000`：**10 pass / 0 fail**（67 assertions）
  - `bun test --cwd packages/opencorvus ./test/server/attachment-download.test.ts --timeout 30000`：**8 pass / 0 fail**（184 assertions，已同步 `AI-06` 规范 `badRequestBody` 契约）
  - `scheduler-recurrence-contract.test.ts`、`attachment-reference.test.ts`、`attachment-upload.test.ts`、`attachment-response-media.test.ts`、`memory/search-filter-order.test.ts`、`memory/search-ranking.test.ts`、`question-answer-format.test.ts`：全部通过。
- **拓扑与类型检查**：
  - `bun run check:module-topology`：通过（2,063 模块，0 静态环）
  - `bun run check:package-topology`：通过（10 个工作区包）
  - `bun run --cwd packages/opencorvus check:control-lease-owners`：通过（21 个 lease owner，23 个 acquire 站点）
  - `bun run --cwd packages/opencorvus typecheck`：通过（exit 0）

### 2. Phase B 界面构建与端口 `18415` 可见 Chromium 实机视觉验收（提交 `a56aae5a8`，32 文件）
- **静态构建与纯函数单元测试**：
  - `bun run --cwd packages/overlay check:i18n`：通过（2 语言，5,937 顶层键，零修改并行脏 `i18n/*.json`）
  - `bun run --cwd packages/overlay check:css-tokens`：通过（15,037 引用，138 样式表，904 TS/TSX 文件）
  - `bun run --cwd packages/overlay typecheck`：通过（exit 0）
  - `bun run --cwd packages/overlay build`：通过（`main-C89O3ySY.js` + `check:renderer-surface` 通过）
  - `bun test --cwd packages/overlay test/provider-form.test.ts test/slices-op-astra-coherence.test.ts`：**84 pass / 0 fail**（167 assertions）
- **可见 Chromium（`headless: false`，Node.js Playwright）端口 `18415` 20/20 项实机交互与人工逐图 `read_file` 视觉复核**（截图留存于本次会话 scratch 目录 `r10-verify/shots/`）：
  - `AL-01`（`02-al01-provider-saved.png`）：初始读取 `options.baseURL` 展示 `http://127.0.0.1:18415/local-only/v1`；表单改址并保存为 `/regional/v2` 后，UI 行显示 `API: http://127.0.0.1:18415/regional/v2`，`GET /provider` 模型请求地址投影为 `/regional/v2`，`GET /config` 写入 `api` 并清除过时 `options.baseURL`。
  - `AK-01`（`09-ak01-bad-json-tree.png`）：非法 `bad.json` 在 Tree 视图下显式呈现 `Enter valid JSON.` 与 `Details >`，不再回落空白 Markdown。
  - `AK-02`（`14-ak02-doc145-inspector.png`、`14b-ak02-doc145-scrolled.png`）：1024×700 下 142 字符中英双语标题文档检验器顶部 `.artifact-space-inspector__window-bar` 固定置顶（`barTop: 239`, `barHeight: 41`, `barPinnedOnScroll: true`），主体平滑滚动（`scrollTop: 0 -> 116.7`），预览区保持 `240px` 可读高度。
  - `AK-03`（`00-ak03-mission-create-empty.png`）：无项目时仅单处提示 `No project selected` 并隐藏空 `Model:` 行。
  - `AK-04` / `AK-05`（`13-ak04-sidechat-new-top.png`、`13b-ak05-sidechat-delete-focus.png`）：新建侧聊 `scrollTop: 0` 完整呈现顶部介绍；删除确认后焦点精确回到 `Choose a side chat` 选择器（不再落回 `BODY`）。
  - `AK-06`（`03-ak06-schedule-edit-cancel.png`）：定时任务编辑取消后焦点精确回到详情页重挂后的 `Edit` 按钮。
  - `AK-07`（`01-ak07-long-task-tooltip.png`）：超长任务标题悬浮提示多行自动换行完整展示（`height: 149px`）。
  - `AL-02`（`08-al02-settings-410-125.png`）：410×720 @ 125% 缩放下设置侧栏自动收敛至 `140px`（`End` 上限收敛 `152px`），内容区保持 `255px` 且操作行完整纵排无竖字塌缩。
  - `AL-03`（`11-al03-browser-280.png`）：280px 窄停靠栏浏览器工具栏切换双行布局，地址输入框保留 `268px` 全宽。
  - `AL-04`（`17-al04-feishu-port-error.png`）：410×720 飞书 `webhookPort = 99999` 拒绝后高亮并聚焦端口框（`aria-invalid="true"`），紧邻显示字段报错并在保存按钮上方滚入错误摘要。
  - `AL-05`（`06-al05-squad-unsaved-guard.png`）：专家团切换前拦截未保存配置并弹出确认对话框，取消保留原草稿。
  - `AL-06` / `AL-13`（`12-al06-dock-410-compact.png`）：410×720 停靠栏切换单栏全宽（`394px`，消除 30px 残条）；`#rightDockResizer` `Home` 键下 `aria-valuemax === aria-valuenow === actual`（`507px`）。
  - `AL-07` / `AL-10`（`16-al07-auth-escape-focus.png`、`15-al10-openai-methods-zh.png`）：多步认证弹窗 `Escape` 取消后焦点返回原 `连接` 按钮；中文认证方式列表消除重复英中文拼接。
  - `AL-08`（`04-al08-memory-note-focus.png`）：记忆快捷偏好新增后回焦输入框、删除后焦点移至存活条目删除按钮。
  - `AL-09`（`05-al09-mcp-save-focus.png`）：MCP 连接保存关闭表单后焦点精准落回对应服务行的 `Edit` 按钮。
  - `AL-12`（`07-al12-scale-125-badge.png`）：非预设 `125%` 缩放时在缩放控件旁展示 `125%` 徽章。
  - `AL-14`（`10-al14-search-280.png`）：280px 窄停靠栏全局搜索完整换行展示 `9 matches in 3 files`（`cw: 98, sw: 98`, 无截断）。
- **隔离端口与清理核验**：`PORT_18411_LISTENING=0`、`PORT_18412_LISTENING=0`、`PORT_18413_LISTENING=0`、`PORT_18414_LISTENING=0`、`PORT_18415_LISTENING=0`。

### 3. 并行暂缓项（4 项，未触碰脏文件）
- `AI-03`（并行脏文件 `engine/host-recovery.ts`、`session/inbox-replay.ts`）
- `AJ-03`、`AJ-11`（并行脏文件 `file/index.ts`）
- `AL-11`（并行脏文件 `packages/overlay/src/i18n/*.json`）
