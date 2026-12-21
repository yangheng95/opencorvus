import { describe, expect, test } from "bun:test"
import type { RsiConversationMessage, RsiConversationSnapshot } from "../src/services/rsi-genome"
import {
  applyRsiConversationStreamEvent as apply,
  parseRsiAssistantDisplay,
  rsiReplayScores,
} from "../src/services/rsi-gateway-conversation"

function message(seq: number, fields: Partial<RsiConversationMessage> = {}): RsiConversationMessage {
  return {
    seq,
    id: "m" + seq,
    correlationID: "c",
    scopeKey: "global",
    operationID: "op",
    role: "assistant",
    participant: "curator",
    kind: "assistant_turn",
    status: "streaming",
    content: "",
    reasoning: "",
    metadata: {},
    timeCreated: seq,
    timeUpdated: seq,
    ...fields,
  }
}

function snapshot(...messages: RsiConversationMessage[]): RsiConversationSnapshot {
  return {
    correlationID: "c",
    scope: "global",
    scopeKey: "global",
    projectID: null,
    title: "",
    summary: "",
    status: "running",
    automatic: false,
    reasonCode: "curating",
    activeOperationID: "op",
    latestOperation: null,
    stagedOperationID: null,
    stagedOperation: null,
    commitSha: null,
    baseCommitSha: "factory",
    activationID: null,
    canRollback: false,
    rollbackTarget: null,
    costMicro: 0,
    createdAt: 1,
    updatedAt: 3,
    messageCount: messages.length,
    messages,
  }
}

describe("Gateway evolution stream", () => {
  test("totals completed development and holdout replays separately for the original and candidate", () => {
    expect(
      rsiReplayScores([
        { passed: 2, total: 4, plannedTotal: 6 },
        { passed: 4, total: 5, plannedTotal: 6 },
        { passed: 1, total: 2, plannedTotal: 3 },
        { passed: 3, total: 3, plannedTotal: 3 },
      ]),
    ).toEqual([
      { side: "base", passed: 3, total: 6 },
      { side: "candidate", passed: 7, total: 8 },
    ])
  })

  test("orders the initial snapshot, inserts by sequence and replaces a tool result by ID", () => {
    const tool = message(2, { kind: "tool_call", role: "tool", participant: "tool" })
    const initial = snapshot(message(3), message(1))
    const connected = apply(null, { type: "conversation.connected", snapshot: initial })!
    expect(connected.messages.map((m) => m.seq)).toEqual([1, 3])
    expect(initial.messages.map((m) => m.seq)).toEqual([3, 1])
    const inserted = apply(connected, { type: "message.upsert", message: tool })!
    expect(inserted.messages.map((m) => m.seq)).toEqual([1, 2, 3])
    const complete = { ...tool, status: "completed" as const, metadata: { output: ["asset"] }, timeUpdated: 6 }
    const updated = apply(inserted, { type: "message.upsert", message: complete })!
    expect(updated).toMatchObject({ updatedAt: 6, messageCount: 3 })
    expect(updated.messages[1]).toEqual(complete)
  })

  test("appends both fields independently and preserves newer live text across a stale state flush", () => {
    const current = snapshot(message(1, { content: "A", reasoning: "X" }), message(2))
    const delta = { type: "message.delta", id: "m1", correlationID: "c" } as const
    const first = apply(current, { ...delta, field: "reasoning", delta: "Y", timeUpdated: 4 })!
    const second = apply(first, { ...delta, field: "content", delta: "B", timeUpdated: 4 })!
    expect(current.messages[0]).toMatchObject({ content: "A", reasoning: "X" })
    expect(second.messages[0]).toMatchObject({ content: "AB", reasoning: "XY", timeUpdated: 4 })
    const refreshed = apply(second, { type: "state.updated", snapshot: snapshot(message(2), message(1)) })!
    expect(refreshed.messages[0]).toEqual(second.messages[0])
    expect(refreshed.updatedAt).toBe(4)
    expect(apply(refreshed, { ...delta, id: "other", field: "content", delta: "C", timeUpdated: 5 })).toBe(refreshed)
  })

  test("tracks the candidate, its operation and the deployment it would replace", () => {
    const stagedOperation = {
      operationID: "op",
      candidateCommit: "abc",
      baseCommitSha: "factory",
      tier: 2 as const,
      title: "Change",
      versionNotes: "Review",
      changedAssets: [],
      deployment: { activationID: "factory", revision: 1, commitSha: "factory", scopeKey: "global" },
    }
    const staged: RsiConversationSnapshot = {
      ...snapshot(message(1, { status: "completed" })),
      status: "staged",
      activeOperationID: null,
      stagedOperationID: "op",
      stagedOperation,
      reasonCode: "approval_required",
      commitSha: "abc",
      latestOperation: {
        operationID: "op",
        state: "staged",
        phase: "staged",
        reasonCode: "approval_required",
        activationID: null,
        auditID: "audit",
        candidateCommit: "abc",
        correlationID: "c",
        costMicro: 7,
        evaluation: null,
        eventSeq: 1,
        evidence: null,
        pendingMicro: 0,
        scopeKey: "global",
      },
    }
    expect(apply(snapshot(message(1)), { type: "state.updated", snapshot: staged })).toEqual(staged)
  })

  test("uses the authoritative terminal turn and deployment on activation", () => {
    const final = message(1, { status: "completed", content: "final", timeUpdated: 7 })
    const activated: RsiConversationSnapshot = {
      ...snapshot(final),
      activeOperationID: null,
      status: "activated",
      activationID: "act",
      reasonCode: "activated",
      canRollback: true,
      commitSha: "abc",
      updatedAt: 8,
      rollbackTarget: {
        activationID: "act",
        targetActivationID: "factory",
        targetCommitSha: "factory",
        currentCommitSha: "abc",
        deployment: { activationID: "act", revision: 2, commitSha: "abc", scopeKey: "global" },
      },
    }
    expect(apply(snapshot(message(1)), { type: "state.updated", snapshot: activated })).toEqual(activated)
  })
})

describe("assistant decision projection", () => {
  test("uses the curator's recorded decision", () => {
    const structuredDecision = {
      action: "request_evolution",
      mode: "evolve",
      targetModules: ["prompt"],
      summary: "Repeated errors",
      hypothesis: "Clarify step",
    }
    expect(
      parseRsiAssistantDisplay(
        message(1, {
          metadata: { structuredDecision },
          content: '{"action":"noop"}',
        }),
      ),
    ).toEqual(structuredDecision)
  })

  test("extracts the proposal and file paths from fenced JSON", () => {
    const proposal = { action: "propose", title: "Change", hypothesis: "Fewer steps", versionNotes: "Shorter" }
    const content =
      "```json\n" + JSON.stringify({ ...proposal, edits: [{ path: "a", content: "new" }, { path: "b" }] }) + "\n```"
    expect(parseRsiAssistantDisplay(message(1, { participant: "proposer", content }))).toEqual({
      ...proposal,
      editPaths: ["a", "b"],
    })
  })

  test("projects the crystallizer skill and critic verdict from their real fields", () => {
    const skill = { action: "refine", skillName: "review", description: "Check the plan" }
    expect(
      parseRsiAssistantDisplay(message(1, { participant: "crystallizer", content: JSON.stringify(skill) })),
    ).toEqual({
      action: "refine",
      editPaths: ["review"],
      summary: skill.description,
    })
    const critic = { verdict: "rejected" as const, reason: "evidence", notes: "Verify the change" }
    expect(parseRsiAssistantDisplay(message(1, { participant: "critic", content: JSON.stringify(critic) }))).toEqual(
      critic,
    )
  })

  test("classifies plain and incomplete text for direct display", () => {
    for (const content of ["Review complete", '{"title":', '{"extra":42}']) {
      const streamed = apply(snapshot(message(1)), {
        type: "message.delta", correlationID: "c", id: "m1", field: "content", delta: content, timeUpdated: 4,
      })!
      const projected = streamed.messages[0]!
      expect(parseRsiAssistantDisplay(projected)).toBeNull()
      expect(projected).toMatchObject({ id: "m1", role: "assistant", content, timeUpdated: 4 })
    }
  })
})
