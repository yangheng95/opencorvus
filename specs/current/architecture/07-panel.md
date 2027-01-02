# 07 — Overlay Panels And Task Evidence

`read_agent_message` summaries describe the original selected reading scope in
the current locale: member reports, pre-dispatch operation records, requested
content excerpts and an earlier-page marker. Source counts come from the accepted
request's typed `sources`, with excerpt and cursor context from `evidence_reads`
and `inventory_before`. They do not count returned Messages, successful workers
or completed reads. Running/completed calls share this one display projection;
receiving arguments retain their status, and original failures keep priority.
The producer title, exact input identities and full result remain unchanged.
Requested excerpt counts and the earlier-page marker precede source categories,
so compact rows retain the current read's quantity and unit before truncation.

Compact member text activity retains original Markdown line breaks and indentation
within its existing 360-character transport budget. Historical bounded reads,
full-history projection and live Part updates use the same transport projection.
Only member text previews pass through the existing Marked lexer into synchronous
plain text, then the existing 180-character row budget. Text activity uses the
shared body typography and at most two visible lines; tool rows stay compact. Heading and
inline labels remain readable; list items, table cells and rows retain separators,
while code content retains its symbols. Tool details, paths, errors and the full
original transcript keep their own display contracts. The preview adds no HTML
mount, asynchronous renderer, request, persistent state or migration.

The `/ui` document and its static resources share the server process's
[immutable resource ownership](server-runtime-readiness.md#static-frontend-resource-ownership).
Rebuilding an input directory does not switch a running page's module version;
new server processes capture the new publication. Project and conversation data
continue through their existing dynamic readers and subscriptions.

Work Ledger summary tooltips compute their live relative age with the shared
visibility-gated clock. Only a present tooltip's headline subscribes; hiding it
releases that subscription through the tooltip's existing presence owner. Its
absolute Started/Created timestamp, original title and project folder remain
the same persisted facts, and clock ticks do not reload ledger or Task data.

Selecting a tooltip trigger, leaving it or moving focus away ends both pending
and visible hints. The shared Kobalte tooltip cancels a delayed opening only
for its registered owner, including when the trigger or root unmounts. The
pointer may stay on the selected row while the user types in the composer.
For ledger and usage hints an enter event at the last recorded pointer
position after layout changes preserves keyboard access without opening a hover.
A later hover or keyboard focus can show that row's summary again.

Shared Checkbox, Switch and Radio roots establish their own relative positioning
context in `selection-control.css`. Their visually hidden absolute inputs remain
anchored to the visible control during native keyboard focus. A nested scrolling
form therefore scrolls its content rather than the enclosing dialog frame; its
header and actions keep their layout. Selection state and native keyboard behavior
remain owned by the existing input primitives.

The shared SegmentedControl uses the installed Kobalte native radio-based
segmented primitive, with one caller-owned value. An intentionally unchosen
initial value remains unchosen; activating a selected segment cannot clear it.
Each visual item owns one native input and its primitive-registered label, which
provides the input's name and original whole-item hit area. The same input click
owns the existing repeated-activation callback, including keyboard Enter; Space,
directional selection and group Tab behavior remain native. Unmodified Home/End
retain the existing first/last enabled-input focus navigation without changing
the selection. Escape retains its enclosing surface's normal ownership.
Official `data-checked` and the actual input's `:focus-visible` drive the existing
selection, counts, focus-ring and density tokens. Hidden inputs and label hit
areas are positioned within their own items; the unique group name isolates instances.
There is no nullable toggle implementation, parallel selection state or global
keyboard routing for this capability.

A complete `message.moved` bundle transfers the original Message and Parts from
its named source Session to their authoritative target positions. Source-side
full or Part-first projections retire before the target bundle is applied; a
new target order key is part of this transfer. Ordinary full replay and a Move
already owned by the target still require the existing order key. The Task tree,
member input/activity projection and open member transcript consume that same
original bundle, preserving IDs and full content without a second Message.

The shared workspace-location parser owns the current document's refresh input.
Task locations use `taskID`; Session locations use `sessionID`, `sessionKind` and
`directory`, with `experience` for Chat/Work. Mission restore reads the original
Session identity and Mission status before using the same explicit navigation
lifecycle. A global Composer launcher records its product pillar and conversation
target, so a refresh preserves explicit creation intent over an older saved Task.
Explicit Project Home navigation uses `surface=project` and `directory`. Refresh and
browser history reopen that directory through the ordinary Project selector and
restore that page's authored launch mode when it has a Project draft.
Empty launchers and drafts predating mode capture use the Project's current
Composer preference. Opening an existing folder
explicitly navigates to that Project Home after directory admission, including
from Missions and Space. A Settings folder selection keeps the underlying
surface. A composer underneath Settings gets the selected Project Home
address, while Missions and Space keep their own locations. Returning from Missions or Space
to a Project launcher retains this identity. A Task history entry uses the same
exact global Task lookup as startup, including for an archived Task.
Startup captures the location before workspace initialization can clear it.
Settings hydration retains the saved directory preference but starts with an
empty runtime directory. A healthy transport cannot make reactive capability
readers treat that preference as an already admitted Project. The ordinary
explicit-location owner accepts its original scope; without a locator, default
directory resolution accepts the saved choice. Hydration preserves the complete
persisted settings receipt, including that directory and saved Task preference.
After locale hydration, the first healthy connection restores an explicit
location through its ordinary navigation owner before default-directory
discovery, including a document which first started offline. A newer selection
owner supersedes that launch intent. Until the initial workspace resolves,
an unpublished selection has no Composer draft key. The launcher and its
editable draft become available only when the workspace resolves to Home or
the operator enters a launcher. A published source immediately owns its
normal selection loading and draft lifecycle. Its actual project scope owns subsequent
initial data loading. The same initialization owner consumes the launch input
once; subsequent reconnects hydrate the current workspace. A cold start without
a locator still discovers its default and restores its existing saved preference.
An empty saved Task preference keeps the discovered Project Home and its creation
actions. A saved Task identity uses the existing exact global reader independently
of activity-list paging, archive visibility or status; list order and an active
Task do not create a navigation intent. When that exact global read succeeds and
definitively confirms the saved Task no longer exists, the client retires the
stale `workspaceTaskID`/`workspaceDirectory` preference under its current
authority and selection epoch and remains on the discovered Project Home rather
than selecting another Task or blocking launch with a workspace-link error.
Genuine exact-read or hydration failures still retain the current localized
resource diagnostic without erasing the saved preference, and explicit
`?taskID=...` URLs continue to report `WorkspaceLocationError` when their target
is absent. Navigating within the same project to Project Home, a Chat/Work
Session or a Mission, archiving/deleting the saved Task, or leaving/deleting a
referenced Project (matched by normalized directory key) clears stale saved Task
pointers.
The visible-period monitor distinguishes transport health from a completed
workspace recovery, so a healthy probe by another caller or an initialization
failure cannot retire pending recovery. It is registered after the initial
attempt even when that attempt fails, and keeps the existing single-flight probe.
Launch discovery retains the registered project inventory when its optional
scan root is missing or is a file: `root` keeps the authored launch path,
`defaultDirectory` is empty, and no substitute project is selected or created.
Other filesystem errors retain their actual error contract.
Explicit work and Project Home transitions push distinct same-origin locations.
The current owner normalizes its entry in place. Retiring a background selection
leaves the active board or Space location intact. Only explicit launcher navigation
publishes its launcher target. Other query/fragment data and History state retain
their existing values.
The address carries no credentials or message bodies and creates no execution.
Existing Task cold-start preferences retain their separate host-settings role;
there is no additional localStorage selection cache or persisted-format revision.

Task, Chat and Mission hydration share the existing `boardStore.taskSwitching`
projection. App directly binds the non-blocking header progress indicator and
the conversation region's `aria-busy`/description to that one state. The
indicator has a localized conversation-loading name and indeterminate
`progressbar` semantics while active; its idle projection is hidden from the
accessibility tree. No second DOM-writing effect or synthetic percentage owns
the loading presentation, and the fixed indicator reserves no layout space.
While connected, a Composer waiting for the selected record uses the same
loading label during hydration and the subsequent exact read. Its current read
error and archived reason keep precedence. The new conversation launcher only
applies before a work source is selected. A selected Mission keeps its Mission
heading while its intent is hydrating.

Invalid or conflicting location parameters produce the existing localized
diagnostic after settings and locale hydration. Connection and sidebar loading
continue, while that rejected navigation consumes the existing workspace epoch
and does not restore an unrelated saved Task on startup or reconnect. A later
explicit sidebar selection uses its ordinary admission and replaces the locator.
The original rejected-location exception is the single volatile
`workspaceLocationError` value. App renders its localized inline Feedback with
the existing diagnostic Disclosure; the next admitted workspace selection retires
that error. Logging alone is not the visible error contract.

A well-formed location whose actual resource read fails follows the same
localized failure contract and leaves connection monitoring, capability
reconciliation and later navigation active. The existing Task selection failure
surface owns Task hydration errors rather than duplicating its summary. Startup
and reconnect Task restoration share this settlement. Failure publication belongs
to the real API authority and admitted selection epoch: superseded Task restores,
Chat/launcher navigation and Mission pre-reads retire their late failures. Mission
hydration transfers to its ordinary navigation owner after the pre-read; the
pre-read epoch cannot suppress an error from that new owner. None of these reads
creates a replacement conversation or changes durable execution recovery.

Task refresh resolves `taskID` through the same global Task index reader's exact
identity filter before publishing a selected source. An exact `taskID` reads the
retained Task, including its archive metadata, while ordinary index queries keep
their active-only visibility. Directory scope and deletion facts apply to both.
That identity filter precedes the list limit and preserves the original Project
directory; the first ten rows are not the resource authority. The shared selector requires a complete, consistent
directory owner before reactive consumers can observe the Task. A paginated
index publishes its `hasMore` alongside its rows. Neither partial nor complete
active lists classify a retained selected Task as removed. Its exact reader owns
archive metadata and read failures. A committed local archive/delete leaves only
the matching current Task through the ordinary selection cleanup; list refresh
does not own that navigation.

Locale catalogs resolve relative to the executing module, whose source `utils`
and published `assets` directories both sit beside the `i18n` directory. The
document route does not supply the locale resource base. The static startup
surface owns real frontend errors and unhandled rejections until the renderer
mounts, retaining the original diagnostic and a page reload action. Native
environment preparation failures keep their existing native retry command.
One startup lifecycle hands readiness and listener disposal to the renderer.
Its critical copy is compiled from the same locale catalogs into the document,
including initial markup, progress accessibility text and recovery controls.
The entry reads the sole host settings source before mounting, selects that
locale for both startup copy and the full catalog, and applies saved theme/zoom
before the first component measurement. Locale changes redraw the same real
startup progress or original error; they do not translate technical diagnostics.
The mounted initializer consumes those prepared settings and retains its existing
API/connection/workspace initialization and hydration callback ownership.
Initial application mounting registers its Solid root disposer before constructing
components. A failed initial tree releases that root and the existing module
listeners, restores the same static startup surface, and rethrows the original
error to its startup owner. Its original reload action remains usable; successful
mounting alone hands error ownership to the running application.

Provider rows display model counts, summaries, complete ID tooltips and model-ID
search from the same public catalog used by model selection, through the existing
modelsForProvider reader. Configuration remains the source for model editing and
field intent; inherited catalog models are not copied into configuration. Missing
catalog data, catalog read errors and applicable Provider projection issues render
an unknown count and localized model-list status. A successful explicit reload
restores the catalog presentation. A catalog count does not prove authentication
or runnable model availability.

## Composer availability

For an opted-in Chat or Work conversation, an empty composer may preview one
next message. The preview stays outside the draft and the transcript. An
unmodified Tab accepts it through the existing draft transaction only while
the destination is still empty. Escape dismisses it. Input method composition,
mentions, attachments, quotations and the inbox retain priority. Sending an
accepted draft uses the regular submission path.

Composer model groups retain each connected catalog option's canonical label
beside its fully-qualified ID. The visible list and literal search consume that
same option; search covers model label, model ID, provider ID and provider label.
Within a provider group, options with the same label show their model IDs in
the list, including in filtered views. The compact Composer button presents
the selected model's ID in that case and retains the fully-qualified identity
in its accessible name and tooltip.
Closing the Composer model picker clears its search after dismissal, model
selection, navigation to Providers or a scope change. The next opening starts
with the complete available list and focuses the search field.
ArrowDown from that input enters the first mounted matching model option;
ArrowUp enters the last. The shared SearchField result navigation hands off
actual focus, and the existing Listbox owns navigation and explicit selection.
A localized hint describes that entry and Enter selection through the input's
accessible description. An accepted empty result keeps focus in search.
The model selector and Provider discovery match every whitespace-separated query
term literally across each candidate's existing metadata fields, in any order.
The shared metadata matcher retains canonical option IDs and list ordering;
blank input retains all candidates. Provider rows keep their existing field
scope, including model IDs only where the row already supplies them.
Listbox typeahead uses that visible model label for prefix navigation. Selection
and persistence continue to use the fully-qualified model ID.
The selector distinguishes a failed catalog read from an accepted empty list.
It shows the canonical read issue beside the current query and retries the
same scoped read. Previously accepted models remain available, and a retry
that removes its focused button returns focus to the query field.

Project file listing, content/source-content, file status and text/file search
GET readers use the existing Project identity admission independently of
executable model bootstrap. They retain the selected Project directory,
relative-path and canonical physical-path boundaries, exact absolute-source
validation, original file errors, content revisions and actual Git/process
owners. The exact file save, create, upload, copy, move and delete routes also
use Project identity independently of executable model availability. After
their original request validators, they await the same project-scoped plugin
initialization used by full bootstrap. Original path/root protection,
no-overwrite publication, loaded content revisions, atomic writes, configured
formatting and canonical file events remain owned by the existing File API.
An already active Runtime retains its listeners; a cold file operation does
not claim full Runtime initialization or admit model execution.

Workspace search and `POST /file/replace-plan` share ripgrep flags, glob
precedence and line boundaries. In `packages/opencorvus/src/file/replace-plan.ts`,
both the request and the plan carry `scope: "matches"`. Supply the original
query options, replacement and 1–500 targets. Each target includes its path,
a nonempty list of reviewed matches and `excludedLines`. A match identifies
the one-based line, line-relative UTF-8 byte range (`startByte`, `endByte`)
and exact `text`. Excluded lines take precedence over selection.

The planner rechecks file identity and expands captures against the current
editable revision. Only reviewed tuples that still match can change, even
when another hit appears on the same line. A missing target, changed entry
or stale selection raises a write conflict and requires a new search.
Preview and confirmation use the returned changes, per-file counts,
`nextContent` and `totalReplacements`. The preview must still be current when
the confirmation opens. The dialog identifies the reviewed paths and counts.
While it is open, file events may refresh the search results. On confirmation
within the same work selection and search scope, only the original per-file
plan runs. Changed entries produce conflict receipts alongside successful
writes to unchanged files. Each subsequent `PATCH /file/content`
carries the plan's `expectedRevision` and `expectedEntryIdentity` for validation
under the file write lock.

Refreshing the same workspace query retains dismissed files and unchanged
dismissed rows, including when starting another conversation in that project.
Selection changes still invalidate in-flight requests and replacement plans.
With dismissals active, search reports the visible count and
offers to restore hidden matches, even when all matches are hidden. Restoring
clears those exclusions together and updates the preview within the current
filters. Only explicit confirmation writes the reviewed replacement.

Raw attachment capture and local-directory reference creation use the same exact
Project identity admission. They retain their original validators and canonical
AttachmentStore publication without requiring executable model availability;
conversation creation and prompts retain full Runtime admission.

The independent Task turn-artifact catalog GET uses that same Project identity
admission as immutable artifact byte reads and Session artifact readers. It reads
the existing completion occurrence, message ownership and canonical catalog,
retaining Task-to-Project checks and the original artifact contracts without
requiring an executable model.

VCS information, local branches and diff GET readers use the same Project
identity admission independently of executable model bootstrap. Information
and branch selection query the existing physical Git branch reader for their
current checkout. Runtime BranchUpdated subscriptions keep their original
owner/disposal. Branch switching refreshes the existing owner against the
physical checkout before returning fresh information. Git mutation and streamed commit
message execution retain their existing runtime and prerequisite contracts.
The server in `packages/opencorvus/src/project/vcs.ts` binds destructive Git
actions to the exact review under the project Git write lease.

- Discard takes a nonempty `entries` list of distinct literal paths with
  `expectedRevision` and `expectedEntryIdentity` from status. The revision
  covers the index and worktree record, physical entry identity (or absence),
  mode, modification time and file bytes or link target. The server rechecks
  the entire selection for unstaged, conflict-free changes and both expected
  values before writing. A stale review yields `VcsReviewConflictError` with
  reason `file_changed`. Tracked files are restored from the index to the
  worktree. Untracked deletion requires `includeUntracked: true`, a physical
  parent inside the root without redirection and the reviewed file or symlink
  identity. The server checks the revision again immediately before unlinking.
  The response includes the reviewed `discarded` entries and fresh Git state.
- Stash listing pairs each mutable selector (`%gd`, such as `stash@{0}`) with
  its full object identifier (`%H`, returned as `oid`). Apply, pop and drop
  require both `ref` and the reviewed `expectedOid`. The server resolves the
  selector under the lease. A missing or changed object yields
  `VcsReviewConflictError` with reason `stash_changed`. Apply uses the reviewed
  object directly. Pop applies that object, then verifies the selector again
  before dropping it. A conflict at that point can leave applied changes in
  the worktree. Refresh the review before retrying. Success returns `ref`,
  `oid` and the updated Git state.

The environment panel settles the active project's path and Git information
independently under the same request owner. A failed read retains its original
diagnostic, while the other read can finish normally. A last confirmed Git
snapshot belongs to its directory and connection; the panel labels it during
a Git read failure. It can keep the separate worktree reader available, but
does not supply current prerequisites for opening Git mutation actions.
The existing Work Ledger branch notification refreshes this same metadata when
it matches the active directory. A new connection also revalidates active
metadata already projected in the panel. A confirmed branch change retires
the open or pending branch menu. Opening it again reads the current branches.
Opening the environment panel joins an in-progress metadata read for the same
directory, API authority and selection. Explicit refresh and a changed project
still establish a new read.
While the environment panel or Git dialog is open, committed file notifications
for the active project refresh the same metadata. File changes arriving during
a read or Git action share one pending refresh, which keeps its directory and
connection ownership. Both the environment Git dialog (`TaskDirBar`) and the
Right Dock Review commit drawer (`ChangesPanel`) share one commit form
(`VcsCommitForm`) and one commit controller (`createVcsCommitController` in
`services/vcs-commit-controller.ts`), requiring an explicit boolean `stageAll`
parameter and binding the confirmed branch, staging scope, selection epoch, and
API authority revision. The controller retains the written subject, and the
commit button and shortcut require the current report of a dirty worktree.
An accepted commit clears only the submitted revision of its subject, refreshes
empty-form scope confirmation once the prior commit settles, and locks commit
submission when an external branch or scope shift occurs while an active draft
or streaming generation exists. Edits made during the request keep their text
through settlement and reopening. Reopening with an empty subject can generate
a new draft, and Regenerate remains explicit. Commit and Push strictly separates
local commit failure (`commit_failed`), local commit success (`committed`), push
failure after an accepted local commit (`push_failed`, retaining the committed
SHA and exposing an explicit Push retry), and full push success (`pushed`); a
retired connection or selection after local commit cannot start a push under a
new authority. Generation previews stream in the subject field. Its successful
terminal message replaces the editable subject. Failure or cancellation keeps
the previous subject. Generation feedback is scoped to that attempt and cleared
by typing manually. Git write feedback retains its own operation scope.

File Editor initial read failures retain one current original thrown value
under the existing target, API authority and load/reload generations. Shared
Feedback presents a concise localized hint, full original HTTP diagnostics
and explicit Retry through the existing reload operation. A repeated retry
failure replaces that record; success or target retirement clears it. Loaded
draft reload failures keep the original draft/leave safeguards and action-error
ownership. The single action error retains its original cause beside one message
key, translated when rendered in the current interface language. Save conflicts,
an unavailable original file and other save failures present concise operation
feedback while the full original error, HTTP response and request identity stay
in Details. Drafts retain their original save/reload/leave safeguards. A failed
reload presents a concise hint and complete diagnostics through
shared Feedback; its bounded native scroll region leaves the loaded editor
available. The leave dialog reads the same action error. Save conflicts retain
their existing meaning and write preconditions. No automatic retry loop or
parallel file loader is introduced.

Shared CodeEditor keeps original CRLF, LF and CR separators as line-boundary
metadata beside canonical CodeMirror Text. Changes map surviving boundaries
and give new boundaries the loaded file's first separator (LF for a file with
no separator). Only removed or overridden format facts join CodeMirror's
existing mapped undo history. Serialization combines the current Text with
these boundaries, so small edits preserve mixed endings and undo restores
deleted separators. External values use canonical Text equality before any
document replacement; format-only updates keep the text and cursor intact.
File drafts, artifact edits and exact-byte file revision/write contracts share
this one serialization boundary; no second raw-text draft or undo stack exists.
File Editor keeps its compact visible filename while its text reader, Markdown
preview and outline, and close action share a name derived from that filename
and the complete project-relative path (absolute location for source files).
The filename stays first, including an original attachment display name. The
existing file-path label representation preserves significant whitespace and
control characters. Identical title and location appear once. Target changes
update the existing reader's accessible name through its current configuration;
this presentation does not change file identity, navigation or draft ownership.
The shared editor theme also styles the original CodeMirror search-panel close
button with the existing icon-control size, reserved end space and keyboard
focus treatment. CodeMirror retains the query, localized panel and close/focus
behavior; no parallel search panel or state is introduced.
The native search and replacement fields commit their current values to that
same query on input and change, so pasting or other value edits are available
to the first subsequent search or replacement command rather than a later keyup.
After a native replacement changes the document, CodeEditor also displays the
command's existing localized announcements, including the actual replacement
count. The same transaction owns that result; the UI does not recount matches.
Query changes, further edits or selection changes, closing search and editor
reconfiguration retire this feedback. CodeMirror retains the single screen-reader
announcement; its visible copy does not announce the result a second time.
Code views offer a localized, pressed-state line-wrap control, enabled by default
for the lifetime of the mounted reader. Shared CodeEditor surfaces and both sides
of DiffArtifact's MergeView use one wrapping primitive. It reconfigures only the
wrapping extension in each existing editor and reveals its current selection;
document content, line-boundary metadata, undo history and search state retain
their existing owners. With wrapping off, the existing editor scroller permits
horizontal reading. The choice is view-local rather than a persisted preference.
MergeView's two columns keep their allocated width when wrapping is disabled;
each existing editor scroller owns its horizontal position, while the original
Merge root and search panels keep their vertical scrolling contract.

File Editor renders base64 image content from its existing FileContent response
through the shared PreviewableImage and image preview host. Image viewing is
separate from text editability: images carry the existing read-only badge while
text files retain CodeEditor, citation ranges and save admission. Other binary
content keeps the existing non-editable description. The file-image container
owns its bounded layout and scrolling; there is no additional fetch, image
cache, file mutation or parallel preview implementation.
An explicit File Editor reveal with still-owned focus lands on the existing
image preview trigger or, after PDF rendering, its existing reading controls.
The same preview focus owner handles Markdown and retires stale file or
connection results. Other image and PDF surfaces keep their focus behavior.

The workbench requests `GET /file/content?includeDiff=false` for project files,
including reloads, disk comparisons and preview dependencies. These reads return
the same current bytes, revision and resource identity before Git baseline lookup.
The default and explicit `includeDiff=true` retain Git changes and baseline errors
for editable text. Absolute-source reads have their own unchanged route.

Project and absolute-source file readers decode existing text candidates with
the shared strict complete-byte util decoder: a Unicode BOM selects UTF-8 or
UTF-16LE/BE; files without a BOM use UTF-8. Display retains the original BOM,
Unicode characters and line separators. Malformed encoding or decoded NUL uses
the existing binary response with the original byte size. Existing media and
binary-extension classifications still precede text decoding. Only valid UTF-8
bytes without NUL admit editable revisions and resource identities. BOM UTF-16
text is read-only and returns before the Git UTF-8 baseline/diff path; original
downloads stream the unchanged source bytes. The UTF-8 byte predicate guards
text saves after the existing path,
read-only and revision checks. Submitted strings must also round-trip through
UTF-8 exactly; NUL and isolated UTF-16 surrogates produce FileInvalidPathError.
Successful atomic writes and revision receipts share the same validated bytes.
Configured text formatting belongs to the save itself. File.writeText awaits the
single Format.file operation while holding its existing file locks, captures the
actual final content/revision, then publishes its edit notification. The response
describes that captured commit even if an external writer subsequently changes
the file. FileEditorPane adopts the returned formatted body only while its submitted
draft still owns the editor; a newer draft remains intact. File creation formats
text explicitly. Attachment saves, upload, copy, move and removal retain their
original byte-transfer semantics; edit notifications do not mutate these files.
Editable project text carries an opaque `resourceID` from the admitted canonical
path, independent of the bytes and their revision. When a save response cannot
establish its outcome, the editor reads the same target without repeating the
write. It accepts the observed revision only when the resource ID still matches
the editor's base and the disk text exactly matches the submitted draft. That
observation establishes the current file state; a different resource or text
keeps the draft and offers the existing disk comparison. A newer draft remains
separately editable against the confirmed base.
File and file-search HTTP response declarations reuse the existing domain error
schemas, including validator bad requests, file path/not-found/conflict errors,
upload errors and ordinary internal failures. File status also publishes the
original GitSourceEnumerationError shape. Canonical OpenAPI, generated SDK types
and API reference derive from those declarations; they do not change runtime
error status, payload or file mutation behavior.
The opaque content revision and FileWriteConflictError definition are shared with
the Tool observed-byte precondition. This extraction preserves the GUI's existing
resource-identity/byte algorithm and response shape. Tool read receipts remain
Session-scoped runtime facts; they do not create another persisted editor baseline
or change the GUI's cross-process save ownership.
Existing source bytes entering Edit, text Write, and ApplyPatch update/move
operations use the shared fixed strict UTF-8 decoder before text replacement,
overwrite or before-comparison publication. A UTF-8 BOM remains original text;
literal U+FFFD is valid. Unsupported or malformed source bytes return
TextDecodingError / INVALID_TEXT_ENCODING with encoding utf-8 before mutation.
An observed raw-byte revision, including one naturally recorded by attachment
copy, does not establish text encoding. Original attachment copy, new string
encoding, pure deletion and committed-byte/formatter receipts retain their
existing contracts. Public Patch byte readers use the same decoder; batched
updates validate their source records during preparation before writing files.
Valid replacement characters, BOM, empty content and line separators retain
their original text. Dedicated image/PDF previews and existing extension/MIME
classifications keep their contracts; no alternate encoding is guessed.
The bounded Read, Task codebase and both Skill supporting-file readers also
decode original text strictly before publishing text pages or observed-byte
receipts. In-memory paths pass authorized bytes to the shared page reader;
streamed supporting files share its fatal decoder, retain original BOMs, validate
through the final flush and explicitly settle source/decoder/readline errors and
closure. Invalid encoding uses the existing TextDecodingError and
INVALID_TEXT_ENCODING contract; a literal U+FFFD remains valid original text.
Page limits never exempt later bytes from validation. Canonical Read passes its
original media declaration to the same strict page decoder. The shared util
textEncoding policy selects explicit UTF-8 or UTF-16LE/BE BOM first, then a
declared charset, then UTF-8. Ordinary local, codebase and Skill sources have no
media declaration and retain their strict BOM/UTF-8 contract. Binary readers keep
their declared contracts. At most three prefix bytes are buffered across chunks. The
same native decoder/error wrapper serves complete and incremental util reads;
fixed UTF-8 mutation sources do not select an encoding from their BOM.
The same text-file admission checks every actual source chunk for U+0000,
including content after the first 4096 source bytes and outside the page. It owns
the single binary-extension list and the existing first-4096-source-byte control ratio
for UTF-8 and other supported ASCII-compatible encodings;
streamed Skill reads classify the actual stream rather than a second pre-read.
BinaryTextFileError / BINARY_TEXT_FILE reports extension, NUL (with zero-based
source byte offset), or control admission, separately from invalid encoding.
For explicit UTF-16, zero padding is encoding rather than U+0000; complete code
units are admitted in byte order, with one pending byte across chunks. A NUL
reports its first encoded byte. The control ratio uses complete code units in
the first 4096 source bytes, including the BOM, with the same greater-than-30%
threshold. Odd trailing bytes and unpaired surrogates reach the strict final
decoder flush. Page shape, source citations, UTF-16 columns and the 50 KiB UTF-8
display budget remain unchanged. A successful UTF-16 read records original
bytes but text Edit/Write/ApplyPatch still require valid UTF-8 source bytes.
Frontend-design attachment reads use the same strict incremental text decoder
and byte admission across the complete original, including beyond their existing
200000-source-byte display prefix. A split character is held for validation with
later bytes; only complete prefix characters are displayed, and the truncation
notice counts all undisplayed original bytes using the selected source encoding
and the common original BOM length. The initial Unicode BOM is omitted
from this tool's display as before, while file pages retain their BOM. Invalid
encoding returns its explicit attachment-read error. Canonical Read and Provider
attachment replay share the declared-charset selection policy while preserving
their own output bounds. Task image/PDF/ZIP signature guidance and specialized media paths keep
their roles. Literal backslash escapes, numeric zero and the word NUL are original
text; the host neither strips control bytes nor invents replacement file content.

A native browser or computer screenshot in an expanded tool result uses the
same authenticated FilePart thumbnail as other image attachments. Its caption
identifies the capture kind, occurrence filename and available page or window
facts. Page addresses are shown once. Opening a thumbnail uses its canonical
original, and a failed rendition exposes the shared localized retry action.
The raw input and output remain independently readable and copyable.

Structured inline tool attachments carry their declared original filename into
first canonical materialization, using the same byte store. String-only binary
output retains its anonymous publication contract; existing canonical receipts
and caller-owned display aliases keep their separate provenance meanings.
Read sources resolved from canonical attachments carry origin=attachment. The
latest visible user message in the same session that indexes this exact project
URL may identify a single upload name, including Unicode and punctuation. The
declared media type and storage extension must agree with the published blob.
Single and batch reads use that name for the source, snapshot, image result
and named download. In a mixed batch, a text attachment uses the title from
the source bound to the same tool part and path. A region read displays the
returned detail at its input position, even when that batch also reads the
original. Image navigation follows these positions across non-image sections.
If the message identifies several names for the same URL
or the upload cannot be identified, the stored reference is authoritative.
The original publication metadata is immutable. Only unnamed uploads use the
existing generated-name policy. Staging-filename safety rules do not filter
display labels. URL,
shorthand and the current Project store's physical blob paths use that same
authority; metadata is read after physical-path permission admission. The store
recognizes its own database-scoped directory and blob names, not arbitrary hash
filenames elsewhere. Windows blob aliases resolve to the canonical stored name
and path. Metadata sidecars remain ordinary files. Missing canonical
metadata keeps its actual failure instead of silently presenting a storage name.
Source path/range/symbol identity is unchanged. Sources shows the attachment name
and localized attachment caption, and opens its exact absolute path through the
existing read-only source reader. The file target's optional displayName is a
presentation annotation; content loading, write admission and navigation resource
identity still use directory/path/sourceAbsolutePath. A display-name change can
update the target/reveal without reloading its file content. Ordinary project
file sources retain editing. Ordinary Sources and body references use the same
file-workbench classifier: project-relative and project-contained absolute paths
open one project target, preserving drafts across repeated citations. External
absolute paths retain the source reader. Explicit attachment sources retain their
original display names and source targets. Existing persisted source snapshots
are not rewritten.
The saved attachment excerpt dialog prioritizes its original filename and excerpt.
Its exact physical source location is available in a localized, initially collapsed
Attachment storage location disclosure. Ordinary project source locations remain
directly visible; open/copy resource identity and stored excerpts retain their values.
Composer uploads preserve every supplied nonempty original filename before
metadata is stored; generated paste names apply only to unnamed inputs. Physical
staging names remain the AttachmentStore's responsibility.

Message file parts preserve the original filename in their stored identity.
Within a message, same-name file parts use
localized position labels derived from the complete original file list and
stable part IDs. Image-strip and body partitions share that same list; message
boundaries reset the positions. Review labels, media accessibility and named
download actions use the display annotation. Original filenames, authored alt
text, resource URLs, editor filename inputs and actual download names retain
their published values. A display annotation does not create another file
identity, reorder parts or change the resource cache.
The ordinary file picker includes the image, audio and video families consumed
by the existing media renderer. Composer image-preview controls receive the same
display annotation as their chips while retaining the original image alt and
download identity. Audio and video attachments show their display filename above
the existing native controls, including same-name position annotations. Their
original-download action continues to save the original filename.

Image preview carries a declared filename separately from authored alt text and
display annotations through its single state. File parts, project/document images
and screenshot attachment projections supply that file identity to the shared
preview. Its download uses the declared name with the existing export filename
sanitizer. Media without a declared filename leave naming to the browser; an image
description or webpage title never supplies a download filename.

Work Artifact receipt provenance failures use the canonical
`WorkArtifactReceiptSourceError` name and structured receipt identity. The shared
Tool failure presentation localizes its compact headline and actionable message;
the original diagnostic and canonical metadata remain in the existing details.
The same complete canonical diagnostic can be copied from the tool's Feedback
action through the existing clipboard controller and sole host writer. Copy
confirmation and failures stay local to that mounted action and current value.
The fixed icon size keeps localized copy confirmation from reflowing the
diagnostic column.
Historical generic errors retain their recorded facts without text-based reclassification.
Canonical tool-execution failures named `TextDecodingError` use one localized
headline and explanation for unsupported original encoding or invalid bytes.
The shared presentation does not infer a particular encoding or byte defect from
the diagnostic string; the recorded message, origin and call data remain intact
in the same details disclosure. Live failures and persisted history use this
same presentation, without rerunning tools or rewriting messages.
Canonical `tool-execution/RunScriptWorkerError` failures use their existing
`canonical_error_metadata`: `worker_exit` with an integer `exitCode` names the
actual localized code, while `worker_result` names the missing valid result.
The primary message retains the localized diagnostic-disclosure hint; the exact
original message and metadata remain in Details. Recognition uses these typed
fields rather than diagnostic keywords. Live and reloaded rows share this reader.
Native browser and desktop failures with a recognized protocol name and
`canonical_error_metadata.code` use a localized cause and recovery hint.
The tool header and body share this presentation. A matching row header
supplies the title once. The event owns its error accent, and the original
diagnostic remains available for reading and copying.
Other canonical, non-cancelled Tool failures use one localized compact summary
and a diagnostic disclosure hint. The original failure message, origin and call
metadata remain complete in the existing details; a historical classification
does not supply a more specific user-facing cause. Tool diagnostic details use
a named, keyboard-focusable bounded reading region with native scrolling.
Known named errors and cancellation retain their existing presentation contract.

Stored PDF, DOCX, XLSX and PPTX parts keep their chronological file chip
and a distinct original download. The filename opens the right dock's File
tab. Project tree entries, file citations, composer attachments and original
document actions in delivery cards share that tab's navigation and unsaved
draft ownership. A project file uses its authorized path. An attachment uses
its canonical resource URL and verified reference with its selected filename.
It does not participate in project disk watches or editable drafts.

The existing PDF.js reader takes the current PDF directly. Its shared font
measurement canvases stay outside the application layout, including when
multiple document languages have created distinct text contexts. Each page
builds its selectable text layer off-document. The current render attaches
the original nodes to a stable focus host after canvas, text and links are
ready, so measuring the next run does not reflow the conversation. Office Open XML
files use the format-specific @silurus/ooxml browser reader, loaded on demand
with its local WebAssembly parser. Word uses continuous pages, Excel uses the
native sheet viewport, and PowerPoint uses individual slides with speaker notes.
Word review comments use the reader's original text and anchors. Users can
read and locate each comment, including matches after body search results.
Search, zoom and navigation address the opened original. The bounded reading
store keys page, sheet and viewport intent by resource and API authority.
Expanding the File pane promotes the same mounted reader to the in-app
workspace. Fitting a sheet uses the occupied extent, including chart anchors.
Automatic sheet fitting follows the active worksheet with a legibility floor.
Explicit width fitting follows the full extent. Manual zoom keeps its scale.
The read-only formula bar follows the native worksheet selection. A single
cell exposes its address and original expression or value for inspection and
copy. Range selections do not scan their contents. Blank and incomplete
selections remain distinct from numeric zero.
Slides open fitted to the available page area, including changes in height
when search or speaker notes are visible. Width fitting remains selectable.
The main slide and the collapsible, virtualized overview borrow a single
presentation. The reader owns its lifetime. Navigation and search select
the same slide and keep its thumbnail in view.
The pinned Office viewer clips automatically placed outer bar labels to the
whole chart, preserving text in the margin above or beside the plot.
Changing the opened resource retires pending reads and the previous viewer.
These read-only views leave the delivery's approved renders and downloadable
bytes intact.
User-message decodable text attachments also keep a compact, initially
collapsed filename disclosure. Expanding loads the shared ResourceTextPreview
with its complete read-only document and original download. Collapsing releases
the reader; reopening uses the same canonical resource and authorized cache.
An expanded message text attachment and a draft text preview each project the
reader and authorized original download from one current resource. A transport
failure shows one retry with its full diagnostic. Accepted bytes restore the
reader and original link together. An unsupported text encoding keeps the
download available from the accepted original bytes. Direct external links keep
their own navigation URL. The current source, authority, and shared Blob cache
are used for retry. Pending retries keep their localized action and keyboard
focus, and guard repeated activation. Accepted text receives focus when its
originating retry still owns it. Restoring a preview's download link leaves
activation to the user. Independent authorized original downloads (generic
attachments, folder manifests and recorded binary versions) read only on explicit
activation through the shared authorized resource cache and download primitives.
One persistent button retains focus, named retry, complete failure diagnostics
and busy state; its explicit retry performs the download. Source, authority,
selection changes and disposal retire the current action before delivery.
Short documents use their natural reading height; the editor's internal
scroller bounds longer documents to the viewport. Other
file presentations and unknown binary formats retain their current behavior.
ZIP project originals, attachments and formal Task resources share one explicit
member disclosure. Task delivery previews and their source-snapshot browser use
the same inspector: its already verified complete binary bytes provide the owned
Blob on explicit disclosure, retaining file information and original download.
Member filtering derives an ordered view from that accepted directory through
the existing Unicode term matcher: each whitespace-separated query term must
match the same member's original path literally, in any term order. The localized
search field describes that term separation. It retains original names and member
objects, keeps archive totals separate from matching member counts, and uses the
shared SearchField for input and clearing. A zero-match query has its own
localized result, distinct from a genuinely empty archive. Resource retirement
clears the query; filtering never rereads or extracts the archive. Column headers
remain visible inside the existing member scroll region.
It reads the original resource through the current authorized read primitive and
the pinned zip.js central-directory reader, preserving member order and decoded
archive names without interpreting them as filesystem paths. Sizes describe
declared uncompressed bytes. Directory viewing performs no extraction or integrity
verification. Explicit text/PDF/PNG/JPEG member reading identifies the original central-directory
index, including duplicate names, and validates its complete accepted metadata.
The pinned reader verifies the member CRC while streaming into an actual output-byte
limit. Its single policy bounds archive bytes, member count and each selected member.
The existing strict text reader accepts this owned Blob directly, with one scoped
download URL, and reuses original/source and CSV/TSV table presentations.
Text table reading uses a separate lifetime owner: a temporary member download URL
can retire while its query, sorting and page remain in the existing bounded
conversation presentation record. A private scope on the accepted archive and
the original central-directory index identify that member's reading record.
Reopening a member within that archive restores it; another member has its own
record, while retiring or reloading the archive starts a new scope. Opening a
member still defaults to source view. URL-based text readers retain their
existing accepted resource-cache identity and download lifetime. PDF and
PNG/JPEG members share one scoped binary object URL for their bounded original
Blob and original member download. PDFs use the existing lazy PDF reader for
format validation, pages, contents and search. PNG/JPEG members use the existing
PreviewableImage trigger and the single ImagePreviewHost for native image decoding,
dimensions, zoom, reading rotation and original download. Source retirement closes
the global image preview only when it still holds that member's exact scoped URL,
then revokes that URL; unrelated image previews keep their existing owner.
The single member MIME policy selects these declared formats by the original path.
Other binary, encrypted and directory entries retain metadata presentation. Closing the disclosure
releases its accepted archive and member; reopening reads the original again.
Closing the member dialog restores its current row trigger and preserves filtering. Typed
limits and invalid-archive errors retain original diagnostics, a localized retry,
and the separate original download. Closing an active read, changing resource,
authority or selection, and disposal retire that read before presentation.
The shared error-detail formatter preserves nested `Error.cause` diagnostics
and aggregate members with their original HTTP and request identities. Ancestor
cycles produce an explicit reference diagnostic; committed configuration errors
continue to use the canonical public receipt projection.
Authorized image, audio, video and PDF reads expose the same explicit source
refetch through their current resource, retaining captured authority and shared
Blob ownership. Localized Feedback includes complete read diagnostics, a named
retry action and its busy state. Composer and queue image failures occupy
the same thumbnail slot as a healthy image. The named warning button opens
a popover with retry and scrollable details. Removal stays directly available
on the composer chip. Long attachment lists scroll independently of the input.
Media decoding and PDF parsing retain their separate lifecycles.
The shared PDF reader expresses page and zoom limits with guarded aria-disabled
buttons and removes unavailable actions from the Tab sequence. Reaching a limit
keeps the current button focused, allowing native Tab navigation to continue.
Its existing completed canvas/text/annotation paint fact also owns page visibility
and localized loading status. Initial loads, page changes, zoom and rotation retain
page geometry while painting; only a completed current render becomes readable.
Manual zoom retains the current page position at the leading edges of the
reader after the new scale renders. Scroll boundaries still constrain the
restored position. Explicit page changes and document links retain their own
navigation targets.
Fit page is one zoom intent shared by project files, attachments and delivered
files. It derives its scale from the current PDF page's rotated viewport and
the reading region's content width and height, and recomputes on page or region
changes. Inline readers retain a fixed maximum height budget and compact short
pages using the current rotated page's fit-width height plus the existing padding.
This allocation depends on content width and unzoomed page geometry, never on
the derived Fit page scale or observed region height. Manual zoom above fit width
uses the full height budget. Project-file panes and expanded delivery views retain
their allocated workbench height. Fit views
may shrink below the manual 50% minimum; destination views retain the existing
250% rendering maximum. An XYZ destination with zero or null zoom retains the
actual current scale. Manual zoom switches back to its bounded numeric intent
and retains the reading anchor. Fit page explicitly reveals the whole page.
Within PDF, Word, Excel and PowerPoint readers, F3 or Ctrl/Meta+G repeats the
document search. Shift reverses its direction. With an empty query these keys
open the current find field. Enter repeats the search inside that field.
The reader owns these keys only while focus is inside its subtree, and the
previous/next match buttons expose the same accessible shortcuts.

Nonimage file chips open an existing Dialog for review before submission. The
shared util/text-mime classifier serves both model text projection and review:
text MIME types, structured JSON/XML, supported application text types and known
text filenames with octet-stream metadata use ResourceTextPreview as File preview
artifacts; other formats retain FilePart media or original-download presentation.
When a downloaded interactive artifact is attached again as `application/octet-stream`,
the shared text policy recognizes GeoJSON maps (`.geojson`), Jupyter notebooks
(`.ipynb`), Mermaid diagrams (`.mmd`) and unified patches (`.patch`) by filename.
Readers preserve the original bytes and apply the existing strict text decoder.
JSON Lines and NDJSON (Newline Delimited JSON) use this same text policy: `.jsonl` and `.ndjson`
filenames with octet-stream metadata, and explicit `application/jsonl` or
`application/x-ndjson` media types, retain readable original text. Classification
does not parse multiple records as one JSON document or rewrite their line endings.
The existing strict decoding, canonical identity, text-copy, provider projection
and bounded ZIP member contracts apply to these originals as well.
The canonical file-preview text publication schema accepts that same classifier
with the original MIME and filename. Canonical project, URL, media type, size
and resource identity remain subject to the existing attachment verification.
The PDF publication branch retains its declared PDF contract.
History preserves its existing image, PDF and media presentation priority,
including SVG images, before choosing decodable text for other file types.
The generic stored-attachment Dialog uses the same FilePart image classifier
before selecting decodable text. A declared SVG remains an image here even
though its XML bytes are decodable; its existing safe display rendition and
original-byte download keep their separate identities.
FilePart and the user-image partition share one media classifier. An explicit
MIME type's normalized essence selects the presentation; URL media suffixes
apply only when that declaration is absent. Original filenames and MIME metadata
remain intact, so a text or generic binary original with an image, audio or PDF
suffix uses its declared text review or original-download presentation.
Historical text `FilePart` entries with a server `file:` URL are current-file
references. Their localized read action opens the existing read-only file
workbench with the selected conversation's server authority and exact path.
The historical message text retains the contents captured during execution.
User history selects the attachment actions from the message's actual role.
The continuous member transcript retains that role on its projected file parts,
so local references, stored folder references and captured text use the same
actions with the member panel's media sizing.
Composer capture resolves the Windows .ts source/transport-stream ambiguity
before upload: only octet-stream, video/mp2t or video/vnd.dlna.mpeg-tts metadata
on a .ts file enters complete-byte strict UTF-8 and standard binary-control-byte
classification. Valid text is uploaded as text/plain with its exact original
bytes and filename; binary input retains its supplied type. Other file types and
already stored references retain their existing metadata and capture behavior.
The shared text reader receives the original complete MIME declaration from draft,
message and file-preview artifact references. The common util text decoder selects
a Unicode BOM first, then the declared charset, then the UTF-8 default. It uses
standard encoding labels and strict complete-byte decoding. Malformed input or an
unsupported charset shows localized encoding feedback with the original download and guidance
to save a UTF-8 copy, since repeating the preview would read the same bytes.
The draft preview footer offers the original download once its bytes are accepted;
history and file artifacts retain their original download/export actions.
This read-only decoding contract does not change storage, model read tools or
file editing and saving encodings. ACP replay and tool-result attachment projection
use the same encoding selection with their own documented projection policies.
Text readability does not override a declared image modality in model input. SVG
remains readable XML, while actual user/tool model image parts use the shared image
preparation pipeline and its resulting media type. Original MIME parameters and bytes
remain on the attachment used by preview, download and ACP replay.
FilePart's PDF content loads the same PdfPreview on demand, including canonical
attachments; they do not depend on a host PDF plugin. The composer's constrained
body scrolls independently of its header and footer, keeping Close visible.
The shared PDF reader's pinned PDF.js worker honors declared ActualText in
its single text extraction path, so selection, streamed text layers and find
consume the same original Unicode source while keeping glyph positioning.
The dependency patch covers modern/legacy and minified/unminified workers;
named properties, nested spans and Form XObjects share that contract. Original
PDF bytes and font mappings stay intact. The non-UI `check:pdf-text` checker
parses real PDFs through all four installed worker distributions.
Encrypted PDFs use that loading task's password callback in the same reader.
A localized, nonmodal password form handles its initial and incorrect-password
requests. Submitting clears the transient input and continues the existing task;
source replacement/unmount retires the request and its input. Passwords are not
stored or sent to the host or model, and downloads retain the encrypted original.
The current document generation owns callback submission and focus; file editing
reuses its existing preview-focus admission for the password controls.

The shared PDF reader serves attachments, file editing
panes and file-preview artifacts. In Fit page mode, PageUp/PageDown in its
focused reading region or selectable text layer use the same adjacent-page
navigation and retain reading focus. The existing page state and completed
paint own readiness and first/last-page bounds. Modified keys and focused
inputs, annotation links and controls keep their own behavior; numeric/fit-width
zoom retains native within-page scrolling. The Fit page control and reading
region expose the same localized keyboard guidance and applicable shortcuts.
When a focused text layer retires during a resize, the persistent reading
region retains keyboard focus. PDF excerpts preserve the text layer's explicit
line breaks within each selected page. A comment in progress owns its captured
excerpt across layout repaints of the same document. Changing the document or
conversation, explicit page navigation, cancellation or a new selection retires
that excerpt. An unconfirmed text selection belongs to its painted layer.
In continuous mode multiple pages can share one final scroll position. The
explicit destination remains current across layout changes until the reader
scrolls to a different position. Manual scrolling selects the largest visible
page by area. Ties favor the earliest page in reading order, or the latest
page at the bottom of the document.
The same reader exposes the document's original outline through its current
PDFDocumentProxy and one owned resource. A bounded, independently scrolling
contents region in the existing header preserves original titles, order and
nested hierarchy. Internal targets invoke the existing PDFLinkService destination
path; valid external URLs use the existing external-URL policy and link channel.
That owned navigation retains a contents entry's current focus. Annotation targets
move focus to the actual painted text layer with preventScroll only while the
original trigger still owns focus, then restore the PDF viewport's target position.
This keeps outer attachment and workbench scroll regions independent.
PDF artifact preview dialogs use the existing shared frame height
bound, with their body, artifact wrappers, reader and viewport consuming the
remaining flex/grid space. The same bounded PDF layout applies to interactive
deliveries and inspected resources, including source snapshots. Fit page
therefore measures the actual visible PDF area after toolbar and contents,
while ordinary inline readers retain their natural-height budget.
Structural entries remain visible, and an empty outline has explicit localized
feedback. Closing contents with Escape returns focus to its current toolbar
control. Source replacement retires outline results and closes its presentation;
metadata failures retain their actual diagnostic and a current-document retry.
The same reader provides document-wide find. Its local Ctrl/Cmd+F opens the same visible find
bar instead of the outer conversation search. PDF.js PDFFindController owns text
extraction, normalization, original offsets, result counts and cross-page selection;
the existing page navigation adapts its selected page. Enter/Shift+Enter and the
previous/next match actions navigate results with localized pending, count, empty
and wrapped feedback. Matches map to the existing public TextLayer items and
browser CSS Custom Highlight ranges, retaining original text and selection.
The localized Match case, Whole words and Match diacritics checkboxes send their
reader-local values through that same PDF.js find event and immediately
recalculate the current query while retaining the control's focus. Their default
values are false. Closing/reopening find retains the options for that document,
while source replacement resets them with the existing controller lifecycle.
Canonical PDF readers retain the query, options and find-bar visibility in the
same bounded reading record as page, zoom intent and rotation. Explicit reader
actions publish this complete intent; default mounts and cleanup do not replace
it. A returning controller recomputes matches through the same PDF.js find event
without changing the saved page, scrolling or taking focus. User find commands
retain their normal cross-page navigation. Match counts, text and selected-match
ordinals remain owned by the current controller, not the reading cache. Ordinary
unscoped file, editor and archive readers retain their source-reset contract.
The library owns word boundaries and diacritic normalization; no second matcher
or modified document text is introduced.
Each reader owns its controller, event bus and highlight registrations; source
replacement/unmount retires them. Only its own PDF viewport scrolls to a selected
match. Closing find clears its presentation and returns focus to the reading area.
Draft text review uses the content-sized reading layout of message attachments.
Short text fits its content. Long text scrolls in the viewport-bounded editor
with the complete document and keyboard navigation available.
Image chips keep their existing full-image preview and folders remain references.
Review is read-only and retains the original draft and attachment list. The
dialog retires with its selection/API authority or attachment row, and closes
back to its current visible trigger. Attachment groups, visible labels, review
titles and localized removal names share one display label. Exact duplicate
filenames receive a localized position prefix derived from the current attachment
list; unique names retain the original filename. Removal recomputes these labels
from that same list. Display positions do not rename stored attachments, original
downloads or submitted file parts, and do not claim file-picker selection order.
When narrow composer chips need ellipses, compress shared filename prefixes
before distinguishing text and reserve space for extensions. Keep the full
display label in the tooltip and accessible name. Recompute shared prefixes
from the current draft, without splitting graphemes.
The shared attachment Dialog retains the supplied draft reference's display label
in its heading, reading controls and download action names. Its accepted reference
still supplies the original download filename and media identity. URL-only
Markdown previews instead derive their loaded heading from verified metadata;
authored link text does not replace that original filename.
Keyboard removal keeps focus on the next surviving removal action (or the
previous one when removing the tail); an empty strip returns to its composer.
This handoff retains the current selection, API authority and draft scope, and
does not take focus back after another control acquires it.

Composer run controls use the config service's currently owned snapshot as the
saved value. The parallel slider keeps its thumb mounted across numeric updates;
its local interaction draft synchronizes with that snapshot when a save settles
and when the editor opens. A rejected write restores the actual value, while a
committed-mutation error retains the receipt's real configuration. Busy saves
retain focus and expose their state, with repeated edits guarded by the existing
save owner. Keyboard submenu entry focuses its slider; its interactive content
allows native Tab and Shift+Tab between the slider and diagnostic disclosure,
while Escape returns through the existing menu lifecycle. Localized failure
feedback sits with the control, keeps the original diagnostic in a bounded,
scrollable disclosure, and retires with a new attempt or selection/API authority.

Server-relative canonical attachment links in Markdown and composer attachments
use the shared attachment preview host. It reads the verified canonical reference
through the current authorized API connection. Images open directly in the
single ImagePreviewHost. The selection owns only the image revision it opened.
When streaming replaces a Markdown attachment link, the attachment dialog and
its image preview resolve the opener in the same conversation window by
Session, message, exact resource URL and occurrence within that message.
Dialog retains ownership of focus restoration and visibility checks. A retired
selection or API authority cannot redirect focus into another conversation.
Text, archive and media use the existing strict text reader and FilePart readers.
Document references transfer to the File tab after metadata resolution.
Other inline PDFs retain their original download beside the reader.
Download-only sources use a compact dialog with one filename, the file type,
localized original byte count and the shared original download action. The reference endpoint
projects AttachmentStore publication metadata; transport Content-Type and URL
suffixes do not determine the original media. Canonical links preserve the
conversation and never send its credentials to an external browser. Selection or
API authority changes retire the preview and its pending metadata read. Original
downloads retain exact bytes and filenames; directory manifests share the existing
`.directory.json` filename projection with directory cards. Ordinary external links
retain their existing capability admission. Sources continues to use the read-only workbench.
An attachment address identifies bytes, not the name of every file sharing them.
For canonical links and embedded images, the current card's file parts and tool
receipts supply the name when they agree on a single filename for that address.
Other cards and link prose are not sources of identity. An ambiguous or absent
name leaves the canonical reference in effect. Historical and live deferred
tool states keep the complete group of stored attachment references when it
fits after result metadata in the existing 4096-byte state budget. Raw input
uses the remaining budget. Larger groups stay in the full tool result.
Explicit named `downloadUrl` links instead activate the existing
OriginalFileDownload owner directly. The shared Markdown resource slots retain
the authored anchor label, rich content and title, and mount its adjacent local
status. The same authorized byte reader, filename, selection and connection
ownership serve ordinary download buttons and these links. Enter and pointer
activation retain the original anchor and focus; remounting retires its listener
and pending action. Busy and initiated feedback are localized, and initiation
does not claim filesystem completion. Query-free canonical links remain previews.
The file workbench prioritizes the exact filename in its compact heading and
text editor's accessible name; a long parent directory cannot consume the space
before the filename. Explicit displayName values remain authored presentation
labels without further path splitting. Ordinary filenames use the existing
server-path syntax and retain every character. The heading's full-path title
keeps the resource location available without changing its identity.
Saving a stored attachment from the file workbench uses its attachment
filename, even when a Markdown link supplies a different display label.
For ordinary project files whose target path differs from that title, the workbench
also shows the target location on its own full-width secondary row. Same-named files in different directories
remain visibly distinguishable after leaving the Explorer. The filename and dirty
marker retain their own row; a long path truncates on its separate line and remains
complete in accessible text and the original title. This reads the existing target
under the server's path syntax, with no new navigation or resource identity.
Read-only absolute Sources retain their existing authored name, badge and full-path
title; internal attachment storage locations do not become new heading content.
The conversation summary, Review, Explorer and file workbench share a single-line path
label for filesystem names. Spaces at a path segment's edges and repeated spaces
use explicit escapes within a quoted representation. The same representation
supplies accessible names. File selection, reading, writes and downloads retain
the original path and filename. Authored display names retain their own wording.
Review search matches the displayed filename, directory and path label alongside
the original recorded paths, using the same per-record matching as change types.
Explorer applies that same representation to tree rows, search rows, path hints
and selection names. Search result labels use the same canonical project path as
activation, according to the server's path syntax. A complete displayed path label
resolves by exact comparison against the same type-filtered project index and
returns the original path.
Explorer operation descriptions, target details, results and path error summaries
use that same label. Editable values and every file operation retain original paths;
the empty project-root path continues to use the localized root-directory name.
Body-reference click delegation also retains the exact already parsed path
attribute, including whitespace decoded from an authored Markdown destination.
Empty-attribute validation does not supply a trimmed replacement resource.
In conversation bubbles, human-authored text keeps inline emphasis and
strikethrough delimiters visible so that operators and identifiers survive.
Links, images, code and block structure use the shared Markdown grammar.
Completed renders and worker blocks distinguish human input from formatted
replies and documents, even for identical source text.
Automatic code-span file links retain separator-only tokens as literal code:
slashes and backslashes without any path component do not identify a file.
File citations with a recognized extension and a valid line, column or range
retain ordinary spaces inside the path, including repeated spaces. Other
multiword code spans remain literal.
When inserting a known project file from the editor, tab, Explorer or workspace
search, the composer uses a code span only if the shared parser can identify
the exact path. Otherwise it writes an explicit project link with the literal
filename encoded separately from the line or range. A display title alone
does not establish project ownership. Existing messages retain their text.
They also retain a single slash/backslash-rooted word, and any multi-component
token beginning with exactly one backslash, as literal code unless a recognized
file extension or explicit cited line identifies a file. More separators in a
compound escape do not establish file identity. Commands, routes and escape
notation therefore keep their authored presentation without a word list.
Explicit relative, drive-qualified, UNC and other existing path/location
rules retain their links; authored Markdown destinations and Sources keep their
separate explicit identities. This is one shared renderer rule, not path admission.
Known file-format evidence includes JSON Lines (`.jsonl`) and NDJSON (`.ndjson`) destinations and
path-like citations. They retain the same project/document origin, exact decoded
filename and existing cited line/column/range grammar as other known files.
Inline conversation and artifact Markdown has no containing-file base. The
shared Chat/Work guidance and publication tool therefore describe local file
links and path-like inline code as current-project identities. When the same
answer cites a read from an attached ZIP, an inline code path can also identify
an exact archive member as described below. Content presented
from a saved Markdown file resolves that file's document-relative references
before presenting actionable links inline; its disk content may retain those
references. A verbatim relative spelling can be explained in a fenced code block
alongside the actual project or attachment link. Inline images use tool-returned
canonical attachments and named original downloads use their downloadUrl. The
host retains its existing file-origin resolution and project-boundary errors.
After URL/resource classification, local Markdown file destinations and document-relative
image paths decode URI components exactly once. Encoded filename characters such as
`%23`, `%26` and `%2B` become literal `#`, `&` and `+`; `%2523` retains a literal `%23`.
The shared local-path decoder also retains a percent sign that does not start a
two-digit hexadecimal escape, as in `chart-100%.png`. Encoded bytes require valid UTF-8.
Authored line/range suffixes are parsed before decoding the filename, and the file API
continues to receive the exact filesystem path without additional URI decoding.

Ordinary project-file keys and absolute containment share the server-path lexical
normalizer with project-directory identity. Dot segments reduce against the
selected directory, including return into the project and root clamping. Windows
directory-prefix comparisons retain their existing case policy; the remaining
filename preserves case, whitespace and POSIX backslashes. Same-file citations
retain the draft resource while advancing the requested range/reveal; move and
delete admission use that same key before reconciling the returned location.
Explicit external/attachment source targets keep their original read-only path.
Lexical normalization does not infer physical symlink or hardlink identities.

File-content Git comparisons derive one literal worktree-relative path from the
already admitted lexical full path. One porcelain-v2 status snapshot supplies
the changed entry and HEAD identity, including an explicitly unborn branch.
Exact NUL-delimited tree entries select the original blob from that commit;
only an initial branch or a successful exact-path tree query proving a new file
(including a prior directory or gitlink at that location) admits an empty baseline.
Exact mode/type pairs distinguish regular blobs, symlink blobs, trees and gitlinks;
unknown pairs and Git/protocol errors retain the existing HTTP error
contract. Content, physical revision, permissions and original patch labels
keep their reader contracts; raw citation spelling is never Git object syntax.

Project file content projects an attachment's canonical displayName from the same
AttachmentStore metadata for text, binary, image and PDF reads. Body path links
therefore retain the original filename in the toolbar and accessible preview
labels, without making that label a resource key. A persisted Source's explicit
display label remains its annotation; ordinary references use the current loaded
content label. The existing resource/generation loader clears previous content
before another read. Header tooltips retain the actual path for same-name
attachments. Missing canonical metadata is a FileNotFoundError with a metadata
diagnostic; it is not replaced by a storage-name label. Ordinary copies and
metadata sidecars retain their file-path labels. Absolute source-content remains
an independent read-only byte reader. Historical absolute file observations in a
promoted Project resolve through that Project generation's committed promotion
receipt when its destination is the current worktree. The full relative suffix
selects the published file; current disk existence at the old address does not
select a resource. Original citation paths, semantic IDs and Tool evidence stay
unchanged. External paths retain their exact absolute-file contract.
Canonical attachment HTTP responses read the same verified reference and bytes,
and use that reference's declared MIME, preserving parameters for supported passive
preview types and Office sources. Filename extensions do not select response media.
Responses retain the original filename through RFC 5987 UTF-8 Content-Disposition. Office source
types come from the qualified profile registry and use attachment disposition
for editable Office sources, including direct links in messages; PDF and other safe preview types
remain inline, while types outside the supported inline set and Office registry,
including active SVG, remain download-only octet-stream with nosniff.
For a PDF File Preview artifact, the shared PDF toolbar names the actual
preview file from the published source's optional filename in the current
product language. The authored title and download list keep their own identities;
an Office source and its derived PDF remain distinct, with the original bytes
and existing preview navigation unchanged.
Canonical image display requests `image-display`; the server reads the verified
publication media and selects the existing `image-preview` rendition for SVG:
lossless WebP, at most 4096 by 4096 pixels, without enlargement. It shares
AttachmentStore's single image-rendition pipeline and namespace cache with the
unchanged `screenshot-browser-thumbnail` profile. Raster display returns the
verified original bytes and dimensions, including sources larger than 4096 pixels;
filename suffixes do not select a rendition. Originals and metadata remain
the canonical bytes. Every request verifies the original before using a cached
rendition. Generation consumes the bytes from that same read. The server keeps
immutable WebP blobs in a process-local cache keyed by database namespace,
canonical source URL and profile. Preview and thumbnail jobs share at most 16
entries and 32 MiB of retained results. Concurrent requests reuse an active job.
Failures and oversized results leave the cache after the job settles. Restarting
the process discards its cache. FilePart also owns composer thumbnail presentation
and uses the same image reader.
Failures inside the shared image-generation pipeline return the named
`AttachmentImageRenditionError` with HTTP 500, canonical source URL, the selected
rendition profile and a stable explanation. An SVG `image-display` request selects
`image-preview`, which is the profile reported by that error. The original native cause remains in server
diagnostics; public data contains no native message or physical path. Generation
covers sharp processing of the verified bytes. Storage and integrity failures
retain the attachment storage error contract.
Failed history thumbnails show a named warning with a separate original
download action. The warning opens the same preview diagnostic and retry
popover used by the composer. Full media views keep inline error feedback.
Automatic file image remounts reuse a named rendition failure in the same
bounded resource cache as successful previews, scoped by connection revision,
attachment URL and variant. An explicit retry requests a fresh rendition.
History retains original download access on preview failure. The original
and other variants are independent. Transport failures remain retryable.
Source stat and derived-cache publication errors retain their ordinary storage
error contract. Upload continues to preserve raw bytes independently of image
decodability, and original downloads remain the same verified resource.
An expanded Media image uses the available workspace width instead of inheriting
the compact Markdown image's 720-by-420 limit. Images retain intrinsic dimensions
up to that width; tall images use the existing body's vertical scroll so their
labels can be read at width, with the original header actions still visible.
Inline media cards keep their compact overview. An expanded Media audio player
uses the available body width to lengthen its native seeking track. The same
audio element owns playback, pause and position through workspace open/close
and resizing. Expanded Media video uses the available body height while keeping
its original aspect ratio. Filename, native player controls, original download
and caption share that body layout; the compact 420px video limit applies inline.
Workspace open/close and resizing retain the same native video element and position.
Canonical Media audio and video readers retain their native playback seconds across
reader retirement, scoped to the canonical publication/resource and current API
authority through one shared native media reader lifecycle. The mounted media
element owns all live playback state. Only a loaded
finite-duration reader retires its position into the existing bounded reading
store; a returning reader seeks once after native metadata loads and remains
paused until the user starts playback. Changing the source or reader identity
retires the prior native element. Ordinary unscoped audio/video attachments and
live streams keep their existing playback contracts; positions do not persist
across application reloads.

Image preview requests the canonical `image-display` representation through a
shared URL helper, including when message MIME is absent. FilePart, the image
gallery and the global preview host use that single mapping. Download reads the authenticated original,
retiring pending work on close, request replacement or API authority change;
it does not save a raster representation under the original SVG filename.
Explicit Markdown image-file links and path-like image codespans use the shared
project-file recognition list and the existing workbench admission. The image
extensions accepted by that list follow the File reader's image formats, while
external URL and inline Markdown image semantics remain unchanged.

Project and absolute-source file reads also return PDF bytes through the same
FileContent base64/mimeType contract. Encoded PDFs remain read-only under the
existing write admission. File Editor lazily loads the shared PdfPreview used
by FilePreviewArtifact and FilePart, retaining one PDF.js document/canvas lifecycle, resource
authority, page and zoom controls. The current viewport ref owns its resize
observer so error recovery observes the replacement node. Resource errors are
checked before reading a failed Solid resource. A pending navigation is read
only when its intent exists. A positive observed viewport width starts page
layout even before an inline reader has content height; zero height preserves
pending reading-position restoration rather than withholding the first width.
Original parse/resource diagnostics remain visible through Feedback. No synthetic Artifact is created
for a file source, and no second PDF renderer or file-read endpoint is added.
The current PDF document/page remembers only visible, stable top/left reading
offsets. Hiding a pane cannot replace them with zero-size geometry; reopening
restores them after the current-width page paint and layout animation settle.
Changing the document or page resets that local position. PDF and CodeEditor
share the existing finite ancestor-animation decision through the animation
utility; no global PDF history or conversation-follow controller is introduced.

Delivered and inspected PDF artifacts additionally retain their last explicitly
selected page, zoom intent and rotation under the existing canonical artifact
reader key and API authority revision. The one conversation UI store bounds
these in-memory views to two hundred entries. A new reader seeds its view after
the actual document loads; Fit page retains its intent and derives a fresh scale
from that reader's allocated region. Page, zoom and rotation controls, search
page changes and completed owned document destinations record the current view.
Initial paints, resizing and retirement do not write this record, so an untouched
inline reader cannot supersede a later Dock choice when it unmounts. Mounted
readers keep their own live navigation; this is return-reading state, not live
view synchronization. Within-page scrolling and find queries keep their current
component lifetimes, and reload releases these artifact views. Message attachments,
project files and ZIP member readers retain their existing local lifecycles.
The shared reader's localized Rotate control adds a document-local clockwise
90-degree reading offset to each page's original rotation. Canvas, TextLayer,
AnnotationLayer, fit geometry and internal-link coordinates use one PDF.js
viewport factory. Turning the view retires pending navigation and old render
layers, returns to the page origin and reveals an active selected find match
through the existing reading-position scheduler. Page changes retain the offset;
source changes reset it. Rotation never rewrites or persists the original file.
The page field accepts a whole page number within the loaded document on Enter
through the same page change as the previous and next controls. An invalid draft
retains the current page and shows the available range. Escape or leaving the
field cancels its draft.
The loaded reading viewport follows the controls in the Tab order and precedes
author links, with a localized name that includes the file, current page and
total page count. It uses native keyboard scrolling and the shared focus outline.
The same page render also owns PDF.js TextLayer from that page's streamed text
content. Its display viewport shares the canvas page geometry independently of
canvas pixel density. Local transparent text styles enable native selection and
copy, including the library's rotation and user-unit dimensions. Only actual
text runs are selectable; the positioned layer's blank container cannot begin
a selection through unrelated PDF content-order nodes. Replacing a
page, zoom, width or source cancels both render tasks and removes the old text
nodes; read-position restoration waits for both current layers. There is no
second PDF parser, server text copy or optical character recognition path.

The same render owns PDF.js AnnotationLayer for HTTP(S) and internal Link
annotations. External URLs pass existing externalUrl admission and the main
document anchor opener. PDFLinkService resolves internal names, references and
page indexes within one immutable document per click; the local destination
mapper translates XYZ/Fit variants through the target page viewport and shared
zoom bounds. Navigation intent, document generation and render disposal protect
source/page changes and explicit same-value zoom commands. The canvas, text and
annotation paint is triggered after the resolved destination is ready, including
navigation between headings or links on the same page. The final paint restores
the target reading point after moving focus.
Each detached annotation container is removed on cleanup and may only be
attached by its current render. Annotation dimensions and rotation share page
geometry; keyboard links retain original labels or a localized accessible name.
Unresolved destinations show localized Feedback within the toolbar header,
leaving the document readable. Script, form and non-link actions are outside
this reader contract; there is no separate PDF history or external opener.

Text file-preview Artifacts use the existing resource's ready state to admit
CodeEditor. Successfully loaded zero-byte text is valid content and displays the
same read-only editor as nonempty text. Loading and resource failure remain
separate from content truthiness; no replacement characters, alternate attachment
contract or parallel loading state is introduced.
The shared ResourceTextPreview places visible Find and Go to line actions beside
each accepted text reader, including draft previews, historical attachments and
file-preview artifacts. Its source toolbar also presents the existing localized
read-only Badge, matching the accepted editor's actual input contract. The actions
consume the current CodeEditor's navigation handle and retire with it. They retain
the same source, editor, query and readonly
contract; loading or failed reads do not create a second navigation owner.
An expanded text File frame allocates the toolbar's natural height and the
reader's remaining height in one grid, retaining the editor's status and native
search panel inside that reader. PDF and natural-height attachment layouts keep
their own existing geometry.

The main Composer owner derives ready, submitting or unavailable from the existing
connection/workspace admission and launcher submission signals. ChatComposer
derives interactivity from ready at the same dispatch, attachment, mention and
textarea boundaries. Submission is transient processing, not missing workspace or
model configuration. Send's disabled reason and help share one derivation from
the existing local submission, upload, availability, model and draft facts.
Active-work Stop retains precedence and only its existing stopping state disables
it. Availability is a derived presentation value, not a second state, model owner
or dispatch policy; directory-free Chat remains a valid ready context.

Historical conversation hydration and its existing SSE (Server-Sent Events)
stream settle independently of passive Composer model configuration. The single
Composer model service publishes ready/failed/retired reads only for its current
API authority, selection epoch, root Session/directory, projection generation
and caller ownership. A current failure clears the model and retains its original
typed error in one transient Composer issue, with Details and owner-scoped Retry;
successful reads or confirmed model writes clear that issue. Historical selection
failure remains owned by the history request. Persisted sources with an empty
model retain their existing Send availability requirement. Backend config and
execution validation, draft preferences and explicit write-error contracts remain
unchanged.

Session conversation tail, older-history pages, persisted message-list/message/Part
GET reads and event subscriptions use the
same existing Project identity admission, independently of executable model
bootstrap. Session lineage and exact Message/Part parent membership remain
authoritative; historical Tool state reads return the same complete persisted
state that owns the bounded transport marker. Tree filtering remains authoritative.
The common projection retains a long completed Tool title as its original Unicode-code-point
prefix with an ellipsis within the existing 256-byte JSON title budget. Escapes
and the marker count toward that budget; short titles remain exact. Transcript
and live projections share this owner, while disclosure reads retain the complete
canonical title, input and result under the original state-integrity marker.
The shared Tool summary uses a completed read's non-empty result title as its
resource label. ReadToolResultFacts validates producer-owned readType and the
existing lines/totalLines counts, with the actual offset for text and directory
windows. Text pages that begin within a line or end before that line is complete
also carry paired positive `startColumn`/`endColumn` bounds. The same typed facts
survive bounded transport and format as localized physical line/UTF-16 column
windows in completed summaries and bodies; the UI never presents such a prefix
as a complete line count. Binary reads have no displayed line window; directory counts label
entries. Completed text ranges use the returned count, including byte caps and
end-of-file limits. Empty content has zero lines. Read offset and limit are
positive integers admitted by the Tool parameter schema. The bounded transport
retains these same facts, and host file context still uses the sole lines count.
Pending/running ranges are explicitly requested bounds. A completed record
without current typed facts retains its name and expandable original details;
the UI does not infer a result type from paths or older count-only metadata.
The completed read body uses the same validated window formatter for its localized
result summary. The producer's original read note remains available through the
existing lossless Tool payload disclosure, initially collapsed and keyed by the
original Part identity. Its instructions and byte limits are preserved verbatim;
the interface does not parse that authored English note to infer read counts.
Single and batch directory reads share the same one-based window. A continuation
names the first unread entry. Bounded tool metadata retains the requested batch
count and any zero-based `missingIndexes`. Partial reads show the available
and missing counts. Each missing workspace item retains its numbered position
with a localized file or folder notice. Expanded reads decode all returned sections in order from the original
output, keeping numbered text literal and using only the producer's
`instructionStart` for appended instructions. A batch names each section and
associates images by snapshot index and resource URL. Its original result is
available in one disclosure. A batch counts items, which can include repeated
directory pages. Explicit requested windows stay labelled as requests.
Aggregate counts do not label individual files.
An incomplete or unrecognized envelope is displayed as a whole tool payload.
Errors retain their canonical failure text. Expanded Input still shows the exact
request locator and bounds. Main, child and card summaries share this owner.
The create/get/update continuous-goal Tool summaries format known Goal statuses
from their actual structured result through the same current locale labels as
the Goal control. Known unfinished system reasons share the control's single
localized reason formatter. Completed reasons remain authored evidence even when
their text matches a system code; unclassified reasons retain their original text.
Original inputs/results remain unchanged and available through the existing Tool
disclosure. This presentation does not
derive Goal state from a requested status or alter execution and usage ownership.
Successful Mission completion and blocker Tools use their declared producer
contracts and canonical completed Tool state for localized result summaries.
The same formatter handles bounded and full Parts without requiring a body read.
The original immutable receipt, summary and evidence stay in the Tool disclosure;
failure text and Mission/Task lifecycle projections remain unchanged.
Completed native `capability_search` summaries derive returned-entry and current
active-reference counts from the producer's `result_count` and `active_ref_count`.
One validated bounded Tool identity carries both nonnegative safe integers through
full/deferred history and live events, including zero. These are returned entries
and currently active references, not total matches, newly activated capabilities
or business outcomes. The shared formatter uses the current locale and number
format; original failures retain precedence and MCP source identity stays authoritative.
Successful identified results initially collapse their Output through the existing
lossless ToolPayload disclosure, retaining exact original input/output, raw reading,
copying and Part-owned expansion preferences. Unknown metadata keeps its ordinary
presentation. This projection adds no persisted state, route or model-message content.

Script activity uses the localized Tool action and its authored description.
Without a description, completed scripts can report the observed tool call
count and other states use their existing status. Original failures take
precedence. Source code and results remain available through the Tool disclosure.
Transient and cached card activity share one formatter.

Scheduled-work summaries use the same bounded Tool identity for full and deferred
Parts. Its action, authored name/ID and optional result count derive from the
canonical input and structured output; list, history and event-list counts
include zero. The current interface language owns action/count presentation and
number formatting. Trigger records describe Fire history, including future
planned records, without claiming executions. Original arguments and results
stay unchanged in the disclosure; producer titles remain in the canonical Part.
This identity is a read projection,
not new persisted state, and keeps the existing MCP origin distinction.
Task creation summaries identify the original requested task title. Mission state
summaries identify snapshot or file-save actions, with file counts only from
completed Tool metadata. Scheduler communication summaries identify the original
request/reply/notification kind and authored subject across Mission and Task
entry points. These compact identities do not claim target availability,
delivery or business completion. Raw receipts, failures and protocol identities
remain in the existing disclosure; bounded and full Parts share the formatter.
Bounded Tool transport retains original title, kind and subject input fields and
count metadata within its existing field and aggregate byte limits. Historical
HTTP and live Part events use that same projection; full raw Parts remain the
sole original input/result source when a field exceeds the compact budget.
Compact model-usage counts share one Intl.NumberFormat formatter with the
caller's current locale. Conversation turns, card metadata, title summaries and
Usage settings use that same number format and current token-unit label;
exact inspection values keep locale-aware digit grouping. The turn usage
button's accessible name and title carry its exact total instead of its compact
badge. Formatting does not change message contributions, costs or Goal ownership,
and the pure aggregation module does not depend on UI locale state.
The existing title tooltip trigger participates in keyboard tab order. Its
current Tooltip primitive owns focus/blur and Escape behavior; the original
double-click diagnostic action and conversation menu retain their owners.
The event
handler captures its existing Question reader before entering streamGlobalSSE;
the stream runs outside Instance context and reads explicit Session/Project
identities, canonical message/protocol facts and the real Permission ledger.
Cold conversation reads, initial connections and peer refreshes pass the
admitted Session's Project ID to the ledger before filtering the Session
tree. The subscription does not retain the request's Instance lease.
Snapshot/live ordering, durable terminal/error recovery and abort cleanup retain
their existing owners. Session config and execution routes keep their runtime
validation contract.

The exact existing-execution Stop endpoints for Chat, Work, ordinary Sessions,
Tasks, Mission and Task child Sessions also use Project identity admission.
The original domain authority, projected worker identity, physical cancellation,
captured input terminal publication and canonical Task receipt remain authoritative.
Task cancellation retains its independent cleanup lease after the request returns;
unavailable execution models do not replace these controls with model bootstrap.
New input and actual execution retain full runtime initialization.

The main Composer derives its Stop control and execution from the same current
action. A pending local request retains priority; otherwise a stoppable Task,
Mission or standalone conversation contributes its domain action. The empty
Composer's primary Stop and the separate Stop next to a draft's Send expose the
same localized scope through their accessible name and shared keyboard/pointer
tooltip. The header still describes physical activity: an open Task can be idle
and retain its Task-level cancellation action.

Accepted Task and Mission stops retain the existing cleanup drivers even under
cached identity admission. Original cancelling/closing intents survive request
failure and converge through the same durable request and physical owner.
Normal execution scans retain initialized runtime admission. A cancelled Task's
current panel message submission can reopen its execution epoch; that submission
is not proof that terminal conversation history remains terminal. Repeated native
assistant text Parts must be investigated through their actual model/decision
facts and must not be hidden by display deduplication.

Task Build observation content GET uses the same Project identity admission
independently of executable model bootstrap. The handler retains actual Task
membership, Task-owned observation/file/side identity and bounded ranges, then
reads the persisted immutable Git object through its existing process owner.
Working files and current model availability do not substitute for that content;
config and execution routes retain their runtime validation.

Expert Squad search, active catalog, inventory status and diagnostics,
exact inspection/settings detail/configuration, Mission Skill catalog and Project memory
GET use Project identity admission. Their inventory generations, Session lineage,
Task-fixed package revision, skill cache invalidation and canonical memory envelope
remain authoritative. First memory read keeps idempotent envelope materialization.
These readers preserve actual configuration/package errors without execution-model
bootstrap; Session configuration, prompts and memory organization retain runtime admission.
Raw GET /config retains its separate configuration-data contract. Selected Expert readers
read current installations; configuration reads keep declared secret-value redaction.
They do not substitute current package bodies for a Task-fixed revision or change configuration writes.
Evolution history GET and exact campaign-detail POST use the same Project identity
admission. They retain canonical installed-package snapshot materialization and
freeze the Artifact Catalog upper revision under the current Project's persisted
Task/root Session graph. Detail keeps exact source locators and returns the named
foreign-Project authority error with HTTP400 through the shared error mapper.
These readers do not start or resume a Task or publish an evolution mutation.
In the installed panel, the current API connection, Project directory and exact
installation own each accepted history. An explicit refresh retires older pages
and detail reads, while retaining the last accepted history and exact selected
evidence in the same scope during refresh or failure. Only a newly accepted
history replaces those records and starts detail for the current selection.
The first-page read owns its original diagnostic and Retry separately from
detail and continuation. Successful Retry returns focus to Refresh only if the
Retry action still owns focus; toolbar Refresh itself remains focusable.
A continuation appends only to its originating snapshot at
the same frozen Catalog upper revision; it updates the campaign rows and cursor.
Detail belongs to that history and the exact comparison selection. A selection
without comparison, a scope change or leaving the panel retires prior detail.
Continuation feedback and retry stay beside the original list footer and reuse
the current cursor. Exact campaign identity keeps existing row controls on append
and on a new head read that still contains the same entry. When focus
remains on the footer button, an accepted continuation moves it to the first
new row; an empty final page instead moves it to the last accepted row.
The panel presents one detail region inside the selected campaign row, after
that row's actions. Explicit selection brings its summary into view and leaves
focus on the row. Automatic selection or a read response does not scroll it.
The evidence region localizes confidence, review status, experiment arms and
scorer status as product labels. Case, scorer, model, locator and diagnostic
identities retain their source values.

Installed-panel selection has one canonical physical key: built_in:id or
installation scope:namespace:id, validated through the SDK's existing ID and
namespace schemas. Row, detail, configuration, pagination, active-revision and
receipt selection use the same key/parser. An absent-page inspection preserves
all three installed identity fields. Refresh publication also requires the
entry's existing selected key to remain current; a new user choice retires that
read through the same selection owner. Explicit effective selection after clearing
an override comes from the newly accepted active package revision.

Selected Settings detail has one scope/selected/selection envelope. Its selection
contains the accepted catalog revision and nullable canonical effective physical
identity for the selected ID, using the existing index source union. The same
inventory supplies the exact selected declaration and ID winner; the original
package reader supplies current full bodies. Manifest identity/version equality
and one final Registry generation check settle that read. A changed declaration
or generation returns the existing package error with HTTP400 and original cause;
an unknown exact identity retains404. This declaration relation does not prove
immutable bytes across unannounced external filesystem changes.

The Installed panel retains that complete envelope under its existing selection
key/sequence owner. Activation buttons and handlers derive eligibility from the
accepted winner matching the selected physical installation, independently of
the currently active ID. Builtin collision issues make that selection unavailable;
external precedence remains Registry-owned. ID-only configuration writes keep
their original model, package and Task validation. Project default badges use the
configured Project ID and current winner; Session override badges use the actual
effective revision. A fixed Task shows its canonical assignment name/version and
keeps Project default changes explicitly scoped to future work. Ordinary Session
override/clear controls remain distinct from that fixed assignment.

The canonical resolved Task scope carries its real Task association along with
the root Session. One scope identity function owns Panel and request identities;
pending Task scope remains pending, and public catalog queries still contain only
their supported directory/Session fields. Selected detail failures retain one
original-error record. Shared Feedback Details shows the dispatched HTTP facts,
and explicit Retry calls the same one-shot loader with current selection/scope
guards. No polling, automatic retry loop or second selection cache is introduced.

Package Details displays the count of canonical scheduler capability_refs as
declared capability references and retains those encoded declarations. It does
not count an incomplete frontend-expanded subset as executable tools. Runtime
expansion and actual model request grants remain backend-owned.

Shared HTTP errors carry the dispatched method, path, status, decoded response body
and request ID. Details include that method; binary readers keep the actual path,
including POST Artifact reads. Caller-init mutation cannot alter the captured method.
Ordinary non-HTTP errors retain their own facts.

The active Expert Squad catalog carries its name and package revision from the
same resolved package manifest and snapshot. One scope-keyed Composer projection
retains those facts independently of candidate search/inspection failures. Task
read-only references show the fixed assignment separately from literal references
in the original Task request. Session/Mission references describe the current
effective package and actual first-message references; they do not claim a fixed
launch assignment. Full catalog failure, a new scope and global drafts retire the
prior package fact through the existing loader owner.

The same Composer snapshot records the accepted Squad query, pending/ready/failed
status and producer-ordered matching IDs separately from options retained for an
active assignment or explicit draft selection. Reference pickers and explicit
`@squad` and ordinary Unicode `@name` searches consume those actual matching IDs;
they do not reapply a local
English-name matcher to the server's localized results. Selected entries outside
an accepted page remain visible with an explicit label and preserve their exact
visible directive. Skill queries retain their local ranking. Pending reads show
loading; source failures retain their diagnostic.
Mission Skill settings, reference choices, and mentions use the same localized
product description for the reserved built-in `general` identity. Search accepts
the displayed and source descriptions. The reference picker keeps its local
name results first, followed by Mission Skills matching the description.
Project and user-global descriptions, exact directives, and catalog responses
retain their source content.
The reference picker labels its combined Skill and Expert Squad search. Mission
creation labels its narrower Expert Squad search by name or capability. Mission
Skill reference types, mention groups, accessible names, and validation feedback
share the same locale term.
Composer references and Mission creation share the current-query resource for
project Squad Market recommendations. Its localized failure preserves the
original diagnostic and retries the same owned request. On acceptance, focus
still owned by Retry returns to the search field. Installed matches and authored
selections keep their own request and presentation.
The Composer preserves the active market install control through a same-query
catalog refresh until the original control has handed its focus to search.
If delivery of a bundled installation receipt is interrupted, the client
checks the exact installed identity in its original scope. An accepted
inspection confirms the current installation and refreshes the catalogs.
The interface distinguishes the installation check from the action receipt and
retains the original transport diagnostic. An inconclusive check keeps the
installation unconfirmed.
In Mission creation, a successful receipt or confirmed installation appears
beside the search field that receives focus. An unconfirmed installation keeps
its feedback beside the Market actions.
The existing request key includes API authority, work type and catalog scope.
Search waits for the owned initial catalog, then publishes under that key and
the original sequence; retries reload and search the current query with its
selected identities. A new scope retires the old query through the same owner.

Expert Squad top-level descriptions in creation, Composer candidates and mentions,
installed detail and market suggestions share one current-locale display function.
Its generated UI resource comes from the existing reviewed website translations
and the canonical package manifests through the common localization generator.
Exact namespace/id and complete original-field equality bind the translation;
user-authored or changed descriptions retain their source text. The display
projection leaves catalog responses, package identity, labels and model context
unchanged, and subscribes to the existing locale sequence. Public market roots,
author documentation and exact package URLs share one locale-aware destination
builder; author links target the canonical expert-squads/publish route.

Installed catalog feedback retains the original thrown value in one nullable
failure record. Its presence controls the concise recovery hint; Details use the
shared HTTP formatter on the original thrown value. Expert catalog/settings/market services preserve the original
rejection. Refresh and both pagination paths publish data, errors and loading
completion only under their existing current sequence and scope; API authority
retirement remains a control outcome.

Subagent entries in the conversation stream render as minimal borderless inline
chips showing only the unified agent glyph and the child Session's display
identity (`SubagentSessionIdentity`), without an enclosing sub-session box,
group header, objective preview, or inline progress footer. Each chip exposes
one visible button with the real Session callback; pointer and keyboard
activation share that control, and the existing main subagent selection and
Dock tab remain the sole navigation owners.
The Dock list, selector and inline subagent chips use identity and latest activity
from their owning child Session row. The selected conversation's projection
supplies these rows by Session identity and retires them together on a source
change. Live activity updates replace the row's activity for the same Session.

## File comparison evidence

The shared text comparison exposes Find in version text and local Ctrl/Cmd+F
from its named reading region. The existing Dialog and read-only CodeEditor
search the selected complete before or after value, including deleted text and
unchanged context hidden by the diff. File Editor supplies its actual disk,
draft or saved-base version labels. The original diff rows, counts, line-ending
presentation and recorded endpoints remain the comparison authority. The
line alignment uses the same edit budget and disjoint replacement rule as tool
receipts. When alignment exceeds that budget, the counts are unknown and both
full versions remain searchable. Continuous runs of more than 80 added or
deleted lines initially show the first and last three rows. Expanding a long
section renders a scrollable window of its rows with original line numbers. The
reader loads the existing editor on demand, shares its Find/Go to line,
localization and search feedback, and retires when its endpoints or path change.
The shared Dialog owns nested focus and return to the original reading action.
For a named version, this same reader can download its complete selected text
as UTF-8 through the shared file downloader. The selected before/after value
and version path are the sole export source, including the original name before
a rename and the destination name after it. This is recorded-text export, not
a claim about an unknown original byte encoding, and does not read current disk
content or change the recorded comparison.

One current diff service and Tool reducer project recorded comparisons. FileChange
declares complete evidence or a typed incomplete reason, original source receipts,
optional producer-owned physical status and nullable line counts. Undefined body
or object reference is unknown; explicit verified immutable null is absence. Empty
text cannot establish creation/deletion. Binary evidence has no text-line counts.
Tool, saved Session, immutable Build and path coverage intervals retain distinct
subjects. The shared summary counts unique known paths and leaves unknown or
overlapping comparison totals null; all Review, conversation, inline Tool and
Environment surfaces consume that same derivation.

The selected Session's original `session.diff` events replace its existing
saved-comparison projection in place. Chat, Work and Mission retain exact root
Session ownership; child or Task events do not substitute their comparisons.
The Session connection snapshot reads its required changes from the same saved
comparison file after subscribing. The existing buffer delivers subsequent
original live diff events; temporary events are not a second persisted history.
These comparison projections request no additional conversation reload and
do not derive history from current files.

Conversation and Review headings name the number of listed change records, from
their existing flattened comparison groups, rather than relabelling the summary's
deduplicated path count. Filters retain their visible/total record cardinality.
Review also names a single record. When aggregate line counts are unavailable,
both surfaces explain inspecting individual records and avoiding duplicate sums
of repeated edits. Original comparisons, path identities and nullable total
derivation remain unchanged; labels and numbers follow the selected UI language.
The shared line-count presenter distinguishes unavailable aggregate totals from
unknown counts on an individual comparison. Conversation, Review, inline Tool
summaries and Environment totals name that aggregate limitation and use the
existing total-count explanation. Individual records retain their own unknown
or non-text reasons; known counts keep the same localized numeric presentation.
When every recorded file is explicitly non-text, the same summaries identify
the non-text inventory and explain that line counts do not apply. Mixed or
unresolved inventories keep their unknown combined counts. Multiple attachment
writes to the same destination retain separate version receipts in Review.
Their labels describe edits, without inferring missing text or net line totals.
Conversation file rows also identify their comparison source and original owner
with the same localized group label used by Review. Each row retains its original
group reference, group ID and target path, so identical file paths in Tool and
Build comparisons remain separate, readable records with their exact comparison
destinations. The shared file-row detail provides this context; its title keeps
the complete path and source label available when the row is truncated.
The summary gives the original file name its natural width before shrinking the
secondary detail, capped at sixty percent of the text area for unusually long
names. This preserves the single-row density while keeping source and reason
in the remaining space; the complete identity and explanation remain available
in the row description.
The general unresolved notice describes availability of a combined comparison
and directs the reader to individual records and their explanations. The summary
boolean includes composition restrictions as well as missing evidence, so this
notice does not assert that original Tool endpoints are missing. Typed reasons,
the distinct deferred-loading notice and each original receipt remain authoritative.

Review keeps record selection and comparison in the existing view. Its record
selection key and automatic/reader origin share one local owner. A passive
choice without complete text can yield to the first complete text comparison
when it arrives. Explicit row selection, requested record focus, list focus or
comparison reading interaction pins the reader's existing choice. A selected
complete text record stays stable as other records arrive. Filtering away the
selection or changing scope resumes the existing automatic visible-row choice.
This changes selection without moving DOM focus or reordering the records.
The record list can be hidden to give the comparison the available space, and shown again
with its selection and filters intact. The list visibility is local presentation
state, reset on scope changes; explicit record/session focus and clearing filters
show the list before using its existing focus or scroll owner.
Environment information opens Review through the same registered presenter used
by conversation actions; record selection remains owned by the exact Review
target primitive rather than a separate window-event listener. File-change and
turn-output summary disclosures share the existing plural translation contract
and locale-formatted hidden-item count, while preserving each list's identity.
The Environment action names the selected source's Recorded changes, covering
saved Session comparisons and Task Build observations through the same reader.
Its label follows the current UI language and retains the existing Review target.
Recorded/current file and aggregate-count explanations open in the shared non-modal Reading guide
popover. It anchors to the toolbar without resizing the records or comparison.
The actual record count, unknown aggregate indicator and individual-comparison
evidence limitations remain visible. No separate data projection or window is used.
In a narrow Review, filters keep their own content-height track. The record list
and comparison share the remaining-height container: ordinary short lists shrink
to their contents within a bounded scroll area, while virtual lists retain their
allocated viewport. Hiding the list hides its original filters and records, with
both containers named by the same visibility control, and releases the comparison
space without resetting selection or filters. Wide Review keeps the side-by-side
comparison and list, with filters aligned above that list.

When an interval requires separate original Tool comparisons, the existing
receipt list retains its producer order. The last listed comparison starts open
so selecting the file presents a concrete original change. Each localized heading
names its position and the total number of original comparisons; this count is
distinct from the file-record inventory and does not imply an aggregate diff.
Every disclosure remains independently controlled by the reader. The default is
local to its mount, with the same canonical Tool reader and content authority;
it adds no chronological inference, current-file substitution or persisted state.

Shared compact skill-load details identify the exact requested skill name and
optional supporting-file path. Both skill surface tools use their original
structured arguments, with localized separators, instead of the producer's
English success title. Original result disclosures and errors retain their facts.
Running/completed skill discovery calls with no requested name identify listing
or searching from the original query. Their compact result count names how many
skills are displayed, including zero, from canonical metadata.count; the catalog's
total is not a matched-result count. Named loads retain their existing identity.
Both surface tools share these localized action, count and numeric conventions.

Compact `artifact_search` and `artifact_read` details name the number of submitted
query or read requests from their original `queries` or `reads` arrays. They use
the current locale and plural rules for running/completed calls. These counts do
not mean matching files, distinct Artifacts, complete content or finished work;
the original result envelope retains its continuations and per-request results.
Receiving arguments or a bounded input without the array retain the actual Tool
status. Original failures have priority, and full input/output disclosures keep
their original identities and producer titles. Main and member views share this
one display projection, without parsing titles or changing persisted Tool facts.

`request_orchestrator_decision` details identify the caller's original short
`summary` while the Tool is running or completed. Receiving arguments or an
unavailable summary retain the existing Tool status, with failures still taking
priority. The localized action name describes the request; its recorded handoff
does not establish that a decision was answered, the Task is currently blocked,
or work is complete. Original model-authored summary language and the complete
input/output and control receipt stay intact in the same shared display flow.
The existing Tool identity marks its summary element. Coordination-request
disclosures keep action, status and marker on their action row and give the
original prose a separate, wrapping preview of at most two lines, using body
text typography. The same preview applies to expanded Tool headers; other Tool
details retain their compact layout. The original button, accessibility label,
title, folding owner and full payload remain the reading and interaction contract.

Published Task Artifact previews and downloads read exact immutable bytes through
the existing Project-identity context. The POST byte-read request does not require
an available execution model. Task/Project ownership, original snapshot identity,
resource integrity and byte ranges remain mandatory; execution configuration and
prompt routes retain full runtime validation.
The shared, initially collapsed file information derives a snapshot identifier
from the already-read original locator for both whole snapshots and individual
resources, including files opened within a snapshot. Callers do not supply a
second presentation identity; labels follow the current locale.

Normal existing-file Edit and Apply Patch update composition requires the same real accepted input batch,
Session/actor, exact endpoint lineage and completed normal step controls with
unique completed Tool membership. Message placement and clocks do not establish
mutation causality. Missing/deferred/control/error/changed-batch or unsupported
lifecycle evidence remains explicitly incomplete; a single actual completed Tool
comparison remains separately inspectable. A completed intervening tool outside
the supported comparison sequence has its own explanation when the full interval
otherwise passes step validation. Its execution alone proves neither a file
change nor continuity. The individual-edit view presents the
aggregate's original localized incomplete reason before its reading guidance;
opening complete individual comparisons does not erase that aggregate reason.
The conversation file summary carries that same evidence into each file row,
showing a compact localized reason alongside its source and the full explanation
in the row description. For an incomplete Tool interval with multiple individual
edits and unknown net line counts, the summary shows the number of edits listed
in Review. Both use the same receipt filter, including before deferred comparisons
load. The count is local to the row and contributes no line totals.
Unknown line counts alone do not imply incomplete evidence.
Incomplete message facts retain the
received receipt order, rather than inventing a proved chronology. Patch updates retain their producer's
actual update operation and file index. A complete, explicit Write or Apply Patch
creation with an empty before endpoint may start that same proved interval, followed
by normal Edit or Apply Patch updates. Its physical status remains added, and only
that verified initial creation admits a Write step. Later creation, deletion and
movement retain their explicit lifecycle reason. Net counts compare the first complete before
with the last complete after. Write path coverage supplies no invented
after text. Canonical deferred mutation receipts remain visible even with no known
path. Saved Session comparisons present text when the snapshot producer verified
the original endpoints, file type and line counts. Verified binary comparisons
retain their non-text state and unavailable line counts. Older records without
that evidence retain their original paths and explicit incomplete presentation.
Build nullable object evidence is validated at its sole adapter.

Completed, failed and cancelled Tool outcomes retain their producer's completed comparisons.
Inline cards label changes made before cancellation or failure using the same
display status as the tool row and preserve the original feedback.
A failure without recorded endpoints cannot acquire historical
comparisons from current working files. Large terminal Edit and Apply Patch results retain bounded per-file observations
from their producer metadata: original file index, exact path/move path, explicit
physical status and text-line counts. The existing 4 KiB deferred Tool state budget
prioritizes complete observations and identity after its bounded title or failure, time and
integrity marker. Ordinary metadata retains its 1 KiB ceiling; input receives up
to 2 KiB from the actual remaining serialized space. Raw input bodies yield to
complete comparison facts, while full input remains in the canonical Tool reader.
A complete observation that cannot fit remains explicitly unknown. It is
a projection of the canonical Tool receipt, never a second persisted change store.
Single-receipt comparisons show those known counts and lazily read the exact
immutable Part only when Review opens. Inline disclosure and Review share one
authority-scoped Part reader/cache. Combining multiple recorded edits reports
deferred evidence while an original outcome still awaits that read; omitted
endpoints or operation metadata do not establish an unsupported lifecycle.
Single observations keep their known counts, and verified full outcomes then
run the existing lifecycle, causal interval and endpoint checks. Both surfaces
use the same localized reason and original receipts. They
verify canonical identity, state integrity
and observed comparison identity. Deferred errors keep their error status, failure
classification and bounded kind/name/origin/message; their full failure data and
comparisons remain in the same canonical immutable Part. Error outputBytes is zero.
Opening Review loads the canonical deferred mutation outcomes through that same
reader even when bounded per-file observations are available. Verified cache
updates feed the existing conversation summary, without a second history store.
Multiple update receipts still require full text
endpoints and normal causal evidence before composition. Current working files
cannot substitute for historical endpoints. Apply Patch deletion counts use the
same text comparison as additions, updates and Review, including trailing newlines.
Long unchanged context remains part of that exact comparison. The shared native
Disclosure exposes each collapsed run with localized show/hide counts and
Enter/Space operation; revealed rows use the same renderer and original line
numbers as the surrounding comparison. Collapsed runs defer their row DOM until
opened. This presentation does not reload current files or alter historical
comparison endpoints.

Review offers an explicit current-file action using the comparison owner's project
directory and the shared file-workbench navigation authority. Reading, editing or
downloading the current disk file leaves the recorded comparison intact.
The current-file owner also observes completed Tool file-change identities from
the existing selected conversation source. Only matching project/resource paths
invalidate its read; immutable source targets retain their separate contract.
The identities are request-baseline metadata, not another file-content cache or
combined comparison. Clean files reread the ordinary file-content endpoint when
those observations change. Same-observation citations keep their range/reveal
behavior without another read. Dirty or busy resources retain their draft,
request ownership and leave decision, with localized updated-record feedback
offering the existing disk comparison and reload. Successful reads, writes and
adopted disk comparisons retain the observation identities captured when that
request started; later observations therefore remain visibly pending. API and
resource retirement keep their existing guards. This does not add a filesystem
watch stream or claim discovery of unannounced external writes.
FileChange projections retain a required `openPath` alongside the comparison
identity `file`. A Tool rename keeps its original-to-target comparison label while
opening the exact recorded target; saved-session and immutable-build observations
use their real file path. Incomplete and conflicting projections retain that same
destination. The selected row passes its destination independently to Review's
current-file action, including its accessible name and asynchronous ownership
check. Opening the current file remains independent of historical body loading;
the display label is never parsed or used as a substitute for the destination.
Tool moves also retain their structured original path as optional `previousPath`,
derived by the same full/bounded observation mapper. Incomplete and conflicting
projections preserve it. Shared row, Review and original-comparison status labels
identify recorded renames in the current language; row details name their source
path. Physical status remains `modified`, including its existing count and filter;
that filter explains its inclusion of content changes and renames. Literal search
indexes both the physical-status label and the visible operation label. Saved
observations without a recorded move retain their actual status.
The selected Review header presents a recorded move as separately labelled
original and destination paths from `previousPath` and `openPath`. Both use the
owning project's existing relative-path presentation; their complete recorded
values remain available as titles. These paths occupy the available header
width, wrap and permit text selection. Ordinary comparison paths share the same
wrapping contract. The comparison identity still owns selection and requests;
the display never parses its arrow label to reconstruct a destination.
Existing dirty-draft confirmation applies before changing files. The action and its error
feedback stay bound to the visible source, comparison and API authority; missing
current files retain the workbench's normal read-error contract.
The draft prompt keeps the path and reason from the decision that opened it.
The same wording remains visible while the dialog closes and the file selection advances.
Selected-comparison read failures use the shared localized Feedback, with complete
original diagnostics in Details and explicit Retry through that resource's
existing refetch. The loading branch owns pending retries; the original request
key, comparison target, API authority and canonical Part reader retain ownership.
Retry does not substitute current disk contents for the historical comparison.
The file workbench derives its read-failure title and hint from the same original
error: 404/FileNotFoundError explains possible moves/deletion;
400/FileInvalidPathError explains that the path cannot be opened here and asks
the user to check its location and current Project. Its localized feedback names
the selected path and offers the existing retry after recovery. The original error
remains in Details; the loaded target, request authority and retry owner stay the
same. Unknown read failures keep their operation-specific summary.
The action is labelled as reading the current file, independently of historical edits.
An attachment-backed Write retains its immutable source as a read-only FileChange
reference. The shared diff renderer labels a creation with its original version.
A replacement records both the verified prior version and the saved version.
Each endpoint retains its recorded media type, immutable resource identity,
byte count and destination filename. An explicit preview
opens that resource through the shared attachment viewer for supported
media. The original-file download remains available independently, including
when the record lacks a media type. Listing changes never preloads the bytes.
Bounded binary observations resolve through the same canonical Part reader and
observation-identity checks as text comparisons. Current disk contents never
populate this reference; incomplete combined intervals expose only their separate
original records and do not claim one record as the combined final version.
Native file operations in a script share the script's recorded Part and use
the ordered file index within its collected comparisons. The bounded view
includes the complete set of file observations or a count indicating that
Review must fetch the original Part. Mixed text and attachment writes retain
their individual endpoints. A script still prevents automatic composition
across its execution because it may perform other operations.
An oversized text observation retains the original line totals and a
bounded excerpt around the first change. Show the recorded line number
and excerpts without treating them as full versions or combining separate
edits. Unknown deltas remain unknown in the summary and in Review. Two
empty strings with contradictory counts or ambiguous update evidence
cannot establish that the recorded versions were identical.
Single-file Review keeps the same selected diff owner without an inventory or
filters that cannot change the selection. Multi-file inventories retain their
search, status filters and independent scrolling.
The existing local search indexes each comparison label and its canonical open
and recorded move-source paths, alongside the existing operation and group text.
Query and search text share case-insensitive, slash-normalized literal matching.
Every whitespace-separated query term must match the same record, in any order.
The original input, comparison identity, file admission and navigation retain
their existing behavior. Search uses the recorded path spellings.
The multi-record inventory reports its visible and total record counts from the
same filtered and unfiltered row collections, with localized numbers and a stable
status region. These record counts do not replace the shared path totals or the
unfiltered physical-status counts. Filtering, selection and reset keep their owners.
The existing non-text control and result status share one wrapping row.
Incomplete Tool intervals with individual comparisons explain the missing
combined comparison once; their
original comparisons remain separately expandable and keep their own counts.
Conversation change summaries and multi-file Review label their shared totals as
recorded change entries. The summary directs readers to select a file for its
recorded changes; actual current-file errors belong to the file reader. Review
distinguishes recorded changes from its existing current-disk
read action using that action's localized label. The original paths, counts,
comparison owners and delivery-file projections remain the sole facts.
The conversation's file-row projection retains each original physical status and
recorded move source. Summary rows reuse Review's localized operation labels,
including renames, alongside the same line statistics. Their click still selects
the original group/comparison identity; a displayed status does not imply that
the historical path exists on disk or alter summary aggregation.
File and declared-output list disclosures name their collapse action as a list,
distinct from the workspace's Project navigation.
The shared line-stat presentation spells out added and deleted line totals in
conversation summaries and multi-file Review headers. Compact file rows retain
their symbols with complete localized accessible names and native titles.
Numbers use the current interface locale. Summary rows keep the same explicit
unknown/non-text state when counts are unavailable; they never substitute zero
or hide those states. These labels do not change aggregation or comparison facts.
Loading a bounded edit's canonical Tool Part also updates the summary through
the same immutable-reader cache entry. The summary's current file projection observes
only verified entries matching its authority, directory and original receipt;
it runs the existing reducer without changing transcript Parts or starting reads.
Review and the summary therefore share loaded counts while that cache owns them.
The Review resource key remains based on the original bounded source; retained
cache completion/eviction only invalidates the summary's presentation projection.
Shared file-change status labels distinguish explicit added, modified and deleted
facts from an unspecified physical type. Review explains the unclassified category
when it is selected. Classification continues to use the original optional status;
text/binary identity and line counts do not establish that physical type.
An empty filtered result has contextual neutral feedback and one action to clear
the existing search, status and non-text filters. The same local reset serves
scope changes and exact Review focus. Selection resumes through its existing
effect; an empty filter never asks the user to select an unavailable file.
Explicitly clearing those filters returns keyboard focus to the connected file
list so navigation and search can continue after the empty-state action unmounts.
Git group header controls retain their own focus when showing or hiding rows.
When keyboard navigation or an exact Review request focuses a record inside
a collapsed group, Review expands that group to show the focused record. A
preview selection alone leaves manually collapsed groups in place.
Scope changes and exact Review focus keep the shared reset as a pure state reset.
Incomplete Tool intervals expose their individual original comparisons through
the recorded Session/Message/Part/file-index receipts. Each disclosure lazily
uses the same bounded, authority-scoped completed Tool reader and shared diff
renderer; deferred receipts retain their exact state-integrity validation.
Individual endpoints, physical status and counts remain producer-owned and do
not establish a combined interval or change the unknown aggregate totals.
An open Review tab retains its mounted owner while other dock tools are selected,
like the existing file explorer. The original selection, filter and reading state
stay in that component; closing its tab releases the mount normally.

Review layout follows its actual panel width through the existing CSS container
primitive. Narrow panels place the file scope above a full-width wrapping diff,
retaining independently scrollable panes and original keyboard selection. Wider
panels retain the side-by-side comparison and file collection.
The narrow file inventory follows its actual content height up to forty percent
of the workspace; the diff takes the remaining height. A short inventory does
not reserve an empty fixed share, while overflowing file rows retain their
existing bounded list scrollport and the diff keeps its separate reading owner.

Tree-writer retains actual qualification/control facts in the existing Message
owner, with a readonly transient snapshot for the reducer. Full history validates
canonical membership including control-only Messages. Authoritative incoming
bundles retire only their exact old projected Message before replacement, preserving
other Messages and older loaded pages. Real Part removal validates its original
Session/Message/Part/type before mutation; no new projection owner is introduced.

Task and Session conversation hydration, child snapshots/deltas and preceding
history retain the complete authorized Message identity window. Mission
conversation uses the same Session readers. `view.sessions.messageIDs` records
that window's actual membership; `view.messages` records its display placement.
Control-only Messages consume the bounded window and advance its canonical
history cursor. Reasoning bodies remain omitted by the current transport
projection. Changed Task Messages replace their own identity bundle; delta
removal IDs describe actual deletion or movement out of the addressed Session.
The child and Side chat parser retains those validated identities so a later
pending Part can attach to its real Message without replaying message creation.
The shared strict message-display predicate is applied when projecting cards
and Side chat lists. A real assistant error retains its reason and error state;
identity-only rows do not create visible message boundaries. Archive and
turn-artifact consumers retain their existing visible-output contracts.

Message cancellation derives from the canonical `MessageAbortedError` shape,
through one shared presentation reader. Main and Side projections retain the
aborted terminal reason. Message-level cancellation uses a neutral stopped
notice with localized guidance. Its original reason and complete cancellation
data use the existing Details disclosure, including when only a reason exists.
Other assistant failures keep their original reason directly visible in one
named, keyboard-focusable reading region, with native scrolling for long content.
Their additional diagnostic data uses that same Details disclosure; its guidance
and trigger appear when those details exist. Copy retains both the
original reason and complete details, including when only a reason is available;
the copy tooltip names the action. Member history carries the same classification
with the original Message identity. Other assistant errors use the same reason
and details presentation with a localized unfinished-response heading. The
underlying Message/Tool facts stay intact.

Review selection is exact group/path. Material request identity includes endpoints,
objects, evidence and receipts in memory; ambiguous shorthand is a precise error.
Loading/failure cannot present a previous preview. The existing logical immutable
read captures one API authority and directory for both sides/all chunks and validates
the original authority before returning. Known non-text filtering excludes only
isText=false; unknown records stay inspectable. Incomplete prose wraps within its
pane; genuine text diffs retain native two-axis scrolling. Status chips remain
nonshrinking horizontal metadata in the three existing shared consumers.

## File editor language support

The Problems panel requests one workspace scan with `includeWorkspace` enabled.
Open project files have priority within the shared 200-file budget. The scan
also covers discoverable project sources when an unrelated tab is open or a
previously open file is missing. The panel preserves live editor diagnostics
for unsaved buffers and uses the same results for navigation, filtering and
sending errors to the current conversation. Explicit path-only API calls
remain scoped to the supplied paths.
The visible panel refreshes when the workbench reports project file changes.
New scans supersede earlier requests while keeping the filter. During a scan,
the previous results remain readable and their send actions wait for fresh data.

Explorer exposes its existing file/folder creation commands through a visible
New menu beside search. It uses the same current selection and project-scoped
createEntry operation as directory/background context menus. The trigger describes
the target directory and the existing naming dialog confirms it before writing:
a selected directory, a selected file's parent, or the project root. Create
and Rename validate the unmodified name using the same single-component rules
as the file service. A name cannot change the selected or original parent;
the Move command is the explicit path-changing operation. Busy and
navigation-reservation boundaries, mutation feedback, refresh and post-create
editor admission remain owned by that existing operation.
The Explorer toolbar also exposes the same Refresh command as the background
context menu. It keeps the current search and reads the expanded directories and
active query through the existing action receipts. The toolbar button stays
focusable while the requested reads settle.
The Files tool identifies its current Project above the existing toolbar using
the canonical work-ledger Project title and original directory. Both update from
the same directory input as listing, search and commands; the full path remains
readable when the navigation sidebar is hidden.

The shared Explorer row menu copies the full location of a single file or
directory from the current project and row identity. Search results use the
same action. The file editor and Explorer share lexical location formatting,
and clipboard output uses the server's path separators. The existing host
clipboard reports completion or failure in Explorer under the current selection
and connection. Batch duplication still uses the explicit destination dialog.

Project HTML previews render the current editor draft inside the existing
script and form sandbox. The preview resolves explicit relative script and
stylesheet links, image sources, video posters and stylesheet imports and
image URLs from the declaring file using the accepted project directory and
file reader authority. Image candidates in `img[srcset]` and `picture` sources
retain their descriptors, media queries and browser selection. A malformed
candidate list reports a resource error for that attribute. CSS URLs and
image-set candidates use the same reader in stylesheets and inline style
declarations. Decode CSS escapes before resolving the project path. Invalid
image paths and failed image reads leave the rest of the page usable.
Inline SVG images and local HTML page links use the SVG effective reference.
An unprefixed `href`, even when empty, takes precedence over `xlink:href`
regardless of source order. The preview binds the selected value to its
own qualified source span. Live image updates preserve the attribute
namespace. Disabling a rejected link also removes any shadowed reference.
Only the preview copy receives data URLs. The source
editor, its save baseline and all on-disk files retain the authored text.
Static references inside HTML template fragments, including nested templates,
use the same project reader and page index as the main document. A dormant
base element cannot change the main document's URL resolution. The shared
import map precedes the outer template when its first module is inside that
template. The browser retains ownership of cloning and script activation.
Inline and external module scripts share one graph per preview. Relative
JavaScript imports, re-exports and literal dynamic imports resolve from the
declaring file. The preview reads their sources up front and uses a native
import map so the browser handles cycles, shared instances and execution
on demand. Queries and fragments distinguish module instances while file
reads use the project path. Missing modules are reported alongside the page.
When a page remains available, resource diagnostics scroll independently
so opening the details keeps the preview visible.
For static image literals in `new URL("./photo.jpg", import.meta.url)`,
resolve from the declaring module and put the image address in the same
import map. Only replace the first argument in the preview with an
`import.meta.resolve` call. Preserve the URL object, share a single entry
across repeated references and keep distinct image fragments. A missing
image still yields a valid URL and a localized diagnostic. Computed paths,
locally bound URL constructors, non-image resources and computed imports
remain outside this static resolver.
For an image selected by a running script, the page base determines the
meaning of a relative `img.src`, including assignments by external scripts.
Index complete relative image names from string literals and templates
without substitutions in local scripts and modules. When a page has a
script or module, include string values from valid inline `application/json`
data blocks in that same index. Read nested arrays and object values as
data, preserving the original block for the page. Do not execute the
block, fetch a data block by URL or load images merely because they are
listed. Allow leading `./`
on either side. Match equivalent percent encodings one path segment at a
time while keeping query and fragment boundaries. A separate directory
literal with a slash can qualify a declared image name, including a nested
child path without parent traversal. A slash-joined array may also declare
a directory through its leading literal segments, optionally mapped with
`encodeURIComponent` and prefixed by a literal directory. Stop at the first
variable segment. A fixed directory followed by one template
substitution for a complete filename uses this same pairing. For example,
`./art/${file.name}` pairs the directory with an independently declared
image name. Index directories and files separately, giving
exact references precedence, then using the longest matching declared
directory with a declared suffix. Resolve the selected pair against the project
only on demand. The page never enumerates project directories or generates
the cross product of the two lists. Only a matching image selected by the
document or by a script assigning an image's `src` property requests
bytes over the preview's private resource channel. An exact reference or
directory pair uses its numeric index. A template literal or concatenation
can also name a variable within a single filename. The frame supplies the
template index and that filename fragment. The parent validates the fragment
and reconstructs the path from the script's fixed directory, filename
affixes and image extension. The frame cannot supply a directory. A single
directory substitution in a template or concatenation can name a literal
or a conditional with two literal strings, directly or through a lexically
resolved, simple const binding. A complete directory slot may also refer
to a named `dataset` property on an element. Only single segments explicitly
declared under that data attribute in this document qualify for a directory
slot. A named property read can also select a complete image path, including
a nested filename under a separately declared gallery root. Index these
values as image names only, once per referenced attribute. When a script
encodes a filesystem name such as `Area #1.png`, index its encoded path
while retaining query and fragment semantics for existing image URLs.
These complete paths use the ordinary exact image index. The resolver does
not evaluate code or expand combinations.
For indexed images, install the bridge in the isolated preview before
the first page script. A detached image used for preloading or Canvas
drawing shares the same request as a visible copy. When `decode()` is
called during the read, wait for that binding before delegating to the
native decoder. A superseded read rejects the pending decode with
`EncodingError`. A rejected template selection returns the same unusable
image as a failed read, so native error handling can finish. Non-project
sources retain native loading behavior.
The parent owns the project paths, reader and diagnostics. A trusted click on an original
image link targeting the current frame or a new tab can show the already loaded binding in the
workbench image viewer. Static links to a loaded image match by project
path and fragment. Script-selected images use their active resource key.
Both keep the focused document and its selection in place without granting
the sandbox popup access. A script-created link to an indexed image needs
no thumbnail. When there is no loaded binding, the parent resolves the
same image key against the displayed document and opens the original
in the ordinary project file reader with its document return chain.
Static project page links and local links with a `download` attribute use
the same private document channel. The workbench owns the indexed path
and action. Keep the authored link address available to scripts. A trusted
click on an unchanged link supplies only its index. Resolved image links
also supply exact entries to the script image index so a gallery can select
the original by reading a link's address. Load image bytes on use only.
Page links open
in the file workbench. Downloads use the editor's original file reader and
the on-disk filename. Retiring the preview discards outstanding results.
A changed or removed image cannot be overwritten
by a late response. Retain a detached consumer only while it waits for
bytes. Release the dynamic resource and its diagnostic after the last
visible or waiting consumer leaves. Recheck active dependencies on disk
updates and retry without restarting the script. This does not expose a general file
reader, intercept network requests or resolve arbitrary constructed paths.
The reader shares each file read within one render, tracks those paths for
disk checks and cancels outstanding reads when replaced. Failed reads name
the resource and expose a localized retry. Missing images allow the remaining
document to be read.

After the workbench confirms the same document identity and revision, a
notification naming only preview dependencies invalidates those paths.
The same accepted draft and reader authority may reuse completed reads for
other files while rebuilding the graph. Pending or failed reads are retried
on the next pass. Retain only the current graph and active image selections.
A static reference and multiple image keys can share a file. Releasing a
key retires its pending delivery, even if that key is selected again.
Changing the document, draft or reader authority, explicitly retrying, or
checking without a path list starts with a fresh set of reads.

An automatic disk check keeps an open project HTML preview mounted while
re-reading the same resource. When only declarative resources change, update
their values over the active document's message channel. These slots cover
inline and linked stylesheets, inline style declarations with project assets,
image sources and candidates, SVG image links and video posters. Replacing
a missing image with its available bytes uses the same update path.
Refresh matching slots in the document and nested template fragments,
including mounted copies. A removed element stays removed and does not
invalidate the document or updates to other elements. Respect attributes
changed by the running application. For inline style, compare individual
declarations and their priority, so a change to opacity preserves that
opacity while a project background image can still refresh. Keep filters,
form input, disclosure state and scroll position in the document itself.
Replacing the page or its scripts requires a new document. A project preview,
including a self-contained page, reports its first trusted text edit over
the private channel. No field names or values cross the channel. Selecting
a mode or moving a slider alone leaves automatic replacement enabled.
After a text edit, keep the live page usable during a rebuild of the same
resource. Offer the latest successfully prepared replacement with a localized
notice that switching clears the current input. Retire a superseded action
as soon as rechecking starts. A failed rebuild keeps the edited document
and offers a retry. Resolve image requests and links against the displayed
page until the user switches. Styles and images that can update in place
continue to do so. Changing the resource or leaving its history ends this
protection. The workbench does not copy application state between documents
or grant same-origin access.
The resource channel belongs to one preview document and is retired on replacement.
When the browser suspends the page for its back/forward cache, the preview
retains its resource observer, channel and edit protection with the document.
Each restoration resumes the same links and input handling. A final
non-persisted page exit still retires the channel.

Relative file links with an extension, including pages, data and source files, are indexed by the accepted
preview. Only its focused sandbox can request one of these entries through
the workbench's file navigation, unsaved-draft and document return flow.
The editor keeps at most one live project page while viewing its source
or following its links through other files. The selected target and its
document return chain identify that visit, including the predecessor when
a path occurs more than once. Hide the frame and cancel its project reads
while away. Recheck the current draft and dependencies before revealing it.
An unchanged page retains its own selection and scroll position. When a
file link opens another document, the retained page remembers the actual
link element. On returning to that visit, the editor can give focus back
to the frame once the page is ready and the user has not focused another
control. Its private channel then restores focus without scrolling to the
same connected link if its destination is unchanged. The same rule applies
to original image links, including those resolved at runtime. A modal
image preview signals that document only after focus has returned to
its active frame. The child consumes its opener once both the signal
and its own window focus have arrived, in either order, and leaves any
already focused control alone. Two links to the same file remain distinct. Opening
another page, leaving that history, closing the file or changing authority
retires the old frame. This does not persist script state across reloads.
The parent resolves the index and owns the project path. Standalone attachments, absolute
source snapshots and historical artifact readers do not import files from
the current project. This is a static preview, without a development server,
package resolution or interception of script-initiated requests.

Markdown text files offer Source and Preview views of the same current draft.
A newly opened nonempty Markdown file without a source range opens in Preview.
An empty Markdown file opens in Source so its existing editor can accept input.
The initial view settles with the first successful content read, including a
retry after an initial read failure. Explicit source ranges and Find reveal
Source; an existing identity retains its chosen view and dirty draft through
the same file-workbench owner.
Leaving a rendered Markdown Preview for Source records its vertical reading
offset. Returning to the same draft and reveal restores the offset after
rendering. A new file read or reveal uses its own destination and focus rules.

Primary navigation retains visible localized captions on the existing actions.
The Composer's mode selector exposes Work, Code, Work Mission and Code Mission.
Each choice supplies both the work type and conversation target directly.
The selected Mission label identifies the same work type that filters available
Expert Squads. Skill and Expert Squad choices are available from the reference
picker and inline mentions. Selected references remain actual visible input text,
and active conversations retain their read-only original assignment. The toolbar
labels the selected work using its exact accepted or retained read. While that
record is pending, the label uses the selected source's known kind and Chat/Work
experience, when available. New work uses its current launch choice. Archive is
also reachable from the existing More menu and opens the same Settings owner.
Project navigation, global new-chat launch and Composer intent changes capture
their focus origin before asynchronous work. Their shared input handoff runs only
while that origin or BODY still owns focus, and checks the retained textarea is
visible and enabled. Opening a menu during project loading retains that menu's
keyboard focus when the directory load completes. Restore uses its original
trigger with the same handoff, without a global focus listener or parallel store.
The file header exposes Find in file and Go to line for text documents, including
read-only sources. Find and Ctrl/Cmd+F within the file pane or on its selected
Dock tab open the retained CodeMirror view's search panel. The selected tab
advertises both shortcuts while the pane publishes its available text actions.
Go to line opens its native line prompt or focuses the already open line input
through the header action or the same native shortcut on the selected file tab
and throughout the active text file pane, including Preview and the toolbar.
On submission the prompt resolves against the live document
and selection, including after a reload in the same view.
Invalid line syntax keeps the same prompt open with its typed value, focus and
localized formatting guidance. Keyboard and pointer submissions share validation
before the dialog settles.
The native prompt owns its pending line value and submitted validation state for
that open occurrence. A phrase-driven editor redraw projects those same values
with the current language, including its label, submit action and error guidance;
it does not reset the input to the line where the prompt was first opened.
Both actions reveal Source from Markdown Preview first; the same draft, history
and search state stay owned by that editor. The editor publishes these actions
only for its live view and retires them on cleanup. Deferred focus verifies the
original file, load generation and API authority. The main conversation's
window search shortcut is active only while that conversation
surface is visible; Settings and other primary surfaces retire that shortcut.
The shared editor's status area announces an invalid nonempty regular expression
from CodeMirror's current open query. The next and previous commands also report
when they find no match from the current position in their direction, using
their existing matchers. A query change, document change, selection change, or
panel closure retires the direction's result in the same editor.
Regular expression anchors and lookarounds see the original line or document
text. Directional and viewport bounds filter eligible match ranges while
retaining the surrounding source text for the expression.
All code surfaces, including both Diff panes, configure literal case-insensitive
search through the shared editor extensions with the pinned Unicode simple fold.
The registered CodeMirror search patch exposes a `caseFold` search configuration;
its existing string cursor applies the current state policy after its NFKD
normalization to both the query and source code points. The query remains the
original user input, and the cursor retains original UTF-16 ranges and precision
for expanded characters. Case-sensitive, whole-word and regular expression
options retain their native rules. Reconfiguring the fold refreshes the same
search state without rewriting its query or creating another matcher.
Explicit file links activated inside that Preview resolve relative paths from
the current document's parent, using the existing server-path primitives and
selectedFileTarget identity. Absolute paths keep their existing meaning. The
same global click delegate and file-workbench admission retain the document's
project scope, cited range, unsaved decision and read-only source authority.
Chat and artifact project references continue to use their existing scope.
Code-span citations in that Preview also carry the same source-document origin
through the existing editor-selection route. When that route opens the in-app
workbench, the current file admission retains its return chain and reading
position; native editor preferences keep their existing routing. Code-span
paths retain project scope, while explicit links retain document-relative
resolution. Position capture and restoration enumerate both current link kinds
and verify the activated element's own path and label before restoring focus.
Document-relative Markdown images use that same server-path conversion and
the existing scoped file-content reader. Renderer-produced local image markup
becomes a lazy presentation slot before insertion; it mounts the existing
PreviewableImage through a Portal. Each visible image read belongs to the
current document/load/API authority and is aborted on replacement or unmount.
The accepted content publishes its reader target and authority with the file
bytes. Pending navigation cannot bind an old slot to a new document; an
explicitly retained draft keeps its identity when its reader authority changes.
The open project Markdown reader registers each resolved image path when its
first lazy read starts, including paths that fail to load. The workbench uses
these dependencies for disk checks while that preview is active. If the text
revision and resource identity are unchanged, already requested images refresh
in place. A slot may retain its displayed image during a refresh only for the
same reader. Repeated references to the same resolved project path share one
read per refresh. The last consumer cancels unfinished work. A failed read
keeps its path registered for later writes and permits explicit retry.
For a file notification matching only preview dependencies, retain successful
reads outside the changed path or subtree. Queued dependency notifications for
the same reader combine their paths. Checks for the document itself, reconnect,
reactivation or finished work still refresh the complete set.
Switching documents retires the old dependency set. Absolute
sources, stored attachments and immutable snapshots retain their own lifecycle.
Loaded image MIME/base64 supplies the existing image viewer; mutable file paths
do not enter the immutable attachment Blob cache. Loading, failure and retry
remain in the current language. An explicit retry keeps its action and original
diagnostic while that slot is loading and guards repeated activation. Success
returns still-owned retry focus to the rendered image's preview button. Long
read diagnostics scroll within the slot so the rest of the document remains
available. In the shared streamed/static MarkdownBlock, canonical stored
attachment images use these same lazy slots even without a document reader.
The current API authority reads the verified attachment reference; its actual
media, canonical URL and original filename feed the existing FilePart image
presentation and image viewer. Authored alt text remains the image label.
Streaming updates preserve the image slot and its resource lifetime at the
same block and image position while the source path and alt text are unchanged.
Repeated images keep independent preview controls. Removing a slot or changing
its identity releases its resources through the normal component lifecycle.
Message rendering, search text, and list summaries share the same Markdown
grammar for emphasis next to Chinese, Japanese, and Korean punctuation.
Each renderer owns its output extensions. Literal code, escapes, source text,
and link destinations retain their original meaning.

Markdown image previews occupy a separate line within prose. Text before and
after the image uses the full reading column. The preview button follows the
rendered image width so the empty space beside it stays outside the hit area.
While an attachment destination is arriving at the end of a growing paragraph,
list item, block quote or table cell, the worker presents the authored label.
Images use the image loading style and links use noninteractive, dotted text.
Both retain the partial source in their title. Only a parsed image can initiate
a read. A completed or interrupted turn renders its actual Markdown, including
any malformed syntax. This presentation never enters the completed block cache.
Formal task-resource Markdown supplies the same lazy image slots with its
accepted API authority, project directory and immutable document reference.
Relative image URIs resolve from that document's parent inside the same
snapshot and tree. The existing artifact reader reads the manifest and the
selected image's complete resource identity, then supplies its original bytes
to PreviewableImage. Percent-encoded path segments decode once; URI fragments
remain image fragments. Snapshot mismatches, missing resources, non-image
members and invalid references produce local typed read errors. Resource
selection and source-snapshot browsing retain the accepted read scope; they do
not reinterpret the report against the currently selected project's files.
General document artifacts without a task resource reference keep their
existing image semantics.
An explicit named-download destination retains its caller filename through the
shared attachment URL parser. SVG display uses image-display and download keeps
the original bytes and filename. The slots do not infer media from a suffix or
create a second byte cache. Direct HTML Markdown consumers and external/data/blob
or other rooted image URLs retain their existing resource semantics.
New unranged Markdown identities default to Preview as defined above; other
text resources default to Source. The existing editor stays
mounted while hidden, retaining its selection and undo history; Preview uses the
same asynchronous Markdown renderer as Document artifacts. Unsaved preview text
is labelled and the original save/download/leave-draft authority remains in force.
An explicit located file reveal returns to Source for its original range and
keyboard handoff. Preview is a named keyboard-scrollable reading region; other
file types retain their current presentation and no additional content store is
introduced.
When the first read for an explicit file reveal fails, the existing Retry
receives focus if the current reveal still owns it. Background reads and
focus moved to another control leave that focus alone. Successful Retry uses
the existing Source or Preview focus handoff.

The File editor's existing download action exports an editable text draft or the
complete loaded base64 image/PDF bytes with their MIME type and canonical file
title. Binary preview downloads use the shared transport decoder and Blob
download primitive; they do not stringify base64 or refetch the file. Content
without a byte payload, including read-only decoded text, uses the explicit
original-file action. `GET /file/download` defaults to project scope and reads
that exact relative path under the existing Project identity context,
independently of execution model readiness. It checks
the canonical path, streams an opened ordinary file and preserves AttachmentStore
filenames through the same name reader as previews. Explicit `scope=source`
downloads use the same absolute path resolution, including committed source
relocations, as the read-only source-content reader. Both scopes share one
ordinary-file stream and cancellation contract. Read-only downloads preserve
the original encoding and bytes instead of exporting a UTF-8 text projection.
Original downloads represent the current
file read, rather than an immutable historical Artifact snapshot.
Ordinary Read also accepts an explicit `asAttachment` mode for an existing
authorized regular file. It joins the current Office-source snapshot branch and
publishes the exact complete bytes through AttachmentStore, returning its
canonical source reference and original filename. The mode does not decode or
validate the file or automatically inject its contents into Provider input.
An explicit snapshot also returns a `downloadUrl` derived from that source and
its current filename. Models link this exact action to retain the caller's name
when identical bytes already have another canonical name. The existing attachment
GET serves those verified original bytes with a named attachment disposition;
canonical source references still open the current preview. Default text/binary reads, Office profile limits, execution
filesystem authority and the attachment download route retain their contracts.
Canonical attachment reads retain the source's complete declared MIME, including
case and representation parameters. Existing base-media classification selects
the binary/Office branch; authorized original-byte reads and publication into the
current execution project remain shared. Images and PDFs return canonical file
parts directly. Generic application/octet-stream TSV originals join the single
known-text classifier for Source preview, text artifact admission and Provider
text projection. Table projection continues to require explicit CSV/TSV media.
Named actions use that same API-authorized preview entry in both Web and desktop
hosts: it resolves the canonical reference and projects only the action's explicit
filename into the current view and original-byte download. It never derives a
filename from link prose or rewrites published metadata.

The same pane retains one current action failure. Starting a download does not
retire it; a current successful browser download handoff retires only an existing
download failure. Successful draft export preserves an unresolved save conflict,
its original diagnostics and comparison action because it does not change the
editing base or save the file. A new download failure remains the current action
failure under the existing latest-failure contract.
For project binary content without a supported reader or inline bytes, the empty preview owns the
single Download action and its local retry feedback. It displays the localized
byte count from the accepted binary file read, including zero. The count
describes the same readable resource without fetching the download.
An explicit first reveal hands off still-owned focus to that action.
Recovering removes only the
download error and returns focus still inside its details to the same action.
The original-byte route always returns `application/octet-stream`, matching its
OpenAPI binary schema and default SDK Blob parsing even for TXT or JSON originals.
The filename remains in Content-Disposition; preview MIME types remain separate.
The same action is available in the non-previewable file empty state. Its binary
request captures the current API authority and file owner; file/authority changes
and pane cleanup cancel that request. Only its retained owner may show a download
error, through localized Feedback with complete diagnostics. Other editing and
navigation controls remain usable. Loading and file navigation reservations
retain the same disabled boundary as text downloads.

Every accepted explicit file-open request advances the existing reveal revision,
including a repeated range-free request for the current resource. The main
workbench consumes that revision to reveal a hidden Dock. Repeated resource
identity preserves the editor draft and loaded content; line citations also
retain their existing exact range reveal behavior.
FileEditorPane captures the current focus origin with that explicit reveal revision,
before an asynchronous read can mount its CodeEditor. Source excerpt navigation
consumes its one explicit file-open intent in a microtask queued by the existing
dialog close-autofocus lifecycle. Normal opener restoration and focus-scope
retirement complete in that call stack before file admission can synchronously
open an unsaved decision. Consumption requires the same pending action identity;
reopening the excerpt or cleaning up its entry retires that action. The captured
API authority, source selection epoch and directory must still be current.
Clean and dirty files then share the existing file admission and reveal owners,
including already mounted files. Dialog and CodeEditor retain their sole focus
lifecycles and the editor's protection for another control chosen during loading.
The native Markdown preview consumes the same explicit reveal revision once when
it is the visible, connected, sized and ready content view. Its existing pane
origin/BODY/self guard owns the native focus handoff through the shared frame
scheduler; other focused controls retain ownership and settle that reveal. A view
toggle or ordinary content refresh does not create a new reveal. Hiding or
cleaning up the pane cancels the scheduled preview action. The hidden CodeEditor
retains its own layout/reveal lifecycle, and file-scoped Find still opens that
same editor's search without another query or draft owner.
Both range-free file opens
and citations use that layout-measured reveal for keyboard handoff. A newly created
file can receive input immediately; no synthetic line range is added. Artifact
editors without an explicit workbench reveal revision retain their own focus flow.
Range presentation still
sets the cursor, line band and scroll target after layout measurement. It transfers
keyboard focus only while the original origin, BODY or that editor's content DOM
still owns it. A control focused during loading retains its keyboard ownership.
The origin belongs to the existing pane/reveal lifetime; no global focus store or
new navigation revision is introduced.
Read-only CodeEditor content keeps a normal keyboard focus entry through the
existing read-only compartment's content attributes. It remains non-editable
at both the state and DOM levels; range reveals can focus the same view, and
navigation/search commands belong to that editor rather than the page.
Inline read-only Code artifacts share the existing content-sized text-attachment
editor layout. CodeArtifact projects its actual editable flag as a read-only
data attribute; the nearest non-open Code frame's direct body/editor children
own this sizing. Short content uses its native height, while long content uses
the same bounded inner scroller. Native workspace expansion leaves that selector
and uses the existing filling layout; closing returns the same mounted editor
to content sizing. Editor state, measurement and keyboard ownership remain with
the existing CodeEditor and CodeMirror owners.
Text file-preview artifacts use that same content-sized layout for the File
frame's direct ResourceTextPreview child while inline. Short original files use
their natural height and long files retain the same bounded inner scroller;
workspace expansion exits this sizing, retaining the original mounted editor.
Notebook code cells share this content-sized layout while inline and expanded.
Short saved code uses its natural height; long code uses the same bounded
CodeMirror scroller. The notebook body owns scrolling across cells and outputs,
while each mounted editor retains its native query, cursor and code scrolling.
No per-cell fixed minimum or parallel height measurement is retained.
Each Notebook code cell retires its native selection, scroll snapshot and
line-wrapping mode through the existing bounded Code reader record, under
the canonical artifact-reader identity, actual immutable cell position and
captured API authority. Its complete native search query uses the existing
conversation artifact presentation record under that same cell identity.
Returning to the retained Work restores each cell independently; Markdown
positions count toward cell identity. This adds no reload persistence, document
copy, execution kernel, search-panel visibility or focus retention.
The Notebook's existing outer scroll host separately retains visible native
left/top positions under the canonical artifact-reader identity and captured API
authority, in the same memory-only 200-entry bound. Returning restores that
initial intent when the host and its actual cell boxes become measurable,
including image-output layout changes. Native wheel, pointer or navigation-key
input takes over; subsequent scroll events retain the new position. Retirement
removes observers and listeners instead of capturing geometry after child editor
destruction. This adds no content copy, reload persistence or second scroll host.
That same host is a named, keyboard-focusable region with the existing accent
focus outline and a thin native scrollbar using the current scrollbar tokens.
Page and arrow navigation and scrollbar dragging remain browser-owned actions;
the region's accessible name interpolates the authored title in the current language.
The shared CodeMirror theme uses the same token-based selection background while
focused and unfocused. Its focused rule follows the native direct scroller and
selection-layer hierarchy, retaining nested-editor focus isolation and syntax
colors across application themes instead of inheriting a fixed base palette.
CodeArtifact exposes explicit Find and Go to line actions through the existing
CodeEditor's navigation-ready handle. The same mounted editor owns the native
query, line prompt, focus and cursor in both published and resource-inspector
Code frames. Actions become available with that handle and retire with its
cleanup; no separate query or navigation state is introduced. Local editable
copies continue exporting their current source without changing the original
publication or project file.
Retiring a CodeArtifact retains its immutable native selection, scroll snapshot
and line-wrapping mode with its optional local draft in one canonical-reader/API
authority record. The existing 200-reader memory bound expires them together, so
an initial native scroll effect always belongs to the same retained document.
A source edit supersedes the retired position; a subsequent retirement captures
the current document's native position. The former draft-only map is replaced.
CodeEditor's optional initial/retirement interface restores native selection and
`scrollTo` only when creating the view, and captures before destruction. Its
wrapping compartment uses that initial mode; mounted editing and navigation stay
native. Explicit source-range reveals still run through the existing measured
navigation path. Hosts without explicit reading retirement keep their defaults.
This adds no reload persistence, undo-history retention, document copy or active
scroll owner.
The shared editor reveals a focused native navigation-panel control through
its scrolling ancestors, so Find and Go to line remain visible inside source
snapshot dialogs as well as expanded readers. The library retains panel creation,
query and cursor ownership; the focus listener belongs to the mounted editor
and retires with it.
Code, Notebook and Diff artifacts resolve editor grammar from the declared
language through the shared code-extension mapping. An authored Code filename
remains the displayed and exported file identity; it cannot override that grammar,
including extensionless Python and explicitly plain-text content named with .py.
An absolute Source target displays a localized read-only badge in the file
toolbar's save position. This status derives from the same target that owns
the editor's read-only mode; editable project-file targets retain their save action.
The shared CodeMirror theme also owns its built-in panel fields and buttons:
input surfaces, text, control sizing and focus use the existing design tokens,
so library light defaults cannot mix with the application's dark text palette.
The library retains its search layout, commands and keyboard behavior.
The native Go to line command identifies its own dialog through the public
dialog API on the current view. Repeated toolbar or keyboard entry focuses
that same pending input, retaining its value and validation state. Ordinary
editors and both MergeView sides use this single command; File's selected-tab
keyboard scope retains its existing navigation handoff. Other dialog types
and separate views keep their independent native lifetimes.
Both CodeMirror creation sites share the current application catalog through
one phrase mapping and a local configuration compartment. Locale changes
reconfigure the existing views, retaining their document and search state;
the library owns panel rebuilding. The editor's current accessible name updates
with its existing read-only content attributes instead of a mount-only label.
Equivalent phrase records retain their extension identity. A real phrase change
captures the library's scroll snapshot before configuration and applies it in a
following transaction, preserving the reading anchor across internal remeasurement.
Both ordinary CodeEditor and DiffArtifact use the same content configuration for
editability, read-only semantics, keyboard entry and accessible name. Each Diff
side combines its current translated role with the authored version label.
Each Diff version header also exposes Find beside that version's label, with
an accessible name containing the current translated role and authored label.
It opens that live side's existing CodeMirror search panel. The two panels keep
their native query, focus and keyboard ownership; the header adds no query state
or document copies. Side labels can truncate within their own column while the
Find action remains visible, in both inline and expanded reading layouts.
Across Diff remounts, the existing bounded conversation artifact-display record
retains each side's search text, case sensitivity, literal, regular-expression
and whole-word options under the canonical reader identity. Native query changes
refresh that memory-only intent; a new MergeView restores it once through the
public search effect. Active queries and matching remain owned by CodeMirror.
Restoration leaves panel opening, focus, selection and scrolling to native
commands and stores neither document copies nor editor instances.
Code artifacts retain the same five search-intent fields in their canonical
artifact-display record. The shared CodeMirror search service owns their query
snapshot projection and the Diff listener alike. CodeEditor accepts an optional
mount-only initial query and native-query change callback; only Code artifacts
bind this contract to conversation memory. Other editor hosts keep their own
existing lifecycle. Source drafts, replacement text and native navigation remain
independent of this memory-only query intent.
CodeEditor and each Diff side share one search-feedback extension. Native query
validity supplies invalid-regex feedback, and the native directional no-match
callback supplies the next/previous outcome. Query, document or selection changes
and panel closure retire the previous directional message. Each live editor
owns its own transient feedback key; locale changes translate that key without
copying the native query. CodeEditor presents it in its existing language status
bar. Diff presents the two independently labeled, polite status messages in a
two-column footer outside the native merge scroller; the expanded body reserves
an automatic footer row while the merge retains its existing scrolling owner.
The merge library's unchanged-region widget is a native button in the maintained
package patch; Enter and Space use its existing synchronized expansion action,
then return focus to the originating editor. Explicit selection ranges, including
native search navigation, reveal every unchanged region they touch through that
same native collapse field. The mapped sibling region expands through the existing
uncollapse effect and chunk mapping, retaining native query, selection, focus,
spacer and scroll ownership. Collapsed text and action names use
the same phrase catalog, and the shared editor theme owns their surface and focus.
Citation reveal completion also requires a visible editor host with usable
dimensions. A retained hidden view keeps the current request unsettled;
the shared animation-frame scheduler and host resize observation apply that
same range after layout becomes visible. CodeMirror's measure phase confirms
usable layout and finished finite host motion before scheduling the reveal
outside the library's update phase. Completed request identity prevents
ordinary resizing from replacing the user's subsequent reading position.
An explicit whole-file source has no line range. Switching the retained view
to that source clears the prior citation band through the same decoration
effect while preserving its cursor and reading position; its current request
identity still includes the existing reveal revision.
The file pane uses the existing forced tab mount so hiding the Dock or selecting
another tool retains that single draft owner and its navigation guard. Closing
the file still clears the canonical target after the guard resolves.

Workspace selection asks this same editor owner before changing the selected
source, directory, intent, tools or accepting durable creation/dispatch. File
closure and the admitted workspace epoch commit synchronously through the file
owner's guarded boundary. Cancel, an explicit current-source no-op or a newer
user/committed-fact selection keeps both original file and workspace facts.
Internal hydration/directory primitives consume the explicit epoch; they do not
start another selection. Committed handoff/removal/recovery facts converge their
source while retaining the independently scoped file owner and tools.

Concurrent global Composer attachments share the existing single allocation
owner across admission, anonymous Project creation and complete activation.
When an attachment creates the Project, activation navigates to its Project
home in the current tab. Refresh and history replay use that directory to
restore the draft even when a different Project was last saved in settings.
Anonymous Project creation and both global and project-scoped conversation
creation await the server's mutation receipt. The ordinary read deadline
cannot settle these writes. Explicit cancellation, authority and selection
checks still govern the caller. Subsequent reads keep their own deadlines.
Inputs capture their source epoch and begin transient byte capture immediately.
The resolver synchronously returns one readonly operation whose Promise yields
the exact directory/accepted epoch receipt. It explicitly accepts either
attachment admission or an already admitted epoch. Its
pointer, current admission sequence and workspace epoch must still agree;
same-lineage inputs join before a half-activated directory can return early.
Fulfilled operations remain current for their accepted epoch after the allocation
pointer is released. File and folder inputs register their identity before
awaiting; the Composer derives indexing count and Send availability from that
single live collection. Completion removes only its own token. Receipt and
operation validation keep late input bound to the Project that accepted it.
Current failures retain their own error feedback even when allocation rejects;
actual workspace navigation expires old input effects.
Parallel uploads publish accepted references in registration order within the
current selection. A failed or discarded predecessor releases its position.
The same live token collection owns ordering, capacity checks at publication
and the indexing indicator. Composer and message image thumbnails preserve
the entire frame, including document edges. Adjacent user Messages can
share a bubble. Each image strip belongs to exactly one Message and stays
with its text. When two thumbnails fit, multiple images share the row
within the bubble's available width and keep their full frame. Mixed
file types keep their submitted attachment order. Each contiguous run of
user images forms a wrapping strip in place. Intervening documents retain
their position and all strips share the message's image navigation and
attachment numbering. Image-only attachments still precede the prompt.
Visible queued entries use the stored image thumbnails from their own
ordered file parts. File-only entries show file names in the preview.
While editing the message text, keep the count, image previews and other
file names visible in submission order. Duplicate names use positions among
all attachments, including documents between images. A file-only entry starts
with an empty editor. A user can add or clear its instruction while keeping
the same ordered files. A text-only entry still needs nonblank text. These
rules apply to Save, keyboard submission and conflict resolution.
Opening an image uses the same original reader
as the Composer.
Batch capacity feedback is presented when the input is accepted, before awaiting
its parallel uploads. The already-known file limit belongs to that input rather
than to the workspace selected when its final upload happens to complete.
The shared workspace runtime departure clears the existing volatile attachment
list alongside conversation replay and projection. Global New Chat, project
switches and project close follow this same owner. Same-project intent changes
retain their explicit attachment handoff; durable original files and scoped text
drafts retain their existing owners.
Automatic Project allocation transfers the current draft from its global launcher
key to its admitted Project key through the same draft-store operation used for
Project-to-Session creation. Each transfer reads the latest source record and
retains its text and existing quotation, with other scopes preserved. An
independently authored destination retains both records. Ordinary first-send
Session creation uses the same transfer, notifying the admitted Session scope
before its view is hydrated. Dispatch captures the admitted draft revision and
retains the original input and attachments until durable acceptance. A validated
real user Message with the exact Session/Message identity, or the successful
Session response, acknowledges that input. Mission wake and Task follow-up use
their existing successful acceptance responses before loading their views.
Acceptance consumes only the unchanged authored text, quotation, attachment
references and draft revision; a late receipt preserves newer input. A failure
before dispatch is reported as a send failure. After dispatch without an
acceptance receipt, the composer reports that delivery could not be confirmed
and retains the draft. After confirmed acceptance it says the message was
received even if the response is incomplete. All three retain the original
diagnostic when available; neither the error status nor its text establishes
acceptance.
The current Composer releases its existing submission busy state after the exact
real acceptance receipt. The accepted request continues waiting for its original
model result independently, while a new authored input can use the same Session.
Ordinary Conversation launch shares this one submission owner after Session scope
handoff; Mission creation retains its separate view-handoff lifetime. Existing
draft revision, submission generation, selection and API authority checks keep
late responses from consuming new input or clearing a newer submission.
Session, Mission and Task follow-up retries retain the existing draft submission identity for
the exact serialized request content, including files and model. The existing
submission.text stores that content identity; draft.text remains author prose.
An uploaded attachment is itself a draft for a Conversation or Task follow-up.
The same draft decision controls Send, Enter and the primary action during work.
Direct and queued Session requests keep the ordered file parts when there is
no prose. The retry identity remains separate from the empty draft text.
Mission wake requests continue to require authored text.

For a running Session the queue total includes messages awaiting the next
step of the current turn. Only later turns can be reordered during execution.
When paused, every pending row can move within the displayed resume order.
Each arrow identifies its neighbor so that a concurrent change can be shown
for review before retrying. Moving a row leaves the queue paused. When another
view reorders messages, the focused inline editor keeps its text selection
with the same queued message, including moves across the old lane boundary.
The row action names the selected message as the first to send
and makes clear that the remaining queue resumes too. A stationary pointer
over a replaced row action does not open the new action's tooltip.

Clear applies to a reviewed revision of the paused queue. Wait for outstanding
submissions before offering it. Dismiss the confirmation when its queue or
owner changes. If the server reports a revision conflict, reload the queue
and tell the user to review it before deciding again.

Pending rows expose their stored files in message order during execution,
pause and inline editing. A file opens through the shared attachment reader
using the queued part's original address and filename. Image thumbnails
keep their message group. Reviewing a file leaves the pending input and its
position unchanged.

Pending background results use their participant, source kind and structured
wake metadata to identify a process exit, shell command result or agent
completion. Show the identifier and localized status with the original
notification available for inspection. A result has no text editing action.
Keep the same queue order, delivery controls, removal and automatic collection
as the underlying inbox. Authored text remains literal regardless of its wording.

When the first human input in a default conversation consists of uploads
alone, the first named manual upload supplies the title. A file label is
literal. Authored prose takes precedence in a mixed opening message.
The title length limit preserves complete Unicode characters.
Before a Session dispatch without an explicit model, the request reads its exact
Session's effective configuration through the existing config owner. Passive
view projection completion cannot change the identity of an unchanged retry.
An unresolved model retains the preparation error and authored input.
Confirmed Stop retires its matching retry identity while preserving unaccepted
prose. A Task follow-up uses its original business request ID for the accepted
Message and ingress even after the Message moves to the Orchestrator Session.

Page exit checks the registered file owner, settings drafts, Mission creation
and request edits, and pending-message edits across sessions. Mission forms use
their existing local close decisions. A changed queue edit still needs protection
when another window has removed or sent its original message. Each source
releases its own registration when its changes are resolved.
Only dirty pages register cancellable beforeunload confirmation. Actual page
destruction runs the one idempotent teardown on non-cached pagehide; browser Stay
and cached page preservation keep the mounted root, listeners and draft live.

Ctrl/Cmd+S within the file pane invokes that same dirty/save/error owner and
prevents the browser's Save Page action. It is not a global shortcut or a second
filesystem writer. CodeMirror retains its existing search and undo keymaps.

Editable project file reads expose an opaque revision of the same read bytes and
canonical physical resource. Both file save actions send that exact revision to
the single conditional HTTP writer. Canonical blobs in the current Project's
database-scoped AttachmentStore return their text without an editable revision;
the locked conditional writer rejects them with FileInvalidPathError. Metadata
sidecars and same-named ordinary project copies retain their existing editable
contract. The pane derives input editability, Save and the read-only badge from
this same revision-bearing text contract and the source target restriction.
A typed conflict preserves the authored
draft and loaded baseline. Reload uses the same unsaved decision owner and only
publishes a successful response still owned by the resource, generation and
draft revision; failed or superseded reads retain input. Save-and-leave errors
remain visible inside its decision dialog.
The dialog captures the original file's complete project-scoped path alongside
the leave reason. The visible path can wrap and stays tied to that original
file through the dialog close animation.
The file header exposes Copy full path for its admitted target, including an
unsaved draft's original file. Its tooltip and editor identity use that same
complete location while the visible relative path retains its wrapping layout.
The shared clipboard-copy control writes through the sole host clipboard
transport, using native Windows separators where applicable. Its success and
failure feedback belongs to the current value and mounted control; copying a
location does not save content or navigate.
The same unsaved decision names its actions by their consequence: Keep editing
retains the current draft; Discard changes completes the pending operation without
saving; Save and continue completes a pending navigation or file operation after
saving. Reload uses its existing Discard and reload action and names the other
choice Save and reload. These localized labels read the existing leave reason;
they do not introduce another decision owner or change save, navigation or focus.

File actions retain their native focus during transient save, reload and download
work through the shared Button's ARIA disabled/busy states. The existing action
owner guards repeated activation, including Cancel/Discard while the unsaved
decision is saving. Native disabled remains for an unready resource or reserved
navigation. A clean Save remains discoverable and ARIA disabled; the existing
dirty check owns whether any write is needed. The writable file header exposes
that local draft state and active save in one localized status region. Markdown
preview uses its own unsaved-edits wording in the same region. A clean status
means the draft matches the editor base; it is not a disk freshness claim.
The Save button keeps its label and busy semantics. Successful leave retains
the destination's focus lifecycle. No delayed focus repair or parallel focus
store supplies this behavior.

A file navigation rejected by the current editor's busy admission displays inline
feedback in that file's panel. The notice belongs to the exact selected target,
API authority and reveal revision; its wording follows the editor's real busy
state and invites an explicit retry once ready. A successful target commit clears
the notice. Revealing the existing panel does not replay navigation, change the
reveal revision, move link focus or bypass the current read/save reservation.

The file header lays out the current name with its document return action in
one group. The file controls share the available row when their intrinsic
widths fit and move together to the next row when space is limited. The
metadata and save status keep their full-width row. The file location wraps
within that row so narrow panes can show the full path, including its spaces.

The file header can show the containing folder of an opened project file in
Explorer. Its existing directory request activates that tool, reads and focuses
the exact parent, and directs root entries to the project root and search field.
Switching tools retains the open file and its current draft.

When the current Work Ledger selection moves from its shared active presentation
to inactive, the same open-file disk check runs for that selection's project.
The accepted selection key, epoch and API authority bind this transition; an
initial read or another selection cannot supply its preceding activity. This
also observes command-written files without enabling a directory watcher.
Clean content accepts the current read; edits retain their existing draft and
base with the ordinary disk-update actions. This uses the existing file reader
and operation admission rather than deriving changed paths from commands.

A conversation checkpoint preview that reports an external edit requests
the same disk check while it still owns the selection. A stale preview
rejection also requests this check before displaying the error. Editors
reconcile against their accepted content even if the user cancels the
dialog. The original approval remains invalid.

The shared CodeEditor synchronizes accepted external text through the raw changed
ranges from the existing CodeMirror diff implementation. Native selection,
scroll anchors and history therefore map through the actual edits, including
unchanged text between multiple edits. Diff positions use the editor's normalized
document; the existing line-ending effects retain the accepted original format.
Explicit citation navigation keeps its existing reveal identity and ownership.

A branch notification for the same Git checkout invalidates the Explorer listing
and an open project file. Clean content is read again from the existing file
endpoint. The editor keeps unsaved text and its editing base, and offers the
ordinary disk comparison or reload action. A file opened from an explicit
external source keeps its own reader.
After rejoining the notification stream, the editor checks the open project file
once against the disk snapshot. A changed clean file accepts that content. A
changed file with edits keeps the original editing base and draft and shows the
disk comparison action. An unchanged editable snapshot keeps the existing view.
Returning to the open File tab, showing the workbench, returning to a visible
document or switching between established source, split and preview views
requests the same check for the active project file and current connection.
Visibility and window focus events in the same frame share a read. The initial
view selected by a file read does not trigger another read. This also observes
edits made outside OpenCorvus before the return.
An active editable project file also checks its physical entry on the Explorer
refresh interval while visible and online. A missing or replaced entry requests
the same disk check. Reads, saves and adopted comparisons retain the entry
identity in the editing baseline. The entry check detects replacement, while
the content revision still governs edits, including writes to the same entry.
Read-only encoded previews derive their source from the accepted bytes. Identical
bytes retain the existing PDF page and image view; changed bytes enter the same
preview resource lifecycle. Download-only binary content accepts current metadata.
The same disk check follows a committed project file edit or a change observed
by the enabled worktree file watcher. The Work Ledger stream carries the original
source and validated project-relative path in its existing file-change event.
A committed host tool edit supplies one path notification. Its paired raw
watcher event carries the successful edit's `hostEditOccurrenceID` for other
subscribers and is already represented in the ledger. Independent watcher
observations, removed paths and Task updates still reach the ledger even when
they immediately follow an edit at the same path.
Within the owning project, the change path matches either the
open file or one of its ancestor directories at a path component boundary. A
saved editable resource identity also lets a project alias observe the same
file. Pending checks wait for the current editor operation and expire with the
owning target or server. The editor reads the current disk snapshot through its
existing reader, including when its own save produced the event.
When a recheck finds the open path missing, the editor explains the missing
path and keeps the loaded text and local draft. A later successful check clears
the earlier reload failure. Reading an editable snapshot at the same canonical
resource also clears a previous save failure caused by the missing path. If
the same resource and revision are back, the accepted editing base and current
draft stay in place. An automatic read
failure leaves a pending save conflict or other action failure in place.
Whole-file chat references from the editor, its shortcut and the tab menu use
the owning editor. The Explorer also consults that editor for an unsaved file.
When a project text file has unsaved edits or a pending disk change, the user
can attach the current editor text or explicitly link to the disk file. A
known missing original offers the editor text alone. Confirmation binds to
the same file, draft revision and conversation. The normal attachment flow
stages the text without saving the file or sending the message. Explicit
selections continue to quote their selected range.
After Explorer confirms a rename or move, the current writable composer can
update standalone project file citations in its unsent draft. A single review
lists old and new references for the successful moves, including files under
a moved directory. The operator can keep the original paths. An update retains
the cited lines, quoted content and other draft fields. It requires the same
project, conversation and reviewed draft revision at commit time. This review
does not cover filesystem changes outside Explorer or past messages.
When an unsaved draft encounters a missing original path, a save conflict, or a
pending observed disk update, its feedback offers an explicit Save draft copy
action alongside the applicable comparison and reload actions. The confirmation
names the owning project and takes a distinct project-relative file path. The existing create operation
submits the current draft text and retains its normal conflict and formatting
contracts. After a successful create, the feedback names the receipt path for
that draft. The original editor retains its own path and unsaved changes.
Saving a copy leaves the original file and the editor's accepted base intact;
later edits retire the earlier copy receipt through the existing draft revision.
The unsaved close or reload decision uses the same applicable file-feedback
actions and copy receipt as the editor. A conflict can therefore save a draft
copy directly inside that decision, through the existing app dialog and create
operation. Cancelling or completing that nested copy leaves the original
unsaved decision, draft and editing base in place; the copy does not approve
leaving the file. Its recorded destination remains visible in either feedback.

Save All progress, results and focus restoration belong to the originating
project directory and connection. Switching either retires the batch display.
A partial failure stays visible until the unsaved files are resolved or a new
batch starts. A successful batch retains its timed confirmation.

The same file owner offers a read-only disk comparison in its header and named
save-conflict feedback, including its unsaved decision. When a batch close or
navigation presents that decision for a background file, the decision owns
the comparison for that file. Block choices and disk base adoption remain
available under the same checks as in the visible editor. One cancellable read of
the existing file-content route owns the disk snapshot; the loaded baseline and
authored draft remain in their existing signals. The comparison displays the
snapshot target's complete project-scoped file path and allows it to wrap. The
base is the most recently loaded, successfully saved or explicitly adopted disk
text. Closing, replacing the read,
changing resource or API authority and unmounting retire that read. Three pair
views compare disk/draft, base/disk and base/draft through the shared text
diff renderer. The comparison body scrolls as one region from the file path
through the last diff row, with the dialog header and actions kept in place.
Changed text rows use the shared before/after line headers. The focusable
result area identifies the actual selected source and target versions.
After a block decision in the comparison, the current review determines the next
undecided block, starting at the resolved position and wrapping to the beginning.
The position, highlighted change and keyboard focus move together in both source
and rendered views. Only a finished review automatically moves focus to the
completion actions. Rendered columns share the space below their controls and
allow scrolling to continue into the comparison body at their boundaries.
For identical logical lines with changed line endings, the
shared renderer shows each changed line range with its before and after
separator, including a missing final line ending. Recorded change counts
retain their original comparisons. Base/draft uses the editor's accepted base
and current draft
even when the disk read is pending or fails. The two disk views require the
current readable text snapshot. Disk status and diagnostics remain available
alongside a local comparison. Refresh updates only the disk snapshot. While a
comparison read is pending, the same focusable refresh control reports busy and further
activations wait for that read. Close can still retire the read. Non-text and failed reads
retain explicit current-language feedback and original diagnostics. Reading,
refreshing and closing a comparison preserve the draft and editing base.
For a dirty writable text file, a different current disk snapshot with a revision
offers an explicit Keep draft and use this disk base action. It asks the operator
to review and merge the wanted changes first. If the automatic disk check
observes a different editable revision or confirms the target is unavailable
for editing, the comparison keeps its displayed snapshot and marks it out of
date. The UI directs the operator to Read disk again and holds adoption until
the displayed snapshot matches the accepted read. This same file owner updates its
existing content/base to that displayed snapshot and closes the comparison;
the authored draft and pending leave decision remain owned by their existing
signals. It writes no file or navigation approval. A later explicit Save still
uses the unchanged conditional writer with that snapshot's revision, so a newer
disk change produces the ordinary FileWriteConflictError.
Adoption retires only the current save-conflict or unconfirmed-save feedback tied to the former base;
other action errors retain their existing lifecycle. It does not report a save
or change the pending leave decision. A later conflict is presented by the same
ordinary save failure owner.
An explicit adoption binds a one-shot close-focus intent to the existing content
load generation. The close hook consumes that intent only in the same generation;
content/authority changes and cleanup already advance that generation. Ordinary
closes retain their original opener lifecycle.
After the feedback retires, this scoped close-autofocus intent returns
focus to the current decision's available Keep editing action when that decision
remains open, or to the current file pane's available Compare with disk action.
Unresolved action errors retain the normal opener lifecycle. The current target
must remain connected, visible and enabled. This uses the current control without
delayed focus repair or another focus owner.
Source-only resources, failed/non-text reads, retired reads/authorities and reserved navigation cannot
provide this action. No automatic merge, forced write or second draft is added.
Tool and VCS diffs retain their original FileChange evidence contract before
delegating valid text endpoints to the same presentation; editor comparisons
never synthesize change receipts or Artifacts.

Explorer move/rename/delete asks that same file owner before mutating an opened
resource or its ancestor. The shared file admission holds its preparation
through the approved draft decision, then becomes the reservation for the
requested operation. The decision can save the draft while preparing.
Background reads for the current editor wait through preparation and reservation,
and resume from their existing observation once the owner releases it.
The file-workbench service reconciles every successful
physical result immediately. Explorer refreshes all completed members even when
a later batch member fails, without owning a second editor target mapping.

Batch Copy uses that same completed-result reconciliation, including active file
search and the actual copied destination selection. Directory destination forms
validate their raw required input before normalizing it: relative dot segments
may identify the valid empty project-root key. A complete single-entry target
still requires a basename. File mutation sources cannot identify either the
current directory root or its Git worktree root, through lexical or physical
aliases. Independently addressable terminal symlink entries retain their own
move/delete semantics; an ancestor link does not make an entity root mutable.

File Node type describes the entry: an actual directory entry is `directory`,
and other entries, including terminal symbolic links and junctions, are `file`.
Listing and mutation receipts use the same entry projection and ignore-directory
hint. Listings extend this with the required `directoryTarget` boolean, observed
from the current target under the same project/worktree path authority. Ordinary
directories and admitted healthy directory links are expandable; files, known
missing targets and out-of-scope links are not directory targets. Unknown target
observation errors fail the listing. Listings sort directory targets before
other entries. Mutation receipts retain only the five entry fields and do not
perform another target query after publication.

Explorer's current successful listing owns this target fact. Expansion, folder
menus and destination actions use the link's original logical path. Selection
retains entry identity and its listing, editor or index origin. Explorer search
reads combined file and directory entries once, using the directory suffix to
retain the indexed type. Opening a directory match reveals the exact folder in
the project tree through the existing directory request. The search input holds
focus while the result row retires, then the directory, root or retry receives
focus. Files retain the normal editor action. The shared host search compares
queries and enumerated candidates through forward-slash matching keys derived
from the host path separator. The fuzzy library returns the original candidate
identity, including the directory suffix. Windows native and portable separators
therefore match the same file; POSIX literal backslashes retain their identity.
Hidden-directory preference consumes that same matching projection. The index,
API result paths and file-opening authority remain the original sources.
Fuzzy matching keys fold non-ASCII code points through the pinned Unicode 17
simple case data while retaining ASCII capitals for the fixed fuzzy scorer's
word-boundary ranking. Query and candidate keys use the same projection; results
retain the original candidate object, path and directory suffix. Exact absolute
and displayed-path branches keep their existing identity contract. Composer
reference-name fuzzy ranking reuses this key after its existing NFKC projection;
the library's existing accent handling, score ordering and result limits remain.
Same-name results display their shortest distinguishing parent path on a
separate line that can wrap at the Explorer's current width. The existing
virtual list measures those rows; a focus target taller than the viewport can
settle when it fills the visible region.
Explorer search uses the same owned result for waiting, errors and rows. A
previous result with identical query text does not settle a new query source;
the current source must supply the result before the page reports no matches.
The published deferred query retains its source while its normalized value is
stable. Clearing the input restores the tree immediately. Explicit retries and
file-change refreshes still read the current source.
With focus inside the visible Explorer or on its selected Dock tab, Ctrl+F or
Command+F focuses the existing search field and selects the current query. The
editor and conversation keep their respective find commands.
Escape on a focused search result returns to the search field with the query
intact. Escape from the search input clears the query through the existing field.
An open result menu dismisses through its own Escape handler first.
The existing directory refresh batch rereads a settled search once when it
observes changed membership in an already read directory. A newer query or
an active file operation owns its own read. If an updated result removes the
focused search row, focus returns to the search field.
During a path mutation, that successful passive return also notifies the
operation's existing focus owner. Only the owner's exact opening row and the
same current scope and query can transfer its return target to that search
field. The completed mutation can then continue to its actual destination
through the existing row focus mechanism. A user-selected control remains
authoritative; operations without that owner retain the ordinary search return.
The handoff lives in the existing token-owned mutation and dynamic return target,
and retires with that operation.
Ordinary project searches publish actual file and directory paths from one native
walk. The walk retains project ignore rules and does not recurse through links.
Empty directories participate in the same index, with their original directory
suffix. The completed index orders both kinds before publication. Combined
file/directory candidates use the same path order.
The two diagnostic directory-tree commands read the same native candidates,
present them breadth first, and omit the actual project configuration
directory subtree. A similarly named user directory remains a regular candidate.
Its fuzzy candidates therefore have deterministic input order for equal-score
bounded windows, independent of parallel scan arrival. Returned fuzzy results
keep higher matching scores first and use original path order to resolve equal
scores. File windows retain their prefix when requesting an additional result.
Directory searches without an explicit hidden-path query rank visible and hidden
candidate groups separately under that same bounded matcher, then compose the
visible group first within the requested limit. A high-scoring hidden candidate
cannot displace a matching visible directory before that preference is applied.
Explicit hidden-path queries retain the ordinary score ranking. Empty
queries consume that same index order and preference. Matching scores and original identities retain their existing
contract; this does not replace score ranking with alphabetical browsing or
promise identical ordering across host platforms.
A successful parent listing retires
unavailable child directory namespaces across expanded paths, cached children,
errors, loading and existing read tokens; it does not cover `..` siblings of an
empty project-root key. Failed parent reads preserve the last successful facts.
Completed read receipts keep their actual result when later parent observations
retire a branch. Moves map every expanded path and collect its required reads
alongside the source/destination parents, without deriving target facts from the
mutation receipt. The existing editor owner commits a successful move's new
logical path, then the content API determines bytes, revision or original error.
This does not add physical alias tracking or promise atomic target stability.

Copy and move carry the entry kind and physical identity from the selected
source. A replacement at the same path returns HTTP 409/FileEntryChangedError
and requires a fresh selection. Copy reads the selected entry's saved content
at execution time. A batch preserves each top-level selection and reports
successful copies up to the first failed source.

Move verifies that the destination parent's actual access chain remains
independent of the source entry being retired before native publication. A
dependency returns HTTP 400/FileInvalidPathError with the original destination
path; an existing destination entry, including a dangling link, takes precedence
as HTTP 409/FileConflictError. A different filename spelling that resolves to
the exact same directory entry may proceed through that same native no-replace
rename, allowing Windows case-only renames. Identical names and distinct entries,
including separate hard links to the same inode, retain the conflict response.
Independently addressable aliases to the same
target remain valid. Entry identity combines its exact address with BigInt
filesystem identity; Windows observes the terminal reparse entry through one
non-following handle and preserves junction versus symbolic access namespaces.
This integrity check does not apply to Copy or claim atomic external-retarget
protection. It does not add directory-link navigation or a second receipt.

Move/copy use one access resolver for source declarations and the complete final
tree. Access namespace and actual lookup position remain distinct; Windows
junctions retain the outer namespace while symbolic links replace it. Current
source facts and actual Copy staging facts supply entry identities, original
link text, creation types, member names and native short names. A finite position
projection interprets these facts at the destination's real parent. Move retires
the old source namespace; Copy retains it. The current directory and worktree
remain the only path authorities. Known in-scope missing targets stay valid.
An unallocated Windows root short name is not guessed: both missing and possible
root-alias interpretations must remain in scope and resolve finitely. Outside,
recursive or unverifiable recursive access returns HTTP 400/FileInvalidPathError
with the original source member path. Unknown filesystem failures remain errors.
Source/stage members and access witnesses are reobserved before publication;
external retarget races are not claimed atomic. Copy's mature ordinary-entry
copier and explicit typed symlink creation precede final-tree permission checks
and no-replace publication. Strict checks retain creation types, link text and
file bytes. None of these private facts add directory-link navigation, a public
target receipt or another permission root.
Recursion and self-directory protection apply to actual directory entries.
Delete retains the existing source authority and unlinks admitted terminal
entries without requiring their targets to exist. Unknown filesystem errors
remain errors; only known missing paths map to the public missing-path contract.

File listing and mutation receipts share one current-worktree root ignore-rule
loader and entry matcher. Public Node paths stay directory-relative; rule
coordinates retain the logical worktree entry, including internal and terminal
links. An admitted external directory alias maps its outer continuous physical worktree
ancestor to that root while preserving the remaining logical entry suffix.
An admitted entry with neither a logical worktree coordinate nor a continuous
physical-parent worktree mapping has ignored=false; the root container itself
also has ignored=false. An empty root offset remains a valid entry anchor;
rule reads and path resolution errors remain errors. Root .gitignore and .ignore
retain their existing order and scope, without a second directory rule source.

Explorer feedback retains operation results, validation reasons and original
failure causes in the existing mutation, upload, directory and search owners.
Current-language summaries and counts derive during rendering; language changes
do not replay file actions. Stable API error types supply localized summaries,
with complete original diagnostics in the shared Details disclosure. Upload
publication followed by reload failure retains its committed-upload meaning.
Expanded directory failures derive from the current directory error Map;
feedback and diagnostic scrolling stay within a bounded Explorer region.
The directory reader maps its own readdir ENOENT/ENOTDIR observation to the
existing FileNotFoundError/HTTP 404 contract. Permission, I/O, ignore-rule and
child-target observation failures retain their original error paths. Successful
empty directories still publish their ordinary empty listing.
Project file reads and directory listings publish their existing scope-denial
facts as FileInvalidPathError/HTTP 400 with the original logical request path.
Their canonical/physical observations and project/worktree bounds retain the
same authority; original source-citation reads keep their separate contract.

Empty normalized directory keys display the current-language root-folder label
in Explorer destination, creation and directory-refresh feedback. Nonempty
directory paths remain exact; a missing target is not a root fact. Only the
typed upload-target directory field and directory-load path field use this display projection in errors.
API paths, completed receipts and original Details retain their identities.

One Explorer action outcome retains its actual completed receipts, the failed
member or operation cause, and every started directory/search refresh receipt.
An explicit FileEditorAdmissionError cancelled decision derives a neutral
current-language cancellation from that same outcome. Cancellation before any
completed member has one message; cancellation after completed members retains
their count and every refresh result and explains that remaining operations were
cancelled. Busy, superseded and actual read/write failures keep their original
diagnostics and severity; generic AbortError does not imply operator cancellation.
Completed counts derive only from successful responses. Member failure and
subsequent refresh failure remain independent original diagnostics; all started
reads settle before that action owner publishes its final outcome. A current
read is loaded only after its scope/token-owned result is published. Superseded,
unstarted or scope-retired reads have explicit retired receipts, never inferred
refresh success. Current actions can show completed work with unconfirmed
refresh; retired project/authority/selection owners cannot publish old feedback.
Upload uses the same refresh receipt contract and retains independent admission.
Directory and search owners remain the only read state, without a second queue
or waiting cache. Creating a file retains its successful creation separately
from the editor's actual opened, stopped or failed post-open result. Stable
failure and refresh facts preserve their Details owner across language changes.

The existing Explorer TabPanel stays mounted while its Files tool tab is open,
through the same Tabs forceMount primitive used by retained workbench tools.
Selecting File after a successful mutation, switching tools or hiding the dock
preserves this single Explorer owner, its query, expansion, selection and action
receipts. Explicitly closing Files disposes it; directory, API authority and
selection epoch changes keep their existing reset and late-receipt fences.
The active property means tool-open, so its one existing 15-second directory
poll continues while hidden. Existing selected-panel CSS owns visibility.
The active Explorer also consumes project-scoped host file change notifications
and watched additions or removals from the existing work ledger stream. Entry
changes collect their parent paths within the current authority and selection
scope. Once an in-flight query or
explicit file action settles, the ordinary listing reader checks affected open
directories. An explicit invalidation includes an expanded directory whose
ordinary first listing is still in flight, so the newer read owns the result
before the earlier snapshot can publish. Periodic reads keep the existing
observed directory selection, and required reads keep their own ownership.
For an affected collapsed directory, the owned membership notice retires its
cached listing and any pending ordinary read. The next expansion uses the
standard listing reader with the other directories' caches still available.
A changed listing or an affected parent without a successful
listing refreshes the current accepted search, which also covers collapsed
folders. File saves carrying a resource identity and watched content changes
leave entry membership alone.
An accepted branch change for the same project or recovery of the work ledger
stream requests the current visible listings and accepted search together.
The search refreshes even when visible directory membership stays the same.
Pending project refreshes include any outstanding parent notifications in the
same selection scope.
The projection of a refreshed search window returns keyboard focus to the
current input before publishing results that remove the focused row.
All explicit file actions, including upload, refresh the current nonempty query
through the same required-refresh collector as their directory reads. There is
no separate revision watcher, search polling loop or search opt-out. Concurrent
superseded upload publication and in-flight backend scan freshness remain
independent audit boundaries, not guarantees added by this panel lifetime change.

Explorer rows retain their render identity through equivalent directory refreshes.
Native row buttons also offer unmodified Up/Down/Home/End focus navigation over
that same current row order. Right expands a directory or enters its visible
first child; Left collapses it or returns to its visible parent. Search results
share the linear navigation. Focus stays independent of selection and the opened
file; native Tab, Enter/Space and modified click selection retain their owners.
For a completed, current nonempty search, unmodified Down/Up in the search input
enters the first/last result through that same row-focus owner. Pending, failed
or empty results retain native input behavior. Editing the query retires an
unsettled row-focus request before publishing the new value. Search-mode keyboard
help describes result navigation; normal directory help describes folders.
Virtua's existing keepMounted and index scrolling retain the focused row and
mount an off-screen destination. Deferred focus checks the original operation
scope, current row key, visible list and unchanged focus origin. The row-ref map
is only a mounted-element index, not another file or selection projection.
An off-screen request scrolls through that handle first; its actual scroll
notification and the destination's mounted ref settle focus after the window
updates. Already visible targets settle directly. No timer or focus history
stands in for scroll completion.
The existing custom item style publication also signals measurement readiness:
Virtua may mount an item with visibility hidden until its real size is known.
Settlement requires visible computed style and actual activeElement ownership
after focus; a connected but still hidden element cannot consume the request.
When a refreshed listing remounts the virtualizer before its viewport is
measured, the same settlement also accepts a measured row fully inside the
actual list viewport. Such a row does not need a scroll event to become ready.
All nonempty ready listings use this one Virtualizer, including small directories
and search results. Growing or shrinking across a size threshold does not switch
renderers or replace a surviving row. No previous-focus store, threshold handoff
or second row renderer is retained. Empty, pending and error presentations keep
their existing owners. The parent file list remains the one scrollable viewport;
the virtual container retains the library's total-size geometry. It does not
hide parent scrolling or own another inner scroll surface.
Current-language keyboard guidance remains in the file panel.
The existing project search accepts the complete server path of an indexed file
or directory, with optional surrounding double quotes. It returns the exact
indexed project-relative path for the requested kind. A complete path outside
the selected project or absent from its index yields an empty result. Names and
relative path fragments use the same fuzzy search and ranking.
Quick Open retains only the current index result for a complete path. Open tabs
contribute their state to that match. A leading `@` selects symbols in the
active document unless the query includes a path separator or an explicit
file location, so scoped paths and copied line ranges resolve as files.
Explorer search keeps a visible limit of 80 paths. Its same scoped request asks for
one additional path; only that returned extra path establishes that more matches
exist. The current owned result supplies both the first 80 rows and a localized
inline prompt to narrow the query. A response of exactly 80 paths establishes no
additional matches. This is neither a total-count projection nor pagination;
the existing backend matching and ranking contract remains authoritative.
The key derives from the existing API authority revision, directory, committed
selection epoch, row kind, physical node type and exact normalized path. All
rows use those string keys and read current metadata through the same
row projection; menu labels and actions consume current accessors. Name, ignored,
loading, error, depth and expansion updates do not replace the row owner. Actual
removal, rename, type or scope changes retire it. Search/filter retirement
and virtual-window retirement can remount rows; stable focus across those
boundaries is not promised.
New file and New folder confirm against the file creation endpoint before they
close. A rejected submit retains the authored name, its destination, and the
endpoint diagnostic for correction. The accepted creation receipt drives the
existing selection, refresh, and editor actions after the dialog closes.
Rename and single-item Move keep their original name or path input open when
the file endpoint rejects the write. They submit through the existing editor
admission and show the original diagnostic. A committed path receipt drives the
existing refresh and selection after dismissal. Cancelling an affected draft
decision retains the authored draft and settles the file operation as cancelled.
The draft decision owns initial focus on Continue editing, including when it
opens above a pending path dialog.
Single-item Copy keeps the destination input open for local validation and
rejected writes. Successful Copy uses the committed destination receipt for
selection and focus after the dialog closes.
Directory creation, explicit rename, Move and Copy dialogs share one operation focus owner.
They hand keyboard focus to the new path only after the owned mutation
receipt and current directory/search refresh have succeeded. It finds that row
in the current projection and uses the same virtual focus request, scrolling
and measured element registration. If the new path leaves the current bounded
search results, the unchanged search input receives focus. The original caller
and shared dialog return target bridge either close/refresh order. Retired
scope, changed query, hidden/inactive panel or a user's newly chosen control
prevents the handoff; cancellation, unchanged names and failed mutations retain
their existing dialog return behavior. Batch Move and Copy dialogs use the last
completed result as both selection anchor and focus target, including when a
later item fails. Pointer drops keep their own selection behavior without a
dialog focus handoff.
Copy and Move write receipts expand and load the destination's complete parent
chain using the same path projection as editor location. The current tree can
then show the actual deep result row and hand off keyboard focus. The current
search view and the operation's focus ownership continue to govern that handoff.
Move outcomes count the exact-path matches already in the requested directory
separately from actual write receipts. An all-unchanged move shows a neutral
result. Mixed moves keep the existing write result, failure details, and focus
handoff and disclose the number already at the destination.
Batch Move and Copy confirmation and execution share the same ordered list of
top-level source paths. Selected descendants are covered by their selected
folder. A single effective path is named directly; the details of a batch with
multiple effective paths list them in execution order.
Move and Copy text inputs accept destinations relative to the current Project.
The dialog validates the raw input using that Project's server path syntax
before normalizing a relative key. A rooted destination leaves its original
text and focus in the field with a localized correction. The file service
continues to own containment, parent checks and the write itself.
Shared dialog text fields keep their visible label as the accessible name and
expose validation feedback separately as the error description.
File creation continues through its editor admission and post-open result rather
than handing focus back to an Explorer row.
Successful token/scope-owned directory listings reconcile the existing selection
Map with that exact parent's current members. Missing or type-replaced members
and descendants under retired ancestors leave the selection; unchanged members
retain order and read current metadata. Hidden rows, filters and failed listings
do not establish retirement. Anchor and active drag/drop lifetime use the same
listing fact. Already-entered filesystem actions retain their captured targets
and guarded operation owner.

An accepted Explorer search discloses selected paths outside its displayed
result set, including in multi-item menu details. A refresh of the same query
keeps this disclosure and keyboard focus while its deselect action is busy.
The settled result supplies the paths for the next deselection. The action
keeps the selection and anchor for matching paths, retains the query, and
returns focus to the search input. If the disclosure retires while its action
owns focus, the search input receives focus.

Explorer search rows with the same filename display enough of their actual
parent path to distinguish the visible results. Shortened directories indicate
omitted ancestors, and a root-level result labels the project root. The full
relative path still names the control and identifies its file actions.

Explorer file rows disclose Ctrl+Space selection toggling and Shift+Space range
selection in the current interface language. The accessible name of a selected
row keeps its path and reports its selection separately from the current editor
marker. Selection uses the same row and range actions as pointer input.
Page Up and Page Down move keyboard focus through the expanded tree or current
search results by approximately one viewport with one row of overlap. The
focused row stays visible, and selection remains an explicit action.

Before the first successful root directory listing, an active scoped Explorer
shows pending loading, including the initial request scheduling interval. Empty
state is derived from a successful empty list; a failed root list retains its
error and Retry action. Cached successful rows stay visible during refresh.
Root Retry starts the same scoped directory reads as the active poll, for the
root and expanded paths with a listing or failure. The reads start together so
old child failures yield to their own pending state, then each displays its
current result. The child and search Retry actions remain scoped to their own
directory and query, respectively.
The last accepted search error remains readable while the current query is
being retried. Its action shows the search resource's pending state and does
not start another manual read until that resource settles. If the search
feedback is removed while it contains focus, focus returns to the search field.
An activated read Retry that owns focus transfers it to the existing Explorer
search field before its feedback can leave the page. The query and selection
remain intact, and background reads do not perform this transfer.

The existing CodeMirror editor selects syntax by filename using the shared
`components/ui/code-editor-language.ts` registry. CodeMirror language-data owns
grammar metadata and cached dynamic loading; Markdown fences use that same
registry. File, code, notebook and diff surfaces share this language source and
the existing theme-token palette. Unknown files intentionally remain plain text.

Changing a language reconfigures only the editor's language compartment, keeping
the draft, selection and undo history. A disposed or superseded view cannot
accept a late grammar result. The editor displays its language, loading state or
a retryable highlighting failure; grammar loading never owns file saving.

## Mission draft and schedule authoring

Mission Board, Work Ledger and ordinary Session lists reduce the same terminal
Session deletion fact before ordering, paging or applying archive scope.
Preserved audit Sessions do not consume a visible page slot. Work Ledger uses
one persisted read snapshot for candidates, exact Session projections and the
next cursor; individual item reads still check that item's exact identity.

The creation form retains a request identity for the same submitted mode,
project, title when present, text, product pillar and Expert Squad selection.
An uncertain response leaves the form open so the same Save or Start action
can recover the accepted target. A changed submission or newly opened form
represents a separate author intent. The accepted draft drives the existing
saved receipt and explicit open action; Start uses the accepted Mission's
canonical Session for navigation.

Mission Board card progress counts only completed Tasks against all Tasks in that
Mission. Failed, cancelled and unfinished lifecycle counts are shown separately
from that successful-completion fraction, including Tasks outside the compact
preview. Active lifecycle means unfinished work and does not assert current
runtime activity. Task previews use the shared lifecycle labels. Visible and
accessible progress use the same count and current-language number formatting;
the Mission's lane and acceptance remain owned by the server projection. Each
browser's native progress fill selector has its own rule so an unsupported
vendor pseudo-element cannot invalidate the other browser's lane-theme fill.

The same compact Task preview is a sibling region of the Mission open button.
Each child has its own native Button, original title and lifecycle Badge, with
current-language group/open names and state. Board rows stack title and metadata;
List rows keep complete names beside state and the navigation arrow. The three
preview limit and stable search prioritization retain their existing owner.
The page's sole Task-open callback uses that child's exact ID and own directory
through `runUserNavigation` and `selectTaskWithUILifecycle`, the shared explicit
selection path used by Ledger, Archive, App and Mailbox. It adds no execution,
loading state, locator or data source. Parent opening, draft actions and blocked
criteria remain separate controls; no interactive child is nested in its parent
button. Returning to Missions retains the page's original query/project/view.

In an accepted, nonempty Mission Board search, Page Up and Page Down transfer
focus between the current Open controls using the rendered card distances. List
layout pages through the status groups in its list viewport. Board layout pages
within the focused card's independently scrolling column. The current card
scrolls to its nearest complete position when it fits, or starts at its title
when taller than the viewport. Arrow browsing, Escape back to the same query,
and native Tab through the card's actions keep their original semantics.

Blocked Mission cards expose their current outcome's complete unresolved criteria
through the existing native Disclosure, with a localized blocked/count entry.
The exact authored items retain their order, text and line breaks. This read-only
control is a sibling of the card's open button; expanding it does not navigate or
dispatch work. Its native open state survives ordinary reconciliation of that
mounted card, while filtering or navigation can retire the owner. The current
blocked outcome alone owns the criteria; no cached result or inferred next step
is introduced. Existing summaries, acceptance, lanes and conversation navigation
retain their owners.

Mission Board draft cards offer separate Edit request and Start actions. Each
action's accessible name starts with its visible label and includes its own
card's current title in both layouts. Start captures the selected draft text
before model resolution and Project departure prompts. Dispatch requires
that text as `expectedRequest`. On a draft conflict the board refreshes and
asks the operator to review the current request before starting again.
The editor snapshots exact
Mission/directory and original pending text when opened;
initial focus places the caret at the start of that saved request. Board
refreshes do not replace its authored input. Save uses `mission.editDraft`
and the shared refresh lifecycle. Typed conflicts preserve entered text for
review/copy; cancellation and saving do not dispatch an execution.
When the list reorders, the board keeps focus on the same still-visible card
control if the browser drops focus during the move. An operator's new focus
and controls removed from the current view keep their normal lifecycle.

Mission creation and draft editing retain authored text when a close is requested.
The existing dialog shows an inline unsaved-input choice; continuing to edit or
pressing Escape again returns to the mounted request field, while explicit
discard performs the original exit. Creation's install-more navigation uses the
same exit intent and captured Project directory. Draft editing compares against
the exact request the operator opened or explicitly reviewed. A changed-draft
conflict retains the editable text and offers a read-only view of the latest
editable request from the same Project and Session. Review confirmation returns
focus to the editable text and enables a separate manual save. Creation's current
mode, Project, pillar and squad selection retire any pending exit intent when that context changes;
an explicit later exit captures the updated context. Creation guards authored
title/request text. Clean exits and successful saves retain their direct close
path. Submission busy state still owns exit availability; no persistence or
execution is added.

Manual Mission draft creation, draft edits, Mission/Task titles and Work Ledger
item pin changes use Project identity independently of execution-model readiness.
Their existing exact owner, kind, revision, transaction and event contracts still
apply. Item pin reads the Session in that exact Project; Project pin remains a
global operation naming its Project directly. AI creation and explicit dispatch
retain execution-model admission.

Creation describes its two existing outcomes as Start now and Save a draft,
with mode-specific help associated with the submit action. The request field
and placeholder are shared by both modes and the same request label is used
by draft editing. Saving and starting use their own existing busy labels;
switching modes retains authored fields and the existing validation/context.
Manual creation returns its existing committed MissionRecord through the main
binding. A confirmed draft edit uses the same acknowledgement with its opened
target's session, project directory and work type. The confirmed edit response
or verified exact read supplies the title at confirmation. The Missions page
retains those fields with the captured API authority and names the saved draft
in inline success outside the search/project results, including when the saved
request stops matching. Open Mission identifies the same draft for assistive
technology and navigates to the exact session through the existing selection.
A pending, failed, or filtered active list does not control the action.
Navigation reads the current persisted record, including its archive state.
Search/project values stay unchanged.
When the saved draft or the currently selected Mission draft is outside the
filters, the board identifies its project separately from search results and
offers the same Edit request and Start controls as the card. Only a matching
pending record from the accepted board, by session and project, supplies those
actions. A matching saved receipt takes precedence over the current-draft notice.
The receipt's Open Mission action stays independent of list readiness.
After saving from the empty state's Create Mission button, the closing dialog
returns focus to Open Mission on that accepted receipt. A saved edit that
moves its card out of the active filters returns focus to the same action
on its own receipt. This uses the confirmed request and the board's filter
predicate before closing, even when the list refresh is still pending.
Other closes return focus to the original enabled and visible opener.
Retired API authority invalidates the acknowledgement, and explicit dismissal
removes it and focuses the existing Create Mission button when it is mounted,
visible and enabled. Automatic retirement does not initiate focus.
There is no second record snapshot, forced navigation, persistence,
new loading owner or diagnostic-log substitute for visible success.

Mission creation failures preserve the entered fields and focus the existing
inline Feedback into view. Its current-language summary identifies the submitted
creation mode; the original diagnostic remains in expandable Details. Changing
mode or reopening clears that submission's feedback through the form's owner.
The creation form's existing trimmed-field validation owns empty title/request
feedback and first-invalid-field focus in both creation modes. Native interactive
form validation is disabled for this form so browser-language bubbles cannot
preempt those localized field errors. Required accessibility semantics, editable
length limits, context prerequisites and server validation retain their owners.

Mission creation searches update candidates while retaining the exact authored
selection, including a deliberately cleared selection. Enter in its SearchField
keeps focus in search; creating or saving remains a separate form action.
Page Up and Page Down use the height of the squad checklist and the rendered
checkbox rows to focus an available accepted match. Paging leaves the current
selection intact. Retained selections and the install action keep their regular
Tab access.
Escape on an available checkbox matching the current nonempty query returns to
that search field with the query and form inputs intact. The matching checklist
handles this before dialog dismissal. Escape in the search field clears the
query through the usual search action.
Context initialization and user checkboxes own draft selection. A Market install updates the project
catalog and makes the exact installation selectable without adding it to the
draft. If the focused install action still belongs to the current dialog on
success, focus returns to the existing search field. Search ranking does not
choose a candidate. The selection status shows the localized count and the exact
catalog names in selection order above the scrolling checklist. The same
accepted catalog and retained selections supply the names through searches.
Available candidates with no selection,
an empty query result and an unavailable compatible catalog have distinct hints.
Package-authored descriptions wrap fully in the native scrolling checklist;
the Project directory dropdown retains its compact path presentation.
An Expert Squad context or search read failure appears next to the squad search
and keeps its original diagnostic in Details. A retry follows the failed read's
operation, so clearing the query preserves authored selections. The focused
retry trigger stays mounted while pending. When that read is accepted, focus
moves to the existing squad search only if the retry button still owns it.

The creation dialog's current catalog request projection retains the exact
returned matching identities alongside its selectable options. Options kept for
an authored selection carry an outside-search label when they did not match the
current query. While a read is pending or failed, the checklist shows the
authored selection and its count. Removing a retained selection that is outside
the current candidates drops its row and returns focus to the search field.
Confirmed matches stay selectable and retain focus when toggled. A confirmed
read restores current candidates in producer order. An empty result is
explained beside the search field. Existing selections remain visible and
eligible for submission. With no selected
squad, that same empty-result fact explains the creation prerequisite. Context
changes and dialog reopening clear the request projection through its existing
generation/sequence owner.

A hydrated empty Mission conversation reads its exact Session/directory record
from the same current Work Ledger selection resource as the header, including
archived work independently of active sidebar or Board membership. The shared
Mission row projects `pendingPromptText` from the canonical Mission pending request
for active, archived and selected reads. Its title and saved request use this
single metadata projection, including the existing selection refresh owner after
edits and renames. The saved request is a read-only context section outside the
message tree. Sending a supplement from that Mission's idle composer uses
the same draft dispatch as Board Start with the reviewed request, additional
text and attachments. Ordinary follow-ups after consumption use Mission wake.
A pending request stays visible after the history until dispatch consumes it.
Active work retains the Board action for editing or starting;
archived work explains restoration and uses the existing page-level Restore
action before Board work. The archived header, restore action and failure, and
read-only composer identify the selected Mission using the current locale.
The empty Mission context waits for a confirmed matching record, including a
retained same-record read. When this context opens for the current selection,
its outer viewport starts at the title and request beginning. Automatic
transcript following pauses while the static context is shown. Long requests
retain native focused-region keyboard scrolling. The parent history keymap
owns only its directly focused viewport.
Opening the already selected source from the Board reveals that conversation
without another selection epoch, hydration or file-owner transition.
Opening a Mission from a focused Board card or save receipt hands focus to
the existing conversation viewport when the original focus is still owned
by the navigation or has been released to the document.
This retains the viewport's reading position and respects any intervening
focus assignment.
Opening the Board supersedes pending navigation without retiring the settled
record for the same connection, source and directory. The selected-record
read stays keyed to that identity. Archive restoration retains its separate
navigation ownership check.

Scheduled timestamp presentation uses the current application locale while
retaining the original instant and existing browser time-zone semantics.
List, detail and run-history timestamps name the same formatter's resolved time
zone, distinguishing displayed instants from the recurrence's wall-clock zone.
The shared list/detail timing presentation uses pendingState to identify
the current run or its next retry, including manual runs of paused definitions.
While that Fire is unsettled, new runs and conflicting configuration changes
are unavailable. Its Session and history remain accessible, and an unconfirmed
manual request retains its exact receipt recovery action. Running definitions
share the existing refresh timer. A settled enabled definition with a null
next run has no upcoming runs scheduled. A finite rule can
reach this state after a successful run while retaining its enabled status
and manual action. Paused runs retain their own pause wording; last-run null
retains its never-run meaning. These labels project the existing definition
and history without introducing a scheduler state or changing recurrence.
List, detail and search share one localized recurrence summary built from the existing
calendar parser. Basic frequency, weekday names and wall-clock times use the
current interface locale and keep the rule's time zone. An advanced recurrence
has a concise summary and a disclosure with the complete stored rule. Search
also reads the technical rule and the basic clock in its authored format.
The scheduled-task list matches all space-separated terms within each definition's
metadata, including the definition's bound target fields. The shared matcher
allows those terms to occur in any order and across fields of that definition.
The next scheduled instant displays seconds when it falls outside a whole minute.
Scheduled details wrap the saved provider and model identifier within its field
so rules with similar model names remain distinguishable.
The machine calendar service owns parsing, serialization and edit comparison,
without a parallel hard-coded English presentation export.

Clearing the filters from an empty scheduled-task list resets the query, status
and scope and returns focus to that list's search field for the next query.
While a query has actionable results, Down and Up enter the first and last
enabled scheduled-task button and move among those buttons in visible order.
Escape on a matching button returns focus to that search field with its query,
status, and scope filters intact. The field describes those shortcuts in the
current language. Results use the existing native activation and detail flow,
keep the ordinary Tab sequence, and show their keyboard outline within the
list's clipping boundary.
Returning from scheduled-task details focuses the list search during its read.
Once the current read settles, it restores the same definition's available row
by ID while focus still belongs to that handoff. Interacting with the search or
moving focus keeps the user's chosen position.
While reading scheduled-task details, the same sticky toolbar used by release
notes keeps the existing return button at the settings scrollport's top edge.
The detail surface clips its contents without taking over settings scrolling.
The scrollport reserves that toolbar's height for native focus scrolling within
the visible scheduled-task detail.

Paused definitions present an explicit localized automatic-runs-paused state in
both list and detail. Their retained calendar frontier remains the authority for
resume. Manual Run now uses the existing server-settled request policy because
its response contains completed execution receipts. The panel's single mutation
owner also supplies its localized Running state until that response and the
canonical definition/run refresh settle; it does not retry the execution.
While that manual request is pending, the existing single scheduled refresh
timer also reads the canonical definition and current target history at its
existing retry cadence, including paused definitions and future rules. The
read retains its current API authority, navigation and pending-history owner.
The original request remains the sole manual execution receipt; these reads
project actual Run rows and do not create an execution or a synthetic state.
The selected definition's Session controls remain available during its manual
request, using the same stored Session identity and existing workspace selector.
Opening a running Work is read navigation; it closes settings without cancelling
the original execution request. Directory selection retains the same connection
authority, and the original request identity still owns its eventual receipt.
Other pending writes retain their existing Session-navigation restriction.
The settings host retains this same scheduled author while its manual request
is pending, as it already does for an authored form. Hidden settings keep the
original mutation owner and selected definition until the original response and
canonical refresh settle. Returning during that request resumes its Running
presentation and write exclusion. Connection authority still bounds retention;
settling a hidden request releases its author when no form remains.
Run now sends the selected definition's revision with the request identity.
If that definition changes before acceptance, the panel refreshes the definition,
shows the version conflict and leaves the choice to run again to the operator.
An unconfirmed manual action keeps the original revision and request identity
together in the current workbench tab and offers an explicit Retry same run.
The version 3 receipt preserves the server and principal scope. An earlier
request ID acquires the reviewed revision on its first retry, with explicit
ownership confirmation for a receipt predating principal scoping.
The server projects the
same accepted Fire; the generic run-history refresh does not select the last
entry as that action's receipt. After the exact result is confirmed, Run now
starts a new independent action.

Run history retains the last accepted target execution rows, including an
accepted empty result, for the current definition and API connection. Refresh
and failure label that retained view without hiding its Session links. The
history heading owns one focusable Refresh/Retry action and the original
diagnostic stays available during retry. Only a current read replaces the
accepted rows. Stable Run IDs keep unchanged Session controls in place.
Project Run rows identify their own target using the existing project label and
directory disambiguation, or the stored Project ID when metadata is unavailable.
The history of a recurring task displays a superseded target as stopped.
This comes from the Run disposition even when another project finishes successfully.
The visible Session link names both the original Session and its target project.
Rows without a Session still identify their project. Definition edits do not
change the project identity used by earlier Run rows.
Rejoining the work ledger stream refreshes the scheduled definitions and the
run history of the still-selected definition. The current connection owns
both reads, and the existing history read retires older in-flight results.
A committed recurring execution publishes a refresh notification for its
definition. Connected panels refresh the summaries and recheck the history
when that rule is selected. Explicit Refresh reads the selected history and
refreshes its summary through the same definition list.

Scheduled automation basic fields own an explicit start date, time, time zone
and weekly day. The date/weekday of today are creation defaults only; changing
unrelated fields omits recurrence from the existing PATCH. Seconds and advanced
recurrence components that the basic fields cannot express retain their complete
authored rule in the current advanced editor. Entering advanced mode from
complete basic fields seeds the editable rule through the same serializer as
Save. Unedited rules reflect later basic changes on conversion. Saved and
manually edited advanced text retains its authored value across mode switches.
For an explicitly opened weekly edit, a saved advanced schedule with one
weekly rule and one named weekday projects that weekday into the basic field.
Explicit calendar changes keep the chosen anchor. Weekly review's Friday
is suggestion data passed through that same weekly field. Suggestion rows use
their actual frequency, weekday and time through the shared localized timing
presentation. A new draft opens with the current default time zone. Editing
includes the exact time zone from the opening recurrence among the selectable
options for that draft, including valid IANA links outside the browser's primary
identifier list. The time-zone search accepts city and region words as well as
the technical identifier, retains the exact selected identifier, and provides a
localized empty result while the authored search text remains editable.

The scheduled model field searches the same connected-model options used for
selection, including provider/model identifiers and display names. Whitespace
terms can match across those fields. The chosen value identifies both provider
and model; default and retained saved values keep their existing meaning.
Editing search text preserves the chosen model until an option is confirmed.
The shared popup combobox owns keyboard selection, reset and localized empty
results without introducing a separate model catalog or selection state.

The localized clock supports direct segmented entry and a pointer picker for
every hour and minute. Applying the picker replaces the entire keyboard draft
with one canonical wall-clock value. Closing the picker discards its draft.
The date picker marks a day selected only while the date draft is complete. An
unfinished draft may use its last complete date for navigation; choosing a day
replaces the draft with that complete date.

Scheduled editing owns an opening definition snapshot; the edit flag derives
from it. Submit uses its exact ID, original recurrence and session target, and
captures authored fields before resolving project identities. Background list
refreshes own list data only and cannot change navigation. User navigation
invalidates old list requests. Missing edit targets retain the form and report
an explicit error rather than becoming new definitions.
Each new scheduled draft owns one creation request ID for its lifetime. An
uncertain save retains the draft and diagnostics. A later explicit save with
the same details retrieves the original accepted definition; changed input
and a deleted accepted definition have distinct public errors. A separate new
draft owns a separate request ID.

An edit draft owns the observed physical revision ID and one update request ID.
Save submits both to the conditional public writer. An uncertain receipt retains
the draft and diagnostics. Saving the same details explicitly retrieves the
accepted revision before opening the current definition. Reusing the accepted
request ID with changed details and deleting its definition have distinct errors.
Explicit status changes and deletion use the observed physical revision ID.
Revision conflicts retain authored input and explain an explicit fresh read.
Automation public shapes derive from the canonical generated SDK operation types.
The list and detail use the shared app dialog to confirm the named scheduled
task. After confirmation, the panel retains the definition, observed revision,
request ID and connection for an explicit retry of an uncertain deletion. The
original diagnostics and retry action remain visible while a retry settles.
Definitive revision conflicts offer a fresh read. An exact accepted receipt
retires the selected definition from the visible list before the list refresh.
The list, project search, details and deletion confirmation resolve the exact
scheduled revision's project IDs from the same discovery result. List labels use
the shared directory hints for same-name projects. Search includes the project
name, path and ID, and reports incomplete project discovery for an unresolved
query. Deletion confirmation shows the full project paths in target order.
Conversation-scoped schedules project the exact bound Session's live title and
directory with the list and update result. The list and search use the same
projection as the detail and deletion confirmation. Missing live Session data
retains the actual bound ID and has an explicit presentation state.
The scheduled-task search field offers Down and Up to enter the first or last
available detail button in the full or filtered list. Arrows and page keys move
through the current search, status and scope results within the Settings scroll
area and bring the complete schedule row into view when it fits. Enter opens
that definition's details, Escape returns to the search field with the current
filters, and native Tab keeps the separate row actions reachable.
Opening a schedule from the list starts the shared Settings scroll area at the
detail overview and gives focus to its return button after rendering. The
detail's own history refresh retains the current reading position. Returning
to the list restores the original schedule row through the current definition ID.
Pause and Resume validate the definition ID, new revision and requested status
in the write receipt. An uncertain receipt reads the same definition from the
current list on the same connection, without replaying the write. The result
updates the observed revision in the shared list. If the state remains
uncertain, Check status reads the current definition in place and preserves the
original diagnostics and detail while that read is pending. The status and
next-run fields identify an unconfirmed result until the read completes.
A definitive status revision conflict retains the original refusal and offers
the same in-place read. A later Pause or Resume uses the revision the user
observed after that read.
Scheduled failures retain one presentation record with a message key and the
original diagnostic details. Summaries use the current interface language;
Feedback's existing Details disclosure preserves the complete original error.
Retrying the scheduled list keeps that diagnostic and its focusable action
while the read is pending. Recovering the initial list gives focus to its
search when the retiring Retry action still owns focus.
The public InvalidAutomationRecurrenceError identity selects the calendar
correction summary; local calendar construction failures use that same summary
from their known operation. Other failures identify their actual operation,
without interpreting diagnostic prose or changing writer admission.
Authoring failures focus the current Feedback after render, preserving the
entered fields and existing edit snapshot. Background list reads do not acquire
that form focus. Initialization keeps all original project/model diagnostics
in Details while retaining list-load failure identity when applicable.

Scheduled authoring exposes its own Save, Cancel and Back controls; the page
header's New automation action belongs to list and read-only detail views, so
it cannot reset the active authoring form. While the current connection owns an
open authoring form, leaving its Settings tab or closing Settings keeps that
same form mounted and hidden, including unfinished calendar segments. Returning
continues editing; explicit list return, Cancel, and a committed save finish
authoring. A connection change retires its old form. New session-scoped drafts
capture the exact current Session when the author chooses that scope, so a
later workspace selection cannot change their target. Existing definitions keep
the Session and expected revision from their opening snapshot. A committed
title change to a bound Session refreshes the same public list, including
Sessions outside the sidebar projection. The authoring card uses the accepted
title for that exact Session while the current definition still binds it.
Project targeting
searches the current discovery inventory through the existing multi-term metadata matcher, including
the canonical localized ledger label, original name, directory and Project ID.
The form's single selected-target owner stores registered Project IDs and
explicit pending directories for discovered locations that are not registered
yet. Editing retains the saved IDs and their order even when a Project moves or
its display metadata is unavailable. Only pending directories enter the existing
identity resolver at Save; its unique ordered IDs form the existing public
payload. Listbox identity deduplicates registered Project aliases by ID, retains
unrepresented saved targets, and edits only its current visible subset. The
form retains the order of all still-selected targets, including hidden ones,
and appends explicitly selected additions after them. Localized result and
selection counts, empty feedback and search keyboard handoff use the existing
SearchField/Listbox primitives. Search Enter keeps authoring in place, and
Escape clears its query. An equivalent visible set retains its mounted options
and focus when Space toggles the selected value; arrow keys continue from that
option. Actual changes to visible identity or metadata still update the list.
Read-only Project-scoped details display every saved
target ID through its discovered name/directory, retaining the original ID when
discovery cannot name it. Search and presentation do not alter target identity,
revision admission, recurrence, execution mode or scheduling.
After an accepted Project-scoped save, the same discovery reader refreshes
display names and directories under its current authority/request owner. A
metadata read failure reports that saving succeeded and offers a read-only
retry, retaining any primary load error and all original diagnostics. It does
not repeat the writer or reinterpret an ID through an obsolete directory.
Project discovery owns its pending, accepted and failed states independently
of draft validation, automation lists and model details. The authoring form
shows discovery status beside the project search. Accepted empty results and
retained projects have distinct descriptions. A read-only retry preserves the
query and selected target identities and returns still-owned focus to search.
Project updates and notification stream reconnections refresh that same
discovery in the active Scheduled tasks page. An in-flight discovery settles
before a pending refresh, while draft inputs and selected Project IDs continue
to belong to the existing form.

Newly committed scheduled automation definitions invalidate the global list on
the Work Ledger stream. Explicit create, edit, pause, resume and delete share
this notice after their definition transaction. The active Scheduled tasks
page reads the existing list in the background after a notice or stream
reconnection, deferring to foreground work. Rows use their stable automation IDs.
An edit keeps its authored values and the revision it started from. Submission
continues to require that revision even if a peer changed the displayed list.

Standard schedule authoring displays the start date, clock and date chooser in
the current application language. Keyboard segments and the calendar project
the same civil date or wall-clock minute held by the form. Only a complete edit
can be submitted, using the existing date, minute, time zone and recurrence
contract. A language change does not convert the date or clock to another time
zone. The advanced rule editor still preserves the authored rule text.
Explicit return to the list starts its existing foreground read; row selection
and deletion stay unavailable while that read is in progress. The form's list
back button consumes the same owner, so reopening follows the latest definition.

The host-wide automation editor labels retained model and reasoning identities
explicitly when they are absent from the active project's connected catalog.
The target's saved identity remains visible and is validated by its existing
backend target contract. Explicit Default selection clears the saved override;
the panel neither invents another catalog nor switches global project state.

## Side conversations and quotations

The selected Chat, Task-root or Mission can open a Side chat in the Right Dock,
including from a transcript text selection or `/side [question]`.
Opening without a quotation or question selects a retained side Session after
its canonical list settles, creating the first only when that list is empty.
Explicit New side chat, quotations and questions create a fresh fork. List
failures remain lookup errors and retry the same lookup, rather than implying
an empty history. The internal request carries that explicit opening intent.
Committed Side chat creation, archive, restore and deletion publish the exact
source and member Session through the existing Work Ledger stream. The open
panel refreshes its canonical source list on matching membership changes and
stream reconnection. An accepted list refresh keeps its selected Session,
transcript and draft while that Session remains in the list. A refresh failure
shows the diagnostic and retry alongside the last accepted list. Source and
connection authority retire prior reads, and a concurrent local creation settles
before the pending list refresh can replace the accepted membership.
Side chat deletion publishes its membership identities from the same committed
retained or physical deletion transaction. The notice carries the source and
removed Session identities without retaining the removed Session contents.
Each side chat is an independent assistant Session root. `metadata.sideChat` records its source
Session and inherited Message identities; this reference is not an execution
parent edge. The canonical atomic fork copies only completed reference history,
remaps Message/Part and accepted-input identities, and snapshots the source root
configuration overlay. Shared LLM system composition marks inherited context as
reference and only newly authored side-chat requests as active instructions.

The shared fork transaction also copies each Message-owned interactive artifact
into a complete snapshot owned by the new Message, deduplicating repeated display
references within that Message. Display artifact IDs and Tool bindings are remapped;
original Tool outputs and copy evidence retain their historical content. Exact
Project and producing-Session read admission remains authoritative. Canonical
same-Project attachments retain their identity and download bytes. MCP resource
and lifecycle snapshots belong to the copy, so subsequent lifecycle updates address
that copy. Data revision 9 repairs existing same-Project copied references when
the original payload is still available; missing payloads remain explicit errors.

Listing retained Side chats uses Project identity admission independently of
execution-model bootstrap. The addressed source must belong to the current
Project; the list reads that source's nonarchived retained side Sessions through
the existing metadata relation. Creating a side Session and making an ordinary
Session fork use that same Project identity admission and the canonical atomic
history-copy transaction. Ordinary conversation forks (`purpose: "fork"`) are
independent root conversation Sessions (`parentID: undefined`) carrying typed
`metadata.fork` (`SessionForkLineage`) and preserving the source `chat` / `work`
conversation identity, root configuration overlay, permission snapshot, KV-cache
prefix baselines/micro-compaction receipts, historical `TodoStore` snapshot at the
fork boundary (`full`, `settled`, inclusive `through_message`, or exclusive
`before_message`), and root `cacheAffinityKey`; optional `isolation: "worktree"`
allocates a managed Git worktree registered on the owning Project while
`WorkLedgerChatRow.projectDirectory` groups worktree forks under that Project's
primary tree and `GET /session/:sessionID/forks` enumerates active direct forks.
In Overlay, standalone conversations expose header/title/ledger whole-session and
isolated-worktree fork actions, turn-level `ConversationTurnControl` fork ("Fork
from here" on completed assistant replies via `throughMessageID`; "Fork & edit from
here" on user messages via `messageID` with composer draft prefill), composer
`/fork [prompt]`, Command Palette fork actions, and bidirectional
`SessionForkLineagePill` navigation between source and child forks.
When editing a `session.command` turn, the persisted literal invocation supplies
the editable command, including quoted arguments. The template expansion and
its captured resources remain in the original history. Submitting the edited
command resolves the template again. Only manual `attachment-index` parts
travel with the command, in order, together with any separately formatted
quotation anchored to the saved user message. The draft commits these together.
Shared
title formatting always provides a base and full title, including after a
fork is renamed. User titles retain their original text. A generated fork
number remains a separately localized suffix. Task and
Mission execution Sessions remain governed by their dedicated authority and
continue to disallow ordinary `session.fork` in favor of retained Side chats.
They retain source configuration and permission facts
without resolving an execution model. Source lineage, Task/Mission operation
authority, archive/nesting and deletion admission still apply. Sending in a copy
and admitting Goal continuation keep their original runtime and model checks.

The panel uses the canonical Session prompt, abort and event contracts with its
own exact target and stream lifetime. Connection snapshots and the shared
transcript parser reconcile reconnects; current activity comes from Session
status and exact-occurrence lifecycle events. The main selection, prompt owner
and transcript remain independent. Side chats are retained and reopenable;
closing their tab hides the panel rather than deleting audit history.
Side diagnostics retain the original complete Session error payload until
display, including its failure occurrence and convergence/observation failures.
Replayed errors whose exact original Message is followed by a later Message in
the same transcript remain with that historical Message. Current and uncorrelated
diagnostics still reach the panel's notice owner, as do additional persistence
or observation failures. A cancellation is neutral only when those additional
faults are absent. The existing transcript supplies this qualification; there
is no extra error cache, separate message request or inferred timestamp boundary.
Raw stream-request errors with a known user Message also match that input's
actual agent identity before owning a conversation-wide notice. Background
requests sharing the Session keep their original protocol diagnostics without
claiming the foreground input's failure. Uncorrelated errors and explicit
convergence/observation faults retain their visible attention contract.
The reference-history disclosure retains the user's open/closed choice in the
existing conversation disclosure store, scoped to API authority, source and Side
Session. Its layout choice survives Dock remounts and primary-conversation
returns alongside the reading position;
opening it pauses the nearest transcript's follow controller for reading.
Reference-history rows retain their component identity by canonical Message ID,
independently of wrapper objects received in a replacement connection snapshot.
The keyed accessor supplies current message data; removing a Message or changing
the actual target retains the existing retirement behavior. Reconnection does
not discard rendered history solely because its snapshot objects are new.
Pending questions and permissions render through the existing InteractionCard.
Unsubmitted permission rejection notes survive a refresh in the same tab.
The shared pending draft store retains up to 32 notes separately from question
answers. Each note belongs to its server, principal, directory, reply endpoint
and request. Restoration matches the original session and tool call identity.
Only text and identity are retained. Review and permission decisions still
require an explicit operator action. Confirmed replies, terminal requests and
connection authority changes retire the note.
Pending Question surfaces share one selection and custom-answer draft per
server, principal, project directory, session, reply endpoint and Interaction ID.
Closing the dialog or switching conversations and projects keeps the draft.
The tab retains up to 32 pending drafts in session storage. A reload restores
them only for the same server, principal and question shape. Successful
submission or rejection, an observed terminal interaction, clearing the last
answer, deadline expiry or a connection authority change releases the draft.
Only the canonical interaction service records submitted answers.
New Question drafts start with empty selections and custom text. Disallowing
custom input does not select an option; only actual answer input updates that
draft. Mounting another surface retains the existing draft. Explicit automatic
answers remain part of the original request and its existing timer contract.
Question fieldsets identify their position within the original question array.
Every question requires an answer. Closed choices explain the single selection
or minimum one selection required. The question tool asks authors to offer an
explicit choice when zero items is meaningful. When custom answers are enabled,
the form explains that text may stand alone or accompany selected options.
The fieldset references that localized hint as its accessible description.
Text-only questions retain a direct custom-answer placeholder without implying
that absent options must be replaced. These hints do not change drafts or replies.
Each question with selected options or entered text offers Clear this answer.
It clears only that original question's shared selection and custom-text draft,
then returns focus to its first available input. The current native radio owns
selection; a separate clear action restores an empty answer without changing
other questions, creating a reply or resetting the whole form.
The action row derives its filled count from that same shared draft: one question
counts once when it has a selected option or nonempty custom text. The count
describes the current draft, including existing selections, rather than a sent
reply; sending and skipping keep their original contracts. Custom answers with
nonblank content are submitted verbatim, including leading and trailing whitespace
and line breaks. Trimming determines whether custom text is blank; it does not
normalize a submitted answer's original value. The shared Question formatter renders
custom answers as JSON string literals for the model, making whitespace and line
break boundaries explicit; raw answer arrays and displayed answers keep the original
text. Selected options retain their `label [value]` representation. If a typed
answer exactly equals an option value, its array entry is `{ "literal": text }`
so it stays distinct even alongside that selection. Other custom text stays a
string, including all its whitespace. A matching heading prefix is shown once.
Options only show a description when it adds information beyond the label.
Retained Question requests use the
shared native Disclosure in a compact default state. Opening
mounts read-only groups from the original questions array: localized position,
original header and Markdown question, ordered option labels and Markdown
descriptions, original choice mode, unavailable-option flags and custom-answer
availability. The derived aggregate title/body is not a substitute for these
complete request facts. Independently authored request title/body context remains
visible; only exact normalized duplicates of that array's aggregate text are
omitted from the expanded view. Their original answer labels,
custom text and response remain visible in their separate chronological phase.
Partial array replies retain every known question and recorded answer position in
that response phase. A position without a nonempty answer displays the localized
absence label; it is not converted to a skipped request or written into the
original response. Extra recorded answer positions keep their actual values.
The same array projection supplies a localized submitted-reply summary: total
answer positions, positions with a nonempty answer and positions left blank.
Multiple selections and custom text within one position count once. The summary,
answer-list punctuation and numeric formatting follow the current UI locale;
original question labels and answer values remain unchanged. This presentation
does not alter the recorded reply or reinterpret blank positions as rejection.
Human-authored chat messages and retained Question responses keep typed line
breaks within Markdown paragraphs and compact list items. This also applies
after queue edits, steering and replay. The shared Markdown parser, stored
text, code blocks and other participants' formatting stay unchanged.
Permission approvals and retained requests share the structured scope renderer.
The canonical ledger Request supplies Tool identity, effect, exact scope and
available decisions; Task live/history projections use one helper, and standalone
Session snapshots/live events retain those same fields. Request body is the
original summary rather than embedded diagnostic JSON. Pending review shows the
original Tool input in a bounded, selectable region, including full shell commands
and patch text. This read uses the Request's original Session, Message and call
identity under its project directory and connection authority; the returned
Message and Tool identities must match. It reads the existing Message, without
copying input into the ledger or reconstructing arguments from scope hashes.
Read failures remain explicit and offer a read-only retry. The complete original
scope remains in native Details. When built-in Bash requests host execution,
the operation view shows its recorded escalation reason beside the original
command in both the request and its history. History defaults to a compact request and the
original decision label, loading that same original input when expanded.
The main permission dialog can review multiple pending calls from the same
Session, project directory, reply endpoint, Message, tool, provider, effect,
mode and grant key. Each must offer an individual one-time approval. Dismissed
requests, rejection drafts and in-flight decisions stay out of the selection.
Opening review captures the exact request and call IDs. The single Message
read must verify every call and display all original inputs before confirmation.
New arrivals stay outside that review. Each confirmed item gets its own
one-time reply through the normal submission and authorization path. Partial
failures are reported independently of dialog lifetime. The action creates
no reusable authority and leaves serialized admission unchanged.
These permission facts use direct text and structured rendering,
while Question and participant messages retain their Markdown contract. Product
labels follow the current locale; technical identifiers and source values stay
unchanged. This presentation does not change authorization, reply ownership or
recorded ledger facts.
Side Chat cards project their body parts through the shared conversation display
contract, as child transcript cards do. Full protocol parts remain in the
transcript; execution step markers are metadata rather than card body content.
Replies use the exact Question or Permission endpoint and side-chat directory;
the side stream owns refresh, so answering does not reload the main Board.

Text selection offers Quote and Ask in side chat. A scoped composer draft owns
the quotation, its exact source identity and question text. The removable quote
card is presentation of that draft. Submission serializes the quotation as a
visible Markdown blockquote in the real user Message, using the same text for
storage, rendering and model input. Side replies can be quoted back into the
main composer for the user to review and send.
Composer drafts are local to the current browser origin. Windows project
launchers use the existing project directory
identity. A versioned database upgrade consolidates earlier spellings. It keeps
a single complete draft and combines distinct authored sections in the editable
draft in chronological order. Other project and conversation drafts retain
their established scopes. Version 3 moves the original global and project
launcher drafts to the upgrading page with their quotations and retry identities.
New pages have independent launcher identities, even for the same Project.
After an anonymous project conversion succeeds, the receipt's source and
destination directories relocate the project's launcher drafts in one browser
transaction. Each page keeps its complete draft, attachments, quotation, model
and submission identity. An earlier draft for the same destination and page
remains separate in the other-page list. Session and Task keys remain stable.
An open launcher observing the same Project move in consecutive accepted
Work Ledger projections follows its new directory through normal Project
selection. This requires the same connection, Project ID and creation time.
It does not select a launcher over a conversation or a pending departure.
On reload, the page resumes its identity from session storage. IndexedDB holds
the draft itself. Version 5 records a global or Project draft's product pillar and
Chat or Mission target with authored content. A mode change updates an existing
draft. The upgrade preserves authored parts and receipt identities, leaving the
mode unspecified for older drafts. A preference change on another page can
guide a new request but cannot retarget an existing draft. Reopening a global
launcher uses its authored mode before the launch address. Allocating a Project
for the first attachment carries the same choice with the draft.
From an empty launcher the author can explicitly move an
unchanged draft from another page of the same Project, or between two global
launchers. A single transaction checks both drafts and moves the prose and
quotation. An unchanged complete draft keeps its retry identity. If attachments
are present, the menu reports how many will stay on the original page. The
split text uses the receiving launcher's mode and starts with a new request
identity on submission. Attachment-only drafts appear in the
list with their attachment count and cannot be moved between pages. Once a
Session or Task owns the draft, every page viewing that owner shares the same
draft again.
Each mutation reads and changes the current owning
scope in one database transaction. Multiple tabs can author different drafts
independently. Tabs learn of a committed write and read the database again.
The writing area projects each tab's pending edits immediately. A send reuses
or reserves its request identity in a transaction before being dispatched.
Acceptance retires the precise revision when it still matches the committed
draft.
An IndexedDB version change retires the page's draft writer. The writer
stops accepting edits, lets admitted transactions settle, and releases the
database for migration. The same retirement applies if the requested version
is already obsolete at open time. Main and Side composers keep their text
readable, pause draft actions and offer a page reload once saved. Pending
authored changes participate in the existing exit guard. If a write is still
unsaved at retirement, the notice tells the user to preserve the text and
check attachments in a current page. Ordinary storage errors retain Retry.

The main `/side` command retains its authored source draft until the existing
Side request consumer confirms that the new Session and target draft are ready,
or that an empty command has opened an existing side conversation. The request
carries the existing source draft revision, not a second persisted draft. Its
consumer clears only that unchanged revision. Creation failure, panel retirement
and reload retain the main input; retrying an older request preserves newer
source prose while placing the requested question in its new side draft. Text
selection and ordinary Side opening retain their existing quotation semantics.
Repeated main submissions of the same complete source draft revision join the
existing Side creation. Its successful consumer retires the latest matching
request wrapper; a failed creation marks that wrapper as attempted and waits for
an explicit retry. A fresh main submission after failure or the Side Retry action
can try again. Different author revisions and source/authority scopes retain
independent intent. The complete revision comparison is shared with accepted
draft consumption; matching question text alone cannot join requests.
Removing a quotation returns keyboard focus to that same composer's existing
enabled, connected and visible textarea while retaining its draft text. Main
and Side inputs own this synchronous handoff; hidden or inert controls and a
reserved file navigation cannot receive it. The handoff prevents scrolling and
adds no global focus listener or deferred owner state.
Side submissions retain their caller-minted Message identity with the scoped
draft across transport retries and reloads.
During a connected, healthy running Side response, the unchanged submitted
draft's quotation and textarea are hidden once that exact caller Message ID is
present as a real user Message in the current transcript. The existing draft
store and request identity remain intact; status and Stop stay available.
Changed or unaccepted drafts, errors and disconnection keep the writing area
visible. Successful HTTP completion clears only the unchanged draft carrying
that request's exact submitted Message identity under the same API authority.
This request-owned cleanup survives Side panel disposal; component status and
error updates retain their current view ownership.

The shared AutoGrowTextarea owns content height for all writing surfaces. Value
changes, placeholder changes in empty fields and observed content-width changes
use the same measurement and line cap.
Measurement requires connected, nonzero geometry. Its observer ignores height-only updates
and disconnects on disposal. Caller rows and CSS minimum heights keep their
existing floors, including the main Composer's manual resize floor. Opening or
resizing a Dock therefore remeasures wrapping without requiring another keystroke.
Its measured padding-box height is converted through the field's actual box
model, including borders for border-box fields. Measuring preserves the current
input viewport; a value change with a focused, collapsed caret at the native
text end reveals that editing end after resizing. Geometry-only changes retain
the reader's viewport and do not follow the caret.

## Reference-led navigation and usage

The renderer shell uses its actual viewport width and height as the sole bounds
for panes, dialogs, and popovers. Native minimum window dimensions remain owned
by Tauri; they are not injected as HTML body minimums or an aspect-ratio cap.
Browser desktop windows, including a 900-pixel viewport, retain reachable
Composer controls through the existing measured toolbar presentation and pane
geometry owners. No automatic zoom or alternate renderer is involved.

The desktop shell has a fixed icon rail and an independently resizable project
list. WorkLedger mounts its existing navigation once into App's explicit rail
outlet; the pane geometry owner reserves that rail's measured width. Sidebar
pointer resize captures the actual outer sidebar width and initial pointer
position once, then applies pointer displacement within current pane bounds.
The fixed rail and pointer grab offset do not enter the saved sidebar width.
The same pane owner retains keyboard resize and final width persistence.
Both desktop separators capture the initiating pointer. A drag over a nested
preview continues to use displacement from the measured starting width.
Release applies the last pointer position even before the next paint.
Cancellation, capture loss, window blur and disposal retire the drag and
its listeners together.
Sidebar collapse leaves the rail available. Project groups initially expose five rows
with a disclosure for the rest. Recents derives eight updated items from the
same loaded ledger, preserving exact row actions and owning directories.
App owns the single mounted navigation rail beside a bounded page stack. The
project/conversation/dock row and settings region are sibling pages inside
that stack; Scheduled, Expert Squads and all other settings pages render inline,
without a body-level Dialog Portal. The underlying primary page stays mounted
but hidden and inert while settings is open. Its inactive CSS rule sets the
whole ordinary descendant compositing group to the canonical hidden opacity,
so a library's explicit child visibility cannot paint over settings. Geometry
and mounted renderer instances remain intact. Escaped body portals, browser
top-layer surfaces and native windows retain their existing visibility owners.
Rail active state derives from the
open config tab or primary surface; Chats/Mission Board navigation closes the
config page through its existing native-surface reveal lifecycle before opening
the selected primary surface. Settings owns search focus, scoped Escape/Back
and focus restoration. The named settings region accepts click focus on its
background without adding a sequential stop. Escape remains scoped to that
region and its contents. Nested action dialogs keep the shared modal primitive.
WorkLedger navigation hints use the workspace overlay layer. A titlebar menu
paints above these hints even while the pointer remains on their trigger.
The Settings sidebar dismisses open WorkLedger navigation hints when its
controls take focus. Pending hint requests also respect sidebar focus, keeping
the search field and the focused navigation tab visible.
The Memory project picker derives display order from its loaded options and the
current interface locale. Language changes reorder the same option objects,
retaining the selected Project, document scope and open conversation. Loading
owns the raw project data; locale changes do not reload it or replace selection.
The same shared WorkLedger connection refreshes those raw options on Project
updates and reconnect. Selection is the option's directory key, with its current
member and directory derived from the one loaded snapshot. A metadata refresh
retains a present selection; directory and availability memos keep document and
Notes input scope stable while labels change. Failed refreshes keep the last
accepted snapshot under the same connection authority, with a localized notice
and retry of the same read. An initial failure exposes the retry without showing
an empty result. New connection authority retires the old snapshot, selection
and failure before publishing another connection's options.
The shared editable project picker matches name and path terms within each
loaded option, with either slash spelling. Only confirming an option changes
the memory scope. For projects with the same display name, options and the
committed selection show the same distinguishing path suffix. The selected
project's visible full directory provides the accessible description.
Notes rows derive their date and relevance label/number from the current locale
inside the row's reactive display. Language changes retain the original memory
identity, source, content, query and expanded detail without another data read.
Notes holds the submitted search term separately from the editable draft. The
submitted term owns the result styling and the localized result, empty and
failure text. One label identifies a nonempty result group. Editing a draft
keeps the submitted term, its results and their expanded source until the next
explicit submission, clear, or scope retirement.
Notes search requests file results with a twenty-file limit. Before the bounded
candidate window, the backend selects one representative matching chunk per
original file using full-text rank, then stored chunk time and identity for ties.
Each result retains that chunk's score and original excerpt; the common relevance
ranking orders the returned files. Expansion and deletion retain file identity;
expansion reads the complete original file. Other consumers keep the declared
chunk-result semantics when they omit the result unit or request chunks.
The expanded original content is a named, focusable reading region. Its current
language names the region with the original file title; native keyboard scrolling
and text selection remain available inside the existing content boundary. Local
selection and focus styling do not change the application chrome or clipboard.
An original-note read failure stays on its own row with a localized summary and
the original diagnostic. Retry or reopening a failed row repeats that scoped read;
successful originals retain their existing cache. A keyboard retry that still owns
focus enters that row's recovered reading region without replacing the search.
Submitting a Notes search retires the previous result and its file actions under
the existing read owner. Clearing a submitted query or submitting a blank query
retires that search projection when starting the ordinary list read. The current
operation presents localized inline failure with the original diagnostic details.
Search failure retains the query for the ordinary submit action. Reconnecting does
not publish a result for that query until its next actual read succeeds.
The Notes list can retry its own failed read without submitting or clearing
the search draft. A keyboard retry that still owns focus enters the first
restored note, or returns to the search field when the accepted list is empty.
The current popup receives Escape before the settings page. Closing a Tooltip
preserves its trigger focus and any required activity selection; another Escape
can dismiss its enclosing menu or settings page through that owner's lifecycle.
Its navigation uses the shared Tabs rail layout and allows destination labels
to wrap within the measured sidebar. Settings owns compact row density and
selection colors; the shared primitive owns vertical layout and tab semantics.
The tablist is the sidebar's scroll container, so the shared keyboard navigation
reveals the focused tab and keeps Back and Search in view. Rail rows retain their
intrinsic content height, and focused outlines stay inside the scroll boundary.
The search field keeps a concise visible hint and a complete accessible name.
Shared SearchField uses explicit `clearable` for its clear affordance; optional
`onClear` owns only a domain action after the single empty-value publication.
Clear restores the same connected, enabled input synchronously and shares the
input's disabled state. A read-only search input remains focusable while clear
and submit are unavailable; Notes uses this during its own reads so the search
input keeps focus through submit and clear. Outside text composition, Enter
belongs to an explicit search submit action or a SearchField associated with a
form. It cannot activate that form's default submit button. Caller keyboard
handlers can still claim an event before the primitive handles it. External input
refs remain available to navigation owners. Shared search result navigation uses
the same result-row geometry for entry, adjacent focus, endpoint keys and paging
when the list supplies a viewport. It focuses the actual action and reveals its
row, aligning a row taller than the viewport at its start. A SearchField can also
focus a supplied native target directly, such as the file review list.
Memory retains its clear-triggered list reload;
Mailbox retains its existing search dismissal without a clear button. There is
no delayed focus recovery or consumer-specific duplicate focus implementation.
Its resize separator projects the mounted sidebar's actual width and applied
CSS scale through one local frame-scheduled geometry owner. Size and root-style
observation retire with that open node; CSS default measurements do not become
user-requested width settings. Keyboard actions accumulate from the current
explicit request, or the actual box when unset, using current event-time scale.
Pointer actions retain the actual starting box and displacement contract.
The config store owns the one settings-search query. Explicit page-open and
close actions clear that query so a rail selection opens its exact target even
when the preceding page was filtered.

Search filters the navigation while retaining the active section once in its
canonical group. The same selected-page identity continues to own its title,
Tabs value and mounted panel, so typing or clearing a query preserves that
panel's authored input. The selected trigger remains associated with the panel;
matching results navigate only on explicit activation. An unmatched query shows
its empty result beside the navigation while the active content stays available.
The selected trigger shows a localized search status when retained outside the
match set. That status describes the trigger independently of its page name.
With a matching query, Down and Up from the search field focus the first and
last actual matching tabs in rail order. The active tab participates only if it
matches. On a matching tab, Up and Down cycle through matches, while Home and
End focus the first and last match. Page Up and Page Down browse matching tabs
using the independently scrolling tab list's actual row distances and keep
the current focus visible. Escape from a matching tab focuses the same
search field with the query and current page intact. Escape in the populated
search field clears the query. Focus keeps the current page open until the
existing manual activation or explicit close.
Canonical navigation groups and tab objects retain their component identity
across filtering and selection, keeping the active trigger registered in the
shared Tabs collection throughout the update.

Settings navigation and the command palette derive their searchable section text
from CONFIG_SECTIONS through configSectionSearchText. Page labels and referenced
control labels resolve through the current interface language; existing aliases
and identifiers remain searchable. The palette's empty-query Settings suggestion
and the searchable General page use the same command and destination.
Both entry points use the shared
matchesSearchTerms primitive: every whitespace-separated query term must match
that same section's metadata, independent of term order and case. Filtering
retains the canonical section order and the existing explicit activation and
active-panel lifetime. The directory references actual translation
keys instead of copying their text. General exposes its notification, permission, Git and
diagnostic labels; Appearance exposes Theme and Language; Network exposes
connection, server URL and proxy labels. These terms discover their owning
page through its existing explicit activation. They do not change a preference
or imply full-text search of every setting. Direct locale and theme commands
retain their existing separate action semantics.

Chat and Work capability settings keep the last confirmed assignments visible
when a write response cannot be confirmed. The explicit Check current assignments
action reads the same Project and role, keeps the original diagnostic, and uses
the accepted read to enable editing again. It does not repeat the assignment
write. A failed initial read also offers an in-place retry.
Chat, Work, and Provider settings use the shared project disclosure for project
scope. Its collapsed label shows the project name and short parent path.
Opening it shows the exact directory from the owning settings scope.
While saving, assignment checkboxes remain focusable and read-only, showing
the last confirmed value. Skill rows are keyed by their canonical names so a
confirmed response updates the existing controls and leaves their details open.
The available skills search matches every term against the same skill's canonical
name and author description. Clearing it restores the accepted inventory in its
original order. A scope change clears the query, and a confirmed assignment in
the current scope retains the query and the visible matching controls.
Down and Up from the skill search enter the first or last description. Arrow
keys and Page Up or Page Down move among rendered descriptions or among the
assignment checkboxes, keeping the destination row visible. Opening a focused
description also brings the expanded row into view. Tab retains the normal
order between a skill's description and assignment. With a nonempty
query, Escape from a matching description or checkbox returns to that search
without clearing it.
Unconfirmed writes move focus to the existing check action only while the
original assignment still owns focus.
In the available connections section, arrow keys and Page Up or Page Down move
focus among the current project's connection checkboxes and keep the full
destination row visible. Space changes the focused assignment through the
existing write, and Tab retains its native order.

General's log export keeps the same button focusable while its accepted request
is busy, publishing aria-disabled/aria-busy and guarding repeat activation. The
connection still controls native availability. Its one notice stores completion
or the original failure cause; current-language message and tone derive at
render time. Failed exports expose the existing typed HTTP diagnostic details,
including request ID and response body, through the shared Feedback disclosure.
Language changes do not replace the operation fact or retry the export.

Appearance and direct locale commands share the supported-language descriptors
in `utils/i18n.ts`. That same registry supplies the loader's supported IDs and
the existing `SupportedLocale` type. Both controls render the current-language
name together with the language's self-name when those strings differ. Commands
also expose the canonical locale ID and use their existing metadata term search,
so a displayed name can discover the same language action across these surfaces.
Language selection uses the one `applyLocalePreference` operation. The titlebar
language action names the destination language from the same option registry
and applies it directly. Native menu actions use the same locale selection.
The View menu shows the current interface zoom on a command that opens the
shared dialog with its slider focused. The slider applies and saves the existing
zoom preference while staying visible. Closing returns focus to the View trigger.
Shared SelectControl consumers submit their controlled value through the owning
surface. The visible trigger and its popup own keyboard navigation, including
sequential focus after changing a value with the trigger's arrow keys.

Command palette ledger selections close the settings page through that same
reveal lifecycle after file departure is approved and before selecting the
exact Mission, Task or conversation.
Ledger results share the project result's layout, with the original kind,
project display name and complete directory below the title. Missions and
conversations show the full title in a filtered result, and compact previews
use up to two lines. Project rows retain their project kind and directory hint.
The directory wraps within the result so identical short project names remain
distinguishable. Group headings, recent-result counts, shortcuts and exact
selection identities retain their existing owners; local commands keep their
compact single-row layout.
Retrying a command palette work read in the same query keeps its original
diagnostic and the focusable Retry action. A successful read hands focus back
to the current query when the retiring action still needs a landing point.
Global New chat actions from the rail, palette and titlebar all enter main's
single global Composer lifecycle: close Settings, open the directory-free
workspace, apply the default chat intent and reset the primary center surface.
The command palette exposes Close project while a project is active, using the
same localized label and workspace close action as the File menu. File departure
admission, volatile attachment cleanup and retained scoped text drafts remain
owned by that existing lifecycle; the command does not delete project data.

Usage presents the current server's real aggregate with an OpenCorvus identity.
Period selection controls the existing usage contract; year is the initial
view. The overview uses the current locale's date range for the server's
natural period in its reported time zone; a one-day period shows one date.
The activity header, period controls and refresh button stay mounted
while current-period data loads, preserving keyboard focus across consecutive
selections and refreshes. Loading clears the prior data and appears within the
activity section; a busy refresh remains focusable and suppresses repeat requests.
The activity grid, axes and legend mount only for accepted data, using that
response's period for layout. Pending and failed reads retain the controls.
Read failures present a localized summary and retain the original diagnostic
details. Retry uses the existing refresh action and transfers its focused control
to the persistent Refresh button before the error card leaves.
Empty periods retain their actual zero-valued buckets. Official provider
comparisons and model detail remain below the primary overview. The official
comparison disclosure keeps the user's open or closed choice for the current
panel across period changes and retries. Its source cards require accepted data.
The model table keeps short column headings intact and adjusts cell insets to the
settings content width. The table's own scroll area exposes any remaining overflow.
The overview's horizontal grid sizes each column to its minimum content before
distributing extra width. Short metric labels keep their words intact. Narrow
settings content uses one stacked column.
Model share and pricing coverage reserve 0% and 100% for the exact endpoints.
Interior values closer than 0.1 percentage points to either endpoint show a compact
inequality with a localized spoken equivalent.
Period comparisons express a nonzero change smaller than the 0.1% display step
as a localized increase or decrease below that bound. The even state represents
an exact zero change, and the new state represents use without a prior baseline.
Each official documentation link is named by its visible action followed by the
localized title of its source card.
No personal identity, subscription, streak or plugin usage is inferred from server
credentials.
Activity buckets use one Listbox inspection collection with a single Tab entry,
visual-direction arrows and chronological Home/End. Zero-valued buckets remain
inspectable; year positions express real weekdays without synthetic options.
Page Up and Page Down browse the width of the current chart viewport while
keeping the focused weekday row in the year view. When the chart fits, they go
to the first or last bucket in that row. At an edge focus stays on the current
bucket, and the page keys scroll the settings normally outside the chart.
If manual scrolling moves the focused bucket out of view, the next chart
navigation key reveals the resulting bucket in both scroll containers. This
also applies when the key keeps the same bucket at an edge. If the bucket is
vertically clipped and the activity section fits in the settings viewport,
the section returns with its heading, controls and date labels visible.
Activity buckets and their date labels share one column grid. The year view
uses week columns and starts each month label at the column containing its
first bucket. Shorter periods use one row with a column for each bucket. When
the chart is wider than the available settings area, the grid and labels scroll
together within the activity section. The Listbox reveals the focused bucket
inside that same scroll area. The legend stays in view. The activity heading
and its period and refresh controls can wrap as the settings area narrows.
Kobalte owns collection selection and focus; retired data clears its selection.
The shared Tooltip presents the same localized event interval, UTC offsets and
Token count on hover or focus, with the item's registered description pointing
to the actual popup. Intervals with a shared offset use the localized range and
display that offset once. When offsets differ, each endpoint keeps its own
offset, including repeated local times. Escape closes that popup through its
existing owner. While keyboard navigation moves focus, the tooltip follows the
focused bucket across scrolling. Physical pointer movement resumes hover details.
Default light/dark palettes use neutral chrome; named palettes retain their
own colors. Page typography follows the sole shared typography authority.

## Tool activity, delivery inventory, and directory status

Handoff context keeps its existing disclosure state and reads at natural height
within the conversation width. Authored paragraph line boundaries and long
identifiers remain readable in main/child transcripts and progress previews.
Disclosure names distinguish scheduled task instructions, delegated participant
messages, explicit control TextParts, compaction handoffs and progress-card
input previews. Each collapsed message retains its ID and kind together.
The clock icon and scheduled label require the orchestrator's own
`extra.wake_reason.source=scheduler.automation` on that message, for both
timer and manual executions. The full Message supplies this identity even
when a Part reached the panel first. Visible labels and accessible names share the current locale. This
presentation reads original Part types, never prose keywords, and does not
change authorship, message grouping, content, or disclosure ownership.
When an orchestrator delivers a scheduled or event-triggered job, the initial
message transaction also records a visible `scheduler_execution` runtime context
part scoped to that fire. It tells the executor that the saved instructions
are due now. Transcript, replay and compaction share the persisted part. The
original instruction retains its own text and identity across delivery retries.
Each message boundary starts a distinct owner even for a tool-only reply.
Adjacent execution groups merge only after ownership is resolved, keeping
assistant activities outside the preceding instruction disclosure.
An explicit expansion releases the nearest transcript's existing follow mode
before layout grows, preserving the operator's reading position.
For context, execution and source-list disclosures the same controller may
move a newly opened section up once to clear the composer, keeping its header
visible. A newer reading intent wins. Restoring a disclosure or receiving
more output does not request this movement.
The main conversation scrollport keeps native scroll anchoring disabled in both
reading and follow modes. Its existing Virtua owner compensates virtual-item
resizes; explicit history restoration, user navigation and bottom following
retain their existing controls. The inner virtual window's own opt-out alone
does not define the policy of the surrounding scrollport. Child transcript and
editor scrollports keep their separate existing ownership.
The virtual-window adapter inherits the surrounding surface's pointer policy
through one computed style object. Library scroll updates keep visible buttons,
source links and tool controls interactive while modal background restrictions
still apply. Item mounting, measurement, scroll compensation and keyboard
semantics stay with their owners.
The same measured Composer block size supplies main content end padding and
native scroll-padding clearance, including the existing edge-fade extent, so
browser focus scrolling can use the region above the floating Composer's paint.
A hidden conversation retains the last clearance until its viewport can be
measured again, preserving its native scroll range when revealed.
The scroll-padding inset at the start clears the top fade and highlight outline
for native focus scrolling and explicit message landings.
The terminal file-change summary preserves its
natural block size as a nonshrinking flex item alongside the virtual window;
the main scrollport owns their combined overflow.
Virtual-window measurement notifies the existing complete-scrollport follow
controller. It does not navigate to the last virtual item, whose endpoint
excludes the terminal summary and Composer clearance. Explicit requested-card
navigation uses the existing keepMounted pin to mount its original item. The
pin and current request share one owner. Native descendant scrolling chooses
the precise message, source or structured response; the same main reading
controller then resolves that live target within the scroll-padding clearance
until its actual layout settles. Expanding a source group or measuring earlier
items therefore updates the landing before navigation succeeds and highlights
the result. Finishing a retired request cannot clear a newer pin. History
restoration keeps its existing pin lifetime and child-conversation forwarding
keeps its separate measured reader.
Reading and preserved history retain their existing tracking and anchor controls.
The canonical scheduler participant message places its subject and unchanged
body before grouped delivery references. Task and Mission consume that same
persisted Markdown; the Overlay neither parses protocol keywords nor creates
a separate display-only message. Historical messages retain their original
ordering and content.

Consecutive Tool/Patch runs have one chronological disclosure, labelled by the
latest actual Tool name and its summary. A detail's error styling belongs to
that invocation. For multiple calls the overall counts sit next to the action
total, separated from the latest Tool and its detail. When just one earlier
call accounts for a status, the count names that action. The visible row,
accessible name and tooltip share these counts and attribution. The latter
two explicitly identify the latest action when group statuses are present.
One expansion directly exposes all
results in order; multiple results have static identities rather than nested
per-Tool toggles. The shared identity row reserves the Tool name's intrinsic
width, capped at 220 scaled pixels. When a detail is present, the name is also
capped at half the row and the detail absorbs available-space truncation. Outcome
and disclosure controls retain their fixed space. This applies to collapsed
runs and expanded event headers in Main, Side and child conversations.
Narrative, sources, files and interactive artifacts retain
their original positions. Each run exposes every real Tool result and its outcome;
pending argument preparation and running execution have separate status-derived
counts, independently of the parent stream decoration. Pending calls expose
the received length of the full live argument snapshots, separately from the
bounded payload display. The first Part owns the run's disclosure choice by
identity across draft, admission and completion. Its ordering time may change.
Protocol events retain their sequence-qualified identities. Earlier errors stay visible
independently of the latest Tool's identity. Expanded pending headers and input
details explain receiving arguments. Expanded Tools expose their persisted arguments through
a compact payload control, output or structured evidence, and explicit pending,
running or empty-result information. Expanded live input keeps the existing bounded
payload viewport and native internal scrolling; completed/nonlive full expansion
retains its full-height contract. Existing active tail previews and their Copy
values retain their current limits, separately from complete persisted arguments.
Structured payload fields respond to their own named inline-size container:
below 40em, each original key precedes its value on a separate line; wider
payloads retain the side-by-side comparison. Nested object rows keep their
existing single-column structure. Object and array counts use the shared plural
locale contract. Field identities, values, raw copying, nested disclosure state
and the bounded/full-height reading contract remain owned by the same payload.
Deferred Tool state reads keep failure feedback inside their own disclosure.
The common Part accessor checks resource loading and error before reading its
value; the existing completed-state marker is only an identity/status projection.
The body-ready boundary covers all arguments, structured results and execution
errors, so a rejected read displays its actual error without presenting bounded
projection data as full results or replacing the surrounding message and Sources.
The shared Feedback primitive presents the localized result-load problem and
close/reopen retry action; its native Details retains the complete read diagnostic.
Actual tool execution failures use that same Feedback primitive. The shared
presentation supplies the primary text; the original failure remains
literal, selectable text with its original line breaks in Details;
diagnostic paths and punctuation do not enter the Markdown renderer. The full
shared diagnostic, including classification, origin and structured data, belongs
to the native Details disclosure. The Overlay does not rewrite the failure or
repeat its diagnostic envelope as the primary message. Unstructured errors keep
their complete existing message. Collapsed execution rows, expanded Tool headers,
activity summaries and session chips use the same failure-message projection as
the body, before selecting input or result descriptions. Arguments and full
diagnostics remain available in the existing disclosures. Sources and tool inputs
retain their own controls.
For a canonical tool-execution/FileWriteConflictError, that same reader also
derives a localized short headline. Compact rows put this reason before the
input's relative resource path; expanded Feedback uses the headline as its title
while retaining the complete literal original message and diagnostic. Recognition
uses the structured kind/name contract, never message keywords or path parsing.
Other failures use the same shared presentation. Locale changes update the
derived headline without changing the persisted failure, Tool status or counts.
The same canonical failure presentation recognizes a `MessageAbortedError`
kind/name pair as cancellation. Tool transport status stays `error`. The
localized presentation, export and session diagnostics share the execution
classification. A `repeated-tool-call-warning` with name `RepeatedToolCallSoftWarningError`
marks a skipped call. Diagnostic call totals include cancellations and skips.
Failure counts include MCP execution errors, hard loop breaks and interrupted
executions and exclude cancellations and skips. Output volume uses the recorded
payload. Cancelled and skipped results retain their original reason and complete
diagnostic in neutral Feedback. Other failures keep error Feedback. Each group
counts skips and cancellations separately from completed calls. The shared
Main and member renderers derive this directly from each Tool's failure, never
from Task status, reason text or a second cancellation store.
Completed Bash results additionally project their integer `metadata.exit` as the
actual command exit code, including zero. Tool completion remains `completed`;
a nonzero program exit does not create a synthetic failure or fail the Session.
The shared identity, activity and session-chip detail and expanded result expose
the localized code while preserving the literal command and original output.
Each execution run independently counts every natural nonzero Bash exit, including an
earlier command followed by a successful Tool, and retains that warning instead
of an all-completed checkmark. Expanded event headers distinguish the command's
code from Tool delivery status. Pending/running results, unknown exit values and
background commands whose exit is still null retain their existing presentation.
When the executor stops a command before observing natural exit, its completed
receipt carries `metadata.termination` with the first observed cause, either
`cancelled` or `timeout`. This applies to pipe and pseudoterminal commands,
including the interval before a background handoff, and persistent shells.
The shared execution classifier marks these as cancelled or errored respectively.
The command detail names the reason alongside any observed exit code, including
zero. Only a natural program exit contributes to the nonzero count. A delivered
receipt keeps its output and completed protocol status. A later process
notification or Session stop cannot relabel a delivered result. Historical
receipts without this fact keep their recorded exit semantics. Neither output
text nor enclosing Message status establishes command termination.
The bounded historical/live Tool transport prioritizes the exit and termination values
within its existing small-metadata budget, even when command output requires a
deferred full-state read. Large stdout does not erase the collapsed exit outcome.
The Bash Tool and user Session shell also place the observed exit code in the
same visible Tool result's `bash_metadata` tail, alongside existing lifecycle
details. This body reaches both live model input and replay through the ordinary
Tool-result conversion. The default tail truncation preserves it; structured
`metadata.exit` continues to drive the UI. An unavailable exit remains explicit,
and streamed byte counts retain their original meaning. Nonempty Bash and user
Session shell results retain the captured stdout and stderr as separate JSON
string fields before that same receipt tail. A silent stream remains an empty
field; a completely silent command keeps only the receipt. Background results
identify their captured-at-return snapshot through the existing process details.
One shared decoder owner supplies both entry points; live progress and browser
startup observations keep their existing combined projection. The same final
body reaches persistence, model conversion, replay, CLI and the interface.
The shared ToolPayload JSON reader consumes its current readable projection, so
the two named strings remain readable as multiline values while Raw and Copy
retain the complete original receipt. Historical unstructured results retain
their original text; missing stream identity is not inferred or backfilled.
Trace data uses the code typography role;
the disclosure identity uses caption. Sources keep their chronological position.
The webfetch identity detail projects its structured request URL directly, before
generic result-title selection. Response media/encoding remains in the original
result disclosure; a source title never replaces the request identity. Canonical
failure messages keep their shared precedence over this request detail.
A source run keeps its first citation directly available with its complete
readable identity and existing resource action. Additional sources use the shared
native Disclosure, initially collapsed with an explicit remaining count;
both collapse controls explicitly refer to the additional sources, leaving the
first citation visible. The expanded group explains in the current locale that
read or referenced sources and file changes are counted separately.
Within a collapsed execution, repeated reads of the same file location with
the same Session, source identity, origin, provider and title share the first
entry and one copied location. Saved excerpts and project image reads retain
individual entries so that each recorded version remains available.
Opening execution details reveals every original read. Navigating to a
subsequent occurrence opens those details at the exact Message and source.
Operator expansion state and exact source links remain available. Both portions
use the same identity-keyed source entry renderer. Individual
excerpt disclosure remains scoped to the real source. Citation identity uses body
typography; site and index metadata retain caption.
An expanded non-file source excerpt has an explicit localized Copy excerpt action
before its scrollable body. It copies that current Source's exact snippet through
the shared host clipboard action and value-owned pending, confirmation and error
feedback. It does not copy only the visible viewport or substitute the location;
the existing location action and native disclosure semantics remain independent.
File sources with a saved snippet expose a compact View saved excerpt action.
Text `read` sources supply the same bounded, inline-payload-redacted first-20-line
preview already produced for the actual read window. This snapshot preserves
whitespace and the original read content after the file changes; it is an excerpt,
not a full-file backup. Existing first-source-per-Message identity and immutability
remain authoritative, so later reads never replace a saved source in that Message.
New reads in another Message carry their own snapshot. Historical sources are not
reconstructed from the current file.
For project image reads, the filename opens the current file. Saved image
opens the full original recorded in the matching Session, Message and tool
receipt, including when the model received a cropped region. A single read
uses its saved source. Batch reads pair each snapshot with its indexed read
section, and script reads resolve the recorded file path in the project.
The image viewer preserves the order and paths of those originals, including
distinct files with identical bytes. Deferred tool receipts are loaded and
verified on demand. A change of focus or project cancels pending presentation.
If retrieval fails the source offers a retry. Other binary and directory
reads retain their existing source contracts.
The shared Dialog reads that exact Source snippet and full source location,
reusing the same value-owned Copy excerpt action. It preserves whitespace and
distinguishes the saved excerpt from opening the current file. File leaves retain
their compact group layout; the dialog adds only transient presentation state.
The file excerpt footer offers the existing source-opening action directly.
Project sources call it Read current file and explain that file-workbench content
can differ from the saved excerpt; attachment sources retain Open source file
and describe the recorded attachment. Activation captures the original Source,
closes the excerpt, then enters the same file-workbench navigation owner. Existing
unsaved-edit decisions and current-path read errors remain authoritative; opening
the current resource never replaces the historical snippet.
The label alone carries the link underline. Hover strengthens that label's
decoration while metadata remains visually secondary; the complete entry keeps
its existing activation area and visible keyboard focus.
Web citations put the host before the exact navigation fragment in their
secondary caption, keeping website provenance visible when a long text anchor is
clipped. Short chapters with the same publisher title remain distinguishable.
The shared activation name carries the same location. URL captions
use the shared two-line auxiliary-caption pattern while their Tooltip retains the full URL.
File directory/location captions use that same pattern, keeping long directories
bounded when the file workbench narrows the transcript. The complete original
path/range remains in the accessible action name, Tooltip, copy and open actions;
the presentation clamp never changes source identity or persisted text.
Source activation, group
expansion and excerpt expansion use the existing transcript reading-intent
notification. The nearest transcript pauses follow-to-bottom while
its operator reads; native pointer and keyboard behavior, source identity and
the single expansion store remain authoritative. The explicit bottom control
resumes following through the same existing scroll owner.
Source tooltips localize explicit ISO calendar dates and valid timezone-qualified
timestamps as the publisher's original calendar day. They retain the exact source
value in the metadata title and preserve authored date text with its original
precision. This presentation does not convert publication days into local event
times or change the stored citation payload.
Known built-in read, local search and webfetch provenance uses localized resource-acquisition
labels; the original provider identifier remains in the metadata title and stored
payload. Other source-provider names retain their authored value.
Webfetch decodes the bounded response bytes once before title extraction and
text/Markdown/HTML conversion. Parsed HTTP charset and the document's HTML/XML
encoding declarations use the standard sniffing library; byte-order marks take
precedence. Other media types use BOM and transport declarations without treating
literal HTML metadata as encoding instructions. Undeclared text retains the
product's UTF-8 default. The same decoded document supplies both Source metadata
and Tool output; persisted historical Messages are not rewritten.

HTML/XHTML conversion to Markdown resolves link and image destinations against
the final fetched document URL, using the first `base[href]` element when its
URL is valid and allowed by the document-base rules. The converted document enters
the existing Turndown renderer, preserving its formatting and embedded-image
attachment extraction. This gives relative links their original web target when
quoted outside the source page. It neither fetches those destinations nor emits
Sources for unread pages. Original HTML, plain-text extraction and native
Markdown responses retain their existing format contracts.

Webfetch publishes the document's own title from HTML/XHTML metadata or default
YAML frontmatter in native Markdown responses, using the shared frontmatter
parser. Remote script-language metadata is literal resource content. Optional
malformed YAML metadata leaves the successful body and canonical URL intact;
the Overlay displays the published Source payload without fetching or inventing
another title.
The same normalized response media type selects HTML/XHTML title parsing and
text/Markdown body conversion. Case variants and media-type parameters do not
change that classification; parameter contents cannot turn a non-HTML type into
HTML. An explicit HTML-format request retains the fetched markup.
Plain-text HTML/XHTML retrieval uses one compiled html-to-text converter for
documents and fragments. It decodes entities once, preserves inline text, separates
block/list/line-break content and retains preformatted indentation. Head metadata,
script/style and embedded-content subtrees are excluded structurally, without
dropping subsequent visible tail text. Links contribute their authored text;
headings retain case and lines are not forcibly wrapped. The published Source title
remains metadata. The existing HTTP byte cap and final text-output budget stay
authoritative; this text extraction neither executes scripts nor infers visual layout.
When webfetch's first line exceeds its byte budget, its visible prefix ends at a
complete UTF-8 character. Shown and omitted byte counts describe that exact prefix.
The shared UTF-8 byte-prefix decoder also serves Bash live previews;
tool-result attachments use the MIME-aware common text decoder. Both keep a
budget cut's partial encoding bytes as omitted input,
whereas the real end of malformed input keeps normal replacement-character decoding.
Existing size limits, line-first selection, truncation notices and source identity
remain owned by their original consumers.
Tooltip detail adds location or media information only when it differs from the
primary source identity; it does not repeat a root-level file's name or range.
File citation labels and location details share one line-range presentation:
single-line sources show `file:2`, while multi-line sources keep `file:2-8`.
The original numeric range remains the file editor's exact navigation target.
When a file label already contains its actual basename and range, its secondary
caption shows the complete parent directory, including its final separator,
instead of repeating the filename and range. Custom titles retain the actual
file location in that caption. Tooltips and accessible action names still carry
the complete location; source identity and file navigation remain unchanged.
Source file routing and change summaries share one lexical directory relation.
It recognizes server Windows drive/UNC paths independently of the browser host,
normalizes their separators for comparison, and retains case-insensitive Windows
matching. POSIX paths retain case and literal backslashes, including at a directory
name's end; the root directory remains a valid base. Project-relative Windows
results use forward separators without changing filename case. External locations
keep their original absolute identity. The server still owns physical realpath
and access validation; this display/routing relation is not a permission check.
Completed assistant messages seal their ordinary Part content. The shared child
and Side transcript projector keeps that canonical Info and content when an older
live prefix survives hydration. Actual removals still apply; existing Tool
requests can settle after assistant completion, while an already persisted
terminal Tool outcome keeps its immutable result. Post-completion compaction
checkpoints remain appendable. Active text continues to use complete live fields,
because streamed-Part checkpoints are deliberately less frequent than deltas.
Within one child transcript target, hydration retains authoritative message
exclusions in `removedMessageIDs`. Incremental removals survive later reads;
replacement snapshots, epoch changes and cursor resets also retire known prior
members outside the new snapshot. Live projection respects those exclusions as
well as live removal events. A message explicitly returned by a later read
rejoins the target, and an unseen new live message remains eligible. A different
target starts with its own membership facts. This repairs retained live content
after a missed removal or move without treating an unpersisted text tail as lost.
The same transcript owns sparse `removedPartIDs` grouped by Message identity.
Each returned Message supplies its complete presented Part membership, so known
prior Parts outside that set remain excluded from retained live snapshots.
Whole-message retirement also retains its known Part exclusions; a later read
restoring that Message or Part reestablishes only the returned membership.
New live-only Parts remain eligible, and existing active Parts still accept
unpersisted complete text fields. These are current-target projection facts,
not another server protocol or persistent store.
Each child HTTP read captures the already received live objects before dispatch.
Its resource settles the received scope, merged transcript and that observation
together. Reconciliation retires only unchanged observed entries in the returned
Message scope; events received during the read keep their own identities. A delta
does not acknowledge unreturned Messages. Durable Info, Source snapshots and old
removal events can yield to this later read. Unpersisted text fields on returned
Parts, omitted reasoning scaffolds and uncommitted pending Tool input remain live.
Empty text Parts remain in the HTTP transcript. A known text Part missing from
the later read is retired, including its earlier unpersisted field observation.
The live Message removal map retains original event objects, allowing independent
removals to be compared without inventing a sequence or wall-clock watermark.
The display projects the reconciled live data with the same settled base before
an effect retires those observations from the existing frame queue and signal;
cleanup never exposes the previous base between resource settlements.
The same server-path primitive owns separator interpretation for project-file
keys in the Explorer and workbench. Windows project paths use forward separators;
POSIX filename backslashes stay literal. Source file labels, direct opens,
workbench reference targets and Explorer filename input preserve authored filename
whitespace. File labels render that whitespace rather than collapsing it. Accepted
move receipts reconcile the same exact descendant target; the server continues to
validate filesystem names and write permissions. This filename contract does not
change global project-directory selection or natural-language reference parsing.
The file-source producer preserves nonblank authored title characters, including
filename whitespace; an untitled source uses its exact filesystem basename.
The shared Source presentation marks nonordinary filename/path whitespace with a
compact localized metadata badge. Its existing tooltip and open/copy accessible
names show each such character as an explicit Unicode code point and position;
ordinary ASCII spaces retain their original presentation. The annotation uses
the displayed project-relative path, or only the original attachment display
name for attachments. Raw labels, resource keys, open targets, clipboard payloads
and line/column ranges continue to use the original Source values.
Host path delivery and external-editor commands preserve the same literal
resource characters. Empty-input validation never supplies a trimmed replacement
path. A located editor action launches its declared command-line program with
the original path/line/column; application identifiers used for native file
association are distinct from Unix command-line launcher names. Windows batch
launchers go directly through the standard process command API's batch escaping,
without an additional manually assembled command-interpreter invocation.
A failed located launch surfaces its actual error and launcher identity through
the current localized operation feedback. It does not turn into an unlocated
file open. Successful process launch is an application handoff receipt, not
confirmation that an external editor has finished loading the file.
Source-file payload and persisted-part validation retain path/title characters
while enforcing nonempty strings. Validation does not rewrite a resource name.
Child conversation message dividers retain the shared transcript margin and use
the medium spacing token for their inner top inset. This keeps independent
Source-bearing messages distinct without repeating a large blank band; the
Source count and grouping remain attached to their actual chronological run.
Each CardParts rendering supplies its complete original Source context before
partitioning message and execution runs. Attachment sources with the same visible
label but distinct original paths receive localized reference captions in their
first-occurrence order within that card. Repeated references to the same path
reuse that caption. Visible captions, open/copy names, tooltips and saved-excerpt
actions share this derived context; original source labels, locations, ranges,
opening targets and copied bytes retain their published values. Reference
numbers do not imply attachment-upload order or a conversation-wide index.
An explicit attachment reference replaces the bare group index on that row.
Its localized number stays visible as the filename shrinks. The path truncation
rules apply to file locations only.

Markdown links to a conversation history citation open a read-only dialog
on activation. The dialog reads the original message in the current Project
using `session.message`, verifies its Session, Message and Part ownership and
shows the current user-authored text as plain text with a localized timestamp.
Readers can copy the text, dismiss the dialog and return to the citation.
Unavailable sources offer retry. A change of workspace selection or server
retires the read. These internal citations never dispatch an external URL.

Referencing an entire stored attachment from the file reader stages its
original in the active composer. Quoting a session file from Artifact Space
stages it in the owning conversation after navigation. Both pass the stored
attachment address and original filename to the existing project-verified
attachment flow. A task resource quoted from Artifact Space uses the same
project and task scoped snapshot read as Download. It stages the selected
file's original bytes in the owning task composer. An unreadable snapshot
reports the error in the inspector. Equal filenames retain their individual files and selection
order. Quoting a text selection still inserts the excerpt. Project files
retain their workspace path and line references.

Native Markdown tables share one intrinsic-width policy within a bounded local
horizontal scroll surface. Headers keep Chinese, Japanese and Korean (CJK) character sequences together to
provide their intrinsic column width, while body cells retain normal wrapping.
Default and authored-left cells normally have a 12ch minimum reading width.
Authored-right and authored-center cells normally use an 8ch minimum.
For tables with five or more columns in a chat workbench under 760px wide,
the two minimums drop to 8ch and 7ch respectively. Cells with direct inline
code reserve 12ch for identifiers plus code padding and column spacing.
Centered and right-aligned cells
use tabular numerals. Content may require wider columns.
Overflowing tables expose a themed horizontal scrollbar.
While the last body cell is being streamed, it uses the column width established
by the header and completed cells. Its inline content remains readable with local
horizontal scrolling. A cell separator, a completed line or the end of streaming
restores normal intrinsic sizing. The worker uses the same inline tokens and
keeps the growing block out of the completed block cache.
In conversation and Markdown document prose, short inline code stays
together with adjacent opening, closing and terminal punctuation. Long
spans can wrap internally. Punctuation remains outside the code itself,
leaving Markdown source and copied code intact.
Ordinary links can wrap within their cell. Plain inline code in body cells
can break at path, extension and fragment separators. Unbroken identifiers
retain their intrinsic width. Original text and destinations remain intact.
Short inline identifiers, including those with separators, move together
to the next line when they fit the cell. Emphasized amounts in right- or
center-aligned cells also stay together at ordinary spaces and hyphens.
Longer phrases wrap within the space allocated by the column. The
table owns horizontal overflow.
A bare inline HTML line break in a table cell is rendered as a Markdown break.
Code spans, escaped text and tags with attributes retain their literal content.
Cells align at the top so multiline rows remain easy to follow across columns.
The default left alignment applies only to cells without an authored alignment;
native Markdown column alignment remains effective for headers and body cells.
Long headers remain reachable through the same local horizontal scroll surface.
Header text retains its authored letter case in both messages and file previews;
shared table decoration does not uppercase original labels or technical identifiers.
The existing Marked renderer emits focusable native
tables and delegates header/body cells and rows to its standard primitives;
keyboard focus is visible and native horizontal keys reach the remaining cells.
Table identity, alignment, links and inline rendering remain ordinary Markdown.
The label uses the actual publisher title from the Source payload; webfetch's
HTML/XHTML and native Markdown metadata contract is defined above. An empty title
remains optional and uses a path-and-query preview with the host on the location
line, keeping same-site resource differences near the start of a compact label.
This preview and its fragment caption decode visible non-ASCII percent-encoded
text through the native UTF-8 URI decoder. Encoded ASCII delimiters, percent signs,
spaces, Unicode controls/separators/default-ignorable characters and malformed
UTF-8 sequences retain their exact encoded representation. Publisher titles are
authored text and are not URL-decoded. Query order and source/navigation identity
remain unchanged; the full serialized URL is still shown in the Tooltip detail.
A root URL without a query uses its host as the label; if the label already names
the host, the location line contains only an actual fragment when present.
Accessible link names combine the nonempty label and location once.
The complete URL remains available in its tooltip and activation target.
New URL sources use the native URL serializer for that complete navigation
location, including its fragment. Distinct document chapters retain distinct
source identities; repeated canonical locations deduplicate through the existing
Message source owner. Webfetch, web search and code search share that generator.
Redirected URL owns source
identity and activation independently of the title. Historical source payloads
retain their original recorded values.
The shared Message source schema validates HTTP and HTTPS URLs with the native
URL validator. Malformed and other-protocol inputs produce a URL-format schema
error; accepted URL strings and source metadata retain their recorded values.
Local search file sources use the same CR, LF and CRLF logical lines as file
reads and the editor. Search operates on original bytes (`--encoding=none`),
including a UTF-8 BOM, to agree with the current UTF-8 file display. For matched
files whose results have preceding LF records, the same ripgrep execution
authority reads internal bare-CR records and counts missing line boundaries.
That scan shares the original deadline and cumulative output budget; a failed
boundary scan returns the existing typed execution error rather than invented
coordinates. There is no Host file-read bypass for Task searches.
Original submatch byte spans determine logical matching lines; spans on the
same or overlapping lines share one source, while spans across CR carry the
complete line range. A real zero-width result without reported spans keeps its
whole record's logical range. The public find-text and debug ripgrep APIs retain
their explicit raw ripgrep protocol, encoding behavior and coordinates.
Local search file sources retain the same bounded, inline-payload-redacted
matching-line or range preview that appears in the Tool output. Short safe lines remain
complete. Longer safe lines use the existing 2000 UTF-16 code-unit budget around
the first reported ripgrep match span, with up to 40 preceding code units.
Records without a reported span retain the bounded line prefix. Original
byte coordinates are retained at the parser boundary, including for byte-encoded
lines; the public find-text response keeps its original data shape and offsets.
Full-line inline-payload redaction adjusts the match position through the same
replacement pass before window selection, so a match inside omitted data points
to its omission marker. Both window boundaries retain complete characters, and
ordinary omission markers identify clipped ends. The resulting window passes
through the same redactor before either Tool output or Source persistence, since
cropping can expose a new binary-signature boundary within a longer token.
The optional file snippet preserves its indentation and trailing whitespace
through the canonical Source schema and persistence; source identity remains
path/range/symbol based. Other file producers and historical Parts only carry
the facts they actually supplied, without a presentation-time file read.
Single-line sources may also carry a positive, one-based UTF-16 `startColumn`
from the original first match. It is independent of redacted or cropped preview
coordinates and participates in source identity. Byte spans inside a UTF-8
decoding unit point to that displayed character's beginning. The canonical
Source range is also the SDK, workbench and editor range contract; Markdown
`path:line:column` references retain their parsed column through that same path.
Navigation retains the column through repeated and hidden-editor reveals,
clamping to current line content and complete surrogate boundaries. Line-only
and multiline sources retain their existing line reveal semantics. Source
navigation completes at the clamped location when a file has become shorter;
the file pane owns content-loading readiness, while later draft edits retain
the user's cursor. An out-of-range historical line is not a loading signal.
Full source locations include a supplied column; compact badges show columns beyond one.
File tooltips expose this preview on pointer hover or keyboard focus, with a
localized excerpt label and four-line visual limit. Exact file/range activation
opens the current file content. The preview keeps the compact citation row;
sources with a saved snippet also provide the explicit saved-excerpt dialog.
Web source snippets belong to a separate native disclosure within each source
entry. Its normal page reading region retains the complete text and
supports native keyboard and pointer scrolling.
Successful `webfetch` text reads populate that existing snippet from the decoded
resource, bounded to a complete-character 4 KiB UTF-8 prefix. HTML/XHTML uses
the existing readable-text parser across all requested output formats, with
semantic navigation, page banners/footers and complementary regions skipped
for the excerpt. HTML excerpt runs of three or more line breaks become one
paragraph boundary; full Tool text retains its existing complete-document rules.
Other text media retain the decoded literal text. The formatted Tool body and
excerpt share one response-local embedded-data attachment map, assigning the
body's attachments first so excerpt references identify the same actual files.
Embedded data URLs follow the existing attachment externalization before the
preview is bounded. The
excerpt is fetched text, rather than a publisher-authored summary. The full
Tool output keeps its existing format and budget, and the existing Source
writer persists the excerpt with its exact URL and Tool binding. Earlier
sources retain their originally published fields.
Its text uses the body typography role, while the excerpt action and source
metadata keep their caption role. The reading region is capped at forty percent
of the viewport height rather than a multiple of button height, preserving an
accessible scroll area as the surrounding source list grows.
The existing conversation UI store owns its expansion by canonical source
identity. Opening or focusing the
reading region pauses transcript following through the shared reading intent.
The same conversation UI store retains the excerpt's last visible scroll
position across reader remounts and primary-conversation returns. Each current
API revision and source kind/ID selects one presentation record containing card
folds, reference disclosures, excerpt positions and Side reading positions.
Task, ordinary Session and Mission entry points select that record in the same
synchronous batch as their Board source; an empty workspace deselects it. The
same record owns delivery browsing: turn disclosures and mutually exclusive
open output/record keys use the original Task and Message identity. Snapshot
search and selected-resource keys use the original Task and complete canonical
snapshot locator. Selection resolves that key from the current manifest, without
retaining another resource or content copy. Reader/virtualizer remounts and
same-authority hydration retain that arrangement; another source, authority or
snapshot selects its own state. These fields remain in memory only.
The store retains fifty recently selected conversations, with two hundred entries
per presentation field. Only card folds persist across reloads, under the server
URL and source kind/ID; reading positions remain in memory.
Fold mutations commit this bounded record synchronously with the operator's
choice, including Sources and execution groups. There is no delayed save or
exit-only persistence window; source selection does not carry a pending write
into another record. Existing storage keys, boolean values and limits stay the
same, while the other presentation fields keep their in-memory lifetimes.
The previous bare Task-ID folding keys are no longer read, so that old
presentation preference starts from its default on first use. There is no
second active-state copy.
Board source selection writes a complete discriminated union through the one
`setSelectedSource` store operation. It reconciles the incoming value instead
of shallow-merging fields from the previously selected kind. Task, ordinary
Session, Mission and selection retirement use that same operation within their
existing selection batches, so request/reader identity reflects the current source.
Position keys also include the current API authority revision and canonical
Source identity. The reader uses
the shared animation-frame scheduler after visible geometry is ready, retires
its observer on completion or disposal, and lets new native reading input
cancel a pending restore. Hidden geometry and stale connection/selection owners
cannot overwrite the last observed position. Excerpt text remains the canonical
source text and has no parallel content cache.
The noninteractive source tooltip contains identity, detail and metadata.
The canonical Kobalte Tooltip scroll handler preserves an open tooltip while
its trigger has native `:focus-visible`. Focus-driven scrolling and viewport
adjustments therefore keep keyboard context readable. Hover-only tooltips retain
their ancestor-scroll dismissal; Escape, blur, activation and disposal retain
their existing library ownership. The dependency's single patch applies this
rule to both runtime exports and its source without a second tooltip state.
The shared noninteractive tooltip recipe also makes its direct Popper positioner
transparent to pointer hit testing. Its visual bounds therefore do not intercept
links or controls underneath. Project and work-row summaries use the same recipe.
The first Source remains a directly actionable entry with its location and
excerpt, regardless of the group's size. A separate native disclosure names
the remaining source count and reveals those entries in their original order.
Its content box and expanded list are bounded by the actual source region.
Source labels use that available width and wrap long titles or tokens within it.
Indexes, icons, full tooltips and activation targets keep their actual source
identity. Activity uses
the owning card's live state, including Mission and subagent cards. Reduced
motion retains static status. Valid JSON displays expandable values with
multiline strings intact; full raw content and copy remain available.
Parsed multiline string values use the shared native preformatted reader and
its code typography, with field labels above the full-width value. This applies
recursively to input, output, metadata and structured responses, based on actual
line breaks rather than tool names or field names. Single-line scalars retain
their existing typography. Soft wrapping follows the available payload width;
the original string, Raw and Copy remain owned by the same producing Part.
Tool payloads expose named Input, Output and Details groups. Format, expansion
and copy actions name their own payload while retaining compact visible labels.
When a tool returns a text payload with screenshots or attachments, its Output
group places those results between the toolbar and the text. Text expansion,
format and copy operate on the text independently of the media preview.
When every item in a binary read has a matching image attachment, Output
shows the images first and the original read receipt expands on demand.
Multiple images use ordered thumbnails with filenames and positions. Single
images keep the existing reading size. Mixed reads retain their text and files.
Within one read, file labels follow the ordered source occurrences for each
attachment path. This preserves distinct upload names when bytes are shared.
For a ZIP member the source symbol adds its directory number and path while
the original archive remains the open target. A conversation codespan matching
the complete member path can reveal that member from an archive read earlier
within the same answer and session, including a directory listing. On activation
the reader checks each referenced ZIP directory for that exact path and uses
the original source symbol to associate a saved excerpt when available.
Distinct archive paths, directory numbers
and cited project files remain separate choices. The read-only workbench
checks the member's exact name at that directory position before presenting
it. The reveal belongs to the selected tab. Explicit Markdown links and
document-relative links keep their authored destinations.
The changing Raw/Readable action is an ordinary button; choosing a format reveals
an initially collapsed payload through its existing expansion state. Output's
bounded preview keeps its independent full-height expansion. Controls reference
the currently mounted body, and copy continues to use the complete original value.
While arguments are arriving, only the expanded input reader projects the
bounded tail of the current JSON prefix. Readable decodes a single layer of
complete string escapes, preserving literal backslashes in source code. Raw
shows the same window as received. The reader follows arriving input until
the user scrolls up, navigates back with the keyboard or selects text. The
existing payload record then holds the prefix end for both formats, retaining
separate scroll anchors without caching a second copy. A localized action
resumes following. Both formats identify a partial view. Copy uses
the complete prefix received at the time of the click, including the portion
outside the window. Pending input is never interpreted as a committed object.
Running output and final structured payloads keep their own readers.
Tool payload format, expansion and JSON node expansion/item limits belong to
the current conversation presentation record. Keys use the canonical producing
Session, Message and Part, the input/metadata/output slot, and the JSON field
path. Remounting a member's transcript retains those operator choices and its
layout; translated labels and payload contents do not define identity. The same
bounded store owns these preferences, without component-local duplicate state
or a second payload cache. Clipboard feedback remains local to its actual action.
Shell and run_script Tool bodies display the canonical committed progress `metadata.output` while
running and after failure or cancellation. The running view is labelled Live output;
the terminal partial observation is labelled Recorded output, with the original
failure or cancellation still visible. These labels and their named copy/expansion
controls follow the current interface language. A running tool with observed
output uses its actual active status rather than claiming that it is waiting for a
result. Completed Tools use their definitive `state.output`. A script's result or
failure is shown before the comparisons from its nested edits. A Bash result with
only its confirmed exit receipt shows actual command output or a localized
empty message in the readable view. The exit code remains visible in the
command status. Raw mode and copy use the complete receipt from the same Part.
Detailed receipts keep their recorded text.
The Bash command body also displays an explicitly supplied, nonempty `input.workdir`
verbatim as Specified working directory. This is the recorded parameter, not a
projection of the resolved process directory. Missing parameters are not inferred
from the active workspace; original input, output and copy retain the same Part.
All views use the existing producing Part and output-slot identity, ToolPayload
reader, bounded preview and clipboard writer.

The canonical Tool Part reader joins the last immutable progress fact for a running
or failed request. Failed metadata combines that progress with explicit terminal
metadata, whose fields take precedence; it preserves the original failure and
stored request/progress/outcome facts. A completed outcome owns its final metadata
and output directly. Progress admission already closes at the committed outcome,
so rereading a failed Tool after restart exposes the same recorded observation
without a new message, a copied result, or renewed execution authority.
Bounded payload bodies retain their scroll position in that same record, separately
for raw and readable formats. Restoration waits for the visible content box and
yields to user input. Full-height expansion keeps the bounded preview's reading
position; hidden or retired content cannot overwrite another conversation's state.
Full-height Tool payloads participate in the shared transcript reading anchor using
their existing Session/Message/Part/slot identity. The anchor retains the rendered
text position and its viewport offset, so hiding a reader and changing Dock width
restores the same output text after wrapping changes. Main, Side Chat and member
readers consume this same in-memory anchor; Main retains the producing Message for
virtual-history lookup. Native Range geometry observes text without replacing its
content or introducing another scroll owner. Bounded payload scroll and original
copy bytes remain owned by the existing ToolPayload presentation record.
Markdown prose uses its existing Message, text owner and frozen-block identity
plus a rendered character offset within that block. Its viewport offset belongs
to that character's line, rather than the entire paragraph's top edge. Capture
keeps the previous character only while the same block and character are still
visible; genuine scrolling otherwise captures the current visible text. The
same native Range primitive already used for Tool payloads resolves this anchor
after wrapping or font-scale changes. These anchors remain UI memory only.
Source anchors retain their saved offset within the current viewport's feasible
range. A card that fits stays fully visible; a taller card can keep the viewport
inside its existing content. When reflow makes the old offset infeasible, the
same resolver uses the nearest card edge instead of restoring the Source outside
the viewport. Existing source identity, selected-citation priority and the one
scroll writer remain the owners.
Visible member and Side Chat viewport changes reuse the same position-restoration
path. Layout-driven scroll events retain the prior reading record until that
restore settles; new operator scroll input may take over normally. The controller
measures the actual viewport width and height and asks its current reader for the saved
anchor, without keeping another anchor store or creating a second observer.
Position restoration settles the same available scroll limit that its single
writer applies, after the current layout stabilizes. A precise member-message
target near the end can therefore complete at the reachable edge even when its
requested block-start exceeds the scroll range. Resolved targets continue the
existing frame scheduler until that settlement; missing targets, hidden readers,
source changes and user takeover retain their existing owners.
Tool-payload and delivery-name copying share one mounted copy-action owner over
the canonical host clipboard writer. Only a fulfilled host write shows the brief
checkmark and contextual copied label. The busy action retains keyboard focus;
failure stays beside that payload or delivery with original error details and
an explicit retry through the same button. Value replacement or disposal retires
old feedback and its timer. No global toast or alternate clipboard writer is used.
Completed Tool groups and individual calls use a solid circular check with an
accessible status instead of repeating Completed text.

Transcript prose and document artifacts share one dedicated Markdown worker.
Production pages carry the worker code in their own build so the last reader
can unmount and a later reader can restart rendering after a server update.
The page sends its loaded locale catalog once per catalog instance and worker.
The worker installs it before coalescing requests, so dropping the first reader
cannot discard translations needed by other readers. Each request selects its
own language. A recreated worker receives its own copy on first use.
The existing Marked lexer/renderer retains reference links, lists,
tables, fences and copy/file-link attributes. Fenced code has one normal-flow
header for its language and native copy control, followed by the independently
horizontal-scrolling code body. Hover or keyboard focus never places that
header over the first code line; the shared wrapper owns the surface and border.
The delegated copy action reads the raw code from its parsed DOM attribute and
passes it directly to the single host clipboard writer. Attribute escaping
protects the HTML representation; it is not a second content-decoding step.
Literal entity spellings, nested entities, quotes and Unicode remain authored
code in the copy payload. Automatic codespan file actions
require a path prefix or a declared file extension with a directory separator
or cited line. Unprefixed slash-delimited concepts and MIME types remain code
prose. Rooted Windows drive paths
retain their drive and either separator through the same reference grammar.
Path tokens accept Unicode letters, numbers and combining marks, preserving
the authored character sequence through the existing file-reference attributes.
The shared location parser accepts `:line[:column]`, the Source location format
`:line-end` or `:line–end` (EN DASH), and `#Lline[-Lend]`. The numeric colon
range delimiter is interpreted without changing the authored path or label.
Valid ranges use positive safe integers and an
end at or after their start; invalid ranges retain their original path text.
Both colon ranges and line anchors carry their inclusive end through the same delegated file
action and canonical workbench range; unknown fragments retain their original
text. External web links keep their complete authored URL and fragment.
An inline code span containing a canonical attachment address uses the same
preview or named download as its explicit Markdown link. Resource recognition
precedes local path recognition. Code inside an explicit link label retains
its formatting and the enclosing link owns the action.
Bare filenames without a location remain code prose. Explicit paths and
Markdown file links retain their authored destinations. For an assistant
codespan with a bare filename and a line location, the click handler matches
earlier project file sources in the same conversation card and session.
It uses server path semantics, excludes attachments and external sources, and
opens the unique matching path at the authored location. Multiple distinct
matches use the shared selection dialog. The workspace and reveal revision
must still own the click after selection. An unmatched reference keeps its
project-relative meaning. Document links retain their document context.
An authored file destination with a nonempty filename suffix can open a project
file without a recognized extension. An explicit `./` or `../` prefix also
identifies an extensionless local filename. The workbench handles links admitted
by these filename rules in both hosts, including unpreviewable files with an
original download, rather than forwarding new types to system associations.
In a file preview, the destination resolves relative to that document's parent.
An accepted cross-document link in a Markdown file preview keeps the source
document and its reading position for the file toolbar's Back action. Returning
uses the same file admission and draft confirmation as opening a target. The
accepted preview restores the link and its position through the current reveal
revision. The document chain belongs to the current file target in the workbench
and ends when a new file is opened directly or the file is closed.
Parsing and highlighting occur
off-thread; top-level HTML blocks mount over animation frames. Latest updates
are coalesced by text owner, stale replies are discarded, disposal releases the
owner, and stable blocks keep their DOM identity. Identical text, streaming mode,
locale and current locale-resource generation reuse the accepted owner input.
Initial rendering status appears only before accepted HTML or a live tail is
visible; resource-generation changes retire incompatible replies. The worker's
block cache includes the current locale/resource generation, icon and reference-link inputs.
Full document Markdown is
not clipped at the trace-preview limit. Worker errors remain visible instead
of starting a synchronous parser path. Transcript prewarming is removed.

TextPart and StaticTextPart own same-document section navigation across their
rendered blocks. Ordinary nonempty fragment links use a fresh github-slugger
sequence over that owner's current readable headings, including image alt text;
nested text owners have independent sequences. Encoded fragments decode once.
A matching heading scrolls into view and receives programmatic keyboard focus.
Unknown, malformed or not-yet-rendered targets retain the current link and do
not change the application's URL fragment or create deferred navigation work.
Headings have no global page IDs, and worker caches contain no section counters.
The project Markdown Preview exposes a Contents control in its existing view
toolbar. After that owner's accepted rendering completes, its optional navigation
contract publishes the actual readable headings, original levels and the same
ordered fragment sequence used by authored links. The bounded, separately scrolling
contents region retains duplicate headings and original text; choosing an entry
uses that owner's current reveal action and focuses the actual heading. Escape
within the region closes it and restores its own control. Source switches,
rendering changes and owner disposal retire that navigation; callbacks verify
their current text and connected owner before revealing. The workbench also checks
its accepted file and API authority. Source reading positions, external links and
other static or streamed Markdown owners keep their existing entry points.
Native Document publications and full Markdown resource Documents expose the
same localized Contents action in their existing frame header. They consume
their own accepted Markdown navigation object and share the project Preview's
bounded outline list, original heading levels and reveal behavior. The outline
scrolls separately from the remaining document body in inline and expanded views;
Escape within it returns focus to its own Contents control. Retired navigation
closes that owner's outline. Existing source fragment reveals and original
exports retain their current contracts.
An explicit local Markdown file link with a section fragment opens the file through
the same workbench admission as other file links. The current file reveal consumes
the fragment once its Preview owner has rendered, using the same heading sequence
and focus ownership as other workbench reveals. When the rendered document lacks
the linked heading, the opened Preview stays available and displays an inline
status for that reveal and text. Re-rendering refreshes the lookup without
migrating focus again. Read and render errors keep their existing feedback. A
source-line reference selects the cited range in Source.
External URLs retain their ordinary browser semantics. Each Notebook cell and
Presentation slide has its own document owner. Direct HTML readers keep their
respective navigation contracts.

Future assistant Markdown prose uses the existing shared observable-work-narrative
guidance for valid emphasis boundaries: punctuation can follow a bold label, or
whitespace can separate a punctuation-ending bold span from subsequent prose.
For Markdown tables the same guidance calls for matching header, delimiter
and body column counts and escaping literal pipes. Assistant message paragraphs
retain their source line boundaries and wrap within the reading area. A paragraph
that fails table grammar stays a paragraph, including its original delimiters.
Requested literal text, code and other formats retain their own contract. This is
authoring guidance; the same renderer parses the actual text without rewriting
persisted Messages, stripping delimiters or introducing another Markdown dialect.

Conversation Source entries keep opening and copying as separate native actions.
Copy location uses the actual URL including encoded query/fragment, or the full
file path with its recorded line range; a display title never replaces that
location. Sources without a URL or file path remain informational. The shared
clipboard owner scopes pending/success/error feedback to the mounted control
and its current value, while source identity and disclosure state remain intact.
Its value dependency compares the actual text: replacing source metadata with
an equivalent location during streaming retains the in-flight copy and its
feedback. A changed text value or retired control still ends that ownership.

Expanded source excerpts retain a text reading anchor and its viewport offset in
the existing conversation-owned UI record. Resizing either sidebar or reopening
the excerpt restores the same text through the shared reading-anchor primitive;
pixel offsets alone do not define reading intent after line wrapping changes.
The mounted excerpt observes its dimensions throughout reading, and explicit
wheel, pointer or navigation-key input takes over from a pending restoration.
Authority, selection epoch and source identity guard both saving and restoring.
Reading positions remain transient UI state, separate from persisted sources.

Interactive Artifact frames expose a shared copy/download/open strip. Downloads
name their actual format: original attachments, Markdown, CSV, source code,
patches, notebooks or visualization data. Editable Code and Spreadsheet exports
read the mounted editor state. MCP App actions read the current real Tool
result; returned resources use the existing Host download protocol and App
requests retain confirmation. Opening keeps the same mounted renderer and MCP
authority. A source/data export does not replace a requested PDF or Word file.
When replaying a completed MCP App tool result, the model receives the
published renderer, artifact ID and title with that result. The session,
assistant message, published part and tool call must identify the same
completed application. The publication record establishes delivery only.
The resource HTML and the live browser state stay outside this summary.
The same action owner displays a short localized receipt after a successful copy
or browser download handoff. Download feedback confirms initiation, rather than
filesystem completion. It shares the existing feedback timer and current file,
authority and selection checks; a new action retires the prior receipt. Current
feedback is derived once for the icons and status, without a second export owner.
Export control labels read declared file metadata without invoking a mounted
editor's export supplier during render. Workbook cell materialization and CSV
limits belong to actual copy/download actions; current workbook filenames use
the same collection allocator as payload exports. Frames carry original
downloads through both metadata and data projections in their declared order.
The first declared export selects text or filename copy using util/text-mime,
including application text and known text filenames with octet-stream metadata.
URL text copies decode the accepted original bytes with the same strict
util/text-decoding BOM/charset/UTF-8 contract as the preview. Invalid text reports
the existing action error. Inline text and custom editor copies retain their
actual contents; binary originals retain filename copy. Classification reads
metadata only, leaving editor materialization to the explicit action.
Notebook code outputs explicitly named `stdout` or `stderr` export as Jupyter
stream outputs with their original name and text. Unnamed text remains a
`display_data` output with `text/plain`; Markdown and media retain their rich
display projections. Cell order, source, IDs and execution counts preserve the
authored notebook record; exporting does not execute a kernel.
Notebook image outputs use CommonMark image references to their allocated
companion files, selected by the declared case-insensitive image MIME type;
other Notebook media outputs use file links. Exporting keeps the original
media bytes and does not embed or execute them.
Notebook media references and Presentation image references preserve plain-text
labels through CommonMark escaping. Their companion filenames use one URI
component encoding inside angle-bracket destinations, including literal `%`,
fragment delimiters and unpaired parentheses. Authored Markdown and code retain
their existing content; original media bytes remain intact. Presentation notes
are plain text: Markdown exports enclose their original content in a `text`
fenced block, preserving line breaks, blank lines, tabs and literal punctuation.
The shared backtick-fence allocator also serves conversation exports and chooses
a delimiter longer than every backtick run in the original value.
One export collection assigns distinct download filenames before serializing
generated media references. Resource URLs retain their first declared export
name; different resources with case-insensitive or sanitized-name collisions
receive numeric suffixes before the final extension. Suffixes preserve other
explicitly declared names, and generated references use that same allocation.
This is a download projection; original attachment metadata remains intact.
Authored titles, worksheet names and chart view labels enter that projection as
labels: literal path separators become portable filename characters while every
label segment is retained. Actual resource and explicit code paths still supply
their filesystem basename. Both inputs share the current Windows name policy
and collection allocator; conversation export uses the same label adapter after
reserving its Session identity suffix and existing byte budget.
The shared browser Blob-save boundary creates a byte-identical
application/octet-stream transfer view before creating its object URL. Named raw
files therefore use their declared filename without a preview MIME suggesting
an extra extension. Original Blob types, resource metadata, preview and copy
readers retain their actual media types; the browser still owns filesystem
sanitizing, collisions and security checks.
For native Office delivery cards, `InteractiveArtifactRecord.downloads` is a
read projection of the exact producing display Part's completed Tool outcome.
The successful `work_artifact_deliver` result's `artifactID` identifies the
already-published inline delivery card, with its editable original download and
format-specific review; DOCX/XLSX include the derived PDF on that same card.
Qualified DOCX list groups remain native editable single-level numbered or
bullet paragraphs. Each numbered group starts at 1; source numbering properties
maintain its sequence. The existing source-derived paginated PDF shows those
same groups. Inspect distinguishes authored paragraph text from native display
numbers and bullets; the panel does not construct a second list representation.
Qualified XLSX column, line and scatter charts remain editable native drawings bound to the
workbook's own cells. Their complete source-derived sheet rendering appears in
the existing PDF preview; the panel does not recreate a second chart or dataset.
Line charts connect source-row values on equally spaced text categories; they
do not imply elapsed-time spacing or continuous change between events.
Scatter uses two numeric value axes and markers bound to the same source cells.
Its finite literal numeric X coordinates retain real numeric spacing; the points
do not establish continuous change, rates or causal relationships. Time-based
coordinates retain the original timezone-aware timestamps, UTC instants and
elapsed-hour conversion in the workbook for audit.
Qualified XLSX number formats include native `0.00;[Red]-0.00;0.00`: negative
values appear red with a minus sign, positive values and zero retain two decimals.
Column and aggregate-cell formats come from the same workbook source and its
derived preview, preserving numeric values and formula precision.
XLSX PDF printing uses a normal block flow for the document root and sheet
container. Each sheet retains its own measured page size and native typography;
the interactive flex layout does not scale all printed sheets down.
One shared prompt fragment describes that completed presentation in Chat/Work,
the publisher/delivery tool descriptions and both successful delivery results'
`next` field. A separately requested extra view or different content remains a
normal published artifact; all real Tool/display Parts remain visible.
The shared tool presentation registry maps all four `work_artifact_*` operations
to localized action names. Author/deliver retain the real filename/title;
inspect/validate show the localized format selected by the declared profile.
Original tool IDs, producer titles, inputs, outputs and failures remain evidence
in the disclosure; display labels do not change the protocol or stored Parts.
The declared source identity selects its canonical attachment within the same
Project; a declared source without a matching attachment is a corruption error.
Original DOCX, XLSX or PPTX downloads precede renderer exports and derived PDF
previews in the shared actions menu, with URL deduplication and the actual first
binary filename used by copy-name. Historical completed deliveries use the
same projection. Persisted artifact payloads, messages and schema remain intact;
there is no second download registry or persisted source field.

Attachment writes contribute their actual saved path to the same conversation
file summary and Review groups. The shared transport contract validates the
destination, source identity and byte count. An exclusive creation is Added.
A replacement is Modified and requires a canonical previous source in the
same project. Full and deferred Tool views consume that one projection.
These observations retain non-text comparisons with null line counts. They never synthesize text
endpoints or zero-line diffs, and historical Tool facts need no rewriting.
Text `write` returns the existing `filediff` contract from its actual before and
read-back after content, with explicit Added or Modified status. Full and bounded
Tool projections retain that same status and observation; ordinary `edit` keeps
its own declared status semantics. Original results without recorded endpoints
are not reconstructed from request text or current filesystem contents.

Conversation artifact text and each immutable diff side use one fatal streaming
UTF-8 decoder for the complete logical read, including its final flush. Explicit
`text/csv` and `text/tab-separated-values` resources use the existing Table renderer for local search, sorting
and pagination. The first record supplies column labels; positional identities
preserve duplicate labels and fields beyond the header. The D3 row parser keeps
cell values as strings, with current-language labels for unnamed columns.
Exact decimal text sorting is presentation-only; the comparator orders signs,
normalized significant digits and arbitrary-size integer exponent offsets
without expanding powers or overflowing a decimal library's numeric range.
Equal numeric values retain source order, including signed zero and equivalent
scientific notation. Displayed cells keep their original strings. Other text
sorts through the current-language collator.
Copy and download use the original decoded delimited text and filename rather than regenerating
data from the table. This is a view of canonical resource bytes, not a new
interactive-artifact publication or an extension-based renderer inference. Literal
U+FEFF bytes are retained as content rather than removed as a decoding signature.
The JSON tree projection accepts one leading U+FEFF as an original UTF-8
signature before its single strict JSON source-tree parse. Comments, trailing
commas and incomplete values report SyntaxError with the parser diagnostic and
the original UTF-16 position. Authored keys and string values, including literal
U+FEFF, retain their values. This format projection does not change the accepted source
text, byte identity or original copy/download, and does not affect JSON Lines.
The shared read-only attachment, file-preview and ZIP-member text reader also
offers Source and Tree views for an explicit application/json media essence.
Source remains the initial view; Tree uses this same source-span parser and
searchable tree renderer. Its local format-error boundary keeps the view switch,
original Source and raw download available. Tree search and branch state use
the accepted resource reading identity; returning to Source restores the
existing editor reading position. Inline file previews embed the tree body in
their existing artifact frame, with one original-file copy/download authority.
The shared artifact download Blob encodes its given text exactly; MIME type does
not add a BOM or any other content. An explicitly authored signature remains part
of the source, including for generated CSV exports.
Range, byte integrity and original connection/directory receipts remain the same
reader contract. Direct Task resource download passes its original authority and
cancellation signal through that reader before the current action accepts bytes.
The shared MIME utility identifies explicitly declared CSV and TSV. The
`delimited-text-table` service owns positional D3 row parsing and exact
decimal comparison.
Project and source text reads and committed saves retain that media type.
The file workbench opens a nonempty delimited document in Table view unless
the target specifies a source range. Its Source editor owns the draft, undo
history and save operation. Find and line navigation return to Source.
The embedded table reads that same draft. Its filter, sorting and pagination
do not change the downloaded document. Before rectangular expansion, this
automatic preview enforces the shared interactive table limits on columns
and logical data rows. An over-limit document keeps its complete Source
view and an explanation in the selected language.
The original-file artifact's Table view renders the shared table body within its
existing file frame. That outer frame owns the title, copy, original download and
workspace actions. Standalone tables and preview hosts without that file frame
retain the complete table frame; all views use the same table model and controls.
Table cells retain visible whitespace and line breaks, wrapping long values
within the shared bounded column width rather than truncating their contents.
The shared table takes its content width, filling at least its container; wider
column sets scroll inside the existing table reader instead of compressing short
values into character-by-character lines. The same layout serves inline,
expanded and original-file table views.
The existing table scroll owner is a named native reading region with its own
keyboard focus and visible focus boundary. Its accessible name combines the
original table title with the current interface language's reading-area label.
Native scrolling keys remain browser-owned; Tab continues to the existing sort
controls, and the same region serves native and embedded original-file tables.
Shared read-only text attachment and file previews offer Source/Table views for those same explicit
types; opening or replacing the accepted source starts in Source view, preserving
raw-text navigation and retry focus. Their Table exports use the accepted original
Blob URL and filename, retaining original bytes/encoding and the complete source
while filtering or sorting. Extensions and content do not infer the delimiter.
Each accepted text content also retires its Source editor's native selection,
scroll snapshot and wrapping mode under its existing readingKey and captured API
authority, sharing the existing 200-code-reader memory bound with CodeArtifact.
Source/Table changes retire and recreate that view with the same decoded document;
native initial state therefore returns the reader to the current original lines.
This keeps one bounded reader owner without retaining a second document or undo
history. A newly accepted content still starts in Source and its own identity;
Table filtering, ordering and pagination retain their separate existing contract.
Attachment dialogs, inline text and archive members use this same text preview,
including archive identity plus member index where supplied as the readingKey.
In an expanded File workspace, the Source body uses a vertical flex container:
the optional Source/Table control and navigation toolbar take their natural
height, and the existing CodeEditor flex owner receives the remaining space.
The layout supports both two-child plain text and three-child delimited Source
views without assigning the toolbar an expanding grid track or clipping the
editor into an implicit row. Table mode retains its shared table layout.
The pure `services/mcp-app-payload.ts` owns MCP App policy serialization and
bounded download-byte decoding. The renderer and service contracts import that
same implementation; DOM materialization remains in the browser renderer.
The shared MCP event-stream owner reconnects after transport failure and replays
its actual connection boundary to late consumers. Each connection refreshes the
exact persisted lifecycle; monotonic `timeUpdated` prevents stale reads from
replacing a newer result. Directory/session ownership isolates shared streams.

Terminal `declaredOutputs` contains published file resources. Resource-free
engine records remain in the exact catalog `entries` as inspectable evidence;
they do not count as usable delivery files. Resource cards offer direct download
and the existing content preview. Right Dock Deliverables derives its single
inventory from the same accepted current conversation projection, including
message-owned interactive artifacts. Environment Information exposes a counted
shortcut to that same panel. The separate TaskBoard Goals panel shows Delivery
Slice facts. Ordinary Chat/Work and Mission deliveries never require a synthetic Task.
Both inventory entries open the same exact resources without another registry or
publication protocol. Referencing a delivery in chat reads the selected snapshot
or the published interactive artifact. A document uses the original attachment
available to the preview. The composer must still belong to the original
selection when the read completes. Resource-free summaries retain their actual
records, provider errors and stopped outcome. A settled summary with
no resources, records or provider errors adds no file card to the original
assistant reply; the actual narrative remains its message projection.
Meaningful summaries report actual download availability without inferring
a required document.

When a Task requests a conversational answer, the Orchestrator emits that
requested content directly in its natural assistant Message and finishes
normally without calling any terminal lifecycle Tool. Selected worker
Messages remain evidence; the panel renders each real participant's
content through its existing projection. File resources and external-action
deliveries retain their existing contracts.

Project metadata is scoped by its exact directory and latest request. The panel
refreshes on opening/scope changes and exposes loading, error and disconnected
states. Repository file counts and branch/unborn/detached identity come from
`GET /vcs`; Task change counts appear only with real Task change groups and an
explicit Task label. Unsupported GitHub CLI status is not fabricated. Client
startup only observes Git state. The `initGit` preference defaults off and only
offers a confirmation on explicit directory opening; initialization remains an
operator action. A non-Git identity mutation with an active project prompt owner
returns `OwnedPromptControllersError` before disk mutation. Existing Git access
remains idempotent.

An explicit initialization captures the current API authority, selection epoch
and directory. Its accepted POST remains successful even if a later view refresh
or notification fails. Only that original selection may clear/reload its
projection or open the queued result dialog; successor and same-directory ABA
selections retain their own state. Physical prompt ownership includes legitimate
standby and is independent of the visible idle status.

Unarchived independent Chat/Work rows offer an explicit stop action for both
active generation and idle background activity. Idle does not assert physical
ownership; its action calls the same public Session abort after confirmation,
preserving messages and allowing a later user message to continue. Confirmation
and return focus belong to the captured API authority, Session kind, ID and
directory. Task/Mission and terminal rows retain their domain stop rules.
An anonymous-conversion `OwnedPromptControllersError` has a localized explanation
directing the operator to stop related conversations from their row menus before
retrying. Technical details remain available. Conversion does not stop work
implicitly and retains its physical-ownership guard.

> Current sources: `packages/opencorvus/src/engine/model.ts`,
> `packages/opencorvus/src/workbench/board.ts`,
> `packages/overlay/src/store/board.ts`,
> `packages/overlay/src/components/Board.tsx`, and
> `packages/overlay/src/services/tree-writer.ts`.

The Overlay presents durable Task, Delivery Slice, Session, message, Artifact, and review
evidence. It does not project a host workflow, scheduler stage list, or
step/phase execution tree.

Backend reachability and selected live-event-stream reachability are independent visible
facts. The connection monitor owns the backend health signal; the Server-Sent Events (SSE)
manager owns stream liveness. `ConnectionBanner` may combine their placement but must label
the failing boundary exactly: an unreachable backend is never described merely as a stream
that is still connecting, while an online backend with a missing stream is explicitly a
stream reconnect condition. The SSE owner also publishes whether the selected source currently
expects such a stream, so an empty New Chat cannot manufacture a reconnect warning.

Replacing a selected stream retires its old handle, timers and generation without
publishing a stopped subscription. Task, Chat and Mission retries remain in their
connecting/reconnecting state until the replacement actually opens. Only explicit
`stopSSE` publishes idle. This keeps the notice grace period tied to the sustained
interruption rather than resetting it on every retry; source/authority retirement
still invalidates old callbacks before closing their handles.

Browser and Tauri streams reserve and upgrade the same WebSocket endpoint under
the applied public service base, including its deployment prefix. The reservation
target names the logical route and its query as dispatched inside that service.
The transport builds that target from the caller's request, retaining the
directory and stream-instance identity. The public request URL in lifecycle
diagnostics includes the prefix.

The sidebar badge and banner use one stateless presentation of those observations.
A restored selected stream with backend health still unconfirmed is Connecting,
with an explicit live-updates-connected message; it is neither an Online claim
nor an unreachable-backend warning. An online backend with an established stream
reconnecting likewise presents Connecting and identifies live updates as the
remaining boundary. Ordinary initial stream setup retains its loading contract.
The banner's data-status uses the same online/connecting/offline vocabulary as
the existing color styles; its data-problem names the observed boundary. An
already visible notice changes text and tone as recovery progresses without
closing and starting another grace period. Initial grace and complete recovery
cleanup retain their original owners. This presentation changes no health signal,
stream state, workspace recovery, send admission or configuration-write condition.
When the connection banner clears while one of its actions still holds focus,
it returns focus to the visible control that last led into the banner. Focus
already moved elsewhere stays there.

The banner's configuration action opens the canonical Network settings section,
where the existing server URL and authentication form are immediately available.
The retry action keeps the current page and workspace mounted. Backend and health
problems trigger the existing connection monitor. A selected stream problem runs
the retry already scheduled for the current source and its recovery cursor.
Navigation retains the configured API address; the saved settings and connection
owner continue to control recovery.

The sidebar's online status shows the explicit port of the applied endpoint
alongside the localized status. The diagnostic description uses that same text
and appends the existing process identifier when available. The status is
readable in the sidebar and leaves its keyboard navigation order intact.

Network keeps the server URL, username and password in the mounted editor's
local draft. Typing and unrelated preference saves retain the applied connection;
explicit departure disposes that unsaved editor normally. The connection fields
submit one native form through Enter or the Save button. During the save the
fields are read-only so the keyboard focus can stay in the editor. The existing
connection validator supplies the localized feedback. Connection Save uses
the single preference transaction defined in [05-config](05-config.md) to publish
those three fields only after persistence is confirmed. The confirmed connection
owner applies them through the sole API configure primitive; main synchronizes
the current derived directory. Persistence failure retains the draft and the
applied connection; activation failure is labelled as a saved fact that could
not be applied. Closing the editor can retire its feedback and optional refresh,
but cannot suppress the transaction's confirmed connection publication.

A different manually saved endpoint admits a workspace departure before writing
preferences. The existing file decision owner reserves its exact target and draft
revision through persistence; keyboard edits, Save/Reload and affected Explorer
mutations honor that same reservation. Cancel retains the current workspace.
Discard closes only after acknowledgement; a confirmed A file Save remains a
real saved baseline if the later preference write fails. CodeMirror reconfigures
its existing editable/read-only Compartment when that owner changes, preserving
the mounted editor, selection and history.

Successful departure clears the old selected source, project/ledger projections,
source-bound image popup, attachments, quotation/submission identities and model
projection. Canonical mention ranges use the existing parser/removal semantics.
The sole composer record writer updates a temporary parsed preparation before
each real record mutation; confirmed commit performs no parse and retains the
latest ordinary prose through the existing global launcher draft key. A concise
localized notice accompanies actual reference removal. Credentials-only and
confirmed owned native rotation preserve the workspace/dirty file, retire old
async owners and rehydrate the selected view under the exact new API token.
Late receipts remain truthful and cannot restore old quotation, retry IDs or
loading/finally state into the new view.

Connection address admission belongs to the shared operational base parser,
not HTML input validity or an online probe. HTTP(S) bases retain their hostname,
IPv6 and optional encoded path prefix; base query, fragment and embedded
credentials yield the explicit local ServerBaseUrlError contract. An offline
valid base is still a saveable intent. Structurally readable historical invalid
addresses remain visible after hydration so the same Network editor can correct
them, while request/resource construction reports the local error instead of
silently selecting a different authority. The existing failure callback restores
confirmed preference state after rejected admission. Explicit empty usernames
remain empty across cold load and subsequent saves; password/header semantics
stay with the existing authentication fields. These local errors do not invent
a server response status or request ID.
The Connection settings group retains the original current failure and projects
its summary in the active interface language. Its private typed ServerBaseUrlError
reason mapping supplies corrective address guidance; it does not parse the input
again or match technical message text. A typed address validation failure marks
the URL field invalid and associates it with the existing visible summary.
A valid but unreachable address keeps its ordinary field state. Unknown failures
describe an incomplete connection update because settlement can fail before or
after persistence.
SettingsActivationError keeps its distinct saved-but-not-applied fact. The same
Feedback details retain the original diagnostic through the existing formatter;
its stable content owner survives an in-place language change. Input editing and
the existing save generation retire feedback through their original lifecycle.
After persistence and activation, a failed health check shows a separate
localized in-form receipt: settings were saved, but the address did not pass
the check. The existing probe reports its original cause for the current API
authority; the form keeps it under the Save generation for diagnostic Details.
A recovered or replaced connection retires this receipt. A current healthy
probe still leads to the existing workspace refresh and ordinary Saved result.
The Save button stays focusable while busy, with the existing submission guard
admitting one Save at a time.

The separate Proxy section uses the current project directory that owns the
existing config writes. It names that project and shows a short parent path
before the operator edits any field. The shared settings scope disclosure
exposes the full directory. When no project is active, the section offers the
existing workspace folder selection; client
connection settings remain available. Confirmation stays on Network and focuses
the selected project's scope disclosure when focus still belongs to the action.
Cancellation returns focus to the folder button under the same rule. Network
and MCP use the same settings action and existing workspace directory validation.
The Proxy editor waits for project selection and accepted configuration. An
unavailable configuration uses the existing project reader for an explicit
retry, and keeps the original read diagnostic in Details.
Clearing a project proxy can leave an inherited proxy in the accepted effective
configuration. The same mutation response supplies the existing field projection
and a distinct localized receipt for that outcome. The receipt remains until
the operator edits the draft, starts another operation, or leaves the scope.
The proxy form adopts the confirmed configuration when there is no newer
authored draft. If the operator edits during a write, the accepted configuration
still updates independently, the newer draft stays in the form, and the receipt
distinguishes the committed values from the unsaved edits. Save stays focusable
while busy; all three proxy actions use the same busy admission.

## Current Surface Ownership

Work Ledger Mission rows project their current canonical `missionRecord.outcome`
kind as required nullable `outcome: accepted | blocked | null`. Header and sidebar
use the same WorkOutcomeBadge mapping: an accepted Mission is completed and a
blocked Mission retains its distinct blocked result. Child Task totals or idle
activity never establish Mission acceptance. The existing Mission outcome reader
retires stale results when authoritative input or child occurrences change.
Physical activity remains independent; a settled Mission result replaces the
redundant idle header label, while current activity keeps its original meaning.
Task terminal badges and Chat/Work activity retain their existing contracts.
Headers retain the full outcome label. Compact sidebar rows show the same
outcome through an icon badge with its complete accessible name and title,
preserving title space while retaining the result identity.

Work Ledger offers a project archive for a Task or Mission with a project
directory on both desktop and web. The selected row supplies the directory
and identity for the archive of current project files and execution records.
The browser can confirm download initiation. Desktop confirms a save only
after the host writes the file. Canceling the save leaves the action available
for another attempt. The existing action error surface handles failures.

Goal controller messages retain their real `goal-controller` author and complete
original body in backend storage and conversation exports. Message-panel views
(Main Conversation, Side Chat, Subagent Transcript, and in-conversation search)
omit `goal-controller` cards via the shared `isGoalControllerMessage` predicate
so automatic continuation turns do not clutter the transcript, while the
Composer's Continuous Goal control pill remains the operator's goal surface.
Human messages and model results retain their existing presentation and
expansion rules.

Conversation segments retain execution metadata from every real assistant
Message in the same Session, participant and exact parent-input occurrence.
Messages without displayable body contribute their original completion, model
and usage facts to the existing visible segment; they do not create an empty
message row or body boundary. A leading metadata-only message joins that
occurrence's first visible segment. Card identity and body order remain based on
displayable messages, while elapsed time spans the retained actual messages and
uses the same selected settlement as terminal status. Live updates, reconnect,
tail/history merge and cold hydration share this projection and per-message
usage ownership.

| Surface          | Source                                                                                   | Responsibility                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work Ledger      | global task summaries                                                                    | Select projects, Missions, tasks, Chat conversations, and Work conversations.                                                                                                                                                                                                                                                                                                   |
| Conversation     | conversation view plus live protocol events                                              | Render exact user, projected-agent, tool, interaction, and review messages in `orderKey` order.                                                                                                                                                                                                                                                                                 |
| Agent progress   | conversation agent-session projection plus its bounded persisted activity facts          | Replace each child session's repeated top-level message rows with one ordered, scrollable progress card in the Conversation grid. Identity, lifecycle, input preview, and Text/Tool/Patch/File/error activity share one canonical session record, so transcript-window truncation cannot empty the card. The card opens that exact session's full transcript in the Right Dock. |
| Agent transcript | conversation-agent projection plus the task/session route for the selected child session | Render one programmatic `Squad agents` Right Dock tab. Its inner primitive-owned Agent selector lists the canonical child sessions, while the selected session alone loads and renders its complete canonical transcript. The tab is not a user-addable tool and does not copy messages into local UI state.                                                                    |
| Requirements     | `TaskBoard.requirements`                                                                 | Show each structured requirement and the current Delivery Slice revisions that claim it.                                                                                                                                                                                                                                                                                        |
| Architect data   | `TaskBoard.architect`                                                                    | Preserve the active solution and contract graph for canonical task evidence without mounting a Right Dock panel or frontend launcher.                                                                                                                                                                                                                                           |
| Goals            | `TaskBoard.goals`                                                                        | Show each current Delivery Slice revision with its activity, evidence, review associations, and contributions.                                                                                                                                                                                                                                                                  |
| Review evidence  | domain review artifacts, Host observations, and exact Orchestrator completion refs       | Show exact review/observation facts and changed-file navigation. A verdict is shown only when an Orchestrator-owned durable fact explicitly records it.                                                                                                                                                                                                                         |
| Terminal         | project-scoped terminal profiles plus `/pty` lifecycle and output stream                 | Render interactive shell sessions in the Right Dock without creating a second process, directory, or output source.                                                                                                                                                                                                                                                             |
| Mailbox          | global registered-project `protocol_event` projection                                    | Group durable squad activity reports, notifications, and canonical system notifications by owning project directory; Goal facts remain a Board read projection, while Task lifecycle events remain durable protocol facts.                                                                                                                                                      |
| Activity panels  | task- or project-scoped APIs                                                             | Explorer, diff, preview, screenshots, Mailbox, and extension surfaces.                                                                                                                                                                                                                                                                                                          |

Requirements and Goals are independent Right Dock panels that read one
`boardStore.board` projection. They do not keep local copies of task scope data.
They use the existing selected Task identity for their context: without a Task,
the shared shell explains how to open one and distinguishes these records from
Continuous goal in the conversation. A Session's linked Task identifier does
not turn its Session board into a TaskBoard. An empty requirement projection
uses neutral text about what can be displayed after a matching Task Board has
been accepted; it never implies that analysis is running. Both panels use the
same task selection progress and failure facts. A failed initial load exposes
the existing Task retry and the original diagnostic. A refresh can keep showing
the currently accepted Task Board. Structured lists and acceptance facts retain
their original data projection, and Main keeps ownership of Task selection
progress and failures.
An expanded requirement and its chat reference carry the declared acceptance
criteria and non-goals from the same RequirementSet as its description.
Map claiming revision IDs to the selected board's Delivery Slice labels and
titles. These criteria describe the work independently of any review judgment.
The same Board may retain Architect facts, but the production Right Dock
catalog, Environment shortcuts, workbench panel domain, and mounted view set do
not project an Architecture page.

Review change groups identify their exact modifying agent and dispatch lineage.
Persisted changes cite the exact Session and Slice revision subjects through
their Artifact locators; live Tool/Patch changes retain their owning Card Tree
`agentID`. A Slice revision is evidence subject metadata, never an execution or
diff-loading owner.

The desktop Review workspace keeps one canonical split surface. The selected
text diff owns the remaining leading width and one bounded two-axis native
scrollport with visible theme-painted scrollbar geometry. The trailing file
pane keeps the canonical searchable change inventory and its own vertical list
scrollport. Status filters wrap within that file pane; the non-text control and
visible/total record status share the wrapping summary row described above.
Selection and filtering continue to drive the same `DiffPreviewPanel`;
there is no alternate Review renderer or copied diff source.

Review empty-state copy comes from the existing selected board source, rather
than a host-supplied Task boolean. With a conversation or Task selected, it states
that there are no recorded file changes yet; without a source, it guides the
operator to open a conversation or Task. The shared inventory receives the
localized message. Loading, unresolved records, errors and retries retain their
existing owners and presentation conditions.

The exact change-group collection rendered by a Review inventory is also that
inventory's diff-resolution authority. Live Card Tree Tool/Patch groups keep
their complete text bodies in this collection, while persisted Build-observation
groups may hydrate object bodies through their Artifact locator. The preview
must not discard the selected collection and reconstruct a persisted-only view;
an explicit live collection is also sufficient resolution scope for an ordinary
Chat without a Task identity. Standalone Task diff views without an inventory
require Task scope and use the canonical current persisted collection directly.

Copy patch and Ask AI share the selected comparison's export in `reviewPatch`.
The conversation bridge frames that patch within the existing excerpt budget.
For a recorded Tool move, `previousPath` and `openPath` identify the source and
destination relative to the owning project. The export uses Git rename headers
even for a move with unchanged content. The combined `file` label is for display.
An original Git patch stays authoritative for hunk staging.
Review line comments on a recorded move carry both project-relative paths.
Only the selected side owns the line number and excerpt language. The original
path is historical text. The destination is a file reference, with a line
anchor only for a comment on the modified side.

The Agent transcript panel is opened only from a child-session progress card.
Every child session for the selected source is aggregated under one top-level
`Squad agents` Dock tab. Its list/detail navigation and shared SelectControl
read the canonical conversation-agent projection. Progress-card, list and
selector actions write the same selected `sessionID`. Task conversations load the
exact `/task/:taskID/conversation/session/:sessionID` view; standalone Chats
load the selected `/session/:sessionID/conversation` view. The main progress
card tree's global visible revision never participates in this request
identity. Live reload follows only the selected canonical Agent record's
persisted transcript revision, so unrelated Sessions, TODO progress, scrolling,
and message-part deltas cannot redownload the complete selected transcript.
The main progress grid, inner Agent selector, and Right Dock transcript remain
presentations of one backend session/message stream rather than parallel
frontend Agent lists or message stores.

The continuous Agent transcript header uses the selected execution's canonical
activity status. Historical assistant failures belong to their original Message,
including failures with no body Parts. The child projection derives message-bound
failure metadata from `Message.info.error`; CardParts presents it at that message
boundary through the same error block used by ordinary Chat bubbles. Details and
copy actions retain their Message identity across transcript refreshes. A prior
failure never substitutes for the latest execution status or moves to the end of
the complete transcript. This metadata is a view projection, not a persisted Part
or a second error store.

ConversationCard owns its bubble/card branch through a non-keyed boolean
condition. A new selected-child transcript projection updates the mounted
renderer through reactive props; object replacement is not a reason to
recreate the entire bubble and its streaming Markdown controllers.

The selected-child resource and its presentation share the resource's single
storage signal. A failed refresh keeps an accepted transcript readable only
while its complete target key still matches. The resource's actual error is
shown beside that content with an explicit retry action; initial load failures
show the same error without an indefinite loading placeholder. Reading the
stored value does not rethrow a fetch failure into unrelated reactive work.
Target changes retain the existing keyed retirement and request ownership.
Full fetch diagnostics remain in a bounded, keyboard-focusable reading region,
so expanding an error preserves space for the loaded transcript and Sources.

The selected Agent transcript uses the existing transcript-run gap token at
the medium spacing tier. That scoped token controls adjacent message margins
and quotation-to-tool spacing; the message border and padding still preserve
the visible boundary. Source groups keep their own count, label, margin and
chronological placement. Main and Side Chat retain their existing gap defaults.

Tool presentation uses the single exact-ID name/icon registry in `utils/tool`.
Compact operations, inline chips, raw Tool card titles, session dialogs and
derived member activity use localized action names; authored titles and unknown
extension IDs retain their identity. The raw Tool ID remains available on the
name and in expanded input headings. Original arguments, results, status and
failure facts continue to use the canonical Tool record. Continuous Goal names
match their actual create/get/update-first Tool declarations. A completed read
uses its validated producer-owned readType to distinguish directory name/icon
from file reading; request paths do not establish the resource type.
Projected default and package MCP results expose their producer-owned canonical
reference as a bounded Tool identity in both full and deferred transport. The
exact invocation records that same immutable binding as durable Tool progress
after its request exists. Running and failed reads, including reopened history,
use the current progress/outcome projection; completed results use their outcome.
The shared presentation reads that reference for a localized MCP action label;
compiled Provider names and complete results remain in the original disclosure.
A record without that identity keeps its actual wire name rather than guessing
from the compiled alias. This does not add identity to input drafts or executions
whose producer has not recorded it, or change persisted historical Parts.
MCP execution results use the strict producer-owned `mcp_tool_result.is_error`
fact shared by materialization, transport and presentation. A completed protocol
call with that fact set to true displays an error in tool headers, chips and
operation counts. Deferred transport retains the same small fact before optional
metadata, within the existing state budget. Result bodies still follow the actual
call lifecycle, retaining complete output, attachments and browser evidence;
execution errors do not fabricate a ToolFailureCause or change Task/Mission state.
The native `browser_act` and `computer_act` producers return a completed
receipt even when the batch stops partway through. Their boolean
`metadata.ok` determines execution success. An explicit failed step identifies
the zero-based index and code. Browser cancellation, human takeover and
desktop control revocation count as cancellations. Other failed batches
count as errors in both the operation group and session diagnostics. The
bounded conversation identity carries these facts when the body is deferred.
Headers localize the operation and display step numbers starting at one.
Browser and desktop headers name the surface. While an action batch runs,
the count describes the request. On success only the native receipt supplies
the completed count. An unsuccessful readback or a partial window observation
is disclosed separately from execution success, including deferred results.
Input details retain the protocol name and the original arguments.
The original result, successful prefix and attachments stay readable.
Desktop window observation headers report the actual number of nodes visited
when supplied by the driver. Truncated, incomplete or degraded window reads
are marked as partial, including readbacks after successful actions. The
bounded identity preserves this distinction when the tool body is deferred.
The traversal count describes the walk before filtering, independent of the
requested budget and the number of controls shown.
Question summaries localize the actual request's question count and retain an
explicit expired outcome from its result metadata. Completed patch summaries
identify the original target path for one file, or the distinct recorded target
count for multiple files. The shared transport protocol derives finite identity
facts from the original questions or distinct patch targets before large bodies
are bounded. That projection has priority within the existing metadata budget;
full and deferred records use the same question count, answered/expired outcome
and target count. One target retains its exact path when it fits the identity
budget. These summaries never parse producer titles or patch text,
and expanded input, original output and comparisons keep their authored contents.
Task-management summaries translate the exact canonical action into an operation,
distinguishing delivery-goal edits from continuous goals. They do not certify
business completion from a Tool's completed state. Memory summaries derive all
eight operations from the original input action, distinguishing historical
project-owner evidence reads by their recovery occurrence. Write/search/read/delete
retain the authored title, query or file identity. These neutral operation labels
follow the current locale without rewriting stored producer titles or parsing
English result text; execution status and complete original results remain in
their existing disclosures. Artifact selection retains the
original purpose; completed publication uses the producer's artifact type, and
completed file snapshots use the producer's actual resource count. Request-time
publication retains its requested artifact type. The bounded input/metadata
contract preserves these original scalar fields within its existing budgets.
These summaries do not parse program-generated English titles or result bodies;
the original Tool input, title, result and failure remain available in disclosure.
Dispatch-collection summaries distinguish requested dispatches from returned
dispatch results. Pending/running requests use their declared dispatch-array
count and retain the returned-result ratio from their canonical collection
checkpoint; completed collections use the producer's frontier size. This result count
does not certify worker completion or success: accepted and other typed outcomes
remain in the original result and member lifecycle remains independently visible.
The summary never parses the internal frontier title or treats completed_count
as a count of successful workers.
Expanded Tool details expose a localized retry action when the retained Part read
fails. The action refetches the same resource and immutable Part identity; it
does not execute the Tool again or require closing the enclosing operation group.
Loading uses the existing resource state, and complete original diagnostics stay
available under the shared Feedback disclosure.
Tool identities, expanded comparisons, deferred Part reads and session dialogs
share the selected conversation's project directory: the frozen Task directory
for Tasks and the admitted selected Session directory for ordinary conversations.
They do not derive file identity from the mutable workspace cwd or an absent Task.
When bounded transport omits all file observations, the conversation footer
describes the retained edits as ready to load. Opening Review reads the canonical
Tool Parts through the existing immutable-state reader, then applies the same
file-change reducer to the original comparisons. Its resource key includes the
selected conversation, directory, server authority revision and recorded change
revision. Loading and retryable failures are visible; another target's resolved
groups never appear in the current review. The collapsed transcript continues to
respect its existing first-paint budget.
Default code-block captions and display-size notices follow the interface
language; explicit code language identifiers and original Tool output retain
their recorded contents.
Registry entries use the declared Tool IDs and share the same normalization at
registration and lookup. Routine Task/Mission coordination, Artifact catalog
operations and child-Task evidence use this same presentation owner. Labels
describe the operation rather than infer its outcome: Artifact publication saves
work evidence, selection records a semantic source, and checklist management
covers reading and writing. A saved interactive artifact keeps its authored title.
When an execution run
contains multiple operations, its complete Sources group occupies a separate
row: the latest operation must not appear paired with the first Source. Single
operations retain the compact layout and all Sources retain their chronology.

Both the main Conversation and selected Agent transcript use the same explicit
content-change follow controller. A canonical transcript revision and the
controller's native `ResizeObserver` over the scrollport and ordinary direct
content boxes schedule the same bounded bottom pin. The main virtual window
reports Virtua's measured height to this controller through the existing
frame scheduler. It opts out of redundant parent observation because Virtua
writes that height while delivering child resize notifications.
For ordinary content, the observer covers descendant Markdown,
code, media, and disclosure layout that settles after the data notification.
Observing the scrollport also covers content wrappers using `display: contents`,
whose own zero-size boxes cannot report a changed viewport width.
Browser layout may change `scrollTop` before or after either notification, so
movement alone never releases follow mode. Upward wheel, keyboard, touch, or
an active native-scrollbar gesture owns subsequent upward movement. Once that
movement leaves the existing bottom tolerance, the controller releases follow
mode. Recognized upward movement inside the tolerance preserves its current
input intent instead of consuming it as a return to the bottom. Programmatic
echoes and content-layout rebasing keep their existing discrimination. An
ordinary return to the bottom re-arms follow mode.

ArtifactFrame and MCP App in-app expansion notify this same controller before
showing the original element as a page-owned popover. The application window and
browser viewport retain their size. The actual open workspace owns its reading
input; covered ancestor and sibling scrollports retain their existing restore
position and follow state. Native media fullscreen remains observable when the
user explicitly invokes the media control.

On return from explicit media fullscreen, the same scroll writer waits for the native document viewport to
return to its pre-request dimensions, then restores the retained position after
stable layout, accepting the available end when fullscreen interaction shortened
the content. The existing ResizeObserver observes the document root as well as
the scrollport; a temporarily stable full-height viewport cannot settle a return
against its temporary scroll limit. In-app expansion retains the inline card's
height and restores the existing reader after the popover closes. Fresh visible input can take over a changed
viewport. Following readers return to the bottom. Native focus restoration cannot
cancel this return; fresh visible reading input can take over. Main, selected
Agent and Side Chat capture their existing source-owned reading records only
from visible, settled scrollports. Main history loading and width restoration
observe the same ownership. Disposal retires the document subscription and queued
work with the existing controller/source lifetime; no separate artifact bookmark,
renderer copy, or close-button scroll writer owns the return.

The main virtual Conversation uses the same explicit four-card pixel render
buffer while following output and reading history. Focusing an inline transcript
control releases follow without changing the render range policy between pointer
down and up. At the live edge, opening a modal image preview and returning
focus to its trigger preserve active follow. A paused reader stays paused.
When an inline reply or a composer stop succeeds at the live edge, the
original transcript controller resumes following the result. Scrolling or
changing the selected source while the request is pending cancels that
intent. Main and Side Chat each own their reading position.
Before submitting an inline answer or permission decision, Side Chat captures
its current selection and composer owner. A resolved card can disappear before
the reply returns. Focus can return to that side composer only while the same
selection is current and the operator has not moved focus elsewhere.
While Side Chat is visible, the main conversation defers its automatic
question and permission dialogs so that both columns keep their inline
controls available. Leaving Side Chat restores the oldest eligible pending
dialog with its existing draft and dismissal state.
The main list maps its four-card pixel buffer on each side of the viewport
to item indexes using Virtua's measured geometry on scroll and layout changes.
These indexes join the existing focus and history pins in keepMounted.
Virtua owns the visible range with its directional extra buffer disabled.
Changing scroll direction or viewport height therefore keeps nearby readers
mounted across scrolling and idle frames. Session, Task and Mission share this
policy and the existing follow controller remains the sole scroll writer.
An assistant message ending in `tool-calls` completes a step. Its timestamp
alone cannot settle the input or fold the live transcript. An actual error,
cancellation or terminal lifecycle event still settles the owning occurrence,
including a committed park or handoff. Each displayed group uses its first
message run's stable key so folding earlier steps preserves an open reader.

Agent list/detail visibility is local presentation state; it does not own
Session identity. Returning to the list or choosing another Session is an
explicit user action. List rows remain keyed by canonical `sessionID`, while
live record fields update their existing presentation. Selection/status updates
do not scroll an ancestor or remount a continuously selected transcript.
The transcript follow controller remains the sole vertical scroll writer.

Main child-progress cards preview the latest four projected activity items and
size to that content; the full child history remains in the selected Agent transcript. They
do not own a nested scrollport or automatic scroll writer. Current-source child
activity changes notify the outer Conversation follow controller, including
updates to an existing child. Native wheel movement over a card belongs to the
outer transcript. Manual history navigation keeps the existing follow/pause
contract, and full child history remains in the selected Agent transcript.

Compact text activity interprets the complete original Part with the shared
Marked text projector before applying its 360-character transport bound. The
card applies only its existing 180-character presentation bound to that readable
text. A long Markdown destination therefore cannot become a cut raw link in a
completed activity summary, and code symbols are not parsed a second time.
Persisted MessageStore reads, complete history, live Parts and complete-value
text deltas use this same projector. Original Messages, Parts, export text and
resource identities remain unchanged. Conversation search and release-note list
previews import the same utility; they retain their own existing options and
rendering owners. Truly incomplete streaming Markdown retains its actual syntax.

Compact child activity and full Source Parts preserve the same canonical
sourceId, URL, native file path and document media/filename descriptors without
text truncation or whitespace rewriting. Only presentation titles remain bounded
in the shared transport projector; item-count and ordinary text/Tool bounds stay
unchanged. Full Source rendering/navigation still uses the current transcript
owner, and compact data qualification does not imply a live long-URL UI pass.

Expanded Source controls retain identity by the canonical tuple of type,
sessionID, messageID and sourceId. Reprojecting the same citation updates its
current payload and ordinal without retiring its focused link or Tooltip owner.
Actual source removal, owner changes and disclosure collapse retire that control
through the shared keyed primitive; no focus restoration or shadow source store
owns the interaction.

Conversation find results resolve a source hit by its existing Message/sourceId
in the same validated snapshot. The Source presenter supplies its same title,
location/range and icon beside the matched excerpt; option text also retains that
source label. These are read-only parts of the existing option, without nested
links or another query, identity cache or label policy. Ordinary message previews,
one result per Message, matching order and the original source-location action
remain owned by the existing search and navigation paths.
Find results retain both the validated Message role and original author. User
inputs use the conversation bubble's localized author label, and assistant
results display their exact recorded author. The same label supplies the result
text for keyboard announcements.
Phrase matching and excerpts use the same whitespace-collapsed display text.
A match contained in a single Source part opens that source. A phrase
spanning parts opens the owning Message with the full phrase in its excerpt.
Message and Source content retain their stored text.

Conversation navigation uses one mounted-card resolver in the main and member
surfaces. Ordinary and aggregated presentation runs expose the same complete
message-ID collection, derived from their original run and part identities;
aggregation does not assign every part to its first message. A source landing
uses the existing full type/Session/Message/sourceId identity from the validated
snapshot, and its native source group exposes that same identity collection.
The resolver expands that exact group and returns its original source entry.
It does not depend on a single-message DOM wrapper or a bare resource sourceId.
Reading anchors, virtualized card ownership and the existing scroll controllers
retain their current responsibilities.

The main conversation's scroll-to-bottom button occupies the existing trailing
message gutter beside the native scrollbar lane. The gutter reserves the same
local control size and design-language gaps consumed by the button, so narrow
Review layouts also keep it outside transcript hit targets. Leading message
alignment and the existing vertical composer clearance remain unchanged. The
control keeps its original following state, focus, label and scroll action;
there is no pointer forwarding or second scroll owner.

## Shared visual primitives

Settings boolean switches use the existing Kobalte default Root, Control, Input,
and associated Label. A native label cannot wrap a Control that already toggles
the Input, because its forwarded click would toggle a second time. Explicit
input IDs and accessible names belong to the Input; visible captions use the
library Label. Pointer, external-label, and keyboard operation retain the same
single checked-state contract across General, Network, Channel, and Expert Squad
configuration forms.

The existing design-language tokens own geometry, typography and neutral
selection. Persistent titlebar and left navigation use one
`oc-material-glass` primitive. Theme palettes provide its translucent fill and
edge; the body paints the single static ambient background. Readers use the
canonical opaque conversation surface and popups remain opaque. Material has no
live backdrop filter, per-frame script, desktop capture or animation owner.
VS Code Dark retains its own neutral background and the same material contract.

Button, TextField, SelectControl, Tabs, Disclosure and navigation rows own
interactive states. Settings rows/groups and main/agent transcripts consume
these contracts instead of restoring per-page card geometry. Sources retain
their exact identities, indexes and destinations as lightweight links.
SelectControl uses the installed Select.Value owner for current-value identity
and accessible trigger labeling. Its same null renderer supplies the root
placeholder; domain surfaces keep their existing value/option renderers.
SelectControl suppresses duplicate key-selection events through the installed
SelectionManager so translated option refresh cannot become user navigation.
Actual enabled Item activation dismisses the same library-owned popup even when
the selected key is unchanged; selection and modifier behavior stay in the Item.
Enabled Enter/Space activation consumes the browser default before focus can
move into the Composer, while the installed Item still owns the selection.
The Composer reference picker owns Escape as disclosure dismissal in both its
search and Listbox. Its current directives remain selected until an explicit
selection change; clearing the last selected reference remains available.
Shared Listbox items use the installed library's default li/option element;
the library owns keyboard and pointer selection without a competing native
button activation. File changes retain their explicit keyboard/click open
action. The editable reference popover owns scrolling and supplies the Listbox
scrollRef, so keyboard focus scrolls the option into the popup's visible area.
The results use their natural height within that single scroll region.
File comparison groups use the same complete observation identity as the
merge projection. Rendered rows are keyed by selected Task scope, that group
identity and exact recorded path; global list index is position only. Both
ordinary For and virtualized range data consume these stable keys and read
current row data reactively, keeping the same visible row owner across live
evidence updates. A different scope/observation/path or actual removal retires
its owner. Virtual viewport eviction and the 80-row renderer switch still
retire nodes; stable identity does not promise focus through those boundaries.
The Diff reader memo compares the current connection authority revision, Task
scope, normalized target and complete visible group evidence revision using
the existing group revision primitive. Equivalent freshly projected objects
keep one resource request owner; a changed context/target/evidence uses the
original strict resolver and truthful loading/error/incomplete state. This
does not add an alternate content cache, selected-path fallback or a second
HTTP reader/cancellation policy.
An enabled item consumes Enter/Space browser defaults through its direct
listener when that exact item is the event target. Kobalte retains selection
and existing caller key handlers; nested interactive targets keep their own
defaults. This prevents native Space page scrolling without duplicating the
selection algorithm or manually forwarding caller event-handler unions.

Feedback is the shared inline loading/failure/notice primitive for settings,
ledger lists and message submission. Optional diagnostics use the existing
Disclosure and retain complete error text. A failed list retains existing data
with an explicit stale-data notice. Unknown Provider counts are not displayed
as a successful empty catalog. Composer presentation does not change the
existing dispatch boundary or automatically retry a submission.
Each mounted on-demand settings module has one resource using its original
import callback, a Suspense loading notice and a local ErrorBoundary with complete
diagnostics. Retry refetches that same module and resets only its rendered
subtree; rejected imports have no separate sticky Promise cache. Existing props,
navigation and configuration mutation owners remain unchanged, and successful
imports retain native module caching.
Network proxy and desktop-notification descriptions use ordinary current-locale
capability names; persisted scope flags, routing and notification dispatch remain
the existing configuration contracts.
Composer reference catalog problems retain their exact load/search source in
the single scope-keyed snapshot. A successful Squad search settles only its
own problem; full-load failures and typed Skill issues remain visible until
a complete reload resolves them. Both editable reference entry points share
concise Feedback, expandable complete diagnostics and an explicit retry through
the existing coalesced current-scope loader. Feedback has no separate catalog
state and does not retry a submission. Long diagnostics scroll inside the
existing measured mention panel height and bounded reference Popover; they do
not push dismissal controls beyond the clipping boundary. Reference search
precedes feedback in focus order.
The reference popup keeps its query while the same connection, scope and work
type reload. A Market install refreshes the installed and Market results through
their current readers. The temporary busy action stays focusable; after success
it returns keyboard focus to the existing search field if the operator still
owns the original action's focus. An inactive mention does not issue a competing
query or replace the popup's current search.

Home headings, starter actions and the Composer use the same inherited reading
column insets as the transcript. When home projects share a displayed name, the
heading and Mission draft identify the current Project with the shortest
distinguishing directory from the accepted work ledger projection. The current
directory still owns the Composer scope. Home has no separate percentage-width
rule or visible empty transcript scrollbar. The Textarea owns its native, static
placeholder; no separate placeholder text layer, decorative caret or rotation
timer participates in layout. Mention selection still uses the real Composer
reference catalog and remains available through typing and the reference menu.
Dock tabs share one neutral selected treatment across all panel kinds. Their
header shares the Dock's opaque content canvas. Shared empty hints provide
low-specificity typography defaults so each panel can own its content inset
without a late cascade override.

The Missions page separates creation from search/project filters. It defaults
to a wide List grouped in the canonical five-state order; the existing shared
SegmentedControl also offers the five-column Board. Both presentations use the
same lane/card tree, Mission/Task projections, filters and actions. The view is
ephemeral page state, with no separate preference or persistent format. Switching
views resets only the local content scroll while retaining search and project.
List groups share one local scroll region; its status navigation shows filtered
counts, disables empty destinations and scrolls/focuses the corresponding heading
without changing page selection, URL or window scroll. Board lanes retain their
independent scrolling and empty lanes. List shows only groups containing filtered
records; zero counts remain visible in its navigation. List titles and child Task names wrap; request/result
previews are bounded to three lines. Draft controls and blocked-outcome disclosure
remain siblings of the card's primary open action in both views. Cards lead with
the Mission title and retain identity, time, project and execution details.
The page publishes only complete Mission list reads. A failed refresh labels
and retains the last accepted list (including an accepted empty list) in the
current connection scope, with the original diagnostic in shared Feedback.
Replacing the connection scope clears that projection. During explicit Retry,
its action remains focusable; an accepted retry moves focus to the page heading
only if the action still owns focus. Toolbar Refresh retains its own focus.
Mailbox uses the shared Feedback and
neutral navigation selection while retaining unread and attention facts.
Retrying a failed read in the same Mailbox scope keeps the original diagnostic
and the same focusable action. A successful read retires that action and returns
its focus to the current Mailbox search control if focus is still on Retry.
Project choices retain directory identity: Mission board filters and creation
menus show the existing compact parent label with wrapping and the full original
directory in the shared Tooltip. Parent context belongs to the option's accessible
label as well as its visible second line. The selected directory remains visible below
the filter or project field and is associated with its control. Cards retain
parent-directory context; implicit project names use the existing ledger suffix.
Canonical directory values continue to own filtering and creation targets.
Closed creation and board-filter controls retain the same shortest distinct
directory hint when current project names collide. Draft editing shows the
current ledger name with that shared hint and keeps the full directory in its
title; a clipped absolute path does not substitute for the selected identity.
The board offers the existing creation projects alongside directories from its
accepted Mission records. A project with no active Missions remains selectable.
When its last Mission leaves the active board, that project keeps its selected
filter and still supplies the default directory for creation.
Board project choices, creation fields and Mission cards read custom project names
from the existing reactive work-ledger project reader, as the chat home does.
Search covers that current display name and the original directory; a project
rename never changes the filtering or creation target's directory identity.
The board's project filter and cards share the same displayed project context.
For projects with the same displayed name, they use the sidebar's shared shortest
distinguishing directory suffix. Card action names include the project and its
distinguishing path when the project name is shared.
Board search matches all query terms across the current Mission title, identities,
project name and original/normalized path, saved request, result/blocked criteria,
and every child Task's title and request. The existing complete Board projection
owns these fields; the exact project filter still selects the parent Mission's
directory. Card previews prioritize child Tasks by the number of distinct query
terms they supply beyond the parent fields. Different child Tasks can contribute
to the same match. Ties keep their original order, and the preview retains its
three-item limit, original Task records and progress counts.
The localized scope hint is associated with the shared SearchField input through
its optional `ariaDescribedBy` property. Down and Up browse the available
matching card buttons in either Board layout. Escape from those buttons focuses
the search field with its query, project filter, and layout intact. Clearing the
query restores the original Task preview order. The existing filtered-empty
reset owns query and project clearing.
Expert-squad choice rows and their install action retain their natural content
height within the creation list's bounded scroll region. Long squad descriptions
wrap within their own row rather than compressing into adjacent choices.
An explicit board project filter supplies the creation dialog's default project;
the all-projects view retains the current workspace default. Users can change
that selection in the dialog without changing their request draft.
The board filter and creation project field use the shared ComboboxControl's
popup presentation. Users can search the existing complete choices by name,
parent, full directory or implicit-project suffix. Typing and cancelling preserve
the current directory until explicit selection. Kobalte owns input filtering,
selection and keyboard dismissal; empty matches stay visible and localized.
The same primitive retains its inline presentation for the command palette,
conversation search and automation time zones. Popup chrome reuses the shared
selection styles and page-owned portal boundary; no parallel project source is
created.
Live list refreshes can recreate the selected option while an operator types.
ComboboxControl compares the canonical option key and displayed label before
passing a new selection to Kobalte. Equivalent options preserve the active query
and suggestions. A different key, a changed label or a cleared selection still
updates the input, and choices always come from the current list.
An open combobox consumes its first Escape while Kobalte closes suggestions and
restores the selected label. Custom input handlers retain priority; a later
Escape from a closed control can reach its surrounding page. This also applies
to inline time-zone suggestions, which must not close the Settings page.
After a closed control's Escape reaches that owner, its current controlled value
also owns the displayed label. If the owner retains the selection, the label is
projected again after Kobalte's native clear request; an accepted null selection
keeps the existing clear behavior. Value-null command and conversation search
surfaces retain their own query and Escape handlers.
Conversation search reads a page of persisted history for the selected Task
or Session in the current project. The session export reader serves downloads.
Both use the standard read deadline alongside explicit close or selection
cancellation.
Tab moves between the conversation search input and its dialog actions while
preserving the highlight and scroll position of the current result. The results
keep virtual focus through the input, with arrow and page keys for navigation.
Equivalent edits to the query's casing or whitespace preserve the focused match
and list position while the input presents the operator's original text.
Each result preview marks the matched phrase from the search projection,
preserving the original excerpt text and its complete accessible name.
The accepted snapshot projects ordinary Markdown text through the shared Marked
plain-text traversal once, before per-query matching. Tables retain readable
column and row separators, inline/fenced code retains literal symbols, and
links/images retain their original destinations alongside their text. Captured
local-file context, saved-source fields and original failure reasons remain
literal. A message's named file parts contribute their original filenames
as literal text, independently of any later tool citation. A filename match
uses the matching part ID to locate the original file or image in the message.
Each message still has one result. This search does not load attachment contents.
The existing memo replaces this query function with the accepted
snapshot; there is no persistent or parallel raw-text search index. Original
Messages, Parts, source identities, exports and navigation keep their own data.
Refreshing the same conversation keeps the accepted results, focused match and
scroll position visible during the read. The progress status stays active until
the new snapshot is validated and the result count is available. A read failure
retires the results, keeps the typed query and shows a localized Retry action
with the original diagnostic, which remains visible during the retry.
Locating a result can fail independently of that read.
Chat export keeps the conversation title visible. A separate status announces
the read and browser download handoff. An export failure remains inspectable
with its original diagnostic until the next export or conversation change.
The title takes the space remaining after action feedback and controls, up to
its natural inline width.
Conversation diagnostic copy also keeps the original title. Its initiating
conversation selection, connection and action own clipboard handoff and
feedback; a completed read from a retired action cannot affect a later selection.
The header's existing title tooltip displays the complete original title when
the heading is clipped. The heading keeps its full accessible name, and the
tooltip continues to present usage and diagnostic information.
Assistant turns across Chat, Work, Mission, and Expert Squad modes render
directly without per-role header rows or differentiated role avatars; non-user,
non-system agent avatars share one unified neutral agent glyph, elapsed times on
settled multi-step turns surface through the turn-process disclosure, and
activity disclosures use the shared compact row height.
The existing pane layout effect observes settings hydration and zoom so resolved
widths follow the scale that the theme owner has applied.

The compact execution Rail uses shared icon-button density for its pointer
targets and visible resting ticks. It retains stepped proximity and exact-card
navigation. Its only hover/focus detail surface is the shared Kobalte Tooltip,
opening to the right with an eight-pixel gutter and no placement fallback.
The short label preserves the actual Agent/Session identity, a distinguishing
execution-ID suffix for reused Sessions, canonical status and localized start
time. Session and execution suffixes share one exact-identity algorithm; they
remain distinct entity types. Tooltip detail stays viewport-constrained and
does not repeat delegated input. Larger navigation rows scroll within the Rail;
record order, targets, load ownership and historical status remain unchanged.

Dialog scrims share the modal layer; menu, popover and select content sit above
that layer. Shared Kobalte presence attributes drive short entry effects and
popover and select exit effects, with reduced-motion support and no perpetual
animation or live blur. Menus and dialogs unmount on close so keyboard and
pointer input can return to the active surface. Dialog header/body/footer
insets share their surface geometry. Screenshot panels retain
virtualized rows and lazy thumbnail loading, with larger contained previews and
separate owner/date/count metadata; full-size images still use ImagePreview.

Pickers have one outer popup surface. Select lists own a single inset and do
not add an inner frame or fill; composer popup variants only change size constraints.
Model/reference groups use headings and spacing, and option glyphs are plain.
Selected and focused rows use the shared interaction washes, with check marks
for single selection and functional checkboxes for multiple selection. Provider
names/counts, descriptions, role badges and search fields retain their semantics.

## Color Themes

Theme selection uses the existing persisted Overlay theme identifier
(`OVERLAY_THEME_IDS` in `@opencorvus-ai/transport-protocol`: `light`, `dark`,
and `system`, defaulting to `light` in `services/theme-registry.ts`). `system`
resolves through the operating-system preference to either `light` or `dark`.
Every palette declares the complete semantic token set and its CSS
`color-scheme`. Settings, command palette and web menu consume the theme
registry; pre-module startup, native settings validation and native menu
boundaries accept the same identifiers. Embedded diagram, spreadsheet and MCP
app binary light/dark modes read the applied CSS `color-scheme` rather than
comparing specific palette names. The static frosted material, primitive
geometry and interaction semantics stay shared. Diagram palette changes render a
replacement SVG before replacing the displayed one. The current SVG geometry and
native scroll position remain owned by the reader throughout asynchronous
generation; the latest generation alone may replace it. Mermaid's temporary
error rendering is suppressed in favor of the existing local error feedback, and
a failed generation retires its SVG export.

The Right Dock uses the same opaque `--chat-canvas` reading/editing surface as
the conversation. Files, Browser chrome/new-tab/host canvas, editor, Review and
task-scope panels share that role; toolbars remain transparent over it and use
the standard dividers. Inset fills belong to controls, raised fills to cards.
The Dock does not composite workspace glass beneath otherwise transparent tool
panels. Guest web pages and captured images retain their own content colors.
The effective palette owner is `html[data-theme]`; body-scoped dark interaction
washes select descendants of that owner.

## Typography Hierarchy

Panel typography follows [Overlay typography](overlay-typography.md), which is
the sole authority for font-size roles, line-height roles, ownership, and the
Interactive Artifact boundary. Panel surfaces may own layout, color, spacing,
and context-specific weight, but they cannot define another typography scale
or resize a shared primitive locally.

The chat-header Environment Information control owns one controlled non-modal Kobalte
Popover and one open signal. Conversation selection, arriving cards and trigger focus leave
presentation under operator control. Clicking the Environment button, Enter or Space opens
the same visible surface; activating it again closes it. Escape and outside pointer or focus
interaction follow the canonical accessible Popover dismissal and focus lifecycle.
Explicit child-feature navigation, the canonical
empty-home projection, and the complete Settings surface hiding the Conversation
anchor also close it. Every existing or newly registered
Settings section inherits that one surface-level lifecycle and never owns an
Environment-specific dismissal path. A new Right Dock opening edge dismisses
the currently visible Environment surface;
after the Dock is open, the operator may explicitly reopen Environment and both
surfaces retain their responsive coexistence. Outside interaction can dismiss Environment
while changing another surface; the Right Dock has no independent Environment visibility owner.
Escape on the topmost Environment surface clears its existing open owner and
returns focus to the trigger without scrolling; nested menu dismissal retains its
own layer precedence.
The Git branch submenu treats its pending branch read as a cancellable opening
intent. During the read, it keeps the current branch label visible and announces
loading without presenting an expanded submenu. Activating the branch control
again or pressing Escape during its read retires that intent; only the current
project and current intent can present the accepted branch list.
The hidden-anchor transition closes the existing controlled Popover before its
Portal can survive without usable anchor geometry. Environment sits directly
after the editor launcher and the Right Dock button remains the trailing
chat-header action. The Popover retains native `bottom-end` placement and uses
Kobalte's cross-axis shift with the shared trailing-control-width-plus-header-gap
token, so its right edge occupies that trailing toolbar span instead of covering
the wide readable Conversation lane. Like all canonical poppers, the Environment
Popover uses event-driven and ResizeObserver anchor tracking without per-frame
animation-frame layout polling, reserves no transcript or Composer inline-end
content clearance at any viewport width, and renders above the message panel
through the canonical GPU-composited overlay layer so opening or closing never
reflows `#chatScroll` or `#solidChatComposer`. The canonical reduced-motion
preference makes its entrance and exit instant. Environment and Right Dock
continue to read the same board, worktree, Version Control System (VCS), and
task-evidence sources without sharing visibility state.

The left Projects panel and Right Dock are stable desktop layout roots rather
than conditionally mounted overlays. Their canonical collapse/open signals
project onto `data-collapsed` or `data-open` without layout-reflow width
transitions. Closed roots remain mounted
for the transition but are `inert`, accessibility-hidden, removed from tab
order where applicable, and non-interactive at zero width. The canonical
reduced-motion preference makes these layout transitions instant. Persisted
pane widths and the existing resizers remain the only width sources.

Desktop pane allocation reserves both the Conversation and open Right Dock
minimums when resolving the left Projects width. If the measured Panel cannot
fit navigation, the Projects minimum, both separators and those reading lanes,
the Projects root temporarily presents as collapsed. This projection reads the
existing saved collapse preference, Dock open state, shared scale-aware tokens
and measured Panel width; it does not rewrite pane preferences. Closing the Dock
or widening the Panel restores an expanded Projects preference. Explicitly
showing Projects while that space is constrained closes the Dock, so the same
toggle always exposes a usable navigation lane. The toggle, inert state and
left separator share the projected collapse state. Existing window and visual
viewport resize scheduling updates the measurement; no second resize observer
or persisted layout state is introduced. Focus inside Projects returns to its
toggle before automatic collapse.

The open Right Dock retains the same Workbench minimum floor in its CSS maximum
and pointer/keyboard clamp. On a desktop Panel too narrow even for navigation
and the two reading lanes without Projects, Conversation takes the remainder.
Closed Dock width remains zero through its canonical open signal.
The Explorer activity also uses that floor for its content layout during the
transition. The containing Dock clips the reveal at its current width.

Environment Information embeds one compact `TaskProgressBar` projection only
when the canonical board contains Goals. Its header exposes the Deliverables shortcut,
the total number of current Delivery Slices, and disclosure. Deliverables is a peer Environment title
and does not sit beneath a presentation-only Task classification. The shortcut
is text-only and does not repeat a decorative target icon. Its body contains the actionable Goal rows in
one shared identifier/title grid, so every `#G…` identifier and every title has
a stable left axis without whitespace padding. Optional metadata comes from
the revision's activity and review associations.
The conversation transcript keeps one persistently available native vertical
scrollbar for scrolling, position discovery, and direct dragging. This
discoverability contract is identical for Chat and Mission because both render
through the same `#chatScroll`; fullscreen underflow is kept quiet by the
canonical low-contrast theme paint rather than by changing the overflow
contract. `#chatScroll` fills the complete bounded Conversation shell so its
native track reaches the panel bottom, contains boundary overscroll, and remains
the sole transcript overflow owner. The one real Composer is a bottom-positioned
sibling layer outside transcript flow. Its rendered block size is projected as
the transcript's bottom clearance so the final message stops completely above
the input. Decorative Composer paint is pointer-transparent and ends before the
measured native scrollbar gutter; only real Composer controls intercept input,
so ordinary message-region wheel, keyboard, track dragging, and direct pointer
hit testing continue to reach the same scroll viewport. The Composer and message
cards consume the same inherited start/end inset contract. Composer resize
updates the existing clearance projection and notifies the follow controller so
a followed conversation stays pinned. The canonical overflowing scrollbar track
and thumb paint do not depend on pointer hover or descendant keyboard focus.

The floating scroll-to-bottom Button is portaled into the same Composer host
but does not use that full-width host's midpoint. Its horizontal coordinate is
the midpoint between the inherited message start and end inset edges, so the
Button, Composer, and message dialog share one center-axis source while the
Environment Popover renders as a pure floating overlay without shifting the
centered transcript axis.

The Environment Popover owns an independent content disclosure inside the
still-open Popover. Its collapsed header keeps the canonical
`summarizeChangeGroups(currentChangeGroups())` additions and deletions visible;
it does not copy or recompute diff totals. Expanded project changes, local
directory, branch, and Git host facts belong directly to
Environment Information and do not acquire a synthetic Runtime parent.

Goals, Requirements, Workspace, and Tools are peer classifications below the
project-name header. The header title and every peer
classification consume the shared body role. Named Goal rows, Worktrees,
Tools, Sources, and operation feedback also use body; compact counts, status,
and technical metadata use caption. Every classification and named region uses
one regular, muted, 32px title-row recipe, and every category indicator
occupies the same far-edge 16px column with a quiet resting opacity. Environment facts,
Subagents, classified task resources, and Sources are sibling menu regions;
every adjacent region is separated by the same quiet one-pixel border and
shared large-gap block inset. All title and content text in the Environment
Popover starts from one global leading text axis; leading icons occupy the
reserved column to its left. Goals owns its existing summary, fold action, and
canonical Goal rows directly; Requirements is a direct classified launcher;
Workspace owns Worktree; Tools owns Browser, Review, Files, Screenshots, and
other resource-backed Right Dock shortcuts. Architecture remains a Board fact
but has no Environment classification or launcher.
Collapsible peers use the shared Section primitive with an end indicator, and
every child body starts from the common flat content axis rather than adding a
nested category indent. The catalog, board, worktree service, and task-scoped
evidence remain the only sources for which rows exist.

Conversation Agent navigation distinguishes saved message observations from
observed execution states through the shared transport status contract.
An `unobserved` record is neutral, labelled as having no recorded execution
status, with its retained record identity, recorded time and an explanation that
only message or Session records are available. The shared status indicator uses
the neutral file icon for this state.
It remains locatable and readable. Actual prepared or queued evidence still owns
`pending`, and exact lifecycle facts own running, idle and terminal presentation.
Hydration and live identity creation share the neutral default; reconciliation
preserves an observed status over an unobserved record regardless of later message
activity timestamps. No historical Message, input acceptance or Task state is
rewritten to manufacture execution completion.

The conditional Subagents menu region reads the selected conversation's
canonical child-session records through the same conversation-Agent projection
used by the inline subagent chips, Agent Rail, and aggregate `Squad agents` Right
Dock. It shows unified neutral agent avatars with active and terminal counts in one compact
row. The decorative avatar strip is clipped to available width; the complete
counts and existing Dock remain authoritative. Activating that
row selects an exact real child `sessionID` before opening the existing Dock;
the Environment surface never creates a generic unselected Subagent panel, a
second session list, or another transcript source.

The selected Task worker owns one guidance control in the Dock, outside the
paged transcript. It remains available during execution, including before the
first message, and after settlement. Root Sessions and the orchestrator are
excluded by the same target resolver as inline cards. The form shares the
connection, project, Task and worker scoped draft and receipt with those cards.
Acceptance records a coordination request. The orchestrator determines its
outcome. Only the main composer can request continuation of a finished Task.

The Overlay radius scale remains owned only by
`styles/tokens/design-language.css`. At scale one, soft containers use eight
pixels for fields, Buttons, navigation and tabs; the Composer shell and reusable
popup surfaces use the twelve-pixel tier. Agent transcripts have no enclosing
card silhouette. The `.workspace-main` frame has square corners and one shared
one-pixel top/left divider. The body owns the ambient field, while persistent
chrome consumes the glass material; `.panel-body` adds no second paint owner.
The Workbench paints no exterior shadow or glow. Ordinary dialogs use the
twelve-pixel popup tier; extra-large remains available for immersive media
viewers and explicitly rounded macro surfaces. Zero and pill semantics
retain their existing values.
Surface-specific code may choose the semantic token but cannot reintroduce a
local radius fallback or another paint owner at the Workbench boundary.

The single `ImagePreviewHost` remains the modal media viewer for Markdown,
message attachments, Composer attachments, browser evidence, and Screenshot
Browser images. It specializes the shared Kobalte-backed Dialog as a
bounded ordinary window with visible filename, surrounding application context,
image canvas, view controls, and an independent close action. Opening an image
from an expanded artifact first returns that artifact to its existing inline
node. Zoom, width fit,
whole-image fit, original size, copy, pan, and modified-wheel zoom remain
behaviors of that one host; consumers cannot introduce another lightbox or
parallel image source.
Initial width fit for scrolling applies when the image's height-to-width
ratio exceeds both 1.4 and 1.4 times the viewport's height-to-width ratio.
Other images open fully visible, up to their original size.
The header menu button provides a keyboard entry for copy, width fit,
whole-image fit and original size. Its dropdown is mounted inside the dialog.
Once the displayed image is ready, its header displays the same intrinsic width
and height used by fit and original size, localized and independent of zoom.
The image's pointer context menu shares the same commands and enabled state.
Zoom derives the viewed point from the image's actual viewport bounds before
and after scaling, then adjusts the existing pan container by that displacement.
Centered stage space and canvas padding are not treated as image coordinates;
the browser retains its ordinary scroll limits when the image fits the canvas.

Image triggers synchronously open this host with the displayed image identity
and canonical resource URL. FilePart and Screenshot Browser do not pre-read the
full image. The host alone owns its authorized full-image resource, localized
loading state, complete read error and explicit same-resource retry. A thumbnail
is never presented as a successfully loaded full image. HTTP retry retains the
current error while busy; native decode failures retain their separate feedback.
Synchronous open/close advance the single preview state's revision, which also
retires copy/download work. A successful read retry may return focus from its
removed button to the header download only for the same current preview and
authority while the document has no newly focused control.

Original-image download failures remain visible in that same preview window,
with localized Feedback, complete original diagnostics and a named retry of the
current download operation. Pending retries retain their feedback and keyboard
focus. Successful retry returns focus to the existing header download only when
the retry button still owns it. Preview retirement clears the result through
the existing source/revision lifecycle; download publication retains the current
request revision, cancellation generation and captured connection authority.
This action feedback sits outside the image's pan surface and bounds its own
diagnostic scrolling, keeping the image and view controls reachable.

PreviewableImage reports the current image element's native decode failure with
a compact localized description while retaining its full-preview action. The
single image preview host reports native decode failures and original resource
errors through Feedback. Only positive intrinsic dimensions qualify an image
for zoom and pan; rendered layout dimensions and `complete` alone do not prove
successful decoding. Copy reports image unavailability before clipboard work.
The single image copy action prepares an `image/png` clipboard representation
from the same fetched display bytes. PNG sources retain their original encoded
bytes; other formats use the browser's ImageBitmap decoder and Canvas PNG encoder
at the decoded intrinsic dimensions, releasing the bitmap after preparation.
Preparation failure has localized conversion feedback. Copy publication retains
the existing preview revision, source, generation and API authority checks.
This temporary representation does not change canonical originals or downloads.
The full-image preview paints its outline outside the scaled image content.
The complete rectangular frame remains visible at original size and at zoom.
The file editor also preserves all four corners of a standalone image and
matches its focus ring to the rectangular frame, even for narrow crops.
Opening one of several image attachments captures the ordered sources from
that draft, queue entry, message or tool result. A shared URL or filename
does not merge occurrences. Other file types retain their row positions
but do not count as images. Only the selected full image is requested.
Previous and next controls and unmodified horizontal arrow keys move within
the group without wrapping or reopening the dialog. Each change advances
the image revision, including when the previous image failed to load. Closing
returns through the original trigger's dialog focus contract.
The title uses the attachment's display label when available. Display position
does not rename the downloaded file or replace the image description. Zoom
controls occupy their own row outside the scrolling canvas and stay mounted
across source changes. Deferred pan and zoom corrections apply only to the
image revision, orientation and canvas that scheduled them.
Within the open group, each visited position retains its reading zoom,
orthogonal rotation and progress along each scrollable axis. First visits
use the initial sizing policy. The optional Link views control applies the
same zoom, angle and relative scroll progress when changing images.
Enabling the link first saves the current image's independent reading
position. Other images' independent views survive linked navigation.
An axis with no scroll range retains its linked position for the next image.
Explicit rotation, fit and original size start a new reading origin.
Only a decoded and positioned image can update the reading position.
Opening another group or closing the dialog clears these views and the link.
The shared header and context menus expose reading rotation. It does not
alter image bytes, original dimensions, copied image content or original
download identity. The existing geometry utility supplies the oriented rectangle to stage layout and
fit actions. Rotating fits that rectangle to the current viewport and resets
the reading origin. The same original image uses a centered CSS transform in
its exact oriented frame, with overflow clipped inside and outline/shadow
outside. Native decode/loading/error feedback remains outside that clip.
Manual zoom retains the existing actual-image anchor and pan behavior.
The initial display, Fit Image and Fit Width calculate from the preview viewport's
current inner dimensions. Resizing the window preserves the current zoom until
the user chooses a different zoom or fit action.
Source changes retire the previous decode result, and a successful native load
restores normal controls. No alternate image, retry loop or second resource
loader is introduced; original resource error details remain available.

The canonical TextField primitive also owns the regular body font weight for
entered input and textarea text. Parent headings or emphasized layouts cannot
leak heavy typography into editable content, and feature surfaces such as
Composer do not carry a second corrective font-weight rule.
Its label/div root bindings read current class, size, variant, disabled and
invalid properties reactively. Correcting a field updates its outer visual
state together with its existing input accessibility state; mount-time copies
of those properties must not retain stale errors or layout.
Attribute updates preserve the root's child ownership and the focused input's
identity and selection; reactive attributes do not recreate authored controls.

Every repeated collection inside Environment Information uses one bounded-list
surface. Goals, Worktrees, Tools, and Sources retain their complete canonical
arrays, show at most ten item rows at once, and expose any remaining items
through collection-local vertical scrolling. Shorter collections keep their
natural height. No collection slices its data, adds a synthetic overflow row,
or transfers overflow ownership to the complete Environment Popover.

The project-scoped `GET /project/current/worktrees` uses the existing Project
identity context to read the actual Git registry and current removal eligibility.
Unavailable execution models do not block this read. It retains the strict
primary/managed projection, explicit non-Git prerequisite error and current
owned-prompt protection; deletion and cleanup keep their existing runtime
authority and revalidate their actual ownership at mutation time.
Each returned row carries its opaque `occurrenceID`. Both
`POST /project/worktree/remove` and `DELETE /experimental/worktree`
require the selected directory and this identity. A replaced physical
occurrence yields `WorktreeOccurrenceChangedError` (HTTP 409). Single and
bulk results retain the per-directory cleanup details of
`removed_with_preservation` receipts.
An initialized Git project keeps its Worktree section available during the
first read, when only the primary worktree is registered, and after a read
failure. The same focusable control refreshes or retries the current read.
Manual and automatic reads share one diagnostic and accepted list; an accepted
response clears that diagnostic. A failed refresh marks retained rows as the
last confirmed list and preserves the original error in Details. Mutation
receipts retain their separate ownership.
An accepted read returns focus from its retiring diagnostic to the same
Refresh control only if that diagnostic still owns focus.
While open, the Worktree section refreshes on the existing `project.updated`
notification for its selected directory or the primary worktree from its
accepted list. A read in flight collects updates and uses the returned
primary identity to decide whether one follow-up read is needed. A
Work Ledger reconnect also refreshes the open section.

Environment Information, Goals, Requirements, Workspace, and Tools retain one
aligned title structure. Peer classifications share one compact 32px title-row
height and a far-edge 16px disclosure or navigation glyph;
their title and body text leading edges remain on the Popover's global text axis.
Classification titles reserve no leading icon slot. Collapsible title controls
and direct launchers share that trailing column; functional icons belong only
to body rows on the left side of the global text axis. Category glyphs remain
quietly visible at rest, strengthen on hover or keyboard focus, and never move
the title text. The project-name header retains the independent disclosure and
collapsed totals, with one circular ellipsis command trigger at its far edge.
Its shared DropdownMenu is owned by the mounted Environment content and anchored
to the whole panel, opening beside it with viewport collision handling. Setup,
switch folder, add tool, refresh and commit/push keep their existing action owners.
The menu uses owner-aware native-surface occlusion and releases that owner on
close/unmount. Local directory and branch menus use the shared command-menu
owner and renderer; the existing host kind selects either the native window or
the Web UI Popover presentation. Changes, branch facts, Subagents and actual Task Sources precede
conditional resource classifications including the Deliverables panel shortcut; Sources has no decorative
add action. The panel and command menu use the shared extra-large radius as
explicitly rounded macro surfaces. Classification title rows retain transparent hover/focus chrome;
interaction is communicated by text and the stable trailing affordance rather
than a one-off rounded background wash. The launcher home predicate excludes
every selected Session as well as every selected Task, so opening an empty
Mission keeps the chat-header anchor mounted and lets the existing
source-identity presentation open and expand the canonical Popover.

Git actions in Environment use the project-scoped `/vcs` contract. The
`/vcs/commit-message/stream` Server-Sent Events (SSE) route streams one editable
subject from the canonical Git diff and recent repository subjects through the
configured helper model. The dialog retains its confirmed branch with the
message. If the branch changes, it retains the message and asks the operator to
confirm the current branch before writing. `/vcs/commit` and `/vcs/push` both
require the confirmed branch, with null denoting the VCS projection without a
named branch. The server checks it under the same project Git lease used for
branch switches, returning the named branch-changed prerequisite before writing
if it differs. Commit stages the complete current working tree and records the
exact displayed message. Push uses the branch's configured upstream. Each completed mutation reloads canonical VCS
information instead of maintaining optimistic branch or dirty-state copies in
the Overlay. The Environment command menu is only the trigger: the current branch,
streamed editable subject, regenerate control, and applicable Commit / Commit &
Push / Push actions live in the shared modal Dialog primitive, never in an
inline expansion or a second VCS surface.

Work Ledger 顶层只保留 New Chat，并与标题栏和命令面板共享同一个 global launcher。该入口
以 Work/Chat 作为初始模式；Code 与 Work 由同一个 Composer 内的 Code / Work selector 选择，Mission
继续通过显式 reference 或 Chat 的语义 handoff 进入，禁止在 Work Ledger 重复创建 mode-specific
入口。每次调用只清除会话与 Project runtime selection、进入 directory-free launcher 并聚焦
composer；没有实际提交时禁止调用任何 Project 或 Session 写路由。首次 Code / Work 发送分别
通过 `/global/chat` 或 `/global/work` 原子创建一个新的 dated UUID 临时 Project 与 Session；
入口说明使用当前界面的对话/工作用语，不要求用户理解子Task编排。顶层新对话与“从头开始”
保持全局无目录语义，后者明确实际发送时才创建临时项目。项目行“＋”说明在该项目中开始工作，
继续进入唯一的项目偏好草稿；它使用共享Tooltip，在悬浮或键盘聚焦时显示同一本地化用途，
替代原生title，激活/Escape关闭沿用primitive，原按钮导航和焦点回归保持。
directory-free launcher 从 Overlay settings 的 `lastSelectedModel` 和 `lastSelectedVariant`
恢复最近一次显式选择。主动选择模型或推理变体时更新对应偏好，浏览历史会话只投影其根 Session 配置。
首次创建时通过可选的 `model` 和 `variant` 字段传递显式选择，并在返回前写入根 Session 配置覆盖层。
后续提示与收件箱请求按当前会话投影携带模型和兼容的显式变体。继承的推理强度只用于展示，
由后端按根 Session、项目和全局配置的优先级解析。Provider 目录用于核对模型和变体的可用性。
新草稿未显式选择模型时显示“继承配置”，并允许有内容的普通提交；既有 Session 或 Task 的模型
投影尚未完成时保留其等待状态。继承展示不计算、写入或传递一个前端推测的默认模型。
首次显式 Mission 发送才通过 `/global/projects/anonymous` 创建并激活它的独立 Project。
Mission 草稿标题、输入提示与首页说明使用通用 Mission 语义；选择 Mission 目标本身不代表
已选专家团或执行上下文已就绪。已选 Squad 的精确身份继续由同一份真实可见 reference 展示。
携带已保存请求的 Mission 在只读上下文中展示该请求的显式引用，来源与正文使用同一份规范工作记录。
已发送的 Mission / Chat 的只读上下文沿用首条消息的真实 references；目录默认包不是该会话的专家团分配。
只有冻结包绑定的 Task 显示其实际分配包及版本，不能把 session-effective catalog 的默认包当成 Mission held set。
可见引用的共享词法扫描只投影成对引号及合法 JSON 字符串转义；编辑中的无效候选保持原文，继续扫描后续合法引用。
提交校验仍将无效候选映射到明确的引用格式错误；修正建议直接显示在反馈正文，并按当前界面语言从原始错误原因投影。
普通会话与 Mission 的公开历史读取使用同一词法实现，不因历史原文中的无效候选中断或改写消息。
Directory-free launcher 的 reference catalog 只读取 built-in 与 user-global Agent Squad /
Mission Skill，通过 `/global/composer-references` 投影最多二十项的 Expert Squad 首页，并通过
bounded server search 查询其余项，不需要也不得为查询目录而创建
Project 或 Session；Project-backed Composer 继续使用包含当前 Project scope 的既有 catalog。
冷启动先保留当前运行目录或恢复用户持久化目录；没有这两者时只读取一次 Project discovery
并采用非空的显式 launch directory，否则保持 directory-free。Close Project 与删除活动 Project
后的离开路径同样进入 directory-free，不分配替代 Project。断线重连保留当前运行目录，不重新
发现、切换或分配 Project。
在 Code 与 Work 中，完整的 `@squad(...)` 或 `@mission(...)` reference 都由同一个 submit
route resolver 直接启动 Mission，前者把精确 Squad identity 写入 Mission 的 visible catalog，
后者在 launch 时冻结当时授权的精确 identity set，但不把完整 catalog 投影进 Composer 或 Mission
context。没有结构化 reference 的普通 Code / Work 请求仍进入各自 conversation；
当用户在自然语言中明确要求启动或转交 Mission 时，primary assistant 使用可见的
`panel_wake_mission` handoff，禁止用 host 关键字匹配制造第二套路由来源。

Composer toolbar follows its own available width and UI scale: full labels,
then icons with current-value titles, then one popover containing the same
controls. Hidden or zero-width measurements do not change placement. While an
inline selector is open, its controls may shrink to icons but stay mounted
until dismissal. The overflow popover likewise keeps its anchor while open.
On dismissal, placement follows the latest positive width at the current scale.
When a focused option folds into the settings trigger, restoring the inline
layout returns focus to that same option if the trigger still owns focus.
Changing placement preserves focus on controls that stay mounted.
Attachments and send/stop stay directly accessible. Model and
launch-reference controls retain the toolbar's available space: the single
attachment count/indexing status lives beside the attachment area above the
input shell and can wrap. It remains visible during pending uploads without a
chip, independently of input admission, and does not compete in the footer.
The folder attachment menu reads the existing host capability for
`workspace.pickDir`. A browser keeps a disabled, localized desktop-app folder
item with an explanation; supported desktop hosts use the native picker. File
selection continues through the ordinary HTML file input in both hosts. The
menu and handler share that capability declaration; no recursive browser folder
upload or alternative directory reference protocol is introduced.
Historical folder cards open the referenced project directory in the existing
Explorer. Command file URLs use the server's path syntax, and stored directory
references read the versioned manifest through the authorized attachment cache.
The explicit manifest download appends `.directory.json` to the complete folder
display name. It saves the original versioned JSON bytes and local path; the
canonical reference metadata and folder identity remain unchanged. This named
manifest represents a local directory reference, without bundled descendants.
Explorer resolves and expands the actual directory rows, then reads the target
listing. The request belongs to the active connection, conversation selection,
and project. A later Explorer action takes precedence while a reveal is pending.
When the originating attachment is in a retired Dock tab, the visible Dock tab
holds the original focus intent until Explorer can focus the resolved row.
After handoff, directory read failures appear in Explorer's existing feedback,
including a missing directory with no tree row. Retry uses the same scoped
reveal to resolve the entire reference and can focus the recovered row.
Folders outside the current project receive a localized explanation on their
card. A stored manifest can be downloaded separately as the original reference.
The local file materializer marks its existing context text parts with a
versioned capture identity. The transcript presents adjacent parts from one
capture in a localized native disclosure. Its complete original text remains
readable in chronological order, and the file or folder card keeps its current
navigation. The provider and editor replay continue to receive the same text
and file parts. Older text without capture metadata retains its normal rendering.
Workspace opening and anonymous Project conversion share one directory-selection
UI action. It selects the existing manualWorkspacePathEntry path dialog on
browser hosts and the native picker on supported desktop hosts. Conversion names
the destination parent separately from the new project folder; each dialog keeps
the initiating project action's existing opening guard and return-focus target.
Manual entry accepts an absolute server path with an optional pair of outer
double quotes. Validation and the directory request use the same entered path
after removing that pair. The dialog stays open while the global directory
check confirms that the path exists and is a directory. Its busy
button names the directory check; metadata write dialogs retain their saving
label. Failure preserves the input and current workspace. Only an accepted
directory reaches workspace selection or conversion; the check does not
register a Project.
The user may cancel while this read is pending. The current dialog occurrence
retires and aborts its browser request, preserves the existing request timeout,
and leaves the open workspace and files in place. Metadata writes still wait
for their response; cancellation does not claim to undo a committed change.
The chooser summarizes a missing directory, a file path or an incompatible
server path using the actual typed result and the current interface language.
An unconfirmed read describes a directory check failure. The same dialog keeps
the original diagnostics and focuses the entered path for correction.
Converting the selected Project enters the existing selection-loading lifetime
before the directory mutation starts. Selected-item and Goal readers retire
while the directory moves; a rejected conversion restores that same selection's
readers. Only the admitted selection epoch and API authority can settle this
handoff, so a later navigation keeps ownership. Directory selection publishes
its settings, directory epoch and API directory context in one reactive batch;
catalog readers therefore observe the same destination as the visible workspace.
Model readiness
comes from the canonical composer model projection even when the popover is
closed. Per-project explicit launch intent restores from Overlay preferences;
opening historical Task/Session/Mission occurrences projects their own mode
without changing that preference. Provider/config read responses must still
belong to the active server and directory before updating the current view.

Chat 与 Work 共用一个
right-sidebar conversation session、message、attachment、tool、Skill、Model Context Protocol
(MCP) server 和 lifecycle 实现；持久化的 `metadata.conversation.experience` 是唯一身份来源，
分别映射到 `/coding/chat/**` 与 `/coding/work/**`。Work 的独立 harness 拥有自己的 primary
prompt、默认 Skill/MCP assignment、typed office tool inventory 与 parent-only delivery policy，
同时继续复用上述 conversation 基建；它通过
`BriefcaseBusiness` identity 在 Dock、Composer、Conversation header、Work Ledger 和 Archive
保持一致。Work prompt 默认先规划最有利于审阅和复用的 interactive artifact 交付面，优先
一个完整 primary artifact，并只在能提供不同证据、比较、顺序、结构或演示视角时增加互补
artifact。Project 行内 New Chat 恢复该 server/directory 已保存的 Composer intent；没有偏好时
使用同一个 Work/Chat 默认值，实际提交按当前 intent 进入既有 Project scope route。每次真正提交的
全局工作都有独立 Project owner，不会与上一次全局 Chat、Work 或 Mission 互相污染；未提交的
launcher 不会出现在数据库或 Work Ledger。

The left Work Ledger has one `Projects` section for every unpinned directory.
Named and dated anonymous Projects both render through the same canonical
`LedgerList` and `ProjectLedgerGroup` path, including each Project's complete
Chat, Work, Mission, and Task hierarchy. Anonymous directory identity affects
only its display label and existing promotion action; it does not create a
second `Chats` section, wrapper, renderer identity, or one-list exclusion.
The sidebar retains its failed-read diagnostic and focusable Retry until a
complete current list is accepted. Retry exposes its pending state without
replacing accepted rows or the focused control. Acceptance moves focus to the
Projects heading only if Retry still owns it; the original error diagnostic
remains expandable while the list is awaiting recovery. The narrow sidebar
gives that diagnostic its full card width and a keyboard-scrollable region.
The sidebar and command-palette Project results use the same ledger display-name
formatter: dated anonymous directories show their localized short label and the
existing directory suffix. Original names, IDs, directory hints and search data
remain canonical; generic homepage names retain their own display contract.
Explicitly pinned named Projects remain complete groups in the separate `Pinned`
section and are omitted from Projects exactly once.
The sidebar derives duplicate-name directory context from all canonical groups,
including pinned Projects. Only duplicate display names show the shortest real
directory suffix that distinguishes them; a shared folder name uses parent
context. This reactive presentation follows renames and pin relocation without
changing names, directory identity, ordering, or command-palette labels. Context
wraps below the name and participates in navigation/disclosure accessible names;
the summary tooltip shows the same Project display name as the row and lets it
wrap in full. The original full directory remains a separate fact below it and
wraps within the width available from the anchored tooltip's viewport position.
Rename fields continue to receive the original Project name.
The Project row's actions menu and start-work buttons name the same Project
identity in their localized labels and existing hints, including directory
context when that name is shared.
Each Project header has separate disclosure and navigation buttons. Its arrow
changes the existing group visibility. While expanded, the button refers to
its own mounted content through a unique identifier assigned to the group
instance. Its name opens the Project through the original selection action.
Project action dialogs, pin relocation and Project
locating return focus to that visible name button. Collapsing a group preserves
the current conversation and its scoped composer draft.

Every Mission, Task, Chat, and Work row exposes one narrow hover/focus actions
menu containing its persisted pin action and applicable stop, download, and
archive actions. The transparent resting trigger is absolutely anchored to the
row and contributes no grid width; the title body permanently reserves its hit
area so revealing the trigger cannot move the main button beneath a pointer.
Hover, focus, or keyboard action-open changes trigger visibility while the row
bounds, leading icon, trailing indicator anchor, and adjacent-row positions
remain unchanged. Row-action Escape and ArrowLeft handling applies only to keys
whose actual DOM target is inside that action container. Portaled menu keys keep
the native menu's dismissal, submenu and focus-return ownership even when Solid
bubbles through the row's logical ancestors. Once the menu returns focus to its
trigger, the row's existing Escape/ArrowLeft action can return to the main button.
The row action trigger remains natively focusable while its operation is busy,
with `aria-disabled` and `aria-busy` projecting that state. A single controlled
menu disclosure always accepts closing and admits opening only when the row is
not busy; menu items and the existing operation owner retain duplicate-action
admission. Row or API authority retirement closes that same disclosure. Normal
menu dismissal owns focus return, without a later completion forcing focus away
from a control the user has selected in the meantime.
Stopping a Task, Mission, or Chat from this menu requires an
item-named confirmation before dispatch. The row menu has no rename action;
double-clicking the canonical row main button invokes its existing domain rename
dialog while single click retains selection. Ordinary Chat/Work title PATCH uses
Project identity admission independently of execution-model bootstrap. Its
existing exact directory, Project and conversation-experience checks, normalized
title validation, transactional title/time update and Session.Updated publication
remain authoritative. Archive, selection and execution retain their respective
runtime admission. Pinned items remain inside their
canonical Project group or one-list projection and sort before unpinned siblings
without changing activity time.

The sidebar's Created sort orders Project groups and their top-level work by
canonical creation time, oldest first, after the existing pin priority. The same
work-item comparator governs the grouped and one-list views, with a stable row
identity tie-break. Mission-owned Task order remains the canonical nested order.
The existing `manual` preference code owns this fixed ordering; its UI label
describes creation time, not a drag-and-drop capability.

Organization descriptions follow the Project pin boundary: the one-list view
combines work from unpinned Projects, including anonymous Projects, and retains
the canonical nested Task hierarchy. Priority descriptions reflect each Task's
priority and each Mission's highest Task priority; Chats and empty Missions have
normal priority. Project summaries count each top-level work item and each
Mission-owned Task from the same group. Their visible count, accessible count
and summary reuse the current-locale number formatter, and the summary explains
that nested Tasks also count. These descriptions do not change domain facts.

Work Ledger and the selected Conversation header expose one binary activity
projection for Task and Mission: `Running` while execution is active and
`Not running` otherwise. A running row may use the shared spinner. Task rows
and the selected Task title separately show the current execution's terminal
outcome (`Completed`, `Failed`, or `Cancelled`) through one shared compact
indicator. This derives only from the current validated Task lifecycle row;
a reopened active execution does not carry its predecessor's result. Raw Task
`active` lifecycle alone does not imply running: the shared Task projection
checks current streaming/retry occurrences across its owned Session tree. A
parked scheduler is inactive unless a descendant is executing. Historical
lifecycle events do not establish liveness after process restart. Task
execution-lifecycle publications invalidate the existing global Work Ledger
stream so pause, wake and settlement update mounted rows and Mission counts.
Task lifecycle remains available for diagnostics, timestamp validation,
recovery, explicit operator cancellation and the separate execution outcome.
The Conversation header visibly presents the existing activity caption and
elapsed time beside its title. A physically inactive terminal Task retains its
elapsed time beside the separate outcome indicator. The activity caption's
visibility is derived once in TaskStatusHeader and shared by its rendered text,
accessible label and tooltip. A settled terminal header exposes its elapsed time
beside the outcome indicator without an additional hidden activity caption.
Task conversation hydration supplies `activity` with the run start, last
transition time, active duration and whether the segment is open. These
facts cover the Task's protocol up to the board sequence and rewind cursor,
independent of the page of messages and events loaded for display. The
latest root user input bounds the run. Parallel workers and retries share
one interval. Task settlement and stop settlement close it. The selected
stream continues from the accepted snapshot. A late terminal event for a
superseded execution can settle its own card and advance the cursor without
advancing the current execution's clock.
That outcome does not establish business deliverable acceptance; Mission
acceptance remains an evidence judgment outside the activity projection.
The active Composer context identifies an actual selected Task as `Task`,
using the same current ledger kind. Its existing conversation-target routing,
product pillar, profile, tools and natural participant messages are unchanged.

Work Ledger selection projects one complete visible ancestor path without
creating expansion or Project-selection state. A Mission whose canonical child
Task array contains the exact selected Task keeps its existing child drawer
open after pointer and keyboard focus leave. Every Mission shell projects its
own transient pointer-within fact from pointer enter/leave across the complete
row and child drawer. A Mission also keeps its drawer open while a child
has an open menu or an action in progress, including confirmation and error
dialogs outside the row. Once that action ends, selection, pointer presence
and row focus again determine disclosure. Drawer height follows that contract,
while action-rail presentation never changes row bounds, running-indicator
occupancy, or adjacent-row positions. The exact
selected Task, Mission, or Chat is the only Work Ledger row that projects the
shared navigation-row active treatment and `aria-current`. Its Project header
retains ordinary hover and keyboard-focus feedback but never copies the active
directory into a selected surface or accessibility state. Project collapse
remains presentation-owned: selecting a descendant neither collapses nor
expands the Project, while an already visible selected Mission child keeps its
Mission drawer open after pointer and keyboard focus leave.

When a project update identifies both a new project and a new directory
against the accepted Work Ledger, the list reads that directory through
the existing paginated service and merges the rows by work identity.
Existing selections and the Mission Board keep their current owners.
An existing project ID or directory, a deletion, a reconnect, or coalesced
changes for different owners require a complete read. Activity, question,
permission and ordinary update events on an existing Chat or Mission use
the canonical selection read for that Session in its original directory.
Only the matching active row and its nested Tasks are replaced. A missing
owner or changed membership requires a complete projection. Task events,
creation, deletion, archive, fork and title changes keep the complete read.
Selection and Mission Board invalidation remain independent. After the Work
Ledger has loaded, a hidden document retains its last consumed list revision
until visible. A single missed activity can refresh its row, while a gap
requires a complete list. Visible windows keep refreshing even without focus.
The Mission Board and the open navigation tooltip share one board projection.
With both surfaces closed, the next consumer reads a complete list if changes
were missed. An already current projection survives a switch between consumers.
An idle board
with an accepted list may refresh the emitting Mission's directory through
the same paginated list, preserving other directories and global cursor
order. Explicit refresh, reconnection, an interrupted read, unresolved
membership and conflicting invalidations require a complete list. Only
complete list reads advance the revision used to retire missing draft receipts.

The Mission Board keeps matching cards usable during a read. If the previous
projection has no matching card, show loading or the current read error until
the active read settles before offering an empty board or a filter reset.

Keyboard or assistive activation of a Work Ledger row-list expansion focuses
the first newly visible work button in that same list. Project, Pinned and
combined views resolve the stable row identity within their own disclosure.
The shared progressive list respects a more recent focus or a changed list.
The work-row disclosure shows the number of currently hidden top-level rows
using the panel locale. Its accessible name starts with the visible button
label and includes the list's scope. Same-named Projects use the directory hint
from their existing group identity.
The outer Projects disclosure names its scope directly and counts only the
currently hidden unpinned Project groups. Combined work uses the inner work-row
disclosure to report its own count.

Work Ledger previews follow keyboard focus when disclosure or scrolling moves a
different work row, kind marker, Project summary or start-work action under a
stationary pointer. Real pointer movement restores the existing hover behavior.
The renderer records physical pointer positions across the document, including
menus outside the list. The Work Ledger and annual usage grid share that
observation and each own their focus preference.

The Projects toolbar provides an explicit localized `Locate current work`
action. It derives the target from the current ledger projection and the same
selection predicate, opens only its required Project and progressive-list
ancestors, and focuses the actual selected row in Pinned or Projects. Nested
Tasks retain their canonical Mission ancestor. Project-only views target their
existing Project header; an unrepresented target disables the action. Recents
does not serve as a second target. The existing collapse/list owners remain the
only expansion facts, and ordinary selection retains the collapse contract
above. The transient request expires on API authority, directory, selection,
organization or sort changes, loading, error, target retirement or unmount;
focus acquired by another control wins. Locating changes presentation and native
focus/visibility only, with no navigation, persisted mutation or model request.

Locating an item beyond a progressive-list prefix supplements that prefix with
only the exact target item, retaining its original order and the same list's
single presentation state. A later locate replaces that supplemental item;
an explicit full expansion remains fully expanded. Hidden counts use the
actual visible collection. Explicit expansion reveals all remaining items and
keyboard focus proceeds to the first item that was actually hidden, including
when the original prefix boundary item was already revealed by locating it.
Explicit collapse restores the ordinary prefix.

The selected durable item owns one declarative Conversation header identity.
Its title sits beside one Kobalte ellipsis menu containing exactly Pin/Unpin,
Rename, and Archive, and the menu delegates to the same Work Ledger/domain
writers as the row interactions. With no selected durable item, the menu is
absent. The Conversation is one flat opaque reading surface within the ambient
Workbench; header and content share that surface instead
of creating separate cards or local geometry state.

When the selected right-sidebar Chat or Work starts a durable Mission through
the typed `panel_wake_mission` action, the backend keeps two real Sessions: the caller conversation
—either Chat or Work—
and the independently configured Mission. After the Mission wake message is
persisted, one `mission.handoff` fact is projected through the existing global
Work Ledger Server-Sent Events (SSE) stream with the persisted caller experience.
That page-global stream also carries typed Mailbox invalidations; subscribers
share one transport and independently reread their canonical projections rather
than opening domain-specific long-lived connections. Together with the one
selected-source replay stream this bounds a page to two persistent connections.
If that exact caller conversation and experience are still
selected, Overlay activates the Mission inside the already-mounted Conversation
workbench and hydrates its canonical transcript before replacing the rendered
card tree. A user navigation that happened before the handoff is never
overridden. This event does not select workflow from prompt text, merge Session
identities, create another conversation renderer, or replace the terminal
Mission receipt written back to the caller conversation.

Mission is a coordinator and never owns an active expert-squad profile. Composer
selection writes only the non-empty immutable
`metadata.mission.visibleExpertSquadIDs` authority snapshot. Mission
`capability_search` searches only that snapshot and returns no more than five
bounded identity/display references per call; `panel_expert_squad_inspect` accepts
one held ID and returns bounded selector guidance plus no more than twenty workflow
summaries. Settings-only capability graphs, Agent inventories, package paths,
hashes, README bodies, selector instruction bodies and the complete held ID set
never enter a Mission tool result. Repeated search pages may accumulate by real
tool-call count, but one response no longer grows with total installed Squads.
Mission assigns each outcome-complete Task to one fixed
Squad, and creates another Task only at a genuine Squad, accepted-evidence,
operator-authority, or explicitly requested lifecycle boundary. Every
`panel_create_task` call supplies one explicit fixed `promptProfile`. The created
Task, not Mission, is the execution and capability-projection boundary.

`panel_query_task` returns structured JSON for both Task listing and inspection.
Omitted `taskIDs` lists the latest eight Project Tasks, or all Tasks owned by the
current Mission, as identity/title/status rows. Explicit IDs (up to fifty) return
canonical status and current active execution or terminal lifecycle references. `include: ["board",
"plan"]` adds Board overview and goal/planning-artifact summaries from the same
EngineService Board. Each `plan.goals[]` entry reports the Slice title,
`activeSessionIDs` from its activity and `reviewCount` from its review associations.
Artifact catalog reads require an explicit-ID inspection receipt from the
current physical Turn. Listing supplies only an identity discovery receipt.

`panel_respond_interaction` delegates typed `answer`, `allow_once`,
`allow_project`, or `reject` responses to the existing EngineService interaction
writers. Mission mutation exclusivity and permission effect classification
remain owned by those existing authorities. `panel_select_workspace` accepts a
Task/Session target only on a local surface and emits the existing typed
`select_task`/`select_session` local event; output events are not model-tool aliases.

The model tool and human interaction APIs have distinct input envelopes. A model
calls `panel_respond_interaction` with `interactionID` and typed `response`;
the structured gateway uses the same parameters with
`action: "respond_interaction"` and no `panel_` prefix. Overlay interaction cards
continue to call `/interaction/:id/reply` or `/reject`, and standalone Question
cards use their `/question/:id/...` routes. Human permission replies additionally
support `allow_task`; the model tool retains its declared
`allow_once`/`allow_project` choices. Both paths reach their existing
EngineService/Question authorities. This consolidation changes neither those
human endpoints nor the visible card actions. Gateway selection remains
forbidden because `select_workspace` is local.

The Mission Panel exposes `query_task_artifacts.queries` for up to eight independent owned Task catalog queries per call, including active Tasks. Worker and Orchestrator `artifact_search.queries` use the same bounded batch envelope. Results identify their submitted item by zero-based `request_index`; `next_queries` contains only cursor/page patches to apply to the original item, excluding `request_index`, while `pending_queries` identifies items to resubmit unchanged. Panel pages consume the batch's assigned output budget, starting from the canonical maximum of 100 entries. The signed catalog cursor pins membership and ordering; a page number is the continuation ordinal, not an instruction to reconstruct pages from the current catalog. Page 1 has no cursor; every later page supplies the exact returned cursor. A large batch may return smaller pages or defer whole queries according to the shared output bound.
For a Session-bound model caller, the Host binds the exact persisted observation
returned by `panel_query_task` earlier in the same physical Turn: either a terminal
reference or an active opened event and execution epoch. The model does not invent
these references. A continuation must match the prior completed batch's
`next_queries` and its corresponding result observation. A stateless Panel or
gateway request instead binds the current canonical occurrence at request start.
Both paths revalidate the observation before and after each page. The existing
catalog authenticates cursor scope, filters and frozen membership; newly published
Artifacts appear in a fresh query rather than shifting an existing page sequence.
One physical Turn is the exact Session input occurrence named by the assistant
Messages' common `parentID`; sequential streaming Tool-call Messages produced
while resolving that input do not create new Turns. Mission completion evidence
therefore owns an interactive Artifact when the Artifact-producing assistant
Message and the completion assistant Message belong to the same Mission Session
and have that exact common parent. Equality of those two assistant Message IDs
would incorrectly reject the required publish, query, read, then complete Tool
sequence, while a different parent remains a different occurrence and is never
accepted as completion evidence.

Artifact locator/read resolution errors name the current physical Turn of the
Session. Panel read-reference errors also retain the requested Task observation
scope; they do not describe a missing reference across the entire Session history.

Mission completion stays current only while its receipt accepts the exact current child Task set and each completed terminal occurrence remains unchanged. New operator authority invalidates an earlier acceptance; internal scheduler notifications, proven one-shot delay wakes and recovery envelopes do not create a new user requirement merely by arriving later. A real scheduled Automation job remains fresh execution authority. The board derives this from canonical Task lifecycle references and the immutable completion receipt, never notification arrival order.

Task creation publishes an exact durable child identity and retains exclusive mutation admission. Its Tool receipt
does not automatically finish the caller's physical Turn: the Mission may still owe another ready creation, a
stage binding or a correlated reply. Initial creation, replay and accepted-target-unavailable recovery follow the
same result contract. The real caller finishes or explicitly waits after satisfying its current responsibilities;
the Host does not synthesize a follow-up wake or force a workflow step after publication.

Task evidence reads are independently immutable completed Tool facts. A
Mission may retain every Host-minted `artifact_read_ref` from a complete chunk
sequence across later inputs and use that full supplied set for final completion
without re-reading unchanged terminal Tasks. The completion writer resolves all
Task acceptance sets through one fixed-count indexed batch reducer, considers only the supplied prior
reads in that Mission Session, requires those chunks alone to prove complete
byte coverage, and compares every read's bound terminal lifecycle reference with
the Task's exact current completed occurrence. It does not scan Session history
once per Task or mix another occurrence's chunks into completeness. Reopening a
Task therefore makes its former references ineligible and requires fresh
reconciliation; no mutable acceptance cache or Host-selected Artifact is
introduced.

`panel_read_task_artifact.reads` performs up to eight exact canonical body reads under
same-Mission child authority; worker and Orchestrator `artifact_read.reads` share the batch implementation. Each Panel chunk binds its observed active execution or terminal occurrence, revalidated around the read. Active inspection provides immutable evidence for coordination, while formal handoff and acceptance retain terminal authority. Terminal acceptance and resume reducers cannot use active-period bytes to fill a later terminal read. Structured results share 40 KiB and text chunks share 24 KiB per call; encoded media attachment URLs share 32 MiB. An item exceeding the media limit returns an explicit error; a batch that fills the limit defers whole remaining media items. `next_reads` contains exact continuation requests to resubmit unchanged. Each visible result retains its current version-2 atomic receipt. Evidence reducers traverse these atoms in the real Tool outcome, including deferred permission results, and match each read to exactly one submitted reference and byte offset. Final completion filters the Session-scoped joined query by the supplied references and accepts only those chunks; multiple receipts in one Tool Part remain distinct evidence. Existing immutable scalar version-2 receipts use the same atomic parser, with no second execution protocol, schema reset or copied evidence store. `resume_task` is the separate mutation for an
evidence-backed acceptance gap: it binds the reviewed terminal occurrence and
fully read locators, writes one visible Mission participant message, and
returns the durable same-Task wake/receipt identity. Optional `artifact_sources`
explicitly delivers the same flat, Mission-authorized cross-Task source set used
at creation; provenance references supply no recursive import authority. Exact
existing imports are reused. Imports, the visible repair Message, epoch, ledger,
ingress and receipt commit together. The receipt records sources and actual
import mappings, and replay returns that original accepted delivery after
validating the same Tool call's identity. `send_task_message` keeps
its ordinary terminal conversation behavior. These are model-visible control
facts; Overlay renders the existing Task, message, activity, and Artifact
projections and does not invent a second acceptance or resume state.

`panel_extend_task_acceptance` is Mission-only control for additional obligations in an existing active repair. Its read references bind the exact active execution and complete bytes, using the same observation-aware reducer as terminal reads. It preserves every existing open grant, can reopen an accepted criterion with new invalidating evidence, and can add open criteria. It records a visible Mission request and returns a pending receipt until the root input lease applies the exact ledger CAS. Immutable request/outcome Artifacts distinguish applied from rejected; prior completion or cancellation makes a queued request inapplicable. Neither acceptance of the request nor active evidence reading grants terminal acceptance, changes a running worker descriptor, or starts a new Task epoch. Existing terminal `resume_task` retains its separate lifecycle authority.

The embedded Terminal is a normal Right Dock activity panel. Shell selection is
resolved by the server-owned terminal profile registry; the project-scoped PTY
host owns process lifecycle, buffering, input, and resize; authenticated output
streams through the shared HostTransport. The Overlay only owns emulator view
state and explicit session selection.
Terminal links retain the full Unicode path, including quoted paths with
spaces, through project-relative resolution and editor location selection.
Link ranges use the actual xterm cells across soft wraps so wide characters
and combining marks preserve the clickable location of files and URLs.
Project-open terminal initialization creates system defaults only when the
project has no configured profiles. Existing profile IDs, commands, arguments,
environment and default selection remain operator-owned, including profiles
whose labels resemble system defaults. Host discovery does not establish
ownership or authorize rewriting that configuration. Registry reads report
explicit configuration errors through the existing terminal error contract.

The Mailbox is a normal left-sidebar activity beside Projects. Its
directory-free list, acknowledgement actions, and change stream stay mounted
and project one global view over protocol events
whose Tasks belong to registered Projects. Every item carries its canonical
project worktree, and the Overlay groups rows by that directory while owning
only sidebar selection and local search/view state. Group names consume the
existing reactive Work Ledger project reader and project display formatter,
including custom names and the existing anonymous identity suffix. The name
and compact original parent path each use up to two lines; counts and disclosure
indicators retain their own space, and the complete name and directory remain
in the trigger title. The directory remains the stable group key across rename.
The selected project
directory is not Mailbox transport context and never filters the global
projection. It is not a Right Dock tool or Environment Information shortcut. The Overlay has
no toast center or event-oriented
notification route. Unread, active Mailbox items whose backend-owned
projection already admits them into the user-visible Mailbox are the single
source for the host badge and native desktop notifications. This includes
progress, status, notification, and attention-bearing mail; read and archived
rows never enter that delivery path. Canonical system items
project the owning Task title as their short subject and a real payload message
as their body; raw protocol event types are never display content.
When desktop notifications are enabled and the host permission is still
`default`, the same projector requests permission before its first real send;
permission acquisition is not dependent on manually toggling Settings. On
Windows, the Tauri bridge registers the configured OpenCorvus Application User
Model ID (AUMID) for both installed and portable executables, submits through
the Windows Runtime toast manager, and reports the real native submission
result to the projector. Other desktop targets keep the Tauri notification
plugin behind the same host command contract. Local action failures
and success diagnostics write to `AppLog`; they do not form a second Mailbox
history. The same serialized notification projector raises the canonical
left-sidebar launcher attention for each newly observed eligible item without
switching the operator's current sidebar activity. Its first global snapshot
is a no-replay baseline, and its ephemeral sidebar-presentation bookkeeping is
separate from host delivery bookkeeping so a deferred native notification can
retry without reopening the sidebar. The mark-all-read action appends one
canonical read acknowledgement for every active unread registered-project item in one
transaction; it is not limited by the current page or search. Each Mailbox row
uses an independent Kobalte Collapsible to reveal its complete message body
inline while preserving the compact summary when collapsed. A click, Enter, or
Space on the message button changes that row's expansion. Expanding an unread row appends the same
canonical `read` acknowledgement used by Open Task; the blue avatar dot and
strong subject therefore disappear after the refreshed backend projection
confirms that read fact. A yellow leading highlight projects the independent
backend `attention` fact and does not disappear merely because a message was
read. The left sidebar displays the Inbox title, `activeCount` and Search in
the heading. The view switcher shows the active Inbox and Archived with their
respective counts. A separate bulk action row retains its selection controls
during search. Select visible applies to loaded messages in expanded project
groups. Loading another page preserves the selected IDs, so the user must
explicitly select newly loaded messages. The active Inbox labels mark-all-read
as applying to the entire Inbox even with a filtered selection.
The Mailbox launcher displays an unread dot and includes the exact backend
`unreadCount` in its accessible label when messages are unread.
A delayed launcher hover selects Mailbox transiently; leaving the whole left
Dock returns to Work Ledger only when that hover still owns the selection.
Clicking pins a hover-opened Mailbox. Both activities remain mounted, so this
selection change preserves Mailbox pagination, loaded rows, disclosure, and
scroll position. Search expands to
the canonical SearchField only after explicit activation. Search appears below
the view switcher and above the selection toolbar. Its close button and Escape use the same
query-clearing operation. Focused message buttons use Page Up and Page Down to
move the focus by approximately one viewport through the loaded records in
expanded projects. Message disclosure and selection remain explicit actions.
Canceling the existing delete confirmation preserves
the current query and selected message IDs. Open Task is a separate
hover/focus action that uses the canonical task ID and directory. Active rows
offer Archive and archived rows offer Restore. Both operations acknowledge
the specific message through the Mailbox service. Neither reading
nor navigation infers lifecycle or scheduling decisions from the message body.

The canonical Mailbox source-event predicate combines dedicated squad and
coordination presentations with the existing `BusEvent.notify` descriptor.
Tier-1 and tier-2 events become system-notification rows; tier-3 progress,
message, and routine lifecycle traffic does not enter the Mailbox. Task
lifecycle events remain excluded from routine Mailbox progress. Slice
projection changes refresh their owning Board rather than becoming synthetic
Mailbox lifecycle events, so these facts stay available to their owning
protocol consumers without contributing to Mailbox pages, counts,
acknowledgements, change-stream refreshes, attention, badges, or desktop
notifications. Infrastructure failures remain independent notification facts
and never derive or rewrite Task status.

The Mailbox launcher retains explicit click and keyboard toggle semantics. A
short pointer-intent delay also opens the same left-sidebar activity on hover;
quick clicks cancel the pending hover action so they never open and immediately
close the panel. Work Ledger and Mailbox bodies remain mounted while inactive,
and CSS only hides the inactive body. The single Mailbox scroll element
therefore retains its native `scrollTop` when the operator leaves and re-enters;
there is no local-storage or parallel scroll-position model. Each project
directory is a shared native Disclosure, open by default and independently
collapsible around its list of message disclosures. Directory and message ID keys
preserve Disclosure state, item expansion, focus, and DOM identity across
same-scope backend refreshes.
Each mounted Mailbox panel subscribes once to the existing shared,
visibility-gated clock for its relative message ages. Ages advance without a
Mailbox refresh or acknowledgement; the original creation timestamp remains the
only timestamp authority. The subscription follows the retained panel lifetime,
including inactive sidebar activity, and uses the shared clock cleanup.
The Inbox header selects or clears the loaded messages in currently expanded
project groups. With every group collapsed, the header checkbox is disabled.
Collapsing a group keeps its existing explicit selections in the selection count
and delete confirmation. Reopening a group exposes those selections again.

Mailbox read ownership follows the current API connection authority, view, and
trimmed search query. Selecting another registered project, including Open
Task navigation, preserves the global loaded range and expanded messages.
Connection rotation retires prior reads and notification projection. Search
is a literal case-insensitive query over canonical subject, body, source agent,
squad, task title, current custom project name, and project directory, applied before cursor pagination by
the sole Mailbox API. The count remains global and comes from an accepted read
on the current connection. Offline and connecting states show a connection
status in the body and retain the authored search. The next accepted read can
show the confirmed empty mailbox or search result. Filtered results expose the same
Load more operation; acknowledgements and invalidations revalidate the accepted
prefix through its original oldest position before committing the fresh page
sequence. During a same-query refresh, accepted messages remain mounted and
available for reading and keyboard navigation. If that refresh fails, the
diagnostic and Retry appear alongside the readable messages. The current
connection and query still own those messages. A fresh query or connection
retires them, and pagination waits for the failed base read to recover.
A failed continuation preserves the accepted rows, selection,
disclosure and scroll context. Its footer shows the original diagnostic and
retries that cursor in the current query. A revalidation with the same cursor
keeps the continuation diagnostic; a new cursor replaces that retry boundary.
Successful continuation gives focus to the first newly loaded message or its
collapsed group only while the continuation control still owns focus. Down and
Up move focus between message buttons in visual order across open project groups
in both the inbox and settled search results. Expansion and the separate
message selection remain under their explicit controls.
Escape on a matching message focuses the original query and preserves expansion
and selection. Escape in the search field closes the search. Search
results never substitute for the native notification projector's complete
active global snapshot. Collapsed rows keep a compact subject preview and may
truncate the timestamp. Expanded rows reserve the first line for the timestamp,
disclosure indicator and row actions. The exact subject, including long
identifiers, wraps across the next line's full text width. The complete localized
date remains available on hover.

Every `work-ledger.connected` frame on the unified stream triggers a canonical `/mailbox` refetch,
so durable items written while the change stream was disconnected converge
without replay cursors or a second client-side history.
The same canonical `project.updated` change on the unified Work Ledger stream
also refetches the current Mailbox query through its existing request owner.
This keeps project-name searches current after a rename without another stream,
synthetic Mailbox message, or name cache. Server search reads the current name
through its existing registered-Project join; it does not add it to stored mail.

The workspace owns one read of the selected task's canonical backend preview
target, even while the Right Dock is closed. The Environment shortcut and fixed
Browser tab consume the same Task, directory, selection and connection scope.
Environment shows a pending or failed read and opens the fixed tab without a
second request. A failed target read offers its original diagnostic and an
in-place retry; the webpage reload continues to operate on the current page.
A new ready target reveals the existing Browser tab through the shared Dock
owner. The first accepted target read is a baseline and does not interrupt task
selection. Preview evidence and the native WebView remain active-panel-only, so
background discovery does not create a hidden renderer or a second target.

The Right Dock Browser and Task Preview have separate identities. Each native
Browser tab owns its live HTTP(S) URL, document title, history, and page state;
the fixed Browser tab can additionally receive the selected Task's preview
mount, while operator-created Browser instances retain independent native
leases. Address fields are available whenever the native browser capability is
available, including ordinary Work and Chat conversations with no selected
Task. Native surface synchronization only mounts, positions, sizes, shows, or
hides the owning tab. A ready Task URL is a mount intent: as soon as it appears,
its Task/target/URL identity acquires a new native surface lease and the host
mounts or retargets the fixed Browser WebView to that URL. Repeated position and
size synchronization within the same lease does not reapply the URL. Explicit
operator URL navigation and history back/forward/reload own subsequent live-tab
navigation.

On desktop, File → New Window and its shortcut request a new application
window through `window.new`. The native host assigns the window identity
and opens the local workbench with the invoking window's current route.
The main document owns backend startup and retry. Additional windows read
the same startup snapshot, share the application profile, and navigate
independently. Closing an additional window checks its unsaved changes and
leaves the service running. Explicit application exit and main window close
retain the application quit confirmation.

On desktop the Browser page is an operating-system child WebView, so Cascading Style
Sheets (CSS) elevation in host Hypertext Markup Language (HTML) cannot cover it.
The Browser ellipsis, Right Dock add and overflow controls, and Environment
Local and branch selectors therefore share one transparent, undecorated Tauri
WebviewWindow per workbench. Menu actions and measurements return to the
owning workbench. The owned window is the single styled menu layer
above the child, measures its rendered content before it is shown, and is
positioned from the trigger's screen geometry with an explicit bottom-end or
right-start placement.
The card alone owns the native menu's theme-aware border and medium elevation.
That elevation is bounded by the transparent window inset so its fade is
complete before the operating-system window clips composition; callers cannot
add a second shadow or enlarge the shared elevation independently.
Toolbar groups keep their complete localized heading on the left and place
their related actions in a bordered, rounded segmented control on the right.
Square icon actions flank the centered current value, and separators plus the
control's overflow boundary confine hover or focus paint inside the control at
every supported UI scale.
The shared menu renderer uses the canonical control-text tier and standard icon
tier for every ordinary item and toolbar action; callers cannot enlarge those
presentation primitives independently.
The branch presentation retains the canonical compact navigation density and a
viewport-derived bounded scroll region. Focus loss, Escape, item activation,
and keyboard navigation own dismissal without moving, resizing, hiding,
closing, recreating, retargeting, or resynchronizing the Browser WebView. The
current menu model is sent through Tauri's real window event channel; selected
item identifiers invoke the existing Right Dock, zoom, branch, and
guest-interaction owners directly. Full-surface Settings and dialogs continue
to use the shared owner-aware native-surface occlusion lifecycle.
The ordinary Web UI consumes that same model through the same
`CommandMenuSurface` renderer and keyboard interactions. Its physical surface
uses the existing Popover primitive for placement, dismissal and collision
handling. Its manual HTML popover host stays inside the anchor's DOM ownership
while the browser top layer prevents ancestor scrolling surfaces from clipping
the menu. Only the menu content receives pointer input. Host selection is explicit through the existing immutable transport
kind before presentation begins; a failed native surface never switches hosts.
One active request and owner cover both mutually exclusive physical surfaces,
and closing removes the owned presentation before delivering its real action.
Native window resets remain local to native-menu.html, while both hosts import
one shared menu card stylesheet.
On desktop, pressing Enter in the address field navigates the embedded WebView.
The trailing arrow is a separate operating-system `open-url` action:
it opens a nonblank normalized address in the computer's default browser
application without retargeting the embedded WebView.

The Browser page meets its stage without a decorative host frame or inset.
In the browser-served workbench (`/ui/`), the Browser tab checks the requested
address against the viewer origin. The accepted probe for the current address,
navigation and connection determines the embedded view. An embeddable final
address loads in an inline frame (`iframe`). A site that blocks framing gets
an explanatory card. A failed probe reports an unreachable address on the
same card, with details when available. The operator can copy the address,
retry the check or explicitly choose **Open in new tab**. External opening is
a separate action and leaves the embedded tab and Task target intact.
Task target and evidence loading and errors keep their existing priority.

On desktop, the native Browser's context menu, stationary-pointer annotation
hint, Document Object Model (DOM) hit-testing, selection outline and comment
panel share one interaction runtime injected into the child WebView. Right-click `Annotate node` and
the Browser menu's annotation toggle therefore converge on the same selected
node/comment result and composer handoff; the host does not render a second
context overlay above the native child. The runtime mounts its annotation
chrome beneath one Shadow DOM boundary so visited-page selectors cannot
recompose its buttons, focus treatment, typography, or menu geometry. The host
projects the active client's
resolved semantic surface, inset, hover, text, border, accent, ring, and shadow
values through the same interaction-presentation command, because the guest
document cannot inherit parent custom properties. Annotation chrome therefore
matches the client theme without a duplicate Rust or guest palette. A pointer
that remains over one page position for 1.5 seconds shows the localized
right-click annotation hint; movement, selection, or another annotation
surface clears it.

Each open Browser tab retains its single component owner across tool selection
and Dock visibility changes. The existing tab record controls that lifetime:
the fixed Task preview is retained only while its exact `browser` tab is open,
and each operator tab is retained by its own dynamic record. Address editing
and live-page state remain local to that owner. Inactive evidence reads and
native actions still follow the existing active/occlusion lifecycle; inactive
panels remain hidden through the shared selected-tab styling. Explicit tab
closure and workspace reset dispose the same owner and perform its existing
resource, controller and native-surface cleanup.

Within one live document, the Elements inspector keeps unsent review comments
by the inspected element's resolved selector, tag, and ID. Selecting another
element or missing a lookup preserves pending comments. Sending a comment to
the composer or clearing it removes only that element's draft. Changing the
browser connection, browser tab, or document (including a reload at the same
address) clears these in-memory drafts.

Conversation HTTP(S) links dispatch one explicit navigation command to the
already mounted fixed Browser panel and reveal that exact tab. The clicked URL
is normalized and shown as the in-flight address immediately, then the native
current-page query becomes the displayed URL/title authority after navigation.
Link dispatch never bumps Task preview discovery, persists a Task target, or
stores a second live URL in the Overlay.

Task-scoped `browser_preview_target` and `browser_preview_evidence` artifacts
remain the canonical Task Preview input and evidence facts. Selecting or
publishing a new ready Task target must mount its URL in the existing browser
tab, even when evidence already exists. Subsequent manual browsing belongs to
the tab and does not mutate the Task artifact or get overwritten by layout
sync. The browser workbench's frame renders the active tab. It creates no
additional Task, Session target or parallel source of preview evidence.

The Screenshot Browser derives every card from the canonical card-tree
screenshot index. Its `ResizeObserver` content width determines how many
`208px` logical minimum-width slots fit at the current UI scale, without a
maximum-column cap. Cards share the available row width and contain the image
inside a 16:10 preview. Virtua remains the row-window owner and thumbnail
attachment requests remain lazily scheduled through animation frames. The Dock
tab remains the only panel title; owner-group headers separate agent, date and
image count. Each card keeps its title and short time, with the full timestamp
available on hover.

Quoting a screenshot stages the selected original as a file in the current
composer. The attachment service checks its canonical reference against the
active project. The original message filename is kept when available, including
duplicate names. User images, tool results and browser evidence use the same
attachment capacity, publication order, selection lifetime and draft ownership
as local files. The operator can review or remove the staged file before sending.
Filtering includes the displayed owner name and label as well as the owner ID,
so a user can find the same group by its localized heading.

The Explorer tool's empty chooser, add menu, tab and overflow titles, and
applicable Environment shortcut resolve the same `explorer.title` as the panel
body. The File viewing/editing tool retains its separate `file.title`, so both
tools have distinct localized names while their canonical IDs remain unchanged.
The selected Project's launcher home also offers a localized Browse files
action, with the same action discoverable in the command palette. App derives
their availability from its current connection and active directory, and passes
stable action/availability readers through the retained Conversation slot. Both
entries use the existing explicit Explorer panel opener; browsing needs no
Task, Chat Session or model execution and retains the current scoped Composer
draft. Both Browse files entries focus the search input in the revealed Explorer
for the current Project. The palette runs this command after its focus scope
closes. Cancelling the palette returns focus to its original owner.
Starting work from that Project's unselected launcher keeps the existing File
and Explorer tabs, their visibility and the live project file draft. Composer
mode changes and a first Chat, Mission or Goal submission use the same workspace
admission and file owner, without a second file reveal or a leave decision.
Changing projects, selecting another work item, directory-free creation,
standalone attachments and external sources retain the existing departure flow.
A directory-free launcher offers its existing Project selection flow
rather than allocating a Project for file browsing. File navigation, dirty
decisions and conditional saves keep their original owners.
Explorer distinguishes an unselected Project from an empty directory or an
empty search. Its existing directory fact owns the localized selection hint,
search availability, shared background/header command availability and the
keyboard-navigation hint. Selecting a Project restores the original loading,
error, row and search presentation through the same readers and mutation owner.
An expanded folder with an accepted empty listing shows a localized status
in its own row. Loading or failure takes priority over a previous empty result.
The selected row's accessible name includes the same status.
When the project root listing fails, its feedback owns the current tree
surface. Individual expanded-folder failures remain available when the root
listing returns and their folders are visible again.
Directory feedback retains the last accepted diagnostic during its next read,
marks that path's Retry as busy, and updates a repeated failure in place by
canonical directory path. When an accepted listing or the root's error
priority removes focused directory feedback, its focus returns to the existing
Explorer search input. Focus outside that feedback stays where the user left it.
The launcher heading keeps its original localized text and complete Project
identity; native balanced wrapping and emergency word wrapping contain it in
the existing layout as the sidebar and tools change its available width.
The locale checker reads strict JSON syntax trees before comparing catalog
shape and placeholders. Duplicate decoded property names within one object,
including nested array objects, carry the original locale/path/offset in a
catalog contract error; separately scoped names retain their ordinary meaning.

Right Dock tabs and their embedded close actions use the shared `32px`
header-control geometry. The Dock-global add and close actions use the same
icon-button density and standard `14px` Icon tier, matching
the rest of the application chrome. The fixed-height tab header and mounted
panel body meet at one quiet divider drawn by the header through the shared
border-width and divider-color tokens. Open tabs use one Chrome-style width
contract: each tab keeps the shared preferred width while space is available,
then all visible tabs shrink evenly to the shared usable minimum before the
existing overflow menu activates. The active tab remains visible. Its exact
tab is removed on close; closing Review also clears the legacy diff
workspace presentation before the canonical tab collection selects the
preceding remaining tab.
Activating a tool closes the controlled overflow menu and hands focus to the
visible selected tab as the same selection settles. Dismissing the menu follows
the shared menu focus lifecycle.
Focused open tabs expose Delete as a direct close action. The close button and
keyboard action await the same completed close result, including the existing
File dirty-draft confirmation; cancellation keeps the tab and its focus owner.
Each close control uses its tab's current title in its accessible name and
in the shared hover and keyboard hint.
The tab and its embedded close control draw their keyboard focus outline
inside their bounds so the clipped strip leaves the outline visible.
Equal titles receive a localized ordinal within their group, derived from the
canonical open tab order. The strip, overflow menu and close controls share
that label; selecting or overflowing a tab does not change its ordinal.
The original page title and tab identity remain intact.
The File decision's programmatic Dialog restores the initiating visible control
on cancellation through the primitive close-autofocus hook. It uses the existing
file resource and connection authority to retire stale focus intent; accepted
leave decisions hand focus to their destination instead.
ContextMenu registers its actual Trigger and Content elements in one local
primitive context and exposes their `aria-controls` / `aria-labelledby`
relationship. Programmatic dialogs launched from a menu item use that existing
relationship to return to the surviving trigger after the menu unmounts.
Kobalte continues to own menu focus and dismissal; the element registration does
not introduce a second focus owner or add tab stops to noninteractive triggers.
The patched context-menu trigger delivers the native event to its registered
callback before opening the menu. Explorer uses that callback for tree and
search rows, so keyboard and pointer menus select the same target. Opening
the menu for an already selected row retains its full current selection.
On first native context-menu opening, the menu's existing focus strategy
places focus on the first enabled item. Activation and dismissal remain
separate user actions. Explorer actions use the shared menu item's focus
contract, with disabled items excluded from native tab navigation.
Menu items consume their Enter or Space default action before dispatching
selection, so newly focused dialog controls receive only subsequent input.
The Mission card's delete confirmation returns focus to its own surviving
Open Mission button when that button remains available.
When another decision opens while a modal Dialog is closing, the shared opener
resolver follows that closing Dialog's existing return-focus owner. The Content
element registers a getter for the same owner; it does not store a second focus
snapshot. Open dialogs remain focus boundaries. File's dirty-draft decision
uses this resolver before recording its existing target/authority-bound intent,
so cancelling a chained rename decision returns to the surviving Explorer row.
After actual removal, the existing Dock reflow frame restores focus to the
canonical selected visible tab, or to Add tool when the collection is empty.
Opening a tool from the empty chooser captures that initiating button before
the chooser becomes hidden and uses the same reflow frame to focus the newly
selected visible tab. Ordinary tools and a new Browser tab keep their existing
creation callbacks and identities. The add menu retains its primitive's own
focus lifecycle; a tool body that has already acquired focus keeps it.
The File pane names its close action with the current original file title in
the current interface language. Its Close file action uses the same focus selection after a
successful close and its resulting layout frame. Its content-side entry must
not leave focus on the removed editor; navigation admission keeps its own
destination focus. Both presentation entries preserve focus already moved by
the operator and retire the intent when the captured Dock is hidden or gone.
The tab strip retains only the initiating element as a short-lived focus intent
and respects an operator who has already moved focus. Disposing the Dock cancels
that reflow frame.
The same main UI operation reporter exposes its handled completion promise so
this interaction can observe completion without another close/error path.
Closing the whole Dock restores its focused descendant or resizer to the
visible conversation header toggle before making the Dock inert. Focus already
outside the Dock remains with its owner; Settings and Mission Board navigation
retain their destination focus. File presentation observes only the canonical
open flag and explicit reveal revision through Solid's `on` utility. Reading the
current primary surface inside that handler cannot turn a page switch into a
new file reveal. New and repeated explicit file requests still reveal the File
tab through the existing opener. Explorer move and rename receipts update an
affected open file's target in place, leaving Explorer active for its existing
selection and focus handoff.
Compression does not change tab density, ordering, selection, close behavior,
or focus ownership. Open-tab membership preserves insertion order while one
selected-tab ID independently owns activation, so switching tabs never moves a
tab to the right edge. Its resting selected surface consumes the Right Dock
active token as a restrained theme-accent wash while Kobalte marks the selected
tab as highlighted; pointer hover alone repaints that selected surface through
the shared semantic tab-background variable.

The `+` trigger and a double-click on genuine blank tab-strip background open
the same parent-owned native styled add menu. The double-click does not infer
Browser intent or create a tab; the operator's menu selection remains the sole
user-addable tab creation path. Browser entries selected from that menu still
receive their independent native tab identity. Hidden-tab overflow uses the
same surface and preserves canonical tab order and selected identity.

The Composer's Code/Work control, active conversation context badges, and model
trigger share `--oc-density-chip-height`; the send/stop action alone uses the
larger `--oc-density-icon-button`. The model Listbox groups the canonical
connected-provider catalog and renders each model's canonical label once on
one line. Its fully-qualified `<provider>/<model>` ID remains the selection
value and tooltip; the visible label also supplies keyboard prefix navigation.

Right Dock layout storage is shared by pages on the same server and project.
Each page observes its own restorable layout, including passive restoration.
A fresh timestamp or a reconnect with unchanged layout under the same authority
does not represent a layout edit. A later local layout change still updates the
shared record through the existing debounced save.

Navigation to a known project passes its directory to workspace admission
before reconciling editors. Returning to the same project retains its writable
files and keeps layout saving active. Explicit same-project work navigation
reveals the primary panel by exiting full-width tool mode. Cross-project
departure still protects the outgoing layout while its editors close.
When switching projects or entering one from the directory-free launcher,
the incoming tools restore alongside the primary
panel, including the active tab, split and divider ratio. A cold open can
restore full width. Restoring a project file is passive and leaves keyboard
focus with the current interaction. Only explicit file reveals request focus
in an editor or preview.

The Right Dock split ratio records the user's last divider adjustment.
Dragging, keyboard adjustments and explicit resets use the current physical
bounds. The grid and separator accessibility values use the same bounds for
display. A temporary resize or axis change preserves the saved ratio so the
panes return to the preferred proportions as soon as space permits.

Right Dock width has one persisted source, `rightDockWidth`. Its runtime
renderer, pointer and keyboard resizers, and Cascading Style Sheets (CSS)
maximum all apply the same bounds: the Dock keeps the shared workbench-panel
minimum, never exceeds the shared Dock maximum, and reserves the canonical
`--ui-chat-min-width` plus the separator when the available Workspace can fit
both reading lanes. The shared desktop allocation above first releases Projects
when necessary; only a Workspace narrower than the two lane minimums lets the
Conversation shrink further. Restoring an older wide Dock preference uses these
same constraints.
The Dock separator exposes its current constrained rendered width and the same
minimum/maximum through ARIA range properties. One resize observer follows the
Dock and workspace geometry, coalesced by the existing animation-frame scheduler;
open/close and width rendering use that same semantics projection. Closed handles
retain their existing hidden/focus behavior and omit the active range. Observation
and pending frames end with the main application lifetime. The stored width,
pointer/keyboard behavior and layout bounds remain the original owners.
The separator's existing five-pixel pointer reach on either side of its visible
line stays unclipped by its own box. It does not consume additional layout width;
the closed separator keeps pointer events disabled.

## Inline Interactive Artifacts

Conversation message cards can render durable interactive content without
using the Right Dock Browser Preview. A real tool publishes one strict
message-owned `interactive_artifact` row and returns an
`interactive-artifact` display part. The Session processor commits that part
with the real tool outcome and Sources in one transaction. The message part
contains the artifact ID and a `toolPartID` binding to the completed invocation;
its own Session identity and the active project directory provide
route scope. The session artifact route remains the only payload source across
live display and replay, so standalone Chat, task conversations, Mission,
delegated workers, and active expert-squad agents share the same protocol.
Title, summary, compaction, and control roles do not receive the publisher.
The exact artifact-body GET route requires Project identity and the persisted
Project/Session/Message ownership join. Reading an existing payload does not
require an executable model configuration. MCP App host requests and capability
event routes retain their runtime authority.

Each payload selects exactly one of twenty versioned renderer identities.
Nineteen are declarative native renderers: `document@1`, `table@1`,
`candlestick@1`, `chart@1`, `diagram@1`, `code@1`, `diff@1`, `media@1`,
`file-preview@1`, `map@1`, `notebook@1`, `presentation@1`, `spreadsheet@1`,
`dashboard@1`, `timeline@1`, `network@1`, `tree@1`, `terminal@1`, and
`model-3d@1`. `mcp-app@1` is the twentieth identity and remains the generic
application surface for forms, approvals, workflow mutations, collaborative
editing, whiteboards, and domain applications. The Overlay uses its safe
Markdown renderer, TanStack Solid Table, Lightweight Charts, Vega-Lite,
Mermaid, CodeMirror, PDF.js, MapLibre GL, Reveal.js, Univer Sheets,
vis-timeline, Cytoscape.js, xterm.js, Google `<model-viewer>`, or the official
Model Context Protocol Apps bridge. Heavy renderers are loaded only when their
artifact is visible. It never infers a renderer from a title, file extension,
URL, or HTML content. Sorting, filtering, pagination, code editing, slide and
sheet navigation, graph/timeline/tree exploration, terminal transcript search,
3D camera control, and other interactions remain presentation-only. Table, Tree
and Dashboard reading intent uses the bounded conversation presentation owner below;
editable Code source uses that same UI state store's globally bounded set of
200 recent edited readers. Its canonical reader identity and API authority
revision own the local source across virtualization, refresh and view changes,
including independent Project Deliveries readers. The original publication
remains immutable; the editor, modified status, Copy and Download consume the
same local source. Restoring the published content releases its draft. Drafts
remain memory-only and can retire on cache eviction or page reload; Copy and
Download provide explicit saving. Editable Spreadsheet readers use the same
UI store's separate bounded set of 200 retired workbook snapshots, keyed by
canonical reader identity and API authority revision. Before disposing the
mounted Univer instance, the reader retains its complete public `save()` data
as JSON; its next mount creates a workbook from those values, formulas, formats
and sheet definitions. Active editing remains in Univer; this is memory-only
retirement state, released on eviction or page reload. Leaving the workbook's
focus scope commits the active cell even if navigation keeps the reader mounted
in the background. Export and disposal await that same edit and its formula
results before taking a snapshot. A newer revision from another reader
or a change of API authority invalidates that final write. Replacing a reader
to apply another reader's revision disposes it directly.
Editable Spreadsheet readers expose localized Undo and Redo buttons in the
existing artifact header. They invoke the mounted Univer Facade commands;
disabled states project its native `IUndoRedoService.undoRedoStatus$`, and the
reader unsubscribes before disposing that instance. The native instance owns
the command history, while retired snapshots retain workbook data only.
Mounted workbook CSV serialization reads
the native `save()` snapshot through one `artifact-spreadsheet-export` service.
Univer's public `getOriginCellValue` decodes rich text, removing its document
terminator while preserving user spaces, tabs and final paragraphs.
When a `CellValueType.BOOLEAN` cell stores a number, the export compares it with
`BooleanNumber.TRUE` and passes a boolean to the shared CSV writer. Ordinary
numbers, literal strings and decoded rich text retain their values. Current
Boolean formula results follow the same type contract. All values feed the
same CSV escaping, range limit and
filename allocation used by other artifact exports. This service stays within
the lazy workbook dependency graph; ordinary artifact exports do not load Univer.
Presentation readers use
a separate 200-entry memory-only retirement record under the same canonical
publication identity and captured API authority revision. Before destroying a
successfully initialized Reveal instance, they retain its public native h/v/f
indices, notes visibility and notes scroll offset. The next mount restores the
native slide and notes configuration, then applies the notes offset after the
first native layout. Active navigation remains exclusively in Reveal; paused,
overview and external preview panels are not reading return state. Normal slide
changes still start that slide's notes at the top. Other renderer-local choices
retain their existing lifetimes.

Bounded reading records share one atomic store modifier: refreshing a canonical
reader key moves that actual key to the newest position before applying its
existing entry bound. Reconciliation of a reordered copy is not an eviction
policy, because it preserves existing object key order. Refreshing even an
unchanged value renews its retention order; other retained entries keep their
values and identities. This applies to local Code/Spreadsheet/Presentation
retirement and conversation card/disclosure/source/tool/artifact/side-chat
records at 200 entries, and main reading positions at 50. Conversation selection
and persisted-card storage-index eviction keep their existing separate bounds.

Native Tree query uses the existing artifact presentation record, and each
branch uses the existing bounded disclosure record under its artifact/node
identity. The shared content owner derives the same required artifact-reader
identity for Table, Tree and Dashboard: actual Session/artifact for a publication, and
Task/canonical resource locator for an inspected file. These choices follow API
authority/source isolation and survive preview closure or work selection changes
within the retained 50-conversation/200-entry memory bounds; reload persistence
is not added. Branch defaults follow defaultExpandedDepth or a current query.
Only a changed normalized nonempty input expands its actual matching ancestor
branches. Mounting the same query preserves a deliberate collapse; clearing
shows the complete collection with its current branch state. Branch activation
uses the native disclosure toggle and its existing bounded record. The pure tree search supplies the
same declared-node/ancestor set to filtering and query navigation. Query identity
and indexed labels, descriptions and scalar metadata reuse the shared text-search
service's NFC normalization and pinned Unicode simple case fold. Every whitespace-separated query term
must occur literally within that same node's original joined fields, using the
shared all-terms matcher. Matching nodes retain their real ancestor paths. It also serves
the JSON artifact inspector; published nodes, original JSON text and their
existing complete exports retain their own data contracts.
Each published Tree node also exposes its original scalar metadata in a compact
native properties disclosure, with original keys, order and scalar content.
Zero, false, null and an empty string remain distinct readable values. Property
keys and values participate in the same literal content search. A new normalized
nonempty query reveals the visible nodes' properties through the same bounded
disclosure owner; retaining or clearing that query keeps deliberate reader choices.
The controls and counts follow the current interface language; authored keys and
values keep their identity. JSON inspector nodes retain their existing typed
label/description projection and original-text export.
Tree branch summaries keep the native disclosure indicator beside a shrinkable
text column, with the original description below its label. Both branch and
leaf content wrap otherwise unbroken names and descriptions within the reader,
preserving original characters and whitespace instead of abbreviating data.
Tree reading focus uses the same bounded artifact presentation record under its
current reader identity. A single visible node participates in the node Tab
sequence; an unavailable retained node derives that entry from the first visible
node without moving focus out of search. Up/Down and Home/End follow the visible
depth-first projection of the same source sibling order, filtering and branch
state. Right/Left activate the native branch toggle or move to a real child or
parent; Enter/Space activate that same toggle from a node. Properties retain
their separate native Tab and Enter behavior. Focus has an original-node name,
description and row indicator; it is not a selection or a source mutation.
Parent tree items expose the same current expansion state. Keyboard hints follow
the active interface language. Reload persistence and character type-ahead are
not added.


A directly inspected snapshot resource exposes Browse source snapshot in its
file information. Its verified resource reference supplies the exact snapshot
identity and Task to the existing read-only snapshot inspector in a Dialog.
The source collection can include inputs beyond the formally declared
deliverables; the completion declaration remains the delivery inventory source.
The ready resource owns this window, and source retirement closes it.
The snapshot list and each selected file content own a shrinkable single-column
grid with a zero track minimum. Intrinsically wide tables or code remain inside
their renderer's local scrolling area; they do not widen the file frame, move
its actions outside the viewport or stretch surrounding prose. The same content
boundary applies to inline and project delivery inspection.
Each confirmed file content mounts its renderer inside a local error boundary,
before initializing format-specific reactive computations. A file-format or
renderer failure keeps the original localized diagnostic in that content area;
the snapshot resource list, filter and selection remain available. The existing
keyed ready-resource owner supplies a fresh renderer boundary when another file
is selected. The outer inspector boundary retains errors in the snapshot or
inspector structure itself, with the same diagnostic presentation.
The content owner retains complete verified original bytes independently of its
display text. The shared text decoder selects an explicit BOM, declared charset
or UTF-8 and consumes only the leading encoding signature; internal characters
remain data. A decoding error stays local while the original resource remains
downloadable. Resource buttons and Table, Tree, Document and read-only Code
toolbar exports all use the same owned original Blob, preserving source encoding
and bytes. Task resources retain their normalized media type contract. Generated
publications and editable Code retain their existing exports.
A file already selected inside that snapshot stays in the current browser. Snapshot
query and selection use their existing bounded presentation owner. Localized
window captions do not change the original read-request identity.
Explicit local file links in formal Markdown resources retain their original
encoded destination alongside the shared file-reference attributes. That text
owner consumes its native bubbling click before the project-file delegate.
Document links and lazy images share one immutable URI resolver: the document's
parent path, accepted snapshot identity and resource tree select a complete
resource reference, with one URI decoding pass. File navigation opens the
existing source-snapshot Dialog; within it, links update the existing resource
selection and one canonical file-location intent with its reveal revision.
All content reads retain the accepted
API authority and project directory. A missing or invalid resource reports its
error beside the available resource picker. Markdown section intents use the
same rendered-heading reveal and localized missing-section feedback, moving
focus once per successful intent. Manual resource selection clears that intent.
These links use immutable resources and their original-byte exports.
Source citations split their encoded path and location with the shared
file-reference grammar before that URI resolution. Both `path#L15-L18` and
`path:65:1` supply the existing canonical inclusive range and optional column.
An explicit source range on readable text uses the same read-only CodeArtifact,
including when the file's normal presentation is a table, tree or document.
CodeArtifact forwards the range and reveal revision to the existing CodeEditor
layout, cursor, highlight and focus owner. Repeating an explicit citation creates
a new reveal revision; manual selection returns to the file's normal renderer.
Markdown sections retain their existing document-heading reveal. Image readers
keep their URI fragment semantics independently of file-citation parsing.



The Right Dock delivery inventory opens its existing preview Dialog from the
actual selected row and returns focus to that connected row on close. Environment
Information closes its Popover when launching this same inventory panel. Selection
epoch or API authority retirement closes the owned preview. File resources and
interactive publications share this same close lifecycle. The shared Dialog
retains its connected, visible and current-focus checks; nested source previews
keep their own opener within the still-open delivery preview.

Both message delivery rows and the Right Dock inventory label resources with
their original relative paths, so an input and an output sharing a filename
remain distinguishable before opening them. Interactive publications retain their
complete authored titles. Existing bounded text layout, metadata, exact locators,
original-byte downloads and preview focus ownership remain unchanged.

Delivery previews and their nested source-snapshot Dialog share one bounded
scrolling body below the existing Dialog header. The form itself is not a scroll
container; keyboard navigation and native focus reveal scroll the owned body
while the file identity and Close action remain visible. File resources and
interactive publications use the same body, preserving each renderer's own
reading, expansion and original-export controls. Inline readers and other Dialog
forms retain their existing scroll owners.

Native Network keeps the declared Cytoscape layout and includes node labels
in native spacing. Breadth-first graphs follow edge direction when all edges
are directed and every node is reachable from a source. This separates the
branches of a split and merge so their relationships can be selected individually.
Narrow readers retain the same spacing as the inline reader
for breadth-first graphs with relationship labels. Node and relationship
labels offer Unicode word boundaries to the native line wrapper, including
in continuous Chinese text. Relationship labels use a narrower line width
to separate adjacent midpoint captions. These break opportunities exist
only in the renderer's style mapping. Search, details, copy and export use
the original text. Cytoscape owns layout, anchors, label bounds, rendering,
fitting and selected-edge contrast.
Network search derives one matching node-ID set from each published node's original
ID, label, group and metadata keys and JSON scalar text. Every whitespace-separated
query term must match literally within that same node through the shared all-terms
matcher with NFC normalization and pinned Unicode simple case folding. Original fields retain their values;
adjacent nodes, edges and mutable graph annotations do not supply query terms.
That set drives native graph highlighting and the
localized status count; adjacent context nodes do not inflate the match count.
Zero matches report an explicit localized status while preserving the graph's
dimmed context, search controls and complete published-data export.
Native Network retains one transient automatic fit scope: the full graph or
current search context. Cytoscape's own resize event reapplies that fit when
the mounted canvas changes size, including workspace expansion and return.
User drag-pan, wheel zoom or pinch zoom enters manual camera mode. On resize
or restoration, the reader preserves the model point at the center and scales
zoom by the ratio of the new and old shorter canvas sides. This preserves the
visible model span on that axis and makes an aspect-ratio round trip reversible
within the native zoom limits. Explicit Fit, clearing or a new search requests
the corresponding automatic scope again. The host uses the last applied viewport
dimensions for this projection. Cytoscape owns the live pan and zoom.
The graph input boundary creates library-owned mutable element data, including
independent node metadata. Theme annotations and other graph mutations stay in
those elements; the original API payload remains the sole source for copy and
JSON export.
Network's private element projection scopes node and edge IDs separately within
the native graph's shared identity space and maps edge endpoints through that
same node projection. Published nodes and edges may share an ID across their
collections; all authored identities, endpoints and JSON exports remain original.
The native copies retain their source `originalID` for search and selection;
internal graph IDs do not become published or displayed business identities.
Network's native node and edge select/unselect events project the complete current
selection into one transient source-ID record, with separate node and edge
collections. Details resolve those IDs against the original published collections
in authored order, including every selected node's ID, optional group and declared
metadata, and each selected edge's ID, original source/target, direction and weight.
An omitted edge label uses a localized type heading, and an omitted weight is
explicitly undeclared rather than the graph's drawing default. JSON scalar text
preserves original types and values; numeric weights, product labels and both
selection counts follow the current locale. Native selected edges have distinct
theme-aware line, arrow and label contrast.
The bounded, keyboard-focusable detail region scrolls independently under the
canvas, with a third expanded workspace row. Cytoscape retains sole ownership
of selection, camera and layout; the read-only detail projection does not own
selection or export library theme annotations, and retires with the mounted graph.
The Network query uses the existing bounded API/source-owned artifact display
record and the actual Session/artifact reader key. Returning to the reader
reapplies that query through its same matching and native neighborhood styling.
An explicit clear stays empty. A completed graph captures its native node
positions, selected private element identities, pan/zoom and automatic fit scope
only when retiring, in the existing memory-only 200-entry reading bound keyed
by captured API authority revision and the actual Session/artifact reader key.
On return, native preset layout restores those positions and native selection
events rebuild the same source-owned details. A manual viewport is restored
without an initial query fit; an automatic scope resumes its existing fit and
resize behavior. Subsequent searches and explicit Fit retain their existing
scope changes. First visits use the published layout. The mounted graph remains
the sole owner of selection, layout and camera; the retired record stores no
payload, labels, metadata, theme or second active selection index.
Explicit Previous/Next node actions cycle through the matching native nodes in
authored order. Enter and Shift+Enter in the search field invoke those same
actions without moving focus or consuming input-method composition. The first
selected matching node anchors navigation; without one, forward starts at the
first match and reverse at the last. Each action delegates replacement selection
to Cytoscape and reapplies the existing search-context fit. Zero matches disable
navigation; an empty query matches all nodes. There is no parallel active-result
index, node data or selection owner.
The stable, localized Clear selection toolbar button delegates to Cytoscape's
current selected collection and native `unselect` operation. Its existing events
update the same node/edge detail projection; clearing an empty selection is idempotent,
and clearing details leaves keyboard focus on the same toolbar button.
The localized Center selection action pans to the native selected node/edge
collection at its current zoom. It is enabled by the same selection projection
as the details and delegates to native `center`, keeping that selection and
query. Centering enters the existing manual camera mode, so resize and reader
return retain the resulting native viewport. Distributed selections are centered
as a collection; the current zoom determines how much of that collection is visible.

Terminal transcript search uses one native SearchAddon: Enter and the next-match
button invoke the same forward navigation, while input edits retain incremental
search. Clearing delegates the empty term to that same native search operation,
which retires both decorations and the selected match, restoring full-text copy.
Its metadata grid stays within the artifact width: the working directory wraps
on its own row, followed
by the shrinking command and visible exit status. The original command remains
available through its native title; immutable output and full-text exports retain
their published content.

Native Diff retains its existing 220–560px inline reading budget and
fills the available body when expanded. The library's cm-mergeView root owns
the scrolling within that host; the outer artifact does not scroll its growing
editor content. Merge's native automatic editor/scroller heights remain intact,
while side wrappers clip content without becoming nested scroll containers.
Both sides share the designed scroll owner, allowing native sticky search panels
to stay with the visible reading area. Published text, read-only access and patch exports retain
the same source.
The native Merge spacer calculation retains a decoration on both sides at each
existing unchanged-range alignment point and at the document tail, including
zero-height spacers. This preserves text height-map boundaries as wrapping and
viewport measurements change; removing a spacer must not repartition estimated
offscreen text and invalidate the calculation's height offsets. The existing
full-document traversal, viewport synchronization points and native scheduling
remain authoritative. The shared CodeEditor height estimator is unchanged.
When that reader retires, its canonical artifact identity and captured API authority
retain one bounded reading record: each side's native selection and own scroll
snapshot, shared line wrapping, the actual Merge root scroll position, and the
positions from public unchanged-section expansion effects. Returning supplies
native selections through Merge's EditorState configurations and dispatches
the saved native scroll and real expansion effects after construction. This
preserves initial folding around the default cursor instead of introducing
a synthetic explicit-selection transaction. It does not pass
EditorView-only constructor options to Merge's EditorState configurations.
The shared root restores while its native layout settles, then actual input,
Find or wrapping changes take control. Cleanup retires listeners and measurements
with the view. Both side queries retain their existing independent query owner.
The existing explicit-selection Merge behavior reveals the current selection in
unchanged text. A public expansion on either side records the corresponding
positions on both sides through a native ChangeDesc built from that mounted
Merge's actual individual changes. This also covers sibling effects from search
and selection, keeping restored common sections paired as selections move.
Focus, open panels, undo, syntax folding and
reload persistence are outside the reading record; published source and patch
exports keep their original producer. This owner uses the existing 200-entry
retention bound and stores neither a second document nor a complete EditorState.

Native Table cells format actual booleans, numbers and dates with the current
product locale. Boolean columns do not apply truthiness to mixed scalar source
values: a string `"false"` remains that string in a boolean column. The shared
pure presentation owns display text and same-row term search across original and
formatted values. Queries split on whitespace; every literal, case-insensitive
term must match a declared cell in that row, in any order. Undeclared keys and
other rows do not contribute. Native number formatting preserves the representable value's
significant digits instead of applying the locale formatter's default three
fraction digits; grouping and separators still follow the product locale.
Declared date columns compare parsed instants, including timezone offsets,
through a column sorting function in the native TanStack model. Display and
comparison share the same scalar date parser. Equal instants retain source order;
null, missing and unparseable values form a stable group after valid dates in
ascending order, with group order reversed for descending. An explicit source
cell comparator takes precedence, including canonical CSV text/decimal ordering.
Only source strings enter date parsing. Numeric and boolean cells retain their
original scalar display and join the stable unparsed group; a declared date
column does not assign a time unit or calendar identity to numeric placeholders.
Declared string columns compare their displayed text through the current-locale
numeric `Intl.Collator`, retaining complete long digit sequences and natural
numbered-label order. The comparator belongs to the same presentation as cell
formatting, so filtering and collection size do not select another algorithm.
Collated equals retain source order. This is text collation; signed decimal
source cells continue to use their explicit source comparator.
Declared number columns compare actual finite numbers, and declared boolean
columns compare actual false before true. Other source scalars stay in one stable
unparsed group after valid values in ascending order, with group order reversed
for descending. Numeric strings and boolean-like strings retain their source
type and display. Number, boolean and date comparisons share the stable parsed-key
ordering policy, including missing cells. Every declared type selects its explicit
comparator independently of the current filtered sample; source comparators keep
their existing precedence and string missing-cell policy remains unchanged.
Original cells and complete-data exports retain their source values and order.
Every declared column can participate, including boolean or
initially empty columns. TanStack registers the whole-row predicate through the
first declared column, evaluating it once per row while it reads all declared
cells. Its native filtered row model still owns the matching collection.
Blank queries use its native unfiltered row model without evaluating cell text.
Query, current presentation and declared columns
derive one controlled filter input, so locale changes refresh matching rows as
well as cells without replacing the mounted table's query or sorting state.
Table query, sorting and page index belong to one bounded reader presentation
record, scoped by the captured API authority and the required renderer key.
Keys use the real Session/artifact identity for publications, Task/canonical locator
identity for delivered CSV resources, and the accepted resource identity for text
previews. ZIP text uses its accepted archive scope and original central-directory
index, including duplicate names. These controls work in Project browsing and
draft previews without a selected conversation. Closing a preview or returning to
the same reader restores that intent; filenames, titles and the currently selected
conversation do not identify a Table view.
Immutable derived sorting and pagination inputs bridge the retained Solid store
to TanStack's controlled state and native update functions. TanStack remains the
sole row-model and pagination implementation. On mount the native page setter
restores the remembered index within its actual page count; subsequent pre-pagination model changes through
data, filtering, sorting or locale-aware matching start on page one. Page size
remains 50 and ordinary page navigation does not change that model. These reading
choices remain in memory, following the existing 200-reader bound and refresh order
used by resource reading state. The oldest reader retires when that bound is reached.
The shared Table toolbar offers a localized Reset view action. It clears the
current source's retained query and sorting and returns to page one through the
same presentation record. The action is enabled for a changed query, sorting or
page, including page-only navigation; at the original view its stable button is
disabled. Publications, resource previews and embedded tables share this action.
Original rows, source bytes, other presentation fields and other source scopes
retain their existing owners.
When a Table query or sorting is active, its toolbar explains in the current
product language the original and current-results download scopes. Its existing
download menu keeps the original export first and appends a localized Current
results CSV. The latter reads original scalars from the same TanStack instance's
pre-pagination row model: all matching rows in the current sort order across
every page, or only column headers for an empty result. It does not build a
second filter, sorter, table instance or retained row snapshot. Embedded tables
keep their host's original download scope without a separate export menu.
The shared publication tool and Chat/Work guidance state both scopes: the
original generated CSV includes all declared columns and published rows in their
published order, while Current results reflects the complete filtered/sorted
collection. Copy retains the first original export. They distinguish generated
CSVs from an unchanged canonical input-file download.
This guidance also states the existing CSV text escaping: strings starting with
formula-like prefixes receive a leading apostrophe, including negative decimal
strings, while numeric cells retain their numeric representation. Canonical
source downloads retain original bytes. Both generated Table scopes use the one
artifactTableCSV column mapping and artifactCSV serializer, with existing file
name sanitization and collision handling. Export content is generated by the
existing action supplier; the original renderer plan remains lazy.
Authored labels and exported payload values retain their original identities.

Editable Code asks the operator to copy or download to save local edits and
derives a modified marker from its one current source against the published
payload. The bounded canonical source owner above retains edits across renderer
recreation. It does not write a durable draft or mutate the original publication.
Copy/download continue to export that current source.

Spreadsheet passes its canonical payload identity to the shared Frame while its
custom export accessor continues to read the currently mounted workbook. Cell
schemas distinguish literal values, including a real null blank, from
formula cells with an optional cached computed value. The same explicit object
union supplies publication Tool declarations and persisted/API validation;
Provider optional-null placeholders do not become a second literal value on a
formula cell. Existing stored cell shapes and formula calculation remain intact.
Product language changes update that same Univer instance through its public locale
service and the already registered language packages; they do not recreate the
workbook or replace edited cells with the published payload.
The ready Spreadsheet exposes a current-language “Fit columns to content” action
through its existing Frame header. An explicit activation reads the active
worksheet's current data range and calls Univer's public `autoResizeColumns`
for those columns, using the same mounted workbook and native measurement.
It is available for read-only and editable sheets and keeps their cell values,
formulas, formats, selection and permission ownership. Other sheets and reserved
empty columns retain their layout. This local layout action adds no publication
change, automatic resize, separate width cache or persistent editing state.
The shared ArtifactActions owner forwards current copy/download failures to its
Frame as well as the diagnostic log. Frame feedback stays inside the current
artifact workspace, with complete diagnostics and current-language summaries;
source, authority or selection changes retire it. Displaying feedback never
evaluates an export supplier. Spreadsheet published and mounted exports share
one size guard and structured SpreadsheetExportLimitError, preserving the
worksheet identity and actual used cell count for localized recovery guidance.
Editable spreadsheets show a current-language note before editing: edited sheets
must be downloaded to save local changes. CSV exports preserve cell values rather than workbook formulas or
formatting. A local column layout gives the note its natural height and the same
mounted workbook the remaining expanded-window space. This guidance does not add a
durable draft, a dirty-state owner or a navigation prompt. Retired editable
workbooks use the bounded snapshot owner above; returning creates a fresh Univer
instance from the complete snapshot. Undo history, active sheet and cursor are
instance-local; simultaneous editing in separate views does not merge changes.
The installed Univer locale packages own sheet-tab, worksheet-bar action, Sidebar and notification
accessibility names. Their mounted components redraw from the same locale
service with the existing disposable update binder. Sidebar projection includes
the current locale in its memo inputs, so keyed labels and render-time panel
text refresh without replacing component state, width or the workbook. Previously
translated titles and stored translated panel state remain separate consumer
contracts; this does not claim every panel snapshot is locale-reactive.
Worksheet-bar add, all-sheets and overflow-scroll buttons keep their native
commands, permissions and keyboard behavior, with localized names and titles
provided by those same installed locale packages.
The native sheet zoom control exposes its existing 10–400% range and live
percentage as a named slider. Arrow keys use the same ten-point step as its
buttons, Home/End select the existing bounds, and the native reset button keeps
its focus outline visible outside the thumb. Zoom names follow that same locale
service; the existing editor-active flag disables the slider, reset, step and
percentage controls together without changing worksheet zoom commands.
The same native Slider owns one abortable window-listener group per drag.
Its initiating pointer identity scopes movement and pointer termination; release,
cancellation, leaving the window and window blur retire that group. A subsequent
drag, editor-driven disabling or component disposal retires its current owner.
Native coordinate mapping and worksheet commands remain the only zoom path.
The same native DefinedName component names its address-or-name input from the
installed accessibility catalog and its dropdown from the existing defined-name
label. Its original dropdown trigger is a native button, so Tab, Enter and Space
reach the action through the existing Dropdown owner. The component subscribes
to that same locale service; changing language retains its current address,
selection, edit state and workbook rather than rebuilding or projecting host DOM.
The shared hidden document input returns editing focus with `preventScroll`,
so focusing this keyboard proxy does not scroll an enclosing Chat to its offscreen
position. Docs and Sheets retain their explicit internal cursor and selection
reveal controllers; visible controls retain their own native focus behavior.
This contract concerns ancestor scrolling, while button activation focus is a
separate policy.
Native buttons retain focus before activation: the shared layout listener returns
only layout/canvas proxies to the editing input. Generic Design buttons and
SheetBar buttons use their existing native activation and context updates.
Explicit menu/command calls to the layout focus service still return to editing
after their actions; dialog return-focus and non-button links keep their own
existing contracts.
The protection panel keeps the locale key in both List Add and successful Detail
Confirm title producers. Its range error is derived from the current ranges by
the existing checker at render time, and that same result governs display and
Confirm. Description, choices, workbook and original validation order remain
owned by their existing state and services.
Protection rule cards use the existing Univer dark hover surface, and their
Edit/Delete regions use its existing dark operation surface. Rule descriptions
use the same theme’s dark foreground variant. The mounted list and ThemeService
supply these variants in inline and expanded views while retaining the
existing rule identity, actions, locale and range drawing. No Host colour
override or separate theme state supplies the protection card.
Design Dialog close names consume the existing ConfigContext locale projection.
ConfigProvider resolves optional locale input from the complete published en-US
design resource and supplies Dialog.close; all nineteen language resources
declare that field in each published format. A mounted Dialog reads that same
Context on language changes, retaining its input and existing Radix close action.
No Host dictionary, extra locale subscription or renderer remount supplies it.

Shared artifact action controls preserve native focus while an operation owns
their busy state. Native disabled is reserved for genuinely unavailable actions;
ARIA disabled/busy and the existing operation owner describe transient work.
The existing disclosure owns Download open state, admits opening only when
available, and always admits closing. Resource identity, project selection and
abort ownership still decide whether a completed export belongs to the current
view. Visible type badges use the current payload renderer and the product
locale catalog; technical kind attributes retain their stable styling identity.

Menu keyboard activation uses the shared Kobalte scroll primitive. When root
overflow is locked, each completed scroll step continues from the current scroll
ancestor’s parent, so traversal advances toward the root. The dependency patch
keeps the existing inclusive getScrollParent contract and normal native scrolling;
in-app expansion uses the same trigger, portal and mounted artifact renderer.

The nineteen model-publishable renderers have one canonical payload validator.
The search-native Provider Tool projection factors their shared
`schemaVersion`, `title`, and `presentation` fields once and keeps only the
renderer-specific shapes in its discriminated union; it delegates all
cross-field refinements back to that canonical validator before persistence.
This is a size-bounded ABI projection, not a second Artifact schema. It keeps
the exact publication leaf revealable beside the permanent
`capability_search` definition without weakening the payload or raising the
shared Harness budget.

A completed conversation turn that owns an `interactive-artifact` part remains
expanded by default so its only renderer stays mounted and the published work
is immediately visible. The existing conversation disclosure remains the sole
operator override: an explicit collapse still wins across replay and runtime
status changes. Completed text-only turns keep the compact default. This
visibility rule is renderer-independent and does not inspect tool names,
titles, prose, or payload content.

Artifact inspector previews use one current request owner for connection
authority, owning Project directory, Task, exact locator and title. The existing
reader returns content together with that request; only its matching successful
ready result supplies title, filename, content and export. Pending/error/removed
targets retire the previous displayed renderer. Equivalent semantic requests
retain their owner; a genuine snapshot request change retires its resource
selection and search along with the renderer. The same helper owns outer and
selected-resource loading, without another cache, reader or directory resolver.
The local error boundary contains the request-owning body and child renderers.
Root and selected-resource read failures use the shared localized Feedback with
the complete original diagnostic in Details and an explicit Retry action. Retry
refetches the same current resource through its existing request owner and abort
controller; loading/error states retire previous renderers as above. Rendering
failures keep a separate localized display summary and original Details rather
than claiming that a failed renderer is a successful read. Project delivery
previews expose the existing Close action in their ordinary Dialog header,
alongside the same Escape/backdrop and focus-return ownership.

File content and snapshot browsers share one localized File information
disclosure, closed by default. Native details owns its expansion. Its definition
list presents the original media type, locale-formatted byte count and complete
SHA-256 checksum as readable, wrapping values; hover is not required to read
the complete checksum. The content renderer, snapshot selection and request
owner retain their existing identities when this disclosure opens or closes.
Resource byte counts in the same inspector use the current locale.

The current conversation remembers delivery expansion, output list expansion
and delivery record expansion by scope, task and settlement event. When a
Mission receipt moves to the latest visible reply, the same delivery stays
open. Other settlements start collapsed. The receipt still determines the
catalog query, including the owning message for Task deliveries.

Conversation delivery records derive a localized Saved files caption from an
actual snapshot locator. Conversation files, saved snapshot records and the
Deliverables panel identify immutable snapshots by their task catalog publication
sequence, formatted in the current locale. The Deliverables panel presents
newer conversation cards first, preserving each card's resource order.
File paths and list order cannot
identify a revision. Snapshot and resource secondary labels use product names,
while original file paths, authored labels and Engine artifact types retain
their identity. The complete snapshot identifier is readable inside File
information. Catalog labels and locators remain unchanged. A record's optional
display title belongs only to the snapshot frame; the original title still owns
the request. Locale changes update that caption without replacing the request,
snapshot search, resource selection or mounted renderer.

JSON Inspector content is projected once from its original text into the shared
Tree. Scalar descriptions retain value kinds, with JSON string literals preserving
quotes, escapes and the empty string. Booleans/null keep their literals. Numeric
descriptions use the exact source token, preserving precision, exponent spelling,
negative zero and decimal scale without converting through JavaScript numbers.
Empty objects/arrays display `{}`/`[]`; nonempty containers display `{…}`/`[…]`.
Object members retain source order, including numeric-looking names and every
repeated key occurrence; each occurrence has its own node identity. Array children
retain their positions. This is source reading, not object assignment or arithmetic.
Tree search consumes those same descriptions, so quoted strings and empty values
remain distinguishable and searchable. These technical literals retain their
identity across product languages. Downloads continue to export the original
filename and text, rather than the presentation tree.
Shared Tree branch descriptions accompany their existing disclosure title, so a
collapsed branch retains its kind/description. The same native disclosure owns
expansion; leaf values and original node labels remain unchanged.

`ArtifactFrame` is the shared artifact work surface. Its Expand action presents
the same mounted renderer in a centered, bounded in-app window through the
platform auto-popover primitive, with outside-click/Escape dismissal and the
existing Close action. It retains inline geometry and local editor state;
there is no second renderer tree, payload copy or browser fullscreen request.
When keyboard focus moves to a real target outside the expanded work surface,
the same workspace closes so that the new target is visible. Focus order and the
new target remain native; internal controls and their owned portals stay within
the workspace, and window blur without a page focus target leaves it open.
The workspace root is natively click-focusable with `tabindex=-1` only while
expanded. Static content and chart canvases therefore keep pointer focus inside
that same surface without adding a sequential Tab stop; closing removes the
attribute through the shared workspace owner.
The existing reading-viewport transition carries this actual outside target to
its transcript owner, whose new reading intent retires the covered viewport's
saved scroll restoration. Ordinary closure retains its existing reading anchor.
MCP Apps retain protocol-owned displayMode values; their fullscreen projection
uses this same in-app workspace, and pip retains its existing manual popover.
Delegated Markdown file links close their owning workspace before opening the
existing file workbench or its draft decision dialog. The transition uses the current connection, workspace
selection and file reveal revision to retire a stale click. Both codespan and
authored file-link destinations retain their exact existing path/range and editor
policy; no second renderer or file-navigation owner handles this transition.
One Overlay artifact-theme materializer reads
the applied product CSS custom properties and supplies the semantic palette,
type, surface, axis, grid, legend, and interaction values used by the mature
renderer libraries. Chart and Dashboard share its Vega-Lite configuration;
ordinary text marks and title subtitles receive the current semantic foreground
defaults. The sole Vega configuration materializer lives in the shared native
View helper, so other renderers' common token reader does not import Vega. It
uses Vega's public mergeConfig to apply authored configuration after product
defaults, retaining partial axis/title/legend/mark/range settings and native
configuration merge semantics. Native mark/encoding precedence remains intact.
Chat/Work authoring guidance and both publication Tool
descriptors share one instruction to inherit ordinary text/surface defaults and
reserve explicit colors for data meaning or requested design. A fixed authored
background requires matching authored text, axis, title, and legend foregrounds;
the host does not infer a second palette from a color literal or rewrite history.
The same shared artifact guidance projects numeric reconciliation into Chat,
Work, and both publication tool descriptions. Numeric prose, static metrics,
tables and chart annotations use the same source rows, aggregation semantics and
declared filter scope. Before reporting additive totals or counts, the assistant
cross-checks source records, category subtotals and the grand total, retaining
negative and zero-valued records and counting each record once. Displayed derived
values use native aggregates or formulas; unresolved numeric checks are stated.
This authoring contract does not add host arithmetic inference or change published
payloads, tool results, or historical messages.
The same shared authoring guidance keeps positive, negative and zero bar labels
readable in Chart and Dashboard. Labels use the outer endpoint away from zero
or contrasting text inside the bar; overlapping labels need a distinct fill.
Authors leave plot space for extreme labels and check zero labels separately.
This remains a model authoring contract shared by both tools, Chat and Work;
the host retains the original mark/encoding precedence and published data.
The shared default bottom axis leaves space for a layered text mark's
positive vertical offset and text extent on categorical X / quantitative Y
plots. It uses the normalized encodings, independent of current row count,
so a filtered minimum at the axis remains legible. Explicit author padding
keeps its native precedence.
Network consumes its library style values and Diagram passes its product font
to Mermaid. Timeline's existing stylesheet projects product tokens into the
vis-timeline surface, including explicit selected foreground/background for
point and other supported item shapes; authored inline colors keep their
existing payload precedence. Timeline completes its final layout on the library's
public range-settled event, including the first explicit payload viewport with
automatic resize polling disabled. Its scoped Moment date constructor and selected
event details follow the current product language and display seconds for
inspecting short ranges. Language updates use the same
mounted instance and retain its current viewport and selection. Authored event
timestamps retain their existing local-time display contract. The shared date
formatter supplies its resolved display time-zone identifier to the localized
toolbar label and includes each instant's localized time-zone name in selected
details, preserving seconds and seasonal offsets. The label and details add no
time-zone preference or change to authored timestamps or exports.
When a ready timeline reader retires, the existing conversation UI store retains
its native `getWindow()` time boundaries and `getSelection()` item IDs under the
canonical reader key and captured API authority revision, within the same
200-entry memory bound used by other artifact readers. A returning reader passes
that window to its native initial options and restores selection after the first
draw, projecting the detail from the same native selection without refocusing.
The mounted timeline remains the sole live owner; this retirement state adds no
persistent data or changes to authored viewports, items, groups or exports.
Timeline's initial view without an authored viewport and its Fit all action use
the mounted library's native fit operation, including item/label bounds and the
existing zoom limits. Authored initial viewports retain their declared range.
The locked PointItem's right-bound getter uses its full native measured point
width, including its text, rather than only the dot. The managed root import and
require bundles share that contract, so the existing native fit calculation
reserves the last point's label without a host padding or measurement path.
Those same native Timeline bundles check the Core root visibility condition at
the start of public `redraw()`, before refreshing item measurements. Automatic
popover dismissal can temporarily hide the mounted reader; this early check
preserves measured item sizes until the existing visible resize/redraw path runs.
The guard also retains Core's destroyed-container behavior. Native stacking and
the product's existing resize and range-settled observers remain the only layout path.
The timeline has one keyboard focus entry for point/range selection. Localized
instructions describe native row scrolling and Ctrl-modified wheel zoom.
The shared native options enable vertical scrolling inside the bounded reader
and use `ctrlKey` for zoom, so an ordinary wheel browses overflowing groups
without also changing the time range. The library's group scrollbar and center
share its existing scroll position; the host adds no wheel handler or scroll state.
They also describe Left/Right and Home/End navigation in start-time order,
retaining authored order for equal starts. The mounted library owns selection
and focusing for both pointer and keyboard input; the detail is its projection.
For a grouped selection, that same detail resolves the selected item's group
against the declared groups and prefixes its authored label to the event title.
The same visible status includes the selected item's original ID and, when it
declares a group, that declared group's original ID. Group labels may repeat,
and distinct items in one group may share content and timestamps; those authored
IDs keep their identities readable without another selection state or rewritten
data. Native group namespaces and the synthetic ungrouped row remain internal.
Field labels follow the current language, while original IDs, titles and dates
keep their existing source and presentation contracts. The detail uses the same
scoped definition-list layout as Network's original-identity fields.
The toolbar's localized Show selected action reads that same current selection
and uses native focus to reveal it after independent panning, zooming or fitting.
It is disabled until a current item is selected; the library continues to own
the resulting viewport and animation.
The native orientation config independently requests both time axes and top-aligned
items. A string shared by both settings would also feed `both` into item alignment;
its bottom-anchored height compensation can move a focused group during redraw.
The explicit top alignment keeps native focus and visible group position together.
Background spans remain non-selectable context. Background-only timelines are
read-only regions. Navigation leaves original items, dates and exports intact.
The sole timeline data projection supplies both native items and groups. Authored
group identities use a private native namespace. In mixed grouped timelines,
points and ranges without an authored group share one localized Ungrouped row;
ungrouped backgrounds retain their native cross-group scope. Fully ungrouped
timelines retain the library's default row. Language changes update the mounted
native groups while retaining its selection and time window. The presentation
grouping leaves authored group fields, original item IDs and full exports intact.
The sole library data projection preserves temporal item shapes: points carry
their start, while ranges and backgrounds carry both actual boundaries. Library
focus can therefore consume the same typed data used for drawing and selection.
Diagram's expanded SVG relinquishes Mermaid's compact intrinsic width cap while
retaining the original mounted viewBox and graph.
Its ready viewBox also supplies an explicit Original size/Fit to view action.
Original size uses those coordinates as CSS pixel dimensions in the same
scrolling host, with its top edge accessible in compact and expanded views.
Entering it centers the current horizontal extent at the top on the next drawing
frame; the current host, rendering generation and mode own that one callback,
which retires on another toggle or disposal. The named region exposes native Tab
focus and browser keyboard scrolling without an additional key handler.
The local mode survives that Frame's open/close and theme rendering. Retiring a
successful diagram captures its mode and native horizontal/vertical scroll in the
existing bounded, memory-only authority/canonical-reader record. Remounting uses
that mode and restores scroll once the current SVG and a positive viewport are
ready, then retires the size observer. Mounted hosts own subsequent navigation;
theme/resize does not replay the retired position. A user size toggle supersedes
any pending restoration. No publication or reload-persistent viewport changes;
the original fit view remains the default for a new reader.
Diagram uses Mermaid's root-level `htmlLabels: false` policy for native SVG
labels; the deprecated per-flowchart setting is not a second configuration.
Diagram downloads retain the original MMD and add the current ready SVG with a
positive viewBox. An
explicit export clones the mounted SVG, preserves its graph/viewBox/styles and
serializes its XML namespace with intrinsic dimensions. An otherwise transparent
root uses the current host background; an authored root background retains its
computed color. A first-layer SVG rectangle paints that color over the complete
viewBox; root CSS background is transparent rather than a second paint source.
The visible graph is unchanged by export, the original source remains the
copy value, and the latest successful rendering replaces the displayed SVG;
a failed generation retires its SVG export. No second
renderer, screenshot export, embedded font bundle or browser event listeners
supply this static vector file.
Diagram's single source schema validates nonblank content without trimming its
original whitespace or line endings. Tool normalization, publication, persisted
reads, Copy and MMD export retain that same complete source. Historical sources
already trimmed by an earlier writer are not reconstructed.
The shared utility source-length contract sets both the publication schema and
Mermaid's `maxTextSize` to 200000 UTF-16 code units. Rendering therefore accepts
the complete admitted source budget rather than Mermaid's smaller default;
strict security, native SVG labels and the library's separate graph limits remain.
Chart, Dashboard views and Diagram route asynchronous rendering failures through
the existing Feedback and native Details disclosure, with the current product
language's rendering-failure title and hint. The full library diagnostic remains
original text in Details; failed authored input is not rewritten as a valid graph.
The shared Vega owner records each positive measurement before rendering, including
failed attempts, and clears its error only after successful rendering. Chart
measures and observes its existing body, so hiding a failed plot still permits
real resize or source/theme/locale recovery. Dashboard's existing width and fixed
plot-height measurement ignores diagnostic-disclosure height changes. The same
error retains its mounted native Details; error presentation does not create a
second rendering scheduler or failure cache.
This keeps data semantics and explicit design in the durable payload while
giving unspecified presentation values one deterministic product theme source.

Presentation uses Reveal.js embedded mode with the official theme contract
mapped to OpenCorvus semantic tokens. The declared aspect ratio owns compact
stage geometry, keyboard navigation belongs only to a focused deck, and a
container observer calls Reveal `layout()` after pane or workspace resizing.
The same slide mode remains active at every embedded pane width through Reveal's
public `scrollActivationWidth: 0` configuration. Pane resizing preserves native
overview geometry and the Solid-owned slide nodes used by content interactions;
it does not activate the library's separate scroll-view DOM reconstruction.
Reveal's native `display: "grid !important"` owns slide layout and visibility,
including non-current slides in overview, across the application hidden reset.
Its existing view-distance loader, inactive-slide accessibility and native
overview keep ownership; the host does not copy slide visibility state.
Image-preview triggers and the shared Markdown image/file delegation respect
an already canceled click. Native overview selection therefore consumes that
one action before ordinary content preview or source navigation can act.
The managed Reveal Focus controller handles native `focusin` alongside
`pointerdown` through the same focus/blur state. Tab entry activates keyboard
navigation; focus transferred outside the deck or into another deck retires
its keyboard ownership. Both event listeners follow the existing bind/unbind
and destruction lifecycle, without a parallel host focus flag.
Presentation uses Reveal's public keyboard condition with that same native
focus fact. A focused Markdown table retains browser scrolling keys; the stage
keeps Reveal navigation. Native slide and overview events project interaction
onto the existing slide elements: only the current reading page is interactive,
while overview thumbnails are all interactive. Inactive pages use native inert,
and focus within a retiring page returns to the same stage before it becomes
inert. No separate active-page or keyboard-focus state is stored.
The native jump-input Escape handler cancels the key default before restoring
the original slide and hiding that input. This consumes its own close request
while retaining the containing artifact workspace; other native keyboard actions
and workspace dismissal keep their existing owners.
The same owner projects the current interface language onto native navigation,
jump, pause and help controls. Shortcut descriptions use the public registry's
native key identities; existing help action cells are updated by those same
identities, independently of their previous language. Author titles, slides and
notes remain original. Page-position names use the deck's own current/total
facts and locale number formatting. A local observer watches only direct native
panel additions and number-link replacements, while locale changes update the
same mounted instance. Its observer retires before deck destruction, and a late
initialization result cannot attach it to a retired owner.
The managed Reveal patch exposes `syncSlideAccessibility()` on its typed public
API, retaining Reveal's single current-slide text reader and native announcement
node. It refreshes from the actual current content, skips identical text and
disconnected owners, and does not navigate, reload media or rebuild notes.
Presentation observes child and text changes within the slide tree and batches
current-slide updates through the existing animation-frame scheduler. An initial
refresh covers content completed during initialization; later image loading,
failure or retry content follows its real DOM. The announcement and sibling
controls/notes are outside that observation. Observer and pending frame retire
before deck destruction; author text and the underlying message remain original.
An explicit Speaker notes action configures Reveal's own inline notes view when
the authored deck contains notes. The same native instance owns the active slide,
notes content, keyboard scrolling and disposal; its initialized signal also owns
action readiness. The local visibility intent survives Frame open/close without
a persisted or parallel slide/notes record. A single native slidechanged handler
returns the notes scrollport to its beginning on an actual page change; same-page
reading survives resize and language updates, and disposal removes that handler.
Native notes labels and their empty
placeholder use the interface language while author text and line breaks remain
original. Theme tokens style that native region. Inline and narrow expanded
presentations reserve room for scrolling notes beneath the stage. Wide expanded
frames allocate 75 percent of their width to the stage and 25 percent to notes.
Native navigation and the page counter share a centered row below the slide,
clear of its contents and independent of the slide background.
The artifact title and action group wrap independently within the frame.
Markdown tables inside authored slides inherit the stage's text size; the shared
chat-table caption scale does not override presentation reading size.
Render-backed PowerPoint slides contain the exact OfficeCLI image without a
second semantic overlay. Work Artifact PPTX speaker notes come from the native
notes query against the final revalidated editable source, in the same slide order.
They use the existing plain-text notes region and Markdown export; an empty
source note is an empty value. The shared source/presentation note limit is
50,000 characters. Notes are independent of the raster slide image and are not
a second model-supplied delivery field. Canonical attachments referenced by a durable
`interactive_artifact.payload` are part of AttachmentStore's live-reference
union, so startup sweep cannot delete review media that the artifact still
owns.

Charts carry inline rows and use one shared deny-by-default Vega loader and
embed policy. That policy enables Vega-Embed's Abstract Syntax Tree (AST)
interpreter mode, so Chart and every Dashboard view execute declarative Vega
expressions under the native `script-src 'self'` Content Security Policy (CSP)
without dynamic JavaScript evaluation or an `unsafe-eval` exception. The same
policy loads the mature Vega Embed and Vega Tooltip styles as one build-time
local stylesheet and disables both libraries' runtime style injection.
The locked Vega-Lite compiler retains independent legend selection and clear
streams. A legend-bound point selection with an explicit clear event can omit
direct mark selection: only retained direct events receive legend filters, and
the clear stream resets the same native legend source signal. Unit and layered
Chart and Dashboard specifications share this compiler contract; the host keeps
authored event definitions and exported specifications intact.
An explicit layered plot gives all matching marks the same top-level selection.
The compiler assembles each forwarded declaration only once within that Vega
group, after resolving mark interactivity, projections and legend bindings.
A nested layer shares its parent scope. Separate concatenated views keep
independent local signal scopes, including when the author targets named views.
Each native View preowns a uniquely identified Vega Tooltip element. The shared
top-layer portal resolver mounts it in the nearest dialog/artifact popover, or
the document body for ordinary inline content, escaping virtual-list layout
containment. The original artifact's toggle event updates that same element's
owner. The library's public tooltip
ID option retains native content sanitization and viewport positioning while
keeping hover details in the same dialog/popover top layer as their chart.
The shared static tooltip stylesheet uses current product theme tokens. View
cleanup retires its own element after finalization, including late asynchronous
embed completion; multiple Dashboard views never share a global tooltip owner.
Chart and each Dashboard view retain their native interaction state across reader
retirement in the existing memory-only reading store, bounded to 200 entries.
The captured API authority and canonical artifact identity isolate readers;
Dashboard adds its authored view ID. A ready View captures before finalization.
A new View restores through the same native state transfer used for presentation
rebuilds only when the authored source and actual input rows still match by value.
New source/data keeps its authored initial intent. Native state is read unwrapped
from the reactive store; layout and presentation remain owned by the new View.
This does not persist chart interaction across application reloads.
Chart and Dashboard also share one native View lifecycle. Pane/workspace size
changes and visibility updates resize the mounted View through its public API.
Inline Chart follows its native graphic's natural height between the existing
340px minimum reading area and the 620px graphic budget, scaled with the interface;
taller authored plots keep the same scroll owner. Its default plot height derives
from that CSS minimum, independently of rendered content, while expanded plots
measure the actual available host height. Both dimensions subtract current host
padding. This prevents natural SVG height from feeding back into the default size
and lets ordinary authored plots show their title and axes together.
Theme or product-language changes rebuild presentation, transferring the same
View's native signal state and arrays belonging to explicitly declared compiled
data sets, including nested groups. Runtime scenegraph/mark data is outside that
transfer; a changed source specification or external data starts a new intent.
Signals equal to the new View's initial value are omitted from the transfer,
using identity or shallow field equality so an unused native gesture object does
not replay a change event and cyclic runtime objects are never deeply traversed.
Root width/height signals are layout results and are also excluded: the new View
owns its canvas dimensions from the current specification/container. A fitted
plot dimension must not become a smaller requested canvas on each repaint.
The root background signal is likewise presentation owned by the current
specification/theme; restoring it would replay an old palette over the new one.
For unit and layered plots, the current container size is applied to unspecified
or container dimensions after state restoration settles; explicit dimensions
remain authored values. Composed plots keep their native child dimensions and
layout: the host neither injects root dimensions nor changes their width/height
signals. This also keeps categorical brushes tied to the same child scales when
the surrounding pane or workspace changes size. Composed views default to native
pad sizing with resize enabled, so gestures that move legends or extend labels
also update the outer canvas bounds. Unit and layered plots retain their fit
default. The existing configuration merge and top-level specification keep
authored autosize overrides authoritative; no host gesture listener supplies
this layout update. Vega
export controls use the current product language. The shared theme configuration
also supplies per-View `config.locale` number/time definitions from D3's bundled
resources for the current supported product language. Chart and every Dashboard
View use this same instance configuration; language rebuilds retain the existing
native interaction-transfer contract. Authored format strings and locale
configuration retain native override semantics. Global Vega locale setters are
not part of this lifecycle. The shared publication guidance keeps timestamp
fields temporal across axes and tooltips, with original text in a separate field
and timezone labels matching the actual encoding semantics.
The same helper supplies a LocalizedVegaView through Embed's public viewClass.
Each instance captures its accessibility language from the existing catalog;
translationTemplate captures unexpanded strings while t keeps immediate value
interpolation. Locked Vega Scenegraph/Scale patches let native guide, mark and
domain captions consume that instance's phrases through its owning group
context, including nested views. Native domain formatting, truncation and
authored description/ARIA overrides retain their existing precedence. Both
rendered and exported SVG use that same native generator. The View root uses
the artifact/view title as its default description and a localized role
description. The locked Embed patch gives its native export summary the same
existing action label as its details container. No global accessibility locale,
English-string rewriting or separate export description path supplies it.
Embed's native SVG/PNG save actions are localized buttons with one click path
for pointer, Enter and Space. That owner awaits the current View's image URL
before triggering a download with the existing format, filename and scale;
it releases the generated object URL after browser download initiation. Neither
the host nor a cached placeholder link owns a second image export path.
The same native View adapter returns PNG image URLs from its public toCanvas
renderer and Canvas toBlob encoding as a Blob object URL. This preserves the
current scenegraph, selection, scale and theme through the browser download
boundary, without serializing the image into a data URL. SVG retains the native
image URL implementation. A failed Canvas encoding rejects with EncodingError;
the native save action owns the generated URL's download and release lifecycle.
Chart and each Dashboard view supply their authored title through the shared
artifact filename sanitizer as Embed's default downloadFileName. The native
save action appends its selected PNG/SVG extension; explicitly authored Embed
options retain their native precedence. This replaces the generic visualization
base without changing authored titles or translating file identity.
Dashboard publication guidance also gives categorical color encodings the same
ordered explicit domain from the full inline data across views, so filtering
keeps each category's palette identity. Long-text record verification uses a
companion native Table in the same assistant turn; its independent controls are
explained as such. Categorical text marks remain chart labels, rather than a
replacement for the existing grid in this long-record case. These authoring
contracts do not rewrite historical publications or add a host routing decision.
Before saving a new Chart or Dashboard, the publication owner validates each
plot with its inline rows against the renderer's Vega-Lite schema. The shared
catalog pins the grammar and renderer together. Errors locate the affected view
and field so the author can correct the specification. Historical reads and
imports retain their stored payloads. Publication guidance leaves ordinary
labels and surfaces theme-aware and uses categorical band spacing for separate bars.
The shared theme configuration
supplies the native View's default background from the product surface token,
so SVG/PNG exports carry the same background as the visible plot. Explicit
authored configuration backgrounds override that default; a top-level background
retains Vega-Lite's native precedence. There is no separate export styling or
image postprocessing. Dashboard's default filter
label and numeric metrics follow that language; authored labels, strings, units,
and published metric values retain their payload identity.
Numeric Dashboard metrics use locale-aware significant-digit formatting so
finite small values retain their nonzero magnitude and sign. Complete numeric
text wraps within the existing metric card rather than clipping its final digits;
authored string metrics retain their exact text, including leading zeros.
Dashboard's filter bar reports the current matching and total row counts in
the product language and owns one persistent Clear filters action. An empty
intersection retains those controls and published metrics while showing explicit
no-match feedback in place of blank Views. Clearing filters restores the same
inline source rows through the existing View lifecycle. Dashboard plot containers
use their native rendered height, including an explicit height in the published
specification; ordinary plots keep the shared default measurement.
Dashboard's default View width uses the available container width minus the
host's current CSS horizontal padding, as in the standalone Chart reader.
Native fit owns space for axes, legends and titles within that View; the host
does not reserve a second fixed allowance for them.
Dashboard filter selections use that same bounded artifact reading record in
the current API/source scope. Inline and project-delivery previews of a real
Session/artifact share the original scalar choices and Clear filters action;
returning to that source restores them within the retained memory bounds.
Only presentation intent is retained, with undefined meaning All and null,
false, zero and empty strings retaining their declared scalar identity.
Every source filter option prefixes its displayed value with a localized scalar
type. Nonempty strings use native JSON string quoting and escaping; empty strings
use the localized Empty text label. Numbers retain locale-aware significant
digits, and booleans/null retain their JSON literals. This single label supplies
the native menu, selected value, accessible text, text navigation and full-value
trigger title. Numeric or boolean values, their string counterparts, empty text
and authored strings matching product labels remain distinguishable. These labels
do not replace source scalars or infer business meaning; All remains undefined
with its own product label, and filtering still compares original scalar values.
The published rows, metric literals and View specifications keep their original
contracts; this does not add reload persistence or another data cache.
Floating controls, option tooltips and artifact-download portals use their
trigger's nearest dialog or artifact popover owner, including the current
workspace or MCP pip. Modal descendants remain inside that dialog's accessible
subtree; Kobalte retains modal exclusion, focus and placement/collision behavior.
Explicit native media fullscreen keeps its existing ownership when no enclosing
dialog or artifact popover owns the trigger.

Candlestick intervals retain their authored sequence and values in persistence,
copying and CSV export. One shared pure time projection supplies chronological
points to the native chart, both price and volume panes, crosshair lookup and
latest-record readout. Each time represents one interval: new publication of
duplicate times returns `InteractiveArtifactCandlestickTimeConflictError` with
the actual time and original one-based row pair. Existing records remain
readable; a conflicting source displays a localized explanation within its
original artifact frame, whose complete source downloads remain available.
The renderer does not merge observations or invent replacement timestamps.
The same projection identifies a source timestamp above the inclusive
ECMAScript Date maximum of 8640000000000 Unix seconds. New publication returns
`InteractiveArtifactCandlestickTimeRangeError` with the original row, time and
supported maximum. Canonical historical parsing retains its existing shape;
an unsupported original date displays a localized explanation inside its
artifact frame, preserving the complete source downloads and the other results
in the conversation. Date conversion occurs only for supported chart data.

Candlestick price presentation derives its native tick denominator from all
authored open/high/low/close decimal values, including exponent notation, within
JavaScript's finite denominator range, using decimal exponent parsing. One native
custom price formatter rounds calculated ticks to that authored decimal unit
with decimal.js and uses the current locale for meaningful digits; it does not infer
currency or reuse the independent volume scale's format. The same mounted chart
updates its native localization and price formatter when the product language
changes, retaining data and view. Crosshair time uses localized dates with an
explicit UTC zone for the source Unix seconds. Original values and CSV remain
unchanged; native extreme-range tick behavior is a separate rendering boundary.
When volume is present, its existing histogram uses a separate native pane and
right scale within that same chart, with an initial price-to-volume weight of
4:1 and a localized Volume title. Native pane resizing, time scale, crosshair and
chart disposal retain ownership; no parallel chart or synchronized view store is
created. Complete edge labels and themed separators keep the independent axes
readable. Without volume, the chart retains only its price pane.
Optional volume uses the native whitespace data contract: an omitted volume
has only its time, while an authored zero remains a real histogram value.
Initial construction and theme updates share that single projection.
The chart's native crosshair time selects the original source row for a compact
localized open/high/low/close/volume readout. Outside a source bar it explicitly
shows the latest record; omitted volume reads Not provided, distinct from zero.
Price and time reuse the native presentation, while volume preserves its own
numeric precision. The source time index is read-only; the native chart remains
the sole owner of crosshair and view. The readout and graph occupy the existing
two-row expanded workspace layout without changing complete CSV exports.
The localized Fit data button uses that same native chart's time-scale
`fitContent` operation to fit all source intervals after zooming or panning.
Initial construction fits once after a positive measured size; later resizing
preserves the user's native view until they explicitly request another fit.
Retiring a measured interval chart records its native logical time range in the
existing bounded, memory-only reader store, keyed by API authority and canonical
artifact identity. Returning restores that range once at the first positive
measured size; a first visit fits the data. The mounted chart continues to own
zooming and panning, and explicit Fit data becomes the next retired range.

Maps carry inline GeoJSON and never accept model-selected styles, tiles, scripts,
or network data. Their single point projection creates native MapLibre markers
for both Point and every MultiPoint position, retaining the source feature and
using longitude/latitude without changing the authored coordinates or GeoJSON
export. Line and polygon vertices remain in their existing layers. Theme changes
replace the same marker collection, and disposal removes it with the map.
The single map bounds projection fits occupied longitude arcs across the
antimeridian. Points occupy individual positions; each connected line or polygon
retains its entire authored longitude interval, with multi-geometries processed
per component. The complement of the largest uncovered longitude gap supplies
the native fitBounds operation, preserving full-world coverage and all latitudes.
Only camera bounds use equivalent world coordinates; source geometry, marker
inputs and complete GeoJSON exports retain their authored values. Native
navigation and subsequent resize continue to own the current camera.
The localized Fit data button uses the same bounds and native fit operation as
initial load, allowing an explicit return to all authored features after zooming,
panning or inspecting an individual feature. It stops native camera animation
before fitting, without introducing another camera state or resetting on resize.
Retiring an initialized map records its native center, zoom, orientation and
padding in the bounded memory-only artifact reader store, keyed by the current
API authority revision and canonical Session/artifact identity. A returning map
restores those native camera options after loading; its first visit still fits
the complete source. Mounted maps remain the navigation owner, and explicit Fit
or feature navigation supplies the latest position when the reader retires.
Incomplete initialization leaves the previous retired position intact.
Every point marker binds a native Popup for its original longitude/latitude
pair and complete source properties, rendered as JSON text through DOM text
nodes. Native markers own click and Enter/Space activation and focusability.
Line and polygon layers use native rendered-feature hits whose generated array
indices identify the original source features, preserving complete properties
independently of tile query serialization. Each line/region legend entry is a
native button with keyboard activation; it centers the map on that feature's
existing bounds and opens the same detail popup. Layer clicks anchor the popup
at the clicked position. Only point details show authored coordinates.
The focusable property area scrolls within the local map viewport; its size
leaves native popup anchoring enough space in both regular and expanded views.
One native detail popup remains open; its close button and local Escape return
focus to the activating marker, legend button, or map canvas, with Escape
retaining an expanded artifact workspace.
Locale updates change product labels on the existing popup; authored field
identities and values retain their content. Theme marker replacement reopens
the native popup at its previously open position. Source data and exports stay
unchanged, and marker disposal removes its popup with the map.
The map's native controls, canvas name and unnamed point/series labels use the
current product locale. Locale changes update existing labels through the
public canvas/container elements, retaining native controls and the current map
view; authored labels, basemap names and source attribution keep their content.
Point names, line/region legends and their detail popup names share one source
property selector: the first string containing non-whitespace text, in authored
property order. It returns the original string without trimming or rewriting
source properties. Features without such text use the existing localized point
or numbered series name; empty and whitespace values remain in details/exports.
The Overlay's single basemap configuration supplies the
OpenFreeMap MapLibre style; that style and its TileJSON metadata are the sole
visible OpenFreeMap, OpenMapTiles, and OpenStreetMap attribution source. The
MapLibre module worker is emitted through Vite's worker pipeline as one
deployable dependency graph; publishing only its entry module as a raw URL is
invalid because the unbundled entry imports a sibling shared module. The
browser cache follows the provider's HTTP cache contract. Media and file
previews carry canonical project attachment
references whose ownership, digest, size, and MIME type are checked by the
publisher against `AttachmentStore` before persistence. Notebook artifacts are
display-only Markdown/code/output cells and do not own a kernel or execute
code. Their scroll body presents a localized read-only explanation using the
existing artifact note layout. Each code cell's accessible name retains the
authored notebook title and adds its actual cell position, formatted in the
current locale, and read-only meaning. This position includes Markdown cells
and is distinct from the authored execution count. Locale changes update the
existing editor's content attributes without replacing its reading state.
Saved text outputs with an explicit stdout or stderr identity show a localized
channel label, retaining that technical name and the original text. The label
describes the authored stream, not the execution outcome. Unnamed text retains
its ordinary display identity; the renderer does not infer a stream or run code.
Presentations may reference canonical slide images; 3D models and their
optional posters are canonical attachments under the same validation.
The single native model viewer reports loading until its actual load event,
then ready; native loadfailure and WebGL context-loss events become visible,
localized failure states. Resource transport errors remain owned by the resource
reader. The host stays mounted through these states, and reset is available
only for a ready model. Clearing a source clears the native property used to
configure it. Downloads retain the canonical original even when rendering fails.
Native interaction instructions and all twelve viewpoint announcements use the
current locale through the viewer's a11y property; authored alt text is retained.
Locale changes update that property without reconfiguring the model or camera.
The native announcement region takes its localized accessible name from the
same a11y map; its existing status node retains the viewer-generated messages.
Reset restores the authored orbit together with the native automatic target and
field of view, then jumps to those goals, so user zoom is reset with direction.
An authored animation exposes Pause animation and Resume animation when the
native model has loaded an available clip. These controls call the existing
native pause/play methods; the native load/play/pause events supply the button's
presentation state. A paused pose remains available for camera rotation, zoom
and reset, and the same native element retains it through workspace open/close.
Playback state belongs to that mounted viewer; a later new load follows the
authored autoplay behavior. No animation timeline or pause state is persisted.
On retirement, a ready model with valid resources captures its native orbit,
target and field of view into the existing memory-only, 200-entry reader store,
isolated by captured authority revision and canonical Session/artifact identity.
The next actual load restores those native camera properties and jumps to their
goals. First visits retain authored framing; explicit Reset remains authoritative
and its latest view replaces the retired record when leaving. Loading or failed
viewers do not replace a previous ready record. The mounted native viewer owns
all navigation; resize and locale updates do not introduce another camera owner.
The shared Chat, Work, and publication-tool authoring guidance describes these
native rotation, zoom, reset, and original-download controls. It recommends
automatic framing by omitting the orbit or retaining an automatic radius for
an authored angle; a fixed metric distance needs an actual framing check.
The model publisher accepts the declared glTF media types. For an
`application/octet-stream` upload, the canonical attachment URL's `.glb` or
`.gltf` suffix selects binary container or JSON validation. The displayed
filename cannot change this selection. The stored media type and bytes remain
unchanged. Both forms require glTF 2.0 and the same embedded-resource checks.
JavaScript Object Notation (JSON) glTF models may contain only embedded
`data:` resources, so model buffers, images, and extension data cannot create
an indirect network path.
Spreadsheet edits and their bounded retired-reader snapshots are local to the
current application page and do not mutate the durable workbook.
Each Univer workbench owns one stable floating-content container. Its existing
configuration supplies that container to context menus and their submenus,
dialogs, dropdowns, popovers and tooltips. The owner attaches it to the containing
open popover while active, its containing explicit media fullscreen when applicable,
and its document body otherwise. The same container observes native toggle and
fullscreenchange and removes both listeners on disposal, preserving
the workbook and disposing the container with that workbench. Tooltip geometry
uses fixed viewport coordinates. Context-menu lifetime follows the actual open
state and anchor; child portal pointer/wheel events belong to their React menu
owner, and a dialog-consumed Escape is respected before closing the parent.
Closing a parent retires its submenu, while repeated submenu activation retains
its established positioning.
Terminal artifacts replay an immutable American National Standards Institute
(ANSI) transcript and never create a shell, pseudoterminal, socket, or process.
Their full-transcript copy and TXT export use the same declared `strip-ansi`
dependency as plain tool-output, error, progress and diagnostic presentation.
OSC titles and hyperlink controls are removed while visible text, Unicode and
original line breaks remain intact. This is escape-code conversion, not terminal
screen emulation or a change to the saved transcript or complete tool result.
The native terminal's accessible input name identifies its read-only transcript
and authored artifact title in the current interface language. The live view's
public textarea updates on language changes. Native excessive-output announcements
use xterm's public localizable strings, configured before the immutable write;
each announcement retains the language of its event. This neither replays output
nor rebuilds the terminal, changes focus, or stores a second transcript.
Terminal search uses the same native SearchAddon for forward Enter/Next and
backward Shift+Enter/Previous navigation. The component's local SearchField
keyboard hook owns only the backward shortcut. Native result events project
the active highlighted position, highlighted count and zero-match status into
localized visible feedback; highlighted counts are not claimed as uncapped
full-transcript totals. Clearing retains native selection/decorations cleanup,
and disposal releases the result subscription with the terminal.
Its query uses the same bounded, API/source-owned artifact display record as
other readers, keyed by the real Session and artifact identity. Returning to a
retired reader restores that query and refreshes the native search after the
immutable write completes. Clearing retains an explicit empty query; query
continuity does not retain a parallel native selection or match ordinal.
An empty-query reader also retires its native columns, rows, logical-line start
and bottom-following intent in the same authority/canonical-reader memory store,
bounded to 200 retired transcripts. The next instance replays at those native
dimensions, restores its row or bottom after write completion, then fits the
current host. A temporary native marker on the logical line's first row follows
reflow during fitting and is disposed immediately. The mounted buffer remains
the sole live viewport owner; retired state contains no transcript copy or live
scroll mirror. Active search keeps its existing navigation priority. Restoration
retains logical-line context, not a continuation's exact pixel offset, selection,
match ordinal, trimmed history or persistence across application reloads.
The pinned xterm 6.0.0 dependency patch invalidates its remembered scrollbar
position on native resize and runs its existing viewport synchronization before
applying programmatic relative scrolling. Buffer resize and immediate public
scrollToLine therefore share one native coordinate system, including before the
queued render sync. The source and both shipped browser distributions use that
same fix through the repository's patched-dependency declaration.
When fitting changes terminal dimensions, the same native query is refreshed
after fit returns, once native resize selection cleanup has finished.
An unpadded inner host fills the padded reader's actual content area, so FitAddon
uses its available width and height. The outer reader retains spacing and
clipping; native row and column calculation remains the sole sizing owner.
An existing native selection anchors that refresh; a cleared selection starts at
the first match, which native search brings into view. There is no retained
parallel selection or delayed application search. The immutable transcript's
write completion refreshes an active query before marking the terminal ready.

Model Context Protocol (MCP) Apps are created only when a real MCP tool declares
one `ui://` resource. The Session processor materializes the artifact at
tool-input start and updates that same row through partial input, full input,
result, cancellation, or failure. The durable artifact binds the exact server ID and
configuration digest, configured or active Expert Squad runtime
authority, tool definition and lifecycle, resource Uniform Resource Identifier
(URI) and metadata, and the integrity-checked Hypertext Markup Language (HTML)
snapshot. A model-authored generic artifact
cannot manufacture this authority. Replay renders the stored snapshot, while
live requests resolve only the same bound server and fail if its configuration
identity has changed.

The app runs from a host-created Blob document in an iframe with only
`allow-scripts`. The Host injects a metadata-scoped, deny-by-default Content
Security Policy, does not grant same-origin, form, popup, or navigation access,
and accepts bridge traffic only from that iframe window. Theme, styles, locale,
timezone, container dimensions, inline/fullscreen/picture-in-picture display
mode, tool input/result, list-change notifications, and teardown use the
official `AppBridge` and `PostMessageTransport`. Tool calls are limited to
app-visible tools on the bound server and persist normal visible tool evidence;
app messages enter the real conversation path; model-context updates persist
one visible replaceable artifact-owned part. Resource and prompt reads remain
bound to the same server. Hypertext Transfer Protocol (HTTP) links and
downloads require explicit Host confirmation, and camera, microphone,
geolocation, clipboard, connect, frame,
base-URI, and resource access derive only from validated resource metadata.
One artifact-authorized, session-scoped event stream multiplexes exact artifact
lifecycle events and same-server tool, resource, and prompt list changes for
every mounted MCP App. It does not expose credentials, create a second MCP
client, or consume one long-lived transport per artifact.

## TaskBoard Contract

Every board response has a non-empty `snapshotVersion`. `lastSequence` is the
latest protocol sequence included in that snapshot and lets the Overlay reject
superseded deltas without maintaining a second board.

The Board is materialized once as its complete JSON-visible response. Its
opaque weak entity tag, `W/"task-board-v1:<digest>"`, identifies that projection
using the canonical resource digest before adding `snapshotVersion`; the same
object supplies the response body and ETag. Project names, Task titles, exact
interaction identities and states, topology, execution, incidents and Brief
therefore participate, rather than a count/max-time approximation. The installed
Hono ETag middleware owns conditional GET/HEAD, tag lists, wildcard and weak
comparison after the actual Task record lookup. A Board read does not advance
Task execution, but may fill its existing derived Brief cache; this validator
does not change that cache policy or claim large-Board performance.

The control Board reserves space for its complete mandatory projection, all
artifact locators and the serialized version before admitting optional
artifact previews. The newest conversation-window-sized set of artifacts
competes for the remaining bytes, newest first, under a 1 MiB (1,048,576 byte)
uncompressed UTF-8 JSON budget. An omitted preview leaves its locator usable
for the exact read. Required facts take precedence if they alone exceed the
budget. Goal and review derivation still reads all relevant historical facts.

Both board readers select infrastructure incidents in time and identity
order from the versioned SQLite expression index. The control board uses
those same rows for the recent preview window. Exact reads by locator still
return the original diagnostic including its recovery context.

The current board contains:

```text
snapshotVersion, lastSequence
task, project
interactions, channels, artifacts
sessionInvocationTopology
overview, brief
requirements[].claimingDeliverySliceRevisionIDs, architect
goals[].deliverySliceID, goals[].deliverySliceRevisionID, goals[].revision, goals[].priorRevisionID
goals[].activity, goals[].reviewAssociations, goals[].contribution
```

Requirements, architecture, review, verification, and Host observations remain
separate artifact rows with stable identities. Board lists the relevant facts
and their explicit references; it does not select a Task-current Spec, Plan,
Acceptance Candidate, mutable Goal acceptance, verification row, worktree, or Git
state. Task execution has no terminal `task_completion_decision` lifecycle
artifact; formal Mission acceptance and blocking are owned by the Mission
control tools (`panel_complete_mission` / `panel_block_mission`) grounded in
the current immutable `TaskObservationAnchor` and completely read evidence.

`TaskBoardRequirement.claimingDeliverySliceRevisionIDs` lists the current Slice
revisions whose acceptance specifications cite this requirement in the same
RequirementSet artifact. An empty list means the requirement has no current claim.

`TaskBoardGoal` has a stable `deliverySliceID`, current immutable
`deliverySliceRevisionID` (also `goalID`), revision number, optional `priorRevisionID`,
`orderKey`, title/objective, kind, owned paths, order index, priority,
acceptance specifications, and read-only fact facets.
`activity` lists distinct `sessionIDs`, `activeSessionIDs` and `evidenceArtifactIDs`
for the exact revision. A dispatch with an empty subject list covers zero Slices.
`reviewAssociations` preserves each associated review Artifact and its review-wide judgment
without turning it into a per-Slice verdict. Workflow counts remain Task-level
facts. Older-revision evidence remains visible history but cannot satisfy the
current row.

Environment Information and the Goals workbench project that same ordered Goal
list without copying it. Activating an Environment Goal opens the existing Goals
workbench tab and focuses the matching `deliverySliceID` summary. Activating a Goals
workbench summary changes only that native disclosure's open state; execution
record location remains a separate Conversation concern. The Requirements and
Delivery Slices (Goals) toolbars show their canonical totals at the leading edge.
Each counts all entries in its Board collection, including rows beyond the
initial disclosure window. Architecture has no mounted
toolbar, Dock tab, add-menu item, empty-state item, or Environment shortcut.
Goals exposes no Task-lifecycle, retry, attempt, result, or workspace action.
Task cancellation and replanning remain canonical Task API/tool operations.

Requirements and Goals share the same control-height summary rhythm,
divider, compact type, hover/focus/open surface,
trailing canonical chevron, native keyboard semantics, and opt-in
height/opacity expansion motion. Requirement summaries compose their stable
`REQ NN` index and truncating description. Their bodies preserve the full
description, metadata and count of claiming Slice revisions. Each Delivery Slice
summary shows its canonical Slice and revision identity, a truncating title,
optional activity or review metadata drawn from that revision, a priority badge
and a disclosure chevron. Neither list assigns a lifecycle or an acceptance
verdict to a row. Environment focus targets the native summary
without changing its disclosure or navigating the Conversation.

The ordinary unpinned Project collection, ordered Goals, and ordered
Requirements share one progressive-list presentation owner. Collections of at
most ten entries render completely; larger collections initially render their
first ten entries followed by the same low-emphasis expand action, which can
reveal the complete loaded collection and collapse it again. Pinned Projects
remain independently visible, and Work Ledger backend pagination remains a
separate explicit data-loading action rather than a second expansion state.
In the Projects sidebar, activating the focused unpinned disclosure with the
keyboard or assistive technology hands focus to the first newly revealed
Project's existing title action. It does not select that Project, change
pointer activation, or change the separate Locate action.
The sidebar distinguishes loaded conversations with the same title using a
localized ordinal from their creation order and stable row identity. The
Projects, pinned, single-list, and Recents presentations reuse one assignment;
their sort order and duplicate row appearances do not change that assignment.
The row, its tooltip, and its action label use the same display title. The
stored title and exact conversation target remain unchanged.
The command palette uses the same title presentation for Chat and Work results
within its loaded result set. The ordinal is independent of keyboard shortcut
position and applies to both the visible result and its accessible name.
Search queries and activation retain the original title and Session identity.
The same row tooltip uses each Work Ledger record's actual timestamp meaning.
For Mission and Chat/Work it labels the record's creation time, including a
saved draft or empty conversation. For top-level and nested Tasks it labels
the Task lifecycle start. The displayed absolute and relative times refer to
that same instant and use the current locale.
Mission tooltips in Project groups and Recents include the current saved
`pendingPromptText` with the localized Draft label. The two-line preview helps
distinguish equal titles before opening the conversation. Selection opens the
same Mission and its complete saved request.
Chat and Mission sidebar action menus can rename the targeted item while
keeping the current conversation selected. The shared rename dialog returns
focus to the originating row if it remains available. The row's double-click
and the selected item's header continue to use the same rename writers.
When the sidebar accepts a new projection and moves a focused work row, the
same visible row control receives focus if the move dropped it to the page.
Recents keeps its rows mounted across projection updates for the same loaded
items. The action menu still owns its usual close and focus return.
The Organize sidebar menu exposes Layout and Sort by as independently named
single-choice groups, backed by the existing separate persisted preferences.
Chat and Work sidebar rows show Draft when their existing local composer scope
contains non-whitespace text. Each appearance of the same conversation reads
that same scope. A narrow sidebar shows a compact mark with the same accessible
label. The row and its tooltip expose only the state; the text stays in the
composer.

`sessionInvocationTopology` is an observation of real Session ownership. Nodes carry
the exact projected `agent`, session kind, parent session, dispatch lineage,
optional Slice revision subjects, status, and timestamps. Edges only record
actual `agent_call` relations.

The copied Task debug blob shows both the API-projected `task.time.updated`
(computed in SQL by `engine/store.ts` as the maximum of task creation, root
Session update, accepted ingress time, and artifact update rather than a
separate `engine_task.time_updated` column) and a derived
`task.activity.updated`. The latter is the maximum real timestamp from the
board's invocation DAG, execution occurrences, task-scoped artifact timestamps,
and process incidents. The blob lists each contributing source timestamp, DAG
status counts, and nonterminal sessions. Runtime activity therefore remains
visible without rewriting the Task row as a heartbeat or adding synthetic
progress.

Copied diagnostics use `opencorvus.debug.v2` and begin with an explicit AI
analysis request. The request tells the receiving assistant to separate facts
from inference, treat unavailable data as unknown rather than zero, reconstruct
the timeline, report confidence, and propose read-only confirmation checks. The
Overlay confirms a successful copy with a localized instruction to paste the
bundle into an AI assistant. The title tooltip points to the diagnostic copy
action in the title menu even when usage information is absent.

A Chat bundle keeps three scopes separate. `Persisted root Session` reads the
exact root `/session/{id}/message` collection. `Persisted Session tree` reads
the visible transcript and persisted board identity from the canonical
`/session/{id}/conversation` hydrate route, which includes child Sessions.
`Rendered Overlay snapshot` is a labelled local, non-atomic card-tree
observation. Each persisted plane independently reports available or
unavailable, its endpoint and collection time, validated message/assistant/Tool
counts, Session membership, and bounded recent lifecycle identities. It never
copies raw message bodies, Tool inputs, Tool outputs, credentials, or reasoning.

Debug collection captures one selected source and project directory, validates
persisted board/message identities, and revalidates the active selection after
every awaited refresh/read before snapshotting the renderer. A switched Task,
Session, or directory produces an explicit retry error; the formatter cannot
silently combine or copy facts owned by another source.

## Update Contract

The board refreshes from registered Task, run, Slice, interaction, and
coordination events. Selected-Task `session.status`, `session.error`,
`session.idle`, and `review.stream.*` events also invalidate the Board. Artifact
persistence reaches this projection through its real Task/run invalidation
event; the Overlay does not invent a parallel Artifact event family. Board
refresh is debounced. Conversation live updates carry their own exact identities
and `orderKey` values. Unknown event types are not interpreted as scheduler
progress.

Board refresh and live conversation projection converge on persisted backend
facts. The Overlay does not accept producer-less event names, infer a stage
from an agent label, or synthesize progress from package collaboration prose.

Conversation bubbles expose pending delivery from their actual user Messages.
The private message projection retains canonical `pendingDelivery`; each card's
`pendingInputCount` counts only its owned user Messages whose marker is true.
Adjacent user Messages can share a card, so metadata refresh and timeline
regroup derive the current count from exact Message ownership, including the
incremental equality check. Live events, full-response ingestion and history
hydration use the same canonical metadata reader. Side and member transcript
cards use the same input-count projection from their actual Message info.
The shared bubble identity shows a localized count, hint and accessible name
while that count is positive; canonical assistant acceptance removes the
markers and retires this feedback. This display neither changes activity
status nor creates a queue, execution, Message or route-local receipt state.

An open Session event stream can span a user submission in one runtime and
assistant acceptance in another. Its physical connection observes external
database commits through SessionWakeHub. It checks only newly settled peer
delivery receipts for Message and Part updates and removals, scoped to the
Project generation and selected Session tree. A matching receipt invalidates
the bounded conversation snapshot. The same `session.connected` projection
then refreshes the existing stream, buffering concurrent local events and
coalescing invalidations while a read or write is in flight. Only initial
connection performs inbox recovery. The observer releases its subscription
on abort or closure. Peer synchronization covers committed state. Live text
deltas remain scoped to the executing process until persisted.

When a selected Task's canonical Board lifecycle is `queued`, the Conversation
projects that physical scheduling fact as a compact notice immediately above
the Composer. This is root-wake queue feedback, not an assistant message or a
Task business outcome. The notice reads no route-local acknowledgement state,
disappears when the same Board leaves `queued`, and does not alter the binary
`running` / `inactive` activity presentation or same-directory serialization.

## Configuration Panel

Settings reads generated backend contracts for providers, models, tools,
skills, Model Context Protocol providers, channels, permissions, and expert
squads. `prompt_profile.active` remains the only active expert-squad selection
source. Settings does not define agent-team order, a package workflow, or a
second active profile.

Provider connection Test uses the scope's configured model when it belongs
to the tested provider. A model editor selection explicitly targets its
model and protocol. For other providers the omitted model ID delegates
selection to the backend's effective catalog. One per-provider observation map retains the generated
result or the original HTTP error. Its short summary uses the current interface
language and actual model identity; native disclosure exposes the original
model output or complete technical diagnostic without translating the source.
Accepted configuration, credential, cleanup and deletion mutations retire that
provider's Test generation, result and busy state. Successful registry refresh
retires all current observations; live model refresh uses its returned provider
IDs. Scope, authority, selection and unmount fencing keep their existing owners.
Opening, cancelling or failing an uncommitted edit is not an accepted mutation.
Retiring a Test does not advance the shared owner used by Save, Auth or reads.

The expanded catalog row of a connected provider or a provider with a saved
key offers the same explicit Test action and result as a custom provider.
The provider list, ready discovery entries and search all derive the visible
connection status from the same provider observation before filtering. A
configured account starts untested. Only a successful provider-level Test
verifies its connection. The status names the model that actually answered
or failed, even if the discovery action suggests a different model.
Model-specific observations stay in the model editor.
Opening a configuration row does not initiate a request to the model.

Provider authoring uses one pure endpoint-edit validator for localized field
feedback, save/discovery actions and the canonical form writer. New or explicit
API edits require a parseable absolute HTTP(S) address without URL userinfo;
untouched addresses remain owned by the latest provider definition, including
model-only declarations and runtime templates. Discovery validates its current
input without the edit exemption. This does not prove connectivity or alter
the backend provider schema or its single template-expansion owner.

Provider search counts providers across custom declarations, catalog rows and
local discovery. The full and filtered collections each count a discovered
provider only when its ID is absent from both other collections. Catalog
rows exclude IDs owned by editable custom declarations. The separate Configured
summary remains the union of configuration and connected IDs, while Catalog
remains the complete current catalog projection. The same configured-ID union
owns the count, directory-row configuration labels and configuration-status
search terms in both row collections. Catalog rows retain active connections
first, then configured declarations, then other entries, with name ordering
within each group. A configuration-only catalog label uses the neutral badge;
it does not claim authentication, runnable models or successful inference.
Down and Up from provider search focus the first or last enabled result action
in display order, including discovery actions, Edit and Configure. Enter runs
the focused action. The search hint explains that this may switch models.
Matching a model ID filters the provider list. The discovery action keeps
the model identified on its button. Arrows and page keys move through the displayed
providers in order, keeping the named provider and its action in the settings
viewport. The provider identity anchors the page position while expanded
connection controls retain their regular Tab order. Escape from a provider
action focuses the provider search with the query and disclosure state intact.
An expanded catalog row places its available account connection action and then
its API key editor directly after the Configure trigger in the native Tab order.
Model quantities in provider
rows, discovery receipts, Composer groups and usage use the shared plural
translation contract. Discovery stores the current successful count, translated
at render time under the existing form occurrence and response ownership.

Provider forms accept empty model declarations under the same global/project
save transaction. Empty-to-empty edits retain the declaration shape and current
peer additions; explicit removal deletes only the initial model overrides.
Inherited models can reappear when an override is removed. The localized inline
hint states that models can be added or discovered later and inheritance is
preserved. Model references, captured scope and API validation keep their existing
contracts. Saving configuration alone does not claim inference qualification.
Explicit Add and Edit focus the inline form's API address. Cancellation and an
accepted save from the form return focus to their opener while its scope is
current, with the provider search as the target when that opener has retired.

The Composer's empty model list describes unavailable model choices, without
inferring missing authentication from an empty runnable-provider projection.
While the model list is being read or its latest read has failed, the picker
identifies retained choices and empty search results as coming from the last
loaded list. A successful read restores the current search result language.
The settings destination in that localized hint uses the same Providers label
as CONFIG_SECTIONS. Chinese provider settings use model-service terminology and
localized form/search/action guidance, while canonical brand/model/provider IDs,
environment variables, endpoint values and original diagnostics stay unchanged.

Provider settings name the current Project from the same active directory that
owns loading and configuration writes, with its full real path in the existing
Disclosure. Directory-free startup names the global configuration scope instead.
Localized guidance distinguishes the Project/global configuration destination
from sign-in and saved API keys shared by all Projects. The existing armed
removal description also names that shared credential impact. These are read-only
presentation facts; form-captured scope, mutation fencing, Auth ownership and
removal semantics retain their existing contracts.

The Providers settings can retry failed detail reads in place. The action
reuses the current Project or Global read and its connection ownership;
accepted resources, the current filter and local editing state remain usable.
When a successful retry removes its focused button, focus returns to search.

Provider saves distinguish configuration commitment, credential commitment and
directory observation. A successful configuration response or the shared typed
committed receipt proceeds through the existing serial followups, retaining any
reconciliation issue. Auth acceptance permits credential cleanup; cleanup or
Auth failure leaves the independent directory read eligible. Fulfilled partial
load issues remain visible alongside rejected stages. The current form closes
only after owned followups settle and reports saved-with-issues when needed;
ordinary initial errors retain authored input. Row Key saves classify their
result from the actual Auth receipt. Each stage uses the captured ownership;
form saves additionally keep their exact occurrence. Reset clears that form's
busy state before retirement, and an older completion cannot own a newer form.
Diagnostic details consume the shared receipt projection while the original
configuration snapshot remains exclusively in the business response.

Channel settings offer the existing workspace folder selection in the
directory-free launcher. Confirmation stays on Channel and focuses External
access when focus still belongs to that action. The page identifies the owning
project by name and short parent path before either settings group, with its
exact directory in the shared settings scope disclosure. The channel editor
title repeats the scope from its captured editing owner. Address and channel editors
wait for an accepted project configuration; the catalog and documentation
remain independently readable. A configuration read failure keeps the original
diagnostic and offers an in-place retry through the same scoped reader as the
catalog. The affected section owns focus after a successful retry. Shared
Skill/MCP resource pages use the same loading lifecycle on first entry and manual reload;
Skill issue projection checks its owning directory before committing the result.
Project configuration and the channel catalog publish their own accepted result
or diagnostic as each response settles, with the same connection, directory and
selection ownership. Their caller's aggregate receipt still settles after both.
Channel rows use generated ChannelListResponse and display configuration status
and runtime status separately; missing configuration is not runtime availability.
The channel catalog reads the owning Project under identity authority. A cold
catalog initializes configured adapters through the existing ChannelSupervisor
lifecycle and reads its runtime snapshot without preparing Git or execution.
Edit and documentation actions name the same channel as their catalog row in
the current language, using the original catalog name for each action target.
The channel editor publishes its actual open and closed states to the shared
modal. Dismissal returns to the opening Edit button when its connection,
workspace selection and directory still own the action.

The current GET /channel field descriptor provides labelKey and an optional
example-or-hint placeholder, using the shared ChannelFieldPlaceholder schema.
The interface translates label and hint keys in its current locale and preserves
technical examples exactly. Configuration descriptions derive from typed status;
required fields being present does not assert a running connection. Runtime
diagnostics retain their original runtime_detail. The old fixed summary, label
and string-placeholder response is replaced by this descriptor in the generated
OpenAPI and SDK, without a compatibility reader or persisted-config change.

The Channel public-URL editor validates its native URL input and HTTP(S) pattern
before acquiring a save owner or calling the configuration writer. Blur and save
share that same field validity, including case-insensitive schemes and empty-value
clearing. The existing TextField renders a localized inline error and accessible
field state; edits and confirmation of that draft retire that field error. Address
feedback sits with the address field and retires on another edit or save.
The lower-level configuration string and explicit environment contracts remain
unchanged; this editor does not introduce a second URL parser or migrate old data.

Channel save and tutorial feedback stores message keys, variables and original
details, translating summaries in the current interface locale. Catalog failures
retain their original service diagnostic under the catalog's native Details
disclosure. A catalog read belongs to one project and connection; only a confirmed
empty response renders the empty state. A failed read keeps any accepted catalog
in that scope and offers an in-place retry through the same configuration reader.
Successful saves retain the existing 2600 ms dismissal; errors remain readable
until explicit feedback retirement or scope change. An accepted committed-config
receipt reports saved settings with reconciliation issues. The public-URL editor
shows the confirmed project configuration until the user edits it. A save keeps
its submitted revision separate from any later draft; an earlier confirmation
keeps newer input and explains that it is still unsaved. The address save button
stays keyboard-focusable while busy and rejects repeat activation. Scope changes
retire the draft and address feedback along with the current save owner.

The desktop updater checks the compiled signed release channel at app startup,
on visibility return, and hourly while visible, independently of backend
health. The native updater owns signature verification and the prepared package;
the sidebar and About panel project that one state. Automatic and manual checks read
only the release manifest. The sidebar and About panel share the explicit
download action. Once the selected version is verified, the user must confirm
the restart to install it. Cancelling preserves the prepared package for reuse.

## Verification

- Run `bun run check:architecture-index` for the architecture catalog and links.
- Run `bun run api:routes-check` for the backend route contract.
- For focused non-visual coverage, use `bun test ./packages/opencorvus/test/interactive-artifact-tool-schema.test.ts ./packages/opencorvus/test/server/interactive-artifact-read-identity.test.ts ./packages/opencorvus/test/mailbox-protocol-envelope-projection.test.ts` to check artifact schema, read identity and mailbox envelopes.
- Verify workbench behavior separately in a visible desktop session. Exercise the actual panel and inspect the resulting screenshots in the active language and theme.

### Resource and factual settings layout

SettingsGroup and SettingsDetailSection share SettingsSectionHeader: one title,
description and action composition, with wrapping text and one separator. The
title and description retain a readable column. Actions wrap to a separate row
when their combined width would squeeze that column. The shared panel owns
section spacing and rows own list density. Individual panels follow that
hierarchy. Settings use flat neutral surfaces, including
About and Usage. Semantic colors remain for status and analytical graphics.
Network and Provider result/error notices use the shared Feedback primitive.
Skill Library labels use the interface language. The install form derives its
field label and example from the selected source: local directory, remote skill
index directory, or Git repository. The form identifies the global scope of
installation and permissions before submission. The project controls accept a
SKILL.md file, zip archive or skill folder by picker or drop. Both use the same
project-only confirmation and import, preserving relative paths within folders.
A selection belongs to the project and connection that opened the picker.
Catalog identities and supplied descriptions retain their
original content. Removal addresses one source. The confirmation lists the
skills that share its removal kind and source in the full project inventory,
even when a search hides other entries. It explains the impact of global
sources and managed installation files.

Confirmed skill changes on the active connection and explicit refreshes of
either skill library advance the same composer reference revision as squad
changes. The active composer reads its own scope again, including global,
project, session and selected task contexts. Concurrent reads may share work
within a revision. A read started before the change cannot supply the refreshed
catalog. Closing settings does not cancel publication of a confirmed change.
An in-flight Skill Library install belongs to its form and current project and
connection. The form presents the pending action and keeps its own diagnostics;
closing it returns still-owned focus to the install trigger. Retiring the view
does not cancel a request already sent to the Skill owner.
The Skill Library settles installed inventory and discovery diagnostics
independently for its current project and connection. The installed read owns
the library list; the agent mount matrix owns its separate runtime projection.
Reload retains the last accepted results in scope and reports each read failure
beside installed skills, independently of install, update, or removal notices.
The installed list filters the accepted inventory by terms within each skill's
name and description. Its local query survives a reload in the same scope and
clears when that scope retires. The active project and original actions still
own the filtered rows. Up, Down, Page Up and Page Down move focus among the
current disclosure headings using the settings viewport. With a nonempty
installed search, Escape on a result heading returns to its search field with
the query and expanded details intact. The heading retains native disclosure
activation and the content actions retain their Tab order.
Without a workspace, the installed section offers the existing project folder
picker. Selecting a directory keeps the Skill Library open and identifies the
actual scope of its installed list and import controls. The global Skill
Market remains available independently of that project selection.
Project MCP status uses one scoped read at a time for passive observation; an
explicit readback may retire it. Read failures belong beside Server connections
and clear on the next accepted success. Connection or configuration notices
remain independently owned by their original actions.
Connection actions validate the server acknowledgment. An interrupted reply
triggers one explicit read of the original project's connection status. The
notice identifies the server and project and reports the observed state. If the
read is unavailable, it retains the write and read diagnostics and points to
the existing automatic status reads.
The row and readback notice use the runtime reason to label a manual
disconnect. Configuration-disabled rows use their standard disabled label.
Connection rows quote exact empty names and names with leading or trailing
whitespace so configured names remain visually distinct.
Arrow keys and Page Up or Page Down move focus among rendered connection actions
in the current project. Each destination shows its full connection row within
the settings viewport. The actions retain their normal Tab order and activation.
An exact project connection that needs OAuth exposes an Authorize action.
The existing project authorization endpoint prepares its browser address. The
dialog opens that address from a user action while the project and connection
authority remain current. The connection row reports the independently
observed server state after the callback.
The OpenCorvus callback page uses the language requested by the settings page
when authorization began. The external provider presents its own consent page.
The connection list publishes project servers and tool discovery together
for one directory, connection authority and read generation. A discovery
failure shows an error alongside the connection states. Only a successful
inventory can report zero tools. A scope change clears expanded server rows.
Chat and Work settings own session and task assignments independently of the
project connection status.
When a mutation reply needs readback, the notice names any received HTTP
status before reporting the separately observed project state. A reply that
cannot confirm the operation uses the shared localized summary.
An exact connection configuration conflict reads the current project status,
offers a localized retry message, and keeps the received diagnostic in the details.
An add reply acknowledges the exact submitted server only when its own
entry carries a valid MCP status. The add receipt and project status read use
the same status validation. An unconfirmed add retains the submitted draft.
The management header names the project used for these reads and actions. Its
directory hint and expandable exact path are derived from that same scope;
showing the header does not change the request context or select a project.
Without a project, this page offers the existing workspace folder selection
instead of showing project management controls. Confirmation keeps the page and
renders the newly selected project; cancellation keeps the selection prompt.
The add-server draft belongs to the selected project and connection. An
accepted add reply clears the form when it still matches the submitted draft.
The Add MCP disclosure exposes its expanded state and links to the mounted
form. Opening focuses the name input while the project, connection and initiating
focus remain current. Collapsing the disclosure, pressing Escape or switching
settings tabs retains an edited in-memory draft. Escape returns focus to the
opening control. Cancel discards the complete draft, including credentials,
and returns focus to the opener. A confirmed save
retires only the submitted form revision, even after tab departure. While a
connection action is pending, the disclosure stays focusable and reports its
unavailable state.
The form trims leading and trailing whitespace for duplicate checks, submission
and assignment references. The editor retains the authored draft and previews
the name that will be saved when trimming changes a nonblank name.
A configuration projection error keeps the submitted draft and explains why
the reference would change the requested name or settings.
Later edits remain in the form with a separate acknowledgment of the submitted
server. An action from a retired scope cannot update the current form.
An interrupted add reply keeps the form and uses the same scoped readback as
connection actions. The notice names the submitted server and reports its
current list status. A complete reply owns confirmation of the original add.
Local argument quote errors and the native remote URL format check focus their
own field and show a localized correction. Editing that field clears its
validation message.
Bulk removal confirms the exact project directory and server names it will
send. The delete request retains those stored names verbatim and validates
each against the project's own configuration keys.
The bulk removal reply acknowledges the request when the returned project
configuration omits its MCP map or that map has none of the selected names as
own keys. An unconfirmed reply uses the same scoped readback as connection
actions. The notice reports which targets appear in the accepted current
project status map and retains the original diagnostic. The action sends one
delete request. The server settles physical cleanup separately from status observation.
Project MCP management links to the active project's Chat and Work assignment
sections using the existing settings tabs and their localized product labels.
The settings host owns the one-shot focus handoff until the assignment section
mounts. It respects subsequent tab, project, or focus changes. Opening an
assignment section does not connect, assign, or change access to a server.

The slash menu and first-message validation request the command catalog for
the current project and conversation experience (`chat` for Code, `work` for
Work). A product change retires the previous catalog and its outstanding reads.
For a product-scoped command list, catalog or exact lookup, the server matches
each project MCP prompt's bound connection against the same effective server
assignments as the product settings. Dispatch takes that scope from the stored
conversation identity. Side chats use Chat. Project-wide inventory remains
available to product-independent clients, and host-attached prompts keep their
session ownership.

General presents Permissions first, followed by one compact Preferences and
diagnostics group for desktop notifications, Git preferences and log export.
The group's localized heading also supplies the General page's search terms.
The log export service owns pending status and the last outcome for the
renderer and its current server connection. Switching Settings sections or
reopening Settings projects the same operation, and the next explicit export
replaces the previous outcome. A connection change retires its in-flight
feedback. The browser reports download initiation. Desktop reports a saved
bundle after the host writes it and gives neutral feedback on cancellation.
Above those groups, the active project's task list, metadata, and extension
read failures each have one localized summary per resource. The disclosure
keeps all original diagnostics for that resource. Configuration failures remain
with their existing settings owners.
The Composer and General authorization controls project only a confirmed
`permission_mode` from the current accepted configuration snapshot. An unloaded
or unrecognized mode remains unavailable; neither surface substitutes Full
access. The Composer retains its settings entry while mode choices wait for a
confirmed value. Reselecting the open project while startup is incomplete reads
missing configuration under the new selection. The Composer remains available
while the channel catalog settles. Both the Composer menu and General offer
an explicit reload through the existing scoped configuration reader and show
the original load diagnostic. The Composer can request its own read even if
General already has a confirmed value. Reloading never writes a grant or a mode.
In General, reload remains focusable while busy. A successful read moves still-owned focus
to the actual confirmed option. This view state does not change server
authorization or create a second permission policy.
Permission records load on demand under one disclosure. The presentation joins
the project-scoped ledger by request_id, derives identity from its requested row,
and shows one expandable operation summary with a localized execution result.
Operation counts use the locale catalog's singular/plural forms and localized
numbers through the existing translation formatter.
When a selected project's connection scope is unavailable, the open records
section explains the connection requirement with localized inline status feedback.
Request retirement never overrides a known execution outcome. Saved approvals
resolve their owner from that same ledger; revocation still uses the canonical
grant endpoint. Full chronological evidence and exact scopes remain expandable.
Expanding an operation reads its original Tool input through the same
`PermissionOperation` component used by approval and retained request cards.
The requested row supplies Session, Message, call and Tool identities; the
accepted record read supplies its original project directory and connection
authority. Full commands and patch text remain selectable beside the execution
timeline, with an explicit read error and read-only retry when unavailable.
The input remains owned by its original Message, without a ledger copy or
reconstruction from normalized scope hashes.
Permission record reads accept grants and history together for the same project
and connection. The disclosure keeps its last successful read and focusable
refresh action during retries, labels retained data, and exposes the original
read error. When an accepted read retires that error, focus still inside its
diagnostic returns to the existing refresh action. Retained approvals cannot
be revoked until a new read is accepted.

SettingsRow owns a distinct read-only value slot with a bounded label column and
a wrapping value column. Long paths never compete with labels as unshrinkable
button clusters. Settings content has a single reading column: Mission Skills
and installed Expert Squads show a list, then open the selected resource in the
same column with a Back to list action. Mission Skill details resolve the opened
name in the current scope's accepted catalog independently of list filters. When
that name leaves the catalog, its heading and Back to list remain with a localized
unavailable message. Navigation focuses the opened heading and returns to the
exact visible row or the current catalog search. Explicitly opening a Mission
Skill starts the settings viewport at the detail overview. With available rows,
Down or Up from the search field enters the first or last skill, and the arrows
and page keys browse the rendered catalog for the current source and optional
query. Focus follows the visible target row. Escape on a skill returns to the
search field with its query intact.
Mission Skill list rows show up to two lines of the same description used in the
detail, with localized built-in copy and project or global descriptions as authored.
Mission Skill invocation and path actions show their result at the action's
detail section or directory row. The current interface language renders the
result while preserving the exact invocation and filesystem path. The original
diagnostic remains available on failure, and retiring the action's scope clears
its result.
Explicitly opening an installed Expert Squad starts the settings viewport at the
top and focuses Back to list while the exact detail loads. Returning restores
focus to the original physical installation row or selected filter.
Arrow keys and Page Up or Page Down move focus among the current filter's accepted
rows, using the settings viewport to keep the destination row visible. Opening a
row is a separate action. The catalog footer remains in the normal Tab order and
continues the directory on explicit activation.
Detail tabs wrap within the available width and keep their full labels and
manual keyboard activation in declaration order.
The Configuration tab explains the scope returned for the selected installation.
Project installations have separate values per project. A user-wide installation
shares its values wherever it is used. Package-authored field labels retain their
original text, and the form presents saved secrets as write-only.
Configuration actions keep their keyboard focus while a request settles. Reload
keeps the last accepted fields visible. Save uses the confirmed write response
and shows its result beside the form actions.
Retrying a failed detail read keeps the current installation's original diagnostic
and the focusable Retry action. A successful retry moves still-owned focus from
that retiring action to the recovered installation heading.
Installed package rows identify each physical installation by its localized scope
and canonical namespace/ID, including when several rows share a display name.
An installed catalog continuation keeps the accepted rows and selected filter
available during reads and failures. The footer retains the original diagnostic
and retries the same page, or offers a full catalog refresh for a rejected cursor.
The Active filter shows the exact effective installation. The paginated catalog
filters keep their continuation action when a loaded page has no matching rows.
The Built-in filter uses the inventory's built-in installation count to finish
its results while the shared catalog cursor remains available to other filters.
Empty messages distinguish a filter on loaded results from a completed filter.
A successful continuation hands its still-owned focus to the first new visible
physical installation row.
Expert Squad discovery issues and precedence notices belong to the catalog list.
Issues show their localized discovery phase, exact location and expandable
original diagnostics. The selected installation retains its own precedence feedback.
The catalog summarizes diagnostics in a collapsed disclosure; opening it shows
the accepted records in source order. Diagnostic continuation uses its own action
label and hands keyboard focus to the first appended record on success.
A failed diagnostic continuation preserves the current scope's accepted directory,
filters and diagnostic records. The disclosure shows the original request details
and offers a catalog refresh through the same full read path to obtain a fresh cursor.
Mission Skill reads retain original transport errors for localized inline feedback
with expandable diagnostics. A failed read keeps only the current scope's accepted
catalog and filters; the count describes accepted data. An unavailable scope
distinguishes disconnection from a missing project.
Mission Skill search matches all terms against the same accepted skill's name,
description, localized source label or required tools, within the selected source filter.
For a nonempty query with visible matches, the shared SearchField moves focus to
the first or last matching skill button with Down or Up and describes the shortcut
with localized guidance. The same search result navigation moves focus between
visible matching skills. Escape from a matching skill returns focus to the
search with its query and selected source intact. The source controls remain
in the normal Tab order, and returning from detail restores the same filtered
result and query.
The Mission Skill Refresh control stays focusable while the active read is busy
and ignores another activation until the read settles. An unavailable scope
still disables Refresh.
An accepted Mission Skill catalog lists localized issue kinds and sources with
the original paths and expandable original diagnostics. The warning belongs to
the list; an unrelated issue does not occupy the selected skill's detail view.
If an in-flight catalog refresh continues into a skill's detail, the detail
identifies the last loaded contents and offers the same read as a retry after
failure. A successful retry keeps the skill identity and returns focus still
owned by its retry button to the detail heading.
Browsing details never activates a Squad.
Independent capability groups, usage sections and settings forms flow vertically;
the settings navigation rail and ordinary label/value rows retain their roles. Skill
library rows show the name and two-line preview; the canonical Disclosure exposes
the complete description, source and existing operations. Chat/Work show one short
project label with an expandable exact path. Native and Mission tool references
use a shared compact, wrapping text list inside Disclosure, without per-tool
cards or repeated read-only labels. Squad scope explanations remain independently
expandable. Empty usage periods show
one empty presentation; detailed composition, provider and model sections render
when the canonical call count is positive. Configured official usage sources keep
their independent presentation even when local call count is zero.
About presents product identity, a concise runtime status summary and desktop
updates first; exact server and workspace facts plus keyboard shortcuts remain
available in disclosures. The runtime summary names the current host transport
in the interface language while retaining its technical identity. The Core row
displays the version from the current server's health probe verbatim. The loaded
task count uses the current accepted client list and distinguishes a genuine zero
from an unavailable or not-yet-loaded list and from a directory-free workspace.
Retiring the task-list owner clears its accepted-read marker. About
lists developer tools and application zoom keys only when the current host
owns them, using the same capabilities as shortcut dispatch. Usage gives the
measured Token total and selected
calendar period one dominant summary, keeps supporting metrics compact, and
preserves official Provider reconciliation as a separate compare-only section.
The usage reader checks that each response identifies the requested period
and time zone before its aggregate can be presented. A different or missing
identity uses the existing localized failure and retry surface, keeping the
selected period and the original time-zone request.
Refreshing the same usage scope retains the last confirmed report and marks it
while the new read is pending, canceled or fails. Its original dates stay
visible. A new period or API authority retires the previous report and cancels
its active read. The refresh control offers explicit cancellation while reading
the complete report, including any configured official sources. A retry keeps
its diagnostic and button until the current scope accepts a new report.
The model section exports the currently accepted report as comma-separated values
(CSV) through the shared serializer and file download boundary. Each model retains
its original identity, exact token components, call count, calculated United States
dollar (USD) cost and pricing coverage counts, with the report's period, time zone
and inclusive start/exclusive end in Coordinated Universal Time (UTC). Headers
follow the current interface language; numbers retain machine-readable precision.
The UTF-8 file includes a byte order mark for desktop spreadsheet readers. Export
uses the same confirmed report during a refresh and retires with that report when
the period or server authority changes; it does not initiate another usage read.
Its server identity uses compact inline chrome above the existing overview;
the measured total has the primary typographic weight. Composition and Provider
sections follow one vertical reading column when the canonical call count is
positive, while zero-valued activity buckets remain available for inspection.

Release notes is a canonical CONFIG_SECTIONS entry with an About action. Its
lazy panel bundles root CHANGELOG.md through the shared util parser and uses the
existing safe Markdown renderer. It starts at the installed Overlay version;
searchable descending history and selected details use the same single-column
list-to-detail pattern. History search matches all terms against the same entry's
version identifiers, canonical and displayed release dates, and current language
notes. The preview favors the authored list item that matches the most search
terms from the notes, with author order breaking ties. Version and date searches
keep the first item. Whenever the history shows versions, the search field
describes the keyboard shortcuts and moves focus to the first or last visible
version button on an unmodified Down or Up key. The same navigation used by
Archive moves focus among the displayed version buttons in both full and filtered
history. Page Up and Page Down use the actual version rows in the Settings scroll
area and bring the focused row into view. The history row draws its focus ring
inside the clipped results surface so all sides are visible during keyboard
browsing. Escape on a version button returns focus to the search field with its
query intact. Escape in the focused field clears a nonempty query. The version
button keeps native Enter activation. Website and GitHub links
supplement the offline reading surface rather than providing another content/cache
authority.

The release detail keeps its All versions button and website link at the start
edge of the Settings reading viewport as the notes scroll.

Explicit history/detail transitions hand focus to the newly rendered version
heading or the actual previous version row. Returning to that row restores its
place in the visible history instead of resetting the list to the top. When
the retained search does not show that version, focus goes to the history
search input. These targets derive from the same selected entry and current
filtered history, without another selection or saved scroll state. Deferred
focus retires when the panel disconnects, a newer selection takes ownership,
or the user has moved focus elsewhere. About's Read release notes action gives
focus to the translated settings page heading; ordinary settings entry points
retain their existing search and Tabs focus behavior.

Every dated entry in that source contains explicit zh-CN and en-US bodies.
The shared parser requires both authored languages. Details, summaries, search
content, language attributes, dates and website links follow the current UI
locale while retaining the selected version. Locale readers subscribe to the
existing locale-resource sequence so localized formatting also updates without
requiring unrelated content changes.

## Permission decision presentation

Conversation history labels completed permission decisions as approvals or
denials, including their original task/project exact scope. It reads the same
durable interaction response as before; live approval controls keep their
action labels. Continuation retirement remains separate from the original
authorization decision and never changes that history into a new request.

## Continuous-goal presentation

Chinese work-kind labels in Goal scopes and Work Ledger controls use the existing
Task and Mission product names consistently. Scope text describes the current
owner and its owned work; original titles, protocol identifiers, completion
evidence and unclassified reasons remain unchanged.

The shared Chat/Task/Mission conversation area and an opened SideChat expose the
current continuous-goal HTTP projection and explicit create, pause, resume, budget
and completion controls. Scope, request lifetime, conflict behavior and budget
semantics follow [continuous-goal](continuous-goal.md#user-controls). Delivery Slice
Goal controls retain their separate existing meaning. Goal-controller messages are
real orchestration participants with localized headers and preserved canonical authors.
Manual interaction and screenshot review on the formal development `/ui` surface
provide UI acceptance; API contract checks do not substitute for visual evidence.

The launcher home keeps ordinary chat starters immediately after the real
composer. Selecting a starter fills an empty input directly. Existing unsent text
requires the shared application dialog's explicit replacement confirmation,
including the actual example text for review;
cancellation retains the original draft. Opening and applying the choice are
bound to the original input, text, API authority, selection epoch, project and
composer intent. A retired owner cannot apply the old example to another draft.
The existing input event remains the sole draft update path; no Message or owner
is created by the suggestion. Dialog-opening errors retain the draft and expose
localized feedback with complete diagnostics in the current home surface.
Continuous goal controls require an existing owner. Home and the project
launcher keep the input and starters focused on creating a conversation.
After selecting a Chat, Task or Mission, use the + menu, `/goal`, the status
below the main input or the command palette to open the main goal form.
SideChat uses its own + menu and `/goal` for its independent Session. Its
existing goal bar exposes Details above the side transcript. The command
palette still addresses the main conversation when focus is in SideChat.

An optional objective following `/goal` replaces the invocation in the
corresponding composer draft. Opening the form submits neither a Message
nor a goal. The localized guide explains the controls for the current
surface, completion criteria and progress management. Its initially
collapsed shortcut disclosure leaves the form and execution state unchanged.

The shared create form validates the trimmed objective against the existing
16,000-character limit before mutating the selected owner. This also covers
programmatically prefilled composer drafts,
which native maxlength validity may accept. A localized field error immediately
below Objective retains the complete draft and budgets, keeps the current page,
and focuses that field for correction. Other validation keeps its shared form
feedback. Semantically blank objectives and completion evidence use their existing
field's invalid state, localized error and correction focus too; native required
validation and the existing trimmed submit rules retain their separate roles.
Correcting the field clears the same validation source. The field and submit check
share one client limit; the original
server schema remains authoritative for HTTP and tool input.
The owner-bound control chooses creation or details and retains read-only
handling for archived conversations.
Opening waits for a projection matching the current authority, selection epoch
and owner. A retained previous-owner value during a resource refresh is still
an initial read for the newly selected owner; it cannot imply that no goal
exists. Same-owner background refreshes retain the current projection's
availability, and read failures retain their explicit error feedback.
Session-scoped Goal forms describe their scope as the current conversation,
covering both Chat and Work experiences without exposing the internal chat kind
as a different product mode. The original conversation title still identifies
the exact owner; Task and Mission forms retain their specific owned-work scope.
The main status bar keeps a compact goal indicator. SideChat keeps completed
goals on one summary row with status, truncated objective and Details.
Details retains the complete objective, completion evidence, usage and
budgets. Other statuses retain their usage, reason and current controls.
Confirmation feedback retains its existing lifetime.
Creation remains an explicit action, with automatic-continuation and budget
semantics shown before confirmation. The home composition scrolls as one region
so the input and starters remain reachable with a desktop dock open.

## Current diagnostic log viewer

LogViewer reads the current backend event envelope and preserves nested subject `data`, actual ambient bindings and original raw record in Details. Elapsed duration comes from `data.duration`; subject time/level/service do not change the row header. Historical non-string event time has unknown chronology and its original value remains in details/raw. Unparsed output remains the actual raw diagnostic line without a parallel plaintext interpretation. The live component owns current aggregation/copy behavior; unused duplicate utility aggregation is retired.

LogEntry retains its original string clock, including milliseconds and UTC or
offset designator; newly created Overlay diagnostics use complete ISO instants.
The single log-clock policy recognizes explicit ISO instants, validates their
calendar fields and orders loaded records by actual milliseconds. Equal instants
retain input order; unknown clocks follow in original order. Missing offsets,
non-string subject times and invalid clocks receive no inferred chronology.
Row timestamps use the current locale, browser-local zone, three millisecond
digits and an explicit offset label. Unknown time has localized feedback; the
original string remains available in its title and raw Details. Loaded-log search
includes this same displayed time as well as the original clock. Copy uses the
single canonical text formatter and retains complete source timestamps and fields;
it does not replace them with localized presentation. Log buffering and upload,
backend raw files, support export and durable occurrence clocks keep their contracts.

Log Viewer feedback distinguishes a failed server refresh from revealing the
loaded log path. Both keep the original error in Details and render the current
language in one location above the log list. A refresh failure on the same
connection keeps its last accepted server tail readable with a localized notice.
Search and Copy use the currently loaded records, including matching client or
pipeline logs. The path action becomes available again after a successful read.
During a refresh, the same toolbar action keeps keyboard focus, reports its
localized busy state, and admits one current read.
The accepted server tail and its path belong to the current API connection.
A connection change retires both immediately; an open viewer reads the new
connection and reports loading if it has no visible records. Other sources
remain readable. A refresh under the same connection can retain its accepted
tail while the request is pending.
Log Viewer starts at the latest matching row when opened or filtered. Incoming
records follow the tail only while the view is at the bottom; readers scrolled
up keep their position in the same list, subject to normal bounds and retention.

Log source badges use the current interface language. The loaded-log search
matches the same badge label alongside the stable source identifier, which
continues to identify raw details, copied logs, and exported diagnostics.
The structured server request lifecycle record supplies the method, path, and
localized phase shown in the collapsed row. Received responses show their
recorded status code. The same summary identifies the request's Details action
and participates in loaded-log search. Raw fields and exports retain the
recorded request and its original status values.

Loaded logs have one local literal, case-insensitive query through the shared search primitive. The existing level-qualified aggregation depends only on original sources/level; query filters those records without re-parsing them, and empty/whitespace query returns that base result. The same matching result supplies the list, Copy, the localized count for a search with matches, and no-match feedback. Copy includes all loaded matches. Query covers header/message/structured fields/raw, is retired on close and is not persisted or sent to a backend. Search explicitly covers loaded logs; server tail remains bounded to the current fetch, not full-file history. Clear search and Clear logs keep distinct semantics; source read failures remain visible.

Support ZIP exports exact retained raw files, canonical-time formatted records and original subject details. Historical timestamp/ts fields are diagnostic content rather than alternate clocks. Logging is diagnostic presentation; these records do not synthesize conversation participants or replace durable activity/occurrence timestamps.

## Conversation downloads

An assistant's canonical `Message.structured`, when defined, is a response on
that original Message. The shared message projection retains its lossless JSON
reading text, including null, false, zero and empty objects. Card message runs
bind it to the original message ID and order, outside execution details; delegated
context retains its existing disclosure. The current ToolPayload reader supplies
bounded reading, nested values, raw JSON and exact copying with localized labels.
The shared payload toolbar wraps its complete technical label and actions within
the current container. Narrow payloads place the label above the existing
controls; wide payloads retain a single row when it fits. Raw/readable and
expand/collapse keep their existing state and reading-position owners.
Completed Tool payloads bind Raw and Copy to their canonical `state.output`.
Browser and desktop observation and action receipts can have a JSON header,
a blank line and an external observation. The readable view initially folds
the header into the existing field inspector and displays the observed body
verbatim below it. Expanding the header preserves the original field names,
ordered samples and any omission counts. Only the header supplies execution facts.
ANSI removal and native Bash/Skill wrapper presentation belong only to the
existing readable projection. Decoded JSON string leaves and scalar-array chips
apply the same ANSI presentation cleanup after parsing, retaining multiline
structure and the original value for Raw and Copy.
History pruning changes the model projection;
it does not replace the original value used by these controls.
This creates no Message, Part, participant, execution or persisted result copy.
Live updates, history hydration and moved bundles use the same message facts.
Conversation search reads the same JSON text and locates the original message.
An exact result-segment match retains that reading target. Selecting it reveals
the original result in the existing raw, expanded ToolPayload view and asks the
shared conversation navigator for that payload identity and original message ID.
Main and child transcript scrolling retain their existing mount, ownership and
reading-position mechanisms; ordinary prose and source matches keep their own
targets. Payload navigation requires the original payload mounted within its
owning message card; it creates no result store, message, renderer or model call.
Message copying includes results in original message order. A settled turn
uses its rendered answer groups for prose. Opening the process disclosure
does not add progress narration to the copied reply. Markdown downloads
include safely fenced result JSON in the readable body and still retain original
records; JSON downloads remain the complete original snapshot.

The main Chat/Work conversation menu exports the selected Session through the
existing Project-scoped `GET /export/session/:sessionID` reader. This read uses
Project identity independently of execution-model availability and retains the
original Project lineage check. The download contains the canonical Session
metadata and all persisted Message/Part values for that Session, including
history outside the loaded viewport; it is not a Task/Mission archive or a child
Session tree export. The browser saves JSON and Markdown through the existing
Blob download primitive. Both filenames share a stem with the exact Session
identity. Title slashes and backslashes become underscores before applying the
shared filename rules. The title portion fits on a Unicode code point boundary
within a 200-byte UTF-8 filename budget, reserving the Session identity and
longer format extension in both formats. The exported content preserves the
complete source title.

Markdown message bodies resolve stored attachment link, image and reference
destinations against the export's captured API server base, including its base
path. The micromark concrete CommonMark tokens supply exact destination positions,
including labels with nested brackets;
prose, code examples, labels and formatting retain their original text. Original
message detail records and the JSON snapshot retain their original values. The
links continue to require the original server and its normal access permissions;
the export embeds no credentials or attachment bytes. Connection and selection
ownership apply to the same export operation.

Canonical failed Tool Parts also project their complete transport diagnostic in
original Part order, under the export's captured localized failure or typed
cancellation label and actual tool name. The shared transport formatter supplies
the diagnostic; ANSI cleanup and a content-sized text fence make the readable
projection safe while original detail records and JSON retain the exact failure.
Diagnostic examples remain literal text. Attachment selection continues to read
the existing message/file projections, independently of diagnostic text.

Canonical stored File Parts, including `state.attachments` on a completed Tool
Part, also appear in the readable export in their original part and attachment
order, as file links or image references with their original labels. Image media
classification uses the case-insensitive type/subtype independently of parameters;
the original media declaration remains unchanged. Other
File URL kinds remain in original records. The shared Markdown reference writer
retains literal labels and serializes destinations; it also supplies existing
artifact media exports.
An explicit File Part filename supplies its named-download destination through
the existing transport helper. Two uploaded names for the same canonical bytes
therefore retain their separate download and ZIP member identities. An unnamed
Part keeps the canonical destination. This projection leaves the original File
Parts, JSON snapshot and canonical attachment metadata unchanged.

The same menu can export a ZIP with `conversation.md`, `conversation.json`,
`attachments.json` (schema version 1, exact Session and resource-to-member map),
and stored attachments selected from readable message links, images and File
Parts, including completed Tool attachments through that same readable projection.
The existing syntax reader selects these references once per canonical
resource destination, including explicit named-download actions; raw diagnostic JSON, code examples and external websites are retained as
content rather than fetched. The original JSON and message detail records retain
their original values. A file's canonical attachment reference supplies its media,
size and identity; a named action supplies its explicit caller-owned filename.
The bundle fetches the canonical reference and bytes while mapping each exact
message destination to its member. Two names for the same bytes remain two visible
deliveries under the existing count and byte budgets. Member names use the shared
safe filename allocator, retaining each unique valid original basename and extension
within the shared 200-byte UTF-8 budget. Case-equivalent or normalized collisions
receive the allocator's suffix before the extension; clipping reserves that suffix
and preserves whole code points. Shared component validation supplies Windows
device-name safety, and trailing periods/spaces are removed by the same filename
primitive used for ordinary downloads. Original reference metadata remains exact.
Relative Markdown destinations encode the actual member names. The bundle needs
no original service after extraction for those stored resources.
Already-selected sibling attachments with valid unique original names can retain
their original same-directory links without changing any attachment bytes. The
bundle does not recursively fetch dependencies or rewrite original attachment
content; links requiring renamed, colliding or unselected members keep that limit.

The bundle service owns one limit policy: up to 128 distinct attachments and
256 MiB of declared source bytes, checked before binary reads. The same authority
and cancellation signal cover reference and blob reads, sequential ZIP writing,
cleanup and final admission. Missing or inconsistent references, byte-size
mismatches and read failures fail the export. ZIP cleanup preserves the original
failure and any cleanup diagnostic; a partial archive is never a successful
result. The pinned shared zip.js package is loaded on this format's action and
uses its store writer without browser workers. It creates no host-specific
archive code, durable state, second snapshot or model call.

The request captures API authority, selection lifetime and original Session/
directory. Scope changes and disposal abort it; only the same current target
can initiate the download or show its localized busy/result feedback. The shared
header feedback announces download initiation, rather than claiming the browser
has finished saving. It does not synthesize messages or invoke a model.

## Archive queries

Settings Archive opens retained Chat/Work, Task and Mission rows through the same
typed navigation callbacks as the active Work Ledger. The explicit localized Open
action reads original identity and history while preserving archive metadata; it
does not restore or admit execution. It follows ordinary authority, selection
epoch and unsaved-file navigation admission. Reopening the current ready identity
also closes Settings and reveals its conversation under the same authority/epoch.
If Open still owned focus when Settings closed, the accepted exact archived
item transfers focus to its read-only notice. A later user focus change or
replacement selection retires that handoff. Ordinary Settings dismissal keeps
its original return focus.
Restore and permanent deletion have separate actions. The shared confirmation
dialog identifies the archived record by title, work kind, project and directory.
It binds the confirmation to the current query, row and API authority. Changes
to that exact record and reconnection verify the original archive time with the
canonical selection read. A changed archive state retires the owning dialog.
Confirmation rechecks the same state before dispatching a new deletion. An
uncertain deletion keeps the original diagnostics and offers an explicit retry
for the same row and connection. Pending deletions are kept per row while the
page is mounted on that connection. Search, pagination and other row actions
leave them intact. The domain's existing deletion receipt or cleanup replay
settles the matching pending deletion before the archive refresh.
Task deletion sends the same original Task and project directory that the
confirmation names. The Task endpoint's committed result, cleanup receipt, or
same-owner deletion replay authorizes the success projection. A not-found
response stays visible as a failure.

The Chat/Work, Task and Mission archive/restore endpoints use the existing
Project identity context independently of execution-model initialization.
Their original ownership, cancellation, physical settlement, closure and
retention transactions remain authoritative. Restore retains the original
stopped occurrence and paused Goal; it does not admit new execution.
Both archive and restore validate the current write receipt for the exact
owner and requested archive state. An interrupted or invalid receipt triggers
one exact read on the same API authority. The observed state of the original
Task, Mission Session or right-sidebar conversation authorizes the existing
post-commit reconciliation. Explicit server refusals retain their error
contract. If the result remains uncertain, feedback retains the original write
and read diagnostics. Active archive feedback directs the operator to the
archive for the selected project's item. Confirmation never repeats the write.
Task archive actions in the Work Ledger and conversation title identify the
cancellation when the Task still has an open execution occurrence. They use
the same lifecycle condition as the Task stop action, including when the
occurrence has no current runtime activity.

Settings Archive passes its current search to the existing archived Work Ledger
reader. Search runs over the complete archive before cursor pagination. The
effective search trims surrounding whitespace. Query replacement and API
authority changes immediately retire the previous request, rows and cursor.
Session updates refresh the archive when their committed change affects archive
membership or the session belongs to the archive. The work ledger supplies both
facts from the existing session publication.
Background refresh keeps the accepted archive rows available for reading while
the next result is pending. Open and keyboard navigation stay available for the
accepted rows. On accepting the refresh, a focused row action follows its
original identity or returns to the current search if it has left the result.
Other focused controls keep their focus. Restore and deletion keep their current
read and mutation admission checks.
Nonempty input changes use the command palette's Work Ledger search delay;
the initial read, a connection change and clearing the search read immediately.
The result count reflects accepted rows and stays hidden while the new query
awaits its first result or has a read error before accepting any rows.
The shared SearchField can focus the first or last accepted Open action with
Down or Up in both the full archive and a filtered list. It exposes localized
guidance when an action is usable and otherwise preserves normal input behavior.
From a focused Open action, Down and Up move to the adjacent available
Open action in the current loaded collection. Page Up and Page Down move through
that collection by approximately one settings viewport, using the full result row
for measurement and visibility.
The resulting Open action receives focus. Escape returns focus to the editable
search field with the accepted query and results intact. Tab keeps the usual row
action order.
Active and archived Work Ledger list requests keep the standard read deadline
even when their caller provides a cancellation signal. Timeout preserves its
diagnostic and the existing read error recovery; query replacement still retires
the old read without presenting it as a timeout.
Continuation and post-mutation reload keep the current query. The shared search
field stays editable during reads and is disabled during a row mutation; clearing
it reloads the first unfiltered page. Empty results are localized separately from
an empty archive.
Archive failures present a localized operation summary with the original
diagnostic details. A failed continuation keeps the accepted rows and cursor
and presents its failure above the existing continuation action. When focus
remains there, the footer is brought into view without moving focus. Retrying
uses that same cursor and query; first-page failures use the existing list Retry.
First-page and post-mutation refresh Retry retain their trigger and diagnostic
while the read is pending. A successful retry transfers focus to the section
heading only if that trigger still owns it, before the feedback is retired.
Continuing while the Load more button has focus preserves that focus during the
read. On success, if the operator is still on that button, focus moves to Open
on the first appended row and scrolls the whole row into view. If the cursor is
exhausted with no new rows, focus moves to Open on the last retained row.
After a committed row action, the same reader follows canonical cursor pages
through the previously loaded surviving tail, or through exhaustion. Its boundary
uses the public pinned/updated/kind:id order, independently of directory-scoped
UI row identity. Each page retains the existing request generation and authority;
the refreshed window and continuation cursor commit together. Ordinary initial
and continuation reads still fetch one page.
If that refresh fails, its own Retry keeps the accepted rows, current search,
and the committed action receipt. It reads through the last surviving row or
exhaustion without repeating the write.
Row-action settlement can move focus only while it remains on the original
control or has returned to the document body after the control was disabled or
removed. If another control has focus, the action leaves it there. A successful
action otherwise moves focus to the surviving row at the same position (or the
last row), or to the section heading if no row remains. An unconfirmed deletion
offers focus to its retry action. A definitive failure returns focus to the
original control when it is still connected.

The shared Work Ledger candidate reader matches the owning Project's current
custom name for Chat/Work, Mission and Task records as well as their existing
title, identity, kind and directory fields. Active and archived reads retain the
same literal escaping, directory scope and cursor order; Project rename is read
from the canonical Project row. Archive rows present the existing canonical
project display name with their complete real directory on a separate metadata
line. This presentation uses the same fully loaded Work Ledger project projection
as other project labels, without adding a second name store or changing row identity.
An archived Mission with a saved request shows its canonical `pendingPromptText`
between the title and the Project metadata, under the existing localized Saved
request label. The list displays up to two lines of the original request. Opening
the row shows the complete request in the retained conversation.
The localized Open, Restore and permanent-delete accessible names identify the
original item, the same displayed Project and the row's exact directory when
present. The existing armed-delete description uses the same identity; its
confirmation is unchanged.
The command palette's Mission/child-Task relevance check reads that same current
project name, so a server project-name match is not discarded by local descendant
selection. Work hints use the canonical project display primitive; their original
selection callbacks and per-kind semantics remain unchanged.

## Command palette queries

Edit → Search and the declared Windows/Linux Ctrl+G accelerator request the same
command palette directly, alongside its existing Ctrl/Cmd+K entry. The macOS
native menu retains its own Cmd+G binding and mutually exclusive event bridge.
Search does not locate an obsolete sidebar input or synthesize another button
click. Ordinary shared dialogs own foreground keyboard input: global File/Alt
shortcuts and native menu actions cannot navigate away from their unsaved forms.
The command palette itself retains global navigation ownership. Chrome search
requests obey the same foreground-dialog boundary as its K shortcut.
The Windows/Linux menubar cancels a pending bare Alt press on another key
or a pointer press, including events consumed by a child editor. Releasing Alt
after a shortcut or an Alt-click leaves focus with that interaction. A bare Alt
press and the declared menu access keys keep their existing menu behavior.

Theme and language commands describe the current matching appearance preference
using the same setting values as Appearance. The System theme stays identifiable
as the selected preference regardless of the resolved palette. The localized
description is separate from the combobox's current keyboard option.

On the conversation surface, Home or a loaded conversation also supplies App's
existing Goal-open request to the palette. A nonempty matching query exposes
the localized Open goal action before work matches. It opens the same owner-bound
form and guide used by the Home/composer entries, retaining their draft, read-only
and creation semantics. It neither creates a Goal nor performs another Goal read.
Its search metadata consumes the existing localized token/automatic-turn budget,
Pause and Resume labels, alongside the canonical Goal terms. The result hint
describes those existing operations; no second command catalog or execution path
is introduced to make those controls discoverable in the current language.
For archived work the same command offers to view the goal and explains the
restoration requirement. It uses the current selected record's read-only state
shared with the goal control, which shows existing details or the archived guide.
Mission Board has no current-page Goal action. Empty-query recent work and
suggested actions, work pagination and numbered work shortcuts retain their order.

The command palette reads current, unarchived Project/Chat/Task/Mission records through the
existing Work Ledger search and public cursor. An empty query shows up to nine
recent selectable work items; Project rows do not consume that empty-query allowance.
Nonempty queries include matching Project names, IDs and directories, use bounded
pages with explicit continuation, and flatten only the
canonical Mission child Tasks. Search covers original titles, IDs, directories
and technical kinds, including each conversation's canonical Chat/Work experience.
Active and archived searches also match a Mission's current saved draft request
as a literal substring before applying the existing pagination. The command
palette uses the same draft text when deciding whether the Mission itself belongs
in the results. Matching a draft request retains the Mission's normal Project
scope, archive visibility, and selection identity.
Surrounding whitespace preserves the current effective query, accepted results,
cursor and diagnostics. The input keeps the operator's text.
While open, the palette refreshes that same query on confirmed Session title
changes, Project updates, archive and restore updates, and connection recovery
from the shared Work Ledger stream. Archive notices come from the existing
committed work record update. The palette rebuilds the accepted result range
from the first page before replacing the rows and cursor. Notifications
received during an active read share one follow-up. The existing footer retries
the failed read from its original starting point.
The global search Dialog owns closing; Tab can move from the query to its
footer without clearing the query. One footer action continues or retries
the current page and holds keyboard focus while it remains available. When
the last page removes a focused action, the query receives focus.
The shared active/archive projection uses the pinned Unicode 17.0.0 simple
case folding groups (C + S) for literal substring discovery before pagination.
One bound SQLite GLOB parameter encodes each case-equivalent code point as a
finite character class and escapes the input's GLOB metacharacters. Percent,
underscore, backslash, asterisks, question marks and brackets remain literal;
archive visibility, directory boundaries, ordering and cursors are unchanged.
The Command Palette's Mission and child Task relevance uses the same groups
through the shared pure Unicode matcher. Original names, requests and paths
are preserved; accent removal, normalization and multi-code-point full folding
are outside this contract. No normalized persistent copy is introduced.
`node script/generate-unicode-search.mjs --check` verifies the generated groups
against the pinned official data and license in the archive-recovery evidence.
Local text search and Composer mention metadata ranking reuse that same simple
fold through the shared text-search service. Complete-substring and all-term
matching retain their existing whitespace, field and ordering contracts; the
Mission board, settings and reference/model pickers preserve original labels.
Find-in-conversation uses the same fold for its query, original-message body,
saved Source context and preview positions before navigating to the original
Message/Source identity. No locale-dependent normalized copy is persisted.

The shared search entry and its input describe projects, chats, work and commands in the
current UI language. Canonical ledger results share a Projects, chats and work heading;
empty results describe the same scope, and each row retains its original title
and actual kind. The selected conversation
header's item menu uses the same More actions label as Work Ledger item menus,
while the actual Project menu retains its Project actions identity.

Top-level selectable item membership comes from the Work Ledger response.
For each Chat and Work row, the list, archive and selected-item response carry
`pendingInteractions`. The count shares the Mission root's durable permission
and question projection. Each project contributes only standalone requests in
that conversation tree. Task-owned requests remain with the Task. An unanswered
question stays pending until its recorded answer, dismissal, expiry or abandonment.
The sidebar shows this count independently of the conversation activity indicator.
The selected Mission also lists child Tasks that need input above its transcript,
including when the sidebar is closed. Each action opens the owning Task through
Work Ledger navigation. Only that Task's pending count is shown for the action.
The Mission's aggregate includes both its own and its children's requests.
An active Task with a matching Mission binding in the current ledger offers
a return action in its header. Decisions stay in the owning interaction surface.
The palette keeps its existing parent/child relevance selection when expanding
a Mission's complete Task collection. Accepted ledger items proceed directly
to the visible command list; local action commands retain their text filter.
Conversation experience is read from the same canonical metadata used to
classify that conversation and to produce its public row.

Selectable work commands retain the original title and show the current UI
language's kind label beside the original Project directory basename. Project
commands use the shared Project display name and show the localized Project kind
beside the original full directory, so equal names remain distinguishable. Each
Project keeps its name on its own line and lets the directory wrap below it;
the selected candidate background covers both lines while its group heading stays separate.
Mission results with a saved pending request present a compact draft preview
before their Project context. The existing Work Ledger `pendingPromptText`
supplies the author's text, preceded by the current language's draft label.
The two-line preview also appears in recent work. It lives in the existing
option description, with the same title, search criteria, selection identity,
and read-only full request available on opening the Mission.
Mission and conversation matches for a nonempty query wrap the complete
original title before selection. Recent work for an empty query retains its
compact title preview.
Selecting a Project calls the same existing Project navigation owner as its sidebar header;
it restores that Project's composer intent without creating a conversation or execution.
Chat and
Work icons and labels use the same canonical conversation-experience helpers as
the Work Ledger and Archive, so equal titles within one Project remain
distinguishable through the existing visible and accessible option description.

Each query owns its existing AbortController and captured API authority. Query
replacement, closing, reopening and authority changes retire prior responses,
errors and completion callbacks. Pagination retains accepted rows by kind:id.
Local commands remain usable while work records load or fail. Loading, empty
results and failed reads have distinct UI states; failures expose the original
diagnostic and a current-query retry beside the results.

Local command discovery uses the same metadata-term matcher as the model and
Provider selectors: every whitespace-separated term matches the candidate's
label, hint or authored keywords, in any order. Work Ledger requests and its
child-row relevance keep their original complete-substring query contract.
Content, source, log and table searches retain their literal-text semantics.

Filtering precedes group headings and numeric shortcuts. Ctrl+1 through Ctrl+9
select those same currently listed work items. Tab moves between the search
input and the dialog's actions. The listbox uses the input's virtual focus,
including arrow and page navigation, and stays out of the sequential focus
order even when it scrolls. Moving to a dialog action preserves the focused
result and the current list position. When a completed continuation or
retry removes its focused button, only that still-current operation may restore
the search input, and only if focus has fallen to the document body. It preserves
scroll position and does not override a new user focus target.

The shared ComboboxControl retains an existing focused option while its canonical
key remains in the current collection. Appending results or updating their labels
does not reset the active option to the first row or trigger a return to the top.
Only a missing or retired key receives the current first option after collection
commit. When the command palette identifies an equivalent input, the control
can carry the existing option through Kobalte's input reset if the input still
owns focus and the option still exists. Kobalte retains ownership of keyboard
selection and scrolling.
Option elements derive their IDs from the existing Combobox root namespace and
canonical item keys, so collection updates retain valid active-descendant and
label/description references alongside the actual highlighted option.

The existing Kobalte patch owns shared list page navigation. Page Up and Page
Down retain the last reachable enabled item when the remaining content is shorter
than a page, including a valid empty-string key. The default delegate continues
to use the rendered list's page size; consumers with their own virtualized page
delegate retain that delegate. Canonical keys stay unchanged. List layout lookup,
Combobox active-descendant lookup and shared focus restoration/scrolling escape
keys at their CSS selector boundary, so Windows directory keys retain their real
element and accessibility identity. Focus movement remains separate from selection;
the existing input/list event handlers and selection manager remain the owners.

Closing the palette restores its original visible focus target through the
Dialog's close-auto-focus lifecycle, after Combobox selection has finished
focusing its own input. A newly opened palette or a command's new focus target
keeps ownership; there is no immediate competing focus write in the close action.

The shared ComboboxControl supplies Kobalte's public translation callbacks from
the existing UI locale, including candidate counts, localized numbers, selection
announcements and suggestion labels. Original option text is preserved. This
applies to the command palette and scheduled-automation timezone control without
a separate locale provider or custom announcement channel.

The current Project GET and display-name PATCH use Project identity admission.
Display metadata is read from the canonical Project record, and a name-only
update publishes its existing `project.updated` fact without entering Instance
teardown or executable-model initialization. General Project property updates
retain their runtime lifecycle. The Work Ledger runtime projection retains its
Project rows alongside execution rows; directory lists and the Home project
name derive from this same projection. Home and the sidebar use the shared
project display-name formatter, so an existing custom name survives selection,
metadata refresh and reopening without changing the workspace directory.

Metadata rename operations use the shared AppDialog's asynchronous confirmation.
The current completion owns the callback; presentation state stays in the existing
dialog store. Validation and ownership checks run inside the existing transition
queue, while the mutation runs outside that queue. The dialog retains input and
shows a localized error with original diagnostic details when confirmation fails.
Only its current completion may close it or restore input focus; replacement and
late completion retain the existing epoch and native-surface ownership contract.
Submitting disables the text input and duplicate confirmation and applies the
existing dismissal rule until that write settles. Chat, Work, Task and Mission
retain the existing trimmed 200-character title contract. Project names retain
their own validation.

A confirmed Task rename remains successful if a subsequent list or board read
fails. The existing read-error state and diagnostic retain that refresh failure;
the acknowledged mutation is not reported as a rejected write. Shared refresh
effects after all metadata renames use the existing post-commit effect owner.
Task rename from a sidebar row uses the Task and project directory on that row.
The current workspace selection is preserved. The shared dialog returns focus
to the initiating row when it is still mounted.
Task cancellation from a sidebar row sends the Task and project directory
from the confirmed row to the existing Task cancellation endpoint. The
composer continues to use the owner of its current Task or prompt request.
Sidebar stop confirmations show the original work's project name and full
directory together with its title. This applies to background activity and
work across projects with the same display name.
Stoppable Task and Mission rows expose a `stopRevision` derived from the
current owner's durable inputs and execution boundaries. A Mission includes
the boundaries of its associated root Tasks. The sidebar dismisses a pending
confirmation when the target, revision or ability to stop changes. Its
`overlay.work_ledger` stop request must carry the reviewed revision as
`expectedStopRevision`. The server checks it in the cancellation transaction
and returns a conflict for stale decisions. A replay of an accepted request
retains its recorded outcome. Direct composer stops and lifecycle operations
such as archive keep their own admission rules.

Header mutations return their original promises to the current title component.
Its selection/API scope owns duplicate-submission state and visible failures;
the main entry wrapper does not consume these errors first. Sidebar row actions
use their existing generation, stable row and API authority. Both retain the
original diagnostic and show the shared localized AppDialog only while that
owner remains current. An unconfirmed result is not presented as a committed
or rolled-back mutation. Closing the notice returns to the explicitly captured
current header trigger or sidebar main button through the shared Dialog owner.

Project-group actions likewise return their original promises to their component.
The anonymous-project conversion operation publishes the original typed errors:
validation or promotion-domain rejection at 400, prompt ownership or project
admission conflicts at 409, and directory-admission or unknown failures at 500.
Its OpenAPI and generated SDK reuse those domain schemas; runtime conversion,
identity relocation and the visible diagnostic continue through their existing owners.
The current conversion action presents a localized name-retry notice for its
typed 400 `AnonymousProjectPromotionError` with reason `invalid_name`, retaining
the original response details and the existing dialog scope and focus owner.
Conversion reserves departure after the ordinary terminal and editor decisions.
Only an accepted conversion commits the departure. Rejection releases the
reservation with the current file tabs and editor drafts still mounted.
Its API authority, directory and action generation own busy state and visible
failure diagnostics; the Project pin adapter does not consume mutation errors.
Rename, anonymous naming and delete confirmation pass the shared AppDialog's
existing presentation callbacks through their original business callbacks.
Their return target is the visible Project main button under the existing group
head, because the hover-only action trigger may remain connected while hidden.
The main button stays focusable during an action while ignoring repeat clicks;
other action buttons disable duplicate submission. A retired group or API scope
cannot open a late failure dialog or reclaim focus in another scope.

All Project records, including anonymous projects, enter the Pinned section from
their canonical `pinned` property. Pinned anonymous groups retain their existing
anonymous header and conversion action. Normal progressive grouping remains
independent of that section.

Successful Project pin changes transfer keyboard continuity through the surviving
Work Ledger parent. One transient presentation intent records the originating
API, Project, directory, organization and requested pin; it never supplies the
business projection. After acknowledgement, the existing complete paginated
refresh and its current loading/error owner determine when reconciliation has
settled. The matching current Project main button receives focus only if BODY
still owns it. In one-list organization, a visible record from that Project is
the destination; a hidden entry uses the same collection's expansion control,
and a Project with no rendered representation uses its organization control.
The browser reveals the newly focused control without selecting a record or
expanding the list. New focus, superseding action, layout/API retirement and
failed reads retire the intent; no old-component retry timer reclaims focus.

## Native dependency source and qualification

The Overlay's root Cargo manifest owns one crates.io patch for GLib 0.18.5 in
`patches/rust/glib-0.18.5`. This licensed production source retains the GTK 0.18
interface and features and incorporates the official RUSTSEC-2024-0429
`VariantStrIter` mutable out-pointer correction. Upstream test-only declarations
and standalone test/benchmark targets are omitted. The lock retains real
version 0.18.5 and records the path dependency; no registry or newer-version
fallback owns the same capability.

The existing Rust dependency checker dispatches by its actual compiler host.
Windows retains its current production and event-listener contracts. Linux
qualifies GLib using the canonical complete `build:overlay` invocation's exact
library artifact, application profile, features and dependency-owned native
search paths. A separate opt-level=3 library run shares that manifest and lock
and is recorded separately from the production application. Neither compilation
nor these data contracts establishes native GUI acceptance.

Root `packageManager` and `engines.node` own the Bun and Node.js build runtimes.
CI reads the same package file. The Docker builder receives those declarations
as build arguments, evaluates current inputs through Docker's layer cache, and
mounts only the required sources, host-built frontend, root Rust patch and server
defaults at their canonical `/repo/packages/...` and `/repo/patches/rust` paths.
Its Tauri build uses the current lock and consumes that completed frontend.
The dedicated Cargo home volume owns both registry and public Git cache entries.


### Full-response metadata-only replies

A complete successful Session response can contain only protocol steps, empty
text and reasoning. Tree-writer retains its canonical Message and step/Tool
facts as metadata, following the shared content predicate used by live Parts
and history. Projecting those body Part types does not require a visible card
when the exact Message owner is metadata-only and the Part has no visible
content. Identity, Session and order-key validation still apply; a Part with
visible content requires its actual card. Successful acceptance of an empty
reply therefore settles without inventing a bubble or reporting a projection
failure. Structured responses, original errors and actual body content retain
their existing display contract.

### Cancelled Task execution display

Task execution hydration carries `terminalOccurrences` from the existing Task
lifecycle projection alongside the original Agent execution occurrences. These
are the original Task terminal identities, epochs and times; retained lifecycle
and incomplete assistant records remain audit facts. Overlay's common source
reader derives `skipped` and a fixed completion time for a running, pending or
unobserved occurrence covered by a later Task cancellation boundary. Every
Task conversation, execution rail and member detail uses this same display
projection. Existing completed, error, skipped and idle facts keep their status;
inputs started after cancellation retain their own execution. Historical
boundaries survive Task reopening, and the selected Task identity scopes the
projection. Reading this display never publishes a lifecycle event or rewrites
an assistant, Provider outcome, or cancellation control path.


### Assistant error diagnostics and compaction rejection

Assistant failure projection retains its original reason and the complete canonical
NamedError JSON in the existing diagnostic-details channel, including an original
Provider response body when present. Main, historical Message, Side Chat and member
views consume that same projection. Search and export retain the original reason
and Message data. Copy retains the original reason and complete diagnostic.

Failure cards and their error indicators share one read-only display projection.
A canonical CompactionSummaryInvalidError uses its structured reason to distinguish
a replacement that would not shorten context from an incomplete summary. Its
localized explanation and optional original token estimates follow the current
interface language at render time. The original diagnostic remains in Details;
rendering does not publish a summary, change a control outcome or alter messages.
Other Provider error reasons remain directly readable. Cancellation keeps its
neutral display and original diagnostic format. Cancelled tool calls use a
single cancelled presentation in group counts, expanded rows and detail cards.
Their summary keeps the invocation identity and the localized status. The
original cancellation reason remains available in the diagnostic details.

### Unified bottom-left rail notice card system (Provider discovery & real browser extension)

`#providerDiscoveryBubbleHost` mounts a single shared `RailNoticeTray`
(`.rail-notice-tray`, defined in `components/ui/RailNoticeCard.tsx`) anchored in
the bottom-left corner above the sidebar footer (dynamically tracking
`--ui-sidebar-width` minus the symmetric left-rail inset so the card expands
and contracts live with the resizable left column, compacting horizontally into
a single bottom-left floating capsule when the sidebar is collapsed, hiding
cleanly when empty or while Settings is open, and reserving exact vertical
scroll clearance in `.work-ledger-projects-scroll` and `.mailbox-panel__body`
by active item count).
Both `BrowserExtensionInstallPrompt` and `ProviderDiscoveryBanner` render
through the same `RailNoticeItem` primitive with unified single-row trigger
anatomy (icon, semantic status dot `accent | ok | warn | error`, concise label,
optional trailing status/count badge, and sibling quick-dismiss button) and a
unified upward non-modal Kobalte `Popover` (`.rail-notice-popover`,
`placement="top-start"`, anchored via `getAnchorRect` to `.rail-notice-tray` so
opening one notice never covers its sibling row, with a shared icon + title +
badge + action header).

- **Local Provider and external MCP auto-discovery (`ProviderDiscoveryBanner`)**:
  After healthy connection establishment and on Provider mutations or scope
  transitions, Overlay reads the scoped `/provider/discovery` or
  `/global/providers/discovery` report under `ApiAuthority` and directory
  ownership, plus external MCP discovery summaries. Clicking its tray row opens
  the unified popover listing actionable undismissed entries and newly connected
  model receipts in shared `.rail-notice-row` tonal cards with one-click connect,
  model selection, authentication, Settings jump (`View all`), and dismissal
  controls; dismissals persist by server-owned fingerprint, while Providers
  Settings separately lists the complete local inventory with an explicit rescan
  control.
- **Proactive real browser extension prompt (`BrowserExtensionInstallPrompt`)**:
  When connected to a local OpenCorvus server and not previously dismissed,
  subscribes to the shared reference-counted `createBrowserExtensionMonitor`
  feed and surfaces proactively in the unified tray whenever the Real Browser
  plugin state is `not_installed` or `waiting_connection`. Clicking its tray row
  opens the unified popover hosting `<BrowserExtensionCard variant="prompt" hideHeader />`
  with unified header actions (Settings shortcut to `browser-computer`, refresh,
  and dismiss) and runs one-click preparation through the feed's single
  authoritative install path (`POST /global/browser-extension/install` with
  post-write disk verification and config mode sync), transitioning live
  in-place into an adaptive 3-step setup wizard (auto-detected Chromium browser
  picker, Step 1 copy/open browser via `POST /global/browser-extension/open-browser`,
  Step 2 browser-specific Developer Mode cue, and Step 3 isolated folder-path
  copy + highlighted folder reveal so Step 1 never clobbers the folder path on
  the clipboard; advanced download/rebuild/pairing-token/uninstall controls stay
  collapsed inside `Disclosure`). Explicit dismissal persists in `localStorage`
  and immediately disposes the monitor subscription; once the extension connects
  and the popover is closed, or when initial status probing fails on a remote
  server where local extension management is unavailable, the prompt
  automatically retires with zero idle background polling.

## Artifact Space (`ArtifactSpace`)

Artifact Space is a peer top-level primary workspace surface (`primarySurface: "space"`,
navigated from the left Work Ledger rail, Command Palette, `?surface=space` URL
locations, and the Right Dock Deliverables panel's "View all in Space" action).
It queries the global cross-project projection `GET /space/artifacts` (with
optional project directory scoping, category/pinned/archive/fork filters, FTS5
search, compound cursor pagination, and live category/project facets), toggles
project-scoped pins via `PATCH /space/artifacts/:entryID/pin`, and receives
`space.artifact-changed` over the existing `/work-ledger/events` server-sent
events stream. Each change carries the committed, monotonically increasing
`artifact_space_change.revision` as its `sequence`. Local commit notifications
and peer database wakeups drain the same ordered cursor, starting at the
current revision when the stream opens. Reconnection also triggers a refresh.

The active gallery coalesces refreshes for 250 ms. It rereads the current
query from the first page up to the larger of 40 and the loaded item count.
`readArtifactSpaceWindow` follows cursors in pages of at most 100, deduplicates
by entry identity and stops at the target or the end of the results. A window
of 140 entries therefore survives refresh when 140 matches remain. Only the
current request may replace items, facets and the continuation cursor together.
Background refresh restores the scroll offset.

The response keeps `subtitle` separate from structured `subtitleMetrics`
entries. The client formats each `{ kind, count }` with the current locale's
`space.metric.<kind>` plural rules and joins the labels with the subtitle.

An assistant can deliver a file through a Markdown link to an explicit
`read(asAttachment: true)` snapshot. When the reply finishes normally, Space
matches canonical links and named downloads against completed snapshot receipts
from the same Session and accepted inputs. Each linked original becomes a
`session_file` of the delivery Message, using the receipt's project, name,
media type and size. Repeated links to the same original share one card.
The gallery reads the saved bytes even if the working file changes later.
An ordinary preview, an unlinked snapshot or a code example stays outside this
projection. Live indexing and derived-index rebuilds use the same reader.

Gallery cards lazy-load cover thumbnails via `IntersectionObserver` and
`AttachmentStore` `?variant=screenshot-browser-thumbnail` URLs (derived from
the published `coverUrl` via `SCREENSHOT_BROWSER_THUMBNAIL_VARIANT`) while keeping heavy renderers
unmounted until a card is selected. Selecting an entry opens the inline
`ArtifactSpaceInspector` (supporting full-surface expand and Escape dismiss),
which renders directly through the existing authoritative viewers
(`InteractiveArtifactPart`, `ConversationArtifactInspector`, `OfficePreview`,
`FilePreviewArtifact`, `PreviewableImage`) rather than duplicating content
renderers. Its header actions download the editable original (preferring the
linked `.pptx`/`.docx`/`.xlsx` source for merged `work_artifact_deliver`
deliverables), jump directly to the producing Chat/Work/Mission/Task and scroll
to highlight the owning `messageID`, or quote the artifact back into the
conversation composer. Quoting a merged Office delivery stages its editable
original from the same source download as the inspector. Rendering its preview
is independent of staging the original. If the original is missing, the
inspector reports the error. An interactive spreadsheet quotes its current
worksheet values.
All Space labels, category chips, filters, empty states,
and error notices follow the active UI locale (`zh-CN` / `en-US`), while
preserving original artifact titles and filenames verbatim.
Cards and the inspector identify copied messages as branches or side chats
using the same copy and ownership facts, including in the expanded inspector
and after a conversation rename. Accessible action names include the artifact
and its source so users can distinguish same-named items across conversations.
When identical artifact titles have owners whose names coincide in a supported
locale, the server assigns searchable short identifiers before filtering or
pagination. Cards, inspector headings and action names retain these identifiers
across locale changes, including when only one match remains.
Space prepares the visible quote before leaving the selected entry. A published
interactive item uses the loaded reader for its session and artifact. The
draft includes the title, artifact identifier and named text exports from
the existing renderer under the file quote's snippet limit and truncation notice.
Companion media stay referenced by name. A renderer whose primary source is
a stored attachment passes that original through the composer attachment
path. An app without exported content retains its identity reference. Local
code edits take precedence over the published code. For an interactive
workbook the mounted reader supplies the same current worksheet
values as Download. The draft identifies the published artifact separately
from these local values and includes each sheet in workbook order using the
file quote's snippet limit and truncation notice. A workbook read error stays
in the inspector. Quoting changes neither the published workbook nor the
conversation history until the user sends the draft.
Workbook quote, copy and download preparation commit the active cell and
await application of the latest formula results before reading current values.
Native Office readers in Space and the task resource inspector use the
remaining vertical space below file information and controls. The Office
stage retains its own minimum height when the available area is short.
Task resource readers assemble the complete series of byte ranges for both
attachments and inline content. Each chunk must retain the same media type,
length, entity tag and disposition filename. Named attachments retain their
original bytes. Only inline content enters text decoding after assembly.
