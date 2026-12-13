# Harness 第九轮根因治理（`FileTime` 有界真 LRU 与删除清理、`Snapshot` 有界批读/跳过二进制解码与宿主中立原子 `syncExclude`、`SubagentRuntime` 父会话上限与窗口函数 SQL 查最新消息、`context-tools` 数值强转与静态停用词、`TodoStore` 脱敏去重读、`Question` 零 JSON 映射键及 Top-6 常驻工具瘦身）与第十轮深度审计方案

## Recall

### 1. 用户原始要求

在第八轮 7 大支柱根因治理交付（`a4a9c524f`）并输出第九轮 7 项深度审计结论后，用户指令立即落盘实施第九轮治理方案、完成端到端测试，并继续深入排查剩余 Harness 子系统中反科学、不合逻辑与过度抽象的设计问题。

### 2. 验收指标

1. **Pillar R9-1（`FileTime` 有界真 LRU 缓存、状态释放器、会话删除联动清理与单次路径归一）**：
   - 在 [file/time.ts](../../../packages/opencorvus/src/file/time.ts) 中：
     - 引入 `MAX_FILE_TIME_SESSIONS = 256` 与 `MAX_FILES_PER_SESSION = 2_048`，将 `state().read` 的会话表与单会话文件表均升级为真最近最少使用（Least Recently Used，LRU）淘汰；
     - 补齐 `createInstanceState` 释放器清理 `read` 与 `locks`；导出 `FileTime.clearSession(sessionID)` 清理所有实例状态中的指定会话记录；
     - 在 `assert` 中复用单次 `fileKey` 计算，消除重复路径归一。
   - 在 [session/index.ts](../../../packages/opencorvus/src/session/index.ts)（line 1473）的会话删除 `Database.effect` 中联动调用 `FileTime.clearSession(sessionID)`。
2. **Pillar R9-2（`Snapshot` 有界 `catFileBatch`、跳过二进制 UTF-8 盲解码与宿主中立原子 `syncExclude`）**：
   - 在 [util/process.ts](../../../packages/opencorvus/src/util/process.ts) 中为 `Process.readBytes` 增加可选字节上限护栏（`options?: { maxBytes?: number; label?: string }`）。
   - 在 [snapshot/index.ts](../../../packages/opencorvus/src/snapshot/index.ts) 中：
     - `catFileBatch` 传入 `MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES = 64 * 1024 * 1024` 字节上限，并先判定 `isText = isUtf8(body) && !body.includes(0)`，仅对文本 blob 执行 `decoder.decode(body)`（二进制 blob 直接返回 `text: ""` 避免分配巨型乱码字符串）；
     - `syncExclude` 缓存每个 `(git, worktree)` 的 `--git-path info/exclude` 绝对路径（省去每次 `track()`/`patch()` 的额外 `git rev-parse` 子进程开销），用宿主中立的 `fs.readFile` + 原子临时文件写入 `fs.rename` 替换 Bun 绑定 API（`Bun.file` / `Bun.write`），并在合并内容未变时跳过磁盘覆写。
3. **Pillar R9-3（`SubagentRuntime` 父会话上限、空集回收与窗口函数 SQL 仅查最新 2 条消息）**：
   - 在 [runtime/subagent-runtime.ts](../../../packages/opencorvus/src/runtime/subagent-runtime.ts) 中：
     - 删除单个子会话后顺带回收已空的 `byParentID` 集合，并增加 `MAX_TRACKED_PARENTS = 256` 上界，在超限时淘汰最久未活跃且无运行中子代理的父会话条目；
     - 将 `readPersistedManagedRuns` 中全量拉取 `MessageTable` 所有历史消息行的查询升级为 SQLite `ROW_NUMBER() OVER (PARTITION BY session_id, json_extract(data, '$.role') ORDER BY time_created DESC, id DESC)` 窗口查询（仅取 `rn = 1`），将数据库传输量从 $O(N \times M)$ 降至 $O(2N)$。
4. **Pillar R9-4（`agent/context-tools.ts` 数值强转对齐与模块级 `STOPWORDS`）**：
   - 在 [agent/context-tools.ts](../../../packages/opencorvus/src/agent/context-tools.ts) 中为 `materializeMemory` 的 `maxResults`/`minScore` 接入 `z.coerce.number()`，并将 85 词停用词集合提升至模块级只读常量 `STOPWORDS`。
5. **Pillar R9-5（`TodoStore` 内联 base64 脱敏并返回规范结果、`TodoTool` 消除写后冗余二次查库）**：
   - 在 [session/todo-store.ts](../../../packages/opencorvus/src/session/todo-store.ts) 中对 `todo.content` 执行 `redactInlinePayloads` 后入库与发布事件，并返回规范 `Todo.Info[]`；
   - 在 [tool/todo.ts](../../../packages/opencorvus/src/tool/todo.ts) 中于 `action === "write"` 分支直接复用 `TodoStore.update` 返回的规范列表，省去立即二次 SQLite 查询与逐行 Zod 重解析。
6. **Pillar R9-6（`Question` 零 JSON 组合键与精简 `question.txt`）**：
   - 在 [question/index.ts](../../../packages/opencorvus/src/question/index.ts) 中用 `${sessionID}\0${requestID}` 替换 `JSON.stringify([sessionID, requestID])`；精简 [tool/question.txt](../../../packages/opencorvus/src/tool/question.txt)。
7. **Pillar R9-7（Top-6 常驻内置工具描述瘦身并保留 `skill-reveal` 与 `run-script` 精确契约）**：
   - 精简 [tool/bash.txt](../../../packages/opencorvus/src/tool/bash.txt)、[tool/read.txt](../../../packages/opencorvus/src/tool/read.txt)、[tool/edit.txt](../../../packages/opencorvus/src/tool/edit.txt)、[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts)、[tool/grep.txt](../../../packages/opencorvus/src/tool/grep.txt)、[tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts) 与 [capability/descriptor.ts](../../../packages/opencorvus/src/capability/descriptor.ts) 冗长文案，同时在 [tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts) 中保留 `skill-reveal.test.ts:136` 契约短语、在 `run-script.ts` 保留 `run-script-result-integrity.test.ts:330` 契约短语，并在 `bash.txt` 完整保留全部 6 个模板占位符，预期将首轮 `totalTokensEst` 进一步压降至 `13,500` 以下。
8. **验证门槛**：
   - 新增聚焦正向行为测试 `packages/opencorvus/test/harness-round9-filetime-snapshot-subagent-todo-question-schemas.test.ts`（仅正向行为契约断言）；
   - 受影响既有回归套件全部通过（`round33-patch-auth-gitlock-filetime.test.ts`、`saved-session-snapshot-comparison.test.ts`、`capability/skill-reveal.test.ts`、`run-script-result-integrity.test.ts`、`tool/delegate-agent-isolation-and-lifecycle.test.ts`、`harness-round3-compaction-retry-shell-hooks-subagent.test.ts`、`harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts`、`tool/observed-file-revision.test.ts` 等）；
   - 真实超文本传输协议（Hypertext Transfer Protocol，HTTP）服务器端到端验证（覆盖首轮 `toolSchemaChars` 与 `totalTokensEst` 突破 `13,500` 大关、`todo(write)` 内联 base64 脱敏与零冗余读及 `httpServer.stop(true)` 干净停机）；
   - 全仓检查器通过：`typecheck`、`check:architecture-index`、`check:package-topology`、`api:routes-check`、`check:module-topology -- --index`。
9. **第十轮深度审计**：排查剩余未深查的 Harness 子系统（`session/compaction.ts`、`session/processor.ts`、`session/prompt/run.ts`、`snapshot/checkpoint.ts`、`tool/apply_patch.ts`、`tool/write.ts`、`tool/text-file.ts`、`shell/persistent-shell.ts`、`shell/background-registry.ts`），输出带精确文件与行号证据的问题清单。

### 3. 硬约束

- 遵循根目录 [AGENTS.md](../../../AGENTS.md)：单一事实源、无 fallback/兼容层/影子状态、宿主中立、非 UI 仅写正向行为测试、不触碰工作区既有无关改动、完成后独立提交并拉取合并远端自动推送。
- 核实修正：第九轮审计初稿曾以为 `SubagentRuntime` 缺少 `Session.Event.Deleted` 监听，实查代码 `runtime/subagent-runtime.ts:655-672` 已有删除监听但遗漏空 `Set` 回收与跨父会话总上限，本轮按实证精确治理。

### 4. 已读资料与全仓搜索结果

- 已完整阅读 `src/file/time.ts`、`src/session/index.ts`（deletion effect）、`src/snapshot/index.ts`、`src/util/process.ts`、`src/runtime/subagent-runtime.ts`、`src/agent/context-tools.ts`、`src/session/todo-store.ts`、`src/tool/todo.ts`、`src/question/index.ts`、`src/tool/question.txt`、`src/tool/bash.txt`、`src/tool/read.txt`、`src/tool/edit.txt`、`src/tool/edit.ts`、`src/tool/grep.txt`、`src/tool/run-script.ts`、`src/tool/skill.ts`、`src/capability/descriptor.ts` 及对应契约测试。

---

## 问题深度与影响面分析

- **R9-1 (`file/time.ts`, `session/index.ts`)**：有界真 LRU + 会话删除清理彻底堵住长驻进程 `FileTime.state.read` 内存泄漏，避免对 `Session` 产生循环依赖。
- **R9-2 (`util/process.ts`, `snapshot/index.ts`)**：`catFileBatch` 字节护栏 + 跳过二进制 UTF-8 盲解码消除大 Diff 内存峰值；`syncExclude` 路径缓存 + 宿主中立原子覆写消除每步冗余 `git rev-parse` 进程与并发截断竞争。
- **R9-3 (`runtime/subagent-runtime.ts`)**：父会话上限 + SQLite 窗口函数仅取每子会话最新 2 条消息，消除长子会话巡检的数据库全量拉取与内存表增长。
- **R9-4 / R9-5 / R9-6 (`agent/context-tools.ts`, `session/todo-store.ts`, `tool/todo.ts`, `question/index.ts`)**：补齐数值强转、内联 base64 脱敏与热路径零冗余分配/查库。
- **R9-7 (`tool/*.txt`, `tool/edit.ts`, `tool/run-script.ts`, `tool/skill.ts`, `capability/descriptor.ts`)**：继续压缩 6 大常驻工具总计约 `4,000+` 字符冗余文案，显著压降全会话每轮首字节延迟与输入 Token 账单。

---

## 实施步骤

1. 实施 R9-1、R9-2 与 R9-3：[file/time.ts](../../../packages/opencorvus/src/file/time.ts)、[session/index.ts](../../../packages/opencorvus/src/session/index.ts)、[util/process.ts](../../../packages/opencorvus/src/util/process.ts)、[snapshot/index.ts](../../../packages/opencorvus/src/snapshot/index.ts)、[runtime/subagent-runtime.ts](../../../packages/opencorvus/src/runtime/subagent-runtime.ts)。
2. 实施 R9-4、R9-5 与 R9-6：[agent/context-tools.ts](../../../packages/opencorvus/src/agent/context-tools.ts)、[session/todo-store.ts](../../../packages/opencorvus/src/session/todo-store.ts)、[tool/todo.ts](../../../packages/opencorvus/src/tool/todo.ts)、[question/index.ts](../../../packages/opencorvus/src/question/index.ts)、[tool/question.txt](../../../packages/opencorvus/src/tool/question.txt)。
3. 实施 R9-7：[tool/skill.ts](../../../packages/opencorvus/src/tool/skill.ts)、[tool/bash.txt](../../../packages/opencorvus/src/tool/bash.txt)、[tool/read.txt](../../../packages/opencorvus/src/tool/read.txt)、[tool/edit.txt](../../../packages/opencorvus/src/tool/edit.txt)、[tool/edit.ts](../../../packages/opencorvus/src/tool/edit.ts)、[tool/grep.txt](../../../packages/opencorvus/src/tool/grep.txt)、[tool/run-script.ts](../../../packages/opencorvus/src/tool/run-script.ts)、[capability/descriptor.ts](../../../packages/opencorvus/src/capability/descriptor.ts)。
4. 编写聚焦正向测试 `packages/opencorvus/test/harness-round9-filetime-snapshot-subagent-todo-question-schemas.test.ts`，运行回归套件、真实 HTTP 端到端验证及全仓门禁检查。
   - 回归验证阶段额外发现并修复一项第五轮引入的 `WriteTool` 契约回退：[tool/write.ts](../../../packages/opencorvus/src/tool/write.ts) 在覆写已有非 UTF-8（如 UTF-16LE/BE）文件时吞掉了 `decodeUtf8Text(beforeBytes)` 错误，违背 [tool/write.txt](../../../packages/opencorvus/src/tool/write.txt) 第 7 行与 `observed-file-revision.test.ts` 的 `TextDecodingError (INVALID_TEXT_ENCODING)` 严格编码保护契约；已恢复覆写前严格 UTF-8 校验并同步更新 `harness-round5` R5-3 测试。
5. 执行第十轮深度审计并将实测证据与审计发现回写本文。

---

## 实测验证结果

- **第九轮聚焦正向测试**：`bun test --timeout 30000 packages/opencorvus/test/harness-round9-filetime-snapshot-subagent-todo-question-schemas.test.ts` — **6 pass / 0 fail**（39 expect calls）。
- **受影响既有回归套件（全部 100% 通过）**：
  - `harness-round3-compaction-retry-shell-hooks-subagent.test.ts` — 6/6 pass；
  - `harness-round5-search-glob-write-sandbox-pruning-delegate-wake.test.ts` — 7/7 pass；
  - `harness-round8-llmapi-exa-attachment-skill-pipeline-budget.test.ts` — 6/6 pass；
  - `round33-patch-auth-gitlock-filetime.test.ts` — 3/3 pass；
  - `saved-session-snapshot-comparison.test.ts` — 2/2 pass；
  - `capability/skill-reveal.test.ts` — 1/1 pass；
  - `run-script-result-integrity.test.ts` — 19/19 pass；
  - `tool/delegate-agent-isolation-and-lifecycle.test.ts` — 2/2 pass；
  - `tool/observed-file-revision.test.ts` — 15/15 pass（修复 `tool/write.ts` 覆写非 UTF-8 文件严格 `INVALID_TEXT_ENCODING` 契约后全部通过）。
- **真实 HTTP 服务器端到端验证**：`R9_E2E_OK`
  - `firstTurnSystemChars = 20,807`，`firstTurnToolChars = 30,707`（较第八轮 `37,485` 下降 **`-6,778` 字符**），**`firstTurnTotalTokensEst = 12,884`**（较第八轮 `14,578` 单轮再降 **`-1,694` tokens**，较第二轮 `18,166` 累计压降 **`-5,282` tokens / -29.1%**）；
  - 全链路完成 `todo(write)` 内联 base64 脱敏与规范返回值、`read` + `edit` 真实文件改写与 `httpServer.stop(true)` 停机（`52ms`）。
- **全仓静态门禁**：`typecheck`（8/8 turbo packages + `check:sdk-imports` + `check:ai-runtime` + `check:database-migrations` + `check:expert-squad-types`）、`check:architecture-index`（20 docs）、`check:package-topology`（10 packages）、`api:routes-check`（37 files）、`check:module-topology -- --index` 均通过。

---

## 第十轮深度审计发现（Round 10 Deep Harness Audit）

本轮继续向下审计尚未治理的 Harness 核心子系统（`snapshot/checkpoint.ts`、`session/rewind.ts`、`shell/background-registry.ts`、`shell/persistent-shell.ts`、`tool/text-file.ts`、`session/processor.ts`、`util/canonical-digest.ts`、`tool/apply_patch.ts` 与剩余常驻工具描述），定位出 **7 项** 具备精确源码证据的根因问题：

1. **R10-1（P0 — `FileCheckpoints.revert` 绕过 `FileTime` 锁与基线刷新、非原子覆写、未清理已回退 manifest 且对 >10 MiB 文件静默跳过）**：
   - [snapshot/checkpoint.ts](../../../packages/opencorvus/src/snapshot/checkpoint.ts)（lines 81, 197–233）：`revertCheckpoints` 直接对文件执行 `unlink` 与非原子 `writeFile(filePath, bytes)`，既未通过 `FileTime.withLocks(...)` 互斥并发编辑、未在 `withSessionWriteLock` 下串行化，也未在回退后刷新 `FileTime.read(...)`（导致 rewind 后立即 `edit`/`write` 撞上陈旧 `FileWriteConflictError`），且未从 `manifest.json` 裁剪已回退记录；`storeBlob` 对 `>10 MiB` 文件返回 `undefined` 后，`revertCheckpoints` 在 line 226 遇到 `!entry.beforeHash` 直接静默 `continue` 且不向 [session/rewind.ts](../../../packages/opencorvus/src/session/rewind.ts)（lines 101–130）汇报跳过列表。
2. **R10-2（P0 — `BackgroundProcessRegistry` 缺少跨会话全局上限、饱和追加每 chunk $O(N)$ 拷贝与 `toSnapshot` 每次全量扫描 512 KiB 字节长）**：
   - [shell/background-registry.ts](../../../packages/opencorvus/src/shell/background-registry.ts)（lines 75–76, 136–155, 209–219）：仅限制单会话 `MAX_ENTRIES_PER_SESSION = 32`，没有跨会话全局总数上界，未显式删除的已结束会话会永久滞留每条最高 `512 KiB` 缓冲；`append` 达到上限后每收到 1 个 chunk 即对 `entry.buffer` 做 `+= text` + 双重 `slice()`（$O(N^2)$ 拷贝抖动）；`toSnapshot()` 每次调用都对整个 `entry.buffer` 重算 `Buffer.byteLength(entry.buffer, "utf8")`，而非增量维护 `retainedBytes`。
3. **R10-3（P0 — `PersistentShellRegistry` 无跨会话全局 OS 进程上限、饱和流每 chunk 全量拷贝、`disposeAllInState` 误清活跃 `keyQueues` 且 `reset` 绕过串行锁）**：
   - [shell/persistent-shell.ts](../../../packages/opencorvus/src/shell/persistent-shell.ts)（lines 14–16, 282–288, 352–364, 526–544, 652–663, 783–789）：仅设单会话 `MAX_SHELLS_PER_SESSION = 8` 与长达 1 小时的 `DEFAULT_IDLE_LEASE_MS`，缺少跨会话全局常驻壳总数上界；`onStdoutChunk`/`onStderrChunk` 在饱和后每 chunk 全量 `slice` 512 KiB 缓冲；`disposeAllInState` 直接清空 `s.keyQueues` 破坏在途请求的串行互斥；`reset()` 未经 `serializeKeyOperation` 可能与并发 `execute()` 竞争拆壳。
4. **R10-4（P1 — `tool/text-file.ts` 每字节块重复分配 28 元素扩展名数组、`readTextFilePage` 无 `AbortSignal` 且在页满后仍无界解码超大文件至 EOF）**：
   - [tool/text-file.ts](../../../packages/opencorvus/src/tool/text-file.ts)（lines 52–73, 123, 160–161, 214–252）：`assertTextFileExtension` 每次调用都构造新的 28 元素数组，并被放进 `createTextFileDecoder`、`guard.add` 和 `checkSample` 的每个字节块热循环中；`readTextFilePage` 不接收 `AbortSignal`，且在已收集满 `limit` 行或触及 `50 KiB` 字节上限后仅为了统计 `totalLines` 仍持续流式解码并逐行拆切整份超大文件至 EOF。
5. **R10-5（P1 — `SessionProcessor` 每次工具调用用 `JSON.parse(JSON.stringify(payload))` + 全量规范 JSON 拼接计算重复调用哈希）**：
   - [session/processor.ts](../../../packages/opencorvus/src/session/processor.ts)（lines 175–188）与 [util/canonical-digest.ts](../../../packages/opencorvus/src/util/canonical-digest.ts)（lines 37–92）：每次工具调用（含数百 KB 的 `write`/`apply_patch`/`edit`）先做全树 `JSON.stringify` -> `JSON.parse` 深拷贝过滤 `undefined`，再由 `canonicalDigestSource` 构造完整规范化 JSON 字符串后一次性喂给 `sha256`，产生 3 倍临时堆分配；改为流式直喂 `crypto.Hash` 即可消除冗余深拷贝与巨型中间字符串。
6. **R10-6（P1 — `ApplyPatchTool` 缺少大文件内联 diff/快照上限、循环内 $O(K^2)$ 重拼 `metadata.diff`、删除分支未走严格 UTF-8 校验且 checkpoint 落盘脱离 `FileTime.withLocks`）**：
   - [tool/apply_patch.ts](../../../packages/opencorvus/src/tool/apply_patch.ts)（lines 142, 152–170, 302–303, 328–337）：`comparison()` 对任意大文件直接执行全量 `diffLines`/`createTwoFilesPatch` 并在 `metadata.files` 持久化无界 `before`/`after` 文本；循环内每文件复制数组并重拼全部 `diff`（$O(K^2)$）；删除分支直接 `oldBytes.toString("utf-8")`；`FileCheckpoints.record` 位于 `FileTime.withLocks` 外部 `finally`，存在并发写入乱序记录窗口。
7. **R10-7（P2 — 剩余常驻工具描述瘦身与提示去重：`webfetch.txt` / `write.txt` / `apply_patch.txt` / `todo.txt`）**：
   - [tool/webfetch.txt](../../../packages/opencorvus/src/tool/webfetch.txt)（1,184 字符）三处重复硬编码 `frontend_design` 专家团路由；[tool/write.txt](../../../packages/opencorvus/src/tool/write.txt)（1,278 字符）夹杂泛用 emoji/README 风格说教；与 [tool/apply_patch.txt](../../../packages/opencorvus/src/tool/apply_patch.txt)（985 字符）、[tool/todo.txt](../../../packages/opencorvus/src/tool/todo.txt)（701 字符）一并精简可继续压降约 `1,800–2,200` 字符常驻 Schema 开销。
