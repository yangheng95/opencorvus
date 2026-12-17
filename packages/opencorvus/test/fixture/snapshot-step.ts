import { Identifier } from "../../src/id/id"
import type { Message } from "../../src/session/message"
import { Snapshot } from "../../src/snapshot"

export async function snapshotStep(
  sessionID: string,
  messageID: string,
  before: string,
): Promise<[Message.StepFinishPart & { snapshot: string }, Message.PatchPart]> {
  const snapshot = await Snapshot.trackRequired()
  const patch = await Snapshot.patch(before, snapshot)
  return [
    {
      id: Identifier.ascending("part"),
      sessionID,
      messageID,
      type: "step-finish",
      reason: "tool-calls",
      cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      snapshot,
    },
    { id: Identifier.ascending("part"), sessionID, messageID, type: "patch", ...patch },
  ]
}
