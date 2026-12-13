# Harness 第三轮根因治理（分块压缩探活与真实单消息截断、`Retry-After` 与 408/TLS 分类、持久 Shell 有界缓冲与原子建链、首轮 Token 瘦身、声明式 Hook 停机栅栏与后置语义、子代理终态守卫与批量查询）与第四轮深度审计方案

## Recall

### 1. 用户原始要求

在第二轮 6 项根因治理交付并输出第三轮 8 项深度审计结论后，用户指令立即实施本轮改造方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R3-1（分块压缩探活/重试与单消息/多消息真实 Token 裁剪）**：
   - 在 [session/compaction.ts](../../../packages/opencorvus/src/session/compaction.ts) 中让 `streamChunkFoldSummary` 通过 `collectLLMText` 接入 `withLLMActivity`（统一首字节超时、静默探活、瞬态重试与 `retries: 0`）。
   - 修复 `clampMessagesToTokenBudget`：`messages.length === 1`（`treeMergeMessages`）直接按可用 Token 预算裁剪单条消息文本；多消息路径移除突破预算的 `256` 字符硬下限并确保最终估算值严格满足 `<= maxTokens`（必要时收紧字符配额或剔除中段最旧消息并保留首尾上下文与末尾提示）。
2. **Pillar R3-2（`LLMActivity` 尊重 HTTP `Retry-After` 头、恢复 HTTP 408 可重试并分离确定性 TLS 证书错误）**：
   - 在 [llm/activity.ts](../../../packages/opencorvus/src/llm/activity.ts) 中实现并导出 `parseRetryAfterMs(headers)`（兼容 `retry-after-ms`、秒数与 HTTP Date），在 `withLLMActivity` 调度退避时从 `APICallError.responseHeaders` 解析并传入 `policy.backoffMs(cls, attempt, remain, retryAfterMs)`，使默认退避尊重上游限流窗口且不超过 `remainingTotalMs`。
   - 将 `"request_timeout"`（HTTP 408）加入 `RETRYABLE_CLASSES`；区分确定性证书校验错误（新增非重试类 `"tls_cert"`，匹配 `certificate|self.signed|CERT_|UNABLE_TO_VERIFY|HOSTNAME_MISMATCH|unable to get local issuer`）与瞬态 TLS 握手故障（保留 `"tls"` 可重试）。
3. **Pillar R3-3（`PersistentShellRegistry` 原子建链/重置串行化 + 有界输出缓冲与线性哨兵扫描）**：
   - 在 [shell/persistent-shell.ts](../../../packages/opencorvus/src/shell/persistent-shell.ts) 中以按 `(sessionID, shellID)` 维度的 `keyQueues` 串行化全部生命周期动作（首次建链、沙箱指纹漂移重建、`reset_shell` 与命令执行），根除并发首次建链泄漏子进程与 `reset` 越队强杀在途命令的竞态。
   - 在 `runFrameOnEntry` 中引入有界输出缓冲（`MAX_RETAINED_STREAM_CHARS = 512 * 1024`，对齐 `BackgroundProcessRegistry`）与增量游标哨兵匹配（`O(N)` 线性扫描），大输出命令既不 OOM（Out Of Memory，内存溢出）也不会丢失尾部 `__OC_OUT_*` / `__OC_ERR_*` 完成哨兵。
4. **Pillar R3-4（首轮 Prompt 与工具 Schema 瘦身，零契约回归）**：
   - 精简 [tool/bash.txt](../../../packages/opencorvus/src/tool/bash.txt)（剔除与 `capability-guidance.ts` 重复的专用文件工具清单与冗余长篇叙述，保留全部运行安全与 Git 协议硬规则）；
   - 紧缩 [tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts) 各参数 `.describe(...)` 冗长说明，保持 Zod 参数结构与运行时校验契约 100% 不变；
   - 优化 [prompt/capability-guidance.ts](../../../packages/opencorvus/src/prompt/capability-guidance.ts)：压缩 `# Session-local delegation` 与工具 Schema 重复的参数复述（保留全部行为规范与 `isolation: "worktree"` / `action: "discard"` 契约），并仅在 `chat`/`work` 或 `permanent.has("publish_interactive_artifact")` 时注入 `# Interactive artifacts`（消除 `coding` 角色在延迟工具场景下无故注入的 1,027 字符交互产物指南）。
5. **Pillar R3-5（声明式 Hook 异步任务接入 `RuntimeExecutionSettlement` 停机栅栏 + 前后置拦截边界分离）**：
   - 在 [runtime/execution-settlement.ts](../../../packages/opencorvus/src/runtime/execution-settlement.ts) 与 [server/server.ts](../../../packages/opencorvus/src/server/server.ts) 中新增 `"declarative_hook_async"` 执行类型并纳入停机关门、取消与排空流程；
   - 在 [hooks/index.ts](../../../packages/opencorvus/src/hooks/index.ts) 中为 `entry.async === true` 预留 `RuntimeExecutionSettlement.reserve("declarative_hook_async", ...)` 并传递取消信号至子进程与 HTTP `fetch`，同时收口 `BLOCKABLE_HOOK_EVENTS`（`PreToolUse`、`UserPromptSubmit`、`PermissionRequest`、`Stop`、`PreCompact`），使 `PostToolUse` / `PostToolUseFailure` 等后置观察事件在 `exitCode === 2` 或 JSON `deny` 时记录告警并追加 `<hook-feedback>` 而不事后抛错抹除已完成副作用。
6. **Pillar R3-6（`SubagentRuntime` 终态单调守卫 + 消除持久化读取 `1 + 2N` 查询 + 结构化错误日志）**：
   - 在 [runtime/subagent-runtime.ts](../../../packages/opencorvus/src/runtime/subagent-runtime.ts) 的 `registerManagedRun` 完成/失败回调中增加 `if (entry.status !== "running") return` 守卫，杜绝取消超时后被迟到完成回调从 `aborted` 倒退覆写为 `completed`。
   - 将 `readPersistedManagedRuns` 从逐行查 `MessageTable`/`PartTable`（最高 65 次同步查询）收敛为最多 3 次批量 `inArray` 查询，并用 `log.warn` 记录异常而非静默 `catch { return [] }`。
7. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round3-compaction-retry-shell-hooks-subagent.test.ts`（禁止负向断言测试）。
   - 受影响既有测试套件全部通过（`llm/activity.test.ts`、`declarative-hooks.test.ts`、`prompt/capability-bound-assembly.test.ts`、`prompt/interactive-artifact-guidance.test.ts`、`prompt/system-and-routine-prompt-contract.test.ts`、`sota-harness-deep-overhaul.test.ts`、`harness-deep-hardening.test.ts`、`harness-round2-kv-cache-budget-and-lifecycle.test.ts`）。
   - 真实 HTTP 服务器端到端验证（含压缩/首轮 Token 实测下降、`Retry-After` 限流恢复、异步 Hook 经 `await httpServer.stop(true)` 干净取消排空、持久化 Shell 并发安全与大输出截断）。
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
8. **第四轮深度审计**：排查剩余尚未深查的 Harness 核心子系统（`permission/authority.ts`、`permission/invocation.ts`、`tool/surface-resolver.ts`、`tool/capability-search.ts`、`tool/bash.ts`、`tool/edit.ts`、`tool/apply_patch.ts`、`session/processor.ts`、`session/inbox-runner.ts`、`mcp/index.ts`、`skill/index.ts`、`storage/db.ts`），输出精确文件+行号证据清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、非 UI 仅写正向行为测试、不触碰工作区既有无关未提交变更、完成后独立提交并拉取合并远端自动推送。
- 排除项与契约保留：
  - `test/prompt/interactive-artifact-guidance.test.ts` 与 `test/prompt/capability-bound-assembly.test.ts` 显式要求 `chat` 与 `work` 在 `publish_interactive_artifact` 延迟时仍包含 `CHAT_INTERACTIVE_ARTIFACT_GUIDANCE`，本轮保留 `chat`/`work` 契约，仅收口 `coding` 等非对话出版角色。
  - `test/prompt/system-and-routine-prompt-contract.test.ts` 显式检查 `# Session-local delegation` 包含 `isolation: "worktree"` 与 `action: "discard"`，紧缩时完整保留。
  - `R3-5`（`Message.filterCompacted` 锚点校验）与 `R3-8`（`RunScriptTool` Worker 池与主分发器统一）涉及跨任务权威契约与大范围架构重构，留作下一轮专项评估，不在本轮无授权扩大变更面。

### 4. 已读资料与全仓搜索结果

- 全仓检索 `DefaultLLMActivityPolicy`、`backoffMs`、`withLLMActivity` 与 `test/llm/activity.test.ts`，确认将 `retryAfterMs` 作为可选第 4 参数传入 `backoffMs` 与所有既有测试 spy 100% 兼容。
- 全仓检索 `DeclarativeHooks`、`PostToolUse` 与 `test/declarative-hooks.test.ts`，确认仅有 `PreToolUse` 期望 `DeclarativeHookBlockedError`，`PostToolUse` 仅期望追加 `<hook-feedback>`。
- 查阅 `runtime/execution-settlement.ts`（纯叶子模块，零外部依赖）与 `server/server.ts:267-370`，确认新增 `"declarative_hook_async"` 零模块循环依赖风险。
- 查阅 `test/prompt/interactive-artifact-guidance.test.ts`、`test/prompt/capability-bound-assembly.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts` 与 `test/sota-harness-deep-overhaul.test.ts`，明确所有既有契约边界。

---

## 问题深度与影响面分析

### Pillar R3-1：分块压缩无探活重试 + 单消息/多消息裁剪失效
- **根因**：`streamChunkFoldSummary` 绕过 `collectLLMText` 裸调已关闭 `timeoutMs`/`maxRetries` 的 `LLM.stream()`；`clampMessagesToTokenBudget` 假定 `messages.length >= 2` 导致 1 条消息的 `treeMergeMessages` 直接短路，且 `Math.max(256, ...)` 在大消息数下突破预算。
- **影响面**：仅限 `session/compaction.ts` 内部函数及 `TestHooks` 导出；零外部 API 破坏。

### Pillar R3-2：`LLMActivity` 忽视 `Retry-After`、408 不可重试、TLS 证书错误盲重试
- **根因**：`backoffMs` 未消费 `APICallError.responseHeaders`；`request_timeout` 漏出 `RETRYABLE_CLASSES`；确定性证书错误与瞬态 TLS 握手混为一类 `"tls"`。
- **影响面**：`llm/activity.ts`（以及 `session/processor.ts` 同步更新注释）；`ErrorClass` 新增 `"tls_cert"`，所有既有分类测试全部保持通过。

### Pillar R3-3：`PersistentShellRegistry` 并发建链泄漏、越队强杀与无界输出缓冲
- **根因**：`execute()` 在 `tailQueue` 之外做检查/销毁/建链；`runFrameOnEntry` 无限拼接 `rawStdout`/`rawStderr` 且全串 `indexOf`。
- **影响面**：`shell/persistent-shell.ts` 内部调度与缓冲，所有公开签名不变，兼容所有 POSIX（Portable Operating System Interface，可移植操作系统接口）与 PowerShell 持久 Shell 测试。

### Pillar R3-4：首轮上下文与工具 Schema 膨胀
- **根因**：`bash.txt` 重复工具偏好并嵌入长篇教程，`memory.ts` 参数描述冗长，`capability-guidance.ts` 向 `coding` 泄漏延迟工具指南并重复 `delegate_agent` Schema。
- **影响面**：纯提示词与参数 `.describe()` 瘦身，工具参数名、类型与校验契约零变更。

### Pillar R3-5：声明式 Hook 异步停机失控与后置事件误抛阻塞异常
- **根因**：`entry.async === true` 未注册停机栅栏且未传取消信号；后置事件共用前置拦截的 `throw DeclarativeHookBlockedError`。
- **影响面**：`runtime/execution-settlement.ts`、`server/server.ts`、`hooks/index.ts`；停机可确定性取消并等待异步 Hook。

### Pillar R3-6：`SubagentRuntime` 终态倒退与持久化查询 N+1
- **根因**：`settledPromise` 回调无 `entry.status === "running"` 守卫；`readPersistedManagedRuns` 在 `rows.map` 循环内逐条查表并静默吞错。
- **影响面**：`runtime/subagent-runtime.ts` 内部实现，快照类型与公开方法签名不变。

---

## 实施步骤

1. 实施 Pillar R3-1：[packages/opencorvus/src/session/compaction.ts](../../../packages/opencorvus/src/session/compaction.ts)。
2. 实施 Pillar R3-2：[packages/opencorvus/src/llm/activity.ts](../../../packages/opencorvus/src/llm/activity.ts) 与 [packages/opencorvus/src/session/processor.ts](../../../packages/opencorvus/src/session/processor.ts) 注释对齐。
3. 实施 Pillar R3-3：[packages/opencorvus/src/shell/persistent-shell.ts](../../../packages/opencorvus/src/shell/persistent-shell.ts)。
4. 实施 Pillar R3-4：[packages/opencorvus/src/tool/bash.txt](../../../packages/opencorvus/src/tool/bash.txt)、[packages/opencorvus/src/tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts)、[packages/opencorvus/src/prompt/capability-guidance.ts](../../../packages/opencorvus/src/prompt/capability-guidance.ts)。
5. 实施 Pillar R3-5：[packages/opencorvus/src/runtime/execution-settlement.ts](../../../packages/opencorvus/src/runtime/execution-settlement.ts)、[packages/opencorvus/src/server/server.ts](../../../packages/opencorvus/src/server/server.ts)、[packages/opencorvus/src/hooks/index.ts](../../../packages/opencorvus/src/hooks/index.ts)。
6. 实施 Pillar R3-6：[packages/opencorvus/src/runtime/subagent-runtime.ts](../../../packages/opencorvus/src/runtime/subagent-runtime.ts)。
7. 编写聚焦正向测试、执行受影响回归套件、运行真实 HTTP 服务器端到端验证及全仓门禁检查。
8. 执行第四轮深度审计并将实测结果与审计证据写入下文。

---

## 验证结果与第四轮深度审计记录

### 一、第三轮验收结果

1. **新增聚焦正向测试**（[test/harness-round3-compaction-retry-shell-hooks-subagent.test.ts](../../../packages/opencorvus/test/harness-round3-compaction-retry-shell-hooks-subagent.test.ts)）：**`6/6` 通过（42 项断言）**，覆盖：
   - `R3-1`：单消息树形归并（`messages.length === 1`）与 200 消息超长历史均严格裁剪至 `maxTokens` 以内并保留末尾提示词；
   - `R3-2`：`parseRetryAfterMs` 解析 `retry-after-ms`、秒数与 HTTP-date；`withLLMActivity` 尊重 `429 Retry-After`、重试 HTTP `408 request_timeout`，并将确定性自签名/证书错误归为终态 `"tls_cert"`（仅 1 次尝试即收敛）；
   - `R3-3`：`PersistentShellRegistry.execute` 对同一 `(sessionID, shellID)` 并发冷启动仅拉起 1 个工作进程（`spawnCount === 1`、同 PID），且 >600 KiB stdout 稳定截断至 `<= 512 KiB + banner` 同时精准提取退出码 `0` 与尾部哨兵；
   - `R3-4`：`coding` 角色省略延迟交互产物指南（`chat`/`work` 契约保持完整），`BashTool` 描述压降至 `<3,600` 字符（实测 `2,953` 字符）、`MemoryTool` Schema 压降至 `4,380` 字符且参数校验 100% 一致；
   - `R3-5`：`DeclarativeHooks` 将 `async: true` 钩子纳入 `RuntimeExecutionSettlement`（`"declarative_hook_async"`）并在停机栅栏取消时干净排空，`PostToolUse` exit-2 保留原始工具输出并追加 `<hook-feedback>`；
   - `R3-6`：`SubagentRuntime.cancelManagedRun` 取消后即使迟到 `completion` 解析亦单调保持 `"aborted"`，销毁实例后通过批量 SQLite 查询正确恢复多子会话完成态交接。
2. **既有受影响测试套件全绿**：
   - `test/llm/activity.test.ts`：`14/14` 通过
   - `test/declarative-hooks.test.ts`：全部通过
   - `test/prompt/capability-bound-assembly.test.ts`：全部通过
   - `test/prompt/interactive-artifact-guidance.test.ts`：`4/4` 通过
   - `test/prompt/system-and-routine-prompt-contract.test.ts`：全部通过
   - `test/sota-harness-deep-overhaul.test.ts`：`5/5` 通过
   - `test/harness-deep-hardening.test.ts`：`6/6` 通过
   - `test/harness-round2-kv-cache-budget-and-lifecycle.test.ts`：`6/6` 通过
3. **真实 HTTP 服务器端到端验证（`R3_E2E_OK`，退出码 0）**：
   - 真实 `Server.listen` + 本地流式模拟大型语言模型（LLM，Large Language Model）服务端，通过真实 `POST /session`、`POST /session/:id/message` 与 `GET /session/:id/message` 完成全链路：
     - `coding` 首轮遭遇上游 `HTTP 429` + `Retry-After: 1` 后按限流窗自动重试恢复（总计 3 次编码模型请求）；
     - 空白仓库 `coding` 首轮 `context-diagnostics` 实测从第二轮的 **`18,166` Tokens**（`systemChars=23,411`, `toolSchemaChars=49,129`）降至 **`16,242` Tokens**（`systemChars=20,798`, `toolSchemaChars=44,034`），单轮净降 **`1,924` Tokens（-10.6%）**；
     - 持久 Shell（`shell_id: "e2e"`）输出 `R3_LIVE_SHELL_OK` 在 `PostToolUse` exit-2 钩子存在时完整保留并追加 `e2e-post-advisory` 反馈；
     - 15 秒后台 `async: true` 钩子进入 `RuntimeExecutionSettlement`（停机前 `activeAsyncHooksBeforeStop=1`），`await httpServer.stop(true)` 在 **95ms** 内完成取消排空（停机后 `remainingAsyncHooksAfterStop=0`，零残留错误日志）。
4. **全仓静态与结构检查**：
   - `bun run check:architecture-index`：通过（20 份当前架构文档链接有效）
   - `bun run check:package-topology`：通过（10 个工作区包无环）
   - `bun run api:routes-check`：通过（37 个文件 6 项规则干净）
   - `bun run typecheck`（含 `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` 与 `turbo run typecheck` 8/8 任务）：全部通过
   - `bun run check:module-topology -- --index`：提交前暂存复核通过。

---

### 二、第四轮深度审计发现（带代码与实测证据）

#### R4-1（高危内存泄漏与幽灵元数据刷写）：`BashTool` 与 `executeBashPty` 在后台移交后永久保留双份无界输出缓冲并持续刷新已完成工具元数据
- **位置**：[tool/bash.ts:741-775, 991-1010](../../../packages/opencorvus/src/tool/bash.ts)、[tool/bash-pty.ts:104-135, 255](../../../packages/opencorvus/src/tool/bash-pty.ts)、[shell/output.ts:5-20](../../../packages/opencorvus/src/shell/output.ts)。
- **根因**：`background: true` 或 `yield_time_ms` 移交至 `BackgroundProcessRegistry` 后工具调用已返回，但 `supervisor.stdout/stderr.on("data", append)` 与 `PtyHost.onData(appendPty)` 未解绑局部累加器；整个 1 小时租约内持续对 `ShellOutputAccumulator.streams[stream].text` 与闭包 `output`/`ptyOutput` 做双份无界字符串拼接，并每 5s/64KiB 调用 `ctx.metadata(...)` 刷写已完成工具的过时进度。同时前台大输出命令同样在双缓冲中无上限占用内存。

#### R4-2（高危多文件原子性缺失）：`apply_patch` 在 Phase 2 多文件写入中途失败时无回滚，破坏事务契约
- **位置**：[tool/apply_patch.ts:184-289](../../../packages/opencorvus/src/tool/apply_patch.ts)。
- **根因**：Phase 2 在 `FileTime.withLocks` 中顺序执行 `add`/`update`/`move`/`delete` + `Format.file`，但 `try ... finally` 缺少 `catch` 回滚逻辑；当第 `k > 1` 个文件因取消信号、Windows 锁文件 `EACCES`、格式化失败或 I/O 错误中止时，前 `k-1` 个文件已落盘修改或删除，留下撕裂的脏工作区。

#### R4-3（高误杀率正则门禁）：`BashTool` 的 `isHostKillingCommand` 使用裸正则扫整串命令而非复用 24 行后的 Shell AST
- **位置**：[tool/bash.ts:131-145, 360-395](../../../packages/opencorvus/src/tool/bash.ts)。
- **根因**：`bash.ts:360` 对整条 `params.command` 执行 `/\bpkill\b/i`、`/\bkillall\b/i` 等裸正则，直接误杀 `git commit -m "avoid pkill"`、`rg "killall" src/` 等无害命令，而仅 24 行后的第 384 行就已经通过 `shellCommandAnalysis` 解析出结构化 AST 命令节点。

#### R4-4（安全与分类边界缺口）：`isSpeculativeStreamReadOnlyBuiltin` 缺失 `realpath` 符号链接检查，且 `OBSERVATION_ONLY_BUILTINS` 混入可变工具导致三处特判
- **位置**：[permission/invocation.ts:30-169](../../../packages/opencorvus/src/permission/invocation.ts)、对照 [tool/read.ts:119-147](../../../packages/opencorvus/src/tool/read.ts) 与 [tool/run-script.ts:192-195](../../../packages/opencorvus/src/tool/run-script.ts)。
- **根因**：`isPathInsideWorkspace`（L91–97）仅用词法 `path.resolve` 判定工作区包含性，工作区内指向外部敏感文件的符号链接可穿透 Phase-1 投机读取门禁；`SPECULATIVE_MEMORY_READ_ACTIONS`（L81–89）与 `OBSERVATION_ONLY_BUILTIN_ACTIONS.get("memory")`（L57）重复；`"todo"`、`"run_script"`、`"mission_state"` 含写动作却位列 `OBSERVATION_ONLY_BUILTINS`，被迫在三处分散写特判。

#### R4-5（冷启动与权限热路径数据库瓶颈）：`Database.Client` 每次打开全表校验历史数据、`awaitExecutionSettlement` 10ms 忙轮询、`activeGrant` 无索引 `json_extract` 自连接
- **位置**：[storage/db.ts:180-260](../../../packages/opencorvus/src/storage/db.ts)、[permission/authority.ts:742-805](../../../packages/opencorvus/src/permission/authority.ts)。
- **根因**：冷启动每次均同步扫描 `engine_artifact` 全量做 Zod + SHA-256（Secure Hash Algorithm 256-bit，256 位安全哈希算法）校验及全表 `permission_ledger` 校验，单条历史异常即抛出 `DatabaseUnavailableError` 阻断全应用启动；`awaitExecutionSettlement`（L744–755）以 10ms `Bun.sleep` 轮询 SQLite 最多 1,000 次；`activeGrant`（L775）每次授权检查执行无索引 `json_extract(owner.scope, '$.grant_key')` 自连接。

#### R4-6（剩余首轮 Schema 重复税与空白项目隐藏后台 LLM 调用）：`bash.ts` / `read.ts` 参数 Schema 仍重复描述，且首条用户消息并发触发 `memory` 后台模型请求
- **位置**：[tool/bash.ts:236-320](../../../packages/opencorvus/src/tool/bash.ts)、[tool/read.ts:70-117](../../../packages/opencorvus/src/tool/read.ts)，实测日志 `task-939.log:109, 124`。
- **根因**：`bash.ts` 参数 `.describe(...)` 重复了 `bash.txt` 说明（`3,782` 字符），`read.ts` 在单文件与批量条目中重复定义 4 组字段描述（`2,376` 字符）；实测中空白项目仅发送一条 35 字符用户消息，主回复开始前后台即并发拉起 `agent: "memory"` (`project-memory.organize`) 的额外 LLM 流式请求。

#### R4-7（巨石单文件与编辑器锁/行尾/重复哈希开销）：核心模块 5 个 2.3k–5.6k 行巨石文件、`EditTool` 持锁跑外部 Formatter 与 CRLF 误判、`SessionProcessor` 双次序列化哈希
- **位置**：[mcp/index.ts](../../../packages/opencorvus/src/mcp/index.ts)（5,604 行）、[session/processor.ts:186-188, 251-254](../../../packages/opencorvus/src/session/processor.ts)（2,769 行）、[shell/process-supervisor.ts](../../../packages/opencorvus/src/shell/process-supervisor.ts)（2,600 行）、[session/loop.ts](../../../packages/opencorvus/src/session/loop.ts)（2,566 行）、[permission/authority.ts](../../../packages/opencorvus/src/permission/authority.ts)（2,369 行）、[tool/edit.ts:26-28, 172](../../../packages/opencorvus/src/tool/edit.ts)。
- **根因**：巨石单文件抬高维护与循环依赖风险；`edit.ts:26-28` 只要单行含 `\r\n` 即强转整块替换为 CRLF，且持 `FileTime.withLock` 同步执行外部 Formatter；`processor.ts` 对每条工具调用重复执行两次 `JSON.parse(JSON.stringify(...))` + SHA-256。

#### R4-8（跨步长重复解析延迟）：每步重复执行 `resolveToolSurface`（实测 103–715ms）且首轮内 `Provider.state` 初始化多次
- **位置**：[tool/surface-resolver.ts](../../../packages/opencorvus/src/tool/surface-resolver.ts)，实测日志 `task-939.log:3-11, 20-44, 80-87, 97-112, 128-129`。
- **根因**：同一次空白会话从创建到首步推理间 `Provider.state` 被完整初始化 3–4 次，且每个推理 Step 重新进入 `resolveToolSurface` 带来数百毫秒的首字节前延迟（TTFT，Time To First Token）。

