import { FrictionCollector } from "@/rsi/friction-collector"
import { Database as RewindDatabase, and, eq, sql } from "@/storage/db"
import { RsiFrictionEventTable } from "@/rsi/rsi.sql"
import path from "node:path"
import z from "zod"
import { NotFoundError } from "@/storage/db"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Project } from "@/project/project"
import { Snapshot } from "@/snapshot"
import { sha256 } from "@/snapshot/rewind-target"
import {
  FileCheckpoints,
  type FileCheckpointRecord,
  type MutationBoundary,
  type RewindFile,
  type RewindReceipt,
  type RewindRestoredEntry,
} from "@/snapshot/checkpoint"
import { requireTimelineEntityOrderKey } from "@/timeline/order"
import { Filesystem } from "@/util/filesystem"
import { Session } from "./index"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { TaskBoundSessionForkError } from "./fork-errors"
import { ArchivedSessionMutationError } from "./archive-target"
import { SessionPromptState } from "./prompt/state"
import { SessionPromptOwner } from "./prompt/owner"
import { RewindPreviewStaleError, SessionRewindApplyError } from "./fork-errors"
import {
  CHECKPOINT_OWNED_MUTATING_TOOLS,
  isUncheckpointedWorkspaceMutatingToolPart,
} from "./processor-tool-state"

const SessionRewindFileOperationSchema = z.object({
  path: z.string(),
  operation: z.enum(["delete", "restore", "recreate"]),
})

export type SessionRewindFileOperation = z.infer<typeof SessionRewindFileOperationSchema>

const SessionRewindSkippedFileSchema = z.object({
  path: z.string(),
  reason: z.enum(["external_change", "backup_incomplete"]),
})

export type SessionRewindSkippedFile = z.infer<typeof SessionRewindSkippedFileSchema>

const SessionRewindResultSchema = z.object({
  previewToken: z.string().min(1),
  completeness: z.enum(["complete", "partial"]),
  coverageIncomplete: z.boolean().optional(),
  evictedCount: z.number().int().nonnegative(),
  sessionID: z.string(),
  targetMessageID: z.string(),
  messagesAfterTarget: z.number().int().nonnegative(),
  patchCount: z.number().int().nonnegative(),
  checkpointCount: z.number().int().nonnegative().optional(),
  affectedFiles: z.array(z.string()),
  affectedFileOperations: z.array(SessionRewindFileOperationSchema).optional(),
  skippedFiles: z.array(z.string()).optional(),
  skippedFileDetails: z.array(SessionRewindSkippedFileSchema).optional(),
  uncheckpointedFiles: z.array(z.string()).optional(),
  filesReverted: z.boolean(),
  forkedSession: Session.Info.optional(),
})

type PriorRewindTransition = {
  afterStepIndex: number
  existedBefore: boolean
  beforeHash?: string
  beforeMode?: number
}

type GitRewindStep = Snapshot.StepPatch & { partID: string }

interface SessionRewindPlan {
  completeness: "complete" | "partial"
  coverageIncomplete: boolean
  evictedCount: number
  previewToken: string
  sessionID: string
  archivedAt?: number
  targetMessageID: string
  messagesAfterTarget: number
  patchCount: number
  checkpointCount: number
  affectedFiles: string[]
  affectedFileOperations: SessionRewindFileOperation[]
  skippedFiles: string[]
  skippedFileDetails: SessionRewindSkippedFile[]
  uncheckpointedFiles: string[]
  steps: (GitRewindStep | FileCheckpointRecord)[]
  resolvedGitSteps: Map<string, RewindFile[]>
  mixed: Map<string, string>
  priorBoundaries: Map<string, number>
  priorRestores: Map<string, PriorRewindTransition[]>
}

function formatRewindDisplayPath(file: string, mixed: ReadonlyMap<string, string>, worktree: string): string {
  return path.isAbsolute(file)
    ? mixed.get(Filesystem.normalizeForCompare(file)) ?? FileCheckpoints.displayPath(file, worktree)
    : file.replaceAll("\\", "/")
}

async function buildRewindFiles(input: {
  steps: SessionRewindPlan["steps"]
  worktree: string
  resolvedGitSteps: Map<string, RewindFile[]>
  priorBoundaries: ReadonlyMap<string, number>
  priorRestores: ReadonlyMap<string, PriorRewindTransition[]>
}): Promise<RewindFile[]> {
  const { steps, worktree, resolvedGitSteps, priorBoundaries, priorRestores } = input
  const files: RewindFile[] = []
  const boundaries = new Map(priorBoundaries)
  const consumedRestoreStep = new Map<string, number>()
  for (const [index, step] of steps.entries()) {
    // The first change to each path after the earlier target owns its before image.
    const resumeBefore = (file: string) => {
      const key = Filesystem.normalizeForCompare(path.resolve(worktree, file))
      const offset = boundaries.get(key)
      return offset !== undefined && index >= offset && boundaries.delete(key)
    }
    const restoreTransition = (file: string): RewindFile["restoredFrom"] => {
      const key = Filesystem.normalizeForCompare(path.resolve(worktree, file))
      const transitions = priorRestores.get(key)
      if (!transitions?.length) return undefined
      const lastConsumed = consumedRestoreStep.get(key) ?? -1
      let matched: PriorRewindTransition | undefined
      for (const candidate of transitions) {
        if (candidate.afterStepIndex > lastConsumed && candidate.afterStepIndex < index) {
          matched = candidate
        }
      }
      if (!matched) return undefined
      consumedRestoreStep.set(key, matched.afterStepIndex)
      return {
        existedBefore: matched.existedBefore,
        ...(matched.beforeHash ? { beforeHash: matched.beforeHash } : {}),
        ...(matched.beforeMode !== undefined ? { beforeMode: matched.beforeMode } : {}),
      }
    }
    const terminalRestore = (file: string): RewindFile["restoredAfter"] => {
      const key = Filesystem.normalizeForCompare(path.resolve(worktree, file))
      const transitions = priorRestores.get(key)
      if (!transitions?.length) return undefined
      let matched: PriorRewindTransition | undefined
      for (const candidate of transitions) {
        if (candidate.afterStepIndex === index) matched = candidate
      }
      if (!matched) return undefined
      return {
        existedBefore: matched.existedBefore,
        ...(matched.beforeHash ? { beforeHash: matched.beforeHash } : {}),
        ...(matched.beforeMode !== undefined ? { beforeMode: matched.beforeMode } : {}),
      }
    }
    if ("messageID" in step) {
      for (const file of step.files) {
        const restoredFrom = restoreTransition(file.filePath)
        const restoredAfter = terminalRestore(file.filePath)
        files.push({
          ...file,
          checkpointID: step.id,
          ...(resumeBefore(file.filePath) ? { resumeBefore: true } : {}),
          ...(restoredFrom ? { restoredFrom } : {}),
          ...(restoredAfter ? { restoredAfter } : {}),
        })
      }
      continue
    }
    const resumedKeys = new Set(
      step.files.filter(resumeBefore).map((file) => Filesystem.normalizeForCompare(path.resolve(worktree, file))),
    )
    // Reuse Git tree entries already resolved during planRewind when available.
    // Every eligible file shares one lock, before-image check and receipt writer.
    let resolved = resolvedGitSteps.get(step.partID)
    if (!resolved) {
      resolved = await Snapshot.checkpointFiles(step)
      resolvedGitSteps.set(step.partID, resolved)
    }
    for (const file of resolved) {
      const restoredFrom = restoreTransition(file.filePath)
      const restoredAfter = terminalRestore(file.filePath)
      const isResumed = resumedKeys.has(Filesystem.normalizeForCompare(path.resolve(file.filePath)))
      files.push({
        ...file,
        resumeBefore: isResumed || file.resumeBefore,
        patchHash: step.hash,
        patchPartID: step.partID,
        ...(restoredFrom ? { restoredFrom } : {}),
        ...(restoredAfter ? { restoredAfter } : {}),
      })
    }
  }
  return files
}

/** Only files actually applied by an earlier rewind may start at that
 * boundary. Matching arbitrary intermediate content would erase manual edits. */
function priorRewindHistory(
  sessionID: string,
  worktree: string,
  offsets: Map<string, number>,
  steps: SessionRewindPlan["steps"],
) {
  const event = RsiFrictionEventTable
  const rows = RewindDatabase.use(db => db.select({
    target: sql<string>`json_extract(${event.occurrence_id}, '$[2]')`,
    evidence: event.evidence,
  }).from(event).where(and(
    eq(event.session_id, sessionID), eq(event.kind, "user_rewind"),
    eq(event.project_id, ProjectInstanceContext.use().project.id),
  )).orderBy(sql`rowid`).all())
  const checkpointStepIndex = new Map<string, number>()
  const patchPartStepIndex = new Map<string, number>()
  const patchHashStepIndices = new Map<string, number[]>()
  for (const [index, step] of steps.entries()) {
    if ("messageID" in step) checkpointStepIndex.set(step.id, index)
    else {
      patchPartStepIndex.set(step.partID, index)
      const list = patchHashStepIndices.get(step.hash) ?? []
      list.push(index)
      patchHashStepIndices.set(step.hash, list)
    }
  }
  const boundaries = new Map<string, number>()
  const restores = new Map<string, PriorRewindTransition[]>()
  const usedLegacyPatchIndices = new Map<string, number>()
  for (const { target, evidence } of rows) {
    if (!Array.isArray(evidence.files)) continue
    const offset = offsets.get(target)
    for (const file of evidence.files) {
      if (typeof file !== "string") continue
      const key = Filesystem.normalizeForCompare(path.resolve(worktree, file))
      if (offset === undefined) boundaries.delete(key)
      else boundaries.set(key, offset)
    }
    if (!Array.isArray(evidence.restored)) continue
    for (const rawEntry of evidence.restored) {
      if (!rawEntry || typeof rawEntry !== "object") continue
      const entry = rawEntry as Partial<RewindRestoredEntry>
      if (typeof entry.filePath !== "string" || typeof entry.existedBefore !== "boolean") continue
      const key = Filesystem.normalizeForCompare(path.resolve(worktree, entry.filePath))
      const checkpointIdx = entry.afterCheckpointID ? checkpointStepIndex.get(entry.afterCheckpointID) : undefined
      let patchIdx = entry.afterPatchPartID ? patchPartStepIndex.get(entry.afterPatchPartID) : undefined
      if (patchIdx === undefined && !entry.afterPatchPartID && entry.afterPatchHash) {
        const candidates = patchHashStepIndices.get(entry.afterPatchHash)
        if (candidates?.length) {
          const cursorKey = `${key}\0${entry.afterPatchHash}`
          const used = usedLegacyPatchIndices.get(cursorKey) ?? 0
          patchIdx = candidates[Math.min(used, candidates.length - 1)]
          usedLegacyPatchIndices.set(cursorKey, used + 1)
        }
      }
      const afterStepIndex =
        checkpointIdx !== undefined && patchIdx !== undefined
          ? Math.max(checkpointIdx, patchIdx)
          : (checkpointIdx ?? patchIdx)
      if (afterStepIndex === undefined) continue
      const list = restores.get(key) ?? []
      list.push({
        afterStepIndex,
        existedBefore: entry.existedBefore,
        ...(typeof entry.beforeHash === "string" ? { beforeHash: entry.beforeHash } : {}),
        ...(typeof entry.beforeMode === "number" ? { beforeMode: entry.beforeMode } : {}),
      })
      restores.set(key, list)
    }
  }
  return { priorBoundaries: boundaries, priorRestores: restores }
}

function extractCheckpointOwnedToolPaths(
  tool: string,
  input: unknown,
  worktree: string,
): string[] {
  const results: string[] = []
  if (!input || typeof input !== "object" || Array.isArray(input)) return results
  const record = input as Record<string, unknown>
  const pushPath = (raw: unknown) => {
    if (typeof raw !== "string" || !raw.trim()) return
    results.push(FileCheckpoints.displayPath(path.resolve(worktree, raw.trim()), worktree))
  }
  if (tool === "write" || tool === "edit") {
    pushPath(record.filePath)
    return results
  }
  if (tool === "apply_patch" && typeof record.patchText === "string") {
    for (const line of record.patchText.split(/\r?\n/)) {
      const header = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(line)
      if (header?.[1]) pushPath(header[1])
    }
  }
  return results
}

async function planRewind(sessionID: string, targetMessageID: string, inspectPending: boolean): Promise<SessionRewindPlan> {
  const { project, directory, worktree } = ProjectInstanceContext.use()
  const session = await Session.assertLineageInProject({ sessionID, projectID: project.id })
  assertPublicSessionOperationAuthority(session, "session.rewind")
  const boundTaskID = taskIDForSession(session.id)
  if (boundTaskID) {
    throw new TaskBoundSessionForkError({
      sessionID: session.id,
      taskID: boundTaskID,
      message: `Session ${session.id} belongs to Task ${boundTaskID}. Use POST /task/${boundTaskID}/rewind instead of session rewind.`,
    })
  }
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
  const importedMessageIDs = new Set(
    Array.isArray(session.metadata?.rolloutImportedMessageIDs)
      ? session.metadata.rolloutImportedMessageIDs.filter((id): id is string => typeof id === "string")
      : [],
  )
  // Copied or rollout-imported transcripts retain evidence, not the source's file ownership.
  const local = after.filter((msg) => msg.info.copySources === undefined && !importedMessageIDs.has(msg.info.id))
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
  const uncheckpointedObserved = new Set<string>()
  const gitPaths = new Map<string, string>()
  const offsets = new Map<string, number>()
  let patchCount = 0
  let hasMissingCheckpointOwnedMutation = false
  for (const msg of local) {
    const boundaries: MutationBoundary[] = []
    const msgCheckpoints = byMessage.get(msg.info.id) ?? []
    const msgCoveredKeys = new Set<string>()
    for (const record of msgCheckpoints) {
      for (const file of record.files) {
        msgCoveredKeys.add(Filesystem.normalizeForCompare(file.filePath))
      }
    }
    for (const part of msg.parts) {
      if (part.type === "patch") {
        for (const file of part.files) {
          msgCoveredKeys.add(Filesystem.normalizeForCompare(path.resolve(worktree, file)))
        }
        if (part.uncheckpointedFiles?.length) {
          for (const file of part.uncheckpointedFiles) uncheckpointedObserved.add(file)
        }
      }
      if (part.type !== "step-start" && part.type !== "step-finish" && part.type !== "patch") continue
      const { timeCreated: time } = requireTimelineEntityOrderKey(part.orderKey, "part", part.id)
      boundaries.push({ ...part, time })
    }
    for (const part of msg.parts) {
      if (
        part.type !== "tool" ||
        part.state.status !== "completed" ||
        !CHECKPOINT_OWNED_MUTATING_TOOLS.has(part.tool)
      ) {
        continue
      }
      const targetPaths = extractCheckpointOwnedToolPaths(part.tool, part.state.input, worktree)
      if (targetPaths.length === 0) {
        if (msgCoveredKeys.size === 0) hasMissingCheckpointOwnedMutation = true
        continue
      }
      for (const display of targetPaths) {
        const key = Filesystem.normalizeForCompare(path.resolve(worktree, display))
        if (!msgCoveredKeys.has(key)) {
          uncheckpointedObserved.add(display)
          hasMissingCheckpointOwnedMutation = true
        }
      }
    }
    for (const { checkpoints, patch, to } of FileCheckpoints.mutationBatches(boundaries, msgCheckpoints)) {
      // Per-tool checkpoints capture exact tool-scoped before/after hashes.
      // Never discard them in favor of the closing step Git tree, which can absorb
      // concurrent sibling-session writes between tool completion and step-finish.
      steps.push(...checkpoints)
      const remainingPatchFiles = patch
        ? FileCheckpoints.excludeCheckpointCoveredPaths(checkpoints, patch.files, worktree)
        : []
      if (!patch || remainingPatchFiles.length === 0) continue
      for (const file of remainingPatchFiles) {
        affectedFiles.add(file)
        gitPaths.set(Filesystem.normalizeForCompare(path.resolve(worktree, file)), file)
      }
      steps.push({ partID: patch.id, hash: patch.hash, files: remainingPatchFiles, after: to })
      patchCount++
    }
    offsets.set(msg.info.id, steps.length)
  }

  const mixed = new Map<string, string>()
  for (const step of steps) {
    if (!("messageID" in step)) continue
    for (const { filePath } of step.files) {
      const key = Filesystem.normalizeForCompare(filePath)
      const file = gitPaths.get(key)
      if (file) mixed.set(key, file)
      else affectedFiles.add(FileCheckpoints.displayPath(filePath, worktree))
    }
  }

  // Bind the inclusive fork boundary, every later message, the disk-filtered
  // pending file set, and each affected path's observed disk revision so any
  // edit (including same-path edits that leave the path pending) invalidates a
  // stale preview token before mutation or fork. An application receipt still
  // reports the full boundary (`paths`), while a preview reports only currently
  // pending paths (`pendingAffectedFiles`).
  const { priorBoundaries, priorRestores } = priorRewindHistory(sessionID, worktree, offsets, steps)
  const dedupedAffected = new Map<string, string>()
  for (const file of [...affectedFiles].sort()) {
    const key = Filesystem.normalizeForCompare(file)
    if (!dedupedAffected.has(key)) dedupedAffected.set(key, file)
  }
  const paths = [...dedupedAffected.values()]
  const resolvedGitSteps = new Map<string, RewindFile[]>()
  const rewindFiles = await buildRewindFiles({
    steps,
    worktree,
    resolvedGitSteps,
    priorBoundaries,
    priorRestores,
  })
  const eligibility = await FileCheckpoints.inspectRevertEligibility(rewindFiles, sessionID)
  const skippedKeys = new Set(eligibility.skippedFiles.map((file) => Filesystem.normalizeForCompare(file)))
  const skippedFileDetails: SessionRewindSkippedFile[] = eligibility.skippedFileDetails
    .map(({ filePath, reason }) => ({
      path: formatRewindDisplayPath(filePath, mixed, worktree),
      reason,
    }))
    .sort((a, b) => a.path.localeCompare(b.path))
  const skippedFiles = skippedFileDetails.map((entry) => entry.path)
  const { pendingAffectedFiles, affectedFileOperations, pathObservations } = await inspectRewindPendingState(
    steps,
    paths,
    worktree,
    resolvedGitSteps,
    skippedKeys,
  )
  const uncheckpointedFiles = [...uncheckpointedObserved]
    .filter((file) => !affectedFiles.has(file))
    .sort()
  const hasUncheckpointedWorkspaceMutation =
    hasMissingCheckpointOwnedMutation ||
    uncheckpointedFiles.length > 0 ||
    local.some((msg) =>
      msg.parts.some((part) => part.type === "tool" && isUncheckpointedWorkspaceMutatingToolPart(part)),
    )
  const coverageIncomplete =
    missing ||
    hasUncheckpointedWorkspaceMutation ||
    matched.some(record => record.incomplete) ||
    skippedFileDetails.some(entry => entry.reason === "backup_incomplete")
  const previewToken = sha256(Buffer.from(JSON.stringify([
    sessionID, targetMessageID, messages.map(m => [m.info.id, m.parts.map(p => p.id)]),
    matched.map(record => record.id), steps, eviction, [...priorBoundaries], [...priorRestores],
    pendingAffectedFiles, skippedFiles, skippedFileDetails, coverageIncomplete, pathObservations, hasUncheckpointedWorkspaceMutation, uncheckpointedFiles,
  ])))
  return {
    previewToken,
    completeness: coverageIncomplete || skippedFiles.length > 0 ? "partial" : "complete",
    coverageIncomplete,
    evictedCount: eviction?.evictedCount ?? 0,
    sessionID,
    ...(session.time.archived !== undefined ? { archivedAt: session.time.archived } : {}),
    targetMessageID,
    messagesAfterTarget: after.length,
    patchCount,
    checkpointCount: matched.length,
    affectedFiles: inspectPending ? pendingAffectedFiles : paths,
    affectedFileOperations,
    skippedFiles,
    skippedFileDetails,
    uncheckpointedFiles,
    steps,
    resolvedGitSteps,
    mixed,
    priorBoundaries,
    priorRestores,
  }
}

function preview(sessionID: string, targetMessageID: string) {
  return planRewind(sessionID, targetMessageID, true)
}

async function inspectRewindPendingState(
  steps: SessionRewindPlan["steps"],
  affectedFiles: string[],
  worktree: string,
  resolvedGitSteps: Map<string, RewindFile[]>,
  skippedKeys: ReadonlySet<string>,
): Promise<{
  pendingAffectedFiles: string[]
  affectedFileOperations: SessionRewindFileOperation[]
  pathObservations: Array<[string, Awaited<ReturnType<typeof FileCheckpoints.observePathState>>]>
}> {
  if (affectedFiles.length === 0) {
    return { pendingAffectedFiles: [], affectedFileOperations: [], pathObservations: [] }
  }
  const firstByKey = new Map<string, RewindFile>()
  // Resuming a partial application changes the expected after image only.
  // The earliest before image always defines the preview target.
  for (const step of steps) {
    const stepFiles = "messageID" in step ? step.files : (resolvedGitSteps.get(step.partID) ?? await (async () => {
      const resolved = await Snapshot.checkpointFiles(step)
      resolvedGitSteps.set(step.partID, resolved)
      return resolved
    })())
    for (const file of stepFiles) {
      const key = Filesystem.normalizeForCompare(path.resolve(file.filePath))
      if (!firstByKey.has(key)) firstByKey.set(key, file)
    }
  }
  const alreadyAtTarget = new Set<string>()
  for (const [key, first] of firstByKey) {
    if (await FileCheckpoints.atRewindTarget(first)) alreadyAtTarget.add(key)
  }
  const pendingAffectedFiles: string[] = []
  const affectedFileOperations: SessionRewindFileOperation[] = []
  const pathObservations: Array<[string, Awaited<ReturnType<typeof FileCheckpoints.observePathState>>]> = []
  for (const displayPath of affectedFiles) {
    const resolved = path.isAbsolute(displayPath) ? path.resolve(displayPath) : path.resolve(worktree, displayPath)
    const key = Filesystem.normalizeForCompare(resolved)
    const first = firstByKey.get(key)
    const observedPath = first ? path.resolve(first.filePath) : resolved
    const state = await FileCheckpoints.observePathState(observedPath)
    pathObservations.push([displayPath, state])
    if (alreadyAtTarget.has(key)) continue
    pendingAffectedFiles.push(displayPath)
    if (first && !skippedKeys.has(key)) {
      const operation: SessionRewindFileOperation["operation"] = !first.existedBefore
        ? "delete"
        : state.kind === "absent"
          ? "recreate"
          : "restore"
      affectedFileOperations.push({ path: displayPath, operation })
    }
  }
  return { pendingAffectedFiles, affectedFileOperations, pathObservations }
}

function publishRewind(receipt: RewindReceipt) {
  const { projectID, sessionID, targetMessageID, operationID, files, restored, forkedSessionID } = receipt
  RewindDatabase.immediateTransaction(db => FrictionCollector.append(db, {
    projectID, sessionID, occurrenceID: JSON.stringify(["rewind", sessionID, targetMessageID, operationID]),
  }, "user_rewind", targetMessageID, {
    targetMessageID,
    operationID,
    files,
    ...(restored?.length ? { restored } : {}),
    forkedSessionID,
  }))
}

function verifyPreview(plan: SessionRewindPlan, expected: string | undefined) {
  if (typeof expected === "string" && expected.length > 0 && expected === plan.previewToken) return expected
  throw new RewindPreviewStaleError({
    sessionID: plan.sessionID,
    targetMessageID: plan.targetMessageID,
    message: "The rewind preview token is missing or stale. Obtain a current preview first and pass its previewToken as expectedPreviewToken.",
  })
}

async function applyRewindPlan(plan: SessionRewindPlan, expected: string, fork?: () => Promise<Session.Info>) {
  const { worktree } = ProjectInstanceContext.use()
  const files = await buildRewindFiles({
    steps: plan.steps,
    worktree,
    resolvedGitSteps: plan.resolvedGitSteps,
    priorBoundaries: plan.priorBoundaries,
    priorRestores: plan.priorRestores,
  })
  if (plan.archivedAt !== undefined) {
    throw new ArchivedSessionMutationError({
      sessionID: plan.sessionID,
      archivedAt: plan.archivedAt,
      message: `Session ${plan.sessionID} is archived and cannot rewind workspace files until restored`,
    })
  }
  await SessionPromptState.retireIdleStandbyPrompts([plan.sessionID])
  Session.assertExternalMutationAllowed(plan.sessionID)
  const durableOwner = SessionPromptOwner.current(plan.sessionID)
  if (durableOwner && SessionPromptOwner.observation(durableOwner) !== "dead_or_reused") {
    throw new Session.BusyError(plan.sessionID)
  }
  let forkedSession: Session.Info | undefined
  try {
    const { revertedFiles, skippedFileDetails: revertedSkippedDetails } = await FileCheckpoints.revertFiles(plan.sessionID, files, {
      paths: [],
      rewind: {
        targetMessageID: plan.targetMessageID,
        publish: publishRewind,
        get forkedSessionID() { return forkedSession?.id },
        async verify() {
          // Staging and file-lock acquisition can span further conversation or disk writes.
          verifyPreview(await planRewind(plan.sessionID, plan.targetMessageID, false), expected)
        },
      },
      async apply() {
        // The Git trees and checkpoint bytes are verified. Only the real copy
        // transaction can admit this boundary and its current execution owner.
        forkedSession = await fork?.()
        return undefined
      },
    })
    const skippedFileDetails: SessionRewindSkippedFile[] = revertedSkippedDetails
      .map(({ filePath, reason }) => ({
        path: formatRewindDisplayPath(filePath, plan.mixed, worktree),
        reason,
      }))
      .sort((a, b) => a.path.localeCompare(b.path))
    return {
      applied: revertedFiles.length > 0,
      skippedFiles: skippedFileDetails.map((entry) => entry.path),
      skippedFileDetails,
      forkedSession,
    }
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
): Promise<SessionRewindPlan & { applied: boolean; skippedFiles: string[]; skippedFileDetails: SessionRewindSkippedFile[] }> {
  const plan = await preview(sessionID, targetMessageID)
  const outcome = await applyRewindPlan(plan, plan.previewToken)
  const coverageIncomplete = plan.coverageIncomplete || outcome.skippedFileDetails.some((entry) => entry.reason === "backup_incomplete")
  return {
    ...plan,
    coverageIncomplete,
    completeness: coverageIncomplete || outcome.skippedFiles.length ? "partial" : plan.completeness,
    applied: outcome.applied,
    skippedFiles: outcome.skippedFiles,
    skippedFileDetails: outcome.skippedFileDetails,
  }
}

async function rewindAndFork(input: {
  sessionID: string
  targetMessageID: string
  applyFiles?: boolean
  forkConversation?: boolean
  expectedPreviewToken?: string
}) {
  const { sessionID, targetMessageID, applyFiles, forkConversation, expectedPreviewToken } = input
  const plan = await planRewind(sessionID, targetMessageID, !applyFiles)
  let outcome: {
    applied: boolean
    skippedFiles: string[]
    skippedFileDetails: SessionRewindSkippedFile[]
    forkedSession?: Session.Info
  } = {
    applied: false,
    skippedFiles: plan.skippedFiles,
    skippedFileDetails: plan.skippedFileDetails,
  }
  if (applyFiles || forkConversation) {
    const expected = verifyPreview(plan, expectedPreviewToken)
    const fork = () => Session.fork({ sessionID, throughMessageID: targetMessageID })
    if (applyFiles) outcome = await applyRewindPlan(plan, expected, forkConversation ? fork : undefined)
    else outcome.forkedSession = await fork()
  }
  const { applied, skippedFiles, skippedFileDetails, forkedSession } = outcome
  const coverageIncomplete = plan.coverageIncomplete || skippedFileDetails.some((entry) => entry.reason === "backup_incomplete")
  return {
    previewToken: plan.previewToken,
    completeness: coverageIncomplete || skippedFiles.length ? "partial" : plan.completeness,
    ...(coverageIncomplete ? { coverageIncomplete: true } : {}),
    evictedCount: plan.evictedCount,
    sessionID: plan.sessionID,
    targetMessageID: plan.targetMessageID,
    messagesAfterTarget: plan.messagesAfterTarget,
    patchCount: plan.patchCount,
    checkpointCount: plan.checkpointCount,
    affectedFiles: plan.affectedFiles,
    ...(plan.affectedFileOperations.length ? { affectedFileOperations: plan.affectedFileOperations } : {}),
    ...(skippedFiles.length ? { skippedFiles } : {}),
    ...(skippedFileDetails.length ? { skippedFileDetails } : {}),
    ...(plan.uncheckpointedFiles.length ? { uncheckpointedFiles: plan.uncheckpointedFiles } : {}),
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
