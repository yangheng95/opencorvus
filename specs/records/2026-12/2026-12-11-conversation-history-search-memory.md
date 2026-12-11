# 2026-12-11 Enhanced Memory: Project-Scoped Historical Conversation Keyword Search & Context Retrieval

## Recall

- **Original User Request**: *"我需要你小心翼翼的增加一个增强记忆功能，也就是可以从数据库历史对话中关键字检索用户的输入和对应的上下文，有harness这么做吗？以及现在的记忆功能如何工作？涉及到compact如何保持不偏离？memory如何读写？"*
- **User-Confirmed Architectural Decisions**:
  1. **Indexing & Migration**: Database schema **v17** versioned migration (`0017-conversation-user-search.sql` / `0017-conversation-user-search-guards.sql` / `0017-conversation-user-search.ts`) adding a derived SQLite Full-Text Search 5 (`FTS5`) virtual table `conversation_user_fts` reusing `memoryIndexTextV1` (Unicode Han-boundary CJK/Latin tokenization) + an `AFTER DELETE ON part` cascade cleanup trigger.
  2. **Scope & Eligibility**: Strictly scoped to the **current Project (`session.project_id`)**; matches **real user inputs only** (`role = "user"`, `author = "user"`, `copySources IS NULL`, `session.kind != "system"`, non-deleted session, `part.type = "text"`, `part.kind IN (NULL, "user_content")`, `part.source IN (NULL, "user")`), returning secret-redacted matched excerpts and bounded surrounding visible conversation context.
  3. **Tool Surface**: Integrated into the existing `memory` tool (`packages/opencorvus/src/tool/memory.ts`) via two read-only actions: `history_search` and `history_context`, classified as observation-only read actions in `packages/opencorvus/src/permission/invocation.ts`.
- **Hard Constraints (`AGENTS.md` + `specs/current/architecture/**`)**:
  - Single source of truth: canonical `session` / `message` / `part` tables remain authoritative; `conversation_user_fts` is strictly a derived full-text index. No second message store, no fallback path, no shadow state.
  - Database migration v17 must be append-only (never edit v1–v16), preserve all existing user rows, support automatic rollback-safe backup, pass `check:database-migrations` (`validateMigrationRegistry`), and introduce zero module-topology cycles (`module-topology.ts`).
  - Zero secret indexing or leakage: redact text via the single shared `sanitizeMemoryText` sanitizer before indexing in `conversation_user_fts` and before returning any search snippet or context message.
  - Compaction anti-drift isolation: the `compaction` helper continues to receive only its bound current-session tools (`ReadCompactionEvidence`, `SaveCompactionNotes`, `RetainCompactionUserText`), never cross-session `memory` tools. Tool output explicitly marks historical records with `authority: "historical_evidence_only"` so retrieved history is never treated as new current-Turn instructions or authorization.
  - Preserve all unrelated dirty workspace files untouched (do NOT modify dirty `packages/opencorvus/src/memory/injection.ts`, `packages/opencorvus/src/storage/db.ts`, or `specs/README.md`).
  - Positive contract tests only (zero negative-assertion-only tests, zero UI automation tests).
- **Files Audited & Verified Clean Prior to Editing**:
  - `packages/opencorvus/src/storage/ddl.ts`
  - `packages/opencorvus/src/storage/migrations/index.ts`
  - `packages/opencorvus/src/memory/project-memory-entry.ts`
  - `packages/opencorvus/src/memory/search-text.ts`
  - `packages/opencorvus/src/memory/search.ts`
  - `packages/opencorvus/src/session/index.ts`
  - `packages/opencorvus/src/tool/memory.ts`
  - `packages/opencorvus/src/permission/invocation.ts`
  - `packages/opencorvus/test/storage/tool-context-pruning-migration.test.ts`
  - `packages/opencorvus/test/memory/session-memory.test.ts`
  - `packages/opencorvus/test/permission-memory-actions.test.ts`
  - `specs/current/architecture/02-data.md`
  - `specs/current/architecture/project-memory.md`

## 2026-12-11 接手 Recall 与实施前收敛方案

用户在当前会话明确回复“没有，由你接手检查并收敛”，授权本人接手这组尚未提交功能的检查、修复、验证、清晰提交及正常推送。全程本人工作，不使用子agent、新Codex聊天、分支或工作树。先前工具原件/JSON可读修复3682528f5已经完成6真实任务、48准确Sol流、28后端正向合同和12截图，独立8文件提交；原69896普通push实际1/6c8257，因共享核心类型错误被原钩子拒绝，未绕过。Office connector声明现由857e26aab补齐；接手时conversation-history.ts也已出现局部partData变量的合法收窄修正，本人保留当前版本，不冒称亲自编写该修正。

接手私有输入快照：opencorvus-iteration-20261211-history-search-handover保存HEAD/status、23个明确功能文件的完整原始字节及tracked patch。memory/injection.ts、storage/db.ts和其它无关改动继续保留；三共享README只提交本功能链接，不混入既有差异。全部32数据库源和一个文件档案/2902条规范消息已正常退出、实际join、成对退役并一次冻结，永久只读。只复用辅助代码、重新编写公开业务输入和新空运行态；绝不把旧源迁移到版本17或重开以补记。

已读本Recall、02-data迁移合同、project-memory、history模块全实现、Version17 DDL/backfill/delete guard/registry、Session两个规范Part writer、MemoryTool参数与执行、权限只读分类、sanitizeMemoryText抽取与其旧公共导出。全仓搜索命名空间/FTS表/动作/调用/测试后，确认history-window和engine.model仅同名历史概念，未把其无关改动纳入接手。SQLite官方[FTS5文档](https://sqlite.org/fts5.html)核对MATCH、rank排序和highlight原语；汉字边界复用既有memoryIndexTextV1，不引入第二分词或搜索库。

直接触发类型错误的是对input.partData的临时强制转换做predicate检查后仍读原表达式；局部变量通过同一predicate后再读.text已修正，无需改宽公共PartData union。更深影响面为所有真实用户Part写入的同事务FTS同步、用户编辑/删除、Session归档/删除/Task根消息转移、fork复制、压缩前原始输入、Project隔离、敏感信息与多页上下文。SQL查询期连权威表复核归属/来源，FTS只作可重建派生索引；不产生消息或第二份权威正文。没有新调度/队列/唤醒异常，若出现立即按全部Task/Mission/Session执行轮次、正常/终态、重试/重启、串并行/多项目横审，不能把模型自述当根因。

静态已证疑点与待实测：search仍把原query返回并写log，index/excerpt虽脱敏，带合成凭据键值的查询可从另一输出面泄露；先用聚焦正向真实MemoryTool合同复现，再统一用既有sanitizeMemoryText得到的查询做匹配、回显和日志。上下文参数、FTS语法、排序、同毫秒顺序、分页及真实migration仍需实际checker。现有history测试发现空集合/否定身份为核心断言，按仓库规范改为混合数据下明确有效命中、独立Session身份和具体存活行，先改正后才运行。迁移从全新版本16样本自动升级到17，验证备份与每个权威表行原样保留；版本1–16不改，版本17可能已被外部未交付运行使用的事实未知，因此默认保留其已成型DDL/回填协议，结构若另需变更先调查并以追加迁移解决，绝不清空用户数据。

UI检索Memory动作表后确认history_search/history_context尚未接入现有本地化动作标签，当前将降为笼统状态。计划在同一tool.ts映射和双语言目录补齐两项，只显示本地化动作，不把可能敏感的原query另拼入概要。真实技术ID、JSON键和用户原文保留；不新增DOM、组件、源码文案、快照或截图基线测试。若检索到该改动路径现有UI自动化测试，按规则删除且不运行。

验收输入/输出：新的公开中文唯一代号和两轮真实用户交付要求（含后续更正），在隔离Work自然Send并由准确openai/gpt-6.1-sol流式答复；另一个同项目Work使用真实memory.history_search/history_context读取并给出最新要求，证明引用真实用户消息与后续上下文、authority=historical_evidence_only、项目隔离和只读。所有任务保持可见GUI（图形用户界面）应用内浏览器，Node官方构建、开发/ui、原始截图本人复核；先看空launcher再放行成对现有auth/完整models目录预检，不记录凭据。压缩/重载后的当前主会话查询仍读规范旧用户事实；helper压缩工具面维持绑定本Session三工具，不装跨会话memory。实际业务不得用夹具合成消息代替。

先聚焦history/迁移/权限/Session内存正向合同与必要类型、迁移注册、路由/文档/模块图检查，再真实GUI与Sol任务；失败追根修复、回原checker。新源正常停止、原句柄实际join、成对退役字节相等、一次冻结和全保护后，归档本人已看原图及去授权事实，更新相关索引，精确范围提交，再fresh fetch/普通上游merge、全待推集合审查和正常push。任何未达成项保持明确，不把接口通过或模型自述当端到端成功。

## Architecture & Implementation Plan

### 1. Shared Leaf Text Sanitizer (`packages/opencorvus/src/memory/sanitize-text.ts`)
- Extract `sanitizeText` from `packages/opencorvus/src/memory/project-memory-entry.ts` into a pure leaf module `packages/opencorvus/src/memory/sanitize-text.ts` (`sanitizeMemoryText`), importing only `@/provider/error` and `@/util/inline-base64` (zero `@/storage/*` or `@/session/*` imports).
- Re-export `sanitizeMemoryText as sanitizeText` from `project-memory-entry.ts` so Project Memory, migration v17, and conversation history indexing/reading share one exact credential/private-key/inline-base64 sanitizer with zero module-topology cycles.

### 2. Version 17 Migration & Derived FTS5 Index
- **`packages/opencorvus/src/storage/migrations/0017-conversation-user-search.sql`**:
  ```sql
  CREATE VIRTUAL TABLE IF NOT EXISTS conversation_user_fts USING fts5(
    content,
    part_id UNINDEXED,
    message_id UNINDEXED,
    project_id UNINDEXED
  );
  ```
- **`packages/opencorvus/src/storage/migrations/0017-conversation-user-search-guards.sql`**:
  ```sql
  CREATE TRIGGER IF NOT EXISTS conversation_user_fts_part_delete
  AFTER DELETE ON part
  FOR EACH ROW
  BEGIN
    DELETE FROM conversation_user_fts WHERE part_id = OLD.id;
  END;
  ```
- **Why only `(content, part_id, message_id, project_id)`**:
  - `session_id`, `session.title`, `session.time_archived`, and `message.time_created` are mutable (e.g., Task-root message delivery moves `message.session_id` to the Orchestrator session in `task-root-message.ts`; session renames update `session.title`). Joining live `part`, `message`, and `session` guarantees zero stale metadata without re-indexing on move/rename/archive.
  - Confirmed in `bun:sqlite`: with `PRAGMA foreign_keys = ON`, `ON DELETE CASCADE` from `project`, `session`, or `message` invokes `AFTER DELETE ON part`, automatically purging orphan FTS5 rows.
- **`packages/opencorvus/src/storage/migrations/0017-conversation-user-search.ts`**:
  - Synchronous `indexHistoricalConversationUserInputs(sqlite: SQLite)`: creates `conversation_user_fts`, scans eligible existing `part`/`message`/`session` rows in deterministic `(p.time_created, p.id)` order, sanitizes via `sanitizeMemoryText`, skips empty text, and inserts `(memoryIndexTextV1(sanitized), part_id, message_id, project_id)`.
- Register version 17 in `packages/opencorvus/src/storage/migrations/index.ts` and include both SQL fragments in `packages/opencorvus/src/storage/ddl.ts`.
- Pin `packages/opencorvus/test/storage/tool-context-pruning-migration.test.ts` to `DATABASE_MIGRATIONS.filter(({ version }) => version <= 16)` (matching `memory-search-title-migration.test.ts`) so the v15->v16 test continues testing v16 cleanly.

### 3. Single Canonical Indexing & Retrieval Module (`packages/opencorvus/src/memory/conversation-history.ts`)
- **Eligibility predicate (single source)**:
  - Session: `session.kind !== "system"` and not deleted (`sessionNotDeletedSql`).
  - Message: `role === "user"`, `author === "user"`, `copySources === undefined`.
  - Part: `type === "text"`, `(kind === undefined || kind === "user_content")`, `(source === undefined || source === "user")`, non-empty after `sanitizeMemoryText(text).trim()`.
- **Write-path synchronization (`ConversationHistory.syncPartInTransaction`)**:
  - Invoked synchronously inside the existing `Database.immediateTransaction` in `Session.updatePartRow` and `Session.updatePartData` (`packages/opencorvus/src/session/index.ts`).
  - Deletes any existing row for `part_id` and inserts the sanitized `memoryIndexTextV1` entry if eligible.
- **Keyword search (`ConversationHistory.search`)**:
  - Tokenizes query with `/[\p{L}\p{N}_]+/gu` and wraps each token as `"${memoryIndexTextV1(token)}"` (conjunctive matching, FTS5 syntax-safe, exact CJK/Latin boundary matching).
  - Deduplicates candidates by `message_id` (`ROW_NUMBER() OVER (PARTITION BY message_id ORDER BY rank, time_created DESC, part_id)`) so multi-part messages never consume multiple slots.
  - Filters to `project_id`, non-`system`, non-deleted (`sessionNotDeletedSql`), optional `sessionID`, optional `includeArchived` (default `true`), optional `excludeSessionID`.
  - Extracts exact redacted source excerpt via `memoryExcerptMarkers()` + `highlight(conversation_user_fts, 0, start, end)` + `memorySourceExcerpt(sanitized, highlighted, markers)`.
  - Loads bounded surrounding visible messages (`contextWindow`, default `1`, range `0..3`) in chronological order from the same session (excluding internal `author === "compaction"` / `summary === true` maintenance messages, redacting all text, capping each context snippet at 500 UTF-16 code units with surrogate-pair-safe truncation, and summarizing tool names / attachment filenames when helpful).
- **Windowed context reader (`ConversationHistory.readContext`)**:
  - Given `{ projectId, sessionID, messageID, before = 2, after = 4, maxCharsPerMessage = 1500 }`, verifies session ownership in `projectId`, non-`system`, and non-deleted, verifies `messageID` exists in `sessionID`, and returns the bounded chronological visible message slice around `messageID` with `hasOlder`, `hasNewer`, `oldestMessageID`, `newestMessageID`, and `authority: "historical_evidence_only"`.

### 4. Tool Surface & Permission Classification
- **`packages/opencorvus/src/tool/memory.ts`**:
  - Add `history_search` and `history_context` variants to `MemoryTool`'s discriminated union and update `DESCRIPTION` clearly stating historical conversation records are read-only background evidence (`authority: "historical_evidence_only"`), never current Turn instructions or authorization.
- **`packages/opencorvus/src/permission/invocation.ts`**:
  - Add `"history_search"` and `"history_context"` to `OBSERVATION_ONLY_BUILTIN_ACTIONS` for `"memory"` so `Ask me` mode treats them identically to `session_read`, `project_read`, `search`, `get`, and `list`.
- **Architecture Docs**:
  - Update `specs/current/architecture/02-data.md` (target version 17) and `specs/current/architecture/project-memory.md` (historical conversation retrieval surface and compaction isolation boundary).

## Verification Plan

1. **Migration v16 -> v17 contract test** (`packages/opencorvus/test/storage/conversation-user-search-migration.test.ts`):
   - Creates a real v16 WAL database with real user messages (Chinese + English + secret-containing text), system/compaction messages, orchestrator-authored user messages, host `@file` context parts (`kind: "context", source: "system"`), forked copied messages (`copySources`), and tombstoned deleted sessions.
   - Upgrades v16 -> v17 via `migrateSchema`, verifies backup at v16, verifies all canonical rows remain byte-identical, verifies ONLY eligible sanitized user text parts are indexed in `conversation_user_fts`, verifies secrets are redacted out of FTS5, verifies warm re-migration is idempotent (`17 -> 17`), and verifies `ON DELETE CASCADE` cleans `conversation_user_fts`.
2. **Feature & Tool contract test** (`packages/opencorvus/test/memory/conversation-history-search.test.ts`):
   - End-to-end persistence via `Session.persistMessage` / `Session.updatePartData` / `Session.removeMessage` / `Session.remove` / `deliverTaskRootMessageToOrchestratorSession`.
   - Verifies Chinese & English keyword search via `MemoryTool` (`history_search`), BM25 ranking + exact excerpt + surrounding before/after context, `history_context` windowed reading with `hasOlder`/`hasNewer` & truncation, current-project isolation, exclusion of `system` sessions / `copySources` / non-user authors / `kind=context` parts / tombstoned sessions, secret redaction, Task-root message move reflecting live Orchestrator session & context, and pre-compaction user messages remaining searchable after compaction.
3. **Updated existing regression tests**:
   - `test/storage/tool-context-pruning-migration.test.ts` (v15->v16 pin)
   - `test/permission-memory-actions.test.ts` (add `history_search` and `history_context` under `Ask me` read-only contract)
   - `test/memory/session-memory.test.ts` (update expected `MemoryTool` action list)
   - `test/storage/schema-contract.test.ts`, `test/storage/schema-migration.test.ts`, `test/storage/database-schema-log.test.ts`, `test/memory/project-memory-recovery-read.test.ts`
4. **All repository health gates & checks**:
   - `check:database-migrations`, `module-topology`, `check:dead-code`, `check:control-state-redundancy`, `check:control-lease-owners`, `check:package-topology`, `check:expert-squad-capabilities`, `api:routes-check`, `docs:check`, `check:architecture-index`, plus full workspace `bun run typecheck` and uncached `bun run --cwd packages/opencorvus typecheck`.

## Execution Result

- **Commit**: Committed strictly the 19 task files on `main` as `5b57671bd` (`feat(memory): add v17 FTS5 historical conversation search and context retrieval`). All 19 files are clean in `git status --short`; zero unrelated dirty files were modified or staged.
- **Verification Evidence**:
  - `test/storage/conversation-user-search-migration.test.ts`: **1/1 pass** (9 assertions — v16 -> v17 backup, byte-identical canonical tables, eligible user backfill, secret redaction, Han-boundary CJK/Latin FTS5 query, warm idempotent reopen, `ON DELETE CASCADE` trigger cleanup).
  - `test/memory/conversation-history-search.test.ts`: **3/3 pass** (26 assertions — Chinese/English keyword search, BM25 excerpt & secret redaction, `before`/`after` context skipping compaction checkpoints, `history_context` bounded window & pagination flags, Project isolation, exclusion of `system` sessions / `orchestrator` authors / `kind=context` host parts / forked `Session.fork` `copySources` duplicates, live `updatePartData` sync, `includeArchived`/`excludeCurrentSession` filters, message deletion cleanup, pre-compaction user input retention).
  - `test/storage/tool-context-pruning-migration.test.ts`: **1/1 pass** (7 assertions).
  - `test/storage/database-schema-log.test.ts`: **3/3 pass** (8 assertions — cold `0 -> 17`, warm `17 -> 17`, upgrade `16 -> 17`).
  - `test/storage/schema-migration.test.ts`: **25/25 pass** (81 assertions).
  - `test/memory/session-memory.test.ts`: **12/12 pass** (37 assertions).
  - `test/memory/project-memory-recovery-read.test.ts`: **4/4 pass** (46 assertions).
  - `test/permission-memory-actions.test.ts`: **3/3 pass** (11 assertions — verifies `history_search` and `history_context` are read-only observation actions under `Ask me`).
  - `test/storage/schema-contract.test.ts`: **13/14 pass** (including canonical DDL and `ApplicationSchema` table registry checks with `conversation_user_fts`); only the unrelated pre-existing test #13 (`reports data-integrity errors for structurally invalid recognized v2 Native and Capsule bindings`) exceeded its hardcoded `{ timeout: 15_000 }` during its second Windows `git.EXE` fixture initialization (~15.2s).
  - Sibling outgoing commits non-UI verification: `office-document-plan.test.ts` (14/14), `office-presentation-plan.test.ts` (4/4), `office-spreadsheet-plan.test.ts` (136/136).
  - All 10 repository health & topology gates passed: `check:database-migrations` (target v17), `module-topology` (1193 modules, 6314 edges, 0 new SCCs, 4 clean imports), `release-mutation-topology`, `check:dead-code`, `check:control-state-redundancy`, `check:control-lease-owners`, `package-topology`, `check:expert-squad-capabilities` (122/122), `api:routes-check` (6 rules / 36 files), `docs:check` (356 ops / 26 groups), `check:architecture-index` (20 docs), and `secret-scan` (0 hits).
  - Workspace `bun run typecheck` (8/8 Turbo) + uncached `bun run --cwd packages/opencorvus typecheck`: exit 0 prior to the concurrent external edit below.
- **Push Blocker (Unpushed Local Commit `5b57671bd`)**:
  - `git push` was blocked during `.husky/pre-push` (`bunx turbo run typecheck`) by an **unrelated concurrent working-tree modification** in `packages/overlay/src/components/interactive-artifact/FilePreviewArtifact.tsx` (last modified `2026-12-11T11:02:02+08:00`, failing with `TS2349: This expression is not callable` at line 30).
  - Per `AGENTS.md`, we did NOT modify the unrelated dirty file, create an unauthorized worktree/branch, or bypass hooks with `--no-verify`.
  - **Next Action**: Once the concurrent task finishes or repairs `packages/overlay/src/components/interactive-artifact/FilePreviewArtifact.tsx`, run `git fetch origin` (merge if needed) and `git push` to publish `5b57671bd` (alongside the 4 verified prior local commits on `main`).

## 接手后的首个真实 checker 基线

新增聚焦正向合同conversation-history-query.test.ts通过真实Session.persistMessage和MemoryTool.history_search写入/读取隔离SQLite派生索引，输入只使用明确合成的credential值。原51662实际join 1/3b7455，基线在response.query断言准确复现：期望public_lookup credential=<redacted>，实际回显完整合成值；原测试运行器确认physical/output settlement，保留失败证据于独立opencorvus-test-run-4Sa6DD，只读，不重开该失败运行根。此为局部真实数据合同，不冒充GUI或Provider验收。

实施唯一修复：ConversationHistory.search入口用sanitizeMemoryText一次得到query，FTS构建、空/有结果回显和日志均使用该同一值；自然Tool输入和原用户Message不改写，敏感正文/标题/附件仍沿既有同一sanitizer。不修改版本17已成型迁移DDL。现有负向测试改为混合输入上的明确正向事实：合法用户Part与host-context同词时返回真实Part ID；归档/排除/删除后查询保留独立活动会话的精确有效命中；fork保留原输入检索事实而删除否定ID断言；迁移后删一个会话时索引保留另一真实会话的明确行，完整权威表与版本16备份仍逐行相同。待实现和原checker复跑，不提前宣称通过。

## 接手期间共享提交变化

检查过程中共享主分支已出现5b57671bda3dbfc79afb12ce754a1c636c2fcb5c，19文件正式提交了接手时的历史检索输入，包括此前已在工作区存在的类型收窄修正。本人不重复归功或重新提交整套实现，只提交独立发现的query隐私修复、正向测试收敛、真实页面所见的本地化改进和本人验收证据；此前3682528f5仍须随完整待推送集合审查并正常推送。版本17迁移保持不变。

## 回归 checker 的本地故障及实施前影响分析

history-migration-regressions原56715/c97bc4退出1；唯一失败为schema-contract中recognized-v2损坏绑定合同的显式15秒总时限，其余迁移25例、schema初始化/恢复、数据库日志和项目记忆恢复均有实际通过记录。独立新运行schema-contract-isolated原31397/7598a5仍在同一例准确15007毫秒超时，排除了仅由并行构建引起的解释。测试体串行对Native与Capsule分别创建并初始化数据库、生产Task与执行绑定、等待效果落盘、改坏权威payload、重新打开验证确切DATA_INTEGRITY_ERROR，再重建数据库；同文件正常绑定合同在两次运行分别25453/15727毫秒实际通过。直接根因为这一个本地用例覆盖两类完整生产初始化却把官方run-tests.ts既有60秒单例所有权期限改窄到15秒，断言尚未完成就被停止；不是新FTS迁移或调度异常证据。

修复范围仅删除该例15秒override，沿用同一官方运行器60秒有限期限和原有全部明确错误码/操作/协议断言；不改产品代码、数据迁移、Task调度、全局runner配置或断言，不以增加全局超时遮蔽失败。以新空root回原完整schema-contract checker复跑，旧失败运行根ikLCi6及独立失败根由各原runner记录保留只读；其它已通过文件不无目标重复。

## UI实施前真实截图依据

candidate新空源在可见应用内浏览器45以Node构建经真实开发/ui启动，已人工查看01-launcher后才放行成对凭据预检。原始03-correction-confirmed.jpg可见两轮18箱/20日到23箱/22日更正及真实Sol答复。跨对话真实memory两动作均完成，人工展开后的04-generic-history-action-baseline.jpg清楚显示两个头部都降为Manage memory Completed，用户无法从折叠概要区分搜索和读取。根因为tool.ts单一MEMORY_ACTION_LABELS未注册两项，并非工具执行或结果丢失；输出里的authority与原始来源ID已真实存在。仅向现有映射及en-US/zh-CN目录各加两项动作标签，不另拼原query、不改执行/工具title/publicschema。需新Node构建、新空源与双语真实截图复核；不重载、复用或重开已退役源。

## 第二轮压缩拒绝的真实根因及验收边界

final-compaction原40566/3336ab退出1，真实POST summarize返回500，不能声明本轮成功压缩。本人此前仅据GUI的compaction参与者标题判断时过早称压缩后，现以规范事实纠正。只读SQLite显示真实assistant msg_g0VdSdMur00ISlvxzSrV携带CompactionSummaryInvalidError(reason=not_smaller,sourceTokens=108,summaryTokens=109,finish=stop)，summary=false/finish=error；对应manual_summarize控制sctl_g0VdSdMuR00PmMNIfZ3的唯一事实事件为failed并保留相同错误。所有模型HTTP为200流式；不是凭据、模型目录、队列或未收敛终态问题。compaction.ts 1002起先按真实保留的用户原文加摘要估算预算，达到或超过被替换历史就标记失败，未发布摘要，现存compaction-integrity.test.ts已有not_smaller明确错误合同。未修改这个正确数据完整性校验，也未以重试或放宽阈值制造成功。

验收分开记录：candidate的真实200/validSummary=true以及规范summary=true、原始用户消息全字段相同、压缩后两工具输出逐字进入模型、正确更正答案均已由独立checker通过；final的双语UI改动不改变后端压缩，保留这次明确的压缩拒绝案例，并用独立命名checker验证其后原用户消息仍全字段保留、同项目两个历史动作实际完成、模型仍引用23箱/22日和原始ID、会话回到idle。不得将两类记录合并为两次成功压缩或把500隐去。若后续发现真实未收敛/调度异常，再立即执行共享机制横审；当前由代码、持久控制、模型流和后续正常执行事实排除该假说。

## 本批收敛实测（提交前）

- 接手保留5b57671bd的19文件功能实现；本人实际修复仅为history.search单一入口查询脱敏，以及双语工具动作映射。迁移1–17、消息原件、权限、Provider模型和工具选择策略均未新增旁路。
- 聚焦后端唯一67例、277条正向断言：history查询/检索/版本17迁移/权限/Session记忆20例85断言，schema及既有迁移/恢复47例192断言。局部最终5例37断言再次通过。初次query泄露基线真实失败、schema15秒两次真实失败均保留，修复后回原checker分别通过，不把失败日志擦掉或混计为通过。
- memory-core-typecheck原36143/8cb090、history-overlay-types原96438/3e0b91、模块图原30994/6c18d9、迁移注册、双语言目录、文档检查均退出0。两个官方Node构建原37660/ec26ac、26421/ee4872均实际join0；未新增或运行UI自动化测试。
- 两个全新空运行、8真实业务任务、31准确Sol完成流、21逻辑Provider活动全部done、零传输失败/中止/重试。candidate完成真实有效摘要及回查，final另覆盖not_smaller拒绝后原文与检索恢复，不伪称其摘要成功。两个独立checker分别确认真实初始/更正消息全字段保持、来源/Part身份、上下文role=user与author=user、authority、实际wire工具输出逐字相同、模型引用更正23箱/2026-12-22及零元行/PDF原件、最终idle。Project隔离/fork由真实后端正向合同覆盖，不冒称其为额外Provider GUI场景。
- 负责UI改动者本人通过可见应用内浏览器实际展开工具、切换中英、滚动原文并逐张查看截图。基线英文通用状态04与修复版英文03/中文04可直接比较，两项本地化动作明确显示；中文06与07完整显示正确答案及引用。15张原始JPEG、4公开原始任务、两份去授权checker证明与review清单共22项，原字节归档为[人工复核包](../../artifacts/2026-12-11-conversation-history-search-review.zip)，1079990字节；未编辑/转换/拼接截图，未归档凭据、模型目录、DB、私有wire或日志。
- candidate原42611/7491cc实际退出0，99表/156文件/285trace/16消息；final原94024/49136d实际退出0，99表/156文件/341trace/15消息。各自成对退役auth/models且原始两个来源字节相等，再分别一次冻结。最终保护原58551/b9e510退出0，全部34数据库源及1文件档案、2933条规范消息与其冻结原件的schema/行/文件/目录/Git/trace均相同；旧32源从未重开或迁移。
- 已观察但未混入本功能修复的下一批线索：现有CompactionSummaryInvalidError在中文页面使用“响应未完成”总标题和host英文细节，即使该例模型finish=stop。final/09原图保留实际说明109>=108；具体公共错误投影及本地化根因需下一批先审计并落spec，不以本批动作标签修复宣称已解决。
- 当前版本未变，不创建Release/tag/PR；自动正常push需先fresh fetch、普通merge、核对完整待推集合、通过原钩子。结束前清晰提交本人的14文件（含三个共享README各一条链接），保留171既有用户删除及所有无关工作区差异。
