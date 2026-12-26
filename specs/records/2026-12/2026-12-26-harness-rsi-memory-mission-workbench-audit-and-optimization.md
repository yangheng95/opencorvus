# OpenCorvus Harness 深度实机审计（RSI / Memory / Mission / Workbench，Slices K–L 24 项确认缺陷）源码根因优化与实机复验方案

> **日期**：2026-12-26
> **状态**：已完成实机复验（已完成双路只读 Astra 实机取证、20 项零冲突根因优化、26/26 后端正向契约测试及隔离端口 `17955` 有头可见 Chromium 双语双主题 11 张截图人工逐图复核）
> **基线提交**：`c2750b9d5` → `362ced6e4`
> **实机取证基线（零仓内修改、零端口/进程/凭据残留）**：
> - **Slice K（后端智能与生命周期，隔离端口 `17951`）**：735 次真实 HTTP（Hypertext Transfer Protocol，超文本传输协议）请求、4 次服务端启动（3 次冷重启）、3 轮真实 `deepseek/deepseek-flash` 流式对话与 47 次计费记录（1,803,957 词元），坐实 **10 项不重复缺陷（1 P1 / 5 P2 / 4 P3）**（`K-01`–`K-10`），零残留监听。
> - **Slice L（可见有头 Chromium 深度工作台，隔离端口 `17952`）**：Node.js Playwright 有头可见浏览器（`headless: false`）双语双主题（`zh-CN` 浅色与 `en-US` 深色，`1440×900` 及 `1280×720` `110%` 舒适档）采集 **319 张高分辨率 PNG 截图**，4 轮真实 `deepseek/deepseek-flash` 流式对话与 4 类交互式产物，经主协调器人工逐图复核 10 张关键缺陷现场，坐实 **14 项不重复缺陷（0 P1 / 7 P2 / 7 P3）**（`L-01`–`L-14`），零残留监听。
> - **两路合计**：**24 项实证实机缺陷（1 P1 / 12 P2 / 11 P3）**；本次聚焦直接根治其中 **20 项高影响、零并行冲突的核心项（含 P1 `K-01`、11 项 P2 与 8 项 P3）**；其余 4 项（`K-06`、`K-09`、`L-11`、`L-13`）涉及跨契约或并行轨道脏文件（`vcs.ts` / `i18n/*.json`），显式登记并隔离留待后续波次收敛。

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
- `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与验收指标
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态或表面补丁；所有 LLM（Large Language Model，大语言模型）交互必须流式；全仓保持 `0` 显式 `any`、`0` TypeScript（TS）抑制注释、模块循环依赖 `0/0/0`、工作区包循环 `0`、Knip 死代码 `0`。
- **数据库兼容边界**：绝不改写已交付 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；本轮通过既有事务与域契约收口，无需破坏性 schema 变更。
- **测试规范**：
  - 后端非 UI（User Interface，用户界面）修复配聚焦**正向契约测试**（新建 `packages/opencorvus/test/harness-rsi-memory-mission-remediation.test.ts`），严禁新增、修改或保留负向测试。
  - 严禁新增、修改或运行任何 UI 自动化测试；Overlay UI 改动必须重建 `packages/overlay/dist-vite`，在隔离端口（`17955`）启动真实源码服务端 + **Node.js Playwright 有头可见 Chromium（`headless: false`）** 双语双主题实机截图并由主协调器人工逐图复核。
- **并行工作区安全围栏**：
  - 严禁触碰用户常驻安装版 `OpenCorvus`（`127.0.0.1:7878`）或生产库 `C:\Users\hengu\AppData\Local\OpenCorvus\data\opencorvus.db`。
  - 严格避让并行轨道未提交脏文件（`packages/opencorvus/src/{acp,file,memory/index,memory/search,permission,project/vcs,quicknote,server/error-handler,session/message,tool/memory}` 与 `packages/overlay/src/i18n/{en-US,zh-CN}.json` 等）；所有新文案复用现有已验证双语 i18n（Internationalization，国际化）键；仅按精确路径隔离提交并自动合并推送。

### 3. 已读源码、Astra 委托证据与人工视觉复核记录
- **Slice K 实机报告**（735 次 HTTP 请求，10 项确认项）：坐实 `K-01` 删除重建项目后 RSI（Recursive Self-Improvement，自进化）跨代泄露就绪统计、幂等去重与回滚权威、`K-02` 全局个人偏好整理偷绑无关空 Mission 草稿计费、`K-03` Windows Genome Git 长路径（>260 字符）锁失败被误报 `provider_unavailable`、`K-04` 重复恢复未归档 Mission 报 HTTP 500、`K-05` `habit_guard.model` 绕过 `provider/model` 校验报 HTTP 500、`K-07` 策略更新事件 `deploymentAfter: null`、`K-08` 畸形 JSON 破坏 RSI 域错误对象契约、`K-10` 纯空白专家团 `label` 零诊断安装。
- **Slice L 实机报告与人工逐图复核**（319 张有头截图，主协调器逐图复核 `149`/`158`/`254`/`208`/`103`/`302`/`161`/`165`/`60`/`316` 10 张关键现场）：确证 `L-01` 点击自进化建议静默丢失未保存个人偏好草稿、`L-02` `1280×720` 下自进化气泡遮挡通道页底部 `Edit` 按钮、`L-03` 今日用量浮标滞后设置页整轮、`L-04` 浮标弹窗输出 `输出 7,966 词元（其中推理 13,116 词元）` 矛盾表述、`L-05` 不可用通道编辑框默认勾选启用、`L-06` 超预算偏好草稿仍显示旧 `61 / 1,500` 且报错笼统、`L-07` 时间线键盘导航将整季度坍缩为 1 分钟、`L-08` 查看自进化详情关闭右栏后同一建议复现、`L-09` 操作日志标题直出 `policy`/`evolve`、`L-10` 筛选空态误称整个作用域无日志、`L-12` 命令面板有查询时仍提示 `Esc 关闭`、`L-14` 更新日志最近 6 个版本预览重复展示相同升级说明。
- **全仓源码核对**：已逐行阅读 `rsi/{operation-store,genome-git,contracts/genome,contracts/pointer,genome-repo,operator-policy,event-feed,publication-commit,gateway-daemon,trace-projection,rsi.sql}.ts`、`server/routes/{rsi,mission,global-memory}.ts`、`mission/retention.ts`、`config/{schema,effective}.ts`、`memory/{global-source,global-user-memory-facts,global-user-memory,organizer-runtime}.ts`、`session/llm.ts`、`usage/{usage.sql,index}.ts`、`packages/sdk/js/src/expert-squad-manifest-v2.ts`、`overlay/src/services/usage.ts` 及 `overlay/src/components/{RsiEvolutionBubbleHost,ConfigDialogHost,FloatingStatusHud,hud-readings,CommandPalette,interactive-artifact/TimelineArtifact,settings/UsagePanel,settings/ChannelsPanel,settings/ReleaseNotesPanel,settings/rsi-genome/AuditLog,settings/memory-context/GlobalPreferencesSection}.tsx`。

---

## 分批次源码根因整改设计

### Batch A：后端核心智能、持久化与 API 契约根治（9 项）

| 编号 | 来源 ID | 级别 | 单一事实来源根治方案 | 目标文件 |
| --- | --- | --- | --- | --- |
| **A-01** | `K-01` | **P1** | `rsi/operation-store.ts` 的 `settleUnavailableScopes(db, deletingProjectID)` 在保留 SQLite 复合外键（`rsi_activation(scope_key, id)`）与审计历史的前提下，读取待删项目持久 `generation`，为 `project:<id>` 的历史 `rsi_operation` 写入 `result.retiredProjectGeneration = generation` 并将幂等键归档命名空间化为 `retired:<generation>:<idem>`，同时删除残留 `rsi_genome_pointer`；`operation-store.ts`、`trace-projection.ts`、`publication-commit.ts`、`gateway-daemon.ts` 与 `genome-repo.ts` 全部按 `retiredProjectGeneration IS NULL` 过滤活跃世代。同目录重建项目 100% 干净起步，旧激活回滚返回 `422 generation_never_activated`，彻底消除跨代就绪污染、幂等误命中与旧激活回滚。 | `rsi/{operation-store,trace-projection,publication-commit,gateway-daemon,genome-repo}.ts` |
| **A-02** | `K-02` | P2 | `usage/usage.sql.ts` 新增 `"global-memory"` `UsagePurpose`；`session/llm.ts` 与 `memory/organizer-runtime.ts` 支持可选 `usagePurpose` 与 `omitSessionAttribution`；`memory/global-user-memory.ts` 区分真实证据归属会话与配置回退读取：纯全局偏好笔记（无 `sourceSessionID`）组织时不再把无关最新空 Mission 草稿作为计费会话，以 `usagePurpose: "global-memory"` 且 `session_id: null` 入账全局用量。 | `usage/usage.sql.ts`, `session/llm.ts`, `memory/organizer-runtime.ts`, `memory/global-user-memory.ts` |
| **A-03** | `K-03` | P2 | `rsi/genome-git.ts` 在 `runGitPlumbingSync()` 对 Windows 统一前置 `-c core.longpaths=true`，并在 Git 执行失败边界抛出具名 `GenomeGitError`（携带脱敏诊断）；`rsi/contracts/genome.ts` 的 `domainError()` 将 `GenomeGitError` 映射为 `genome_corrupt` 而非 `provider_unavailable`。 | `rsi/genome-git.ts`, `rsi/types.ts`, `rsi/contracts/genome.ts` |
| **A-04** | `K-04` | P2 | `mission/retention.ts` 与 `server/routes/mission.ts`：在事务性 `commitMissionArchiveRetention` 中增加无归档状态幂等分支——对 `archived: false` 且无删除意向、当前 `time_archived IS NULL` 的 Mission 幂等返回当前记录（HTTP 200）；若确已归档但缺少已关闭执行轮次，抛出已映射到 HTTP 409 的 `MissionSessionAuthorityError`，彻底消除 HTTP 500 `UnknownError`。 | `mission/retention.ts`, `server/routes/mission.ts` |
| **A-05** | `K-05` | P2 | `config/schema.ts`：为 `HabitGuardConfig.model` 增加与 `ModelId` 同源的 `isModelReference` 校验，使畸形 `habit_guard.model` 在配置合并验证阶段即返回 HTTP 400 而非进入 Provider 解析抛 500。 | `config/schema.ts` |
| **A-06** | `K-07` | P3 | `rsi/event-feed.ts`：对不创建新激活但推进部署修订号的 `policy_update` 审计事件，由 `before` 派生 `deploymentAfter: { ...before, revision: before.revision + 1 }`，消除事件流与恢复游标修订号自相矛盾。 | `rsi/event-feed.ts` |
| **A-07** | `K-08` | P3 | `server/routes/rsi.ts`：在 `createRsiRoutes` 子应用注册 `app.use("*", ...)` 拦截中间件，将畸形 JSON 请求体解析错误（`SyntaxError` / 400 `HTTPException`）统一转由 `handleRsiDomainError(c, new RsiDomainError("invalid_request", {}, ...))` 输出，严格保持 RSI 域错误对象契约。 | `server/routes/rsi.ts` |
| **A-08** | `K-10` | P3 | `packages/sdk/js/src/expert-squad-manifest-v2.ts`：对顶层 `label`、`selector.summary` 与 `selector.selection_guidance` 统一启用已有的 `NonBlankStringSchema`，拒绝纯空白标签安装。 | `packages/sdk/js/src/expert-squad-manifest-v2.ts` |
| **A-09** | `L-06`（后端） | P2 | `server/routes/global-memory.ts`：在 `CapacityExceededError` 返回 HTTP 400 时，于 `badRequestBody` 的 `issues` 中附带结构化 `code: "global_user_memory_capacity_exceeded"` 及 `tokenCount`/`tokenLimit` 数值，供前端直接本地化展示。 | `server/routes/global-memory.ts` |

---

### Batch B：Overlay 前端交互、数据一致与体验细节根治（11 项）

| 编号 | 来源 ID | 级别 | 单一事实来源根治方案 | 目标文件 |
| --- | --- | --- | --- | --- |
| **B-01** | `L-01` | P2 | `settings/memory-context/GlobalPreferencesSection.tsx`：将个人偏好编辑态与未保存草稿按 `(authorityRevision, documentRevision)` 保存在模块级持久信号中，无论经由自进化链接、侧栏切换或关闭重开设置，草稿均完整保留直至用户显式保存或取消。 | `GlobalPreferencesSection.tsx` |
| **B-02** | `L-02`, `L-08` | P2 / P3 | `RsiEvolutionBubbleHost.tsx`：① 当设置页打开（`dialogStore.config.open`）时延后非关键主动建议气泡渲染，彻底消除对设置底部控件（如通道页 `Edit`）的遮挡，同时保留关键置顶告警；② `navigateToOpportunity` 在 `await openRsiDock(...)` 成功后无条件调用 `dismissProactiveOpportunity(opp)`（不再受组件卸载后的 `!disposed` 阻断），关闭自进化右栏不再反复弹回同一建议。 | `RsiEvolutionBubbleHost.tsx` |
| **B-03** | `L-03` | P2 | `services/usage.ts`、`hud-readings.tsx`、`settings/UsagePanel.tsx`：在 `services/usage.ts` 建立单一共享今日用量读取信号与失效版本号；`loadUsageStatistics({ period: "day" })` 成功即同步发布，设置页加载任意周期也自动同步/触发今日读数刷新，消除浮标与设置页跨轮不一致。 | `services/usage.ts`, `hud-readings.tsx`, `UsagePanel.tsx` |
| **B-04** | `L-04` | P2 | `FloatingStatusHud.tsx`：将 `reasoningTokens` 从 `output` 行内括注移出，使用已有 `t("usage.token_reasoning")` 键渲染为与 `output` 平行的独立兄弟行，与完整用量页分桶口径 100% 一致。 | `FloatingStatusHud.tsx` |
| **B-05** | `L-05` | P2 | `settings/ChannelsPanel.tsx`：对 `runtime_status === "unavailable"` 通道，在编辑弹窗内突出展示不可用状态警告横幅，按实际持久化配置展示布尔开关（未配置默认关闭 `false`）并禁用切换，彻底消除不可用通道显示“已勾选启用”。 | `ChannelsPanel.tsx` |
| **B-06** | `L-06` | P2 | `settings/memory-context/GlobalPreferencesSection.tsx`：编辑态实时估算草稿词元数并直接显示 `草稿词元 / 上限`（超限时高亮警示）；捕获服务端 `CapacityExceededError` 结构化超限信息后展示含精确估算值与上限的本地化错误提示。 | `GlobalPreferencesSection.tsx` |
| **B-07** | `L-07` | P2 | `interactive-artifact/TimelineArtifact.tsx`：统一键盘与定位行为——键盘选中已在当前可见时间窗内的节点时保持视窗不变；跨屏定位或点击「定位所选」调用 `timeline.focus(id, { animation: allowsMotion(), zoom: false })`，彻底杜绝点事件将整季度坍缩为 1 分钟窗口。 | `TimelineArtifact.tsx` |
| **B-08** | `L-09`, `L-10` | P3 | `settings/rsi-genome/AuditLog.tsx`：① 当 `entry.title` 为原始内部操作枚举（`policy`/`evolve`/`rollback`/`promote`/`approve`/`cancel`/`edit_asset`/`skill_action`）时，主标题改用本地化 `auditActionLabel(entry.action)`；② 筛选非 `all` 且结果为空时区分展示筛选空态并提供一键切回 `t("rsi.logs.filter.all")` 按钮。 | `AuditLog.tsx` |
| **B-09** | `L-12` | P3 | `CommandPalette.tsx`：底栏 Escape 快捷键提示复用 `resolveClearableSearchEscape(query()) === "clear"`，非空查询时显示 `Esc` + `t("common.clear")`，空查询时显示 `Esc` + `t("cmdk.hint_close")`。 | `CommandPalette.tsx` |
| **B-10** | `L-14` | P3 | `settings/ReleaseNotesPanel.tsx`：解析更新日志列表项时保留所属章节标题，未筛选预览优先跳过「升级前请读 / Before upgrading / 升级说明 / Upgrade Notes」等重复升级模板段落而选取首个版本专属变更项，详情页仍保留完整升级说明。 | `ReleaseNotesPanel.tsx` |

---

## 验收与实机复验计划

1. **后端正向契约回归测试**：新建 `packages/opencorvus/test/harness-rsi-memory-mission-remediation.test.ts` 覆盖 `A-01`–`A-09` 全部正向契约，并重跑受影响既有测试（`wave12-rsi.test.ts`、`memory/personal-preferences-and-welcome-suggestions.test.ts`、`expert-squad` 清单单测等）。
2. **静态与架构门禁**：运行 `packages/opencorvus` `typecheck`、`packages/sdk/js` `typecheck`、`packages/overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build:vite`、全仓 `check:package-topology`、`check:module-topology`、`check:architecture-index`、`check:dead-code`、`docs:check`。
3. **隔离实机复验（端口 `17955` + Node.js Playwright 有头可见 Chromium `headless: false`）**：
   - 在全新隔离环境与端口 `17955` 启动最新源码服务端与重建的 `packages/overlay/dist-vite`；
   - 后端实测验证 `K-01`（删项目重建后旧 RSI 计数与回滚完全隔离）、`K-04`（未归档 Mission 恢复幂等 200）、`K-05`（畸形 `habit_guard.model` 返回 400）、`K-08`（畸形 JSON 返回 RSI 域错误对象）；
   - 有头可见 Chromium 双语双主题（`zh-CN` 浅色 + `en-US` 深色）逐项截图并人工复核 `L-01`、`L-02`、`L-04`、`L-05`、`L-06`、`L-07`、`L-09`/`L-10`、`L-12`、`L-14`，确认 0 控制台错误、0 页面异常与 0 残留监听；
   - 回填下方台账，按精确路径隔离提交并自动合并推送至 `origin/main`。

---

## 交付与验收台账

| 阶段 | 提交 SHA | 覆盖项 | 门禁与实机复验状态 |
| --- | --- | --- | --- |
| **Spec 落盘** | `7255b7c8e` | Slices K–L 24 项实机取证与 20 项零冲突根因整改蓝图 | 已完成（同步登记至 `specs/README.md` 与 `specs/records/2026-12/README.md`） |
| **Batch A（后端与 SDK 根治）** | `60c89a8aa` | `K-01`, `K-02`, `K-03`, `K-04`, `K-05`, `K-07`, `K-08`, `K-10`, `L-06`(后端) | 26/26 正向契约测试通过（166 assertions：`harness-rsi-memory-mission-remediation.test.ts` 9/9、`wave12-rsi.test.ts` 7/7、`personal-preferences-and-welcome-suggestions.test.ts` 10/10）；`opencorvus` / `sdk/js` typecheck 与构建通过；隔离实机接口 `K-04`(200) / `K-05`(400) / `K-07`(200) / `K-08`(400 `invalid_request`) 通过 |
| **Batch B（Overlay 前端根治）** | `7a01b4a95` | `L-01`, `L-02`, `L-03`, `L-04`, `L-05`, `L-06`, `L-07`, `L-08`, `L-09`, `L-10`, `L-12`, `L-14` | `overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build:vite` 全通过；全仓 `check:package-topology` / `check:module-topology` (0/0/0 cycles) / `check:architecture-index` / `check:dead-code` (Knip 0) 全通过 |
| **终局实机复验与台账收口** | 本次提交 | 隔离端口 `17955` + Node.js Playwright 有头可见 Chromium（`headless: false`）双语双主题 11 张高分辨率截图人工逐图复核 | `kl01`–`kl11` 全数人工复核通过（`zh-CN` 浅色 + `en-US` 深色，0 页面异常、0 残留监听）；注：`K-06`/`K-09`/`L-11`/`L-13` 涉及并行轨道脏文件，按围栏留待后续波次收敛 |
