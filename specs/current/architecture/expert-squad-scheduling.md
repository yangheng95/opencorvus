# Expert identity, capabilities and optional scheduling guidance

Expert Squads define identity and authorized capabilities. A Task freezes its selected package revision and projects exact Agent identities, runtime templates, tools and Skills from that revision. A label, generated expert name, workflow node or role description cannot replace the projected Agent identity or enlarge its grants.

Fact-Check uses its actual projected tool declarations for independent inspection
and computation, including read-only commands when already granted. Its core
template does not maintain a second tool inventory. Source evidence, business
deliverables, code, configuration, Git history, memory and external state remain
outside its mutation responsibility. Temporary verification output belongs in
Task-owned scratch; the real review and Artifact tools retain judgment authority.

Without an explicit Squad selection, the native creator first searches installed canonical candidates through its occurrence-bound `capability_search` and reads promising candidates with the directly available `panel_expert_squad_inspect`. It prefers a Squad only when the complete outcome, actual capabilities, ownership and acceptance boundary are very well matched. If candidate search and inspection establish no very well matched Squad, it selects the embedded `dynamic` package to generate Task-local experts. This decision belongs to the real streamed creator conversation before Task package binding; the Host does not classify prose, choose a fuzzy winner or add a selection gate.

The canonical configuration default is Dynamic, so the generation capability is available without an external payload install. That default does not instruct creators to skip search. Explicit operator selection wins; existing Tasks retain their immutable package bytes. Dynamic's scheduler inherits `orchestrator-base`, `scheduler-transport`, lightweight read-only workspace inspection (`read`, `glob`, `search_code`, `list`, `todo`), and `team_collab`, while mapping each Task-local expert to one of three orthogonal least-privilege capability envelopes and independent Sessions/dispatches:
- `dynamic-generalist`: read-only investigation, planning, code/architecture analysis (`code_intel`), visual inspection (`vision_inspect`), external research, and synthesis;
- `dynamic-builder`: repository mutation, implementation, work-artifact authoring/delivery (`work_artifact_*`), visual inspection, and managed worktree isolation;
- `dynamic-verifier`: independent executable verification, testing, scripting (`bash`, `process`, `run_script`), and live browser/visual acceptance (`browser_*`, `vision_inspect`) without file-editing tools (`edit`, `write`, `apply_patch`).

Dynamic does not generate a second runtime identity, silently install a package or change the Task's selected Squad. Persistent package authoring remains an explicitly selected Generate Expert Squads capability.

The low-level SDK/HTTP `task.create` and model-facing `panel_create_task` require an exact creator-selected `promptProfile`. They freeze identity and execute the request; they do not perform hidden model selection. SDK clients wanting automatic selection submit the original request to a native Work/Chat/Control conversation or Mission, where search, candidate inspection and the eventual creation Tool are real visible participant facts. Conversation catalog publication exposes installed Squad candidates only to a caller already granted Task creation; running fixed-package Tasks keep their own capability projection. Mission search remains inside its immutable held set.

## Scheduling

The Orchestrator chooses useful responsibilities and actual input dependencies from the original request, current evidence, permissions, capacity and workspace ownership. It may use a Directed Acyclic Graph (DAG), parallel branches and joins, conditional alternatives, local investigation/repair loops, or a mixture. New evidence may change the partition and order. A local continuation reuses the exact responsible dispatch/Session; a new independent responsibility gets a new initial dispatch, even when it uses the same projected Agent or suggested node.

Current shipped packages and the portable authoring template grant `dispatch_agents`
as their scheduler dispatch surface. One visible streamed call carries the complete
independent ready set in aligned `team` and `dispatches` rows; a single responsibility
uses a one-member collection. Each `team` row declares the member's Task-local `name`,
`target`, `responsibility`, `boundary`, `expected_result`, `depends_on`, and optional
`owned_paths`, per-member `model` (`provider/model`), and `max_steps` (`1..200`) effort cap.
The Host propagates each member's charter and active frontier roster into its initial visible
user Turn and `session.metadata.dynamicMember`, surfaces write-member `owned_paths` overlap
diagnostics without blocking scheduling, enforces per-member model and step caps, and
projects member identity into `describeTask`, `compileBoard`, and Overlay UI surfaces.
`dispatch_agents.join_mode` defaults to `"all"` (barrier wait until every frontier member
settles) and optionally accepts `"any"` (incremental direct wake as each member settles, with
independent per-member recovery tracking). This preserves concurrent worker Sessions even when
the Provider serializes function calls and the first decision closes the current
Orchestrator Turn. The existing collection executor owns member checkpoints and
recovery through the canonical dispatch runtime; it introduces no Host-selected
workflow, model-step exception, grant alias or additional state. Installed packages
acquire this revision through their ordinary authorized update, and already-bound
Tasks retain their immutable package bytes, explicit capability references and
participant history. The shared platform `orchestrator-base` capability set also
grants collection dispatch: a frozen package that references that set resolves its
current platform definition. Package freezing does not freeze platform capability
set implementations. An external package may explicitly grant the public single
dispatch operation; both tools use the same canonical physical executor.

## Task-scoped team collaboration (`team_collab`)

Dynamic teams coordinate directly across concurrent Sessions through the built-in `team_collab`
tool (explicitly projectable onto Scheduler and worker templates via `ToolRegistry`). All
team state is event-sourced onto the Task aggregate as immutable `protocol_event` rows without
adding mutable tables or shadow state:
- `task.team.message`: peer-to-peer (`member`), broadcast (`all`), or scheduler (`orchestrator`)
  messages (`finding`, `contract`, `question`, `handoff`, `warning`, `reply`) with idempotent
  `correlation_id` deduplication, reply threading, and typed `evidence_locators`. Directed and
  broadcast messages are also visibly projected into worker continuation Turns.
- `task.team.board.event`: shared team board mutations (`create_items`, `claim_item`, `update_item`)
  reduced purely from protocol history. `claim_item` runs inside `Database.immediateTransaction`
  to enforce explicit `depends_on` completion and single-owner mutual exclusion (returning typed
  conflict/dependency errors) without adding Host workflow automation.

`describeTask` projects `team_board` and `recent_team_messages` onto Orchestrator wakes, and
`compileBoard` exposes the unified `team` snapshot (`members`, `board`, `messages`) to the
Overlay UI, refreshed via `task.team.*` SSE board invalidation.

The platform `orchestrator-base` set includes the ordinary `memory` Tool.
The scheduler uses its registry implementation and permission contract on
initial execution and resume. The injected Project snapshot captures the
Session's starting context. A later request can read the current Project
document and scoped evidence directly through that same Tool.

`capability_projection.virtual_workflows` is optional reference guidance. Omission normalizes to an empty collection through the canonical SDK schema. A reference never requires selection, all nodes, a fixed order, one initial occurrence per node, or exclusive use for the Task. Its `depends_on`, `when` and `repeat_until` fields describe possible input, choice and stopping considerations for the model. The Host does not evaluate conditions, execute graphs, infer the next tool, run all alternatives, count semantic iterations or persist workflow state.

An initial dispatch may name a reference in `turn.workflow_subject`. Omission selects direct dispatch. Each `dispatch_lineage` records its own `workflow_binding` and `workflow_occurrence_id`. Direct dispatches, different references and repeated uses of a node can coexist in one Task.

## Execution identity and recovery

Each initial Tool invocation/member has one deterministic dispatch identity, fenced admission owner, independent Session and occurrence. Exact replay and cross-process takeover reuse the same Tool/member occurrence. A continuation validates its exact source lineage, package/Agent/work scope and Session and preserves the existing occurrence. A Task stop fences the captured ingress range. Later inputs retain the Task identity and use the next ingress sequence. Suggested nodes have no unique admission index or scheduling fence.

Task context exposes flat actual `dispatch_execution` facts with exact dispatch, Session, occurrence, settlement and final Message identities. Optional reference metadata is attributable context. It does not compute a dependency-ready frontier or manufacture unexecuted node state.

A Mission acceptance gap binds `reviewed_task_observation` to the reviewed Task. The ledger preserves each criterion's evidence and responsibility. A workflow responsibility must name a recorded node. A direct responsibility must match the dispatch lineage, Agent and package revision. These references explain the review history. The Orchestrator can assign repair or verification to a capable worker.

`TaskObservationAnchor` in `engine/task-observation-schema.ts` identifies the Task, latest ingress, latest Artifact catalog revision, latest completed non-summary Orchestrator reply and whether work has settled. A settled observation requires both settled work and no active Task Session. A Mission accepting an Artifact must supply complete reads bound to the exact current settled observation. A worker's settlement alone establishes no acceptance.

`engine/engine.sql.ts` defines `dispatch_lineage`, `dispatch_settlement` and package-defined `expert_output` as distinct kinds in `engine_artifact`. Separate unique indexes bind lineage and settlement to the Task and dispatch. Each cross-Task import explicitly names `authority: "task_artifact"`, the source Task and an exact locator. Changes to these persisted facts follow the shared [versioned migration contract](02-data.md), including backup and transactional upgrade of existing databases.

## SDK authoring examples

The Software Development Kit (SDK) exports the canonical manifest, authoring validator, writer and optional workflow schemas from `@opencorvus-ai/sdk/expert-squad-authoring`. Package authors supply identity, projected capability refs, scheduler/worker prompts and required resources. They can omit `virtual_workflows` entirely:

```ts
const capability_projection = {
  scheduler: {
    base_role: "orchestrator",
    capability_refs: ["capability:tool:platform:tool-registry:dispatch_agents"],
    prompt: "agents/orchestrator/system.md",
  },
  agents: {
    "source-expert": {
      label: "Source expert",
      description: "Investigates a bounded source question and reports attributable evidence.",
      base_role: "delegated-worker",
      capability_refs: [
        "capability:tool:platform:tool-registry:read",
        "capability:tool:platform:tool-registry:webfetch",
        "capability:tool:platform:tool-registry:websearch",
      ],
      prompt: "agents/source-expert/system.md",
    },
  },
}
```

A useful reference can name `strategy: "adaptive" | "dag" | "loop" | "choice"` and optional `guidance`. Nodes name exact declared capability identities. For example, a local refinement loop may use two independent instances of one capability:

```json
{
  "refinement": {
    "label": "Evidence refinement",
    "description": "Produce a candidate and independently review its source support.",
    "strategy": "loop",
    "guidance": "Continue only when a new useful action can resolve an actual acceptance gap.",
    "nodes": {
      "candidate": {
        "agent_id": "source-expert",
        "description": "Investigate the current candidate.",
        "depends_on": ["review"],
        "repeat_until": "The required claim is supported or the exact blocker is established."
      },
      "review": {
        "agent_id": "source-expert",
        "description": "Independently inspect the candidate and its original evidence.",
        "depends_on": ["candidate"],
        "when": "A candidate and its source evidence are actually available."
      }
    }
  }
}
```

Validation checks reference identity/closure and canonical dependency lists. Only an explicitly declared `dag` strategy requires an acyclic graph. `loop`, `choice` and `adaptive` guidance may include cycles; topology analysis reports `adaptive_graph` with null DAG depth/parallel-width metrics when no DAG measure exists. These values are unavailable structural measures, not zero execution progress.

`expert_squad_author` and supported heterogeneous import use the same optional schema and preserve strategy/condition/repeat guidance. `ExpertSquadCollaborationStage.workflow_id` is also optional: Mission stages still identify their exact Squad and evidence inputs/outputs, without requiring a package workflow reference. The canonical writer remains the sole portable package writer; no secondary DSL, workflow engine, fallback implementation or runtime-generated manifest is introduced.
