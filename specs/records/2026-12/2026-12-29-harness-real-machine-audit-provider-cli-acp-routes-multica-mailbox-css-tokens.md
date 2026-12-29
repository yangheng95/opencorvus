# OpenCorvus Harness 实机深度审计（Provider Removal Ghost Config & False Residue / Read-Only CLI Ghost Project Registration / CLI Config `set null` & `--global` Isolation / ACP Base-Model Variant Clearing / Strict Query Validation on Clean Routes / CLI Export Description / Multica Import Effective Model Resolution / Mailbox Expanded Spacing & `"host"` Localization & Unresolved CSS Design Tokens）与源码优化方案

> **日期**：2026-12-29（Asia/Shanghai）
> **隔离实机审计端口**：OpenCorvus 服务端 `18911` · 本地严格流式模拟大语言模型（Large Language Model，LLM）服务端 `18921`（累计 34/34 全流式调用，`nonStreamingCount = 0`）
> **基线提交**：`0ec2c9fda`（共享工作区严守零脏文件碰撞，与并行 Round 29 波次 `18851–18865` 路径 100% 物理互斥）

---

## 一、Recall（原始需求、验收指标、硬约束、已读资料与全仓检索）

### 1. 用户原始要求
- 继续实机测试 OpenCorvus harness（运行框架）中的**破碎感**、**矛盾感**与任何**历史债**，并根据调查与知识直接对源码进行单事实来源根因优化。

### 2. 实机审计覆盖与证据摘要
- **隔离后端与流式模型验证**：独立 `OPENCORVUS_HOME` 与独立 Git 仓库（`proj-a`、`proj-b`、链接工作树 `proj-a-wt`、非 Git 目录 `nongit`），在 `http://127.0.0.1:18911` 运行真实 OpenCorvus 服务端、在 `http://127.0.0.1:18921` 运行拒绝非流式请求的严格流式模拟模型端点（34/34 全流式、`nonStreamingCount = 0`）。
- **实机探测范围**：
  - OpenAPI（OpenAPI Specification，开放应用程序接口规范）429 条路径全量读取与未知查询参数扫描、非 JSON（JavaScript Object Notation）`Content-Type: text/plain` 载荷扫描、任务预检（preflight）磁盘副作用验证、Provider 删除实机验证、Session 实时流式工具调用与中止、QuickNote、Mailbox、WorkLedger、Artifact Space、PTY（Pseudo-Terminal，伪终端）、Panel、Gateway、Channel、MCP（Model Context Protocol，模型上下文协议）、Skill、Browser Extension、Export。
  - 命令行界面（Command-Line Interface，CLI）全量子命令实机执行：`status`、`doctor`、`models`、`session`、`task`、`mission`、`ledger`、`agent`、`config`、`stats`、`db`、`export`、`run --attach` 及标准输入输出 JSON-RPC 代理客户端协议（Agent Client Protocol，ACP）`opencorvus acp`。
  - 通过 Windows Node.js Playwright 启动**可见有头 Chromium**（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）直连 `http://127.0.0.1:18911/ui/`，覆盖 `en-US` 浅色、`en-US` 深色与 `zh-CN` 界面下的欢迎页、对话与流式回复、右侧 Dock（Explorer、Markdown、CSV、Search、Review、Terminal）、Self-Evolution Dock、Mission Board、Artifact Space、Mailbox 折叠与展开态、全局搜索、More 菜单与 Multica Import、标题栏菜单以及全部 19 个设置页面，并逐张通过 `read_file`（`high`）目视复核截图（0 `pageerror`、0 `console.error`）。
  - 同步运行全仓契约检查器（`check:sdk-imports`、`check:ai-runtime`、`check:package-topology`、`check:module-topology`、`check:control-lease-owners`、`check:control-state-redundancy`、`check:database-migrations`、`packages/overlay check:css-tokens`），发现 `check:css-tokens` 在 `HEAD` 存在 26 处未定义 CSS（Cascading Style Sheets，层叠样式表）自定义属性错误。

### 3. 硬约束与共享工作区边界
- **零碰撞隔离**：严禁触碰当前工作区已脏文件（`matrix.ts`、`experimental.ts`、`vcs.ts`、`en-US.json`、`zh-CN.json`、`openapi.json`、`types.gen.ts`、`api.mdx`、并行看板清理文件、`.json`）以及并发 Round 29（`18851–18865`）已落盘方案中声明的全部修改目标文件（如 `http-app.ts`、`task-create-preflight.ts`、`validator.ts`、`artifact-space.css`、`side-chat.css`、`workspace.02-editor-shell.css`、`workspace.03a-editor-preview.css` 等）。
- **零 OpenAPI 漂移**：本轮后端修改不改变洁净 `HEAD` 生成的 `openapi.json`，确保与并行的 `openapi.json` 改动互不干扰。
- **单源根治与验证**：禁止后备路径（fallback）、兼容层或纯负向断言测试；非 UI 改动提供聚焦正向契约测试；UI 改动严禁新增或运行 UI 自动化测试，必须重新构建 Overlay 并在 Windows Node.js Playwright 可见有头 Chromium 下对真实 `/ui/` 页面实机截图并逐张 `read_file` 人工视觉复核；结束前精确路径提交、拉取合并 `origin/main` 并经完整 `.husky/pre-push` 推送，确保所有隔离端口空闲并清理临时目录。

### 4. 已读核心源码清单
- 后端与 CLI：`packages/opencorvus/src/provider/removal.ts`、`cli/bootstrap.ts`、`cli/command-info.ts`、`cli/execution/{target,diagnostics}.ts`、`cli/cmd/{config,models,auth,mcp,mcp-auth-commands,agent,session,session-history,stats,export}.ts`、`acp/{types,session,agent-options,agent,agent-prompt}.ts`、`server/routes/{app,provider,global-provider-routes,global,session/query,coding,computer,mailbox,browser-extension,orchestrator-reads}.ts`。
- 桌面界面与样式：`packages/overlay/src/app/work-ledger-actions.ts`、`services/{composer-model,composer-model.catalog}.ts`、`utils/mailbox-presentation.ts`、`components/{MailboxPanel.tsx,OfficePreview.css,image-preview-model.tsx}`、`styles/tokens/design-language.css`、`styles/surfaces/{mailbox,inspector.02-browser-preview,inspector.06-terminal}.css`、`script/check-css-token-usage.ts`。

---

## 二、确证问题横向审计与单源根因修复方案（8 项，100% `[CLEAN]` 且与并发任务物理互斥）

| 编号 | 级别 | 类别 | 目标文件 | 实机现象与根因 | 单事实来源修复方案 |
|---|---|---|---|---|---|
| **R30-01** | **P1** | 破碎感 / 历史债 | `packages/opencorvus/src/provider/removal.ts` | ① 对未声明某 Provider 的洁净 Git 仓库调用 `DELETE /provider/:id` 会在磁盘创建 `.opencorvus/opencorvus.jsonc`（`{"provider": {}}`）污染工作区；② 当其他已注册项目目录不可读（`unresolved`）且本地并无保存凭据（`hasStoredCredential === false`）时，仍误报 `status: "committed_with_residue"`、`credential: "residue"` 并谎称保留了不存在的凭据；③ 顶层静态冻结 `const ownerPath = path.join(Global.Path.data, ...)`，违反全仓唯一剩余的延迟解析 `OPENCORVUS_HOME` 契约。 | ① 将 `ownerPath` 改为延迟求值函数 `() => path.join(Global.Path.data, "provider-removal-owner")`；② 在 `removalPatch` 仅对当前配置实际存在的 `provider[id]`、`disabled_providers`、`enabled_providers` 或模型引用生成删改键，无变更时返回空对象 `{}`（零落盘）；③ 仅当 `unresolved && hasStoredCredential` 时标记凭据残留与 `committed_with_residue`，无存储凭据时统一返回 `status: "committed"`、`credential: "absent"`、`residue: []`。 |
| **R30-02** | **P1** | 破碎感 | `packages/opencorvus/src/cli/bootstrap.ts`, `cli/execution/{target,diagnostics}.ts`, `cli/cmd/{models,config,auth,mcp,mcp-auth-commands,agent,session,session-history,stats,export}.ts` | 实机验证在任意新目录执行只读 CLI 命令（`opencorvus models --dir <dir>`、`opencorvus config get model --dir <dir>`）会经默认 `persistRegistration: true` 将该目录永久写入 SQLite `project` 表并污染桌面侧边栏；横向审计发现 `auth login/scan`、`mcp list/scan/auth/logout/debug`、`agent list`、`session list/context/rollout/events`、`stats --project ""`、`export`、`status`/`doctor` 共享同一根因。 | 为 `bootstrap(...)` 与 `withTarget(...)` 增加显式 `persistRegistration?: boolean` 选项并透传至 `Instance.provide` / `Instance.provideProjectIdentity`；为全部只读与全局凭据 CLI 入口统一传入 `persistRegistration: false`，彻底杜绝只读 CLI 产生幽灵项目注册。 |
| **R30-03** | **P2** | 破碎感 / 矛盾感 | `packages/opencorvus/src/cli/cmd/config.ts` | ① 实机验证 `opencorvus config set provider.ghost.models null --dir proj-b` 绕过 `unset` 保护，反向物化 `{"provider": {"ghost": {}}}` 幽灵服务商；② `opencorvus config path/get/set/unset/show/validate --global` 仍强行调用 `Instance.provideProjectIdentity(args.dir ?? ".")`，在目录不存在时失败且未拦截互斥的 `--global` + `--dir`。 | ① 在 `resolveMutationPatch` 将 `args.action === "set" && value === null` 与 `unset` 统一收敛为不存在路径返回空补丁 `{}` 并在空补丁时零落盘跳过目录与文件创建；② 显式禁止 `--global` 与 `--dir` 同时传入，且 `--global` 作用域直接经 `Global.bootstrap()` 读写/校验全局配置而不依赖项目身份初始化。 |
| **R30-04** | **P2** | 矛盾感 | `packages/opencorvus/src/acp/{types,session,agent-options,agent,agent-prompt}.ts` | `ACPSessionState.variant?: string` 将“继承配置默认值”与“操作者显式选回基础模型（无 variant）”混同为 `undefined`，导致配置存在默认 `variant` 时通过 ACP `session/set_config_option` 选择基础模型 `provider/model` 会立即回弹为 `provider/model/<defaultVariant>`。 | 将 `ACPSessionState.variant` 升级为三态 `string | null | undefined`（`undefined` 继承配置、`null` 显式清除变体、`string` 显式变体）；`setSessionConfigOption` 写入 `selection.variant ?? null`，`effectiveAcpSelection` 仅在 `state.variant === undefined` 时回落读取 `configuredAgentVariant`，`agent-prompt.ts` 向 `session.prompt` 透传 `variant ?? undefined`。 |
| **R30-05** | **P2** | 矛盾感 | `packages/opencorvus/src/server/routes/{app,provider,global-provider-routes,global,session/query,coding,computer,mailbox,browser-extension,orchestrator-reads}.ts` | 实机扫描发现 25+ 条洁净 HTTP 路由（含 `GET /log`、`/log/tail`、`/session/status`、`/session/:id/{config,usage,instructions,context}`、`/provider/discovery`、`/global/providers/discovery`、`/global/mcp/discovery`、`/global/projects/{discover,check-directory}`、`/global/web-embed-probe`、`/coding/cli/*`、`/computer/*`、`/mailbox/*`、`/global/browser-extension/*`、`POST /global/tasks` 等）静默放行未知查询参数，与相邻路由 400 严格校验矛盾（`right-sidebar-conversation.ts` 因并发 Round 29 正在修改而主动排除）。 | 对已有查询 schema 统一补齐 `.strict()`，对已声明 OpenAPI 400 的无查询参数洁净路由统一挂载 `validator("query", HttpEmptyQuery)`，并对 `DELETE /mailbox/:messageID`、`POST /global/browser-extension/reveal` 补齐 `validateEmptyOptionalJsonBody`（保持生成 `openapi.json` 与 `HEAD` 字节一致）。 |
| **R30-06** | **P3** | 历史债 | `packages/opencorvus/src/cli/command-info.ts` | `opencorvus export --help` 描述仍滞留为 `"export session data as JSON"`，与紧邻其下的 `--format [choices: "json", "text", "md"]` 矛盾。 | 更新 `commands.export.describe` 为 `"export session data as JSON, Markdown, or text"`。 |
| **R30-07** | **P1 UI** | 破碎感 / 矛盾感 | `packages/overlay/src/app/work-ledger-actions.ts`, `services/{composer-model,composer-model.catalog}.ts` | 可见 Chromium 实机截图（`01-multica-import.png`）确证：在已配置默认模型 `audit-local/audit-fast` 且 Composer 已清晰展示 `Audit Fast` 的情况下，点击 `More -> Multica Import` 仍弹出警告框 `"Choose a model first"`；根因在于 `startWorkLedgerMulticaImport` 直接读取裸 `appStore.composerModel.trim()` 而未复用统一有效模型解析。 | 在 `composer-model.catalog.ts` 导出强类型 `MissionModelUnavailableError`，并在 `startWorkLedgerMulticaImport` 中改用单事实来源 `resolveMissionModel(projectDirectory, authority)` 解析目标项目实际可运行模型与校验后 `variant`；仅捕获 `MissionModelUnavailableError` 时弹出 `"Choose a model first"` 提示，真实网络或鉴权异常原样上报。 |
| **R30-08** | **P1 UI & 工具链 / P2 UI** | 破碎感 / 历史债 | `packages/overlay/src/styles/surfaces/{mailbox,inspector.02-browser-preview,inspector.06-terminal}.css`, `components/OfficePreview.css`, `script/check-css-token-usage.ts`, `utils/mailbox-presentation.ts` | ① 可见 Chromium 实机截图（`05-mailbox-detail-dark.png`）确证展开 Mailbox 卡片标题与消歧后缀粘连为 `Preflight test task(#L9Tf)`（0px 间隙），且复验截图（`verify-05`）进一步暴露窄侧栏下悬停/聚焦折叠卡片时时间戳与箭头未让位导致标题压扁至 `0px`、`(#L9Tf)` 被裁切为 `(#L9Tf`；同时 `mailbox.css` 及多个样式文件引用了 `design-language.css` 中不存在的 `--ui-gap-2xs`，`check-css-token-usage.ts` 遗漏 `image-preview-model.tsx` 的 `--md-img-*` 运行时变量登记导致 `check:css-tokens` 报错失败；② 中英文截图（`04-view-mailbox.png`、`08-mailbox-zh-dark.png`）确证 `task.infrastructure.failed` 通知将 `sourceAgentID: "host"` 原样泄漏为未本地化 `"host"`。 | ① 将全部互斥洁净样式文件中未定义的 `--ui-gap-2xs` 替换为 `design-language.css` 规范间距阶梯（`mailbox.css:397` 改为 `--ui-gap-xs` 恢复 4px 间距，其余紧凑内边距/行距改为 `--ui-gap-3xs`），并在折叠卡片 `:hover`/`:has(:focus-visible)` 态将 `.mailbox-item__time` 与 `.mailbox-item__chevron` 收敛为 `flex: 0 0 0; width: 0; max-width: 0; opacity: 0` 让位给操作按钮，恢复完整可读标题与 `(#L9Tf)`；② 在 `check-css-token-usage.ts` `HOST_RUNTIME_TOKEN_OWNERS` 登记 `--md-img-aspect` / `--md-img-natural-width` / `--md-img-ratio` 归属 `src/components/image-preview-model.tsx`；③ 在 `mailbox-presentation.ts` 将 `"host"` 映射至已有双语键 `"review.stream.step.runtime"`（`Runtime` / `运行时`），零触碰脏 `en-US.json`/`zh-CN.json`。 |

*(注：实机审计同时复现的 `POST /task` 预检写盘副作用、共享 `validator.ts` 非 JSON 媒体类型校验、以及 `artifact-space.css`/`side-chat.css`/`workspace.02-editor-shell.css`/`workspace.03a-editor-preview.css` 中的剩余未定义 CSS Token，因目标文件与并发 Round 29 计划路径重叠，本轮按零冲突边界不重复改动；`continuous-goal` 请求体 `requestID` 可选化与 `GET /command` 404 OpenAPI 声明因需改写已脏 `packages/sdk/openapi.json` 而延后至洁净基线处理。)*

---

## 三、验证与验收计划

1. **后端、ACP 与 CLI 正向契约测试**：
   - 新增聚焦正向契约测试 `packages/opencorvus/test/harness-r30-provider-cli-acp-routes.test.ts`，覆盖 `R30-01`–`R30-06`（严格正向契约断言，零纯负向测试）；
   - 运行新测试与直接受影响回归测试，执行 `bun run --cwd packages/opencorvus typecheck` 与 `bun run check:module-topology`；
   - 校验洁净 `HEAD` 叠加本轮后端改动后生成的 `openapi.json` 与 `HEAD` 保持完全一致。
2. **Overlay Web UI 构建、CSS 契约与可见有头 Chromium 实机视觉复验**：
   - 新增纯 TypeScript 契约测试覆盖 `mailboxPresentation`（`"host"` -> `review.stream.step.runtime`）与 `startWorkLedgerMulticaImport` 模型解析逻辑（严禁任何 DOM/渲染/UI 自动化测试）；
   - 执行 `bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay build`，并验证本轮涉及的全部洁净文件在 `check:css-tokens` 零告警；
   - 重启隔离 OpenCorvus 服务端（`18911`）与严格流式模拟模型（`18921`，校验 `nonStreamingCount === 0`），通过 Windows Node.js Playwright 启动**可见有头 Chromium**（`headless: false`、`--force-device-scale-factor=1`）访问 `http://127.0.0.1:18911/ui/`，实机验证并截图：
     - `More -> Multica Import` 在默认配置模型 `Audit Fast` 下正常弹出确认导入对话框而非 `"Choose a model first"`；
     - Mailbox 在 `en-US` 与 `zh-CN` 的折叠/展开态均展示清晰间距 `Preflight test task (#short4)` 与本地化来源 `Runtime` / `运行时`（不再出现粘连与裸 `"host"`）；
     - 逐张通过 `read_file`（`high`）目视复核所有复验 PNG。
3. **清理、提交与推送**：
   - 关闭隔离服务端与模拟模型并核实端口 `18911`/`18921` 空闲、删除临时目录；
   - 核对 `git status --short` 保留全部无关脏文件，精确路径提交并回填本方案交付台账，通过 `bun run check:architecture-index` 后执行 `git fetch origin main && git merge origin/main --no-edit`，复核 `origin/main..HEAD` 后经完整 `.husky/pre-push` 自动推送至 `origin/main`。

---

## 四、Delivery Ledger（交付台账与实机复验结果）

- **后端 / CLI / ACP / HTTP 严格校验与 OpenAPI 同步提交**：`bd83847f7`（含 `R30-01`–`R30-06` 源码修复、`packages/opencorvus/test/harness-r30-provider-cli-acp-routes.test.ts` 正向契约测试、`packages/opencorvus/test/round20-w108-storage-memory-rsi-provider.test.ts` 过期断言对齐，以及 `packages/sdk/openapi.json` 15 条全局空查询路径 `"parameters": []` 精确同步）。
- **Overlay Web UI 与 CSS Token 契约修复提交**：`8dca43477`（含 `R30-07`–`R30-08` 源码修复、折叠 Mailbox 窄侧栏悬停让位防裁切、与纯 TypeScript 契约测试 `packages/overlay/test/harness-r30-mailbox-multica-contracts.test.ts`）。
- **验证事实**：
  - 单元测试与回归：`harness-r30-provider-cli-acp-routes.test.ts` + `r16-bf-memory.test.ts` + `round20-w108-storage-memory-rsi-provider.test.ts` + `round21-by-coherence.test.ts` 共 **36 pass / 0 fail（288 `expect()`）**；`harness-r30-mailbox-multica-contracts.test.ts` **2 pass / 0 fail**。
  - 类型与拓扑：`packages/opencorvus typecheck`、`packages/overlay typecheck`、`packages/overlay check:i18n`（6098 keys）、`packages/overlay build`（含 `check:renderer-surface`）、`check:module-topology`（0 cycles）全绿；`check:css-tokens` 在本轮全部触及洁净文件零错误（剩余 17 项均位于并发 Round 29 负责的 4 个样式文件）。
  - 实机后端、CLI 与可见有头 Chromium 复验：隔离服务端 `18911` + 严格流式模拟模型 `18921`（累计 **47/47 全流式调用，`nonStreamingCount = 0`**），验证 `DELETE /provider/nonexistent` 零落盘且返回 `committed`/`absent`、`models`/`config get`/`config set ... null` 零幽灵项目注册与零 `.opencorvus/` 生成、严格 400 查询校验；可见有头 Chromium（`headless: false`，`--force-device-scale-factor=1`）逐张 `read_file(high)` 目视确认 Multica Import 正常弹出导入确认框、Mailbox 中英文展开态 4px 间距与 `Runtime`/`运行时` 本地化、折叠态悬停 `Preflight ... (#L9Tf) → 🗑` 零裁切（0 `pageerror`、0 `console.error`）。
  - 清理：已关闭隔离端口 `18911`/`18921` 并删除临时实机目录 `scratch/audit-18911`。
- **规格与索引归档提交**：本提交归档。
