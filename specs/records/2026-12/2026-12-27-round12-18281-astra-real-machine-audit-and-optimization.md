# Round 12 — OpenCorvus Harness 实机审计与系统性架构优化（Slices AO–AR，端口 `18281`–`18285`）

- **日期**：2026-12-27
- **范围**：四路并行只读 Astra（`codex exec -m gpt-6.3-astra`，`model_reasoning_effort="xhigh"`）隔离实机审计（`AO`/`AP`/`AQ`/`AR`，端口 `18281`–`18284`）+ 4 阶段单事实来源根因修复 + 正向契约测试 + 可见 Chromium（`headless: false`，端口 `18285`）人工视觉复核
- **状态**：已完成（4 路隔离实机审计 + 39 项 `[CLEAN]` 根因修复 + 正向契约测试 + 可见有头 Chromium 视觉验收 + 精确路径提交）

---

## Recall（用户原始要求、硬约束、已读资料与全仓搜索结论）

### 1. 用户原始要求
> “继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”

### 2. 硬约束与验收指标
- **隔离审计**：4 路 Astra 在完全独立的端口（`18281`–`18284`）与独立 `OPENCORVUS_HOME`/`OPENCORVUS_TEST_HOME` 中只读运行，0 仓内写入、0 残留监听进程。
- **共享工作区脏文件隔离**：严禁修改实时 `git status --porcelain` 中已存在的任何并行脏文件（含 `packages/opencorvus/src/cli/cmd/ledger.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json`、`packages/overlay/src/app/dock.ts`、`packages/channel-runtime/src/adapters/matrix.ts`、`packages/transport-protocol/src/work-ledger.ts`、`packages/overlay/src/components/FileEditorPane.*`、`packages/overlay/src/components/settings/scheduled-automations/*` 等）。
- **单事实来源原则**：修复真实根因，不增加 fallback（后备路径）、旧协议兼容层、双读写、host（宿主）流程门或静默吞错；不得改写已交付的 OpenCorvus v2（OCV2）v1–v30 数据库迁移；不得无版本迁移静默改写已持久化的 `opencorvus/workspace-tree@1` 哈希契约。
- **测试规则**：仅编写聚焦的正向契约测试（明确输出、状态、事件或错误码契约），严禁负向断言测试；严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；涉及旧契约的过期测试（`round10-dingtalk-ack-contract.test.ts`、`vision-toolkit.test.ts`）按当前契约更新。
- **UI 验收规则**：必须构建最新 `packages/overlay`，在隔离端口 `18285` 启动 `opencorvus serve`，使用 Node.js Playwright 启动**用户可见的有头 Chromium（`headless: false`）**覆盖 `en-US` Light 与 `zh-CN` Dark 两种语言与主题，逐项截图并通过 `read_file` 人工视觉复核。
- **Git 交付规则**：按精确路径 `git commit --only` 提交；若路由/OpenAPI 变化则从已提交 `HEAD` 快照重新生成 `packages/sdk/openapi.json`；同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`（仅提交本任务新增 1 行，保留并行条目）；拉取合并 `origin/main` 后通过完整 `.husky/pre-push` 推送（严禁 `--no-verify`）。

### 3. 四路 Astra 实机审计汇总与定量证据

| Slice | 端口 | 目标域 | 定量实机证据 | 确认发现（`[CLEAN]`） | 隔离检查 |
|---|---:|---|---|---|---|
| **AO** | `18281` | 专家编排与验证工具链（`fact-check`/`requirements`/`research`/`decision-log`/`intent-analysis`/`architect`/`visual-qa`/`vision-toolkit`/`frontend-design`/`mission-skill`/`computer-use`） | 23 HTTP、181 Bun probes、6 SQLite 只读事务（42 语句）、2 次冷重启 | **12**（1 P1 / 7 P2 / 4 P3） | 0 仓写入 / 0 监听 |
| **AP** | `18282` | 核心运行时底座（`workspace`/`bus`/`runtime`/`storage`/`llm`/`session`/`package-update`） | 68 HTTP、9 SSE（19 帧）、57 Bun 命名检查、10 SQLite 快照（104 语句）、2 次冷重启、597/597 进程闭环 | **12**（1 P1 / 7 P2 / 4 P3） | 0 仓写入 / 0 监听 |
| **AQ** | `18283` | 跨包共享原语与频道运行时（`util`/`plugin`/`transport-protocol`/`channel-config`/`channel-runtime`） | 796 实服 HTTP + 375 本地频道 HTTP、322 隔离验证 Bun probes、9 SQLite 检查、8 次冷重启、12 个原生适配器 | **10**（2 P1 / 6 P2 / 2 P3） | 0 仓写入 / 0 监听 |
| **AR** | `18284` | 可见 Chromium 终端面板、交互产物与填充态设置页（`en-US` Light + `zh-CN` Dark） | 270 张实机截图 + 对应 Accessibility Tree / 几何 JSON；最终在线回放 0 console error / 0 page error / 0 HTTP error | **5**（0 P1 / 3 P2 / 2 P3）+ 2 项 `[DIRTY-TOUCHED]` 隔离 | 0 仓写入 / 0 监听 |
| **合计** | `18281`–`18284` | 全仓洁净子系统 | 1,262 HTTP、560+ Bun probes、25 SQLite 快照、12 次冷重启、270 张可见 GUI 截图 | **39 `[CLEAN]`**（4 P1 / 23 P2 / 12 P3） | 0 仓写入 / 0 监听 |

### 4. 已读资料与全仓搜索结论
- 完整阅读 4 份实机报告：`scratch/r12-harness/{ao/AO-audit.md,ap/AP-audit.md,aq/AQ-audit.md,ar/AR-audit.md}` 及关键视觉证据（`AO-07` 偏移标注 PNG、`AR-01`/`AR-03`/`AR-05` 截图与 AX JSON）。
- 逐文件核验全部 39 项发现对应的生产源码、全仓调用面与现存测试：
  - **Slice AO**：`fact-check/{schema,tools,persist,index}.ts`、`orchestrator/{fact-check-tool,requirements-stage,deep-research-stage,frontend-research-stage}.ts`、`engine/{persist,persist-research,store-artifacts,goal-workload-relational-integrity}.ts`、`requirements/{output-tools,types}.ts`、`decision-log/{index,schema}.ts`、`research/{schema,output-tools}.ts`、`intent-analysis/{output-tools,clarified-request}.ts`、`question/{types,index}.ts`、`visual-qa/{schema,annotated-screenshot,output-tools,evidence}.ts`、`architect/output-tools.ts`、`acceptance/types.ts`、`vision-toolkit/{protocol,service}.ts`、`frontend-design/{schema,output/evidence}.ts`、`browser-preview/visual/evaluate.ts`、`test/vision-toolkit/vision-toolkit.test.ts`、`test/fact-check-domain-incomplete-settlement.test.ts`。
  - **Slice AP**：`workspace/{workspace,lifecycle,physical-ownership,workspace.sql}.ts`、`bus/{bus-subscriptions,index,global,bus-durable-runtime,bus-publication,bus-durable-targets,register-subscription,outbox-facts}.ts`、`session/{index,session-config}.ts`、`runtime/{extension-host,memory-metrics}.ts`、`storage/{attachment-store,attachment-names,db,db-lifecycle}.ts`、`llm/{activity,activity-policy}.ts`、`provider/protocol.ts`、`util/abort.ts`、`server/{error-handler,routes/global-events}.ts` 及对应既有测试。
  - **Slice AQ**：`packages/channel-runtime/src/{adapter,delivery,inbound}.ts`、`packages/channel-runtime/src/adapters/{dingtalk,telegram,slack,discord,signal,wecom,feishu,line,mattermost,whatsapp,msteams,listener-owner}.ts`、`packages/channel-runtime/test/round10-dingtalk-ack-contract.test.ts`、`packages/util/src/durable-publication.ts`、`packages/transport-protocol/src/attachment-resource.ts`、`packages/plugin/src/{workspace-tree,task-artifact}.ts`、`packages/opencorvus/src/execution-capsule/{filesystem-tree,tree-digest}.ts`、`packages/opencorvus/test/unicode-workspace-path.test.ts`。
  - **Slice AR**：`packages/overlay/src/components/interactive-artifact/{univer-spreadsheet-adapter.js,SpreadsheetArtifact.tsx,ArtifactFrame.tsx,PresentationArtifact.tsx}`、`packages/overlay/src/components/InteractiveArtifactPart.tsx`、`packages/overlay/src/services/right-dock-artifact.ts`、`packages/overlay/src/app/bindings.ts`、`packages/overlay/src/components/terminal/{views.tsx,pane-state.ts,controller.ts}`、`packages/overlay/src/utils/terminal-locale.ts`，以及 `@univerjs/ui@0.25.1` 的 `ProgressBar`（`.univer-flex` 与 `.univer-hidden.univer-w-0` 样式优先级冲突导致隐藏关闭按钮仍留在 Tab 序）和 `[data-u-comp="sidebar"]`（`aria-expanded="false"` 未设 `inert`）源码确认。
- **脏文件隔离复核**：上述全部 39 项修改目标均不在当前 `git status --porcelain` 列表中。AR 发现的 2 项 `[DIRTY-TOUCHED]`（`scheduled-automations/*` 手动运行失焦与 `FileEditorPane.*` 打开 JSON 后 `Ctrl+F` 命中会话查找）明确隔离不修改。

---

## 4 阶段系统优化方案

### Phase 1 — Slice AO：专家编排与验证工具链一致性（`AO-01`–`AO-12`）

| 编号 | 级别 | 根因与单事实来源修复方案 | 目标文件 |
|---|---|---|---|
| **AO-01** | P1 | 统一 `FactCheckReview` 契约：要求 `claim`、`correction`、`impact`、`evidence[].pointer`、`evidence[].excerpt` 经 `.trim().min(1)` 校验；在 `validateFactCheckReviewSemantics` 中校验每条已分类声明的规范化文本在 `verified`/`corrected`/`unresolved` 之间全局唯一（禁止重复计数），同时在工具 `record_fact_check_review`、持久化 `recordFactCheckReview` 与 `fact-check-tool.ts` 共用同一语义校验。保留 `items_total === 0` 合法边界与部分审阅 verdict 规则。 | `fact-check/schema.ts`, `fact-check/tools.ts`, `fact-check/persist.ts`, `orchestrator/fact-check-tool.ts` |
| **AO-02** | P2 | `persistRequirementSet` 与 `persistResearchBriefArtifact` 复用 `insertOrReuseExactEngineArtifact`，按 `(taskID, kind, dispatchID, sessionID, finalMessageID)` 生成确定性 Artifact ID；同 occurrence 精确重放复用原行与原 revision，载荷漂移抛出冲突错误；新 occurrence 正常分配新 revision。从 `deep-research-stage.ts` 与 `frontend-research-stage.ts` 传入已有 `dispatchID`。 | `engine/persist.ts`, `engine/persist-research.ts`, `orchestrator/deep-research-stage.ts`, `orchestrator/frontend-research-stage.ts` |
| **AO-03** | P2 | `DecisionLog.append` 支持可选 `occurrenceKey`；`register_decision` 透传 AI SDK 的 `toolCallId` 作为 `occurrenceKey` 生成确定性 `decision_log` 主键，在 `immediateTransaction` 中检测已存在记录并比对完整字段，等价重放幂等返回原条目，冲突则抛错；保留不同调用共享同 key/value 的正常追加能力。 | `decision-log/index.ts`, `requirements/output-tools.ts` |
| **AO-04** | P2 | `finalize_requirements` 成功后立即冻结该 Turn 的 Requirements collector；后续 `register_requirement` 与 `register_decision` 在写入内存集合或 SQLite Decision Log 之前即返回明确的终结后变更冲突错误。`reset()` 重置冻结状态。 | `requirements/output-tools.ts` |
| **AO-05** | P2 | 将 `sections: 80`、`evidenceNotes: 160`、`citations: 240` 全部纳入 `RESEARCH_BUNDLE_LIMITS` 单一常量，Schema `.max()` 与工具 `update_research_evidence_note` / `update_research_citation` 共用该上限：满容量时允许按原 key 覆写，新增 key 在写入前拒绝并保留可发布草稿。 | `research/schema.ts`, `research/output-tools.ts` |
| **AO-06** | P2 | 在纯 Zod 模块 `question/types.ts` 中提取共享 `findDuplicateOptionValue` 与选项唯一性校验，供 `Question.AskInfo`、`Question.validateQuestions` 与 `IntentClarificationInputSchema` 共用，在 `ask_clarification` 入口即按字段路径拒绝重复 option `value`。 | `question/types.ts`, `question/index.ts`, `intent-analysis/output-tools.ts` |
| **AO-07** | P2 | 重构 `visual-qa/annotated-screenshot.ts` 的 `mapDomBoxToImage`：按显式坐标变换（`bboxOverride` 走 capture 像素，否则按 `viewport` 与图像尺寸/比例显式缩放，不再因未缩放坐标恰好落入图像而跳过缩放）；先映射四条边再取整并与图像边界求交；对零宽高、非有限数或完全离屏区域返回明确诊断/错误，不再伪造 `(0,0,1,1)` 框。 | `visual-qa/annotated-screenshot.ts` |
| **AO-08** | P2 | 修复 `visual-qa/output-tools.ts` 标注回执：使用 `formatVisualQaArtifactLocator` 序列化 `annotated_evidence_refs`（消除 `[object Object]`），并将 `annotation.diagnostics` 与 `annotated_evidence_refs` 独立输出，不再在有 locator 时吞掉裁剪告警。 | `visual-qa/output-tools.ts` |
| **AO-09** | P3 | 在 `requirements/types.ts` 中将唯一 ID 校验提取到共享 `RequirementListSchema`，供 `RequirementSetSchema` 与 `RequirementSetArtifactPayloadSchema` 共同使用，使读取器与写入器具备同一身份去重契约。 | `requirements/types.ts` |
| **AO-10** | P3 | 在 `architect/output-tools.ts` 中让 `ArchitectAcceptanceSpecSchema` 直接基于 `AcceptanceSpecSchema.extend(...)` 派生（仅收窄 `source` 与 `scorers`），继承 `.trim().min(1)` 与 `GherkinScenarioSchema`，统一注册与修改两条路径的校验行为。 | `architect/output-tools.ts` |
| **AO-11** | P3 | 将 `VisionInspectParamsSchema` 重构为按 `action` 区分的 discriminated union，`action: "diff"` 强制要求 `comparePath: z.string().trim().min(1)`；保留 `VisionToolkitService.execute` 内的 `VISION_COMPARE_PATH_REQUIRED` 防御并同步更新过期测试 `vision-toolkit.test.ts`。 | `vision-toolkit/protocol.ts`, `test/vision-toolkit/vision-toolkit.test.ts` |
| **AO-12** | P3 | 在 `FrontendComparisonManifest` 中加入有界像素统计约束：`0 ≤ mismatchedPixels ≤ totalPixels`、`0 ≤ pixelDiffPercent ≤ 100`、`-1 ≤ ssimScore ≤ 1`。 | `frontend-design/schema.ts` |

### Phase 2 — Slice AP：核心运行时底座（`AP-01`–`AP-12`）

| 编号 | 级别 | 根因与单事实来源修复方案 | 目标文件 |
|---|---|---|---|
| **AP-01** | P1 | 统一跨项目 Workspace 全局身份边界：在 `WorkspaceLifecycle` 中增加库级 `workspaceID` 锁序列与 `acquireCreateAdmission` 事务内全局校验——在 `BEGIN IMMEDIATE` 中先检查 `WorkspaceTable` 是否已存在他项目同 `id` 行（以及冲突目录/分支），再全局按 `workspace_id`（不限 `project_id`）检查 `WorkspaceLifecycleAdmissionTable`，发现他项目占用即抛 `WorkspaceLifecycleIdentityConflictError`（409），阻止败方建 journal 或 worktree。同时在 `reduceCreate` 遇到跨项目终态所有权冲突（含遗留旧 journal 恢复场景）时，安全回滚败方 journal、清理未改动 worktree（保留已修改 worktree）并结算败方 admission，确保 409 拒绝操作永不在冷重启后生效。不改写 OCV2 v1–v30 迁移。 | `workspace/lifecycle.ts`, `workspace/workspace.ts` |
| **AP-02** | P2 | 修复瞬态 `matches` 过滤器错误隔离：持久 outbox 写入与 `localProjection` 直接按 `sub.durable` 分流，绝不在 SQLite 事务内执行瞬态 `matches`；在 `bus-subscriptions.ts` `dispatchPhase`、`bus-durable-runtime.ts` `executeDurableRow` 与 `bus/global.ts` `emitAndWait`/`deliveryTargets` 中对瞬态 `matches` 施加单注册级 `try/catch` 隔离，故障过滤器记录/上报自身错误而不回滚源事务或阻断健康同行与持久回执。 | `bus/bus-subscriptions.ts`, `bus/index.ts`, `bus/global.ts`, `bus/bus-durable-runtime.ts` |
| **AP-03** | P2 | `ExtensionHost` 为每次卸载维护唯一退休 Promise（`retiringById` + `retiringAll`），并发 `unregister`、`reload` 与 `dispose()` 共同等待该 Promise 并将 disposer 失败透传给所有等待方；`register` 拒绝正在退休中的同 ID 扩展。 | `runtime/extension-host.ts` |
| **AP-04** | P2 | `ExtensionHost` 为每次注册创建独立 `ActiveExtensionRecord` 并带 `revoked` 标志，将 `onDispose`/`registerHook`/`registerService`/`registerToolProvider` 绑定到该精确记录；回滚或退休开始前立即撤销记录（抛出 `ExtensionHostError("EXTENSION_RETIRED", ...)`），手动释放器亦按精确记录身份比对。 | `runtime/extension-host.ts` |
| **AP-05** | P2 | `AttachmentStore` 的 staged 完整性校验使用 `sameMimeIdentity(staged.reference.mime, mime)` 替代字面字符串 `!==`，使等价大小写 MIME（如 `TEXT/PLAIN` 与 `text/plain`）在字节修复路径与去重路径行为完全一致。 | `storage/attachment-store.ts` |
| **AP-06** | P2 | `withLLMActivity` 先校验调用方 `policy` 的正有限值，解析 transport 阶段默认超时（`firstByteMs`/`idleMs`）时保留调用方显式指定的 `totalMs` 作为唯一上界，不再因传入 `transport: {}` 将其膨胀为 `Math.max(totalMs, firstByteMs + idleMs)`；每轮 `firstByteTimer` 受剩余总预算封顶。 | `llm/activity.ts` |
| **AP-07** | P2 | 在 `withLLMActivity` 的 `attemptFn(run)` 边界使用现有 `awaitWithAbort` 原语，超时或中止触发时立即完成 `finishAttempt()`（置 `settled=true` 抑制迟到输出、注销并销毁 monitor）并单次发射 `terminal`，后台静默观察迟到 Promise 拒绝避免未处理异常。 | `llm/activity.ts` |
| **AP-08** | P2 | `ServeRuntimeMemoryMetrics` 抽出单一 `validateIntervalMs` 校验器供 `intervalMsFromEnv` 与 `start()` 共用：接受显式关闭值（`0`/`false`/`no`/`off`）或 `[1, 2_147_483_647]` 正整数毫秒；对小数（如 `0.5`）、负数或超 32 位定时器上限（如 `2592000000`）抛出明确配置错误。 | `runtime/memory-metrics.ts` |
| **AP-09** | P3 | 在 `Bus` 事务边界按当前活动 `Database` 事务追踪同事务先前入队的持久 outbox 发生项，同事务后续触发的可重建实时投影（如 `session.created` 后的 `session.updated`）在 post-commit effect 中等待前序持久事件首轮投递结算后再推送至 `GlobalBus`，保持实机 SSE 顺序稳定且不阻塞无关实体。 | `bus/index.ts`, `bus/bus-durable-runtime.ts` |
| **AP-10** | P3 | `parseRetryAfterMs` 严格按 RFC 9110 解析 `Retry-After`：十进制非负整数秒（`/^\d+$/`）或合法 HTTP-date（拒绝 `0x20`、`1e7` 等非规范字面量），`retry-after-ms` 仅接受十进制正数 `/^\d+(?:\.\d+)?$/`。 | `llm/activity.ts` |
| **AP-11** | P3 | `ServeRuntimeMemoryMetrics.register` 为每次注册保存独立句柄对象并按句柄对象身份解绑，避免复用同一回调函数时旧注销器误删替换者。 | `runtime/memory-metrics.ts` |
| **AP-12** | P3 | `ServeRuntimeMemoryMetrics.providerSnapshots` 使用 `Object.create(null)` 构造结果映射，使 `__proto__` 等任意合法非空 provider ID 保留为自有可枚举键并正常序列化。 | `runtime/memory-metrics.ts` |

### Phase 3 — Slice AQ：跨包共享原语与频道运行时（`AQ-01`–`AQ-10`）

| 编号 | 级别 | 根因与单事实来源修复方案 | 目标文件 |
|---|---|---|---|
| **AQ-01** | P1 | `DingTalkAdapter.post` 仅对明确拒绝证据（HTTP 4xx 非 408、`result.ok === false`、非零数字 `errcode`）抛 `DeliveryRejectedError`；HTTP 200 空体、非 JSON、非对象或缺失 `errcode` 视为不确定回执抛普通 `Error`（保留 `ambiguous` 状态防重复投递）。同步更新过期单测 `round10-dingtalk-ack-contract.test.ts`。 | `packages/channel-runtime/src/adapters/dingtalk.ts`, `packages/channel-runtime/test/round10-dingtalk-ack-contract.test.ts` |
| **AQ-02** | P1 | 在 `channel-runtime/src/adapter.ts` 定义统一 SDK 拒绝归一化辅助并在 `telegram.ts`（`GrammyError` 4xx 非 408 且 `ok === false`）、`slack.ts`（`slack_webapi_platform_error` / `ok === false` 显式拒绝）、`discord.ts`（`DiscordAPIError` HTTP 4xx 非 408）的发送与图片上传边界将确定性拒绝转换为 `DeliveryRejectedError`，同时保持网络、超时与 5xx 处于 `ambiguous`。 | `packages/channel-runtime/src/adapter.ts`, `adapters/{telegram,slack,discord}.ts` |
| **AQ-03** | P2 | `SignalAdapter` 逐条校验信封字段类型（要求字符串 `source`/`dataMessage.message` 与有限数字时间戳），单条畸形信封记录告警并跳过，继续按序分发同批健康消息而不中断轮询；`start()` 失败时确保重置 `running = false` 与 `abortController`。 | `packages/channel-runtime/src/adapters/signal.ts` |
| **AQ-04** | P2 | 在 `adapter.ts` 新增 `optionalProviderReceipt(id, fallbackReceipt)`，仅在 provider 返回非空白有效 ID 时附带 `providerID`，否则以显式确认码（`code=0`/`errcode=0`）作为 `receipt` 且不输出空白 `providerID`；接入 `feishu.ts` 与 `wecom.ts`。 | `packages/channel-runtime/src/adapter.ts`, `adapters/{feishu,wecom}.ts` |
| **AQ-05** | P2 | 在 `adapter.ts` 新增 `nonBlankExternalID`（与 `NonBlankExternalIdentifier` 同语义 `/\S/`），在 `line.ts`、`mattermost.ts`、`wecom.ts` 入站解析时对空白必需 ID 直接返回 HTTP 400（永久格式错误）而非透传导致 503；并在 `listener-owner.ts` 将 `ChannelIngressValidationError` 映射为 HTTP 400。 | `packages/channel-runtime/src/adapter.ts`, `adapters/{line,mattermost,wecom,listener-owner}.ts` |
| **AQ-06** | P2 | `packages/util/src/durable-publication.ts` 的 `stablePublicationValue` 使用与区域无关的码元全序比较（`left < right ? -1 : left > right ? 1 : 0`）替代 `localeCompare`，确保含 NFC/NFD Unicode 等价键的对象规范序列化与插入顺序无关。 | `packages/util/src/durable-publication.ts` |
| **AQ-07** | P2 | `WeComAdapter.prepareImage`（及同模式的 `FeishuAdapter.prepareImage`）在图片消息获 provider 明确成功回执后即锁定图片回执返回；若附加独立标题文本发送失败，记录告警而不丢弃已送达图片回执或将整次投递误标为 `DeliveryRejectedError`。 | `packages/channel-runtime/src/adapters/wecom.ts`, `adapters/feishu.ts` |
| **AQ-08** | P2 | 在 `adapter.ts` 新增 `requiredProviderID(id, label)` 供 `providerReceipt` 与全部 6 个 `startThread`（`slack`/`feishu`/`mattermost`/`signal`/`whatsapp`/`msteams`）共用，拒绝空白线程路由 ID。 | `packages/channel-runtime/src/adapter.ts`, `adapters/{slack,feishu,mattermost,signal,whatsapp,msteams}.ts` |
| **AQ-09** | P3 | 在 `packages/transport-protocol/src/attachment-resource.ts` 的 `AttachmentDownloadFilenameSchema` 中增加 `isWellFormed()` 校验，在 URL 编码与 `Content-Disposition` 序列化之前拒绝孤立 UTF-16 代理码元，保留所有合法 Unicode 文件名字节不变。 | `packages/transport-protocol/src/attachment-resource.ts` |
| **AQ-10** | P3 | 遵循不静默改变持久化 `opencorvus/workspace-tree@1`（`initial_tree_sha256`）哈希身份且不引入平行双协议的原则，将重复的码元比较器收敛为 `@opencorvus-ai/plugin/workspace-tree` 唯一导出的 `compareWorkspaceTreePaths`，由 `execution-capsule/filesystem-tree.ts` 直接复用，并将校验错误文案显式标明 UTF-16 码元排序契约（与 `task-artifact` UTF-8 字节排序显式区分）。 | `packages/plugin/src/workspace-tree.ts`, `packages/opencorvus/src/execution-capsule/filesystem-tree.ts` |

### Phase 4 — Slice AR：可见 GUI 焦点与无障碍名称修复（`AR-01`–`AR-05`，零脏文件 / 零 i18n JSON 改动）

| 编号 | 级别 | 根因与单事实来源修复方案 | 目标文件 |
|---|---|---|---|
| **AR-01** | P2 | 在 `univer-spreadsheet-adapter.js` 挂载 `MutationObserver` 同步 Univer 自身可见性状态到 DOM 交互性：将关闭的 `[data-u-comp="sidebar"]`（`aria-expanded !== "true"`）与携带 `.univer-hidden` 的辅助容器（含 Univer 隐藏态 `ProgressBar`）设为 `inert` 与 `aria-hidden="true"`，打开/可见时恢复交互，并为进度条关闭按钮补充已有本地化关闭名称，彻底消除离屏按钮进入 Tab 序与 22px 水平偏移裁切行号问题。 | `packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js` |
| **AR-02** | P2 | `openInteractiveArtifactInRightDock` 支持 `focus?: boolean` 并透传给 `presenter.openTab`；`InteractiveArtifactPart` 的用户触发 `openInRightDock()` 传入 `focus: true`；`app/bindings.ts` 在右栏面板呈现后等待异步加载完成（最多 20 帧 rAF，若用户已主动切走焦点则放弃），将焦点稳定落到目标产物内首个可交互控件而非 `body`。 | `packages/overlay/src/services/right-dock-artifact.ts`, `packages/overlay/src/components/InteractiveArtifactPart.tsx`, `packages/overlay/src/app/bindings.ts` |
| **AR-03** | P2 | `PresentationArtifact.tsx` 追踪 `host > .controls` 内当前持有焦点的导航按钮；当 `slidechanged`/`overview*` 使该按钮变为 `disabled` 且焦点跌落到 `body`（用户未切走）时，自动将焦点稳定归还给演示文稿区域 `host`。 | `packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx` |
| **AR-04** | P3 | `InteractiveArtifactPart.tsx` 为停靠态内联卡片标题与“查看/Focus”“移回对话/Return inline”标签赋予唯一稳定 ID，通过 `aria-labelledby`（动作在前、标题在后）组合可访问名称，保持可见文案与原产物标题不变且不改动 i18n JSON。 | `packages/overlay/src/components/InteractiveArtifactPart.tsx` |
| **AR-05** | P3 | 在 `terminal/pane-state.ts` 派生分屏显示名称 `paneDisplayTitle`（单窗格保持原名，分屏附加窗格序号 `1`/`2`），复用于 `views.tsx` 窗格 `<section aria-label>` 与分屏头标题，并扩展 `localizeTerminal` 在分屏时追加该窗格标识到终端输入框 `aria-label`，单窗格名称不变且零 i18n 改动。 | `packages/overlay/src/components/terminal/{pane-state.ts,views.tsx,controller.ts}`, `packages/overlay/src/utils/terminal-locale.ts` |

---

## 验证与交付计划

1. **正向契约测试**：
   - `packages/opencorvus/test/harness-round12-18281-remediation.test.ts`（覆盖 `AO-01`–`AO-12` 与 `AP-01`–`AP-12` 全部真实行为、SQLite 持久状态、冷恢复与错误契约，零负向测试）
   - `packages/channel-runtime/test/round12-18283-channel-remediation.test.ts` + 更新 `round10-dingtalk-ack-contract.test.ts`（覆盖 `AQ-01`–`AQ-05`, `AQ-07`–`AQ-08` 真实本地 HTTP 回环与投递状态）
   - `packages/util/test/round12-18283-primitives.test.ts`（或直接纳入 `packages/opencorvus/test/harness-round12-18281-remediation.test.ts` 覆盖 `AQ-06`/`AQ-09`/`AQ-10`）
2. **相关既有回归测试 + 类型检查 + 仓库门禁**：
   - 跑 `workspace-lifecycle.test.ts`、`llm/activity.test.ts`、`runtime/extension-host.test.ts`、`attachment-media-identity.test.ts`、`fact-check-domain-incomplete-settlement.test.ts`、`vision-toolkit.test.ts`、`unicode-workspace-path.test.ts`、`packages/channel-runtime/test/`、`packages/plugin/test/`、`packages/util/test/`。
   - 跑 `typecheck`（`opencorvus`/`overlay`/`util`/`plugin`/`transport-protocol`/`channel-config`/`channel-runtime`）、`overlay build`、`check:renderer-surface`、`check:i18n`、`check:css-tokens`、`api:routes-check`、`docs:check`、`module-topology`、`check:dead-code`、`architecture-index`。
3. **可见有头 Chromium 视觉验收（端口 `18285`）**：
   - 使用独立 `scratch/r12-harness/verify-r12-gui.mjs`（Node.js + `headless: false`）在 `en-US` Light（`1024×768` / `1440×900`）与 `zh-CN` Dark（`1024×768` / `1280×720`）逐项实机验证 `AR-01`–`AR-05` 并截图，全部截图经 `read_file` 人工视觉确认，验证 0 console error / 0 page error / 0 `18285` 监听残留。
4. **精确路径提交、OpenAPI 同步、Spec 归档与自动 Push**。

---

## 执行记录与最终交付证据

### 1. 精确路径提交清单
- **Phase 3（Slice AQ：`AQ-01`–`AQ-10`）**：`8e88bba07` — `fix(channel-runtime,util,plugin,transport-protocol): remediate Round 12 Slice AQ channel delivery, ingress, and shared primitive contracts (AQ-01..AQ-10)`（18 文件）
- **Phases 1 & 2（Slices AO–AP：`AO-01`–`AO-12`、`AP-01`–`AP-12`、`AQ-10` 消费端）**：`90eb6eab6` — `fix(opencorvus): remediate Round 12 Slices AO-AP expert validation, workspace ownership, bus isolation, extension lifecycle, attachment repair, and LLM activity (AO-01..AO-12, AP-01..AP-12)`（32 文件）
- **Phase 4（Slice AR：`AR-01`–`AR-05`）**：`ff31479a8` — `fix(overlay): remediate Round 12 Slice AR spreadsheet hidden-surface focus, dock open focus handoff, presentation end-of-deck focus, docked card button names, and split terminal pane labels (AR-01..AR-05)`（11 文件）

### 2. 正向契约测试、回归测试与静态门禁证据
- **Round 12 新增/更新正向契约测试**：
  - `packages/opencorvus/test/harness-round12-18281-remediation.test.ts`：**14 pass / 0 fail**（235 expects，覆盖 `AO-01`–`AO-12`、`AP-01`–`AP-12`、`AQ-06`/`AQ-09`/`AQ-10`）
  - `packages/channel-runtime/test/round12-18283-channel-remediation.test.ts` + `round10-dingtalk-ack-contract.test.ts`：**12 pass / 0 fail**（41 expects，覆盖 `AQ-01`–`AQ-05`、`AQ-07`–`AQ-08`）
- **受影响既有回归套件**：
  - `workspace-lifecycle.test.ts`：**18 pass / 0 fail**（含跨进程接管与项目删除隔离）
  - `attachment-media-identity.test.ts`（11/11）、`fact-check-domain-incomplete-settlement.test.ts`（5/5）、`unicode-workspace-path.test.ts`（20/20）、`runtime/extension-host.test.ts`、`llm/activity.test.ts`、`vision-toolkit/vision-toolkit.test.ts`：全部通过
  - `channel-runtime`（`feishu-adapter`、`round9-*`、`round19-*`、`round24-*`）、`packages/plugin/test`、`packages/util/test`：**331 pass / 0 fail**
- **类型检查、构建与仓库门禁**：
  - `typecheck`（`util`、`plugin`、`transport-protocol`、`channel-config`、`channel-runtime`、`overlay`、`opencorvus`）：**7/7 exit 0**
  - `packages/overlay` 生产构建 + `check:renderer-surface`、`check:i18n`（5,943 keys）、`check:css-tokens`（15,087 refs / 288 global tokens）：**全部通过**
  - `check:sdk-imports`、`check:ai-runtime`、`check:package-topology`、`check:module-topology`（2,072 modules / 0 cycles）、`check:expert-squad-types`、`api:routes-check --treeish HEAD`（70 files / 14 streams）、`docs:check --treeish HEAD`（479 ops / 29 groups）、`check:dead-code`（9 workspaces）：**全部通过**

### 3. 可见有头 Chromium（`headless: false`）实机视觉验收账本（端口 `18285`）
- **驱动方式**：Node.js + Playwright `chromium.launch({ headless: false })` 访问隔离启动的 `http://127.0.0.1:18285/ui`（`opencorvus serve --hostname 127.0.0.1 --port 18285`），0 console error / 0 page error / 0 残留端口监听（`18281`–`18285` 均 0 LISTEN）。
- **验证覆盖与截图人工复核**（`en-US` Light `1024×768` & `1440×900`；`zh-CN` Dark `1024×768` & `1280×720`）：
  - `AR-01`：`ar01-{en,zh}-1024-tab.png` — Tab 越过 `Defined names` / `定义名称` 后直接进入 `All sheets` / `全部工作表` → `North` → 缩放控件，0 未命名按钮、0 关闭态侧栏焦点、`beforeSheetRect == afterSheetRect`（`x: 629, width: 379, maxScrollLeft: 0`），左侧行号 `1..18` 完整无裁切；`[data-u-comp="sidebar"]` 与 `.univer-hidden` 均正确置 `inert=true, aria-hidden="true"`。
  - `AR-02`：`ar02-{en,zh}-open-focus.png` — 键盘 `Enter` 激活电子表格与演示文稿的“在右侧栏打开”后，焦点均稳定落在右栏内首个可交互控件（`BUTTON "Copy text"` / `BUTTON "复制文本"`，`inRightDock: true, isBody: false`），并捕获修复了 Univer 初始化期间在 `document.body` 挂载的裸 `contenteditable` 门户节点夺焦问题。
  - `AR-03`：`ar03-{en,zh}-{last,first}-slide.png` — 演示文稿在 3/3 末页禁用 `Next` 及 1/3 首页禁用 `Previous` 时，焦点均稳定归还至演示文稿区域（`focusedDeck: true, isBody: false, ariaLabel: "AR presentation"`）。
  - `AR-04`：`ar04-{en,zh}-docked-cards.png` — Chromium Accessibility Tree 实测全部停靠卡片操作按钮均携带唯一产物名称（`Focus/Return inline AR {tree,presentation,spreadsheet}` 与 `查看/移回对话 AR {tree,presentation,spreadsheet}`）。
  - `AR-05`：`ar05-{en,zh}-1024-split.png` — 单窗格保持 `Windows PowerShell` 与 `Terminal input` / `终端输入`；分屏后双窗格分别呈 `Windows PowerShell 1` / `Windows PowerShell 2` 与 `Terminal input — Windows PowerShell 1/2` / `终端输入 — Windows PowerShell 1/2`。

### 4. 隔离项说明（不越界改动）
- Slice AR 记录的 2 项 `[DIRTY-TOUCHED]` 缺陷（`scheduled-automations/*` 手动运行失焦与 `FileEditorPane.*` 打开 JSON 初始 `Ctrl+F`）位于共享工作区并行脏文件中，严格遵守工作区隔离原则未予修改。
