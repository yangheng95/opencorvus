# Harness 收敛重构 Step 09：拆除 Capability 落盘存证快照、实施单调追加 Reveal 并抽离精简工具面解析器

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划推进 Wave 3 **Step 09**；用户明确选择 **方案 1（单调追加 Monotonic Append + 拆除落盘存证）**：保留 `capability_search` 的 `auto_reveal` 与真实 MCP（Model Context Protocol，模型上下文协议）/ 扩展工具顶层调用（兼容 `30fbfee4f`），改为仅追加不删改旧工具前缀以保护 KV（Key-Value，键值）Cache，同时彻底拆除 `capability-catalog.json` 磁盘附件存证与 `StaleCatalogOccurrenceError` 刚性锁死机制，并将 `session/loop.ts` 中 1,200 行 `resolveTools` 瘦身抽离至独立解析器模块。
- **验收指标**：
  1. **零落盘存证快照**：删除 `CatalogOccurrenceBinding.publish`（`AttachmentStore.write(..., "capability-catalog.json")`）、`read`/`readInput`/`readAssistant`（`AttachmentStore.readVerifiedReference`）、`bindAndBeginAssistant`（篡改用户 `TextPart.metadata` 写入 `catalog_snapshot_ref`/`catalog_snapshot_hash`）、`materializationScope`、`assertCurrent`、`StaleCatalogOccurrenceError` 运行时抛出路径、`CorruptCatalogOccurrenceError` 以及 `session/loop.ts` 中 `resolvePermanentProviderBaseDefinition`；每条用户输入零磁盘快照写入、零用户消息元数据改写。
  2. **实时内存派生与热加载**：工具可见性、Skill 范围、MCP 绑定与 `HarnessProjection` 实时从内存 `RuntimeCapabilityCatalog.snapshot(...)`、有效配置与运行期权限派生；中途热加载新配置、Skill 或 MCP 服务立即可被 `capability_search` 发现并激活，不抛 `StaleCatalogOccurrenceError` 炸断执行；已被移除或拒绝的历史已激活扩展在重新物化时平滑跳过。
  3. **单调追加（Monotonic Append）保护 KV Cache + 净化 `capability_search`**：移除 `CapabilitySearchInput.deactivate_refs` 及收据重排，扩展工具按实际激活先后顺序单调追加在不可变常驻工具基线之后（如先激活 `zeta` 再激活 `alpha`，顶层工具表顺序保持 `[...base, zeta, alpha]`，不破坏已有工具前缀）；保留 `auto_reveal` 自动激活能力；净化 `capability_search` 描述去除内部实现术语。
  4. **抽离 `packages/opencorvus/src/tool/surface-resolver.ts` 瘦身 `session/loop.ts`**：将原 `session/loop.ts` 中 1,215 行 `resolveTools`、250 行 `wrapExtraTool` 与相关 `prepareProviderTool`/`resolveSkillTool` 状态表抽离为无环（零 SCC）独立模块，`session/loop.ts` 净减超 1,400 行并仅保留薄转发导出。
  5. **文档与验证全绿**：更新 `specs/current/architecture/capability-search-runtime.md`；更新 `test/fixture/capability-occurrence.ts` 与触及测试，删除仅绑定旧磁盘快照/僵死校验的过期测试，新增覆盖零落盘、热加载、单调追加保前缀与 `auto_reveal` 的正向契约测试；通过 `typecheck`、`check:module-topology`、`check:dead-code`、`check:architecture-index`、`check:database-migrations`、`api:routes-check`。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源：彻底删除 `capability-catalog.json` 读写路径与 `deactivate_refs`，不留双轨兼容层；
  - 保留 `session/message.ts` 中 `Message.CatalogOccurrenceStaleError` 的历史错误 Schema 成员，保证历史 SQLite 会话只读回放与 OpenAPI 契约零破坏；
  - `tool/surface-resolver.ts` 不得反向 import `session/loop.ts`，确保 `check:module-topology` 保持零循环依赖；
  - 精准保留工作区 `session/loop.ts` L207 等并行任务的无关改动，提交时仅暂存 Step 09 改动。
- **已读资料与全仓搜索结论**：
  - 已读：`specs/current/architecture/capability-search-runtime.md`（全文件 486 行）、`capability/catalog-binding.ts`（全文件 880 行）、`capability/reveal-owner.ts`（全文件 637 行）、`capability/reveal-receipt.ts`（全文件 629 行）、`capability/harness-projection.ts`（全文件 160 行）、`capability/descriptor.ts`（L230–349）、`tool/capability-search.ts`、`tool/execution-surface.ts`、`tool/task-tool-invocation.ts`、`tool/task-tool-execution-scope.ts`、`agent/dispatch-stage-tool-factory.ts`、`mcp/host-session-runtime.ts`、`session/loop.ts`（L305–400、L975–1145、L2145–2285、L3980–5620、L5900–6140）、`test/fixture/capability-occurrence.ts`、`script/check/module-topology.ts`。
  - 全仓搜索确认：`CatalogOccurrenceBinding` 仅被 `catalog-binding.ts`、`reveal-owner.ts`、`session/loop.ts` 消费；`HarnessProjection` 未暴露在 `packages/sdk/openapi.json` 或 `packages/overlay`；`TaskToolExecutionScope` 仅读取 `capability_projection.active_refs`；`dispatch-stage-tool-factory.ts` 仅需 `durableToolkitInputRefs` 与 `DispatchStageOccurrenceBindingV2`（可纯内存从 `WorkerTurnDescriptor` + 实时 Catalog 派生）。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 每条用户输入都同步序列化整份 `CatalogViewSnapshotPayloadV3` 写入磁盘 `AttachmentStore`（`capability-catalog.json`）并改写用户 `TextPart.metadata`，随后每步重复回读并校验 6 层 SHA-256 哈希；中途热加载 MCP/Skill 或改配置立刻抛 `StaleCatalogOccurrenceError` 中断会话；动态激活扩展按字母重排且允许中途 `deactivate_refs` 删减工具，破坏顶层 `tools` 数组的 KV Cache 前缀；`session/loop.ts` 仅 `resolveTools` 就堆积超 1,200 行。
2. **直接触发点与根因**：
   - `session/loop.ts:2175–2264` 强制把输入消息与磁盘 `capability-catalog.json` 附件绑定，并在 `loop.ts:4019–5160`、`reveal-owner.ts:272–558` 及 `catalog-binding.ts` 中围绕该静态快照构筑了僵硬的跨步哈希锁死链条。
3. **旧路径未根治原因**：
   - 过去不断给快照增加 `schema_version`、`materialization_scope`、`permanent_provider_base_definition` 与 `StaleCatalogOccurrenceError` 分支，而未回归“内存实时派生 + 单调追加激活”的简洁设计。
4. **影响面与不适用项**：
   - 新增：`packages/opencorvus/src/tool/surface-resolver.ts`、`packages/opencorvus/test/capability/live-surface-and-monotonic-reveal.test.ts`。
   - 修改：`packages/opencorvus/src/capability/catalog-binding.ts`、`packages/opencorvus/src/capability/harness-projection.ts`、`packages/opencorvus/src/capability/descriptor.ts`、`packages/opencorvus/src/capability/reveal-receipt.ts`、`packages/opencorvus/src/capability/reveal-owner.ts`、`packages/opencorvus/src/tool/capability-search.ts`、`packages/opencorvus/src/mcp/host-session-runtime.ts`、`packages/opencorvus/src/mcp/index.ts`、`packages/opencorvus/src/session/loop.ts`、`specs/current/architecture/capability-search-runtime.md`。
   - 测试收敛：更新 `test/fixture/capability-occurrence.ts` 与受影响测试；删除仅验证旧磁盘快照/僵死锁死的 `test/capability/catalog-binding.test.ts` 与 `test/capability/projected-mcp-calltime-stale.test.ts`（或按新契约精简收敛）。
   - 不适用项：无 SQLite Schema 变更；不修改 `permission/policy-rules.ts` 求值语义与 `permission/authority.ts` 账本模型（归 Step 10）。

---

## 实施方案

1. **瘦身 `capability/catalog-binding.ts` 与 `capability/harness-projection.ts`**：
   - 删除所有磁盘 `AttachmentStore` 读写、`TextPart.metadata` 绑定、`materializationScope`、`assertCurrent`、`StaleCatalogOccurrenceError`、`CorruptCatalogOccurrenceError`；
   - 保留 `McpToolParentBindingV2`、`DispatchStageOccurrenceBindingV2`、`durableToolkitInputRefs` 与 `deriveDispatchStageOccurrenceBindings(snapshot, runtimeContract)`，新增纯内存 `LiveCapabilityCatalog` 类型；
   - `HarnessProjection` 将 `catalog_snapshot_ref`/`catalog_snapshot_hash` 收敛为 `catalog_revision`。
2. **改造 `capability/descriptor.ts`、`tool/capability-search.ts`、`capability/reveal-receipt.ts`、`capability/reveal-owner.ts` 为单调追加与实时热加载**：
   - 移除 `CapabilitySearchInput.deactivate_refs`，净化 `capability_search` 工具描述与字段说明；
   - `CapabilityRevealReceipt`（v3 单调追加）记录 `occurrence_id`、`search_call_id`、`prior_revision`、`revision`、`result_refs`、`activated`、`active_refs`、`active_definition_digest`、`active_payload_chars`、`active_payload_tokens`；`foldCapabilityRevealReceipts` 严格按激活先后顺序维护 `definitions`，不再按字母重排且无中途移除；
   - `createCapabilityRevealOwner` 接收实时 `loadLiveCatalog` 回调而非读磁盘附件，支持热加载配置/Skill/MCP 立即被 `capability_search` 发现与 `auto_reveal` 激活。
3. **支持实时 MCP 物化（`mcp/host-session-runtime.ts`、`mcp/index.ts`）**：
   - `HostSessionMcpRuntime.exactTool` 与 `MCP.exactCatalogTool` 允许省略 `expectedOwnerRevision` 以实时绑定当前在线 MCP 服务快照，避免配置或工具列表刷新触发僵死报错。
4. **抽离 `packages/opencorvus/src/tool/surface-resolver.ts` 并瘦身 `session/loop.ts`**：
   - 将 `prepareProviderTool`、`resolveSkillTool`、`wrapExtraTool`、`visibleChatSkillNames`、已解析表面 WeakMap 注册表与精简后的 `resolveToolSurface` 移入 `tool/surface-resolver.ts`（通过回调注入 `prompt`、`resolveMissionSearchAuthority` 与任务调度投影，零反向依赖 `session/loop.ts`）；
   - 按“不可变常驻基线（`capability_search` + 常驻工具 + 运行期投影 + Skill 加载器）→ 单调追加的已激活扩展（按激活先后顺序）”构造顶层 `tools` 表；
   - `session/loop.ts` 删除 `resolvePermanentProviderBaseDefinition`、旧 `CatalogOccurrenceBinding` 落盘/回读块与 1,200 行内联 `resolveTools`，仅保留薄转发导出。
5. **更新架构文档与测试并跑全套门禁**。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 60000 test/capability/ test/session-loop-tool-authority-integration.test.ts test/session/session-loop-execution-occurrence.test.ts test/mcp/host-session-runtime.test.ts test/kv-cache-prefix-architecture.test.ts test/prompt-composition-fingerprint.test.ts`
2. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:dead-code && bun run check:module-topology && bun run check:database-migrations && bun run check:architecture-index && bun run api:routes-check`
