# Server memory and resource optimization, 2026-12-20

## Recall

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
