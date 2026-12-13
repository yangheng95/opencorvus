# Harness 第十四轮根因治理（`RunScriptTool` 周期内工具初始化缓存/去重校验/安全有界 IPC 与数字强转、`ListTool` Windows 路径分隔符与 $O(D)$ 树渲染、`SessionRuntimeContext` SQL 检查点下推、`SystemPrompt` 真 LRU 刷新与 `skills()` 瘦身、`ApplyPatchTool` Windows 路径归一及 `SessionContextDiagnostics` 零分配长度统计）与第十五轮深度审计方案

## Recall

### 1. 用户原始要求

在第十三轮 7 大支柱根因治理交付（`b068fd9af`）并输出第十四轮 7 项深度审计结论后，用户指令继续实施第十四轮治理方案、完成端到端测试，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R14-1（`RunScriptTool` 单次执行内工具初始化缓存、免重复 Zod 校验、安全有界 IPC 序列化与数字强转）**：
   - 在 [tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts) 中：
     - 导出 `MAX_PTC_RPC_RESPONSE_CHARS = 512 * 1024` 与安全序列化辅助函数 `serializePtcRpcResponse(payload, maxChars?)`（复用 `BigInt`/循环安全 JSON 序列化，单次响应超限时截断 `output` 并附带明确截断提示）；
     - 在单次 `RunScriptTool.execute` 生命周期内缓存已初始化的内置工具实例 `initializedTools: Map<PtcToolName, Promise<...>>`，避免循环调用 50 次工具时重复执行 50 次 `toolInfo.init(...)`；
     - 对比 `tool.execute.before` 钩子前后参数，仅在钩子确实改写参数时才二次调用 `initialized.parameters.parse(...)`；
     - `RunScriptParams.timeout_ms` 改用 `z.coerce.number().int().min(500).max(MAX_TIMEOUT_MS).optional()`。
2. **Pillar R14-2（`ListTool` 修复 Windows 反斜杠目录树损坏、$O(D)$ 预索引子目录与清理重复忽略项）**：
   - 在 [tool/ls.ts](../../../packages/opencorvus/src/tool/ls.ts) 中：
     - 入口在 `win32` 下经 `Filesystem.windowsPath` 归一化 `params.path`；
     - 移除 `IGNORE_PATTERNS` 中重复的 `"vendor/"`（原第 19/28 行）；
     - 将 `Ripgrep` 产出的相对路径统一转换为 POSIX `/` 分隔符并改用 `path.posix.dirname`/`path.posix.basename`，修复 Windows 下反斜杠路径无法按 `"/"` 拆分导致的多级子目录树损坏；
     - 预建 `childrenByDir: Map<string, Set<string>>`，将 `renderDir` 的 $O(D^2)$ 全集过滤降为 $O(D)$。
3. **Pillar R14-3（`SessionRuntimeContext.loadSkillSurfaceBaseline` 下推最新检查点过滤至 SQL）**：
   - 在 [session/runtime-context.ts](../../../packages/opencorvus/src/session/runtime-context.ts) 中将 `loadSkillSurfaceBaseline` 改用 `SessionEventLog.listAfterLatestKind(sessionID, { checkpointKind: "compaction_checkpoint", kinds: ["session_control"] })`，彻底消除对历史全量检查点/控制事件的 JavaScript 回放过滤。
4. **Pillar R14-4（`SystemPrompt` 补齐 `sessionSkills`/`activePrefix` 真 LRU 刷新与精简 `skills()` 常驻策略）**：
   - 在 [session/system.ts](../../../packages/opencorvus/src/session/system.ts) 中：
     - `activePrefix(sessionID)` 与 `sessionSkills(...)` 命中缓存时执行 `delete + set` 刷新 LRU 位置，与同文件 `sessionCalendar` / `sessionEnvironment` 保持一致；
     - 保留 `## ${label} Policy`、`<available_skills>` 排序目录、`query`/相对 `file` 规则及 `@${directive}("<exact-name>")` 强制语义的前提下，将 `skills()` 常驻样板由约 1,800 字符精简至约 600–650 字符。
5. **Pillar R14-5（`ApplyPatchTool` 统一 Windows Git Bash / WSL 路径归一化）**：
   - 在 [tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts) 中对 `hunk.path` 与 `hunk.move_path` 在 `win32` 下经 `Filesystem.windowsPath` 归一化，与 `read`/`edit`/`write`/`glob`/`grep`/`bash`/`ls` 保持单轨一致。
6. **Pillar R14-6（`SessionContextDiagnostics.analyzeMessages` 零分配工具输入长度统计）**：
   - 在 [session/request-budget.ts](../../../packages/opencorvus/src/session/request-budget.ts) 中抽取共享单遍测量函数 `measureJsonValue(value)`，同时导出 `estimateJsonValueChars(value)` 与既有 `estimateJsonValueTokens(value)`；
   - 在 [session/context-diagnostics.ts](../../../packages/opencorvus/src/session/context-diagnostics.ts) 中改用 `RequestBudget.estimateJsonValueChars(part.state.input ?? {})`，移除每条工具调用的临时整串 `safeStringify(...)` 分配。
7. **Pillar R14-7（`RunScriptTool` / `ListTool` / `ApplyPatchTool` 描述精简）**：
   - 保持全部运行时契约不变的前提下精简 [tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts)、[tool/ls.ts](../../../packages/opencorvus/src/tool/ls.ts)、[tool/ls.txt](../../../packages/opencorvus/src/tool/ls.txt) 与 [tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts) 的冗余描述，配合 R14-4 将真实 HTTP E2E 首轮 `firstTurnTotalTokensEst` 从 `11,062` 压破 `10,800` 大关。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round14-runscript-ls-runtime-context-system-patch-diagnostics.test.ts`；
   - 运行受影响既有回归套件（`kv-cache-prefix-architecture.test.ts`、`conversation/capability-and-live-skills.test.ts`、`conversation-tool-execution-authority.test.ts`、`sota-harness-unified-shell-ptc-escalation.test.ts`、`harness-round4-parity.test.ts`、`harness-p0-p1-modernization.test.ts`、`harness-deep-hardening.test.ts`）；
   - 真实 HTTP 服务器端到端验证（覆盖 `firstTurnTotalTokensEst < 10,800`、真实工具调用回环与干净停机）；
   - 全仓门禁通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
9. **第十五轮深度审计**：继续排查剩余关键子系统（`session/processor.ts` 重复调用与流式状态、`provider/provider.ts` 模型解析与缓存、`session/instruction.ts` / `snapshot/index.ts`、`mcp/index.ts` 工具映射与超时、`bus/index.ts` 发布分发等），输出带精确文件与行号证据的清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 实证契约核对：
  - `kv-cache-prefix-architecture.test.ts:266-283` 验证 `SystemPrompt.skills()` 按字母序输出 `- <name>: <description>`；
  - `conversation/capability-and-live-skills.test.ts` 验证 `system[0]` 跨轮字节恒等及 `<available_skills_update>` 行为；
  - `conversation-tool-execution-authority.test.ts:175` 验证 `ListTool` 在真实工作区返回预期树形结构。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `tool/run-script.ts`、`tool/ls.ts`、`tool/ls.txt`、`tool/apply_patch.ts`、`tool/apply_patch.txt`、`session/runtime-context.ts`、`session/system.ts`、`session/request-budget.ts`、`session/context-diagnostics.ts` 及全部受影响测试契约。

---

## 问题深度与影响面分析

- **R14-1 (`tool/run-script.ts`)**：消除 PTC 高频循环调用中的重复工具初始化与双次 Zod 解析，补齐 IPC `BigInt`/循环防护、体积上限与 `timeout_ms` 数值强转。
- **R14-2 (`tool/ls.ts`)**：根治 Windows 上反斜杠路径破坏嵌套目录树渲染的真实正确性缺陷，消除 $O(D^2)$ 目录过滤与重复忽略项。
- **R14-3 (`session/runtime-context.ts`)**：复用 `SessionEventLog.listAfterLatestKind` 下推检查点过滤至 SQL 索引。
- **R14-4 (`session/system.ts`)**：补齐 `sessionSkills`/`activePrefix` 真 LRU 刷新防驱逐，并精简 `skills()` 固定样板降低全会话首轮 Token。
- **R14-5 (`tool/apply_patch.ts`)**：补齐 `win32` 下 Git Bash/WSL 路径归一化与其他文件工具对齐。
- **R14-6 (`session/request-budget.ts`, `session/context-diagnostics.ts`)**：单源零分配 JSON 字符统计消除诊断热路径临时大字符串分配。
- **R14-7**：无损瘦身 `RunScriptTool`/`ListTool`/`ApplyPatchTool` 描述，协同 R14-4 将首轮 Token 压破 `10,800`。

---

## 实施步骤

1. 实施 R14-1、R14-2 与 R14-3：[tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts)、[tool/ls.ts](../../../packages/opencorvus/src/tool/ls.ts)、[tool/ls.txt](../../../packages/opencorvus/src/tool/ls.txt)、[session/runtime-context.ts](../../../packages/opencorvus/src/session/runtime-context.ts)。
2. 实施 R14-4、R14-5、R14-6 与 R14-7：[session/system.ts](../../../packages/opencorvus/src/session/system.ts)、[tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts)、[session/request-budget.ts](../../../packages/opencorvus/src/session/request-budget.ts)、[session/context-diagnostics.ts](../../../packages/opencorvus/src/session/context-diagnostics.ts)。
3. 编写聚焦正向测试 `packages/opencorvus/test/harness-round14-runscript-ls-runtime-context-system-patch-diagnostics.test.ts`，运行回归套件、真实 HTTP E2E 与全仓门禁。
4. 完成第十五轮深度审计并将实测指标与审计发现回写本文。

---

## 实测验证结果

### 1. 单元测试与回归套件

- **第十四轮聚焦正向测试**：`bun test --timeout 30000 packages/opencorvus/test/harness-round14-runscript-ls-runtime-context-system-patch-diagnostics.test.ts` -> **6 pass, 0 fail (45 expect calls)**，完整覆盖 R14-1 至 R14-7（`timeout_ms` 强转、`BigInt`/循环与超限 RPC 截断、单次执行多次 `tools.read`、`renderDirectoryTree` Windows 反斜杠多级 POSIX 树渲染与真实目录列举、`loadSkillSurfaceBaseline` SQL 检查点下推、`SystemPrompt.skills()` 瘦身及 `activePrefix`/`sessionSkills` 真 LRU 刷新、`ApplyPatchTool` Windows POSIX 驱动器路径更新与移动、`RequestBudget.estimateJsonValueChars` 与 `SessionContextDiagnostics.analyzeMessages`）。
- **受影响既有回归套件**：
  - `kv-cache-prefix-architecture.test.ts`：全部通过；
  - `conversation-tool-execution-authority.test.ts`：2/2 通过；
  - `sota-harness-unified-shell-ptc-escalation.test.ts`：全部通过；
  - `harness-round4-parity.test.ts`：全部通过；
  - `harness-p0-p1-modernization.test.ts`：全部通过；
  - `harness-deep-hardening.test.ts`：6/6 通过；
  - `conversation/capability-and-live-skills.test.ts`：与 `system[0]` 及 `<available_skills_update>` 相关的 2 项测试全部通过；另 2 项无关既有测试（预期默认 `config.mcp` 含 `browser`/`computer` MCP 服务器）在独立运行下即因主分支既有机理变动失败，与本轮改动无关。

### 2. 真实 HTTP 端到端验证（`e2e-harness-round14-check.ts`）

- 结果：**`R14_E2E_OK`**
- 关键指标：
  - `llmTurn`: `4`（覆盖 `read` -> `run_script(timeout_ms: "15000")` 两次 `tools.read` -> `edit` -> 终态收口）
  - `firstTurnSystemChars`: `16,644`
  - `firstTurnToolChars`: `25,137`
  - `firstTurnTotalTokensEst`: **`10,450`**（较第十三轮 `11,062` 下降 **`-612` Token / `-5.5%`**；较第二轮基线 `18,166` 累计下降 **`-42.5%`**，大幅突破 `< 10,800` 目标）
  - `observedReadSuccess`: `true`、`observedRunScriptSuccess`: `true`、`observedEditSuccess`: `true`、`finalFileMatches`: `true`
  - `stopElapsedMs`: `405ms`

### 3. 全仓门禁

- `bun run typecheck`：8/8 包通过（含 `check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types`）。
- `bun run check:architecture-index`：20 篇当前文档全部有效。
- `bun run check:package-topology`：10 个工作区包无循环依赖且 `bun.lock` 一致。
- `bun run api:routes-check`：37 个文件、6 项规则全部通过。
- `bun run docs:check`：368 ops / 27 groups 全部通过。
- `bun run check:module-topology -- --index`：待暂存后复验。

---

## 第十五轮深度审计发现（带精确文件与行号证据）

继续对未覆盖的 Harness 核心路径（`provider/provider.ts`、`session/instruction.ts`、`tool/skill.ts`、`tool/delegate-agent.ts`、`session/prompt-composition.ts`、`util/canonical-cache.ts`、`memory/injection.ts`、`tool/memory.ts`、`snapshot/index.ts` 及常驻系统提示词片段）开展深度审计，识别出 **7 项高价值结构性问题**：

1. **R15-1（`Provider.stateFor` / `globalStateFor` 热路径双次 `Config.Info.parse`、跨实例 `scopedStates` 内存泄漏与 $O(N^2)$ 去重）**：
   - [provider/provider.ts](../../../packages/opencorvus/src/provider/provider.ts#L706-L766)：`stateFor`（第 736 行）与 `globalStateFor`（第 757 行）已执行 `const snapshot = Config.Info.parse(config)`，随后立即调用 `configStateSource(snapshot, configAvailable)`（第 711 行）对同一对象执行**第二次完整 `Config.Info` Zod 解析**；每次 `LLM.prepare` 并发调用 `getLanguage` + `getProvider`，导致每步平白付出 **4 次全量配置 Schema 解析**。
   - [provider/provider.ts](../../../packages/opencorvus/src/provider/provider.ts#L706-L708)：`defaultStates` 使用 `createInstanceState` 随实例销毁回收，而模块级 `scopedStates = new Map<string, CanonicalCache<...>>()` 永远不会在临时 worktree 或项目实例关闭时自动释放。
   - [provider/provider.ts](../../../packages/opencorvus/src/provider/provider.ts#L144-L155)：`dedupeLoadIssues` 使用 `filter + findIndex` 的 $O(N^2)$ 扫描，可改为单遍 `Set` $O(N)$ 去重。

2. **R15-2（`InstructionPrompt` 单目录 3 次冗余 `readdir`、无界 `claims` 泄漏与 `sessionSystem` 丢失 `sessionID` 配置作用域）**：
   - [session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts#L28-L48) 与 [session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts#L376-L381)：`findInstructionFilesInDir` 与 `find` 对 `["AGENTS.md", "AGENT.md", "CLAUDE.md"]` 逐个调用 `findNamedFiles`，目录缺失文件时（绝大多数目录的常态）每次都退化为一次 `readdir(dir, { withFileTypes: true })`，造成每个目录最多 **3 次重复 `readdir` 系统调用**；改为每目录单次 `readdir` 匹配全部候选名即可将扫描开销降低 3 倍。
   - [session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts#L105-L147)：同状态的 `sessionSnapshots` 与 `messageSystemPathKeys` 均以 `MAX_SESSION_INSTRUCTION_SNAPSHOTS = 256` 限流，唯独 `claims` 没有任何容量上限或 LRU 驱逐，中断轮次或外部调用会持续泄漏 `Set<string>`。
   - [session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts#L289-L358)：`sessionSystem(sessionID)` 调用 `system()` -> `EffectiveConfig.effective()` 未传递 `{ sessionID }`，导致会话级 `instructions` 与远程指令拉取所需的 `sandbox` 策略被静默忽略。

3. **R15-3（`SkillTool` 采样支持文件无上限全量缓冲且暴露 `.git/`、`resolveSupportingFile` 绕过 `Filesystem.realpath`）**：
   - [tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts#L19-L34)：`sampledSkillSupportingFilePaths` 直接 `Array.fromAsync(Ripgrep.filesForHost({ cwd: dir, follow: false, hidden: true, signal }))` 将目录内全部文件读入内存后再截断到 10 条，且未忽略 `.git/`、`node_modules/` 等目录；既存在大目录堆内存尖峰，也会把 `.git/objects/...` 混入 `<skill_files>`。
   - [tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts#L57-L68)：`resolveSupportingFile` 调用原始 `fs.realpath`，绕过了 [util/filesystem.ts](../../../packages/opencorvus/src/util/filesystem.ts#L60-L79) 针对 POSIX 字面反斜杠语义统一封装的 `Filesystem.realpath`。

4. **R15-4（`DelegateAgentTool` 子进度监听每次唤醒无过滤反序列化全量事件负载）**：
   - [tool/delegate-agent.ts](../../../packages/opencorvus/src/tool/delegate-agent.ts#L223-L260)：`subscribeLiveChildProgress` 在子会话每次唤醒时调用 `SessionEventLog.list(input.childSessionID, { afterSeq: cursorSeq })` 未传 `kinds: ["tool_call"]`，拉取并 `JSON.parse` 全部 `tool_result` 等大负载事件后仅保留 `ev.kind === "tool_call"`，将其余事件直接丢弃；改为 `kinds: ["tool_call"]` 下推 SQLite 索引过滤可消除全部无效反序列化。

5. **R15-5（`PromptComposition` `JSON.stringify` 放大内联媒体 Token 并静默吞错 + `CanonicalCache` 无容量上限）**：
   - [session/prompt-composition.ts](../../../packages/opencorvus/src/session/prompt-composition.ts#L105-L153)：`AgentTrace` 开启时，`messageText(message)` 直接 `JSON.stringify(message)` 并将内联 base64 图片/PDF 原文喂给 `Token.estimate(text)`，与 `RequestBudget.estimateModelMessagePayload` 的媒体预算口径冲突；且遇 `BigInt`/循环引用时静默返回 `""`，令不同消息碰撞为相同空串哈希。
   - [util/canonical-cache.ts](../../../packages/opencorvus/src/util/canonical-cache.ts#L9-L43)：`CanonicalCache<T>` 缺少最大条目数与 LRU 驱逐策略，长生命周期服务中挂载于 `Provider.globalScopedStates` 等缓存会随配置变更无限增长。

6. **R15-6（多处低级不一致：`MemoryInjection` 重复 UTF-8 截断、`MemoryTool.project_read` 缺失数字强转、`Snapshot.syncExclude` 缺失 LRU 刷新）**：
   - [memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts#L38-L49)：手写 `truncateUtf8Bytes`，重复实现已有单一事实源 `decodeUtf8Prefix`（[util/utf8.ts](../../../packages/opencorvus/src/util/utf8.ts)）。
   - [tool/memory.ts](../../../packages/opencorvus/src/tool/memory.ts#L25-L31)：`project_read` 的 `recoveryListOffset` / `offset` / `limit` 仍为原始 `z.number()`，与同文件 `search` / `history_search` / `history_context` 全部采用的 `z.coerce.number()` 不一致。
   - [snapshot/index.ts](../../../packages/opencorvus/src/snapshot/index.ts#L778-L784)：`lastWrittenExcludes` 命中后直接返回而未刷新 LRU 位置，与下方 `excludePathForWorktree`（第 805–809 行）不一致。

7. **R15-7（常驻系统提示词跨片段重复与冗长样板，具备冲击 `< 9,500` 首轮 Token 的明确空间）**：
   - 实测第十四轮 E2E 中 `firstTurnSystemChars` 仍达 **`16,644` 字符（约 `4,166` Token）**：
     - [prompt/fragments/software-engineering-discipline.ts](../../../packages/opencorvus/src/prompt/fragments/software-engineering-discipline.ts)（约 `2,350` 字符）与 [session/prompt/system.txt](../../../packages/opencorvus/src/session/prompt/system.txt) 存在多条完全重复规则（先读后改、最小改动、不回退无关改动、改后验证、失败先查根因）；
     - [prompt/fragments/verification-discipline.ts](../../../packages/opencorvus/src/prompt/fragments/verification-discipline.ts)（约 `1,900` 字符）与 [prompt/fragments/observable-work-narrative.ts](../../../packages/opencorvus/src/prompt/fragments/observable-work-narrative.ts)（约 `1,200` 字符）存在大量同义铺陈；
     - [prompt/capability-guidance.ts](../../../packages/opencorvus/src/prompt/capability-guidance.ts)（`coding` 角色约 `2,600` 字符）重复声明工具 Schema 已承载的参数细节；
     - [memory/injection.ts](../../../packages/opencorvus/src/memory/injection.ts#L83-L104)（有记忆项目额外注入约 `2,200` 字符）重复阐述 `MemoryTool` 自身已声明的操作说明。
   - 保持全部契约与测试断言（含 `verification-discipline`、`observable-work-narrative`、`capability-guidance` 契约）不变的前提下系统去重与压缩，预计可在第十五轮将首轮 Token 进一步压至 **`< 9,500`**（累计较第二轮下降近 **`-50%`**）。
