import fs from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { FileTime } from "@/file/time"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Snapshot } from "@/snapshot"
import { FileCheckpoints, type FileCheckpointRecord } from "@/snapshot/checkpoint"
import { Filesystem } from "@/util/filesystem"
import { Session } from "./index"
import type { Message } from "./message"

const SessionRewindResultSchema = z.object({
  sessionID: z.string(),
  targetMessageID: z.string(),
  messagesAfterTarget: z.number().int().nonnegative(),
  patchCount: z.number().int().nonnegative(),
  checkpointCount: z.number().int().nonnegative().optional(),
  affectedFiles: z.array(z.string()),
  skippedFiles: z.array(z.string()).optional(),
  filesReverted: z.boolean(),
  forkedSession: Session.Info.optional(),
})

interface SessionRewindPlan {
  sessionID: string
  targetMessageID: string
  messagesAfterTarget: number
  patchCount: number
  checkpointCount: number
  affectedFiles: string[]
  patches: Snapshot.StepPatch[]
  checkpoints: FileCheckpointRecord[]
}

function planRewindFromMessages(
  sessionID: string,
  messages: readonly Message.WithParts[],
  targetMessageID: string,
  checkpoints: readonly FileCheckpointRecord[] = [],
): SessionRewindPlan {
  const ordered = [...messages].sort(
    (left, right) => left.info.time.created - right.info.time.created || left.info.id.localeCompare(right.info.id),
  )
  const targetIndex = ordered.findIndex((msg) => msg.info.id === targetMessageID)
  if (targetIndex === -1) {
    throw new Error(`Target message ${targetMessageID} does not exist in Session ${sessionID}`)
  }

  const after = ordered.slice(targetIndex + 1)
  const afterMessageIDs = new Set(after.map((msg) => msg.info.id))
  const patches: Snapshot.StepPatch[] = []
  const affectedFiles = new Set<string>()
  for (const msg of after) {
    let end: string | undefined
    for (const part of msg.parts) {
      if (part.type === "step-start") end = undefined
      if (part.type === "step-finish") end = part.snapshot
      if (part.type !== "patch") continue
      patches.push({ hash: part.hash, files: part.files, after: end })
      end = undefined
      for (const file of part.files) affectedFiles.add(file)
    }
  }

  const worktree = ProjectInstanceContext.tryUse()?.worktree ?? process.cwd()
  const covered = new Set([...affectedFiles].flatMap(file => normalizedPathKeys(file, worktree)))
  const matched = checkpoints.filter(record => afterMessageIDs.has(record.messageID))
  const uncovered = matched
    .map(record => ({
      ...record,
      files: record.files.filter(file => !normalizedPathKeys(file.filePath, worktree).some(key => covered.has(key))),
    }))
    .filter(record => record.files.length > 0)
  for (const record of uncovered) {
    for (const file of record.files) affectedFiles.add(file.filePath)
  }

  return {
    sessionID,
    targetMessageID,
    messagesAfterTarget: after.length,
    patchCount: patches.length,
    checkpointCount: matched.length,
    affectedFiles: [...affectedFiles].sort(),
    patches,
    checkpoints: uncovered,
  }
}

async function preview(sessionID: string, targetMessageID: string): Promise<SessionRewindPlan> {
  const [messages, checkpoints] = await Promise.all([
    Session.messages({ sessionID }),
    FileCheckpoints.list(sessionID),
  ])
  return planRewindFromMessages(sessionID, messages, targetMessageID, checkpoints)
}

function normalizedPathKeys(file: string, baseDir: string): string[] {
  const resolved = path.isAbsolute(file) ? path.resolve(file) : path.resolve(baseDir, file)
  const lexical = Filesystem.normalizeForCompare(resolved)
  try {
    const canonical = Filesystem.normalizeForCompare(fs.realpathSync.native(resolved))
    return canonical === lexical ? [lexical] : [lexical, canonical]
  } catch {
    return [lexical]
  }
}

async function refreshRevertedFileTimes(sessionID: string, filePaths: readonly string[]): Promise<void> {
  if (!ProjectInstanceContext.tryUse() || filePaths.length === 0) return
  for (const filePath of filePaths) {
    try {
      const bytes = await readFile(filePath)
      FileTime.read(sessionID, filePath, bytes)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        FileTime.forget(sessionID, filePath)
      }
    }
  }
}

async function applyRewindPlan(plan: SessionRewindPlan): Promise<{ applied: boolean; skippedFiles: string[] }> {
  const worktree = ProjectInstanceContext.tryUse()?.worktree ?? process.cwd()
  const paths = [...new Set(plan.patches.flatMap(patch => patch.files.map(file => path.resolve(worktree, file))))]
  const snapshot = paths.length ? {
    paths,
    apply: async () => {
      const result = await Snapshot.revert(plan.patches, "if-unchanged")
      await refreshRevertedFileTimes(plan.sessionID, result.revertedFiles.map(file => path.resolve(worktree, file)))
      return result
    },
  } : undefined
  const { revertedFiles, skippedFiles } = await FileCheckpoints.revert(plan.sessionID, plan.checkpoints, snapshot)
  return { applied: revertedFiles.length > 0, skippedFiles }
}

async function rewindFiles(
  sessionID: string,
  targetMessageID: string,
): Promise<SessionRewindPlan & { applied: boolean; skippedFiles: string[] }> {
  const plan = await preview(sessionID, targetMessageID)
  const outcome = await applyRewindPlan(plan)
  return { ...plan, applied: outcome.applied, skippedFiles: outcome.skippedFiles }
}

async function rewindAndFork(input: {
  sessionID: string
  targetMessageID: string
  applyFiles?: boolean
  forkConversation?: boolean
}) {
  const plan = await preview(input.sessionID, input.targetMessageID)
  const outcome = input.applyFiles === true ? await applyRewindPlan(plan) : { applied: false, skippedFiles: [] }
  const filesReverted = outcome.applied
  const forkedSession =
    input.forkConversation === true
      ? await Session.fork({ sessionID: input.sessionID, throughMessageID: input.targetMessageID })
      : undefined
  return {
    sessionID: plan.sessionID,
    targetMessageID: plan.targetMessageID,
    messagesAfterTarget: plan.messagesAfterTarget,
    patchCount: plan.patchCount,
    checkpointCount: plan.checkpointCount,
    affectedFiles: plan.affectedFiles,
    ...(outcome.skippedFiles.length > 0 ? { skippedFiles: outcome.skippedFiles } : {}),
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
