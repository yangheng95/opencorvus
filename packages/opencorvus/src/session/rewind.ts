import { Snapshot } from "@/snapshot"
import { Session } from "./index"
import type { Message } from "./message"

export interface SessionRewindPlan {
  sessionID: string
  targetMessageID: string
  messagesAfterTarget: number
  patchCount: number
  affectedFiles: string[]
  patches: Snapshot.Patch[]
}

export function planRewindFromMessages(
  sessionID: string,
  messages: readonly Message.WithParts[],
  targetMessageID: string,
): SessionRewindPlan {
  const ordered = [...messages].sort(
    (left, right) => left.info.time.created - right.info.time.created || left.info.id.localeCompare(right.info.id),
  )
  const targetIndex = ordered.findIndex((msg) => msg.info.id === targetMessageID)
  if (targetIndex === -1) {
    throw new Error(`Target message ${targetMessageID} does not exist in Session ${sessionID}`)
  }

  const after = ordered.slice(targetIndex + 1)
  const patches: Snapshot.Patch[] = []
  const affectedFiles = new Set<string>()
  for (const msg of after) {
    for (const part of msg.parts) {
      if (part.type !== "patch") continue
      patches.push({ hash: part.hash, files: [...part.files] })
      for (const file of part.files) affectedFiles.add(file)
    }
  }

  return {
    sessionID,
    targetMessageID,
    messagesAfterTarget: after.length,
    patchCount: patches.length,
    affectedFiles: [...affectedFiles].sort(),
    patches,
  }
}

export async function preview(sessionID: string, targetMessageID: string): Promise<SessionRewindPlan> {
  const messages = await Session.messages({ sessionID })
  return planRewindFromMessages(sessionID, messages, targetMessageID)
}

export async function rewindFiles(
  sessionID: string,
  targetMessageID: string,
): Promise<SessionRewindPlan & { applied: boolean }> {
  const plan = await preview(sessionID, targetMessageID)
  if (plan.patches.length > 0) {
    await Snapshot.revert(plan.patches)
  }
  return { ...plan, applied: plan.patches.length > 0 }
}

export const SessionRewind = {
  planRewindFromMessages,
  preview,
  rewindFiles,
}
