import { describe, expect, test } from "bun:test"
import { PrimaryAssistantRegistry } from "../src/agent/primary-assistant-registry"
import MISSION_CORE from "../src/prompt/core/mission-core.txt" with { type: "text" }
import ORCHESTRATOR_CORE from "../src/prompt/core/orchestrator-core.txt" with { type: "text" }

describe("scheduler message model harness", () => {
  test("teaches Mission when to initiate and resolve durable Task communication", () => {
    const requiredMissionGuidance = [
      "Each notification wakes the receiving Task and can start another execution turn",
      "A Task settling to idle automatically notifies its owning Mission",
      "`scheduler_message` is the durable scheduler-to-scheduler channel between this Mission and one active owned Task",
      "Use it proactively when a running Task needs a Mission decision, a dependency-bearing directive, or context that another scheduler must receive",
      "Delivery means the recipient ingress is durable; it is not the answer",
      "Use `reply` only for the current scheduler request and pass its exact `event_id` as `reply_to`",
      "Use `panel_query_task` for current activity status and observation anchors, `panel_resume_task` for a reviewed idle Task",
      "treat the exact visible Message as the sufficient current coordination fact and resolve it in this wake",
      "A visible scheduler Message instead follows the bounded coordination path under SCHEDULER COMMUNICATION",
      "When `mission_state` or `scheduler_message` is visible on the current Provider surface",
      "use that exact current-occurrence Tool directly and do not reveal it through `capability_search`",
      "One `snapshot` returns one revision plus all four files with exact existence, byte count, and content",
      "One `commit` must pass that exact `base_revision`",
      "Do not split one logical state read or commit into per-file Tool calls",
      "Call one `mission_state` snapshot and read `frontier.md`, `handoff.md`, and `tasks.md` from that result first",
      "Commit every changed Mission-state file together",
      "Send the correlated reply, then end the response immediately so the Session can accept the next durable inbox",
      "end the response immediately so the Session can accept the next durable inbox",
      "complete only that exact fact's causal closure in this response",
      "Use `panel_read_task_message` to inspect visible participant Messages and `panel_read_task_dispatch_evidence` with exact `outcome.final_message_id` values",
      "pass `next_reads` unchanged while work remains",
      "let the Host bind that persisted observation anchor",
      "execute every newly ready consumer dispatch or exact-Task recovery made due by that fact",
      "If accepting that exact Task makes final Mission completion due, expand this causal closure only to completion",
      "record every Host-minted `artifact_read_ref` emitted by the complete supplied chunk sequence beside its authored acceptance in `tasks.md`",
      "Supply the complete child-Task set and the full retained chunk-reference set required to prove byte coverage for each Task",
      "The Host resolves only those prior immutable reads from this Mission Session",
      "compares every bound Task observation anchor with that Task's exact current settled idle state",
      "Package-revision bindings, execution-capsule bindings, and Task-root ingress dispositions are control-plane audit facts, not acceptance inputs merely because they appear in the same catalog",
      "Follow returned `next_reads` until every relied-on Artifact is complete",
      "Treat its subject, body, correlation, delivery, and progress as fields of the scheduler Message, which remains their sole durable coordination evidence",
      "Mission state records only authored stage graph, ownership, acceptance judgment, dependency frontier, force-majeure blocker, next-wake action, and operator-visible outcome",
      "If none of those authored facts changes, do not call `mission_state`",
      "include every exact authored file thereby made stale in one `mission_state` commit",
      "call `panel_query_task` and batch the acceptance Artifacts required by the original request or stage contract through `panel_query_task_artifacts.queries` and `panel_read_task_artifact.reads`",
      "An earlier plan's stage-local statement that execution had not happened cannot establish a present omission",
      "Persistent user constraints, authoritative source facts, and contradictions not resolved by later concrete evidence still require independent judgment",
      "call the already-callable `publish_interactive_artifact` in the final assistant turn",
      "After publication succeeds, call `panel_complete_mission` with the retained Host-minted read references",
      "with the retained Host-minted read references for each unchanged current completed Task in that same physical Turn",
      "a resumed Task requires fresh reconciliation and fresh references",
      "End the response only after that exact causal closure reaches its next durable stop",
      "Do not turn a product field, proof channel, report, or verification surface",
      "repeating an already exhausted read surface is not a repair action",
      "A current authoritative source rule plus a conforming observed final state can prove a final-state obligation",
    ]

    expect(requiredMissionGuidance.map((clause) => MISSION_CORE.includes(clause))).toEqual(
      requiredMissionGuidance.map(() => true),
    )
    expect(PrimaryAssistantRegistry.nativeDefaultPrompt("mission")).toContain(MISSION_CORE)
  })

  test("teaches the Task Orchestrator proactive Mission and sibling coordination", () => {
    const requiredOrchestratorGuidance = [
      "Each notification wakes its recipient",
      "A Task settling to idle automatically notifies its owning Mission",
      "`scheduler_message` is this Task Orchestrator's durable channel to its owning Mission and to a sibling Task scheduler owned by that same Mission",
      "Use it proactively for cross-Task dependencies, peer coordination, or a Mission decision or directive",
      "A durable delivery receipt is not the answer",
      "Use `reply` only for the current scheduler request and pass its exact `event_id` as `reply_to`",
      "Target `mission` for an owning-Mission decision or update",
      "resolve its requested scheduler action in this wake and send the exact correlated reply",
      "When a scheduler reply is current, treat it as the conclusive answer to the named request and continue the dependent decision",
      "A Mission acceptance repair delivered a structured gap and acceptance-ledger revision",
      "Supply the current `turn.acceptance_gap_id` and exact `turn.criterion_ids` inside `dispatch.turn`",
      "Do not repeat an exhausted read surface to manufacture a proof channel the interface does not expose",
      "send the correlated `scheduler_message` reply and deliver the summary in the same response so the Task settles cleanly to idle",
      "Reconcile the current Artifact snapshot and immutable lineage, then either dispatch the next ready frontier or deliver the final natural response",
      "the recipient scheduler independently owns the answer and its reply ingress owns the future wake",
      "Each authoritative input starts with its authorized routine tools already callable",
      "Use `scheduler_message` and `manage_task` directly when the current ingress determines those actions",
      "Inspect the compact redacted index and bounded Tool Part inventory",
      "Read selected input/output/failure fields through `evidence_reads` and follow `next_offset` to completion",
      "A source authorizes only its exact causal Message/Part pairs",
    ]

    expect(requiredOrchestratorGuidance.map((clause) => ORCHESTRATOR_CORE.includes(clause))).toEqual(
      requiredOrchestratorGuidance.map(() => true),
    )
  })
})
