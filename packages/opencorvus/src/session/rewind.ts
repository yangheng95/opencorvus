import fs from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { NotFoundError } from "@/storage/db"
import { FileTime } from "@/file/time"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Snapshot } from "@/snapshot"
import { FileCheckpoints, type FileCheckpointRecord } from "@/snapshot/checkpoint"
import { Filesystem } from "@/util/filesystem"
import { Session } from "./index"
import { SessionRewindApplyError } from "./fork-errors"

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

async function preview(sessionID: string, targetMessageID: string): Promise<SessionRewindPlan> {
  const { project, worktree } = ProjectInstanceContext.use()
  await Session.assertLineageInProject({ sessionID, projectID: project.id })
  // Preserve the store's (time_created, id) order, also used by Session.fork.
  const messages = await Session.messages({ sessionID })
  const targetIndex = messages.findIndex((msg) => msg.info.id === targetMessageID)
  if (targetIndex === -1) {
    throw new NotFoundError({ message: `Message not found in session ${sessionID}: ${targetMessageID}` })
  }

  const after = messages.slice(targetIndex + 1)
  const afterMessageIDs = new Set<string>()
  const patches: Snapshot.StepPatch[] = []
  const affectedFiles = new Set<string>()
  for (const msg of after) {
    // A copied transcript retains its evidence, not the source's file ownership.
    if (msg.info.copySources !== undefined) continue
    afterMessageIDs.add(msg.info.id)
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

  const covered = new Set([...affectedFiles].flatMap(file => normalizedPathKeys(file, worktree)))
  const matched = await FileCheckpoints.forMessages(sessionID, afterMessageIDs)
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

async function applyRewindPlan(plan: SessionRewindPlan, fork?: () => Promise<Session.Info>) {
  const { worktree } = ProjectInstanceContext.use()
  const paths = [...new Set(plan.patches.flatMap(patch => patch.files.map(file => path.resolve(worktree, file))))]
  const restore = paths.length ? await Snapshot.prepareRevert(plan.patches, "if-unchanged") : undefined
  let forkedSession: Session.Info | undefined
  try {
    const { revertedFiles, skippedFiles } = await FileCheckpoints.revert(plan.sessionID, plan.checkpoints, {
      paths,
      async apply() {
        // The Git trees and checkpoint bytes are verified. Only the real copy
        // transaction can admit this boundary and its current execution owner.
        forkedSession = await fork?.()
        if (!restore) return
        const result = await restore()
        await refreshRevertedFileTimes(plan.sessionID, result.revertedFiles.map(file => path.resolve(worktree, file)))
        return result
      },
    })
    return { applied: revertedFiles.length > 0, skippedFiles, forkedSession }
  } catch (cause) {
    if (!forkedSession) throw cause
    throw new SessionRewindApplyError({
      sessionID: plan.sessionID,
      forkedSessionID: forkedSession.id,
      message: `Session ${forkedSession.id} was created. File rewind failed and may be partial. Inspect the workspace before retrying without a new fork.`,
    }, { cause })
  }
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
  const fork = input.forkConversation
    ? () => Session.fork({ sessionID: input.sessionID, throughMessageID: input.targetMessageID })
    : undefined
  const { applied, skippedFiles, forkedSession } = input.applyFiles
    ? await applyRewindPlan(plan, fork)
    : { applied: false, skippedFiles: [], forkedSession: await fork?.() }
  return {
    sessionID: plan.sessionID,
    targetMessageID: plan.targetMessageID,
    messagesAfterTarget: plan.messagesAfterTarget,
    patchCount: plan.patchCount,
    checkpointCount: plan.checkpointCount,
    affectedFiles: plan.affectedFiles,
    ...(skippedFiles.length ? { skippedFiles } : {}),
    filesReverted: applied,
    ...(forkedSession ? { forkedSession } : {}),
  }
}

export const SessionRewind = {
  ResultSchema: SessionRewindResultSchema,
  preview,
  rewindFiles,
  rewindAndFork,
}
