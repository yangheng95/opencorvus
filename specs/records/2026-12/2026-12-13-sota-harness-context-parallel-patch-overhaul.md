# SOTA Harness 底层契约解绑与深度瘦身重构方案（砍除 `chat`/`work`/`coding` 首轮 3.7万～5.3万 Token 上下文税、Byte-0 `tools` 全步长 KV Cache 恒等、解锁 OpenAI/Azure 原生并行工具调用、跨多文件事务级 `apply_patch` 原语）

## Recall

- **用户原始要求**：
  1. 对比 DeepSeek Harness（`dsh`）、OpenAI Codex CLI（Command Line Interface，命令行界面，`codex-rs`）、Claude Code、Manus 与 Pi Coding Agent 等 SOTA（State of the Art，当前最优技术水平）Harness，识别当前 OpenCorvus Harness 中奇怪、反直觉、需要改进的深层逻辑；
  2. 在首轮外围特性补齐后指出 **“万万没有这么简单”**，并在架构授权确认中明确选择：**“全面解除历史枷锁：砍掉首轮上下文税（瘦身 chat/work/coding 提示词与巨型工具 Schema 至 SOTA 量级）、修复 Byte-0 tools 缓存击穿（toolChoice:none + 稳定工具面）、放开 OpenAI/Azure 原生并行工具调用、引入跨文件 apply_patch”**。
- **实测线协议基线（Wire Payload Baseline）**：
  在空白项目（尚未计入项目 `AGENTS.md`）中直接拦截 AI SDK（Artificial Intelligence Software Development Kit，人工智能软件开发工具包）`doStream` 测得首轮不可压缩基座：
  - **`coding`**：系统提示 `33,182 chars`（~8,296 tokens）+ 14 工具 `54,182 chars`（~13,546 tokens）= **`87,364 chars`（~21,841 tokens）**；
  - **`chat`（侧边栏默认对话入口）**：系统提示 `51,638 chars`（~12,910 tokens）+ **38 常驻工具 `155,051 chars`（~38,763 tokens）** = **`206,689 chars`（~51,673 tokens）**；
  - **`work`**：系统提示 `54,467 chars`（~13,617 tokens）+ **42 常驻工具 `218,009 chars`（~54,503 tokens）** = **`272,476 chars`（~68,119 tokens）**。
- **验收指标**：
  1. **Wave 1 — 解锁 OpenAI / Azure 全系原生并行工具调用（废除 `requiresSerializedOpenAIToolCalls` 历史枷锁）**：
     - 删除单步串行门禁模块 `packages/opencorvus/src/provider/tool-call-policy.ts`，移除 [provider/transform.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/provider/transform.ts) `optionsForToolRequest` 中对 `@ai-sdk/openai` 与 `@ai-sdk/azure` 强制覆写 `parallelToolCalls: false` 的逻辑，并移除 [session/prompt-assembler.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/prompt-assembler.ts)、[session/llm.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/llm.ts)、[session/loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts) 的 `applyToolCallInstructions` / `declaredToolCount`（*"This request allows at most one direct tool call per response"*）。
     - 统一由既有两阶段流式管道（Phase 1 `projectWireToolsForStream` 剥离 `.execute` 保证流内零副作用 + Phase 2 `ToolTurnExecutionCoordinator` 只读工具并发执行、写工具 FIFO（First-In, First-Out，先进先出）串行执行）承接全 Provider 原生并行工具调用；同步更新 [06-provider.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/06-provider.md)。
  2. **Wave 2 — 修复 Byte-0 `tools` 前缀缓存自毁（`isLastStep` 改用 `toolChoice: "none"` 保持 `tools` 100% 字节恒等）**：
     - 修复 [runtime/agent-loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/agent-loop.ts) 在 `isLastStep === true`（`step >= maxSteps`）且无 `responseEncoder` 时将 `tools` 置空为 `{}` 导致请求 Byte 0 处 KV Cache（Key-Value Cache，键值缓存）100% 击穿的根因缺陷：当 `Object.keys(prepared.tools).length > 0` 时，**原样保留 `prepared.tools` 并向 `executeProviderStep` → `processor.process` → `LLM.prepare` 传递 `toolChoice: "none"`**（已在 `@ai-sdk/openai` Responses/Chat、`@ai-sdk/anthropic`、`@ai-sdk/google`、`@ai-sdk/openai-compatible` 线协议实测确认均完整保留 `tools` 数组并下发 `tool_choice: "none"` / `{"type":"none"}` / `mode:"NONE"`）。
  3. **Wave 3 — 大幅削减 `chat` / `work` / `coding` 首轮静态上下文税（目标：`chat` 降幅 > 65%、`work` 降幅 > 70%）**：
     - **全对话角色常驻工具面瘦身**：在 [capability/routine-tools.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/capability/routine-tools.ts) 将常驻基座裁剪从仅限 `coding` 扩展至全部交互主会话（`coding`、`chat`、`work`），在 `AgentToolPool` 完整授权不变的前提下：
       - `coding` 常驻核心工程原语（含 `apply_patch`、`code_intel`、`memory`、`run_script` 等高频工具）；
       - `chat` 常驻核心工程原语 + 仅保留其路由契约直接依赖的 `panel_wake_mission`（将 `publish_interactive_artifact` [32.9 KB]、`panel_create_task` 与其余 11 个低频 `panel_*` 查询/管理工具 [~45 KB]、`schedule` [7.5 KB]、`skill_market`、`continuous_goal`、`mission_state` 全部收归 `capability_search` 按需单调激活）；
       - `work` 常驻核心工程原语 + `panel_wake_mission`（将 `work_artifact_author` [57.0 KB]、`work_artifact_inspect/validate/deliver`、`publish_interactive_artifact` [32.9 KB] 及低频 `panel_*` / `schedule` 收归 `capability_search` 按需激活），并同步对齐 [primary-assistant-registry.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/agent/primary-assistant-registry.ts) 与 [work/harness.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/work/harness.ts) 的工具可见性表述。
     - **消除系统提示与工具描述双源膨胀**：
       - 精炼 [verification-discipline.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/prompt/fragments/verification-discipline.ts)（从 ~7.5 KB 14 段冗余说教压缩至 ~1.6 KB 高密度工程验证契约，完整保留真实交付面验证、独立期望推导、边界输入角色校验、压缩检查点归因、禁止可变源码哈希门槛及重复故障因果诊断六大核心条款）；
       - 消除 [interactive-artifact-guidance.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/prompt/fragments/interactive-artifact-guidance.ts) 在系统提示词（`CHAT_INTERACTIVE_ARTIFACT_GUIDANCE`）与工具描述（`PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION`）之间 ~13.7 KB 的双份粘贴：`CHAT_INTERACTIVE_ARTIFACT_GUIDANCE` 收敛为精简的角色级使用与呈现边界契约（~1.1 KB），细粒度渲染器作者规范单源归属 `PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION`（仅在工具激活时进入上下文）；
       - 精简 [read.txt](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/read.txt)（从 5.7 KB 压缩至 ~1.9 KB，100% 保留批量 `files[]`、分页游标、严格 UTF-8/BOM/NUL 错误契约、`asAttachment` 与 Office 快照规则），并更新 [system.txt](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/prompt/system.txt) 鼓励独立只读工具单步并行调用与跨文件 `apply_patch`。
  4. **Wave 4 — 引入 Codex 原生跨多文件事务级 `apply_patch` V4A 补丁原语**：
     - 新增 [patch/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/patch/index.ts)、[tool/apply_patch.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/apply_patch.ts) 与精简 [tool/apply_patch.txt](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/apply_patch.txt)（~1.2 KB，无 JSON 双重转义负担）：
       - 支持单次调用跨多文件执行 `*** Add File:`、`*** Delete File:`、`*** Update File:`（含多 `@@` 上下文块与可选 `*** Move to:` 重命名/移动）；
       - **全文件预校验事务原子性**：在写入或删除磁盘任何字节前，先完成全部文件的路径权限校验（`assertBuildWriteDirectory` + `assertExternalDirectory`）、UTF-8 解码校验（`decodeUtf8Text`）、`FileTime.assert` 已读版本并发校验、目标不存在校验及全部 Hunk 上下文匹配推导；任一文件失配则整批零落盘失败；
       - 按确定性排序文件锁落盘，集成 `Format.file`、LSP（Language Server Protocol，语言服务器协议）诊断、`FileCheckpoints` 回滚快照及 UI（User Interface，用户界面）/ ACP（Agent Client Protocol，智能体客户端协议）`metadata.files` diff 投影；
       - 接入 [permission/invocation.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/invocation.ts)（`["apply_patch", "write_local"]` + 提取全部源路径与 `Move to` 目标路径），确保在并行工具调用下由 `ToolTurnExecutionCoordinator` 自动 FIFO 串行化且在 `read_only: true` 子代理中自动禁用；同步更新内置 `base` 专家团清单与 `generated/expert-squad-revisions.ts` 及 [04-extensions.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/04-extensions.md)。
  5. **正向契约验证与全仓门禁**：更新触及的存量架构测试并新增 `packages/opencorvus/test/sota-harness-context-parallel-patch.test.ts` 实测线协议 Token 降幅、Byte-0 `tools` 全步长恒等、OpenAI 单步多工具并发执行与 `apply_patch` 跨文件事务原子性，通过全部全仓检查器后提交推送。
- **硬约束与工作区并行协调（`AGENTS.md`）**：
  - `git status --short` 检测到并行任务 [2026-12-13-sota-harness-deep-architecture-overhaul.md](file:///d:/myhexin-local/opencorvus/specs/records/2026-12/2026-12-13-sota-harness-deep-architecture-overhaul.md) 正在编辑 `pty/host.ts`、`session/index.ts`、`shell/{background-registry,persistent-shell}.ts`、`tool/{bash,bash.txt,external-directory,process}.ts` 等文件；本方案严格与之保持物理文件正交（不触碰并行任务已修改的工作树文件，且在 `capability/routine-tools.ts` 中兼容纳入 `code_intel`/`memory`/`run_script` 以消除后续合并分歧）；
  - 零破坏性 SQLite Schema 变更，单一事实来源（删除废弃的 `provider/tool-call-policy.ts`，不留开关或兼容分支），零负向测试，零 UI 自动化测试。

---

## 问题深度、根因与横向并发/缓存审计

### 1. OpenAI / Azure 并行工具调用解锁的并发安全性横向审计（Wave 1）
- **历史成因与旧路径未根治原因**：早期流式消费在收到 `tool-call` 块时若边流式边执行本地工具，多工具并发会产生交错副作用与重试重放污染，因此引入了 `requiresSerializedOpenAIToolCalls` 在 OpenAI/Azure 上硬锁 `parallelToolCalls: false`。但当前 `SessionProcessor` 已全面切换为两阶段架构（Phase 1 `projectWireToolsForStream` 纯收集无副作用，流正常结束后进入 Phase 2 `executeCollectedToolCalls` + `ToolTurnExecutionCoordinator`），Anthropic、DeepSeek、Gemini 早已稳定运行单步并行工具调用，唯独 OpenAI/Azure 仍背负旧串行策略。
- **横向并发审计**：
  - **只读与写互斥**：`surface-resolver.ts:1067` 对所有 `!isWorkspaceReadOnlyBuiltin(toolName, args)` 工具绑定 `"serialized"` 执行模式。当 GPT-5 单步同时发出 `[read("a.ts"), read("b.ts"), apply_patch(...), bash(...)]` 时，`ToolTurnExecutionCoordinator` 先并发排空 `read("a.ts")` 与 `read("b.ts")`，待全部只读调用结算后再按精确声明顺序逐个独占执行 `apply_patch` 与 `bash`。
  - **权限、快照与中断**：`executeCollectedToolCalls` 的 `beforeExecute` 按声明顺序在启动并发批次前完成重复调用检测与惰性快照采集；`PermissionAuthority` 账本在 SQLite `immediateTransaction` 下串行提交；任一致命超时或 `abort` 通过共享 `ToolExecutionBatchMonitor` 信号收敛全部在途调用。

### 2. Byte-0 `tools` 前缀恒等与 `isLastStep` `toolChoice: "none"` 横向协议审计（Wave 2）
- **根因**：LLM 服务端前缀缓存键以 `tools` 序列化字节为起点（Byte 0）。`AgentLoop` 在 `isLastStep` 将 `tools` 改写为 `{}` 会使第 `maxSteps` 步与前 `maxSteps - 1` 步在 Byte 0 即分叉，100% 丢失整段会话历史 KV Cache。
- **跨 Provider 线协议实证**：实测 AI SDK v7 下传入非空 `tools` + `toolChoice: "none"`：
  - `@ai-sdk/openai`（Responses & Chat）与 `@ai-sdk/azure`：请求体保留完整 `tools` 数组并设置 `tool_choice: "none"`；
  - `@ai-sdk/anthropic`：请求体保留完整 `tools` 数组并设置 `tool_choice: { "type": "none" }`；
  - `@ai-sdk/google`：请求体保留完整 `tools` 声明并设置 `toolConfig: { "functionCallingConfig": { "mode": "NONE" } }`；
  - `@ai-sdk/openai-compatible`（DeepSeek / vLLM 等）：请求体保留完整 `tools` 数组并设置 `tool_choice: "none"`；
  - 当 `Object.keys(prepared.tools).length === 0`（无工具辅助调用）或 `responseEncoder` 存在（结构化输出终态步）时，保持原有行为不发送多余 `toolChoice: "none"`。

### 3. 首轮上下文税削减与提示词/工具声明一致性审计（Wave 3）
- **根因**：`routine-tools.ts` 仅对 `agent_id === "coding"` 启用常驻集过滤，导致 `chat`（38 工具 / 155 KB）与 `work`（42 工具 / 218 KB）每次对话首轮全量携带巨型联合 Schema（`work_artifact_author` 57 KB、`publish_interactive_artifact` 32.9 KB、13 个 `panel_*` 工具 ~45 KB）；同时 `VERIFICATION_DISCIPLINE`（7.5 KB）与双份重复的 `CHAT_INTERACTIVE_ARTIFACT_GUIDANCE`（7.8 KB + 工具描述 5.9 KB）进一步放大静态基座。
- **一致性保证**：裁剪常驻基座不改变 `AgentToolPool.assignment(role)` 的角色授权全集，被折叠的低频专家工具 100% 保留于 `harnessGrants` 并可由 `capability_search` 单步揭示；同时在 `capability/reveal-receipt.ts` 与 `capability/reveal-owner.ts` 中解耦单外部扩展叶子预算（`CAPABILITY_REVEAL_MAX_LEAF_CHARS = 32_000` / `8_000 tokens`）与会话级 64 槽位累计激活预算（`CAPABILITY_REVEAL_MAX_ACTIVE_CHARS = 160_000` / `40_000 tokens`），确保延迟加载的内置大型联合工具（`work_artifact_author` 57 KB + `publish_interactive_artifact` 29.6 KB + `work_artifact_*` + MCP 扩展）可在同一轮按需无损激活；`CHAT_RUNTIME_PROMPT` 与 `WORK_RUNTIME_PROMPT` 中涉及延迟加载工具的指引同步更新为“若当前工具定义尚未激活则先经 `capability_search` 揭示后调用”，严格遵守工具声明与提示词一致契约。

### 4. 跨多文件事务级 `apply_patch` 安全与原子性审计（Wave 4）
- **安全与并发不变量**：
  - 权限面：`permission/invocation.ts` 将 `apply_patch` 标记为 `"write_local"` 并通过 `patchPaths` 解析所有 `*** Add/Update/Delete File:` 与 `*** Move to:` 路径纳入 `filesystemScope`（与 `permission/policy-rules.ts` 既有 `ApplyPatch(...)` 路径提取规则 100% 同构）；
  - 原子性：所有文件在落盘前统一完成存在性、UTF-8 编码、`FileTime.assert`（若会话已读过该文件则校验无外部并发篡改）及 Hunk 上下文匹配计算；全部通过后按规范化路径排序依次加 `FileTime.withLock` 写入并记录单条多文件 `FileCheckpoints` 快照。

---

## 分波次文件改动清单

1. **Wave 1（解锁 OpenAI / Azure 并行工具调用）**：
   - 删除 `packages/opencorvus/src/provider/tool-call-policy.ts`；
   - 修改 `packages/opencorvus/src/provider/transform.ts`、`packages/opencorvus/src/session/prompt-assembler.ts`、`packages/opencorvus/src/session/llm.ts`、`packages/opencorvus/src/session/loop.ts`；
   - 更新 `specs/current/architecture/06-provider.md`、`packages/opencorvus/test/provider-tool-call-policy.test.ts`、`packages/opencorvus/test/session-loop-provider-tool-input.test.ts`。
2. **Wave 2（Byte-0 `tools` 全步长 KV Cache 恒等）**：
   - 修改 `packages/opencorvus/src/runtime/agent-loop.ts`、`packages/opencorvus/src/session/loop.ts`。
3. **Wave 3（砍除 `chat`/`work`/`coding` 首轮上下文税与双源提示词）**：
   - 修改 `packages/opencorvus/src/capability/routine-tools.ts`、`packages/opencorvus/src/agent/primary-assistant-registry.ts`、`packages/opencorvus/src/work/harness.ts`；
   - 修改 `packages/opencorvus/src/prompt/fragments/verification-discipline.ts`、`packages/opencorvus/src/prompt/fragments/interactive-artifact-guidance.ts`、`packages/opencorvus/src/tool/read.txt`、`packages/opencorvus/src/tool/memory.ts`、`packages/opencorvus/src/session/prompt/system.txt`；
   - 更新 `specs/current/architecture/capability-search-runtime.md` 及关联契约测试（`test/verification-discipline.test.ts`、`test/prompt/interactive-artifact-guidance.test.ts`、`test/capability/task-routine-tools.test.ts`、`test/capability/native-mcp-search-execution.test.ts`、`test/harness-p0-p1-modernization.test.ts`）。
4. **Wave 4（跨多文件事务级 `apply_patch` 原语）**：
   - 新增 `packages/opencorvus/src/patch/index.ts`、`packages/opencorvus/src/tool/apply_patch.ts`、`packages/opencorvus/src/tool/apply_patch.txt`；
   - 修改 `packages/opencorvus/src/tool/tool-id-catalog.ts`、`packages/opencorvus/src/tool/global-tools.ts`、`packages/opencorvus/src/permission/invocation.ts`、`packages/opencorvus/src/agent/tool-pool-data.ts`、`packages/opencorvus/src/frontend-design/static-tools.ts`、`packages/opencorvus/src/chat/session.ts`、`packages/opencorvus/src/prompt/core/orchestrator-core.txt`、`packages/opencorvus/src/expert-squad/builtin/base/expert-squad.jsonc`、`packages/opencorvus/generated/expert-squad-revisions.ts`；
   - 更新 `specs/current/architecture/04-extensions.md`、触及的工具池契约测试及新增综合正向契约测试 `packages/opencorvus/test/sota-harness-context-parallel-patch.test.ts`。

---

## 验证计划

1. 运行综合正向契约与全套受影响回归测试：
   - `bun test --cwd packages/opencorvus --timeout 90000 test/sota-harness-context-parallel-patch.test.ts test/sota-harness-alignment.test.ts test/provider-tool-call-policy.test.ts test/session-loop-provider-tool-input.test.ts test/verification-discipline.test.ts test/prompt/interactive-artifact-guidance.test.ts test/prompt/system-and-routine-prompt-contract.test.ts test/capability/task-routine-tools.test.ts test/capability/native-mcp-search-execution.test.ts test/capability/registry-file-authority.test.ts test/execution-authority-tool-surface.test.ts test/harness-p0-p1-modernization.test.ts test/kv-cache-prefix-architecture.test.ts`
2. 运行全仓门禁检查器：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology -- --index`
   - `bun run check:package-topology`
   - `bun run check:database-migrations`
   - `bun run check:control-state-redundancy`
   - `bun run check:control-lease-owners`
   - `bun run check:architecture-index`
   - `bun run check:expert-squad-topology`
   - `bun run check:expert-squad-capabilities`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:dead-code`
