# SOTA Harness 第四阶段按优先级推进方案（P1：流式只读工具提前并发派发、跨午夜/跨重启无失真日历尾增量、声明式 AgentProfile 常驻工具集 + 按模型收敛主编辑原语 + `cli-minimal` 精简基座）

- **日期**：2026-12-13
- **状态**：已完成
- **前置关联规格与当前架构**：
  - [SOTA Harness 第三阶段按优先级推进方案（P0）](2026-12-13-sota-wave3-harness-ergonomics-p0-overhaul.md)
  - [03 — 控制面与消息路由](../../current/architecture/03-control.md)
  - [06 — LLM Provider 适配层](../../current/architecture/06-provider.md)
  - [Routine and on-demand capability runtime](../../current/architecture/capability-search-runtime.md)

---

## 0. Recall（原始要求、外部权威榜样依据、硬约束与全仓代码取证）

### 0.1 用户原始要求

1. 延续上一轮「根据优先级逐步推进，做方案要有依据和榜样」已完成 Wave 3（全部 4 项 P0）；
2. 本轮指令：**「继续根据权威修复」**，推进中优先级（P1）三大高收益支柱。

### 0.2 外部权威榜样（Role Models）与工程依据

| 优先级与支柱 | 对标权威榜样与公开机制 | 核心工程定律与可验证事实 |
|---|---|---|
| **P1-1**：流式只读工具提前并发派发（Speculative Overlap Execution） | **OpenAI Codex CLI（`codex-rs`）**（在 SSE（Server-Sent Events，服务端推送事件）流内每完成一个 `function_call` 条目即启动安全只读执行）、**Anthropic Claude Code**（`StreamingToolExecutor` 对只读并发安全工具 `Read`/`Grep`/`Glob` 随流派发，写工具等流结束再串行执行） | 1. 纯 Stream-then-Execute 在模型一次发出 4～8 个 `read`/`search_code`/`glob` 且后续仍在流式生成其余调用参数或文字时，所有文件 I/O 被无谓阻塞至流完全闭合，多工具轮次延迟线性叠加；<br>2. **零副作用与读写一致性铁律**：仅对**位于本步前导只读前缀**（尚未出现任何可写/外部调用之前）且**工作区内零副作用、零权限弹窗**的内置只读工具（`read`/`glob`/`search_code`/`code_intel`/`todo(read)`/`memory(只读)`/`skill`/`mission_skill`）在 Phase 1 随流启动内存态受控执行（`AbortController` 绑定流生命周期、不提前写 SQLite `ToolPart` 完成态）；一旦流中途断连立即中止丢弃零残留，流正常闭合进入 Phase 2 时直接复用已完成/在途 Promise 按精确顺序落库；写操作、自定义/MCP（Model Context Protocol，模型上下文协议）工具与写后读严格留在 Phase 2，100% 保持原 Stream-then-Execute 重试安全性。 |
| **P1-2**：基于持久化会话创建基线与易变 `"runtime:calendar"` 尾增量的跨午夜/跨重启日历投影 | **OpenAI Codex CLI**（静态系统前缀跨天、跨重启 100% 字节恒等，动态环境变化以尾部 `<environment_context>` 增量注入）、**Anthropic Claude Code**（静态系统提示不变，日期/状态变化走尾部 `<system-reminder>`） | 1. 当前 `SystemPrompt.sessionCalendar` 在进程内存 `Map` 中冻结 `new Date()`，存在双重缺陷：（a）跨午夜长会话或 `ContinuousGoal` 会永远停留在第一天的旧日期；（b）进程重启后内存 `Map` 清空，续聊旧会话时 `system[0]` 日期突变为当天，直接 100% 击穿整段历史 KV Cache（Key-Value Cache，键值缓存）前缀；<br>2. 正确解耦：静态 `system[0]`（`"environment:calendar"`）固定由 SQLite 不可变持久化字段 `session.time.created` 推导（跨午夜、跨重启永远 100% 字节恒等）；当当前日期/时区相对会话创建日发生变化时，自动附加一条标签为 `"runtime:calendar"` 的轻量易变尾增量（该标签早已在 `prompt-assembler.ts:17` 注册于 `VOLATILE_SYSTEM_LABELS`，自动经 `ProviderTransform.relocateVolatileSystemToTail` 折叠至全 Provider 对话尾部），同日零额外 Token，跨天日期准确且零缓存失效。 |
| **P1-3**：声明式 `AgentProfile` 常驻工具集 + 按模型家族收敛主编辑原语 + `cli-minimal` 精简工具基座 | **DeepSeek Harness（`@deepseek-ai/dsh`）**（全声明式插件/Profile 与仅保留核心文件/Shell 原语的 `Minimal Mode`）、**OpenCode**（按模型家族自动选择主编辑工具：GPT-4.1/5/6/Codex/o 系列用 `apply_patch`，Claude/DeepSeek/Gemini 等用 `edit`，避免同屏暴露两套冲突编辑 Schema）、**OpenAI Codex CLI** & **Anthropic Claude Code** | 1. 当前 `capability/routine-tools.ts:44-49` 硬编码 `if (agentID === "coding" | "chat" | "work")` 分支，与已建成的声明式 `AgentRoleContract` / `AgentProfileRegistry` 形成双源；<br>2. 当前 `coding`/`chat`/`work` 对所有模型同时在 Revision 0 暴露 `apply_patch`、`edit` 与 `write` 三套写文件工具，既浪费首轮 Schema Token，又迫使非 Codex 模型在 V4A 补丁与 `oldString`/`newString` 间反复摇摆；改为按模型家族在 Revision 0 只常驻该模型最擅长的主编辑工具（`apply_patch` 面向 GPT-4.1/5/6/Codex/o 系列，`edit` 面向 Claude/DeepSeek/Gemini/其余模型；`write` 保留用于整文件新建与二进制附件），另一编辑工具仍保留在角色 `HarnessGrantSet` 的零 Schema `deferredRoutineToolNames` 名录中，需要时可经 `capability_search` 单步激活且不削减任何权限；<br>3. 当前 `--profile cli-minimal` 虽然停掉了 Studio 守护进程，但对话首轮仍挂载 18 个 Studio 工具；改为在 `cli-minimal` 下自动收敛为 7 个核心工程原语（`read`、主编辑工具 `edit`/`apply_patch`、`write`、`bash`、`glob`、`search_code`、`process`），对齐 DeepSeek Harness `Minimal Mode`。 |

### 0.3 全仓代码与测试取证

1. **P1-1 取证**：
   - `packages/opencorvus/src/runtime/tool-pipeline.ts:135-267`：`executeCollectedToolCalls` 目前始终从头启动每个 `execute`；新增可选 `SpeculativeToolExecution` 复用表与 `startSpeculativeToolExecution` 即可无侵入衔接；
   - `packages/opencorvus/src/session/processor.ts:1636-1695,2050-2145`：Phase 1 `case "tool-call"` 已在写入 `pendingBatchToolCalls` 前完成 `ensureToolPart` 与 `persistedToolInput`；
   - `packages/opencorvus/src/permission/invocation.ts:30-92`：`isWorkspaceReadOnlyBuiltin` 是只读内置工具单源；在其旁新增纯函数 `isSpeculativeStreamReadOnlyBuiltin(toolName, args, workspaceRoot)`，严格校验工作区内路径与无附件/无弹窗前提；
   - 既有测试保护：`test/harness-p0-p1-modernization.test.ts:56-205` 使用自定义工具 `sample_read`（非内置只读白名单），仍严格在 Phase 2 执行，100% 保持既有 Stream-then-Execute 契约。
2. **P1-2 取证**：
   - `packages/opencorvus/src/session/system.ts:149-171`：`sessionCalendar` 仅存进程内存 `sessionCalendarState`；
   - `packages/opencorvus/src/session/loop.ts:929,978`：可直接使用 `input.session.time.created`（SQLite `SessionTable.time_created` 不可变持久化时间戳）驱动静态基线与 `"runtime:calendar"` 易变增量；
   - `packages/opencorvus/src/session/prompt-assembler.ts:17`：`"runtime:calendar"` 已存在于 `VOLATILE_SYSTEM_LABELS`；
   - `packages/opencorvus/test/kv-cache-prefix-architecture.test.ts`：已验证 `"runtime:calendar"` 落入 `system[1]` 并经全 Provider 尾部折叠。
3. **P1-3 取证**：
   - `packages/opencorvus/src/agent/role-contract.ts` 与 `src/agent/profile.ts`：`AgentRoleContract` 为无循环依赖的纯元数据契约，可直接声明 `routineCoreTools?: readonly string[]` 并投影至 `AgentProfile.toolSet.routineCore`；
   - `packages/opencorvus/src/capability/routine-tools.ts`：全仓 `routineToolRefs` 调用点仅 2 处生产代码（`tool/surface-resolver.ts:1229`、`session/loop.ts:959`，两处均持有 `model` 与当前运行配置）；
   - `packages/opencorvus/src/session/prompt/system.txt`：`# Tool usage policy` 同步更新为按活跃编辑工具调用，消除工具面与提示词不一致；
   - 关联测试：`test/sota-harness-context-parallel-patch.test.ts:282,354-357`（使用 `gpt-5.6-slim`）、`test/capability/task-routine-tools.test.ts`、`test/harness-p0-p1-modernization.test.ts`。

### 0.4 硬约束与边界核对

- **工作区安全**：严禁触碰或暂存并行任务未提交改动（`packages/overlay/**`、`script/video/**`、`specs/artifacts/**`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md`、`specs/current/architecture/07-panel.md`）。
- **单向拓扑红线**：`src/runtime/tool-pipeline.ts` 严禁导入 `agent/`、`orchestrator/`、`mission/` 等业务模块；`agent/role-contract.ts` 不反向导入 `capability/`。
- **零数据库迁移、零 OpenAPI 破坏、零负向测试、零 UI（User Interface，用户界面）自动化测试**。

---

## 1. 三大 P1 支柱详细实施方案

### P1-1：流式只读工具提前并发派发（`src/permission/invocation.ts`、`src/runtime/tool-pipeline.ts`、`src/session/processor.ts`）

1. **严格只读无副作用预执行判定（`src/permission/invocation.ts`）**：
   - 导出纯函数 `isSpeculativeStreamReadOnlyBuiltin(toolName, args, workspaceRoot)`：
     - 仅允许闭集内置观察工具：`read`（禁止 `asAttachment: true` 或 `attachment://` 且所有目标路径经 `Filesystem.contains(workspaceRoot, resolved)` 确认在工作区内）、`glob` / `search_code` / `code_intel`（省略路径或路径在工作区内）、`todo`（`action === "read"`）、`memory`（`action` 属于 `session_read | project_read | search | get | list`）、`skill`、`mission_skill`；
     - 任何写工具、Shell、网络工具、MCP 工具、插件工具、工作区外路径一律返回 `false`。
2. **受控可取消预执行原语（`src/runtime/tool-pipeline.ts`）**：
   - 导出 `SpeculativeToolExecution` 与 `startSpeculativeToolExecution`：在独立 `AbortController`（联动流 `abortSignal`）下立即启动 `execute` 并将结果包装为永不抛出未捕获拒绝的 `{ ok: true; value } | { ok: false; error }` Promise；
   - 在 `executeCollectedToolCalls` 增加可选 `speculativeExecutions?: Map<string, SpeculativeToolExecution>`：
     - `beforeExecute` 拦截（`soft_warn` / `hard_break`）或早退中止时立刻调用 `spec.abort()` 并丢弃；
     - 准入执行时直接复用已有 `spec.promise`（同时把 `monitor.signal` 中止桥接到 `spec.abort()`），避免二次执行，并在 `finally` 中兜底中止任何未消费的预执行句柄。
3. **前导只读前缀随流派发（`src/session/processor.ts`）**：
   - 在每步 Phase 1 流式循环维护 `speculativeStepExecutions`、`speculativeStepCounts` 与 `stepSawNonSpeculativeCall`；
   - 当 `case "tool-call"` 收到本地可执行调用时：
     - 若 `!stepSawNonSpeculativeCall` 且 `!mcpAppToolLifecycles.has(toolName)` 且 `!requiresSettledSiblings(def)` 且 `toolExecutionModeOf(def, input) === "ordinary"` 且 `isSpeculativeStreamReadOnlyBuiltin(toolName, input, Instance.directory)` 且同步重复数 `< DOOM_LOOP_THRESHOLD - 1` 且跨步连续计数未达硬熔断，则立即调用 `startSpeculativeToolExecution` 并登记至 `speculativeStepExecutions`；
     - 一旦遇到任意非只读/写/外部工具，置 `stepSawNonSpeculativeCall = true` 停止本步后续预执行（严格保护同一步内“写后再读”的先后一致性）；
   - 流重试（`cleanupAttemptBeforeRetry`）或异常退出时立即中止并清空所有 `speculativeStepExecutions`，确保零副作用与零残留。

### P1-2：持久化基线日历与易变 `"runtime:calendar"` 尾增量（`src/session/system.ts`、`src/session/loop.ts`）

1. **确定性基线 + 跨天增量（`src/session/system.ts`）**：
   - 导出 `SystemPrompt.sessionCalendarBlocks({ sessionID?, sessionCreatedAt?, now? }) -> { stable: string; volatileDelta?: string }`：
     - 当提供 `sessionCreatedAt`（不可变持久化 `session.time.created`）时，`stable = calendar(new Date(sessionCreatedAt))`（跨重启 100% 字节恒等，不依赖进程内存 `Map`）；否则回退至既有 `sessionCalendar(sessionID, now)`；
     - 计算 `current = calendar(now)`：若 `current !== stable`，输出 `volatileDelta = "Current date and timezone update (this session started on an earlier date):\n" + current`；同日/同时区则 `volatileDelta = undefined`。
2. **接入 `SessionLoop`（`src/session/loop.ts`）**：
   - 调用 `SystemPrompt.sessionCalendarBlocks({ sessionID: stepInput.sessionID, sessionCreatedAt: input.session.time.created })`；
   - 将 `stable` 继续写入 `"environment:calendar"`（静态 `system[0]`）；若存在 `volatileDelta`，追加 `{ label: "runtime:calendar", text: volatileDelta }`（由 `PromptAssembler` 自动分入 `system[1]` 并经全 Provider 尾部折叠，零 `system[0]` 漂移）。

### P1-3：声明式 `AgentProfile` 常驻工具集 + 按模型家族收敛主编辑原语 + `cli-minimal` 精简基座（`src/agent/role-contract.ts`、`src/agent/profile.ts`、`src/capability/routine-tools.ts`、`src/tool/surface-resolver.ts`、`src/session/loop.ts`、`src/session/prompt/system.txt`）

1. **单源声明式常驻工具集**：
   - 在 `src/agent/role-contract.ts` 定义 `CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS`、`CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS`、`CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS` 与 `CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS`（`apply_patch`、`bash`、`edit`、`glob`、`process`、`read`、`search_code`、`write`），并在 `AgentRoleContract`（`coding` / `chat` / `work`）中直接声明 `routineCoreTools`；
   - 在 `src/agent/profile.ts` 的 `AgentProfileSchema.toolSet` 新增 `routineCore?: readonly string[]`，自动从 `AgentRoleContract` 投影，使 `AgentProfileRegistry` 成为完整声明式单一事实来源；
   - `src/capability/routine-tools.ts` 从 `AgentRoleContract` 读取 `routineCoreTools`（并原样重导出三个常量保持导入兼容），彻底删除硬编码 `if (agentID === "coding")` 分支。
2. **按模型家族收敛主编辑原语 + `cli-minimal` 精简基座**：
   - 导出纯函数 `preferredPrimaryEditToolForModel(model) -> "apply_patch" | "edit"`：OpenAI GPT-4.1/5/6/Codex/o1/o3/o4 家族返回 `"apply_patch"`，Claude / DeepSeek / Gemini / Qwen / 其余模型返回 `"edit"`；
   - `routineToolRefs` 新增可选参数 `model?: Pick<Provider.Model, "id" | "providerID" | "api">` 与 `runtimeProfileID?: RuntimeProfileID`：
     - 当 `runtimeProfileID === "cli-minimal"`（或未显式传入且当前活跃运行档案为 `"cli-minimal"`，且为对话角色）时，将常驻集收敛至 `CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS`；
     - 当传入 `model` 且过滤后的对话常驻候选同时包含 `apply_patch` 与 `edit` 时，仅在 Revision 0 保留该模型的首选主编辑原语，另一编辑原语自然落入 `deferredRoutineToolNames`（零 Schema 税、仍完全授权、可经 `capability_search` 单步激活）；
   - 在 `src/tool/surface-resolver.ts:1229` 与 `src/session/loop.ts:959` 传入 `model` 与 `resolveRuntimeProfile().id`，并在 `src/session/prompt/system.txt` 将文件编辑说明收敛为匹配当前活跃编辑原语（`apply_patch` 或 `edit`）。

---

## 2. 验证与端到端验收计划

1. **新增聚焦正向契约测试**（`packages/opencorvus/test/sota-wave4-streaming-reads-profiles-calendar.test.ts`）并同步更新因模型编辑原语收敛的测试断言（`test/sota-harness-context-parallel-patch.test.ts`）：
   - **P1-1**：
     - 验证工作区内内置只读工具（`read`/`glob`/`search_code`）在 Phase 1 `tool-call` 到达时立即启动（早于 `stream:finish`），同时同一步内的写工具与写后读严格留在 Phase 2 执行；
     - 验证流中途失败/取消时预执行 `AbortSignal` 立即触发、零持久化副作用；
     - 验证工作区外路径、自定义非内置工具与同一步第 3 次重复不触发 Phase 1 预执行。
   - **P1-2**：
     - 验证 `SystemPrompt.sessionCalendarBlocks` 在跨重启后基于 `session.time.created` 产出 100% 字节一致的 `stable` 基线；
     - 验证跨午夜后 `system[0]` 保持 100% 字节恒等，且真实日期更新自动进入 `"runtime:calendar"` 易变段并被 `ProviderTransform.relocateVolatileSystemToTail` 折叠至对话尾部。
   - **P1-3**：
     - 验证 `AgentProfileRegistry.get("coding" | "chat" | "work").toolSet.routineCore` 完整暴露声明式常驻工具集；
     - 验证 GPT-5/Codex 模型在 Revision 0 激活 `apply_patch` 并将 `edit` 置入 `deferredRoutineToolNames`，Claude/DeepSeek/Gemini 模型在 Revision 0 激活 `edit` 并将 `apply_patch` 置入 `deferredRoutineToolNames`，且当首选工具被规则禁用时自动保留另一可用工具；
     - 验证 `cli-minimal` 档案将常驻工具面收敛至 7 个核心工程原语（`read`、主编辑工具、`write`、`bash`、`glob`、`search_code`、`process`）。
2. **更新当前架构文档**：
   - `specs/current/architecture/03-control.md`（P1-1 前导只读随流派发与 `AgentProfile.toolSet.routineCore`）
   - `specs/current/architecture/06-provider.md`（P1-2 持久化基线日历与 `"runtime:calendar"` 尾增量）
   - `specs/current/architecture/capability-search-runtime.md`（P1-3 按模型收敛主编辑原语与 `cli-minimal` 精简基座）
3. **全套回归测试与静态架构门禁**：
   - 运行 Wave 4 新测试 + 既有全部 SOTA Harness 回归套件 + 全仓 `typecheck`、`check:module-topology`、`check:architecture-index`、`check:dead-code`、`api:routes-check`、`docs:check` 与隔离真实流式运行验收。

---

## 3. 交付清单与验收回执

### 3.1 变更文件清单

- **P1-1（流式只读工具提前并发派发）**：
  - `packages/opencorvus/src/permission/invocation.ts`（新增 `isSpeculativeStreamReadOnlyBuiltin` 工作区内零副作用内置只读闭集白名单）
  - `packages/opencorvus/src/runtime/tool-pipeline.ts`（新增 `SpeculativeToolExecution`、`startSpeculativeToolExecution` 及 `executeCollectedToolCalls` 预执行复用、预检拒绝中止与 `finally` 清理）
  - `packages/opencorvus/src/session/processor.ts`（在 Phase 1 流式前导只读前缀内随流启动可取消只读预执行，遇写/外部/非白名单工具立即停止本步预执行以守住写后读一致性，重试/断流/中止零残留）
- **P1-2（持久化基线日历 + `"runtime:calendar"` 易变尾增量）**：
  - `packages/opencorvus/src/session/system.ts`（新增 `SystemPrompt.sessionCalendarBlocks`）
  - `packages/opencorvus/src/session/loop.ts`（接入 `input.session.time.created` 驱动 `environment:calendar` 静态基线与跨天 `"runtime:calendar"` 易变尾增量）
- **P1-3（声明式 `AgentProfile` 常驻工具集 + 按模型收敛主编辑原语 + `cli-minimal` 精简基座）**：
  - `packages/opencorvus/src/agent/role-contract.ts`（声明式定义 `CONVERSATION_*_CORE_ROUTINE_TOOL_IDS`、`CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS`、`routineCoreTools` 与 `AgentRoleContract.tryGet`）
  - `packages/opencorvus/src/agent/profile.ts`（将 `routineCore` 投影至 `AgentProfileSchema.toolSet.routineCore`）
  - `packages/opencorvus/src/capability/routine-tools.ts`（改为单源读取 `AgentRoleContract.routineCoreTools`，新增 `preferredPrimaryEditToolForModel` 与 `runtimeProfileID` 精简收敛）
  - `packages/opencorvus/src/tool/surface-resolver.ts` 与 `packages/opencorvus/src/session/loop.ts`（透传 `model` 与 `resolveRuntimeProfile().id`，并在 `finalizeSkillSurface` 同步对齐未绑定 `skill` 时的 `tool_available` 提示一致性）
  - `packages/opencorvus/src/session/prompt/system.txt`（收敛 `# Tool usage policy` 编辑原语说明）
- **契约测试与架构文档**：
  - `packages/opencorvus/test/sota-wave4-streaming-reads-profiles-calendar.test.ts`（新增 6 项聚焦正向契约测试）
  - `packages/opencorvus/test/sota-harness-context-parallel-patch.test.ts`（同步 GPT-5 Revision-0 主编辑原语断言）
  - `specs/current/architecture/03-control.md`、`specs/current/architecture/06-provider.md`、`specs/current/architecture/capability-search-runtime.md`、`specs/README.md`、`specs/records/2026-12/README.md`

### 3.2 实测验收证据

- **新增 Wave 4 正向契约测试**：`bun test --cwd packages/opencorvus --timeout 60000 test/sota-wave4-streaming-reads-profiles-calendar.test.ts` — **6 pass, 0 fail (87 assertions)**
- **P1-3 关联与提示词/档案测试**：`test/sota-harness-context-parallel-patch.test.ts`、`test/agent/agent-profile.test.ts`、`test/capability/task-routine-tools.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts` — **32 pass, 0 fail (222 assertions)**
- **P1-1/P1-2 关联测试**：`test/harness-p0-p1-modernization.test.ts`（6 pass）、`test/session-repeated-tool-call-loop.test.ts`（25 pass, 185 assertions）、`test/kv-cache-prefix-architecture.test.ts`（7 pass, 68 assertions）
- **全套 SOTA Harness 回归套件（8 文件）**：`test/sota-wave3-harness-ergonomics-p0.test.ts`、`test/sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`、`test/sota-harness-unified-shell-ptc-escalation.test.ts`、`test/sota-harness-deep-overhaul.test.ts`、`test/sota-harness-batch-sandbox-profile.test.ts`、`test/sota-harness-alignment.test.ts`、`test/capability/registry-file-authority.test.ts`、`test/runtime/extension-host.test.ts` — **41 pass, 0 fail (630 assertions)**
- **13 项全仓静态门禁全部通过**：`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:package-topology`、`check:module-topology`（1213 modules / 6434 edges / 9 clean imports）、`check:architecture-index`（20 current docs）、`check:control-state-redundancy`、`check:control-lease-owners`、`check:expert-squad-topology`（122 manifests / 135 workflows）、`check:expert-squad-capabilities`（122/122 validated）、`api:routes-check`、`docs:check`（362 ops / 26 groups）、`check:dead-code`（knip）
- **TypeScript 静态检查**：`bun run --cwd packages/opencorvus typecheck` — **exit 0（全仓零类型错误）**。
