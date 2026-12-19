# Routine and on-demand capability runtime

This chapter is the current authority for model-visible capability discovery,
occurrence Harness projection, exact Tool reveal, and reconstruction. Tool,
Skill, Mission Skill, Model Context Protocol (MCP), Expert Squad, and dispatch
stage owners keep their specialized lifecycles; they share typed references,
Catalog publication, Harness grants, and one reveal protocol rather than one
universal executable interface.

## Authority layers

1. Each specialized owner publishes immutable, non-secret descriptors and an
   owner revision into `capability/catalog.ts`.
2. `HarnessGrantSet` is pre-materialization authority. It contains one canonical
   list of `{ ref, access, descendant_scope? }` grants and no per-kind arrays.
3. Each Provider step derives the live in-memory `LiveCapabilityCatalog`
   directly from `RuntimeCapabilityCatalog.snapshot(...)`, current effective
   configuration, active role grants, and Host/MCP inventories — with zero
   per-turn `capability-catalog.json` disk attachment writes, zero user
   `TextPart.metadata` binding mutations, and zero `StaleCatalogOccurrenceError`
   lockouts when configuration, Skills, or MCP servers are edited or hot-reloaded.
   Only executable `tool` and `mcp_tool` references contribute tool names
   to the catalog context. Skill and server grants keep their own identities.
   `HarnessProjection` binds the live `catalog_revision` in memory. The
   resolver exposes that step's catalog alongside its routine tools so
   permission checks and test callers inspect the same projection.
4. Revision zero exposes authorized routine tools directly, including the
   production `skill` loader whenever granted to that Conversation or Task
   identity. A name in the input and a prior search are not prerequisites. The
   loader ref and normalized definition are part of the immutable permanent base
   and payload accounting; loading the Skill content remains an ordinary model
   Tool call. For Task workers and schedulers, their granted platform Registry
   and runtime-projected tools form the routine base; the specialized Skill
   loaders retain exact selection. `capability/routine-tools.ts` intersects those
   grants with model projection, permissions, runtime profile
   (`resolveRuntimeProfile().id`), and Message switches. Interactive primary
   conversations (`coding`, `chat`, `work`) declare their Revision-0 routine
   core sets directly on `AgentRoleContract` / `AgentProfile.toolSet.routineCore`
   (`CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS`,
   `CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS`,
   `CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS`). When both `apply_patch` and
   `edit` are authorized and visible on a conversation surface,
   `preferredPrimaryEditToolForModel` selects one primary editor at Revision 0
   using the explicit model option `preferred_edit_tool`, otherwise the adapter
   (`apply_patch` on native OpenAI or Azure and `edit` elsewhere). The model
   name is opaque. The preference stays local to the harness. The secondary editor uses
   `deferredRoutineToolNames` for 1-step reveal via `capability_search` (if the
   preferred editor is policy-disabled, the remaining authorized editor stays
   active). Under any `RuntimeProfile` whose declarative `toolSurface.mode` is
   `"core-minimal"` (such as built-in `cli-minimal` or any custom profile
   composed from it via `composeRuntimeProfile`), conversation surfaces converge
   to `CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS` (8 core engineering primitives after
   model-aware edit selection: `read`, `list`, primary editor, `write`, `bash`, `glob`,
   `search_code`, `process`), with `toolSurface.allowlist`, `includeTools`, and
   `excludeTools` applied purely within the role's `HarnessGrantSet` and
   suppressing `skill`, `capability_search`, and unreachable Layer 3 tool
   guidance in lockstep with the resolved tool map. Work includes the authorized
   read-only `work_artifact_inspect` from the first request so routine Office
   reads keep the same tool definitions. Heavy specialist and secondary
   admin/artifact schemas remain deferred (`browser_session`, `browser_observe`,
   `browser_act`, `browser_eval`, `computer_session`, `computer_discover`,
   `computer_observe`, `computer_act`, `publish_interactive_artifact`,
   `work_artifact_author`, `work_artifact_validate`, `work_artifact_deliver`,
   secondary `panel_*`, `schedule`, `skill_market`, `mission_state`) to on-demand monotonic reveal via
   `capability_search` without reducing role grants (with native Browser Use and
   Computer Use additionally gated by `RuntimeProfileFeatures.{browserUse,computerUse}`
   and bridging `browser_session`, `browser_observe`, `browser_act`, `browser_eval`,
   `computer_session`, `computer_discover`, `computer_observe`, `computer_act`,
   `work_artifact_author`, and `work_artifact_validate` into PTC `run_script`
   according to read-only vs `allow_mutations: true` permissions). `routineToolPrompt`
   derives its static guidance from the permanent tools alone. The search tool
   definition describes how to select a candidate from `results[].ref` using
   `exact_refs`. The role-default
   conversation profile supplies the owner's continuous goal controls directly.
   A delegated worker receives the owner's context without ownership controls.
   Background delegation changes waiting behavior only. Research uses explicit
   read-only access and independent edits can request an isolated worktree.
   The script worker receives its exact bindings from the filtered active tool
   surface. Its inventory and dispatch share those bindings.
   Between inputs (including across compaction checkpoints), prior persisted search
   receipts from the same session and role retain activation order. Each step
   reads completed searches that precede its first assistant message. Before
   that first step is committed, the completed history of other turns is prior
   history. An input queued during a tool step therefore inherits activations
   from the rest of the running turn. Replaying a started turn keeps its
   original boundary. Deleting
   a message retires its activations even if the caller holds an older context
   or reuses the step cache. Each candidate must
   still be authorized, enabled, and materializable. Rebuilds measure current
   definitions. Connection state and old permissions do not transfer.
   A caller-requested JSON-schema
   response can additionally use the existing reserved `StructuredOutput`
   response encoder; it is not a capability grant, effect, or permission
   occurrence, but its normalized Provider definition is included in the base
   and total payload budget. Exact names in `queries` activate matching leaves.
   Fuzzy matches are candidates. Without explicit references, `auto_reveal: true`
   also activates fuzzy matches and `false` only browses. Explicit `exact_refs`
   select leaves independently of automatic activation.
   Native `chat` and `work` conversations resolve Skill and MCP grants
   independently of `permission_mode` through per-domain policies
   (`primary_assistant_capabilities.<agent>.{skills,mcp_servers}` with
   `policy: "auto" | "explicit"`, `enabled`, and `disabled`, defaulting to
   `policy: "auto"`): under `"auto"`, installed non-denied compatible Skills and
   enabled ready MCP servers (excluding `needs_auth` /
   `needs_client_registration` / `disabled` / `failed`) are automatically
   authorized unless individually excluded in `disabled`; under `"explicit"`,
   only items in `enabled` are authorized. `settings()`, `resolveSkillSurface()`,
   and `harnessGrants()` share one single-source resolver, and single-item
   updates touch only the targeted domain.
5. A completed search ToolPart carries an append-only reveal receipt
   (`schema_version: 3`). Each step checks the exact requested and executable
   identities against the current catalog, grants, permissions and switches.
   Successfully bound extensions follow the permanent tools in activation
   order. Stable access preserves the Provider tool prefix. Restoring access
   restores an eligible tool at its original position within the allowance.
6. The specialized Tool/MCP/Skill owner and the existing permission authority
   still validate and execute each concrete call. Search is neither approval
   nor execution.

`TurnCapabilityProjectionV3` is a process-local derivation of the permanent
routine refs and persisted monotonic reveal receipts. Its active refs cover the
exact currently callable capabilities. It is not a Session cache or a mutable
Harness table. References form a canonical set union: a matching permanent
Registry Tool may also appear in a reveal receipt without duplicating the Tool
definition on the Provider surface. Tool surface resolution lives in the
standalone `tool/surface-resolver.ts` module rather than inline in
`session/loop.ts`.

## General tool contracts

Local `search_code` content searches and the host file search share ripgrep's JSON Lines decoder.
Paths, line numbers, matching text and byte offsets come from their structured
fields; separators inside a filename or matching text are not parsed as field
boundaries. Wire `text` and Base64 `bytes` normalize to the existing application
text contract. File identities require lossless UTF-8 decoding, while content
retains the existing UTF-8 display semantics. Local file enumeration uses NUL
terminators and a streaming UTF-8 decoder, including across chunk boundaries;
an incomplete frame is an execution error. `search_code` removes only the final
line terminator from each match, preserving other whitespace. Its existing
ignore rules, execution authority, cumulative raw-output budget and total
deadline also apply to the structured protocol's overhead.
For `count` and `files_with_matches`, ripgrep counts individual matches per file.
Both modes read a NUL-terminated path followed by a decimal count and newline
under the same output and time budgets. They paginate files after sorting by
modification time and path, and report the total number of occurrences.
Each displayed `search_code` match publishes a file Source through the shared
`fileSource` and assistant-message persistence contract. Its exact path and
single-line range come from that structured match. Sources follow the same
ordered, at-most-100 displayed matches; undisplayed matches do not acquire
citations. The existing source identity includes path and range, so distinct
matching lines remain separately navigable and repeated semantic identities
within one message use the existing persistence deduplication.

Webfetch preserves the decoded text supplied by native text resources and the
formatting supplied by the existing HTML converters. Its sole output boundary
externalizes embedded attachments and applies the UTF-8 byte budget without
trimming, removing trailing whitespace, collapsing blank lines or rewriting
line endings. Hard breaks and code whitespace remain source content; metadata
counts the actual retained output. Existing line-first clipping and complete
UTF-8 prefix handling retain their output limit and omission notice.

Webfetch and the two Exa consumers share one Hypertext Transfer Protocol (HTTP) response-body owner. The
existing overall/parent deadline stays active through headers, body consumption
and normal conversion, and is cleared once in the outer finally. Each physical
fetch has its own abort authority combined with that whole-operation signal;
failure or discard aborts only that request before joining its body cancellation.
Webfetch's existing 5 MiB limit counts actual chunks before retaining them; Exa
remains uncapped. Its single current decoder uses MCP SDK schemas and the shared
EventSource parser for standard JSON and Server-Sent Events (SSE) responses.
The complete CallToolResult, including metadata and structured content, remains
the protocol owner; joined text is derived from that result. JSON-RPC errors,
tool isError results and Exa's explicit rate-limit metadata produce ExaMcpFailure
with the original result or protocol error. Web and external code search share
that error path. The shared Tool-failure converter preserves declared NamedError
data under the existing `canonical_error_metadata` diagnostic field beside caller
provenance, using the same diagnostic redactor as the Message-error path. This
retains the protocol code and original result through durable Tool outcomes.
Their current remote method names and endpoint tool selection
derive from one Exa provider definition, so remote default changes cannot drop
an already declared routine code-search method. Web search has one Exa execution path: provider limits or errors
remain failures, rather than triggering a Host service substitution. Its current
Title/URL/Published/Author records accept Highlights, Text or an absent preview;
the declared empty result stays empty, while unknown record formats retain a
typed original-text error. Historical Source records retain their provenance.
External code search requests the current `numResults` parameter (default 8).
Its declared Title/URL records, with Code/Highlights, Text or no excerpt, project
publisher facts through the same `urlSource` and durable assistant-message
source owner. Complete protocol output remains available; unknown record formats
produce a typed original-record error rather than guessed source links.
A discarded response whose cancellation rejects the identical primary
cause is settled; a read failure still rejects its original cause, and distinct
cleanup failures retain both causes in AggregateError. A challenged response is
settled before the existing retry without resetting the whole deadline. Successful
end-of-file (EOF) keeps normal transport connection pooling. These joins do not claim a remote
socket acknowledgement; public errors, fetched title and Source identities remain
their existing producers' contracts.

Overlapping built-in operations share a narrow typed interface rather than
separate tool identities or a discovery prerequisite. `todo` reads or replaces
the current Session checklist through `action: read | write`; write supplies
the complete list. TodoStore remains the state owner, and completed writes
project to the Agent Client Protocol (ACP) plan and the shared checklist renderer.
The persistent Task planner is a separate domain and keeps its own interface.

`panel_query_task` owns Task listing and explicit-ID status queries with optional
`board` and `plan` details. `panel_respond_interaction` selects an explicit answer,
allow-once, allow-project or reject response. `panel_select_workspace` focuses a
Task or Session on a local surface. These identities replace the older split
operations in role declarations, permission configuration, public Panel schemas
and generated clients; there are no executable compatibility aliases. Existing
stored transcripts remain historical facts. The Panel chapter defines query
receipts and the underlying effect/ownership boundaries.

Panel execution resolves the current SessionMessageIdentity after its existing
server-created UI and actual right-sidebar owners. A validated projected worker
with the explore base role receives the read-only explorer actor, independently
of its dynamic agent name. Native actors use the validated fixed registry role;
other Session-bound calls require an explicit nonblank agent identity. Current
projected Panel grants contain only query_task, whose declaration parameters
and ordinary execution mode are actor-independent. Default explorer queries
list the current Project, while native Mission queries retain Mission ownership.
Explicit taskIDs requires at least one ID; an empty array is a schema error.
Future projected Panel grant changes must review their schema and mode identity.

Projected package tools, package MCP tools and default MCP tools pass the
execution authority derived from their validated TaskToolExecutionScope to the
shared output truncator. Oversized successful output retains the existing
bounded preview and full file under the primary Project, Task and exact
Session. This adapter step neither infers authority from a bare Session ID nor
changes the original producer execution directory or its possible effects.

## Search and reveal contract

One search accepts up to eight queries, exact kind/owner filters, up to eight
metadata results and up to eight explicit activation refs (`exact_refs`).
The default result window is five, or the number of distinct trimmed nonempty
queries if larger. Without search terms, the default expands to cover the
explicit references. A supplied `limit` takes precedence. Every supplied
structural filter is conjunctive. With no search terms and no exact references,
both `queries=[]` and `[""]` browse the bounded structural window. With exact
references and no search terms, metadata matches only those full identities
among visible structural candidates. The result limit and canonical order
apply to metadata independently of activation. A nonempty text query searches
the structural window independently of explicit activation. If the complete structural candidate
set is non-empty and the supplied `next_owner_kinds` remove every candidate, the
live view returns a structured incompatible-filter diagnostic instead of making
the empty result look like an absent capability. The diagnostic reports
`requested_kinds: []` for omitted or empty kind filters and lists the compatible
next owners within the caller's visible scope. Its correction replaces generic
permission recovery guidance for this conflict. Both the live Catalog view and
Harness must authorize every requested leaf and its behavior target. A
Capability Set is never executable; `auto_reveal` activates only visible,
authorized, non-permanent extension leaves returned in `result_refs` when
`auto_reveal !== false` and a non-empty search query is supplied without
explicit `exact_refs`.

A complete exact ref supplied by current authored instructions can be submitted
directly in `exact_refs`; a prior metadata-search result is not an admission
prerequisite. Already callable routine tools are used directly. Group additional
leaves needed for the same current decision in one reveal. Unknown refs still
require discovery. Instructions are locators, not grants: every exact ref passes
the same live Catalog/Harness and materializer checks.

Search reports the caller's visible Expert Squad count within the effective
product pillar, before query, kind, owner, and window constraints. Mission
search additionally reports the held count and the canonical persisted Mission
product pillar. A contradictory model-supplied pillar is reported separately
but cannot narrow the Catalog away from that canonical pillar. These diagnostics
never enumerate held identifiers, select a Squad, broaden the view, or retry the
query.

The monotonic reveal receipt (`schema_version: 3`) records occurrence/search
identity, prior and new revision, result refs, activated extension definitions
in activation order, active refs, and active Provider payload digest/size. Its
reducer validates the full revision chain. The current step measures the
definitions it successfully binds. Search preparation and transactional
revision checks use those bindings and account for later receipts in order.
Replaying an identical completed call returns its original result. A new call
reports the active references and costs under current access.
Session forks and full rollout imports rebind each search receipt to the
copied user occurrence. They preserve the call identity and activation order.
History reads verify both the owning occurrence and the search call. The
destination's current grants and switches govern which tools are available.

Candidate definition initialization, MCP inspection, plugin definition hooks,
and Provider normalization happen outside SQLite. The short immediate
transaction re-reads the assistant identity, occurrence ToolParts, open calls,
and current receipt revision; it verifies compare-and-swap revision continuity
and atomically completes the search Part. The same search call/Part is
idempotent. Concurrent calls use occurrence revision compare-and-swap; one wins
and stale contenders receive a typed conflict.

## Provider budgets

- Revision zero's permanent surface contains the authorized routine tools,
  `capability_search` (whenever active on the role/message surface; explicitly
  disabling `capability_search` via switches or capability rules cleanly
  materializes a fixed permanent base surface with dynamic reveal omitted), and
  its authorized Skill-family loader. Search itself is at most 4,000 normalized characters and
  1,000 estimated tokens. The conditional
  response encoder remains outside the Harness but is counted in the immutable
  Provider base and total payload budget.
- One search activates at most eight exact leaves, so related tools needed
  together can share a single change to the Provider tool list.
- The session extension allowance covers carried and newly revealed tools
  together. It is bounded by 64 active references, 160,000 normalized characters
  and 40,000 estimated tokens. Individual extension leaves are bounded by
  32,000 characters and 8,000 estimated tokens. Tool search reports
  `tool_budget` for routine, carried, added and total definitions. The routine
  surface counts toward the request budget only.
  Each activation takes a snapshot of the requested and executable references
  and the definition used for its measurements. Admission accounts for the
  current nested input schema even when the outer object is frozen.
  Reveal admission uses the same exact permanent Registry identity/definition
  predicate as receipt reduction and reconstruction before applying the
  individual extension limit. An exact repeated base definition stays in the
  base even when its complete normalized size exceeds the extension allowance.
- SessionLoop's existing predictive budget counts the complete system prompt,
  messages and all tool definitions against the selected model's input budget
  before a Provider call. Routine tools are not silently removed to fit a fixed
  search quota. An irreducibly oversized request returns the existing typed
  prompt-budget error.
- Any single extension leaf that cannot fit is rejected and must be split into canonical
  action leaves. `panel` is split into exact `panel_<action>` Tools; the old
  model-facing umbrella and the schema-enumerating `batch` Tool do not exist.

Package Tools generate their JSON Schema from the one executable Zod validator
with `reused: "ref"`; repeated substructures use standard local `$defs`/`$ref`
instead of repeated inline copies. Native capsule execution still parses with
that original validator. Provider adaptation preserves referenced object arrays
and root definition scope; strict-mode argument materialization resolves local
JSON Pointers before selecting a branch or restoring optional fields. Invalid
references fail explicitly. Full normalized definitions, including shared
definitions, count toward the unchanged character and token allowances.

Package admission validates each declared Skill's loader and required Tool
projection after Capability Set expansion. Default Skill dependencies are
validated by the active resolver against the same exact Tool set. Explore
supplies the general Skill loader and supports exact operator mounts; reading a
method does not add Tool grants, approve effects, or change its read-oriented
responsibility. Permissions and current execution availability remain separate
checks and may still narrow a valid declaration.

Every frozen package Tool is introspected in a supervised metadata-only process
before package admission, using the same immutable bundle, RPC worker and
settlement path as Task introspection. That scope has no ToolHost execution
authority. Irreducible single-leaf definitions fail the same character/token
budget contract at admission; actual Provider normalization is rechecked at
reveal. Discovery descriptions for package Tools derive from this inspected
definition, bounded to Catalog metadata size, and are projected to the exact
scheduler/worker owner. Task capsule introspection must equal the admitted
definition. No inferred provider-name prose replaces the package's real purpose.
`bun run check:expert-squad-capabilities [exact-id ...]` exercises the production
package admission path in an isolated runtime across the selected built-ins.

The positive budget contract normalizes definitions for the Provider ABI,
measures each complete routine role surface and validates extension accounting
beside that immutable base. A large discriminated input
may factor fields shared by every branch into one Provider-schema base, but the
factored projection must be derived from and delegate validation to the one
canonical domain schema. It cannot replace precise validation with an opaque
JSON object or create another persistence contract.

The reducer counts every real Provider-normalized permanent definition from
revision zero in its total digest and size, while enforcing the extension
allowance over extension definitions. Base Provider names are immutable reducer
input. A later authorized capability activation may reuse a permanent Registry
Tool only when its executable ref is the exact platform/tool-registry leaf for
that Provider name and its complete normalized definition digest equals the
frozen base digest. This covers Skill loading and Expert Squad Task creation
through the same rule. The receipt adds the requested ref and materializer
evidence without counting a duplicate Tool definition. A different executable
authority or definition remains a typed conflict; persisted receipt folding
enforces the identical rule.


## Exact materialization owners

- Core projected Task tools derive their exact capability owner from the
  installed immutable runtime factory binding: a projected leaf belongs to
  `runtime-projection:<agentID>`, while a registry leaf belongs to
  `tool-registry`. Artifact snapshot and worker publication validate that same
  exact ref against executable Harness grants and the current occurrence's
  active refs, in addition to persisted call and project/worker identity.
- Tool Registry initializes only requested Tool IDs.
- Every role re-materializes its routine registry and runtime-factory tools from
  the live in-memory Catalog and Harness grants on every Provider step, applies
  permission and per-message Tool-switch narrowing, and exposes them without
  search receipts. Hot-reloaded configuration, Skills, and MCP servers take
  effect immediately without failing with `StaleCatalogOccurrenceError`.
  Previously revealed extensions that were later removed or denied by policy are
  gracefully omitted rather than aborting the turn.
- `mission_state` exposes one current snapshot/commit protocol over its four
  fixed logical authored files. Their sole physical authority is one canonical
  `state.json` document. A snapshot returns one revision plus all four files in
  canonical order with exact existence, bytes, and content, and preflights the
  exact encoded result against the shared Tool output boundary. A commit
  compares the caller's exact `base_revision` under the cross-process fact
  lock, builds and preflights the complete next snapshot in memory, then
  publishes that generation through one durable atomic replacement. First
  access migrates the former four-file layout once under the same authority and
  retires those physical files; a process exit after publishing the canonical
  document but before retirement is completed from that document on the next
  access. If a valid former layout cannot fit the current complete-snapshot
  boundary, migration writes nothing and returns one typed recovery result with
  the exact Mission directory and per-file/output byte counts. Those former
  files remain the sole authority until an operator archives or trims the bulk
  evidence and retries migration. No current read or write path treats them as a
  second source. One ordinary Mission wake takes at most one snapshot and makes
  at most one commit; a scheduler Message that changes no authored state does
  neither. Per-file model operations, a second bundle, a Session cache, and a
  database mirror are not current authorities.
- The Provider base is derived live per step in deterministic order, with
  capabilities from earlier inputs of the same Session and role carried
  forward across compaction checkpoints in activation order (subject
  to live Harness grants, permissions, profile exclusions, and per-message
  switches and the session allowance). History retains candidate executable
  identities in activation order. Only live definitions that fit are mounted and
  charged. An unavailable or oversized leaf leaves the remaining capacity for
  subsequent candidates. Newly activated extensions append after these tools so
  Byte-0 tool prefixes remain cache-stable across turns and steps without
  re-searching. Compaction can shorten the model context while the durable
  search receipts remain available to the resolver.
  Re-searching an already-active base or carried-forward capability with an
  identical executable ref and normalized definition digest is idempotent.
- Role grants describe eligible tools. The registry applies the current browser
  and computer settings when it builds the callable list. Direct and scripted
  native calls read the owning session's effective settings at execution time.
  Cached base definitions include the selected shell and terminal support in
  their cache key when `bash` is present.
- Runtime-projected and dispatch-stage Tools live behind one
  `RuntimeToolOwner.leaves` binding list. The runtime contract contains no Tool
  record, `projectedTools`, `stageTools`, or parallel projected/stage ID arrays.
  Each leaf contains immutable factory input; exact lookup constructs only that
  selected leaf and does not retain a cross-step Tool-object cache. Scheduler,
  shared context/codebase, and every stage output owner expose real per-leaf
  constructors over their occurrence-local shared collector; a lazy function
  that first constructs a complete Tool record is not an exact factory.
- Skill and Mission Skill loaders are permanent whenever the role's exact Tool
  grant and current execution visibility authorize them. Their availability
  does not depend on an `@skill` marker or a discovery receipt. The immutable
  Provider base and the executable loader use the same specialized initializer;
  Skill content is still read only by a real model-authored loader Tool call.
  The complete permitted Skill-name set comes from the occurrence's frozen
  Harness execute leaves and exact Catalog descriptors, not the active reveal
  subset or a replacement live catalog. Configured names therefore remain
  available before discovery and after a later reveal or reconstruction.
  Reveal receipts retain their exact identity and permission checks without
  changing the permanent base. Supporting files remain exact loader reads.
  Native roles without a Skill catalog owner expose an empty permitted scope;
  they never borrow another role's assignments or catalog.
  Native Mission declares only `mission_skill` for this family. Both definition
  construction and execution verify one exact loader owner, so a disabled
  Mission loader cannot be recreated through a production `skill` alias.
  The loader's Provider definition is stable across an empty, denied, or
  expanded compatible Skill set; current names and availability appear only in
  its Tool result. Capability identity (`ref.local_ref`) and executable Skill `name` are
  distinct: initial reveal and receipt reconstruction resolve the exact frozen
  descriptor's `open_skill.name` or `open_mission_skill.name` before applying
  the existing mount eligibility checks. They never treat a package ref as a
  loader-name alias or consult a replacement live catalog. Selecting another
  Skill validates it against the same frozen permitted scope even when that
  loader already exists; a callable loader does not authorize arbitrary names.
  Authored Agent instructions which specify a Skill loader argument use that
  Skill's declared executable name. Package capability refs remain valid grant,
  discovery and source identities; they are never authored as loader arguments.
  Built-in prompt verification executes explicit loads, including exclusive
  loads, against the original granted Skill content.
  Projected loader availability comes from the same resolved Skill surface for
  schedulers and workers. A scheduler's runtime-owned loader placeholder is
  finalized by the specialized Registry loader; the Registry-only subset of
  Tool grants cannot stand in for the role's complete projected authority.
  Every loader finalization applies the current Message Tool switches and merged
  Agent/Session capability rules to both loader visibility and required tools.
  The same merged rules govern exact Skill eligibility. A newly selected denied
  Skill returns `CapabilityRevealAuthorizationError` with `execution_not_granted`;
  a previously recorded activation that current policy cannot reconstruct retires
  through `StaleCatalogOccurrenceError`. Finalization cannot restore a disabled
  loader from its broader Harness grants.
- A direct Conversation or Mission publishes callable MCP children only from
  its exact Host Session owner. The project/config inventory remains status and
  metadata authority; it is not a second executable owner for the same
  occurrence. The composer reads one immutable Host inventory, applies the
  merged capability rules and per-message Tool switches to its child names,
  then publishes only eligible Tool views and exact `{ server_ref, tool_ref }`
  parent bindings. It never expands Harness grants after the Catalog is bound.
- Host Session MCP recovery uses the frozen `{ server_ref, tool_ref }` parent
  binding only when an exact leaf is materialized. A present owner must match
  the occurrence revision and binding and therefore skips another full
  inventory scan. A missing owner is ensured for that one parent without
  closing searchable or active sibling owners; the exact Tool definition is
  then re-read and checked against the frozen binding. The ensured owner,
  revision, and exact binding are revalidated first, so a removed, failed, or
  auth-blocked leaf is typed stale rather than a generic missing-binding error.
  Computer Host endpoint
  and authorization values are fresh per-process transport coordinates, not
  capability identity; its command, logical configuration, and exact runtime
  scope remain in the stable Catalog digest. The live connection identity still
  includes the full endpoint and authorization so adapter rotation always
  reconnects instead of reusing an old transport.
- Native and Task-projected exact MCP materializers verify frozen owner,
  configuration, and definition digests. They also re-read the exact inventory
  before final lifecycle input, the plugin hook, and business `tools/call`.
  Call-time MCP binding drift throws typed `McpCatalogBindingStaleError`
  (`src/mcp/index.ts`, treated as fatal in `src/session/processor.ts` and
  `src/capability/dispatcher.ts`) before those final boundaries. An MCP App
  partial-input participant may already have been published; stale preflight
  settles that existing participant in its error lifecycle with the source
  failure message, while the outer Tool/assistant occurrence terminates with
  that typed stale-binding error. Neither path admits final input, the plugin
  hook, or `tools/call`. Re-entry reuses a controller only when
  session/message, server/config, Tool definition digest, resource URI, and
  configured or Expert Squad authority are identical. A same-name identity
  conflict is typed at the controller registry and maps to exact stale receipt
  evidence at the Session boundary.
  A `listChanged` notification after a call has begun advances the next
  snapshot without invalidating that already-authorized effect. Identical
  concurrent inventory reads converge on the existing immutable snapshot
  rather than competing on object identity.
- Package/default MCP Tool refs are pinned by the immutable Task package and
  projected materializer binding and use the same call-time assertion through
  the projected extras wrapper. MCP prompt/resource names and bounded
  descriptions are searchable metadata under the assigned server's discovery
  scope, with a typed unavailable next owner and discover-only explicit leaf
  access. Their bodies are neither fetched nor injected into the system prompt.

Full MCP Tool-record projection APIs are retired. Catalog preparation may list
metadata for an explicitly assigned owner, while Provider projection and calls
use exact leaves.

## Recovery and integrity

Effectful stage materializers bind the same normalized JSON input that their
input digest covers. Optional object properties with undefined values are
omitted at this one boundary, before both in-memory ownership and persistence;
array entries and other values must be valid JSON.

Every Provider step derives the live in-memory Catalog and Harness grants,
materializes permanent base tools, and folds monotonic reveal receipts from the
current occurrence. Permission continuation reconstructs the Worker Turn
descriptor, package revision, Harness grants, and live dispatch-stage
occurrence bindings directly in memory without reading disk catalog snapshots;
direct execution and permission continuation share the same Registry wrapper
and `tool/surface-resolver.ts` surface resolver. A missing Harness grant,
missing exact Registry materialization, or Tool removed by current
permission/switch projection terminalizes the recovered ToolPart and retires the
continuation as stale once so startup scans replay zero copies.

The reveal transaction refuses active-set changes while non-search Tool calls
are pending/running. Within one collected batch, search declares `after_siblings`.
The executor waits for ordinary calls and their outcome writes, then runs
searches in emission order. Results keep their original request positions.
Separate occurrences and processes still verify revision continuity in the
transaction. Live MCP call-time binding drift uses `McpCatalogBindingStaleError`;
historical `StaleCatalogOccurrenceError` records remain readable in
`session/message.ts` without live throwers or a database migration.

All Language Model (LLM) calls continue through the single streaming Provider
entry. Native OpenAI/Anthropic server-side Tool Search is not a second runtime
path; it remains excluded until its events can reproduce the same visible
ToolPart, receipt, recovery, and permission semantics for every Provider.
