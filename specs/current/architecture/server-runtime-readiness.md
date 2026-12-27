# Server runtime readiness

The public `/doc` response and SDK generation both use `Server.openapi()` over
the complete route inventory, including deferred Project routes and global/auth
routes. Documentation is generated on request without eagerly activating Project
business operations. The runtime proxy is a dispatch boundary, not a partial
OpenAPI authority; query parameters and required JSON bodies share the same
canonical normalization. Route-factory reset during inventory construction
replaces factory references and leaves already constructed serving routes intact.
Each inventory owns fresh response/content/media containers before conversion.
The shared schema resolvers remain intact, so repeated and concurrent generation
register the same complete components rather than retaining references whose
definitions were consumed by an earlier conversion.
The CLI subsequently adds SDK usage examples through its existing `x-codeSamples`
presentation extension; that enrichment does not define another wire schema.

The SDK build's existing durable generation subject lock owns shared compilation
scratch, formatting, type emission, transfer into publication staging, and scratch
cleanup as well as final artifact replacement. These steps run inside the same
generation build callback. Concurrent build, packaging and CI callers therefore
wait for the current complete generation before using `.tmp-sdk-build`; a
caller's cleanup cannot remove another caller's compiler output. Interrupted
publication still converges its original journal before the next locked compilation.

Managed SDK startup accepts only the occurrence-bound readiness receipt. On
timeout, abort, failed receipt or early exit, it settles the owned process and
drains its pipes before attaching the byte-bounded diagnostic tail to the
primary error. Output does not determine readiness. Failed credential-free
packaged first-run checks retain their isolated runtime and result path for
diagnosis; successful checks remove that owned temporary runtime.

The SDK immediately reads the exact receipt file for the launch occurrence,
then polls it every 50 milliseconds. Reads are serialized. Ticks during a read
coalesce into one immediate follow-up read, including when publication races
the first read. A validated receipt, failure or caller cancellation clears
the interval and removes the abort listener. Each launch owns a separate
directory and occurrence identity. Startup deadlines remain unchanged.

The bound listener's URL supplies the origin for ACP requests, the serve
startup receipt, the published server address, and restart readiness. The
predecessor captures its listener's origin before quiescence and verifies that
the successor reports that same origin alongside the exact request and process
identities. Bind host and port still identify the physical listening endpoint.

Serve and ACP resolve network settings from the parsed command options, then
the configured server values, then shared defaults. CLI help describes the
defaults without assigning them during parsing. The resolver preserves explicit
false and zero, and combines configured CORS origins with those supplied on
the command line. Restart bind ownership still supplies the original endpoint
to the successor.

## Project authority for authoring

The single `project-route-context` policy selects exact Project identity for
manual Mission draft creation/editing, Mission/Task title changes and Work Ledger
item pin changes. These durable authoring operations retain their existing
owner/kind checks, writer transactions and event publication without requiring
conversation-model initialization. Session item pin lookup uses the current
Project explicitly; globally named Project pin retains its global authority.
Explicit Mission dispatch and AI creation continue through the full runtime
model preflight. The public router owns this distinction, so an independently
mounted or pre-initialized handler is insufficient qualification of cold reads
and writes.
Raw attachment capture and local-directory reference creation also select exact
Project identity. Their original directory admission, request validators and
canonical AttachmentStore writes retain ownership; executable model validation
belongs to the existing runtime entry points.

The shared overlay HTTP request boundary records rejected fetch/response-body
phases with the actual received status and server request identifier, when
available. Evidence includes method, origin/path, response kind, authority,
cancellation state and elapsed time. Query strings, credentials, headers, bodies
and arbitrary error text are excluded from this structured diagnostic. Original
errors and caller-owned cancellation retain their contracts.

## Command execution and settlement

The shared Process facade owns exact command arguments, byte collection,
execution deadlines and inactivity. The command-inactivity service is a result
adapter over that facade; it has no separate execution timer or stream reader.
Byte observers receive the same collected bytes, and their errors retain the
original cause and partial output through typed process errors.

The supervised Host/Task adapter joins native disposal, physical exit, output
and settlement through ProcessSupervisor. One shared5000ms cleanup budget bounds
uncertain admission and closure; an expired execution deadline does not reduce
that cleanup phase to1ms. Native admission checks its existing control signal
between preparation phases and before launching the next physical process.
Complete settlement alone authorizes isolated test-runtime removal; uncertainty
retains that owned runtime and reports the actual failure.

Windows native admission queries its own parent process through the system
`ProcessBasicInformation` interface, dynamically bound with the existing Windows
bindings. Status, returned size, current process identity and parent identifier
are validated before the original owner PID and birth checks. Unavailable or
invalid system observations return an admission error rather than another query
algorithm. Toolhelp enumeration still supplies the process graph for descendant
termination, which requires that separate observation.

For a request with valid occurrence fields, one native preparation boundary owns
helper publication, owner/containment/standard-handle checks and target creation.
Every error before a target is created publishes the existing correlated
`target_not_created` / `active_processes: 0` fact. Publication failure retains both
the original error and the settlement error. A successful preparation retains the
original owner handle, helper birth identity and target for execution and transfer;
the existing post-target Job and output/request settlement remains authoritative.

Every ProcessSupervisor Handle supplies its original `terminalFact`,
`outputSettled` and `settled` promises. Physical exit alone cannot substitute
for output closure or supervisor-owned request cleanup. The supervised Host/Task
facade joins all three original branches before publishing its settlement
receipt or error. An earlier output failure therefore cannot retire the public
barrier while the original supervisor settlement is still pending.

Strict `disposeAndWaitForExit` observes disposal, original exit, output and full
settlement under one absolute deadline: the caller's existing `deadlineAt`, or
the existing cleanup budget measured once at entry. A shorter parallel exit
clock cannot reject a still-valid disposal. Every original failure remains in
the combined error. Physical-only cancellation keeps its separate contract and
does not acquire a dependency on auxiliary request cleanup.

For a Windows supervisor request, the original `exited` promise validates its
correlated native physical-settlement marker before it fulfills. Request cleanup
depends on that same fulfilled promise; it does not rediscover the completed
occurrence by reading its markers again. Output closure remains a separate
required branch. A failed filesystem cleanup retains its own retryable attempt,
while a missing or invalid physical proof still rejects the original exit and
leaves durable orphan-recovery authority intact. A later process request owns a
different occurrence and cannot reuse this promise.

The public barrier uses the existing supervisor failure collector: a sole
failure retains its original reference, and distinct terminal, output and
cleanup causes are retained together. The successful receipt comes from the
original terminal fact, including the observed exit code or signal. Caller
destination drainage and Task Capsule preparation resources have their own
ownership boundaries; this projection does not manufacture their completion.

The supervised Host facade requires an explicit root-exit policy. Foreground
owners, including Host checks run through `runHostCommandWithInactivity`, pass
`terminateChildrenOnRootExit=true` to reclaim their owned descendants when the
root command exits. Checks preserve the root exit code and drain final output
before returning. Background services and Task admission retain their existing policies. The
single adapter forwards that decision to ProcessSupervisor. Request deadlines
belong to ProcessFacade controls across admission and execution, followed by
the shared settlement budget; a low-level supervisor cleanup deadline alone
does not bound a running command. Natural exit and `deadline_exceeded` remain
distinct terminal receipts even when both reach complete physical settlement.

Backend and Overlay checks use one 900000ms execution deadline per selected file.
The generic test command entry uses it per command. Output cannot extend it.
Before isolating user directories the generic runner discovers installed Cargo and
Rust compiler paths without installing toolchains. Nested builds validate those
paths and use isolated Cargo and rustup homes. Non-Rust checks can run without
an installed Rust toolchain when their native prerequisites are already prepared.
Supervisor preparation and the complete multi-file suite are separate boundaries.
Production metrics retains its caller-supplied inactivity policy. Non-cooperative
external asynchronous spawn observers remain outside the checked runner contract;
current runner commands do not supply such an observer.

## Public HTTP response boundary

### Static frontend resource ownership

Each server process binds one complete frontend resource snapshot before serving
`/ui`. Directory capture validates the physical publication boundary and retains
every regular resource, including workers, dynamic chunks, locale files, fonts
and licenses. Optional manifests and required directories validate that same
captured input. Embedded resources enter the same immutable Blob representation
and response path. The source exposes a read-only lookup over private resources;
each request obtains its own stream, and no request reopens the publication
directory. Source identity and diagnostics describe these exact captured bytes.

Replacing or deleting the original build cannot change an existing server's
resources. A newly started process captures the new publication. The snapshot
is held for the process lifetime; its retained payload size is the full published
UI size, with transient capture allocations in addition. This ownership does not
freeze project files, messages or other dynamic API data. There is no build
watcher, second asset cache, automatic page refresh or runtime source rebinding.

Resource URLs decode once and enter the captured namespace after rejecting null
bytes, backslashes, invalid escaping and parent traversal. HTTP HTML responses
rewrite absolute and relative asset links against the existing public prefix and
document depth. The browser resolves locale resources from the loaded module.
Its default connection also uses the actual same-origin `/ui/assets/` module
directory to recover the service prefix. Persisted settings still take priority.
Backend byte/status contracts and actual page inspection are separate verification
surfaces.

### Error responses

Thrown HTTP (Hypertext Transfer Protocol) failures enter the shared server error
handler. Named errors and message-authored HTTP exceptions retain the current
JSON (JavaScript Object Notation) envelopes, including400/404 mapping and the
masked unknown500 message. An explicitly response-authored HTTPException is
already a public response: its original body, exception status and protocol
headers are materialized through Hono's response API and merged with the
existing context. This retains Basic Auth's Unauthorized body and
WWW-Authenticate challenge without a second error message or body parser.

The shared named-error policy maps ConfigCandidateValidationError to400 while
retaining its original named packet and request identity. Invalid current
profile or mount candidates therefore reject cold runtime initialization as a
validation failure, consistently with the existing Project/global writer
status. Model validation still runs first; original ProviderModelNotFoundError
remains400, AuthReadError/DatabaseUnavailableError remain503, and unknown
operational errors remain masked500. Candidate validation's existing broad
catch can wrap nested reader failures before this boundary; this status policy
does not establish or repair that separate cause-provenance contract.

An invalid project capability assignment retains its named error and returns
400 when the runtime loads it. Session configuration reads and updates publish
the same validation and ownership errors, including unavailable models, invalid
configuration candidates and child sessions that inherit their root's settings.
Historical conversation reads use project identity independently of execution
configuration validation.

Schema validation failures instead return400 directly through the sole
server-owned validator hook. The wrapper accepts target/schema and delegates to
hono-openapi, preserving its resolver metadata, successful parsed values and
generic output inference. Its public envelope is
`{data:{message:"Request validation failed"},error:[...],success:false}`.
Each issue explicitly projects message plus optional code and normalized
string/number path; rejected raw input and arbitrary issue fields are not copied
into that envelope. Dynamic property keys and schema-authored diagnostic prose
can still contain caller-controlled text: this is input projection, not universal
secret sanitization. Manual and parser-authored400 responses retain their current
message-only shape. server/error.ts owns the shared BadRequestError schema and
projector; the existing SDK build generates OpenAPI and SDK types from this one
source, with API reference docs generated from the same route metadata.

The server owns one opaque x-opencorvus-request-id for the real Request and
its log records. The existing CORS (Cross-Origin Resource Sharing) exposure
policy includes that header; Overlay ApiError retains only that selected value
from the real transport response and its existing detail formatter projects it.
Authentication/origin ordering is unchanged: early authentication or blocked
network responses can remain unreadable across origins, so a client must not
invent a response ID or assume every error has one.

Overlay ApiError materializes a binary failure body once as UTF-8 (Unicode
Transformation Format, 8-bit) text and, when valid, its JSON value. The same
stored body supplies its message, summary and details; empty bytes supply empty
text. Nonbinary bodies retain their value and reference. The transport's binary
response contract and successful resource bytes remain unchanged.

## Runtime cancellation and listener quiescence

Direct Server.stop, CLI shutdown and standalone restart share one cancellation
handshake. Runtime settlement starts first and its actual cancellation boundary
starts listener quiescence; both original promises join before publishing the
canonical handoff. A failed drain joins settlement and rolls back that exact
receipt once. CLI shutdown/restart share the same operation and successful
release, and listener restoration retires the previous listener’s caches.
Only the actual quiescence start authorizes restart listener restoration.

Each bounded drain observes a physical completion promise once. Each completion
or rejection wakes the waiter to read the current owners and restart its
inactivity deadline. A rollback receipt stays pending until it succeeds.
Rejections retain their original value, including `undefined`, and the next
handoff retries the failed receipts before acquiring new settlement authority.
The scheduler gate retains the physical disposal promise even if execution
termination fails before the inactivity deadline. Rollback joins that receipt.
Only after the old generation has settled may the registry restore the captured
registrations and install timers for a new generation.

The CLI retains its original 5000ms failed-process boundary: an uncooperative
listener causes the same process to synchronously record failure and exit 1.
That physical failure does not claim unfinished listener drain completed.
Direct Server.stop retains its caller-owned join contract. Client disconnection
is not user cancellation, and shutdown does not fabricate Permission decisions
or execution outcomes.

## Standalone restart

Standalone restart first observes the exact current launch boundary. The public
restart route returns HTTP 200 with `ok: true` and the admitted `occurrenceID`.
If a live lifecycle occurrence already owns the process, HTTP 409 returns
`ok: false` and that owner's `occurrenceID`. When standalone restart is
unavailable, HTTP 503 returns `ServerRestartUnavailableError` with a reason and
message. Managed parents, PID1 and inherited non-independent containment
retain their launcher's restart owner.

Windows observes the canonical detached helper's actual inherited Job
containment through one strict protocol3 capability operation, then repeats
that physical check in the real helper. The host's own silent-breakaway child
management Job is not an external lifecycle owner. The helper never relaxes
the inherited containing Job's flags.

For a detached successor, the helper publishes pending intent and configures
the dedicated successor Job with `KILL_ON_JOB_CLOSE` and `SILENT_BREAKAWAY_OK`.
Existing members stay in the Job. Children created from configuration onward
can break away, including during preparation before the receipt is published.
The helper rechecks the predecessor handle and cancellation file before granting
the exact successor a non-inheritable, zero-access lifetime handle and again
before committing the receipt. Only the helper holds termination authority.
Before the grant, helper exit closes the last handle. After the grant, a live
successor can retain the configured Job across helper exit and recovery can
complete the matching pending transfer. On successor exit the helper settles
remaining provisional members, or the kernel closes the last handle if the
helper has already exited.

The replacement command uses the actual executable and the original CLI
arguments. The existing compiled-runtime identity from the canonical build
defines owns whether an external source entry is included: source execution
retains its script argument, and compiled execution starts its native entry
directly. Bun's embedded virtual entry is loader metadata. Explicit handoff
commands keep their declared invocation unchanged. This selection does not
change listener, process ownership, execution settlement or recovery authority.

Restart prepares one supervisor request context and uses durable waiting, bind,
ready and failed files in that same root. Facts bind the full predecessor and
successor occurrences, native request and exact listener. Independent diagnostic
file descriptors replace the predecessor's console pipes. After readiness, only
the native helper's immutable committed transfer receipt releases the old
controller's cancellation/owner-death authority. Physical exit, output settlement
and active-zero retain their original meanings. Before commit, cancellation or
owner death settles the target; after commit, an old cancel observes the typed
ownership-transfer result. Failed pre-transfer startup proves physical cleanup
before restoring the original listener. Uncertain ownership retains evidence.

Windows orphan recovery preserves a committed successor whose exact occurrence
is live or unobservable, then reclaims its root after physical terminal facts.
POSIX keeps its existing detached process behavior with the same file handshake
and explicit local release; it does not fabricate a native transfer receipt.

The server runtime has two ordered recovery phases and one listener:

1. Bounded process-local integrity recovery observes the current physical process occurrence, settles orphaned supervised requests and isolated workspaces, reconciles Project deletion artifacts and maintenance fences, and initializes global automation scheduling.
2. The production listener is published and global Scheduler message polling is enabled. From this point the global health transport and delivery retry owner are ready and do not inherit model, Tool, or project-open latency.
3. Durable application recovery starts immediately and is represented by one owned Promise. It opens every affected Project concurrently under its normal Instance lease and reconciles started Task executions, pure Mission `closing` occurrences, pending Mission delete-retention intents, opened-Mission process wakes, and pending Scheduler deliveries. One held Project does not prevent sibling Project recovery or the global poller from progressing.

Initial serve and listener restoration use this exact order. A caller that requires application convergence before performing project work awaits the returned recovery Promise; the desktop server keeps the listener available while it runs and observes the same Promise for failure and shutdown settlement.

Before listener publication, process-local recovery queries the bounded current Workspace lifecycle frontier in SQLite and directly reads each Database/Project/Workspace-scoped durable journal; it does not enumerate permanent publication history. A frontier with a live or unknown physical process occurrence is preserved. A dead-or-reused owner may be replaced by the current process: an admission without an intent is settled because no Git effect can precede intent publication, a terminal public intent releases its frontier, and an open intent continues the same reducer. A public create or delete re-enters the exact Project identity and replays its frozen named-worktree or removal plan through the normal directory admission and Git writer lease. Recovery publishes a Workspace row only after registration, readiness and sandbox ownership are all proven, and retires the row only after directory, registry, exact branch and sandbox settlement. A Workspace child handed to an in-progress Project deletion remains attached to that Project deletion authority; its terminal frontier remains until Project cascade, generic recovery reports and retains it instead of manufacturing a replacement deletion fence, and the canonical Project deletion retry consumes the same child occurrence.

Project bootstrap may await a full Task-control scan because the scan must not outlive its Project lease. That local lifetime rule is compatible with global readiness: host recovery owns the Project lease and Promise, while the already-published listener continues serving health and unrelated control-plane traffic.

Task artifact retention runs under a separate serving lease acquired after the
exclusive initialization turn. A slow content verification therefore releases
the shared Skill catalog for other Projects. Each Task publication lock still
covers inventory, verification, reference recheck and reclamation. Teardown
cancels maintenance between chunks and reclamations and drains active readers.
The next initialization re-enumerates durable receipts. Exact resource reads
perform their own integrity checks. Ownership validation uses the current
undeleted Task binding and its parentless root Session in one read snapshot.
Both file and manifest passes bound concurrent work.

Large batches distribute the referenced files by byte count across a shared
process budget of up to six digest workers, at most half the available logical
processors with a minimum of one lane. A single lane uses asynchronous reads
on the caller. Each worker owns one 1 MiB buffer and checks cancellation
between reads. Recovery reads the entire contents each time, rechecks file
and parent identity, repeats the manifest pass and reports the earliest
failing reference in input order across the lanes. The owning lease drains
workers before releasing the publication lock.

Within one Project, every Mission reconciliation request enters one long-lived bounded driver queue, whether it came from startup enumeration, the level-triggered heartbeat, a durable lease/liveness deadline, or a direct request. Discovery reads fixed cursor pages of four candidates. Four scans may run concurrently and four more may wait; excess hints are coalesced into the next level-triggered heartbeat instead of retaining more Promises or entries. Settled Mission candidates retain no per-candidate timer or driver history. Disposing the Project settles the finite waiting set and prevents rearming. Another Project owns another queue, and Scheduler delivery drains concurrently, so a held Project cannot cause cross-Project head-of-line blocking or postpone an already-ready delivery. Each Mission reducer still obtains its own durable lifecycle lease and exact Session Prompt ownership; the process-local queue limits physical work only and carries no recovery authority.

Mission startup and level-triggered recovery read current immutable facts rather than scanner progress. A pending `mission.retention.delete_requested` event takes priority and enters the same lifecycle-lease cleanup owner as the direct delete route; archived Sessions remain discoverable for this one intent, and `session.deleted` removes the candidate. A latest `closing` event otherwise resumes the exact persisted close provenance. A nonterminal close from an HTTP request or recovery enters the Session's persisted Project directory under an independent cleanup identity, then initializes the existing cleanup drivers after acquiring the exact close lease and before the first effect. This makes cleanup available through persisted routes without initializing project execution capabilities. An opened occurrence with interrupted assistant work either preserves a live durable Prompt owner or uses the deterministic real recovery Message keyed by that opened event, the exact dead owner generation, and the canonical interrupted-frontier digest. A later owner generation may therefore create another recovery occurrence inside the same still-open Mission without being absorbed by an older settled reply. The Message and exact dead-owner release are one write-ahead transaction, so owner loss before or after frontier terminalization remains recoverable from that same Message. Close uses the same strict Message/frontier reader and cannot commit `closed` until an actionable recovery ingress has one completed canonical reply and its exact interrupted frontier is terminal. Lease loss, caller cancellation, and one absolute recovery deadline share the signal used by terminalization, wake activation, completion waiting, and lease handback. A physical interruption remains actionable for the same Message; any other terminal assistant reply settles only that exact generation/frontier. No `mission_process_recovery` Session-control kind exists in current code.

Before Project deletion manifests are reconciled, listener preparation reconciles every active standalone Session-deletion manifest. Each exact Session member is fenced by the shared control-lease table while its runtime-process occurrence is live, including the interval after database deletion commits and before physical cleanup settles; startup and peer retries preserve that owner. Only an exact dead-or-reused physical process observation permits a successor to supersede the fence. A retained complete Session tree with no operation-bound delete facts restores its exact quarantined conversation roots and retires the abandoned occurrence. An absent exact tree with all expected operation-bound `session.deleted` facts removes the quarantines and records the completed cleanup receipt. Mixed membership, mixed delete facts, path drift, or a database-instance mismatch is reported and retained for explicit repair; startup never guesses a direction from timestamps, lease age, or directory absence.

Scheduler wake recovery follows the same occurrence rule. Its SQL reader returns a bounded page of active candidates in stable inbox order, with each row carrying the opened event that preceded its immutable envelope. Closed occurrences are removed in SQL before the limit, and admission reasserts the exact opened event before any Session effect. Completed-error replies remain retryable inside that active occurrence but become terminal closure evidence after its closing boundary; they never enter a later reopen. Pending Project discovery and recipient drain read only inboxes without terminal receipts plus exact active wake candidates rather than projecting full scheduler history. Wake recovery, Mission recipients, and Task recipients are interleaved into one work-conserving frontier. Fixed SQL cursor pages bound discovery, while the global `execution_capacity.scheduler_message` value bounds active Project and recipient effects without owning their FIFO, retry, lease, or settlement facts.

Application recovery failure never becomes a false success. The Promise rejects and the server logs the failure; global durable polling still starts so unrelated and later-retryable deliveries are not disabled. Shutdown/restart starts process-execution settlement before joining that Promise: settlement closes admission and requests cancellation from the Session/Task owners that may be holding recovery, then Instance disposal and the recovery join converge. Reversing that order deadlocks restart behind the very Provider or Tool Turn that only settlement can cancel. An already-reported recovery rejection never skips process-owned prompt and handoff cleanup. Callers such as ACP that require completed recovery stop their newly created listener before propagating failure. Foundational recovery or listener-bind failure remains pre-ready and settles process-owned execution before returning the error.

Listener startup failure has one cleanup owner. The synchronous bind operation throws `ListenerStartupError`, retaining its original cause and the actual cleanup Promise as `settled`; the asynchronous recovery wrapper joins that Promise before returning the failure instead of entering process settlement a second time. The prepared listener uses its caller's Instance-disposal operation. A failed cleanup remains observable alongside the binding error, and the original native socket error stays in the cause chain. Initial serve, restart listener restoration and ACP use this same contract.

Wake settlement classifies the exact rejected abort reason carried by its runtime reservation, or a typed execution cancellation, as expected cancellation at info severity. An unrelated error remains a failure; matching shutdown text is not cancellation authority. This logging classification never changes the durable wake receipt or retry policy.

Multiple backends may share one SQLite database. Physical process occurrences, Project maintenance fences, Task activation leases, idempotent recovery facts, and SQLite transactions coordinate ownership; listener readiness neither acquires nor recreates a database-path-wide host lock.

A required current-process identity query preserves its platform-reader cause in
`RuntimeProcessIdentityError`; POSIX command output is bounded to4096bytes. A
failed query of another owner's identity still yields unknown-live when that
process is alive, and never grants takeover on the strength of a failed query.

File logging uses one asynchronous Pino destination per process generation. The
existing lifecycle mutex serializes initialization, flush and close; cached
loggers resolve the current generation. A completed file flush joins writes
already in flight through the file destination's callback before readers or
support-bundle export rely on its bytes. Optional stderr fan-out is diagnostic
output, not the authority for file completion. With no open file destination
there is no file flush obligation. Log records remain asynchronous; the one-byte
minimum buffer threshold enables the library's drain-and-sync completion
contract without delaying a nonempty JSON record for batching.

## CLI run completion and error transport

`run` owns one submitted input Message identity. It opens the project event stream and
observes `server.connected` before submitting that Message. Only `idle` or `terminal`
for that exact Session and input Message settles the event reader; an intermediate
`step_finish`, a peer occurrence, or a heartbeat cannot complete the command. Normal
standalone replies settle idle; Task/Mission lifecycle reducers remain unchanged.
The reader cancels its owned connection before releasing its stream lock. The SDK's
generated event iterator observes the cancellation Promise immediately and joins it
before releasing the reader lock. An aborted body can reject cancellation; that
cleanup result must remain owned by the iterator instead of becoming an unhandled
process rejection. The SDK build applies this ownership correction to its pinned
generator template, so regeneration preserves the same runtime contract. The command
also joins its HTTP request, so full output and reply failures precede process exit.
Local bootstrap settles its own runtime; attached execution releases only client resources.

`--format json` emits one JSONL error on input, configuration, HTTP, stream or Provider
failure and exits 1; a successful run exits 0. Named errors retain their names/data,
HTTP errors include their operation and status code, and an allocated Session ID stays
on the envelope. A Session-only error event is not authority for another input's outcome;
the exact request/reply and matching lifecycle supply that outcome. Text mode renders
the same diagnostic. The existing run inactivity setting defaults to 300000 ms (0
explicitly disables it), bounds silent initialization and remains active until both
request and stream settle. Real current-Session message/part/tool progress renews it;
server heartbeats and other Sessions do not. The permission hydration request shares
the command's cancellation signal. Explicit agent IDs are validated without loading a
client-side Instance; configured agent availability and permissions remain server-owned.

Configuration mutation admission uses one ownership order shared with Skill readers
and recovery: durable Skill catalog owner, Skill reference owner, conversation
reference owner, Config generation writer, then config-file writer. Both Skill
reference primitives first enter the existing recovery-capable catalog owner. A
projection can therefore finish its Config read before a concurrent writer excludes
readers, and a published-but-unconfigured replacement can re-enter a global Config
write under the same catalog owner. Project initialization, global/project config
updates and Task/Mission/Session capability reads share this boundary. Reference
admission now waits for catalog recovery as well as its process-local lock; it does
not create a second catalog or skip pending replacement settlement.

Every non-log HTTP request uses the existing diagnostic request scope and its original
request ID, so catalog admission spans can be attributed to capability and catalog
readers as well as configuration writers. The scope wraps the original middleware
operation and preserves its response, error and streaming lifetime; disabled debug
diagnostics execute the same operation directly. Log ingestion retains its recursion
exclusion. Diagnostic spans are observations, not publication or readiness authority.

The Windows test/checker supervisor has one source-keyed published executable.
Cargo output lives in the same cache occurrence's separate build directory.
Preparation copies a completed executable into a private sibling directory,
then publishes that directory; concurrent producers reuse the canonical
publication. Checkers execute only the published path, so later Cargo links
cannot replace an executable held by a running checker. The source-derived
cache location selects build artifacts and does not prove functional correctness;
real process output and physical/output settlement remain the acceptance evidence.
