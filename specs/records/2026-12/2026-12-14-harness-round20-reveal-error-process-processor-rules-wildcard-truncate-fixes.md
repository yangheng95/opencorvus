# Harness 第二十轮根因治理（`reveal-receipt` 单次测量与不可变 `WeakMap` 缓存及零分配有序性检验、`ProviderError` JSONC 快速短路与 $O(R \log R)$ 线性脱敏组装、`Process` 零拷贝 `Uint8Array` 视图与末字节直检、`SessionProcessor` 结构化失败签名 `safeStringify`、`CapabilityRules`/`Wildcard` 逆序零分配求值与通配短路及 `Truncate.cleanup` 懒加载引用扫描）与第二十一轮深度审计方案

## Recall

### 1. 用户原始要求

在第十九轮 7 大支柱根因治理交付（`1d8e4b247`，真实 HTTP E2E 首轮估算 Token 稳守 `8,670`、累计降幅 `-52.3%`）并输出第二十轮深度审计结论后，用户指令继续实施第二十轮治理方案、完成端到端测试，并持续排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R20-1 & R20-7（`capability/reveal-receipt.ts` 单次测量 + 不可变 `WeakMap` 缓存及零分配数组检验）**：
   - 在 [capability/reveal-receipt.ts](../../../packages/opencorvus/src/capability/reveal-receipt.ts) 中：
     - 抽取单次测量原语 `measureParsedToolDefinition(parsed)`：一次调用 `canonicalJSONValue(parsed.input_schema)` 拼接固定 4 键规范载荷，一次性得到按位等价的 `{ digest, chars, tokens }`（对 `Object.isFrozen` 的不可变对象经 `WeakMap` 缓存，永不因就地变更返回脏数据）；
     - `capabilityRevealBaseDefinitions`、`assertCapabilityToolDefinitionBudget` 与 `ActivatedCapability.superRefine` 全面复用单次测量，将每步每工具 5 次完整 Zod `z.json()` 校验 + 4 次全量规范化序列化降至 1 次；
     - `parseBaseDefinition` 用 $O(n)$ 零分配逐项比较循环替换 4 次 `canonicalJSONValue(...)` 数组序列化比较。
2. **Pillar R20-2（`provider/error.ts` JSONC 快速短路与 $O(R \log R)$ 线性脱敏组装）**：
   - 在 [provider/error.ts](../../../packages/opencorvus/src/provider/error.ts) 中：
     - 新增 `looksLikeJsonOrComment(input)` 首非空白字符守卫（允许 `{`/`[`/`"`/`//`/`/*`），跳过普通错误文本与 JSON 普通字符串叶子上的全量 `jsonc-parser` `parseTree` + `createScanner` 语法树解析；
     - 将 `nonOverlapping` 替换合并从 $O(R^2)$ 嵌套过滤 + $O(R \cdot L)$ 反复全串切片重写为升序排序 $O(R \log R)$ 单遍容器去重 + `chunks: string[]` 线性 $O(L)$ 组装。
3. **Pillar R20-3（`util/process.ts` 零拷贝 `Uint8Array` 视图与末字节直检）**：
   - 在 [util/process.ts](../../../packages/opencorvus/src/util/process.ts) 中：
     - `readBytes` 与 `runWithFacade` 对 `Uint8Array` 使用零拷贝 `toBufferView(bytes)`（`Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)`），消除大输出二次整块复制；
     - 第 183 行改用末字节检查 `resultStderr[resultStderr.length - 1] !== 10` 替代整段 `resultStderr.toString().endsWith("\n")` 解码。
4. **Pillar R20-4（`session/processor.ts` 结构化非 `Error` 异常安全比较键）**：
   - 在 [session/processor.ts](../../../packages/opencorvus/src/session/processor.ts) 中：
     - `failureComparisonKey` 对非 `Error`/非字符串对象改用 `safeStringify(error).slice(0, 4_096)`，避免不同结构化异常全部退化为 `value:[object Object]` 误触重复调用熔断，且兼容无原型对象与 `BigInt`/循环引用。
5. **Pillar R20-5（`capability/rules.ts` 与 `util/wildcard.ts` 逆序零分配求值与热路径短路）**：
   - 在 [capability/rules.ts](../../../packages/opencorvus/src/capability/rules.ts) 中：`CapabilityRules.evaluate` 直接逆序双层循环扫描 `rulesets`，消除每次调用 `merge(...rulesets)` 的数组分配；
   - 在 [util/wildcard.ts](../../../packages/opencorvus/src/util/wildcard.ts) 中：为 `pattern === "*"` 与无通配/无反斜杠字面匹配增加零分配快路径，保留 Windows 大小写不敏感与 `" *"` 可选尾段语义。
6. **Pillar R20-6（`tool/truncation.ts` 清理阶段懒加载数据库引用集合）**：
   - 在 [tool/truncation.ts](../../../packages/opencorvus/src/tool/truncation.ts) 中：
     - `Truncate.cleanup` 仅在磁盘扫描实际发现至少一个 `mtimeMs < cutoff` 的过期候选文件时才执行 `Database.use(referencedOutputPaths)` 的 4 张表全表 `json_extract` 扫描，零过期文件时零 SQLite 扫描。
7. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round20-reveal-error-process-processor-rules-wildcard-truncate.test.ts`；
   - 运行受影响既有回归套件（`capability/reveal-receipt.test.ts`、`capability/reveal-owner.test.ts`、`capability/rules.test.ts`、`provider-error-redaction.test.ts`、`round12-cors-watchdog-wildcard.test.ts`、`round35-tool-boundary-http-truncation-deadline.test.ts`、`harness-round11-...test.ts`、`harness-deep-hardening.test.ts`）；
   - 运行真实 HTTP 端到端验证（`R20_E2E_OK`，核验 `resolveToolSurface` 耗时与首轮估算 Token 稳守 `<= 8,700`、停机干净）；
   - 全仓门禁通过：`typecheck`、`check:module-topology -- --index`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`docs:check`。
8. **第二十一轮深度审计**：排查剩余未深审核心路径（如 `session/prompt.ts`、`tool/read.ts`、`tool/run-script.ts`、`runtime/tool-pipeline.ts`、`provider/vendor-messages.ts`、`session/system.ts`、`util/filesystem.ts` 等），输出带精确文件与行号证据的下一轮根因清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 严格保证 `providerToolDefinitionDigest`/`Chars`/`Tokens` 与原 `canonicalDigestSource("provider-tool-definition-v2", parsed)` 按位等价，且可变未冻结对象不发生脏缓存。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `capability/reveal-receipt.ts`、`provider/error.ts`、`util/process.ts`、`session/processor.ts`、`capability/rules.ts`、`util/wildcard.ts` 与 `tool/truncation.ts`，并全仓检索全部相关测试。

---

## 问题深度与影响面分析

- **R20-1 & R20-7 (`capability/reveal-receipt.ts`)**：将每步工具装配中每个工具的 5 次 Zod 解析与 4 次全量 `canonicalJSON` 序列化合并为 1 次，并消除 `parseBaseDefinition` 的 4 次数组规范化序列化。
- **R20-2 (`provider/error.ts`)**：消除纯文本错误与 JSON 普通字符串叶子上的无效 JSONC AST 解析，并将多处脱敏替换的复杂度从 $O(R^2 + R \cdot L)$ 降至 $O(R \log R + L)$。
- **R20-3 (`util/process.ts`)**：消除子进程多 MB 输出的冗余 `Buffer` 拷贝与无谓 UTF-8 解码。
- **R20-4 (`session/processor.ts`)**：修复非 `Error` 异常对象全部折叠为 `[object Object]` 导致的重复调用守卫误判。
- **R20-5 (`capability/rules.ts`, `util/wildcard.ts`)**：消除高频工具可见性检查中的数组分配与 `"*"` 逐字符扫描。
- **R20-6 (`tool/truncation.ts`)**：消除每小时定时清理在零过期文件时的 4 张核心表全表 SQLite JSON 扫描。

---

## 实施步骤

1. 实施 R20-1、R20-7、R20-2、R20-3：[capability/reveal-receipt.ts](../../../packages/opencorvus/src/capability/reveal-receipt.ts)、[provider/error.ts](../../../packages/opencorvus/src/provider/error.ts)、[util/process.ts](../../../packages/opencorvus/src/util/process.ts)。
2. 实施 R20-4、R20-5、R20-6：[session/processor.ts](../../../packages/opencorvus/src/session/processor.ts)、[capability/rules.ts](../../../packages/opencorvus/src/capability/rules.ts)、[util/wildcard.ts](../../../packages/opencorvus/src/util/wildcard.ts)、[tool/truncation.ts](../../../packages/opencorvus/src/tool/truncation.ts)。
3. 编写聚焦正向测试 [harness-round20-reveal-error-process-processor-rules-wildcard-truncate.test.ts](../../../packages/opencorvus/test/harness-round20-reveal-error-process-processor-rules-wildcard-truncate.test.ts)，并按当前 `EDIT_TOOLS` 契约同步更新既有过期测试 [capability/rules.test.ts](../../../packages/opencorvus/test/capability/rules.test.ts)（清理已于 `b27d6054d` 移除的 `patch`/`multiedit` 遗留条目）；完成真实 HTTP 端到端验证、受影响回归套件与全仓门禁。
4. 完成第二十一轮深度审计并将实测指标与审计结论回写本文。

---

## 第二十轮验收实测证据

- **聚焦正向行为测试**：
  - `bun test --timeout 30000 packages/opencorvus/test/harness-round20-reveal-error-process-processor-rules-wildcard-truncate.test.ts packages/opencorvus/test/capability/rules.test.ts` → **10 pass / 0 fail**（45 assertions）。
- **受影响既有回归套件（8 个测试文件）**：
  - `harness-deep-hardening.test.ts`（6/6）、`harness-round11-read-edit-format-bash-authority-truncate-transform.test.ts`（6/6）、`provider-error-redaction.test.ts`（5/5）、`round12-cors-watchdog-wildcard.test.ts`（6/6）、`round35-tool-boundary-http-truncation-deadline.test.ts`（4/4）、`capability/reveal-owner.test.ts`（9/9，含跨进程 CAS 校验）、`capability/reveal-receipt.test.ts`（4/4）、`capability/rules.test.ts`（5/5）→ 合计 **45 pass / 0 fail**。
- **真实 HTTP 端到端验证（Live HTTP E2E）**：
  - 结果：**`R20_E2E_OK`**
  - 实测指标：`{"llmTurn":3,"firstTurnSystemChars":12321,"firstTurnToolChars":22349,"firstTurnTotalTokensEst":8672,"observedReadSuccess":true,"observedEditSuccess":true,"finalFileMatches":true,"stopElapsedMs":59}`
  - 首轮估算总 Token 为 **`8,672`**（相对第二轮基线 `18,166` 累计降低 **`-52.3%`**；较第十九轮 `8,670` 的 `+2` token 差异仅来自第十九轮末为满足 `harness-round10` 契约恢复 `todo.txt` 中 `action: "write"` 的 8 个字符），停机耗时 `59ms`。
- **全仓静态门禁与类型检查**：
  - `bun run check:architecture-index`（20 份当前架构文档全部链接有效）
  - `bun run check:package-topology`（10 个工作区包无依赖/生成环）
  - `bun run api:routes-check`（37 文件 6 条规则通过）
  - `bun run docs:check`（368 ops, 27 groups 通过）
  - `bun run typecheck`（`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types` 与 Turbo 8/8 包全通过）
  - `bun run check:module-topology -- --index`（暂存后复验通过）

---

## 第二十一轮深度审计（剩余核心 Harness 路径）

基于代码实证与真实 E2E 轨迹（尤其关注到 `resolveToolSurface` 在第 2 步仍耗时 ~153ms），对尚未深审的 7 组核心路径开展审计，定位以下 7 项高价值根因问题：

### R21-1：`tool/surface-resolver.ts` 与 `tool/registry.ts` — 每步空查 `exactRuntimeTools(..., [])` 及规范化定义重复计算无法命中冻结缓存

- **精确位置**：
  - [packages/opencorvus/src/tool/surface-resolver.ts](../../../packages/opencorvus/src/tool/surface-resolver.ts#L914-L918)、[L1326](../../../packages/opencorvus/src/tool/surface-resolver.ts#L1326)、[L1494-L1503](../../../packages/opencorvus/src/tool/surface-resolver.ts#L1494-L1503)、[L1528-L1547](../../../packages/opencorvus/src/tool/surface-resolver.ts#L1528-L1547)
  - [packages/opencorvus/src/tool/registry.ts](../../../packages/opencorvus/src/tool/registry.ts#L151-L170)
- **根因**：
  1. `surface-resolver.ts:1528-1547` 在 `activeRegistryIDs.length === 0`（99% 常规步骤未揭示任何新内置工具）时仍无条件调用 `ToolRegistry.exactRuntimeTools(..., [])`，而 `registry.ts:151-170` 在空数组入参下未短路，依次调用 `ids()` → `all()` → `materialize()` → `all()`，白白执行 2 轮全量内置 + 插件工具枚举与集合构造。
  2. `bindRegistryTool`（915 行）调用 `normalizedProviderToolDefinition(item.id, preparedRegistryTool)` 计算 `permissionProviderDigest` 后丢弃结果，随后 1326 行与 1496 行再次为同一 `prepared` 工具构造全新的**非冻结**对象，导致 R20-1 的 `Object.isFrozen` `WeakMap` 缓存完全无法命中，每个常驻工具每步仍做 2 次 `canonicalJSONValue` + SHA-256。
- **治理方案**：
  - `ToolRegistry.exactRuntimeTools` 对 `toolIDs.length === 0` 立即 `return []`，且 `surface-resolver.ts` 在 `activeRegistryIDs.length === 0` 时直接构造空 `Map`；
  - `normalizedProviderToolDefinition` 对产出对象 `Object.freeze` 并在 `WeakMap<object, Map<string, NormalizedProviderToolDefinition>>`（或按 `prepared` 工具实例单次绑定）复用，使每步每工具仅规范化/散列 1 次。

### R21-2：`provider/vendor-messages.ts` — Claude 多尾条/含思考块 prefill 截断漏洞、大小写敏感匹配缺陷及零变更热路径全量对象克隆

- **精确位置**：[packages/opencorvus/src/provider/vendor-messages.ts](../../../packages/opencorvus/src/provider/vendor-messages.ts#L10-L20)、[L41-L111](../../../packages/opencorvus/src/provider/vendor-messages.ts#L41-L111)、[L187-L194](../../../packages/opencorvus/src/provider/vendor-messages.ts#L187-L194)、[L211-L237](../../../packages/opencorvus/src/provider/vendor-messages.ts#L211-L237)、[L252](../../../packages/opencorvus/src/provider/vendor-messages.ts#L252)
- **根因**：
  1. **截断漏洞**：`claudeDropAssistantPrefillTail`（187–194 行）仅判断最后 1 条且要求 `isTextOnlyAssistant`；当末尾存在连续多条无 `tool-call` 的 assistant 叙述消息，或末尾 assistant 消息包含 `reasoning` + `text`（Extended Thinking / 流中断续写）时，未被完全剥离，直接导致 Anthropic/Claude 网关返回 HTTP 400 assistant prefill 错误。
  2. **大小写匹配漏洞**：252 行 `m.api.id.includes("claude")` 区分大小写（而 259 行 Mistral 已用 `.toLowerCase()`），导致 `anthropic.Claude-3-7-Sonnet` 等网关大写 ID 漏过清洗与 prefill 裁剪。
  3. **零变更热路径分配与过时注释**：`claudeSanitizeToolCallIds`、`mistralToolCallIdPadAndSeq` 与 `anthropicFilterEmpty` 在所有消息均合规无需改写时仍全量 `map` 分配新消息与新 `part` 对象；`interleavedReasoning` 对每条 assistant 消息 3 遍扫描 `content`；顶部注释（10–20 行）仍写过时的两阶段描述。
- **治理方案**：
  - 将 `claudeDropAssistantPrefillTail` 改为从尾部循环剥离所有不含 `tool-call` 的 assistant 尾消息（支持 `text`、`reasoning` 与空内容）；
  - 252 行改用 `m.api.id.toLowerCase().includes("claude")`；
  - 各 normalizer 引入写时复制（Copy-on-Write）：无改动的 `part`、`msg` 与 `msgs` 数组原样透传零分配；将 `interleavedReasoning` 合并为单遍循环并同步更新顶部 3 阶段注释。

### R21-3：`runtime/tool-pipeline.ts` — 投机只读工具缺少流心跳续租、`abort()` 监听滞留及 `buildFollowUpToolStepMessages` 原型键未守卫

- **精确位置**：[packages/opencorvus/src/runtime/tool-pipeline.ts](../../../packages/opencorvus/src/runtime/tool-pipeline.ts#L152-L183)、[L304-L316](../../../packages/opencorvus/src/runtime/tool-pipeline.ts#L304-L316)、[L383-L393](../../../packages/opencorvus/src/runtime/tool-pipeline.ts#L383-L393)、[L482](../../../packages/opencorvus/src/runtime/tool-pipeline.ts#L482)
- **根因**：
  1. `startSpeculativeToolExecution`（168 行）调用 `resolveToolExecutionOutput(raw, controller.signal)` 未挂接 `onChunk` 心跳，Phase-2 接管（304–308 行）等待长时流式只读工具期间无法刷新 `input.monitor.observe()`；
  2. `speculative.abort()`（178–182 行）未同步执行 `input.externalAbort.removeEventListener("abort", onExternalAbort)`，若底层任务迟迟不 settle 则监听器滞留至整个会话结束；
  3. 482 行直接读取 `input.tools[outcome.toolName]` 未做 `Object.hasOwn` 守卫（与 251 行不一致），且 388 行 250ms 清理兜底定时器未调用 `.unref?.()`。
- **治理方案**：
  - 为 `SpeculativeToolExecution` 增加 `attachProgress(onChunk: () => void)`，在 Phase-2 接管时转发给 `input.monitor.observe()`；
  - `abort()` 内立即清理 `externalAbort` 监听器；
  - 482 行改用 `Object.hasOwn(input.tools, outcome.toolName)`，388 行定时器增加 `.unref?.()`。

### R21-4：`util/filesystem.ts` — Windows 路径转换每次重编译 RegExp、`size()` 假异步阻塞事件循环及 `contains()` 4 次 `path.parse`

- **精确位置**：[packages/opencorvus/src/util/filesystem.ts](../../../packages/opencorvus/src/util/filesystem.ts#L141-L144)、[L439-L456](../../../packages/opencorvus/src/util/filesystem.ts#L439-L456)、[L488-L505](../../../packages/opencorvus/src/util/filesystem.ts#L488-L505)、[L519-L537](../../../packages/opencorvus/src/util/filesystem.ts#L519-L537)
- **根因**：
  1. Windows 上每次 `Filesystem.resolve(p)` / `windowsPath(p)` 都重复拆分 `OPENCORVUS_WINDOWS_DRIVE_MOUNTS`、建 `Set`、转数组、转义并 `new RegExp(...)`——甚至对 `D:\foo` 等根本不以 `/` 开头的普通原生盘符路径也全量编译正则，`resolve` 单次调用对 `/mnt/d/...` 更是编译两遍；
  2. `Filesystem.size(p)` 声明为 `async` 却调用同步阻塞 `stat(p)`（`statSync`）；
  3. `contains(parent, child)` 内部经两次 `normalizeForCompare` + 两次 `parse(...).root` 重复解析 4 次路径根。
- **治理方案**：
  - 按 `process.env.OPENCORVUS_WINDOWS_DRIVE_MOUNTS` 缓存已编译的挂载正则，并在 `!p.startsWith("/")` 时 `O(1)` 立即短路；
  - `Filesystem.size(p)` 改用非阻塞 `await statAsync(p)`；
  - 提取 `normalizeWithRoot(p)` 使 `contains` 仅调用 2 次 `path.parse`。

### R21-5：`session/instruction.ts` — `clearSession` 漏清 `claims`/`messageSystemPathKeys`、`resolve` 目录树重复归一化及 `@include` 缺扇出上限

- **精确位置**：[packages/opencorvus/src/session/instruction.ts](../../../packages/opencorvus/src/session/instruction.ts#L135-L190)、[L254-L284](../../../packages/opencorvus/src/session/instruction.ts#L254-L284)、[L431-L497](../../../packages/opencorvus/src/session/instruction.ts#L431-L497)
- **根因**：
  1. `resolve`（467–474 行）沿目标文件祖先目录向上循环每层调用 `Filesystem.contains(root, current)` + `normalizeForCompare(current)`，重复做 `path.resolve` + `path.parse`；且 `systemPathKeysForMessage`（441 行）未关联 `sessionID`，直接调无参 `systemPaths()`，若会话存在专属 `EffectiveConfig` 的 `instructions` 配置会产生漏判重复加载；
  2. `clearSession(sessionID)`（153–158 行）未记录并清理归属该会话的 `claims` 与 `messageSystemPathKeys`；
  3. `renderInstructionFile`（254–284 行）虽有环路检测，但对深度/宽扇出的 `@include` 缺少上限保护，异常或误配仓库可拉入海量文件挤爆首轮系统提示。
- **治理方案**：
  - 在 `resolve` 中以一次 `path.relative(rootKey, targetDirKey)` 拆分子目录列表，零重复 `contains`；为 `resolve` 支持可选 `sessionID` 并通过会话索引让 `clearSession` 完整清理关联 `claims`/`messageSystemPathKeys`；
  - 为 `renderInstructionFile` 增加合理的最大递归深度与最大包含文件数上限（例如 `MAX_INCLUDE_DEPTH = 8`、`MAX_INCLUDED_FILES = 64`）。

### R21-6：`tool/dispatcher.ts` & `session/system.ts` — `tool.execute.after` 后无条件整树 base64 正则遍历与 4 套重复手写 LRU 驱逐逻辑

- **精确位置**：
  - [packages/opencorvus/src/tool/dispatcher.ts](../../../packages/opencorvus/src/tool/dispatcher.ts#L25-L40)、[L221-L233](../../../packages/opencorvus/src/tool/dispatcher.ts#L221-L233)
  - [packages/opencorvus/src/session/system.ts](../../../packages/opencorvus/src/session/system.ts#L85-L103)、[L162-L179](../../../packages/opencorvus/src/session/system.ts#L162-L179)、[L200-L241](../../../packages/opencorvus/src/session/system.ts#L200-L241)、[L318-L357](../../../packages/opencorvus/src/session/system.ts#L318-L357)
- **根因**：
  1. `dispatcher.ts:221-232` 在每次标准工具执行后无论是否存在 `tool.execute.after` 钩子订阅者（默认运行时绝大多数场景为 0 个插件钩子），都会在 `Plugin.trigger` 之后递归调用 `containsInlineBase64DataUrl(output)` 扫描整个工具结果树（含数十 KB 文本输出与完整元数据）；
  2. `session/system.ts` 中 `activePrefix`、`sessionCalendar`、`environment` 与 `sessionSkills` 重复手写 4 套 256 槽 Map LRU 读写与驱逐逻辑，维护分散。
- **治理方案**：
  - 在 `Plugin` 暴露或通过 `Plugin.hasHooks("tool.execute.after")`（或无订阅者时跳过 `Plugin.trigger` 与二次 `containsInlineBase64DataUrl` 扫描）消除零插件场景下每次工具调用的冗余整树扫描；
  - 在 `session/system.ts` 中抽一个极简内部 `touchLru` / `setLru` 辅助函数（仅 10 行）消除 4 处重复手写驱逐。

### R21-7：`session/context-budget.ts` — 预测压缩上限与实际溢出判断 1-token 浮点取整分歧、`preserveRecent` 双重计算及非法 `max_context_tokens` 边界缺口

- **精确位置**：[packages/opencorvus/src/session/context-budget.ts](../../../packages/opencorvus/src/session/context-budget.ts#L18-L44)、[L63-L69](../../../packages/opencorvus/src/session/context-budget.ts#L63-L69)、[L79-L104](../../../packages/opencorvus/src/session/context-budget.ts#L79-L104)
- **根因**：
  1. `predictiveLimit`（91 行）计算阈值使用 `Math.floor(usableBudget * ratio)`，而 `isUsageOverflow`（103 行）使用浮点 `usageCount(input.tokens) >= usable(input) * threshold(...)`；当 `usableBudget * ratio` 非整数（如 `131072 * 0.9 = 117964.8`）时，精确命中 `117964` token 会出现两个入口判定相反的 1-token 边界分裂；
  2. `preserveRecent`（63–69 行）调用了两次 `usable(input)`（重复计算两遍 `capacity` 与 `ProviderTransform.maxOutputTokens`）；
  3. `capacity`（30–43 行）未过滤 `explicitCap` 非正/非有限值与 `reserved` 负值/非有限值。
- **治理方案**：
  - 让 `isUsageOverflow` 统一复用 `Math.floor(usableBudget * ratio)`（与 `predictiveLimit.limit` 单一事实源一致）；
  - `preserveRecent` 仅计算一次 `const budget = usable(input)`；
  - 在 `capacity` 中对 `explicitCap`（仅接纳有限正整数）与 `reserved`（非负有限数）做防御性规范化。
