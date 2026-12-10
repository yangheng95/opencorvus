import z from "zod"
import { Snapshot } from "@/snapshot"
import { Session } from "./index"
import type { Message } from "./message"

export const SessionRewindResultSchema = z.object({
  sessionID: z.string(),
  targetMessageID: z.string(),
  messagesAfterTarget: z.number().int().nonnegative(),
  patchCount: z.number().int().nonnegative(),
  affectedFiles: z.array(z.string()),
  filesReverted: z.boolean(),
  forkedSession: Session.Info.optional(),
})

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

export async function rewindAndFork(input: {
  sessionID: string
  targetMessageID: string
  applyFiles?: boolean
  forkConversation?: boolean
}) {
  const plan = await preview(input.sessionID, input.targetMessageID)
  let filesReverted = false
  if (input.applyFiles === true && plan.patches.length > 0) {
    await Snapshot.revert(plan.patches)
    filesReverted = true
  }
  const forkedSession =
    input.forkConversation === true
      ? await Session.fork({ sessionID: input.sessionID, messageID: input.targetMessageID })
      : undefined
  return {
    sessionID: plan.sessionID,
    targetMessageID: plan.targetMessageID,
    messagesAfterTarget: plan.messagesAfterTarget,
    patchCount: plan.patchCount,
    affectedFiles: plan.affectedFiles,
    filesReverted,
    ...(forkedSession ? { forkedSession } : {}),
  }
}

export const SessionRewind = {
  ResultSchema: SessionRewindResultSchema,
  planRewindFromMessages,
  preview,
  rewindFiles,
  rewindAndFork,
}
