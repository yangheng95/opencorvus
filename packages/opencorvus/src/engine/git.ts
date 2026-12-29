import { currentProjectDirectory } from "@/project/instance-context"
import { Database, and, asc, eq, lt, not } from "@/storage/db"
import { NamedError } from "@opencorvus-ai/util/error"
import { canonicalJSONValue } from "@/util/canonical-digest"
import z from "zod"
import { EngineGitProcess } from "./git-process"
import { type TaskRow } from "./store"
import { taskRootIngressDispositionInTransaction } from "./task-root-ingress-disposition"
import {
  EngineGitCheckpointOutcomeTable,
  EngineGitCheckpointRequestTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
} from "./engine.sql"
import { Identifier } from "@/id/id"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import {
  isTaskStoppingInTransaction,
  latestTaskIngressInTransaction,
  taskIngressWithoutDisposition,
  taskStopBoundaryInTransaction,
  taskStopCoversIngress,
} from "./task-stop-fence"
import fs from "node:fs/promises"
import path from "node:path"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { readTaskProcessBinding, TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL } from "./task-execution-capsule-binding"
import { taskRootDirectory } from "./task-directory"
import { executionCapsuleSourceTreeDigest } from "@/execution-capsule/tree-digest"
import { captureProjectMetadataRollback, ensureGitProjectMetadata } from "./git-project-metadata"
import { type RepositoryCheckpoint, type FrozenRepositoryRecord, withRepositoryTreeLock } from "./repository-tree"
import {
  checkpointOutcome,
  recoverPhysicalCheckpoint,
  message,
  baselineRepositories,
  baselineUninitializedRepositories,
  assertRepositoryAuthorities,
  checkpointRepositoryTree,
  executionEpoch,
  baselineKey,
  resultKey,
  dict,
  clip,
  log,
  baseline,
} from "./git-repository-checkpoint"

export { ensureGitProjectMetadata } from "./git-project-metadata"

// A newer ingress without a settled decision must never inherit a previous result.
function currentDecision(task: TaskRow) {
  return Database.use(db => {
    const ingress = latestTaskIngressInTransaction(db, task.id)
    if (!ingress) return
    const disposition = taskRootIngressDispositionInTransaction(db, { taskID: task.id, ingressID: ingress.id })
    if (disposition?.disposition === "resolved") return disposition.decision_occurrence.assistant_message_id
  })
}

function checkpointRequestID(taskID: string, operationKey: string) {
  return Identifier.deterministic("artifact", `git-checkpoint\0${taskID}\0${operationKey}`)
}

// Follow-ups retain their epoch. Only a strictly earlier settled ingress can
// release the creation check for this input, even if later inputs are queued.
function isFirstExecution(taskID: string, ingressID?: string) {
  if (ingressID === undefined) return executionEpoch(taskID) <= 1
  return Database.readSnapshot((db) => {
    const ingress = EngineTaskRootIngressTable
    const current = latestTaskIngressInTransaction(db, taskID, eq(ingress.id, ingressID))
    if (!current) return true
    if (current.epoch > 1) return false
    const settled = latestTaskIngressInTransaction(
      db,
      taskID,
      and(
        eq(ingress.execution_epoch, current.epoch),
        lt(ingress.sequence, current.sequence),
        not(taskIngressWithoutDisposition()),
      ),
    )
    return !settled
  })
}

function baselineTaskCancelledInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  const taskRow = db
    .select({ id: EngineTaskTable.id, time_archived: EngineTaskTable.time_archived })
    .from(EngineTaskTable)
    .where(eq(EngineTaskTable.id, taskID))
    .get()
  if (!taskRow || taskRow.time_archived !== null) return true
  const deleted = db
    .select({ id: ProtocolEventTable.id })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.aggregate_id, taskID),
        eq(ProtocolEventTable.type, "task.deleted"),
      ),
    )
    .get()
  if (deleted) return true
  if (isTaskStoppingInTransaction(db, taskID)) return true
  const stop = taskStopBoundaryInTransaction(db, taskID)
  if (!stop) return true
  const latest = latestTaskIngressInTransaction(db, taskID)
  if (latest && taskStopCoversIngress(stop, { executionEpoch: latest.epoch, sequence: latest.sequence })) return true
  return false
}

export const GitCheckpointInputConflictError = NamedError.create(
  "GitCheckpointInputConflictError",
  z
    .object({
      requestID: z.string(),
      taskID: z.string(),
      stage: z.string(),
      operationKey: z.string(),
      message: z.string(),
    })
    .strict(),
)

function beginCheckpointRequest(input: {
  taskID: string
  stage: "baseline" | "result" | "acceptance_round"
  operationKey: string
  effectInput: Record<string, unknown>
  admission?: (db: Database.TxOrDb) => void
  shouldCancel?: (db: Database.TxOrDb) => boolean
}) {
  return Database.immediateTransaction((db) => {
    const id = checkpointRequestID(input.taskID, input.operationKey)
    const existing = db
      .select()
      .from(EngineGitCheckpointRequestTable)
      .where(eq(EngineGitCheckpointRequestTable.id, id))
      .get()
    if (existing) {
      if (
        existing.task_id !== input.taskID ||
        existing.stage !== input.stage ||
        existing.operation_key !== input.operationKey ||
        JSON.stringify(canonicalJSONValue(existing.input)) !== JSON.stringify(canonicalJSONValue(input.effectInput))
      ) {
        throw new GitCheckpointInputConflictError({
          requestID: id,
          taskID: input.taskID,
          stage: input.stage,
          operationKey: input.operationKey,
          message: `Git checkpoint request ${id} (${input.operationKey}) replay changed its exact input`,
        })
      }
      const outcome = db
        .select()
        .from(EngineGitCheckpointOutcomeTable)
        .where(eq(EngineGitCheckpointOutcomeTable.request_id, id))
        .get()
      if (outcome) return { request: existing, outcome: outcome.result, cancelled: false as const }
      throw new GitCheckpointOutcomeUnknownError(existing)
    }
    if (input.shouldCancel?.(db)) {
      return { request: undefined, outcome: undefined, cancelled: true as const }
    }
    input.admission?.(db)
    const request = {
      id,
      task_id: input.taskID,
      stage: input.stage,
      operation_key: input.operationKey,
      input: input.effectInput,
      time_created: Date.now(),
    }
    db.insert(EngineGitCheckpointRequestTable).values(request).run()
    return { request, outcome: undefined, cancelled: false as const }
  })
}

async function admitCheckpoint(task: TaskRow, input: Parameters<typeof beginCheckpointRequest>[0]) {
  try {
    return beginCheckpointRequest(input)
  } catch (error) {
    if (!(error instanceof GitCheckpointOutcomeUnknownError)) throw error
    const { request } = error
    const outcome = await ProcessSupervisor.withTaskCheckpointLease(task.id, () =>
      withRepositoryTreeLock(async lease => {
        const settled = checkpointOutcome(task.id, input.operationKey)
        if (settled) return settled
        const result = await recoverPhysicalCheckpoint(task, request)
        if (result) {
          lease.assertOwned()
          return EngineGit.reconcileCheckpoint({ requestID: request.id, result })
        }
        // Holding both the Task checkpoint lease and the repository tree lock
        // proves no prior baseline writer is still alive. If no physical anchor
        // was published before interruption, this baseline request can never be
        // retroactively completed; settle it explicitly as baseline_unavailable
        // rather than throwing unknown outcome on every subsequent wake.
        if (request.stage === "baseline") {
          lease.assertOwned()
          return EngineGit.reconcileCheckpoint({
            requestID: request.id,
            result: {
              error: `Git baseline checkpoint ${request.id} was interrupted before publishing a repository anchor`,
              disposition: "baseline_unavailable",
              unrecoverable: true,
              time: Date.now(),
            },
          })
        }
        throw error
      }))
    return { request, outcome, cancelled: false as const }
  }
}

function settleCheckpointRequest(requestID: string, result: Record<string, unknown>) {
  Database.immediateTransaction((db) => {
    const existing = db
      .select()
      .from(EngineGitCheckpointOutcomeTable)
      .where(eq(EngineGitCheckpointOutcomeTable.request_id, requestID))
      .get()
    if (existing) {
      if (JSON.stringify(existing.result) !== JSON.stringify(result)) {
        throw new Error(`Git checkpoint request ${requestID} replay changed its outcome`)
      }
      return
    }
    db.insert(EngineGitCheckpointOutcomeTable).values({ request_id: requestID, result, time_created: Date.now() }).run()
  })
}

type CheckpointOutcomePersistenceHook = (input: {
  requestID: string
  result: Record<string, unknown>
}) => void | Promise<void>

let checkpointOutcomePersistenceHookForTest: CheckpointOutcomePersistenceHook | undefined

async function persistProducedCheckpointOutcome(requestID: string, result: Record<string, unknown>) {
  await checkpointOutcomePersistenceHookForTest?.({ requestID, result })
  settleCheckpointRequest(requestID, result)
}

class GitCheckpointOutcomeUnknownError extends Error {
  constructor(readonly request: typeof EngineGitCheckpointRequestTable.$inferSelect) {
    super(`Git checkpoint ${request.id} has an unknown outcome and requires repository reconciliation`)
    this.name = "GitCheckpointOutcomeUnknownError"
  }
}

async function commit(input: { task: TaskRow; mode: "baseline" | "result"; requestID: string }) {
  const msg = message(input.task, input.mode)
  return checkpointWithGitMaintenance({
    taskID: input.task.id,
    checkpointStage: input.mode,
    requestID: input.requestID,
    declaredFiles: retainedDeclaredFiles(input.task.id),
    root: taskRootDirectory(input.task),
    subject: msg.subject,
    body: msg.body,
    allowEmptyRoot: false,
    expectedRepositories: input.mode === "result" ? baselineRepositories(input.task) : undefined,
    expectedUninitialized: input.mode === "result" ? baselineUninitializedRepositories(input.task) : undefined,
  })
}

type CheckpointMaintenanceInput = {
  taskID: string
  checkpointStage: "baseline" | "result" | "acceptance_round"
  requestID: string
  root: string
  subject: string
  body: string
  allowEmptyRoot: boolean
  declaredFiles?: string[]
  expectedRepositories?: FrozenRepositoryRecord[]
  expectedUninitialized?: RepositoryCheckpoint[]
  onActive?: () => void
}

async function checkpointWithGitMaintenanceOperation(input: CheckpointMaintenanceInput) {
  try {
    return await ProcessSupervisor.withTaskCheckpointLease(input.taskID, () =>
      withRepositoryTreeLock(async (gitLease, registerFinalizedTransaction) => {
        input.onActive?.()
        if (input.expectedRepositories) await assertRepositoryAuthorities(input.root, input.expectedRepositories)
        if (input.expectedRepositories) {
          return checkpointRepositoryTree({ ...input, gitLease, registerFinalizedTransaction })
        }
        const restoreOriginalProjectMetadata = await captureProjectMetadataRollback(input.root)
        try {
          await ensureGitProjectMetadata(input.root)
          const result = await checkpointRepositoryTree({
            ...input,
            gitLease,
            registerFinalizedTransaction: (transaction) =>
              registerFinalizedTransaction({
                rollback: async () => [...(await transaction.rollback()), ...(await restoreOriginalProjectMetadata())],
                cleanup: transaction.cleanup,
              }),
          })
          if (!("error" in result)) return result
          const maintenanceErrors = await restoreOriginalProjectMetadata()
          const priorRecovery = "recovery" in result ? result.recovery : undefined
          const errors = [...(priorRecovery?.errors ?? []), ...maintenanceErrors]
          return {
            error:
              maintenanceErrors.length > 0
                ? `${result.error} Maintenance recovery failed: ${maintenanceErrors.join("; ")}`
                : result.error,
            recovery: {
              ...(priorRecovery ?? {}),
              restored: (priorRecovery?.restored ?? true) && maintenanceErrors.length === 0,
              errors,
            },
          }
        } catch (error) {
          const maintenanceErrors = await restoreOriginalProjectMetadata()
          return {
            error: `Repository-tree checkpoint maintenance failed: ${String(error)}${
              maintenanceErrors.length > 0 ? ` Recovery failed: ${maintenanceErrors.join("; ")}` : ""
            }`,
            recovery: { restored: maintenanceErrors.length === 0, errors: maintenanceErrors },
          }
        }
      }),
    )
  } catch (error) {
    return { error: `Repository-tree checkpoint preflight failed: ${String(error)}` }
  }
}

async function checkpointWithGitMaintenance(input: CheckpointMaintenanceInput) {
  const started = performance.now()
  let activeStarted: number | undefined
  const traced = await EngineGitProcess.withCommandTrace(() =>
    checkpointWithGitMaintenanceOperation({
      ...input,
      onActive: () => {
        activeStarted ??= performance.now()
      },
    }),
  )
  const completed = performance.now()
  const commandCounts = Object.fromEntries(
    [...new Set(traced.commands)]
      .toSorted()
      .map((command) => [command, traced.commands.filter((candidate) => candidate === command).length]),
  )
  const repositories =
    "repositories" in traced.value && Array.isArray(traced.value.repositories)
      ? (traced.value.repositories as RepositoryCheckpoint[])
      : []
  const repositoryReceipts = repositories.flatMap((repository) => (repository.receipt ? [repository.receipt] : []))
  return {
    ...traced.value,
    checkpoint_receipt: {
      task_id: input.taskID,
      checkpoint_stage: input.checkpointStage,
      repository_count: repositories.length,
      snapshot_path_count: repositoryReceipts.reduce((total, receipt) => total + receipt.snapshot_path_count, 0),
      regular_file_count: repositoryReceipts.reduce((total, receipt) => total + receipt.regular_file_count, 0),
      symlink_count: repositoryReceipts.reduce((total, receipt) => total + receipt.symlink_count, 0),
      gitlink_count: repositoryReceipts.reduce((total, receipt) => total + receipt.gitlink_count, 0),
      missing_path_count: repositoryReceipts.reduce((total, receipt) => total + receipt.missing_path_count, 0),
      raw_blob_count: repositoryReceipts.reduce((total, receipt) => total + receipt.raw_blob_count, 0),
      raw_byte_count: repositoryReceipts.reduce((total, receipt) => total + receipt.raw_byte_count, 0),
      blob_import_process_count: traced.commands.filter((command) => command === "fast-import").length,
      index_import_process_count: traced.commands.filter((command) => command === "update-index").length,
      checkpoint_git_process_launch_count: traced.commands.length,
      object_formats: [
        ...new Set(
          repositories.flatMap((repository) =>
            repository.authority?.object_format ? [repository.authority.object_format] : [],
          ),
        ),
      ].toSorted(),
      queue_wait_ms: (activeStarted ?? completed) - started,
      active_checkpoint_ms: completed - (activeStarted ?? started),
      outcome: "error" in traced.value ? ("error" as const) : ("success" as const),
      error_stage: "error" in traced.value ? ("checkpoint" as const) : undefined,
      command_counts: commandCounts,
    },
  }
}

function projectGitTask(task: TaskRow, finalMessageID = currentDecision(task)): TaskRow {
  const epoch = executionEpoch(task.id)
  const baselineValue = checkpointOutcome(task.id, baselineKey(task.id, epoch))
  const operationKey = finalMessageID && resultKey(finalMessageID)
  const resultValue = operationKey ? checkpointOutcome(task.id, operationKey) : undefined
  const history = Database.use((db) =>
    db
      .select({ key: EngineGitCheckpointRequestTable.operation_key, result: EngineGitCheckpointOutcomeTable.result })
      .from(EngineGitCheckpointRequestTable)
      .innerJoin(
        EngineGitCheckpointOutcomeTable,
        eq(EngineGitCheckpointOutcomeTable.request_id, EngineGitCheckpointRequestTable.id),
      )
      .where(
        and(eq(EngineGitCheckpointRequestTable.task_id, task.id), eq(EngineGitCheckpointRequestTable.stage, "result")),
      )
      .orderBy(asc(EngineGitCheckpointRequestTable.time_created))
      .all()
      .filter(row => row.key !== operationKey && !("error" in row.result))
      .map(row => row.result),
  )
  const metadata = structuredClone(dict(task.metadata))
  metadata.git = {
    ...(baselineValue && !("error" in baselineValue) ? { branch: baselineValue.branch, baseline: baselineValue } : {}),
    ...(resultValue ? { result: resultValue } : {}),
    ...(resultValue && !("error" in resultValue) ? { branch: resultValue.branch } : {}),
    ...(history.length ? { result_history: history } : {}),
  }
  return { ...task, metadata }
}

/**
 * P0-C.1 — anchor each acceptance picky-loop iteration in git.
 *
 * Acceptance can make bounded final repairs, and each picky-loop iteration needs
 * a git anchor. Rejected rounds identify the exact merged state that acceptance
 * reviewed or repaired; accepted rounds anchor the final state before publishing. Without
 * this helper the loop has no per-round LKG (Last Known Good) anchor and no
 * historical record of which round produced which verdict.
 *
 * Retains a private commit-object anchor even when acceptance made no code
 * edits; the user branch and index remain their own authorities. Best-effort: any
 * git failure is logged and reported back, never thrown, so a broken
 * commit never blocks the surrounding acceptance-evidence publication.
 */
async function commitAcceptanceRound(input: {
  task: TaskRow
  iteration: number
  /** Caller passes the rejection_details length (or 0 for accepted) so this
   *  helper does not need to import the full AcceptanceVerdict type. */
  verdict: { verdict: string; summary?: string; rejection_count?: number }
  declaredChangedFiles?: string[]
}): Promise<{ commit?: string; mode: "created_commit" | "skipped"; error?: string }> {
  const cwd = currentProjectDirectory()
  const issues = input.verdict.rejection_count ?? 0
  const subjectLine = clip(`acceptance round ${input.iteration} | verdict=${input.verdict.verdict} | issues=${issues}`)
  const declaredFiles = await declaredFilesPresentInWorktree(input.declaredChangedFiles ?? [], cwd)
  const operationKey = `acceptance_round:${executionEpoch(input.task.id)}:${input.iteration}`
  const admitted = await admitCheckpoint(input.task, {
    taskID: input.task.id,
    stage: "acceptance_round",
    operationKey,
    effectInput: {
      root: cwd,
      subject: subjectLine,
      body: (input.verdict.summary ?? "").trim(),
      allowEmptyRoot: true,
      declaredFiles,
    },
  })
  if (admitted.cancelled || !admitted.request) {
    return { mode: "skipped", error: "Git acceptance checkpoint cancelled" }
  }
  if (admitted.outcome) {
    return "error" in admitted.outcome
      ? { mode: "skipped", error: String(admitted.outcome.error) }
      : {
          mode: "created_commit",
          commit: typeof admitted.outcome.commit === "string" ? admitted.outcome.commit : undefined,
        }
  }
  log.info("commitAcceptanceRound: repository-tree checkpoint start", { cwd })
  const result = await checkpointWithGitMaintenance({
    taskID: input.task.id,
    checkpointStage: "acceptance_round",
    requestID: admitted.request.id,
    root: cwd,
    subject: subjectLine,
    body: (input.verdict.summary ?? "").trim(),
    allowEmptyRoot: true,
    declaredFiles: [...new Set([...retainedDeclaredFiles(input.task.id), ...declaredFiles])],
    expectedRepositories: baselineRepositories(input.task),
    expectedUninitialized: baselineUninitializedRepositories(input.task),
  })
  log.info("commitAcceptanceRound: repository-tree checkpoint done", {
    error: "error" in result ? result.error : undefined,
    commit: "commit" in result ? result.commit : undefined,
  })
  if ("error" in result) {
    await persistProducedCheckpointOutcome(admitted.request.id, result)
    return { mode: "skipped", error: result.error }
  }
  await persistProducedCheckpointOutcome(admitted.request.id, result)
  return { mode: "created_commit", commit: result.commit }
}

/** Derive previously retained explicit paths from the same immutable effects. */
function retainedDeclaredFiles(taskID: string): string[] {
  const prefix = `acceptance_round:${executionEpoch(taskID)}:`
  return Database.use((db) => {
    const rounds = db
      .select({
        operation: EngineGitCheckpointRequestTable.operation_key,
        input: EngineGitCheckpointRequestTable.input,
        outcome: EngineGitCheckpointOutcomeTable.result,
      })
      .from(EngineGitCheckpointRequestTable)
      .innerJoin(
        EngineGitCheckpointOutcomeTable,
        eq(EngineGitCheckpointOutcomeTable.request_id, EngineGitCheckpointRequestTable.id),
      )
      .where(
        and(
          eq(EngineGitCheckpointRequestTable.task_id, taskID),
          eq(EngineGitCheckpointRequestTable.stage, "acceptance_round"),
        ),
      )
      .all()
    return [
      ...new Set(
        rounds.flatMap((round) => {
          if (!round.operation.startsWith(prefix) || "error" in round.outcome) return []
          const declared = round.input.declaredFiles
          if (declared === undefined) return []
          if (!Array.isArray(declared) || declared.some((file) => typeof file !== "string"))
            throw new Error(`Task ${taskID} has invalid retained checkpoint file declarations`)
          return declared as string[]
        }),
      ),
    ]
  })
}

async function declaredFilesPresentInWorktree(files: string[], cwd: string) {
  const unique = new Set<string>()
  for (const file of files) {
    const normalized = normalizeAcceptancePath(file)
    if (!normalized) continue
    const absolute = path.join(cwd, normalized)
    try {
      const stat = await fs.stat(absolute)
      if (stat.isFile()) unique.add(normalized)
    } catch {
      // Missing declared files remain visible to artifact export instead of
      // being synthesized into the commit.
    }
  }
  return [...unique]
}

function normalizeAcceptancePath(file: string) {
  const trimmed = file.trim()
  if (!trimmed || path.isAbsolute(trimmed)) return undefined
  const normalized = path.normalize(trimmed).replaceAll("\\", "/")
  if (!normalized || normalized === "." || normalized.startsWith("../") || normalized === "..") return undefined
  const parts = normalized.split("/")
  if (parts.includes(".git") || parts.includes(".opencorvus")) return undefined
  return normalized
}

// Stash the outer-scope function references so the namespace re-exports
// below don't shadow themselves into an infinite recursion. `export const
// commitAcceptanceRound = (...) => commitAcceptanceRound(...)` inside `namespace
// EngineGit` makes the arrow body's `commitAcceptanceRound` resolve to the
// namespace member itself (TypeScript namespace shadowing), so each call
// dispatched through `EngineGit.commitAcceptanceRound` recursed into itself
// until the stack overflowed — observed as the post-acceptance CPU-spin hang
// in tools.ts:2851 (verdict recorded → no `ensureGitignore start` log).
const _commitAcceptanceRound = commitAcceptanceRound

export namespace EngineGit {
  /** Read-only public projection of the sole immutable checkpoint facts. */
  export function project(task: TaskRow, finalMessageID = currentDecision(task)) {
    return projectGitTask(task, finalMessageID)
  }

  export const commitAcceptanceRound = (input: Parameters<typeof _commitAcceptanceRound>[0]) =>
    _commitAcceptanceRound(input)

  /** Append an outcome obtained from an authoritative repository query or an
   * explicit operator reconciliation. Ordinary execution never guesses an
   * unreceipted Git effect and never replays it under a new activity identity. */
  export function reconcileCheckpoint(input: { requestID: string; result: Record<string, unknown> }) {
    const request = Database.use((db) =>
      db
        .select({ id: EngineGitCheckpointRequestTable.id })
        .from(EngineGitCheckpointRequestTable)
        .where(eq(EngineGitCheckpointRequestTable.id, input.requestID))
        .get(),
    )
    if (!request) throw new Error(`Git checkpoint request not found: ${input.requestID}`)
    settleCheckpointRequest(input.requestID, input.result)
    return input.result
  }

  export function setCheckpointOutcomePersistenceHookForTest(hook: CheckpointOutcomePersistenceHook) {
    if (checkpointOutcomePersistenceHookForTest)
      throw new Error("Git checkpoint outcome persistence hook is already installed")
    checkpointOutcomePersistenceHookForTest = hook
    return {
      [Symbol.dispose]() {
        checkpointOutcomePersistenceHookForTest = undefined
      },
    }
  }

  export async function prepare(
    task: TaskRow,
    admission?: Readonly<{ executionEpoch: number; effect: (db: Database.TxOrDb) => void }>,
    options?: Readonly<{ signal?: AbortSignal; ingressID?: string }>,
  ) {
    const signal = options?.signal
    if (signal?.aborted) {
      return { task: projectGitTask(task), cancelled: true as const }
    }
    const persistedBaseline = baseline(task)
    if (persistedBaseline) {
      return "error" in persistedBaseline
        ? { task: projectGitTask(task), error: String(persistedBaseline.error) }
        : { task: projectGitTask(task) }
    }
    const processBinding = readTaskProcessBinding(task.id)
    const initialTreeSHA256 =
      processBinding.protocol === TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL
        ? processBinding.workspace.initial_tree_sha256
        : processBinding.initial_tree_sha256
    const operationKey = baselineKey(task.id, admission?.executionEpoch)
    const request = Database.use(db => db.select({ input: EngineGitCheckpointRequestTable.input })
      .from(EngineGitCheckpointRequestTable)
      .where(eq(EngineGitCheckpointRequestTable.id, checkpointRequestID(task.id, operationKey))).get())
    if (!request && (signal?.aborted || Database.use((db) => baselineTaskCancelledInTransaction(db, task.id)))) {
      return { task: projectGitTask(task), cancelled: true as const }
    }
    // Re-entry must verify the already admitted snapshot. Later workspace
    // edits cannot redefine its input or turn it into a new creation check.
    // A peer checkpoint can create the project runtime directory or update
    // metadata while we scan. Finish the protected read before admission,
    // which takes the task lease before the repository lease during recovery.
    const executionBaselineTreeSHA256 = request
      ? request.input.executionBaselineTreeSHA256
      : await withRepositoryTreeLock(async () => {
          if (signal?.aborted || Database.use((db) => baselineTaskCancelledInTransaction(db, task.id))) {
            return undefined
          }
          return executionCapsuleSourceTreeDigest(taskRootDirectory(task))
        })
    if (executionBaselineTreeSHA256 === undefined || signal?.aborted) {
      return { task: projectGitTask(task), cancelled: true as const }
    }
    if (typeof executionBaselineTreeSHA256 !== "string") throw new Error(`Invalid baseline request for ${task.id}`)
    if (
      !request &&
      executionBaselineTreeSHA256 !== initialTreeSHA256 &&
      isFirstExecution(task.id, options?.ingressID)
    ) {
      const summary = `Task ${task.id} workspace changed between creation and first execution`
      return {
        task,
        error: summary,
        terminalFailure: {
          code: "IMMUTABLE_CREATION_WORKSPACE_MISMATCH" as const,
          initialTreeSHA256,
          executionTreeSHA256: executionBaselineTreeSHA256,
        },
      }
    }
    let admitted: Awaited<ReturnType<typeof admitCheckpoint>>
    try {
      admitted = await admitCheckpoint(task, {
        taskID: task.id,
        stage: "baseline",
        operationKey,
        effectInput: { root: taskRootDirectory(task), initialTreeSHA256, executionBaselineTreeSHA256 },
        admission: admission?.effect,
        shouldCancel: (db) => Boolean(signal?.aborted) || baselineTaskCancelledInTransaction(db, task.id),
      })
    } catch (error) {
      if (error instanceof GitCheckpointOutcomeUnknownError) return { task: projectGitTask(task), error: error.message }
      throw error
    }
    if (admitted.cancelled || !admitted.request) {
      return { task: projectGitTask(task), cancelled: true as const }
    }
    if (admitted.outcome) {
      return "error" in admitted.outcome
        ? { task: projectGitTask(task), error: String(admitted.outcome.error) }
        : { task: projectGitTask(task) }
    }
    const next = await commit({
      task,
      mode: "baseline",
      requestID: admitted.request.id,
    })
    if ("error" in next) {
      const summary = `Failed to capture the startup git checkpoint: ${next.error}`
      await persistProducedCheckpointOutcome(admitted.request.id, next)
      return { task: projectGitTask(task), error: summary }
    }

    const branch = next.ref === "HEAD" ? undefined : next.ref.replace(/^refs\/heads\//, "")
    const snapshot = next.tree
    const time = Date.now()
    await persistProducedCheckpointOutcome(admitted.request.id, {
      mode: next.mode,
      checkpoint_ref: next.checkpoint_ref,
      branch,
      commit: next.commit,
      message: next.message,
      head_before: next.head_before,
      repositories: "repositories" in next ? next.repositories : undefined,
      checkpoint_receipt: next.checkpoint_receipt,
      snapshot,
      workspace_tree_sha256: executionBaselineTreeSHA256,
      dirty: next.dirty,
      time,
    })
    return { task: projectGitTask(task) }
  }

  export function hasBaseline(taskID: string): boolean {
    const persisted = checkpointOutcome(taskID, baselineKey(taskID))
    return persisted !== undefined && !("error" in persisted)
  }

  export function resultCheckpoint(task: TaskRow, finalMessageID = currentDecision(task)) {
    return finalMessageID ? checkpointOutcome(task.id, resultKey(finalMessageID)) : undefined
  }

  export async function captureCheckpoint(
    task: TaskRow,
    { finalMessageID }: Readonly<{ finalMessageID: string }>,
  ) {
    const operationKey = resultKey(finalMessageID)
    const persistedResult = checkpointOutcome(task.id, operationKey)
    if (persistedResult) {
      return "error" in persistedResult
        ? { task: projectGitTask(task, finalMessageID), error: String(persistedResult.error) }
        : { task: projectGitTask(task, finalMessageID) }
    }
    let admitted: Awaited<ReturnType<typeof admitCheckpoint>>
    try {
      admitted = await admitCheckpoint(task, {
        taskID: task.id,
        stage: "result",
        operationKey,
        effectInput: {
          root: taskRootDirectory(task),
          baselineRequest: checkpointRequestID(task.id, baselineKey(task.id)),
        },
      })
    } catch (error) {
      if (error instanceof GitCheckpointOutcomeUnknownError) return { task: projectGitTask(task, finalMessageID), error: error.message }
      throw error
    }
    if (admitted.cancelled || !admitted.request) {
      return { task: projectGitTask(task, finalMessageID) }
    }
    if (admitted.outcome) {
      return "error" in admitted.outcome
        ? { task: projectGitTask(task, finalMessageID), error: String(admitted.outcome.error) }
        : { task: projectGitTask(task, finalMessageID) }
    }
    const next = await commit({
      task,
      mode: "result",
      requestID: admitted.request.id,
    })
    if ("error" in next) {
      const summary = `Failed to capture the workspace git checkpoint: ${next.error}`
      await persistProducedCheckpointOutcome(admitted.request.id, next)
      return { task: projectGitTask(task, finalMessageID), error: summary }
    }

    const branch = next.ref === "HEAD" ? undefined : next.ref.replace(/^refs\/heads\//, "")
    const time = Date.now()
    await persistProducedCheckpointOutcome(admitted.request.id, {
      mode: next.mode,
      checkpoint_ref: next.checkpoint_ref,
      branch,
      commit: next.commit,
      message: next.message,
      head_before: next.head_before,
      repositories: "repositories" in next ? next.repositories : undefined,
      checkpoint_receipt: next.checkpoint_receipt,
      dirty: next.dirty,
      time,
    })
    return { task: projectGitTask(task, finalMessageID) }
  }
}
