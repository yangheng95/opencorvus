# SOTA Harness 四大核心架构深水区重构方案（`UnifiedExec` 持久进程态 Shell 与 PTY 终端引擎、动态表面驱动 PTC Code Mode v2、防失忆确定性台账 + 有界并行 Map-Reduce 压缩引擎、`HarnessProtocol` 双向 `Op`/`Event` 协议缝与 Cordis 级可逆 `ExtensionHost` 微内核）

## Recall

- **用户原始要求**：
  1. 对比流行的 DeepSeek Harness（`dsh` / Cordis）、OpenAI Codex（`codex-core` / `codex-protocol` / `UnifiedExec`）与 Claude Code 等 SOTA（State of the Art，当前最优技术水平）Harness，识别 OpenCorvus 当前 Harness 中奇怪、不符合直觉且需要改进的逻辑；
  2. 执行指令：**“调查sota harness对齐，进行重构”** → **“好的，开始重构修复问题”** → **“万万没有这么简单”**。
  3. 用户指出首轮局部补丁（`a5e142a99`：仅修补批量 `read`/`glob`、动态 Reveal 槽位常量、`unset` 捕获等外围边缘，甚至未将 `Sandbox.resolvePolicy` 的 `permissionMode` 真正接入 `tool/bash.ts`）远未触及 SOTA Harness 的真正核心架构壁垒。现基于并行任务已合入的 `HEAD`（`d0063751c`）干净工作树，针对 OpenCorvus 与 `dsh` / `codex-core` 之间残存的**四大深层运行时与架构鸿沟**执行系统性重构。
- **验收指标**：
  1. **Pillar 1 — `UnifiedExec` 持久进程态 Shell 会话池 + 真实 PTY（Pseudo-Terminal，伪终端）`tty: true` 执行引擎 + `BackgroundProcessRegistry` 多项目 `Instance` 隔离 + 沙箱 `permissionMode` 接线闭环（对标 OpenAI Codex `UnifiedExec`）**：
     - 修复 [shell/background-registry.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/shell/background-registry.ts) 模块全局 `Map`（`byID` / `bySession`）跨项目与 `Instance` 销毁不回收活跃子进程的隔离漏洞：迁移至 `createInstanceState` 并注册异步 `Instance` 销毁回调自动终止当前项目全部运行中后台进程/PTY；在 `BackgroundProcessSnapshot` 补充 `tty: boolean` 事实。
     - 新增按 `Instance` 隔离的持久进程态 Shell 会话引擎 [shell/persistent-shell.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/shell/persistent-shell.ts)（`PersistentShellRegistry`）：支持按 `(sessionID, shellID)` 复用常驻 POSIX（Portable Operating System Interface，可移植操作系统接口）Shell 工作进程，使用防碰撞帧哨兵协议在同一存活 OS（Operating System，操作系统）Shell 进程内跨轮次原生保留 **`cd` 工作目录、Shell 函数（function）、`alias`、未导出局部变量、`source .venv/bin/activate` / `conda` / `nvm` 环境、`set`/`shopt` 选项与 `umask`**，配备单 Shell 互斥锁、超时/中止即刻干净驱逐进程树与沙箱网络代理、空闲租约回收及 `Session.remove` / `Instance` 销毁联动清理。
     - 升级 [tool/bash.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/bash.ts) 与 [tool/bash.txt](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/bash.txt)：
       - 接入 `shell_id?: string` 与 `reset_shell?: boolean` 驱动 `PersistentShellRegistry`；
       - 接入 `tty?: boolean`、`cols?: number`、`rows?: number` 驱动 [pty/host.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/pty/host.ts)（`PtyHost.startPrepared`），完整打通前景等待、`yield_time_ms` 超时无缝转后台 PTY、以及 `background: true` + `process(action: "input" | "output" | "stop")` 的真实 TTY（Teletypewriter，终端设备）交互闭环；
       - 在 [tool/bash.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/bash.ts) 与 [tool/external-directory.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/external-directory.ts) 补齐 `Sandbox.resolvePolicy(..., { permissionMode: effectiveConfig?.permission_mode })` 实装接线。
  2. **Pillar 2 — 动态执行面驱动的 PTC（Programmatic Tool Calling，程序化工具调用）Code Mode v2 与 `coding` 核心常驻工具面补齐（对标 DeepSeek Harness `dsh` Code Mode）**：
     - 在 [capability/routine-tools.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/capability/routine-tools.ts) 将 `code_intel`（LSP 代码导航）、`memory`（项目/会话持久记忆）与 `run_script`（PTC 编排）补入 `CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS`（14 → 17 个核心常驻工程工具），消除 `coding` 会话首轮调用 LSP / 记忆 / PTC 前的额外发现往返。
     - 在 [mcp/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/mcp/index.ts) 的 `MCP.ToolAuthorityBinding` 上保留 MCP（Model Context Protocol，模型上下文协议）工具声明的 `readOnlyHint: boolean`，并在 [tool/execution-surface.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/execution-surface.ts) 与 [tool/surface-resolver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/surface-resolver.ts) 通过 `WeakMap` 为当前轮次 `ToolExecutionSurface` 绑定已激活/已揭示的只读动态工具执行器（含 `readOnlyHint === true` 的 MCP 工具与只读 `ExtensionHost` 扩展工具）。
     - 升级 [tool/run-script-protocol.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/run-script-protocol.ts)、[tool/run-script-worker.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/run-script-worker.ts) 与 [tool/run-script.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/run-script.ts)：彻底打破 7 工具硬编码静态表，按当前调用方 `ctx.executionSurface` 动态投影全部已授权的只读内置工具（含 `webfetch`、`websearch`、`external_code_search`、`artifact_search`、`artifact_read`、`work_artifact_inspect`、`get_continuous_goal`、`process(list|output)`、`delegate_agent(list|wait)`、`schedule(list|history|list_event)` 等）以及当前表面已激活的只读 MCP / 扩展工具；在 QuickJS WASM（WebAssembly，网页汇编）沙箱内同时暴露具名方法 `await tools.<name>(args)`（100% 兼容 `tools.list` 目录列举）、动态字符串分发 `await tools.call(name, args)` 与运行时自省 `tools.available()`，宿主侧继续逐次强制执行 `MAX_RPC_CALLS`、只读动作门禁、`Plugin.trigger` 钩子与 `PermissionAuthority.authorizeAndExecute`。
  3. **Pillar 3 — Compaction Engine v2：防“压缩失忆循环”确定性执行台账 + 有界并行 Map-Reduce 分块折叠（对标 `dsh` `CompactionEngine` 与治理 Codex Compaction Loop 缺陷）**：
     - 在 [session/compaction.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/compaction.ts) 新增零 LLM（Large Language Model，大语言模型）开销的确定性历史与实时句柄提取器 `extractDeterministicExecutionLedger`：从待压缩历史 `selected.head` 与实时会话注册表（`BackgroundProcessRegistry`、`PersistentShellRegistry`、`SubagentRuntime`）精确提取已读文件及行段、已修改/写入文件、近期 `bash` 验证命令及退出码、未解决的工具错误以及当前存活后台进程/持久 Shell/子代理句柄，注入 `<deterministic-execution-ledger>`，从结构上根治多轮压缩后重复重读重分析的“Compaction Loop”。
     - 将 [session/compaction.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/compaction.ts) 超预算多块折叠从阻塞式串行 $O(N)$ `for` 循环（串行传话筒效应 + $N$ 倍挂钟延迟）重构为有界并行树式 Map-Reduce（`foldCompactionChunksBounded`，并发度上限 `3`，复用已装配 `systemPrompt` 与 `systemPrecomposed: true`，严格遵守 `abort` 与物理容量租约），独立并行提炼各时间切片摘要后再交由单次流式 `processor.process` 合成最终检查点。
  4. **Pillar 4 — 双向类型化 `HarnessProtocol`（`Op` / `Event` 协议缝）与 Cordis 级可逆 `ExtensionHost` 微内核组装（对标 `codex-protocol` 与 `dsh` Cordis 微内核）**：
     - 新增纯业务域无关的双向协议层 [runtime/harness-protocol.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/harness-protocol.ts)（纳入 `module-topology.ts` 的 `cleanImportEntrypoints` 与 `forbiddenDependencyRules`）：定义 `HarnessOp`（`user_turn`、`steer`、`interrupt`、`compact`、`fork`、`subagent`）与基于 `SessionEventLog` 单一事实源无损投影的游标可恢复 `HarnessEvent` 异步流（`createHarnessEventStream`，零新增冗余 SQLite 表）。
     - 新增会话协议驱动器 [session/harness-driver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/harness-driver.ts)（`SessionHarnessDriver`），并在 [cli/cmd/session.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/cli/cmd/session.ts) 新增 `opencorvus session events <sessionID> [--after-seq N] [--follow] [--idle-exit]` NDJSON（Newline Delimited JSON，换行分隔 JSON）事件流命令。
     - 升级 [runtime/extension-host.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/extension-host.ts)、[tool/registry.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/registry.ts) 与 [plugin/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/plugin/index.ts)：支持 `ExtensionToolProvider` 动态贡献可执行 `Tool.Info` 并在 `unregister` / `reload` / `dispose` 时按 LIFO（Last-In, First-Out，后进先出）完全可逆卸载；严格兑现 `RuntimeProfile` 的 `authPlugins` / `jsPlugins` / `declarativeHooks` / `coreTools` / `mcp` / `skills` / `eventLog` 特性开关，并将 `builtin:mcp-connector`、`builtin:skill-source`、`builtin:event-log`、`builtin:shell-runtime`、`builtin:harness-protocol` 作为一等公民扩展挂载到 `ExtensionHost`。
  5. **架构文档同步、正向契约测试与全仓门禁**：更新 `specs/current/architecture/{02-data,04-extensions,05-config,security-permission}.md`；新增聚焦正向契约测试 `packages/opencorvus/test/sota-harness-deep-overhaul.test.ts` 并更新受影响契约测试；全部通过 `typecheck`、`check:module-topology -- --index`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:architecture-index`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:dead-code`。
- **硬约束（`AGENTS.md`）**：
  - 数据库 `0001`–`0021` 已交付迁移与现有表结构保持 100% 不变（零冗余控制状态表）；
  - 保留 `specs/current/architecture/02-data.md:18`（`ToolContextPruningTable` 仅只读回放历史 v16 收据，不写新行破坏 KV Cache 前缀）与 `specs/current/architecture/06-provider.md:288` / `2026-12-12-sol-loop-reliability.md:270`（原生 OpenAI/Azure 单步直接工具串行策略与 `ProjectMemoryOrganizer` 默认模型归属契约）；
  - 单一事实来源，零 fallback 兼容分支、零合成伪消息、零负向断言测试、零 UI（User Interface，用户界面）自动化测试；所有 LLM 调用保持流式；不委托子 Agent；
  - 严格保留工作区既有无关未提交改动（`packages/overlay/**`、`script/video/**`、`specs/artifacts/**`），仅暂存与提交本任务文件，合并 `origin/main` 后自动推送至 `upstream`。
- **已读资料与全仓搜索结论**：
  - 外部权威对标：DeepSeek Harness（`@deepseek-ai/dsh` Cordis 可逆插件组合层、Append-Only Event Log、`CompactionEngine`、PTC Code Mode 动态工具编排）与 OpenAI Codex（`codex-rs` `codex-core` + `codex-protocol` `Submission`/`Event` 双队列、`UnifiedExec` 持久终端与 PTY 读写、Compaction Loop #28925/#57006 根因）；
  - 已读仓库规格与代码：`specs/current/architecture/{02-data,03-control,04-extensions,05-config,06-provider,security-permission,capability-search-runtime}.md`、`specs/records/2026-12/2026-12-{11-harness-step05a-remove-retroactive-tool-context-pruning,12-harness-p0-p1-modernization,12-sol-loop-reliability,13-sota-harness-alignment-refactor,13-sota-harness-alignment-refactoring}.md`、`packages/opencorvus/script/check/{module-topology,architecture-index,control-lease-owners}.ts`、`knip.config.js`、`src/pty/{index,host}.ts`、`src/shell/{background-registry,session-env,process-supervisor,shell}.ts`、`src/tool/{bash,process,external-directory,run-script,run-script-worker,run-script-protocol,registry,tool,execution-surface,execution-mode,surface-resolver}.ts`、`src/capability/routine-tools.ts`、`src/mcp/{index,host-session-runtime}.ts`、`src/session/{compaction,event-log,loop,processor,index,message}.ts`、`src/runtime/{agent-loop,turn-budget,tool-pipeline,subagent-runtime,extension-host}.ts`、`src/plugin/index.ts`、`src/cli/cmd/session.ts`。

---

## 问题深度、根因与横向并发/调度审计

### 1. 终端与 Shell 执行层的进程态断裂与跨项目泄漏（Pillar 1）

- **可观察现象**：
  1. `bash` 每次调用都冷启动全新子进程并在返回前销毁整个进程树：模型执行 `source .venv/bin/activate`、`nvm use`、定义 Shell 函数、`alias`、设置局部变量或 `set -euo pipefail` 后，下一步 `bash` 进程态全部归零；Windows 下频繁冷启动 Git Bash 带来显著跨步延迟。
  2. 仓库虽已具备跨平台 `PtyHost`（`src/pty/host.ts`，支持直接 `@lydell/node-pty` 与 Windows+Bun Node 侧车桥接），但仅服务人类终端面板，Agent 工具层（`bash` + `process`）完全无法申请伪终端（`tty: true`），遇到检查 `isatty()` 的交互式 REPL（Read-Eval-Print Loop，读取-求值-输出循环）或 CLI（Command Line Interface，命令行界面）即因管道块缓冲挂起或报错退出。
  3. `BackgroundProcessRegistry`（`src/shell/background-registry.ts:67-68`）使用模块级全局 `Map` 存储运行中进程，未接入 `createInstanceState`，当项目 `Instance` 释放时不会回收后台存活子进程，形成跨项目进程泄漏。
  4. `tool/bash.ts:420` 与 `tool/external-directory.ts:90` 调用 `Sandbox.resolvePolicy` 时遗漏传入 `permissionMode: effectiveConfig?.permission_mode`，导致 `full_access` 模式下 macOS Seatbelt / Linux Bubblewrap 沙箱仍默认阻断出站网络。
- **横向并发/调度与多项目隔离审计**：
  - **全部入口与权威边界**：普通对话（`executionAuthority.kind === "conversation"`）与 Task/Worker（`executionAuthority.kind === "task"`）均通过同一 `ProcessSupervisor.spawnHostShell` / `spawnTaskShell` 或 `PtyHost.startPrepared` 创建底层进程，严格继承当前 `SandboxPolicy` 与 `assertBuildWriteDirectory` 目录边界。
  - **串并行互斥与污染防护**：`PersistentShellRegistry` 对每个 `(sessionID, shellID)` 维护 FIFO（First-In, First-Out，先进先出）异步互斥队列，禁止同一持久 Shell 上的并发命令交错污染标准输入/输出流；一旦某次命令发生超时（`timeout`）、外部取消（`ctx.abort`）或底层管道 EOF（End of File，文件结束），该持久 Shell 实例立即在 `finally` 中物理销毁进程树、关闭沙箱代理并从注册表摘除，确保后续同 `shell_id` 调用干净重建，绝不复用半死进程。
  - **终态收敛与多项目隔离**：`BackgroundProcessRegistry` 与 `PersistentShellRegistry` 均由 `createInstanceState` 按 `Instance` 物理隔离；`Session.remove` 同步触发两者的 `disposeSession(sessionID)`，`Instance` 释放与 `ExtensionHost` `builtin:shell-runtime` 卸载触发全实例进程与 PTY 清理。

### 2. PTC 静态白名单枷锁与 `coding` 常驻工具缺位（Pillar 2）

- **可观察现象与根因**：
  - `capability/routine-tools.ts` 将 `coding` 会话常驻工具裁剪为 14 个时误把高频核心工程能力 `code_intel`、`memory`、`run_script` 排除在外；
  - `tool/run-script.ts`、`run-script-protocol.ts` 与 `run-script-worker.ts` 在编译期写死 `PTC_TOOL_NAMES` 7 工具常量表，既不能在脚本内调用 `webfetch`/`websearch`/`external_code_search`、`artifact_read`/`artifact_search`、`process(output)`、`delegate_agent(wait)` 等无副作用观察工具，也无法调用通过 `capability_search` 动态激活的只读 MCP 工具（`annotations.readOnlyHint === true`），且缺少 `tools.call(name, args)` 与 `tools.available()` 动态编排原语。
- **安全与单源边界**：
  - 动态化后，`run_script` 绝不放开任何写文件、进程启动或外部副作用工具：内置工具必须通过 `isWorkspaceReadOnlyBuiltin(toolName, effectiveArgs)`（且 `todo` 锁定 `action === "read"`），动态外部工具必须在 `ToolExecutionSurface` 显式标记 `readOnly === true`（来自 MCP `annotations.readOnlyHint === true` 或只读 `ExtensionToolProvider`），并在每次宿主 RPC（Remote Procedure Call，远程过程调用）调用时走完整的 `CapabilityRules`、`Plugin.trigger("tool.execute.before"/"after")` 与 `PermissionAuthority.authorizeAndExecute`。

### 3. 长程会话多块串行压缩阻塞与“压缩失忆循环”（Pillar 3）

- **可观察现象与根因**：
  - `session/compaction.ts:692` 的 `runtimeContext` 缺少对 `selected.head` 中已读文件、已改文件、已跑验证命令结果及当前存活后台进程/持久 Shell/子代理句柄的确定性结构化提取，仅靠 LLM 自由文本摘要容易遗漏细粒度进度锚点，诱发压缩后重复探查已读文件的“Compaction Loop”；
  - `session/compaction.ts:1067-1084` 在 `singlePass.fits === false` 时用单线程 `for` 循环逐块串行调用 `streamChunkFoldSummary`，不仅将挂钟耗时放大 $N$ 倍，还把早期分块摘要反复重压缩 $N-1$ 次造成信息衰减，且 `streamChunkFoldSummary` 传入 `system: []` 未复用已组装的 `systemPrompt`。
- **横向并发与恢复审计**：
  - `extractDeterministicExecutionLedger` 为纯内存确定性聚合，零数据库写入、零副作用；
  - `foldCompactionChunksBounded` 以有界并发度 `3` 并行流式提炼各分块摘要，共享 `input.abort` 实时中断信号并通过 `LLM.stream` 走既有 `Provider` 物理容量槽（`execution_capacity.provider`），不会击穿上游并发配额；任一分块失败立即中止同批在途请求并按既有错误合同将 `compaction` 消息置为 `finish: "error"`，`SessionControl` 状态与重试/恢复契约保持 100% 一致。

### 4. 缺少统一双向 `Op`/`Event` 协议缝与 `ExtensionHost` 浅层包装（Pillar 4）

- **可观察现象与根因**：
  - 调用方驱动会话分散在 `SessionLoop.prompt`、`SessionInbox.enqueue`、`SessionLoop.cancel`、`SessionCompaction.create`、`SubagentRuntime`、`SessionEventLog` 等多处私有接口，缺少类似 `codex-protocol` 的统一双向 `Submission (Op)` → `HarnessEvent` 传输无关协议端口；
  - `ExtensionHost` 虽已支持 `registerToolProvider` 与 `registerService`，但 `ToolRegistry` 完全未消费 `ExtensionHost` 注册的动态 `ToolProvider`，且 `Plugin.loadState` 未按 `RuntimeProfile` 的 `authPlugins` / `jsPlugins` / `declarativeHooks` / `mcp` / `skills` / `eventLog` 门禁组装核心能力。
- **架构与拓扑边界**：
  - `src/runtime/harness-protocol.ts` 严格保持零业务域依赖（加入 `module-topology.ts` 的 `cleanImportEntrypoints` 与 `forbiddenDependencyRules`），并且**完全复用 `SessionEventLog`（`session_event` 表）作为唯一持久化事件源**，不创建任何平行事件表，100% 满足 `check:control-state-redundancy` 与单一事实来源原则；
  - `SessionHarnessDriver` 与 CLI `opencorvus session events` 构成真实生产调用链；`ToolRegistry` 动态合并 `builtInGlobalTools()` 与当前 `Instance` `ExtensionHost` 注册的可执行工具，支持扩展卸载时工具即时可逆撤回。

---

## 分模块文件改动清单

1. **Pillar 1（`UnifiedExec` 持久 Shell、PTY `tty: true`、`BackgroundProcessRegistry` 隔离与沙箱 `permissionMode` 接线）**：
   - `packages/opencorvus/src/shell/background-registry.ts`：迁移至 `createInstanceState` 自动清理，新增 `tty: boolean` 快照字段与 `disposeAll()`；
   - `packages/opencorvus/src/shell/persistent-shell.ts`（新增）：实现按 `Instance` 与 `(sessionID, shellID)` 隔离的 `PersistentShellRegistry`（持久 POSIX Shell 进程池、防碰撞完成哨兵、函数/别名/虚拟环境/`$PWD` 原生保持、互斥串行锁、超时/中止安全驱逐）；
   - `packages/opencorvus/src/tool/bash.ts` & `packages/opencorvus/src/tool/bash.txt`：接入 `shell_id`、`reset_shell`、`tty`、`cols`、`rows`，打通 `PtyHost` 前景/`yield_time_ms`/`background` 三态生命周期，并向 `Sandbox.resolvePolicy` 传入 `permissionMode: effectiveConfig?.permission_mode`；
   - `packages/opencorvus/src/tool/external-directory.ts`：向 `Sandbox.resolvePolicy` 传入 `permissionMode: cfg?.permission_mode`；
   - `packages/opencorvus/src/tool/process.ts`：在进程列表与读写状态头中展示 `tty` 模式标识；
   - `packages/opencorvus/src/session/index.ts`：在 `Session.remove` 中同步调用 `PersistentShellRegistry.disposeSession(sessionID)`。
2. **Pillar 2（动态表面驱动 PTC Code Mode v2 与 17 工具 `coding` 常驻面）**：
   - `packages/opencorvus/src/capability/routine-tools.ts`：将 `code_intel`、`memory`、`run_script` 纳入 `CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS`；
   - `packages/opencorvus/src/mcp/index.ts`：`ToolAuthorityBinding` 记录 `readOnlyHint: boolean`；
   - `packages/opencorvus/src/tool/execution-surface.ts` & `packages/opencorvus/src/tool/surface-resolver.ts`：通过 `WeakMap` 在 `ToolExecutionSurface` 上绑定已激活只读动态工具（`readOnlyHint === true` 的 MCP 工具与只读扩展工具）桥接器；
   - `packages/opencorvus/src/tool/run-script-protocol.ts`、`packages/opencorvus/src/tool/run-script-worker.ts`、`packages/opencorvus/src/tool/run-script.ts`：实现动态工具清单注入、`tools.available()`、`tools.call(name, args)` 与全表面只读内置 + 只读 MCP/扩展工具安全桥接。
3. **Pillar 3（Compaction Engine v2 确定性执行台账与有界并行 Map-Reduce）**：
   - `packages/opencorvus/src/session/compaction.ts`：新增 `extractDeterministicExecutionLedger` 注入 `<deterministic-execution-ledger>`，新增 `foldCompactionChunksBounded` 替换串行分块循环，并在 `TestHooks` 导出以便正向契约验证。
4. **Pillar 4（`HarnessProtocol` 双向 `Op`/`Event` 协议缝与 Cordis 级 `ExtensionHost` 组装）**：
   - `packages/opencorvus/src/runtime/harness-protocol.ts`（新增）& `packages/opencorvus/script/check/module-topology.ts`：定义 `HarnessOp`、`HarnessSubmission`、`HarnessEvent`、`HarnessPort` 与游标可恢复 `createHarnessEventStream`，并纳入模块拓扑洁净入口与禁依赖规则；
   - `packages/opencorvus/src/session/harness-driver.ts`（新增）& `packages/opencorvus/src/cli/cmd/session.ts`：实现 `SessionHarnessDriver` 与 `opencorvus session events <sessionID>` 子命令；
   - `packages/opencorvus/src/runtime/extension-host.ts`、`packages/opencorvus/src/tool/registry.ts`、`packages/opencorvus/src/plugin/index.ts`：支持 `ExtensionToolProvider` 动态可执行工具挂载与 LIFO 可逆卸载，严格兑现 `RuntimeProfile` 特性开关并挂载核心运行时扩展描述符；
   - 同步更新 `specs/current/architecture/02-data.md`、`specs/current/architecture/04-extensions.md`、`specs/current/architecture/05-config.md`、`specs/current/architecture/security-permission.md`。

---

## 验证计划

1. 新增聚焦正向契约测试套件 `packages/opencorvus/test/sota-harness-deep-overhaul.test.ts`（并同步更新 `test/harness-p0-p1-modernization.test.ts` 的常驻工具集断言），覆盖：
   - **Pillar 1**：`PersistentShellRegistry` + `BashTool(shell_id)` 跨轮次原生保留 Shell 函数、未导出局部变量、`export`/`unset` 与 `cd` 工作目录，`reset_shell: true` 及超时/取消后的干净进程重建；`BashTool(tty: true)` 真实分配 PTY（前景运行与 `yield_time_ms` 转后台经 `ProcessTool` 交互读写/停止）；`BackgroundProcessRegistry` 在 `Instance` 释放时自动终止孤儿后台进程；`full_access` 下 `BashTool` / `external-directory` 沙箱策略网络对齐；
   - **Pillar 2**：`coding` 默认常驻 17 个核心工具（含 `code_intel`、`memory`、`run_script`）；`RunScriptTool` 动态 `tools.available()`、`tools.call()`、跨 `webfetch`（真实本地 HTTP 服务）/ `process(list|output)` / 动态只读 MCP/扩展工具（`readOnly: true`）并发编排成功，且严格拦截写操作与非只读工具；
   - **Pillar 3**：`SessionCompaction` `extractDeterministicExecutionLedger` 精确提取已读/已改文件、命令退出码、活跃后台进程与持久 Shell 状态；超大历史多块 `foldCompactionChunksBounded` 有界并行流式折叠并生成有效压缩检查点；
   - **Pillar 4**：`SessionHarnessDriver` 通过 `HarnessOp`（`user_turn`、`steer`、`compact`、`subagent`、`fork`、`interrupt`）驱动会话并通过游标可恢复 `HarnessEvent` 流按单调 `seq` 完整回放与实时订阅事件；`ExtensionHost` 动态注册含可执行 `Tool.Info` 的 `ExtensionToolProvider` 后立即可被 `ToolRegistry` 物化与调用，`unregister` 后干净可逆卸载，且 `RuntimeProfile` 特性开关精确控制扩展挂载。
2. 回归全部相关测试套件并执行全仓静态与架构门禁：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology -- --index`
   - `bun run check:database-migrations`
   - `bun run check:control-state-redundancy`
   - `bun run check:control-lease-owners`
   - `bun run check:architecture-index`
   - `bun run check:expert-squad-topology`
   - `bun run check:expert-squad-capabilities`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:dead-code`
