# Harness 四项根因修复方案：KV Cache 前缀分叉、`process` 轮询误杀、Compaction 多摘录与能力搜索自动授权闭环

## Recall

- **用户原始要求与决策**：
  1. 追问真实长程压测（`Meridian Systematic`）中 **KV Cache（键值缓存）命中率偏低（`66%–67%`）** 的真实原因；
  2. 明确决策：**中止当前 Meridian 运行，先根治暴露出的 Harness Bug，再用修好的 Harness 重跑旗舰案例**；
  3. 针对能力发现追问：*“都自动化了，为什么不能自动授权能力？不然搜索和发现能力就白做了”*，并明确选定全套打通方案：**伴生工具自动授权 + 搜索即激活（省掉二次 `exact_refs`）+ `Full access` 下已安装本地能力与专家团自动授权（保留 OAuth 与只读审计边界）**。
- **实证基线（来自 `opencorvus.db` 19 个真实 Session、`541` 轮 Meridian 遥测）**：
  1. **KV Cache A/B 对照**：同服务（`14988`）、同模型（`openai/gpt-6.2-sol`）、同秒启动的 19 个 Session 中：
     - 3 个无尾部 `<session-state>` 的 Session 命中率 **`92.6%–97.3%`**（`cache_read` 逐轮单调推进）；
     - 16 个带尾部 `<session-state>`（`relocateVolatileSystemToTail` 将第 2 段 `developer` 移到请求尾部）的 Session 命中率跌至 **`31.5%–67.7%`**，`cache_read` 在连续 30–70 轮工具循环内锁死在上一条 `USER` 边界（如 `31,616` / `33,664` / `32,384`），Meridian 前两阶段 `71.94M` 输入中产生 `23.43M` 未命中。
  2. **`process` 轮询误杀**：`research-studio-analyst` 等待 Python 回测脚本输出时连续 7 次调用 `process({ action: "output", process_id: "bg_...", wait_ms: 1000 })`（耗时仅 7 秒），被 `SessionProcessor` 通用重复调用检测（阈值 `6`）误报 *"The result will not change"* 强杀中断。
  3. **`RetainCompactionUserText` 5/5 必错**：4 个 Session 的全部 5 次 Compaction 调用 `RetainCompactionUserText` 均报 `CompactionUserTextIntegrityError: Selection prt_... requires one excerpt from an actual original user text Part.`，全部源于模型对同一个长用户 `part_id` 选取了 2–5 条互不重叠摘录，被 `seen.has(part.id)` 拒绝。
  4. **能力搜索与自动授权断层**：
     - `tool-pool-data.ts` 中 `fact-check`、`frontend-research`、`orchestrator` 均授予了 `bash` 却漏配伴生 `process`，导致 `research-studio-fact-checker` 搜索 `capability_search(queries=["process"])` 返回 `matched_count: 0`；
     - `capability_search` 强制两步调用（先模糊搜索返元数据，再手动拷贝 `exact_refs` 二次激活），`test-engineer` 为挂载浏览器 MCP 调了 9 次、`implementation-engineer` 调了 4 次；
     - `ConversationCapability.harnessGrants()` 即使在 `permission_mode === "full_access"` 下也不自动授予已安装本地 Skill（非 `deny` 且工具面兼容）与已连接免登录 MCP Server（非 `needs_auth`/`disabled`/`failed`），仍标记为 `installed_unbound`。
- **硬约束（`AGENTS.md`）**：
  - 修复真实根因、单一事实来源，不做兼容层或假补丁；
  - 保留安全与审计红线：`requires_auth` 外部凭据能力保持受控、只读审计角色绝不自动升权写入工具、显式 `deny` 规则始终生效；
  - 聚焦正向契约测试，不写负向断言测试，不触碰工作区其他并行任务的无关改动；
  - 修改后使用聚焦 `bun test` + 类型检查 + 真实 `openai/gpt-6.2-sol` 实时 KV Cache 命中率验证，再重跑 `Meridian Systematic` 旗舰案例。

---

## 问题根因与影响面分析

### 1. KV Cache 前缀分叉根治（P0）

- **直接触发点**：
  - `packages/opencorvus/src/session/loop.ts` (`sessionStateContext`, `providerInputProjection`) 将 `Project MEMORY.MD`、`.opencorvus/MEMORY.md`、静态常量 `PROJECT_MEMORY_AUTHORITY` 与 `MEMORY_RECALL_INSTRUCTION` 全部塞入 `"session-state"`（位于 `VOLATILE_SYSTEM_LABELS`）；
  - `packages/opencorvus/src/session/llm.ts` (`composeSystem`) 将静态不变的 `sideChatSystem` 与 `"session-state"` 放入 `system[1]`；
  - `packages/opencorvus/src/provider/transform.ts` (`relocateVolatileSystemToTail`) 每轮将 `system[1]` 挪到消息末尾，使 OpenAI Responses API 每轮追加工具调用都在 `len - len(<session-state>)` 处发生前缀分叉，缓存水位锁死在上一条 `USER` 末尾。
- **实施方案**：
  1. 在 `packages/opencorvus/src/memory/injection.ts` 中为 `systemPromptSection` 增加 **Session 级冻结快照** `sessionPromptSection()`（按 `${sessionID}\0${projectID}\0${memoryToolAvailable ? "1" : "0"}` 缓存，与 `SystemPrompt.environment` 单一模式一致），暴露 `MemoryInjection.clearSession(sessionID)` 并在 `SystemPrompt.clearSession(sessionID)` 及 Compaction 成功后（`Session.publishCompactionCheckpoint`）清理，使新 Session 和 Compaction 后自动刷新最新项目记忆；
  2. 在 `packages/opencorvus/src/session/loop.ts` 拆分：
     - `projectMemoryContext()`：包装冻结的 `MemoryInjection.sessionPromptSection()`，以稳定标签 `"project-memory"` 放入 `labeledSystem` → 落入静态前缀 **`system[0]`**；
     - `sessionStateContext()`：仅包含真正易变的 `TaskPlan.toMarkdown(sessionID)`；当无任务计划时返回 `""`，此时普通 Worker/Chat Session 的 `system.length === 1`，彻底消除尾部 `developer` 漂移；
  3. 在 `packages/opencorvus/src/session/llm.ts` 将会话生命周期内完全不可变的 `sideChatSystem` 从 `dynamicRuntimeBlocks` 移入 `composedStable`（`system[0]`）；
  4. 同步更新 `test/kv-cache-prefix-architecture.test.ts`、`test/memory/project-memory-context-authority.test.ts`、`test/memory/session-memory.test.ts`。

### 2. `process` 后台进程轮询 Doom-Loop 误杀修复（P0）

- **直接触发点**：
  - `packages/opencorvus/src/session/processor.ts` (`observeRepeatedToolCallDetail`, `REPEATED_CALL_ACROSS_TURNS_THRESHOLD = 6`) 对所有工具无差别按输入字节相同计数，不区分 `BackgroundProcessRegistry` 中仍在运行（`status === "running"`）的后台进程；
  - `packages/opencorvus/src/tool/process.ts` 未引导模型在等待长耗时进程时使用大 `wait_ms`（`15000–30000`），且 `(no new output)` 未输出已运行时长与长轮询提示。
- **实施方案**：
  1. 在 `packages/opencorvus/src/session/processor.ts` 引入 `isActiveBackgroundProcessPoll(sessionID, toolName, input)`：
     - 若为 `process(action: "output", process_id)` 且 `BackgroundProcessRegistry.find(sessionID, process_id)?.status === "running"`，或 `process(action: "list")` 且当前 Session 存在 `status === "running"` 的后台进程，采用独立高上限 `REPEATED_LIVE_PROCESS_POLL_THRESHOLD = 30`（且超限时返回准确提示：引导调大 `wait_ms` 至 `30000` 或停止/排查进程，不再误报 *"The result will not change"*）；
     - 进程已退出/停止或不存在时仍保持严格阈值 `6`。
  2. 在 `packages/opencorvus/src/tool/process.ts` 完善 `wait_ms` 参数描述，并在运行中且无新输出时在输出头加入 `elapsed_ms` 与明确的长轮询提示（保持既有字段 `process_id/pid/status/exit_code/next_cursor` 兼容）。
  3. 在 `test/session-repeated-tool-call-loop.test.ts` 与 `test/background-command-receipt.test.ts` 补齐正向契约测试。

### 3. `RetainCompactionUserText` 支持同 Part 多条非重叠摘录（P1）

- **直接触发点**：
  - `packages/opencorvus/src/session/compaction-user-text.ts` 用 `seen.has(part.id)` / `selected.has(part.id)` 禁止同一用户文本 `Part` 选出多条摘录，且将重复 `part_id` 与非用户角色混用同一误导性错误提示。
- **实施方案**：
  1. 在 `compaction-user-text.ts` 的 `execute()` 和 `project()` 中将逐 Part 去重改为 **逐 Part 非重叠区间校验**（`offset < prev.end && prev.offset < end` 视为重叠/重复区间，抛出明确 `IntegrityError` 提示区间重叠并建议合并或改选非重叠摘录）；
  2. `project()` 保留同一 `Part` 的全部独立 `retainedPart` 对象（各自绑定 `WeakMap` 元数据），按原 Message 顺序 → 原 Part 顺序 → 升序 `offset` 稳定输出；
  3. 同步更新工具描述及 `packages/opencorvus/src/agent/prompt/compaction.txt`、`packages/opencorvus/src/session/compaction.ts` 说明支持同一长用户 Part 内多段非重叠摘录；
  4. 在 `test/compaction-user-text.test.ts` 新增同 Part 多段非重叠摘录保序回放与重叠区间精确错误码测试。

### 4. 能力发现与自动授权闭环（P0）

- **直接触发点**：
  - `packages/opencorvus/src/agent/tool-pool-data.ts`：`fact-check`、`frontend-research`、`orchestrator` 有 `bash` 缺 `process`；
  - `packages/opencorvus/src/capability/{descriptor,reveal-owner,reveal-receipt}.ts` 与 `tool/capability-search.ts`：`capability_search` 强制两步手动拷贝 `exact_refs`；
  - `packages/opencorvus/src/conversation/capability.ts`：`Full access` 模式下未自动授予已安装本地非拒绝 Skill（且满足角色工具前置条件）与已连接非 OAuth MCP Server；
  - `packages/opencorvus/src/prompt/core/mission-core.txt`：未明确允许 Mission 在某已持专家团明确声明不支持目标格式时自主改派其他已持胜任专家团或 `dynamic`。
- **实施方案**：
  1. **伴生工具自动授予**：在 `packages/opencorvus/src/agent/tool-pool-data.ts` 中为 `fact-check`、`frontend-research`、`orchestrator` 补齐 `"process"`，使所有拥有 `bash` 的角色直接具备后台进程管理能力；
  2. **一步搜索即激活（Auto-Reveal）**：
     - 在 `CapabilitySearchInput` 新增可选参数 `auto_reveal?: boolean`（缺省时不污染旧序列化结构，保证既有收据 100% 字节兼容）；
     - 当 `params.auto_reveal !== false`、存在非空查询词（`params.queries.some((q) => q.trim().length > 0)`）且未显式传入 `exact_refs`/`deactivate_refs` 时，`reveal-owner.ts` 自动从排序后的 `search.results` 中挑选最多 `min(5, 剩余活跃槽位)` 个 `availability === "visible"`、具备可执行行为、非 `capability_search` 自身、尚未处于永久基座或已激活集合、且在预算内的叶子直接物化激活，写入同一条可审计的 `CapabilityRevealReceipt`；
     - `reveal-receipt.ts` 严格校验：显式 `exact_refs` 必须全部激活；若为自动激活（`auto_reveal !== false` 且存在非空查询），额外激活项必须是 `result_refs` 的子集，所有预算、摘要与 `materialization_fingerprint` 校验丝毫不松；
     - 更新 `tool/capability-search.ts` 描述与 `specs/current/architecture/capability-search-runtime.md` 架构事实来源；
  3. **`Full access` 下已安装本地非特权能力自动授权**：
     - 在 `packages/opencorvus/src/conversation/capability.ts` (`harnessGrants`) 中，当 `config.permission_mode === "full_access"` 时：
       - 自动合并所有 `policy !== "deny"` 且 `required_tools` 全部落在当前角色已拥有 `toolIDs` 内的已安装 Skill（严格保护只读角色不获得写权限 Skill）；
       - 若 `includeMcpTools !== false`，自动合并配置中状态不是 `needs_auth`/`needs_client_registration`/`disabled`/`failed` 的 MCP Server（严格保留 OAuth 凭据门禁与 `CapabilityRules` 显式 `deny` 规则）；
     - `ask` 模式下保持既有显式配置绑定行为不变；
  4. **Mission 跨专家团自主格式路由**：更新 `packages/opencorvus/src/prompt/core/mission-core.txt`，明确当已持专家团的 `selection_guidance` 明确排除某交付格式（如 `office-delivery` 排除 `.xlsx`）时，Mission 应直接把该交付物分配给具备对应能力的其他已持专家团或 `dynamic`，不得为此暂停阻塞等待人工批准路由。

---

## 验证计划

1. 聚焦单测（`packages/opencorvus`）：
   - `bun test test/kv-cache-prefix-architecture.test.ts test/memory/project-memory-context-authority.test.ts test/memory/session-memory.test.ts`
   - `bun test test/session-repeated-tool-call-loop.test.ts test/background-command-receipt.test.ts`
   - `bun test test/compaction-user-text.test.ts test/compaction-integrity.test.ts`
   - `bun test test/capability/ test/orchestrator-tool-surface-contract.test.ts test/execution-authority-tool-surface.test.ts`
2. 类型检查：`bun run --cwd packages/opencorvus typecheck`（确认无新增类型错误）。
3. 真实 `openai/gpt-6.2-sol` 实时验证：重启隔离 `14988` 服务并跑一轮多步工具调用 + `Project MEMORY.MD` 注入，实测 SQLite `provider_usage_event` 中 KV Cache 命中率从 `31%–67%` 恢复到 **`90%–98%+`**；随后在修复后的 Harness 上重跑完整 `Meridian Systematic` 旗舰案例并打开实时 Web UI。
