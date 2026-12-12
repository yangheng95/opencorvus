# 对标 SOTA Harness 深度补齐重构方案（批量多文件 `read`/`glob`、动态能力 64 槽位预算治理、沙箱网络与权限模式对齐、Shell `unset`/`trap` 状态保真及 `cli-minimal`/`ExtensionHost` 恢复闭环）

> 日期：2026-12-13
> 范围：`packages/opencorvus/src/{tool,cli,acp,capability,sandbox,shell,project,plugin}`、`packages/opencorvus/test/sota-harness-batch-sandbox-profile.test.ts` 与 `specs/current/architecture/05-config.md`

## Recall

- **用户原始要求**：
  1. 相比于流行的 DeepSeek Harness（`dsh`）、OpenAI Codex（`codex-core` / `codex-protocol`）与 Claude Code 等 SOTA（State of the Art，当前业界前沿水平）Agent Harness（智能体运行时底座），系统识别当前 OpenCorvus Harness 中奇怪、不符合直觉、需要改进的逻辑；
  2. 明确下达重构指令：**“调查sota harness对齐，进行重构”** / **“好的，开始重构修复问题”**。
- **工作区并行协调与范围边界**：
  - `git status --short` 检测到工作区存在并行重构任务 [2026-12-13-sota-harness-alignment-refactoring.md](2026-12-13-sota-harness-alignment-refactoring.md)（正在修改 `session/{system,index,prompt-assembler,llm,loop,event-log}.ts`、`runtime/{agent-loop,subagent-runtime}.ts`、`tool/{delegate-agent,bash,edit,run-script,surface-resolver}.ts`、`capability/routine-tools.ts`、`permission/invocation.ts`）。
  - 严格遵守 `AGENTS.md` 第六节（只修改本任务文件、零覆盖并行未提交改动），本方案聚焦该并行方案**未覆盖且完全正交**的 4 组高价值 SOTA Harness 根因缺陷，所有目标文件与并行任务 100% 物理无交集。
- **验收指标**：
  1. **Wave 1 — 批量多目标探索原语（`ReadTool` `files[]` & `GlobTool` `patterns[]`）与 ACP（Agent Client Protocol，智能体客户端协议）多块编辑 Diff 投影**：
     - 升级 [tool/read.ts](../../../packages/opencorvus/src/tool/read.ts) 与 [tool/read.txt](../../../packages/opencorvus/src/tool/read.txt)：在 100% 保留单路径 `filePath` 全部文本/目录/二进制附件/Office 快照与 `ReadToolResultFacts` 契约的同时，新增可选 `files?: Array<string | { filePath: string; offset?: number; column?: number; limit?: number }>`（单次 1~16 个项目内目标）。
       - 安全边界：批量 `files` 模式逐项解析 `realpath`（含缺失子路径的祖先 `realpath`）并强制校验位于当前 `Instance.directory` / `Instance.worktree` 工作区内；任何工作区外路径显式报错要求走单文件 `filePath` 以触发 `PermissionAuthority` 外部读取审批，杜绝软链或数组绕过。
       - 状态与预算闭环：按共享 50 KB / 2,000 行总预算为批量内各文件公平分配窗口（为截断文件保留精确 `offset`/`limit` 续读游标），对每个成功读取的文本文件记录 `FileTime.read(ctx.sessionID, filepath, bytes)`（使后续 `edit` 无需二次重读即可通过版本校验），汇总嵌套 `InstructionPrompt.resolve` 指令与去重 `fileSource` 引用。
     - 升级 [tool/glob.ts](../../../packages/opencorvus/src/tool/glob.ts) 与 [tool/glob.txt](../../../packages/opencorvus/src/tool/glob.txt)：在保留单 `pattern` 兼容的同时新增 `patterns?: string[]`（单次 1~16 个模式），直接传入 `Ripgrep.filesForHost` / `Ripgrep.filesForTask` 的原生 `glob: string[]` 数组单趟匹配并按修改时间倒序汇总，保留 `assertExternalDirectory` 校验。
     - 更新 [cli/cmd/run.ts](../../../packages/opencorvus/src/cli/cmd/run.ts) 适配批量 `read` / `glob` 终端标题渲染；更新 [acp/agent.ts](../../../packages/opencorvus/src/acp/agent.ts)（两处 `kind === "edit"` 分支）优先投影已完成 `filediff.before` / `filediff.after`，并在未完成态支持从多块 `edits[]` 聚合预览文本。
  2. **Wave 2 — Token 预算主导的动态能力容量（解除 `CAPABILITY_REVEAL_MAX_ACTIVE_REFS = 10` 过早死锁）**：
     - 更新 [capability/reveal-receipt.ts](../../../packages/opencorvus/src/capability/reveal-receipt.ts)：将 `CAPABILITY_REVEAL_MAX_ACTIVE_REFS` 从 `10` 提升至 `64`，保留 `CAPABILITY_REVEAL_MAX_ACTIVE_CHARS = 32_000` 与 `CAPABILITY_REVEAL_MAX_ACTIVE_TOKENS = 8_000` 作为归一化工具定义负载硬上限，保持单调追加顺序与 KV Cache（Key-Value Cache，键值缓存）前缀稳定性，根除多 MCP（Model Context Protocol，模型上下文协议）工作区两次 `capability_search` 即锁死的反直觉上限。
  3. **Wave 3 — OS（Operating System，操作系统）沙箱网络策略联动 `permission_mode` 与 Shell 会话 `unset` / 用户 `EXIT` Trap 状态保真**：
     - 更新 [sandbox/index.ts](../../../packages/opencorvus/src/sandbox/index.ts)：为 `Sandbox.resolvePolicy` 增加可选 `permissionMode?: "full_access" | "ask"`。优先级：① `OPENCORVUS_SANDBOX_NETWORK` 环境变量最高；② `config.sandbox.allow_network` 显式配置次之；③ 配置非空 `allowed_domains` 时默认 `allowNetwork: false` 以强制经由域名白名单代理出网；④ 均未显式配置时，`permissionMode === "full_access"` 默认 `allowNetwork: true`（同时完整保留 macOS Seatbelt / Linux Bubblewrap 的 `workspace-write` 文件系统写隔离及 `.git/hooks`、`.opencorvus`、`~/.ssh`、`~/.aws`、`~/.gnupg` 敏感路径遮蔽），`permissionMode === "ask"` 或省略时保持 fail-closed `allowNetwork: false`。
     - 更新 [shell/session-env.ts](../../../packages/opencorvus/src/shell/session-env.ts)：
       - 修复“僵尸环境变量复活”缺陷：`extractAndApply` 对照已持久化的会话变量集合与本次 `env -0` 实际观测键集，精确识别命令中执行的 `unset VAR` 并在 `update` 中同步移除；
       - 修复用户 `trap '...' EXIT` 覆盖状态捕获缺陷：在 Bash / Zsh 下通过 `builtin trap` 垫片串联用户自定义 `EXIT` 清理逻辑与 `__oc_state_capture`，既执行用户清理脚本并保留原始退出码 `$__oc_rc`，又不丢失 `CWD` 与导出环境变量捕获。
  4. **Wave 4 — `cli-minimal` 运行态恢复闭环与 `ExtensionHost` 核心工具提供方挂载**：
     - 修复 [project/bootstrap.ts](../../../packages/opencorvus/src/project/bootstrap.ts)：在 `!profile.features.taskControlPlane`（`cli-minimal`）分支按需动态导入 `../bus` 与 `@/permission/authority`，执行 `Bus.resumeDurablePublications()` 与 `PermissionAuthority.reconcileInterruptedAttempts()`，确保轻量 CLI（Command-Line Interface，命令行界面）模式具备持久化事件冲刷与中断权限租约收敛能力，同时零启动 Studio 后台守护服务。
     - 更新 [plugin/index.ts](../../../packages/opencorvus/src/plugin/index.ts)：当 `host.profile.features.coreTools` 启用时，向 `ExtensionHost` 注册 `builtin:tool-registry`（调用 `ctx.registerToolProvider`），使 `ExtensionHost.listToolProviders()` 拥有真实生产挂载并随 `ExtensionHost.dispose()` LIFO（Last-In, First-Out，后进先出）可逆回收；同步更新 [05-config.md](../../current/architecture/05-config.md)。
  5. **聚焦正向契约测试与全仓门禁**：新增 `packages/opencorvus/test/sota-harness-batch-sandbox-profile.test.ts` 覆盖 Wave 1–4 全部正向契约，回归关联测试并通过类型检查、模块拓扑、数据库迁移、架构索引、路由、文档与死代码门禁。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源，零静默 fallback（后备路径）、零伪消息；所有 LLM（Large Language Model，大语言模型）交互保持流式；
  - 仅编写聚焦正向契约测试，禁止负向断言测试与任何 UI（User Interface，用户界面）自动化测试；
  - 不委托子 Agent；严格保留并行任务未提交改动，提交时仅精确暂存本任务文件并在合并远端后自动推送到 `upstream`。
- **已读资料与全仓搜索结论**：
  - 已读外部权威资料：OpenAI Codex (`codex-core` 工具与沙箱架构)、DeepSeek Harness (`dsh` Cordis 可逆插件与工具编排)、Claude Code（多目标探索与大规模 MCP 加载）；
  - 已读架构与近期方案：`specs/current/architecture/{03-control,04-extensions,05-config,06-provider,capability-search-runtime,project-memory,security-permission}.md`、`specs/records/2026-12/{2026-12-12-harness-p0-p1-modernization,2026-12-13-project-memory-banner-conversation-placement,2026-12-13-sota-harness-alignment-refactoring}.md`；
  - 已读源码与测试：`tool/{read,glob,external-directory}.ts`、`cli/cmd/run.ts`、`acp/agent.ts`、`capability/{reveal-receipt,reveal-owner}.ts`、`sandbox/index.ts`、`shell/session-env.ts`、`project/bootstrap.ts`、`plugin/index.ts`、`runtime/extension-host.ts`、`permission/invocation.ts`、`test/{os-sandbox,tool-argument-types,capability/reveal-receipt,runtime/extension-host}.test.ts`。

---

## 问题深度、根因与横向并发/安全审计

### 1. 批量多目标只读探索与权限边界横向审计（Wave 1）
- **可观察现象**：在 OpenAI / Azure 单步单直接调用策略或大规模代码库调查下，`read` 每次只能读 1 个文件、`glob` 每次只能跑 1 个模式，读取 6 个关联源文件与匹配 3 组目录结构需 9 轮串行模型往返；同时 `prompt-assembler.ts` 明确告知模型 *"A tool may still perform multiple operations internally when its contract supports that"*，但核心探索工具本身缺少内部批量入口。此外 ACP 编辑器集成在多块 `edits[]` 下无法预览变更文本。
- **安全与并发根因审计**：
  - `permission/invocation.ts:340-349` 的 `externalReadEffect` 仅读取单路径 `input.filePath` / `input.path` 触发 `ask` 模式外部目录读取审批。因此 `ReadTool` 的批量 `files[]` 必须在工具入口对每个解析后的物理路径（经祖先 `realpath` 消解软链）强制校验归属当前工作区（`Instance.directory` 或 `Instance.worktree`）；一旦包含工作区外路径，立即拒绝并指引模型改用单文件 `filePath` 走正式权限审批，确保零权限绕过。
  - 批量内每个文本文件必须同样执行 `FileTime.read(ctx.sessionID, filepath, bytes)`，保证随后对该文件的 `EditTool` `FileTime.assert` 一致通过。
  - `GlobTool` 的 `patterns[]` 共享同一个 `search` 根目录，继续完整经过 `externalReadEffect("glob", { path })` 与 `assertExternalDirectory(ctx, search, { kind: "directory" })`，单次调用底层 Ripgrep 多 `--glob` 参数，零权限差异且显著降低子进程开销。

### 2. 动态能力激活上限与 KV Cache 前缀审计（Wave 2）
- **根因**：`reveal-receipt.ts:13` 的 `CAPABILITY_REVEAL_MAX_ACTIVE_REFS = 10` 过小，两次默认 `auto_reveal` 搜索（每次至多 5 项）即填满上限；而真正的上下文体积风险已由 `CAPABILITY_REVEAL_MAX_ACTIVE_CHARS = 32_000` 与 `CAPABILITY_REVEAL_MAX_ACTIVE_TOKENS = 8_000` 严格兜底。提升至 `64` 不改变 `schema_version: 3` 结构与激活顺序单调追加逻辑，历史持久化回执（`<= 10`）100% 向前兼容。

### 3. 沙箱网络策略与 Shell 会话状态审计（Wave 3）
- **根因**：
  - `Sandbox.resolvePolicy` 未接收 `permissionMode`，导致 `full_access` 在 macOS / Linux 下默认禁网而 Windows 完全放通；引入可选 `permissionMode` 后，显式配置与 `allowed_domains` 代理策略保持最高优先级，未配置时 `full_access` 放行网络并继续强制内核级文件写边界与敏感凭据遮蔽，`ask` 模式继续默认禁网。
  - `ShellSessionState.extractAndApply` 只扫描 `env -0` 中出现的增量键值，`update` 以 `{ ...existing.env }` 为基底合并，导致前序步骤持久化的变量在后续步骤 `unset` 后无法清除；且 Bash / Zsh 下用户命令设置 `trap '...' EXIT` 会直接顶掉 `__oc_state_capture`。通过对比 `existing.env` 与 `observedKeys` 生成 `unsetKeys` 并在 Bash / Zsh 下使用 `builtin trap` 串联用户 `EXIT` 钩子，彻底消除两类静默失真。

### 4. `cli-minimal` 恢复闭环与 `ExtensionHost` 对称挂载审计（Wave 4）
- **根因**：`project/bootstrap.ts:59-63` 在 `cli-minimal` 分支过早 `return`，遗漏持久化 Bus 事件恢复与中断权限尝试收敛；`plugin/index.ts` 未在 `coreTools` 开启时登记 `ExtensionHost` Tool Provider。补齐这两处仅涉及核心 `Bus`、`PermissionAuthority` 与轻量元数据提供方注册，不拉起任何 Studio 级守护轮询或文件监听。

### 5. 明确排除项
- **`ProjectMemoryOrganizer` 模型选择**：遵守 `06-provider.md:449`、`project-memory.md:499` 与 `2026-12-13-project-memory-banner-conversation-placement.md` 单一顶层模型契约，不添加隐式回退。
- **并行任务在改文件**：不触碰并行方案正在修改的所有源码、测试与架构章节文件。

---

## 分波次改动清单

1. **Wave 1**：`packages/opencorvus/src/tool/read.ts`、`packages/opencorvus/src/tool/read.txt`、`packages/opencorvus/src/tool/glob.ts`、`packages/opencorvus/src/tool/glob.txt`、`packages/opencorvus/src/cli/cmd/run.ts`、`packages/opencorvus/src/acp/agent.ts`。
2. **Wave 2**：`packages/opencorvus/src/capability/reveal-receipt.ts`。
3. **Wave 3**：`packages/opencorvus/src/sandbox/index.ts`、`packages/opencorvus/src/shell/session-env.ts`。
4. **Wave 4**：`packages/opencorvus/src/project/bootstrap.ts`、`packages/opencorvus/src/plugin/index.ts`、`specs/current/architecture/05-config.md`、`packages/opencorvus/test/sota-harness-batch-sandbox-profile.test.ts`。

---

## 验证计划

1. 运行聚焦正向契约测试：
   - `bun test --cwd packages/opencorvus --timeout 60000 test/sota-harness-batch-sandbox-profile.test.ts test/tool-argument-types.test.ts test/tool/observed-file-revision.test.ts test/os-sandbox.test.ts test/capability/reveal-receipt.test.ts test/capability/reveal-owner.test.ts test/runtime/extension-host.test.ts`
2. 运行全仓静态与架构门禁：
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
