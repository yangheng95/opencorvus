# SOTA Harness 深度对齐与架构收敛重构方案（全类型 KV Cache 尾折叠与技能前缀冻结、跨平台 PowerShell/POSIX 统一持久 Shell、受控可写 PTC `run_script`、沙箱带内单次提权审批、`HarnessPort` 主入口收口与 Cordis 可组合 `RuntimeProfile`）

- **日期**：2026-12-13
- **状态**：已完成
- **关联记录与架构**：
  - [Harness 深度正确性与前沿对齐加固方案](2026-12-13-harness-correctness-compaction-sandbox-protocol-hardening.md)
  - [Harness 架构收敛与做减法深度重构方案](2026-12-13-harness-convergence-and-subtraction-refactor.md)
  - [扩展入口架构](../../current/architecture/04-extensions.md)
  - [安全与权限边界](../../current/architecture/security-permission.md)
  - [控制面与消息路由](../../current/architecture/03-control.md)

---

## 0. Recall（原始要求、硬约束与全仓搜索证据）

### 0.1 用户原始要求

1. 首轮提问：「相比于流行的 deepseek harness，codex 等等，当前 harness 的那些逻辑是奇怪的，不符合直觉的，需要改进的？」
2. 本轮指令：**「对齐 sota 设计方案重构，解决问题并进行端到端测试验收」**。

### 0.2 验收指标与交付标准

1. **全 Provider（模型服务商）KV Cache（Key-Value Cache，键值缓存）前缀闭环与跨轮 `@skill` 连续性**：
   - `ProviderTransform.foldVolatileSystemIntoTailMessage` 完整覆盖 `role: "tool"` 下 `output.type === "json"` 的结构化工具结果，确保在 DeepSeek、Google Gemini、Amazon Bedrock、OpenRouter 与通用 OpenAI-Compatible（兼容 OpenAI 协议）端点上不会因 JSON（JavaScript Object Notation，JavaScript 对象表示法）工具结果回退为双前置 `system` 消息而击穿整段历史缓存；
   - `visibleChatSkillNames` 跨会话内全部用户消息单调累积 `@skill(...)` 指令，确保首轮显式挂载的 Skill（技能包）在后续未重复书写 `@skill(...)` 的追问轮次仍保持挂载并可继续读取配套文件；
   - `SystemPrompt` 按 `(sessionID, agentID, toolID)` 冻结会话初始 `<available_skills>` 基线于静态 `system[0]`，会话中途新挂载的增量 Skill 通过易变标签 `"runtime:skills-delta"` 自动下沉至请求尾部（`<system-reminder>` 或尾部 `system`），保持 `system[0]` 跨轮 100% 字节恒等。
2. **跨平台统一持久 Shell（Windows PowerShell `pwsh`/`powershell` + POSIX `bash`/`zsh`/`sh`）、`process` 统一观测与长耗时 Doom-Loop 计时校准**：
   - `PersistentShellRegistry` 原生支持 Windows PowerShell（`pwsh` / `powershell`）持久进程会话（UTF-8 无 BOM 编码锁死、会话作用域内执行以跨轮保留 `$env:*`、局部变量、函数、`Set-Location` 工作目录与虚拟环境激活态，复用统一双管道 `__OC_OUT_<token>__` / `__OC_ERR_<token>__` 帧协议、超时、取消与 `sandboxFingerprint` 漂移重建）；
   - `ProcessTool`（`process`）与 `PersistentShellRegistry` 合流观测：`action: "list"` 同时列出后台进程与活跃持久 Shell（`shell:<shell_id>`），`action: "stop"` 支持终止指定 `shell:<shell_id>`（或无同名后台进程时的 `<shell_id>`）；
   - `SessionProcessor` 的 `ToolLoopState` 在工具执行完成与报错结算时刷新 `record.at` 为真实完成时刻，使 `REPEATED_CALL_RUN_IDLE_MS`（120 秒）度量真正的「调用完成后空闲间隔」，消除长耗时命令（>120 秒）或审批等待绕过死循环熔断器的漏洞。
3. **文件编辑与 `bash.txt` 工具提示词去矛盾收敛**：
   - 清理 `src/tool/bash.txt` 中与真实工具面冲突的陈旧指令（删除未常驻挂载的 `first use ls` 强制步骤、删除与 `system.txt` 冲突的 `NEVER use the todo tool`、补齐 `apply_patch` 首选指引、更新跨平台 `shell_id` 与 `sandbox_permissions: "require_escalated"` 说明）。
4. **解锁受 `PermissionAuthority` 与 `Sandbox` 治理的完整 PTC（Programmatic Tool Calling，程序化工具调用）`run_script`（对标 DeepSeek Harness PTC 模式）**：
   - `run_script` 新增显式可选参数 `allow_mutations?: boolean`（默认 `false`）：
     - 默认 `allow_mutations !== true` 时保持零开销纯只读观察契约（`isWorkspaceReadOnlyBuiltin === true`，免除无谓 Git 快照与 `ask` 弹窗，内部拒绝写动作）；
     - 显式传入 `allow_mutations: true` 时，`isWorkspaceReadOnlyBuiltin` 返回 `false` 并归类为序列化 `write_local`（自动触发按需前置 Git `Snapshot.track()` 与 `SessionSummary` 差异记录），允许 QuickJS WASM（WebAssembly，Web 汇编字节码运行时）脚本在单轮内编排调用当前 `executionSurface` 已授权的完整工具面（含 `apply_patch`、`edit`、`write`、`todo` 写入、`memory` 写入等），且每次内部 RPC（Remote Procedure Call，远程过程调用）均严格穿过 `executionSurface` 能力门禁（只读子代理依旧无法越权调用写工具）、`PermissionAuthority.authorizeAndExecute`、`Sandbox.assertFileWriteAllowed` 与前后置插件钩子。
5. **沙箱带内单次提权审批闭环（`sandbox_permissions: "use_default" | "require_escalated"` + `justification`，对标 OpenAI Codex 带内提权）**：
   - `BashTool` 新增 `sandbox_permissions?: "use_default" | "require_escalated"`（默认 `"use_default"`）与 `justification?: string`（提权时必填，且禁止与持久化 `shell_id` 混用以免留下长驻非沙箱壳）；
   - `PermissionAuthority` 将 `sandbox_permissions: "require_escalated"` 纳入 `shellScope` 与 `shell_prefix`（携带 `sandbox_escalated: true`，与普通非提权授权完全隔离）；当会话处于 `ask` 模式**或**宿主显式配置了受限沙箱（`OPENCORVUS_SANDBOX_MODE` 或 `config.sandbox.mode` 为 `"read-only" | "workspace-write"`）时，强制跳过 `full_access` 自动放行快路径，必须命中显式 `permission_rules.allow`、已有人工提权授权（`sandbox_escalated: true`）或暂停等待人工审批通过后，方可在该单次调用以宿主权限执行（支持受控完成 `git commit` / `git push` / 依赖安装）。
6. **`HarnessPort`（`SessionHarnessDriver`）主入口全面收口与 Cordis 风格可组合 `RuntimeProfile`**：
   - 升级 `HarnessOpSchema`（保持 `runtime/harness-protocol.ts` 零 `session/*` 依赖）与 `SessionHarnessDriver`，使 HTTP（Hypertext Transfer Protocol，超文本传输协议）核心生产路由 `POST /:sessionID/message`（`user_turn`）、`POST /:sessionID/inbox`（`steer`）及会话级 `POST /permission/:requestID/reply`（`permission_reply`）全部经由 `SessionHarnessDriver.open(sessionID).submit(...)` 收口（对外 HTTP 路径、OpenAPI Schema 零破坏）；
   - 在 CLI（Command-Line Interface，命令行界面）`opencorvus session` 下新增 `submit <sessionID> --op <json>` 子命令，与 `session events` 构成完整的无头双向 `HarnessPort` 控制闭环；
   - 升级 `ExtensionHost` 支持 `composeRuntimeProfile`、`registerRuntimeProfile`、`unregisterRuntimeProfile`、`listRuntimeProfiles` 与 `featureOverrides`，并将 `project/bootstrap.ts` 中 `studio:*` 子系统挂载条件对齐到精确 `profile.features.*` 能力位而非硬编码 `profiles: ["studio-full"]`。
7. **测试、架构门禁与真实端到端（E2E，End-to-End）验收**：
   - 新增聚焦正向契约测试 `packages/opencorvus/test/sota-harness-unified-shell-ptc-escalation.test.ts` 并通过相关回归测试；
   - 通过 `typecheck`、`check:module-topology -- --index`、`check:package-topology`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:dead-code`；
   - 在隔离临时 `OPENCORVUS_HOME`、隔离临时 Git 工作区与本地流式 OpenAI-Compatible SSE（Server-Sent Events，服务端推送事件）模型服务下启动真实开发模式 `dev serve`，通过 HTTP、`/ui`、独立 CLI `session submit` / `session events`、Windows 原生 `pwsh` `shell_id` 跨轮状态保持、带内提权审批与 `run_script(allow_mutations: true)` 批量补丁完成真实端到端验收。

### 0.3 硬约束与显式排除项

- **保护工作区无关修改**：严禁修改、回退或暂存 `specs/records/2026-12/2026-12-12-sol-loop-reliability.md`、`script/video/**`、`specs/artifacts/**` 等现有工作区改动。
- **零数据库表新增、零 OpenAPI 破坏、零合成消息**：不修改 `OCV2` 数据库基线结构；所有动态提示增量仅存在于模型线级投影，绝不落库伪造 `MessageTable` 行；不新增任何负向测试或 UI（User Interface，用户界面）自动化测试。
- **显式排除（经测试与契约核实保留现有设计）**：
  1. **保留 `SessionProcessor.process` 的可选 `stopWhen` 参数**：`memory/session-memory.test.ts:455`、`session/on-demand-snapshot.test.ts:357`、`compaction-integrity.test.ts:481`、`provider-request-association.test.ts:186`、`session-repeated-tool-call-loop.test.ts:499` 直接消费该契约；本次重点修复 `ToolLoopState` 长耗时计时缺陷而非破坏公开处理器签名。
  2. **保留 `CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS` 的 18 个核心工具集合**：`sota-harness-context-parallel-patch.test.ts`、`sota-harness-deep-overhaul.test.ts`、`harness-p0-p1-modernization.test.ts`、`task-routine-tools.test.ts` 锁定了该常驻工具预算与确定性名录；本次重点消除 `bash.txt` 与 `system.txt` 的提示词冲突，不破坏常驻名录稳定性。
  3. **保留 Windows 显式请求内核沙箱时的 Fail-Closed（失败即拒绝）行为**：`test/os-sandbox.test.ts:187` 明确锁定无内核隔离宿主显式请求内核沙箱时必须抛出 `SANDBOX_UNAVAILABLE`，不弱化该安全断言。

### 0.4 已读资料与全仓搜索结果

- **架构与历史记录**：`specs/current/architecture/{02-data,03-control,04-extensions,security-permission}.md`、`specs/records/2026-12/2026-12-13-{harness-correctness-compaction-sandbox-protocol-hardening,harness-convergence-and-subtraction-refactor}.md`。
- **已读源码与测试**：
  - `packages/opencorvus/src/provider/transform.ts`、`src/session/{loop,processor,system,prompt-assembler,instruction,harness-driver,completed-reply}.ts`
  - `packages/opencorvus/src/shell/persistent-shell.ts`、`src/tool/{bash,bash.txt,process,run-script,run-script-protocol,surface-resolver,skill,edit,apply_patch}.ts`
  - `packages/opencorvus/src/permission/{authority,invocation,ledger-facts,policy-rules}.ts`、`src/sandbox/index.ts`
  - `packages/opencorvus/src/runtime/{agent-loop,extension-host,harness-protocol,tool-pipeline}.ts`
  - `packages/opencorvus/src/project/bootstrap.ts`、`src/server/routes/{session,permission}.ts`、`src/cli/cmd/session.ts`
  - `packages/opencorvus/script/check/module-topology.ts`
  - `packages/opencorvus/test/{kv-cache-prefix-architecture,os-sandbox,session-repeated-tool-call-loop,sota-harness-context-parallel-patch}.test.ts`、`test/session/on-demand-snapshot.test.ts`、`test/memory/session-memory.test.ts`。

---

## 1. 深度问题分析与横向共性审计

### 1.1 根因对照表

| 序号 | 问题域 | 可观察现象 | 直接触发点 | 数据/控制流根因 | 旧路径未根治原因 |
|---|---|---|---|---|---|
| 1 | KV Cache 尾折叠缺口与 `@skill` 前缀漂移 | JSON 工具结果后 DeepSeek/Gemini/OpenAI-Compatible 丢失历史缓存；Turn 1 `@skill("x")` 在 Turn 2 追问时脱落且改写 `system[0]` | `provider/transform.ts:310-343`、`tool/surface-resolver.ts:152-163`、`session/system.ts:196-246`、`session/loop.ts:915,972` | `foldVolatileSystemIntoTailMessage` 漏判 `output.type === "json"`；`visibleChatSkillNames` 仅读最后一条用户消息；`skills` 段落未做会话级基线冻结与增量剥离 | 此前仅冻结了 `environment`/`calendar`/`instructions`/`project-memory`，遗漏了跨轮动态 `@skill` 与 JSON 工具输出分支 |
| 2 | Windows 持久 Shell 报错、`process` 盲区与长耗时死循环漏检 | Windows `pwsh` 下调用 `bash(shell_id)` 直接抛错；`process(list)` 看不到活跃 `shell_id`；单次耗时 >120s 的重复工具永不触发熔断 | `shell/persistent-shell.ts:99-102,559`、`tool/process.ts:158`、`session/processor.ts:177,325` | 持久工作脚本仅实现了 POSIX `FD 3` 版本；`ProcessTool` 未连接 `PersistentShellRegistry`；`ToolLoopState` 仅在调用前写 `record.at`，未在完成时更新时间戳 | 早期持久 Shell 仅面向 Linux/macOS Bash 原型设计，未覆盖 Windows 主力 PowerShell 环境 |
| 3 | `bash.txt` 提示词左右互搏 | 模型被诱导调用未挂载的 `ls`、被禁止使用 `todo`、忽略 `apply_patch` | `tool/bash.txt:22-23,38,48-49,96,99` | 旧版终端与 Git 提交子代理文案残留未随常驻工具面收敛同步清理 | 收敛常驻 18 工具与新增 `apply_patch` 时只改了 `system.txt` 和 `routine-tools.ts`，漏改 `bash.txt` |
| 4 | PTC `run_script` 一刀切只读封禁 | 多文件程序化读取+打补丁无法在单轮 `run_script` 完成 | `tool/run-script.ts:56-73,168-176`、`permission/invocation.ts:52,77` | `assertReadOnlyPtcAction` 无条件阻断一切非只读动作且未挂载 `apply_patch`/`edit`/`write` | 引入 QuickJS 沙箱初期为跳过 Git 快照保守锁死只读，未设计显式 `allow_mutations` 双模式权限与快照联动 |
| 5 | 沙箱缺少带内单次提权通道 | macOS/Linux `workspace-write` 下 `.git` 只读且禁外网，无法按需经用户审批执行 `git commit` 或装包 | `tool/bash.ts:264-335,456-565`、`permission/invocation.ts:257-270,397-421`、`permission/authority.ts:960,1169` | `BashTool` 无提权请求参数；`PermissionAuthority` 无 `sandbox_escalated` 作用域区分与显式沙箱锁防绕过门禁 | 静态沙箱与动态审批分属两次重构落地，缺少带内提权协同契约 |
| 6 | `HarnessPort` 主入口旁路与静态 `RuntimeProfile` | `POST /:sessionID/message`、`inbox`、`permission/:id/reply` 绕过 `SessionHarnessDriver`；无法组合自定义 `RuntimeProfile` | `runtime/harness-protocol.ts:21-88`、`session/harness-driver.ts:44-210`、`server/routes/{session,permission}.ts`、`runtime/extension-host.ts:3-100` | `HarnessOp` 字段过窄无法承载生产请求元数据；`RuntimeProfileIDSchema` 写死二元枚举，`bootstrap.ts` 硬绑 `["studio-full"]` | 首版协议层与微内核仅做了最小骨架验证，尚未承接完整主链路参数与动态画像注册 |

### 1.2 横向共性审计（并发、重启恢复、多项目隔离与安全不变量）

1. **安全与零越权不变量**：
   - `run_script(allow_mutations: true)` 绝不绕过角色能力边界：每个桥接调用先检查 `isToolPermittedOnExecutionSurface(toolName, ctx)`（只读子代理 `read_only: true` 或 `explore` 角色的 `executionSurface` 已拒绝 `edit`/`write`/`apply_patch`/`bash`，即使传 `allow_mutations: true` 也会在桥接入口立即被拒），再穿过 `PermissionAuthority.authorizeAndExecute` 与文件工具自身的 `Sandbox.assertFileWriteAllowed`；
   - `bash(sandbox_permissions: "require_escalated")` 强制校验非空 `justification`，禁止与 `shell_id` 混用（杜绝提权壳跨步残留），且在 `ask` 模式或任何显式受限沙箱配置（`OPENCORVUS_SANDBOX_MODE` / `config.sandbox.mode` 为 `"read-only"` 或 `"workspace-write"`）下强制要求显式规则/授权或人工审批，杜绝模型在 `full_access` 下静默穿透管理员显式配置的沙箱边界。
2. **并发、取消与多项目隔离**：
   - PowerShell 与 POSIX 持久 Shell 共享按 `ProjectInstanceContext` 工作区隔离的 `PersistentShellRegistry` 状态、串行 `tailQueue`、超时/取消立即销毁整棵进程树（`ProcessSupervisor.terminateAndWaitForExit`）及 `Session.remove` / `Instance.dispose` 自动回收；
   - `SystemPrompt` 的会话初始 `<available_skills>` 冻结快照使用 `createInstanceState` 隔离，并在 `SystemPrompt.clearSession(sessionID)`（会话删除与压缩检查点后）同步释放；
   - `ExtensionHost` 自定义 `RuntimeProfile` 注册表提供幂等注册/反注册并锁定内置 `"cli-minimal"` 与 `"studio-full"` 不可篡改。

---

## 2. 六大支柱详细实施方案

### 支柱一：全类型 KV Cache 尾折叠补齐与跨轮 `@skill` 连续性 + `system[0]` 技能基线冻结

1. **`packages/opencorvus/src/provider/transform.ts`**：
   - 在 `foldVolatileSystemIntoTailMessage` 的 `lastMsg.role === "tool"` 分支补充 `output.type === "json"` 处理：将原始 JSON 值序列化为文本块并与 `\n\n<system-reminder>\n...\n</system-reminder>` 组合为标准 `{ type: "content", value: [{ type: "text", text: JSON.stringify(output.value) }, { type: "text", text: `\n\n${reminder}` }] }`，确保结构化 JSON 工具结果在所有严格单 `system` Provider 上也能 100% 将易变块折叠至队尾。
2. **`packages/opencorvus/src/tool/surface-resolver.ts`**：
   - 将 `visibleChatSkillNames(messages)` 升级为按时间顺序扫描会话内**全部** `message.info.role === "user"` 消息（仅读取用户原始文本 Part），单调去重保留首次出现顺序，确保首轮 `@skill("name")` 在后续多轮对话中持续保持挂载。
3. **`packages/opencorvus/src/session/system.ts`、`src/session/prompt-assembler.ts`、`src/session/loop.ts`**：
   - 在 `SystemPrompt` 新增按 `${sessionID}\0${surface.agent}\0${surface.tool_id}` 索引的 `sessionSkillsState`（在 `SystemPrompt.clearSession` 中一并清理）与 `SystemPrompt.sessionSkills(agent, { sessionID, surface }): Promise<{ stable?: string; volatileDelta?: string }>`：
     - 首次解析时冻结静态 `stable`（写入 `system[0]`）；
     - 后续轮次若因新 `@skill(...)` 或 `capability_search` 挂载了基线之外的新启用 Skill，保持 `stable` 原字节不变，仅将新增条目格式化为 `<newly-mounted-skills>...</newly-mounted-skills>` 作为 `volatileDelta` 返回；
   - 在 `prompt-assembler.ts` 的 `VOLATILE_SYSTEM_LABELS` 中加入 `"runtime:skills-delta"`；在 `session/loop.ts` 中将 `stable` 标记为 `"skills"`、将 `volatileDelta` 标记为 `"runtime:skills-delta"`。

### 支柱二：跨平台 PowerShell / POSIX 统一持久 Shell、`process` 合流与长耗时死循环计时修复

1. **`packages/opencorvus/src/shell/persistent-shell.ts`**：
   - 新增 `detectPersistentShellFlavor(shellPath): "posix" | "powershell" | "unsupported"`（识别 `bash`/`zsh`/`sh`/`dash`/`ash`/`ksh` 为 `"posix"`，识别 `pwsh`/`powershell` 为 `"powershell"`，`cmd` 仍为 `"unsupported"`），保留 `isPosixPersistentShellSupported` 并新增 `isPersistentShellSupported(shellPath)`；
   - 新增 `buildPersistentPowerShellWorkerScript()` 与 `powerShellSingleQuote(value)`：
     - 显式设置 UTF-8 无 BOM 控制台输入输出编码与 `$ErrorActionPreference = "Continue"`；
     - 从 `[Console]::In.ReadLine()` 循环读取 `__OC_BEGIN__ <token> <lines>` 帧头与多行命令文本；
     - 在当前持久会话作用域内点源执行 `. ([scriptblock]::Create($__oc_cmd))`，捕获异常写入 `[Console]::Error` 并保留真实退出码（区分原生命令 `$LASTEXITCODE` 与 PowerShell `$?`），随后在标准输出与标准错误分别刷新写出 `\n__OC_OUT_<token>__:<ec>:<pwd>\n` 与 `\n__OC_ERR_<token>__\n`；
   - PowerShell 启动时通过 `-NoLogo -NoProfile -NonInteractive -Command -`（或通过 `ProcessSupervisor` PowerShell 调用链执行工作脚本）运行，与 POSIX 共享完全一致的帧解析器、沙箱指纹防漂移、空闲租约与进程树清理。
2. **`packages/opencorvus/src/tool/process.ts`**：
   - `action: "list"` 同时读取 `BackgroundProcessRegistry.list(ctx.sessionID)` 与 `PersistentShellRegistry.list(ctx.sessionID)`，在输出文本与 `metadata.persistentShells` 中完整展示 `shell:<shellID>`、`pid`、`shell`、`cwd`、`commandCount`、`busy`、`sandboxBackend`；
   - `action: "stop"` 支持传入 `"shell:<shellID>"`（或当 `BackgroundProcessRegistry.find` 未命中但匹配活跃 `shellID` 时）调用 `PersistentShellRegistry.reset(ctx.sessionID, targetShellID)` 终止并清理对应持久 Shell。
3. **`packages/opencorvus/src/session/processor.ts`**：
   - 在 `evaluateRepeatedToolCall` 的 `"allow"` 返回值中始终提供 `recordCompletion(result, completedAt = Date.now())`，先更新 `record.at = Math.max(record.at, completedAt)` 再按需计算 `resultKey`；在 `executeCollectedToolCalls` 的 `onError` 中同步刷新对应调用的完成时间戳，使 `REPEATED_CALL_RUN_IDLE_MS` 精确度量调用结束后的真实空闲窗口。

### 支柱三：文件编辑与 `bash.txt` 工具提示词一致性对齐

- **`packages/opencorvus/src/tool/bash.txt` 与 `packages/opencorvus/src/tool/bash.ts`**：
  - 删除 `bash.txt` 中过期的 `first use ls` 目录检查步骤与错误的 `NEVER use the todo tool` 禁令；
  - 对齐文件修改优先级说明：优先使用 `apply_patch` 处理多块/跨文件增删改移，`edit` 处理单文件精确替换，`write` 处理整文件写入；
  - 更新 `shell_id` 描述为跨平台（POSIX `bash`/`zsh`/`sh` 与 Windows `pwsh`/`powershell`）持久会话，并说明可通过 `process(action: "list" | "stop")` 查看或关闭 `shell:<shell_id>`，以及通过 `sandbox_permissions: "require_escalated"` + `justification` 请求受控单次提权。

### 支柱四：解锁受控可写 PTC `run_script`（`allow_mutations: true`）

1. **`packages/opencorvus/src/tool/run-script-protocol.ts` 与 `packages/opencorvus/src/tool/run-script.ts`**：
   - 在 `PTC_TOOL_NAMES` 与 `PTC_ALLOWED_TOOLS` 中纳入 `apply_patch`、`edit`、`write`；
   - `RunScriptParams` 新增 `allow_mutations: z.boolean().optional().describe(...)`（默认 `false`）；
   - `resolveAvailablePtcTools(ctx, { allowMutations })`：当 `allowMutations !== true` 时过滤掉纯写工具（`apply_patch`、`edit`、`write`），保持默认只读工具发现面纯净；当 `allowMutations === true` 时暴露当前 `ctx.executionSurface` 已授权的全部内置与动态工具；
   - `invokeBridgedTool`：当 `allowMutations !== true` 时维持严格 `assertReadOnlyPtcAction`；当 `allowMutations === true` 时允许执行当前 `ctx.executionSurface` 已授权的写操作（仍校验 `isToolPermittedOnExecutionSurface`，并在每次桥接调用中穿过 `PermissionAuthority.authorizeAndExecute`、`Plugin.trigger("tool.execute.before/after")` 与 `dispatchPostToolFailureHook`）。
2. **`packages/opencorvus/src/permission/invocation.ts`**：
   - 将 `"run_script"` 从无条件 `OBSERVATION_ONLY_BUILTINS` 调整为按参数判定：当 `args.allow_mutations === true` 时，`isWorkspaceReadOnlyBuiltin("run_script", args)` 返回 `false` 且 `BUILTIN_EFFECTS` 映射为 `"write_local"`（触发按需前置 Git `Snapshot.track()`、并发写串行化与 `ask` 模式权限治理）；当 `allow_mutations !== true` 时，`isWorkspaceReadOnlyBuiltin` 返回 `true` 且 `permissionDescriptor` 返回 `undefined`（保持默认零开销观察行为）。

### 支柱五：沙箱带内单次提权审批闭环（`sandbox_permissions: "require_escalated"`）

1. **`packages/opencorvus/src/tool/bash.ts`**：
   - 参数 Schema 新增：
     - `sandbox_permissions: z.enum(["use_default", "require_escalated"]).optional()`；
     - `justification: z.string().trim().min(1).max(500).optional()`；
   - 参数校验：当 `sandbox_permissions === "require_escalated"` 时，强制要求提供非空 `justification`，且拒绝与 `shell_id` 同时传入（防止提权后的无沙箱进程在会话内跨轮驻留）；
   - 当调用已通过外层 `PermissionAuthority.authorizeAndExecute` 放行且 `params.sandbox_permissions === "require_escalated"` 时，将该单次执行的有效沙箱策略设为 `{ ...sandboxPolicy, mode: "full-access", allowNetwork: true }`，并在日志与返回元数据中显式标记 `sandbox_escalated: true`。
2. **`packages/opencorvus/src/permission/invocation.ts` 与 `packages/opencorvus/src/permission/authority.ts`**：
   - `shellScope(args)` 在 `input.sandbox_permissions === "require_escalated"` 时记录 `sandbox_permissions: "require_escalated"` 与 `justification`；
   - `buildGrantPattern` 在 `toolName === "bash"` 且 `resource.sandbox_permissions === "require_escalated"` 时，在 `shell_prefix` 中写入 `sandbox_escalated: true`（使其 `grant_key` 与常规沙箱内命令严格隔离）；权限请求 `summary` 显式附加 `[sandbox-escalated: <justification>]`；
   - 在 `PermissionAuthority`（`authority.ts`）中识别 `isSandboxEscalationRequest`（`request.toolName === "bash" && resource.sandbox_permissions === "require_escalated"`）以及宿主是否配置了显式受限沙箱（`OPENCORVUS_SANDBOX_MODE` 或 `currentConfig?.sandbox?.mode` 为 `"read-only" | "workspace-write"`）：只要处于 `ask` 模式**或**存在显式受限沙箱配置，强制禁用 `full-access-policy` 自动放行（仍允许命中管理员显式配置的 `permission_rules.deny` / `permission_rules.allow` 或人工已批准的 `sandbox_escalated: true` 授权，否则进入 `waitForDecision` 等待人工审批）。

### 支柱六：`HarnessPort` 主入口全面收口与 Cordis 风格可组合 `RuntimeProfile`

1. **`packages/opencorvus/src/runtime/harness-protocol.ts`、`src/session/harness-driver.ts`、`src/server/routes/{session,permission}.ts`、`src/cli/cmd/session.ts`**：
   - 在 `runtime/harness-protocol.ts`（保持纯 Zod 定义、零 `session/*` 导入）：
     - 扩展 `user_turn` 支持可选 `messageID`、`parts`、`extra`、`includeMcpTools`、`format`（与简写 `text` 二选一或并存）；
     - 扩展 `steer` 支持可选 `parts`、`metadata`、`sourceKind`、`author`（与简写 `text` 兼容）；
     - 扩展 `permission_reply` 支持可选 `userInput`（携带 `surface`、`text`、`structured`）；
   - 在 `session/harness-driver.ts`：
     - `user_turn` 组装完整 `SessionPrompt.PromptInput`，在 `detail` 中同时返回 `messageID`、`role` 与 `reply`；
     - `steer` 支持可选 `admitNew`（通过内部驱动扩展调用或标准字段）并在 `detail` 中返回完整 `{ item, view, deduplicated, position, itemID, lane, revision }`；
     - `permission_reply` 在提供 `userInput` 时委托 `PermissionAuthority.replyUser`，否则委托 `PermissionAuthority.reply`，并在 `detail` 中返回 `resolution`；
   - 将 `server/routes/session.ts` 的 `executePublicSessionPrompt` 与 `POST /:sessionID/inbox`（普通助手分支），以及 `server/routes/permission.ts` 的 `POST /:requestID/reply`（当 `PermissionAuthority.getRequest(requestID)` 命中活跃请求时）统一收口至 `SessionHarnessDriver.open(sessionID).submit(...)`；
   - 在 `src/cli/cmd/session.ts` 新增 `opencorvus session submit <sessionID> --op <json>` 子命令，输出结构化 JSON `HarnessSubmissionReceipt`。
2. **`packages/opencorvus/src/runtime/extension-host.ts` 与 `src/project/bootstrap.ts`**：
   - 保持内置 `RUNTIME_PROFILES["cli-minimal"]` 与 `RUNTIME_PROFILES["studio-full"]` 冻结不可变；
   - 支持动态自定义 Profile 注册表：`composeRuntimeProfile({ id, base?, description?, features })`、`registerRuntimeProfile(profile)`、`unregisterRuntimeProfile(id)`、`listRuntimeProfiles()`，以及 `ExtensionHost.create({ profile, featureOverrides? })`；`ExtensionDescriptor.profiles` 类型放宽为 `readonly string[]`（同时兼容内置字面量提示 `RuntimeProfileID`）；
   - 在 `project/bootstrap.ts` 中移除 `registerStudioSubsystem` 硬编码的 `profiles: ["studio-full"]` 过滤，直接由各子系统对应的 `profile.features.*` 开关控制挂载，使基于 `cli-minimal` 组合开启局部特性（如 `vcs: true` 或 `fileWatcher: true`）的自定义 Profile 真实生效。

---

## 3. 验证与端到端验收计划

1. **新增正向契约测试**（`packages/opencorvus/test/sota-harness-unified-shell-ptc-escalation.test.ts`）：
   - 支柱一：`ProviderTransform.message` 对 `output.type === "json"` 工具尾消息的 `<system-reminder>` 无损折叠；跨轮 `@skill` 单调保留与 `SystemPrompt.sessionSkills` 的 `system[0]` 字节恒等 + `"runtime:skills-delta"` 尾部下沉；
   - 支柱二：Windows PowerShell（`pwsh`/`powershell`）与 POSIX Shell 在 `PersistentShellRegistry` 下的跨命令变量、环境变量、UTF-8 中文输出与工作目录保持，`ProcessTool` `list`/`stop` 对 `shell:<shell_id>` 的统一观测与关闭，以及长耗时工具完成时间戳刷新后的死循环软警告/硬熔断；
   - 支柱三：`BashTool` 初始化描述无 `NEVER use the todo tool` 冲突且包含 `apply_patch` / `sandbox_permissions` 准确契约（正向行为与元数据验证）；
   - 支柱四：`run_script` 默认只读模式零快照开销 vs `allow_mutations: true` 模式下单轮批量读取 + `apply_patch`/`edit`/`todo` 写入、按需 Git 快照记录，以及 `read_only` 执行面下越权写调用的明确错误拒绝；
   - 支柱五：`bash(sandbox_permissions: "require_escalated", justification)` 缺少 `justification` 或混用 `shell_id` 的明确参数错误，显式受限沙箱或 `ask` 模式下强制暂停进入 `PermissionAuthority` 审批并在批准后以提权策略执行、记录 `permission_decision` 事件，以及非提权 `shell_prefix` 授权不可混用于提权请求；
   - 支柱六：`SessionHarnessDriver` 承载 `user_turn`、`steer`、`permission_reply` 全流程，以及 `ExtensionHost` `composeRuntimeProfile` / `registerRuntimeProfile` / `featureOverrides` 的可逆挂载与卸载。
2. **关联回归测试**：运行 `kv-cache-prefix-architecture.test.ts`、`harness-deep-hardening.test.ts`、`harness-convergence-subtraction.test.ts`、`sota-harness-p0-p1-overhaul.test.ts`、`sota-harness-deep-overhaul.test.ts`、`sota-harness-context-parallel-patch.test.ts`、`sota-harness-alignment.test.ts`、`os-sandbox.test.ts`、`session-repeated-tool-call-loop.test.ts`、`runtime/extension-host.test.ts`、`session/on-demand-snapshot.test.ts`、`run-script-result-integrity.test.ts`。
3. **全套静态与架构门禁**：`typecheck`、`check:module-topology -- --index`、`check:package-topology`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:dead-code`。
4. **隔离真实端到端（E2E）验收**：
   - 在临时 `OPENCORVUS_HOME`、临时 Git 仓库与本地流式 OpenAI-Compatible SSE 模型服务下启动真实 `bun packages/opencorvus/src/index.ts serve --hostname 127.0.0.1 --port <ephemeral>`；
   - 验证 `GET /global/health` 与 `GET /ui/`、跨轮 `@skill` 连续性与 `system[0]` 100% 字节恒等、持久 `shell_id` 跨轮状态保持 + `process(action: "list" | "stop")` 观测关闭、`run_script(allow_mutations: true)` 单轮程序化读取与 `apply_patch` 多文件修改落盘及按需 Git 快照差异（`GET /session/:id/diff` -> `["alpha.ts", "beta.ts"]`）、冷重启后显式 `OPENCORVUS_SANDBOX_MODE=workspace-write` 下 `bash(sandbox_permissions: "require_escalated", justification: "...")` 经 `POST /permission/:id/reply` 审批执行，以及独立 CLI `opencorvus session submit` + `opencorvus session events` 双向协议闭环。

---

## 4. 实际验证与验收结果记录

1. **新增聚焦正向契约测试**：
   - `bun test --timeout 30000 --cwd packages/opencorvus test/sota-harness-unified-shell-ptc-escalation.test.ts`：**7 pass, 0 fail, 99 expect() calls**（含 Windows 原生 `pwsh.exe` 与 POSIX `bash.exe` 双持久工作循环实测）。
2. **关联回归测试矩阵**：
   - 13 组关联 Harness 回归套件（`kv-cache-prefix-architecture.test.ts`、`harness-deep-hardening.test.ts`、`harness-convergence-subtraction.test.ts`、`sota-harness-p0-p1-overhaul.test.ts`、`sota-harness-deep-overhaul.test.ts`、`sota-harness-context-parallel-patch.test.ts`、`sota-harness-alignment.test.ts`、`os-sandbox.test.ts`、`session-repeated-tool-call-loop.test.ts`、`runtime/extension-host.test.ts`、`session/on-demand-snapshot.test.ts`、`run-script-result-integrity.test.ts`、`harness-parity-defects-remediation.test.ts`）全部通过。
3. **静态与架构门禁**：
   - `typecheck`（`tsc --noEmit`）、`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:package-topology`、`check:architecture-index`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:dead-code`（`knip`）与 `check:module-topology -- --index` 全部零错误通过。
4. **隔离真实端到端（E2E）验收回执**：
   - `/global/health` 200 & `/ui/` 200 HTML；
   - 14 次 OpenAI-Compatible 流式 SSE 请求均严格保持单 `system` 消息（`wireSystemCounts = [1, ..., 1]`），且冷重启前后两个进程生命周期内的 `system[0]` 跨轮 100% 字节恒等并持续包含 `- e2e-guide:`；
   - 跨轮持久 Shell 变量与环境变量保持、`process(list/stop)` 对 `shell:e2e-shell` 的观测与终止通过；
   - `run_script(allow_mutations: true)` 单轮并发读取 + `apply_patch` 修改双文件并触发按需 Git 快照（`GET /session/:id/diff` 返回 `["alpha.ts", "beta.ts"]`）；
   - 冷重启后在 `OPENCORVUS_SANDBOX_MODE=workspace-write` + `permission_mode: "full_access"` 下，`bash(sandbox_permissions: "require_escalated")` 自动降为 `mode: "ask"` 暂停等待审批，经 `POST /permission/:id/reply` 批准后成功执行并写入 `permission_decision` 事件；
   - 独立 CLI `session submit <id> --op '{"type":"steer",...}'` 与 `session events <id>`（回放 39 条持久化 `HarnessEvent`，覆盖 `user_input`、`assistant_turn`、`tool_call`、`tool_result`、`permission_decision`）全部验证通过。
