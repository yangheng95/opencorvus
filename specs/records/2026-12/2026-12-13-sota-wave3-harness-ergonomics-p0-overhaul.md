# SOTA Harness 第三阶段按优先级推进方案（P0：防误拦进展感知重复调用保护、解锁真实模型上下文窗口与 Provider 权威溢出、Windows 沙箱诚实执法披露与统一安全预设、通用系统提示词去矛盾与工具层运行时目录过滤）

- **日期**：2026-12-13
- **状态**：已完成
- **前置关联规格与当前架构**：
  - [SOTA Harness 第二阶段按优先级递进重构方案](2026-12-13-sota-wave2-thinking-sandbox-microcompaction-ast-worktree-lsp-eval.md)
  - [03 — 控制面与消息路由](../../current/architecture/03-control.md)
  - [05 — 统一配置](../../current/architecture/05-config.md)
  - [06 — LLM Provider 适配层](../../current/architecture/06-provider.md)
  - [安全与权限边界](../../current/architecture/security-permission.md)

---

## 0. Recall（原始要求、外部权威榜样依据、硬约束与全仓代码取证）

### 0.1 用户原始要求

1. 上一轮追问：「相比于流行的 deepseek harness，codex 等等，当前 harness 的那些逻辑是奇怪的，不符合直觉的，需要改进的？」
2. 本轮指令：**「根据优先级逐步推进，做方案要有依据和榜样」**。

### 0.2 外部权威榜样（Role Models）与工程依据

| 优先级与支柱 | 对标权威榜样与公开规范 | 核心工程定律与可验证事实 |
|---|---|---|
| **P0-1**：进展感知重复工具调用保护（消除跨步误拦 Workflow Gate） | **OpenAI Codex CLI（`codex-rs`）**、**Anthropic Claude Code**、**DeepSeek Harness（`@deepseek-ai/dsh`）**、OpenCorvus 自身 `AGENTS.md` §二及 `2026-08-17` 失控循环事故记录 | 1. Codex CLI、Claude Code 与 DeepSeek Harness 均不在宿主机层用“3 次相同调用即跳过执行”的启发式门禁拦截正常工具调用；<br>2. 仅靠硬编码白名单 4 个工具的 `comparisonOutput` 且排除 `exit !== 0` / 截断输出，会导致重试不稳定测试、轮询健康检查（`curl /health`）、MCP（Model Context Protocol，模型上下文协议）或 `webfetch` 动态轮询在第 4 次被宿主静默跳过而永远无法成功；<br>3. 正确设计是**全工具默认进展指纹**（含非零退出码、错误摘要与截断预览）+ **跨步 Tier-1 非阻塞执行与无进展附加提醒**（先真实执行，仅在结果仍与前周期字节一致时向模型附加温和提示，有进展则立即清零）+ 保留同一步并行重复去重与真实无进展死循环的硬熔断兜底（防止 `maxSteps = Infinity` 时的 40+ 次失控计费）。 |
| **P0-2**：解锁真实模型上下文窗口、合理输出预留与 Provider 权威溢出判定 | **OpenAI Codex CLI**（`effective_context_window_percent` + 可选 `model_auto_compact_token_limit`）、**Anthropic Claude Code**（基于模型真实窗口减去有界输出缓冲，估算仅触发主动压缩）、**DeepSeek Harness（`@deepseek-ai/dsh-compaction`）**（`compactIfNeeded(agent, trigger)` 响应压力与真实 `context-overflow`） | 1. 三大主流 Harness 均直接使用模型真实 `context_window` / `input` 上限，绝不默认用 256k 硬上限把 400k～1M 长上下文模型拦腰截断；<br>2. 推理模型常声明 64k～128k `max_output_tokens`，直接用 `context - maxOutput` 会把 128k 模型可用窗口砍半至 64k，甚至令 64k 上下文 + 64k 输出模型算出 `usableBudget = 0` 直接不可用；默认输出预留应有上限（`min(output, 32_000, floor(context * 0.25))`）；<br>3. 字符启发式估算（`latin / 4 + CJK / 1.5`）在中文与代码场景常高估 25%～40%，只能驱动主动压缩与诊断，不能在未显式配置硬上限时于调用 Provider（大语言模型服务提供方）前本地直接判失败；真实是否超限应以 Provider 返回为准。 |
| **P0-3**：Windows 沙箱诚实执法披露、提权审批补漏与统一安全预设（`security_preset`） | **OpenAI Codex CLI**（三档统一预设 `read-only` / `auto` / `full-access`，消除双轴拼写割裂）、**DeepSeek Harness（`@deepseek-ai/dsh-sandbox`）**（显式区分策略请求与宿主实际内核隔离能力，不把未隔离 Shell 伪装为内核沙箱） | 1. 当前配置存在 `permission_mode: full_access`（下划线）与 `sandbox.mode: full-access`（连字符）双轴命名冲突，且默认 `full_access` 仅绕过审批却不解除 `workspace-write` 文件写限制；引入单一 `security_preset: "read-only" \| "auto" \| "full-access"` 预设可一次对齐双轴；<br>2. Windows 原生 `windows-process-tree-only` 后端仅在进程内限制文件工具写入，对 `bash` Shell 文件系统完全无内核隔离，却在 `resolvePolicy` 与 `sandbox check` 中笼统汇报 `workspace-write`，易给用户虚假安全感；必须提供确定性的 `Sandbox.describeEnforcement` 如实披露文件工具、Shell 文件系统与网络三项实际执法状态；<br>3. `PermissionAuthority.requiresExplicitSandboxEscalationApproval` 仅检查 `currentConfig?.sandbox?.mode` 而忽略默认生效的 `workspace-write` 沙箱，导致 `full_access` 下传入 `sandbox_permissions: "require_escalated"` 可跳过审批绕过默认沙箱。 |
| **P0-4**：通用系统提示词去矛盾、去内部术语泄露与工具层 `.opencorvus/.r` 自动过滤 | **OpenAI Codex CLI**、**Anthropic Claude Code**、**DeepSeek Harness**（通用系统提示词聚焦普适行为与清晰边界；运行时目录过滤落在工具数据层而非 930 字符提示词警告） | 1. `session/prompt/system.txt` 开头 1,300 字符偏向金融行情/延迟报价口径；第 15 行用 930 字符警告模型不要 `glob`/`search_code` `.opencorvus/.r/`，根因是 `Ripgrep.filesForHost` 与 `GrepTool` 默认仅排除了 `.git`；<br>2. `# Autonomy`（"Act without asking"）与 `# Proactiveness`（"Not surprising the user... answer their question first"）分节表述自相矛盾；<br>3. `# Task management` 既向纯 `coding`/`cli-minimal` 对话泄露 `Task Orchestrator` / `Delivery Slice` / `expert-squad` 内部术语，又保留已过时的错误断言（声称 `delegate_agent` 无 worktree 权限，但第二阶段已正式支持 `isolation: "worktree"`）；<br>4. **显式保留项**：`prompt/fragments/verification-discipline.ts` 属于 `specs/current/architecture/04-extensions.md:487` 与 `AGENTS.md` 明确规定的当前架构契约，本轮不做未经授权的删除或削弱。 |

### 0.3 全仓代码与测试取证

1. **P0-1 取证**：
   - `packages/opencorvus/src/session/processor.ts:75-345,2054-2128`：`evaluateRepeatedToolCall` 仅在 `policy?.comparisonOutput` 存在时写入 `record.resultKey`，且默认对跨步 `count > 3` 返回 `soft_warn` 直接跳过执行；
   - `packages/opencorvus/src/tool/bash.ts:244-258`：`comparisonOutput` 仅在 `metadata.exit === 0 && metadata.truncated !== true && output_bytes > 0` 时返回文本，所有失败退出（测试修复、服务就绪轮询）和截断输出均被判为无进展；
   - `packages/opencorvus/src/tool/process.ts:135-161`：实时后台轮询用 `progressKey` 追踪 `status/outputBytes/exitCode`，原始输出含易变 `elapsed_ms`，需显式 `comparisonOutput: null` 防止计时字段干扰死轮询检测；
   - `packages/opencorvus/src/tool/work-artifact.ts:95-105`：重复创建同计划工作簿适合显式声明 `skipOnSoftWarn: true` 避免重复写文件；
   - 关联测试：`test/session-repeated-tool-call-loop.test.ts`、`test/sota-harness-unified-shell-ptc-escalation.test.ts:439-460`。
2. **P0-2 取证**：
   - `packages/opencorvus/src/session/context-budget.ts:7-24`：硬编码 `MAX_CONTEXT_TOKENS_DEFAULT = 256_000` 并无条件与模型 `context - reserved` 取最小值，且 `reserved = Math.max(output, compaction.reserved ?? 0)`（当 `output = 64_000` 时在 64k 模型上算出 `usable = 0`、在 128k 模型上仅剩 `64_000`）；
   - `packages/opencorvus/src/runtime/agent-loop.ts:565-709` 与 `src/session/llm.ts:313-329`：在未显式配置 `compaction.max_context_tokens` 时仍凭本地字符估算直接抛出 `ToolSchemaBudgetError`、`PromptBudgetOverflowError` 或 `ContextOverflowError` 阻断发送；
   - 关联测试与文档：`test/compaction-window.test.ts`、`test/context-budget-decision.test.ts`、`test/prepared-request-budget.test.ts`、`test/runtime/agent-loop.test.ts`、`specs/current/architecture/06-provider.md`。
3. **P0-3 取证**：
   - `packages/opencorvus/src/sandbox/index.ts:466-621`：无 `describeEnforcement` 投影，Windows 默认返回 `mode: "workspace-write"` 且 `wrapShellCommand` 降级 `sandboxed: false`；
   - `packages/opencorvus/src/cli/cmd/sandbox.ts:31-77`：输出笼统 `Policy Mode: workspace-write` 而未披露 Shell 文件系统实际未隔离；
   - `packages/opencorvus/src/permission/authority.ts:919-930`：`requiresExplicitSandboxEscalationApproval` 仅检查 `currentConfig?.sandbox?.mode`，遗漏默认 `workspace-write`；
   - `packages/opencorvus/src/config/config.ts:1628-1670,1958-1979`：尚无统一 `security_preset` 字段；
   - `packages/opencorvus/src/tool/bash.ts:481`、`src/tool/external-directory.ts:90`：全仓仅这三处（含 `cli/cmd/sandbox.ts`）调用 `Sandbox.resolvePolicy`；
   - 关联测试与文档：`test/os-sandbox.test.ts`、`test/harness-p0-p1-modernization.test.ts:470-527`、`specs/current/architecture/security-permission.md`、`specs/current/architecture/05-config.md`。
4. **P0-4 取证**：
   - `packages/opencorvus/src/file/ignore.ts`、`src/file/ripgrep.ts:184`、`src/tool/grep.ts:194,239`：默认仅过滤 `.git`，未排除 `.opencorvus/.r/**`、`.opencorvus-worktrees/**` 与 `.opencorvus-meta.json`；
   - `packages/opencorvus/src/session/prompt/system.txt`：116 行 / 13,517 字符，含上述 4 处结构性噪音与过时声明；
   - 关联测试：`test/prompt/system-and-routine-prompt-contract.test.ts`、`test/kv-cache-prefix-architecture.test.ts`。

### 0.4 硬约束与边界核对

- **工作区安全**：严禁触碰或暂存并行任务的未提交修改（`packages/overlay/**`、`script/video/**`、`specs/artifacts/**`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md`）。
- **单一事实来源**：不新增兼容壳、影子状态或平行配置面；过期测试按新契约同步更新，仅编写正向契约测试，禁止负向测试与 UI（User Interface，用户界面）自动化测试。
- **不变量保护**：保持 `Config.Info` 纯 Zod Schema（零根级 `.transform`，保证 OpenAPI / SDK 兼容）；保留显式 `sandbox.mode` 在无内核隔离宿主上的 `SANDBOX_UNAVAILABLE` Fail-Closed 契约；保留 `verification-discipline.ts` 既有架构契约。

---

## 1. 四大 P0 支柱详细实施方案

### P0-1：进展感知重复工具调用保护（`src/tool/execution-mode.ts`、`src/tool/bash.ts`、`src/tool/process.ts`、`src/tool/work-artifact.ts`、`src/session/processor.ts`）

1. **扩展 `ToolRepeatCallPolicy`（`src/tool/execution-mode.ts`）**：
   - 允许 `comparisonOutput?: ((result: ToolRepeatCallResult) => string | undefined) | null`（`null` 表示显式关闭默认输出指纹，适用于已由 `progressKey` 表达进展且输出含 `elapsed_ms` 的轮询工具）；
   - 新增可选 `skipOnSoftWarn?: boolean`（默认 `false`）。
2. **升级工具策略声明**：
   - `src/tool/bash.ts`：前台非后台命令统一指纹 `[metadata.exit ?? null, metadata.refused === true, bounded(output)]`，覆盖非零退出码、空输出与截断预览；
   - `src/tool/process.ts`：实时后台轮询（`progressKey !== undefined`）显式声明 `comparisonOutput: null`，防止 `elapsed_ms` 屏蔽死轮询，同时 `progressKey` 继续随 `status`/`outputBytes`/`exitCode` 变化而打破循环；
   - `src/tool/work-artifact.ts`：声明 `skipOnSoftWarn: true`，避免重复重写等价工作簿。
3. **升级 `SessionProcessor` 重复调用评估与流式管道（`src/session/processor.ts`）**：
   - 为所有未声明 `comparisonOutput: null` 的工具提供默认输出指纹 `defaultComparisonOutput(result)`（对 `output` 规范化并截断至 16 KiB + 总长度哈希）与统一失败指纹 `recordFailure(error, settledAt)`（`${error.name}:${error.message.slice(0, 4096)}`）；
   - 将 `RepeatedToolCallDecision["action"]` 升级为 `"allow" | "advisory_allow" | "soft_warn" | "hard_break"`：
     - 同一步并行重复达到 `DOOM_LOOP_THRESHOLD`（3）：仍返回 `soft_warn` 并跳过多余并行副本；
     - 跨步重复进入 `(softThreshold, hardThreshold]`：当 `policy?.skipOnSoftWarn === true` 或 `liveProcessPoll === true` 时维持 `soft_warn`（跳过执行）；**默认普通工具返回 `advisory_allow`**，允许工具正常执行，并在完成后比对本次 `resultKey` 与前一个周期对应项的 `resultKey`：
       - 结果变化 → 视为真实进展，不附加任何告警、零干扰；
       - 结果仍完全一致 → 保留持久化 `ToolPart` 原始结果不变，仅在 `buildFollowUpToolStepMessages` 送回模型的同轮上下文结果文本尾部附加简短 `<system-reminder>` 纠偏提示；
     - 跨步连续无进展重复超过 `hardThreshold`（且所有历史周期未出现 `resultKey` 变化）：触发 `hard_break` 熔断，守住 `maxSteps = Infinity` 的失控成本底线。

### P0-2：上下文预算解锁与 Provider 权威溢出（`src/session/context-budget.ts`、`src/runtime/agent-loop.ts`、`src/session/llm.ts`、`src/config/config.ts`）

1. **解锁真实模型窗口与有界默认输出预留（`src/session/context-budget.ts`）**：
   - 新增 `DEFAULT_OUTPUT_RESERVE_CAP = 32_000`、`DEFAULT_OUTPUT_RESERVE_MAX_RATIO = 0.25` 与 `UNKNOWN_MODEL_CONTEXT_DEFAULT = 256_000`（保留 `MAX_CONTEXT_TOKENS_DEFAULT = 256_000` 指向同一未知模型回退常数）；
   - `capacity()` 仅在模型 `context <= 0` 且无 `input > 0` 且未配置 `compaction.max_context_tokens` 时回退至 `UNKNOWN_MODEL_CONTEXT_DEFAULT`；当模型声明真实 `context` / `input` 时，直接使用模型容量（仅在用户显式配置 `compaction.max_context_tokens` 时与之取最小值）；
   - 默认输出预留收敛为 `context > 0 ? Math.min(rawOutput, 32_000, Math.floor(context * 0.25)) : Math.min(rawOutput, 32_000)`；若用户显式配置 `compaction.reserved` 则取 `Math.max(defaultReserved, reserved)`；
   - `capacity()` 与 `predictiveLimit()` 返回 `hasExplicitCap: boolean`，明确标识是否配置了显式操作员上限。
2. **本地字符估算只触发主动压缩、不越权阻断发送（`src/runtime/agent-loop.ts`、`src/session/llm.ts`）**：
   - 在 `AgentLoop.executeStep`：当未显式配置 `compaction.max_context_tokens`（`hasExplicitCap === false`）时，本地估算发现不可压缩（`fail-tool-schema`、`fail-prompt-budget` 或 `alreadyCompacted`）不再于调用 Provider 前抛出本地错误，而是输出结构化告警 `predictive-compaction-advisory-passthrough` 并放行至 Provider，由真实 Provider Tokenizer 与 `ContextOverflowError` 反应式链路作最终权威裁决；当操作员显式配置 `compaction.max_context_tokens`（`hasExplicitCap === true`）时继续强制执行该显式成本上限；
   - 在 `LLM.prepare` / `assertWithinCapacity`：同样仅当 `capacity.hasExplicitCap === true` 时在本地抛出预估超限错误；默认路径记录告警并交由 Provider 真实裁决。

### P0-3：沙箱诚实执法披露、提权审批补漏与统一安全预设（`src/config/config.ts`、`src/sandbox/index.ts`、`src/permission/authority.ts`、`src/tool/bash.ts`、`src/tool/external-directory.ts`、`src/cli/cmd/sandbox.ts`）

1. **统一 `security_preset` 配置面（`src/config/config.ts`）**：
   - 在 `Config.Info` 新增可选字段 `security_preset: z.enum(["read-only", "auto", "full-access"]).optional()`；
   - 导出单一映射表 `resolveSecurityPreset(preset)`：
     - `"read-only"` → `permission_mode: "ask"`, `sandbox: { mode: "read-only", allow_network: false }`
     - `"auto"` → `permission_mode: "ask"`, `sandbox: { mode: "workspace-write", allow_network: false }`
     - `"full-access"` → `permission_mode: "full_access"`, `sandbox: { mode: "full-access", allow_network: true }`
   - 在 `parseEffectiveConfig` 与 `mergeConfigConcatArrays` 中，当某层声明 `security_preset` 且同层未显式覆盖 `permission_mode` / `sandbox.mode` / `sandbox.allow_network` 时自动展开预设默认值，同时 `parseSourceLayer` 通过 `declaredValues` 保持磁盘配置文件稀疏、不污染用户声明键；
   - `Sandbox.resolvePolicy` 同步接收 `securityPreset` 并在未设置显式 `sandbox.mode` / `allow_network` 时继承预设（同步接入 `tool/bash.ts`、`tool/external-directory.ts`、`cli/cmd/sandbox.ts`）。
2. **诚实执法报告 `Sandbox.describeEnforcement`（`src/sandbox/index.ts`、`src/cli/cmd/sandbox.ts`）**：
   - 导出纯函数 `Sandbox.describeEnforcement(policy, backend?) -> SandboxEnforcementReport`，明确分列 `fileWriteEnforcement`、`shellFilesystemEnforcement`、`networkEnforcement`、`degradedShellOnHost`、`summary` 与 `warning`；
   - Windows 默认 `workspace-write` 下诚实报告 `fileWriteEnforcement: "workspace-write"`、`shellFilesystemEnforcement: "unconfined"`、`networkEnforcement: "proxy-enforced" | "unconfined"`、`degradedShellOnHost: true` 与明确警示，不再将未隔离 Shell 伪装为完整 `workspace-write`；
   - `opencorvus sandbox check`（含 `--json`）完整输出 `enforcement` 字段与分项执法说明。
3. **关闭默认沙箱提权绕过漏洞（`src/permission/authority.ts`）**：
   - `requiresExplicitSandboxEscalationApproval` 改为基于实际解析出的有效 `Sandbox.resolvePolicy` 判定：只要有效沙箱模式为 `"read-only"` 或 `"workspace-write"`（含默认 `workspace-write`），`bash(sandbox_permissions: "require_escalated")` 一律强制要求操作员显式审批，杜绝在 `full_access` 下无审批逃逸默认沙箱。

### P0-4：通用系统提示词净化与工具层运行时目录默认排除（`src/file/ignore.ts`、`src/file/ripgrep.ts`、`src/tool/grep.ts`、`src/session/prompt/system.txt`）

1. **工具数据层默认排除内部运行时路径**：
   - 在 `src/file/ignore.ts` 新增 `RUNTIME_INTERNAL_PATTERNS`（`.opencorvus/.r/**`、`.opencorvus-worktrees/**`、`.opencorvus-meta.json`）并并入 `FileIgnore.FILES`；
   - 在 `src/file/ripgrep.ts`（`Ripgrep.filesForHost` / `glob`）与 `src/tool/grep.ts`（`search_code`）中，当搜索根目录本身未显式落入 `.opencorvus/.r` 或 `.opencorvus-worktrees` 时自动附加 `--glob=!**/.opencorvus/.r/**`、`--glob=!**/.opencorvus-worktrees/**`、`--glob=!**/.opencorvus-meta.json`；当用户或任务显式指定该目录为 `path` 时正常放行检索。
2. **净化 `src/session/prompt/system.txt`**：
   - 将金融行情口径的 `# Current external evidence` 精简为普适的 `# External evidence`；
   - 将 930 字符 `.opencorvus/.r/` 内部结构说明压缩为 2 句简洁边界提示（由工具层过滤承接）；
   - 将相互矛盾的 `# Autonomy` 与 `# Proactiveness` 合并为单一清晰的 `# Autonomy and scope`（区分“动手执行类指令”与“方案/原理问答”）；
   - 清理 `# Task management` 中泄露给通用对话的 `Task Orchestrator` / `Delivery Slice` / `expert-squad` 内部术语与过时的 `delegate_agent` 无 worktree 声明（同步说明 `todo` 与支持可选 `isolation: "worktree"` 的 `delegate_agent`）。

---

## 2. 验证与端到端验收计划

1. **新增聚焦正向契约测试**（`packages/opencorvus/test/sota-wave3-harness-ergonomics-p0.test.ts`）并同步更新因契约演进的旧测试（`test/session-repeated-tool-call-loop.test.ts`、`test/compaction-window.test.ts`、`test/runtime/agent-loop.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts`）：
   - **P0-1**：验证（a）普通工具（如无自定义策略的 MCP/检索工具）与失败/截断 `bash` 在输出或错误变化时自动识别进展、不被拦截；（b）跨步第 4 次重复调用对普通工具执行真实工具调用，若第 4 次成功转变输出（模拟 flaky 测试通过或服务就绪）零告警直接通过，若仍返回完全相同结果则返回真实结果并向后续模型步骤附加 `<system-reminder>` 提醒；（c）忽视提醒持续无进展重复超过硬阈值仍安全硬熔断；（d）`work_artifact_author` 重复同计划与同一步 3 次并行重复维持跳过保护。
   - **P0-2**：验证（a）1M 模型默认享有完整 922k 窗口，64k/64k 推理模型产出 48k 可用窗口而非 0，128k/64k 产出 96k 可用窗口，显式 `compaction.max_context_tokens` 仍生效；（b）未配置显式上限时本地字符估算高估不再于调用 Provider 前抛出 `ToolSchemaBudgetError` / `PromptBudgetOverflowError` / `ContextOverflowError`，请求直达 Provider 并由 Provider 真实成功或反应式溢出裁决；（c）显式配置 `compaction.max_context_tokens` 时继续强制执行显式成本上限。
   - **P0-3**：验证（a）`security_preset` 三档（`read-only` / `auto` / `full-access`）正确展开且同层显式字段优先、配置文件保持稀疏；（b）`Sandbox.describeEnforcement` 在 macOS/Linux/Windows 准确输出文件、Shell、网络三项执法状态与 Windows 降级警示；（c）默认 `workspace-write` 下的 `sandbox_permissions: "require_escalated"` 在 `full_access` 模式下仍强制触发审批；（d）`opencorvus sandbox check --json` 输出完整 `enforcement` 结构。
   - **P0-4**：验证（a）`glob` 与 `search_code` 默认自动排除 `.opencorvus/.r/`、`.opencorvus-worktrees/` 与 `.opencorvus-meta.json`，显式指定 `.opencorvus/.r/...` 路径时仍可正常检索；（b）`system.txt` 保持精简、无矛盾章节并保留普适仓库规范契约。
2. **更新当前架构文档**（单一事实来源）：
   - `specs/current/architecture/03-control.md`（P0-1 进展感知重复调用契约）
   - `specs/current/architecture/05-config.md`（P0-3 `security_preset` 与默认沙箱对齐）
   - `specs/current/architecture/06-provider.md`（P0-2 真实模型窗口、有界输出预留与 Provider 权威溢出）
   - `specs/current/architecture/security-permission.md`（P0-3 诚实执法披露、默认网络策略对齐与提权审批闭环）
3. **全量静态架构门禁与隔离真实运行验收**：
   - `bun run typecheck`、`bun run check:module-topology`、`bun run check:architecture-index`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:dead-code`、`bun run check:control-state-redundancy`、`bun run check:control-lease-owners`；
   - 运行真实 CLI `opencorvus sandbox check --json` 与隔离本地 SSE（Server-Sent Events，服务端推送事件）流式端到端回归，验证真实工具流、真实估算放行与真实沙箱报告。

---

## 3. 实施结果与验收回执（2026-12-13）

1. **聚焦正向契约测试与回归测试**：
   - `test/sota-wave3-harness-ergonomics-p0.test.ts`：**4/4 通过**（42 项断言），覆盖 P0-1（4 次 flaky/轮询重试成功 + 全工具错误进展指纹）、P0-2（64k/8k 等高输出上限模型窗口保留 + 无显式上限时本地粗估放行交由真实 Provider 裁决）、P0-3（`security_preset` 三档映射与配置层覆盖、`Sandbox.describeEnforcement` 跨平台诚实执法披露、默认 `workspace-write` 提权审批强制暂停）、P0-4（`glob` / `search_code` 工具层默认排除 `.opencorvus/.r/` / `.opencorvus-worktrees/` / `.opencorvus-meta.json` 且修复 `ripgrep` 正反 `--glob` 顺序缺陷，同时显式路径保持可检索）；
   - `test/session-repeated-tool-call-loop.test.ts`：**25/25 通过**（185 项断言）；
   - `test/compaction-window.test.ts`、`test/context-budget-decision.test.ts`、`test/runtime/agent-loop.test.ts`、`test/os-sandbox.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts`：**39/39 通过**；
   - 5 套关联 SOTA Harness 回归套件（`sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts`、`sota-harness-unified-shell-ptc-escalation.test.ts`、`harness-p0-p1-modernization.test.ts`、`kv-cache-prefix-architecture.test.ts`、`verification-discipline.test.ts`）：**54/54 通过**（386 项断言）。
2. **全量类型、OpenAPI/SDK 与静态架构门禁**：
   - `packages/opencorvus` `tsc --noEmit` 与 `packages/sdk/js` `tsc --noEmit`：**0 错误**；
   - 重新生成 `packages/sdk/openapi.json` 与 `packages/sdk/js/src/gen/types.gen.ts`，同步纳入 `security_preset` 与更新后的 `compaction` 字段说明；
   - `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:package-topology`、`check:module-topology`（1,213 模块 / 6,430 运行时边 / 9 个干净边界入口）、`check:architecture-index`（20 篇当前架构文档链接全活）、`check:control-state-redundancy`、`check:control-lease-owners`、`check:expert-squad-topology`、`check:expert-squad-types`、`api:routes-check`（36 文件 / 6 规则零违规）、`docs:check`（362 ops / 26 groups）、`check:dead-code`（`knip`）：**13/13 全部零错误通过**。
3. **真实 CLI 运行验收**：
   - 实测 `opencorvus sandbox check --json`、`sandbox check --preset auto` 与 `sandbox check --preset full-access`：Windows 下诚实汇报 `fileWriteEnforcement: "workspace-write"`、`shellFilesystemEnforcement: "unconfined"`、`networkEnforcement: "proxy-enforced"`、`degradedShellOnHost: true` 与明确警示文案；`--preset full-access` 统一汇报三项 `unconfined`。
