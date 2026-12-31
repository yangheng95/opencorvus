# Security and Permission Boundaries

## Current authority

1. Operator authorization has three orthogonal modes: `full_access` (shown as **Full access**, the default), `workspace_auto` (shown as **Workspace auto**), and `ask` (shown as **Ask me**). Each permission-bearing invocation reads the current effective `permission_mode` from Config and stamps the active `mode` and `policy_revision` onto that invocation's immutable `requested` ledger row, so switching authorization mode takes effect immediately on active Sessions without rewriting prior audit history; `permission_policy` retains the immutable initial Session policy fact captured on the Session's first permission-bearing invocation. Authorization mode never alters Skill/MCP capability grants or OS sandbox network defaults.
2. Tool installation, agent assignment, Skill enablement, per-message switches, and Session Tool projection are capability controls. They use `CapabilityRules` (`allow | deny`) and are not operator authorization.
3. Every executable built-in, plugin, Skill, Model Context Protocol (MCP), MCP App, Browser, Computer, projected, scheduled, or external provider crosses `withTaskToolInvocation`, which delegates to `PermissionAuthority.authorizeAndExecute` before the physical effect.
4. `Ask me` pauses concrete write, process, network, external-effect, credential-release, or destructive invocations. Ordinary canonical reads inside the exact project and host-owned observation/control-plane operations do not prompt. Reads outside the project become permission-bearing.
5. `Workspace auto` (`workspace_auto`) automatically admits non-destructive workspace-confined file edits (`edit`/`write`/`apply_patch` whose canonical paths stay inside the project) and AST-parsed workspace shell commands (`read_only_safe` on all platforms, and `standard` only when OS kernel filesystem isolation is active — on hosts with `degradedShellOnHost: true` such as Windows `windows-restricted-token` in `workspace-write`, mutating shell commands honestly pause for approval), recording immutable `allowed_once` ledger rows with `actor_id: "workspace-auto-policy"`. Out-of-workspace reads/writes, network, MCP/external effects, destructive operations, raw/unparsed shell commands, and `require_escalated` requests all pause for confirmation. `Full access` bypasses OpenCorvus authorization prompts for every Tool and MCP invocation (except `permission_rules.deny` and single-command escalations subject to explicit restrictions), but never bypasses identity, authentication, canonical-path, stale-runtime, Task ownership, or data-integrity checks.
6. Host-native non-effectful stage Tools use the explicit `internal` provider kind. They still cross the shared persisted Tool invocation wrapper and receive exact project/Session/Message/call/part/Tool authority, but `PermissionAuthority` returns no permission descriptor and therefore never turns an internal collector/read operation into an operator authorization request. Effectful materialized stage Tools retain their projected provider binding and ordinary permission classification.
7. Core Task scheduler factories retain an immutable native Task/Session/Tool origin through exact materialization. Global Core Tools use the canonical built-in effect classification; private `read_task_message` and `read_context` readers use `internal`. Session invocation validates that origin against the current runtime owner before permission authorization. Package and MCP Tools keep their own provider origin even when their names match a Core reader. Native provenance does not bypass Task lineage, exact capability authority, or mutation approval, and is rebuilt from the same Core factory on recovery rather than rewriting recorded permission requests.

The built-in `memory` Tool classifies its declared action: `session_read`,
`project_read` (including scoped recovery evidence), `search`, `get` and `list`
are ordinary observations of the current Session or Project. `write` and
`project_organize` retain local-write authorization; `delete` is destructive.
This distinction uses the built-in provider identity and leaves external Tools
named `memory` under their own provider authorization. Existing recorded requests
retain their original scope and the normal changed-classification recovery rule.

The same built-in action classification treats `schedule.list`,
`schedule.history` and `schedule.list_event` as control-plane observations.
The public Automation list and Fire history retain their service-level scope;
the Event list retains the exact current Project scope. Definition changes and
execution retain their existing effect authorization, including destructive Event
cancellation. External Tools named `schedule` retain their own provider authority.

The built-in `skill` and `mission_skill` Tools are local read-only observations of
mounted Skill metadata, `SKILL.md` instructions, and bundled supporting files, so
`Ask me` does not prompt on each Skill load while explicit `permission_rules.deny`
and `CapabilityRules` remain enforced. External non-builtin Tools named `skill` or
`mission_skill` retain their own provider authorization.

Execution authority is issued from live Session ancestry. A prepared Task worker
can read its input before the worker row is committed, using its verified parent
lineage. A recorded `session.deleted` retires the identity for both pending and
persisted Sessions, including those with retained history. When a built-in Tool
receives execution authority, it checks the Session and current Project against
that authority and rechecks the deletion fact before executing. History and
cleanup operations keep their own access to retained records.

At invocation, `write`, `edit`, `apply_patch` and `bash` resolve the live Session in
the executing Project. File targets and move destinations are checked individually
against that invocation's build directory and sandbox policy. Post-edit diagnostics
use the same configuration. These Tools, `code_intel` and `webfetch` propagate errors
resolving the explicit Session and its effective configuration. A deleted Session
returns `NotFoundError` before the requested operation starts.

The built-in `run_script` Tool operates in two explicit modes governed by `allow_mutations`
(default `false`). When `allow_mutations` is omitted or `false`, `run_script` is classified as an
observation-only built-in (`isWorkspaceReadOnlyBuiltin === true`) matching its isolated QuickJS
WebAssembly read-only sandbox. When `allow_mutations: true` is explicitly passed,
`isWorkspaceReadOnlyBuiltin` returns `false` and `isWorkspaceSerializedBuiltin` returns `true`
(triggering on-demand Git snapshot tracking before execution), while `permissionDescriptor` still
evaluates authorization per leaf bridged call: every bridged host call inside `invokeBridgedTool`
enforces active `executionSurface` visibility (preventing read-only subagents from invoking
mutating tools even with `allow_mutations: true`), crosses `PermissionAuthority.authorizeAndExecute`
and `Sandbox.assertFileWriteAllowed`, and fires `tool.execute.before` / `tool.execute.after` hooks.

The built-in `delegate_agent` Tool classifies its read-only lifecycle inspection and
await operations (`action: "list"` and `action: "wait"`) as local observations of
session-owned child runs, child creation/fork (`"spawn"`), follow-up execution
(`"resume"`), and non-destructive cancellation (`"cancel"`, which stops execution
while preserving worktree and commits) as `external_effect`, and explicit worktree
removal (`"discard"`) as `destructive` (never eligible for reusable `allow_project`
grants), all under strict `child.parentID === ctx.sessionID` parent-child ownership
checks.

The native `builtin:browser-use` (`browser_session`, `browser_observe`, `browser_act`,
`browser_eval`) and `builtin:computer-use` (`computer_session`, `computer_discover`,
`computer_observe`, `computer_act`) Tools execute as first-class `builtin` providers
with action-granular effect classification: `browser_session(tabs | status)`,
`computer_discover`, and `computer_session(status | health)` are observation-only
with no approval prompt; `browser_observe` and read-only navigation/wait/scroll batches
in `browser_act` classify as `network_read`; window/zoom
`computer_observe` classifies as `read_local`; interactive mutations and `browser_eval`
classify as `external_effect` (`browser_eval` always requires agent ownership, uses
invocation-specific `grant_pattern: null`, and invalidates snapshots). Opening a browser scopes the reusable grant to the effective
`mode`, including the configured mode when omitted. Later session mutations bind
to the existing `session_id` (`attach_tab` uses invocation-specific `grant_pattern: null`). Only isolated sessions allow storage import or export.
`computer_session(escalate_desktop)` and foreground/desktop/escalated `computer_act`
(`bring_to_front`, `launch_app`, `set_window_frame`, `clipboard_read`, `clipboard_write`) return
`grant_pattern: null`. `browser_session(storage_op: "export")` and `browser_act(upload)`
classify as `credential_release`, `browser_act(download)` as `write_local`, and
`computer_act(close_app)` as `destructive` (`grant_pattern: null`). Historical
`permission_ledger` rows recorded with `provider_kind: "browser" | "computer"` remain
valid and readable without migration.

The Real Browser extension uses the local listener. Pairing authenticates the
first WebSocket message within five seconds. The worker receives a single-use
header through its private request channel. The status response contains tab
metadata. Only the explicit pairing response and preconfigured download disclose
the pairing secret over HTTP. Both responses require local access and disable
caching. Rotation and uninstall revoke the connection. The extension toolbar
can pause control and detach debuggers independently of the host.

## Exact scope and decisions

The invocation descriptor binds provider kind and identity, provider/config digest, Tool identity, effect class, redacted normalized arguments, an exact argument hash, and a scope-schema version (`scopeVersion: "3"` for new requests, preserving full validation of historical `v2` ledger rows with zero schema migration). Any material change produces a new exact `fingerprint` (`sha256(scope)`) for `allow_once`, `deny`, `attempt_id`, and exact continuation recovery.

Alongside the exact `resource` and `fingerprint`, `v3` scopes compute a normalized reusable capability pattern (`grant_pattern` and `grant_key`) used by `allow_task` and `allow_project` grants:

- workspace `edit` / `write` / `apply_patch`: `filesystem_workspace` (workspace root);
- external `read` / `glob` / `search_code` / `list`: `filesystem_path` (canonical target path, allowing pagination/offset reuse);
  For `read`, the attachment URL and shorthand resolve through the same project store as
  execution. A project-local blob is an ordinary project read. Foreign attachments still
  require authorization against the physical target. Deny rules cover the submitted
  locator and resolved file, including batch reads within the project.
- parsed `bash` (`parse_mode: "ast"`): `shell_prefix` (`working_directory` + `BashArity.prefix`, plus `sandbox_escalated: true` when `sandbox_permissions: "require_escalated"` is requested so escalated approvals never collide with ordinary sandboxed command grants); unparseable commands degrade safely to `parse_mode: "raw"` instead of throwing on `tree-sitter-bash` parse errors;
- built-in `webfetch`: `network_origin` (normalized `origin`);
- non-destructive external/provider tools: `tool_operation` / `tool_action` / `provider_tool`;
- `destructive`, `credential_release`, and `parse_mode: "raw"` shell invocations set `grant_pattern: null` and never create reusable grants (only `allow_once` / `deny`).

`activeGrant` pushes SQL index filters onto `permission_ledger` before validating candidate grant chains, avoiding full-project table scans.

Local operations use a filesystem descriptor only when their invocation identifies
actual canonical filesystem paths. Operations with structured resources, including
Artifact Snapshot files and an optional immutable source commit, use the common
provider descriptor with the operation and complete redacted arguments. Nested
snapshot paths are relative to their declared source, not an inferred current
worker directory. Empty filesystem path lists cannot describe these resources.
Effect classification and reusable grant eligibility remain independent of this
presentation. Existing immutable requests retain their original scope.

`Ask me` can offer:

- `allow_once`: the exact invocation;
- `allow_task`: the `v3` typed capability pattern (`grant_key`) within the owning Task (or exact scope for historical `v2` rows);
- `allow_project`: the `v3` typed capability pattern (`grant_key`) within the project, only for canonical built-in local reads, workspace edits, and a normalized built-in `webfetch` origin (never for `destructive`, `credential_release`, or `raw` shell);
- `deny`: the exact request.

Destructive, credential-release, and general external-effect operations cannot receive project-wide grants. Revocation and expiry resolve the grant through its original request in the active Project. A missing or foreign grant returns `NotFoundError`. The first terminal fact prevents later use. Repeated termination preserves the original event, actor, and reason, including after restart. Project deletion appends an `expired` fact for every still-active project-wide grant inside the same fenced database transaction that deletes the Project row. A same-path Project occurrence may reuse durable Project identity, but it cannot inherit reusable authorization across that explicit deletion boundary.

## Durable ledger and recovery

`permission_policy` records the immutable initial Session policy fact captured at its first permission-bearing invocation. `permission_ledger` is the append-only single source of truth for requests (each retaining the immutable live mode and policy revision active when requested), decisions, grant creation/use/revocation, Full-access / static-rule inline admission, execution starts, terminal outcomes, and unknown outcomes. Unique decision, execution-start, and outcome slots enforce compare-and-set settlement and at-most-once execution admission. Every winning decision settlement (both slow-path decision-slot commits and fast-path inline admits/denies) atomically appends a matching `permission_decision` event into `session_event` within the same immediate transaction whenever the owning Session row is still active (not deleted), keeping `SessionEventLog` and `HarnessPort` event streams aligned with `permission_ledger`.

For permission-bearing calls, the execution path depends on the decision, protocol and prior request facts
in `permission/authority-execution.ts`.

- **Inline fast path.** An automatic decision is eligible outside
  `exactContinuation` when the resource protocol differs from `COMPUTER_PROTOCOL`,
  the provider kind is neither `mcp` nor `mcp_app`, and the invocation does
  not require an MCP execution context. For a fresh request, one
  `Database.immediateTransaction` records `requested`, the decision and any
  automatic reply publication. A denial ends the invocation. An
  `allowed_once` decision also receives a `stale` retirement linked to that
  decision before the tool runs directly. This path skips the effect lease,
  execution-start and outcome rows, and durable result storage.
- **Repeatable local observation.** An existing request may run inline again
  only for `read_local` with a current automatic `allowed_once` decision,
  recorded `allow_once` authority, no execution start and a retirement whose
  `source_event_id` matches that authority's identifier.
- **Durable slow path.** Other existing requests, exact continuations, computer
  protocol calls, MCP and MCP App calls, invocations requiring an MCP execution
  context, and calls requiring approval or a saved grant go through `authorize`.
  A fresh authorized execution acquires an `engine_control_activation_lease`
  with target `effect` and appends `execution_started` in the same transaction.
  A caller joining an existing start can replay a successful result from
  `permission_execution_result`. Recovery distinguishes `execution_succeeded`,
  `execution_failed` and `outcome_unknown`.

Both paths use the same decision order. A matching deny rule wins in every mode. An escalation requiring approval stays on the approval path. Full access already authorizes the call, so a matching allow rule does not issue a second approval receipt. In the remaining modes an applicable allow rule can supply the decision, followed by the workspace policy for eligible operations without a matching rule.

When a rule or reusable grant settles an already pending request, the committed decision releases the original waiters in the owning Session directory just as an operator reply does. Contending callers wait for the same attempt's durable outcome within the existing settlement deadline. A timeout leaves the executor in control. An ordinary invocation cannot take over a running effect. Only a recoverable protocol task can transfer ownership. A fresh automatic decision has no earlier waiters to release.

An inline admission consumes its invocation identity when the decision and retirement commit. A repeat of a retired invocation without a durable start returns `StaleContinuationError`, including after a policy change or restart. Only an admitted `read_local` observation may run again under a current inline permission. A new invocation has its own call identity. An inline audit row establishes admission and cannot establish the effect's final outcome.

Before publishing a new request for human approval, the authority runs synchronous `PermissionRequest` hooks outside the database transaction. A blocking decision commits the request and its invocation-scoped denial together, with the hook reason, a `permission_decision` event and an automatic `Replied` receipt. An undecided request becomes visible only after this check. Already recorded requests, automatic policy decisions and valid saved grants retain their own authority. Asynchronous hooks observe the request and cannot decide it.

Cross-process approved continuation recovery lives outside `session/loop.ts` in the domain-agnostic `session/permission-continuation.ts` runner paired with domain-owned `agent/projected-permission-runtime.ts` reconstruction (`SessionLoop.resumePermissionContinuation` delegates directly to it).

The single `permission/ledger-facts` reader qualifies the complete requested owner, explicit
source-grant request graph, decision and deterministic attempt/result contract in one read
transaction or nested savepoint. Startup validates the whole retained graph in its physical
transaction. Missing owners, conflicting slots, unsupported scope material and inconsistent
execution/result pairs are typed integrity errors, including retained deleted-Project history.
An explicitly present `metadata.choices` is validated as recorded; only an absent field derives
the current choices from the immutable scope and owner.

Saved-grant capture, eligibility, decision-slot compare-and-set and winning Replied outbox share
one immediate transaction. New `grant_used` owns its request's decision slot and
`saved-grant-policy` actor. Only the targeted slot conflict reads the real winner; unrelated
SQL errors propagate. Version2 appends private `grant_decision_indexed` facts for qualified
historical slotless captures. The locator uses actual migration time and points at the original
grant_used; the original capture supplies authorization, response time and execution source.
Its automatic-reply provenance comes from that capture, not an inferred actor or UI title.

The canonical `requested` row is the only owner of the complete Project, Session, Message, Tool-call, provider, scope, and fingerprint identity; later rows are deltas keyed by `request_id`. The entire ledger chain outlives mutable Project and Session retention, so `permission_ledger.project_id` is not a cascading foreign key. Project-scoped history and grant readers select through the canonical owner in Structured Query Language (SQL) before reconstructing a request. Startup follows the shared versioned migration contract in [Data architecture](02-data.md). The current version-1 baseline includes this retention shape; later revisions must preserve the complete ledger graph through declared migrations before business access. Missing request owners cannot be fabricated. Failed upgrades roll back and retain a pre-upgrade backup; only current-format readers run after successful validation. Unversioned pre-baseline databases require separately authorized baseline maintenance.

The ledger stores redacted scope plus hashes; it must not store tokens, cookies, passwords, authorization headers, OAuth secrets, secret environment values, or complete sensitive content.

Pending permission lists are scoped to the active Project. The ledger reader selects the owning Project before it qualifies requests, with Task and Session filters narrowing that scope. The HTTP permission list and its command-line and channel consumers use this same selection. Permission replies through the HTTP route always enter the owning Session's HarnessPort. Request lookup for that route, the port and stale settlement returns `NotFoundError` for unknown or other-Project requests. The port also checks the Session identity within the Project. Message retirement takes its Project from the persisted Session owner, including during imports.

Pending requests whose Message remains unfinished survive process release and project restart. A later client can settle the same durable request. New execution admission commits the exact attempt's `execution_started` and effect lease in one immediate writer transaction. The lease owner is the original runtime process occurrence, whose physical liveness reference remains held through execution, serialization, result settlement or explicit MCP handback.

Recovery selects starts through their canonical requested Project owner. It observes the original physical receipt outside the writer, then rechecks the same start, lease, owner, latest immutable lease grant, MCP task and terminal winner in one immediate transaction. Only proven physical death admits `outcome_unknown` for an ordinary unfinished attempt. A live or unproven owner retains its original facts; natural lease expiry is not proof of process death. Dead expired leases retain their original expiry, while a still-valid dead lease is released with its unknown outcome. Missing or opaque physical evidence remains explicitly unproven. The same attempt is not blindly replayed.

Only the owning Project can reconcile an unknown execution. One write transaction locates its original outcome, validates the request and returns the first persisted reconciliation or records one. The audit receipt links to the unknown outcome. The original outcome slot remains authoritative for replay because a human report cannot reconstruct the Tool result. A failed execution records its diagnostic with provider credential and inline payload redaction. A waiter or replay sees the attempt identity and the recorded reason when available, applying the same redaction to historical text.

MCP continuation retains its exact attempt and server task identity. A new task and a resumed task share one interruptible polling and result path. A completed status permits reading the result and does not by itself settle the local execution. An interrupted read can resume with the same task identifier. After delivery, the declared output schema is checked before the result can be committed. Validation and subsequent processing failures are terminal for that attempt. A lease expiry earlier than that same lease's latest immutable grant proves an explicit handback; equal expiry only proves the original deadline. A confirmed handback or physical death admits the existing remote-task continuation, with the normal result writer retaining its unexpired execution fence. Concurrent retries wait for a committed result or the right to resume this same task. Lease release wakes local waiters, and bounded rechecks detect changes by other processes. Only one claimant can resume. Protocol status writes check the exact execution lease and the callback lifetime. The ledger stores the initial task and each distinct change in its full state, including progress messages or polling hints. Repeated identical observations keep the existing record. A cancelled retry stops waiting with its caller's original cancellation reason. The signal belongs to that caller and never changes the stored request identity or terminates the shared protocol task. Session deletion waits solely for a terminal outcome and keeps its own deadline. Engine interaction rows remain presentation projections that reference the ledger request rather than a second approval authority.

A paired `execution_succeeded` and durable execution result remain authoritative after the
continuation is retired, including Full access. Tool completion and interruption recovery use
one reader for the exact accepted Project/Session/Message/call/Tool identity and deterministic
attempt. Missing success/result pairs or multiple successful attempts are integrity faults.
Recovery materializes the original result and atomically commits its Tool outcome, display
and Sources through the Session writer; it never executes the effect again. The assistant's
interrupted state remains truthful. See [Tool result persistence](02-data.md).

Request-owner admission uses one immediate transaction for identity validation and the first
`requested` fact, including replay after a decision. Readers count distinct request identities;
repeated observations in the retained ledger do not imply additional successful executions.
The same transaction returns the canonical Request to authorization and execution. Its
`timeCreated` is the immutable requested-row timestamp; live Asked events, pending snapshots,
execution contexts and same-request replays use that time and one interaction order key.

Permission reply, startup scanning and asynchronous Tool completion share physical Prompt
admission. A live local or peer owner keeps its authority. The admitted recovery drains the
same Message's approved invocations, bounds each fault to one attempt, and rechecks durable
approvals after release so a decision arriving during release remains actionable. The exact
permission context ends before a subsequent model Turn begins.

Message completion reads every accepted Tool outcome and the current Prompt generation in
one writer transaction. Pending Tools keep the Message open. Park/handoff control is derived
from the whole Message; abandoned Provider activity retains its actual interruption. Successful
requests remain discoverable until Message completion is durable, then the canonical retirement
writer closes them. A process cut after the Tool result therefore still has a startup entry.
Normal assistant completion, silent writes, bundles, atomic imports and identical immutable
completion replay enter that same retirement writer from the canonical Message-row writer.
It reads the exact persisted Message and Session Project, not the ambient Project. Retirement
and Message publication belong to the original synchronous transaction; a retirement write
error rolls back this Message write and its outbox while preserving any earlier committed
Tool result. A compound Part or completion-callback failure also rolls back the outer write.
Recovery retains the same writer for historical completed Messages. Retirement failures are
propagated; if an original stale-continuation or superseded-activation error also occurs,
an AggregateError retains both causes. Per-request recovery remains isolated and reports
retirement only from the actual ledger, with an explicitly unknown diagnostic read on failure.
Mission interruption uses its existing process-recovery owner, frontier and wake protocol before
retiring the original Tool request; generic Prompt acquisition cannot consume Mission's dead-owner
evidence. This adds no permission queue, schema migration or second Mission recovery protocol.

The same canonical writer settles an undecided request when its exact assistant Message is
completed and its matching Tool has a persisted outcome. A validated cancellation origin
produces `cancelled`; another persisted conclusion produces `stale`. The winning decision
slot and Terminated outbox commit with the Message, using the Session's actual Project and
directory even during a foreign-ambient import. Existing approvals retain their original
decision and separate continuation retirement. Instance waiters consume the canonical
Terminated occurrence after checking its ledger identity and status. Startup repairs historical
undecided terminal Messages through this writer, isolates each Message's retirement failure,
then continues ordinary approved recovery. Open Messages retain their actionable requests.

## Transport contract

The Overlay, Agent Client Protocol (ACP), command-line interface, channel runtime, protocol mirror, server routes, and generated Software Development Kit share the same request identity and decisions. Presentation adapters may translate labels, but they cannot invent approval scopes or settle outside the canonical reply/revoke APIs.

Standalone Session hydration and ordered connection snapshots carry mandatory
`pendingPermissions` arrays from that ledger. Exact durable Project and Session lineage admit
non-Task children; Task requests retain their existing Board interaction owner. Asked payloads
keep the original Request fields, including its summary, before entering the same adapter.
Live and queued pending projections re-read the exact canonical request at emission. This
includes Session late Asked, ACP queue head, command-line notices and Channel SDK lookups.
The run command subscribes before hydrating outstanding decisions. It submits the next
prompt or command after the requests already pending at attachment settle. Denial or
termination settles its own request. For approval, the matching tool outcome or completed
assistant is the execution boundary. Live requests during the new turn retain their
normal delivery path. The same disconnect and inactivity handling applies during attachment.
Settled disappearance does not imply an approval. Channel reply confirmation uses the actual
returned Task interaction decision and status rather than the attempted command. Task Asked
materialization and Replied delivery may each invalidate a projection; both reference one
canonical result, and the transport invalidation does not admit another execution.
A real cancelled or stale decision winner publishes `permission.terminated` with its Project,
Session, request and ledger-event identity in the same transaction and owned outbox. It is
not an operator reply. Task invalidation validates that fact and its Interaction projection
before using the existing ephemeral protocol event; it creates no second terminal authority.

Task history sets `response.auto_reply` for a saved-grant capture or a matching automatic
reply publication for the owning Project, Session, request, decision and actor. An actor name
alone cannot establish this provenance. The ledger remains the sole decision authority.

Task Permission history retains the canonical `rejected`/`deny` execution decision.
When its decision-slot winner is `cancelled` or `stale`, that same read projection
also exposes `response.termination` with the winner's `status`, `ledgerEventID`
and original nullable `reason`. Current-language history labels distinguish that
termination from an actual denied decision. A later slotless `stale` retirement
does not replace an earlier approval or produce termination metadata for it.
The projection applies to retained history without rewriting ledger facts or
changing response order, resolution time, execution authority or storage schema.

A Task stop waits for physical prompts, root ingress and Task activations
to settle. It then cancels pending questions and Permission requests for
the owned Sessions before emitting `task.stop.settled` for that stop wave.
`PermissionAuthority.cancelPendingForSessions` selects requests with an open
decision slot. A winning `cancelled` decision and its `Terminated` publication
commit together. Before delivering that publication, the caller wakes the
exact local request waiters and uses the returned count for orphan recovery.
This preserves the original handoff when a subscriber also observes the
committed cancellation. An approval that wins the race retains execution authority.
Project recovery finds pending stop requests and resumes the same operation
by request event identity.
Process interruption retains undecided requests for recovery while their Message is unfinished;
a graceful cancellation that commits Message and Tool termination settles them as described above.

Deny, cancellation and stale decisions retain the typed `PermissionRejectedError` in the Tool
failure. Rule and hook denials preserve the actual policy reason. Operator attribution applies
to manual replies. A cancellation or stale decision reports its own termination reason.

Denying an invocation persists the denied decision and real Tool error. That error enters the
next streamed model request through the existing Tool-result projection, so the model chooses
a permissible next action or a final reply. The former `continue_loop_on_deny` configuration
and host stop branch are removed. This does not approve or replay the denied effect. Prompt
cancellation retains its exact owner and AbortSignal; real control results, failure, compaction
and completed-reply admission keep their existing contracts. Already completed historical
denial-only turns are not automatically rewritten or repaired by startup recovery.

## Adjacent security boundaries

Repository delivery uses `script/secret-scan.ts` as its credential checker.
Pre-push input retains Git's local and remote object identities, covering the
complete pushed tips and index plus newly introduced or changed file snapshots
throughout the new commit ancestry, including root and merge commits. Identical
path/blob snapshots share one scan within the invocation; different paths and
versions retain their own findings. The default Continuous Integration (CI) invocation reads HEAD and
the index. Extension, size, Gitlink and explicit fixture-line rules apply to
every selected snapshot. Missing objects or invalid hook input fail explicitly.
Git supplies index membership, paths, modes and stages through its staged-file
protocol, and object metadata supplies each immutable blob's size. The size
boundary applies to that content, including text normalized at staging. Git owns
v2/v3/v4, split, sparse, object-format and alternate-index storage interpretation.
Reports contain file, line, rule and description; credential content and
credential-derived prefixes are not diagnostic fields. Earlier remote publication requires
maintainer-coordinated cleanup rather than an automatic history rewrite.

Remote MCP Hypertext Transfer Protocol (HTTP) and Server-Sent Events (SSE)
transports inherit the upstream Software Development Kit (SDK)'s default
`same-origin` redirect policy. Method-preserving redirects within that boundary retain the
original request body and configured headers; a cross-origin redirect returns
the SDK's explicit transport error. The SDK also permits its defined same-host,
default-port HTTP-to-HTTPS upgrade. This boundary belongs to the common transport
dependency alongside credential materialization and OAuth handling. Application
permission approval does not widen it.

- Large Language Model telemetry may record operational metadata; prompt, message, response, and Tool content capture remains disabled without a separate opt-in contract.
- OAuth diagnostics may record server/host/correlation metadata but never authorization URLs, state, code, token values, or pending-state lists.
- Public unknown HTTP errors use a generic body and a request identifier; full diagnostics remain server-side.
- A reply can arrive from any directory of the same Project. Release live waiters in the
  active directory of the persisted owning Session for approvals, denials and retirement.
  Verify Project ownership there and leave inactive directories closed.
- Pending approvals in an active instance share a database change subscription while waiting.
  A peer commit wakes only requests whose decision slot is occupied. The original process
  reads each decision from the permission ledger and retains its physical prompt ownership.
- A no-waiter permission reply commits its real decision and authored outbox before awaiting
  continuation recovery. A subsequent retirement failure follows that public error contract;
  it does not revoke or roll back the already committed operator decision.
- Query metric evaluators remain typed named projections rather than arbitrary Structured Query Language (SQL).
- In Windows read-only mode, the system environment, `bash` tool, permission scope and command runner select native Windows PowerShell before execution. It uses UTF-8 pipes. This keeps low-integrity processes independent of Git Bash's shared MSYS objects. Foreground, background and persistent commands use the supervised process path. A request for an interactive pseudo-terminal without the restricted-token launch support returns `SANDBOX_UNAVAILABLE`.
- **Default Operating System (OS) Sandbox, Honest Enforcement Reporting, Unified `security_preset`, Zero-Egress Network Proxy Lockdown, Host Web-Tool Egress Parity & In-Band Single-Command Escalation (`src/sandbox/index.ts`, `src/tool/bash.ts`, `src/tool/webfetch.ts`, `src/tool/exa-mcp.ts`, `src/permission/authority.ts`, `src/config/config.ts`, `native/process-supervisor/src/main.rs`)**: On Windows, `main.rs` delegates to `windows::main()`. Under `native/process-supervisor/src/windows/`, `protocol.rs` defines sandbox profiles, `spawn.rs` launches processes and `token.rs` creates restricted tokens. `Config.Info` exposes an optional unified `security_preset` (`"read-only" | "auto" | "full-access"`) aligning `permission_mode` (`ask` / `workspace_auto` / `full_access`), `sandbox.mode`, and `sandbox.allow_network` (with explicit per-field overrides taking precedence while preserving sparse source config files). `SandboxPolicy` records `modeSource: "explicit" | "default"` and `networkSource: "explicit" | "default"`, and `Sandbox.describeEnforcement(policy, backend)` projects honest per-surface enforcement (`fileWriteEnforcement`, `shellFilesystemEnforcement`, `networkEnforcement`, `degradedShellOnHost`, `summary`, `warning`) surfaced in `opencorvus sandbox check` (including `--json`). The command reads the target workspace configuration and passes it with the selected preset and any explicit mode or network overrides through `Sandbox.resolvePolicy`. `Sandbox.resolvePolicy` is strictly decoupled from `permission_mode`: when neither `security_preset`, `sandbox.mode`, nor `OPENCORVUS_SANDBOX_MODE` is configured, hosts without a local OS sandbox backend (`none`, including Linux without `bwrap`) run in unisolated `full-access` with `modeSource: "default"` and an explicit diagnostic warning. Hosts with a backend default to `workspace-write` (`modeSource: "default"`, `allowedDomains: []`, with `allowNetwork` defaulting to `false` unless `sandbox.mode === "full-access"`, `security_preset === "full-access"`, or explicit `sandbox.allow_network: true` / `OPENCORVUS_SANDBOX_NETWORK=true` per [05-config.md](05-config.md)): macOS (`seatbelt`) and Linux (`bubblewrap`) apply OS-level workspace write and network isolation, while Windows uses the native Rust `opencorvus-process-supervisor` backend (`windows-restricted-token`): `read-only` mode (both default and explicit, including `security_preset: "read-only"`) spawns child processes via `CreateRestrictedToken(DISABLE_MAX_PRIVILEGE)` + Low Integrity Level (`S-1-16-4096` kernel Mandatory Integrity Control `NO_WRITE_UP`) + `JobObjectBasicUIRestrictions` + `CreateProcessAsUserW` (reporting `shellFilesystemEnforcement: "kernel-read-only"` and `degradedShellOnHost: false`); `workspace-write` (both default and explicit `sandbox.mode: "workspace-write"` / `OPENCORVUS_SANDBOX_MODE=workspace-write` when `require_kernel_isolation` is `false`) runs child shells under `CreateRestrictedToken(DISABLE_MAX_PRIVILEGE)` + `JobObjectBasicUIRestrictions`, enforces application-layer workspace write protection on file tools, validates AST-extracted static shell file-write redirection targets (`fileWriteRedirectTargets` from POSIX `file_redirect` and PowerShell redirections/write cmdlets) against `Sandbox.assertFileWriteAllowed` whenever `degradedShellOnHost: true`, honestly reports `shellFilesystemEnforcement: "unconfined"` and `degradedShellOnHost: true` without mutating user NTFS ACLs, and automatically launches a local zero-allowlist `SandboxNetworkProxy` (`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` returning `403 Forbidden`, with SSRF protection) whenever `!detectedSandboxBackend?.networkIsolation && !sandboxPolicy.allowNetwork`. Opting into `sandbox.require_kernel_isolation: true` (or `OPENCORVUS_SANDBOX_REQUIRE_KERNEL=true`, or requesting an isolated mode on a host with `backend: "none"`, including via `auto` or `read-only`) enforces strict kernel-only fail-closed semantics (`SandboxUnavailableError` / `SANDBOX_UNAVAILABLE` when OS kernel workspace-write isolation is unavailable). Host-resident web tools (`webfetch` — including post-redirect final URLs — and `exaMcpCall` powering `websearch` and `external_code_search`) invoke `Sandbox.assertNetworkUrlAllowed` against the same resolved `SandboxPolicy`, failing closed with `SandboxNetworkDeniedError` (`SANDBOX_NETWORK_DENIED`) whenever explicit sandbox network lockdown or `allowed_domains` policies disallow the target host while keeping default unconfigured sessions usable out of the box. When a single command legitimately requires running outside the OS sandbox or reaching external networks (for example `git commit` writing `.git` or package installation needing network), `bash` accepts `sandbox_permissions: "require_escalated"` with a mandatory non-empty `justification` (forbidden alongside persistent `shell_id`).

For a single built-in Bash escalation, Full access admits the command automatically under
the default workspace sandbox. Ordinary commands keep the normal sandbox. The escalated
command runs on the host with network access. The permission ledger records its original
scope, justification and `full-access-policy` decision. An explicit restrictive mode, the
auto preset's workspace restriction, a network restriction or domain list, required
kernel isolation, protected or denied paths, or a matching ask rule retains separate
approval. Ask me always requires escalation approval. Workspace auto keeps its existing
approval requirement under workspace isolation. Deny rules take precedence, generic
allow rules cannot waive a required escalation review, and only matching escalated
grants can satisfy that review.

- **Dual-Syntax PowerShell & POSIX Shell AST Scope and `execpolicy` Destructive Tier (`src/permission/powershell-ast.ts`, `src/permission/shell-scope.ts`, `src/permission/invocation.ts`)**: `canonicalShellScope` and `shellCommandAnalysis` dispatch by active shell flavor (`detectPersistentShellFlavor`): PowerShell (`pwsh` / `powershell`) commands are parsed via `parsePowerShellCommandAst` (covering single/double quotes, backtick escapes, `@'...'@` / `@"..."@` here-strings, comments, pipelines, `$env:VAR` assignments, `&` / `.` static call operators, subexpressions, and redirections / file-writing cmdlets, conservatively degrading `Invoke-Expression` / `iex` and dynamic variable invocations `& $cmd` to `parse_mode: "raw"`), while POSIX shells use `tree-sitter-bash`. Parsed AST invocations are classified by `classifyShellSafety` into `"read_only_safe" | "standard" | "destructive"`; destructive commands (such as `rm -rf`, `Remove-Item -Recurse -Force`, `git reset --hard`, `git clean -f`, `git push --force`, `git branch -D`, disk/power commands) elevate `bash` `permissionDescriptor` to `effectClass: "destructive"`, enforcing `grant_pattern: null` and `projectGrantEligible: false` (`allow_once` or `deny` only).
