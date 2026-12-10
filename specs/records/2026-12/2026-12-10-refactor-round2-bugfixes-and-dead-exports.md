# Refactor Round 2：运行期安全/并发 Bug 修复、死测试钩子清扫与核心模块跨层减负

## Recall

- **用户原始要求**：“继续。先不加新功能，解决历史遗留问题，例如删减无用代码，校准逻辑，bug修复等等。先执行重构再扫描下一轮待重构内容。”
- **硬约束**：
  - 严禁新增产品功能；不修改数据库 Schema；只写聚焦正向契约测试；不触碰工作区并发/无关文件（`packages/opencorvus/src/util/process.ts`、`packages/overlay/**`、`packages/transport-protocol/**`、`specs/README.md`、`specs/records/2026-12/README.md`、`script/video/**`、`specs/artifacts/**` 等）。
  - 注意工作区索引当前可能存在并发任务暂存文件，提交前严格检查 `git diff --cached` 并保证只提交本任务文件（必要时使用精确路径隔离提交）。
- **核心验收指标**：
  1. 修复 4 处已证实的运行期安全、并发与逻辑缺陷，并配聚焦正向测试验证：
     - `sandbox/network-proxy.ts`：封堵 IPv6-mapped IPv4（含 WHATWG `URL` 十六进制形式 `::ffff:7f00:1` 与 `172.16-31`/`100.64-127`/`0.0.0.0`）SSRF 绕过；消除 `isDomainAllowed` 死分支；修复上游错误在响应头已发送时误调 `clientRes.end` 及 `clientReq` 错误未销毁上游句柄的问题。
     - `snapshot/checkpoint.ts`：引入按会话串行互斥锁消除并发 `recordFileCheckpoint` 丢更新竞态；修复同毫秒多条 checkpoint 下 `revertCheckpoints` 排序不稳定还原错版本的问题；修复 `writeManifest` 失败时临时文件泄漏。
     - `session/rewind.ts`：当 Git `Snapshot.Patch` 与 `FileCheckpoints` 共存时，过滤掉已被 Git 快照覆盖的文件防止 `FileCheckpoints.revert` 误覆写；合并 `rewindFiles` 与 `rewindAndFork` 重复回滚逻辑。
     - `shell/background-registry.ts`：修复空字符串/空白串经 `Number("") === 0` 误匹配 PID `0` 的缺陷；并发执行 `disposeSession` 停机。
  2. 清除 6 个生产文件中零调用的死 `*ForTest` / `*TestHooks` 污染（含 `task-api/index.ts` 取消收敛热路径与 `pty/host.ts` 可变工厂间接层）。
  3. 清除核心模块高频死导出集群（`engine/store.ts` 13 处并切断其 4 条向上跨层导入、`engine/task-root-ingress-delivery.ts` 4 处、`architect/contract-graph.ts` 4 处、`check/policy.ts` 4 处、`util/queue.ts`、`util/pixel-stats.ts`、`browser-preview/extract.ts`、`protocol/delivery.ts`、`integrity/review-artifact.ts`）。
  4. 全仓检查（`check:dead-code`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:package-topology`、`check:module-topology`、`check:expert-squad-capabilities`、`api:routes-check`、`docs:check`、`check:architecture-index`、`typecheck`）与关联正向回归测试全部通过，提交并推送后输出 Round 3 待重构扫描清单。
- **已读资料与全仓搜索证据**：
  - 已运行去盲区后的 `knip --include exports,types,duplicates --workspace packages/opencorvus` + 自研交叉验证脚本 `audit-dead-exports.ts`，筛出 3 处零调用 `*ForTest` 函数、4 处零调用 `*TestHooks` 对象与 118 个零外部/零测试/零内部调用的死导出。
  - 已逐行审计 `sandbox/network-proxy.ts`、`snapshot/checkpoint.ts`、`session/rewind.ts`、`shell/background-registry.ts`、`task-api/index.ts`、`pty/host.ts`、`execution-capsule/runtime.ts`、`orchestrator/agent.ts`、`integrity/team-agent.ts`、`frontend-research/agent.ts`、`engine/store.ts`、`engine/task-root-ingress-delivery.ts`、`architect/contract-graph.ts`、`check/policy.ts`、`util/queue.ts`、`util/pixel-stats.ts`、`browser-preview/extract.ts`、`protocol/delivery.ts`。

## 问题深度与影响面分析

1. **网络代理 IPv6-mapped SSRF 绕过与流错误句柄问题（`sandbox/network-proxy.ts`）**：
   - *根因*：`new URL("http://[::ffff:127.0.0.1]/").hostname` 在 Node/Bun 中输出十六进制 `[::ffff:7f00:1]`，绕过基于字符串前缀 `::ffff:127.` 的检测，且未覆盖 `172.16/12`、`100.64/10`、`0.0.0.0`。
   - *影响面*：`packages/opencorvus/src/sandbox/network-proxy.ts` 及对应正向测试。
2. **文件 Checkpoints 并发丢更新与同毫秒乱序还原（`snapshot/checkpoint.ts`、`session/rewind.ts`）**：
   - *根因*：`recordFileCheckpoint` 异步读-改-写 `manifest.json` 无串行化保护；`revertCheckpoints` 仅按 `createdAt` 排序在同毫秒内失去逆序保证；`SessionRewind` 无条件先后回放 Git Patch 与 FileCheckpoints 导致重叠文件后写覆盖前写。
   - *影响面*：`packages/opencorvus/src/snapshot/checkpoint.ts`、`packages/opencorvus/src/session/rewind.ts`。
3. **死测试钩子侵入核心热路径与核心文件死导出堆积**：
   - *根因*：历史重构移除了旧测试与旧调用方，但遗留了 `TaskCancellationConvergenceTestHooks`、`setPtyHostProcessFactoryForTest` 等生产分支及 `engine/store.ts` 中 13 个无人调用的查询函数（反向拉入 `@/integrity/*`、`@/acceptance/*`、`@/research/*` 4 条向上依赖）。
   - *影响面*：上述 14 个核心生产文件，均零外部引用，删除后仅降低模块耦合度与运行边数，不改变任何公开契约。

## 风险与边界

- 所有待删符号均经过 `knip` + 全仓（含 `src/`、`test/`、`script/` 及其他工作区包）全文词边界检索确认零调用，并避开所有反射/星号导入（如 `format/formatter.ts`）与测试仍依赖的导出。
- 不触碰工作区并发任务正在修改的文件，严禁覆盖共享暂存区。

## 实施结果与验证证据

- **运行期 Bug 修复（4 处）**：
  - `packages/opencorvus/src/sandbox/network-proxy.ts`：新增 `decodeIpv6MappedIpv4` 还原点分与十六进制 IPv6-mapped IPv4（如 `::ffff:7f00:1`、`::ffff:ac10:5`、`::ffff:a9fe:a9fe`）并递归校验私网/回环段，移除 `isDomainAllowed` 冗余双 `if` 死分支，修复流式上游错误 `headersSent` 销毁语义及 `clientReq` 错误销毁上游句柄。
  - `packages/opencorvus/src/snapshot/checkpoint.ts`：引入按会话串行互斥锁 `withSessionWriteLock` 消除并发写入丢更新竞态；`revertCheckpoints` 以 `(right.createdAt - left.createdAt) || (right.index - left.index)` 严格逆序消除同毫秒乱序还原缺陷；修复 `writeManifest` 失败时清理残留临时文件。
  - `packages/opencorvus/src/session/rewind.ts`：提取公共 `applyRewindPlan`，对已被 Git `Snapshot.Patch` 覆盖的文件跳过 `FileCheckpoints.revert`，防止重叠回滚后写覆盖前写。
  - `packages/opencorvus/src/shell/background-registry.ts`：严格正则校验 PID 字符串消除 `Number("") === 0` 误匹配，并将 `disposeSession` 升级为 `Promise.allSettled` 并发停机。
- **死测试钩子与死导出清扫（15 个生产文件，净删减 ~570 行）**：
  - 清除 6 个生产文件中的死 `*ForTest` / `*TestHooks` 污染：`task-api/index.ts`（含取消收敛热路径注入分支）、`pty/host.ts`（含 `createHostProcess` 间接层）、`execution-capsule/runtime.ts`、`orchestrator/agent.ts`、`integrity/team-agent.ts`、`frontend-research/agent.ts`。
  - 清除 9 个核心文件的高频死导出集群：`engine/store.ts`（13 处死导出并切断其对 `@/integrity/review-artifact`、`@/acceptance/types`、`@/research/schema`、`@/research/frontend-research-artifact` 的 4 条向上跨层依赖）、`integrity/review-artifact.ts`（`parseIntegrityReviewArtifactPayload`）、`engine/task-root-ingress-delivery.ts`（4 处）、`architect/contract-graph.ts`（4 处及 `indent()`）、`check/policy.ts`（4 处及 `matches()`）、`util/queue.ts`（`AsyncQueue`）、`util/pixel-stats.ts`（`decodePNG`、`topKPalette`）、`browser-preview/extract.ts`（`extractBrowserPreviewUrlFromText`）、`protocol/delivery.ts`（`SchedulerMessageProtocol`）。
- **验证结果（全部退出 0）**：
  - 全仓 8 项健康门禁全部通过：`check:dead-code`、`check:control-state-redundancy`（54 tables）、`check:control-lease-owners`（18 owners / 25 acquire sites）、`check:package-topology`、`check:expert-squad-capabilities`（122/122）、`api:routes-check`（36 files）、`docs:check`（356 ops, 26 groups）、`check:architecture-index`（20 current docs）。
  - `bun run typecheck`（8/8 工作区包 + 专家团类型 + 数据库迁移 + SDK 导入）全部通过。
  - 5 组正向回归测试（38 项用例，205 项断言，0 失败）：`harness-round4-parity`（8/8，85 assertions，覆盖 IPv6-mapped SSRF、并发 Checkpoints 互斥、同毫秒逆序还原、后台进程空串 PID）、`os-sandbox`（6/6）、`harness-round2-capabilities`（7/7）、`harness-round3-closure`（5/5）、`task-control-reconciliation`（12/12）。
