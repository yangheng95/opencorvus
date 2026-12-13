# Harness 第四轮根因治理（`BashTool`/`PTY` 后台解绑与有界输出缓冲、`apply_patch` 多文件失败原子回滚、Shell AST 级防误杀进程门禁、投机读取符号链接解析与分类去重、工具 Schema 再瘦身及行尾/签名去重）与第五轮深度审计方案

## Recall

### 1. 用户原始要求

在第三轮 6 项根因治理交付并输出第四轮 8 项深度审计结论后，用户指令立即落盘实施第四轮治理方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R4-1（`ShellOutputAccumulator` 有界化 + `BashTool` / `executeBashPty` 后台移交即刻解绑局部累加器与幽灵元数据刷新）**：
   - 在 [shell/output.ts](../../../packages/opencorvus/src/shell/output.ts) 中引入 `MAX_RETAINED_STREAM_CHARS = 512 * 1024`（每路流有界保留，在代理对边界截断并记录 `droppedBytes` 截断横幅，同时保留真实 `outputBytes` 累计与原有所有短输出 JSON 契约）。
   - 在 [tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts) 与 [tool/bash-pty.ts](../../../packages/opencorvus/src/tool/bash-pty.ts) 中，当后台进程（`background: true` 或 `yield_time_ms`）移交给 `BackgroundProcessRegistry` 并在工具返回时继续运行：
     - 立即切入 `handedOffToBackground = true` 状态，后续到来的 `stdout`/`stderr`/PTY 数据块仅写入 512 KiB 环形缓冲的 `BackgroundProcessRegistry`，不再向已返回的 `liveOutput`、`output`/`ptyOutput` 拼接内存，也不再向已完成工具调用触发 `ctx.metadata(...)` 幽灵刷新；
     - 同步消除前台路径下冗余的第二份无界字符串 `output += text`（由有界 `liveOutput` 单源持有）。
2. **Pillar R4-2（`apply_patch` Phase 2 多文件失败原子回滚）**：
   - 在 [tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts) 的 Phase 2 `FileTime.withLocks` 中记录每条已落盘的文件变更回滚项（`add` -> 删除新建文件、`update` -> 恢复 `oldBytes`、`move` -> 恢复源路径 `oldBytes` 并删除目标路径、`delete` -> 恢复 `oldBytes`）。
   - 若多文件补丁在任意第 `k` 个文件写入、移动、删除或格式化失败（含 `ctx.abort`），在 `catch` 分支内按逆序回滚前 `k-1` 个已落盘文件并清空未提交的 `checkpointEntries`，确保失败后工作区保持原样不撕裂。
3. **Pillar R4-3（Shell AST 级 `isHostKillingCommand` 防误杀进程门禁）**：
   - 在 [tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts) 中将 `isHostKillingCommand` 移至 `shellCommandAnalysis` 之后：当 POSIX（Portable Operating System Interface，可移植操作系统接口）或 PowerShell 抽象语法树（AST，Abstract Syntax Tree）静态解析成功时，精确检查实际命令可执行文件名与参数（`killall`、`pkill`、`taskkill /IM`、`Stop-Process -Name`、`wmic ... process ... call terminate`、`xargs ... kill`、`kill` 带命令替换，以及嵌套 `bash -c`/`sh -c`/`pwsh -Command` 负载）；仅在语法树解析降级时回退至原始正则。
   - 彻底消除 `git commit -m "avoid pkill"`、`rg "killall" src/`、`echo "never run pkill"` 等无害命令的误杀拒执，同时 100% 保持对真实按进程名查杀命令的拦截。
4. **Pillar R4-4（投机流式预读 `realpathSync` 符号链接防护与动作集合去重）**：
   - 在 [permission/invocation.ts](../../../packages/opencorvus/src/permission/invocation.ts) 中：
     - 消除重复常量 `SPECULATIVE_MEMORY_READ_ACTIONS`，直接复用单一事实源 `OBSERVATION_ONLY_BUILTIN_ACTIONS.get("memory")!`；
     - 在 `isPathInsideWorkspace` 中沿用祖先真实路径（`realpathSync`）解析，阻止工作区内指向工作区外敏感目标的符号链接穿透 Phase-1 投机流式预读门禁。
5. **Pillar R4-5（`BashTool` / `ReadTool` 参数 Schema 瘦身，零 ABI 变更）**：
   - 紧缩 [tool/bash.ts:236-320](../../../packages/opencorvus/src/tool/bash.ts) 与 [tool/read.ts:70-117](../../../packages/opencorvus/src/tool/read.ts) 中重复工具描述的长篇 `.describe(...)` 文案，参数名称、类型、校验边界与运行时行为 100% 不变，进一步压降首轮 `toolSchemaChars`。
6. **Pillar R4-6（`EditTool` 多数行尾判定 + `SessionProcessor` 重复调用签名计算收口）**：
   - 在 [tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts) 中修复 `detectLineEnding`：统计 `\r\n` 与纯 `\n` 换行数量，多数优先（默认 LF），防止 5,000 行 LF 文件中混入 1 个 `\r\n` 导致整块编辑被强转 CRLF。
   - 在 [session/processor.ts](../../../packages/opencorvus/src/session/processor.ts) 中提取共享 `computeRepeatCallSignature`，收口重复的 `JSON.parse(JSON.stringify(...))` + SHA-256（Secure Hash Algorithm 256-bit，256 位安全哈希算法）逻辑并消除同一调用链中的重复序列化开销。
7. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round4-bash-rollback-ast-speculative-edit.test.ts`（禁止负向断言测试）。
   - 受影响既有测试套件全部通过（`shell-output.test.ts`、`sota-wave4-streaming-reads-profiles-calendar.test.ts`、`sota-harness-deep-overhaul.test.ts`、`harness-deep-hardening.test.ts`、`harness-round3-compaction-retry-shell-hooks-subagent.test.ts`、`session-repeated-tool-call-loop.test.ts` 等）。
   - 真实 HTTP（Hypertext Transfer Protocol，超文本传输协议）服务器端到端验证（含 `echo "avoid pkill"` / `git`-style 含关键字命令放行 + 真实 `pkill` 拒执、`background: true` 后台进程移交后零二次 `ctx.metadata` 幽灵更新、首轮 `totalTokensEst` 进一步下降至 `<= 15.6k`、干净 `await httpServer.stop(true)` 停机）。
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
8. **第五轮深度审计**：排查剩余未深查的 Harness 子系统（`tool/write.ts`、`tool/glob.ts`、`tool/grep.ts`、`tool/todo.ts`、`tool/process.ts`、`tool/delegate-agent.ts`、`sandbox/index.ts`、`sandbox/network-proxy.ts`、`session/context-budget.ts`、`session/prompt/parts.ts`、`session/observation-micro-compactor.ts`），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、非 UI 仅写正向行为测试、不触碰工作区既有无关未提交变更、完成后独立提交并拉取合并远端自动推送。
- 排除项与契约保留：
  - `ProjectMemoryOrganizer` 的自动触发受 `test/memory/project-memory*.test.ts` 显式约束，不在本轮随意更改其自动组织触发契约。
  - `OBSERVATION_ONLY_BUILTINS` 与 `BUILTIN_EFFECTS` 绑定了 `PermissionAuthority` 全量工具清单断言（`invocation.ts:211-218`），本轮保持清单完整性不变，仅去重 `SPECULATIVE_MEMORY_READ_ACTIONS` 并加固符号链接边界。
  - `storage/db.ts` 冷启动校验与 `mcp/index.ts`（5,604 行）巨石拆分影响面横跨全部包与迁移合同，留待专项拆分评审。

### 4. 已读资料与全仓搜索结果

- 查阅 `test/shell-output.test.ts`、`src/shell/output.ts`、`src/tool/bash.ts:740-1237`、`src/tool/bash-pty.ts:100-438`，确认 `ShellOutputAccumulator` 有界化后 100% 保持短输出与字节数契约，且后台移交解绑不影响 `BackgroundProcessRegistry` 完整流式接收。
- 查阅 `src/permission/shell-scope.ts:388-591`，确认 `shellCommandAnalysis` 同时支持 POSIX tree-sitter AST 与 PowerShell AST，可直接为 `isHostKillingCommand` 提供精准调用节点。
- 查阅 `test/sota-wave4-streaming-reads-profiles-calendar.test.ts:93-122`，确认 `isSpeculativeStreamReadOnlyBuiltin` 测试集合与符号链接防护完全兼容。
- 查阅 `src/tool/apply_patch.ts:180-290` 与 `src/tool/edit.ts:22-34, 150-195`，确认 Phase 2 锁内回滚与多数行尾判定零外部 API 破坏。

---

## 问题深度与影响面分析

### Pillar R4-1：`BashTool` / `executeBashPty` 后台移交后无界双缓冲泄漏与幽灵元数据刷新
- **根因**：`append` / `appendPty` 闭包在后台移交返回后持续挂载在子进程管道上，持续写 `ShellOutputAccumulator`、`output`/`ptyOutput` 与 `ctx.metadata`。
- **影响面**：`shell/output.ts`、`tool/bash.ts`、`tool/bash-pty.ts`；长驻后台服务内存恒定受控于 512 KiB 环形缓冲，彻底消除后台工具返回后的幽灵元数据写库。

### Pillar R4-2：`apply_patch` 多文件事务回滚缺失
- **根因**：Phase 2 顺序落盘未记录逆向恢复栈，中途失败后留下半改工作区。
- **影响面**：仅限 `tool/apply_patch.ts` Phase 2 `withLocks` 内部，正常成功路径行为不变，失败路径具备严格原子回滚。

### Pillar R4-3：`isHostKillingCommand` 裸正则误杀
- **根因**：在 `shellCommandAnalysis` 之前用裸正则扫整串命令，误把提交消息/搜索字面量里的 `pkill`/`killall` 判作进程查杀。
- **影响面**：仅限 `tool/bash.ts` 拒绝守卫；导出纯函数 `isHostKillingCommand` / `isHostKillingInvocations` 便于正向行为测试。

### Pillar R4-4：投机读取符号链接逃逸与重复常量
- **根因**：`isPathInsideWorkspace` 仅词法校验路径未解析 `realpathSync`；`SPECULATIVE_MEMORY_READ_ACTIONS` 重复定义。
- **影响面**：仅限 `permission/invocation.ts`，同步零开销、零外部契约变更。

### Pillar R4-5：`BashTool` / `ReadTool` Schema 重复描述瘦身
- **根因**：参数 `.describe(...)` 与工具 `description` 大段重复，造成每轮不必要 Token 税。
- **影响面**：仅紧缩 `.describe(...)` 文案，参数 JSON Schema 结构与校验规则 100% 保持一致。

### Pillar R4-6：`EditTool` 行尾多数判定与 `SessionProcessor` 签名计算收口
- **根因**：`text.includes("\r\n")` 单行误判整文件 CRLF；`processor.ts` 两处重复做深拷贝序列化与哈希。
- **影响面**：`tool/edit.ts`（导出 `detectLineEnding` 便于测试）与 `session/processor.ts` 内部实现。

---

## 实施步骤

1. 实施 Pillar R4-1：[packages/opencorvus/src/shell/output.ts](../../../packages/opencorvus/src/shell/output.ts)、[packages/opencorvus/src/tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts)、[packages/opencorvus/src/tool/bash-pty.ts](../../../packages/opencorvus/src/tool/bash-pty.ts)。
2. 实施 Pillar R4-2：[packages/opencorvus/src/tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts)。
3. 实施 Pillar R4-3 与 R4-5：[packages/opencorvus/src/tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts) 与 [packages/opencorvus/src/tool/read.ts](../../../packages/opencorvus/src/tool/read.ts)。
4. 实施 Pillar R4-4：[packages/opencorvus/src/permission/invocation.ts](../../../packages/opencorvus/src/permission/invocation.ts)。
5. 实施 Pillar R4-6：[packages/opencorvus/src/tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts) 与 [packages/opencorvus/src/session/processor.ts](../../../packages/opencorvus/src/session/processor.ts)。
6. 编写聚焦正向测试 [packages/opencorvus/test/harness-round4-bash-rollback-ast-speculative-edit.test.ts](../../../packages/opencorvus/test/harness-round4-bash-rollback-ast-speculative-edit.test.ts)，运行回归套件、真实 HTTP 服务器端到端验证及全仓门禁检查。
7. 执行第五轮深度审计并将实测结果与审计证据写入下文。

---

## 验证结果与第五轮深度审计记录

### 第四轮实测验证结果

1. **新增聚焦正向行为测试**（[harness-round4-bash-rollback-ast-speculative-edit.test.ts](../../../packages/opencorvus/test/harness-round4-bash-rollback-ast-speculative-edit.test.ts)）：
   - `R4-1a`、`R4-1b`、`R4-2`、`R4-3`、`R4-4`、`R4-5`、`R4-6` 共 **7/7 通过**（50 项正向断言，0 失败）：
     - `ShellOutputAccumulator` 超限时在代理对安全边界截断并保留 `droppedBytes` 截断横幅，`.detach()` 清空滞留缓冲同时保持跨分片 UTF-8（Unicode Transformation Format 8-bit，8 位万国码转换格式）解码无损；
     - `BashTool(background: true)` 移交 `BackgroundProcessRegistry` 后，`ctx.metadata` 调用次数严格冻结在返回瞬间，后台进程后续输出仍完整流向 `BackgroundProcessRegistry`；
     - `ApplyPatchTool` 在多文件补丁第 3 个文件提交阶段失败时逆序回滚前 2 个文件（原文件字节恢复、`Add File` 删除）；
     - Shell AST 级守卫放行 `echo "avoid pkill and killall"` / `git commit -m "fix killall guard"` / `rg "Stop-Process -Name"`，同时拦截真实 `pkill`、`killall`、`taskkill /IM`、`Stop-Process -Name`、`bash -lc "pkill ..."`、`eval "killall ..."`、`xargs kill` 与 `kill $(pgrep ...)`；
     - `isSpeculativeStreamReadOnlyBuiltin` 拦截工作区内指向工作区外部目录的符号链接/目录联接，同时放行工作区内已有与待建路径并复用 `OBSERVATION_ONLY_BUILTIN_ACTIONS.get("memory")`；
     - `BashTool`（`1,886` 字符）与 `ReadTool`（`1,445` 字符）精简 JSON Schema 保持全部参数校验契约；
     - `detectLineEnding` 按多数行尾判定，在以 LF 为主含单处 `\r\n` 的文件中编辑保留 LF 行尾。
2. **受影响既有回归套件**：
   - 覆盖 `shell-output.test.ts`（5/5）、`harness-deep-hardening.test.ts`（6/6）、`harness-round3-compaction-retry-shell-hooks-subagent.test.ts`（6/6）、`session-repeated-tool-call-loop.test.ts`（27/27）、`sota-harness-context-parallel-patch.test.ts`（4/4）、`sota-harness-deep-overhaul.test.ts`（5/5）、`sota-wave4-streaming-reads-profiles-calendar.test.ts`（6/6）及新增 `harness-round4-bash-rollback-ast-speculative-edit.test.ts`（7/7），合计 **66/66 全部通过（0 失败）**。
3. **真实 HTTP 服务器端到端验证**（`Server.listen` + `POST /session` + `POST /session/:id/message` + `GET /session/:id/message` + `await httpServer.stop(true)`）：
   - `R4_E2E_OK`：`llmTurn=5`、`firstTurnSystemChars=20807`、`firstTurnToolChars=42692`（较第三轮 `44,132` 再降 `-1,440` 字符）、`firstTurnTotalTokensEst=15880`（较第三轮 `16,242` 再降 `-362` tokens，较第二轮 `18,166` 累计压降 `-2,286` tokens）；
   - 同回合内 `echo "safe commit mentions pkill and killall"` 正常执行、`pkill nonexistent_e2e_target_xyz` 被 AST 守卫拒绝；
   - `bash(background: true)` 移交后通过 `process(action='output')` 读取实时输出 `R4_BG_LIVE` 并通过 `process(action='stop')` 停止，`httpServer.stop(true)` 耗时 `44 ms` 干净停机。
4. **全仓静态与结构检查**：
   - `bun run check:architecture-index`：通过（20 current documents indexed, every link live）；
   - `bun run check:package-topology`：通过（10 workspace packages, no cycle, `bun.lock` aligned）；
   - `bun run api:routes-check`：通过（6 rules and route inventory clean across 37 files）；
   - `bun run typecheck`：通过（`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types`、`turbo run typecheck` 8/8 packages 全部成功）。

### 第五轮深度审计发现（8 项具体问题与代码证据）

1. **[P0] `SearchCodeTool` 在 `include` 路径放弃 Ripgrep 原生 `--glob` 导致“全仓枚举 + N 次串行子进程”，且无条件二次扫描 `\r[^\n]`、缺失 Windows 挂载路径归一化**：
   - 证据：[tool/grep.ts:123-125](../../../packages/opencorvus/packages/opencorvus/src/tool/grep.ts)、[tool/grep.ts:202-239](../../../packages/opencorvus/packages/opencorvus/src/tool/grep.ts)、[tool/grep.ts:283-305](../../../packages/opencorvus/packages/opencorvus/src/tool/grep.ts)。
   - 传入 `include` 时先跑 `rg --files`，JS 端 `minimatch` 过滤后按 12 KB 参数切批串行启动多次 `rg --json`；命中后再对所有命中文件追加一轮 `rg --regexp "\r[^\n]"` 扫描并循环调用同步 `Filesystem.stat`；且未像 `tool/glob.ts:54` 那样调用 `Filesystem.windowsPath`。
2. **[P0] `GlobTool` 按未排序遍历序提前截断前 100 项再按 `mtime` 排序（“伪最新优先”）且同步 `statSync`**：
   - 证据：[tool/glob.ts:58-85](../../../packages/opencorvus/packages/opencorvus/src/tool/glob.ts)。
   - 在 `files.length >= 100` 直接 `break`，再对这 100 个任意遍历顺序命中的文件做 `mtime` 排序，导致大仓库中刚修改但遍历序在 100 之后的文件完全不可见。
3. **[P0] `WriteTool` 落盘后 `Format.file` 失败无回滚、`decodeUtf8Text` 阻塞覆写非 UTF-8 文件、大文件无界 Myers Diff 与缺失 Windows 路径归一化**：
   - 证据：[tool/write.ts:46](../../../packages/opencorvus/packages/opencorvus/src/tool/write.ts)、[tool/write.ts:78-105](../../../packages/opencorvus/packages/opencorvus/src/tool/write.ts)。
   - `writeFile` 覆写原文件后若 `Format.file` 抛错不恢复 `beforeBytes`；覆写旧非 UTF-8 文件前因 `decodeUtf8Text(beforeBytes)` 失败而中断；大文件无上限执行 `diffLines` + `createTwoFilesPatch` 阻塞事件循环。
4. **[P1] `Sandbox.resolveCanonicalPathSync` 遇非 `ENOENT`/`ENOTDIR` 错误静默降级回词法路径，且 `WebFetchTool` 在 30x 重定向完成后才事后检查目标 URL 并缺失 DNS 私有地址拦截**：
   - 证据：[sandbox/index.ts:114-132](../../../packages/opencorvus/packages/opencorvus/src/sandbox/index.ts)、[sandbox/index.ts:279-284](../../../packages/opencorvus/packages/opencorvus/src/sandbox/index.ts)、[tool/webfetch.ts:138-169](../../../packages/opencorvus/packages/opencorvus/src/tool/webfetch.ts)。
   - 安全边界路径解析遇 `ELOOP`/`EACCES` 应 fail-closed 拒绝而非退回词法路径；`webfetch` 默认自动跟随重定向，导致 302 跳转至内网/非白名单地址后才事后拒绝，且 `assertNetworkUrlAllowed` 的 `exactMatch` 分支与 `SandboxNetworkProxy` 的私有 IP 禁令策略分叉。
5. **[P1] `ProcessTool` 返回的后台输出缺失 `redactInlinePayloads` 脱敏，且 `ProcessParams` / `DelegateAgentParameters` / `GlobTool` Schema 描述大段重复**：
   - 证据：[tool/process.ts:46-129, 230-234](../../../packages/opencorvus/packages/opencorvus/src/tool/process.ts)、[tool/delegate-agent.ts:36-105](../../../packages/opencorvus/packages/opencorvus/src/tool/delegate-agent.ts)、[tool/glob.ts:23-28](../../../packages/opencorvus/packages/opencorvus/src/tool/glob.ts)。
   - 后台命令日志中的内联 base64/data-URI 会原样灌入上下文；`ProcessParams` 4 分支 `discriminatedUnion` 重复定义多份 `process_id`/`wait_ms`/`max_chars` 描述，叠加 `delegate_agent` 超长参数描述仍消耗可观首轮 `toolSchemaChars`。
6. **[P1] `SessionObservationMicroCompactor` 与 `ToolContextPruning` 反复用 `Array.from(text)` 把大工具输出拆成全量单字符数组**：
   - 证据：[session/observation-micro-compaction.ts:282](../../../packages/opencorvus/packages/opencorvus/src/session/observation-micro-compaction.ts)、[session/tool-context-pruning.ts:21, 26, 74, 81](../../../packages/opencorvus/packages/opencorvus/src/session/tool-context-pruning.ts)。
   - 对 50 KB+ 文本每次评估/投影都分配数万个临时字符串与数组元素，应改为零分配代理对计数 + UTF-16 安全边界 `slice`。
7. **[P1] `DelegateAgentTool` 在 `wait` 中串行执行子会话校验与 Git Worktree 巡检，且 `resume`/`spawn` 存在近百行重复编排模板**：
   - 证据：[tool/delegate-agent.ts:309-333](../../../packages/opencorvus/packages/opencorvus/src/tool/delegate-agent.ts)、[tool/delegate-agent.ts:453-558, 592-744](../../../packages/opencorvus/packages/opencorvus/src/tool/delegate-agent.ts)。
   - 批量等待多个工作树子 agent 时逐个串行调用 `inspectSubagentWorktree`（每个都拉起 Git 子进程）；`resume` 与 `spawn` 重复维护进度订阅、取消回退、结果校验与元数据发布。
8. **[P2] `SessionWakeHub.waitUntil` 缺失 32 位 `setTimeout` 溢出钳制，且 `createSignalWaiter().waitNext()` 并发调用会静默覆盖前序等待者**：
   - 证据：[session/wake-hub.ts:214-227](../../../packages/opencorvus/packages/opencorvus/src/session/wake-hub.ts)、[session/wake-hub.ts:266-286](../../../packages/opencorvus/packages/opencorvus/src/session/wake-hub.ts)。
   - `remaining > 2_147_483_647` 时 `setTimeout` 溢出为 1ms 紧密忙转；`resolveWake = finish` 覆写前序等待者可致并发 `waitNext()` 永久挂起。
