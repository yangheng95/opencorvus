# Harness 第十三轮根因治理（`SessionSummary` 零工具水合索引快照范围、`SessionStatus` 有界真 LRU 回收与零序列化状态比较/轮次校验复用、`PermissionPolicyRules` 正则 LRU 缓存与单次规范路径解析、`WebFetch`/`WebSearch` 会话级有效配置 + `TurndownService` 复用与数字强转、`TodoStore` 分块查询、`SessionCompaction` `BigInt` 安全投影及剩余常驻工具描述瘦身）与第十四轮深度审计方案

## Recall

### 1. 用户原始要求

在第十二轮 7 大支柱根因治理交付（`51da9853e`）并输出第十三轮 7 项深度审计结论后，用户指令继续落盘实施第十三轮方案、完成端到端测试，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R13-1（`SessionSummary.summarize` 零工具输出水合的 2 条索引 SQL 快照边界查询）**：
   - 在 [session/summary.ts](../../../packages/opencorvus/src/session/summary.ts) 中新增 `snapshotRangeForSession(sessionID)`：使用 2 条 `LIMIT 1` SQLite 查询直接检索 `PartTable JOIN MessageTable` 中该会话按 `(m.time_created, m.id, p.time_created, p.id)` 排序的最早 `step-start`/`patch` 快照哈希 `from` 与最新 `step-finish` 快照哈希 `to`；
   - `SessionSummary.summarize` 改走 `snapshotRangeForSession(input.sessionID)` + `Snapshot.diffFull(from, to)`，彻底消除为提取 2 个哈希字符串而调用 `Session.messages({ sessionID })` 全量水合整会话消息与工具输出的开销；保留 `computeDiff({ messages })` 供直接传入消息数组的既有调用方使用。
2. **Pillar R13-2 & R13-7a（`SessionStatus` 有界真 LRU 回收、零 `JSON.stringify` 状态等价判定与活跃轮次持久化校验复用）**：
   - 在 [session/status.ts](../../../packages/opencorvus/src/session/status.ts) 中：
     - 导出 `MAX_RETAINED_SETTLED_SESSIONS = 512` 与 `sameSessionStatus(left, right)`，用零分配字段比较彻底替代 `set()` 中单次调用最多 5 次的 `JSON.stringify` 状态对比；
     - 追踪已结清非活跃会话的真 LRU 队列 `settledSessionOrder`，在 `finishPromptGeneration` 与非执行态发布完成时登记并在超过上限时仅驱逐无活跃 prompt owner、无 `continuingPromptOwners`、无 `activityMonitors`、无 `settlementWaiters`、无在途 `publications` 且非 `isExecuting` 的最旧终态/空闲条目，消除长驻服务端内存与 `AbortSignal` 泄漏；
     - 在 `requireDurableInputMessage` 中顺带返回不可变的 `orderKey`（由 `MessageTable.time_created` 推导），并按当前活跃 `(sessionID, inputMessageID)` 缓存已校验的 `orderKey`，消除同轮次连续状态切换时每步重复执行两次同步 SQLite 查询。
3. **Pillar R13-3（`PermissionPolicyRules` 有界正则编译 LRU 缓存与单次规范路径候选集预解析）**：
   - 在 [permission/policy-rules.ts](../../../packages/opencorvus/src/permission/policy-rules.ts) 中：
     - 为 `globToRegExp` 增加按 `${pathMode ? "p" : "g"}\0${pattern}` 的有界真 LRU 编译缓存（`MAX_COMPILED_GLOB_CACHE = 512`）；
     - 抽取 `resolveTargetPathCandidates(paths, workspaceRoot)` 在单次 `evaluatePermissionRules` 内一次性解析 `workspaceRoot` 与每个目标路径的 `resolveCanonicalPathSync` 规范路径并复用，消除按规则条数重复执行 `fs.realpathSync`。
4. **Pillar R13-4（`WebFetchTool` 接入会话级 `EffectiveConfig`、复用 `TurndownService` 单例，与 `WebSearchTool` 统一 `z.coerce.number()`）**：
   - 在 [tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts) 中：
     - 改为调用 `EffectiveConfig.effective({ sessionID: ctx.sessionID })`（缺失上下文时回退 `EffectiveConfig.effective()`），使会话级沙箱与代理覆盖真实生效；
     - 复用模块级预配置只读 `TurndownService` 实例（替代每请求新建对象与移除规则表）；
     - `WebFetchParameters.timeout` 改为 `z.coerce.number().finite().positive().optional()`，保持对 `0`、负数、`NaN`、`Infinity` 的拒绝契约同时兼容数字字符串。
   - 在 [tool/websearch.ts](../../../packages/opencorvus/src/tool/websearch.ts) 中：`numResults` 改为 `z.coerce.number().int().min(1).max(50).optional()`。
5. **Pillar R13-5（`TodoStore.getBySessionIDs` 分块查询避免 SQLite 参数上限）**：
   - 在 [session/todo-store.ts](../../../packages/opencorvus/src/session/todo-store.ts) 中按 `TODO_QUERY_CHUNK_SIZE = 200` 分块执行 `inArray(TodoTable.session_id, chunk)` 与 `inArray(TodoSnapshotTable.session_id, chunk)`，保持既有严格顺序与校验契约。
6. **Pillar R13-6（`SessionCompaction` 工具输入投影安全处理 `BigInt` / `symbol` / `function`）**：
   - 在 [session/compaction.ts](../../../packages/opencorvus/src/session/compaction.ts) 中：
     - 在 `projectToolInputValue` 中将 `bigint` 稳定转换为十进制字符串、`symbol`/`function` 转为描述占位，防止 `jsonForTranscript` 与 `compactJsonProjection` 的 `JSON.stringify` 抛出 `TypeError` 阻断会话压缩；
     - 导出纯函数 `projectToolInputForCompaction` 供正向行为测试直接验证。
7. **Pillar R13-7b（剩余常驻工具描述无损精简）**：
   - 保持全部字段名称、类型、校验与运行时语义不变，无损精简 [tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts)、[tool/webfetch.txt](../../../packages/opencorvus/src/tool/webfetch.txt)、[tool/websearch.txt](../../../packages/opencorvus/src/tool/websearch.txt)、[tool/todo.ts](../../../packages/opencorvus/src/tool/todo.ts)、[tool/todo.txt](../../../packages/opencorvus/src/tool/todo.txt)、[tool/write.ts](../../../packages/opencorvus/src/tool/write.ts)、[tool/write.txt](../../../packages/opencorvus/src/tool/write.txt)、[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts)、[tool/edit.txt](../../../packages/opencorvus/src/tool/edit.txt) 中的重复措辞，目标将真实 HTTP E2E 首轮 `firstTurnTotalTokensEst` 从 `11,404` 压至 `~11,050` 左右。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round13-summary-status-policy-webfetch-todo-compaction.test.ts`；
   - 运行受影响既有回归套件（`tool/webfetch-timeout.test.ts`、`harness-round4-parity.test.ts`、`task-execution-activity.test.ts`、`compaction-fork-lifecycle.test.ts`、`harness-p0-p1-modernization.test.ts`、`harness-deep-hardening.test.ts` 等）；
   - 真实 HTTP 服务器端到端验证（覆盖 `firstTurnTotalTokensEst < 11,404`、流式读取/编辑/摘要/干净停机）；
   - 全仓门禁通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
9. **第十四轮深度审计**：继续审计剩余关键热路径（`session/message-v2.ts` / `session/message.ts`、`session/processor.ts`、`session/loop.ts`、`provider/provider.ts`、`tool/apply-patch.ts`、`tool/run-script.ts`、`mcp/index.ts`、`snapshot/index.ts` 等），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 实证契约核对：
  - `test/tool/webfetch-timeout.test.ts:15-34` 要求 `WebFetchParameters` 拒绝 `0`、`-1`、`-0.05`、`NaN`、`Infinity`、`-Infinity` 并接受 `undefined`、`0.05`、`30`、`120`；
  - `SessionStatus` 任何驱逐策略绝不能影响正在执行的 `streaming`/`retry`/`continuing` 会话或存在在途 `publications`/`settlementWaiters` 的会话；
  - `TurndownService` 每次调用 `turndown(node)` 仅读取其内部不可变规则集与选项，可安全复用模块级单例。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `session/summary.ts`、`session/status.ts`、`permission/policy-rules.ts`、`tool/webfetch.ts`、`tool/webfetch.txt`、`tool/websearch.ts`、`tool/websearch.txt`、`tool/todo.ts`、`tool/todo.txt`、`tool/write.ts`、`tool/write.txt`、`tool/edit.ts`、`tool/edit.txt`、`session/todo-store.ts`、`session/compaction.ts` 及全仓调用点与测试契约。

---

## 问题深度与影响面分析

- **R13-1 (`session/summary.ts`)**：2 条 `LIMIT 1` 索引 SQL 查询彻底替代整会话全量消息与工具输出水合，使长会话回合结束摘要耗时与内存占用保持 $O(1)$。
- **R13-2 & R13-7a (`session/status.ts`)**：有界真 LRU 回收终态会话、消除每步 5 次 `JSON.stringify` 与 2 次冗余 SQLite 查询，消除长驻进程内存泄漏并降低状态发布延迟。
- **R13-3 (`permission/policy-rules.ts`)**：正则编译 LRU 缓存 + 单次规范路径预解析消除多规则权限检查时的重复正则编译与同步 `fs.realpathSync`。
- **R13-4 (`tool/webfetch.ts`, `tool/websearch.ts`)**：对齐会话级 `EffectiveConfig`、复用 `TurndownService` 单例、补齐剩余两处网络工具的 `z.coerce.number()`。
- **R13-5 (`session/todo-store.ts`)**：分块 `inArray` 保护高会话量工作台查询免触 SQLite 参数上限。
- **R13-6 (`session/compaction.ts`)**：安全序列化 `BigInt` 等非标准载荷避免阻断上下文压缩。
- **R13-7b**：无损精简剩余常驻工具描述进一步压低首轮 Token 消耗。

---

## 实施步骤

1. 实施 R13-1、R13-2 与 R13-3：[session/summary.ts](../../../packages/opencorvus/src/session/summary.ts)、[session/status.ts](../../../packages/opencorvus/src/session/status.ts)、[permission/policy-rules.ts](../../../packages/opencorvus/src/permission/policy-rules.ts)。
2. 实施 R13-4、R13-5、R13-6 与 R13-7b：[tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts)、[tool/webfetch.txt](../../../packages/opencorvus/src/tool/webfetch.txt)、[tool/websearch.ts](../../../packages/opencorvus/src/tool/websearch.ts)、[tool/websearch.txt](../../../packages/opencorvus/src/tool/websearch.txt)、[tool/todo.ts](../../../packages/opencorvus/src/tool/todo.ts)、[tool/todo.txt](../../../packages/opencorvus/src/tool/todo.txt)、[tool/write.ts](../../../packages/opencorvus/src/tool/write.ts)、[tool/write.txt](../../../packages/opencorvus/src/tool/write.txt)、[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts)、[tool/edit.txt](../../../packages/opencorvus/src/tool/edit.txt)、[session/todo-store.ts](../../../packages/opencorvus/src/session/todo-store.ts)、[session/compaction.ts](../../../packages/opencorvus/src/session/compaction.ts)。
3. 编写聚焦正向测试 [harness-round13-summary-status-policy-webfetch-todo-compaction.test.ts](../../../packages/opencorvus/test/harness-round13-summary-status-policy-webfetch-todo-compaction.test.ts)，运行受影响回归套件、真实 HTTP E2E 与全仓门禁。
4. 完成第十四轮深度审计并将实测指标与审计发现回写本文。

---

## 第十三轮验证结果

1. **新增聚焦正向测试**：
   - `packages/opencorvus/test/harness-round13-summary-status-policy-webfetch-todo-compaction.test.ts`：**5/5 通过（32 expect() calls，0 失败）**，覆盖 `SessionSummary.snapshotRangeForSession` 零工具水合索引范围查询、`SessionStatus.sameSessionStatus` 零序列化比较 + 活跃轮次校验缓存 + 终态会话真 LRU 回收（不驱逐活跃会话）、`PermissionPolicyRules` 正则 LRU 缓存与规范路径候选预计算、`WebFetchTool`/`WebSearchTool` 数字强转与 `TurndownService` 跨请求复用、`TodoStore.getBySessionIDs` 跨 `200` 分块边界读取 205 个会话，以及 `SessionCompaction.projectToolInputForCompaction` 安全处理 `BigInt`/循环/`symbol`/`function`。
2. **既有受影响回归测试**：
   - `compaction-fork-lifecycle.test.ts`、`harness-deep-hardening.test.ts`、`harness-p0-p1-modernization.test.ts`、`harness-round4-parity.test.ts`、`task-execution-activity.test.ts`、`tool/webfetch-timeout.test.ts`：**38/38 通过（361 expect() calls，0 失败）**。
3. **真实 HTTP 服务器端到端验证（Live HTTP E2E）**：
   - 结果：`R13_E2E_OK`
   - 关键指标：`llmTurn = 4`，`firstTurnSystemChars = 18,203`，`firstTurnToolChars = 26,022`，**`firstTurnTotalTokensEst = 11,062`**（较第十二轮 `11,404` 再降 **-342 tokens**，较第二轮基线 `18,166` 累计压缩 **-7,104 tokens / -39.1%**）；`read` -> `todo` -> `edit` 全链路执行成功且目标文件与预期完全一致，干净停机耗时 `35ms`。
4. **全仓门禁**：
   - `bun run typecheck`：**8/8 packages 全部通过**；
   - `check:architecture-index`（20 docs）、`check:package-topology`（10 packages）、`api:routes-check`（37 files）、`docs:check`（368 ops, 27 groups）及 `check:module-topology -- --index` 全部通过。

---

## 第十四轮深度审计（已定位 7 项根因缺陷）

1. **R14-1（P0，`RunScriptTool` 每条 RPC 重复初始化工具、双次校验参数、无界无保护 IPC 序列化且缺少数字强转）**
   - 位置：[tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts) 第 134–141、235–259、405–406 行。
   - 现象与根因：
     - `invokeBridgedTool` 在脚本每次宿主 RPC 调用时都重新执行 `await toolInfo.init(...)`，脚本循环调用 `tools.read` 50 次就会重复初始化 50 次；
     - 第 241 与 252 行即使 `tool.execute.before` 未改写 `args` 也会重复执行两次 `initialized.parameters.parse(...)`；
     - 第 406 行 `respond(true, JSON.stringify({ title, output, metadata }))` 使用裸 `JSON.stringify`，遇到 `BigInt`/循环引用会崩溃且缺乏单次 IPC 载荷体积护栏；
     - 第 134 行 `timeout_ms` 仍使用严格 `z.number()` 而非 `z.coerce.number()`。
   - 治理方向：在单次 `RunScriptTool.execute` 生命周期内缓存已初始化的内置工具实例、仅在 `tool.execute.before` 确实变更参数时二次解析、使用带 `BigInt`/循环安全与体积上限的 IPC 序列化函数，并将 `timeout_ms` 改为 `z.coerce.number()`。

2. **R14-2（P0，`ListTool` Windows 路径分隔符缺陷导致嵌套目录树渲染损坏 + $O(D^2)$ 递归过滤 + 重复忽略项）**
   - 位置：[tool/ls.ts](../../../packages/opencorvus/src/tool/ls.ts) 第 19、28、48、71–111 行。
   - 现象与根因：
     - 第 48 行未在 `win32` 下经 `Filesystem.windowsPath` 转换 Git Bash/WSL 路径；
     - 第 72–73 行 `path.dirname(file)` 在 Windows 上返回反斜杠路径，但紧接的 `dir.split("/")` 仅按正斜杠拆分，导致多级子目录无法逐层建立父节点与正确树形缩进；
     - `renderDir` 在每个递归节点重复扫描全量 `Array.from(dirs).filter(...)` 造成 $O(D^2)$ 开销；第 19/28 行重复定义 `"vendor/"`。
   - 治理方向：统一在入口经 `Filesystem.windowsPath` 归一化路径、将 `Ripgrep` 输出统一规范为 POSIX `/` 分隔符、预构建 `childrenByDir: Map<string, string[]>` 实现 $O(D)$ 树渲染并去除重复 `"vendor/"`。

3. **R14-3（P1，`SessionRuntimeContext.loadSkillSurfaceBaseline` 仍全量回放历史事件而非下推至 SQL）**
   - 位置：[session/runtime-context.ts](../../../packages/opencorvus/src/session/runtime-context.ts) 第 657–670 行。
   - 现象与根因：`loadSkillSurfaceBaseline` 仍调用 `SessionEventLog.list(sessionID, { kinds: ["compaction_checkpoint", "session_control"] })` 拉取全会话历史事件再在 JavaScript 中丢弃检查点前的记录，未复用第十二轮已落地的 `SessionEventLog.listAfterLatestKind` 索引查询。
   - 治理方向：改为调用 `SessionEventLog.listAfterLatestKind(sessionID, { checkpointKind: "compaction_checkpoint", kinds: ["session_control"] })`，复用单一索引查询原语。

4. **R14-4（P1，`SystemPrompt.sessionSkills` / `activePrefix` 缺少真 LRU 刷新 + `skills()` 冗长常驻政策压缩）**
   - 位置：[session/system.ts](../../../packages/opencorvus/src/session/system.ts) 第 96–98、258–288、329–378 行。
   - 现象与根因：`sessionSkills` 与 `activePrefix` 命中缓存时未做 `delete + set` 刷新 LRU 顺序，与同文件内的 `sessionCalendar`/`sessionEnvironment` 不一致，长会话前缀易被短生命周期子代理驱逐；同时 `skills()` 每次固定向 `system[0]` 注入约 1,800 字符的 `## Skill Policy` 样板文案。
   - 治理方向：为 `sessionSkills` 与 `activePrefix` 补齐真 LRU 命中刷新；在严格保留 `<available_skills>`、相对支撑文件规则与 `@skill("<exact-name>")` / `@mission("<exact-name>")` 强制语义的前提下精简 `skills()` 冗余段落，将首轮 Token 进一步压破 `10,800`。

5. **R14-5（P1，`ApplyPatchTool` 缺少 Windows Git Bash/WSL 路径归一化）**
   - 位置：[tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts) 第 67、113 行。
   - 现象与根因：`hunk.path` 与 `hunk.move_path` 直接传给 `path.resolve(Instance.directory, ...)`，未在 `win32` 下调用 `Filesystem.windowsPath(...)`，与 `read`/`edit`/`write`/`glob`/`grep`/`bash` 不一致。
   - 治理方向：统一通过共享 `Filesystem.windowsPath` 归一化补丁源路径与移动目标路径。

6. **R14-6（P1，`SessionContextDiagnostics.analyzeMessages` 分配整串 JSON 计算工具输入长度）**
   - 位置：[session/context-diagnostics.ts](../../../packages/opencorvus/src/session/context-diagnostics.ts) 第 159–160 行。
   - 现象与根因：对每条工具调用执行 `safeStringify(part.state.input ?? {}).length`，大文件写入或补丁输入会反复分配临时大字符串。
   - 治理方向：在 `RequestBudget` 暴露零分配的 `estimateJsonValueChars(value)` 并在 `analyzeMessages` 中复用，消除大输入字符串分配。

7. **R14-7（P2，`RunScriptTool` / `ListTool` / `ApplyPatchTool` 描述精简）**
   - 位置：[tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts) 第 294–300 行、[tool/ls.ts](../../../packages/opencorvus/src/tool/ls.ts) 第 44–45 行、[tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts) 第 24 行。
   - 现象与根因：`RunScriptTool` 的 description 达 750 字符（重复罗列工具名与使用示例），与 `skills()` 精简协同治理后，可将首轮 Token 稳定压至 `10,700` 左右区间。
