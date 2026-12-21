# 全仓历史 Legacy 代码深度清理与做减法实施方案（Wave 2）

- **日期**：2026-12-13
- **状态**：已完成（含 Wave 2 + Wave 3 深化清理与历史测试磁盘占用回收）

## 0. Recall

### 0.1 用户原始要求

- Wave 2：**「再检查和清理一轮，不限定在刚刚的改动，而是历史所有的legacy」**。
- Wave 3 扩展：**「再检查和清理一轮，不限定在刚刚的改动，而是历史所有的legacy，历史测试的磁盘占用也要清理。」**

### 0.2 全仓历史 Legacy 审计结论与清理范围

经全仓静态扫描、`git log` 溯源、测试依赖核查与磁盘占用盘点，本轮（Wave 2 + Wave 3）彻底移除以下 10 大批已过期的历史遗留路径（涵盖 2026-05 至 2026-11 历史纪元）并回收历史测试磁盘占用：

1. **9 个零引用的一次性历史迁移/诊断脚本与夹具**：
   - `packages/overlay/script/migrate-flat-redesign-step1.ts`
   - `packages/overlay/script/migrate-flat-redesign-step5.ts`
   - `packages/overlay/script/migrate-flat-redesign-step8a.ts`
   - `packages/overlay/script/migrate-spacing-ladder.ts`
   - `packages/overlay/script/cleanup-temp-workspace-debris.ts`
   - `packages/opencorvus/script/repair-empty-snapshot-patch-evidence.ts`
   - `packages/opencorvus/script/drizzle-existing-database-check.ts`（2026-10-05 一次性 `drizzle-orm` `beta.12 -> beta.20` 升级核验脚本）
   - `packages/opencorvus/test/fixture/drizzle-existing-database-facts.ts`（仅被上述一次性脚本引用）
   - `packages/opencorvus/script/diagnose-compaction-residue.ts`（2026-08-09 旧 `.opencorvus/opencorvus.db` `legacyProseSummaries` 一次性诊断脚本）
2. **`v0.0.35beta`（2026-08-07）遗留 `.opencorvus/.r/*` 与 `.opencorvus/intent` 启动目录检查**：
   - 删除 `packages/opencorvus/src/project/runtime-paths.ts` 中的 `legacyRuntimeRelativePaths`（12 条路径）、`src/project/instance.ts` 启动时 12 次异步 `Filesystem.exists` 扫描，以及 `src/storage/db.ts` 对应映射（全仓零测试依赖）。
3. **全部 11 段前 `OCV2` 数据库启动期历史形态 SQL 扫描（~395 行）**：
   - `OCV2`（`PRAGMA application_id = 0x4F435632`）已于开库阶段自动归档并重建全部前纪元数据库（`application_id = 0`），以下 11 段仅针对 pre-`OCV2` 历史行格式的扫描全部移除：
     `legacyProject`、`legacyIdempotentArtifact`、`legacyTerminalArtifactIdentity`、`legacyRecoverableToolControl`、`legacyPermissionIdentity`、`legacySchedulerDeliveryIdentity`、`legacyOrchestratorControlIdentity`、`legacyMissionCallerReceiptIdentity`、`legacyRequirementSet`、`legacySchedulerMessage`、`legacyProjectMemory`（并清理 `db.ts` 中随之无用的 `Identifier` 导入）。
   - 同步清理 7 个测试文件中仅验证这些前纪元拒绝路径的过期用例（含 `test/memory/project-memory.test.ts`），保留活跃 `OCV2` 结构完整性护栏（`invalidTaskProcessBinding`、`malformedGoalWorkload`、`malformedTaskIngress`、`validateCurrentPermissionLedger`、`standaloneScheduledConversationIdentityIssues`）。
   - 同步更新 `specs/current/architecture/02-data.md` 以反映当前 `OCV2` 基线契约。
4. **2026-09-04 遗留 Mission 4 文件状态迁移（`src/tool/mission-state.ts`）**：
   - 移除 `legacy_retired`、`retireLegacyFiles`、`completeLegacyRetirement`、`MissionStateLegacyMigrationRequiredError`、`afterLegacyDocumentPublicationForTest` 与 `MissionStateTestHooks`；
   - 删除死夹具 `packages/opencorvus/test/fixture/mission-state-migration-process-worker.ts` 及 `test/capability/native-mission-transport-base.test.ts` 中对应的历史 4 文件迁移测试。
5. **前 `OCV2` Session 回放垫片与已退役工具别名**：
   - `src/session/tool-context-pruning.ts`：移除 v1 剪枝标记（`MARKER` 与 `z.literal(1)`），收敛至唯一当前版本 `CURRENT_VERSION = 2`，同步更新 `test/session/tool-context-pruning.test.ts`；
   - `src/session/summary.ts`：移除 v1 裸数组格式 `legacyDiff`、`unquoteGitPath` 与 `gitPathEscapes`，同步更新 `test/saved-session-snapshot-comparison.test.ts` 与 `specs/current/architecture/02-data.md`；
   - `src/session/runtime-context.ts`：移除 `parseLegacyBaselineEntriesFromStableSection` 文本正则回退，统一读取结构化 `baseline_entries`；
   - `src/session/prompt/parts.ts`：移除已删 `spec_enter`/`plan_enter` 过期注释；
   - `src/capability/rules.ts`：从 `EDIT_TOOLS` 移除不存在的历史工具名 `"patch"` 与 `"multiedit"`。
6. **2026-10-20 遗留 `permission`/`tool_permissions` 配置切换层（`src/config/config.ts`）**：
   - 移除 `LEGACY_PERMISSION_FIELDS`、`legacyPermissionFields`、`LegacyPermissionMigration`、`legacyPermissionActions`、`migrateLegacyPermissionConfig`、`permission_migration` 字段及落盘写入分支，并将 `assertProjectOwnedConfigSource` 提前至 `ensureCanonicalConfigMigration` 之前，避免越权全局配置触发写入；
   - 同步更新 `specs/current/architecture/05-config.md`、重新生成 `packages/sdk/openapi.json` / `packages/sdk/js/src/gen/types.gen.ts`，并更新 `test/permission-two-mode.test.ts`、`test/config-read-write-ownership.test.ts`、`test/config-layer-inheritance.test.ts`、`test/build-terminal-fact-publication.test.ts`。
   - *刻意保留*：2026-12-13 引入的 `migrateLegacyConversationCapabilitiesConfig`（提交 `ecd007b2c`）与 `migrateLegacyBuiltinMcp`（服务 0.2.0beta 存量项目配置升级）。
7. **历史 `Auth` 与 `McpAuth` 旧凭据迁移层**：
   - `src/auth/index.ts`：移除无 `generation` 旧格式 `legacyKeys` 兼容读取路径，统一严格解析 `Entry`；
   - `src/mcp/auth.ts` & `src/mcp/index.ts`：移除 `LegacyCredentialArchive`、`legacyOwnerRetired`、`legacyCredentialArchive`、`parseLegacyScopedKey` 与 `migrateProjectNames`，并收敛 `test/mcp/auth-name-ownership.test.ts` 为 `scopedKey`/`parseScopedKey` 往返正向契约测试。
8. **2026-11-24 Overlay `localStorage` → `IndexedDB` v1 迁移垫片与死键导出**：
   - `packages/overlay/src/services/browser-record-storage.ts`：以纯 `initialValue: () => RecordValue` 替换 `migration: { read, retire }`；
   - `packages/overlay/src/services/composer-draft.ts`：移除 `LEGACY_DRAFT_STORAGE_KEY`、`readLegacyDrafts`、`retireLegacyDrafts`；
   - `packages/overlay/src/services/overlay-settings-storage.ts`：移除 `readLegacySettings` 与 `requireStorage`；
   - `packages/transport-protocol/src/index.ts` 与 `packages/overlay/src/services/persisted-overlay-settings.ts`：移除零引用的 `OVERLAY_SETTINGS_STORAGE_KEY = "oc_settings"` 死导出，并同步更新 `specs/current/architecture/05-config.md`。
9. **工作区与 `%TEMP%` 历史测试磁盘占用深度回收（仅清理未跟踪且早于 1 小时的历史测试/临时产物，绝不触碰用户运行数据与并行会话修改）**：
   - **工作区根目录 `.tmp*`**（322 个历史 QA/测试运行目录，含内嵌 `node_modules` 的 `.tmp-ci-20261012-dependencies`、`.tmp-codex-*`、`.tmp-office*`、`.tmp-ui*` 等）：清理 ~146.0 GB 逻辑文件（984,987+ 文件）
   - **工作区 `.scratch/`**（46 个历史发布与缺陷测试暂存目录）：清理 28,794.3 MB（225,753 文件）
   - **`packages/overlay/src-tauri/target-codex-repaired`**（2026-08-16 废弃的独立 Rust 构建目录，保留活跃 `target/`）：清理 2,721.8 MB（5,154 文件）
   - **工作区 `tmp/`**（2026-08-19 历史画廊与探测产物）：清理 994.0 MB（33,779 文件）
   - **`packages/overlay/dist-artifacts`**（2026-08-16 过期分发包，保留当日构建的 `dist/` 与 `dist-vite/`）：清理 552.1 MB（3 文件）
   - **各包下未跟踪 `.tmp*` / `tmp` / 平行 `specs` 目录**（`packages/{opencorvus,overlay,web}`）及空 `logs/`、畸形根目录 `NUL` / `U+F05C`：清理 114.8 MB（801 文件）
   - **`%TEMP%` 历史 `opencorvus*` 测试残留**（2026-05 至 2026-12，超过 1 小时，共 24,390+ 项，`failed=0`；保留最近 1 小时内活跃运行的 16 项）：清理 47.40 GB+（48,536.5 MB+，1,127,476+ 文件）
   - **磁盘实际可用空间变化（`Get-PSDrive` 实测）**：`D:` 可用空间 `1,481.10 GB -> 1,573.69 GB`（实增 **+92.59 GB**，差额系 NTFS 硬链接共享块）；`C:` 可用空间 `178.44 GB -> 191.72 GB`（净增 **+13.28 GB**，期间含并发系统/会话写入）。

### 0.3 显式排除项（绝不误伤）

- 并行会话在编文件（`README*.md`、`src/computer-use/{service,tools}.ts`、`test/computer-use/computer-use-contract.test.ts`、`test/file-attachment-editability.test.ts`、`test/server/file-read-identity.test.ts`、`packages/web/{README.md,src/components/OcFooter.astro,src/components/OcResearchPaper.astro,src/content/blog/*/research.md,public/papers/*}`、`specs/artifacts/*`、`specs/current/architecture/public-website.md`、`specs/records/2026-09/README.md`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md`、[`script/video/minimax-h3-mission-promo/*`](https://github.com/yangheng95/opencorvus/tree/351d45486a44b2e2a10736026a73efe45cfface0/script/video/minimax-h3-mission-promo)）保持不动且不纳入本次提交。
- `src/plugin/xai.ts` / `src/plugin/openai/codex.ts` / `src/plugin/gitlab.ts` 的上游协议标识、`src/expert-squad/mutation-preservation.ts`（活跃 v8 数据保全契约）、`src/permission/policy-rules.ts` 工具别名映射、用户运行目录 `%LOCALAPPDATA%/opencorvus/{config,data,state}` 及活跃构建目录 `packages/overlay/src-tauri/target` 保持不变。

## 1. 验证记录

- 全量静态门禁与类型检查全部通过：
  - `bun run check:dead-code`（knip 零死代码）
  - `bun run api:routes-check`（37 文件）
  - `bun run docs:check`（367 ops, 27 groups）
  - `bun run check:architecture-index`（20 份当前架构文档）
  - `bun run check:database-migrations`（`OCV2` v1 与 `SCHEMA_DDL` 一致）
  - `bun run check:control-lease-owners`（17 owners, 24 sites）
  - `bun run check:package-topology`（10 packages）
  - `bun run check:module-topology`（1203 modules, 6455 edges）
  - `bun run --cwd packages/overlay check:i18n`（2 locales, 3887 keys）
  - `typecheck`：`packages/transport-protocol`、`packages/opencorvus`、`packages/overlay`、`packages/sdk/js` 全部退出码 0
- 定向回归测试（详见最终交付报告）。
