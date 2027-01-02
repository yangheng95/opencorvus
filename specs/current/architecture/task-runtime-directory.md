# Task runtime directory architecture

## Ownership rule

`.opencorvus/.r` is the project-local runtime root. Ownership, rather than storage type, determines its first path segment.

Every Task owns exactly one readable directory:

```text
.opencorvus/.r/tasks/<full-task-id>/
```

All runtime files whose lifecycle is controlled by that Task must be descendants of this directory. A Task Session is the next ownership boundary:

```text
.opencorvus/.r/tasks/<full-task-id>/sessions/<full-session-id>/
```

Its tool output, managed Git worktree, and ownership markers live there. The canonical event body is Task-wide and lives at `trace.jsonl` directly under the Task root; `trace/` holds its index and bounded payload blobs, while the project index maps Session IDs back to the owning Task. Task-wide artifacts (including immutable read materializations), evidence, research, documents, intent, logs, and acceptance state remain direct or named descendants of the Task root.

Frontend Design projects the physical authoring directory and capture binding
from the same primary Task-root path. File tools use that absolute skeleton
directory even inside a Session worktree; capture and structured Artifact
locators remain relative to the declared frontend-design artifact root.
Only the task-bound frontend-design Session uses the skeleton as a file
authoring workspace. The process boundary, sandbox mode and protected paths
still apply. Linked entries cannot redirect writes through this directory.

Git source discovery skips untracked internal runtime paths even in a child
worktree created before the primary ignore rules were committed. A Session
diff cache therefore stays outside source staging and merge readiness checks.
Tracked entries retain their index state and committed runtime files remain
subject to the merge guard.

The preview service and its reachability probes resolve the command directory
like the shell, relative to the current Session directory. The Task process
boundary still applies. Preview evidence belongs to the primary Task root.

## Non-Task namespaces

- `missions/<mission-id>/` contains only Mission-owned durable coordination notes.
- `conversations/<session-id>/` contains ordinary non-Task Conversation runtime output.
- `project/` contains project-wide attachments, caches, indexes, locks, and unscoped worktrees.
- `acceptance/no-task/` contains explicitly taskless acceptance scratch.

Task artifact publishers and recovery workers acquire the same process lock
under `project/locks/artifact-<full-task-id>.lock`. The lock can precede Task
creation and outlive reclamation. Every canonical identifier under `tasks/`
remains eligible for ownership checks, including identifiers ending in
`.artifact-publication.lock`.

A project-wide resource must not be assigned to an arbitrary Task. In particular, the current attachment persistence contract is project-addressed and may be written before a Task exists, so attachments remain under `project/attachments/`. Moving them under Tasks requires a prior persisted ownership-contract change.

## Path authority

`ProjectRuntimePaths` is the sole path constructor. Callers must not reproduce collection names or Task/Session nesting. Full validated IDs are used in ownership roots so diagnostics and manual inspection do not require reverse database lookup.

The former type-first roots (`t`, `s`, `sx`, `b`, `m`, `w`, `o`, `c`, `l`, `a`) are invalid runtime layouts. Project initialization fails closed when any are present; there is no fallback reader or dual writer.

Ordinary directory resolution is observational. If more than one durable
`project` row names the same physical worktree, `Project.fromDirectory`
returns `ProjectDuplicateWorktreeIdentityError` before writing a marker or a
domain row. Lookup never chooses a winner and never migrates data.

For an exactly registered logical worktree, initial discovery checks the current
physical registry for duplicates and uses that same durable row only as the
candidate whose registration admission must be acquired. A changed registry
owner fails explicitly. This candidate cannot authorize a commit: complete
current Git top-level/common-directory discovery, physical occurrence and
registry revalidation still run under the original durable admission and must
agree before publication. A previously unregistered directory first discovers
Git identity to determine its admission boundaries, then repeats it under
admission. Registered sandbox resolution retains its existing owner contract.
Windows reads both Git paths in one
`rev-parse` invocation and validates its two-line result; its directory names
exclude line-control characters. POSIX reads each scalar independently and removes
only Git's own final LF so path whitespace and embedded newlines remain intact.
Windows asynchronous executable discovery performs the ordered filesystem probes
in a reusable worker. Each request carries the calling environment's current
`PATH` and `PATHEXT`. Concurrent requests retain independent results, and file
locations are rediscovered on every request. Each lookup resolves candidates
against the host working directory at submission, including while the worker
is starting. An idle worker does not keep the host alive. Worker loss rejects
its outstanding lookups. Process launch and settlement remain the responsibility
of the existing supervisor.
All admitted reads settle before an error returns. Unavailable or failed Git commands or invalid
path output return `ProjectGitDiscoveryError` (HTTP 400), rather than guessed
directory metadata. Process execution failures retain their original cause.
Discovery with a local `.git` bounds Git's automatic search at the parent
directory through `GIT_CEILING_DIRECTORIES`. A damaged child repository therefore
reports its own error while retaining Git's ordinary ownership checks.

Ordinary Instance cache creation owns or joins the existing directory registration
batch before publishing its pending Project discovery. That queue remains owned
until the original discovery settles, so another batch owner cannot join a cached
Promise whose discovery is parked behind its own queue. Ready cache reads retain
their existing path. Normal provision and identity-only provision use the same
factory; cancelled serving consumers retain their original abort boundary without
cancelling shared discovery. An explicitly inherited durable registration for the
exact physical directory continues through the original token, occurrence and
generation checks. This boundary adds no lock, cache or durable fact.

`Instance.withRetainedProjectIdentities` gives a multi-stage operation one
explicit resource lifetime over its declared directories. Existing cache entries
are synchronously reserved with the original non-serving leases; identity-only
provision retains a newly observed entry before awaiting discovery. The scope
does not initialize untouched directories, own an exclusive turn or store
configuration values. Nested scopes share the outer lifetime, while
`runOutsideInstanceContext` clears it for independent work. On success or error,
all acquired leases settle and their references are released. The original
serving, explicit teardown and durable directory-authority contracts remain
authoritative.

Historical duplicate rows are repaired only by the explicit
`opencorvus db converge-project-identities <worktree> <canonical-project-id>
--force` authority. That operation disposes live Instances, validates one
reviewed canonical occurrence, and atomically rewrites the statically
enumerated domain tables that own a `project_id` column. It merges sandbox and
Project metadata ownership, deletes duplicate Project rows, and returns an
exact per-table receipt. Compound-key, directory-authority, embedded identity,
or immutable Artifact conflicts fail the transaction; runtime schema discovery
never expands the mutation surface.

The physical-location predicate has one comparison implementation: normalized
path, then fresh exact bigint device/inode identity. When either identity is
unknown (including an unavailable inode), it compares resolved physical paths.
An available pair of exact identities determines the result directly; it does
not require an additional path projection. Necessary filesystem observations
map only ENOENT/ENOTDIR to unknown and propagate other original I/O errors. A complete
registry lookup creates one lazy target observation for that scan while checking
every row. Each public comparison and each initial/admitted discovery creates
fresh observations; they are not retained across admission, requests or Instances.
The predicate does not retain a second path or identity authority.

The repair process must hold the exact cross-process Runtime Server ownership
for the database. Mutable foreign-key owners use explicit domain mappings;
append-only permission evidence, durable publication outbox rows, immutable
Task process bindings, and an attachment-store authority owned by a duplicate
Project are preservation conflicts, never rewritten in place.

## Lifecycle consequences

Instance preparation and refresh retain their existing tracked lease throughout
catalog admission and accepted child work. Their executing lifecycle context opens
inside the actual entry turn, after catalog recovery. Teardown parks distinguish
draining from entered cleanup. The original identity/active readers can finish a
current catalog owner's dependency during drain with no exclusive turn; they still
recheck exact entry, Project/process/global admission and health. Ordinary provide
remains behind teardown. Cleanup begins only after serving drains and its entry-turn
recheck succeeds. The catalog owner is observed from the original durable subject
lease; nested accepted callbacks settle before release, and retired descendants do
not introduce a second owner or resource authority. Task/Mission/Session initialization
and restart share this same Instance mechanism.

An existing registered directory can gain a standalone Git repository during
a serving request. When the physical directory, registered Project, repository
root and local common directory still match, peers can finish outstanding
interactions under that same occurrence. Exclusive capability refresh waits
for other serving leases to finish. A successful in-place Git upgrade records
the current repository observation so the next request observes the refreshed
owner. Replacing a directory or an existing repository still requires teardown.

Engine Git checkpoint commands retain one frozen repository authority. Their
single explicit argument encoding uses `-C <dirname(git_dir)>`,
`--git-dir=<basename(git_dir)>` and `--work-tree=<workspace>`. The host process
working directory remains the original workspace, as do pathspec, index-read and
repository locking contracts. Checkpoints assemble a temporary index and retain
private object refs; user HEAD and index publication are separate explicit effects.
This addresses Git for Windows' explicit-directory string
limit without repository rediscovery, a retry path or a shorter workspace.
It does not remove the native Windows process-current-directory boundary;
the 404 record preserves the separate ASCII long-directory CreateProcessW 267
failure and the wider-platform limits still requiring acceptance.

- Ordinary Project deletion owns only the `.opencorvus/.r` runtime root below every exact registered directory in its fenced `[worktree, ...sandboxes]` snapshot. It never quarantines or recursively deletes the user-authored `.opencorvus` configuration root. An anonymous carrying Project is the sole case whose dedicated Project root is deleted as one target. The durable Project-deletion manifest freezes the complete generation, kind, registered logical/physical directory identities, ordered runtime targets, and each target's device/inode/birth occurrence before the first rename; duplicate or overlapping physical authorities fail before quarantine, and rollback restores staged targets in reverse order.
- On Windows, an open directory or descendant file can briefly block quarantine. Before each bounded retry of the same durable no-replace rename, deletion checks the registered physical roots, previously staged targets, remaining original sources and vacant destinations. It also verifies the Project registration fence and every directory admission. Any failed check stops the retry and returns control to normal reconciliation and rollback.
- The same operation acquires one durable directory-mutation admission for every target before its first namespace mutation. A rename or durability-sync error is reconciled by rereading the exact source/quarantine occurrence, never by treating `ENOENT` alone as success. If rollback cannot restore the exact occurrence, the active manifest, directory admissions and Project maintenance fence remain together; startup validates the complete registered-directory snapshot and releases them only after exact recovery. A committed cleanup retains the same admissions until every quarantine and credential residue settles.
- Cleanup manifest v6 records device, inode and birthtimeNs as exact decimal strings from bigint filesystem metadata. A previous numeric active manifest yields ProjectDeletionCleanupFormatError; recovery retains its operation ID, original manifest and maintenance authority. The admission projection reads only Project ownership and never grants mutation authority. A completed v5 receipt is retained as inert history after validating its immutable database/operation/Project envelope and exact completed path; its targets are never interpreted or mutated. Unknown formats and invalid envelopes remain explicit errors. Lost identity bits cannot be reconstructed from the current path. Upgrading unfinished parent Project deletion or Workspace operations remains unsupported, including a terminal child whose parent Project is still present; completing that child alone is insufficient. Reconcile the entire old parent operation before upgrading, or retain the explicit recovery barrier for operator handling. This change provides no automatic active-record migration.
- Multi-root admission is all-or-released before the first namespace mutation: if a later target is temporarily owned, every earlier token is settled and the unused manifest/fence are retired so an in-process retry can proceed. Once deletion commits, recursive cleanup first proves that each present quarantine is still the manifest's recorded occurrence; a replacement at the same path is preserved with the manifest and admissions for explicit recovery.
- Project-driven Task settlement uses the same Build-observation cleanup owner as explicit Task deletion. Every retained or pending observation ref must reach its durable complete receipt before the Project row or Task rows can be deleted; a Git cleanup failure leaves the Project aggregate intact, and retry resumes the same observation owner rather than skipping it through the Project-deletion admission. A new observation owner enters through an immediate transaction which rejects an active Project maintenance fence. The Project terminal transaction then revalidates the exact Task set and proves every cleanup owner complete before cascade, so no owner can enter between the settlement snapshot and aggregate deletion.
- Managed-sandbox Task admission holds one durable Project-directory registration generation and its device/inode/birth-time occurrence from exact physical discovery through Project sandbox publication and Task process-binding commit; primary Tasks remain under Project/Instance authority and continue during unrelated child reclamation. Public removal and reset acquire the conflicting reclamation generation before any Git or filesystem effect. Their operation identity has an indexed immutable Project scope. A new durable Session/Task owner transaction uses that index to reject only a reclamation whose physical namespace contains the requested owner directory; reclaiming one child does not freeze its parent or a sibling directory, while a stored dangling sandbox alias still resolves to the retained Project operation. They preserve every persisted Session directory, Task process binding and durable Task marker; only an exact ownerless proof and a final same-occurrence check may proceed. Reset freezes the registered branch and resolved commit into its operation identity. Removal freezes the exact sandbox authority plus every matched alias occurrence before the effect, moves an alias without replacement to a deterministic quarantine, validates the frozen occurrence there, and synchronously proves target/alias/quarantine absence in the same writer transaction that releases sandbox authority and directory generation. A partial external effect returns the public typed operation error while retaining the generation; missing-path replay keeps using that immutable snapshot, and any target, alias or quarantine replacement preserves the retained generation instead of being adopted or deleted. A different reset intent receives the public ownership/error contract.
- Task inspection and deletion can operate on one physical ownership root.
- TaskArtifact recovery enumerates `tasks/` and removes only the unreachable Task's `artifacts/` subtree, preserving other forensic Task state.
- Managed worktree discovery recognizes both Task Session worktrees and explicitly unscoped project worktrees.
- Worktree ownership observation traverses only `tasks/<task>/sessions/<session>/ownership/worktrees`; it never enters Artifact, trace, or materialization subtrees. The `tasks/` root may be confirmed absent, but a previously listed nested authority that disappears or becomes unreadable makes the snapshot unobservable.
- A destructive ownerless proof requires a complete snapshot. Invalid marker JSON or schema, an unreadable marker, an uncertain path identity, and filesystem errors other than confirmed `ENOENT` preserve the directory and return a typed ownership-observation failure. Public failures expose only stable operation, code, scope, and message; internal paths and causes remain diagnostic data.
- Marker identity is strict: canonical Task and Session IDs in the path and payload must agree, `cwd` is absolute, `ownerPid` is positive, `createdAt` is finite and non-negative, and `kind` is `worktree`. Dedicated `.ownership.json` files are the only marker inputs.
- Process observation is three-state. `ESRCH` proves a dead process, `EPERM` proves a live process, and every other probe failure is unobservable. A dead process still owns the Worktree while its Task is active; only a missing or terminal Task makes that exact marker releasable.
- Exact Session, Task, or directory release may remove already observed matching markers while preserving unrelated invalid or unobservable authority in its structured receipt. It never rescans or converts partial observation into ownerlessness.
- The final deletion gate compares target, primary Worktree, Git registry entries, active execution bindings, and Project sandbox bindings through the same strict physical identity. Durable sandbox membership remains ownership even when its directory is unavailable. An ordinary proof cannot ignore it; the existing explicit removal occurrence may authorize releasing that exact sandbox binding, and no discovery/observation path may do so.
- Project discovery may add the exact sandbox resolved for the current request, but it never filters, rewrites, or removes an existing durable sandbox registration from reachability observations. Confirmed physical absence and observation failure both preserve membership; only explicit sandbox release mutates ownership downward.
- Garbage collection reconciles ownership per Project before applying candidates. Reconciliation uncertainty preserves every candidate for that Project, and every candidate settles as an exact removal or preservation receipt rather than a counter-only result.
