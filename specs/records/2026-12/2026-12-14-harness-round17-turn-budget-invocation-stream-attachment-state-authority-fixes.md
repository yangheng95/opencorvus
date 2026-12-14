# Harness 第十七轮根因治理（`turn-budget` 有界真 LRU 隔离 Ajv/零分配负载估算/单源系统估算、`PermissionInvocation` 规范 `attachment:` URI 与 Windows 路径归一化及 `list` 投机只读、`stream-activity` 共享单监听器中止流与 O(1) 错误码查表、`AttachmentStore` 数据库路径命名空间缓存、`AgentLoop` `safeStringify` 安全摘要错误、`SessionPromptState` 反向目录索引/零轮询 `idleWaiters` 唤醒/宿主中立定时器及 `PermissionAuthority` 实例级策略落盘记忆）与第十八轮深度审计方案

## Recall

### 1. 用户原始要求

在第十六轮 7 大支柱根因治理交付（`c5aba1477`，真实 HTTP E2E 首轮估算 Token 降至 `8,670`，较第二轮基线累计下降 `-52.3%`）并输出第十七轮深度审计结论后，用户指令继续实施第十七轮治理方案、完成端到端测试，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R17-1（`runtime/turn-budget.ts` 有界真 LRU 隔离 Ajv 编译、零分配负载统计与单源系统估算）**：
   - 在 [runtime/turn-budget.ts](../../../packages/opencorvus/src/runtime/turn-budget.ts) 中：
     - 移除全局无界单例 `structuredOutputAjv`，改用有界真 LRU `CanonicalCache<StructuredOutputPayloadValidator>(128)`，未命中时在局部独立 `Ajv2020` 实例上编译，彻底消除长跑进程 Schema 泄漏与跨调用方相同 `$id` 冲突；
     - `summarizeModelMessagePayloads` 用零分配 `RequestBudget.estimateJsonValueChars(part)` 替换 `JSON.stringify(part).length`，消除多 MB base64 整串拷贝及 `BigInt`/循环对象崩溃；
     - `estimateTurnRequestBudget` 改为直接复用单一事实源 `RequestBudget.estimateSystemPayload(input.system)`。
2. **Pillar R17-2（`permission/invocation.ts` 规范 `attachment:` URI、Windows 路径归一化与 `list` 投机只读）**：
   - 在 [permission/invocation.ts](../../../packages/opencorvus/src/permission/invocation.ts) 中：
     - `isPathInsideWorkspace` 统一拦截所有 `attachment:` 前缀（覆盖 `attachment://...` 与规范 `attachment:<sha>.<ext>`）以及 `/attachment/`，并在 `win32` 经 `Filesystem.windowsPath(trimmed)` 归一化 Git Bash/WSL 路径后解析，与 `read`/`glob`/`grep`/`list` 保持单一语义；
     - `isSpeculativeStreamReadOnlyBuiltin` 将只读目录列举工具 `list` 纳入投机并发白名单（`path` 未提供时默认工作区根为 `true`，提供时校验 `isPathInsideWorkspace`）。
3. **Pillar R17-3（`util/stream-activity.ts` 单次共享中止 Promise、$O(1)$ 错误码集合与零分配暂停截止计算）**：
   - 在 [util/stream-activity.ts](../../../packages/opencorvus/src/util/stream-activity.ts) 中：
     - `abortableIterable` 将 `abortPromise` 与 `{ once: true }` 监听器提升至 `while (true)` 循环外（附带空 `.catch(() => undefined)` 杜绝 `yield` 间隙未处理拒绝窗口，并在外层 `finally` 移除监听），把每次响应数千次分配降至 1 次；
     - `transportErrorFacts` 用静态 `ReadonlySet` 替换 `STREAM_ERROR_CODES.find(...)`；
     - `schedulePause` 用零分配 `for...of` 循环计算最大 `hold` 截止时间，消除 `...holds.values()` 展开。
4. **Pillar R17-4（`storage/attachment-store.ts` 缓存当前 `Database.Path()` 命名空间 SHA-256）**：
   - 在 [storage/attachment-store.ts](../../../packages/opencorvus/src/storage/attachment-store.ts) 中：
     - 在 `storageDir(projectDir)` 中按当前 `Database.Path()` 缓存最近一次 `(rawDatabasePath, databaseNamespace)`，同一活跃库重复附件操作不再反复 `path.resolve` + SHA-256；数据库路径变化时自动重算。
5. **Pillar R17-5（`runtime/agent-loop.ts` 维护摘要错误安全序列化）**：
   - 在 [runtime/agent-loop.ts](../../../packages/opencorvus/src/runtime/agent-loop.ts) 中：
     - `maintenanceSummaryFailureMessage` 复用 `@/util/log-safety` 的 `safeStringify(error)` 替换裸 `JSON.stringify(error)`，保证含 `BigInt` 或循环引用的异常对象不会二次抛出 `TypeError`。
6. **Pillar R17-6（`session/prompt/state.ts` 反向目录索引、零轮询 `idleWaiters` 唤醒与宿主中立定时器）**：
   - 在 [session/prompt/state.ts](../../../packages/opencorvus/src/session/prompt/state.ts) 中：
     - 维护单一事实源反向索引 `sessionDirectoryIndex: Map<string, string>` 与 `statesByDirectory` 原子同步，将 `existingStateEntryBySessionID`、`existingStateEntryByAbort`、`hasOwnedPromptInAnyDirectory` 与 `ownedPromptSessionIDs` 降至 $O(1)$；
     - 在 `waitForTaskRootIngressIdle` 中接入已存在的 `ownership.idleWaiters` 事件唤醒并与非活跃超时轮询竞争（`finally` 清理监听器），空闲完成立即返回（零 25–250ms 尾延迟）；
     - 将 `releaseDurableOwnerUntilSettled` 第 1055 行宿主绑定的 `await Bun.sleep(250)` 替换为宿主中立 `setTimeout` Promise。
7. **Pillar R17-7（`permission/authority.ts` 实例级记忆已落盘不可变 `permission_policy` 会话）**：
   - 在 [permission/authority.ts](../../../packages/opencorvus/src/permission/authority.ts) 中：
     - 在现有每实例 `createInstanceState` 状态中维护有界真 LRU `recordedPolicySessions: Set<string>`（上限 1,024，随实例销毁自动清空并按数据库路径隔离）；同一会话首次观察或写入不可变 `permission_policy` 行后，后续权限工具调用直接跳过冗余 SQLite `SELECT`，同时严格保留既有 `policyRevision` 哈希格式与返回语义。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round17-turn-budget-invocation-stream-attachment-state-authority.test.ts`；
   - 运行受影响既有回归套件（`sota-wave4-streaming-reads-profiles-calendar.test.ts`、`stream-activity` 相关测试、`permission` 权限权威测试、`session/prompt` 生命周期测试、`harness-deep-hardening.test.ts`、`harness-round16-...test.ts`）；
   - 运行真实 HTTP 端到端验证（校验工具回环、Token 预算稳守 `<= 8,700` 与干净停机）；
   - 全仓门禁通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
9. **第十八轮深度审计**：排查剩余未深审核心路径（如 `permission/authority.ts` 其余查询/等待路径、`session/message.ts`、`session/processor.ts`、`session/prompt.ts`、`provider/transform.ts`、`tool/grep.ts`、`tool/glob.ts`、`tool/write.ts` 等），输出带精确文件与行号证据的下一轮根因清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 实证复核结论（避免破坏既有正确行为）：
  - `session/prompt/state.ts` 中的 `cancellationReceipts` 已在 `terminatePromptResources`（无 `settlementRequired` 时）、`startCancellationReceiptRetry` 成功后及 `clearCancellationReceipt` 中正确清理，不应擅改其结算契约；真正缺陷是 `statesByDirectory` 线性扫表、`idleWaiters` 声明未消费以及 `Bun.sleep(250)` 宿主绑定；
  - `permission/authority.ts` 中 `policyRevision` 哈希已写入历史库 `permission_policy.revision` 与 `permission_ledger.policy_revision`，其固定键顺序已具确定性，必须保持向后兼容不得擅换哈希格式；真正缺陷是每次工具调用重复 `SELECT` 不可变 `permission_policy` 表。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `runtime/turn-budget.ts`、`permission/invocation.ts`、`tool/ls.ts`、`util/stream-activity.ts`、`storage/attachment-store.ts`、`runtime/agent-loop.ts`、`session/prompt/state.ts`、`permission/authority.ts`、`util/canonical-cache.ts`、`util/canonical-digest.ts` 与 `session/request-budget.ts`，并全仓搜索全部调用方与既有测试。

---

## 问题深度与影响面分析

- **R17-1 (`runtime/turn-budget.ts`)**：消除多租户/长进程下全局 `Ajv2020` 实例的内存泄漏和 `$id` 冲突崩溃，同时消除诊断日志中大载荷 `JSON.stringify` 拷贝与系统 Token 重复实现。
- **R17-2 (`permission/invocation.ts`)**：修复 Windows 下合法 POSIX 风格工作区路径被误拒投机只读、规范 `attachment:` 引用穿透到磁盘 `realpathSync` 探测，以及 `list` 工具未加入投机只读并发白名单的问题。
- **R17-3 (`util/stream-activity.ts`)**：流式 LLM 响应核心循环从每块分配 1 个 Promise + 2 次 DOM 事件表变更收敛为整条流恒定 1 次，大幅降低高频流式生成 GC 压力与事件循环抖动。
- **R17-4 (`storage/attachment-store.ts`)**：消除每次附件操作重复 `path.resolve` + SHA-256。
- **R17-5 (`runtime/agent-loop.ts`)**：避免异常对象包含 `BigInt`/循环引用时在错误诊断路径上二次崩溃掩盖根因。
- **R17-6 (`session/prompt/state.ts`)**：消除多项目并行下会话查找线性扫描、根唤醒空闲等待尾延迟与 `Bun.sleep` 宿主绑定。
- **R17-7 (`permission/authority.ts`)**：消除单会话长工具链每次权限检查对不可变 `permission_policy` 表的重复 SQLite 读取，并通过每实例状态天然隔离项目与测试数据库重置。

---

## 实施步骤

1. 实施 R17-1、R17-2、R17-3：[runtime/turn-budget.ts](../../../packages/opencorvus/src/runtime/turn-budget.ts)、[permission/invocation.ts](../../../packages/opencorvus/src/permission/invocation.ts)、[util/stream-activity.ts](../../../packages/opencorvus/src/util/stream-activity.ts)。
2. 实施 R17-4、R17-5、R17-6、R17-7：[storage/attachment-store.ts](../../../packages/opencorvus/src/storage/attachment-store.ts)、[runtime/agent-loop.ts](../../../packages/opencorvus/src/runtime/agent-loop.ts)、[session/prompt/state.ts](../../../packages/opencorvus/src/session/prompt/state.ts)、[permission/authority.ts](../../../packages/opencorvus/src/permission/authority.ts)。
3. 编写聚焦正向测试与真实 HTTP E2E 验证，运行受影响回归套件与全仓门禁。
4. 完成第十八轮深度审计并将实测指标与审计结论回写本文。

---

## 第十七轮实施与验收证据

### 1. 单元测试与既有回归套件

- **聚焦正向测试** `packages/opencorvus/test/harness-round17-turn-budget-invocation-stream-attachment-state-authority.test.ts`：**5 pass / 0 fail（38 expect）**：
  - `R17-1`：验证 `compileStructuredOutputPayloadValidator` 在两个不同 Schema 共享相同 `$id` 时无冲突编译且通过键序无关规范缓存命中，验证 `summarizeModelMessagePayloads` 安全估算含 `BigInt`/循环引用载荷，验证 `estimateTurnRequestBudget` 与 `RequestBudget.estimateSystemPayload` 完全一致；
  - `R17-2`：验证 `isSpeculativeStreamReadOnlyBuiltin` 允许工作区内 `list` 与 Windows 下 POSIX/Git Bash 风格工作区路径，并拒绝区外 `list` 及规范 `attachment:<sha>.<ext>` 引用；
  - `R17-3`：验证 `abortableIterable` 在 150 个分块全流程中仅注册/移除 1 次 `abort` 监听器并在流中中止时精确传播原因，验证 `transportErrorFacts` $O(1)$ 查表与 `withStreamActivity` 最大 `holdPauseUntil` 截止窗口；
  - `R17-4 & R17-5`：验证 `AttachmentStore` 经缓存数据库命名空间稳定读写回环，及 `maintenanceSummaryFailureMessage` 安全格式化含 `BigInt` 与循环引用的异常对象；
  - `R17-6 & R17-7`：验证 `SessionPromptState.waitForTaskRootIngressIdle` 经 `idleWaiters` 即时唤醒（`< 180ms`，远快于旧 `250ms` 轮询周期）、`sessionDirectoryIndex` 精确追踪活跃会话，以及 `PermissionAuthority` 同会话多次权限调用仅写入一条 `permission_policy` 并稳定复用。
- **既有受影响回归套件（8 个文件，共 60 项测试）**：
  - `harness-deep-hardening.test.ts`、`permission-fast-path.test.ts`、`permission-two-mode.test.ts`（含会话内动态切换 `permission_mode`）、`round11-stream-activity-abort-socket.test.ts`、`round21-stream-activity-util.test.ts`、`sota-wave4-streaming-reads-profiles-calendar.test.ts`、`stream-activity-abort.test.ts`、`stream-activity-pause-bound.test.ts` 全部通过（**60 pass / 0 fail，604 expect**）。

### 2. 真实 HTTP 端到端验收（`e2e-harness-round17-check.ts`）

- 结果：**`R17_E2E_OK`**
- 实测指标：
  - `llmTurn: 3`（Step 1 并行投机只读 `list` + `read` → Step 2 同会话双写 `edit` + `write` → Step 3 终态回复与磁盘核对）
  - `observedListSuccess: true`、`observedReadSuccess: true`、`observedEditSuccess: true`、`observedWriteSuccess: true`、`finalFilesMatch: true`
  - `stopElapsedMs: 38`
  - `firstTurnSystemChars: 12,321`，`firstTurnToolChars: 22,341`，**`firstTurnTotalTokensEst: 8,670`**（稳守 `-52.3%` 累计降幅）。

### 3. 全仓门禁

- `bun run check:architecture-index`：通过（20 份当前架构文档索引完整）
- `bun run check:package-topology`：通过（10 个工作区包无环）
- `bun run api:routes-check`：通过（37 文件 6 项规则清洁）
- `bun run docs:check`：通过（368 ops，27 groups）
- `bun run typecheck`：通过（`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` 与全仓 8 个 `turbo run typecheck` 任务全部通过）
- `bun run check:module-topology -- --index`：提交前对暂存索引验证通过

---

## 第十八轮深度审计（剩余反科学、不合逻辑与过度抽象清单）

以下 7 项问题均基于源码逐行核验，作为下一轮（第十八轮）根因治理候选：

1. **R18-1：`auth/index.ts` 模块加载期冻结文件路径与每轮 LLM 全量读盘/Zod 校验 `auth.json`**
   - 证据：[auth/index.ts](../../../packages/opencorvus/src/auth/index.ts#L89-L172)、[session/llm.ts](../../../packages/opencorvus/src/session/llm.ts#L213)
   - 根因：`filepath = path.join(Global.Path.data, "auth.json")` 在模块首次加载时被冻结，且 `Auth.get(providerID)` 在每个 LLM 请求步都会调用 `Auth.all()` -> `readEntries()` 全量读盘、`JSON.parse` 并对全部 Provider 逐项执行 Zod `Entry.safeParse`；应改为动态解析路径并按 `(filepath, mtimeMs, size)` 缓存解析快照（写入时立即失效）。
2. **R18-2：`tool/grep.ts` `statMtimesConcurrently` 忽略取消/超时且同批命中行被 `redactInlinePayloads` 重复扫描三次**
   - 证据：[tool/grep.ts](../../../packages/opencorvus/src/tool/grep.ts#L95-L110)、[L349-L350](../../../packages/opencorvus/src/tool/grep.ts#L349-L350)、[L377-L393](../../../packages/opencorvus/src/tool/grep.ts#L377-L393)、[L426](../../../packages/opencorvus/src/tool/grep.ts#L426)
   - 根因：`statMtimesConcurrently` 缺少 `abort` 与 `deadlineAt` 批次守卫（与 `glob.ts:83` 不一致）；此外第 379、392、426 行对同一批匹配结果连续三次调用 `redactInlinePayloads` 做整段正则扫描。
3. **R18-3：`format/index.ts` 与 `tool/write.ts` 无格式化器时仍强制回读整文件且大文件 `split("\n")` 分配数组**
   - 证据：[format/index.ts](../../../packages/opencorvus/src/format/index.ts#L174-L200)、[tool/write.ts](../../../packages/opencorvus/src/tool/write.ts#L91-L107)、[L126](../../../packages/opencorvus/src/tool/write.ts#L126)
   - 根因：`Format.file` 返回 `Promise<void>` 无法告知调用方“实际未运行任何格式化器”，导致 `write.ts`（95%+ 无格式化器场景）刚写完文件立刻 `files.readFile` + UTF-8 二次解码；同时第 126 行对超大文件（`> 256 KB`）用 `contentNew.split("\n").length` 分配巨型数组计行而非零分配扫描。
4. **R18-4：`provider/transform.ts` 多图对话每步重复解码整张图片 base64、`split(";")` 切分多 MB 字符串及循环内重复分配常量集**
   - 证据：[provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts#L496-L508)、[L572-L593](../../../packages/opencorvus/src/provider/transform.ts#L572-L593)、[L1145](../../../packages/opencorvus/src/provider/transform.ts#L1145)
   - 根因：`unsupportedParts` 对每个 `image` 块调用两次 `part.image.toString()`，每步全量 base64 解码生成丢弃的 `Buffer`，并对整串多 MB `data:` URL 执行 `.split(";")[0]`；`inlineLocalAttachments` 对每条消息的非文件部分也串行 `await`；`options` 第 1145 行每次调用重造 `new Set(["@ai-sdk/openai", "@ai-sdk/azure"])`。
5. **R18-5：`tool/surface-resolver.ts` 重复提取 `harnessGrantedRefs`、嵌套线性查找与每步重算技能资格排序键**
   - 证据：[tool/surface-resolver.ts](../../../packages/opencorvus/src/tool/surface-resolver.ts#L672-L696)、[L1264-L1272](../../../packages/opencorvus/src/tool/surface-resolver.ts#L1264-L1272)、[L1365-L1418](../../../packages/opencorvus/src/tool/surface-resolver.ts#L1365-L1418)
   - 根因：`input.liveCatalog` 分支背靠背调用两次 `harnessGrantedRefs(input.harnessGrants, "execute")`；延续工具筛选在循环内嵌套 `.includes()` + `grants.find()`；`finalizeSkillSurface` 即使缓存命中也每步重跑全量权限过滤与 `JSON.stringify` 排序键拼装。
6. **R18-6：`session/llm.ts` 重复 `Object.keys(tools)`、单块系统提示词无谓 `join("\n")` 与 `prepareStep` 零变更回退重算全历史预算**
   - 证据：[session/llm.ts](../../../packages/opencorvus/src/session/llm.ts#L220-L246)、[L400-L433](../../../packages/opencorvus/src/session/llm.ts#L400-L433)、[L471](../../../packages/opencorvus/src/session/llm.ts#L471)
   - 根因：单次 `LLM.prepare` 调用三次 `Object.keys(tools)`；单块 `system` 仍执行 `system.join("\n")`；`prepareStep` 对 `step.stepNumber === 0` 仅在 `prepared === undefined` 时复用 `prevalidatedBudget`，当上游 `prepareStep` 返回对象但未改动 `messages`/`instructions`/`activeTools` 时仍退化为全量 `RequestBudget.estimate` 重扫。
7. **R18-7：`session/message.ts` `fromError` 遗漏常见瞬态传输错误码、双次 `unwrap()` 与 `default` 裸用 `JSON.stringify(e)`**
   - 证据：[session/message.ts](../../../packages/opencorvus/src/session/message.ts#L1820-L1870)、[L1940](../../../packages/opencorvus/src/session/message.ts#L1940)
   - 根因：第 1823–1824 行每次错误重复调用 `Assistant.shape.error.unwrap()`；第 1858 行仅识别 `ECONNRESET` 为可重试 `APIError`，将 `ETIMEDOUT`/`EPIPE`/`ECONNREFUSED`/`UND_ERR_SOCKET`/`UND_ERR_HEADERS_TIMEOUT`/`UND_ERR_BODY_TIMEOUT` 误归类为不可重试 `UnknownError`；第 1940 行在 `default` 兜底路径裸用 `JSON.stringify(e)`，遇到 `BigInt`/循环对象或 `undefined` 会二次抛错或触发 Schema 校验失败，应统一复用 `safeStringify(e)` 与共享传输错误码集合。
