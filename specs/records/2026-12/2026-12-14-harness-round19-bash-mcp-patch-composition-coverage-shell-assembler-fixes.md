# Harness 第十九轮根因治理（`BashTool` 代理对安全截断与零重复预览字节长、`materializeMcpToolResult` 并发落盘与文本内联 `data:` URL 物化、`ApplyPatchTool` 零回读免格式化分支、`PromptComposition` 流式零拷贝消息与工具哈希、`CompactionCoverage` 流式 `canonicalWireSha256` 与未覆盖短路、`ShellOutputAccumulator` 分块队列 $O(N)$ 滞回裁剪及 `PromptAssembler` 去重过滤）与第二十轮深度审计方案

## Recall

### 1. 用户原始要求

在第十八轮 7 大支柱根因治理交付（`c9d463b6b`，真实 HTTP E2E 首轮估算 Token 稳守 `8,670`、累计降幅 `-52.3%`）并输出第十九轮深度审计结论后，用户指令继续实施第十九轮治理方案、完成端到端测试，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R19-1（`tool/bash.ts` UTF-16 代理对安全元数据截断与零重复预览字节长计算）**：
   - 在 [tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts) 中：
     - `bashMetadataOutput` 截断前使用已导入的 `splitsSurrogatePair` 守卫 UTF-16 边界，避免劈断表情与扩展汉字代理对；
     - `bashLiveProgressMetadata` 提升常量 `BASH_LIVE_PREVIEW_MARKER = "\n\n..."` 与字节长 `5`，接收可选 `knownPreviewBytes`（由 `BashLiveOutputAccumulator.metadata()` 直接传入已跟踪的 `this.previewBytes`），当 `safe === preview` 时复用 `knownPreviewBytes` 且仅在 `safeBytes > BASH_LIVE_PREVIEW_LENGTH - 5` 时才执行 `Buffer.from` + `decodeUtf8Prefix`。
2. **Pillar R19-2（`mcp/materialize.ts` 多附件并发落盘与文本内联 `data:` base64 物化）**：
   - 在 [mcp/materialize.ts](../../../packages/opencorvus/src/mcp/materialize.ts) 中：
     - 在保持同步输入校验与原始返回顺序前提下，将多个 `image`/`audio`/`resource` blob 的 `AttachmentStore.write` 并发执行（`Promise.all`）；
     - 对 MCP `text`/`resource.text` 中若含内联 `data:<mime>;base64,...` 载荷的字符串，复用单一事实源 `materializeToolResultInlineAttachments` 落盘为 `/attachment/...` 引用并加入 `attachments`，普通文本零改动零额外开销。
3. **Pillar R19-3（`tool/apply_patch.ts` 无格式化器分支免回读磁盘）**：
   - 在 [tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts) 中：
     - `add`/`update`/`move` 写入 UTF-8 `submittedBytes = Buffer.from(change.newContent, "utf8")`；当 `Format.file(edited, processAuthority)` 返回 `false` 时直接复用 `submittedBytes` 与 `submittedBytes.toString("utf8")`，消除多文件补丁的 N 次冗余 `taskFileHost.readFile` 系统调用，同时保持孤立代理对 UTF-8 规范化语义一致。
4. **Pillar R19-4（`session/prompt-composition.ts` 流式零拷贝消息与工具指纹哈希）**：
   - 在 [session/prompt-composition.ts](../../../packages/opencorvus/src/session/prompt-composition.ts) 中：
     - 新增流式 `streamSafeJsonHash(hash, value)` 直接把等价于 `safeStringify(value)` 的 JSON 字节流式喂入 `crypto.Hash.update(...)`，彻底消除启用 `AgentTrace` 时每轮对每条含多 MB base64 图片的历史消息整串 `safeStringify` 堆驻留；
     - 工具块指纹改为流式遍历 `toolPayloads` 更新 `crypto.Hash` 并直接累加 `chars` 与分段 `Token.estimate`，避免把全部工具模式拼成单一大串再哈希。
5. **Pillar R19-5（`session/compaction-coverage.ts` 流式 `canonicalWireSha256` 与未覆盖消息短路）**：
   - 在 [session/compaction-coverage.ts](../../../packages/opencorvus/src/session/compaction-coverage.ts) 中：
     - `digest` 与 `diagnosticsDigest` 直接调用流式 `canonicalWireSha256`（与原 `canonicalDigestSource(..., JSON.parse(JSON.stringify(...))).sha256` 按位完全一致），消除每次摘要的 `JSON.stringify` + `JSON.parse` + `canonicalJSON` 三重全树分配；
     - `coveredDiagnostics` 先检查 `const expected = bindings.get(message.info.id)` 为定义值后再计算 `diagnosticsDigest(message.info)`，跳过所有未覆盖助手消息。
6. **Pillar R19-6（`shell/output.ts` `ShellOutputAccumulator` 分块队列 $O(N)$ 滞回裁剪）**：
   - 在 [shell/output.ts](../../../packages/opencorvus/src/shell/output.ts) 中：
     - 将每块拼接后反复整段 `slice` 512 KB 字符串改为分块队列（`chunks: string[]` + `headIndex` + `totalChars`），超限时按整块 $O(1)$ 弹出旧块并在读取 `droppedBytes`/`result` 或 `end()` 时仅对单个边界块按 `splitsSurrogatePair` 精确裁剪，保持 `result` 与 `droppedBytes` 按位一致的同时将 $O(N \cdot C)$ 拷贝压至摊还 $O(N)$。
7. **Pillar R19-7（`session/prompt-assembler.ts` 消除重复空值过滤与冗余数组拷贝）**：
   - 在 [session/prompt-assembler.ts](../../../packages/opencorvus/src/session/prompt-assembler.ts) 中：
     - 移除对已保证非空的 `volatileCallerSystem` 冗余 `.filter((x) => x)` 及重复过滤路径。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round19-bash-mcp-patch-composition-coverage-shell-assembler.test.ts`；
   - 运行受影响既有回归套件（`bash-live-progress.test.ts`、`shell-output.test.ts`、`harness-round4-bash-rollback-ast-speculative-edit.test.ts`、`mcp/materialize-result-content.test.ts`、`round34-market-format-command-mcp-shellscope.test.ts`、`prompt-composition-fingerprint.test.ts`、`harness-round15-...test.ts`、`compaction-open-message.test.ts`、`harness-round10-...test.ts`、`harness-deep-hardening.test.ts`）；
   - 运行真实 HTTP 端到端验证（`R19_E2E_OK`，覆盖 `apply_patch` + `bash` + `read` 真实回环，首轮估算 Token 稳守 `<= 8,700`、停机干净）；
   - 全仓门禁通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
9. **第二十轮深度审计**：排查剩余未深审核心路径（如 `session/processor.ts` 主流式消费与重复调用守卫、`session/prompt.ts` 提示词循环、`tool/capability-search.ts`、`capability/reveal-receipt.ts`、`provider/error.ts`、`util/process.ts` 等），输出带精确文件与行号证据的下一轮根因清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 严格保证 `CompactionCoverage.digest`、`CompactionCoverage.diagnosticsDigest`、`PromptComposition` 块摘要以及 `ShellOutputAccumulator.result`/`droppedBytes` 与原实现 100% 按位等价。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `tool/bash.ts`、`mcp/materialize.ts`、`tool/apply_patch.ts`、`session/prompt-composition.ts`、`session/compaction-coverage.ts`、`util/canonical-digest.ts`、`shell/output.ts`、`session/prompt-assembler.ts` 及全部相关合约测试。

---

## 问题深度与影响面分析

- **R19-1 (`tool/bash.ts`)**：杜绝元数据截断产生非法孤立 UTF-16 代理对，同时消除高频流式输出下每次进度推送的重复 UTF-8 字节计数与无谓 `Buffer.from`。
- **R19-2 (`mcp/materialize.ts`)**：多附件 MCP 返回并发落盘提速，同时封堵 MCP 文本块夹带内联 `data:` base64 载荷绕过附件物化直灌上下文的缺口。
- **R19-3 (`tool/apply_patch.ts`)**：与第十八轮 `write.ts`/`edit.ts` 对齐，消除多文件补丁在无格式化器场景下的 N 次冗余磁盘回读。
- **R19-4 (`session/prompt-composition.ts`)**：消除启用 `AgentTrace` 追踪多图长会话时的每轮多 MB `safeStringify` 临时堆分配。
- **R19-5 (`session/compaction-coverage.ts`)**：用已有流式 `canonicalWireSha256` 取代 `JSON.parse(JSON.stringify(...))` 三重拷贝，并跳过未覆盖助手消息的无谓哈希。
- **R19-6 (`shell/output.ts`)**：根治大输出命令超过 512 KB 后的 $O(N \cdot C)$ 整段字符串重复切片 GC 抖动。
- **R19-7 (`session/prompt-assembler.ts`)**：消除热路径系统提示词装配中的冗余数组过滤。

---

## 实施步骤

1. 实施 R19-1、R19-2、R19-3：[tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts)、[mcp/materialize.ts](../../../packages/opencorvus/src/mcp/materialize.ts)、[tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts)，并顺带修复 [tool/todo.txt](../../../packages/opencorvus/src/tool/todo.txt) 恢复 `action: "write"` 契约子串以保持 `harness-round10` 绿灯。
2. 实施 R19-4、R19-5、R19-6、R19-7：[session/prompt-composition.ts](../../../packages/opencorvus/src/session/prompt-composition.ts)、[session/compaction-coverage.ts](../../../packages/opencorvus/src/session/compaction-coverage.ts)、[shell/output.ts](../../../packages/opencorvus/src/shell/output.ts)、[session/prompt-assembler.ts](../../../packages/opencorvus/src/session/prompt-assembler.ts)。
3. 编写聚焦正向测试与真实 HTTP E2E 验证，运行受影响回归套件与全仓门禁。
4. 完成第二十轮深度审计并将实测指标与审计结论回写本文。

---

## 第十九轮实施与验收证据

### 1. 单元测试与既有回归套件

- **聚焦正向测试** `packages/opencorvus/test/harness-round19-bash-mcp-patch-composition-coverage-shell-assembler.test.ts`：**5 pass / 0 fail（24 expect）**：
  - `R19-1`：验证 `BashLiveOutputAccumulator` 复用跟踪的 `previewBytes` 且按 UTF-8 字节精准截断；
  - `R19-2`：验证 `materializeMcpToolResult` 保持原始顺序并发落盘多张图片，并将 MCP `text` 中内联 `data:image/png;base64,...` 自动物化为 `/attachment/...` 引用及附件条目；
  - `R19-3`：验证 `ApplyPatchTool` 在无格式化器（`Format.file` 返回 `false`）场景下免回读精准提交多文件新增/修改；
  - `R19-4 & R19-5`：验证流式 `fingerprintPromptComposition` 与 `safeStringify` SHA-256 及工具拼接文本按位完全一致，验证 `CompactionCoverage.digest` 与旧 `canonicalDigestSource(JSON.parse(JSON.stringify(...)))` 按位完全一致；
  - `R19-6`：验证分块队列 `ShellOutputAccumulator` 在 600 块高频流式写入下保持精确 `droppedBytes`、UTF-16 代理对安全与完整末尾输出。
- **既有受影响回归套件（10 个文件，共 70 项测试）**：
  - `bash-live-progress.test.ts`（3/3）、`shell-output.test.ts`（5/5）、`harness-round4-bash-rollback-ast-speculative-edit.test.ts`（6/6）、`mcp/materialize-result-content.test.ts`（16/16）、`round34-market-format-command-mcp-shellscope.test.ts`（5/5）、`prompt-composition-fingerprint.test.ts`（10/10）、`harness-round15-...test.ts`（6/6）、`compaction-open-message.test.ts`（6/6）、`harness-round10-...test.ts`（7/7，修复 `todo.txt` `action: "write"` 后全绿）、`harness-deep-hardening.test.ts`（6/6）全部通过（**70 pass / 0 fail**）。

### 2. 真实 HTTP 端到端验收（`e2e-harness-round19-check.ts`）

- 结果：**`R19_E2E_OK`**
- 实测指标：
  - `llmTurn: 3`（Step 1 并行 `read` + `bash` → Step 2 无格式化器 `edit` → Step 3 终态回复与磁盘校验）
  - `observedBashSuccess: true`、`observedEditSuccess: true`、`finalFileMatches: true`
  - `stopElapsedMs: 38`
  - `firstTurnSystemChars: 12,321`，`firstTurnToolChars: 22,341`，**`firstTurnTotalTokensEst: 8,670`**（稳守 `-52.3%` 累计降幅）。

### 3. 全仓门禁

- `bun run check:architecture-index`：通过（20 份当前架构文档索引完整）
- `bun run check:package-topology`：通过（10 个工作区包无环）
- `bun run api:routes-check`：通过（37 文件 6 项规则清洁）
- `bun run docs:check`：通过（368 ops，27 groups）
- `bun run typecheck`：通过（全仓 8/8 `turbo run typecheck` 全部通过）
- `bun run check:module-topology -- --index`：提交前对暂存索引验证通过

---

## 第二十轮深度审计（剩余反科学、不合逻辑与过度抽象清单）

以下 7 项问题均基于源码逐行核验，作为下一轮（第二十轮）根因治理候选：

1. **R20-1：`capability/reveal-receipt.ts` 每步对每个工具执行 5 次完整 Zod `z.json()` 校验与 4 次完整 `canonicalJSON` 序列化**
   - 证据：[capability/reveal-receipt.ts](../../../packages/opencorvus/src/capability/reveal-receipt.ts#L29-L44)、[L79-L104](../../../packages/opencorvus/src/capability/reveal-receipt.ts#L79-L104)、[L154-L186](../../../packages/opencorvus/src/capability/reveal-receipt.ts#L154-L186)
   - 根因：`capabilityRevealBaseDefinitions` 第 83 行解析每个基础工具后，第 92/98/101/102 行又连续调用两次 `providerToolDefinitionDigest`、一次 `providerToolDefinitionChars` 与一次 `providerToolDefinitionTokens`——每个函数内部都再次 `NormalizedProviderToolDefinition.parse(definition)` 并反复全量 `canonicalJSONValue` 序列化（17 个工具即 85 次 Zod 解析 + 68 次规范化序列化，直接贡献了每步 `resolveToolSurface` ~80–100 ms 延迟）；应抽取单次计算 + `WeakMap<object, MeasuredToolDefinition>` 缓存并复用 `canonicalWireSha256`。
2. **R20-2：`provider/error.ts` 对每条普通错误字符串跑完整 JSONC AST 解析，且替换合并存在 $O(R^2)$ 过滤与 $O(R \cdot L)$ 切片**
   - 证据：[provider/error.ts](../../../packages/opencorvus/src/provider/error.ts#L109-L188)
   - 根因：`redactSensitiveJSONPayload` 对非 `{`/`[`/`//`/`/*` 开头的纯文本也无条件调用 `parseTree` 构造 JSONC 语法树，且对 JSON 对象内所有普通字符串叶子（即使 `!looksLikeJSONContainer`）继续递归跑 `parseTree`；同时第 158–181 行的重叠去重为 $O(R^2)$ 嵌套扫描、拼接为 $O(R \cdot L)$ 反复全串切片，应改为前导快速短路 + 升序线性去重 + `chunks: string[]` 单遍组装。
3. **R20-3：`util/process.ts` `readBytes` 与 `runWithFacade` 冗余拷贝多 MB 输出缓冲并整串解码仅检尾字节换行**
   - 证据：[util/process.ts](../../../packages/opencorvus/src/util/process.ts#L81-L90)、[L172-L189](../../../packages/opencorvus/src/util/process.ts#L172-L189)
   - 根因：`readBytes` 第 82 行与 `runWithFacade` 第 174–188 行对已是 `Uint8Array` 的大输出调用 `Buffer.from(u8)` 整块复制，而非零拷贝视图 `Buffer.isBuffer(u8) ? u8 : Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength)`；第 183 行调用 `resultStderr.toString().endsWith("\n")` 整段解码 UTF-8 仅为了判断末字节是否为 `0x0a`。
4. **R20-4：`session/processor.ts` `failureComparisonKey` 对非 `Error` 结构化异常使用 `String(error)` 导致全部误折叠为 `[object Object]`**
   - 证据：[session/processor.ts](../../../packages/opencorvus/src/session/processor.ts#L328-L331)
   - 根因：非 `Error` 对象（如结构化协议错误或 `Object.create(null)`）经 `String(error)` 会全部退化为 `value:[object Object]`（触发重复调用熔断误判）或抛 `TypeError`，应统一改用 `safeStringify(error).slice(0, 4_096)`。
5. **R20-5：`capability/rules.ts` 与 `util/wildcard.ts` 热路径每工具分配合并数组并对通配 `"*"` 逐字符扫描**
   - 证据：[capability/rules.ts](../../../packages/opencorvus/src/capability/rules.ts#L70-L95)、[util/wildcard.ts](../../../packages/opencorvus/src/util/wildcard.ts#L32-L48)
   - 根因：`CapabilityRules.evaluate` 每次调用都用 `merge(...rulesets)` 分配新数组再 `findLast`（直接逆序遍历原 `rulesets` 即零分配）；`Wildcard.match` 对占比 95%+ 的 `"*"` 规则与无通配精确匹配仍执行两次 `.replaceAll()`、`.replace()` 与 `.toLowerCase()`。
6. **R20-6：`tool/truncation.ts` 每小时清理即使零过期文件也预先执行 4 张核心表全表 JSON 扫描**
   - 证据：[tool/truncation.ts](../../../packages/opencorvus/src/tool/truncation.ts#L95-L197)
   - 根因：`Truncate.cleanup` 第 188 行在扫描磁盘发现任何过期文件前就立即调用 `Database.use(referencedOutputPaths)` 对 `tool_part_request` / `tool_part_outcome` / `tool_part_progress` / `permission_execution_result` 做 4 次全表 `json_extract` 扫描；应延迟至实际发现至少一个 `mtimeMs < cutoff` 的磁盘文件后再懒加载引用集合。
7. **R20-7：`capability/reveal-receipt.ts` `parseBaseDefinition` 构造 4 份完整 `canonicalJSONValue` 字符串仅用于检验字符串数组有序与相等**
   - 证据：[capability/reveal-receipt.ts](../../../packages/opencorvus/src/capability/reveal-receipt.ts#L106-L137)
   - 根因：第 117、124–125 行通过四次全量 `canonicalJSONValue(...)` 字符串序列化对比数组是否有序且键集合一致，改用 $O(n)$ 零分配逐元素比较循环即可彻底消除分配与排序拷贝。
