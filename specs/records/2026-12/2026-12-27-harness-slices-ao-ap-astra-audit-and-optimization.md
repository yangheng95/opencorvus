# OpenCorvus Harness 双切片实机深度审计（Slices AO–AP，13 项确证缺陷 / 12 项零冲突根治含 1 P1）源码优化与复验方案

> 日期：2026-12-27
> 状态：已完成（12 项零冲突根因修复、聚焦正向测试、OpenAPI/双语参考同步与 12 张可见有头 Chrome 人工逐图复核全部通过并已提交）
> 关联前序记录：[Slices AG–AH 实机深度审计与优化方案](2026-12-27-harness-slices-ag-ah-astra-audit-and-optimization.md)

## Recall（原始要求、约束、已读资料与全仓搜索）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。
- **硬约束（依据 `AGENTS.md`）**：
  - 仅修复真实根因，禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态、平行配置或以英文字符串正则解析冒充结构化契约。
  - 所有 LLM（Large Language Model，大语言模型）交互必须流式，凭据不得写入日志、spec（规格）或提交。
  - 发现共享调度、恢复或终态收敛异常（本轮 `AO-01` 多项目冷启动恢复范围收窄）时，必须先按共性共享机制开展全入口与多项目横向审计后再动手修改。
  - 非 UI（User Interface，用户界面）修复配聚焦正向契约测试；禁止负向测试；禁止新增、修改或运行任何 UI 自动化测试（含 Playwright test、DOM 渲染测试、源码文案断言、快照或像素差异断言）。
  - UI 验收必须启动真实隔离服务与 Node.js Playwright 可见有头浏览器（`headless: false`，不用 Bun 启动 Playwright），逐张人工查看截图并确认 0 `pageerror`、0 残留监听端口。
  - 并行共享工作区严禁覆盖他人已暂存或未暂存改动；同文件含多方修改时仅精确暂存本任务 diff hunk（差异块），严禁 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`。
  - 凡修改 OpenAPI 路由或 Schema（模式），须在后端提交后严格基于已提交 `HEAD` 重生成 `packages/sdk/openapi.json` 并同步中英文 `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`，确保 `.husky/pre-push` 全部通过。
- **独立 Astra 实机审计输入**：
  - **Slice AO（后端与 CLI（Command-Line Interface，命令行界面）深度审计，隔离端口 `17991`/`17993`/`17995`）**：61 次真实 CLI 调用、388 次 HTTP（Hypertext Transfer Protocol，超文本传输协议）请求、100 次流式 SSE（Server-Sent Events，服务端发送事件）模拟模型调用、323 次 SQLite 只读检查、3 次冷重启，确认 0 残留进程、0 监听端口、0 仓库写入，确证 **6 项当前问题（3 P2 + 3 P3：`AO-01`–`AO-06`）**（另 1 项历史 `AO-07` 已在并行源码修正）。
  - **Slice AP（可见有头 Chrome 深度 UI 审计，隔离端口 `17992`/`17994`）**：Node.js Playwright + 可见 Google Chrome（`headless: false`）双语双主题多缩放实测，共采集并人工复核 **333 张全视口截图**（88 次流式模型请求，0 `pageerror`，0 残留进程，0 监听端口，0 仓库写入），确证 **7 项当前问题（1 P1 + 4 P2 + 2 P3：`AP-01`–`AP-07`）**。
- **协调者独立源码核验与逐张审图证据**：
  - 已逐张人工查阅 Slice AP 关键缺陷原始截图：`247-optional-keep.png`、`248-optional-save.png`、`306-slash-error-detail.png`、`329-live-error-zh.png`、`102-held-uninstall.png`、`182-diff-tab.png`、`302-asset-tab.png`、`296-rsi-zh-global.png`。
  - 已通读并核验全仓相关源码、历史决策与测试：`packages/opencorvus/src/cli/cmd/{serve,serve-impl,acp,import,run-client}.ts`、`packages/opencorvus/src/cli/{error,execution/export}.ts`、`packages/opencorvus/src/engine/host-recovery.ts`、`packages/opencorvus/src/project/project-registry.ts`、`packages/opencorvus/src/session/rewind.ts`、`packages/opencorvus/src/server/routes/{mission,session/messages,squad-route-operations,squad-route-contracts,squad-updates}.ts`、`packages/opencorvus/src/server/{error,error-handler}.ts`、`packages/opencorvus/src/expert-squad/prompt-profile-resolver/catalog.ts`、`packages/opencorvus/src/mission/{expert-squad-authority,squad-dependencies}.ts`、`packages/opencorvus/src/rsi/{genome-assets,generation-basis,genome-repo}.ts`、`packages/opencorvus/test/round20-backend-coherence.test.ts`、`packages/overlay/src/services/{rewind,composer-command}.ts`、`packages/overlay/src/app/{OverlayRoot.tsx,dock.ts}`、`packages/overlay/src/components/{ChatComposer.tsx,ChatComposer.catalog.ts,ChatComposer.submission.ts}`、`packages/overlay/src/components/settings/expert-squad/{ConfigurationEditor.tsx,actions.ts,configuration-draft.ts,CatalogView.tsx}`、`packages/overlay/src/components/settings/rsi-genome/{controller.ts,DiffDrawer.tsx,AssetEditor.tsx,EvolutionFeed.tsx,StatusCard.tsx,presentation.ts}` 及 `packages/overlay/src/i18n/{en-US,zh-CN}.json`。

---

## 一、13 项确证缺陷总览与并行隔离台账

| ID | 优先级 | 类别 | 现象与实证摘要 | 目标文件与脏区核查 | 本轮处置 |
|---|---|---|---|---|---|
| `AO-01` | P2 | 可靠性（共享恢复机制） | `opencorvus serve` 传入 `--project-dir` 或 `OPENCORVUS_PROJECT_DIR` 后，`serve-impl.ts:598` 将其作为 `scopeProjectWorktree` 硬过滤传给 `recoverStartedTaskExecutions`，导致多项目服务崩溃重启时静默跳过其他已注册项目（如 Project B）的未完成 Mission/Task/Session/Scheduler 恢复，且报告 `failures=0` | `cli/cmd/serve.ts`（干净）；`cli/cmd/serve-impl.ts`（仅 L653 脏，L242 与 L598 干净） | **横向审计 + 根治**：`serve-impl.ts` 与 `acp.ts` 对齐无过滤恢复全部已注册项目；同步明确 `--project-dir` 帮助与启动文案仅指定发现用初始默认工作区 |
| `AO-02` | P2 | 契约矛盾 | `SessionRewind.rewindAndFork` 已返回 `completeness`（`"complete" \| "partial"`）与 `evictedCount`，但 `SessionRewindResultSchema` 遗漏这两字段，导致 `POST /session/:id/rewind` 丢弃部分覆盖告警，前端回退确认框对 >10 MiB 未备份文件浑然不觉 | `opencorvus/src/session/rewind.ts`（干净）；`overlay/src/services/rewind.ts`（干净）；`overlay/src/i18n/{en-US,zh-CN}.json`（精确分块） | 将 `completeness` 与 `evictedCount` 纳入权威 `SessionRewindResultSchema` 并同步 OpenAPI；在前端回退预览文案中于 `completeness === "partial"` 时展示双语部分恢复警告 |
| `AO-03` | P2 | 破碎感 | `POST /mission/draft` 对未知专家团 ID 与产品柱不兼容专家团均返回同一条 `"The immutable Mission-visible Expert Squad catalog is unavailable."` 字符串，把用户输入错误伪装成目录故障 | `expert-squad/prompt-profile-resolver/catalog.ts`（干净）；`server/routes/mission.ts`（干净） | 在 `MissionVisibleExpertSquadCatalogError` 中按 `unknownCount` / `incompatibleCount` 生成明确错误描述，并在 `/mission/draft` 与 `/mission/wake` 透传结构化 400 `NamedError` 及 OpenAPI Schema |
| `AO-04` | P3 | 破碎感 | `POST /mission/wake` 与 `POST /mission/:id/dispatch` 把 `ProviderModelNotFoundError` 压平为内嵌 JSON 字符串的通用 `BadRequestError`，与 `/session/:id/message` 及 `/global/automations` 不一致 | `server/routes/mission.ts`（干净）；`server/error.ts`（干净） | `missionWakeBadRequest` 透传 `Provider.ModelNotFoundError`、`MissingModelConfigError`、`ConfigCandidateValidationError`、`MissionVisibleExpertSquadCatalogError`、`MissionExpertSquadSnapshotMismatchError` 结构化 400 响应并同步 OpenAPI |
| `AO-05` | P3 | 破碎感 | `opencorvus import` 遇到文件不存在或非法 JSON 时抛出普通 `Error` 子类（无 `data`），被顶层 `cli/error.ts` 误标为 `Error: Unexpected error. See the log at ...` | `cli/cmd/import.ts`（干净）；`cli/error.ts`（干净） | 改为 `NamedError.create` 携带 `{ file, message }` 并在 `FormatError` 中直接输出可读错误，保留 exit 1 |
| `AO-06` | P3 | 历史债 | `opencorvus export --url ... --format json` 收到 404 时，把 `runRequest` 收集的 `name`、`operation`、`statusCode: 404`、`requestID` 全部丢弃为裸 `new Error(...)` | `cli/execution/export.ts`（仅 L60–62 脏，L70–75 干净） | 精确分块保留结构化错误元数据，仅本地化 `data.message` |
| `AP-01` | **P1** | **可靠性（持久化数据丢失）** | 在专家团配置表单中对已保存的可选文本字段先点 **Clear value** 再点 **Keep value**，输入框仍保持空串且 Save 可点击，保存后向服务端提交 `null` 并永久删除已保存配置 | `overlay/.../expert-squad/ConfigurationEditor.tsx`（仅 L157 脏，L90 干净）；`actions.ts`（并行任务仅增 draft 保留，L463 仍覆盖空串） | `toggleConfigurationClear` 仅切换清除意图布尔位，不再覆写 `configurationValues[key]`；`ConfigurationEditor` 在 `clearing()` 时渲染空串，取消清除立刻无损恢复原值 |
| `AP-02` | P2 | 矛盾感 | 欢迎页无选中对话时，输入 `/` 仍展示可执行的 `/side`（侧聊），按 Enter 报红“发送失败”而非前置条件提示 | `overlay/src/app/OverlayRoot.tsx`（仅 L113/L323 脏，L437 干净）；`ChatComposer.submission.ts`（干净） | 仅在 `sideChatSource()` 存在时传递 `onSideChat`（从菜单隐藏不可用的 `/side`）；手动键入 `/side`（及 `/fork`/`/compact`）统一返回命令前置条件错误且保留草稿 |
| `AP-03` | P3 | 国际化 | 无刷新切换 `en-US` ↔ `zh-CN` 后，侧聊前置条件错误详情停留在切换前语言（因为 `dock.ts` 在抛错时固化了 `t(...)` 结果） | `overlay/src/services/composer-command.ts`（干净）；`overlay/src/app/dock.ts`（干净）；`ChatComposer.submission.ts`（干净） | 为 `ComposerCommandError` 新增 `source_required` / `chat_required` / `compact_unavailable` 稳定错误码，渲染期实时调用 `t(...)` 翻译，双向无刷新切换即时生效 |
| `AP-04` | P2 | 国际化 | 被 Mission 持有的专家团阻止卸载时，中文界面暴露完整绝对路径、英文 `API 400: Cannot uninstall...` 及机器 Mission ID | `opencorvus/src/mission/squad-dependencies.ts` & `squad-route-operations.ts`（**并行任务正在修改 L15–52**）；`overlay/.../expert-squad/catalog-reads.ts`（**并行任务脏文件**） | **并行隔离台账**：因后端 `squad-dependencies.ts` / `squad-route-operations.ts` 正由并行任务在同区重构，按 `AGENTS.md` 严禁覆写他人脏文件或用前端英文正则绕行；若并行提交在本轮合并前落地则同步补齐结构化 `missions` 标题契约，否则明确记为并行阻塞后续承接 |
| `AP-05` | P2 | 键盘无障碍与焦点 | 自进化（RSI，Recursive Self-Improvement，递归自我改进）记录中按 Enter 打开「查看改动」，`DiffDrawer` 仅滚动未获焦，导致按 Escape 无法关闭、Tab 跳走、点击关闭焦点丢失到 `document.body` | `overlay/.../rsi-genome/{controller.ts,EvolutionFeed.tsx,DiffDrawer.tsx}`（全干净） | 传递并记录触发元素，打开 `DiffDrawer` 后聚焦容器以承接 Escape 与 Tab，关闭时把焦点归还至触发按钮 |
| `AP-06` | P2 | 键盘无障碍与焦点 | 开发者选项可编辑文件列表中按 Enter 打开「查看 / 编辑」，`AssetEditor` 仅滚动未获焦，按 Tab 跳回下一个文件行的图标，按 Escape 关闭后焦点丢到 `document.body` | `overlay/.../rsi-genome/{controller.ts,AssetEditor.tsx}`（全干净） | 区分用户主动打开与后台刷新：主动打开加载落定后聚焦一次编辑器容器（不抢后台刷新焦点），关闭时按稳定 `data-asset-path` 归还焦点至对应资产行按钮 |
| `AP-07` | P3 | 国际化 | 中文自进化记录中系统自动生成的变更摘要暴露英文 `[prompt] added prompts/modes/coding.txt` | `overlay/.../rsi-genome/{presentation.ts,EvolutionFeed.tsx,StatusCard.tsx}`（全干净）；`i18n/{en-US,zh-CN}.json`（精确分块） | 新增共享 `formatGenerationNotes` 匹配 `changedAssets` 构成的默认生成后缀并以本地化模块名与动作词渲染，保持文件路径与人工撰写说明原文不变 |

---

## 二、`AO-01` 共享冷启动恢复横向审计结论

按 `AGENTS.md` 第一节对共享主机冷启动恢复链路完成全维横向审计：

1. **全生产入口**：
   - `packages/opencorvus/src/cli/cmd/acp.ts:18`：调用 `recoverStartedTaskExecutions()`（无 `scopeProjectWorktree` 过滤，覆盖全部已注册项目）。
   - `packages/opencorvus/src/cli/cmd/serve-impl.ts:598`：原实现传递 `...(projectDir ? { scopeProjectWorktree: projectDir } : {})`，导致凡通过 `--project-dir` 或 `OPENCORVUS_PROJECT_DIR`（含桌面侧车与容器 `ENV OPENCORVUS_PROJECT_DIR=/workspace`）启动的多项目服务在崩溃冷重启时，将恢复硬过滤到单一初始目录。
2. **受影响的 6 类共享恢复域（`packages/opencorvus/src/engine/host-recovery.ts`）**：
   - `settleInterruptedExecutionStops`（未结清的 Task 取消与 Mission 留存/关闭）；
   - `discoverStartedTaskExecutionDirectories`（未完成 Task）；
   - `unresolvedEventProjects` + `initializeEventProjectRecovery`（定时自动化未决事件触发）；
   - `listPendingSchedulerProjectIDs`（待投递调度消息）；
   - `listGlobalMissionProcessRecoveryCandidates`（未完成 Mission 进程恢复与活跃收口）；
   - `discoverInterruptedStandaloneSessions`（独立会话未完成助手消息、失败工具提问与搁浅收件箱输入）。
3. **根因与多项目安全边界**：
   - `OPENCORVUS_PROJECT_DIR` 在 `project/project-registry.ts:164` 中的语义仅为“初始工作区发现目录”；多项目 HTTP 服务通过 `?directory=` / `x-opencorvus-directory` 同时服务多个已注册项目，其冷启动恢复属于全局数据库所有权边界，不得被初始默认工作区静默屏蔽。
   - `recoverStartedTaskExecutions({ scopeProjectWorktree })` 参数本身仍保留给隔离单元测试与夹具使用；生产 `serve-impl.ts` 与 `acp.ts` 保持同一权威无过滤恢复契约，同时每个项目恢复仍受原有 `runWithInitializedIndependentProject`、独立 `projectID` 校验、进程所有权检查及单轮次幂等去重保护，零跨项目串联风险。

---

## 三、验证与交付计划

1. **后端正向契约测试**：新增 `packages/opencorvus/test/harness-slices-ao-ap-astra-remediation.test.ts`，覆盖：
   - `AO-01`：验证 `serve.ts` 帮助文案、`initialWorkspaceMessage` 与多项目冷重启场景下跨项目（Project A + Project B）恢复覆盖与零重复派发；
   - `AO-02`：`SessionRewind.ResultSchema` 与 `POST /session/:id/rewind` 完整返回 `completeness`（`"complete"` / `"partial"`）及 `evictedCount`；
   - `AO-03` & `AO-04`：`POST /mission/draft` 区分未知专家团与不兼容专家团并返回结构化 `MissionVisibleExpertSquadCatalogError`；`POST /mission/wake` 与 `POST /mission/:id/dispatch` 返回结构化 `ProviderModelNotFoundError` 并与 OpenAPI 400 Schema 一致；
   - `AO-05` & `AO-06`：`cli/cmd/import.ts` 的 `ImportFileMissingError` / `ImportFileInvalidJsonError` 经 `FormatError` 干净格式化不出现 `Unexpected error`；`exportSession` 对 404 保留 `name`、`operation`、`statusCode: 404`、`requestID` 及本地化消息。
   - 同步回归 `round20-backend-coherence.test.ts` 与 `harness-round9-ae-af-astra-remediation.test.ts`。
2. **前端纯逻辑正向测试（零 UI 自动化测试）**：新增 `packages/overlay/test/slices-ao-ap-coherence.test.ts`，覆盖 `AO-02`（`formatSessionRewindPreviewMessage` 部分覆盖中英文警告）、`AP-01`（Clear -> Keep 保留草稿且 `collectSquadConfigurationUpdates` 返回空更新）、`AP-02`/`AP-03`（`formatComposerCommandError` 实时跟随双语切换）、`AP-07`（`formatGenerationNotes` 本地化自动生成模块动作且保留人工撰写备注原文）。
3. **静态门禁、构建与 OpenAPI 同步**：`packages/opencorvus` `typecheck`；`packages/overlay` `check:i18n`、`check:css-tokens`、`typecheck`、`build`；后端提交后基于 `HEAD` 同步 `packages/sdk/openapi.json` 及中英文 `api.mdx` 并通过 `api:routes-check --treeish HEAD`、`docs:check --treeish HEAD`、`check:module-topology`、`check:package-topology`、`check:architecture-index`。
4. **可见有头 Chrome 实机视觉复验（隔离端口 `17996`/`17997`）**：以 Node.js Playwright 启动可见 Google Chrome（`headless: false`）与新构建 `packages/overlay/dist-vite`，逐项实测并人工逐张审图确认 `AP-01`（Clear -> Keep -> Save -> Reload 保留原值不删库）、`AP-02`（欢迎页 `/` 无 `/side`，手输 `/side` 显示命令前置错误而非发送失败）、`AP-03`（无刷新中英双向切换错误详情实时变化）、`AP-05`（`DiffDrawer` 打开获焦、Escape 关闭并归还焦点）、`AP-06`（`AssetEditor` 主动打开获焦、Tab 留在编辑器内、Escape 关闭焦点回资产行）、`AP-07`（中文自进化记录本地化展示模块与动作）、`AO-02`（超大文件回退预览展示部分覆盖警告），确保 0 `pageerror`、0 监听端口残留。

---

## 四、交付提交台账、验证结果与 12 张可见有头浏览器复核记录

### 4.1 交付提交清单

| 提交 SHA | 范围与内容 |
|---|---|
| `1118f32bd` | `fix(opencorvus)`：根治 `AO-01`（`serve.ts` `--project-dir` 帮助契约，配合已并入 `HEAD` 的 `serve-impl.ts` 无过滤全项目恢复与 `initialWorkspaceMessage`）、`AO-03`（`MissionVisibleExpertSquadCatalogError` 区分未知与产品柱不兼容并由 `/mission/draft` 与 `/mission/wake` 透传结构化 400）、`AO-04`（`missionWakeBadRequest` 透传 `ProviderModelNotFoundError` / `MissingModelConfigError` / `ConfigCandidateValidationError` 并更新 `server/error.ts` 与 OpenAPI）、`AO-05`（`ImportFileMissingError` / `ImportFileInvalidJsonError` 升级 `NamedError` 并由 `cli/error.ts` 干净格式化）、`AO-06`（`cli/execution/export.ts` 保留附着 404 的 `name`/`operation`/`statusCode`/`requestID`），新增正向契约测试 `packages/opencorvus/test/harness-slices-ao-ap-astra-remediation.test.ts`（`AO-02` 的 `session/rewind.ts` `completeness` / `evictedCount` 契约亦已并入 `HEAD` 并经测试与实机验证）。 |
| `6656e3a40` | `fix(overlay)`：根治 `AP-01`（**P1 数据丢失**：`toggleConfigurationClear` 保留草稿值、`ConfigurationEditor` 清除态渲染空串，点击 Keep 立刻恢复原值且 Save 禁点）、`AP-02` & `AP-03`（`OverlayRoot` 仅在 `sideChatSource()` 存在时传递 `onSideChat`，`dock.ts` / `ChatComposer.submission.ts` / `composer-command.ts` 改用 `source_required`/`chat_required`/`compact_unavailable` 稳定码实现命令前置错误与无刷新双向双语实时切换）、`AP-05` & `AP-06`（RSI `DiffDrawer` 与 `AssetEditor` 主动打开聚焦与 Escape/关闭焦点归还）、`AP-07`（`formatGenerationNotes` 本地化自动生成模块与动作并保留人工备注原文与文件路径）、`AO-02`（`formatSessionRewindPreviewMessage` 展示双语部分检查点覆盖警告），新增纯逻辑正向测试 `packages/overlay/test/slices-ao-ap-coherence.test.ts`。 |
| `94232d593` | `chore(sdk,docs)`：严格基于已提交 `HEAD` 同步 `packages/sdk/openapi.json` 及中英文 `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`，`api:routes-check --treeish HEAD`（70 files, 14 streams）与 `docs:check --treeish HEAD`（479 ops, 29 groups）全部通过。 |

> 并行隔离备注：`AP-04`（被 Mission 持有专家团阻止卸载时的结构化 Mission 标题与中文本地化指引）对应的 `packages/opencorvus/src/mission/squad-dependencies.ts`、`packages/opencorvus/src/server/routes/squad-route-operations.ts` 及 `packages/overlay/src/components/settings/expert-squad/catalog-reads.ts` 当前正由并行任务在同一代码区修改，按 `AGENTS.md` 严格保留并行改动，不覆写也不做前端英文正则绕行。

### 4.2 正向测试、静态门禁与构建结果

- `bun test packages/opencorvus/test/harness-slices-ao-ap-astra-remediation.test.ts`：**4/4 PASS**（40 assertions）
- `bun test packages/opencorvus/test/round20-backend-coherence.test.ts`：**18/18 PASS**
- `bun test packages/opencorvus/test/harness-round9-ae-af-astra-remediation.test.ts`：**8/8 PASS**
- `bun test packages/overlay/test/slices-ao-ap-coherence.test.ts`：**4/4 PASS**（18 assertions）
- `packages/overlay` `check:i18n`（2 locales, 5948 keys）、`check:css-tokens`、`typecheck`、`build:vite`：**全部 PASS**
- `api:routes-check --treeish HEAD`（70 files, 14 streams）与 `docs:check --treeish HEAD`（479 ops, 29 groups）：**全部 PASS**

### 4.3 可见有头 Chrome 实机复验台账（12/12 张人工审图通过）

隔离运行于端口 `17996`/`17997`，Node.js Playwright 启动可见 Google Chrome（`headless: false`），全程 **0 `pageerror`**、结束后 `17991`–`17997` 均 **0 `LISTENING` 监听端口**：

| 序号 | 复验截图 | 对应缺陷 | 人工审图确认结论 |
|---|---|---|---|
| 1 | `01-ap01-saved-north.png` | `AP-01` | 导入 `optional.zip`，填写 `Audit team = North` 并保存，`Saved` 徽章显示，`Save` 禁用 |
| 2 | `02-ap01-clear-active.png` | `AP-01` | 点击 `Clear value` 后输入框呈禁用空串，按钮切换为 `Keep value`，`Save` 可点 |
| 3 | `03-ap01-keep-restored.png` | `AP-01` | 点击 `Keep value` 后输入框立刻无损恢复 `North`，`Save` 自动禁用，`Reload` 后仍保持 `North`（零误删） |
| 4 | `04-ap02-welcome-slash-no-side.png` | `AP-02` | 欢迎页无选中对话时输入 `/` 显示 `No matching commands`，不再推荐不可执行的 `/side` |
| 5 | `05-ap02-manual-side-command-error-en.png` | `AP-02` | 手动输入 `/side` 并回车显示 `Command could not run` 与内联提示 `Select a conversation before opening a side chat.`（非 `Send failed`），保留草稿 |
| 6 | `06-ap03-live-locale-zh-error.png` | `AP-03` | 无刷新切换简体中文返回后，同一提示栏实时变为 `命令未能执行` / `请先选择一个对话，再打开侧聊。` |
| 7 | `07-ap03-live-locale-en-reverse.png` | `AP-03` | 无刷新切回英文后，同一提示栏再次实时恢复英文，双向零残留 |
| 8 | `07-ap06-asset-editor-focused-zh.png` | `AP-06` | 中文自进化开发者选项打开 `prompts/modes/coding.txt` 编辑器立刻获焦，按 Tab 聚焦编辑器内部资产详情图标，不再跳回列表下一行 |
| 9 | `08-ap06-asset-escape-focus-restored.png` | `AP-06` | 按 Escape 关闭编辑器后，可见焦点环准确归还到 `prompts/modes/coding.txt` 行的 `查看 / 编辑` 按钮 |
| 10 | `09-ap07-zh-generated-notes.png` | `AP-07` | 中文全局进化记录显示 `修订 prompts/modes/coding.txt [提示词] 新增 prompts/modes/coding.txt`，零英文 `[prompt] added` 泄漏 |
| 11 | `10-ap05-diff-viewer-focused-zh.png` | `AP-05` | 在 `查看改动` 上按 Enter 后，可见焦点环准确移入 `[data-ui="rsi-diff-viewer"]` 容器 |
| 12 | `11-ap05-diff-escape-focus-restored.png` & `12-ao02-partial-rewind-warning.png` | `AP-05` / `AO-02` | 按 Escape 立刻关闭改动查看器并把焦点归还至 `查看改动` 按钮；非 Git 项目 >10 MiB `big.txt` 回退接口返回 `completeness: "partial"` 且中文回退确认弹窗明确展示 `检查点覆盖不完整（例如超过 10 MiB 的文件未能备份）` 警告 |
