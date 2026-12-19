# Server memory and resource optimization, 2026-12-20

## Recall

Round 2 follows committed Round 1 (07faf35f0). The user supplied 103.4-hour measurements of a 1,521 MB database with zero free pages, 517.75 MB of raw Bus/lease/occurrence records, and a 6.17 GB resident server. Target steady state below 1 GB, preferably 500–800 MB or less, eliminate unnecessary delivery persistence, upgrade version 19 to 20 with data retention, reclaim space, cap all logs and initialization memory, and provide comparable server soak data. Same isolation rules. Do not inspect or restart the study, run destructive Git commands, commit, push, or operate users' windows. Do not use memoryProject or committed Git fixtures. No delegation. Only isolated positive tests and designated checks.

Read current 02-data, the Round 1 record, migration registry/DDL/guard/backup and tests, scheduler acceptance and replay tests, Session writers and transfer tests, wake readers, log rotation, checkpoint workers and registry lifecycles. Searched the whole production and test tree for all outbox consumers, delivery receipts, durable IDs, Event definitions, exact IDs, locks, row cursors, schema versions, grants, log routes and caches. The working tree contains other changes, including provider, server, task control, and lease sources. Do not modify those files.

## Round 2 analysis and plan

Soak follow-up before the index change. The initial 15-minute budget expired on the baseline after 1,280 measured turns. The first modified sample at the same point was 612,605,952 resident bytes versus 916,774,912. Both slowed with history size. The per-input calendar lookup in session/runtime-context.ts:476–538 joins the entire Session against Parts and outcomes, extracting calendar markers from large tool result JSON at every new input. The existing indexes select by Message or request, not calendar eligibility. Add partial indexes for these real predicates to v20 and constrain the production join to the indexed subset. Also index the summary seek and verify calendar results against the production path. Keep the same multi-thousand-turn workload and time it again.

- session/index.ts:2213–2217,2510–2526,2845–2850 and session/message-store.ts:318 copy full canonical values into the Bus. session/status.ts and session/index.ts:3275,3351 already send live status, streamed parts and deltas. scheduler/event-service.ts:254,528–632 is a durable wildcard. It accepts even empty sets to protect deterministic replay, explaining why simply counting currently registered subscribers fails. Preserve that contract for durable input. For reconstructible changes only, assess actual durable demand in the writer snapshot and fan out locally after commit when no effect applies. Preserve channel causation, user acceptance, root transfer evidence, explicit replay identity, actual scheduler jobs and durable consumers. No prompt, model, protocol route or tool semantics change.
- session/wake-hub.ts:48–97 reads the receipt rowid for peer activity. memory/project-memory.ts:553 also consumes the outbox high-water mark. Introduce compact transactionally updated per-writer Session invalidations with monotonic positions, scoped to project generation. Resolve gaps from canonical state. Preserve a stable outbox tip. Schema admission excludes old readers. Pending publications still follow normal recovery. Test multi-project, peer, retry and settlement paths.
- storage/ddl.ts:3715–3720,4399–4430,4690–4707 protect audit. Append a version 20 migration, preserving delivered migrations and locked backup. Authorize atomic retirement of old, fully settled disposable projections only. Validate exact delivery and lease keys including embedded zero bytes, terminal receipts, original ownership, no live leases, retry dependencies or Fire references. Keep durable business records, non-Bus leases, interaction facts and user tables intact. Bound maintenance work and incremental vacuum on the existing connection lifecycle. Verify raw data, schema, backup and physical space against real SQLite.
- storage/db.ts:378 configures a 64,000 KiB connection cache independently of the user's measurement on another handle. Drizzle's patched one-time statements finalize. storage/schema-migration.ts:184 serializes the entire database for the protected pre-upgrade backup, a separate possible transient peak. session/message.ts:1757 holds history during compaction. project/state.ts:33–98 and project/instance.ts:255 have disposal ownership. engine/event-log.ts:67,295,321 retains Task contexts until test teardown. shell/background-registry.ts:86–87 and process-output.ts:6 cap background entries and output. ProcessSupervisor removes live handles, Mission locks retire in finally, scheduler execution sets own active work, provider caches have scoped limits and Bus maps release on settlement. Audit retained references and measure repeated real server writes, event dispatch, HTTP requests, database bytes and resident, heap, external and array-buffer samples. A compressed synthetic run cannot prove a 100-hour ceiling or reproduce provider-specific native memory.
- util/log.ts:67–77,278–310,499–513 limits each rotation family but startup can retain ten old files plus dev logs and buffers unlimited pending objects. Enforce a common byte budget, bound the pending window by bytes/count and preserve severity and diagnostic visibility.
- First run an isolated baseline, then implement and rerun the same workload, migration and log tests and all seven requested checks. Document results, limitations and precise files below. No UI changes.

## Round 2 implementation and evidence

### Database ownership

- bus/bus-event.ts and session/message.ts:921–1002 declare the rebuildability and peer effect of each transcript change. session/index.ts:452 opts Session updates into this contract. bus/index.ts:1344–1456 checks current ownership, causal and exact identity, root transfer requirements, global and local durable demand before allocating outbox facts. The scheduler checks the same matching definitions at event-service.ts:259,530,610. Cold writers retain the source when stored subscriptions have yet to attach. User creation, question, permission, movement, removal and channel evidence still take the durable path. Delta and status streams were live before Round 2.
- bus/peer-change.ts:11–54 records an invalidation with the canonical write. Only the latest position, message locator and prior different-message boundary survive per writer, session, generation and lane. session/wake-hub.ts consumes those positions instead of transient receipt rowids. A delayed subscriber observing multiple different messages requests authoritative hydration. Local traffic cannot obscure peer activity. Scope and physical connection checks remain. This is deliberately small per-writer metadata, not a fixed process-wide byte cap.
- storage/migrations/bus-retention-v20.ts:4–126 adds the reader table, retention classification, sparse indexes and an atomic retirement command. Published migrations 1–19 are unchanged. The six-hour horizon is a design choice. All three phases, all successful deliveries, expiry, no causal provenance, no attempts and no actual scheduler Fire are checked at the writer. Retain the latest outbox row for Project memory high-water. Existing v19 automatic identifiers are recognized by the generated UUID format used by occurrenceID. New explicit or caller-owned sources record retain_history=1. Non-Bus leases, failed audit and semantic inputs do not expire. Direct deletes remain protected. Public history reads expose retained events. The command never leaves a persistent work queue.
- storage/checkpoint-worker.ts:31–53 scans up to 64 sources per scheduled operation and reclaims up to 128 free pages. storage/db.ts:379–380,467–475 reduces the configured per-connection page cache target from 64,000 to 16,384 KiB and disables memory mapping. Empty sweeps back off for one minute. SQLite's [incremental vacuum](https://www.sqlite.org/pragma.html#pragma_incremental_vacuum) consumes free pages. It does not guarantee a particular file size or repack every partially filled page. The supplied production count of zero free pages explains why vacuum alone could not remove its logical history.
- storage/schema-migration.ts:179–196,304–313 replaces the full in-memory backup with [SQLite VACUUM INTO](https://www.sqlite.org/lang_vacuum.html) under the existing [exclusive file lock](https://www.sqlite.org/pragma.html#pragma_locking_mode). The output alone is compacted and may have different implicit rowids. The active database keeps its rowids. The private backup still includes committed write-ahead log frames, is synchronized and renamed before source changes, and the version is checked again. Backup disk space and one-time copy time are still required. The user's live database was not opened or upgraded.
- A populated v19 file of 7,192,576 bytes after upgrade and before maintenance reached 2,560,000 bytes after two 64-source retirement batches and bounded reclamation. Preserved the original user Message, text Part, Tool request, progress, result, Session event, real Fire reference, uncompleted work, active lease, failed and fresh history, business and causal facts, explicit identity and highest outbox row. Backup reopened at 19, active file reopened at 20, integrity check returned ok. The test uses a real file with controlled historical rows. It cannot predict the exact fraction of the user's old sources eligible for pruning.

### Memory, input cost and diagnostics

The per-input calendar read at session/runtime-context.ts:476–539 could repeatedly parse the text of unrelated historical Tool outcomes. The sparse calendar and summary indexes now select real candidates. The unindexed intermediate build reached 1,536 sampled turns while its 900-second test and cleanup expired. The indexed 2,048-turn pass completed in 239.76 seconds including setup. The wall times include other workspace workloads. No individual performance share is attributed solely to an index.

engine/event-log.ts:286–321 releases settled and deleted Task contexts and exposes the active count to runtime memory metrics. util/log.ts:68–79,303–325,508–533 shares a 24 MiB window across the active file and two historical segments for recognized server log names. Pending startup records are detached from caller object graphs, capped at 512 records and 1 MiB, dropping the oldest lowest severity first. The tests blocked the actual lifecycle lock and alternated production and development rotation. The cap applies to the managed log family for a single runtime log directory, not arbitrary files, task-specific evidence logs or multiple concurrent independent writers.

### Measurements and scope

The real Bun HTTP server listened on an ephemeral loopback port with Server.App().fetch, an isolated home, an unborn project and one active Session. Each synthetic turn used Session.persistMessage for user and assistant bundles and completed synthetic Tool outcomes, EventService registration and live subscription delivery. The test drained every 16 turns and read the server's health endpoint. Samples every 256 turns used process.memoryUsage without forced collection. These are service-layer turns. They did not execute an external model, real tool process or desktop renderer. The sample peak cannot bound unsampled spikes.

| Same 1,280-turn prefix, 112 KiB per result | Round 1 | Round 2 indexed run |
| --- | ---: | ---: |
| Resident bytes | 916,774,912 | 571,822,080 |
| Heap used | 392,390,555 | 164,369,814 |
| External bytes | 238,780,565 | 82,721,524 |
| Array buffer bytes | 131,727 | 27,806 |
| SQLite page count × page size | 332,206,080 | 159,690,752 |
| Outbox sources | 7,682 | 1,281 |

The same-workload comparison uses the last common sample before the original run's timeout. Round 1 external bytes increased by about 31 million every 256 turns, close to the output volume. The changed path removes full-copy delivery work and limits retained state. This does not identify a unique allocation stack for the original 6.17 GB. The first successful indexed run delivered 234,881,024 tool output bytes across 2,048 turns. Peak sampled resident size was 571,822,080 bytes and the final post-checkpoint sample was 523,333,632 resident, 158,936,655 heap used, 81,854,989 external, 23,974 array buffers and 253,984,768 SQLite bytes.

### Final soak profiles

The final test file includes both profiles. All sizes in the sample tables are bytes. The large result rerun took 307.55 seconds including setup, reached 612,208,640 sampled resident bytes and delivered 234,881,024 output bytes. The longer run took 627.80 seconds including setup, delivered 268,435,456 output bytes from 8,192 Tool calls and verified 8,192 Messages. The 4,096-turn profile's post-warmup resident range was 532,467,712–577,667,072 bytes. The test budget is a sampled peak below 800 MiB and a post-warmup range under 96 MiB, starting at turn 768. The tests ran on a shared machine. No claim of a strictly constant footprint, 100-hour production ceiling or recovery of the live file follows from them.

**2,048 turns, one 112 KiB result per turn**

| Turn | Resident | Heap used | External | Array buffers | SQLite | Sources |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 469110784 | 154319247 | 78562917 | 60387 | 2560000 | 1 |
| 256 | 561848320 | 165431606 | 84089288 | 77713 | 33996800 | 257 |
| 512 | 526057472 | 160373829 | 83887939 | 55648 | 65421312 | 513 |
| 768 | 578109440 | 165030398 | 84596578 | 59344 | 96854016 | 769 |
| 1024 | 612208640 | 170683132 | 85932634 | 63764 | 128270336 | 1025 |
| 1280 | 527388672 | 158909394 | 81942992 | 23974 | 159670272 | 1281 |
| 1536 | 553127936 | 163559154 | 82404112 | 27708 | 191139840 | 1537 |
| 1792 | 567656448 | 168093505 | 82900453 | 31540 | 222613504 | 1793 |
| 2048 | 552349696 | 172562558 | 83292518 | 35306 | 253972480 | 2049 |
| After checkpoint | 552292352 | 172562558 | 83292518 | 35306 | 253972480 | 2049 |

**4,096 turns, two 32 KiB results per turn**

| Turn | Resident | Heap used | External | Array buffers | SQLite | Sources |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 466649088 | 154916258 | 79650967 | 60208 | 2560000 | 1 |
| 256 | 556109824 | 167525762 | 85642614 | 75426 | 21860352 | 257 |
| 512 | 575995904 | 173622820 | 86483878 | 79190 | 41115648 | 513 |
| 768 | 555057152 | 160161328 | 83322788 | 31836 | 60383232 | 769 |
| 1024 | 570118144 | 166046373 | 83951341 | 43660 | 79654912 | 1025 |
| 1280 | 561008640 | 171804273 | 84546735 | 46374 | 98938880 | 1281 |
| 1536 | 577667072 | 177647308 | 85080424 | 50536 | 118214656 | 1537 |
| 1792 | 570671104 | 157783904 | 81995316 | 22226 | 137449472 | 1793 |
| 2048 | 541720576 | 163589781 | 82514819 | 25696 | 156712960 | 2049 |
| 2304 | 564236288 | 169323044 | 82906140 | 29330 | 176025600 | 2305 |
| 2560 | 552288256 | 160038979 | 82224711 | 16348 | 195313664 | 2561 |
| 2816 | 563392512 | 165694920 | 82651734 | 26096 | 214544384 | 2817 |
| 3072 | 557015040 | 171235790 | 82977900 | 28706 | 233820160 | 3073 |
| 3328 | 532467712 | 161125678 | 82394006 | 24242 | 253132800 | 3329 |
| 3584 | 559304704 | 166732765 | 82700795 | 27085 | 272388096 | 3585 |
| 3840 | 566251520 | 172376941 | 83030865 | 23783 | 291614720 | 3841 |
| 4096 | 569090048 | 178137265 | 83375647 | 34778 | 310915072 | 4097 |
| After checkpoint | 565190656 | 178137265 | 83375647 | 34778 | 310915072 | 4097 |

### Round 2 verification and file inventory

From the root in Windows PowerShell, these focused commands passed. The large and long profiles passed 134 and 262 assertions respectively. The migration lifecycle suite passed 30 cases and 101 assertions, including concurrent writers, existing reader exclusion, backup of pending journal data, failed upgrade and crash recovery. The eight-file selection passed 23 cases and 133 assertions. The migration registry reached version 20. Lease ownership, routes, documentation, architecture and package topology checks passed.

```powershell
$env:OPENCORVUS_PROCESS_SUPERVISOR=(Resolve-Path "packages/opencorvus/native/process-supervisor/target/release/opencorvus-process-supervisor.exe").Path
bun test packages/opencorvus/test/server-lifecycle-soak.test.ts -t "large results"
bun test packages/opencorvus/test/server-lifecycle-soak.test.ts -t "long history"
bun test --timeout 120000 packages/opencorvus/test/storage/schema-migration.test.ts packages/opencorvus/test/storage/database-schema-log.test.ts
bun test --timeout 120000 packages/opencorvus/test/log-resource-budget.test.ts packages/opencorvus/test/log-lifecycle.test.ts packages/opencorvus/test/storage/rsi-authority-migration.test.ts packages/opencorvus/test/storage/rsi-evaluation-migration.test.ts packages/opencorvus/test/storage/bus-retention-migration.test.ts packages/opencorvus/test/bus-resource-usage.test.ts packages/opencorvus/test/session/peer-change-retention.test.ts packages/opencorvus/test/resource-ownership.test.ts
bun run check:database-migrations
bun run check:control-lease-owners
bun run api:routes-check
bun run docs:check
bun run check:architecture-index
bun run check:package-topology
bunx turbo run typecheck
```

The earlier short test timeouts under competing workload were rerun with explicit case timeouts. The scheduler test now captures the publication inside a synchronous write and awaits delivery after commit. The peer count assertion scopes itself to the tested Session. Timings are observations, not acceptance gates. The smoke tests never use committed Git fixtures. No UI automation or production access.

- `specs/current/architecture/02-data.md`
- `specs/records/2026-12/2026-12-20-server-memory-and-resource-optimization.md`
- `packages/opencorvus/src/bus/bus-event.ts`
- `packages/opencorvus/src/bus/bus.sql.ts`
- `packages/opencorvus/src/bus/global.ts`
- `packages/opencorvus/src/bus/index.ts`
- `packages/opencorvus/src/bus/peer-change.ts`
- `packages/opencorvus/src/engine/event-log.ts`
- `packages/opencorvus/src/scheduler/event-service.ts`
- `packages/opencorvus/src/session/index.ts`
- `packages/opencorvus/src/session/message.ts`
- `packages/opencorvus/src/session/runtime-context.ts`
- `packages/opencorvus/src/session/wake-hub.ts`
- `packages/opencorvus/src/storage/checkpoint-worker.ts`
- `packages/opencorvus/src/storage/db.ts`
- `packages/opencorvus/src/storage/ddl.ts`
- `packages/opencorvus/src/storage/migrations/bus-retention-v20.ts`
- `packages/opencorvus/src/storage/migrations/index.ts`
- `packages/opencorvus/src/storage/schema-migration.ts`
- `packages/opencorvus/src/util/log.ts`
- `packages/opencorvus/test/log-resource-budget.test.ts`
- `packages/opencorvus/test/resource-ownership.test.ts`
- `packages/opencorvus/test/server-lifecycle-soak.test.ts`
- `packages/opencorvus/test/session/peer-change-retention.test.ts`
- `packages/opencorvus/test/storage/bus-retention-migration.test.ts`
- `packages/opencorvus/test/storage/rsi-authority-migration.test.ts`
- `packages/opencorvus/test/storage/rsi-evaluation-migration.test.ts`

## Round 1 historical record

The user reported a 103-hour production study with only two projects. Resident set size (RSS) reached 6,050 MB in 27.2 hours, growing 100–250 MB/hour. SQLite reached 1,499 MB with 81,129 publications, 654,920 deliveries and as many receipts, 657,963 leases, 666,901 grants and 243,387 phase receipts. The development log reached 794.53 MB. A large workspace took about 15 minutes in Git import and delayed version control reads. Investigate server and overlay retention, fix root causes, record measurements and exact checks.

Leave the live process, port and study directory completely alone. No production reads, credentials, user processes, shared tree rollback, commits, pushes or interface automation. The original working tree contains concurrent edits, including control lease, scheduler, runtime and overlay changes. Only insert links alongside existing additions in the two shared indexes. No delegation. Use the isolated test preload and a fresh unborn Git repository for real Git operations. No production deployment or version update.

Read AGENTS.md, package scripts, test preload and fixtures, current architecture 02-data (delivery, ownership and database lifecycle), 03-control (events), git-source-entry-enumeration and task-runtime-directory, October native Git cost and December retention records. Searched the repository for fast-import, snapshotPaths, sourceSnapshotPaths, baseline excludes, log initialization and retention, delivery/lease tables and triggers, peer receipt consumers, global and local subscriptions, checkpoint lifecycle, caches, stream writers, replay consumers and tests. Relevant tests include log-lifecycle, log-envelope, database-checkpoint, bus-durable-outbox, bus-delivery-lease-race, server/sse-compression, server-project-event-sse-acceptance, task-live-replay-retention, git-source-paths and engine-git-batched-raw-import. File references below are relative to packages/opencorvus/src unless qualified. Line numbers in this analysis refer to the initial tree.

## Evidence and impact

- In protocol/store.ts:199–205,290–313,897–943, dispatchEphemeral retains full live events for 30 seconds, up to 4,096 per Task. protocol/conversation-live-buffer.ts:29–75 supersedes prior snapshots of one identity only. Many distinct large Parts can coexist. Live sequence and retention floor must survive retirement and reopening. Eviction must expire an obsolete resume cursor and leave other Tasks isolated. Message bridge identity cache, file observations, prepared images and shell/process-output.ts:6–62 already have bounds. Bus publication maps have completion/retry ownership, session/runtime-contract.ts:632–658 releases owned contracts. Arbitrarily evicting active work can lose control or messages.
- server/sse.ts:19–49 and routes/{session:1293,orchestrator:623,app:1039,work-ledger:354,interactive-artifact:166} serialize Server-Sent Events (SSE) on unbounded promise chains. routes/global.ts:1573 writes concurrently. A stalled reader retains captured frames. Task bootstrap also leaves its drained array reachable. Keep accepted order, avoid blocking the publisher and use the transport abort and normal reconnect on overflow. Check the separate periodic worker in storage/db.ts:434–513 and storage/checkpoint-worker.ts:50–102 with repeated real file operations. A short experiment cannot establish the fraction of the production RSS attributable to any path.
- bus/index.ts:839–1146,1148–1199 registers every global listener before its callback tests relevance. bus/global.ts:160 projects even unrelated project/directory/type listeners. For example memory/project-memory-organizer.ts:884–892 subscribes once per project to one config change, server/routes/interactive-artifact.ts:174–202 subscribes four times per connection. Each mismatch still costs request, lease, grant and terminal receipt. There are 8.07 deliveries per source in the supplied totals, not a breakdown by subscriber. Batch commits do not reduce logical rows. storage/ddl.ts:3715–3720,4406–4430,4690–4707 enforces immutable history. bus/publication-read.ts exposes it and session/wake-hub.ts:48–97 reads exact runtime receipts by row position. Never delete, rewrite or bypass matching deliveries. Preserve exact, wildcard (including scheduler), global phase completion, lease fencing, retry, restart, stale-target disposition, concurrent publishers, generation isolation and historical queries across Task, Mission and Session occurrences. No change to schema, versions, audit or route payloads.
- util/log.ts:113–160,198–239 only cleans old names on initialization, leaving the active file unlimited. index.ts:70–77 and overlay-server.ts:43–50 select debug locally. skill/read-diagnostics.ts:149–252 then constructs high-frequency debug records. Keep explicit debug, warning/error visibility, structured records, asynchronous flush/close, print mode, file discovery and support export.
- util/git-source-paths.ts:109–194 already honors project ignores and negations. engine/git-process.ts:105–110,198,389 and engine/git.ts:696–808 use empty global excludes then import all eligible raw bytes. snapshot/index.ts:586–658 already has dependency and build excludes for private Session snapshots only. Filter untracked checkpoint discovery with Git rules before descent and import. Preserve user overrides, tracked paths, declared outputs, link checks, isolated execution capsule selection, archives, index and public version control behavior. Generated result names can also contain real source, so avoid blanket exclusion of ordinary source files.
- In packages/overlay/src/services, trace.ts:43–44,93–141 retains all opened Task and Session traces until explicit invalidation. api.ts:356–361 and tool-part.ts:6 have entry caps. tree-writer.ts:799–810,2030–2036 retains active conversation state with explicit retirement. UI state lives outside the Bun process. Keep visible history intact. Limit only reconstructible cache data. No component or interaction changes.

## Plan and acceptance

1. Capture before/after evidence with targeted Bun tests using real isolated SQLite, production delivery, log writes, replay, and Git. Check repeated checkpoint allocation. Adjust the plan if measurement identifies further causes.
2. Bound replay payload bytes with the existing expiry protocol. Bound slow-client queues at the shared writer, retire bootstrap storage and preserve successful frame order. Bound reconstructible trace retention.
3. Apply listener relevance at global subscription selection before registering delivery obligations, using identical matching for live and durable delivery. Measure exact row counts for matched versus unrelated subscribers and verify successful phases and retry.
4. Share checkpoint ignore policy through Git. Measure discovered paths and imported bytes with real ignored, tracked, generated and source files. Keep capsule and ordinary source selection independent of checkpoint defaults.
5. Use a common information-level default and rotate whole structured log records with bounded archive retention. Verify byte counts and latest error visibility after flush and reopen.
6. Run only focused positive tests plus bun run check:database-migrations, bun run check:control-lease-owners, bun run api:routes-check, bun run docs:check, bun run check:architecture-index, bun run check:package-topology and bunx turbo run typecheck. Check the final diff and working tree. Record failures, limitations and absolute measurements below.

## Implementation and measurements

The source of the memory numbers matters. All measurements below are from isolated Bun 1.4.3 tests on Windows. No production process or files were inspected. A mebibyte (MiB) is 1,048,576 bytes. The byte budgets and trace entry count are engineering choices for this patch. They are not measurements of the capacity needed by a particular project.

| Isolated workload | Before | After | Interpretation |
| --- | ---: | ---: | --- |
| 96 distinct Parts with 524,288 ASCII characters each | 96 retained, 50,331,648 payload characters | 15 retained, 7,864,320 payload characters | 84.4% fewer retained Parts, newer sequences 82–96. Resume at 80 expires, 81 replays the entire retained suffix. |
| Heap change after forced garbage collection | +50,592,077 bytes | +7,990,991 bytes | Initial measurement sampled immediately. Post-change measurement waited one event-loop turn for dispatch callbacks. Before that turn the changed code still showed +50,566,444 bytes. This is a retention result, not a bound on transient peaks. |
| Resident set change in the same samples | +60,334,080 bytes | +4,837,376 bytes | Short process samples vary with allocator reuse and test order. No inference about steady-state hourly growth. |
| 64 sources, eight global callbacks, one matching directory and type, groups of eight concurrent deliveries | 512 each of requests, successful receipts, leases and grants | 64 each | Same 64 accepted callbacks in order after sorting by input identity, same 192 completed phases and one explicit replay. |
| SQLite page count times page size, increase during this workload | 745,472 bytes | 139,264 bytes | Logical allocation, excluding write-ahead log files. Times 6,663 ms and 1,322 ms in the sampled runs. Actual savings depend on listener mix. |
| 3,000 multilingual information records plus final error | dev.log 37,307,033 bytes | 3,780,687 active + 2 × 8,381,864 archived = 20,544,415 bytes | Verified consecutive retained indices across segment boundaries, valid structured lines and final error. Explicit debug and print mode, flush, reopen and export tested separately. |
| Engine Git raw input, same selected workspace | 8 files, 16,777,274 bytes | 5 files, 58 bytes | Imported actual blobs and checked marks. First baseline 1,239 ms, final sample 822 ms. Other post-change imports took up to 2,486 ms under concurrent load. Timing is inconclusive. |

- **Replay and streams.** protocol/store.ts:204,291–308,947–953 accounts serialized bytes at append, replacement and eviction. protocol/conversation-live-buffer.ts:29 reports superseded payloads. Age, count, sequence and cursor expiry remain authoritative. server/sse.ts:19–76 caps queued writes at 1,024 frames and 8 MiB per connection, allowing one standalone large snapshot. Overflow retires the client via the existing failure and abort path. A fresh connection delivered two ordered frames. Task and Session bootstrap use the same capacity checks. Task releases buffered data at routes/orchestrator.ts:720. Session clears the transient identity set after each snapshot. Persistent Task sequence/floor metadata remains for same-epoch reopen. Neither an active conversation nor a durable transcript is evicted.
- **Database.** bus/global.ts:116,169 and bus/index.ts:135,844,1175,1191 select transient listeners before registering delivery. The shared local matcher preserves the wildcard phase. protocol/session-mirror.ts:247,464 derives eligibility directly from its event projections. memory/project-memory-organizer.ts:891, orchestrator/protocol/message-bridge.ts:1248 and routes/app.ts and interactive-artifact.ts limit global subscriptions. The original immutable publication is decoded once during physical dispatch. Project authority is reread before effects and settlement. Tested local Session diff projection, live publication, durable publication, parallel deliveries and replay. Existing history, matching per-subscriber audits, scheduler occurrences, session events, tool progress and authoritative data still grow. No pruning, schema change, database shrink or new index. Full multi-process crash and restart testing was outside this isolated workload.
- **Worker.** 320 sequential real SQLite checkpoints with a write per turn and collection every 80 completions produced an initial 310,165,504 and final 308,404,224 resident bytes. All writes were backfilled. No worker lifetime change was justified. The second run also finished with lower RSS. This probe does not model all process activity.
- **Logs.** util/log.ts:65–69,122,205–287 owns defaults, oversized-record summaries and asynchronous rotation. Windows rejected replacing a still-open archive during an early burst test. The final writer joins descriptor closure before renaming and bounds waiting segments to the same retention count. A single record over 8 MiB retains its time, severity, service, log domain, session identity, message and error excerpts up to 4,096 characters each, a truncation flag and its original byte count. A 9 MiB test preserved the error summary. Other structured data of such a record is omitted. Startup cleanup of production logs remains separate. The two launchers now accept explicit debug and otherwise use the same information level.
- **Git.** engine/git-process.ts:110–116,204,395–400 applies snapshot/excludes.ts:3–37 only for checkpoint scans. Session snapshots retain their prior rules. The test exercised Git negation, ignored and indexed paths, eligible results notes, both binary extensions and a virtual environment. engine/git.ts:714–715 still adds declared artifacts after enumeration. Ordinary source selection and execution identity remain complete, so these operations can still read large files. The production workspace, Task creation latency, processor utilization and GET /vcs were not benchmarked.
- **Overlay.** packages/overlay/src/services/trace.ts:46 shares one eight-entry least-recently-used window across Session and Task results, using the existing cache moved to packages/util/src/lru-cache.ts:5. The source reads a 2 MiB trace tail (trace/index.ts:68). A cache miss refetches from the original endpoint. Shared cache promotion and eviction were tested independently. No interface automation or visual acceptance was performed. The running application's memory, active conversation tree and user-visible panel performance were not measured.

## Verification

Commands were run from the workspace root. The direct Windows log lifecycle test initially failed to locate its native child supervisor. The existing repository build was supplied through its documented process-local variable. Exact successful invocations include the following. The four-file run included the 320-checkpoint probe. The final targeted rerun included the added oversized-record case and skipped the repeated probe.

```powershell
$env:OPENCORVUS_PROCESS_SUPERVISOR=(Resolve-Path "packages/opencorvus/native/process-supervisor/target/release/opencorvus-process-supervisor.exe").Path
bun test packages/opencorvus/test/bus-resource-usage.test.ts packages/opencorvus/test/server-resource-usage.test.ts packages/opencorvus/test/log-lifecycle.test.ts packages/opencorvus/test/server-project-event-sse-acceptance.test.ts
bun test packages/opencorvus/test/bus-resource-usage.test.ts packages/opencorvus/test/server-resource-usage.test.ts packages/opencorvus/test/log-lifecycle.test.ts packages/opencorvus/test/server-project-event-sse-acceptance.test.ts -t "global subscriptions|shared trace|task replay retains|backlogged|log retains|oversized error|checkpoint enumeration|Log lifecycle|project event SSE acceptance"
bun test packages/opencorvus/test/task-live-replay-retention.test.ts -t "live replay retention reports|text replay retains|replay keeps exact|subscription drain|pending Tool snapshots"
bun test packages/opencorvus/test/bus-resource-usage.test.ts packages/opencorvus/test/server/sse-compression.test.ts packages/opencorvus/test/server-project-event-sse-acceptance.test.ts
bun test packages/opencorvus/test/log-lifecycle.test.ts
bun run check:database-migrations
bun run check:control-lease-owners
bun run api:routes-check
bun run docs:check
bun run check:architecture-index
bun run check:package-topology
bunx turbo run typecheck
```

The four-file suite passed 15 cases and 367 assertions. The targeted rerun passed 15 cases and 48 assertions. The replay selection passed 5 cases and 23 assertions. The earlier stream integration suite passed 24 cases and 90 assertions, including actual HTTP compression, abort and reconnect. The standalone log suite passed 6 cases and 15 assertions. Counts overlap. The existing server/sse-compression.test.ts:259–260 invoked memoryProject twice. Its fixture (test/fixture/memory.ts:65) internally commits a root inside a temporary test repository. That conflicted with the literal command restriction and was excluded from subsequent runs. The new tests use an unborn temporary repository. No workspace commit, staging, push, checkout, restore, reset or clean was performed by this investigation.

The migration checker replayed the database baseline through version 19. The control lease check found 18 owners and 25 declared acquisition sites. Routes, generated documentation (459 operations), architecture index and package topology passed. Typechecking passed across eight tasks. The working tree has concurrent activity. The two index insertions are already in a parallel workspace commit a6d42d710. The new local record is covered by the existing /specs/ ignore rule. It was left in place without staging.

## Remaining boundaries

These changes target identified retention and write amplification. They do not establish the complete cause of the reported 6,050 MB peak. The session prompt runtime, active browser state, external allocations, scheduler history and long-lived provider calls were not reproduced over 103 hours. The startup queue in util/log.ts:77,504 is scoped to outstanding initializations. It is still count-unbounded if initialization stalls. The prior dev file initialization behavior and production file discovery remain. A hung filesystem and multiple independent processes concurrently writing the same dev.log were not exercised. No source changes were made to the other task's engine/event-log.ts or control-lease.ts. Task log contexts in engine/event-log.ts:67,295,321 persist by Task identity and are small compared with Part payloads. Their contribution to this run is unknown.

## File inventory

- `specs/README.md`
- `specs/records/2026-12/README.md`
- `specs/records/2026-12/2026-12-20-server-memory-and-resource-optimization.md`
- `specs/current/architecture/02-data.md`
- `specs/current/architecture/git-source-entry-enumeration.md`
- `packages/opencorvus/src/bus/global.ts`
- `packages/opencorvus/src/bus/index.ts`
- `packages/opencorvus/src/engine/git-process.ts`
- `packages/opencorvus/src/index.ts`
- `packages/opencorvus/src/memory/project-memory-organizer.ts`
- `packages/opencorvus/src/orchestrator/protocol/message-bridge.ts`
- `packages/opencorvus/src/overlay-server.ts`
- `packages/opencorvus/src/protocol/conversation-live-buffer.ts`
- `packages/opencorvus/src/protocol/session-mirror.ts`
- `packages/opencorvus/src/protocol/store.ts`
- `packages/opencorvus/src/server/routes/app.ts`
- `packages/opencorvus/src/server/routes/global.ts`
- `packages/opencorvus/src/server/routes/interactive-artifact.ts`
- `packages/opencorvus/src/server/routes/orchestrator.ts`
- `packages/opencorvus/src/server/routes/session.ts`
- `packages/opencorvus/src/server/routes/work-ledger.ts`
- `packages/opencorvus/src/server/sse.ts`
- `packages/opencorvus/src/snapshot/excludes.ts`
- `packages/opencorvus/src/snapshot/index.ts`
- `packages/opencorvus/src/util/log-support-bundle.ts`
- `packages/opencorvus/src/util/log.ts`
- `packages/opencorvus/src/util/lru-cache.ts`
- `packages/opencorvus/test/bus-resource-usage.test.ts`
- `packages/opencorvus/test/server-resource-usage.test.ts`
- `packages/overlay/src/services/trace.ts`
- `packages/util/src/lru-cache.ts`
