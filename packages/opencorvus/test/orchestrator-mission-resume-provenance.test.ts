import { missionAcceptanceRepairForEvent } from "@/engine/orchestrator-event"
import { afterEach, expect, spyOn, test } from "bun:test"
import {
  currentOrchestratorControlMessage,
  isCurrentWakeIngress,
  renderWakeProvenanceNotice,
} from "@/orchestrator/agent"
import { OrchestratorEventSchema } from "@/engine/orchestrator-event"
import { authorizedTaskRootMessagesForWake } from "@/orchestrator/interaction-tools"
import { ProtocolStore } from "@/protocol/store"
import { orchestratorControlOccurrenceIdentity } from "@/engine/control-message-identity"
import { Identifier } from "@/id/id"

afterEach(() => {
  ;(ProtocolStore.requireEvent as { mockRestore?: () => void }).mockRestore?.()
})

test("Mission acceptance resume projects the exact message, Task observation and repair obligation", () => {
  const messageID = "msg_mission_acceptance_gap"
  const taskID = "tsk_current_acceptance"
  const reviewedTaskObservation = {
    taskID,
    latestIngressID: "ingress_current_acceptance",
    latestArtifactRevision: 1,
    latestOrchestratorMessageID: "msg_reviewed_acceptance",
    settled: true,
  }
  const event = OrchestratorEventSchema.parse({
    missionAcceptanceResume: {
      missionID: "mission-current-acceptance",
      missionSessionID: "ses_mission_current_acceptance",
      messageID,
      panelMessageID: "msg_panel_current_acceptance",
      toolCallID: "call_resume_current_acceptance",
      toolPartID: "prt_resume_current_acceptance",
      reviewedTaskObservation,
      acceptanceLedgerRevisionArtifactID: "art_acceptance_ledger_revision",
      acceptanceGap: {
        gap_id: "gap-current-acceptance",
        reviewed_task_observation: reviewedTaskObservation,
        criteria: [
          {
            criterion_id: "audit-receipt",
            state: "open",
            disposition: "failed",
            finding: "The audit receipt is inconsistent with the canonical output.",
            responsibility: { kind: "workflow_node", workflow_id: "repair", workflow_node_id: "builder" },
            observation_evidence_locators: [
              {
                source: "engine_artifact",
                artifact_id: "art_reviewed_acceptance_evidence",
                catalog_revision: 1,
                expected_sha256: "a".repeat(64),
              },
            ],
            repair_evidence_locators: [],
            resolution_evidence_locators: [],
            invalidating_evidence_locators: [],
            irreducible_blocker_evidence_locators: [],
            repair_action: {
              operation: "correct_artifact",
              target: "audit-receipt",
              expected_evidence_kind: "corrected-audit-receipt",
              parameters: {},
              identity_sha256: "b".repeat(64),
            },
          },
        ],
      },
    },
  })

  const notice = renderWakeProvenanceNotice(event, taskID, "art_current_acceptance_wake")

  expect(notice).toContain("Current durable wake occurrence=art_current_acceptance_wake")
  expect(notice).toContain("mission_id=mission-current-acceptance")
  expect(notice).toContain(`reviewed_task_observation=${JSON.stringify(reviewedTaskObservation)}`)
  expect(notice).toContain(`message_id=${messageID}`)
  expect(notice).toContain("acceptance_ledger_revision_artifact_id=art_acceptance_ledger_revision")
  expect(notice).toContain('"gap_id":"gap-current-acceptance"')
  expect(notice).toContain("Continue existing responsible or verifying nodes in their original lineage")
  expect(notice).toContain("has never committed an occurrence uses its initial Turn")
  expect(notice).toContain("Every such Turn names the current gap and its scoped criteria")
  expect(notice).toContain("Address the gap through the corresponding worker Turn(s) or explain the evidence-backed result directly")
  expect(notice).toContain(
    "New contradictory evidence may invalidate an earlier acceptance, including one outside this selection.",
  )
  expect(notice).toContain(
    "Record the exact evidence and affected original obligation in the real participant result or existing coordination channel, distinguishing the finding from a decision to expand repair.",
  )
  expect(isCurrentWakeIngress(event)).toBe(true)

  expect(authorizedTaskRootMessagesForWake({ rootMessage: event.rootMessage, missionAcceptanceRepair: missionAcceptanceRepairForEvent(event) })).toEqual([
    {
      messageID,
      kind: "mission",
      expectedSource: "mission.acceptance_resume",
    },
  ])

  // A subsequent operator message retains its own root input identity.
  const operatorNotice = renderWakeProvenanceNotice(
    OrchestratorEventSchema.parse({
      rootMessage: { messageID: "msg_operator_resume", kind: "operator" },
    }),
    taskID,
    "art_current_operator_wake",
  )
  expect(operatorNotice).toContain("Current durable wake occurrence=art_current_operator_wake")
  expect(operatorNotice).toContain("Current rootMessage=msg_operator_resume; kind=operator")
})

test("agent lifecycle delivery projects its exact current occurrence", () => {
  const wakeID = Identifier.deterministic("artifact", "mission-resume-lifecycle-wake")
  const predecessorID = Identifier.deterministic("message", "mission-resume-lifecycle-predecessor")
  const requireEvent = spyOn(ProtocolStore, "requireEvent").mockReturnValue({
    id: "pev_worker_terminal_delivery",
    kind: "event",
    type: "agent.execution.lifecycle",
    aggregate: "session",
    aggregateID: "ses_worker_terminal_delivery",
    taskID: "tsk_lifecycle_delivery",
    sessionID: "ses_worker_terminal_delivery",
    source: "session.status",
    sequence: 1,
    interactionID: undefined,
    streamID: undefined,
    target: undefined,
    causationID: undefined,
    correlationID: undefined,
    replyTo: undefined,
    liveSequence: undefined,
    liveEpoch: undefined,
    deadlineMs: undefined,
    orderKey: "session:0000000000001:msg_worker_terminal_delivery",
    summary: "Worker completed exact inspection",
    payload: {
      sessionID: "ses_worker_terminal_delivery",
      inputMessageID: "msg_worker_terminal_delivery",
      status: { type: "terminal", reason: "completed", final_message_id: "msg_worker_final_delivery" },
    },
    time: { emitted: 1, created: 1, updated: 1 },
  })
  const notice = renderWakeProvenanceNotice(
    OrchestratorEventSchema.parse({
      agentLifecycleDelivery: {
        eventID: "pev_worker_terminal_delivery",
        sessionID: "ses_worker_terminal_delivery",
        dispatchID: "dispatch_worker_terminal_delivery",
      },
    }),
    "tsk_lifecycle_delivery",
    wakeID,
  )

  expect(notice).toContain(`Current durable wake occurrence=${wakeID}`)
  expect(notice).toContain("CURRENT LIFECYCLE CONTROL FACT")
  expect(notice).toContain("event_id=pev_worker_terminal_delivery")
  expect(notice).toContain("session_id=ses_worker_terminal_delivery")
  expect(notice).toContain("dispatch_id=dispatch_worker_terminal_delivery")
  expect(notice).toContain("input_message_id=msg_worker_terminal_delivery")
  expect(notice).toContain("authoritative_status=terminal/completed")
  expect(notice).toContain('final_message_id="msg_worker_final_delivery"')
  expect(notice).toContain("physical_turn_state=settled")
  expect(notice).toContain("Any earlier assistant text or wait reason")
  expect(notice).toContain("this terminal fact satisfies that wait")
  const control = currentOrchestratorControlMessage(
    OrchestratorEventSchema.parse({
      agentLifecycleDelivery: {
        eventID: "pev_worker_terminal_delivery",
        sessionID: "ses_worker_terminal_delivery",
        dispatchID: "dispatch_worker_terminal_delivery",
      },
    }),
    "tsk_lifecycle_delivery",
    wakeID,
    predecessorID,
  )!
  expect(control).toMatchObject({
    ...orchestratorControlOccurrenceIdentity(wakeID, predecessorID),
    extra: {
      orchestrator_control_ingress: {
        ingress_id: wakeID,
        predecessor_id: predecessorID,
      },
    },
  })
  expect(control.text).toContain("CURRENT LIFECYCLE CONTROL FACT")
  expect(control.text).toContain("authoritative_status=terminal/completed")
  expect(control.text).toContain('final_message_id="msg_worker_final_delivery"')
  expect(requireEvent).toHaveBeenCalledWith("pev_worker_terminal_delivery")
})
