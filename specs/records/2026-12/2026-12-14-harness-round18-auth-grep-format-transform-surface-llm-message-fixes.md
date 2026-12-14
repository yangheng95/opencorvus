# Harness 第十八轮根因治理（`Auth` 动态路径与纳秒 `stat` 缓存、`SearchCode` 批量 stat 取消/超时与单遍脱敏、`Format.file` 布尔回执免写后回读及零分配计行、`base64`/`text-mime`/`ProviderTransform` 零分配校验与并发内联、`ToolSurfaceResolver` 消除重复授权提取与嵌套扫描、`LLM.prepare` 单次键枚举与步骤零预算复用及 `Message.fromError` 全量瞬态网络错误码与 `safeStringify`）与第十九轮深度审计方案

## Recall

### 1. 用户原始要求

在第十七轮 7 大支柱根因治理交付（`b37d54e00`，真实 HTTP E2E 首轮估算 Token 稳守 `8,670`、累计降幅 `-52.3%`）并输出第十八轮深度审计结论后，用户指令继续实施第十八轮治理方案、完成端到端测试，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R18-1（`auth/index.ts` 动态凭据路径与纳秒 `stat` 缓存）**：
   - 在 [auth/index.ts](../../../packages/opencorvus/src/auth/index.ts) 中：
     - 将模块加载期冻结的 `const filepath = path.join(Global.Path.data, "auth.json")` 改为动态解析 `authFilePath()`；
     - 在只读路径（`Auth.get` / `Auth.all` / `Auth.inspect`）通过 `fs.stat(fp, { bigint: true })` 按 `(fp, ino, size, mtimeNs, ctimeNs)` 缓存已通过 Zod 校验的解析结果，避免每轮 LLM 调用重复读盘、`JSON.parse` 与全量 Provider 校验；写入路径（`mutate`/`writeEntries`）始终绕过缓存并在写前/写后立即失效，错误永不缓存。
2. **Pillar R18-2（`tool/grep.ts` 批量 `stat` 取消/超时守卫与单遍内联脱敏）**：
   - 在 [tool/grep.ts](../../../packages/opencorvus/src/tool/grep.ts) 中：
     - 为 `statMtimesConcurrently` 传入 `abort: AbortSignal` 与 `deadlineAt: number`，在每个 32 并发批次边界检查取消与截止时间；
     - 消除第 392 行与第 426 行的两次冗余 `redactInlinePayloads` 全量重扫，保留第 379 行带偏移维护的单遍行内容脱敏，并对唯一文件路径仅在含 `"data:"` 时按需脱敏。
3. **Pillar R18-3（`format/index.ts`、`tool/write.ts`、`tool/edit.ts` 无格式化器免写后回读与零分配计行）**：
   - 在 [format/index.ts](../../../packages/opencorvus/src/format/index.ts) 中：`Format.file` 返回 `Promise<boolean>`（实际执行至少一个格式化器返回 `true`，无匹配格式化器返回 `false`）；
   - 在 [tool/write.ts](../../../packages/opencorvus/src/tool/write.ts) 与 [tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts) 中：当 `Format.file` 返回 `false` 时跳过冗余的 `files.readFile` + UTF-8 二次解码，直接复用已写入字节与文本；`write.ts` 超大文件分支改用零分配换行扫描替代 `contentNew.split("\n").length`。
4. **Pillar R18-4（`util/base64.ts`、`session/text-mime.ts`、`provider/transform.ts` 零分配严格 base64 校验、单次解码与并发附件内联）**：
   - 在 [util/base64.ts](../../../packages/opencorvus/src/util/base64.ts) 中：导出零分配严格规范 base64 校验原语 `assertRawBase64Payload`（基于尾部填充位掩码校验，语义与原 `Buffer` 往返重编码 100% 等价），消除 `decodeRawBase64Payload` 的整图 `bytes.toString("base64")` 冗余分配；
   - 在 [session/text-mime.ts](../../../packages/opencorvus/src/session/text-mime.ts) 中：导出 `assertValidDataUrlBase64` 并修复 `decodeDataUrlBase64Bytes` 连续两次解码同一多 MB base64 载荷的问题；
   - 在 [provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts) 中：`unsupportedParts` 改用零分配 `assertValidDataUrlBase64` 与 `indexOf(";")` MIME 提取（消除两次 `toString()`、每步丢弃型多 MB `Buffer` 解码及 `.split(";")` 整串切分）；`inlineLocalAttachments` 同步快路径跳过无 `file` 消息并并发内联多文件消息；将 `GPT5_NATIVE_SDKS` 提升为模块常量。
5. **Pillar R18-5（`tool/surface-resolver.ts` 单次授权提取、$O(1)$ 延续过滤与技能资格缓存复用）**：
   - 在 [tool/surface-resolver.ts](../../../packages/opencorvus/src/tool/surface-resolver.ts) 中：
     - `input.liveCatalog` 分支仅调用一次 `harnessGrantedRefs(input.harnessGrants, "execute")`；
     - `continuedRefs` 循环以 `Set`/`Map` 替换嵌套 `.includes()` + `.find()`；
     - `finalizeSkillSurface` 复用同一 `(currentCatalog, executionHarnessProjection)` 下的基础工具资格与允许技能名，避免重复全表遍历。
6. **Pillar R18-6（`session/llm.ts` 单次 `Object.keys(tools)`、零拷贝单块系统文本与 `prepareStep` 零变更预算复用）**：
   - 在 [session/llm.ts](../../../packages/opencorvus/src/session/llm.ts) 中：
     - 单次提取 `toolKeys = Object.keys(tools)` 供多处复用；
     - 单块 `system` 直接取 `system[0]!` 避免无谓 `join("\n")`；
     - `prepareStep` 在 `step.stepNumber === 0` 且 `prepared` 未改动 `messages`/`instructions`/`activeTools` 时直接复用 `prevalidatedBudget`，避免重复全历史 `RequestBudget.estimate`。
7. **Pillar R18-7（`util/stream-activity.ts` + `session/message.ts` 共享瞬态传输错误码集合、静态错误 Schema 与 `safeStringify` 兜底）**：
   - 在 [util/stream-activity.ts](../../../packages/opencorvus/src/util/stream-activity.ts) 中导出单一事实源 `isTransientTransportErrorCode`；
   - 在 [session/message.ts](../../../packages/opencorvus/src/session/message.ts) 中：提升 `AssistantErrorSchema = Assistant.shape.error.unwrap()` 为静态常量；在 `Message.fromError` 中将全部瞬态传输错误码归类为可重试 `Message.APIError`（保留 `ECONNRESET` 原文案）；第 1940 行兜底路径改用 `safeStringify(e)` 替换裸 `JSON.stringify(e)`。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round18-auth-grep-format-transform-surface-llm-message.test.ts`；
   - 运行受影响既有回归套件（`auth-config-read-authority.test.ts`、`harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts`、`harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts`、`tool/write-attachment.test.ts`、`harness-deep-hardening.test.ts`、`harness-round17-...test.ts`）；
   - 运行真实 HTTP 端到端验证（`R18_E2E_OK`，首轮估算 Token 稳守 `<= 8,700`、工具闭环完整、停机干净）；
   - 全仓门禁通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
9. **第十九轮深度审计**：排查剩余未深审核心路径（如 `session/processor.ts`、`session/prompt.ts`、`session/prompt-assembler.ts`、`session/compaction-handoff.ts`、`tool/bash.ts`、`tool/apply_patch.ts`、`mcp/index.ts` 等），输出带精确文件与行号证据的下一轮根因清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `auth/index.ts`、`auth-config-read-authority.test.ts`、`tool/grep.ts`、`format/index.ts`、`tool/write.ts`、`tool/edit.ts`、`tool/execution-files.ts`、`util/base64.ts`、`session/text-mime.ts`、`provider/transform.ts`、`tool/surface-resolver.ts`、`session/llm.ts` 与 `session/message.ts`，并全仓搜索全部调用方。

---

## 问题深度与影响面分析

- **R18-1 (`auth/index.ts`)**：解除模块加载期路径冻结，以纳秒 `stat` 缓存消除每轮 LLM 请求读盘与全量 Zod 校验开销，同时保证跨进程原子写与故障错误立即可见。
- **R18-2 (`tool/grep.ts`)**：补齐批量 `stat` 的取消与截止时间响应，并消除命中结果的两次冗余全量正则脱敏扫描。
- **R18-3 (`format/index.ts`, `tool/write.ts`, `tool/edit.ts`)**：消除 95%+ 无格式化器场景下的写后冗余整文件回读与 UTF-8 解码，消除大文件写入时的 `split("\n")` 巨型数组分配。
- **R18-4 (`util/base64.ts`, `session/text-mime.ts`, `provider/transform.ts`)**：根治 `decodeDataUrlBase64Bytes` 双重解码与 `unsupportedParts` 每步丢弃型整图解码/切分，显著降低多图长会话的内存峰值与每步延迟。
- **R18-5 (`tool/surface-resolver.ts`)**：削减每步工具面装配中的重复遍历、重复授权提取与嵌套线性扫描。
- **R18-6 (`session/llm.ts`)**：消除单次请求内重复 `Object.keys(tools)`、单块系统提示词无谓拷贝及步骤 0 重复全历史预算重算。
- **R18-7 (`util/stream-activity.ts`, `session/message.ts`)**：收敛瞬态传输错误码为单一事实源，修复 `ETIMEDOUT`/`UND_ERR_*` 等常见断流错误被误判为不可重试 `UnknownError`，并杜绝非 `Error` 对象含 `BigInt`/循环引用导致 `fromError` 崩溃。

---

## 实施步骤

1. 实施 R18-1、R18-2、R18-3：[auth/index.ts](../../../packages/opencorvus/src/auth/index.ts)、[tool/grep.ts](../../../packages/opencorvus/src/tool/grep.ts)、[format/index.ts](../../../packages/opencorvus/src/format/index.ts)、[tool/write.ts](../../../packages/opencorvus/src/tool/write.ts)、[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts)，并按当前 `Auth.Entry` 契约同步更新受触及过期测试 [auth-config-read-authority.test.ts](../../../packages/opencorvus/test/auth-config-read-authority.test.ts#L189)。
2. 实施 R18-4、R18-5、R18-6、R18-7：[util/base64.ts](../../../packages/opencorvus/src/util/base64.ts)、[session/text-mime.ts](../../../packages/opencorvus/src/session/text-mime.ts)、[provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts)、[tool/surface-resolver.ts](../../../packages/opencorvus/src/tool/surface-resolver.ts)、[session/llm.ts](../../../packages/opencorvus/src/session/llm.ts)、[util/stream-activity.ts](../../../packages/opencorvus/src/util/stream-activity.ts)、[session/message.ts](../../../packages/opencorvus/src/session/message.ts)（并顺带移除 `import { type SystemError } from "bun"` 宿主绑定）。
3. 编写聚焦正向测试与真实 HTTP E2E 验证，运行受影响回归套件与全仓门禁。
4. 完成第十九轮深度审计并将实测指标与审计结论回写本文。

---

## 第十八轮实施与验收证据

### 1. 单元测试与既有回归套件

- **聚焦正向测试** `packages/opencorvus/test/harness-round18-auth-grep-format-transform-surface-llm-message.test.ts`：**4 pass / 0 fail（48 expect）**：
  - `R18-1`：验证 `Auth.get` 跨纳秒 `stat` 命中缓存且写/删操作即时生效；
  - `R18-2 & R18-3`：验证无格式化器时 `Format.file` 返回 `false`、`WriteTool`（含 `> 256 KB` 大文件零分配 `countLines`）与 `EditTool`（创建/修改）在免回读路径下输出精确字节与行数，且 `SearchCodeTool` 单遍脱敏内联 base64 `data:` URL；
  - `R18-4`：验证 `assertRawBase64Payload`/`decodeRawBase64Payload`/`assertValidDataUrlBase64` 零分配严格校验（含非规范尾位 `AB==`/`AAB=` 拒绝），以及 `ProviderTransform.message` 正确拦截非视觉模型图片与无效 base64；
  - `R18-7`：验证 `isTransientTransportErrorCode` 与 `Message.fromError` 将 `ECONNRESET`/`ETIMEDOUT`/`UND_ERR_HEADERS_TIMEOUT` 归类为可重试 `APIError`，且对含 `BigInt`/循环引用/`undefined` 的非 `Error` 抛出值安全生成 `UnknownError`。
- **既有受影响回归套件（7 个文件，共 47 项测试）**：
  - `auth-config-read-authority.test.ts`（7/7）、`tool/write-attachment.test.ts`（13/13，含孤立代理对 UTF-8 字节对照测试）、`round33-patch-auth-gitlock-filetime.test.ts`（3/3）、`harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts`（7/7）、`harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts`（6/6）、`harness-deep-hardening.test.ts`（6/6）、`harness-round17-...test.ts`（5/5）全部通过（**47 pass / 0 fail**）。

### 2. 真实 HTTP 端到端验收（`e2e-harness-round18-check.ts`）

- 结果：**`R18_E2E_OK`**
- 实测指标：
  - `llmTurn: 3`（Step 1 并行 `search_code` + `read` → Step 2 无格式化器 `edit` + `write` → Step 3 终态回复与磁盘核验）
  - `observedGrepSuccess: true`、`observedReadSuccess: true`、`observedEditSuccess: true`、`observedWriteSuccess: true`、`finalFilesMatch: true`
  - `stopElapsedMs: 56`
  - `firstTurnSystemChars: 12,321`，`firstTurnToolChars: 22,341`，**`firstTurnTotalTokensEst: 8,670`**（稳守 `-52.3%` 累计降幅）。

### 3. 全仓门禁

- `bun run check:architecture-index`：通过（20 份当前架构文档索引完整）
- `bun run check:package-topology`：通过（10 个工作区包无环）
- `bun run api:routes-check`：通过（37 文件 6 项规则清洁）
- `bun run docs:check`：通过（368 ops，27 groups）
- `bun run typecheck`：通过（含修复 `auth/index.ts` `BigIntStats` 类型后全仓 typecheck 通过）
- `bun run check:module-topology -- --index`：提交前对暂存索引验证通过

---

## 第十九轮深度审计（剩余反科学、不合逻辑与过度抽象清单）

以下 7 项问题均基于源码逐行核验，作为下一轮（第十九轮）根因治理候选：

1. **R19-1：`tool/bash.ts` `bashMetadataOutput` 截断未守卫 UTF-16 代理对，且 `bashLiveProgressMetadata` 重复计算常量/预览 UTF-8 字节长**
   - 证据：[tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts#L77-L118)
   - 根因：`bashMetadataOutput` 第 79 行 `safe.slice(0, MAX_METADATA_LENGTH)` 未调用已导入的 `splitsSurrogatePair` 守卫（可能劈断表情/扩展汉字代理对）；`bashLiveProgressMetadata` 每次进度发布都重复计算常量 `Buffer.byteLength("\n\n...", "utf8")` 与 `Buffer.byteLength(preview, "utf8")`（而 `BashLiveOutputAccumulator` 已维护 `this.previewBytes`）。
2. **R19-2：`mcp/materialize.ts` 多附件串行落盘且 MCP `text` 项未物化/脱敏内联 `data:` base64**
   - 证据：[mcp/materialize.ts](../../../packages/opencorvus/src/mcp/materialize.ts#L46-L92)、[tool/surface-resolver.ts](../../../packages/opencorvus/src/tool/surface-resolver.ts#L1107-L1131)
   - 根因：`materializeMcpToolResult` 在 `for` 循环内逐条串行 `await AttachmentStore.write`，多截图/多资源返回平白增加串行磁盘延迟；更严重的是 `contentItem.type === "text"` 原样拼接后直接送入 `Truncate.output`，绕过了内联 `data:<mime>;base64,...` 落盘与脱敏边界。
3. **R19-3：`tool/apply_patch.ts` 批量补丁在 `Format.file` 返回 `false` 时仍强制回读每个已写文件**
   - 证据：[tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts#L286-L293)
   - 根因：现 `Format.file` 已返回布尔值表示是否实际执行了格式化器，但 `apply_patch.ts` 仍对每个 `edited` 文件无条件 `taskFileHost.readFile(edited)` + UTF-8 解码，多文件补丁产生 N 次冗余磁盘读盘。
4. **R19-4：`session/prompt-composition.ts` `fingerprintPromptComposition` 每轮对每条历史消息全量 `safeStringify` 构造多 MB 临时串仅用于 SHA-256**
   - 证据：[session/prompt-composition.ts](../../../packages/opencorvus/src/session/prompt-composition.ts#L106-L159)
   - 根因：启用 `AgentTrace` 时，第 149 行对每条历史消息（含多 MB base64 图片）整条 `safeStringify` 成大字符串仅为了传入 `sha256` 后立即丢弃，且第 143 行将全部工具 Schema 拼成单一大串再哈希；改用流式哈希遍历（`crypto.Hash.update` 逐字段写入，免整串物化）可消除巨量瞬时堆分配。
5. **R19-5：`session/compaction-coverage.ts` `digest`/`diagnosticsDigest` 用 `JSON.parse(JSON.stringify(...))` 深拷贝整块消息再算哈希，且 `coveredDiagnostics` 对未覆盖消息也计算摘要**
   - 证据：[session/compaction-coverage.ts](../../../packages/opencorvus/src/session/compaction-coverage.ts#L37-L58)、[L84-L101](../../../packages/opencorvus/src/session/compaction-coverage.ts#L84-L101)
   - 根因：`digest` 与 `diagnosticsDigest` 先 `JSON.stringify` 再 `JSON.parse` 再 `canonicalDigestSource`（三次全树遍历与两次整块内存拷贝）只为去除 `undefined` 键并求 `.sha256`；`coveredDiagnostics` 第 97 行未先判断 `bindings.has(message.info.id)` 就对每条助手消息先算 `diagnosticsDigest(message.info)`。
6. **R19-6：`shell/output.ts` `ShellOutputAccumulator` 超出 512 KB 上限后每 4 KB 分块都复制切片整段 512 KB 字符串（$O(N \cdot C)$ GC 抖动）**
   - 证据：[shell/output.ts](../../../packages/opencorvus/src/shell/output.ts#L31-L38)、[L56-L63](../../../packages/opencorvus/src/shell/output.ts#L56-L63)
   - 根因：长日志命令超 `maxRetainedChars` 后，每到达一个 4 KB chunk 都会执行 `value.text = value.text.slice(overflow)` 拷贝整段 512 KB 字符串；引入滞回高水位（如 `2 * maxRetainedChars` 或分块队列 + 结束/读取时按需收敛）可将总拷贝量压低两个数量级。
7. **R19-7：`session/prompt-assembler.ts` 重复过滤 `volatileCallerSystem` 与重复字符串拼接**
   - 证据：[session/prompt-assembler.ts](../../../packages/opencorvus/src/session/prompt-assembler.ts#L76-L93)
   - 根因：第 79 行已以 `if (!text) return` 过滤空串，第 92 行仍冗余执行 `volatileCallerSystem.filter((x) => x)`，且第 106 行对无空项的组合块再次多次数组展开与过滤。
