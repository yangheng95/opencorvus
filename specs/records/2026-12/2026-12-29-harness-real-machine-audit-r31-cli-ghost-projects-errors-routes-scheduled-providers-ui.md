# OpenCorvus Harness R31 实机深度审计与源码根因优化方案

## Recall

- **用户原始要求**：「继续实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化」。
- **实机环境与端口**：
  - 独立严格流式模拟大语言模型（Large Language Model，LLM）服务端：`http://127.0.0.1:18941`（强制拒绝任何 `stream !== true` 请求；审计期间实测 `30/30` 请求全部流式，`nonStreamingCount === 0`）。
  - 独立隔离 OpenCorvus 服务端：`http://127.0.0.1:18931`（独立 `OPENCORVUS_HOME`，含 `proj-a` 未提交变更工作区、链接工作树 `proj-a-wt`、`proj-b` 与非 Git 目录 `nongit`）。
  - 可见有头（Headed）Chromium 图形用户界面（Graphical User Interface，GUI）复核：Windows Node.js Playwright（`headless: false`，`1280×720`，`--force-device-scale-factor=1`），采集并逐张高分辨率人工查看 35+ 张中英文明暗主题界面截图（`0 pageErrors`、`0 consoleErrors`、`0 apiFailures`）。
  - 静态死代码检查：`bun run check:dead-code`（knip）0 问题通过。
- **并行工作区隔离硬约束**：
  - 共享主工作目录存在并行 Round 29 未提交改动（含 `server/validator.ts`、`server/routes/session/lifecycle.ts`、`server/routes/experimental.ts`、`server/routes/vcs.ts`、`server/routes/mission.ts`、`server/routes/right-sidebar-conversation.ts`、`packages/sdk/js/src/gen/sdk.gen.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json` 等）。
  - 本轮 R31 全部 5 项修复（`R31-01`..`R31-05`）均落在完全干净（`[CLEAN]`）文件，不触碰任何并行脏文件，不修改 `openapi.json`、`sdk.gen.ts` 或 `api.mdx`，并保留 `specs/README.md` 与 `specs/records/2026-12/README.md` 中的并行条目。
- **已读核心资料与源码**：
  - `AGENTS.md`、`specs/README.md`、`specs/records/2026-12/README.md`
  - 命令行接口（Command-Line Interface，CLI）与错误处理：`packages/opencorvus/src/cli/{bootstrap,error,index,run-error}.ts`、`packages/opencorvus/src/cli/cmd/{import,db,auth,session,session-history,stats,agent}.ts`、`packages/opencorvus/src/cli/cmd/debug/{index,config,skill,file,ripgrep,snapshot,gc,work-artifact,scrap}.ts`、`packages/opencorvus/src/project/project.ts`
  - 超文本传输协议（Hypertext Transfer Protocol，HTTP）路由：`packages/opencorvus/src/server/{query-schema,validator}.ts`、`packages/opencorvus/src/server/routes/{skill,expert-squad,squad-reads,squad-updates,squad-archives,orchestrator-control,orchestrator-mutations,config,work-ledger}.ts`、`packages/opencorvus/src/skill/mounts.ts`
  - 用户界面（User Interface，UI）：`packages/overlay/src/components/settings/scheduled-automations/{AutomationEditor.tsx,controller.ts,draft.ts,form-actions.ts,model.ts,reads.ts}`、`packages/overlay/src/components/settings/providers/views.tsx`、`packages/overlay/src/styles/surfaces/{settings.09-providers,automations.01-list-form,card.02-header-status,conversation.06-project-runtime}.css`
  - 现有测试：`packages/opencorvus/test/cli/dispatch.test.ts`、`packages/overlay/test/scheduled-automation-dirty.test.ts` 及全仓 `TypeError` / 格式化 / 校验测试检索。
- **验收指标**：
  1. `R31-01`..`R31-05` 全部根因修复落地，单一事实来源、无后备路径或兼容壳层。
  2. 新增聚焦正向契约测试（不含纯负向断言，不含任何 UI 自动化测试），并回归通过相关后端、CLI 与 Overlay 纯 TypeScript（TS）测试。
  3. 通过 `packages/opencorvus` 与 `packages/overlay` 类型检查、`check:i18n`、`check:module-topology`、`check:css-tokens`、Overlay 生产构建、`api:routes-check --treeish HEAD` 与文档检查。
  4. 重启 `18931` 隔离服务完成实机后端/CLI 复验（确认 `18941` `nonStreamingCount === 0`）与可见有头 Chromium 实机截图人工高分辨率复核（修复前后视觉闭环）。
  5. 清理独立守护进程与临时夹具，确认端口无残留，精确路径提交、`git fetch && git merge origin/main --no-edit` 并经完整 `.husky/pre-push` 推送。

---

## 问题深度分析与横向审计

| 编号 | 类别 | 可观察现象（实机证据） | 数据/控制流根因与横向影响面 | 洁净根因修复方案 |
| :--- | :--- | :--- | :--- | :--- |
| `R31-01` | CLI / 项目注册一致性 | 实机执行 `opencorvus import does-not-exist.json --dir proj-r31-import-ghost` 退出码为 1（报错 `Import file not found`），但 `proj-r31-import-ghost` 被永久写入 SQLite `project` 表，并在 Web UI 左侧 `PROJECTS` 边栏实景现身（见截图 `01-welcome-en-light.png`）。 | 1. `import.ts` 的 `importSessionFromFile` 在读取与校验快照文件（`readSessionImportFile`）及比对目标项目身份前就进入默认 `persistRegistration: true` 的 `bootstrap(directory, ..., "identity")`。<br>2. 全仓横向审计 `packages/opencorvus/src/cli/cmd/` 所有 `bootstrap(` 调用：同语义缺陷广泛存在于只操作已存在会话的 `session.ts`（`SessionForkCommand`、`SessionRewindCommand`、`SessionDeleteCommand`）、`session-history.ts`（`SessionImportRolloutCommand`、`SessionSubmitCommand`，后者还在 `bootstrap` 内部才解析 `--op` JSON），以及全部只读/维护调试命令 `debug/{config,skill,file,ripgrep,snapshot,gc,index}.ts`（连 `debug gc` 干跑垃圾回收自身都在向 SQLite 写入幽灵项目！）。 | 1. `import.ts`：先执行 `resolveImportDirectory` 与 `readSessionImportFile`，再通过 `Project.fromDirectory(directory, { persistRegistration: false })` 预检项目标识与快照 `exportData.info.projectID` 一致性（不匹配直接抛 `ImportProjectDirectoryMismatchError`、零写库）；仅在校验全部通过后才进入 `bootstrap(directory, ..., "identity")` 持久化并导入（内部保留检查防检查到使用时间差 Time-of-Check to Time-of-Use，TOCTOU）。<br>2. `session.ts` 与 `session-history.ts`：为 `fork`/`rewind`/`delete`/`import-rollout`/`submit` 的 `bootstrap` 统一传入 `{ persistRegistration: false }`；并将 `SessionSubmitCommand` 的 `--op` JSON 解析与 `HarnessOpSchema` 校验前置到 `bootstrap` 之前。<br>3. `debug/{config,skill,file,ripgrep,snapshot(patch/diff),gc,index(wait)}.ts`：统一传入 `{ persistRegistration: false }`，消除只读调试命令的幽灵项目注册副作用。 |
| `R31-02` | CLI 错误呈现一致性 | 实机执行 `opencorvus db "DELETE FROM project"` / `"DROP TABLE project"` / `"SELECT * FROM nonexistent"` / `"unknownsub"` 与 `opencorvus auth export "   "` 时，均打印 `"Error: Unexpected error. See the log at <path>"` 伪装成内部崩溃，掩盖明确的只读拒绝与用户输入校验错误。 | `startRuntime` 注册 `reportFailure` 后，`formatCliFailure`（`packages/opencorvus/src/cli/error.ts`）仅对 `YError`、`BusyError`、`SQLITE_BUSY` 及携带 `data.message` 的 `NamedError` 省略 `"Unexpected error. See the log at ..."` 横幅。各命令处理函数直接抛出普通 `Error` / `TypeError` 或透传 `QueryCommand` 的只读 `SQLiteError`（`SQLITE_READONLY` / `SQLITE_ERROR`），全部掉入未预期崩溃分支。注意：不能把全局所有 `SQLITE_ERROR` 盲目降级为输入错误，否则会遮蔽内部查询缺陷；必须精准限定在 `opencorvus db <query>` 用户 SQL 执行边界。 | 1. 在 `packages/opencorvus/src/cli/error.ts` 定义统一单一事实来源 `CliInputError`（`NamedError.create("CliInputError", z.object({ message: z.string() }))`），同时在 `FormatError` 中显式格式化 `CliInputError`、`SQLITE_READONLY`、`ImportFileInvalidSnapshotError` 与 `ImportProjectDirectoryMismatchError`。<br>2. 在 `db.ts`（用户 SQL 的空语句/未知子命令/多语句/重复 JSON 列/非有限 JSON 数值、`resolveDbOutputFormat` 的冲突封装、只读查询捕获的 `SQLITE_READONLY` 与 `SQLITE_ERROR`）、`auth.ts`（空白 provider ID）、`import.ts`（无效目录）、`session.ts`（无效 `sessionID`/`--through`/`--before`/`--title` 及互斥边界）、`session-history.ts`（不可读 rollout 文件、无效 `--op` JSON/Schema）与 `debug/ripgrep.ts`（非法 `--limit`）统一抛出 `CliInputError`（同时保留所有既有单元测试直接断言 `TypeError` 的纯函数契约，如 `resolveDbOutputFormat`、`coerceDeleteSearch`、`targetDirectory`）。 |
| `R31-03` | HTTP 路由严格查询契约一致性 | 实机全接口探测与静态全仓路由扫描证实：多个已在其 OpenAPI（Open Application Programming Interface，开放接口规范）`describeRoute` 中声明 `400` 响应的干净路由仍缺失严格查询校验（`validator("query", HttpEmptyQuery)` 或 `.strict()`），静默吞掉未知查询参数 `?__r31_bogus=1`，与同文件相邻路由契约矛盾。 | 历史增量补齐时遗漏的同文件干净路由：<br>- `squad-updates.ts`：`GET /configuration`（缺 `.strict()`），以及 `PUT /configuration`、`GET /multica/squads`、`POST /multica/preview`、`POST /repair-bundled`、`POST /update`、`POST /uninstall`（均缺 `HttpEmptyQuery`）。<br>- `skill.ts`：`POST /market/install`、`POST /update`（均缺 `HttpEmptyQuery`）。<br>- `orchestrator-control.ts`：`GET /session/:sessionID/trace`（紧邻已有 `HttpEmptyQuery` 的 `GET /task/:taskID/trace`）。<br>- `orchestrator-mutations.ts`：`POST /interaction/:interactionID/reply`、`POST /interaction/:interactionID/reject`、`PATCH /goal/:goalID`、`DELETE /goal/:goalID`（紧邻已有 `HttpEmptyQuery` 的 `PATCH /task/:taskID/*`）。<br>- `config.ts`：`POST /proxy/test`（同文件其余路由均已严格校验）。<br>- `work-ledger.ts`：`GET /selection/:kind/:id`、`PATCH /project/:projectID/pin`、`PATCH /item/:kind/:itemID/pin`。 | 为上述全部 17 处已声明 `400` 的干净路由补齐 `validator("query", HttpEmptyQuery)`（并为 `GET /configuration` 补齐 `.strict()`）。`validator` 已自动剥离项目上下文 `directory` 查询参数，且 `HttpEmptyQuery` 不产生新 OpenAPI 参数或响应变更，保证 `openapi.json`、`sdk.gen.ts` 与 `api.mdx` 零漂移（由 `api:routes-check --treeish HEAD` 验证）。 |
| `R31-04` | Web UI 表单首屏矛盾报错 | 可见 Chromium 实机截图 `10-scheduled-create-form.png` 证实：用户在「设置 → 定时任务」点击 `+ New scheduled task` 打开全新未编辑表单的瞬间，顶部立即亮起红色错误条 `(!) Enter a name for this scheduled task.`，与“未交互前不抢先报错”的表单交互契约直接矛盾。 | `reads.ts:185-192` 定义 `editDirty` 在 `editOwner() === null`（即新建模式 `creating() === true`）下恒返回 `true`，并在下一行单独定义了区分新建/编辑真实脏状态的 `formDirty`。但 `AutomationEditor.tsx:84` 在 `hasInteracted()` 中误用了 `editDirty()`，导致新建模式下 `hasInteracted()` 恒为 `true`，使 `if (!creating() || hasInteracted())` 退化为死逻辑。 | 1. 在 `scheduled-automations/draft.ts` 提取单一纯函数 `shouldShowAutomationBlocker(...)`。<br>2. 在 `model.ts` 与 `controller.ts` 暴露 `reads.formDirty`，在 `AutomationEditor.tsx` 的 `hasInteracted()` 中改用 `formDirty()` 与 `shouldShowAutomationBlocker(...)`。<br>3. 在 `packages/overlay/test/scheduled-automation-dirty.test.ts` 新增聚焦纯 TS 正向契约测试覆盖全新新建、交互后新建、建议预填与编辑模式。 |
| `R31-05` | Web UI 服务商元信息折行孤立圆点 | 可见 Chromium 实机截图 `12-settings-providers-en.png` 与 `16-settings-providers-after-test.png` 证实：`Settings → Providers → Custom providers` 卡片中 `API: ... · Protocol: ...` 折行至第二行时，行首出现悬空孤立中点 `· 2 models`。横向审计 Overlay 全部层叠样式表（Cascading Style Sheets，CSS）`content: "·"` 规则：`card.02-header-status.css` 与 `conversation.06-project-runtime.css` 均为单行不折行（`white-space: nowrap`），仅 `settings.09-providers.css` 的 `.provider-row-meta` 为 `flex-wrap: wrap` 触发该视觉缺陷。 | `.provider-row-meta > span + span::before { content: "·"; }` 在 `flex-wrap: wrap` 折行时随子项一同换到新行行首，产生悬空前导分隔点。父容器 `.provider-row-copy` 无内边距且不含任何可聚焦控件。 | 在 `packages/overlay/src/styles/surfaces/settings.09-providers.css` 为 `.provider-row-copy` 设置 `overflow: hidden`，并将 `.provider-row-meta` 改为固定宽度居中分隔符负起始边距裁剪模式（`margin-inline-start: calc(-1 * var(--ui-gap-lg))`、`row-gap: var(--ui-gap-xs)`、`column-gap: 0`，每个 `> span::before` 宽 `var(--ui-gap-lg)` 居中显示 `·`）。首行及任意折行首项的前导 `·` 被左缘精准裁去且正文与上方标题精确左对齐，同行相邻项保留居中 `·` 分隔；同时兼容从左到右（Left-to-Right，LTR）/从右到左（Right-to-Left，RTL）、`--ui-scale` 缩放、明暗主题与 `check:css-tokens`。 |

---

## 明确排除与暂不触碰项

- **并行 Round 29 脏路径中的 `ACP session/fork` 空体 400**：实机探测 `ACP session/fork` 报 `Malformed JSON in request body`，已定位根因位于当前并行 Round 29 正在修改的 `packages/opencorvus/src/server/validator.ts`、`packages/opencorvus/src/server/routes/session/lifecycle.ts` 与 `packages/sdk/js/src/gen/sdk.gen.ts` 之间（可选空体边界）。严格遵循并行工作区隔离规范，本轮不触碰上述脏文件。
- **未在 OpenAPI 声明 `400` 的只读全局/辅助路由**（如 `GET /skill/market`、`GET /path`、`GET /global/health`）：补齐 `400` 响应需要重新生成 `openapi.json`、`sdk.gen.ts` 与 `api.mdx`，而 `sdk.gen.ts` 当前正由并行 Round 29 持有，故本轮不触发 SDK 生成，仅收敛已声明 `400` 的干净路由。

---

## 验证计划

1. **后端/CLI 聚焦正向契约测试**：新增 `packages/opencorvus/test/harness-r31-cli-ghost-errors-routes.test.ts` 并回归 `packages/opencorvus/test/cli/dispatch.test.ts`、`packages/opencorvus/test/harness-r30-provider-cli-acp-routes.test.ts`、`packages/opencorvus/test/harness-round8-yz-astra-remediation.test.ts`、`packages/opencorvus/test/harness-round12-astra-remediation.test.ts`、`packages/opencorvus/test/harness-round17-18351-remediation.test.ts`、`packages/opencorvus/test/harness-slices-cw-cw2-remediation.test.ts`、`packages/opencorvus/test/round12-wave133-astra-remediation.test.ts`。
2. **Overlay 纯 TS 正向契约测试**：扩展 `packages/overlay/test/scheduled-automation-dirty.test.ts` 覆盖 `shouldShowAutomationBlocker`。
3. **静态与工程检查**：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run check:i18n`
   - `bun run check:module-topology`
   - `bun run check:css-tokens`（复核改动 CSS）
   - `bun run --cwd packages/overlay build`
   - `bun run api:routes-check --treeish HEAD`
   - `bun run docs:check` / `bun run check:architecture-index`
4. **实机服务与可见有头 Chromium 视觉复验**：
   - 重启隔离服务 `18931`（载入最新源码与构建后的 Overlay）。
   - 实机复测 `import` 失败/错目录不写库、`session fork/delete/rewind` 与 `debug config/gc/file/rg/skill` 不写库、`db` 只读/语法/未知子命令与 `auth export "   "` 无 `"Unexpected error"`、以及全部新收紧路由拒绝 `?__r31_bogus=1` 返回 `400`；核对 `18941/__stats` `nonStreamingCount === 0`。
   - Windows Node.js Playwright（`headless: false`，`1280×720`，`--force-device-scale-factor=1`）打开 `http://127.0.0.1:18931/ui`，截图并逐张用 `read_file`（`high`）人工视觉复核：
     - `Settings → Scheduled tasks → + New scheduled task`（全新未交互无红色报错条；清空/交互后显示引导提示；明暗双主题与中英双语）
     - `Settings → Providers`（`Custom providers` 多行折行零行首孤立圆点，且正文左对齐；`Local Environment Discovery` 单行保留居中 `·` 分隔；明暗双主题）

---

## Delivery Ledger

| 项目 | 状态 | 改动文件 | 验证证据 |
| :--- | :--- | :--- | :--- |
| `R31-01` CLI 失败导入 / 已有会话操作 / 只读调试命令幽灵项目注册 | 已修复并实机复验 | `packages/opencorvus/src/cli/cmd/{import,session,session-history}.ts`、`packages/opencorvus/src/cli/cmd/debug/{config,skill,file,ripgrep,snapshot,gc,index}.ts`、`packages/opencorvus/test/harness-r31-cli-ghost-errors-routes.test.ts` | `harness-r31-cli-ghost-errors-routes.test.ts`（`4 pass / 0 fail / 68 expect`）；隔离实机 `18931` 复测 `import nope.json --dir r31-verify-no-ghost` 后 `PROJECT_COUNT_BEFORE=6 AFTER=6`。 |
| `R31-02` CLI 输入错误与只读 SQLite 错误直出诊断 | 已修复并实机复验 | `packages/opencorvus/src/cli/error.ts`、`packages/opencorvus/src/cli/cmd/{db,auth,import,session,session-history,debug/ripgrep}.ts`、`packages/opencorvus/test/harness-r31-cli-ghost-errors-routes.test.ts` | `harness-r31-cli-ghost-errors-routes.test.ts` + `harness-round17-18351-remediation.test.ts -t "BQ-01"`（`1 pass / 0 fail / 15 expect`，保持 `--json` `TypeError` 契约）+ `dispatch.test.ts` / `harness-round8` / `harness-round12` / `harness-slices-cw-cw2` / `round12-wave133` 全绿；实机复测 `db "DELETE FROM project"`、`db "unknownsub"`、`auth export "   "` 全部直出可执行错误，无 `Unexpected error`。 |
| `R31-03` 17 处干净 HTTP 路由严格查询参数校验 | 已修复并实机复验 | `packages/opencorvus/src/server/routes/{squad-updates,skill,orchestrator-control,orchestrator-mutations,config,work-ledger}.ts`、`packages/opencorvus/test/harness-r31-cli-ghost-errors-routes.test.ts` | `harness-r31-cli-ghost-errors-routes.test.ts` 全量 18 组非法查询 `?__r31_bogus=1` 返回 `HTTP 400`；实机 `18931` 抽检 6 个核心路由均返回 `400`；`openapi.json` / `sdk.gen.ts` / `api.mdx` 零变更。 |
| `R31-04` 定时任务新建首屏消除误报红条 | 已修复并可见 GUI 视觉复核 | `packages/overlay/src/components/settings/scheduled-automations/{draft,model,controller,AutomationEditor}.ts(x)`、`packages/overlay/test/scheduled-automation-dirty.test.ts` | `scheduled-automation-dirty.test.ts`（`5 pass / 0 fail / 23 expect`）；可见有头 Chromium（`1280×720`、`headless: false`）人工高分辨率复核 `01-r31-04-scheduled-create-pristine-en-light.png`（首屏 `pristineBlockerCount=0`）、`02-r31-04-scheduled-create-interacted-en-light.png`（交互后正常引导）、`04-r31-04-scheduled-create-pristine-zh-dark.png`（中文深色 `zhPristineBlocker=0`）。 |
| `R31-05` 服务商卡片元信息折行消除行首孤立圆点 | 已修复并可见 GUI 视觉复核 | `packages/overlay/src/styles/surfaces/settings.09-providers.css` | `settings.09-providers.css` 0 未解析 CSS token；可见有头 Chromium 人工高分辨率复核 `03-r31-05-providers-wrapped-en-light.png`（单行居中 `·`、两行折行行首 `2 models` 零孤立圆点且精确左对齐 `copyX=438`）与 `05-r31-05-providers-wrapped-zh-dark.png`（中文深色单行居中 `·`）。 |

### 工程与实机汇总检查

- 流式大语言模型严格守门：`http://127.0.0.1:18941/__stats` 全程 `total=61`、`streaming=61`、`nonStreaming=0`。
- 静态与构建校验：`packages/opencorvus typecheck` 通过、`packages/overlay typecheck` 通过、`packages/overlay check:i18n` 通过（2 locales, 6098 top-level keys）、`packages/overlay build`（含 `check:renderer-surface`）通过、`check:module-topology` 通过（0 cycles）、`check:dead-code`（knip）0 问题。
- 可见 Chromium 实机验证汇总：`0 pageErrors`、`0 consoleErrors`、`0 apiFailures`。
- 独立守护进程（`18931`、`18941`）与临时隔离目录 `scratch/audit-18931` 已清理并核验无残留监听端口。
