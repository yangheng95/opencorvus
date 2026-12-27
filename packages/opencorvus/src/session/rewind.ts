import { FrictionCollector } from "@/rsi/friction-collector"
import { Database as RewindDatabase, and, eq, sql } from "@/storage/db"
import { RsiFrictionEventTable } from "@/rsi/rsi.sql"
import fs from "node:fs"
import path from "node:path"
import z from "zod"
import { NotFoundError } from "@/storage/db"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Project } from "@/project/project"
import { Snapshot } from "@/snapshot"
import { sha256 } from "@/snapshot/rewind-target"
import { FileCheckpoints, type FileCheckpointRecord, type RewindFile, type RewindReceipt } from "@/snapshot/checkpoint"
import { requireTimelineEntityOrderKey } from "@/timeline/order"
import { Filesystem } from "@/util/filesystem"
import { Session } from "./index"
import { RewindPreviewStaleError, SessionRewindApplyError } from "./fork-errors"

const SessionRewindResultSchema = z.object({
  previewToken: z.string().min(1),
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
  completeness: "complete" | "partial"
  evictedCount: number
  previewToken: string
  sessionID: string
  targetMessageID: string
  messagesAfterTarget: number
  patchCount: number
  checkpointCount: number
  affectedFiles: string[]
  steps: (Snapshot.StepPatch | FileCheckpointRecord)[]
  mixed: Map<string, string>
  priorBoundaries: Map<string, number>
}

/** Only files actually applied by an earlier rewind may start at that
 * boundary. Matching arbitrary intermediate content would erase manual edits. */
function priorRewindBoundaries(sessionID: string, worktree: string, offsets: Map<string, number>) {
  const event = RsiFrictionEventTable
  const rows = RewindDatabase.use(db => db.select({
    target: sql<string>`json_extract(${event.occurrence_id}, '$[2]')`,
    evidence: event.evidence,
  }).from(event).where(and(
    eq(event.session_id, sessionID), eq(event.kind, "user_rewind"),
    eq(event.project_id, ProjectInstanceContext.use().project.id),
  )).orderBy(sql`rowid`).all())
  const boundaries = new Map<string, number>()
  for (const { target, evidence } of rows) {
    if (!Array.isArray(evidence.files)) continue
    const offset = offsets.get(target)
    for (const file of evidence.files) {
      if (typeof file !== "string") continue
      const key = Filesystem.normalizeForCompare(path.resolve(worktree, file))
      if (offset === undefined) boundaries.delete(key)
      else boundaries.set(key, offset)
    }
  }
  return boundaries
}

async function preview(sessionID: string, targetMessageID: string): Promise<SessionRewindPlan> {
  const { project, directory, worktree } = ProjectInstanceContext.use()
  const session = await Session.assertLineageInProject({ sessionID, projectID: project.id })
  // Linked worktrees share the project and Git objects, but not the files or their locks.
  if (!Project.samePath(session.directory, directory)) {
    throw new NotFoundError({ message: `Session not found in this directory: ${sessionID}` })
  }
  // Preserve the store's (time_created, id) order, also used by Session.fork.
  const messages = await Session.messages({ sessionID })
  const targetIndex = messages.findIndex((msg) => msg.info.id === targetMessageID)
  if (targetIndex === -1) {
    throw new NotFoundError({ message: `Message not found in session ${sessionID}: ${targetMessageID}` })
  }

  const after = messages.slice(targetIndex + 1)
  // Copied transcripts retain evidence, not the source's file ownership.
  const local = after.filter(msg => msg.info.copySources === undefined)
  await FileCheckpoints.recoverRewind(sessionID, publishRewind)
  const { records, eviction } = await FileCheckpoints.coverage(sessionID)
  const relevant = new Set(local.map(msg => msg.info.id))
  const matched = records.filter(record => relevant.has(record.messageID))
  const lastEvicted = messages.findIndex(msg => msg.info.id === eviction?.lastEvictedMessageID)
  const missing = !!eviction && eviction.evictedCount > 0 && (
    lastEvicted >= 0 ? lastEvicted > targetIndex :
      messages[targetIndex]!.info.time.created <= (eviction.earliestRetainedCreatedAt ?? eviction.lastEvictedAt))
  const byMessage = Map.groupBy(matched, record => record.messageID)
  const steps: SessionRewindPlan["steps"] = []
  const affectedFiles = new Set<string>()
  const gitPaths = new Map<string, string>()
  const offsets = new Map<string, number>()
  let patchCount = 0
  for (const msg of local) {
    const records = byMessage.get(msg.info.id) ?? []
    let index = 0
    // A patch describes the whole tool batch, including any intermediate
    // checkpoints. The next batch can change the same path independently.
    function collect(until: number, covered?: Set<string>) {
      while (index < records.length && records[index]!.createdAt < until) {
        const record = records[index++]!
        const files = covered ? record.files.filter(file =>
          !normalizedPathKeys(file.filePath, worktree).some(key => covered.has(key)),
        ) : record.files
        if (files.length) steps.push({ ...record, files })
      }
    }
    let end: { snapshot?: string; time: number } | undefined
    for (const part of msg.parts) {
      if (part.type !== "step-start" && part.type !== "step-finish" && part.type !== "patch") continue
      const { timeCreated: time } = requireTimelineEntityOrderKey(part.orderKey, "part", part.id)
      if (part.type === "step-start") {
        collect(time)
        end = undefined
      } else if (part.type === "step-finish") {
        end = { snapshot: part.snapshot, time }
      } else {
        const covered = new Set<string>()
        for (const file of part.files) {
          affectedFiles.add(file)
          const [key, canonical] = normalizedPathKeys(file, worktree)
          gitPaths.set(key, file)
          covered.add(key)
          if (canonical) covered.add(canonical)
        }
        collect((end?.time ?? time) + 1, covered)
        steps.push({ hash: part.hash, files: part.files, after: end?.snapshot })
        patchCount++
        end = undefined
      }
    }
    collect(Infinity)
    offsets.set(msg.info.id, steps.length)
  }

  const mixed = new Map<string, string>()
  for (const step of steps) {
    if (!("messageID" in step)) continue
    for (const { filePath } of step.files) {
      const key = Filesystem.normalizeForCompare(filePath)
      const file = gitPaths.get(key)
      if (file) mixed.set(key, file)
      else affectedFiles.add(formatRewindDisplayPath(filePath, worktree))
    }
  }

  // Bind the inclusive fork boundary and every later message (including
  // copied messages), even when a new turn has no file changes.
  const priorBoundaries = priorRewindBoundaries(sessionID, worktree, offsets)
  const pendingAffectedFiles = await filterPendingAffectedFiles({
    steps,
    mixed,
    priorBoundaries,
    affectedFiles: [...affectedFiles].sort(),
    worktree,
  })
  const previewToken = sha256(Buffer.from(JSON.stringify([
    sessionID, targetMessageID, messages.map(m => [m.info.id, m.parts.map(p => p.id)]),
    matched.map(record => record.id), steps, eviction, [...priorBoundaries],
  ])))
  return {
    previewToken,
    completeness: missing || matched.some(record => record.incomplete) ? "partial" : "complete",
    evictedCount: eviction?.evictedCount ?? 0,
    sessionID,
    targetMessageID,
    messagesAfterTarget: after.length,
    patchCount,
    checkpointCount: matched.length,
    affectedFiles: pendingAffectedFiles,
    steps,
    mixed,
    priorBoundaries,
  }
}

async function filterPendingAffectedFiles(input: {
  steps: SessionRewindPlan["steps"]
  mixed: Map<string, string>
  priorBoundaries: Map<string, number>
  affectedFiles: string[]
  worktree: string
}): Promise<string[]> {
  if (input.affectedFiles.length === 0) return []
  const boundaries = new Map(input.priorBoundaries)
  const firstByKey = new Map<string, RewindFile>()
  for (const [index, step] of input.steps.entries()) {
    const resumeBefore = (file: string) => {
      const key = Filesystem.normalizeForCompare(path.resolve(input.worktree, file))
      const offset = boundaries.get(key)
      return offset !== undefined && index >= offset && boundaries.delete(key)
    }
    const stepFiles: RewindFile[] = "messageID" in step
      ? step.files.map((file) => (resumeBefore(file.filePath) ? { ...file, resumeBefore: true } : file))
      : await Snapshot.checkpointFiles({ ...step, resumeBefore: step.files.filter(resumeBefore) }).catch(() => [])
    for (const file of stepFiles) {
      const key = Filesystem.normalizeForCompare(path.resolve(file.filePath))
      if (!firstByKey.has(key)) firstByKey.set(key, file)
    }
  }
  const alreadyAtTarget = new Set<string>()
  for (const [key, first] of firstByKey) {
    const resolved = path.resolve(first.filePath)
    if (!first.existedBefore) {
      if (!fs.existsSync(resolved)) alreadyAtTarget.add(key)
      continue
    }
    if (first.beforeHash) {
      try {
        const stat = fs.lstatSync(resolved)
        if (stat.isFile() && stat.size <= 16 * 1024 * 1024) {
          const currentBytes = fs.readFileSync(resolved)
          if (sha256(currentBytes) === first.beforeHash) alreadyAtTarget.add(key)
        }
      } catch {
        // File missing or unreadable when before-state existed: still pending restore.
      }
    }
  }
  if (alreadyAtTarget.size === 0) return input.affectedFiles
  return input.affectedFiles.filter((displayPath) => {
    const resolved = path.isAbsolute(displayPath) ? path.resolve(displayPath) : path.resolve(input.worktree, displayPath)
    const key = Filesystem.normalizeForCompare(resolved)
    return !alreadyAtTarget.has(key)
  })
}

function formatRewindDisplayPath(file: string, baseDir: string): string {
  const resolved = path.isAbsolute(file) ? path.resolve(file) : path.resolve(baseDir, file)
  const resolvedBase = path.resolve(baseDir)
  const rel = path.relative(resolvedBase, resolved)
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.replaceAll("\\", "/")
  }
  return file
}

function normalizedPathKeys(file: string, baseDir: string): [string] | [string, string] {
  const resolved = path.isAbsolute(file) ? path.resolve(file) : path.resolve(baseDir, file)
  const lexical = Filesystem.normalizeForCompare(resolved)
  try {
    const canonical = Filesystem.normalizeForCompare(fs.realpathSync.native(resolved))
    return canonical === lexical ? [lexical] : [lexical, canonical]
  } catch {
    return [lexical]
  }
}

function publishRewind(receipt: RewindReceipt) {
  const { projectID, sessionID, targetMessageID, operationID, files, forkedSessionID } = receipt
  RewindDatabase.immediateTransaction(db => FrictionCollector.append(db, {
    projectID, sessionID, occurrenceID: JSON.stringify(["rewind", sessionID, targetMessageID, operationID]),
  }, "user_rewind", targetMessageID, { targetMessageID, operationID, files, forkedSessionID }))
}

function verifyPreview(plan: SessionRewindPlan, expected?: string) {
  if (expected === undefined || plan.previewToken === expected) return
  throw new RewindPreviewStaleError({
    sessionID: plan.sessionID,
    targetMessageID: plan.targetMessageID,
    message: "The rewind boundary changed. Review a new preview before continuing.",
  })
}

async function applyRewindPlan(plan: SessionRewindPlan, fork?: () => Promise<Session.Info>, expected?: string) {
  const { worktree } = ProjectInstanceContext.use()
  const files: RewindFile[] = []
  const boundaries = new Map(plan.priorBoundaries)
  for (const [index, step] of plan.steps.entries()) {
    // The first change to each path after the earlier target owns its before image.
    const resumeBefore = (file: string) => {
      const key = Filesystem.normalizeForCompare(path.resolve(worktree, file))
      const offset = boundaries.get(key)
      return offset !== undefined && index >= offset && boundaries.delete(key)
    }
    if ("messageID" in step) {
      for (const file of step.files) files.push(resumeBefore(file.filePath) ? { ...file, resumeBefore: true } : file)
      continue
    }
    const patch = { ...step, resumeBefore: step.files.filter(resumeBefore) }
    // Resolve Git tree entries through the existing mixed-path reader. Every
    // eligible file now shares one lock, before-image check and receipt writer.
    files.push(...await Snapshot.checkpointFiles(patch))
  }
  let forkedSession: Session.Info | undefined
  try {
    const { revertedFiles, skippedFiles } = await FileCheckpoints.revertFiles(plan.sessionID, files, {
      paths: [],
      rewind: {
        targetMessageID: plan.targetMessageID,
        publish: publishRewind,
        get forkedSessionID() { return forkedSession?.id },
        async verify() {
          // Staging and file-lock acquisition can span further conversation writes.
          if (expected !== undefined) verifyPreview(await preview(plan.sessionID, plan.targetMessageID), expected)
        },
      },
      async apply() {
        // The Git trees and checkpoint bytes are verified. Only the real copy
        // transaction can admit this boundary and its current execution owner.
        forkedSession = await fork?.()
        return undefined
      },
    })
    const skipped = skippedFiles.map((file) =>
      path.isAbsolute(file)
        ? plan.mixed.get(Filesystem.normalizeForCompare(file)) ?? formatRewindDisplayPath(file, worktree)
        : file.replaceAll("\\", "/"),
    )
    return { applied: revertedFiles.length > 0, skippedFiles: skipped.sort(), forkedSession }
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
  return { ...plan, completeness: outcome.skippedFiles.length ? "partial" : plan.completeness, applied: outcome.applied, skippedFiles: outcome.skippedFiles }
}

async function rewindAndFork(input: {
  sessionID: string
  targetMessageID: string
  applyFiles?: boolean
  forkConversation?: boolean
  expectedPreviewToken?: string
}) {
  const plan = await preview(input.sessionID, input.targetMessageID)
  if (input.applyFiles || input.forkConversation) verifyPreview(plan, input.expectedPreviewToken)
  const fork = input.forkConversation
    ? () => Session.fork({ sessionID: input.sessionID, throughMessageID: input.targetMessageID })
    : undefined
  const { applied, skippedFiles, forkedSession } = input.applyFiles
    ? await applyRewindPlan(plan, fork, input.expectedPreviewToken)
    : { applied: false, skippedFiles: [], forkedSession: await fork?.() }
  return {
    previewToken: plan.previewToken,
    completeness: skippedFiles.length ? "partial" : plan.completeness,
    evictedCount: plan.evictedCount,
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
