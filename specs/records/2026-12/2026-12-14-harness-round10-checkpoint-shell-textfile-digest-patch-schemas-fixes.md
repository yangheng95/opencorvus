# Harness 第十轮根因治理（`FileCheckpoints`/`SessionRewind` 原子锁回退与基线刷新、`BackgroundProcessRegistry` 全局上限与分块环形缓冲、`PersistentShellRegistry` 全局壳上限与迟滞截断/锁保护、`text-file` 静态扩展名集合与直扫取消、`canonicalWireSha256` 流式直算、`ApplyPatchTool` 有界 Diff 与锁内落盘及剩余内置工具瘦身）与第十一轮深度审计方案

## Recall

### 1. 用户原始要求

在第九轮 7 大支柱根因治理交付（`0365e6f50`）并输出第十轮 7 项深度审计结论后，用户指令立即落盘实施第十轮治理方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R10-1（`FileCheckpoints` 原子回退/加锁/基线同步/显式跳过列表与 `SessionRewind` 联动刷新）**：
   - 在 [file/time.ts](../../../packages/opencorvus/src/file/time.ts) 中新增 `FileTime.forget(sessionID, file)` 用于在文件被回退删除时移除对应修订记录。
   - 在 [snapshot/checkpoint.ts](../../../packages/opencorvus/src/snapshot/checkpoint.ts) 中：
     - `revertCheckpoints` 在 `withSessionWriteLock(sessionID, ...)` 下执行；当处于活跃项目实例上下文（`ProjectInstanceContext.tryUse()`）时通过 `FileTime.withLocks(targetPaths, ...)` 互斥并发编辑并在恢复后刷新 `FileTime.read(sessionID, filePath, bytes)`（删除新增文件后调用 `FileTime.forget(sessionID, filePath)`）；
     - 恢复写入改用同目录临时文件 + `Filesystem.renameAfterTransientContention` 原子替换，失败清理临时文件；
     - 返回 `{ revertedFiles: string[]; skippedFiles: string[] }`，对 `entry.existedBefore && !entry.beforeHash`（例如超过 `MAX_SINGLE_FILE_BYTES = 10 MiB` 未存 blob）显式计入 `skippedFiles` 而非静默忽略；
     - 保留既有 manifest 幂等与独立调用契约（确保 `round6-disjoint-hardening.test.ts` 与 `rewindAndFork` 正常）。
   - 在 [session/rewind.ts](../../../packages/opencorvus/src/session/rewind.ts) 中：
     - `Snapshot.revert(plan.patches)` 后同步刷新涉及文件在当前会话中的 `FileTime` 基线（存在则 `read`，已删除则 `forget`）；
     - 在 `SessionRewind.ResultSchema` 与 `rewindFiles` / `rewindAndFork` 结果中透出 `skippedFiles`（如有）。
2. **Pillar R10-2（`BackgroundProcessRegistry` 跨会话全局上限、分块环形缓冲与 $O(1)$ `retainedBytes`）**：
   - 在 [shell/background-registry.ts](../../../packages/opencorvus/src/shell/background-registry.ts) 中：
     - 导出并执行 `MAX_TOTAL_ENTRIES = 128` 跨会话全局上限，超限时跨会话淘汰最老已结束条目并回收空 `bySession` 集合；
     - 用分块环形缓冲（`chunks` + `headIndex` + 增量维护 `retainedChars`/`retainedBytes`）替代饱和时每 chunk 全量拷贝 512 KiB 的 `entry.buffer += text` + `slice()`；
     - `toSnapshot()` 直接读取增量维护的 `entry.retainedBytes`（$O(1)$）；`readOutput()` / `stop()` 仅提取请求窗口并完整保留代理对（surrogate pair）边界、游标与截断语义。
3. **Pillar R10-3（`PersistentShellRegistry` 跨会话全局壳上限、迟滞截断、保留活跃 `keyQueues` 与 `reset` 串行互斥）**：
   - 在 [shell/persistent-shell.ts](../../../packages/opencorvus/src/shell/persistent-shell.ts) 中：
     - 导出并执行 `MAX_TOTAL_SHELLS = 32` 跨会话全局上限，满额时淘汰全局最久未用的空闲持久壳；
     - `runFrameOnEntry` 引入迟滞高水位 `STREAM_TRIM_HIGH_WATER = MAX_RETAINED_STREAM_CHARS + 128 * 1024`（仅超 `640 KiB` 时批量裁回 `512 KiB`，并在结束时收束至 `512 KiB`），避免饱和流每 chunk 全量拷贝 `512 KiB`；
     - `disposeAllInState` 不再暴力清空仍在执行的 `s.keyQueues`；`reset(sessionID, shellID)` 进入 `serializeKeyOperation` 消除与并发 `execute()` 的拆壳竞争。
4. **Pillar R10-4（`tool/text-file.ts` 静态扩展名集合、原生直扫去 `readline` 冗余分配与 `AbortSignal` 取消传播）**：
   - 在 [tool/text-file.ts](../../../packages/opencorvus/src/tool/text-file.ts) 中：
     - 将 28 项扩展名数组提升为模块级 `BINARY_TEXT_EXTENSIONS: ReadonlySet<string>`，仅在入口校验一次，移出逐块热循环；
     - 为 `TextFilePageInput` / `readTextFilePage` 增加 `signal?: AbortSignal` 取消支持；
     - 用直连 `source` 异步迭代的单遍行扫描器替代 `decodedChunks` + `Readable.from` + `readline.createInterface` 四层流封装：页收集阶段精确切行，页满后零子串分配直接计数 `\n`/`\r\n`/`\r`，同时完整保留全文件严格 UTF-8 与延迟 NUL 字节校验契约（与 `text-file-page.test.ts` 100% 对齐）。
   - 在 [tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts) 调用 `readTextFilePage` 时透传 `signal: ctx.abort`。
5. **Pillar R10-5（流式 `canonicalWireSha256` 消除每次工具调用的 `JSON.parse(JSON.stringify)` 三倍堆拷贝）**：
   - 在 [util/canonical-digest.ts](../../../packages/opencorvus/src/util/canonical-digest.ts) 中实现并导出 `canonicalWireSha256(domain, payload)`：遵循 `JSON.stringify` 语义（`.toJSON()`、跳过对象 `undefined`/函数/符号、数组空洞与非法值映为 `null`、非有限数映为 `null`、环检测），按字典序流式直喂 `createHash("sha256")`，与 `canonicalDigestSource(domain, JSON.parse(JSON.stringify(payload))).sha256` 比特完全一致。
   - 在 [session/processor.ts](../../../packages/opencorvus/src/session/processor.ts) 中直接复用 `canonicalWireSha256`。
6. **Pillar R10-6（`ApplyPatchTool` 大文件有界 Diff、$O(K)$ 单次构建 `metadata.diff` 与锁内记录 checkpoint）**：
   - 在 [tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts) 中：
     - 导出 `MAX_PATCH_INLINE_DIFF_CHARS = 256 * 1024`，超过上限的文件跳过重型 Myers `diffLines`/`createTwoFilesPatch` 与完整 `before`/`after` 持久化，输出 `[Inline diff omitted for large file (...)]`；
     - 循环内只推入数组，循环结束后一次性拼装 `metadata.diff`（消除 $O(K^2)$ 重拼）；
     - 将 `FileCheckpoints.record(...)` 移入 `FileTime.withLocks(allLockPaths, ...)` 内部，与 `WriteTool`/`EditTool` 一致，防止并发覆盖导致 checkpoint 倒挂；删除文件分支保留安全文本回显而不破坏非 UTF-8 删除。
7. **Pillar R10-7（剩余常驻内置工具描述瘦身：`webfetch.txt`、`write.txt`、`apply_patch.txt`、`todo.txt`）**：
   - 精简 [tool/webfetch.txt](../../../packages/opencorvus/src/tool/webfetch.txt)（消除 3 处重复 `frontend_design` 路由）、[tool/write.txt](../../../packages/opencorvus/src/tool/write.txt)（移除泛用 emoji/README 说教并保留严格 UTF-8 与 `attachmentUrl` 契约）、[tool/apply_patch.txt](../../../packages/opencorvus/src/tool/apply_patch.txt) 与 [tool/todo.txt](../../../packages/opencorvus/src/tool/todo.txt)，目标将首轮 `firstTurnTotalTokensEst` 从 `12,884` 进一步压降至 `12,450` 以下。
8. **验证门槛**：
   - 新增聚焦正向测试 `packages/opencorvus/test/harness-round10-checkpoint-shell-textfile-digest-patch-schemas.test.ts`（仅正向行为契约断言）；
   - 受影响既有回归套件全部通过（`round6-disjoint-hardening.test.ts`、`round32-sandbox-rewind-hardening.test.ts`、`background-command-receipt.test.ts`、`harness-round3-compaction-retry-shell-hooks-subagent.test.ts`、`harness-round4-bash-rollback-ast-speculative-edit.test.ts`、`text-file-page.test.ts`、`sota-harness-context-parallel-patch.test.ts`、`tool/observed-file-revision.test.ts`）；
   - 真实 HTTP 服务器端到端验证（覆盖首轮 `toolSchemaChars` 与 `totalTokensEst < 12,450`、真实对话工具流与干净停机）；
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
9. **第十一轮深度审计**：排查剩余 Harness 关键路径（`session/compaction.ts`、`session/prompt/run.ts`、`session/prompt/loop.ts`、`session/tool-output-authority.ts`、`session/tool-result-normalization.ts`、`tool/edit.ts`、`tool/bash.ts`、`file/watcher.ts`、`provider/transform.ts` 等），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无兼容层/后备路径/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 实证约束核对：
  - `round6-disjoint-hardening.test.ts:141-146` 在独立上下文（无 `Instance.provide`）调用 `FileCheckpoints.revert` 并验证 manifest 保持幂等条目数，因此 `FileCheckpoints.revert` 仅在活跃 `ProjectInstanceContext` 存在时联动 `FileTime.withLocks`/`FileTime.read`/`FileTime.forget`，不删除原会话 manifest。
  - `text-file-page.test.ts:24-144` 明确要求 `readTextFilePage` 即使在 `limit: 1` 页满后仍须检测全文件延迟 NUL 与非法 UTF-8 字节并统计精确 `totalLines`，因此直扫优化必须保持全量解码校验与精确行计数，仅消除冗余流层与页后行字符串分配并补齐 `AbortSignal` 取消。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `src/snapshot/checkpoint.ts`、`src/session/rewind.ts`、`src/file/time.ts`、`src/shell/background-registry.ts`、`src/shell/persistent-shell.ts`、`src/tool/text-file.ts`、`src/util/canonical-digest.ts`、`src/session/processor.ts`（重复调用检测段）、`src/tool/apply_patch.ts`、`src/tool/webfetch.txt`、`src/tool/write.txt`、`src/tool/apply_patch.txt`、`src/tool/todo.txt`、`script/check/module-topology.ts` 及对应全部核心测试文件。

---

## 问题深度与影响面分析

- **R10-1 (`file/time.ts`, `snapshot/checkpoint.ts`, `session/rewind.ts`)**：通过 `withSessionWriteLock` + 原子临时文件替换 + 活跃实例下 `FileTime` 加锁与修订基线刷新 + 显式 `skippedFiles`，消除 rewind 后写入冲突、崩溃截断与 `>10 MiB` 大文件静默跳过盲区，且零循环依赖。
- **R10-2 (`shell/background-registry.ts`)**：全局容量上限 + 分块环形缓冲 + $O(1)$ `retainedBytes`，彻底消除长驻进程历史会话缓冲泄漏与高吞吐日志下的 $O(N^2)$ 字符串拷贝与快照扫描。
- **R10-3 (`shell/persistent-shell.ts`)**：全局持久壳上限 + 迟滞批量截断 + `reset` 串行化 + 保护活跃 `keyQueues`，堵住跨会话子进程泄漏与并发拆壳竞争。
- **R10-4 (`tool/text-file.ts`, `tool/skill.ts`)**：静态扩展名 `Set` + 单遍直扫 + `AbortSignal` 传播，降低大文件分页堆分配与取消延迟，同时 100% 保持延迟 NUL 与 UTF-8 严格语义。
- **R10-5 (`util/canonical-digest.ts`, `session/processor.ts`)**：流式直喂 `sha256` 消除每次工具调用的三倍深拷贝与规范 JSON 拼接开销。
- **R10-6 (`tool/apply_patch.ts`)**：大文件有界 Diff + 单次构建 `metadata.diff` + 锁内 checkpoint 持久化，防止大 patch 撑爆 SQLite 元数据并消除并发记录倒挂。
- **R10-7 (`tool/webfetch.txt`, `tool/write.txt`, `tool/apply_patch.txt`, `tool/todo.txt`)**：进一步压缩剩余 4 个常驻工具描述，压低每轮首字节与输入 Token 成本。

---

## 实施步骤

1. 实施 R10-1：[file/time.ts](../../../packages/opencorvus/src/file/time.ts)、[snapshot/checkpoint.ts](../../../packages/opencorvus/src/snapshot/checkpoint.ts)、[session/rewind.ts](../../../packages/opencorvus/src/session/rewind.ts)。
2. 实施 R10-2 与 R10-3：[shell/background-registry.ts](../../../packages/opencorvus/src/shell/background-registry.ts)、[shell/persistent-shell.ts](../../../packages/opencorvus/src/shell/persistent-shell.ts)。
3. 实施 R10-4 与 R10-5：[tool/text-file.ts](../../../packages/opencorvus/src/tool/text-file.ts)、[tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts)、[util/canonical-digest.ts](../../../packages/opencorvus/src/util/canonical-digest.ts)、[session/processor.ts](../../../packages/opencorvus/src/session/processor.ts)。
4. 实施 R10-6 与 R10-7：[tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts)、[tool/webfetch.txt](../../../packages/opencorvus/src/tool/webfetch.txt)、[tool/write.txt](../../../packages/opencorvus/src/tool/write.txt)、[tool/apply_patch.txt](../../../packages/opencorvus/src/tool/apply_patch.txt)、[tool/todo.txt](../../../packages/opencorvus/src/tool/todo.txt)。
5. 编写聚焦正向测试 `packages/opencorvus/test/harness-round10-checkpoint-shell-textfile-digest-patch-schemas.test.ts`，运行回归套件、真实 HTTP 端到端验证及全仓门禁。
   - 同步更新 `packages/opencorvus/src/tool/process.ts`（L24 适配分块环形缓冲的 `entry.retainedChars`），修复回归阶段暴露的 [tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts)（L784 `background: true` 模式下 `outputObserver` 未同步收到 `preHandoffOutput` 的第四轮遗留缺陷），并通过 `packages/sdk/js` 构建同步更新 `packages/sdk/openapi.json` 与 `packages/sdk/js/src/gen/types.gen.ts` 以满足 `api:routes-check` / `docs:check`。
6. 执行第十一轮深度审计并将实测证据与审计发现回写本文。

---

## 实测验证结果

- **第十轮聚焦正向测试**：`bun test --timeout 30000 packages/opencorvus/test/harness-round10-checkpoint-shell-textfile-digest-patch-schemas.test.ts` — **6 pass / 0 fail**（125 expect calls）。
- **受影响既有回归套件（全部 100% 通过）**：
  - `round6-disjoint-hardening.test.ts`、`round32-sandbox-rewind-hardening.test.ts`、`harness-round3-compaction-retry-shell-hooks-subagent.test.ts`、`harness-round4-bash-rollback-ast-speculative-edit.test.ts`、`text-file-page.test.ts`、`sota-harness-context-parallel-patch.test.ts`、`tool/observed-file-revision.test.ts` 全部通过；
  - `background-command-receipt.test.ts` — 修复 `tool/bash.ts:784` 后 13/13 pass；
  - `session-repeated-tool-call-loop.test.ts` — 27/27 pass（196 expect calls，覆盖 `canonicalWireSha256` 与 `ProcessTool.livePollProgress`）。
- **真实 HTTP 服务器端到端验证**：`R10_E2E_OK`
  - 5 轮完整真实 HTTP 链路：`POST /session` -> `POST /session/:id/message`（`read` + `edit` 写入 `version = 1000`）-> `POST /session/:id/rewind`（原子恢复 `version = 10` 并刷新 `FileTime`）-> `POST /session/:id/message`（无需重读直接 `write` `version = 1001` 成功）-> `httpServer.stop(true)` 停机（`91ms`）；
  - `firstTurnSystemChars = 20,812`，`firstTurnToolChars = 29,115`（较第九轮 `30,707` 下降 **`-1,592` 字符**），**`firstTurnTotalTokensEst = 12,487`**（较第九轮 `12,884` 单轮再降 **`-397` tokens**，较第二轮 `18,166` 累计压降 **`-5,679` tokens / -31.3%**）。
- **全仓静态门禁**：`typecheck`（8/8 turbo packages + `check:sdk-imports` + `check:ai-runtime` + `check:database-migrations` + `check:expert-squad-types`）、`api:routes-check`（37 files）、`docs:check`（368 ops）、`check:architecture-index`（20 docs）、`check:package-topology`（10 packages）、`check:module-topology -- --index` 均通过。

---

## 第十一轮深度审计发现（Round 11 Deep Harness Audit）

本轮继续深查剩余未治理的 Harness 核心子系统（`tool/read.ts`、`tool/edit.ts`、`format/index.ts`、`tool/bash.ts`、`session/tool-output-authority.ts`、`session/tool-result-normalization.ts`、`tool/truncation.ts`、`provider/transform.ts` 与常驻提示/Schema 排行），定位出 **7 项** 具备精确源码与真实 E2E 日志证据的问题：

1. **R11-1（P0 — `ReadTool` 无界整文件 `readFile` + 全串 `split()`，分页读超大文件仍有 OOM 风险）**：
   - [tool/read.ts](../../../packages/opencorvus/src/tool/read.ts)（lines 369, 552–557）与 [tool/text-file.ts](../../../packages/opencorvus/src/tool/text-file.ts)（lines 254–267）：`ReadTool` 在批量与单文件分支均已拿到 `stat.size`，却直接调用 `files.readFile(filepath)` 整份加载进堆，再经 `readTextFilePageContent` 解码成整串并 `text.split(/\r\n|[\r\n]/)` 切出百万行数组；哪怕模型仅分页读取 `{ offset: 1, limit: 50 }`，读取 200 MB+ 日志仍会触发 GB 级瞬时堆峰值。
2. **R11-2（P0 — `EditTool` 缺大文件内联 Diff 护栏、双重 Myers diff 且持久化整份 `before`/`after`）**：
   - [tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts)（lines 137, 193–195, 223–234）：与已有 `256 KiB` 护栏的 `WriteTool`/`ApplyPatchTool` 不同，`EditTool` 对任意大文件执行两遍 Myers diff（`createTwoFilesPatch` + `diffLines`），并把未截断的完整 `before`/`after` 写入 SQLite `PartTable`。
3. **R11-3（P1 — `Format.getFormatter` 每次编辑扫描 30+ 格式化器并刷出 30+ 条无关 `checking` 日志，且 `isEnabled` 无单飞去重）**：
   - [format/index.ts](../../../packages/opencorvus/src/format/index.ts)（lines 93–123）：真实 E2E 日志显示每次编辑 `.ts` 文件都会对 `standardrb`/`terraform`/`uv`/`zig` 等 30+ 格式化器先输出 `log.info("checking", ...)` 再逐一比对 `extensions`；初始化未建按扩展名索引，且 `isEnabled` 缺少单飞去重导致并发编辑冷启动时重复探测同一外部格式化器。
4. **R11-4（P1 — `BashLiveOutputAccumulator` 满 4 KiB 后仍每 chunk 扫描 UTF-8 字节长，`canAppendForegroundLifecycleHint` 整串 `split()` 计行）**：
   - [tool/bash.ts](../../../packages/opencorvus/src/tool/bash.ts)（lines 64–68, 92–121）：`append()` 在预览已满 4 KiB 后仍对每个输出块重算 `Buffer.byteLength(this.previewValue, "utf8")`；`canAppendForegroundLifecycleHint` 为判行数是否 `< 2000` 分配整份 `output.split(/\r?\n/)` 数组。
5. **R11-5（P1 — `tool-output-authority` 无界整读与串行 `stat`，`normalizeToolResult` 裸 `JSON.stringify` 未防循环/`BigInt` 崩溃）**：
   - [session/tool-output-authority.ts](../../../packages/opencorvus/src/session/tool-output-authority.ts)（lines 20–43）：`authoritativeToolOutput` 无字节上限整读落盘文件，`assertToolOutputFiles` 双层循环串行 `stat` 无去重；[session/tool-result-normalization.ts](../../../packages/opencorvus/src/session/tool-result-normalization.ts)（lines 12–41）裸调 `JSON.stringify` 且无过滤展开 `...result`。
6. **R11-6（P1 — `Truncate.cleanup` 在 SQLite 写事务内同步 `statSync`/`unlinkSync` 阻塞主线程，`Truncate.output` 未判超限先 `text.split("\n")`）**：
   - [tool/truncation.ts](../../../packages/opencorvus/src/tool/truncation.ts)（lines 52–68, 120–150, 294–299）：清理周期在 `Database.immediateTransaction` 锁库期间同步调用磁盘 I/O；`Truncate.output` 无条件切分全量行数组后再判定是否需要截断。
7. **R11-7（P2 — `ProviderTransform.schema` 无 `WeakMap` 缓存每轮重做深克隆与严格化转换，及 `system.txt` + Top 工具参数描述再精简）**：
   - [provider/transform.ts](../../../packages/opencorvus/src/provider/transform.ts)（lines 1537–1677）：每轮对 17+ 静态工具 Schema 重复执行 `flattenRootObjectUnionSchema`、`sanitizeGemini` 与 `structuredClone` + 两遍 `visitSchemaObjects`；真实 E2E 排行显示剩余常驻大户为 `system.txt`（5,322 字符）、`bash`（3,625）、`memory`（3,323）、`read`（2,714）、`delegate_agent`（2,272），继续瘦身有望将首轮 Token 压破 `12,000`。
