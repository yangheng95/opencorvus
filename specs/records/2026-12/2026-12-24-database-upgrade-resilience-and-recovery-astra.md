# 数据库升级防卡死、声明式派生自愈与用户友好恢复体系架构改造方案（Astra 分里程碑实施与验收）

> 实施引擎：Astra（本机 OpenAI Codex Command-Line Interface [CLI，命令行界面]，`codex-cli 0.177.0`，`codex exec -m gpt-6.3-astra -s workspace-write`，`model_reasoning_effort = "xhigh"`）
> 协调与验收：主代理负责架构设计、分里程碑调度 Astra 实施、逐文件代码复核、正向契约测试与全仓门禁验证、Node.js Playwright 有头可见 Graphical User Interface（GUI，图形用户界面）视觉复核，以及选择性提交与推送。

---

## 一、Recall（原始要求、现场取证、硬约束与全仓搜索结论）

### 1.1 用户原始要求
1. 用户反馈：“数据库升级经常卡死，对用户太不友好了，怎么彻底解决（原字“孑孓”）问题？”，并贴出 `overlay-startup.log`：
   - 历史 2026-09-29 / 2026-10-04：`managed backend exited before becoming healthy: exit code: 1` / `Runtime preparation and cleanup failed`；
   - 当前 2026-12-24：`[1798048549] ... Managed backend startup failed: DatabaseUnavailableError: Database version 26 differs from its declared schema: missing schema object index:message_summary_idx. A versioned migration is required. The pre-upgrade backup is at ...opencorvus.db.v20-to-v26....sqlite.` / `recovery: Stopped`。
2. 主代理给出只读取证结论与四层根治方案后，用户明确授权：**“让astta实施”**（即调度 Astra 落地四层全套方案并完成端到端验收）。

### 1.2 实测现场取证与五大数据/控制流根因
主代理对 `C:\Users\hengu\AppData\Local\OpenCorvus\data\opencorvus.db`（只读）、`migration-backups/`、`overlay-startup.log`、`dev.log` 与全仓源码完成调查，实证如下：

1. **直接现场触发点**：
   - 用户本地 `opencorvus.db` 处于 `OCV2`（OpenCorvus v2 纪元，`PRAGMA application_id = 0x4F435632`）`user_version = 20`（`2026-12-20 01:04` 升级），比 40 分钟后提交的 `b6827338c`（[bus-retention-v20.ts](../../../packages/opencorvus/src/storage/migrations/bus-retention-v20.ts)）仅缺 **3 个非唯一查询索引**（`message_summary_idx`、`part_calendar_idx`、`tool_part_outcome_calendar_idx`），136 张表、列定义、数据、外键、唯一索引、触发器与视图全部一致。
   - 由于 [schema-migration.ts](../../../packages/opencorvus/src/storage/schema-migration.ts) 与 [schema-contract.ts](../../../packages/opencorvus/src/storage/schema-contract.ts) 对全部 **641 个对象**（136 表 + 82 唯一索引 + **187 非唯一索引 + 235 触发器 + 1 视图**）做逐字符全等校验且不区分权威数据对象与可重建派生对象，缺少 1 个查询索引就导致 `v20→v22`、`v20→v23`、`v20→v25`（4 次）、`v20→v26`（2 次）连续 4 天共 8 次升级回滚并堆满备份。
   - 12 月 13 日至 23 日 11 天内累积 25 次增量迁移，其中 **6 个版本（24%，`v02/v06/v09/v11/v13/v25`）纯改非唯一索引或触发器**；历史 v15 也发生过同类漂移事故（被迫编写 `prepareRsiDevV15`）。
2. **启动耗时膨胀与 30 秒硬杀死循环**：
   - Tauri 监管器硬编码 `SERVER_HEALTH_READINESS_TIMEOUT = 30s`（[constants.rs](../../../packages/overlay/src-tauri/src/supervisor/constants.rs)）；
   - 后端 [prepareServerRuntimeForListener](../../../packages/opencorvus/src/cli/server-runtime.ts) 在监听与写 startup receipt 前同步执行 `Database.Client()`，且全程无进度心跳回传，大库 `VACUUM main INTO` + 迁移 + 索引 + FTS5（Full-Text Search 5，第五代全文检索）重建极易突破 30 秒被强杀并进入重试死循环；
   - 实测 `migrateSchema()` 每次冷启动都无条件调用 `validateMigrationRegistry()` 并再建 `:memory:` 校验，共构造 **3 次** 641 对象内存库（单次 `SCHEMA_DDL` 约 **322 ms**，合计 ~1 秒纯浪费）。
3. **锁与日志模式自陷 + 备份无限堆积**：
   - `saveSnapshotFile` 将备份文件头改写为 rollback 模式（`[1, 1]`），但 `migrateSchema` 却拒绝升级非 WAL（Write-Ahead Logging，预写日志）数据库，导致官方备份恢复后反而无法升级；
   - 升级阶段 `busy_timeout` 仅 5 秒且缺乏占用进程诊断；失败重试无限写入重复全量备份。
4. **桌面启动页死胡同与三重报错轰炸**：
   - [lifecycle.rs](../../../packages/overlay/src-tauri/src/lifecycle.rs) 在主窗口已显示失败界面时仍同步弹出原生 OS（Operating System，操作系统）错误框与系统通知；
   - [index.html](../../../packages/overlay/src/index.html) 仅有“重试”和“查看日志”按钮，无结构化故障分类（进程占用 / 版本超前 / 迁移受阻 / 库损坏），无安全归档恢复入口，[cmd/db.ts](../../../packages/opencorvus/src/cli/cmd/db.ts) 也缺乏 `db doctor` / `db repair`；
   - `overlay-startup.log` 只追加不轮转，数月前日志持续混在最新诊断上方。

### 1.3 硬约束与并行工作区安全边界
- **数据零丢失底线**：遵循 `AGENTS.md` 与 [02-data.md](../../current/architecture/02-data.md)——表结构、列、约束、唯一索引和语义数据迁移必须继续走不可变版本化迁移 + 独占锁 + 事务与事前备份；绝不静默丢弃或自动清空 `OCV2` 用户数据；任何归档重建必须由用户在明确说明备份路径后二次确认执行，且只移动归档到 `recovery-backups/`，不删除用户数据。
- **不直接改动用户本机生产库**：自动化测试一律在隔离临时目录运行，严禁修改 `C:\Users\hengu\AppData\Local\OpenCorvus\data\opencorvus.db`（测试中构造等结构 `v20` 缺失 3 索引夹具验证无损自动升级到 `v26`）。
- **无无效哈希/摘要门禁**：`check:database-migrations` 使用真实 SQLite 行为与结构重放验证，不新增脆弱的源码文本摘要校验。
- **零 UI 自动化测试、零负向测试**：非 UI 核心逻辑与 Rust 监管器使用聚焦正向契约测试；桌面启动恢复 UI 只做真实可见页面有头 Node.js Playwright 渲染截图 + 人工视觉复核，不写 DOM（Document Object Model，文档对象模型）/快照/Playwright 自动化测试。
- **双语全覆盖**：桌面端新增全部进度与恢复文案必须接入 `zh-CN` 与 `en-US` 双语目录。
- **保留并行工作区改动**：工作区中存在并行任务正在修改的 `packages/opencorvus/src/runtime/process-occurrence.ts`、`packages/opencorvus/test/runtime/process-occurrence-evidence.test.ts`、`packages/overlay/src/components/**`、`packages/overlay/src/styles/**`、`packages/overlay/src/i18n/zh-CN.json`、`specs/current/architecture/02-data.md`、`specs/README.md`、`specs/records/2026-12/README.md` 等文件，**严禁回退、覆盖或混入无关修改**；共有文件只做精确增量编辑，提交前按文件/精确差异隔离。

---

## 二、四里程碑架构设计与验收标准

### Milestone 1：权威架构与声明式派生架构分层（`packages/opencorvus/src/storage/`）
- **文件范围**：
  - `packages/opencorvus/src/storage/schema-contract.ts`
  - `packages/opencorvus/src/storage/schema-migration.ts`
  - `packages/opencorvus/src/storage/db.ts`
  - `packages/opencorvus/test/storage/schema-migration.test.ts`
  - `packages/opencorvus/test/storage/schema-contract.test.ts`
  - `packages/opencorvus/test/storage/ocv2-baseline-and-derived-index.test.ts`
- **设计契约**：
  1. 在 `schema-contract.ts` 定义清晰单一分类函数 `isReconcilableSchemaObject(object: SchemaObject): boolean`：
     - **可声明式自愈（Reconcilable）**：`trigger`、`view`、以及显式非唯一索引（`type === "index" && sql !== null && !/^CREATE\s+UNIQUE\s+INDEX\b/i.test(sql.trim())`）。
     - **权威数据对象（Authoritative）**：`table`（非 FTS5 派生对象由现有 `derived-index.ts` 先行处理）、`UNIQUE INDEX` 及隐式自动索引（`sql === null`）。
  2. 提供 `findAuthoritativeSchemaDrift(expected, actual)` 与 `reconcileDeclarativeSchemaObjects(sqlite, expectedObjects)`：
     - 事务内流程：执行待升版本迁移 → `reconcileDerivedIndexes`（FTS5）→ 检查 `findAuthoritativeSchemaDrift`（若有表/列/唯一索引漂移立即 `SCHEMA_MIGRATION_REQUIRED` 回滚，绝不破坏现场！）→ 若权威结构 100% 匹配，自动协调可自愈对象：按 `DROP TRIGGER → DROP VIEW → DROP INDEX → CREATE INDEX → CREATE VIEW → CREATE TRIGGER` 顺序修复缺失、多余或定义变更的对象，返回 `reconciledObjects: string[]` → 最终 `findSchemaObjectDrift` 零漂移校验。
     - `MigrationReceipt` 增加可选字段 `reconciledSchemaObjects?: string[]`，供 `database schema ready` 日志与 `db repair` 输出。
  3. 同步更新 `validateMigrationRegistry`：从 `v1`（或最近 `ddl` 锚点）重放全部迁移后，严格校验 `findAuthoritativeSchemaDrift` 为空，再执行 `reconcileDeclarativeSchemaObjects` 验证全部声明式索引/视图/触发器可干净落地且与 `currentDDL` 零漂移。
  4. **热路径去重优化**：引入进程内有界 `readTargetSchemaSnapshot(currentDDL)` 缓存（单次构建 `:memory:` 复用 `objects` 与 `shape`），并在 `migrateSchema` 拆出 O(N) 元数据检查 `assertMigrationRegistryMetadata(migrations)`；`Database.Client()` 打开生产库时可设置 `skipRegistryReplay: true`（CI / `check:database-migrations` 负责完整历史重放校验，运行时仍对实库执行完整结构校验与自愈），冷启动消除 ~700–1000 ms 冗余 `:memory:` 构造。
- **正向测试验收**：
  - 模拟用户真实故障：构建 `OCV2 v20` 数据库并删除 `message_summary_idx`、`part_calendar_idx`、`tool_part_outcome_calendar_idx`，调用生产 `Database.Client()` / `migrateSchema` 自动无损补齐 3 个索引并成功升至当前版本（v26），保留所有业务行、`MigrationReceipt.reconciledSchemaObjects` 精确列出 3 个索引且后续再次打开为 `validated` 零漂移；
  - 同版本库缺失/被改动非唯一索引、触发器或视图时自动无感自愈；
  - 缺失/多出权威表、修改列定义或缺少唯一索引时仍严格报 `SCHEMA_MIGRATION_REQUIRED` 并完整回滚原库（保留既有 `schema-contract.test.ts` 契约）。

### Milestone 2：升级进度心跳、动态看门狗、WAL 自愈与备份去重（`packages/opencorvus` + `packages/overlay/src-tauri`）
- **文件范围**：
  - `packages/opencorvus/src/storage/schema-migration.ts`
  - `packages/opencorvus/src/storage/db.ts`
  - `packages/opencorvus/src/storage/db-errors.ts`
  - `packages/opencorvus/src/cli/server-runtime.ts`
  - `packages/opencorvus/src/cli/cmd/serve-impl.ts`
  - `packages/overlay/src-tauri/src/supervisor/constants.rs`
  - `packages/overlay/src-tauri/src/supervisor/health.rs`
  - `packages/overlay/src-tauri/src/supervisor/tests.rs`
  - `packages/overlay/src-tauri/src/lifecycle.rs`
  - `packages/overlay/src-tauri/src/contracts.rs`
  - `packages/opencorvus/test/storage/schema-migration.test.ts`
- **设计契约**：
  1. **修复 Rollback 模式自陷**：当 `migrateSchema` 升级旧版本库发现当前 `journal_mode` 非 `wal`（如从官方 `migration-backups/*.sqlite` 恢复）时，在 `PRAGMA main.locking_mode = EXCLUSIVE` 独占保护下尝试切换 `PRAGMA main.journal_mode = WAL` 并核验成功后再执行备份与升级（若有其他连接占用则由 SQLite 原生返回 `SQLITE_BUSY`，确保安全；仅当无法切换 WAL 时报 `SCHEMA_MIGRATION_REQUIRED`）。更新 `schema-migration.test.ts` 中对应的旧测试为新契约正向测试。
  2. **升级锁韧性与备份留存收敛**：
     - 升级独占锁阶段将连接 `busy_timeout` 临时提升至 `15000 ms`，结束后恢复 `5000 ms`；
     - 在 `saveSnapshotFile` 写入新备份后，对 `migration-backups/` 中**同一 `tag`（如 `v20-to-v26`）**的历史副本执行有界保留（保留最新 2 份，永不删除刚创建的 `backupPath`，不动 `legacy-backups/` 与其他 tag），彻底防止失败重试刷爆磁盘。
     - 当 `Database.Client()` 因 `SQLITE_BUSY*` / `SQLITE_LOCKED*` 初始化失败时，保留原 SQLite code 并可附带只读探测到的活跃 `process-occurrences` PID/port 提示，透传至结构化错误。
  3. **单一路径启动进度心跳协议**：
     - 复用 `<occurrence>.startup.json` 启动回执文件（`schemaVersion: 1`），新增中间态 `outcome: "starting"`：
       `{ schemaVersion: 1, occurrenceID, outcome: "starting", stage: "opening_db" | "backing_up" | "migrating" | "reconciling_schema" | "verifying" | "preparing_runtime", fromVersion?, toVersion?, currentVersion?, updatedAtMs }`；
     - `outcome: "failed"` 扩展可选结构化字段：`errorCode?`、`databasePath?`、`backupPath?`；
     - `migrateSchema` 接收可选同步回调 `onProgress?: (event) => void`，在 `backing_up`、每个迁移步 `migrating (from→to, current)`、`reconciling_schema`、`verifying` 触发原子写入（同步写临时文件 + rename，不阻塞事件循环，写入失败不破坏迁移本身）。
  4. **Tauri 动态看门狗与实时进度推送**：
     - `constants.rs` 保留 `SERVER_HEALTH_READINESS_TIMEOUT = 30s`（无进度心跳超时），新增 `SERVER_HEALTH_MIGRATION_STAGE_TIMEOUT = 180s`（单阶段活跃等待上限）与 `SERVER_HEALTH_MIGRATION_MAX_TIMEOUT = 600s`（总迁移上限）；
     - `wait_for_server_health` 支持接收 `on_progress` 回调（由 `lifecycle.rs` 转发至 `emit_startup_progress` 驱动 Splash 实时双语文案），当读到 `StartupFact::Starting` 且阶段/时间戳推进或处于数据库备份/迁移阶段时动态放宽 deadline 至上限；一旦进程退出或读到 `StartupFact::Failed`，立即终止等待并返回结构化失败详情。

### Milestone 3：行为级迁移门禁与 `opencorvus db doctor / repair`（`packages/opencorvus`）
- **文件范围**：
  - `packages/opencorvus/script/check/database-migrations.ts`
  - `packages/opencorvus/src/storage/db-doctor.ts`（新模块，只读诊断引擎）
  - `packages/opencorvus/src/cli/cmd/db.ts`
  - `packages/opencorvus/test/storage/db-doctor-and-repair.test.ts`（新建正向契约测试）
- **设计契约**：
  1. **`check:database-migrations` 行为升级**（严禁使用源码文本哈希）：
     - 从 `v1` 逐版重放至 `vN`，验证每步执行无报错且零外键违例；
     - 验证重放终点权威结构（表 + 唯一索引）与 `SCHEMA_DDL` 零漂移；
     - 验证 `reconcileDeclarativeSchemaObjects` 在重放权威结构上能零漂移收敛到完整 `SCHEMA_DDL`；
     - 额外执行一次**“派生漂移跃迁演练”**：在内存库构建 `v20` 并移除所有非唯一索引、触发器与视图后升级至 `vN`，证明升级链路可 100% 自动自愈到零漂移终点。
  2. **`opencorvus db doctor [--json]`**：
     - 纯只读检查 `Database.Path()`，绝不改库、绝不触发迁移；
     - 输出路径、文件与 WAL 大小、`applicationId`（`OCV2`/`legacy`/`unknown`）、`userVersion`/`targetVersion`、`journalMode`、权威漂移列表、可自愈派生漂移列表、备份统计、明确状态码（`healthy` / `upgrade_available` / `reconcilable_drift` / `legacy_rebuild_available` / `version_ahead` / `authoritative_drift` / `missing` / `locked_or_unreadable`）与本地化建议操作。
  3. **`opencorvus db repair [--rebuild-fts] [--json]`**：
     - 非破坏性维护命令，保留全部用户数据；通过 `Database.Client()` 执行受备份保护的版本升级与声明式对象自愈（可选 `--rebuild-fts` 强制重建全部 FTS5 派生索引），输出完整结构化回执。

### Milestone 4：结构化启动恢复桌面界面与 `overlay-startup.log` 轮转（`packages/transport-protocol` + `packages/overlay`）
- **文件范围**：
  - `packages/transport-protocol/src/native/server.ts` + `packages/transport-protocol/test/contract.test.ts`
  - `packages/overlay/src-tauri/src/contracts.rs`
  - `packages/overlay/src-tauri/src/lifecycle.rs`
  - `packages/overlay/src-tauri/src/commands.rs`
  - `packages/overlay/src-tauri/src/main.rs`
  - `packages/overlay/src/services/startup-copy.ts`
  - `packages/overlay/src/i18n/en-US.json`
  - `packages/overlay/src/i18n/zh-CN.json`（严格保留并行任务现有改动！）
  - `packages/overlay/src/index.html`
- **设计契约**：
  1. **结构化故障分类（Rust ↔ Transport Protocol ↔ Overlay 三端对齐）**：
     - 新增 `StartupFailureKind`: `"databaseLocked" | "databaseVersionAhead" | "databaseMigrationBlocked" | "databaseCorrupt" | "startupTimeout" | "other"`；
     - 在 `ManagedStartupFailure`、`StartupProgress` 及 `ManagedStartupFailureSchema`（`transport-protocol`）中增加可选字段 `failureKind`、`errorCode`、`databasePath`、`backupPath`；
     - 由结构化 `StartupFact::Failed` 的 `errorCode`（必要时结合 stage/timeout）确定性归类，不靠脆弱英文文案猜测。
  2. **取消主窗口可见时的三重弹窗轰炸**：
     - 当 `attempt.is_some()` 且主窗口已可见时，由启动页本身呈现本地化恢复卡片，不再重复弹出阻塞式原生 OS `MessageDialogKind::Error` 对话框和重复系统通知；仅在托盘重启（`attempt.is_none() && intent == StartupIntent::Tray`）或主窗口缺失时弹出原生提示。
  3. **`overlay-startup.log` 有界轮转**：
     - `append_overlay_startup_diagnostic` 在写入前若 `overlay-startup.log` 超过 `512 KiB`，自动原子轮转到 `overlay-startup.prev.log`，防止历史数月前的旧崩溃长期滞留顶部。
  4. **受控无损归档恢复命令 `overlay_startup_archive_database`**：
     - 新建 Tauri 命令并注册于 `main.rs`：获取 `Server` 锁并确认后端已停止，将 `<data_dir>/opencorvus.db`（及 `-wal`/`-shm` 若存在）**原子移动**至 `<data_dir>/recovery-backups/opencorvus.db.archived.<timestamp>/`（绝不删除用户数据；文件被他进程锁定时明确报错并返回）；返回归档目录路径。
     - 新建 `overlay_startup_open_folder`（或复用 `overlay_startup_open_log` 安全打开备份目录）供“打开备份目录”按钮使用。
  5. **桌面启动页双语恢复卡片（`index.html` + `startup-copy.ts` + `i18n`）**：
     - 迁移期间实时显示本地化阶段文案（如“正在备份并升级数据库，原有数据已完整保留…”）；
     - 失败时按 `failureKind` 展示清晰易懂的中/英文标题与引导说明，将原始技术详情收进可展开 `<details>` 诊断区；
     - 按场景展示对应动作：**重试**、**查看日志**、**打开备份目录**（存在备份或数据路径时），以及仅对 `databaseMigrationBlocked` / `databaseCorrupt` 显示的 **“归档旧库并全新启动”**（点击后展开内联二次确认条，明确告知旧库将原样保留于 `recovery-backups/`，确认后调用 `overlay_startup_archive_database` 并自动触发 `overlay_startup_retry`）。
     - 同步更新 [02-data.md](../../current/architecture/02-data.md) 的数据架构说明。

---

## 三、总体验收计划

1. **后端存储与 CLI 正向契约测试**：
   - `bun test --cwd packages/opencorvus --timeout 90000 test/storage/schema-migration.test.ts test/storage/schema-contract.test.ts test/storage/ocv2-baseline-and-derived-index.test.ts test/storage/database-schema-log.test.ts test/storage/bus-retention-migration.test.ts test/storage/rsi-authority-migration.test.ts test/storage/rsi-evaluation-migration.test.ts test/storage/db-doctor-and-repair.test.ts`
   - `bun test --cwd packages/transport-protocol test/contract.test.ts`
2. **Rust / Tauri 监管器单元测试**：
   - `cargo test --manifest-path packages/overlay/src-tauri/Cargo.toml`
3. **全仓门禁检查器**：
   - `bun run check:database-migrations`
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/transport-protocol typecheck`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run check:module-topology`
   - `bun run check:package-topology`
   - `bun run check:architecture-index`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:dead-code`
4. **桌面启动恢复 UI 有头可见 GUI 实测（Node.js Playwright，`headless: false`）**：
   - 渲染真实编译后的 `packages/overlay` 启动页，分别注入模拟的升级进度态、`databaseLocked`、`databaseVersionAhead`、`databaseMigrationBlocked`（含内联二次确认归档条）在 `zh-CN` 与 `en-US` 下截屏，并由主代理逐张人工视觉核查。
5. **真实隔离复验**：
   - 对用户 `opencorvus.db` 只读复制一份到 `%TEMP%` 隔离目录（**不改原生产文件**），用本仓新代码对该隔离副本运行 `db doctor` → `db repair` → `db doctor`，验证 100% 无损从 v20 自动补齐 3 索引并升级到 v26。

---

## 四、Astra 分里程碑实施与主代理验收记录

### 4.1 Milestone 1（权威架构与声明式派生架构分层）
- **改动文件**：`packages/opencorvus/src/storage/schema-contract.ts`、`packages/opencorvus/src/storage/schema-migration.ts`、`packages/opencorvus/src/storage/db.ts`、`packages/opencorvus/test/storage/schema-migration.test.ts`、`packages/opencorvus/test/storage/schema-contract.test.ts`、`packages/opencorvus/test/storage/ocv2-baseline-and-derived-index.test.ts`、`packages/opencorvus/test/storage/database-schema-log.test.ts`。
- **核心落地**：`isReconcilableSchemaObject` / `findAuthoritativeSchemaDrift` / `reconcileDeclarativeSchemaObjects`（含 `DROP VIEW` 级联 `INSTEAD OF` 触发器重建）、`readTargetSchemaSnapshot` 单例缓存、`assertMigrationRegistryMetadata` 与 `skipRegistryReplay`、以及 `validateDeclarativeReferences` 延迟引用编译检查。
- **验证**：`check:database-migrations` 通过；7 组存储测试 99/99 通过（1,023 断言）；`packages/opencorvus typecheck` 通过；移除全部 412 个派生对象的退化 v20 库升级至 v26 后 641 对象零漂移且 `PRAGMA integrity_check = ok`。

### 4.2 Milestone 2（迁移进度心跳、Tauri 动态看门狗、Rollback 自愈切 WAL 与备份去重）
- **改动文件**：`packages/opencorvus/src/storage/schema-migration.ts`、`packages/opencorvus/src/storage/db.ts`、`packages/opencorvus/src/storage/db-errors.ts`、`packages/opencorvus/src/cli/server-runtime.ts`、`packages/opencorvus/src/cli/cmd/serve-impl.ts`、`packages/opencorvus/test/storage/schema-migration.test.ts`、`packages/overlay/src-tauri/src/supervisor/constants.rs`、`packages/overlay/src-tauri/src/supervisor/health.rs`、`packages/overlay/src-tauri/src/supervisor/tests.rs`、`packages/overlay/src-tauri/src/lifecycle.rs`、`packages/overlay/src-tauri/src/contracts.rs`。
- **核心落地**：Rollback 模式库（含官方备份恢复文件）在独占保护下安全切入 WAL；升级阶段临时提升 `busy_timeout` 至 15 秒；`migration-backups/` 按相同 `tag` 保留最新 2 份；`<occurrenceID>.startup.json` 复用单通道上报 `outcome: "starting"` 阶段心跳与 `outcome: "failed"` 结构化诊断；Tauri 看门狗默认 30 秒，迁移活跃阶段放宽至单步 180 秒 / 总计 600 秒，同时实时推送双语阶段进度。
- **验证**：4 组存储测试 95/95 通过；`cargo test` 117/117 通过；`check:module-topology` 零环通过。

### 4.3 Milestone 3（行为级迁移门禁与 `opencorvus db doctor / repair`）
- **改动文件**：`packages/opencorvus/script/check/database-migrations.ts`、`packages/opencorvus/src/storage/schema-contract.ts`、`packages/opencorvus/src/storage/db.ts`、`packages/opencorvus/src/storage/db-doctor.ts`、`packages/opencorvus/src/cli/cmd/db.ts`、`packages/opencorvus/test/storage/db-doctor-and-repair.test.ts`。
- **核心落地**：`check:database-migrations` 覆盖 v1→v26 全 26 步逐版外键检验与退化 v20（411 个派生对象）自愈演练（零源码文本哈希）；`db-doctor.ts` 提供严格只读诊断（WAL 借助私有克隆副本，不触碰源 `-shm`）与 `repairDatabase`；CLI 新增 `opencorvus db doctor [--json]` 与 `opencorvus db repair [--rebuild-fts] [--json]`。
- **额外根因发现**：Astra 在测试旧版 Rollback 模式数据库重建时发现 `configureSqlite` 的即时 `PASSIVE` checkpoint 触发 `SQLITE_LOCKED`；主代理复现定位为 `legacy` 路径遗漏了重建前 `DELETE → WAL` 转换，已纳入 Milestone 4 统一修复。

### 4.4 Milestone 4（结构化故障恢复界面、无损归档重建、日志轮转与旧库 WAL 根因修复）
- **改动文件**：`packages/opencorvus/src/storage/schema-migration.ts`、`packages/opencorvus/test/storage/db-doctor-and-repair.test.ts`、`packages/transport-protocol/src/native/server.ts`、`packages/transport-protocol/test/contract.test.ts`、`packages/overlay/src-tauri/src/contracts.rs`、`packages/overlay/src-tauri/src/supervisor/health.rs`、`packages/overlay/src-tauri/src/supervisor/tests.rs`、`packages/overlay/src-tauri/src/lifecycle.rs`、`packages/overlay/src-tauri/src/commands.rs`、`packages/overlay/src-tauri/src/main.rs`、`packages/overlay/src/services/startup-copy.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`packages/overlay/src/index.html`、`specs/current/architecture/02-data.md`。
- **核心落地**：
  - 统一 `guardedMutation`（升级 + 旧库重建）前置安全切 WAL 与 15 秒锁超时，旧版 Rollback 库首次 `repairDatabase()` 即零错误重建并达到 `healthy`；
  - `StartupFailureKind`（6 类确定性分类）与 `errorCode`/`databasePath`/`backupPath` 三端对齐；主窗口可见时抑制重复原生 OS 弹窗与通知；`overlay-startup.log` 超 512 KiB 自动轮转至 `overlay-startup.prev.log`；
  - 新增受启动轮次与路径边界保护的 `overlay_startup_archive_database`（原子移动至 `recovery-backups/`，失败回迁，永不删数据）与 `overlay_startup_open_backup_dir`；
  - 启动页 `index.html` 全面接入中/英双语，支持实时迁移进度条、分场景恢复文案、备份路径展示、可折叠技术详情与内联二次确认归档重启；主代理复核 `check:css-tokens` 后修正了 `index.html` 中 2 处字体族回退写法使其 100% 符合令牌规范。

### 4.5 主代理全量验收证据汇总
1. **单测与类型检查**：
   - 存储 4 组测试：106 passed / 0 failed；`transport-protocol` 协议测试：38 passed / 0 failed；Tauri Rust `cargo test`：123 passed / 0 failed（共计 **267 passed / 0 failed**）；
   - `packages/opencorvus`、`packages/transport-protocol`、`packages/overlay` 全部 `typecheck` 通过。
2. **全仓门禁**：
   - `check:database-migrations`：PASS（26 步逐版外键检验 + 退化 v20 411 对象自愈）；
   - `check:module-topology`：PASS（1,907 模块 / 0 静态环 / 0 合并环）；
   - `check:package-topology`：PASS（10 工作区包）；
   - `check:dead-code`（knip）：PASS；
   - `check:architecture-index`：PASS（21 文档全部有效）；
   - `api:routes-check`：PASS（68 文件 / 14 流）；
   - `docs:check`：PASS（473 操作 / 28 组）；
   - `packages/overlay check:i18n`：PASS（2 语言 / 5,490 顶层键）；
   - `packages/overlay check:css-tokens`：PASS（14,138 引用 / 288 令牌）；
   - `packages/overlay build`（`build:vite` + `check:renderer-surface`）：PASS。
3. **真实用户数据库只读副本隔离演练**（未触碰原生产库 `C:\Users\hengu\AppData\Local\OpenCorvus\data\opencorvus.db`）：
   - 复制原库至隔离临时目录后执行 `db doctor --json` → 识别 `status: "upgrade_available"`（`v20`，`pendingMigrations: 6`）；
   - 执行 `db repair --json` → `<3s` 完成 `action: "migrated"`（`from: 20, to: 26`），自动落盘 `v20-to-v26` 备份并自愈 `["index:message_summary_idx", "index:part_calendar_idx", "index:tool_part_outcome_calendar_idx"]`；
   - 再次执行 `db doctor --json` → `status: "healthy"`（`v26`，零权威漂移、零可修复漂移、零过期索引）。
4. **有头可见 Node.js Playwright GUI 视觉复核（`headless: false`，`1280×800`）**：
   - 在真实编译产物 `packages/overlay/dist-vite` 上逐张渲染并人工复核 5 组实屏截图（深色中文 `migrating` v20→v26 进度态、深色中文 `databaseMigrationBlocked` 卡片、深色中文展开技术详情 + 内联归档二次确认与点击触发 `overlay_startup_archive_database` → `overlay_startup_retry`、浅色英文 `databaseLocked`、浅色中文 `databaseVersionAhead`），零控制台错误、零页面错误、布局排版与对比度均符合规范。

---

## 五、二次对抗式全链路复核与根因加固（Post-`4c4f9ea37` Re-Audit）

### 5.1 复核目标与范围
用户要求**“再次检查和修复问题”**。主代理对提交 `4c4f9ea37` 覆盖的后端存储引擎、命令行启动回执、Tauri 监管器、诊断恢复命令及桌面启动页开展逐行对抗式审计，并通过独立 `bun -e` 实测验证假设（排除了 `bun:sqlite` URI `immutable=1` 支持、`tauri-plugin-opener` `\\?\` 路径解包与 `NamedError` cause 透传等误报），共确认 **6 项真实缺陷**：

1. **Windows 并发读写 `<occurrenceID>.startup.json` 共享冲突竞态（Critical）**：
   - **触发点**：[serve-impl.ts](../../../packages/opencorvus/src/cli/cmd/serve-impl.ts) 的 `publishStartupProgressSync` / `publishStartupReceipt` 与 [health.rs](../../../packages/overlay/src-tauri/src/supervisor/health.rs) 的 `read_startup_receipt`（每 100ms 轮询一次）。
   - **根因**：迁移期间后端连续原子重命名替换 `<occurrenceID>.startup.json` 8–15+ 次；在 Windows 上，若 Tauri 恰好持有读取句柄，`fsp.rename` / `renameSync` 会瞬时抛 `EPERM` / `EACCES` / `EBUSY`（导致刚升级完成并成功监听的服务被终态报错杀死或丢失关键 `backing_up`/`migrating` 心跳），而 `fs::read` 也会瞬时遇到 `PermissionDenied`（`os error 5`）或 `ERROR_SHARING_VIOLATION`（`os error 32`）并立即中止健康等待、误杀迁移中的后端。
   - **修复**：后端对瞬态 Windows 替换错误（`EPERM`/`EACCES`/`EBUSY`）增加有界重试（异步终态回执最多 20 次 × 20ms，同步进度心跳最多 6 次 × 5ms）；Tauri `read_startup_receipt` 对 `PermissionDenied` 与 Windows 错误码 `5`/`32` 增加有界重试（最多 15 次 × 15ms），同时覆盖轮询循环与早退 `Terminal` 回执回读路径。
2. **独占锁争用时 `migrateSchema` 清理误报为 `SCHEMA_MIGRATION_FAILED` 并额外卡顿 15 秒（Critical）**：
   - **触发点**：[schema-migration.ts](../../../packages/opencorvus/src/storage/schema-migration.ts) `migrateSchema` 清理段。
   - **根因**：两进程并发打开待升级库时，若进程 A 先获得 `EXCLUSIVE` 锁而进程 B 已进入 `guardedMutation` 并因 `SQLITE_BUSY` 失败，清理阶段在尚未恢复 `busy_timeout`（仍为 15s）的情况下调用 `schemaVersion(sqlite)` 触发第二次 15s 等待并再抛 `SQLITE_BUSY`，进而落入 `cleanupErrors` 被改写为 `SchemaMigrationError("SCHEMA_MIGRATION_FAILED")`——导致前端把“进程占用”误判为“升级失败”并错误展示危险的“归档旧库并全新启动”按钮。
   - **修复**：先恢复 `busy_timeout`；确认 `PRAGMA main.locking_mode` 已回到 `normal` 且无活动事务后，再调用 `schemaVersion(sqlite)` 释放可能持有的文件锁；若未提交迁移且主错误与释放探针同属 SQLite 锁争用（证明独占锁被他进程持有而非本连接持有），则保留原始 `SQLITE_BUSY`/`SQLITE_LOCKED` 错误不覆盖。
3. **故障分类与诊断字段缺口（High）**：
   - **触发点**：[db.ts](../../../packages/opencorvus/src/storage/db.ts)、[serve-impl.ts](../../../packages/opencorvus/src/cli/cmd/serve-impl.ts)、[health.rs](../../../packages/overlay/src-tauri/src/supervisor/health.rs)。
   - **根因**：
     1. 备份（`VACUUM INTO`）或迁移期间发生 `SQLITE_FULL`/`SQLITE_IOERR*`/`SQLITE_CORRUPT*`/`SQLITE_READONLY*`/`SQLITE_CANTOPEN*`/`SQLITE_NOTADB` 等物理存储异常时，外层 `DatabaseUnavailableError` 使用了 `SCHEMA_MIGRATION_FAILED`，掩盖了真实磁盘/权限根因；
     2. `SQLITE_BUSY`/`SQLITE_LOCKED` 未经 `DatabaseUnavailableError` 包装，`publishStartupFailure` 上报的回执缺失 `databasePath`，导致“打开备份目录”按钮隐藏且诊断缺少库路径；
     3. `health.rs:classify_failure_kind` 遗漏 `SQLITE_CANTOPEN*` 与 `SQLITE_READONLY*`（与 `db-errors.ts` 不可用码表不一致），回落到泛化 `Other`。
   - **修复**：`db.ts` 在 `cause.code === "SCHEMA_MIGRATION_FAILED"` 且根因命中 `sqliteUnavailableSource` 时保留物理 SQLite 错误码（同时保持 `cause` 链上的 `backupPath`）；`serve-impl.ts` 在存在数据库 `errorCode`（`SQLITE_*`/`SCHEMA_*`/`DATA_*`/`DATABASE_*`）但缺少 `databasePath` 时自动补全 `Database.Path()`；`health.rs` 将 `SQLITE_CANTOPEN*` 与 `SQLITE_READONLY*` 归入 `StartupFailureKind::DatabaseCorrupt`。
4. **受控归档遗漏回滚日志文件 `opencorvus.db-journal`（High）**：
   - **触发点**：[lifecycle.rs](../../../packages/overlay/src-tauri/src/lifecycle.rs) `archive_database_files`。
   - **根因**：仅移动 `opencorvus.db`、`-wal`、`-shm`；若旧库处于 Rollback 模式（例如从备份恢复后崩溃）并遗留热日志 `opencorvus.db-journal`，归档不完整且重启新建空库时会重放残留旧日志导致立刻损坏。
   - **修复**：将 `opencorvus.db-journal` 纳入原子归档与失败回迁集合。
5. **同版本大修（FTS5 / 索引重建）前跳过 `verifying` 心跳（Medium）**：
   - **触发点**：[schema-migration.ts](../../../packages/opencorvus/src/storage/schema-migration.ts) `migrateSchemaTransaction`。
   - **根因**：仅在 `migrated` / `rebuilt` 发送 `verifying` 进度；当同版本库触发大量 FTS5 或声明式对象重建后进入 `PRAGMA foreign_key_check` 与 `assertCurrentDataIntegrity` 时，看门狗时间窗未刷新。
   - **修复**：当 `reconciledSchemaObjects.length > 0 || (rebuiltDerivedIndexes?.length ?? 0) > 0` 时同样发送 `verifying` 心跳（零修复热路径不增加写盘）。
6. **失败启动页无障碍描述残留准备中文案（Medium）**：
   - **触发点**：[index.html](../../../packages/overlay/src/index.html) `renderProgress`。
   - **根因**：`<main aria-describedby="oc-startup-description oc-startup-status">` 引用了 `#oc-startup-status`，失败态下该元素虽被 CSS `display: none` 隐藏，但文本仍被 `stageMessage` 设为 `copy.preparingMessage`；按 WAI-ARIA 规范，`aria-describedby` 会朗读隐藏元素文本。
   - **修复**：失败态清空 `status`/`progress` 文本并将 `aria-describedby` 切换为 `oc-startup-description`，非失败态恢复。

### 5.2 二次加固验证结果
- **后端存储与启动回执正向测试（6 文件）**：**115 passed / 0 failed**（1,116 断言），涵盖独占锁争用保留 `SQLITE_BUSY` 与立即恢复 `busy_timeout`/`locking_mode`/`foreign_keys`、只读文件升级暴露 `SQLITE_READONLY` 并保留可读取的 `v20` `backupPath`、同版本声明式修复发送 `verifying` 心跳、`startupFailureDiagnostics` 为 `SQLITE_BUSY` 补全 `databasePath`、以及 Windows 高频并发读取下的进度与终态回执原子替换。
- **Tauri Rust 监管器测试**：`cargo test` **124 passed / 0 failed**，新增 Windows `share_mode(0)` 瞬态共享锁重试恢复验证、`SQLITE_CANTOPEN*`/`SQLITE_READONLY*` 故障分类验证、以及 `archive_database_files` 完整归档 `opencorvus.db-journal` 验证。
- **全仓门禁与构建**：`check:database-migrations`、`packages/opencorvus typecheck`、`packages/overlay typecheck`、`check:i18n`、`check:css-tokens`、`packages/overlay build`（`build:vite` + `check:renderer-surface`）、`check:module-topology`、`check:package-topology`、`check:dead-code`（knip）、`check:architecture-index` 全部通过。
- **有头可见 Node.js Playwright GUI 与无障碍复核（`headless: false`，`1280×800`）**：在最新编译产物 `packages/overlay/dist-vite` 上完成 5 组实屏视觉复核，零控制台/页面错误；验证迁移态 `aria-describedby="oc-startup-description oc-startup-status"`、失败态 `aria-describedby="oc-startup-description"` 且 `#oc-startup-status` 文本清空。
- **用户生产库隔离只读副本复验**（未触碰原生产库）：`db doctor`（`v20`, `upgrade_available`）→ `db repair`（`v20→v26`，自愈 3 索引并落盘备份）→ `db doctor`（`v26`, `healthy`）再次通过。



