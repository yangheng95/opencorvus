import { withTaskArtifactPublication } from "@/task-artifact/store"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { PromptProfile } from "@/agent/prompt-profile"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { ExpertSquadIDSchema } from "@/expert-squad/id"
import { ExpertSquadInstallLock } from "@/expert-squad/install-lock"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { Config } from "@/config/config"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { EffectiveConfig } from "@/config/effective"
import { discoverChecks } from "@/acceptance/checks/discovery"
import { CapabilityRules } from "@/capability/rules"
import { ensureGitProjectMetadata } from "@/engine/git-project-metadata"
import { Instance } from "@/project/instance"
import type { InstanceInit } from "@/project/instance-context"
import { Project } from "@/project/project"
import {
  ExecutionDirectoryNotGitError,
  ExecutionDirectoryProjectConflictError,
} from "@/project/project-contracts"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { TaskGlobalProjectBindingError } from "@/engine/task-project-error"
import { Worktree } from "@/worktree"
import { Session } from "@/session"
import { Database, isSqliteUniqueConstraintError } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { TaskExpectedPackageDigestConflictError } from "@/engine/task-package-revision-binding"
import {
  configuredTaskProcessMode,
  prepareTaskProcessBinding,
  type TaskProcessBindingPayload,
} from "@/engine/task-execution-capsule-binding"
import { TaskCreationResolutionSeedSchema } from "@/engine/task-creation-facts"
import { CreateTaskInput } from "@/engine/model"
import { budgetRow, deriveTitle } from "@/engine/helpers"
import { requestTaskControlScanInBackground } from "@/engine/task-root-ingress-delivery"
import { persistTask } from "@/engine/pipeline"
import {
  assertNoCallerSuppliedTaskCreatorMetadata,
  assertMissionTaskCreationOpenedOccurrence,
  assertMissionTaskCreationOpenedOccurrenceInTransaction,
  assertTaskCreatorExpertSquadAuthority,
  TaskCreator,
  TaskCreatorMetadata,
  projectTaskCreatorMetadata,
  resolveTaskCreator,
} from "./task-creator"
import { Identifier } from "@/id/id"
import {
  buildTaskCreationContractFact,
  buildTaskCreationRequestFact,
  assertGlobalTaskChannelClaimAvailable,
  panelTaskCreationCallerInput,
  resolveTaskCreationClaims,
  taskCreationCallerRequest,
  type TaskCreationCallerInput,
  type TaskCreationClaims,
} from "@/engine/task-creation-contract"
import { PersistedTaskCreationCreator } from "@/engine/task-creation-creator"
import { expertSquadPackageRevisionBinding } from "@/engine/expert-squad-package-revision-binding"
import {
  importsFromResolvedCrossTaskArtifactSources,
  prepareCrossTaskArtifactSourceImports,
  resolveCrossTaskArtifactSources,
  type CrossTaskArtifactImporter,
} from "@/engine/cross-task-artifact-import"
import { ExternalChildTaskLineageError } from "./contracts"
import { taskChecks, taskCallerRequestAttachments, materializeApiAttachments } from "./inputs"

type ResolvedTaskCreationAuthority = Awaited<ReturnType<typeof resolveTaskCreator>>

function selectedTaskProfileID(input: z.infer<typeof CreateTaskInput>, snapshot: Config.Info): string {
  const config = Config.mergeOverlay(snapshot, {
    ...(input.model ? { model: input.model } : {}),
    ...(input.variant ? { variant: input.variant } : {}),
    ...(input.promptProfile ? { prompt_profile: { active: input.promptProfile } } : {}),
  })
  return PromptProfile.activeID(config)
}

function assertCurrentMissionTaskCreationAuthority(creator: ResolvedTaskCreationAuthority): void {
  if (creator.actor !== "mission") return
  assertMissionTaskCreationOpenedOccurrence({
    sessionID: creator.sessionID,
    openedOccurrence: creator.openedOccurrence,
  })
}

function persistTaskWithCreatorAuthority(
  creator: ResolvedTaskCreationAuthority,
  input: Parameters<typeof persistTask>[0],
): ReturnType<typeof persistTask> {
  if (creator.actor !== "mission") return persistTask(input)
  return Database.immediateTransaction(() => {
    assertMissionTaskCreationOpenedOccurrenceInTransaction({
      sessionID: creator.sessionID,
      openedOccurrence: creator.openedOccurrence,
    })
    return persistTask(input)
  })
}

function hasCallerSuppliedChildTaskLineage(input: z.infer<typeof CreateTaskInput>) {
  const metadata = input.metadata
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false
  return Object.prototype.hasOwnProperty.call(metadata, "parent_task_id")
}

function assertNoCallerSuppliedChildTaskLineage(input: z.infer<typeof CreateTaskInput>) {
  if (!hasCallerSuppliedChildTaskLineage(input)) return
  throw new ExternalChildTaskLineageError({
    message:
      "metadata.parent_task_id is retired server metadata. Task creation callers must keep repair and continuation work inside the existing Task.",
    source: input.source,
  })
}

function missionTaskTitleInput(input: z.infer<typeof CreateTaskInput>):
  | {
      missionID: string
      sessionID: string
      semanticTitle: string
    }
  | undefined {
  const creator = TaskCreatorMetadata.parse(input.metadata)
  if (creator.actor !== "mission") return undefined
  const semanticTitle = input.title?.trim().replace(/\s+/g, " ")
  if (!semanticTitle) {
    throw new Error(
      "Mission task creation requires title. " +
        "Provide a short semantic title; EngineService formats the Mission ledger prefix.",
    )
  }
  return { missionID: creator.mission.id, sessionID: creator.mission.session_id, semanticTitle }
}

function resolveTaskTitle(input: z.infer<typeof CreateTaskInput>): string {
  const mission = missionTaskTitleInput(input)
  if (mission) return mission.semanticTitle
  return input.title?.trim() || deriveTitle(input.request)
}

async function prepareProject(project?: string) {
  // Note (W2-V32): a previous version auto-ran `Project.initGit` here when
  // `Instance.directory` was not a git repo. That made task creation a
  // hidden side effect that wrote `.git` to disk without user confirmation
  // (rule 7: no fallback). It also cascaded the darwin failure mode: unknown
  // failing project bootstrap on the wrong directory would attempt git init
  // before throwing.
  //
  // We now throw WorktreeNotGitError (NamedError → onError 412) so the
  // overlay can render an explicit "Initialize this directory as a git
  // repository?" prompt and call POST /project/current/init-git on a real
  // user gesture. The error message names the directory so the prompt has
  // context.
  if (!Project.isGitRepo(Instance.directory)) {
    throw new Worktree.NotGitError({
      message: `Directory is not a Git repository (${Instance.directory}). Initialize Git for this project or select a Git repository before creating a task.`,
    })
  }
  // Commit the canonical ignore and binary checkout policies before executor work begins.
  await ensureGitProjectMetadata()
  if (!project) return
  if (project === Instance.project.id) return
  throw new TaskGlobalProjectBindingError({
    projectID: project,
    message: `Task project binding mismatch: active project is ${Instance.project.id}, got ${project}`,
  })
}

let taskExecutionDirectoryInitializer: InstanceInit | undefined

function requireTaskExecutionDirectoryInitializer(): InstanceInit {
  if (!taskExecutionDirectoryInitializer) {
    throw new Error("Task execution directory initializer is not bound by Project bootstrap.")
  }
  return taskExecutionDirectoryInitializer
}

export const TaskExecutionDirectoryInitializerTestHooks = {
  replace(initializer: InstanceInit | undefined): Disposable {
    const prior = taskExecutionDirectoryInitializer
    taskExecutionDirectoryInitializer = initializer
    return {
      [Symbol.dispose]() {
        taskExecutionDirectoryInitializer = prior
      },
    }
  },
}

let beforeTaskPersistForTest:
  | ((input: { taskID: string; creator: ResolvedTaskCreationAuthority }) => void | Promise<void>)
  | undefined
let beforeAcceptedReconciliationForTest: ((taskID: string) => void) | undefined

export const TaskCreationCommitTestHooks = {
  installBeforePersist(
    hook: (input: { taskID: string; creator: ResolvedTaskCreationAuthority }) => void | Promise<void>,
  ): Disposable {
    if (beforeTaskPersistForTest) throw new Error("Task creation pre-persist hook is already installed")
    beforeTaskPersistForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeTaskPersistForTest === hook) beforeTaskPersistForTest = undefined
      },
    }
  },
  installBeforeAcceptedReconciliation(hook: (taskID: string) => void): Disposable {
    if (beforeAcceptedReconciliationForTest) {
      throw new Error("Task creation accepted-reconciliation hook is already installed")
    }
    beforeAcceptedReconciliationForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeAcceptedReconciliationForTest === hook) beforeAcceptedReconciliationForTest = undefined
      },
    }
  },
}

const EMPTY_TASK_CHECK_DISCOVERY: Awaited<ReturnType<typeof discoverChecks>> = {
  build: [],
  test: [],
  lint: [],
  named: {},
}

async function resolveTaskCreationResolution(input: {
  task: z.infer<typeof CreateTaskInput>
  configSnapshot: Config.Info
  scope: "project" | "global"
  projectDirectory?: string
}) {
  const selectedProfileID = selectedTaskProfileID(input.task, input.configSnapshot)
  if (!ExpertSquadIDSchema.safeParse(selectedProfileID).success) {
    throw new PromptProfileResolver.PromptProfileNotFoundError({
      message: `Unknown prompt profile ${JSON.stringify(selectedProfileID)}`,
      profileID: selectedProfileID,
      scope: input.scope,
    })
  }
  const profilePreviewConfig = Config.mergeOverlay(input.configSnapshot, {
    ...(input.task.model ? { model: input.task.model } : {}),
    ...(input.task.variant ? { variant: input.task.variant } : {}),
    prompt_profile: { active: selectedProfileID },
  })
  if (input.scope === "global" || input.task.model || input.task.variant) {
    await validateConfigModelReferences(
      profilePreviewConfig, input.scope === "global" ? "globalTask.configOverlay" : "task.configOverlay",
      input.scope, !!input.task.variant,
    )
  }
  const packageRevision = await ExpertSquadInstallLock.run(selectedProfileID, async (lease) => {
    if (input.scope === "project") {
      await ExpertSquadPackageManager.reconcilePendingPackageMutationUnderLease({
        projectDirectory: input.projectDirectory!,
        id: selectedProfileID,
        lease,
      })
    }
    await PromptProfileResolver.assertProfileSupportsProductPillar({
      ...(input.projectDirectory ? { projectDirectory: input.projectDirectory } : {}),
      profileID: selectedProfileID,
      productPillar: input.task.productPillar,
      config: profilePreviewConfig,
      scope: input.scope,
    })
    const resolved = await PromptProfileResolver.resolveActivePackageRevision({
      ...(input.projectDirectory ? { projectDirectory: input.projectDirectory } : {}),
      ...(input.scope === "global" ? { defaultSkills: [] } : {}),
      config: profilePreviewConfig,
      scope: input.scope,
      reconcileEvolutionMutations: false,
    })
    if (input.task.expectedPackageDigest === undefined || input.task.expectedPackageDigest === resolved.packageDigest) {
      return resolved
    }
    if (resolved.scope !== "built_in") {
      try {
        return await PromptProfileResolver.resolveExternalPackageRevisionSnapshot({
          activeRevision: resolved,
          expectedPackageDigest: input.task.expectedPackageDigest,
        })
      } catch (error) {
        if (error instanceof Error && error.name === "ExternalExpertSquadPackageRevisionUnavailableError") {
          throw new TaskExpectedPackageDigestConflictError({
            message: `Expert squad ${selectedProfileID} resolved package digest ${resolved.packageDigest}, expected ${input.task.expectedPackageDigest}`,
            profileID: selectedProfileID,
            expectedPackageDigest: input.task.expectedPackageDigest,
            actualPackageDigest: resolved.packageDigest,
          })
        }
        throw error
      }
    }
    throw new TaskExpectedPackageDigestConflictError({
      message: `Expert squad ${selectedProfileID} resolved package digest ${resolved.packageDigest}, expected ${input.task.expectedPackageDigest}`,
      profileID: selectedProfileID,
      expectedPackageDigest: input.task.expectedPackageDigest,
      actualPackageDigest: resolved.packageDigest,
    })
  })
  return TaskCreationResolutionSeedSchema.parse({
    protocol: "task-creation-resolution-seed-v1",
    selected_profile_id: selectedProfileID,
    package_revision: packageRevision,
    process_mode: configuredTaskProcessMode(),
    resolved_checks: await taskChecks(
      input.task.checks,
      input.scope === "global" ? EMPTY_TASK_CHECK_DISCOVERY : undefined,
    ),
  })
}

type TaskCreationSeed = {
  taskConfigSnapshot: Config.Info
  taskResolution?: Record<string, unknown> | null
  acceptanceCommit?: (db: Database.TxOrDb, input: { taskID: string; projectID: string; acceptedAt: number }) => void
}

function taskCreatorCreationEnvelope(creator: ResolvedTaskCreationAuthority) {
  return PersistedTaskCreationCreator.parse({
    actor: creator.actor,
    ...(creator.actor === "user"
      ? {}
      : {
          session_id: creator.sessionID,
          ...(creator.messageID ? { message_id: creator.messageID } : {}),
          ...(creator.toolCallID ? { tool_call_id: creator.toolCallID } : {}),
          ...(creator.toolPartID ? { tool_part_id: creator.toolPartID } : {}),
          ...(creator.toolInput ? { tool_input: creator.toolInput } : {}),
        }),
    ...(creator.actor === "mission"
      ? {
          mission_id: creator.missionID,
          opened_occurrence: {
            event_id: creator.openedOccurrence.eventID,
            operation_id: creator.openedOccurrence.operationID,
          },
        }
      : {}),
  })
}

function taskProcessCreationEnvelope(binding: TaskProcessBindingPayload) {
  if (binding.protocol === "task-native-process-binding-v2") {
    return {
      protocol: binding.protocol,
      mode: binding.mode,
      workspace_root: binding.workspace_root,
      package_revision_sha256: binding.package_revision_sha256,
    }
  }
  return {
    protocol: binding.protocol,
    workspace_root: binding.workspace.root,
    package_revision_sha256: binding.package_revision_sha256,
    runtime_descriptor_sha256: binding.runtime_descriptor_sha256,
    runtime_identity_sha256: binding.runtime_identity_sha256,
    network: binding.network,
    resources: binding.resources,
  }
}

function isTaskCreationIdentityCollision(error: unknown): boolean {
  return isSqliteUniqueConstraintError(error)
}

function requestAcceptedTaskReconciliation(taskID: string): string {
  beforeAcceptedReconciliationForTest?.(taskID)
  requestTaskControlScanInBackground(taskID, "task-create-accepted")
  return taskID
}

export function bindTaskExecutionDirectoryInitializer(initializer: InstanceInit): void {
  if (taskExecutionDirectoryInitializer && taskExecutionDirectoryInitializer !== initializer) {
    throw new Error("Task execution directory initializer is already bound to another implementation.")
  }
  taskExecutionDirectoryInitializer = initializer
}

export async function createTask(
  raw: z.input<typeof CreateTaskInput>,
  rawCreator: z.input<typeof TaskCreator>,
  creationSeed?: TaskCreationSeed,
) {
  const creator = await resolveTaskCreator(rawCreator)
  const { input, caller, artifactImporter } = preflightTaskCreation(raw, creator)
  return createTaskInExecutionDirectory(input, caller, creator, artifactImporter, creationSeed)
}

/**
 * Pure creation semantics shared by every Task entry before an owner may
 * reserve an aggregate. The caller supplies an already resolved creator;
 * this function performs no persistence, Project allocation or mutable
 * package/config resolution.
 */
export const TaskArtifactImportAuthorityError = NamedError.create(
  "TaskArtifactImportAuthorityError",
  z.object({
    message: z.string(),
  }),
)

export function preflightTaskCreation(
  raw: z.input<typeof CreateTaskInput>,
  creator: ResolvedTaskCreationAuthority,
  options?: { globalRequestID?: string },
) {
  const parsed = CreateTaskInput.parse(raw)
  assertNoCallerSuppliedChildTaskLineage(parsed)
  assertNoCallerSuppliedTaskCreatorMetadata(parsed.metadata)
  assertTaskCreatorExpertSquadAuthority({ creator, promptProfile: parsed.promptProfile })
  const caller: TaskCreationCallerInput =
    creator.actor !== "user" && creator.toolInput
      ? panelTaskCreationCallerInput(creator.toolInput, taskCallerRequestAttachments(parsed.attachments, "Task creation attachment"))
      : {
          project: parsed.project,
          directory: parsed.directory,
          source: parsed.source,
          productPillar: parsed.productPillar,
          title: parsed.title,
          request: parsed.request,
          attachments: taskCallerRequestAttachments(parsed.attachments, "Task creation attachment"),
          priority: parsed.priority,
          budget: parsed.budget,
          checks: parsed.checks,
          metadata: parsed.metadata,
          model: parsed.model,
          variant: parsed.variant,
          promptProfile: parsed.promptProfile,
          expectedPackageDigest: parsed.expectedPackageDigest,
          artifactSources: parsed.artifactSources,
        }
  const input = CreateTaskInput.parse({
    ...parsed,
    ...(creator.actor === "mission" ? { source: "mission" } : {}),
    metadata: projectTaskCreatorMetadata(parsed.metadata, creator),
  })
  const artifactImporter: CrossTaskArtifactImporter | undefined =
    input.artifactSources && input.artifactSources.length > 0
      ? (() => {
          if (creator.actor !== "mission" || !creator.messageID || !creator.toolCallID) {
            throw new TaskArtifactImportAuthorityError({
              message: "Cross-Task Artifact imports require a real Mission panel_create_task Tool execution",
            })
          }
          return {
            missionID: creator.missionID,
            sessionID: creator.sessionID,
            messageID: creator.messageID,
            toolCallID: creator.toolCallID,
          }
        })()
      : undefined
  if (options?.globalRequestID) {
    assertGlobalTaskChannelClaimAvailable({
      requestID: options.globalRequestID,
      channelBinding: input.channelBinding,
    })
  }
  return { input, caller, artifactImporter }
}

/** Freeze every Global Task semantic that can be decided without creating
 * its carrying Project. The returned package/check/process snapshot is
 * persisted with the allocation and reused by Task acceptance. */
export async function preflightGlobalTaskCreation(input: {
  raw: z.input<typeof CreateTaskInput>
  requestID: string
  configSnapshot: Config.Info
}) {
  const preflight = preflightTaskCreation(input.raw, { actor: "user" }, { globalRequestID: input.requestID })
  const taskResolution = await resolveTaskCreationResolution({
    task: preflight.input,
    configSnapshot: input.configSnapshot,
    scope: "global",
  })
  return { ...preflight, taskResolution }
}

async function createTaskInExecutionDirectory(
  input: z.infer<typeof CreateTaskInput>,
  caller: TaskCreationCallerInput,
  creator: ResolvedTaskCreationAuthority,
  artifactImporter?: CrossTaskArtifactImporter,
  creationSeed?: TaskCreationSeed,
) {
  const creationContext = {
    capabilityProjectDirectory: Instance.project.worktree,
    taskConfigSnapshot: creationSeed?.taskConfigSnapshot ?? (await EffectiveConfig.snapshotCurrent()),
    taskResolution: creationSeed?.taskResolution,
    acceptanceCommit: creationSeed?.acceptanceCommit,
  }
  const directory = Filesystem.resolve(input.directory ?? Instance.directory)
  if (Project.samePath(directory, Instance.directory)) {
    const taskID = await createTaskInner(input, caller, creator, { ...creationContext, artifactImporter })
    return requestAcceptedTaskReconciliation(taskID)
  }

  const projectID = Instance.project.id
  const initializeExecutionDirectory = requireTaskExecutionDirectoryInitializer()
  // Schedule the detached Task-control scan only AFTER Worktree.withSandboxAdmission
  // unwinds its enclosing Git lock lease so background activation never inherits a
  // released lock.
  const taskID = await Worktree.withSandboxAdmission(directory, async (directoryAdmission) => {
    try {
      await Project.registerExecutionDirectory(projectID, directory, directoryAdmission)
    } catch (error) {
      if (ExecutionDirectoryProjectConflictError.isInstance(error as Error)) {
        const conflict = error as InstanceType<typeof ExecutionDirectoryProjectConflictError>
        throw new TaskGlobalProjectBindingError({
          projectID: conflict.data.projectID,
          message: conflict.data.message,
        })
      }
      if (ExecutionDirectoryNotGitError.isInstance(error as Error)) {
        const notGit = error as InstanceType<typeof ExecutionDirectoryNotGitError>
        throw new Worktree.NotGitError({ message: notGit.data.message })
      }
      throw error
    }
    return Instance.provide({
      directory,
      init: initializeExecutionDirectory,
      fn: async () => {
        if (Instance.project.id !== projectID) {
          throw new TaskGlobalProjectBindingError({
            projectID: Instance.project.id,
            message: `Task execution directory ${directory} resolved project ${Instance.project.id}, expected ${projectID}`,
          })
        }
        if (!(await ProjectDirectoryAdmission.ownsCurrentOccurrence(directoryAdmission, directory))) {
          throw new Project.DirectoryOccurrenceChangedError({
            directory,
            message: `Task execution directory occurrence changed before durable Task binding: ${directory}`,
          })
        }
        return createTaskInner(input, caller, creator, { ...creationContext, artifactImporter })
      },
    })
  })
  return requestAcceptedTaskReconciliation(taskID)
}

const pendingTaskCreationClaims = new Map<string, Promise<void>>()

function taskCreationClaimKeys(claims: TaskCreationClaims): string[] {
  const prefix = `${Filesystem.normalizeForCompare(Database.Path())}\0${claims.projectID}\0`
  const keys: string[] = []
  if (claims.requestID) keys.push(`${prefix}req\0${claims.requestID}`)
  if (claims.channelBinding) {
    keys.push(
      `${prefix}ch\0${claims.channelBinding.platform}\0${claims.channelBinding.channel}\0${claims.channelBinding.thread}`,
    )
  }
  if (claims.creatorToolPartID) keys.push(`${prefix}tool\0${claims.creatorToolPartID}`)
  return keys
}

async function createTaskInner(
  input: z.infer<typeof CreateTaskInput>,
  caller: TaskCreationCallerInput,
  creator: ResolvedTaskCreationAuthority,
  creationContext: {
    capabilityProjectDirectory: string
    taskConfigSnapshot: Config.Info
    artifactImporter?: CrossTaskArtifactImporter
    taskResolution?: Record<string, unknown> | null
    acceptanceCommit?: TaskCreationSeed["acceptanceCommit"]
  },
) {
  assertCurrentMissionTaskCreationAuthority(creator)
  const title = resolveTaskTitle(input)
  const requestID = input.requestID?.trim() || undefined
  const requestFact = buildTaskCreationRequestFact({
    creatorToolPartID: creator.actor === "user" ? undefined : creator.toolPartID,
    request: taskCreationCallerRequest({
      caller,
      creator: taskCreatorCreationEnvelope(creator),
    }),
  })
  const claims: TaskCreationClaims = {
    projectID: Instance.project.id,
    ...(requestID ? { requestID } : {}),
    ...(input.channelBinding ? { channelBinding: input.channelBinding } : {}),
    ...(requestFact.creatorToolPartID ? { creatorToolPartID: requestFact.creatorToolPartID } : {}),
  }
  const claimKeys = taskCreationClaimKeys(claims)
  for (;;) {
    const replay = resolveTaskCreationClaims({ claims, fact: requestFact })
    if (replay) return replay
    const inflight = claimKeys
      .map((key) => pendingTaskCreationClaims.get(key))
      .filter((promise): promise is Promise<void> => promise !== undefined)
    if (inflight.length === 0) break
    await Promise.allSettled(inflight)
  }
  const claimGate = claimKeys.length > 0 ? Promise.withResolvers<void>() : undefined
  if (claimGate) {
    for (const key of claimKeys) pendingTaskCreationClaims.set(key, claimGate.promise)
  }
  try {
    const replayAfterAcquire = resolveTaskCreationClaims({ claims, fact: requestFact })
    if (replayAfterAcquire) return replayAfterAcquire

    await prepareProject(input.project)
  const resolvedArtifactSources =
    input.artifactSources && input.artifactSources.length > 0
      ? resolveCrossTaskArtifactSources({
          sources: input.artifactSources,
          projectID: Instance.project.id,
          importer: creationContext.artifactImporter!,
        })
      : { imports: [], authorities: [] }
  const artifactImports = importsFromResolvedCrossTaskArtifactSources(resolvedArtifactSources)
  const taskConfigSnapshot = creationContext.taskConfigSnapshot
  let frozenResolution = creationContext.taskResolution
    ? TaskCreationResolutionSeedSchema.parse(creationContext.taskResolution)
    : undefined
  if (frozenResolution) {
    if (frozenResolution.selected_profile_id !== selectedTaskProfileID(input, taskConfigSnapshot)) {
      throw new Error("Global Task resolution conflicts with its immutable configuration snapshot")
    }
  } else {
    const candidate = await resolveTaskCreationResolution({
      task: input,
      configSnapshot: taskConfigSnapshot,
      scope: "project",
      projectDirectory: creationContext.capabilityProjectDirectory,
    })
    frozenResolution = candidate
  }
  const selectedProfileID = frozenResolution.selected_profile_id
  const packageRevision = frozenResolution.package_revision
  const resolvedChecks = frozenResolution.resolved_checks
  const processMode = frozenResolution.process_mode
  const profilePreviewConfig = Config.mergeOverlay(taskConfigSnapshot, {
    ...(input.model ? { model: input.model } : {}),
    ...(input.variant ? { variant: input.variant } : {}),
    prompt_profile: { active: selectedProfileID },
  })
  const now = Date.now()
  const taskID = Identifier.ascending("task")
  const attachmentRefs = await materializeApiAttachments({
    attachments: input.attachments,
    label: `Task ${taskID} attachment`,
    projectID: Instance.project.id,
  })
  const metadata = {
    ...(input.metadata ?? {}),
    ...(Object.keys(resolvedChecks).length > 0 ? { checks: resolvedChecks } : {}),
  } as Record<string, unknown>

  // Board compilation projects the current Task, Delivery Slice revisions,
  // Sessions, and Artifact evidence from durable rows. Task creation does
  // not persist scheduler topology or synthesize execution steps.

  // Per-message switches are capability projection only. Operator authority
  // is frozen separately by PermissionAuthority for the new Session.
  const overrides: CapabilityRules.Ruleset = []
  if (metadata?.web_search === true) {
    overrides.push({ permission: "websearch", pattern: "*", action: "allow" })
  }
  const executionCapsuleBinding = await prepareTaskProcessBinding({
    mode: processMode,
    taskID,
    projectID: Instance.project.id,
    rootDirectory: Instance.directory,
    primaryWorktreeDir: Instance.project.worktree,
    packageRevisionSHA256: packageRevision.packageDigest,
    timeCreated: now,
  })
  const initialSessionConfigOverlay = Config.Overlay.parse({
    ...(input.model ? { model: input.model } : {}),
    ...(input.variant ? { variant: input.variant } : {}),
    prompt_profile: {
      active: input.promptProfile,
    },
  })
  const session = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title,
    permission: overrides.length > 0 ? overrides : undefined,
    metadata: {
      [EffectiveConfig.TASK_SNAPSHOT_KEY]: taskConfigSnapshot,
      configOverlay: initialSessionConfigOverlay,
    },
  })
  const creationContract = buildTaskCreationContractFact({
    request: requestFact,
    resolved: {
      project_id: Instance.project.id,
      directory: Instance.directory,
      source: input.source ?? "api",
      product_pillar: input.productPillar,
      title,
      request: input.request,
      attachments: attachmentRefs,
      priority: input.priority ?? "normal",
      budget: budgetRow(input.budget) ?? null,
      metadata,
      effective_model: profilePreviewConfig.model ?? null,
      ...(profilePreviewConfig.variant ? { effective_variant: profilePreviewConfig.variant } : {}),
      prompt_profile_id: selectedProfileID,
      package_revision: expertSquadPackageRevisionBinding(packageRevision),
      creation_expected_package_digest: input.expectedPackageDigest ?? null,
      artifact_imports: artifactImports,
      process: taskProcessCreationEnvelope(executionCapsuleBinding),
      creator: taskCreatorCreationEnvelope(creator),
    },
  })
  let initialIngressID: string | undefined
  try {
    initialIngressID = await withTaskArtifactPublication(
      [{ projectDirectory: Instance.directory, taskID }],
      async () => {
        const preparedArtifactSources =
          resolvedArtifactSources.authorities.length > 0
            ? await prepareCrossTaskArtifactSourceImports({
                resolved: resolvedArtifactSources,
                projectID: Instance.project.id,
                targetProjectDirectory: Instance.directory,
                targetTaskID: taskID,
                importer: creationContext.artifactImporter!,
              })
            : { imports: [], authorities: [] }
        // Task row, target-owned imports, and initial Engine facts commit together
        // only after every imported resource snapshot is durable.
        await Instance.ensureRegistered()
        await beforeTaskPersistForTest?.({ taskID, creator })
        return persistTaskWithCreatorAuthority(creator, {
          taskID,
          rootSession: session,
          now,
          title,
          request: input.request,
          attachments: attachmentRefs.length ? attachmentRefs : undefined,
          requestID,
          source: input.source,
          productPillar: input.productPillar,
          priority: input.priority,
          budget: input.budget,
          metadata,
          channelBinding: input.channelBinding,
          projectID: Instance.project.id,
          artifactImports: preparedArtifactSources.imports,
          artifactImportAuthorities: preparedArtifactSources.authorities,
          packageRevision,
          creationExpectedPackageDigest: input.expectedPackageDigest,
          executionCapsuleBinding,
          creationContract,
          acceptanceCommit: creationContext.acceptanceCommit
            ? (db) =>
                creationContext.acceptanceCommit!(db, {
                  taskID,
                  projectID: Instance.project.id,
                  acceptedAt: now,
                })
            : undefined,
        })
      },
    )
  } catch (error) {
    if (isTaskCreationIdentityCollision(error)) {
      const winner = resolveTaskCreationClaims({ claims, fact: creationContract })
      if (winner) return winner
    }
    throw error
  }
  if (!initialIngressID) throw new Error(`Task ${taskID} committed without its durable creation ingress`)
  return taskID
  } finally {
    if (claimGate) {
      for (const key of claimKeys) {
        if (pendingTaskCreationClaims.get(key) === claimGate.promise) pendingTaskCreationClaims.delete(key)
      }
      claimGate.resolve()
    }
  }
}
