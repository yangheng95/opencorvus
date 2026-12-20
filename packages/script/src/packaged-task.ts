import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"

type Row = Record<string, any>

function accepts(info: Row, inputID: string) {
  return info.role === "assistant" &&
    (info.parentID === inputID || info.acceptedInputMessageIDs?.includes(inputID))
}

/** Run the same evidence check before and after restarting the packaged server. */
export async function verifyPackagedTask(
  taskID: string,
  directory: string,
  request: (route: string, status: number) => Promise<any>,
) {
  const scope = encodeURIComponent(directory)
  const board = await request(`/task/${taskID}/board?directory=${scope}`, 200)
  assert.equal(board.task.id, taskID)
  assert.equal(board.executionProjection.taskID, taskID)
  if (board.task.status === "running") return
  assert.equal(board.task.status, "inactive")
  assert(!board.task.cancellation && !board.executionProjection.stopBoundaries.length, "Native Task stopped")
  assert(!board.processIncidents.some((incident: Row) => incident.source === "infrastructure"), "Native Task infrastructure error")

  const turns: Row[] = board.executionProjection.occurrences
  const artifacts: Row[] = board.artifacts
  const lineages = artifacts.filter((item) => item.kind === "dispatch_lineage")
  const settlements = artifacts.filter((item) => item.kind === "dispatch_settlement")
  if (!turns.length) return
  for (const turn of turns) {
    const status = turn.latest?.status
    if (turn.kind === "orchestrator" && status?.type === "idle") continue
    if (status?.type !== "terminal") return
    assert(["completed", "coordinated"].includes(status.reason), `Native execution ended with ${status.reason}`)
  }
  const settledTurns = turns.map(({ sessionID, inputMessageID, latest }) => {
    assert(sessionID && inputMessageID && latest.eventID, "Native execution requires exact occurrence identities")
    return { sessionID, inputMessageID, eventID: latest.eventID }
  }).sort((left, right) => left.eventID.localeCompare(right.eventID))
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
    const child = await request(`/session/${session_id}?directory=${scope}`, 200)
    assert.equal(child.id, session_id)
    const messages: Row[] = await request(`/session/${child.id}/message?directory=${encodeURIComponent(child.directory)}`, 200)
    const final = messages.find((message) => message.info.id === outcome.final_message_id)
    assert(final?.info.time?.completed && final.info.role === "assistant" && !final.info.error && !final.info.summary,
      "Native worker must have an exact completed final reply")
    assert.equal(final.info.sessionID, child.id)
    const turn = turns.find((row) => row.sessionID === child.id && accepts(final.info, row.inputMessageID))
    assert(turn && turn.latest.status.reason === "completed", "Final reply requires its settled worker occurrence")
    for (const message of messages) {
      if (message.info.sessionID !== child.id || !accepts(message.info, turn.inputMessageID)) continue
      for (const part of message.parts) {
        if (part.type !== "tool" || part.tool !== "read" || part.state.status !== "completed") continue
        const file = part.state.input?.filePath
        if (typeof file !== "string" || path.resolve(child.directory, file) !== fixture) continue
        if (typeof part.state.output !== "string" || !/LOCAL-NATIVE-CHECK: 17(?:\r?\n|<|$)/.test(part.state.output)) continue
        assert(final.parts.some((part: Row) => part.type === "text" && /\b17\b/.test(part.text)),
          "Reading worker final must report the observed exact fixture value")
        fixtureReads.push({ sessionID: child.id, messageID: message.info.id, toolPartID: part.id })
      }
    }
    workers.push({
      sessionID: child.id, dispatchID, adapter: lineage.payload.projected_worker_identity.dispatchAdapterID,
      finalMessageID: outcome.final_message_id, inputMessageID: turn.inputMessageID, eventID: turn.latest.eventID,
      lineageID: lineage.id, settlementID: settlement.id,
    })
  }
  assert(fixtureReads.length, "Native acceptance requires an actual worker read of the exact fixture and its reported value")
  assert.equal(await readFile(fixture, "utf8"), "LOCAL-NATIVE-CHECK: 17\n")
  return { settledTurns, workers, fixtureReads }
}
