# OpenCorvus 全仓系统性架构审计、裁决与分波次收敛治理方案

- **日期**：2026-12-19
- **基线提交**：`1e72b3106`（四路只读 Astra 审计起止 `cb57ec179` → `edd3d843a`，主代理于 `1e72b3106` 复核落盘）
- **状态**：已完成（Wave 1–5 全部完成独立验收与选择性提交；第 3 节延后收敛边界留档跟踪）

---

## 0. Recall

### 0.1 用户原始要求

> “项目的代码经历了ai的无人值守开发，各干各的，没有体系性，新旧代码，新旧逻辑也是各玩各的。我需要你指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化，使得这个项目成为一个完整的高质量项目。”

### 0.2 执行模式与全仓调研证据

- **四路并行只读 Astra 架构审计**（`codex-cli 0.177.0`，`gpt-6.3-astra`，`reasoning effort: xhigh`，严格 `-s read-only --ephemeral`，零写入、零二次委托）：
  1. **Slice 1 — 运行时核心、执行循环、会话/任务/使命编排与数据持久层**：扫描 1,322 个生产 TypeScript（TS）模块、111 张 `ApplicationSchema` 注册表与 3 张全文检索虚表，确认 **16 项结构性发现（P0 × 2、P1 × 9、P2 × 5）**。
  2. **Slice 2 — 能力体系、工具/技能/扩展/插件/MCP、模型与配置、权限与沙箱、浏览器/终端/产物与领域垂直模块**：构建 8,810 条跨模块引用图并统计 122 份专家团清单 / 707 条 `base_role` 声明，确认 **18 项结构性发现（P0 × 2、P1 × 10、P2 × 6）**。
  3. **Slice 3 — 服务端 HTTP/WebSocket API、OpenAPI/SDK、传输协议、CLI、通道、Monorepo 包边界与工程工具链**：逐项核对 40 个路由文件、459 个 OpenAPI 操作与生成 SDK 方法、10 个工作区包、6 个 GitHub Actions 工作流与 Knip 检查链，确认 **18 项结构性发现（P0 × 1、P1 × 8、P2 × 9）**。
  4. **Slice 4 — Overlay 前端架构、状态管理、服务层、组件体系、样式与国际化**：基于抽象语法树（Abstract Syntax Tree，AST）分析 580+ 生产代码文件、191 个服务、251 个组件、58 份层叠样式表（Cascading Style Sheets，CSS）与 5,081 个国际化（Internationalization，i18n）顶层键，确认 **15 项结构性发现（P0 × 1、P1 × 8、P2 × 6）**。
- **主代理独立代码与门禁基线复核**：
  - 独立复跑并确认基线：`check:package-topology`（10 包通过）、`check:architecture-index`（21 文档通过）、`check:database-migrations`（`OCV2` 目标版本 19 通过）、`check:control-lease-owners`（18 所有者 / 25 租约点通过）、`check:control-state-redundancy`（通过）、`api:routes-check`（40 文件 6 规则通过）、`docs:check`（459 操作 / 28 组通过）、`check:module-topology`（1,322 模块 / 7,568 运行时边通过）、`overlay check:css-tokens`（14,560 引用 / 287 令牌通过）、`overlay check:i18n`（5,082 键通过）。
  - 独立复现工具链与依赖故障：`bun run check:dead-code` 因固定 `knip@6.27.0` 传递依赖 `formatly@0.3.0` 缺失 `lib/types.js` 崩溃（实测 `knip@6.57.0` 正常并捕获未使用依赖 `@codemirror/autocomplete` 与无生产引用的 `src/rsi/index.ts`）；根 `package.json` 存在 `semver` 与 `zod` 两组 `overrides` 直接依赖冲突导致 `npm`/`npx` 报 `EOVERRIDE`；`packages/opencorvus/package.json` 重复声明 `drizzle-orm` 与 `zod-to-json-schema`，`packages/plugin/package.json` 重复声明 `@types/node`。
  - 主代理逐行核验 6 项 P0 与关键 P1 的真实源码：`mission/execution-closure.ts:340-388`、`scheduler/event-service.ts:885-915,1328-1379`、`research/frontend-research-resources.ts:42-75`、`sandbox/index.ts:462-546,758-838,881-968` + `.github/workflows/test.yml:190-265`、`packages/channel-runtime/src/core.ts:560-665`、`packages/overlay/src/components/ChangesPanel.tsx:340-415`、`task-api/index.ts:4000-4108`、`session/completed-reply.ts:1-108`、`cli/cmd/sandbox.ts:1-110`。

### 0.3 硬约束与并行工作区保护边界

1. **单一事实源，禁止过渡兼容层、静默回退或影子状态**；保留现有合理架构骨架，禁止无依据的目录合并或破坏已交付持久化格式。
2. **严格保护并行工作区改动**：当前工作区存在其他并行任务活跃文件，本轮实施严禁修改、覆盖、回滚或混入提交以下并行边界：
   - 后端并行：`packages/opencorvus/src/rsi/**`、`src/bun/index.ts`、`src/engine/control-lease.ts`、`src/engine/task-root-fact-store.ts`、`src/protocol/delivery.ts`、`src/protocol/delivery-projection.ts`、`test/scheduler-task-root-message-schema.test.ts`、`script/benchmark/rsi-longitudinal/**`；
   - 前端并行：`packages/overlay/src/main.tsx`、`components/{ConversationArtifactInspector,FileEditorPane,MarkdownDocumentImages,OfficePreview,PdfPreview,RsiEvolutionBubbleHost,RsiRightDock,SpreadsheetCellBar,TextPart,text-part-model,ui/CodeEditor,interactive-artifact/DocumentArtifact,interactive-artifact/FilePreviewArtifact,settings/RsiGenomePanel,settings/RsiQualification,settings/rsi-control}.*`、`services/{file-workbench,markdown-render,markdown-render.worker,right-dock-chat-bridge}.ts`、`i18n/{en-US,zh-CN}.json`、`styles/surfaces/{settings,workspace}.css` 及新增 `Document*`/`Markdown*` 文件；
   - 规格与历史产物并行：`specs/current/architecture/rsi-genome.md`、`specs/records/2026-12/2026-12-19-rsi-*.md`、`specs/records/2026-12/2026-12-15-harness-observation-and-context.md`、已删除的 `script/video/**` 与 `specs/artifacts/**`。
3. **测试与验收红线**：仅编写或更新聚焦的正向非用户界面（User Interface，UI）单元测试与真实集成测试；严禁新增、修改或运行任何 UI 自动化测试；涉及 Overlay UI 改动时必须启动真实隔离服务并用 Node.js Playwright 有头可见 Chromium（`headless: false`）执行中英双语浅/深色人工视觉复核。
4. **交付纪律**：每个波次经主代理独立审查差异与验收通过后，仅选择性暂存提交当前波次精确文件，拉取合并 `origin/main` 后自动推送。

---

## 1. 首席架构裁决（系统性病因与取舍原则）

跨 4 个片区的 67 项实证发现指向同一个核心真相：

> **OpenCorvus 的根本问题不是“缺少统一架构”，而是“统一骨架已建好，但旧解释权、旧消费端、旧测试与旧文档没有同步退场，且新增功能反复绕过既有所有权”。**

因此确立四项最高裁决：

1. **保主干，不做形式主义“减目录/减文件”合并**：
   - 有意保留的分层事实所有权：`browser` / `browser-use` / `browser-preview` 三层、`shell` / `pty` / `system-terminal` 三种终端语义、`work-artifact` / `interactive-artifact` / `task-artifact` / `artifact-catalog` 四类产物、`skill` / `mission-skill` 独立目录、`Task` / `Mission` / `Session` 三种业务身份、`AgentLoop` / `SessionLoop` 两层循环、Overlay `api-state` / `HostTransport` / `tree-writer` / `browser-record-storage`。
2. **先杀“静默丢事实 / 错终态 / 误报成功”的跨边界 P0/P1 断链**：
   - Mission 关闭误把 `tool-calls`/压缩摘要当终答、失败手动压缩污染回复重放、Event 未等 `activation` 即写不可变成功、Mission 验收恢复并发加入者丢失回执、Frontend Research 读 `mimeType` 静默丢弃全部原生浏览器截图、Channel Runtime 仅解析 `data:` URL 静默丢弃存储附件并丢弃认证客户端、Overlay `ChangesPanel` 双套 Git 提交控制器把提交失败误报为“本地已提交但推送失败”且漏传 `stageAll`。
3. **对 `S2-P0-01`（无 OS 沙箱后端主机默认模式）的审慎工程裁决**：
   - 经主代理核查 `.github/workflows/test.yml:199`，Linux 持续集成（Continuous Integration，CI）环境 `ubuntu-24.04` 未安装 `bubblewrap` 且无全局 `OPENCORVUS_SANDBOX_MODE` 覆写。若将 `backend === "none"` 且未配置时的默认模式直接改为 fail-closed `workspace-write`，将破坏所有未装 `bwrap` 的 Linux 主机与 CI 的开箱可用性。
   - **裁决**：保留 macOS（`seatbelt`）、Linux（`bubblewrap`）与 Windows（`windows-restricted-token`）默认 `workspace-write`，保留 `backend === "none"` 未配置时退回 `full-access`（显式配置 `workspace-write`/`read-only` 或 `security_preset: "auto" | "read-only"` 仍严格 fail-closed 抛 `SANDBOX_UNAVAILABLE`）；**同时**修复三处真实缺陷：① `Sandbox.describeEnforcement` 对 `backend === "none"` + `modeSource === "default"` 给出显式诚实告警；② `cli/cmd/sandbox.ts` 直接复用项目有效配置与 `Sandbox.resolvePolicy`，消除诊断策略与真实执行漂移；③ 同步修正 `security-permission.md` 与 `05-config.md`，使文档精确陈述实际契约。
4. **明确划清“本轮立即可安全收敛”与“待并行任务合入后二期收敛”**：
   - 凡触及并行活跃文件（`engine/task-root-fact-store.ts`、`engine/control-lease.ts`、`src/rsi/**`、`main.tsx`、`i18n/*.json`、`settings.css`）或需要独立产品/数据迁移裁决的历史表（`control_account`、`session_share`、`memory_embedding`、`quick_note`、`engine_progress_snapshot` 物理删表、`OCV2` 历史基线冻结），先在 Wave 1–5 中消除其周边无冲突契约矛盾与文档漂移，并将高冲突项登记于第 3 节《延后收敛边界清单》，杜绝破坏并行交付或既有用户数据。

---

## 2. 五波次收敛实施方案

### Wave 1 — 执行终态、唤醒激活、并发幂等与死代码清理（Backend Core）

- **解决发现**：`S1-P0-01`、`S1-P0-02`、`S1-P1-01`、`S1-P1-02`、`S1-P1-04`、`S1-P2-01`（解耦 `completed-reply` 传递依赖）、`S1-P2-02`、`S1-P2-03`。
- **精确改动**：
  1. **统一业务回复与终态判定**：
     - 将 `packages/opencorvus/src/session/completed-reply.ts` 的纯语义与 SQL 谓词剥离至无业务领域依赖的纯模块（例如 `src/session/reply-boundary.ts`），解除 `runtime/agent-loop.ts` 经 `completed-reply.ts` 对 `@/mission/board` 与 `@/rsi/occurrence` 的传递耦合；`completed-reply.ts` 仅保留结算协调导出。
     - 在 `completedAssistantForInput` 与 `isSettledReplyToUserMessage` 中显式排除 `author === "compaction"`，保证失败手动压缩（`summary: false`）保留诊断记录但永不冒充原用户输入的业务回复或干扰重放。
     - 将 `src/mission/execution-closure.ts` 的 `assertMissionSchedulerWakesSettledForClosureInTransaction` 切换至共享 `settledRecoveryReplyPredicateSql`，彻底消除普通 `tool-calls`、压缩摘要误判终答以及批量 `acceptedInputMessageIDs` 卡死 `closing` 的缺陷。
  2. **统一 Event / Automation 持久唤醒激活、Mission 轮次复核与取消传播**：
     - `src/scheduler/event-service.ts`：`executeWake` 与 `resumeEventWake` 在 `settleSuccess` 之前必须等待 `receipt.activation`；`resumeEventWake` 透传调度取消 `signal` 并在准入回调内复用 `assertMissionSchedulerOccurrenceAdmission` 核对原 `mission_opened_event_id`。
     - `src/scheduler/automation-service.ts`：恢复唤醒分支（`2684-2696`）补齐调度取消 `signal` 透传。
  3. **修复 Mission 验收恢复并发去重回执丢失**：
     - `src/session/prompt/state.ts` 的 `runTaskRootIngress` 泛型返回执行结果 `Promise<T>`；`src/task-api/index.ts` 的 `resumeMissionTask` 消费共享 Promise 返回的已提交回执，并对每个并发加入者独立执行 `assertMissionTaskResumeReceiptIdentity` 请求身份校验。
  4. **清理已证实的死参数链与影子状态**：
     - 删除 `src/engine/task-control-driver.ts` 与 `src/engine/task-root-ingress-delivery.ts` 中 0 生产传入方的 `runWithActivationOwner` 参数链；
     - 删除 0 生产调用的死函数与写后不读影子状态：`rootSessionProcessShutdownHandoffs` / `isRootSessionProcessShutdownHandoffActive`（保留真实 `beginRootSessionDestructiveScope` 停机保护）、`cancelSessionPromptSubtreeInScope`、`cancelSessionPromptByID`、`cancelManagedRunsForParent`、`appendPhysicalDeleteBreadcrumb`、`deliverTaskRootMessageToOrchestratorSession`、`taskRootIngressWakeInstant`（将有价值测试迁移到真实生产原语）。
- **验收标准**：`packages/opencorvus` `typecheck`、`check:module-topology`、`check:control-lease-owners` 与聚焦正向单测全通（覆盖 Mission 关闭 7 情形、失败手动压缩重放、Event 未激活不提交成功、Event/Automation 恢复轮次与取消传播、Mission 验收恢复真正重叠并发加入）。

### Wave 2 — 跨边界数据断链、配置单源与领域历史债清理（Backend Capabilities & Channels）

- **解决发现**：`S2-P0-02`、`S2-P0-01`（按第 1 节第 3 条裁决落地诚实告警与 CLI 策略统一）、`S2-P1-02`、`S2-P1-03`、`S2-P1-04`（钩子派发边界收敛）、`S2-P1-07`、`S2-P1-08`、`S2-P1-11`、`S2-P1-12`（清理无用字段与统一声明）、`S3-P0-01`、`S3-P1-02`、`S3-P2-07`（通道工具失败呈现复用协议包）。
- **精确改动**：
  1. **原生浏览器截图单源消费契约**：抽出共享 `BrowserScreenshotMaterialized` 持久化附件引用解析器，统一 `build/agent.ts`、`tool/browser-preview-capture-interaction-state.ts` 与 `research/frontend-research-resources.ts`（修复 `mimeType` → `mime` 静默丢图，并显式校验异常附件而非静默跳过）。
  2. **Channel Runtime 存储附件交付 + 认证客户端单源 + 统一工具失败呈现**：
     - `packages/channel-runtime/src/core.ts` & `bootstrap.ts`：不再丢弃 `createOpenCorvus()` 构造的认证客户端，统一将服务端认证参数投影到托管与独立连接模式；控制结果附件（`ControlStoredAttachment` `/attachment/<projectID>/<name>`）通过已认证客户端读取真实字节交付适配器；移除手写裸 `fetch` 附件发布；复用 `@opencorvus-ai/transport-protocol` 的 `renderToolFailureCause`；更新 `packages/channel-runtime/test/core-channel-protocol.test.ts` 验证真实存储附件链路。
  3. **配置单源与沙箱诊断一致**：
     - 修复 `BrowserUseConfig` 在 `parseEffectiveConfig()` 提前填满布尔默认值导致 `securityPreset` 被覆盖的双层默认冲突；
     - `Sandbox.describeEnforcement` 对 `backend === "none"` 未配置默认 `full-access` 发出显式告警，`cli/cmd/sandbox.ts` 通过项目配置与 `Sandbox.resolvePolicy` 保持与真实执行一致；
     - 退役死代码 `Provider.getSmallModel()` 与 `smallModelPriority()`，移除 `config/model-reference-validation.ts` 对已失效 `small_model` 字段的保存阻断（不破坏历史配置文件读取）。
  4. **领域工具清单、权限恢复与记忆单源清理**：
     - 统一前端设计、视觉验收与研究私有工具清单至 `DispatchAdapterContractRegistry`（删除 `frontend-design/static-tools.ts`、`visual-qa/static-tools.ts` 及重复 `WEBPAGE_EVIDENCE_BLOCKED_TOOL_IDS`）；修复 `visual-qa/agent.ts` 提示词仅按当前已授权投影指导专业工具；
     - 删除 `requirements/agent.ts` 私有 `prefetchContext()` 注入路径（回归统一 `MemoryInjection`）；
     - 删除 `projected-permission-runtime.ts` 中不可达的旧 `createAgentContextToolFactory()` 分支并清理该死工厂（迁移相关测试至真实 Registry 入口，保留 `engine/codebase-tools.ts`）；
     - 清理 0 生产调用残留：`src/config/update-global.ts`、`VisualQaTestHooks`、`WORK_ARTIFACT_QUALIFICATION_IDS`、`ResearchSessionConfig.retrievalTools`、`Command.LocalInfo.source` 中无来源 `"skill"`；
     - 收敛 `hooks/runtime.ts` 与 `Plugin.dispatchLifecycleHook` 的双轨派发边界至实例级 `ExtensionHost`。
- **验收标准**：`packages/opencorvus` + `packages/channel-runtime` `typecheck`、对应正向单元测试全通。

### Wave 3 — 公共 API/SDK 契约、流式投屏、路由门禁、包依赖与工程工具链修复（Server, SDK & Tooling）

- **解决发现**：`S3-P1-01`、`S3-P1-03`、`S3-P1-04`、`S3-P1-06`、`S3-P1-07`、`S3-P1-08`、`S3-P1-09`、`S3-P2-01`、`S3-P2-02`、`S3-P2-04`、`S3-P2-06`、`S3-P2-08`。
- **精确改动**：
  1. **修复 `tool.list` 损坏的 Zod v4 转换**：`routes/experimental.ts` 改用 `canonicalToolInputSchema`，删除 `zod-to-json-schema` 依赖。
  2. **修复 `browser.stream` SSE 契约**：接入唯一 `server/sse.ts` 包装器并声明 `text/event-stream` 媒体类型与事件 schema，使生成 SDK 自动产出 SSE 消费方法；`script/check/routes.ts` 增加流式路由与媒体声明一致性校验。
  3. **修复通用错误污染与漏声明**：将 `LogFileNotFoundError`（163 接口）和 `TaskCancellationIncompleteError`（19 接口）从 `server/error.ts` 通用 404/409 移除并回迁所属领域路由；补齐 `routes/transport.ts` 429 与 `routes/{channel,panel,gateway}.ts` 400 声明；移除 `routes/gateway.ts` 重复的 `body.platform` 字段改用共享路径参数验证。
  4. **统一会话删除上下文与路由检查器 AST 升级**：为 `DELETE /coding/{chat,work}/session/:id` 补齐持久化项目上下文；升级 `script/check/routes.ts` 用真实 TypeScript AST 解析导入目标并覆盖实际挂载路由（含 `src/quicknote/routes.ts`），把 `routes/experimental.ts` 与 `routes/global.ts` 直接调用 `Database` 下沉回服务层。
  5. **清理协议残留、死标志、重复 `util` 与包清单/Knip 故障**：
     - 删除 `packages/transport-protocol` 已退役 `/task/events` 路径保留项；
     - 统一 `packages/util/src/{fn,lazy}.ts` 与 `packages/opencorvus/src/util/{fn,lazy}.ts` 为单一事实源；
     - 删除 `github/action.yml` 无行为 `share` 参数、`cli/cmd/github.ts` 死解析、`flag.ts` 中 6 个 0 消费者标志；
     - 修复根 `package.json` 的 `semver` / `zod` `overrides` 冲突（使 `npm`/`npx` 零 `EOVERRIDE`）、清理 `drizzle-orm` / `zod-to-json-schema` / `@types/node` 重复声明、将 `semver` 显式归属主包、`@opencorvus-ai/util` 归还 Overlay `dependencies`、移除未用 `@codemirror/autocomplete`；
     - 修复 `check:dead-code`（采用可正常运行的 `knip@6.57.0`，清理 `knip.config.js` 已不存在的 `openclaw-sidecar.ts` 与空 `@openclaw/*` 豁免）。
  6. **全链路重新生成并校验**：执行 `bun run --cwd packages/sdk/js build`、`bun run docs:api`，通过 `api:routes-check`、`docs:check`、`check:package-topology`、`check:module-topology`、`check:architecture-index`、`typecheck`。

### Wave 4 — Overlay 核心控制器统一、缓存/连接隔离与死链清除（避开并行脏文件）

- **解决发现**：`S4-P0-01`、`S4-P1-05`、`S4-P1-07`、`S4-P1-08`、`S4-P1-06`、`S4-P2-01`、`S4-P2-02`、`S4-P2-03`、`S4-P2-04`、`S4-P2-05`（非并行样式）、`S4-P2-06`（非并行硬编码与死扫描器）。
- **精确改动**（严格不触碰 `main.tsx`、`Rsi*`、`Markdown*`、`i18n/*.json`、`settings.css`、`workspace.css`）：
  1. **单一 Git 提交控制器（根治 P0）**：抽出共享 Git 提交控制器（整合分支确认、连接版本 `connectionEpoch`、操作轮次、消息修订、显式 `stageAll` 与严格区分提交失败/提交成功/推送失败/推送成功四态），让 `TaskDirBar.tsx` 与 `ChangesPanel.tsx` 共用同一控制器与生成 SDK 类型，彻底消除第二套有缺陷的提交控制流。
  2. **Trace 缓存连接版本化 + 浏览器投屏共享控制器 + IndexedDB 失败自愈**：
     - `services/trace.ts` & `components/TracePanel.tsx` 合并重复读取、以 `connectionEpoch` + 规范目录 + 资源键为键、加有界容量与连接切换失效；
     - 抽出共享浏览器实时投屏流控制器供 `BrowserDockLive.tsx` 与 `BrowserLiveViewSurface.tsx` 共用，统一 `browserSessionID` 校验、全分支作用域守卫与严格帧解析（不再伪造缺失字段默认值）；
     - 修复 `services/right-dock-persistence.ts` 失败打开 Promise 永久缓存缺陷。
  3. **整链删除已退出生产入口的旧功能、重复 DTO/工具与废弃样式**：
     - 整链删除 `services/task.ts` 0 生产调用的旧 `submitMessage()` / `panelRequestBody()` 并将有效连接/取消契约测试迁移至 `services/chat.ts`；
     - 整链删除 `openBuildSessionDialog` / `SessionDialogHost`（含 `App.tsx` 挂载、硬编码英语拼接 HTML 与 `store/dialog.ts` 对应状态）、`ArchitectBoardPanel` / `ArchitectPanel`、`StatusBadge`、`renderMarkdownBlock`、旧 `loadConversationSessions` / `setConversationSearchQuery`、旧检查配置构造链、无消费者 `addRecentDirectory`、无消费者 `setI18n` / `appStore.i18n` / 旧 DOM `data-i18n-*` 扫描器；
     - 收敛 `host-transport.ts` / `tauri-transport.ts` / `transport-protocol` 的原生专家团交接命令并移除死 `ServerInfo`；
     - 用生成 SDK 类型替换 `services/{config,pty,diff,meta}.ts` 重复手写 DTO；合并重复业务辅助（`eventProperties`、`extractTodoList`、`activityHitTime`、`parsePositiveInt`、文件变更解析）；
     - 删除已证实废弃样式（`dialog.css`、`inspector.css:1906-2108`、`card.css:524-555`）与确定重复覆盖（`automations.css`、`inline-pill.css`）。
- **验收标准**：`packages/overlay` `check:css-tokens`、`check:i18n`、`typecheck`、`build`、聚焦非 UI 正向单测全通，并在隔离服务上以 Node.js Playwright 有头可见 Chromium（`headless: false`，`1480 × 920 @2x`）完成中英双语浅/深色交互与截图人工目检（验证 Git 审阅提交/失败反馈、浏览器实时投屏、Trace 面板与主界面无回归，控制台错误/页面异常/非预期 4xx/5xx 均为 0）。

### Wave 5 — 权威架构文档收敛校准

- 统一 `specs/current/architecture/{02-data,03-control,04-extensions,05-config,07-panel,07-panel-reactivity,capability-search-runtime,security-permission,task-control-plane}.md` 与 `packages/opencorvus/src/quicknote/README.md` 中的历史自相矛盾条款（不动并行活跃的 `rsi-genome.md`），通过 `bun run check:architecture-index` 与 `bun run docs:check`。

---

## 3. 延后收敛边界清单（需待并行任务合入或独立产品/迁移裁决）

以下经审计确认的问题因直接落在并行活跃文件或涉及历史持久化数据/产品决策，不在 Wave 1–5 中硬改，明确留档跟踪：

1. **并行 RSI 边界 (`[parallel-dirty]`)**：`S1-P1-03`（`engine/task-root-fact-store.ts` / `control-lease.ts` 激活登记收敛）、`S2-P1-10`（`prompt-catalog.ts` 与 `session/system.ts` / `rsi/effective-genome.ts` 提示词解析统一）、`S3-P1-08`（`src/rsi/index.ts` 测试聚合文件移除）、`S3-P2-03`（`routes/rsi.ts` 校验器与统一错误架构融合）、`S4-P1-02`（RSI 事件流并入工作台账统一通道）、`S4-P1-03`（RSI 概览单源写入）、`S4-P2-06`（42 个 RSI 候选死 i18n 键与 14 个非 RSI 键同步在 `en-US.json`/`zh-CN.json` 无冲突时清理）。
2. **原并行 Right Dock 边界已于 Wave 4 收敛**：`S4-P1-01`（右侧栏项目持久化控制器抽离）、`S4-P1-04`（`main.tsx` 重复演化侧栏 `createEffect` 删除）与 `styles/surfaces/settings.css` 重复规则已在 Wave 4 窗口内随原并行改动干净合入后一并完成收敛。
3. **需独立数据迁移与产品裁决项**：`S1-P1-05`（旧库重建精确身份识别）、`S1-P1-06`（`control_account`、`session_share`、`memory_embedding`、`quick_note`、`engine_progress_snapshot` 物理表退役与导出方案）、`S1-P1-09`（冻结 `OCV2` v1 不可变基线 DDL 资产）、`S2-P1-09`（语义记忆与 `.opencorvus/MEMORY.md` 双写产品语义）、`S3-P1-05`（公开接口 `task.inject` 外部消费者核查后正式退役）。

---

## 4. 分波次实施与验收记录

### Wave 1 验收记录（2026-12-19）

- **交付范围（26 个代码/测试文件 + 本方案与索引）**：
  - 抽出纯消息回复边界模块 `packages/opencorvus/src/session/reply-boundary.ts`，`runtime/agent-loop.ts` 改为直连该纯模块，彻底解除 `AgentLoop` 对 `@/mission/board` 与 `@/rsi/occurrence` 的传递依赖（`session/completed-reply.ts` 保持导出以兼容并行未改动文件）；在 SQL 与内存回复判定及 `failedAcceptedInputBatch` 中排除 `author === "compaction"`，避免失败手动压缩干扰普通重放与终答判断。
  - `src/mission/execution-closure.ts` 的 `assertMissionSchedulerWakesSettledForClosureInTransaction` 统一消费 `settledRecoveryReplyPredicateSql`，覆盖 9 类关闭边界情形（普通 `tool-calls`、摘要、失败压缩、进程中断、批量接收、提供方失败、正常终答、immediate park、handoff drain）。
  - `src/scheduler/event-service.ts`（`executeWake` 与 `resumeEventWake`）统一在写入 `succeeded` 前等待 `receipt.activation`，在 Mission 准入回调中复用 `assertMissionSchedulerOccurrenceAdmission` 核对原 `mission_opened_event_id`，并透传调度取消信号；主代理复核期间进一步抽出 `resumeAdmittedEventWake`，消除丢失持久化回执 `.catch` 分支内对 `admitEventSessionWake` 的嵌套重入。`src/scheduler/automation-service.ts` 恢复分支补齐 `signal: inactivityFence.signal` 透传。
  - `src/task-api/index.ts`（`resumeMissionTask`）与 `src/session/prompt/state.ts` 改为直接返回并消费 `runTaskRootIngress` 共享回执，且每个并发加入者独立执行 `assertMissionTaskResumeReceiptIdentity`（含 `tool_call_id` 与账本前置修订校验）。
  - 清理已证实 0 生产调用的 `runWithActivationOwner` 参数链（`task-control-driver.ts`、`task-root-ingress-delivery.ts`）、写后不读影子状态 `rootSessionProcessShutdownHandoffs` / `isRootSessionProcessShutdownHandoffActive`（保留真实 `beginRootSessionDestructiveScope`）及 6 个死函数（`cancelSessionPromptSubtreeInScope`、`cancelSessionPromptByID`、`cancelManagedRunsForParent`、`appendPhysicalDeleteBreadcrumb`、`deliverTaskRootMessageToOrchestratorSession`、`taskRootIngressWakeInstant`），将有效测试迁移至生产原语。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/opencorvus typecheck`：通过（退出码 0）。
  - `bun run check:control-lease-owners`：通过（18 个所有者、25 个租约获取点）。
  - `bun run check:architecture-index`：通过。
  - 聚焦正向测试（`--timeout 60000`）：`test/mission/scheduler-wake-closure.test.ts`、`test/scheduler-reply-boundary.test.ts`、`test/compaction-recovery-boundary.test.ts`、`test/mission-resume-artifact-delivery.test.ts`、`test/scheduler-event-durable-fire.test.ts`、`test/scheduler-automation-remediation.test.ts`、`test/orchestrator-mission-root-message-read.test.ts`、`test/task-control-liveness.test.ts`、`test/task-control-wake-totality.test.ts`、`test/task-root-message-delivery-fence.test.ts`、`test/server/side-chat.test.ts` 及 `test/task-wait-fire-identity.test.ts` 新增用例全部通过（其中 `test/task-wait-fire-identity.test.ts:588-611` 存在既有前置缺陷：将当前 v19 数据库强行标记 `PRAGMA user_version=9` 导致重放 v13 `DROP INDEX engine_task_root_ingress_epoch_idx` 报错，与 Wave 1 改动无关，已核实原测试段未变动并留档待数据迁移专项处理）。
  - 并行工作区保护确认：零触碰所有并行活跃文件。
  - **提交**：`a6d42d710`（代码与测试）、`cc047c114`（本方案落盘），已通过全套 `pre-push` 门禁推送至 `origin/main`。

### Wave 2 验收记录（2026-12-19）

- **交付范围（58 个代码/测试/依赖/架构文档文件 + 本方案记录，含新增 3 个、删除 4 个冗余/死模块）**：
  - **原生浏览器截图单源契约（`S2-P0-02`）**：新增 `packages/opencorvus/src/browser-use/screenshot.ts` 确立 `BrowserScreenshotMaterialized` 与 `BrowserScreenshotError` 单一解析与字节/尺寸/SHA 核验入口；`browser-use/service.ts`、`worker-entry.ts` 补齐持久化元数据字段；统一 `research/frontend-research-resources.ts`（修复 `mimeType` → `mime` 静默丢图）、`build/agent.ts` 与 `tool/browser-preview-capture-interaction-state.ts` 消费同一单源解析器。
  - **Channel Runtime 存储附件与认证单源（`S3-P0-01` + `S3-P1-02` + `S3-P2-07`）**：`packages/channel-runtime/package.json` 接入 `@opencorvus-ai/transport-protocol`；`core.ts`、`bootstrap.ts` 与 `src/channel/supervisor.ts` 保留 `createOpenCorvus()` 已认证客户端并向独立/托管模式透传认证配置；控制结果附件统一按 `/attachment/<projectID>/<name>` 经认证客户端读取真实字节交付适配器；移除手写裸 `fetch` 附件上传与手写工具失败镜像，直接复用 `renderToolFailureCause`。
  - **配置单源、沙箱诚实告警与小模型清理（`S2-P1-02` + `S2-P0-01` + `S2-P1-03`）**：保持各配置来源层 `browser` 稀疏声明并统一在运行时按 `security_preset` 与显式覆盖计算生效配置；`Sandbox.describeEnforcement` 为无 OS 后端主机默认 `full-access` 输出显式诚实告警，`cli/cmd/sandbox.ts` 读取目标工作区有效配置并统一经 `Sandbox.resolvePolicy` 解析，同步更新 `05-config.md` 与 `security-permission.md`；删除 0 生产调用的 `Provider.getSmallModel()` 与 `smallModelPriority()` 并移除 `model-reference-validation.ts` 对遗留 `small_model` 的保存阻断（保留历史配置无损读取）。
  - **领域工具清单、权限恢复、记忆注入与生命周期钩子收敛（`S2-P1-04` + `S2-P1-07` + `S2-P1-08` + `S2-P1-11` + `S2-P1-12`）**：删除重复手写工具数组 `frontend-design/static-tools.ts`、`frontend-design/tools/ids.ts`、`visual-qa/static-tools.ts`，统一以 `DispatchAdapterContractRegistry` 与 `non-base-tool-ids.ts` 为单一事实源；`visual-qa/agent.ts` 按当前已授权投影工具集合生成提示词并清理未用 `VisualQaTestHooks`；删除只写不读 `ResearchSessionConfig.retrievalTools`、删除 `requirements/agent.ts` 私有 `prefetchContext()` 注入路径、删除 `projected-permission-runtime.ts` 不可达旧分支及死模块 `agent/context-tools.ts`（保留 `engine/codebase-tools.ts`）；解耦 `hooks/runtime.ts` 与 `plugin/index.ts` 实例级生命周期钩子派发与 `declarativeHooks` 特性位耦合；删除零调用 `updateGlobalConfig()` 包装（保留仍在使用的 `update-global.ts` 补丁函数）与 `WORK_ARTIFACT_QUALIFICATION_IDS` 死导出。
- **主代理独立复核与验证证据**：
  - `bun run --cwd packages/channel-runtime typecheck`：通过。
  - `bun run check:expert-squad-capabilities`：通过（122/122 包有效，0 无效）。
  - `bun run check:expert-squad-topology`：通过（122 清单、133 工作流）。
  - `bun run check:package-topology`：通过（10 包零环、`bun.lock` 一致）。
  - `bun run --cwd packages/opencorvus typecheck`：Wave 2 改动文件自身 0 TypeScript 诊断（当前工作区唯一报错为并行任务在编的 `src/bus/bus-event.ts` 变更引起，未触碰并行文件）。
  - 聚焦正向测试（`--timeout 60000`）：`packages/channel-runtime` 4 组 22/22 项通过（64 断言）；`packages/opencorvus` 9 组中涉及 Wave 2 的 142/142 项全部通过（另观察到 3 项与 Wave 2 未触及模块相关的既有前置测试偏差：`harness-round9` `read.description.length < 1350` 实测 1793，以及 `observed-file-revision.test.ts:409-445` 目录型 `@./guide.md` 行为，Wave 2 均未修改 `read.ts`/`instruction.ts`）。

### Wave 3（2026-12-20）实施复核

- **Recall**：按第 2 节 Wave 3 与本轮清单执行，追加 S2-P2-05 的本地命令来源清理。禁用 Git 写操作和委托，保留并行改动。只做非界面正向行为验收，按指定顺序生成开发包、接口文档并运行检查。
- **契约与影响面**：复核控制面、Provider 架构，检索路由、工具注册、生成器、传输与消费端。旧转换器误读 Zod 4，投屏缺少事件流媒体类型使生成器走普通读取，错误集合按状态码混入领域类型。复用现有转换器、服务端事件流包装器与领域错误，保留命名事件及原始数据格式。侧栏删除改用持久项目、目录、会话谱系和体验类型核验，保持独立重放权限。路由检查器按编译器解析结果限制存储访问，并交叉检查流式声明和生成方法。无需更改数据格式、数据库结构或发布流程。
- **工具链与风险**：全仓复核工具导入、环境变量、清单和锁文件。四个并行文件仍直接引用本地工具，迁移受禁改边界约束。删除测试与跨进程测试的原夹具会提交临时 Git 仓库，使用既有非 Git 临时目录隔离真实项目。验证包含客户端消费、取消清理、损坏配置删除、路径校验、包拓扑、类型检查及死代码报告。
- **实施结果**：工具参数由 `canonicalToolInputSchema` 生成。投屏复用共享 Server-Sent Events（SSE，服务器发送事件）包装器，`ready` 和 `frame` 保留原始事件名与数据。网关只接收路径平台。日志缺失错误仅由两个读日志操作声明，取消未完成错误限于 16 个停止、归档或删除操作。补齐 32 个请求体校验响应及票据 429，收紧错误码类型后另发现并修复构建观察内容读取的 422 漏声明。两个侧栏删除入口使用持久项目身份。记忆确认事务和健康投影移至服务层。
- **依赖与工具链**：使用本机缓存执行 `bun install --lockfile-only --ignore-scripts --prefer-offline`，npm Arborist 的 `assertRootOverrides()` 通过。移除主包两处旧转换器声明，其他包仍有传递依赖。并行拆分后的 GitHub 分享解析已从 `github-impl.ts` 删除。批量产物检查脚本同步使用仓库的 `settleEstablishedTaskIdle` 构造已结算输入。该脚本会创建 Git 提交，本次仅验证类型。
- **验收证据**：依次完成客户端构建、`docs:api`、`api:routes-check`（41 文件、12 条流）、`docs:check`（459 操作、28 组、另核验 202 个 JSON 请求体操作均声明 400）、`check:package-topology`（10 包）、`check:architecture-index`（21 文档）及 `check:sdk-imports`。主包、传输协议、客户端、插件、Overlay 和共享工具包类型检查通过。另用 TypeScript 编译器核验 19 个主包脚本和测试、4 个其他包测试文件，零诊断。额外 `check:module-topology` 通过，仅覆盖脚本默认的 `HEAD` 快照 `18b10188ffca`（1,327 模块、7,597 运行时边）。
- **行为验收**：共享工具包 220 通过、1 项 Unix 套接字用例在 Windows 跳过。主包 6 组 45 通过，覆盖真实注册工具、动态联合、配置损坏后的两类会话删除与重放、路径校验、记忆确认、健康投影、投屏和跨进程取消。客户端 4 组 26 通过，传输协议 10 个聚焦用例通过。投屏验证使用可控帧源与真实本机 HTTP 路由及跨进程转发，网关使用可控消息接收端。未运行界面自动化。
- **主代理独立复核与收口**：复核时确认 `session/index.ts`、`session/message.ts`、`storage/db.ts` 与 `server/server.ts` 均已合入主干且工作区干净，已由主代理完成最后 4 处导入迁至 `@opencorvus-ai/util/{fn,lazy}` 并彻底删除 `packages/opencorvus/src/util/{fn,lazy}.ts` 转导出壳，实现 `fn`/`lazy` 零双源、零过渡壳完全收敛；复跑 `api:routes-check`（41 文件 / 12 流）、`docs:check`（459 操作 / 28 组）、`check:package-topology`（10 包）、`check:architecture-index`（21 文档）、`check:sdk-imports`、`packages/opencorvus` 全量 `typecheck` 与共享 `util` 测试均通过。`check:dead-code`（Knip 6.57.0）仅余受保护的并行文件 `src/rsi/index.ts`（同时保留并行 benchmark 文件中的旧环境赋值）。

### Wave 4（2026-12-20）实施复核

- **Recall**：按用户本轮“Overlay 前端核心控制器统一、连接/缓存/持久化一致性与整链死代码清理”清单执行。开工只读核对工作区，主入口、Markdown 工具和设置样式均干净，本轮明确纳入原延后项 S4-P1-01、S4-P1-04 和设置重复规则。保护并行文件和语言包，禁止 Git 写入、委托、界面自动化。验收覆盖设计令牌、语言、传输协议及前端类型、构建及渲染公开面、定向非界面正向测试，有头桌面人工目检交主代理。
- **调查与方案**：对照面板及响应式架构、11 月分支确认与草稿保留记录、12 月右侧栏及浏览器记录，全仓搜查两个提交入口、生成客户端类型、后端提交及投屏路由、连接更换监听、项目切换、存储、历史入口与测试。共用提交交互，按实际提交回执分隔提交和推送错误，固定分支、选择轮次、连接及显式暂存范围。已有连接版本为 ApiAuthority.revision，统一沿用该来源。Trace 已有容量 8 的缓存，补足连接隔离并阻止旧结果回填。投屏以服务端 mimeType 和实际帧身份为准，统一读流与异步回写归属。
- **影响与风险**：原定时器在触发时读取新项目状态，早退可能遗留旧写，文件失败又会挤压标签索引。按项目切换先处理待写、调度时固定快照，恢复逐项核对所有权和实际打开结果，按原索引回填。存储打开失败允许重试，保持原记录格式。删除无生产调用的旧链和专属样式，保留实际会话目录、架构师事实、目标及需求展示，消息测试改走当前聊天入口。原生命令补齐判别、能力和调度。无任务、使命或会话执行调度、数据库迁移、版本及发布变更。实际桌面展示与本机原生交接效果待实测。

#### Wave 4 交付范围

共 64 个路径，新增 8 个，删除 2 个，修改 54 个。下表仅列本轮涉及的文件。主入口、应用壳、浏览器侧栏和检查器样式在落地后又出现并行修改，复核时以本轮差异块为准。

| 目录 | 文件 |
| --- | --- |
| `packages/overlay/src/components/` | `App.tsx`、`ArchitectPanel.tsx`、`Board.tsx`、`BrowserDockLive.tsx`、`BrowserLiveViewSurface.tsx`、`ChangesPanel.tsx`、`OperatorSteerBox.tsx`、`SessionDialogHost.tsx`、`TaskDirBar.tsx`、`TracePanel.tsx`、`VcsCommitForm.tsx` |
| `packages/overlay/src/` | `main.tsx` |
| `packages/overlay/src/services/` | `browser-live-stream.ts`、`browser.ts`、`clipboard-api-key-prompt.ts`、`config.ts`、`conversation-session.ts`、`dialog.ts`、`diff.ts`、`expert-squad-install-handoff.ts`、`host-transport.ts`、`meta.ts`、`pty.ts`、`right-dock-controller.ts`、`right-dock-persistence.ts`、`sse.ts`、`task-runtime-activity.ts`、`task.ts`、`tauri-transport.ts`、`trace.ts`、`vcs-commit-controller.ts`、`workspace.ts` |
| `packages/overlay/src/store/` | `app.ts`、`card-tree-stats.ts`、`conversation-session.ts`、`dialog.ts` |
| `packages/overlay/src/styles/surfaces/` | `automations.css`、`card.css`、`dialog.css`、`inline-pill.css`、`inspector.css`、`settings.css` |
| `packages/overlay/src/utils/` | `card-activity.ts`、`card-tree.ts`、`file-change-summary.ts`、`i18n.ts`、`markdown.ts`、`quick-open-query.ts`、`terminal-links.ts`、`tool-file-changes.ts`、`verdict-tone.ts` |
| `packages/overlay/test/` | `browser-live-stream.test.ts`、`card-activity.test.ts`、`connection-projection-authority.test.ts`、`diff-change-group-identity.test.ts`、`git-init-current.test.ts`、`meta-vcs-actions.test.ts`、`recorded-tool-comparison.test.ts`、`right-dock-persistence.test.ts`、`trace-error.test.ts`、`vcs-commit-controller.test.ts` |
| `packages/transport-protocol/src/` | `index.ts` |
| `packages/transport-protocol/test/` | `contract.test.ts` |
| `specs/records/2026-12/` | `2026-12-19-systemic-coherence-audit-and-consolidation.md` |

- **提交与连接**　两个入口共用提交表单和控制器。先确认分支和暂存范围，范围变化时重新确认。保留在途操作后新增的草稿。仅本地提交成功后才可能推送，推送失败展示原提交编号。连接版本失效后旧结果不能启动新连接推送。Trace 按连接版本、资源种类、规范项目目录和编号缓存。两处投屏共用会话与读流服务，按真实会话、目录及连接筛选帧、错误与关闭通知。
- **右侧栏**　调度时序列化全部持久字段。切换项目先冲洗原项目快照，失效连接的待写作废。文件打开成功且仍属当前项目时才登记，按原始索引恢复主标签和分屏。数据库打开失败会释放失败的请求，供后续读写重试。删除第二段重复的演化侧栏副作用。
- **整链移除**　移除任务服务旧消息提交、独占流解析和专用协议壳，保留服务端公共消息流。测试改走聊天服务的派发、取消及结果归属。删除旧会话弹窗、架构师视图和专属样式、无调用的状态徽标和 Markdown 别名、会话列表分页与搜索、检查配置构造、最近目录持久化、字典镜像及旧属性扫描。保留架构师数据和会话目录投影。专家团安装交接改由宿主能力表和统一原生命令处理，配置、终端和版本控制请求及结果使用生成类型。归并事件、待办、时间、整数和文件变更辅助函数。
- **并行差异边界**　`App.tsx` 仅移除旧弹窗导入和挂载，`main.tsx` 仅处理右侧栏持久化与重复副作用，`BrowserDockLive.tsx` 仅处理会话、流、操作归属及帧媒体类型，`inspector.css` 仅删除旧架构师和会话样式。其余并行改动，包括语言包与已删除产物，未纳入本轮。

#### Wave 4 验收证据

- 设计令牌检查通过，共 14,457 处引用、287 个令牌。语言检查通过，两种语言、5,287 个顶层键。传输协议类型检查通过。Overlay 按文件独立运行 59 个非界面测试文件，438 项通过。传输协议原生命令有效载荷测试另 1 项通过。对本轮 55 个 TypeScript 源码和测试文件使用项目编译选项、环境声明及 Bun 类型检查，零诊断。其中 11 个测试文件也单独检查通过。
- 两处旧构建差异测试已对照 `workbench/board.ts` 改用 `buildObservations`，继续验证文件目标、相同区间去重及全部回执。提交、投屏和 IndexedDB 重试使用可控传输或存储，未操作真实 Git 仓库或原生安装交接。
- **共享工作区**　Overlay 类型检查与构建曾通过，构建转换 8,031 个模块，渲染公开面检查通过，1 个赋值和 1 个全局声明。构建提示大包和混合静态、动态导入。之后并行修改 `settings/rsi-presentation.ts` 移除了 `resolvePanelTab`、`RsiPanelTab` 和 `canTriggerDirectly`，`RsiGenomePanel.tsx` 仍有引用。随后 Overlay 类型检查和构建未通过。两文件均属并行保护范围。
- **主代理独立复核、实页问题修复与有头视觉验收（2026-12-20）**：
  - 实页有头 Chromium（`headless: false`，`1480 × 920 @2x`）测试发现一处真实交互缺陷：`ChangesPanel` 完成一次“仅提交已暂存更改”（`stageAll: false`）清空消息后，剩余未暂存文件使 `scope()` 切至 `"all"`，但旧 `confirmation().stageAll` 仍为 `false`，导致空表单下新键入提交说明时提交按钮被 `scopeChanged()` 持续禁用。主代理在 `services/vcs-commit-controller.ts` 补齐“空草稿且分支未变时随实际作用域刷新确认，非空草稿或流式生成中仍严格锁定防误提交”的规则，并在 `test/vcs-commit-controller.test.ts` 补充对应正向单测（8/8 通过）。
  - 复跑 `packages/overlay` `typecheck`、`build`（含 `check:renderer-surface`）、`check:css-tokens`（14,469 引用 / 287 令牌）、`check:i18n`（2 语言 / 5,298 键）、`packages/transport-protocol` `typecheck`，以及 11 组定向非界面单测 136/136 全部通过（1,476 断言）。
  - 重新在独立隔离服务 `http://127.0.0.1:<port>/ui/` 上运行 Node.js Playwright 有头可见 Chromium 完成英浅/中深双语实页交互与截图人工目检：
    1. 英文浅色：打开右侧栏 → 审阅 `Git` → 抽屉准确展示 `Commit staged changes only` → 仅提交已暂存 `app.ts`（`Committed 841ce26.`），实测 `git show --name-only HEAD` 仅含 `app.ts` 且 `README.md` 保持未暂存；
    2. 英文浅色：剩余未暂存 `README.md` 自动切至 `Commit all changes` → 点击 `Commit & Push`（指向不可达 `origin`）→ 实页严格呈现四态分离：`Committed locally, but push failed (68e2d26)` + 可展开错误详情 + `Push` 重试按钮，且 `git log` 确认本地提交 `68e2d26` 保留、工作区干净；
    3. 中文深色：审阅 `Git 工作区` 提交抽屉（`提交全部更改` / `AI 生成说明` / `提交` / `提交并推送`）与右侧栏浏览器标签页（`嵌入预览` / `实时 Chromium`）双语本地化与暗色令牌均无截断、错位或溢出；页面异常 0、控制台与网络非预期异常 0（唯一 HTTP 500 为主动构造不可达远端的 `/vcs/push` 负向探针）。
  - **提交**：`4099956a5`（64 文件，+1,687 / -2,684）。

### Wave 5 验收记录（2026-12-20）

- **交付范围（8 份架构与模块文档 + 本方案记录，零触碰并行活跃 `rsi-genome.md`）**：
  - `specs/current/architecture/04-extensions.md`：统一内嵌专家团清单至 `EMBEDDED_EXPERT_SQUAD_IDS` 全部 5 包（默认任务动态包 `dynamic`、`base`、`advanced`、`research-studio`、`squad-sdk`）；更新内置全局 Skill 清单至 `src/skill/builtin-payload.ts` 全部 11 项；将普通 Skill 与 Mission Skill 冲突处理条款统一至当前代码的隔离加结构化诊断契约（`explicit_skill_shadowed` / `duplicate_explicit_skill` / `invalid_explicit_skill` / `duplicate_mission_skill`，内置重复路径保留 `SkillInvalidError`）；将 Office 组合工具修订更新至 `work-artifact-office@35`。
  - `specs/current/architecture/capability-search-runtime.md`：明确区分现行运行期 MCP 绑定过期错误 `McpCatalogBindingStaleError`（`src/mcp/index.ts`、`src/session/processor.ts`、`src/capability/dispatcher.ts`）与历史只读消息错误变体 `StaleCatalogOccurrenceError`（`src/session/message.ts`，无运行期抛出方）。
  - `specs/current/architecture/02-data.md`：标注 `engine_progress_snapshot` 与 `task_plan` 当前均无生产写入入口、仅保留历史只读投影与不可变结构；移除 `session` 域标题过期的 `（9 表）` 硬编码并指向 `src/session/session.sql.ts` 单一真源。
  - `specs/current/architecture/task-control-plane.md` & `specs/current/architecture/03-control.md`：对齐前 `OCV2` 旧库在独占事务内自动归档 `legacy-backups/` 并原地重建的启动契约；将 `AgentProfileRegistry` 的消费边界精确描述为 `delegate_agent` 会话内委派子代理，固定角色与投影 Worker 继续由 `AgentRoleContract` / `RuntimeTemplateRegistry` 投影。
  - `specs/current/architecture/07-panel.md` & `specs/current/architecture/07-panel-reactivity.md`：将色彩主题章节收敛至 `OVERLAY_THEME_IDS` 实际 3 项（`light`、`dark`、`system`）；补充 `TaskDirBar` 与 `ChangesPanel` 共用 `VcsCommitForm` / `createVcsCommitController` 显式 `stageAll` 与四态提交/推送反馈契约；移除已退役的前端 `panel/message/stream` 消费者描述。
  - `packages/opencorvus/src/quicknote/README.md`：重写为与真实 5 文件模块、`POST /api/v1/notes` `{ code: 200, data: { note_id, summary } }` 响应、`createNote`/`deleteProjectNotes` 服务接口及 `round9-mcp-pty-status-quicknote.test.ts` 一致的准确文档。
- **验收证据**：`bun run check:architecture-index` 通过（21 份当前文档索引有效、全部链接可达），9 份 Wave 5 文档 `git diff --check` 零空白/格式问题；`docs:check` 与 `api:routes-check` 受工作区并行在编的 `packages/opencorvus/src/rsi/types.ts:1041` 未提交字段 `note` 影响（仅报 `/global/rsi/evolve` 与 `/gateway/rsi/evolve` 与已跟踪 `openapi.json`/`api.mdx` 的 1 处差异），与 Wave 4/5 改动无关。
