# Harness 深度缺陷收敛与对标修复方案（KV Cache 前缀守卫、PreToolUse 权限排序、读写并发锁、Linux 沙箱代理桥接与编辑/待机加固）

## Recall

- **用户原始要求**：
  1. 对比流行的 DeepSeek Harness（DSH）、OpenAI Codex CLI（Command Line Interface，命令行界面）与 Claude Code 等主流 Agent Harness，系统审计 OpenCorvus 当前 Harness 中奇怪、不符合直觉且需要改进的逻辑；
  2. 明确下达指令：**“做方案修复”**——针对当前 HEAD（已包含 `405f20a16` Step 10 权限快慢双轨与恢复抽离、`6ea9e2953` Step 09 实时能力面与单调追加 Reveal、`3f77d9c03` Step 08 单步流式 Compaction、`70ca88883` Step 06b 两级 Doom-Loop 等收敛提交）上仍真实存在的根因缺陷落盘方案并完成修复与验证。
- **验收指标**：
  1. **KV（Key-Value，键值）Cache 工具定义前缀保序**：消除 [session/llm.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/llm.ts) 中 `resolveTools()` 的二次按字母重排，使 [tool/surface-resolver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/surface-resolver.ts) 构造的 `[...permanentBaseTools, ...revealedExtensionsInActivationOrder]` 原样抵达 Model Provider（模型提供方）与 `activeTools`。
  2. **`InstructionPrompt` 会话级冻结**：在 [session/instruction.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/instruction.ts) 新增 `sessionSystem(sessionID)` 与 `clearSession(sessionID)`，与 `SystemPrompt.environment` 和 `MemoryInjection.sessionPromptSection` 保持一致的单一会话冻结模式；接入 `SystemPrompt.clearSession(sessionID)`（会话删除/释放）与 `Session.publishCompactionCheckpoint`（压缩检查点刷新）；[session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 改为读取冻结快照，消除每步重扫磁盘及重复发起 HTTP（Hypertext Transfer Protocol，超文本传输协议）`fetch()` 导致的前缀分叉与中途抖动。
  3. **`PreToolUse` Hook（生命周期钩子）与 `PermissionAuthority` 排序收敛**：在 [tool/surface-resolver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/surface-resolver.ts) 的 `bindRegistryTool` 与 `bindMcpTool` 中，将 `Plugin.trigger("tool.execute.before", ...)` 前移至 `withTaskToolInvocation` / `PermissionAuthority.authorizeAndExecute` 之前，确保 `updatedInput` 改写后的参数被 `ensureToolPart`、`PermissionAuthority` 策略评估与指纹计算及实际工具执行一致采用，且被 Hook 拦截的调用不再提前触发权限审批或写入权限账本。
  4. **工具执行读写并发分层（读并行、写串行）**：升级 [tool/execution-mode.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/execution-mode.ts) 的 `ToolExecutionMode` 增加 `"serialized"`（FIFO 公平读写锁：`"ordinary"` 并发共享、`"serialized"` 互斥排队、`"turn_control_exclusive"` 沿用既有排他与封口语义）；在 [permission/invocation.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/invocation.ts) 基于既有 `isWorkspaceReadOnlyBuiltin` 与 `BUILTIN_EFFECTS` 导出单一事实来源 `isWorkspaceSerializedBuiltin(toolName, args)` 并接入 `bindRegistryTool`，使 `read`/`glob`/`search_code`/`process(list|output)`/`memory(read)`/`delegate_agent`/`dispatch_agent`/`run_script` 保持并发，而 `edit`/`write`/`apply_patch`/`bash`/`process(stop)`/`memory(write)` 等工作区写入与宿主进程工具自动顺序串行，杜绝同轮并发写入竞态。
  5. **Linux Bubblewrap（`bwrap`）`--unshare-net` 域名白名单代理桥接与 macOS Seatbelt 回环收紧**：新增 [sandbox/bwrap-proxy-bridge.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/sandbox/bwrap-proxy-bridge.ts) 提供宿主机 Unix Domain Socket（UDS，Unix 域套接字）到 `127.0.0.1:<proxyPort>` 的转发桥及沙箱内无字符串插值的 `127.0.0.1:0 -> UDS` 轻量桥接脚本；更新 [sandbox/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/sandbox/index.ts) 与 [tool/bash.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/bash.ts) 在保留 `--unshare-net` 核级断网的前提下将 `allowedDomains` 代理桥接入 `bwrap`，同时收紧 macOS Seatbelt 仅在存在 `proxyPort` 或 `allowedDomains` 时放行对应 `localhost` 代理端口。
  6. **`EditTool` 安全匹配与待机轮询减负**：
     - [tool/edit.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/edit.ts) 移除可静默错改 50% 中间行的有损 `ContextAwareReplacer`，修复 L73 泄漏的 `apply_patch verification failed` 文案并对齐未匹配报错提示；
     - [session/message-store.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/message-store.ts) 新增轻量索引查询 `hasUserMessageAfter(sessionID, afterOrderKey)`（零 `PartTable`/`ToolPartRequestTable` 读取与 Zod 反序列化）；[session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 的 `waitForUserMessage` 切换至该查询并引入有界退避（`100ms -> 200ms -> 400ms -> 500ms`），保留本进程事件 0ms 实时唤醒与跨进程 <=500ms 兜底唤醒。
  7. **正向契约测试与全仓门禁通过**：新增聚焦正向契约测试覆盖上述全部 6 项修复，并通过触及测试集、`typecheck`、`check:module-topology`、`check:architecture-index`、`check:database-migrations`、`check:control-lease-owners`、`api:routes-check`、`check:dead-code`。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源，零兼容层、零 fallback（后备路径）、零伪消息；
  - 仅编写正向契约测试，不写负向断言测试，不触碰任何 UI（User Interface，用户界面）自动化测试；
  - 不委托子 Agent；保留工作区并行任务的全部无关修改（如 `sandbox/network-proxy.ts`、`tool/bash.ts` L52-788、`session/loop.ts` L145、`specs/records/2026-12/README.md` 其他行），提交前精确暂存仅本任务改动并自动推送至上游分支。
- **已读资料与全仓搜索结论**：
  - 已读架构与近期决策：`specs/current/architecture/{README,02-data,03-control,06-provider,security-permission,capability-search-runtime}.md`、`specs/records/2026-12/2026-12-11-harness-{step02,step08,step09,step10,kv-cache-polling-compaction-capability-fixes}*.md`、`2026-12-10-harness-phase5-os-sandbox.md`；
  - 已读源码：`session/{llm,instruction,system,index,loop,processor,message-store,permission-continuation}.ts`、`timeline/order.ts`、`tool/{execution-mode,surface-resolver,task-tool-invocation,edit,bash,delegate-agent}.ts`、`permission/invocation.ts`、`capability/routine-tools.ts`、`sandbox/{index,network-proxy}.ts`、`hooks/index.ts`、`plugin/index.ts`；
  - 已读测试：`test/kv-cache-prefix-architecture.test.ts`、`test/capability/live-surface-and-monotonic-reveal.test.ts`、`test/tool-decision-coordination.test.ts`、`test/declarative-hooks.test.ts`、`test/harness-round4-parity.test.ts`、`test/os-sandbox.test.ts`、`test/session/{compaction-standby-wake,session-loop-execution-occurrence}.test.ts`、`test/memory/session-memory.test.ts`；
  - 全仓搜索核验：
    - `LLM.stream` 仅 4 处生产调用点（`session/processor.ts`、`session/compaction.ts`、`session/prompt/title.ts`、`memory/project-memory-organizer.ts`），后三者均传 `tools: {}`，主路径由 `resolveToolSurface` 提供确定性有序常驻基座（`routineToolRefs` 已按 `local_ref.localeCompare` 排序）+ 按激活顺序单调追加的扩展工具；
    - `InstructionPrompt.system()` 唯一生产调用点为 `session/loop.ts:1677`；
    - `ContextAwareReplacer` 仅存在于 `tool/edit.ts`，全仓测试无对 `apply_patch verification failed: Add File target already exists` 在 `EditTool` 中的依赖；
    - `permission/invocation.ts` 的 `GLOBAL_TOOL_IDS` 在模块加载期即做全量穷举校验，将其与 `isWorkspaceReadOnlyBuiltin` 组合导出 `isWorkspaceSerializedBuiltin` 零漂移且零模块环依赖。

---

## 问题深度、根因与横向并发/调度审计

### 1. KV Cache 工具前缀二次重排（P0）
- **可观察现象**：Step 09（`6ea9e2953`）已在 `tool/surface-resolver.ts:1494-1531` 实现扩展工具单调追加保前缀，但真实调用 `capability_search` 激活任意字典序靠前的工具（如 `browser_*`、`mono_alpha`）时，发送给 Model Provider 的 `tools` 与 `activeTools` 仍发生整体重排。
- **直接触发点与根因**：`session/llm.ts:480-486` 的 `resolveTools()` 执行 `.sort(([left], [right]) => left.localeCompare(right))`；而 `test/capability/live-surface-and-monotonic-reveal.test.ts:153` 通过 `spyOn(LLM, "stream")` 拦截检查的是进入 `LLM.stream` 之前的 `input.tools`，掩盖了 `LLM.stream` 内部的二次重排。
- **影响面**：仅 `packages/opencorvus/src/session/llm.ts` 及新增端到端保序测试；不改变禁用工具过滤语义（`user.tools[tool] === false` 与 `CapabilityRules.disabled` 照常过滤且不打乱其余工具相对顺序）。

### 2. `InstructionPrompt.system()` 每步重读磁盘与重复发起 HTTP 请求（P0）
- **可观察现象**：多步工具循环中每调用一次模型均重扫工作目录及上级目录的 `AGENTS.md`/`CLAUDE.md`、递归解析 `@` include，并对 `config.instructions` 中的远程 URL（Uniform Resource Locator，统一资源定位符）每步发起带 5 秒超时的网络 `fetch()`。
- **直接触发点与根因**：`session/loop.ts:1677` 直接调用无缓存的 `InstructionPrompt.system()`，未采用与 `SystemPrompt.environment`、`MemoryInjection.sessionPromptSection` 一致的会话级冻结机制。
- **影响面**：`session/instruction.ts`、`session/system.ts`（`clearSession` 联动）、`session/index.ts`（`publishCompactionCheckpoint` 联动刷新）、`session/loop.ts`。无 Schema（结构）变更，对不传 `sessionID` 的直接调用保持 `InstructionPrompt.system()` 实时语义不变。

### 3. `PreToolUse` Hook 后置执行导致 `updatedInput` 绕过权限审计（P0）
- **可观察现象**：`tool.execute.before`（`PreToolUse`）可修改工具参数（`updatedInput`）或拦截执行（exit code 2 / `decision: "block"`），但在 `bindRegistryTool`（`surface-resolver.ts:963-974`）和 `bindMcpTool`（`surface-resolver.ts:1213-1228`）中它位于 `withTaskToolInvocation` 内部，即在 `PermissionAuthority.authorizeAndExecute` 与 `ensureToolPart` 之后才执行，且未承接 `hookOutput.args` 重赋值。
- **直接触发点与根因**：旧接线先做 `ensureToolPart` + `invocationIdentity` + `withTaskToolInvocation`，再把原始 `args` 交给 `Plugin.trigger("tool.execute.before", ...)`。结果：(a) Hook 通过 `updatedInput` 改写出的危险命令/路径完全绕过 `PermissionPolicyRules` 与用户审批指纹；(b) `ToolPart.state.input` 持久化的是改写前的假输入；(c) 被 Hook 明确阻断的调用仍会先在 `ask` 模式下弹窗询问用户并写入权限账本。
- **影响面与边界**：修改 `tool/surface-resolver.ts` 的 `bindRegistryTool` 与 `bindMcpTool`。`capability_search`（`integrityOwnedReveal`）继续豁免 Hook；`wrapExtraTool` 承载编排器/任务生命周期内部工具不额外挂载外部用户 Hook；`permission-continuation.ts` 恢复执行时输入已是持久化后的 `toolPart.state.input`，幂等 Hook 产生一致指纹，拦截型 Hook 仍在执行前生效。

### 4. 工具并发执行与待机轮询的横向审计（P1）
按 `AGENTS.md` 对共享调度、并发与唤醒机制执行横向审计：
- **生产入口与执行轮次覆盖**：
  - `coordinateResolvedToolExecutionSurface` 覆盖全部会话（Standalone Chat/Coding/Work、Task Worker、Task Scheduler/Orchestrator、Mission、Compaction/Maintenance）；
  - 编排决策工具（`dispatch_agent` / `dispatch_agents` 需支持并发 fan-out，保持 `"ordinary"`；`wait` / `no_action` / `complete_task` / `fail_task` / `request_orchestrator_decision` / `manage_task` 终态动作显式声明 `"turn_control_exclusive"`）；
  - `delegate_agent` 支持同轮多子代理并行研究，显式保留 `"ordinary"`；
  - `run_script` 已在 Step 03 收敛至 QuickJS WASM（WebAssembly）内存沙箱且归类为 `WORKSPACE_READ_ONLY_EXTRA_BUILTINS`，保持 `"ordinary"`；
  - 全部 `write_local` 与 `process` 效应且非只读动作的内置工具（`edit`、`write`、`apply_patch`、`bash`、`process(stop)`、`memory(write)`、`artifact_snapshot`、`work_artifact_author`、`work_artifact_validate`、`browser_preview`、`expert_squad_author`、`evolve_expert_squad_from_feedback`）通过单一事实来源 `isWorkspaceSerializedBuiltin` 自动归入 `"serialized"`。
- **并发与终态路径核验**：
  - 公平 FIFO 读写队列保证：`[read1, read2, read3]` 完全并行；`[edit1, edit2, bash1]` 严格按提交顺序串行且无重叠；`[read1, edit1, read2, read3]` 先完成 `read1`，独占执行 `edit1`，随后并行执行 `read2`+`read3`（写者不饥饿，后续读者总能看见前序写结果）；
  - 任意 `"serialized"` 工具抛普通异常时在 `finally` 释放锁并推进队列，绝不死锁；若工具违规返回 `toolResultControl` 或抛出 `committedControl: true` 的 `InvalidToolResultControlError`，`#sealed = true` 且唤醒的排队任务立即以 `ToolTurnExecutionConflictError` 拒绝并释放槽位，保证 `turn_control_exclusive` 与单决策不变式不被破坏；
  - `waitForUserMessage` 待机轮询在全仓多会话/多项目并发待机场景下，旧实现每 100ms 调 `MessageStore.stream(sessionID)` 批量加载 50 条消息及其全部 `PartTable`/`ToolPartRequestTable` 行并逐条 Zod 校验后立即丢弃。改为单行索引查询 `MessageStore.hasUserMessageAfter(sessionID, afterOrderKey)`（利用既有 `message_session_time_idx` 且零 Part 读取）配合有界退避（`100ms -> 200ms -> 400ms -> 500ms`），本进程仍由 Bus/Wake 订阅 0ms 即时唤醒，跨进程及租约到期（`wakeAt` 精确定时器）均保持确定性收敛。

### 5. Linux `bwrap --unshare-net` 域名白名单代理不可达与 Seatbelt 回环放宽（P1）
- **可观察现象**：Linux 启用 `sandbox.mode != "full-access"`、`allow_network: false` 且配置 `allowed_domains` 时，`bash.ts` 在宿主机启动 `127.0.0.1:<port>` HTTP 代理，但 `bwrap --unshare-net` 隔离了网络命名空间，沙箱内访问宿主机 `127.0.0.1:<port>` 必然 `Connection refused`；macOS Seatbelt 在未配置代理时仍无条件放行 `localhost:*`。
- **直接触发点与根因**：`buildBubblewrapArgs` 未提供跨网络命名空间的 Unix 域套接字桥接；`buildSeatbeltProfile` 未区分“完全禁网”与“仅放行宿主机白名单代理端口”。
- **影响面**：新增 `packages/opencorvus/src/sandbox/bwrap-proxy-bridge.ts`，更新 `sandbox/index.ts` 与 `tool/bash.ts`；完全不触碰工作区中并行任务正在修改的 `sandbox/network-proxy.ts`，通过宿主机 UDS 转发到既有 `SandboxNetworkProxy`（复用其域名白名单与 DNS 固定防 SSRF 能力）。

### 6. `EditTool` 有损模糊替换与泄漏文案（P1）
- **可观察现象**：`EditTool` 的 `ContextAwareReplacer` 仅要求首尾行相同且中间非空行 50% 相同即可静默覆盖整个代码块；且 `oldString === ""` 命中已存在文件时抛出 `apply_patch verification failed: Add File target already exists`。
- **直接触发点与根因**：`tool/edit.ts:73` 复制粘贴残留及 L383–439/L491 过于激进的启发式替换器。
- **影响面**：仅 `packages/opencorvus/src/tool/edit.ts`；保留所有无损/格式归一化匹配器（`SimpleReplacer`、`LineTrimmedReplacer`、`WhitespaceNormalizedReplacer`、`IndentationFlexibleReplacer`、`EscapeNormalizedReplacer`、`TrimmedBoundaryReplacer`、`MultiOccurrenceReplacer`）。

### 明确排除项
- **权限快慢双轨与 `session/loop.ts` 恢复分支抽离**：已由提交 `405f20a16`（Step 10）落地，本方案不重复修改。
- **多 Provider 尾部系统消息重排（DeepSeek / Bedrock / Google / 自定义代理）**：实证与 `test/kv-cache-prefix-architecture.test.ts` 已证实这些端点的协议限制，且配合本方案冻结 `InstructionPrompt` 与保序 `resolveTools` 后，常规会话已具备全 Provider 通用的 `system[0]` 稳定前缀，不破坏协议兼容保护。
- **`delegate_agent` 增加 Task worktree 所有权**：架构明确规定 Managed Worktree 归 Task Orchestrator 所有（`system.txt`、`coding.txt`），本轮不越界扩展。

---

## 实施方案

1. **`packages/opencorvus/src/session/llm.ts`**：
   - `resolveTools()` 保持 `input.tools` 既有键顺序，仅做 `input.user?.tools?.[tool] !== false && !disabled.has(tool)` 过滤，不再按字母 `.sort()`；导出 `resolveTools` 供测试直接与经由 `LLM.stream` 双向核验。
2. **`packages/opencorvus/src/session/instruction.ts`、`session/system.ts`、`session/index.ts`、`session/loop.ts`**：
   - `InstructionPrompt` 新增 `sessionSystem(sessionID)`（基于 `createInstanceState` 维护上限 256 条会话快照）与 `clearSession(sessionID)`；
   - `SystemPrompt.clearSession(sessionID)` 与 `Session.publishCompactionCheckpoint` 联动调用 `InstructionPrompt.clearSession(sessionID)`；
   - `session/loop.ts` 改为调用 `InstructionPrompt.sessionSystem(input.sessionID)`。
3. **`packages/opencorvus/src/tool/surface-resolver.ts`**：
   - `bindRegistryTool`（非 `capability_search`）与 `bindMcpTool` 在 `ensureToolPart` 和 `withTaskToolInvocation` 之前触发 `Plugin.trigger("tool.execute.before", ...)`，承接返回的 `effectiveArgs`，基于 `effectiveArgs` 归一化持久化输入、构建 `invocationIdentity` 进行 `PermissionAuthority.authorizeAndExecute` 校验，并将 `effectiveArgs` 透传给工具执行、生命周期与 `tool.execute.after` / `tool.execute.failure`。
4. **`packages/opencorvus/src/permission/invocation.ts`、`tool/execution-mode.ts`、`tool/surface-resolver.ts`**：
   - `permission/invocation.ts` 导出 `isWorkspaceSerializedBuiltin(toolName, args)`；
   - `tool/execution-mode.ts` 扩展 `ToolExecutionMode = "ordinary" | "serialized" | "turn_control_exclusive"`，在 `ToolTurnExecutionCoordinator` 实现公平 FIFO 读写锁（读者并行、写者互斥串行、`turn_control_exclusive` 等待全部在途与排队工作排空并保持单决策与封口语义）；
   - `surface-resolver.ts` 的 `bindRegistryTool` 默认绑定 `item.executionMode ?? ((args) => (isWorkspaceSerializedBuiltin(item.id, args) ? "serialized" : "ordinary"))`。
5. **`packages/opencorvus/src/sandbox/bwrap-proxy-bridge.ts`、`sandbox/index.ts`、`tool/bash.ts`**：
   - 新增 `bwrap-proxy-bridge.ts`，实现宿主机 UDS 到 `127.0.0.1:<proxyPort>` 的转发桥 `startBwrapProxyBridge` 及通过 `process.argv` 传参（零命令插值）的沙箱内 `127.0.0.1:0 -> UDS` 代理脚本 `BWRAP_IN_SANDBOX_PROXY_BRIDGE_SCRIPT`；
   - `sandbox/index.ts` 更新 `buildSeatbeltProfile`（无代理/白名单时彻底阻断网络，有 `proxyPort` 时精确放行 `(allow network-outbound (remote ip "localhost:<port>"))`）、`buildBubblewrapArgs` 与 `wrapShellCommand`（支持 `proxyBridge` 挂卷与桥接包装，保持 `--unshare-net`）；
   - `tool/bash.ts` 统一清理 `sandboxProxy` 与 `bwrapProxyBridge`，并在检测到 `bubblewrap` 且启用 `sandboxProxy` 时自动启停桥接。
6. **`packages/opencorvus/src/tool/edit.ts`、`session/message-store.ts`、`session/loop.ts`**：
   - `tool/edit.ts` 删除 `ContextAwareReplacer`、修复 L73 报错文案并修正未找到报错提示；
   - `session/message-store.ts` 新增 `hasUserMessageAfter(sessionID, afterOrderKey)`；
   - `session/loop.ts` 的 `waitForUserMessage` 使用 `MessageStore.hasUserMessageAfter` 与有界退避（`100ms -> 200ms -> 400ms -> 500ms`）。

---

## 验证计划

1. 新增聚焦正向契约测试 `packages/opencorvus/test/harness-parity-defects-remediation.test.ts`，覆盖全部 6 项修复的正向契约；
2. 聚焦测试回归：
   - `bun test --cwd packages/opencorvus --timeout 60000 test/harness-parity-defects-remediation.test.ts test/kv-cache-prefix-architecture.test.ts test/capability/live-surface-and-monotonic-reveal.test.ts test/tool-decision-coordination.test.ts test/tool-result-control-protocol.test.ts test/declarative-hooks.test.ts test/os-sandbox.test.ts test/session/compaction-standby-wake.test.ts test/session/session-loop-execution-occurrence.test.ts test/memory/session-memory.test.ts test/apply-patch-source-revision.test.ts test/tool/observed-file-revision.test.ts test/session/on-demand-snapshot.test.ts test/orchestrator-tool-surface-contract.test.ts`
3. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology`
   - `bun run check:architecture-index`
   - `bun run check:database-migrations`
   - `bun run check:control-lease-owners`
   - `bun run api:routes-check`
   - `bun run check:dead-code`

---

## Wave 2 增补方案（首轮审计剩余高价值项收口）

在 Wave 1（`7ba0c1413`）与 Step 11（`80feaaf3e` 抽离 `AgentLoop` 微内核）基础上，继续收敛首轮审计中剩余的 3 项低风险、高收益架构债：

1. **移除模型历史中的合成 `<patch>...</patch>` 伪文本注入（`session/message.ts`、`session/prompt/system.txt`）**：
   - **根因**：`Message.toModelMessages`（`session/message.ts:1437-1452`）把结构化 `PatchPart` 改写为 `<patch>...</patch>` 合成文本塞入助手消息，构成模型/界面双路消息，并迫使 `system.txt:72` 附带禁止模型复述该伪标签的规避条款；模型在同一轮工具结果中已直接观察到真实编辑 diff，Overlay 界面直接渲染结构化 `PatchPart`，`SessionCompaction` 亦直接读取持久化 `PatchPart`。
   - **方案**：删除 `session/message.ts` 中的 `<patch>` 合成文本注入分支与冗余 `formatPatchEvidence` 导入，并删除 `session/prompt/system.txt:72` 的规避条款。
2. **升级 `delegate_agent` 支持只读探索模式（`read_only`）与可选模型覆盖（`model`）（`tool/delegate-agent.ts`、`agent/prompt/coding.txt`）**：
   - **根因**：`delegate_agent` 仅接收 `{ instruction }`，强绑昂贵父模型且无法从权限层硬隔离并行探索/评审子代理的写入能力。
   - **方案**：向 `DelegateAgentParameters` 新增两个向后兼容的可选字段：`read_only?: boolean`（基于单一事实来源 `GLOBAL_TOOL_IDS` 与 `isWorkspaceReadOnlyBuiltin` 自动推导全部非只读内置工具并在权限规则与工具开关双层拒绝，写入只读提示约束）与 `model?: string`（`"providerID/modelID"`，经 `Provider.parseModel` 与 `Provider.getModel` 对当前有效配置严格校验，不合法或未配置直接显式报错，零静默回退；缺省仍精确沿用父模型）；同步更新 `agent/prompt/coding.txt`。
3. **将 `process` 后台轮询阈值策略从 `SessionProcessor` 解耦至工具声明式元数据（`tool/execution-mode.ts`、`tool/tool.ts`、`tool/process.ts`、`tool/surface-resolver.ts`、`session/processor.ts`）**：
   - **根因**：`session/processor.ts` 直接导入 `BackgroundProcessRegistry` 并硬编码 `toolName !== "process"` 与 `action === "output" | "list"`，破坏流式执行内核与具体工具的解耦。
   - **方案**：在 `tool/execution-mode.ts` 增加 `ToolRepeatCallPolicy` / `bindToolRepeatCallPolicy` / `toolRepeatCallPolicyOf` 并纳入 `copyToolCoordinationBindings`；`Tool.Info` 支持可选 `repeatCallPolicy`；`ProcessTool` 自声明其运行中后台进程轮询阈值（`25 / 30`）与 `wait_ms` 提示文案；`bindRegistryTool` 自动绑定；`SessionProcessor` 移除 `BackgroundProcessRegistry` 依赖与 `"process"` 硬编码，统一通过 `toolRepeatCallPolicyOf` 解析策略，并同步更新 `test/session-repeated-tool-call-loop.test.ts` 与 `test/harness-parity-defects-remediation.test.ts`。

