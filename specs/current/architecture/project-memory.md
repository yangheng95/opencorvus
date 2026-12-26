# Project memory architecture

Project memory has five explicitly scoped authorities:

1. Session `MEMORY.MD` is a read-only continuation checkpoint produced by successful compaction. Its completed compaction-summary assistant owns the append-only checkpoint Part; the source user Message is never marked or mutated.

   A successful checkpoint requires a normal `stop`, final visible text and a
   smaller provider-facing replacement. Output-limit or other incomplete
   summaries and nonshrinking summaries retain typed failure evidence and leave
   the previous valid memory readable. Memory reconstruction uses the same
   completion predicate as checkpoint publication and conversation projection.
   A queued control replaces history only through its own source input's turn.
   The first later accepted user input remains an exact `tail_start_id` boundary,
   including overflow, zero optional tail and repeated checkpoints. It cannot
   be absorbed into an older request's summary or lose its continuation identity.
   Skill and attachment references are historical locators, not current tool
   grants, desktop focus or permission authority.

   Recent-tail settings are maximum retention budgets. When no valid boundary
   leaves an earlier nonempty prefix, compaction snapshots the complete
   post-anchor material instead of treating that material as unavailable.
   This applies equally to a first completed step and a still-open execution;
   it preserves the existing Message and activation identities. A small recent
   tail remains verbatim when an earlier prefix can actually be replaced.

   When the retained region starts with a user request, the compaction
   request identifies that input by message ID. The checkpoint describes
   earlier results as history and leaves the current goal, status and next
   actions to the retained messages. Completed earlier tasks alone cannot
   establish that the session has no pending work.

   When the retained region starts inside an assistant reply, the compaction
   request identifies that reply's parent and first and last retained steps,
   the last finish reason, and tool outcome counts. The checkpoint summarizes
   the earlier prefix. The retained reply supplies the subsequent evidence.
   This boundary comes only from the history eligible for the source control.
   It adds no stored turn and carries no tool arguments or output.

   A long-lived assistant can continue appending Parts after a checkpoint.
   Its checkpoint `covered_parts` binds the exact captured Part payloads and
   assistant diagnostics, carrying coverage through subsequent checkpoints.
   Reconstruction replaces matching captured material and projects changed or
   appended material after the summary under the original Message identity.
   A running Tool's later outcome and a text Part's later streaming update are
   new material. Missing captured identities raise
   `CompactionCoverageIntegrityError`. The original records remain canonical;
   these bindings carry no copied payload or independent execution authority.
   Recompaction detection and Tool pruning use this same coverage. Unchanged
   covered diagnostics are replaced by the summary in model input, while new
   diagnostics remain readable and the evidence reader retains the full source.
   Task-root execution reads its deterministic assistant occurrence directly
   from persistence, preserving cumulative usage and semantic-step facts even
   when the model sees only a suffix. Copies remap coverage and Tool references
   together; a changed source stays changed after copying. Whole-Message
   checkpoints without partial coverage do not provide a recoverable historical
   Part boundary.

   Summary completion, checkpoint publication and compaction-control consumption
   are separate durable boundaries. A process interrupted before marker commit
   leaves the previous checkpoint authoritative; the recovered Session loop
   retries under the existing control lease. A committed, completed checkpoint
   can be reused while consuming the pending control. Automatic compaction then
   continues the normal user turn. Every freshly consumed automatic control
   publishes its exact durable summary to matching summary waiters, including
   those attached to an ordinary reply owner. Matching uses Session, result
   kind and control identity; publication does not terminate the reply owner.
   Reused checkpoints and cross-process joins resolve that same durable result.
   Interrupted assistants retain their persisted
   text and typed failure evidence. After acquiring the exclusive compaction
   control lease, its executor settles unfinished helper attempts for that exact
   source through the Session terminalizer, even across a later recovery input.
   The compactor then rereads history so those actual diagnostics reach its request.
   Live text deltas are transport events; the
   processor checkpoints accumulated Parts on its existing 200 ms cadence, so
   fragments not yet persisted can be lost on abrupt process exit. The physical
   crash checkers cover owned child-process exits and fresh Session reopening.
   The formal backend checker exercises Task and Mission owners in two Projects,
   both during compaction and after a completed checkpoint with later Tool
   evidence. Recovery preserves the original execution occurrence and exact
   source Parts, Tool requests and outcomes. Scripted streaming transport proves
   these mechanisms; it does not establish model quality or operating-system
   power-loss recovery.

   Every compaction request renders the helper registry's configured Provider-step
   limit together with completed and remaining steps. The initial projection has
   zero completed steps; each streamed SDK prepareStep supplies its actual
   steps.length through the same transcript renderer. Working-note replacement
   changes the request view without resetting this progress. The existing stop
   condition uses that same configured limit. Tools, ordinary-summary validation,
   source authority and control settlement retain their current contracts; the
   displayed allowance is neither a business budget nor action authorization.

   Ordinary model replay and the compaction transcript use the same attributed
   assistant diagnostics from canonical Message fields: Message/Session/parent
   identity, accepted input batch, timestamps, finish/summary state, main error,
   failure occurrence, convergence and observation evidence. The existing
   Provider redactor removes credential values from this read projection.
   Failed attempts retain their authored content and settled Tool call/result
   pairs; an error-only Message still contributes its actual diagnostics.
   These are metadata on the existing assistant, not a synthetic recovery
   Message. A failed summary remains ineligible as a MEMORY.MD checkpoint.
   Message diagnostics omitted from the request carry an optional preview plus an exact
   `message_id` / `field=diagnostics` reference in the same evidence reader.
   Pagination reconstructs the complete credential-redacted projection, with
   the same Unicode offset contract as Part fields. Message and Part locators
   are mutually exclusive; a missing, mismatched or out-of-scope locator
   returns `COMPACTION_EVIDENCE_INVALID`.

   The compaction transcript includes original authors and exact text/Tool Part
   and call identities. Text, Tool fields and redacted Message diagnostics use
   one request-budget-aware projection. A compiled minimum catalog records the
   selected history with original roles, Message/Part/call identities and exact
   omitted-field references. Catalog leaves reuse rendered Part fragments,
   Message diagnostics, or an identity fragment for a Message with no rendered
   Part. Each leaf marks its partial `catalog-record` Message scope. Only a
   chronological prefix of complete Messages is inline within the request window;
   complete fields in that prefix expand in stable ascending additional estimated size,
   then optional bounded previews consume remaining space. System instructions,
   prepared Tool schemas and the final summarizer prompt share that same budget.
   Original chronology and identities remain unchanged. Incremental script counts
   include JSON escaping and use the shared Token estimator; final request checks
   still apply, including on later evidence-read steps. Required context that
   cannot fit produces a durable ContextOverflowError rather than a checkpoint.
   Token estimates do not guarantee fit under every model's exact tokenizer.
   When any selected Message is omitted inline, the helper prompt carries
   `compaction_catalog_reference` with its real helper
   Message identity and one exact root-node offset/limit/end. A complete inline
   Message inventory uses its existing source/field locators directly; its final
   helper prompt contains only the continuation instructions. Packing first checks
   whether that complete minimum inventory fits, then considers prefixes requiring
   a directory. The complete final prompt Message shares the same token accounting.
   The single catalog
   is a post-order JSON array of source leaves and binary directory nodes. Child
   references describe half-open source-record ranges in selected transcript
   order and additive original user/assistant, Tool/error and diagnostic counts.
   These counts describe types, not semantic relevance or authorization. Nodes
   address rendered fragments, so a Message with many Parts is also navigable.
   `ReadCompactionEvidence(message_id=helper, field=catalog)` reads the same bound
   catalog through existing window fitting. Child spans are computed when their
   exact JSON is appended, before their parents, and use UTF-16 units. A node may
   need several fitted pages; its stated end finishes that node even when the
   outer field has a later nextOffset. Readers preserve unfinished fragments and
   exact child/source references across notes. Catalog read-receipt gaps describe
   character-range delivery, not obligations to scan unrelated directory ranges.
   Catalog ownership is assistant/compaction; the indexed original source role
   and author remain distinct. Catalog pages are projection data, not user
   authority. The ordinary Part readers recover the complete original fields.
   Catalogs are compiled once per attempt, not a new persistent content store;
   actual read and note Tool Parts retain their normal durable evidence. Host
   memory and serialized directory size remain linear in the source record count;
   hierarchy improves navigation rather than guaranteeing model comprehension.
   Each helper step rebuilds its view from the bound source renderer and the
   Software Development Kit (SDK)'s accumulated `responseMessages`. The previous
   prepared message view is not a reliable positional boundary: its inline
   source prefix can grow or shrink between reads and notes. Only genuine
   assistant/Tool responses enter the disposable working history; source
   projections and earlier helper prompts are rendered through the one source
   path. Successful notes and user selections retain their actual call/result
   frames, while original response traces remain durable.
   Paging bounds request size, not total work: existing helper step limits can
   still end a large scan with `CompactionContinuationMissingError`. Original
   history remains authoritative after such a failed attempt.
   The existing `agent.compaction.steps` override controls this resource budget
   through the native-agent configuration surface (default 20). It is independent
   of `compaction.max_context_tokens`, which bounds each request. Increasing a
   configured work allowance permits more reads but does not prove semantic
   retention, make the loop unlimited or change the production default.
   Initial packing runs after the shared LLM entry has composed request language,
   plugin transformations, parameters and actual Tool declarations. This final
   envelope supplies the same input ceiling used by the ordinary request checks.
   Discretionary compactor space reserves a model-response allowance and a read
   exchange before expanding source fields. Each read is fitted to the remaining
   shared window, including parallel results and JSON projection overhead. The
   same renderer prices the minimum field detail for the source inventory that
   fits the initial source allowance. That numeric request-budget floor remains
   reserved as read responses accumulate, preserving the original inline source
   identities and field locators. Optional field detail can shrink; large source
   inventories still use a bounded chronological prefix and the same directory.
   The floor is attempt-local budget state, not another source store or a semantic
   relevance rule. Page fitting uses the complete projected request and retains
   the existing response reserve and explicit exhausted-window error. The
   reader derives original contents and identities itself; fitting selects only
   a valid Unicode endpoint. Exhausted windows return
   `COMPACTION_EVIDENCE_WINDOW_FULL`; invalid endpoints return
   `COMPACTION_EVIDENCE_INVALID_WINDOW`.

   The helper may call `SaveCompactionNotes` with cumulative natural-language
   working notes. These are ordinary visible, processor-owned Tool input/result
   Parts. A successful note retains its complete call/result group and later
   evidence in subsequent request views, while earlier reads remain canonical
   and retrievable. Failed notes leave the prior working view intact. The note
   result derives `source_reads` from actual read result frames and earlier note
   receipts, merging ranges only for the same exact field/version/provenance.
   It preserves original source identity, role/author, UTF-16 ranges, reader call
   references and the first unread offset. This receipt proves delivery, not the
   truth or authority of the content or the model's interpretation. The model
   authors the notes; the host derives only factual read accounting. The note
   exchange, including its receipt, must fit its reserved budget. There is no
   additional durable memory store or host-selected Tool workflow. A restarted
   compaction reads the prior attempt's actual notes and failure as source facts;
   only a completed final summary can publish the Session checkpoint. Existing
   helper step limits and capacity failures remain explicit resource boundaries.

   `RetainCompactionUserText` lets the compactor select contiguous verbatim
   excerpts from original user text. A successful visible Tool result records
   exact source identities, role/author, Unicode-safe ranges and a fixed-source
   fingerprint in the existing canonical Tool request/outcome store. Replay
   binds the selection to that same immutable Tool request and result:
   the original author/role and exact source identities, request-to-receipt
   correspondence, Unicode-safe offsets and verbatim selected text must agree.
   The capture-time whole-Part fingerprint remains historical provenance;
   execution metadata added at later assistant admission does not change the
   selected user instruction. Whole-Part copy ancestry retains its separate
   exact-copy integrity contract.
   The host validates provenance and capacity, not the meaning of authorization. It
   cannot promote Tool quotations or assistant paraphrases to user instructions.
   Task-root participant input first follows the existing single-record delivery
   into its Orchestrator Session, preserving the real Message/Part identity,
   body, role and author. This applies to each accepted current root input, not
   only scheduler deliveries. Compaction can then select that actual source
   through its ordinary Session snapshot; it does not widen the reader to other
   Sessions or turn a root-message Tool quote into a user instruction.
   Only a completed, published checkpoint makes its selection effective. The
   latest successful selection at or before the active checkpoint applies until
   replaced; an explicit empty selection releases it. Failed helpers have no
   selection authority. Replay derives text from the original Part under its
   original user Message identity and chronology; already retained full inputs
   stay whole. Exact copy ancestry uses the same bound evidence resolver.
   Changed/missing sources produce typed integrity errors. No user Message is
   synthesized and no second permissions or content store exists.

   The helper preserves the actual selection call/result exchange across saved
   working notes and prices it within the existing working allowance. Checkpoint
   reduction includes newly replayed user excerpts, including sources brought
   back from an earlier checkpoint. Excerpt ranges are annotated only in the
   disposable compactor transcript; provider metadata and persistent Message
   formats remain unchanged. MEMORY.MD remains the literal completed assistant
   summary; retained user text is original-source replay, not assistant memory
   with elevated authority. Exact provenance does not prove the model selected
   enough quotation context or retained every instruction; real action tests
   measure that semantic boundary separately.

   A bounded retained-user field reference carries the exact original offset,
   limit and end with `scope=retained_user_excerpt`, derived from that same Tool
   receipt. The canonical reader still pages the full original field; a cursor
   beyond the referenced excerpt is not a demand to read every archived byte.
   Read receipts describe delivery, not semantic reading obligations. Newly
   arrived user fields take precedence over rechecking already retained history;
   an older source remains available for concrete gaps or contradictions.

   Omitted fields keep `ReadCompactionEvidence` references. The one reader resolves text, input,
   output, structured failure and provenance metadata from the Session snapshot
   bound when compaction dispatches, including original Parts referenced by older
   checkpoints. A later message or another Session is outside that read scope.
   Tool output uses its canonical full-output file when the persisted result
   declares truncation; a stored display preview is never treated as a complete
   inline result. The Task evidence reader uses the same output resolver.
   Returned chunks preserve original role/author and exact UTF-16 code-unit
   offsets; a chunk endpoint may extend one unit to complete a Unicode character.
   A reader page cursor is distinct from a cursor inside the original result.

   The summarizer reads omitted user requirements, records chronological user
   corrections with their source references, and treats quoted Tool instructions
   as evidence. The shared execution prompt consumes checkpoints as records of
   intervening messages: a preserved initial anchor does not supersede recorded
   later corrections, and genuinely new user instructions remain authoritative.
   In the model view, retained user inputs already covered by that checkpoint
   precede it. The source parent and explicit tail bound coverage; uncovered tail
   inputs and later or queued inputs remain after it. Ordinary continuation and
   repeated compaction share this ordering without mutating canonical sources.
   For a covered intermediate typed image, the bounded user projection
   renders its current file Part as an original-reference context note.
   The note uses the same Part ID and position and counts in full against
   the attachment allowance. After a fork, it identifies the copy's own
   original even when an older summary still quotes the source locator.
   Whole inputs keep their pixels. The stored file and summary remain intact.
   When the checkpoint covers the full turn, the compaction request identifies
   the source user message and its latest reply step, including how that step
   ended. The transcript preserves assistant-to-user parent identifiers. This
   distinguishes a delivered tool result from a final answer and keeps earlier
   answered requests historical even when their initial text remains verbatim.
   This is prompt/data provenance, not a new host-owned authority snapshot or a
   message-role rewrite. Summary success still proves completion and reduction,
   not perfect semantic retention. The bound read map currently scales with the
   Session's stored text/Tool history; semantic and resource stress results are
   recorded separately from mechanical checkpoint validity.

   Full Tool-output bytes remain available while canonical Tool request,
   progress, outcome or Permission execution-result metadata references their
   path, even after seven days and across Session forks. The existing hourly
   cleanup reclaims only aged orphan files in its managed runtime layouts.
   A global reference snapshot may conservatively retain files, while every
   deletion batch rereads current references and unlinks under the same
   synchronous database writer reservation. Batches yield between groups of
   at most 64 entries. Path identity uses the shared filesystem comparison
   contract; no separate retention registry or reference counter is stored.
   External deletion or preexisting missing bytes still produce an explicit
   source-read failure; retention does not synthesize lost evidence.

   Session copies remap checkpoint anchors, retained-tail boundaries, assistant
   parents and accepted-input batches through one complete Message identity map.
   Missing copied dependencies produce an explicit integrity error. Independent
   side history includes inputs accepted by a completed reply even when those
   inputs were created after its assistant Message. The atomic copier writes
   complete user bundles before assistant bundles, preserving source creation
   times and canonical timeline order through the same persistence primitives.
   In an assistant Session without its own Task or worker descriptor, a copied
   anchor's worker descriptor records historical provenance. This follows the
   Message through side chats, subsequent forks and delegated copies. Current
   Task or descriptor bindings still require the full execution-authority
   checks. Model-authored citation text is unchanged.

   Normal transcript forks are limited to standalone Session ancestry. A
   Task-bound root or worker returns `TaskBoundSessionForkError` (HTTP 409)
   before a target is published; ownership is checked again under the copy
   transaction. Copying history cannot manufacture the new child's dispatch,
   descriptor or Task occurrence. An explicit independent side-chat still uses
   the same copier and retains source locators as historical evidence. Actual
   Task execution continues through its canonical dispatch/runtime contracts.

   Mission ownership uses the same existing public authority check inside the
   copier, both before preparation and under its write transaction. Independent
   side history stops at a settled owner reply under the shared reply predicate;
   registered helper authors cannot advance this boundary, including failed
   compactors whose result is not a valid checkpoint. A completed typed Tool
   control can settle a reply. Current open executions and their later Parts
   remain owned by the original Session instead of entering the side copy.
   A completed helper can still represent that history when its parent,
   accepted inputs and every checkpoint anchor, tail and covered Message are
   already selected. This dependency closure retains checkpoints created after
   a long-lived owner Message without allowing maintenance to prove owner
   completion. Checkpoint coverage is copied unchanged in meaning; later
   owner Parts remain the original uncovered suffix.

   Copied Messages expose `copySources` as exact Part ancestry and Message
   diagnostics ancestry, including earlier copy generations. Each copied user
   file carries its own Part ancestry even when multiple uploads share a name
   or stored bytes. Earlier copies without file ancestry keep their recorded
   evidence. A name or content address alone cannot identify an occurrence.
   Message diagnostics ancestry stores
   original Message/Session/parent/accepted-input identities and a fixed binding
   to the canonical diagnostic fields, without copying their payload. Local
   Message and failure-occurrence owner references are rebound together, so a
   copied failed Message still satisfies its public schema. Diagnostic body,
   Tool trace and convergence Part references retain their historical meaning.
   The current diagnostic projection identifies `copiedFrom`; original-ID reads
   restore the exact source owner/parent/input identities and return the current
   copy identity separately. A copy is evidence, not a newly executed failure.
   The reader indexes those explicit historical identities
   against the copied Messages and Parts in its bound snapshot; it never queries the source
   Session or grants access to uncopied or later source material. A historical
   read reports both its requested source identity and the current copied Part.
   The existing canonical digest primitive binds each origin to its copy-time
   JSON payload and role/author. An edited/deleted copy returns
   `COMPACTION_EVIDENCE_STALE` for that origin, while its current ID reads current
   content; conflicting identities return `COMPACTION_EVIDENCE_INVALID`.
   The digest validates fixed evidence identity, not functional quality, and
   binds full-output metadata rather than externally mutable file contents.
   No second payload store or inferred mapping for older copies is maintained.
   Copies created before diagnostics ancestry was recorded can read their
   current Message IDs; unsupported historical aliases remain explicit errors.

   Deleting a source tree with a same-Project independent side-history reference
   uses the existing tombstone contract, retaining the original source files.
   Physical deletion rechecks that ownership after acquiring its admission
   fence and before moving files. A copy committed before the fence produces
   the existing typed unsettled/rollback result; a retry selects retention.
   There is no separate copy-evidence registry or replacement file path.
2. Project `MEMORY.MD` is a read-only Project context and progressive-disclosure routing index maintained exclusively by the fixed hidden `memory` helper agent from pending user-input evidence and per-Session rollout summary diffs.
3. Session Rollout Summaries (`memory_rollout_summary`) are distilled, secret-redacted per-Session handoff records extracted asynchronously from settled root interactive Sessions (`assistant`, `root`, `mission`), ranked by `usage_count` and recency, searchable via `memory_rollout_fts`, and automatically pruned after `max_unused_days`.
4. Global `USER_MEMORY.MD` (`global_user_memory`) is a compact cross-project user profile and collaboration-preference document maintained in the background from durable cross-project preference signals and explicit user global notes (`global_user_memory_note`), strictly isolated from project-specific file paths, tasks, or workspace facts.
5. Semantic memory (`note`, `episode`, `fact`, `lesson`, `profile`) is reusable main-agent-managed Project knowledge.

Memory & Context settings select the Project directory from the complete Work
Ledger project inventory, initially using the actual open Project. Selection is
independent of the open conversation and does not require a Task. Same-named
options include their shortest distinguishing directory segment in the option
label. The selected Project's complete directory remains visible below the picker.
The settings read the protected Project document through the Project-memory service
and public `experimental.projectMemory.get` contract, displaying its original
content, revision, token count and localized update time as a read-only document.
The revision, token count and timestamp accompany readable content. An empty
document shows its unorganized state and any actual pending-item count.
Document loading retires its previous selection and API authority; old responses
cannot replace another Project's view. A failed read can retry the same selected
document in place, preserving the independent notes query and exposing the
original read diagnostic. The separate notes-and-facts surface uses
the existing project-scoped semantic list, search, detail and delete operations.
It neither copies the protected document into semantic memory nor exposes it to
generic deletion. Search preserves the actual source and Project scope. The
list, search results and original-content metadata display the recognized
source labels in the current interface language alongside localized dates and
numeric metadata. Transport and storage retain the actual source identifiers.
The panel requests file results from the project-scoped note search. The full-text
candidate window admits one matching passage per stored file before either limit,
so a long note cannot consume another note's result slot. Each file result still
carries the selected original passage, score and exact file identity for opening
its full text. Its preview uses that same passage and query's native matching
range, preserving the original source spelling. Title-only matches preview the
actual matched original title; a body match takes precedence for the excerpt.
File and passage results use the full weighted relevance score before applying
the result limit. Only exact ties favor newer passages. Display rounding never
determines the order, including for terms common to a small collection.
Automatic recall for requirements and task briefs reserves one passage per
file before limiting each search. The first hit per file across queries is
retained and retrieval ends when the requested number of files is reached.
The task brief and board read current project memory, using one matched
passage per file across title and request queries. They reuse the latest
brief snapshot only when the task and goal signature and the rendered
content still agree. Corrections in another session can therefore update
the next read without modifying the task or its earlier snapshots.
Chunk-level tool and context searches retain their passage ranking. Both
readers label the text as `full_file` only when it equals the entire sole
chunk in that project file. A clipped preview or one passage from a larger
file is an `excerpt` regardless of how many matches were returned. Short
records are shown in full. For longer records the Memory Tool, stage reader
and stage prefetch use the native match in the original body for a bounded
preview. A title-only match keeps the original title and the start of the
body. The full-text reader takes the file metadata and project-owned
chunks from the same database snapshot. The writer assigns ascending
chunk identifiers in source order within each whole-file replacement.
The panel, Memory Tool and stage reader use that order for the complete
text, including when all sections have the same timestamp.

Keyed writes, chunk replacements and deletions reserve the SQLite writer
before looking up the target. Each whole-file replacement commits the file
metadata, ordered chunks and search index together. Concurrent writers of
the same Project, kind and stable key therefore see the same file identity.
Separate Projects keep independent files even when their keys are identical.

Semantic search, historical search and task prefetch compose query text into
Unicode Normalization Form C before extracting words, retaining combining
marks within words. Indexed text, stored filenames and excerpts preserve
the original spelling.
The sole derived full-text index inserts deterministic boundaries around Unicode
Han code points. Each original query term uses the same transformation inside
its native phrase; separate terms retain conjunctive matching and Latin text
retains SQLite's case and diacritic rules. Short Chinese terms and Han/Latin
adjacency are searchable without altering canonical chunks or requiring model
query retries. Version 14 upgrades existing index content under the normal
backup and transaction, preserving indexed identities and eligibility.
Version 15 adds the canonical owning file's title as a separate fourth column
of that same derived index. Title and body participate in the same conjunctive
query, while a phrase remains within one native column. The migration retains
existing rowids, indexed chunks, projects and normalized body text, deriving
titles from their actual owners under the same backup and transaction. A missing
or mismatched owner is an explicit migration error. The sole writer reads the
current file title when replacing chunks, including keyed file updates and
direct chunk writes. Canonical file/chunk contents and search result identities
remain unchanged; no parallel index or extra search path supplies title matches.
File excerpts map the first complete native highlighted match to its original
chunk or title, with up to eighty UTF-16 code units of original context on each side and
intact surrogate pairs. Per-query transient UUID delimiters identify native
matches and stay outside persisted or displayed content. A marker collision or
unmappable source raises MemorySearchExcerptError; fixed token windows and a
substitute head excerpt do not replace the complete match. Authored spacing,
Unicode spelling and original content remain canonical.
Up and Down move among enabled note buttons in the full list or the accepted
search results of the current project. Page Up and Page Down use the settings
content viewport and measure the row containing the note button and its sibling
action. The search field can enter the first or last note when its text matches
the accepted state, including empty text for the full list. Escape from a note
button returns focus to the search field with the current draft, submitted query,
and expanded note intact. Enter opens the original content, and native Tab
retains access to the search controls, note buttons, inline content and delete
actions.
List and search rows wrap the full stored title. Each delete action and its
confirmation identify the same title while the operation uses the record ID.

Both named documents use all caps. API and tool responses distinguish them with `scope=session` and `scope=project`; filename case is not a semantic discriminator.

## Pending user-input evidence

Trusted ingress supplies versioned Message-level provenance containing literal input frozen before host materialization. The canonical Session bundle transaction enqueues one host-owned `user_message` occurrence with the Task/conversation name, safe content/attachments, and up to two preceding visible transcript Messages. Direct-user Task creation and validated Question/Permission replies use the same pending contract. Runtime wakes, automatic resolutions, and internal service/tool calls do not.

Message admission belongs to the canonical bundle's first creation in that same
transaction. Updating or replaying a stored Message retains its existing memory
admission after the pending inbox has been consumed. Historical copies retain
their original provenance and `copySources` evidence, and are classified as
`copied_context`; fresh human input in either a fork or independent side Session
has its own Message identity and ordinary admission. Previously accepted pending
inputs continue through the same Organizer, and canonical history stays intact.

Question replies and rejections admit their human input in the same transaction
that first appends the immutable interaction outcome. Permission replies admit
it only in the original Replied subscriber's synchronous transaction, together
with its successful Bus delivery receipt and lease release. Asked only projects
the decision and notification. Asked and an early Replied share the original
requested-ledger source and validate its immutable Task owner before reusing an
interaction. A failed transaction rolls back admission and receipt together;
recovery of a committed delivery retains its original receipt after the
Organizer consumes the inbox. A later human input owns a new occurrence.

Version five's immutable guard establishes the atomic delivery boundary.
Version six prepares data before that guard in the same exclusive upgrade
transaction and original backup, then executes the original guard normally.
It validates each original human Task reply without a successful exact delivery
receipt against its immutable ledger and owner. A complete pending Entry is
retained byte for byte, including its actual old name and context. Positive
coverage in the original document confirms consumption and preserves that
document. Missing coverage, including an expired 500-entry window, proves
neither a missing capture nor consumption.

When old consumption remains unknown, version six actually registers the
original input into the existing inbox once. Its optional `recovery` provenance
records `schemaVersion: 6`, the original `publicationID`, the actual `recoveredAt`
and `previousCapture: unknown`. It retains the original decision time, surface,
sanitized text and structured evidence, uses an empty historical context and
the name available at this actual recovery. The Organizer treats it as
historical evidence that may already be reflected in the current document and
merges it conservatively, rather than interpreting it as a new execution command.
This provenance is never a completion or deduplication authority. The ordinary
exact success receipt is written at the actual recovery time in that same
transaction. It proves this repair completed, not that the old attempt succeeded.
All original publications, receipts, attempts, leases and documents are retained;
existing success keeps its original meaning and is not used to reconstruct old
memory. Canonical owner retirement is respected without resurrecting a Task or
Project. Conflicting source/owner data remains an explicit integrity error.
The normal Project-open organization request drives recovered pending evidence.

Physical Project deletion is evidenced by its existing active/completed cleanup
manifest, bound to the same database authority and Project. A registered root
must contain the original publication directory under the shared filesystem
contract; a similar string prefix is insufficient. These original maintenance
files are required alongside the database for that retirement proof.

When the current Project exists but its original Task or Session is missing,
the ledger cannot establish the current generation's ownership. Recovery retains
the original pending bytes, or saves the original input in the same protected
inbox with `recovery.ownerResolution: unresolved`. It validates and reuses an
existing original interaction identity; only an absent interaction uses the
original publication identity. No historical context or missing title is invented.

One inbox projection also identifies old entries whose canonical owner or source
Session is missing or durably retired, without rewriting those entries. These
unresolved inputs remain fully readable, while organization requests, pending
counts, FIFO selection, commit and capacity deletion operate on the organizable
projection. The current Project's new human input continues normally. Source or
owner Project conflicts are integrity errors. A missing Task-bound model root
with a valid source Session retains the ordinary unavailable-model contract.

The inbox uses first-in, first-out (FIFO) order of successful admission to the
Project. The source timestamp describes the evidence. A delayed or simultaneous
capture appends after the existing prefix, including while a writer streams its
candidate. On the current SQLite rowid table, each read orders the live files
by relative insertion order. Replaying an existing input retains its position.
Only occurrence identities are carried between reads to validate coverage.

Project reads expose `unresolvedCount`, `unresolvedOffset`,
`unresolvedNextOffset` and up to 50 `unresolvedOccurrences`. HTTP uses
`unresolvedOffset`; `memory.project_read` uses `recoveryListOffset` for this
list and `recoveryOccurrenceID` plus `offset`/`limit` for the canonical body.
Body pages contain at most 4,000 UTF-16 code units with exact offsets and a
continuation cursor. Starting at zero and following the cursor with a limit of
at least two keeps surrogate pairs together. A one-unit limit or an explicit
start inside a pair preserves exact UTF-16 offsets. JSON retains those individual
units. The targeted read uses the original occurrence identities and verifies the
selected Entry's Project, owner and source Session in one transaction. Existing old
pending entries may have no publication ID. No separate archive or processed
state exists, and generic semantic-memory writes cannot adopt these inputs.

For an edited SessionInbox submission, the latest accepted edit determines both the message text and the literal user input captured for project memory. Editing preserves the existing source and other metadata. The original immutable submission still identifies transport retries. This also applies when replaying queued edits after a restart.

Pending occurrence IDs are deterministic and replay must match the full canonical payload. Secrets, private-key blocks, inline payloads, and unsafe attachment references are redacted or omitted before persistence. `user_message` is an inbox, not a permanent archive: an accepted Organizer commit atomically consumes its exact ordered prefix. The Session transcript remains authoritative raw history.

## Dedicated Memory Organizer

The `memory` helper is separate from every main task agent, hidden, tool-free, and streaming-only. It receives only the current Project `MEMORY.MD` envelope plus a complete FIFO-prefix of sanitized pending evidence. It autonomously translates user wording into complete meaning, merges duplicates, applies corrections and superseding decisions, retains active goals/constraints/state, and compresses stale context. Host code never groups, scores, summarizes, selects document sections, or rewrites Organizer content.

The helper streams one decision in a single request. The first user-role
input holds the decision contract and current document. The second holds
the changing base revision, exact ordered occurrence identifiers and
corresponding evidence. This gives unchanged documents a reusable message
boundary while keeping both inputs at the same authority level.
The document portion includes its committed token estimate and the effective
limit. A capacity notice on that revision adds feedback to the changing input
so the Organizer can consolidate older material on the next attempt. The
capacity diagnostic distinguishes the rejected candidate from the saved
document. It leaves the pending evidence and prior document intact.
An `organized` decision supplies a complete initial or consolidated document.
An `edited` decision supplies ordered literal replacements against the current
revision. Each nonblank source must match exactly once in the working text
at that step. Only the model selects the passages and authors the replacements.
The entire result is validated and committed as one document. A failed edit
leaves the prior document and pending batch intact.
An `unchanged` decision keeps the existing document verbatim and omits the
Markdown field. An initial batch of transient inputs can therefore settle with
an empty document and zero tokens. A later batch with reusable information
can create the first document at any revision. Only the model decides whether new evidence
changes reusable Project context. The host verifies the base revision,
exact identifiers selected for this request, durable pending prefix, lease,
nonempty safe Markdown for replacements and the effective document token ceiling (hard maximum
10,000). All three decisions advance the revision, replace the protected
`project_context` envelope and consume exactly the covered rows atomically.
Stale or invalid candidates consume nothing.

The oldest pending FIFO occurrence is the Organizer's only model-provenance owner. Its Task-bound root Session, or its owning root Session when no Task exists, supplies one fenced effective configuration snapshot and its canonical top-level `model`; that same snapshot supplies Provider settings and Organizer budgets for the attempt. The hidden `memory` helper has no independent `agent.memory.model` field. Organization request events carry only Project identity, so automatic dispatch, the manual HTTP action, the `memory.project_organize` Tool, retry, coalescing, and restart recovery cannot select different models for the same pending head. A missing owner, root Session, or canonical `model` is an explicit unavailable settlement and never falls back to Provider history, registry order, environment, or caller identity.

Each pending transaction also publishes a durable organization request. One durable subscriber serializes/coalesces runs and survives scheduling and acknowledgement gaps. A new Session prefix reads the committed document and notice directly. Full inbox validation and counts belong to Project status reads and organization. Project prompt injection includes the complete committed document when it fits the configured prompt budget. Otherwise it omits the document and leaves a `memory.project_read` pointer.

The Organizer reads the document and eligible evidence in one database
transaction. Inbox reads resolve the referenced task and session owners,
source sessions and deletion events in batches within that read. They retain
the original occurrence order and distinguish unresolved ownership from
conflicting projects. Settlement reads the current inbox again before
consuming a prefix.

An Organizer stream is an internal request identified by the oldest selected
occurrence across attempts. Its owner Session supplies configuration, physical
Provider context and usage attribution. Its system instructions come from the
Organizer and request language. Continuous goals and side-chat instructions
remain with the Session's execution participants. The ordered batch and current
document are the Organizer's evidence, even if later inputs have arrived.
An input records the request and its preceding context at capture time.
Preceding message snapshots retain authored text and attachment references.
When both preceding messages are assistant steps for the same parent input,
a step with neither projected text nor files yields its slot to the earlier
trusted user request from that Session. The request comes first, followed by
the substantive step, or the latest step if both were empty. Two substantive
messages keep their original order. This selection applies at capture time
and leaves previously captured evidence intact.
In one ordered Organizer request, a preceding user snapshot may carry
`textFromOccurrenceID` in place of a longer identical text already supplied
by an earlier user input. The Project, Session, message ID, user authorship
and sanitized text must agree. All other snapshot fields remain inline.
The request budget counts the actual projected evidence and coverage arrays.
The durable inbox keeps each complete snapshot. Each new request resolves
references only within its own selected prefix.
Host and application context parts keep their original transcript identity
and are excluded from the speaker's text in new snapshots.
Its position in the inbox says nothing about the work's execution status.
The Organizer preserves the requested durable fact and any explicitly
outstanding work. An absent subsequent receipt cannot establish a pending
save, a failure or a completion. Current note contents are verified against
the original project record.

The Organizer distinguishes Project commitments and explicit handoffs from
the operational history of a single Session. A resource kept for the next
turn stays local to that Session. Transient identifiers, measurements and
attachment references belong in Project context when a reusable result or an
explicit handoff depends on them. The original transcript retains the full
sequence. The Organizer makes this distinction from the complete evidence.

Every Project-memory prompt identifies the delivered conversation and its
execution contract as the authority for work in the current Turn. The current
Project document can already describe a user input awaiting delivery or work in
another Session; those remembered goals remain background until the delivered
conversation or execution contract requests them. This applies with and without
the Memory Tool and to the explicit-read pointer when automatic injection is
disabled or exceeds its budget. The Organizer still captures and consolidates
all trusted inputs through the same durable inbox; this prompt boundary neither
filters its document nor delays organization or changes Session acceptance.

Project MEMORY.MD is a snapshot of captured user-input evidence, not a live
execution ledger. Current progress and completion follow the delivered
conversation, its latest valid Session checkpoint, and subsequent Tool results.
An earlier snapshot's missing or unverified work state cannot invalidate later
observed results. The same authority text accompanies injected content and the
explicit-read pointer, with or without the Memory Tool when context is present.
The frozen prefix and committed document remain intact; this boundary neither
filters historical text nor creates another progress record.

Background organization can finish before or after a main response, independently
of explicit semantic notes and workspace writes. Claims about whether a fact was
saved require current evidence for that fact in the named store. The frozen
prompt and the main agent's tool history alone cannot establish that outcome.

When memory is enabled and the Memory Tool is available, the Session loop
observes the committed Project document and semantic note versions together
at the start of a mutable user turn. The first accepted reply in a checkpoint
window records the observation identifier in a `project_memory_baseline`
Session control event. Existing windows without a baseline start on their next
eligible turn. A subsequent change appends one visible `project_memory` runtime
context part to the incoming message. Its snapshot becomes the next comparison
point in active history, including after reopening. The identifier covers the
Project, trimmed Markdown and ordered note identities, update times and chunk
versions. It includes the current global document only when global memory
is enabled. Changes to another project's global preferences therefore leave
the observation stable when global memory is disabled. Pending input,
leases and organizer revision advances with identical content leave it
stable. A deletion is a change too.

The update signals that prior evidence may be stale. It carries no copy of the
notes and leaves lookup and interpretation to the model. The frozen prefix,
immutable Task inputs and already answered messages stay intact. A change
during tool execution becomes observable on the next eligible user turn.

An automatically injected section with an available Memory Tool is frozen
within the current compaction window, including across process handoff.
Its exact position in the admitted prefix is recorded by the
[Provider](06-provider.md). The Session, Project, checkpoint sequence and
project injection budget must match. The same window also requires the
current global memory setting and its effective injection budget. Disabling
global memory or changing its budget requires fresh assembly. Older windows
without this information retain their history and cannot establish a match.
The current tool surface and memory policy determine eligibility before reuse.
An automatically injected background section supplied without the Memory Tool
uses a distinct window key for compaction. The same policy must still permit
that section when the prefix is replayed. A tool-enabled turn can only restore
its own indexed section, which includes the applicable tool guidance.
An initially empty section remains
empty for that window. The current record is available through the Memory
Tool and the update mechanism above. Compaction begins a new window.

When the Memory Tool is available, the stable instructions distinguish temporary
Session details from saved Project conventions. The model can check the current
semantic record even when the frozen background or an earlier answer contains
an older value. Search results expose the stored kind and optional key for
same-record corrections, plus the matching chunk's creation time. A full read
exposes the file update time. Both timestamps describe storage in UTC and do
not establish when a decision takes effect. The existing project-scoped Tool
remains responsible for these reads and writes.

The main Memory Tool has read access to both sources. Its `search` response
keeps ranked semantic notes in `results` and can also return `projectDocument`
with the current committed revision, a verbatim excerpt and its UTF-16 offset.
Both reads share one database snapshot. The excerpt contains all query terms
in one continuous window of up to 700 UTF-16 code units, independent of note
ranking. Each phrase must occur within a single section. Distinct terms can
straddle level-two headings, which remain part of the original passage.
The reader selects the passage spanning the fewest sections and breaks
ties in document order. `matchingSections` counts
sections that independently cover the whole query. It is zero for a match
that requires multiple sections. `spannedSections` counts the sections in the
selected passage and `partialSection` signals clipping at either edge.
Proximity across sections alone does not establish that rules apply together.
It can contain a correction made in another Session after a note was written.
The notes can also be newer than the organized text. Only an applicable
correction establishes which fact supersedes another. A complete note alone
does not establish that it is current. The full document remains available
through `project_read`. Stage readers and the notes panel keep their semantic
scope. The protected document and inbox stay outside the semantic index.

## Capacity and availability

When the document cannot incorporate pending meaning within the configured ceiling, the system persists `capacity_reached` and emits a durable user-facing attention event asking the user to organize/review memory. Oversized evidence and model-context incompatibility use the same visible, reconnect-safe notice contract.

The desktop banner translates the structured notice status into the current
interface language. Its notice type reuses the generated notice-event contract;
the complete status-to-summary mapping covers all current Organizer states.
The original diagnostic remains unchanged in the shared Feedback details
disclosure, while the product summary, title and controls are localized. This
presentation preserves the existing Project/connection-generation ownership,
organize/acknowledge actions, committed document and pending input.

An open Work Ledger follows committed Project memory notice publications
across service processes. Local delivery and external database wakes advance
one cursor per stream. Each read coalesces new publications by live Project
generation and emits only a refresh notification. The UI reads current
notice state from the Project document, including after acknowledgement
or a successful consolidation.

FIFO applies only to the pending inbox when the Organizer has independently resolved the same closed missing-model configuration as unavailable on two consecutive serialized attempts and pending count exceeds the configured availability limit. A database-persisted exclusive lease carries a fencing token, expiry, current availability generation, and Project revision into both semantic commit and deletion transactions. A competing runtime cannot overwrite an unexpired lease; expiry permits crash recovery, while configuration changes immediately increment the generation and revoke the lease before another organization request is published. Known failed attempts release only their own lease. The first unavailable attempt only records a visible notice and deletes nothing. FIFO never edits Project `MEMORY.MD` and is never semantic organization. Provider request, authentication, transport, timeout, output, parse, capacity, and evidence-size failures are not closed-unavailable deletion authority.

Lease identity and active write authority share one identity predicate. Semantic
commit, pending consumption and notice settlement require that exact lease to
remain unexpired. A known failure releases its still-current identity even after
expiry and persists `retry_wait`, retaining the committed document and complete
pending input. A successor lease, new availability generation or new document
revision fences the old handback. Physical control leases retain their separate
expiry-based settlement contract; this document's failure state is not inferred
from an expired physical grant.

When a successful commit consumes only a prefix of the eligible Project
inbox, that transaction publishes the next durable organization request.
Each batch resolves the next owner's model afresh. This also drains a backlog
after restart when the original input publications have already settled.

An existing Project document and the requested inbox projection are read
in one snapshot. First access to a missing document acquires the writer
and checks its canonical identity again before initialization. The Organizer
reserves the writer for its short lease, status and settlement transactions,
as does notice acknowledgement. Model streaming runs outside those transactions.

The one per-Project background driver coalesces a request that arrives during an
active Organizer attempt into the same scheduled slot. When a configuration
change revokes that attempt, the persisted envelope moves to `retry_wait`; the
old model output cannot commit, and the scheduled slot consumes the already
queued request with the new availability generation before it is released. A
stale attempt cannot erase that redrive, leave an `organizing` shadow without a
lease, or discard pending evidence.

When another runtime holds a valid Organizer lease, a concurrent request reports
`organizing` and the current revision. A single instance-owned timer watches that
lease's expiry without retaining a serving handle. At the deadline the active
Project verifies the same lease and eligible inbox, retires the expired
owner into `retry_wait` and publishes the ordinary durable organization
request in one transaction. Other watchers see the handoff even before
delivery and cannot publish again for that lease. A completed,
revoked or replaced lease cannot authorize another attempt. Teardown cancels
the watch and a subsequent Project open reconstructs it from the stored lease.
An admission cancelled before the background callback starts releases its own
scheduled slot as well.

The unavailable proof is bound to the exact FIFO-head occurrence, its canonical Task/Session owner, the closed reason, and the configured model. One proof may remove at most that head after the second matching attempt; it cannot delete or advance the retry count for later evidence owned by another Task or Session.

The protected notice is available in Project reads and through the Project-memory Server-Sent Events stream. Overlay startup/project switching hydrates it and renders an actionable banner until the user acknowledges it or an Organizer commit clears it. The banner consumes only the confirmed Project-memory projection for the current directory, directory generation, and connection. Pending actions and diagnostics belong to that same scope and notice generation, so a result from a prior notice cannot alter the active notice's controls or feedback.

Generic semantic-memory search, full-text search, write, update, and delete exclude both protected `user_message` and `project_context` kinds. Project `MEMORY.MD` is exposed through `memory.project_read` and `GET /experimental/project-memory`.

## Historical conversation keyword retrieval

Main agents authorized for the `memory` Tool may query historical user inputs and surrounding visible conversation context within the current Project through two observation-only read actions: `memory.history_search` and `memory.history_context`. Both read directly from the canonical `session`, `message`, `part`, and `tool_part_request` tables via the derived version-18 `part.rowid`-keyed `conversation_user_fts` index (reusing `memoryIndexTextV1`, NFC/combining-mark tokenization, and the shared NUL-safe credential/payload sanitizer), scoping ownership exclusively by live `session.project_id` so Project convergence repairs remain searchable. Only real user-authored text inputs in non-`system`, non-deleted Sessions (`role=user`, `author=user`, no `copySources`, excluding host-injected `context`/`control`/`system` text Parts) are indexed and matched; secrets are redacted before indexing, querying, and display, and free-form query text is omitted from logs. Returned records carry `authority="historical_evidence_only"` and enforce strict UTF-16 per-message caps plus a 32 KiB serialized UTF-8 page budget (well below the 50 KiB Tool truncation ceiling) with truthful `hasOlder`/`hasNewer`/`truncated` continuation metadata so retrieved history remains valid structured background evidence rather than current-Turn instructions or authorization. The `compaction` helper remains strictly bound to its current Session snapshot and never receives cross-session historical conversation search, preventing cross-session drift during compaction.

Historical titles are display previews capped at 200 UTF-16 code units, preserving
surrogate pairs. A shortened title carries `sessionTitleTruncated` and
`sessionTitleTotalChars` in search, or `titleTruncated` and `titleTotalChars` on the
context Session. The canonical title and stable Session/Message/Part references
retain their original identities. The full serialized page budget includes all
author, attachment-label and Tool-name metadata, JSON escaping and final
continuation flags. Under actual byte pressure, metadata previews carry
`metadataTruncated`, original `authorTotalChars`, `attachmentCount` and
`toolNameCount` as applicable; label lists retain their real ordered prefixes.
Target text remains governed by its explicit text cap, separately from metadata
previews. The contiguous context window grows from a budgeted target while
reserving the largest final boolean flags. An unrepresentable minimum identity
and target page fails with `RangeError`; it never crosses the Tool truncation
ceiling or returns broken JSON. These projections do not rewrite canonical
messages, attachments, titles, or the derived search index.

Each history read checks ownership and projects visible evidence in a single
database snapshot. A `history_search` hit with `textCoverage="full_message"`
contains the complete sanitized user text in `excerpt`. A partial match,
another visible text Part, or a file Part yields `textCoverage="excerpt"`.
The context flags `hasOlder` and `hasNewer` describe visible messages outside
the returned window, even when the requested window is zero.

For excerpt hits, `matchOffset` locates the selected highlight in the target
message, measured in the same UTF-16 coordinates as `history_context`. The
shared excerpt selection favors nearby distinct highlighted phrases within
80 indexed code units, then the shortest such span and the earliest tie.
Single-phrase matches retain the first occurrence.
`totalChars` describes that complete sanitized projection. The search maps
the highlighted Part by identity and order, including preceding user text
and separators. It reports coordinates only when the Part and joined
projections agree after trimming and redaction. A reader may start directly
at `matchOffset` or subtract space for preceding context down to zero.

`history_context` accepts an exact `messageID` from a Project citation
without a preliminary search. The lookup joins that message to its owning
Session and enforces live Project membership, Session visibility and message
visibility together. An optional `sessionID` further restricts the match.
Both history actions describe this field as an exact session filter.
For a project-wide lookup, providers requiring every key represent the
omitted filter with JSON null. An empty string fails validation.
An inaccessible or missing target returns the same not-found result.

A search hit identifies its source as `history:<sessionID>/<messageID>`.
The citation format, original user-message eligibility and user-authored
text predicate are shared with the conversation reader. A citation identifies
the source record within its Project. Each read checks the current Project.
Resource descriptions, text and binary labels from the Model Context Protocol (MCP)
carry `kind=context`, `source=system` and `metadata.synthetic=true`. History,
rollout extraction and Habit Guard use the original operator text predicate.
Project identity repair rekeys the document, pending occurrences and their chunks
inside the ownership transaction. Conflicting committed documents stop repair.
Editing a source can change the text a reader sees later.

Context messages also expose `attachmentRefs` for project-local file Parts and
completed Tool results. File Parts precede Tool requests. Each request retains
the returned media order, then any additional recorded originals. Each reference
identifies its file or Tool request Part, canonical URL, optional display filename
and originating Tool when applicable. A snapshot can add its byte count and
zero-based `fileIndex`. A read pairs a returned `region` with the `original`
at the same input index, including repeated reads of one image. When the
receipt records a valid crop, the region reference exposes `imageRegion`.
`sourceWidth` and `sourceHeight` describe the oriented original in pixels.
`left` and `top` are zero-based offsets from its upper left, and `width` and
`height` give the crop extent in those same pixels. `outputWidth` and
`outputHeight` describe the delivered crop after scaling and pixel limits.
For a one-pixel source crop, `pixelRGBA` gives the recorded sRGB color and
straight alpha before zoom as `#RRGGBBAA`. This field is present only when
the read measured that color, including when the pixel was transparent.
These values come from that read, including reads inside scripts. The
history query never infers dimensions from a filename or requested zoom.
An explicit snapshot or Office read can identify its original without a
returned media Part.
For `vision_inspect`, recorded input snapshots identify the original
`filePath` at index 0 and the comparison input at index 1. Any grid or
heatmap keeps its own result position. A subsequent read or write can use
the original locator even after a workspace replacement. Older results
without recorded originals supply only the references they actually contain.
An inspected original or the original behind a verified crop can expose
`attachmentRefs[i].read` as a complete single read or batch entry. Its
`filePath` is the occurrence locator. Generic binary images also include
an explicit whole-image region. For script observations the recorded inner
tool identifies inspections. The history query derives these arguments from
the recorded operation, media type and locator without reopening the file.
An ordinary binary snapshot alone does not establish a raster observation.
Attachment writes use the same verified receipt shape as Review. Creations
contribute the `after` reference. Replacements contribute `before` then `after`.
When a direct write fails after committing a file, the terminal `source`
field takes precedence. If absent, the latest whole progress record supplies
the attachment receipt for history and retention.
Script writes retain their original comparison index, including intervening text
edits. A failed or cancelled script can have committed writes. Its explicit
terminal `files` field takes precedence. When absent, the latest whole progress
snapshot supplies those comparisons, as in Review. History and attachment
retention use the same recorded endpoints. The failure remains the outcome.
The optional `filePath` is a bounded, redacted project-relative label.
Writes identify the destination relative to the source session directory.
Reads use the recorded working directory and the executed input position,
including paths changed by a hook. The path must match a recorded workspace
file source in that message. Sources can be shared by repeated reads.
An original and its region share that label. A single full image or PDF
can carry the input index and label while retaining its `result/0` locator.
Use the locator to recover the historical bytes, since the path may now hold
a different version. Pair versions by Part and index, never by name.
For successful `run_script` calls, native reads and vision inspections use
positions across their successful inputs in invocation order. Missing items inside a partial
batch, text and directories keep their positions. Recorded media positions
bind each region or full image even when other Tools returned the same bytes.
An original saved without a media Part remains available by its own locator.
These positions are independent of script write indices and the order of
values returned by the script. History exposes only the references recorded
at delivery, including when an older script recorded just its returned media.
The result comes from the recorded observation, independent of the current file,
script output and conversation text. A reference
identifies the historical resource. The normal attachment reader resolves its
current availability. Search remains a lightweight text and label projection.

For a canonical stored original, `locator` identifies the recorded endpoint as
`attachment:<partID>/<role>/<position>`. For a file Part, use `file/0`. A
generic tool `result` uses its original media position before filtering.
For `original`, `region`, `before` and `after`, the position is the recorded
zero-based file index. Paging cannot renumber these positions. The locator
is an input to single and batch reads and to either attachment field of
a write. Resolve it against the same visible Project history at the time
of use, requiring exactly one eligible reference. The URL remains the
canonical identity for links, verified storage access and write receipts.
The numbered upload index exposes the same file locator. Reads and writes
using it carry the selected occurrence's filename through to their source
receipts even when multiple uploads share one content address. History
search and context retain bounded, redacted display labels. No prefix
matching or separate alias store is involved.
Within one synchronous batch, different positions from the same Tool request
share one lookup of the visible request and outcome in the current Project.
Each locator must identify a unique occurrence. Permission checks and file
execution resolve separate batches, and retries resolve the current history
again. Each file still undergoes its own path and content checks.
The response byte limit applies to whole references. Follow a message's
`nextAttachmentOffset` with `attachmentOffset` and its `messageID` to continue
that list independently of the text offset. `attachmentRefCount` records the
complete eligible count. Nonzero offsets default to zero neighbors. When a
neighbor's metadata exceeds the remaining budget, only its metadata is fitted
to the available space. This preserves the selected target and allows the reader
to continue from the neighbor's identity and complete reference prefix.

The reader pages the target after joining its visible text Parts and
sanitizing the result. `targetOffset` counts UTF-16 code units from the start
or, for negative values, from the end. The target reports its actual absolute
`offset`, `totalChars` and `nextOffset` (null at the end). Pages preserve text
without synthetic ellipses and keep surrogate pairs intact. Nonzero offsets
default to zero neighbors. Explicit neighbor counts still apply. Neighbor
text remains a bounded preview. Offsets refer to the current projection of
the identified message and should be restarted after an edit.

Search queries pass through the same shared sanitizer before FTS matching and response echo, while diagnostic logs record only structural query metrics (such as query length and token count). Canonical user messages and Tool invocation inputs retain their original identities and contents.

## Two-phase progressive cross-session rollout memory, personal preferences, and welcome quick-start suggestions

Cross-session continuation combines a two-phase background extraction/consolidation pipeline with progressive disclosure, personal preference direct editing, context composition attribution, and precomputed welcome suggestions:

- **Phase 1 (Per-Session Rollout and Preference Extraction)**: Non-deleted, non-child root interactive Sessions (`kind` in `assistant`, `root`, `mission`, `parent_id IS NULL`) excluding Mission-spawned sub-tasks (`engine_task.source = 'mission'` with `metadata.actor = 'mission'`) are eligible once neither the root Session nor (for standalone Expert Squad `Task` roots) its latest non-deleted `orchestrator` child Session holds an active `session_prompt_owner` row or unfinished assistant Message, at least one original human request (`role = 'user'`, `author = 'user'`, `copySources IS NULL`) and one completed non-summary assistant reply exist, and the latest activity timestamp exceeds `memory_rollout_summary.source_updated_at`. Standalone `Task` roots merge chronological messages across the `root` Session and its latest non-deleted `orchestrator` child Session. Input preparation strips host-injected static instruction/skill/memory blocks and inline binary payloads, classifies non-human `role = 'user'` runtime control/wakeup turns as `[runtime event: <author>]` rather than `[human user]`, applies `sanitizeMemoryText`, and budgets up to 70% of the active model's usable input window using six evidence tiers (`human` > `assistant_final` > `subagent` > `assistant_commentary` > `context` > `tool`). Streaming extraction runs under a database-persisted lease with retry backoff and supports three explicit dispositions: full no-op (`{ noop: true }`), preferences-only (`{ preferencesOnly: true, globalPreferenceSignals }` for lightweight conversations that express user habits without polluting `Project MEMORY.MD` or `memory_rollout_fts`, stored with `extraction_status = "noop"`), and full rollout + preference signals (`extraction_status = "ready"` with `slug`, `title`, `outcome`, `handoff_summary`, `rollout_summary`, `keywords`, `pointers`, and optional `global_preference_signals`). Re-extracting an evolving Session passes prior `global_preference_signals` for continuity and preserves accumulated `usage_count` and `last_used_at`.
- **Near-real-time handoff triggers**: Background coordination debounces extraction after a root Session turn settles (`rollout_idle_ms`, default 15 seconds), performs an immediate non-blocking catch-up scan of settled sibling root Sessions when a new interactive root Session is created in the same Project, runs a catch-up/retention pass on Project open and explicit `project_organize` requests, and warms existing `welcome_suggestion_cache` locales for the Project after Phase 2 settles. A standby generation may retain its owner during extraction. Discovery, claim and settlement check the root and its companion orchestrator for an active input, a closing inbox or an unfinished local assistant message. Any of these defers the handoff until the work settles. The bounded scan reserves the human request and completed assistant delivery before selecting supporting messages across both Sessions. Omitted history has an explicit marker. An incomplete window retains the previous watermark for retry.
- **Phase 2 (Diff-driven Project and Personal Preference Consolidation with Manual Baseline Priority)**: Before consolidation, unused project rollout summaries whose `COALESCE(last_used_at, time_updated)` exceeds `max_unused_days` (default 30 days) clear stale project handoff fields and `memory_rollout_fts` entries while preserving non-empty `global_preference_signals` on live Sessions so long-term personal habits survive 30-day project handoff decay (explicit Session deletion or preference note deletion still performs surgical forgetting). `ProjectMemoryOrganizer` selects up to `max_rollouts_for_consolidation` (default 64) ready project rollout summaries ordered by `usage_count DESC, COALESCE(last_used_at, source_updated_at) DESC`, computes a deterministic diff (`added`, `updated`, `removed`) against `DocumentEnvelope.consolidatedRollouts`, and streams an update into `Project MEMORY.MD`. After Project organization returns, `GlobalUserMemory` consolidates cross-project `global_preference_signals` (across both `ready` and `preferencesOnly` rows) and explicit `global_user_memory_note` entries into Personal Preferences (`Global USER_MEMORY.MD`, `<= global_token_limit`, default 1,500 tokens). A Project organizer failure interrupts this pass. Each global request fits its model budget and commits only the admitted additions, updates and removals. Disabling memory suspends Project capture and organization while preserving pending evidence and the committed revision. Direct user edits via `PUT /global/user-memory` enforce optimistic concurrency (`expectedRevision`, HTTP 409 `GlobalUserMemoryUpdateConflictError` on mismatch, HTTP 400 on token budget overflow), revoke any in-flight organizer lease, and record `manualBaselineSources` so subsequent background consolidation treats the user-edited Markdown as the authoritative baseline and applies only post-edit `ADDED / UPDATED / REMOVED` diffs without resurrecting manually removed claims.
- **Context Composition Attribution, Progressive Read Path, and Welcome Page Quick-Start Suggestions**: `MemoryInjection` injects non-empty Personal Preferences (`## Global USER_MEMORY.MD`) and `Project MEMORY.MD` within the frozen session prefix while keeping zero static context tax when stores are empty. `SessionContextDiagnostics` partitions injected memory into `systemDetail.userPreferenceTokens` and `systemDetail.memoryTokens` under exact Hamilton integer apportionment, surfaced in the HUD Context Composition popover (with a direct jump from Personal Preferences to `Settings -> Memory & Context`) and CLI `session context` reports. `WelcomeSuggestions` (`GET /global/welcome-suggestions`, `POST /global/welcome-suggestions/refresh`) isolates cached quick-start task suggestions in `welcome_suggestion_cache` by `(scope_key, locale)` (`project:<projectID>` vs `global`), serves cached suggestions in `<10ms` with background stale-while-revalidate streaming synthesis (`LLM.stream`), sanitizes out slash commands, `@` directives, and credentials, and provides a deterministic `launchMode`-ordered starter catalog (`work` | `code` | `mission`) on cold start without firing empty-state model requests. Global generation admits shared preferences only and resolves the global model. Project titles and handoffs stay in the Project scope.
- **Habit-Grounded Delivery Quality Guard (`habit_guard`)**: `prepareTurnCompletion` in `src/session/turn-completion.ts`, supplied by `loop-active-turn.ts`, runs `evaluateHabitDeliveryGuard` (`src/session/habit-guard.ts`) right after declarative `Stop` hooks on top-level user-facing deliveries (`assistant`, `orchestrator`, `mission`, `parentID == null`, excluding RSI replay projects, `system` sessions, `committedToolControl` handoffs, pending `question` clarifications, and short zero-tool conversational replies). Reading directly from the canonical habit stores (`Global USER_MEMORY.MD`, registered `global_user_memory_note` entries, `Project MEMORY.MD`, and `.opencorvus/MEMORY.md` — no parallel habit table), it skips with zero LLM cost when no habits exist or `habit_guard.mode === "off"`. Otherwise, a bounded 25-second streaming reviewer (`LLM.stream` via `collectLLMText`, fail-open on unavailability or invalid output) evaluates the turn's actual user requests, redacted tool ledger (commands, exit codes, edited files, output tails), and proposed reply under strict precedence (`current turn explicit user instruction > project/workspace memory > global habits`). Under default `mode: "intercept"`, violations below `max_interceptions` (1..3, default 2) atomically commit a visible `author: "hook"` continuation carrying structured `extra.habit_guard` metadata to trigger automatic rework; under `mode: "advisory"` or once `max_interceptions` is reached (`exhausted`), the structured `HabitGuardReview` is attached directly to `Message.Assistant.habitGuard` before its single completion commit. Settled occurrences that recovered after an interception record deduplicated `verifier_rejection_recovery` signals in `rsi_friction_event` so RSI can permanently address recurring habit gaps.
