# 数据库框架级重建（Clean `OCV2` 基线 DDL、旧库无损自动归档重建、轻量增量迁移引擎、声明式可重建派生索引注册表）与渐进式暴露纯名录闭环方案

## Recall

- **用户原始要求**：
  1. 追问“怎么解决数据库的问题？有没有比较重建 DDL，不迁移？渐进式暴露和按需搜索授权如何协作的？”及“你觉得怎么做？”；
  2. 明确授权：**“可以重建数据库，目前用户不多”**、**“但求框架性一次改好”**。
- **全仓实测现状与根因**：
  1. `packages/opencorvus/src/storage/` 总计 44 文件 / **2.11 MB（2,109.6 KB）**；其中 `src/storage/migrations/` 累积了 33 个 v1..v21 历史迁移文件（**1.73 MB**），包含 5 份 320+ KB 全量静态 SQL（Structured Query Language，结构化查询语言）快照（1.61 MB 重复拷贝），根本原因是旧 `SchemaMigration` 强制每次结构演进复制整份 DDL（Data Definition Language，数据定义语言）且缺失轻量增量迁移原语；
  2. 已废弃的 v16 `tool_context_pruning` 表及其 3 个触发器永久滞留，且 [tool-part-facts.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/tool-part-facts.ts#L81-L82) 在每次读取任何 `ToolPart` 时都会执行一次针对空死表的额外 SQLite 查询；
  3. 派生全文检索索引 `memory_fts` 与 `conversation_user_fts` 未与权威事实表分层，导致历史上仅为了调整 FTS5（Full-Text Search 5，第五代全文检索）分词或列投影就连续消耗了 v14、v15、v17、v18 四次重型迁移；
  4. 渐进式暴露收紧 `coding` / `chat` / `work` 首轮常驻工具面后，休眠的已授权内置工具（`schedule`、`skill_market`、`continuous_goal`、`external_code_search`、12 个 `panel_*`、`work_artifact_*` 等）在 [routine-tools.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/capability/routine-tools.ts) 中缺少零 Schema 的纯名称索引，导致模型存在不知道休眠工具精确名称的盲区。
- **验收指标**：
  1. **Clean `OCV2` 基线与历史清零**：引入 SQLite 原生头部纪元标记 `PRAGMA application_id = 0x4F435632`（`"OCV2"`）与 `PRAGMA user_version = 1`；将 [ddl.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/storage/ddl.ts) 所依赖的 5 份活跃扩展/护栏 SQL 直接内联至 `ddl.ts`；彻底删除 `src/storage/migrations/` 下全部 33 个 v1..v21 历史文件（释放 **~1.73 MB** 冗余静态 SQL 与一次性历史迁移代码），[migrations/index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/storage/migrations/index.ts) 收敛为单一 `{ version: 1, name: "Clean OCV2 SQLite baseline", ddl: SCHEMA_DDL }`；
  2. **物理清除 `tool_context_pruning` 死表与无效热路径查询**：从 `session.sql.ts`、`schema.ts`、`ddl.ts` 与 `tool-part-facts.ts` 中移除已废止的 `ToolContextPruningTable` 及其 3 个触发器和每次读取 `ToolPart` 的空表查询；
  3. **零数据丢失、Windows/多进程并发安全的旧库自动归档与原地重建**：当打开 `application_id === 0` 且存在旧表或 `user_version > 0` 的历史库（无论 WAL [Write-Ahead Logging，预写日志] 还是 rollback 日志模式）时，在 `PRAGMA main.locking_mode = EXCLUSIVE` + `BEGIN IMMEDIATE` 独占事务内先将完整含 WAL 快照原子写入 `legacy-backups/<name>.legacy-v<from>.<ts>.<uuid>.sqlite`，再于同一事务内原地清表并按当前 `SCHEMA_DDL` 重建 `OCV2` v1，记录 `database schema ready`（`action: "rebuilt"`、`legacyVersion`、`backupPath`）；多进程并发开启同一旧库时后入者自动收敛至已重建完成的 `OCV2` v1 同一物理身份；
  4. **轻量增量迁移引擎（彻底告别 320 KB 全量快照拷贝）**：`SchemaMigration` 支持 `sql?: string` 增量 SQL（兼容 `ddl?: string` 声明式重建与 `migrate`）；`validateMigrationRegistry` 在 `:memory:` 中从 `v1.ddl` 按序重放全部增量 `v2..vN` 并与 `SCHEMA_DDL` 逐对象比对零漂移，确保未来 `OCV2` v2+ 每次演进只需 1–2 KB 增量补丁；
  5. **声明式可重建派生索引框架（`DerivedIndexRegistry`）**：新增 `database_derived_index` 元数据表与 [derived-index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/storage/derived-index.ts)，统一纳管 `memory_fts` 与 `conversation_user_fts` 两个派生 FTS5 索引；启动快路径检查 `definition_version`（一致即零开销跳过，变化或缺失时在单事务内自动按权威表确定性重建并回填），同时暴露 `Database.rebuildDerivedIndexes()`；未来调整 FTS5 分词/列投影无需任何数据库迁移版本升级；
  6. **渐进式暴露纯名录闭环与精确直通激活**：在 [routine-tools.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/capability/routine-tools.ts) 新增 `deferredRoutineToolNames` 并在 `routineToolPrompt` 中向静态 `system[0]` 输出单行零 Schema 休眠已授权工具名录（~150–480 字节，跨步 100% 字节恒等不破坏 KV Cache [Key-Value Cache，键值缓存]）；在 [catalog.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/capability/catalog.ts) 对精确匹配 `local_ref` 的查询给予最高优先级（`score = 2.0`）并更新 [capability-search.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/capability-search.ts) 描述；
  7. **架构文档、基线规则与全仓门禁**：更新 [02-data.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/02-data.md)、[capability-search-runtime.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/capability-search-runtime.md)、清理过期的 14 个单次历史迁移测试并新增正向综合契约测试，通过全部 `typecheck`、拓扑、迁移、控制状态、文档、死代码检查后提交并推送至 `origin/main`。
- **硬约束与并行工作区边界**：
  - 保留工作区中并行任务正在编辑的 `packages/overlay/src/components/SourceParts.tsx`、`packages/overlay/src/styles/surfaces/messages.css`、`specs/current/architecture/07-panel.md`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md` 及既有资源删除状态；
  - 零 UI（User Interface，用户界面）修改、零 UI 自动化测试、零负向测试；
  - `OCV2` 新基线自身保留完整的 `SCHEMA_BASELINE_REQUIRED`、`SCHEMA_VERSION_AHEAD`、`SCHEMA_MIGRATION_REQUIRED` 与 WAL 独占备份迁移安全契约，绝不静默丢弃 `OCV2` 用户数据。

---

## 问题深度、并发安全与架构设计审计

### 1. 为什么采用 `PRAGMA application_id = 0x4F435632` + 原地独占事务重建？
- **精准区分纪元，杜绝版本号歧义**：旧 v1..v21 库默认 `application_id = 0`、`user_version = 1..21`；新 `OCV2` 基线将 `application_id` 设为 `0x4F435632`（1329813042）、`user_version` 从 `1` 重新起算：
  - `application_id === 0` 且空库 → `initialized`（新建 `OCV2` v1）；
  - `application_id === 0` 且非空/旧版本 → `rebuilt`（归档旧库至 `legacy-backups/` 后原地事务重建为 `OCV2` v1）；
  - `application_id === 0x4F435632` 且 `user_version === 0` → `SCHEMA_BASELINE_REQUIRED`；
  - `application_id === 0x4F435632` 且 `user_version > target` → `SCHEMA_VERSION_AHEAD`；
  - `application_id === 0x4F435632` 且 `user_version < target` → `migrated`（WAL 独占锁 + `migration-backups/` + 增量/声明式升级）；
  - `application_id === 0x4F435632` 且 `user_version === target` → `validated`（零漂移校验，漂移报 `SCHEMA_MIGRATION_REQUIRED`）。
- **Windows 与多进程并发安全**：若通过删除旧文件实现重建，Windows 下并发持有旧句柄会触发 `EBUSY`/`EPERM`。改用 `PRAGMA main.locking_mode = EXCLUSIVE` + `BEGIN IMMEDIATE` 在同一连接上先 `sqlite.serialize()` 原子写盘备份，再于同一事务内按 `trigger → view → index → table` 顺序清空旧对象并重建 `SCHEMA_DDL`，最后提交并恢复 `NORMAL` 锁模式：
  - 断电/崩溃 100% 原子回滚，且 `legacy-backups/` 已 `fsync` 落盘；
  - 多进程并发打开同一旧库时，第二个进程在锁释放后重读 `application_id === 0x4F435632`，直接加入已完成重建的同一新库及同一 `Database.Identity()`。

### 2. 轻量增量迁移与 `validateMigrationRegistry` 双内存库闭环
- `SchemaMigration` 支持 `sql?: string`（增量 SQL）与 `ddl?: string`（基线或全表声明式重建）；`applyMigration` 对存在 `ddl` 的条目沿用声明式 `synchronizeTables` 表重建，对仅含 `sql`/`migrate` 的条目直接执行增量 SQL 与数据迁移，并可在事务尾部由 `migrateSchemaTransaction` 统一比对最终 `currentDDL`。
- `validateMigrationRegistry` 在 `:memory:` 中从 `migrations[0].ddl` 起步，依次执行 `migrations[1..N]` 并与全新 `:memory:` 执行 `currentDDL` 的 `readSchemaObjectShape` 逐对象对比，彻底终结每次迁移复制 320 KB 全量快照的历史反模式。

### 3. 声明式可重建派生索引框架（`DerivedIndexRegistry`）
- 新增 `DatabaseDerivedIndexTable`（`database_derived_index`）记录每个派生索引的 `name`、`definition_version` 与 `rebuilt_at`；
- [derived-index.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/storage/derived-index.ts) 声明 `memory_fts` 与 `conversation_user_fts` 的 `definitionVersion`、创建 DDL、配套清理触发器与确定性回填逻辑；
- 每次 `Database.Client()` 开库在 `migrateSchema` 之后调用 `reconcileDerivedIndexes(sqlite)`：若所有已注册索引的 `definition_version` 均已匹配则 O(1) 返回；若有索引版本号变化或缺失（如首次初始化或后续演进分词器），则在单事务内原子重建该派生索引并更新 `database_derived_index`（`schema-migration.ts` 的零漂移比对天然排除派生索引内部 shadow 表，保留真实 FTS5 结构一致性）。

### 4. 渐进式暴露纯名录与精确直通激活的 KV Cache 恒等证明
- `deferredRoutineToolNames` 仅依赖本轮不可变的 Revision-0 `occurrenceGrants`、合并权限策略 `visibleExecutionToolIDs` 与 Revision-0 `permanentRefs`——**不随同轮中 `capability_search` 动态激活工具而缩减**，确保 `system[0]` 在整轮 1..N 步 100% 字节恒等；
- `projectCapabilityCatalogSearch` 对精确匹配 `descriptor.ref.local_ref` 或 `descriptor.name` 的查询返回确定性最高分 `2.0`，保证模型从休眠名录里挑出 1–5 个工具名传入 `capability_search({ queries: [...] })` 时一步全量激活。

---

## 文件改动清单

1. **数据库核心框架**：
   - 新增 `packages/opencorvus/src/storage/derived-index.ts`；
   - 修改 `packages/opencorvus/src/storage/database.sql.ts`、`packages/opencorvus/src/storage/schema.ts`、`packages/opencorvus/src/storage/ddl.ts`、`packages/opencorvus/src/storage/schema-migration.ts`、`packages/opencorvus/src/storage/db.ts`、`packages/opencorvus/src/storage/migrations/index.ts`、`packages/opencorvus/script/check/database-migrations.ts`；
   - 移除 `ToolContextPruningTable` 死表及热路径查询：`packages/opencorvus/src/session/session.sql.ts`、`packages/opencorvus/src/session/tool-part-facts.ts`；
   - 删除 `packages/opencorvus/src/storage/migrations/0001..0021*` 全部 33 个历史迁移文件。
2. **渐进式暴露纯名录闭环**：
   - 修改 `packages/opencorvus/src/capability/routine-tools.ts`、`packages/opencorvus/src/capability/catalog.ts`、`packages/opencorvus/src/tool/capability-search.ts`、`packages/opencorvus/src/session/loop.ts`。
3. **测试与架构文档**：
   - 删除 12 个仅测试已下线 v1..v21 历史迁移的过期测试文件（保留并更新 `schema-migration.test.ts`、`schema-contract.test.ts`、`database-schema-log.test.ts`、`permission-ledger-migration.test.ts`、`scheduled-conversation-migration.test.ts`、`session/tool-context-pruning.test.ts`、`mcp-tool-result-model-projection.test.ts`、`prompt/system-and-routine-prompt-contract.test.ts`）；
   - 新增正向综合契约测试 `packages/opencorvus/test/storage/ocv2-baseline-and-derived-index.test.ts` 与在 `packages/opencorvus/test/sota-harness-context-parallel-patch.test.ts` 补齐休眠纯名录与精确激活测试；
   - 更新 `specs/current/architecture/02-data.md`、`specs/current/architecture/capability-search-runtime.md`、`specs/README.md`、`specs/records/2026-12/README.md`。

---

## 验证计划

1. 运行数据库与渐进式暴露专项及回归测试：
   - `bun test --cwd packages/opencorvus --timeout 90000 test/storage/ocv2-baseline-and-derived-index.test.ts test/storage/schema-migration.test.ts test/storage/schema-contract.test.ts test/storage/database-schema-log.test.ts test/storage/database-checkpoint.test.ts test/storage/database-transaction-contract.test.ts test/storage/drizzle-adapter-contract.test.ts test/session/tool-context-pruning.test.ts test/mcp-tool-result-model-projection.test.ts test/prompt/system-and-routine-prompt-contract.test.ts test/sota-harness-context-parallel-patch.test.ts test/sota-harness-alignment.test.ts test/memory/project-memory.test.ts test/session/conversation-search.test.ts`
2. 运行全仓门禁检查器：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology -- --index`
   - `bun run check:package-topology`
   - `bun run check:database-migrations`
   - `bun run check:control-state-redundancy`
   - `bun run check:control-lease-owners`
   - `bun run check:architecture-index`
   - `bun run check:expert-squad-topology`
   - `bun run check:expert-squad-capabilities`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:dead-code`
