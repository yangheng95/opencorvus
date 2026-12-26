# OpenCorvus Harness 第九轮 Astra 实机深度测试（Slices AC–AF，端口 18241–18245，48 项实证缺陷 / 44 项零冲突根治）与源码根因优化方案

> **日期**：2026-12-27  
> **状态**：已完成（44/48 项实证缺陷零冲突根治并落盘，包含全部 5 项 P1、26 项 P2 与 13 项 P3；全部聚焦正向契约测试、回归测试、全仓架构门禁与端口 `18245` 可见有头 Chromium 双语双主题 11 屏人工逐图视觉复核均已通过）  
> **实机取证基线**：`1f852e2c8` → `3a65257f2`（覆盖引擎与持续目标、任务预算与协议重放、核心文件编辑/Patch/Windows 文本与 LSP、凭据/脱敏/供应商目录/包更新/渠道/插件快照，以及可见有头 Chromium 下的命令面板/定时任务日历/归档/离线横幅/项目删除焦点）  
> **执行引擎**：主协调器架构裁决、源码核验与人工逐图视觉复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深测（独立空闲端口 `18241`–`18244`，完全隔离 `OPENCORVUS_HOME`，共执行 **2,035+ 次 HTTP / SSE / CLI / 工具 / Bun / Rust / SQLite 实机探针 + 10 次冷重启 + 341 张可见有头 Chromium PNG 截图**，零仓内写入、零残留进程与端口、零真实凭据访问）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路 Astra 实机深度审计总览与并发隔离裁决
| 切片 | 端口 | 模式与量化实证 | 覆盖子系统 | 确证缺陷 | 延后项（脏文件/重架构/已收敛） | 本轮零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice AC** | `18241` | 329 HTTP（27 SSE / 119 帧）/ 125 SQLite / 50 Bun / 2 冷重启 / 15 FK 全绿（0 残留） | Continuous Goal、Engine 预算与租约、Task-API、Metrics、Acceptance、Artifact Read、DecisionLog、Protocol 重放 | **12**（1 P1 / 9 P2 / 2 P3） | `AC-02`（需重构 Windows Job Object 进程树创建期归属）、`AC-08`/`AC-09`（主创建逻辑位于并发脏文件 `task-api/creation.ts`） | **`AC-01`(P1 零碰撞收口于干净 `model-task.ts`/`helpers.ts`/`metadata.ts`), `AC-03`, `AC-04`, `AC-05`, `AC-06`, `AC-07`(预检与路由), `AC-10`, `AC-11`, `AC-12`**（9 项：**1 P1** / 6 P2 / 2 P3） |
| **Slice AD** | `18242` | 149 HTTP / 124 真实工具调用 / 88 Bun / 50 SQLite / 4 冷重启（0 残留） | Edit/Write/Patch/Read、Windows CRLF/CR/Unicode、QuickNote、Interactive Artifact、LSP、Worktree | **11**（1 P1 / 6 P2 / 4 P3，全 `[CLEAN]`） | `AD-11`（`server/routes/experimental.ts` 并行脏） | **`AD-01`(P1), `AD-02`, `AD-03`, `AD-04`, `AD-05`, `AD-06`, `AD-07`, `AD-08`, `AD-09`, `AD-10`**（10 项：**1 P1** / 6 P2 / 3 P3） |
| **Slice AE** | `18243` | 91 CLI / 112 HTTP / 12 Rust / 9 SQLite / 3 冷重启（0 残留） | Auth 导出/导入/校验、Provider 目录与脱敏、Models 预算、LINE 渠道、Package Update、CLI 诊断、Plugin 快照、Coding CLI、Wildcard | **16 开放**（3 P1 / 10 P2 / 3 P3，全 `[CLEAN]`，另 `AE-15` 审计中已由构建更新消除） | `AE-15`（历史陈旧产物，审计期间已消除） | **`AE-01`(P1), `AE-02`(P1), `AE-03`(P1), `AE-04`, `AE-05`, `AE-06`, `AE-07`, `AE-08`, `AE-09`, `AE-10`, `AE-11`, `AE-12`, `AE-13`, `AE-14`, `AE-16`, `AE-17`**（16 项：**3 P1** / 10 P2 / 3 P3） |
| **Slice AF** | `18244` | Node.js 可见 Chromium（`headless: false`），**341 张 PNG 截图**（8 组 `zh-CN`/`en-US` × 浅/深 × `1440×900`/`1280×720`，0 pageerror，0 残留） | 命令面板与键盘切聊、定时任务草稿与日历、离线重连横幅与过时报错、归档取消焦点、项目删除焦点、环境信息无障碍 | **9**（0 P1 / 4 P2 / 5 P3） | 无（`ProjectLedgerGroup.tsx` 与 `work-ledger-actions.ts` 当前均已干净，9 项全部纳入根治） | **`AF-01`, `AF-02`, `AF-03`, `AF-04`, `AF-05`, `AF-06`, `AF-07`, `AF-08`, `AF-09`**（9 项：4 P2 / 5 P3） |
| **合计** | — | **2,035+ 实机探针 + 10 次冷重启 + 341 屏可见截图** | 全链路深水区体检 | **48 项（5 P1 / 29 P2 / 14 P3）** | 4 项清晰登记延后 | **本轮零冲突根治 44 项（全部 5 P1 / 26 P2 / 13 P3）** |

### 3. 横向共性根因审计结论（遵循 `AGENTS.md` 第一节）
1. **凭据边界与脱敏口径多源分裂（`AE-01` P1 + `AE-02` P1 + `AE-03` P1 + `AE-04`–`AE-07` P2）**：
   - `config/core.ts` 对 `headers` 下所有非空字符串统一脱敏，但 `provider/error.ts` 仅脱敏命中窄正则的头名，导致自定义 `X-Auth` 头通过 `GET /provider`、`models --verbose` 泄露明文（`AE-02`）；
   - `redactSensitiveProviderText`/`URL` 仅识别 `Bearer` 方案而放过 `Basic` Base64、未加引号 `access_token`/`refresh_token` 及 `#refresh_token=` 片段（`AE-03`）；
   - `Auth` 写入边界在 CLI `auth export`（空参数导出全库，`AE-01`）、CLI `auth import`（逐条提交失败后污染原库 + 放行空白 providerID，`AE-04`/`AE-05`）和 `Auth.Info` Schema（放行 `<redacted>` 占位符与全空 OAuth，`AE-06`/`AE-07`）存在四重分裂。必须收敛至 `Auth` 与 `ProviderError` 唯一事实校验原语。
2. **文本编码/换行/二进制分类多套实现分裂（`AD-01` P1 + `AD-02` P2 + `AD-05` P2 + `AD-06` P2 + `AD-08` P3 + `AD-10` P3）**：
   - `util/replace-exact.ts` 放行落在 `\r\n` 中间的字面匹配，导致 Windows 编辑插入多余 `\r` 空行（`AD-01`）；
   - `read` 按 NUL/控制字节拒绝二进制并识别 `\r\n`/`\n`/`\r`，但 `edit`/`write`/`apply_patch` 各自仅做 UTF-8 解码或仅按 `\n` 拆行，导致二进制被改写、纯插入 EOF 丢 CRLF 与孤立代理对损坏 SQLite/磁盘字节（`AD-02`/`AD-05`/`AD-06`/`AD-08`/`AD-10`）。
3. **调度/事件时序、游标、预算与租约校验分裂（`AC-01` P1 + `AC-03` P2 + `AC-04` P2 + `AC-05` P2 + `AC-12` P3）**：
   - `engine/model-task.ts` 宽松 `Budget` 允许 `{}` 与未知键静默剥离，导致并发上限失控并触发 `CanonicalDigestContractError` 500（`AC-01`）；
   - `ProtocolStore.appendEventInTransaction` 允许调用方回填早于前序事件的 `emitted_at`，导致全部 7 个任务的 `task.settled` 倒挂并破坏 `since` 重放（`AC-03`）；
   - 持久事件分页与 SSE 接受超前游标并静默跳过后续提交（`AC-04`）；`acquireControlLease` 缺少 `renewControlLease` 的安全整数/截止精度检查（`AC-12`）；`writeMetricResult` 未校验 `metric_spec_id` 与 `task_id` 归属一致导致跨项目级联删库（`AC-05`）。
4. **Overlay 焦点所有权、草稿保护与离线状态同步（`AF-01`–`AF-09`）**：
   - 定时任务新建表单缺统一脏态快照导致 Escape 静默丢草稿（`AF-01`）；命令面板关闭/切聊、归档取消、重连后点击重试与删除活动项目五处焦点回落均未绑定持久有效宿主，导致焦点跌落 `BODY`（`AF-02`/`AF-03`/`AF-04`/`AF-06`/`AF-08`）；离线横幅悬浮覆盖设置页标题（`AF-05`）；日历年份下拉越过 2099 空白（`AF-07`）；环境信息按钮关闭态悬挂 `aria-controls`（`AF-09`）。

### 4. 硬约束与共享工作区零冲突围栏
- **严禁触碰当前并行脏文件**：绝对不修改 `packages/opencorvus/src/{config/{generation,global-write,project,schema},format/index,permission/mode,question/{index,types},server/{project-route-context,routes/experimental},session/{command-exec,todo-store,todo},task-api/creation,tool/{question,todo}}.ts`、`packages/overlay/src/{app/OverlayRoot.tsx,components/{ChatBubble.tsx,ChatComposer*,interactive-artifact/TableArtifact.tsx,mission-card.tsx},i18n/{en-US,zh-CN}.json,services/{chat,work-ledger}.ts,styles/surfaces/{artifact-space,composer.01-input}.css,utils/{assistant-error-display,composer-command,session-title,tool.failure}.ts}`，以及并行测试 `harness-slices-ac-ad-astra-remediation.test.ts` 与 `slices-ac-ad-coherence.test.ts`。
- **质量与验收红线**：不改写 OCV2 v1–v30 迁移；零 `any`、零 TypeScript 抑制；模块循环 `0/0/0`、包循环 `0`、Knip 生产 `0`；非 UI 改动配聚焦正向契约测试（唯一命名 `harness-round9-18241-remediation.test.ts` 等，严禁负向测试与 UI 自动化测试）；Overlay 重建后于隔离空闲端口 **`18245`** 以 **Node.js 可见有头 Chromium（`headless: false`）** 双语明暗实机复验，由主协调器 `read_file` 人工逐张视觉复核。

---

## 四阶段根因修复方案

### Phase 1：安全凭据、脱敏统一、供应商目录、包更新与 CLI（Slice AE — 14 项，全干净文件）
- `AE-01`（P1）：`cli/cmd/auth.ts` 拒绝显式空/空白 `provider` 参数导出，仅省略参数时导出全库。
- `AE-02`（P1）：`provider/error.ts` 对 `headers` 容器内所有非空字符串值统一脱敏为 `<redacted>`，与 `config/core.ts` 保持单一事实来源。
- `AE-03`（P1）：`provider/error.ts` 补齐 `Authorization`/`Proxy-Authorization` 全认证方案（含 `Basic`）脱敏、未加引号 `access_token`/`refresh_token`/`id_token` 脱敏及 URL `#fragment` 凭据参数清除。
- `AE-04`–`AE-07`（4 P2）：`auth/index.ts`、`cli/cmd/auth.ts`、`server/routes/auth.ts` 统一 `ProviderKeySchema`（禁空白/首尾空格/原型键），新增原子批量写入 `Auth.setMany`，拒绝 `<redacted>` 哨兵作为凭据值，并要求 OAuth 至少含一个非空 `access` 或 `refresh`。
- `AE-08`（P2）：`provider/removal.ts` 当项目移除无权断开全局凭据时实查凭据存在性并在 `residue` 中如实说明已保留全局凭据。
- `AE-09`（P2）：`provider/models.ts` 对 `limit.context`/`output`/`input` 强制非负整数校验（`z.number().int().min(0)`，兼容内置 `models-bootstrap.json` 未知上下文窗口与 TTS 输出大于文本上下文的真实模型元数据），拒绝负数与小数预算。
- `AE-11` & `AE-16`（P2 + P3）：`config/assistant-schemas.ts` 禁止 `package_updates.server_url` 携带 query/fragment；`package-update/client.ts` 基于 `new URL` 安全拼接 `pathname` 并要求非空去空白 `version`。
- `AE-12`（P2）：`cli/run-error.ts` 与 `cli/execution/diagnostics.ts` 解包 `AggregateError` 首要错误并按主错误类型给出数据库恢复建议而非盲推 `config validate`。
- `AE-14`（P3）：`coding-cli/index.ts` 校验显式绝对路径必须为可执行常规文件（非目录、非 Windows 不可执行扩展名）。
- `AE-17`（P3）：`util/wildcard.ts` 在 `matchGlob` 中优先判定 `pattern[p] === "*"` 再比较字面相等。

### Phase 2：文本工具、Windows CRLF/Unicode、Patch、LSP、QuickNote、交互产物与跨包（Slice AD + AE-10/AE-13 — 12 项，全干净文件）
- `AD-01`（P1）：`util/replace-exact.ts` 禁止字面匹配切开 `\r\n` 边界，统一规范化偏移回映，保证 Windows CRLF 替换/删除/多块编辑绝不插入多余 `\r` 空行。
- `AD-02` & `AD-08`（P2 + P3）：在 `packages/util/src/text-decoding.ts` 导出共享 `assertWellFormedUnicode` / `isWellFormedUnicode`（基于 `String.prototype.isWellFormed()`），同步接入 `quicknote/text-processor.ts`、`tool/write.ts`、`tool/edit.ts`、`tool/apply_patch.ts` 写入前拒收孤立代理对。
- `AD-03`（P2）：`interactive-artifact/schema.ts` 校验 `table@1` 列 ID 不含首尾空白且行对象键须与声明列 ID 对应（拒绝非规范首尾空格导致导出丢值）。
- `AD-04` / `AD-06` / `AD-10`（2 P2 + P3）：`patch/index.ts` 纯插入带 `*** End of File` 严格锚定末行（不匹配报错）；从文件最近真实换行决定分隔符并在无尾换行 EOF 保持原无尾换行；支持 `\r\n`/`\n`/`\r` 三种行分隔符与 `read` 一致。
- `AD-05`（P2）：`tool/text-file.ts` 导出共享 `assertTextBytesNotBinary`，在 `tool/edit.ts`、`tool/write.ts`、`patch/index.ts` 复用与 `read` 一致的 NUL/控制字节二进制拦截。
- `AD-07`（P2）：`lsp/typescript-service.ts` 使用现有大小写感知键去重提交与发现文件列表，消除 Windows 大小写别名双计报错。
- `AD-09`（P3）：`tool/edit.ts` 存在 `edits` 数组时明确拒绝顶层 `replaceAll` 字段。
- `AE-10`（P2）：`packages/channel-runtime/src/adapters/line.ts` 在分发首条消息前全量校验并归一化整个事件批，非法类型返回 `400 JSON` 零部分受理。
- `AE-13`（P2）：`packages/plugin/src/workspace-tree.ts` 复用跨平台路径冲突校验拒绝文件/目录前缀冲突与大小写冲突快照。

### Phase 3：引擎预算、事件单调时序、超前游标、跨项目指标、验收渲染、产物读取、决策日志与租约（Slice AC — 9 项，全干净文件）
- `AC-01`（P1）：`engine/model-task.ts` 收紧 `Budget` 为 `.strict()` 且非空；`engine/helpers.ts` 仅写入已定义字段；`task-api/metadata.ts` 用 `Budget.parse` 校验更新。
- `AC-03`（P2）：`protocol/store.ts` 在聚合追加事务内强制 `emitted_at` 单调不减（`>=` 同聚合已有最大 `emitted_at`），保障 `task.settled` 永不倒挂于引用的 disposition。
- `AC-04`（P2）：`server/routes/task-history.ts` 与 `server/routes/task-event-stream.ts` 校验持久 `after <= latestSequence`，超前游标返回结构化 `400` 错误而非静默跳过后续提交。
- `AC-05`（P2）：`metrics/store.ts` 在 `writeMetricResult` 事务内验证 `metric_spec_id` 归属同一 `task_id`，拒绝跨任务/跨项目绑定。
- `AC-06`（P2）：`acceptance/types.ts` `renderSpecsAsText` 完整渲染 `cwd`、`expectedExit`、`args`、`input`、`passLevel` 等评估关键字段。
- `AC-07`（P2）：`server/http-app.ts` 与 `server/routes/orchestrator-reads.ts` 在 `prepareTaskCreateDirectory` 前统一拦截空白 `x-opencorvus-request-id` 请求头返回 `400`，消除空头建仓/初始化 Git 后 500（零触碰并发脏文件 `task-create-preflight.ts`）。
- `AC-10`（P2）：`artifact-catalog/read.ts` 与 `artifact-catalog/text-window.ts` 统一先校验 locator 的 `task_id` 归属（跨任务抛 `ArtifactReadNotFoundError` → 404），再校验 `byte_offset`（越界抛 `ArtifactReadRangeError` → 400）。
- `AC-11`（P3）：`decision-log/index.ts` `append` 校验 `taskID` 存在于 `EngineTaskTable`（且若提供 `goalID` 校验同任务归属），拒绝孤立记录污染上下文。
- `AC-12`（P3）：`engine/control-lease.ts` 抽离共享安全整数过期计算原语，统一覆盖 `acquireControlLease` 与 `renewControlLease`。

### Phase 4：Overlay UI 交互、焦点栈、重连恢复与排版（Slice AF — 9 项，全干净文件，零触碰脏 `i18n`）
- `AF-01`（P2）：`scheduled-automations/{AutomationEditor.tsx,controller.ts,reads.ts}` 为新建/编辑统一保留初始快照并在脏态下经 `showAppDialog` 确认放弃（复用既有词条）。
- `AF-02`（P2）：`CommandPalette.tsx` + `ScheduledCalendarField.tsx` 打开命令面板前解析临时弹出层归属的持久触发控件作为退回目标，消除从时间选择器按 `Ctrl+K → Esc` 跌落 `BODY`。
- `AF-03`（P2）：`CommandPalette.commands.ts` + `app/navigation.ts` 键盘切换会话后按当前选择代次将焦点交接至目标可用输入框。
- `AF-04`（P2）：`scheduled-automations/{controller.ts,views.tsx}` 断线重连后自动重拉服务商就绪状态清除过时报错，并在手动重试成功后先转移焦点至搜索框/表单再卸载错误条。
- `AF-05`（P3）：`ConnectionBanner.tsx` + `conn-banner.css` + `settings.06-navigation-layout.css` 通过布局变量为离线/重连提示条预留顶部净空，杜绝遮挡设置页标题。
- `AF-06`（P3）：`ArchivePanel.tsx` 分离删除确认的取消信号与焦点归还，取消删除时精准回到触发该行的删除按钮。
- `AF-07`（P3）：`ScheduledCalendarField.tsx` 统一日历支持年份边界并将当前视图年份纳入下拉选项，消除 2100 年下拉框空白。
- `AF-08`（P3）：`ProjectLedgerGroup.tsx` + `app/work-ledger-actions.ts` 提交删除活动项目后将焦点移至相邻存活项目或全局输入框，禁止落入 `BODY`。
- `AF-09`（P3）：`project-runtime/views.tsx` 仅在弹出层挂载时设置 `aria-controls="projectRuntimeStatusPanel"`，消除关闭态悬挂引用。

---

## 交付与验收台账

| 阶段 | 提交 SHA | 覆盖项 | 验收实证 | 状态 |
| --- | --- | --- | --- | --- |
| **Round 9 四路 Astra 实机审计** | — | Slices AC–AF 共 48 项实证缺陷（2,035+ 探针 + 10 冷重启 + 341 屏截图，0 残留、0 仓内写入） | 主协调器完成源码核验与 9 张主证截图人工复核 | **已完成** |
| **Phase 1（安全/凭据/供应商/CLI 14 项）** | `f319e0022` | `AE-01`–`AE-09`, `AE-11`, `AE-12`, `AE-14`, `AE-16`, `AE-17` | `harness-round9-18241-remediation.test.ts`（14/14）、`auth-config-read-authority.test.ts`（7/7）、`opencorvus` `typecheck` 通过 | **已完成** |
| **Phase 2（工具/Patch/LSP/跨包 12 项）** | `ea0ca8a95` | `AD-01`–`AD-10`, `AE-10`, `AE-13` | `round9-18241-text-decoding.test.ts`、`round9-18241-workspace-tree.test.ts`、`round9-18241-line-webhook.test.ts`、`mainstream-adapters.test.ts`、`text-decoding.test.ts`、`harness-round10/11` 全绿；`util`/`plugin`/`channel-runtime` `typecheck` 通过 | **已完成** |
| **Phase 3（引擎/协议/指标/租约 9 项）** | `0f773106a` | `AC-01`, `AC-03`–`AC-07`, `AC-10`–`AC-12` | `harness-round9-18241-remediation.test.ts`、`round41-metricjson-bundle.test.ts`（6/6）、`control-lease-settlement.test.ts`（13/13）；`check:module-topology`（0/0/0 循环）、`check:package-topology`（0 循环）、`check:database-migrations`（v30）、`check:control-lease-owners`、`check:dead-code`（Knip 0）全绿 | **已完成** |
| **Phase 4（Overlay UI 9 项）** | `8c5a05755` | `AF-01`–`AF-09` | `overlay` `typecheck`、`check:i18n`（5,907 键）、`check:css-tokens`（14,967 引用 / 288 令牌）、`build` + `check:renderer-surface` 全绿；隔离端口 `18245` Node.js 可见有头 Chromium（`headless: false`）覆盖 `en-US` 浅色 `1440×900` 与 `zh-CN` 深色 `1280×720`（含真实断线/重连），主协调器 `read_file` 人工逐张复核全部 11 张复验截图（`01-af01` 至 `11-af04`，0 `pageerror`，`AF-05` 重叠面积 `0` 净空 `24px`，`18241`–`18245` 零监听残留） | **已完成** |
| **OpenAPI 与文档同步 + 规格归档** | `1f6147642` + 本提交 | `packages/sdk/openapi.json`、`packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`、本规格及 `specs/` 索引 | `api:routes-check --treeish HEAD`（70 文件 / 14 流全绿）、`docs:check --treeish HEAD`、`check:architecture-index` 与完整 `.husky/pre-push` 推送验收 | **已完成** |
