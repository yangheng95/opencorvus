import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"

import z from "zod"

const Reply = z.object({
  id: z.string(),
  role: z.string(),
  sessionID: z.string(),
  parentID: z.string().optional(),
  acceptedInputMessageIDs: z.array(z.string()).optional(),
  time: z.object({ completed: z.number().optional() }).optional(),
  error: z.unknown().optional(),
  summary: z.boolean().optional(),
})
const Messages = z.array(
  z.object({
    info: Reply,
    parts: z.array(
      z.object({
        id: z.string().optional(),
        type: z.string(),
        text: z.string().optional(),
        tool: z.string().optional(),
        state: z
          .object({
            status: z.string(),
            input: z.object({ filePath: z.string().optional() }).optional(),
            output: z.unknown().optional(),
          })
          .optional(),
      }),
    ),
  }),
)
const Artifact = z.object({ id: z.string(), taskID: z.string(), kind: z.string(), payload: z.unknown() })
const Lineage = Artifact.extend({
  payload: z.object({
    dispatch_id: z.string(),
    child_session_id: z.string(),
    projected_worker_identity: z.object({ dispatchAdapterID: z.string().min(1), sessionKind: z.string().min(1) }),
  }),
})
const Settlement = Artifact.extend({
  payload: z.object({
    dispatch_id: z.string(),
    dispatch_lineage_id: z.string(),
    session_id: z.string(),
    outcome: z.object({ kind: z.string(), session_id: z.string().optional(), final_message_id: z.string().optional() }),
  }),
})
const Board = z.object({
  task: z.object({ id: z.string(), status: z.enum(["running", "inactive"]), cancellation: z.unknown().optional() }),
  processIncidents: z.array(z.object({ source: z.string() })),
  executionProjection: z.object({
    taskID: z.string(),
    stopBoundaries: z.array(z.unknown()),
    occurrences: z.array(
      z.object({
        sessionID: z.string(),
        inputMessageID: z.string(),
        kind: z.string(),
        latest: z
          .object({ eventID: z.string(), status: z.object({ type: z.string(), reason: z.string().optional() }) })
          .optional(),
      }),
    ),
  }),
  artifacts: Artifact.array(),
})
const Child = z.object({ id: z.string(), directory: z.string() })

function accepts(info: z.infer<typeof Reply>, inputID: string) {
  return info.role === "assistant" && (info.parentID === inputID || info.acceptedInputMessageIDs?.includes(inputID))
}

/** Run the same evidence check before and after restarting the packaged server. */
export async function verifyPackagedTask(
  taskID: string,
  directory: string,
  request: (route: string, status: number) => Promise<unknown>,
) {
  const scope = encodeURIComponent(directory)
  const board = Board.parse(await request(`/task/${taskID}/board?directory=${scope}`, 200))
  assert.equal(board.task.id, taskID)
  assert.equal(board.executionProjection.taskID, taskID)
  if (board.task.status === "running") return
  assert.equal(board.task.status, "inactive")
  assert(!board.task.cancellation && !board.executionProjection.stopBoundaries.length, "Native Task stopped")
  assert(
    !board.processIncidents.some((incident) => incident.source === "infrastructure"),
    "Native Task infrastructure error",
  )

  const turns = board.executionProjection.occurrences
  const artifacts = board.artifacts
  const lineages = artifacts.filter((item) => item.kind === "dispatch_lineage").map((row) => Lineage.parse(row))
  const settlements = artifacts
    .filter((item) => item.kind === "dispatch_settlement")
    .map((row) => Settlement.parse(row))
  if (!turns.length) return
  for (const turn of turns) {
    const status = turn.latest?.status
    if (turn.kind === "orchestrator" && status?.type === "idle") continue
    if (status?.type !== "terminal") return
    assert(["completed", "coordinated"].includes(status.reason ?? ""), `Native execution ended with ${status.reason}`)
  }
  const settledTurns = turns
    .map(({ sessionID, inputMessageID, latest }) => {
      assert(sessionID && inputMessageID && latest?.eventID, "Native execution requires exact occurrence identities")
      return { sessionID, inputMessageID, eventID: latest.eventID }
    })
    .sort((left, right) => left.eventID.localeCompare(right.eventID))
  assert(lineages.length, "Native Task requires an actual worker dispatch")
  if (settlements.length < lineages.length) return
  assert.equal(settlements.length, lineages.length)
  const workers = []
  const fixtureReads: Array<{ sessionID: string; messageID: string; toolPartID: string }> = []
  const fixture = path.join(directory, "fixture.txt")
  for (const lineage of lineages) {
    const dispatchID = lineage.payload.dispatch_id
    assert(dispatchID && lineage.id, "Native dispatch requires durable lineage")
    const matches = settlements.filter((item) => item.payload.dispatch_id === dispatchID)
    assert.equal(matches.length, 1, "Each worker dispatch requires one settlement")
    const settlement = matches[0]
    const { outcome, dispatch_lineage_id, session_id } = settlement.payload
    assert.equal(lineage.taskID, taskID)
    assert.equal(settlement.taskID, taskID)
    assert.equal(dispatch_lineage_id, lineage.id)
    assert.equal(session_id, lineage.payload.child_session_id)
    assert.equal(outcome.kind, "terminal_success")
    assert(settlement.id && outcome.final_message_id, "Native settlement requires a final Message identity")
    assert.equal(outcome.session_id, session_id)
    const child = Child.parse(await request(`/session/${session_id}?directory=${scope}`, 200))
    assert.equal(child.id, session_id)
    const messages = Messages.parse(
      await request(`/session/${child.id}/message?directory=${encodeURIComponent(child.directory)}`, 200),
    )
    const final = messages.find((message) => message.info.id === outcome.final_message_id)
    assert(
      final?.info.time?.completed && final.info.role === "assistant" && !final.info.error && !final.info.summary,
      "Native worker must have an exact completed final reply",
    )
    assert.equal(final.info.sessionID, child.id)
    const worker = lineage.payload.projected_worker_identity
    const completed = turns.filter((row) =>
      row.sessionID === child.id && row.kind === worker.sessionKind &&
      row.latest?.status.type === "terminal" && row.latest.status.reason === "completed",
    )
    const workerTurns = (info: z.infer<typeof Reply>) => {
      const matches = completed.filter((row) => accepts(info, row.inputMessageID))
      const parents = matches.filter((row) => row.inputMessageID === info.parentID)
      return parents.length ? parents : matches
    }
    const candidates = workerTurns(final.info)
    assert(candidates.length <= 1, `Ambiguous settled worker occurrence for ${final.info.id}`)
    const turn = candidates[0]
    assert(turn?.latest, "Final reply requires its settled worker occurrence")
    for (const message of messages) {
      if (message.info.sessionID !== child.id) continue
      const owners = workerTurns(message.info)
      if (owners.length !== 1 || owners[0] !== turn) continue
      for (const part of message.parts) {
        if (part.type !== "tool" || part.tool !== "read" || part.state?.status !== "completed") continue
        const file = part.state.input?.filePath
        if (typeof file !== "string" || path.resolve(child.directory, file) !== fixture) continue
        if (typeof part.state.output !== "string" || !/LOCAL-NATIVE-CHECK: 17(?:\r?\n|<|$)/.test(part.state.output))
          continue
        assert(
          final.parts.some((part) => part.type === "text" && /\b17\b/.test(part.text ?? "")),
          "Reading worker final must report the observed exact fixture value",
        )
        assert(part.id)
        fixtureReads.push({ sessionID: child.id, messageID: message.info.id, toolPartID: part.id })
      }
    }
    workers.push({
      sessionID: child.id,
      dispatchID,
      adapter: worker.dispatchAdapterID,
      finalMessageID: outcome.final_message_id,
      inputMessageID: turn.inputMessageID,
      eventID: turn.latest.eventID,
      lineageID: lineage.id,
      settlementID: settlement.id,
    })
  }
  assert(
    fixtureReads.length,
    "Native acceptance requires an actual worker read of the exact fixture and its reported value",
  )
  assert.equal(await readFile(fixture, "utf8"), "LOCAL-NATIVE-CHECK: 17\n")
  return { settledTurns, workers, fixtureReads }
}
