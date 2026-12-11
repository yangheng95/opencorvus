# Harness 收敛重构 Step 13：引入 Append-Only `session_event` 事件日志（版本化无损迁移 `0021`）并消除 `pollDurableWake` 轮询

## Recall

- **用户原始要求**：按已批准的 [harness_refactoring_plan.md](file:///C:/Users/hengu/.gemini/antigravity/brain/d9df53d5-ea5e-403a-9479-32110f93c141/harness_refactoring_plan.md) 执行 Wave 4 Step 13：通过保留全部用户数据的版本化自动迁移引入 Append-Only（纯追加）`session_event` 不可变事件日志表（含 JSONL Rollout 导出/导入与纯函数回放投影），并彻底消除 `session/loop.ts` 中 `waitForUserMessage` 的 `pollDurableWake` 100ms–500ms 定时 SQLite 轮询。
- **可观察现象与根因**：
  1. 会话执行事实分散在 `message`、`part`、`tool_part_request`、`tool_part_outcome`、`session_control_record`、`session_control_event` 等多张关系表中，缺少按 `(session_id, seq)` 严格单调递增的不可变事件日志与可离线调试/重放的 JSONL Rollout 格式。
  2. `packages/opencorvus/src/session/loop.ts` 的 `waitForUserMessage` 依赖 `pollDurableWake`（100ms 指数退避至 500ms 的无限 `setTimeout` 轮询）反复查询 6 张 SQLite 表来弥补 3 处缺失的事件通知：`SessionControl.consume`/`fail` 未触发 `SessionControl` 唤醒、`engine/control-lease.ts` 释放 `session_control` 租约未通知等待者、以及 `Session.persistMessage` / 跨进程 SQLite 写入缺少事件驱动通知。
- **硬约束**：
  - 遵循 `AGENTS.md` 与 `specs/current/architecture/02-data.md`：数据库演进必须采用不可改写的版本化迁移（`0021-session-event-log`），在自动备份与独占事务内将存量 v20 数据库的实时会话历史事实无损回填进 `session_event`，绝不改写历史迁移、绝不要求用户清空数据库。
  - 通过 `bun run check:database-migrations` 与 `bun run check:control-state-redundancy`（`SessionEventTable` 全部列严格归类且无 derived 列，并具备不可变更新/删除与已删会话写入护栏触发器）。
  - 保留 `waitForUserMessage` 的全部正确性契约（同进程毫秒级唤醒、单次 `wakeAt` 截止定时、租约释放/控制记录终态唤醒、跨进程 SQLite WAL 写入通过 OS 文件监视 + `PRAGMA data_version` 唤醒），彻底删除 `pollDurableWake` 定时轮询循环。
- **验收指标**：
  - 新增 `SessionEventTable`（`session_event`）、不可变触发器与版本化迁移 `0021`（`src/storage/migrations/0021-session-event-log.{sql,ts}` + `0021-session-event-log-guards.sql`），更新 `src/storage/schema.ts`、`src/storage/ddl.ts`、`src/storage/migrations/index.ts` 与 `script/control-state-redundancy-check.ts`。
  - 新增 `packages/opencorvus/src/session/event-log.ts`（`SessionEventLog`）：提供事务内追加 `appendInTransaction`、单调序列查询 `list`/`latestSeq`、JSONL Rollout 导出/校验/导入 `exportJsonl`/`parseJsonl`/`importJsonl`、纯函数状态投影 `projectSummary`，以及事件驱动唤醒原语 `subscribeWake` / `subscribeExternalDatabaseWake`。
  - 在 `session/index.ts`（`upsertMessageRow`、`updatePartRow`）、`session/control.ts`（`createInTransaction`、`settle`）与 `engine/control-lease.ts`（`releaseControlLeaseInTransaction` + `subscribeControlLeaseRelease`）接入事件追加与提交后唤醒，并彻底移除 `session/loop.ts` 的 `pollDurableWake`。
  - 新增真实 pre-0021 数据库升级迁移测试 `test/storage/session-event-log-migration.test.ts` 与事件日志/Rollout/事件驱动唤醒契约测试 `test/session/session-event-log.test.ts`。
  - 通过 `bun run check:database-migrations`、`bun run check:control-state-redundancy`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:architecture-index`、`bun run check:module-topology -- --index`、`bun run --cwd packages/opencorvus typecheck` 与聚焦测试集。

## 影响面与改动清单

1. **数据库 Schema 与版本化无损迁移 `0021`**：
   - `packages/opencorvus/src/session/session.sql.ts`（新增 `SessionEventTable`）
   - `packages/opencorvus/src/storage/schema.ts`、`packages/opencorvus/src/storage/ddl.ts`
   - `packages/opencorvus/src/storage/migrations/0021-session-event-log.sql`
   - `packages/opencorvus/src/storage/migrations/0021-session-event-log-guards.sql`
   - `packages/opencorvus/src/storage/migrations/0021-session-event-log.ts`
   - `packages/opencorvus/src/storage/migrations/index.ts`
   - `packages/opencorvus/script/control-state-redundancy-check.ts`
2. **Session 事件日志与事件驱动唤醒**：
   - `packages/opencorvus/src/session/event-log.ts`
   - `packages/opencorvus/src/session/index.ts`
   - `packages/opencorvus/src/session/control.ts`
   - `packages/opencorvus/src/engine/control-lease.ts`
   - `packages/opencorvus/src/session/loop.ts`（删除 `pollDurableWake`，改用事件订阅 + 跨进程 WAL/data_version 唤醒）
3. **架构文档与正向契约测试**：
   - 更新 `specs/current/architecture/02-data.md`
   - 新增 `packages/opencorvus/test/storage/session-event-log-migration.test.ts`
   - 新增 `packages/opencorvus/test/session/session-event-log.test.ts`
