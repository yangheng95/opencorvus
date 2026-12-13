# Harness 第五轮根因治理（`search_code` 原生类型过滤与去重异步 stat、`glob` 真最新优先排序、`write` 失败回滚与大文件有界 Diff、沙箱 fail-closed 与 `webfetch` 逐跳重定向 SSRF/DNS 防护、`process` 脱敏与 Schema 瘦身、微压缩零分配码点裁剪、`delegate_agent` 并行巡检收口及 `SessionWakeHub` 溢出/并发修复）与第六轮深度审计方案

## Recall

### 1. 用户原始要求

在第四轮 6 项根因治理交付并输出第五轮 8 项深度审计结论后，用户指令立即落盘实施第五轮治理方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R5-1（`SearchCodeTool` 原生 `--type-add` 过滤、去重异步 `stat` 与 Windows 路径归一化）**：
   - 在 [tool/grep.ts](../../../packages/opencorvus/src/tool/grep.ts) 中：
     - Windows 下在 `path.isAbsolute` 之前调用 `Filesystem.windowsPath(searchPath)`，与 `glob.ts`/`bash.ts` 单源对齐；
     - 对纯文件名模式 `include`（经 `braceExpand` 展开且不含 `/`、`!`、`:`，如 `*.ts`、`*.{ts,tsx}`、`*`）直接使用 Ripgrep 原生 `--type-add "oc:<glob>" -t oc` 单进程执行（零 `--files` 枚举、零 JS `minimatch` 全仓扫描、零 12 KB 分批子进程，同时 100% 遵守 `.gitignore`/`.ignore`/`.git` 边界与窄包含排除大文件契约）；仅对含路径分隔符或否定前缀的 `include` 保留 ignore-aware 枚举路径；
     - 将热循环中逐条命中执行的同步 `Filesystem.stat` 替换为按唯一命中文件路径去重后的并发异步 `fs.stat`。
2. **Pillar R5-2（`GlobTool` 真最新优先排序与异步批量 `stat` + Schema 精简）**：
   - 在 [tool/glob.ts](../../../packages/opencorvus/src/tool/glob.ts) 中：取消第 100 条直接 `break` 的“先截断再排序”逻辑，扫描至有界窗口 `GLOB_MAX_SCAN_FILES = 5_000` 并通过有界并发异步 `fs.stat` 采集 `mtime`，再按 `mtime` 降序（路径确定性平局规则）取前 100 项，确保仓库超过 100 个文件时最近修改文件稳定浮至前列；同步精简 `GlobTool` 冗余参数描述。
3. **Pillar R5-3（`WriteTool` 格式化失败回滚、非 UTF-8 覆盖兼容、大文件有界 Diff 与 Windows 路径归一化）**：
   - 在 [tool/write.ts](../../../packages/opencorvus/src/tool/write.ts) 中：
     - Windows 下在 `path.isAbsolute` 前调用 `Filesystem.windowsPath`；
     - 在 `FileTime.withLock` 内为 `writeFile` -> `Format.file` -> `readFile` 链路增加原子回滚（已有文件恢复 `beforeBytes` 与 `FileTime.read`，新建文件删除残留）；
     - 覆写已有非 UTF-8（Unicode Transformation Format 8-bit，8 位万国码转换格式）文件时容错旧字节解码，不阻断覆盖修复；
     - 对超 `256 KiB` 文本跳过高耗 Myers `diffLines`/`createTwoFilesPatch` 计算并返回受控摘要，避免阻塞事件循环。
4. **Pillar R5-4（`Sandbox` 严格 fail-closed 路径解析 + `WebFetchTool` 逐跳 `redirect: "manual"` 与 DNS 私有地址拦截）**：
   - 在 [sandbox/index.ts](../../../packages/opencorvus/src/sandbox/index.ts) 中：`resolveCanonicalPathSync` 遇非 `ENOENT`/`ENOTDIR` 错误（如 `ELOOP`/`EACCES`/`EPERM`）fail-closed 抛出而非退回词法路径，`assertFileWriteAllowed` 捕获并转为 `SandboxWriteDeniedError`；新增 `assertNetworkHostResolvedAllowed` 对受限域名白名单目标在发包前校验 DNS（Domain Name System，域名系统）解析结果不落入私网/回环地址（允许显式字面 IP 白名单项）。
   - 在 [tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts) 中：将默认自动跟随重定向改为有界 `redirect: "manual"` 逐跳循环（上限 10 跳），每跳在发送请求前先执行 `isHttpWebpageUrl`、`Sandbox.assertNetworkUrlAllowed` 与 `Sandbox.assertNetworkHostResolvedAllowed`，阻断 302 跳转服务器端请求伪造（SSRF，Server-Side Request Forgery）在发包之前，并保持最终跳转 URL 供链接基址与 `source-url` 使用。
5. **Pillar R5-5（`ProcessTool` 输出脱敏与 Schema 瘦身）**：
   - 在 [tool/process.ts](../../../packages/opencorvus/src/tool/process.ts) 中对 `output`/`input`/`stop` 返回文本接入 `redactInlinePayloads`，并精简 `ProcessParams` 4 分支重复描述（零 ABI 变更）。
6. **Pillar R5-6（`ToolContextPruning` / `SessionObservationMicroCompactor` 零分配码点计数与裁剪）**：
   - 在 [session/tool-context-pruning.ts](../../../packages/opencorvus/src/session/tool-context-pruning.ts) 导出零分配 `countCodePoints` 与 `sliceCodePoints`，替换 `tool-context-pruning.ts` 与 [session/observation-micro-compaction.ts](../../../packages/opencorvus/src/session/observation-micro-compaction.ts) 全部 `Array.from(text)`，保持 100% 等价 Unicode 码点语义（含代理对/Emoji）并消除热路径巨型堆数组分配。
7. **Pillar R5-7（`DelegateAgentTool` 并行等待巡检、`resume`/`spawn` 结算收口与 Schema 瘦身）**：
   - 在 [tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts) 中：`action === "wait"` 使用 `Promise.all` 并行校验子会话归属与巡检 Git Worktree；提取共享 `settleManagedSubagentRun` 收口 `resume` 与 `spawn` 重复编排模板；精简 `DelegateAgentParameters` 冗长 `.describe(...)` 文案（保持字段、枚举与 `.superRefine` 契约 100% 不变）。
8. **Pillar R5-8（`SessionWakeHub` 32 位 `setTimeout` 溢出钳制与并发 `waitNext()` 队列化）**：
   - 在 [session/wake-hub.ts](../../../packages/opencorvus/src/session/wake-hub.ts) 中：将 `waitUntil` 定时器间隔钳制至 `MAX_SETTIMEOUT_DELAY_MS = 2_147_483_647` 以防超 24.85 天唤醒时间溢出忙转；将 `createSignalWaiter` 单槽 `resolveWake` 改为 `Set<() => void>` 集合，并发调用 `waitNext()` 时全部等待者均可正常唤醒。
9. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts`（禁止负向断言测试）；同步按新单进程 `--type-add` 契约更新 `test/tool/search-code-bounded-execution.test.ts` 中 3 个绑定旧 `*.ts` 多批次 mock 的用例至路径限定 `include`；
   - 受影响既有回归套件全部通过（`search-code-bounded-execution.test.ts`、`write-attachment.test.ts`、`os-sandbox.test.ts`、`round32-sandbox-rewind-hardening.test.ts`、`round35-tool-boundary-http-truncation-deadline.test.ts`、`webfetch-link-base.test.ts`、`harness-logic-coherence-and-subtraction.test.ts`、`tool-context-pruning.test.ts`、`delegate-agent.test.ts`、`sota-wave2-thinking-microcompaction-ast-worktree-lsp-eval.test.ts` 等）；
   - 真实 HTTP 服务器端到端验证（覆盖首轮 `toolSchemaChars` 与 `totalTokensEst` 进一步下降、实时 `search_code(include: "*.ts")`、`glob` 真最新排序、`process` 脱敏与 `webfetch` 302 SSRF 零请求拦截、`httpServer.stop(true)` 干净停机）；
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
10. **第六轮深度审计**：排查剩余未深查的 Harness 子系统（`session/compaction.ts`、`session/loop.ts`、`session/system.ts`、`session/prompt-composition.ts`、`session/context-diagnostics.ts`、`session/inbox-runner.ts`、`runtime/execution-settlement.ts`、`tool/run-script.ts`、`tool/truncation.ts`），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、非 UI 仅写正向行为测试、不触碰工作区既有无关未提交变更、完成后独立提交并拉取合并远端自动推送。
- 实测契约保留：
  - `rg --glob "*"` 会覆盖 `.ignore`/`.gitignore`，因此绝不能用正 `--glob` 替代 `include`；经实测验证 `rg --type-add "oc:<glob>" -t oc` 严格位于 `.ignore`/`.gitignore` 之后，可安全单进程执行纯文件名 `include`；
  - `harness-logic-coherence-and-subtraction.test.ts:357` 显式依赖 `allowed_domains: ["127.0.0.1"]` 放行显式字面 IP 并拦截重定向至 `localhost`，本轮保持该契约同时将重定向拦截前移至发包之前。

### 4. 已读资料与全仓搜索结果

- 实测 Ripgrep `--glob` vs `--type-add` 对 `.ignore`、隐藏文件、花括号展开及非法正则退出码行为，确认 `--type-add` 严格尊重忽略规则且在零匹配文件时仍立刻校验非法正则。
- 查阅 `test/tool/search-code-bounded-execution.test.ts`、`test/tool/webfetch-link-base.test.ts`、`test/harness-logic-coherence-and-subtraction.test.ts`、`test/os-sandbox.test.ts`、`test/round32-sandbox-rewind-hardening.test.ts`、`test/session/tool-context-pruning.test.ts`、`test/tool/write-attachment.test.ts`、`test/tool/delegate-agent.test.ts`。

---

## 问题深度与影响面分析

- **R5-1 (`tool/grep.ts`)**：纯文件名 `include` 走 `--type-add` 单进程，大仓免去 `--files` 枚举与数十次串行批处理；唯一路径异步 `fs.stat` 消除重复同步 `statSync`；Windows 挂载路径归一化与 `glob`/`bash` 对齐。
- **R5-2 (`tool/glob.ts`)**：有界全量扫描（5,000）+ 并发异步 `fs.stat` 后排序，消除 >100 文件仓库丢弃最新修改文件的逻辑缺陷。
- **R5-3 (`tool/write.ts`)**：格式化失败原子回滚保护既有文件，非 UTF-8 覆盖容错，大文件 Diff 有界防卡顿，Windows 路径归一化。
- **R5-4 (`sandbox/index.ts`, `tool/webfetch.ts`)**：`resolveCanonicalPathSync` 严格 fail-closed 杜绝符号链接循环绕过；`webfetch` 改为 `redirect: "manual"` 逐跳先鉴权（含 DNS 私有地址拦截）再发包，杜绝 302 SSRF 实际发包副作用。
- **R5-5 (`tool/process.ts`)**：补齐后台日志内联二进制脱敏并压降重复 Schema 描述。
- **R5-6 (`session/tool-context-pruning.ts`, `session/observation-micro-compaction.ts`)**：零分配码点计数/切片消除每次微压缩与回放的巨型临时字符数组分配。
- **R5-7 (`tool/delegate-agent.ts`)**：并行化 `wait` 校验与 Worktree 巡检，收口 `resume`/`spawn` 重复结算逻辑并瘦身参数 Schema。
- **R5-8 (`session/wake-hub.ts`)**：钳制 `setTimeout` 防止 32 位溢出忙转，队列化并发 `waitNext()` 消除等待者覆盖挂起。

---

## 实施步骤

1. 实施 Pillar R5-1 与 R5-2：[tool/grep.ts](../../../packages/opencorvus/src/tool/grep.ts)、[tool/glob.ts](../../../packages/opencorvus/src/tool/glob.ts)。
2. 实施 Pillar R5-3 与 R5-4：[tool/write.ts](../../../packages/opencorvus/src/tool/write.ts)、[sandbox/index.ts](../../../packages/opencorvus/src/sandbox/index.ts)、[tool/webfetch.ts](../../../packages/opencorvus/src/tool/webfetch.ts)。
3. 实施 Pillar R5-5 与 R5-6：[tool/process.ts](../../../packages/opencorvus/src/tool/process.ts)、[session/tool-context-pruning.ts](../../../packages/opencorvus/src/session/tool-context-pruning.ts)、[session/observation-micro-compaction.ts](../../../packages/opencorvus/src/session/observation-micro-compaction.ts)。
4. 实施 Pillar R5-7 与 R5-8：[tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts)、[session/wake-hub.ts](../../../packages/opencorvus/src/session/wake-hub.ts)。
5. 编写聚焦正向测试 `packages/opencorvus/test/harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts` 并同步更新受影响测试，跑通全部回归、真实 HTTP 端到端验证及全仓门禁检查。
6. 执行第六轮深度审计并将实测证据与审计发现回写本文。

---

## 验证结果与第六轮深度审计记录

### 第五轮实测验证结果

1. **新增聚焦正向行为测试**（[harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts](../../../packages/opencorvus/test/harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts)）：
   - `R5-1` 至 `R5-8` 共 **7/7 通过**（0 失败）：
     - `SearchCodeTool` 对 `include: "*.{ts,tsx}"` 以单次原生 Ripgrep `--type-add oc:*.ts --type-add oc:*.tsx -t oc` 执行并 100% 遵守 `.ignore`（目录与文件忽略），同时修复路径批处理模式 `baseSearchArgChars` 精确长度预算；
     - `GlobTool` 在 121 个文件仓库中扫描超越前 100 项并将最新修改文件 `zzz_brand_new_121.txt` 稳定排至结果第 1 位；
     - `WriteTool` 在 `Format.file` 抛错时回滚覆写原文件与删除新建残留，容错覆写非 UTF-8 旧文件，对超 `256 KiB` 文本省略高耗 Myers Diff，并修正任务边界守卫优先级（`assertExternalDirectory` 先于 `assertBuildWriteDirectory`）；
     - `Sandbox.assertFileWriteAllowed` 遇 `ELOOP` 严格 fail-closed 抛出 `SandboxWriteDeniedError`，`Sandbox.assertNetworkHostResolvedAllowed` 拦截 DNS 重绑定至 `169.254.169.254`，`executeWebFetch` 通过 `redirect: "manual"` 逐跳鉴权在发包前阻断 302 SSRF（`blockedTargetHits === 0`）；
     - `ProcessTool` 对 `output`/`stop` 返回文本完成 `inline_binary_omitted` 脱敏，`process`/`glob`/`delegate_agent` 精简 Schema 均通过紧凑预算与全量参数解析；
     - `ToolContextPruning.countCodePoints` / `sliceCodePoints` 在 ASCII、中日韩字符、Emoji 代理对与孤立代理上与 `Array.from` 逐字符等价且零堆数组分配；
     - `SessionWakeHub.waitUntil` 将超 32 位延迟钳制至 `2_147_483_647` ms，`createSignalWaiter().waitNext()` 并发调用双方均可被单次事件正确唤醒。
2. **受影响既有回归套件**：
   - 覆盖 `harness-round5-...test.ts`（7/7）、`tool/search-code-bounded-execution.test.ts`（35/35）、`tool/write-attachment.test.ts`（13/13）、`os-sandbox.test.ts`、`round32-sandbox-rewind-hardening.test.ts`、`round35-tool-boundary-http-truncation-deadline.test.ts`、`tool/webfetch-link-base.test.ts`（14/14）、`harness-logic-coherence-and-subtraction.test.ts`（7/7）、`session/tool-context-pruning.test.ts`、`tool/delegate-agent.test.ts`、`tool/delegate-agent-isolation-and-lifecycle.test.ts`，合计 **11 个测试文件、116/116 全部通过（0 失败）**。
3. **真实 HTTP 服务器端到端验证（`R5_E2E_OK`）**：
   - `llmTurn=3`、`firstTurnSystemChars=20807`、`firstTurnToolChars=40501`（较第四轮 `42,692` 再降 `-2,191` 字符）、`firstTurnTotalTokensEst=15332`（较第四轮 `15,880` 再降 `-548` tokens，较第二轮 `18,166` 累计压降 `-2,834` tokens）；
   - 真实 115 文件工作区中 `glob(pattern: "*.ts")` 返回 `zzz_newest_115.ts` 位于第 1 位，`search_code(include: "*.ts")` 精确命中且排除 `.ignore` 目录，`webfetch` 拦截 302 跳转至 `localhost` 且 `blockedServerHits === 0`，`httpServer.stop(true)` 耗时 `32 ms` 干净停机。
4. **全仓门禁检查**：
   - `check:architecture-index`、`check:package-topology`、`api:routes-check`、`typecheck`（8/8 包全绿）均通过。

### 第六轮深度审计发现（8 项具体问题与代码证据）

1. **[P0] `RunScriptTool` 无界 `logs`/`stderrLogs` 内存累积与未脱敏输出，且脚本超时/终止未向下游宿主机工具 RPC 传播取消信号**：
   - 证据：[tool/run-script.ts:226-229, 278-371](../../../packages/opencorvus/src/tool/run-script.ts)。
   - QuickJS 脚本无限 `console.log` 会把宿主机 `logs[]`/`stderrLogs[]` 撑爆且不经 `redactInlinePayloads`；`masterTimer` 超时只终止 Worker 线程，未创建子 `AbortController` 取消进行中的宿主机 RPC（`bridgedCtx` 直接透传父 `ctx.abort`），导致第 371 行 `Promise.allSettled(pendingHostRpcs)` 在超时后仍可能死等慢 RPC 数分钟。
2. **[P0] `EditTool` / `ApplyPatchTool` 仍存在 Task 边界守卫被通用沙箱错误遮蔽的倒置顺序，且 `EditTool` 缺失格式化失败回滚与 Windows 路径归一化**：
   - 证据：[tool/edit.ts:102-110, 155-175](../../../packages/opencorvus/src/tool/edit.ts)、[tool/apply_patch.ts:72-73, 117-118](../../../packages/opencorvus/src/tool/apply_patch.ts)、[tool/code-intel.ts:43-47](../../../packages/opencorvus/src/tool/code-intel.ts)。
   - 与 `write.ts` 同源：`assertBuildWriteDirectory` 排在 `assertExternalDirectory` 之前会抢先抛出 `SandboxWriteDeniedError` 遮蔽 `TaskProcessBoundaryError`；`edit.ts` 在 `writeFile` 覆写后若 `Format.file` 抛错未回滚原字节。
3. **[P1] `LspManager.getOrStartClient` 缺失 `pendingClients` 冷启动并发去重、`postEditDiagnostics` 重复执行同步 `which` PATH 扫描，且 `clientKey` 未做规范路径大小写归一化**：
   - 证据：[lsp/manager.ts:89-91, 184-234, 294-302, 402-409](../../../packages/opencorvus/src/lsp/manager.ts)。
   - `apply_patch` 并发 `Promise.all(postEditDiagnostics)` 对 N 个文件触发 `2N` 次 `findServerForFile`（每次同步扫描 `PATH`）；Windows 盘符大小写不一致会导致 `disposeWorkspace` 漏关残留语言服务器进程。
4. **[P1] `Truncate.output` 的 `tail` 模式用 `unshift` 造成 $O(K^2)$ 搬移，且 `Truncate.cleanupRoot` 在持有 SQLite `immediateTransaction` 独占写锁期间做同步 `statSync`/`unlinkSync`**：
   - 证据：[tool/truncation.ts:135-149, 236-255, 371-380](../../../packages/opencorvus/src/tool/truncation.ts)。
   - `tail` 截断循环对 2,000 行反复 `unshift` 应改为 `push` + `reverse()`；清理任务在 SQLite 写事务锁内做同步磁盘 I/O 会阻塞全仓并发会话写库。
5. **[P1] `RequestBudget.estimateModelMessagePayload` 每步深度克隆整段历史再整串 `JSON.stringify`，且 `PromptComposition.toolPayloadTexts` 未复用 `WeakMap` Schema 缓存**：
   - 证据：[session/request-budget.ts:139-169](../../../packages/opencorvus/src/session/request-budget.ts)、[session/prompt-composition.ts:243-260](../../../packages/opencorvus/src/session/prompt-composition.ts)。
   - 单遍递归累加估算即可消除整树克隆与大临时字符串；共享 Tool Schema 规范化缓存可免去每步重复序列化 17+ 工具定义。
6. **[P1] `SessionContextDiagnostics.analyzeMessages` 忽略已锁存 `part.contextPruning` 收据，且跨压缩摘要未重置 `cacheHealth` 连续步对比基线**：
   - 证据：[session/context-diagnostics.ts:121-135, 155-159](../../../packages/opencorvus/src/session/context-diagnostics.ts)。
   - 微压缩后仍按原始 `part.state.output.length` 统计导致报告虚高；压缩后首个正常冷启动步被错记为 `stalledCacheSteps`。
7. **[P1] `SessionHarnessDriver`（`wait: false`）与 `SessionInboxRunner.scheduleDrain` 重复维护两套 `RuntimeExecutionSettlement` 取消桥接代码，且非阻塞 `user_turn` 缺单飞收敛**：
   - 证据：[session/harness-driver.ts:108-186](../../../packages/opencorvus/src/session/harness-driver.ts)、[session/inbox-runner.ts:32-82](../../../packages/opencorvus/src/session/inbox-runner.ts)。
8. **[P2] `SystemPrompt` 的 `sessionEnvironmentState` / `sessionCalendarState` 命中缓存未刷新 LRU 顺序（纯 FIFO 淘汰），且 `RunScriptTool` / `CodeIntelTool` Schema 描述仍与 `description` 重复**：
   - 证据：[session/system.ts:157-169, 189-225](../../../packages/opencorvus/src/session/system.ts)、[tool/run-script.ts:91-112, 264-272](../../../packages/opencorvus/src/tool/run-script.ts)。
   - 长会话在 256 个短命子会话后可能被 FIFO 淘汰出快照缓存，引发 `system[0]` 重建破坏 KV 缓存前缀。
