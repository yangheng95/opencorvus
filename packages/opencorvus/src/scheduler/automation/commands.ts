import {
  type CreateAutomationInput,
  type AutomationDefinitionReceipt,
  type AutomationTarget,
  AutomationCreationConflictError,
  AutomationCreationUnavailableError,
  publishAutomationDefinitionChange,
  type UpdateAutomationInput,
  type AutomationView,
  AutomationUpdateConflictError,
  AutomationUpdateUnavailableError,
  AutomationRevisionConflictError,
  AutomationRunningConflictError,
  AutomationDeletionConflictError,
} from "./contracts"
import { randomUUID } from "node:crypto"
import { type ScheduleToolCausation, type AutomationDefinitionWriteSource } from "./runtime-state"
import { Database, NotFoundError, and, eq, or } from "@/storage/db"
import { AutomationDefinitionTombstoneTable, AutomationFireTable, AutomationProjectTargetTable, AutomationTable } from "../automation.sql"
import { targetForRevision, definitionReceiptInTransaction, view } from "./views"
import { InvalidAutomationRecurrenceError, Recurrence } from "../recurrence"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE, nonBlankUnicodeString } from "@/util/unicode-schema"
import { assertScheduledToolOccurrenceInTransaction, scheduledToolOccurrenceConflict } from "../tool-occurrence"
import { Identifier } from "@/id/id"
import {
  latestAutomationDefinitionInTransaction,
  projectAutomationFireInTransaction,
  projectAutomationFrontierInTransaction,
  projectAutomationInTransaction,
} from "../automation-projection"
import {
  clearAutomationFireFrontierInTransaction,
  ensureScheduledAutomationFireFrontierInTransaction,
} from "../automation-fire-frontier"
import z from "zod"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Project } from "@/project/project"
import { ProjectTable } from "@/project/project.sql"
import { Worktree } from "@/worktree"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { automationSessionRequiresRuntimeContract, runInTargetProject } from "./wake"
import { currentControlLeaseInTransaction } from "@/engine/control-lease"
import { assertSchedulerProjectOwner } from "../project-owner"
import { appendAutomationTombstoneInTransaction } from "./tombstone"
import { currentMissionExecutionClosureInTransaction } from "@/mission/execution-closure-facts"

export async function create(
  input: CreateAutomationInput,
  requestID: string = randomUUID(),
): Promise<{ id: string; revisionId: string; name: string; nextRun: number | null }> {
  const receipt = await createAutomation(input, { kind: "http", requestID })
  return { id: receipt.id, revisionId: receipt.revisionId, name: receipt.name, nextRun: receipt.firstEligibleAt }
}

export async function createFromTool(
  input: CreateAutomationInput,
  causation: ScheduleToolCausation,
): Promise<AutomationDefinitionReceipt> {
  return createAutomation(input, { kind: "tool", causation })
}

function definitionTargetKey(target: AutomationTarget): string {
  switch (target.scope) {
    case "global":
      return target.scope
    case "session":
      return JSON.stringify([target.scope, target.sessionId])
    case "project":
      return JSON.stringify([target.scope, ...target.projectIds])
  }
}

function matchesDefinitionInput(
  db: Database.TxOrDb,
  row: typeof AutomationTable.$inferSelect,
  input: CreateAutomationInput & { status: "active" | "paused" },
): boolean {
  const target = targetForRevision(db, { revisionID: row.id, scope: row.scope, sessionID: row.session_id })
  return (
    row.name === input.name &&
    row.prompt === input.prompt &&
    row.status === input.status &&
    row.recurrence !== null && Recurrence.normalize(row.recurrence) === Recurrence.normalize(input.recurrence) &&
    row.execution_mode === (input.executionMode ?? "local") &&
    row.model_provider_id === (input.model?.providerID ?? null) &&
    row.model_id === (input.model?.modelID ?? null) &&
    row.reasoning_effort === (input.reasoningEffort ?? null) &&
    definitionTargetKey(target) === definitionTargetKey(input.target)
  )
}

function readToolDefinitionWrite(
  db: Database.TxOrDb,
  definitionID: string,
  causation: ScheduleToolCausation,
  operation: "create" | "update",
) {
  const accepted = db
    .select()
    .from(AutomationTable)
    .where(eq(AutomationTable.tool_part_id, causation.occurrence.toolPartID))
    .get()
  assertScheduledToolOccurrenceInTransaction(db, causation.occurrence, accepted ? "read" : "register")
  if (accepted && (accepted.definition_id !== definitionID || accepted.tool_input_digest !== causation.inputDigest)) {
    throw scheduledToolOccurrenceConflict(causation.occurrence, `changed its Automation ${operation} input`)
  }
  return accepted
}

async function createAutomation(
  input: CreateAutomationInput,
  source: AutomationDefinitionWriteSource,
): Promise<AutomationDefinitionReceipt> {
  CreateAutomationBody.parse(input)
  const causation = source.kind === "tool" ? source.causation : undefined
  const id = Identifier.deterministic(
    "automation",
    source.kind === "tool"
      ? `automation-definition-v1\0${source.causation.occurrence.toolPartID}`
      : JSON.stringify(["automation-http-creation-v1", source.requestID]),
  )
  const executionMode = input.executionMode ?? "local"
  const readAccepted = (db: Database.TxOrDb): AutomationDefinitionReceipt | undefined => {
    if (causation) {
      const existing = readToolDefinitionWrite(db, id, causation, "create")
      return existing ? definitionReceiptInTransaction(db, existing) : undefined
    }
    const original = db.select().from(AutomationTable).where(eq(AutomationTable.id, id)).get()
    if (!original) return undefined
    if (
      original.kind !== "recurring" ||
      original.definition_id !== id ||
      original.revision !== 1 ||
      original.tool_part_id !== null ||
      !matchesDefinitionInput(db, original, { ...input, status: "active" })
    ) {
      throw new AutomationCreationConflictError({
        message: "This scheduled task creation request is bound to a different definition.",
        automationID: id,
      })
    }
    if (!latestAutomationDefinitionInTransaction(db, id)) {
      throw new AutomationCreationUnavailableError({
        message: "The scheduled task accepted for this creation request was deleted.",
        automationID: id,
      })
    }
    return definitionReceiptInTransaction(db, original)
  }

  const accepted = Database.immediateTransaction(readAccepted)
  if (accepted) return accepted
  const assertTargets = await assertPublicInput(input)
  const recurrence = Recurrence.normalize(input.recurrence)
  const now = Date.now()
  const firstEligibleAt = Recurrence.nextRun(recurrence, now)
  if (firstEligibleAt === null) {
    throw new InvalidAutomationRecurrenceError({
      message: "Active automation recurrence has no future eligible run times",
      recurrence,
    })
  }
  return Database.immediateTransaction((tx) => {
    const accepted = readAccepted(tx)
    if (accepted) return accepted
    assertTargets(tx, id)
    const sessionProjectID =
      input.target.scope === "session"
        ? (tx
            .select({ projectID: SessionTable.project_id })
            .from(SessionTable)
            .where(eq(SessionTable.id, input.target.sessionId))
            .get()?.projectID ?? null)
        : null
    tx.insert(AutomationTable)
      .values({
        id,
        definition_id: id,
        revision: 1,
        project_id: sessionProjectID,
        session_id: input.target.scope === "session" ? input.target.sessionId : null,
        name: input.name,
        kind: "recurring",
        scope: input.target.scope,
        recurrence,
        execution_mode: executionMode,
        model_provider_id: input.model?.providerID,
        model_id: input.model?.modelID,
        reasoning_effort: input.reasoningEffort,
        prompt: input.prompt,
        status: "active",
        tool_part_id: causation?.occurrence.toolPartID,
        tool_input_digest: causation?.inputDigest,
        time_created: now,
      })
      .run()
    if (input.target.scope === "project") {
      tx.insert(AutomationProjectTargetTable)
        .values(
          input.target.projectIds.map((projectID, position) => ({
            automation_revision_id: id,
            project_id: projectID,
            position,
          })),
        )
        .run()
    }
    const inserted = tx.select().from(AutomationTable).where(eq(AutomationTable.id, id)).get()!
    ensureScheduledAutomationFireFrontierInTransaction(tx, inserted, firstEligibleAt, now)
    publishAutomationDefinitionChange({ automationID: id, change: "created" })
    return definitionReceiptInTransaction(tx, inserted)
  })
}

export async function update(input: UpdateAutomationInput, requestID: string = randomUUID()): Promise<AutomationView> {
  const row = await updateAutomation(input, { kind: "http", requestID })
  return Database.readSnapshot((db) => view(db, projectAutomationInTransaction(db, row, "accepted")))
}

export async function updateFromTool(
  input: UpdateAutomationInput,
  causation: ScheduleToolCausation,
): Promise<AutomationDefinitionReceipt> {
  const row = await updateAutomation(input, { kind: "tool", causation })
  return Database.use((db) => definitionReceiptInTransaction(db, row))
}

function definitionInputForUpdate(
  db: Database.TxOrDb,
  observed: typeof AutomationTable.$inferSelect,
  input: UpdateAutomationInput,
) {
  const observedModel =
    observed.model_provider_id && observed.model_id
      ? { providerID: observed.model_provider_id, modelID: observed.model_id }
      : undefined
  return {
    name: input.name ?? observed.name,
    target:
      input.target ??
      targetForRevision(db, {
        revisionID: observed.id,
        scope: observed.scope,
        sessionID: observed.session_id,
      }),
    recurrence: input.recurrence ?? observed.recurrence ?? "",
    executionMode: input.executionMode ?? observed.execution_mode,
    model: input.model === undefined ? observedModel : (input.model ?? undefined),
    reasoningEffort:
      (input.reasoningEffort === undefined ? observed.reasoning_effort : input.reasoningEffort) ?? undefined,
    prompt: input.prompt ?? observed.prompt,
    status: input.status ?? observed.status,
  }
}

async function updateAutomation(
  input: UpdateAutomationInput,
  source: AutomationDefinitionWriteSource,
): Promise<typeof AutomationTable.$inferSelect> {
  const { id: _id, ...patch } = input
  UpdateAutomationBody.parse(patch)
  const causation = source.kind === "tool" ? source.causation : undefined
  const revisionID = Identifier.deterministic(
    "automation",
    source.kind === "tool"
      ? `automation-revision-v1\0${source.causation.occurrence.toolPartID}`
      : JSON.stringify(["automation-http-update-v1", input.id, source.requestID]),
  )
  const readAccepted = (db: Database.TxOrDb) => {
    if (causation) return readToolDefinitionWrite(db, input.id, causation, "update")
    const accepted = db.select().from(AutomationTable).where(eq(AutomationTable.id, revisionID)).get()
    if (!accepted) return undefined
    const observed = db.select().from(AutomationTable).where(eq(AutomationTable.id, input.expectedRevisionId)).get()
    if (
      accepted.kind !== "recurring" ||
      accepted.definition_id !== input.id ||
      accepted.tool_part_id !== null ||
      !observed ||
      observed.kind !== "recurring" ||
      observed.definition_id !== input.id ||
      accepted.revision !== observed.revision + 1 ||
      !matchesDefinitionInput(db, accepted, definitionInputForUpdate(db, observed, input))
    ) {
      throw new AutomationUpdateConflictError({
        message: "This scheduled task update request is bound to a different revision or definition.",
        automationID: input.id,
      })
    }
    if (!latestAutomationDefinitionInTransaction(db, input.id)) {
      throw new AutomationUpdateUnavailableError({
        message: "The scheduled task accepted for this update request was deleted.",
        automationID: input.id,
      })
    }
    return accepted
  }
  const observed = Database.immediateTransaction((db) => {
    const accepted = readAccepted(db)
    if (accepted) return { kind: "accepted", row: accepted } as const
    const row = assertMutationDefinitionInTransaction(db, input.id, input.expectedRevisionId)
    return { kind: "pending", next: definitionInputForUpdate(db, row, input) } as const
  })
  if (observed.kind === "accepted") return observed.row
  const { next } = observed
  const { status: _status, ...merged } = next
  const hasExplicitModelOrEffort =
    (input.model !== undefined && input.model !== null) ||
    (input.reasoningEffort !== undefined && input.reasoningEffort !== null)
  const isPurePause =
    next.status === "paused" &&
    input.target === undefined &&
    input.executionMode === undefined &&
    input.model === undefined &&
    input.reasoningEffort === undefined
  const assertTargets = await assertPublicInput(CreateAutomationBody.parse(merged), {
    allowMissingTarget:
      next.status === "paused" &&
      input.target === undefined &&
      !hasExplicitModelOrEffort &&
      input.executionMode !== "worktree",
    skipTargetInit: isPurePause,
  })
  const recurrence = Recurrence.normalize(next.recurrence)
  const committedAt = Date.now()
  const firstEligibleAt = next.status === "active" ? Recurrence.nextRun(recurrence, committedAt) : null
  if (next.status === "active" && firstEligibleAt === null) {
    throw new InvalidAutomationRecurrenceError({
      message: "Active automation recurrence has no future eligible run times",
      recurrence,
    })
  }
  return Database.immediateTransaction((tx) => {
    const accepted = readAccepted(tx)
    if (accepted) return accepted
    assertTargets(tx, revisionID)
    const latest = assertMutationDefinitionInTransaction(tx, input.id, input.expectedRevisionId)
    const sessionProjectID =
      next.target.scope === "session"
        ? (tx
            .select({ projectID: SessionTable.project_id })
            .from(SessionTable)
            .where(eq(SessionTable.id, next.target.sessionId))
            .get()?.projectID ?? latest.project_id ?? null)
        : null
    tx.insert(AutomationTable)
      .values({
        ...latest,
        id: revisionID,
        definition_id: input.id,
        revision: latest.revision + 1,
        project_id: sessionProjectID,
        name: next.name,
        kind: "recurring",
        scope: next.target.scope,
        recurrence,
        execution_mode: next.executionMode,
        model_provider_id: next.model?.providerID,
        model_id: next.model?.modelID,
        reasoning_effort: next.reasoningEffort,
        prompt: next.prompt,
        session_id: next.target.scope === "session" ? next.target.sessionId : null,
        status: next.status,
        tool_part_id: causation?.occurrence.toolPartID ?? null,
        tool_input_digest: causation?.inputDigest ?? null,
        time_created: committedAt,
      })
      .run()
    if (next.target.scope === "project") {
      tx.insert(AutomationProjectTargetTable)
        .values(
          next.target.projectIds.map((projectID, position) => ({
            automation_revision_id: revisionID,
            project_id: projectID,
            position,
          })),
        )
        .run()
    }
    const inserted = tx.select().from(AutomationTable).where(eq(AutomationTable.id, revisionID)).get()!
    if (inserted.status === "active") {
      ensureScheduledAutomationFireFrontierInTransaction(
        tx,
        inserted,
        firstEligibleAt,
        committedAt,
      )
    } else {
      clearAutomationFireFrontierInTransaction(tx, inserted.definition_id)
    }
    publishAutomationDefinitionChange({ automationID: inserted.definition_id, change: "updated" })
    return inserted
  })
}

export function executionModeIssue(input: { scope?: string; executionMode?: string }) {
  if (input.executionMode !== "worktree" || (input.scope !== "global" && input.scope !== "session")) return
  const message =
    input.scope === "global"
      ? "Global automation requires local execution mode"
      : "Session automation requires local execution mode"
  return { code: "custom" as const, path: ["executionMode"], message }
}

const nonBlank = nonBlankUnicodeString({ blankMessage: "Must contain non-whitespace text" })
export const AutomationRevisionID = nonBlank
const automationModel = z.object({ providerID: nonBlank, modelID: nonBlank }).strict()
const projectTargetSchema = z
  .object({
    scope: z.literal("project"),
    projectIds: z
      .array(nonBlank)
      .min(1)
      .meta({ uniqueItems: true })
      .refine(ids => new Set(ids).size === ids.length, "Project IDs must be unique"),
  })
  .strict()
const nonProjectTargetSchema = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("session"), sessionId: nonBlank }).strict(),
  z.object({ scope: z.literal("global") }).strict(),
])
export const AutomationTargetSchema = z.discriminatedUnion("scope", [
  ...nonProjectTargetSchema.options,
  projectTargetSchema,
])
const recurrenceField = z
  .string()
  .min(1)
  .refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE)
  .meta({ description: "RFC 5545 recurrence string containing one anchored DTSTART (TZID or UTC Z) and an RRULE." })
const definition = z.object({
  name: nonBlank,
  target: AutomationTargetSchema,
  recurrence: recurrenceField,
  executionMode: z.enum(["local", "worktree"]).optional(),
  model: automationModel.optional(),
  reasoningEffort: nonBlank.optional(),
  prompt: nonBlank,
}).strict()
export const AutomationRequestID = z
  .string()
  .min(1, "requestID must not be empty")
  .max(200, "requestID must be at most 200 characters")
  .regex(/\S/, "requestID must contain non-whitespace characters")
  .refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE)
  .trim()
const requestID = AutomationRequestID.optional()
function validateDefinition(input: Partial<UpdateAutomationInput>, ctx: z.RefinementCtx, complete: boolean) {
  const issue = executionModeIssue({ scope: input.target?.scope, executionMode: input.executionMode })
  if (issue) ctx.addIssue(issue)
  if (input.reasoningEffort && (complete || input.model === null) && !input.model) {
    ctx.addIssue({ code: "custom", path: ["reasoningEffort"], message: "Automation reasoning effort requires an explicit model" })
  }
}

// The strict outer object owns the editable fields. These disjoint branches
// constrain only supplied pairs. Omitted PATCH fields are checked after merging.
function definitionBranches(complete: boolean) {
  const targets = [
    { target: complete ? projectTargetSchema : projectTargetSchema.optional(), executionMode: definition.shape.executionMode },
    { target: nonProjectTargetSchema, executionMode: z.literal("local").optional() },
  ]
  const models = complete
    ? [
        { model: z.never().optional(), reasoningEffort: z.never().optional() },
        { model: automationModel, reasoningEffort: nonBlank.optional() },
      ]
    : [
        { model: z.null(), reasoningEffort: z.null().optional() },
        { model: automationModel.optional(), reasoningEffort: nonBlank.nullable().optional() },
      ]
  return targets.flatMap((target) => models.map((model) => {
    const branch = z.object({ ...target, ...model })
    const { $schema, ...schema } = z.toJSONSchema(branch, { io: "input" })
    return schema
  }))
}

export const CreateAutomationBody = definition
  .extend({ requestID })
  .superRefine((input, ctx) => validateDefinition(input, ctx, true))
  .meta({ oneOf: definitionBranches(true) })
const AUTOMATION_EDITABLE_KEYS = [
  "name",
  "target",
  "recurrence",
  "executionMode",
  "model",
  "reasoningEffort",
  "prompt",
  "status",
] as const

export const UpdateAutomationBody = definition
  .partial()
  .extend({
    expectedRevisionId: AutomationRevisionID,
    requestID,
    model: automationModel.nullable().optional(),
    reasoningEffort: nonBlank.nullable().optional(),
    status: z.enum(["active", "paused"]).optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    const hasEditableField = AUTOMATION_EDITABLE_KEYS.some((key) => input[key] !== undefined)
    if (!hasEditableField) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: "Automation update requires at least one editable field",
      })
      return
    }
    validateDefinition(input, ctx, false)
  })
  .meta({
    anyOf: AUTOMATION_EDITABLE_KEYS.map((key) => ({ required: [key] })),
    oneOf: definitionBranches(false),
  })

function invalidEffort(message: string): never {
  throw new z.ZodError([{ code: "custom", path: ["reasoningEffort"], message }])
}

async function assertPublicInput(
  input: CreateAutomationInput,
  options?: { allowMissingTarget?: boolean; skipTargetInit?: boolean },
) {
  Recurrence.parse(input.recurrence)
  const target = input.target
  const allowMissingTarget = options?.allowMissingTarget === true
  const skipTargetInit = options?.skipTargetInit === true
  const readSession = (db: Database.TxOrDb) => {
    if (target.scope !== "session") return
    const session = db
      .select({
        projectID: SessionTable.project_id,
        directory: SessionTable.directory,
        kind: SessionTable.kind,
        timeArchived: SessionTable.time_archived,
      })
      .from(SessionTable)
      .where(and(eq(SessionTable.id, target.sessionId), sessionNotDeletedSql(SessionTable.id)))
      .get()
    if (!session) {
      if (allowMissingTarget) return
      throw new NotFoundError({ message: "Automation target session not found" })
    }
    if (!allowMissingTarget && session.kind === "root") {
      throw new z.ZodError([
        {
          code: "custom",
          path: ["target", "sessionId"],
          message: "Root container sessions cannot be targeted by an automation",
        },
      ])
    }
    if (!allowMissingTarget && automationSessionRequiresRuntimeContract(session.kind)) {
      throw new z.ZodError([
        {
          code: "custom",
          path: ["target", "sessionId"],
          message: "Scheduled automations cannot target Task sessions that require an external runtime contract",
        },
      ])
    }
    if (!allowMissingTarget && session.timeArchived !== null) {
      throw new z.ZodError([
        {
          code: "custom",
          path: ["target", "sessionId"],
          message: "Archived sessions cannot be targeted by an automation",
        },
      ])
    }
    if (!allowMissingTarget && session.kind === "mission") {
      const closure = currentMissionExecutionClosureInTransaction(db, target.sessionId)
      if (!closure || closure.state !== "opened") {
        throw new z.ZodError([
          {
            code: "custom",
            path: ["target", "sessionId"],
            message: closure
              ? "Mission must be open before scheduling an automation against its session"
              : "Mission draft must be started before scheduling an automation against its session",
          },
        ])
      }
    }
    return session
  }
  const { session, projects } = Database.readSnapshot(db => {
    const session = readSession(db)
    const ids = session ? [session.projectID] : target.scope === "project" ? target.projectIds : []
    const projects: Array<{ projectID: string; generation: string; directory: string }> = []
    for (const projectID of ids) {
      const row = db
        .select({ generation: ProjectTable.generation, worktree: ProjectTable.worktree })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, projectID))
        .get()
      if (!row) {
        if (allowMissingTarget) continue
        throw new NotFoundError({ message: "Automation target project not found" })
      }
      projects.push({ projectID, generation: row.generation, directory: session?.directory ?? row.worktree })
    }
    return { session, projects }
  })
  if (input.executionMode === "worktree" && !skipTargetInit) {
    for (const { directory } of projects) {
      if (!Project.isGitRepo(directory)) {
        throw new Worktree.NotGitError({ message: "Worktrees are only supported for git projects" })
      }
    }
  }
  if (input.model && input.target.scope === "global" && !skipTargetInit) {
    const modelInput = input.model
    const config = await Config.getGlobal()
    const model = await Provider.getModelGlobal(modelInput.providerID, modelInput.modelID, config)
    if (input.reasoningEffort && !model.variants?.[input.reasoningEffort]) {
      invalidEffort(
        `Automation reasoning effort ${input.reasoningEffort} is not available for ${modelInput.providerID}/${modelInput.modelID}`,
      )
    }
  }
  if (input.target.scope !== "global" && !skipTargetInit) {
    const modelInput = input.model
    for (const { directory } of projects) {
      await runInTargetProject({
        directory,
        fn: async () => {
          if (!modelInput) return
          const model = await Provider.getModel(modelInput.providerID, modelInput.modelID)
          if (input.reasoningEffort && !model.variants?.[input.reasoningEffort]) {
            invalidEffort(
              `Automation reasoning effort ${input.reasoningEffort} is not available for ${modelInput.providerID}/${modelInput.modelID}`,
            )
          }
        },
      })
    }
  }
  return (tx: Database.TxOrDb, occurrenceID: string) => {
    for (const project of projects) assertSchedulerProjectOwner(tx, { ...project, occurrenceID }, false)
    const current = readSession(tx)
    if (session && (session.projectID !== current?.projectID || session.directory !== current.directory)) {
      throw new NotFoundError({ message: "Automation target session ownership changed" })
    }
  }
}

export function deletionReceiptInTransaction(
  db: Database.TxOrDb,
  tombstone: typeof AutomationDefinitionTombstoneTable.$inferSelect,
): { id: string; name: string } {
  const definition = definitionBeforeTombstone(db, tombstone)
  return { id: definition.definition_id, name: definition.name }
}

function definitionBeforeTombstone(
  db: Database.TxOrDb,
  tombstone: typeof AutomationDefinitionTombstoneTable.$inferSelect,
) {
  const definition = db
    .select()
    .from(AutomationTable)
    .where(
      and(
        eq(AutomationTable.definition_id, tombstone.definition_id),
        eq(AutomationTable.revision, tombstone.revision - 1),
      ),
    )
    .get()
  if (!definition) throw new Error(`Automation tombstone ${tombstone.id} has no terminated definition`)
  return definition
}

function assertMutationDefinitionInTransaction(db: Database.TxOrDb, id: string, expectedRevisionId: string) {
  const latest = latestAutomationDefinitionInTransaction(db, id)
  if (!latest || latest.kind === "delay") throw new NotFoundError({ message: `Automation not found: ${id}` })
  if (latest.id !== expectedRevisionId) {
    throw new AutomationRevisionConflictError({
      message: `Automation ${id} changed from observed revision ${expectedRevisionId} to ${latest.id}. Reload the current definition before applying your change.`,
      automationID: id,
      expectedRevisionId,
      currentRevisionId: latest.id,
    })
  }
  const frontier = projectAutomationFrontierInTransaction(db, latest)
  const lease = currentControlLeaseInTransaction(db, "automation", id)
  const hasLiveLease = Boolean(lease && lease.expires_at > Date.now())
  if (frontier.pending_fire_id || hasLiveLease) {
    const pendingFire = frontier.pending_fire_id
      ? db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, frontier.pending_fire_id)).get()
      : undefined
    const projected = pendingFire ? projectAutomationFireInTransaction(db, pendingFire) : undefined
    const state =
      projected?.state === "retry_wait" || projected?.state === "scheduled" || projected?.state === "running"
        ? projected.state
        : "running"
    const retryAt = projected?.retryAt ?? null
    const message =
      state === "retry_wait" && pendingFire
        ? `Automation ${id} has pending fire ${pendingFire.id} waiting in retry_wait` +
          `${retryAt !== null ? ` until ${new Date(retryAt).toISOString()}` : ""}; ` +
          `definition updates and pauses cannot alter or cancel that pending occurrence until it settles`
        : state === "scheduled" && pendingFire
          ? `Automation ${id} has pending fire ${pendingFire.id} scheduled for execution and cannot be changed until it settles`
          : `Automation ${id} cannot be changed while it is running`
    throw new AutomationRunningConflictError({
      message,
      automationID: id,
      ...(pendingFire ? { fireID: pendingFire.id } : {}),
      state,
      ...(state === "retry_wait" ? { retryAt } : {}),
    })
  }
  return latest
}

export function remove(
  id: string,
  expectedRevisionId: string,
  requestID: string = randomUUID(),
): { id: string; name: string } {
  return removeAutomation(id, expectedRevisionId, { kind: "http", requestID })
}

export function removeFromTool(
  id: string,
  expectedRevisionId: string,
  causation: ScheduleToolCausation,
): { id: string; name: string } {
  return removeAutomation(id, expectedRevisionId, { kind: "tool", causation })
}

function removeAutomation(
  id: string,
  expectedRevisionId: string,
  source: AutomationDefinitionWriteSource,
): { id: string; name: string } {
  const causation = source.kind === "tool" ? source.causation : undefined
  const tombstoneID = Identifier.deterministic(
    "automation",
    source.kind === "tool"
      ? `automation-tombstone-v1\0${source.causation.occurrence.toolPartID}`
      : JSON.stringify(["automation-http-delete-v1", id, source.requestID]),
  )
  return Database.immediateTransaction((db) => {
    const tombstone = db
      .select()
      .from(AutomationDefinitionTombstoneTable)
      .where(
        causation
          ? eq(AutomationDefinitionTombstoneTable.tool_part_id, causation.occurrence.toolPartID)
          : eq(AutomationDefinitionTombstoneTable.id, tombstoneID),
      )
      .get()
    if (causation) assertScheduledToolOccurrenceInTransaction(db, causation.occurrence, tombstone ? "read" : "register")
    if (tombstone) {
      if (causation) {
        if (tombstone.definition_id !== id || tombstone.tool_input_digest !== causation.inputDigest) {
          throw scheduledToolOccurrenceConflict(causation.occurrence, "changed its Automation delete input")
        }
        return deletionReceiptInTransaction(db, tombstone)
      }
      const definition = definitionBeforeTombstone(db, tombstone)
      if (
        definition.definition_id !== id ||
        definition.kind !== "recurring" ||
        definition.id !== expectedRevisionId ||
        tombstone.tool_part_id !== null
      ) {
        throw new AutomationDeletionConflictError({
          message: "This scheduled task deletion request is bound to a different revision.",
          automationID: id,
        })
      }
      return { id, name: definition.name }
    }
    const latest = assertMutationDefinitionInTransaction(db, id, expectedRevisionId)
    appendAutomationTombstoneInTransaction(db, latest, Date.now(), { id: tombstoneID, causation })
    publishAutomationDefinitionChange({ automationID: id, change: "deleted" })
    return { id, name: latest.name }
  })
}

/** Retire only current revisions. An in-flight Fire retains its immutable target set
 * and the same mutation fence as an explicit edit or delete. */
export function retireProjectAutomationsInTransaction(db: Database.TxOrDb, projectID: string, now: number) {
  const candidates = db.select({ id: AutomationTable.id, definitionID: AutomationTable.definition_id })
    .from(AutomationProjectTargetTable)
    .innerJoin(AutomationTable, eq(AutomationTable.id, AutomationProjectTargetTable.automation_revision_id))
    .where(eq(AutomationProjectTargetTable.project_id, projectID)).all()
  for (const { id, definitionID } of candidates) {
    if (latestAutomationDefinitionInTransaction(db, definitionID)?.id !== id) continue
    const row = assertMutationDefinitionInTransaction(db, definitionID, id)
    const target = targetForRevision(db, { revisionID: id, scope: row.scope, sessionID: row.session_id })
    if (target.scope !== "project") throw new Error(`Automation ${id} has inconsistent project targets`)
    const siblings = target.projectIds.filter(candidate => candidate !== projectID)
    if (!siblings.length) {
      appendAutomationTombstoneInTransaction(db, row, now)
      publishAutomationDefinitionChange({ automationID: definitionID, change: "deleted" })
      continue
    }
    const due = projectAutomationFrontierInTransaction(db, row).scheduled_due_at
    const revision = {
      ...row, id: Identifier.ascending("automation"), revision: row.revision + 1,
      tool_part_id: null, tool_input_digest: null, time_created: now,
    }
    db.insert(AutomationTable).values(revision).run()
    db.insert(AutomationProjectTargetTable).values(siblings.map((project_id, position) => ({
      automation_revision_id: revision.id, project_id, position,
    }))).run()
    ensureScheduledAutomationFireFrontierInTransaction(db, revision, revision.status === "active" ? due : null, now)
    publishAutomationDefinitionChange({ automationID: definitionID, change: "updated" })
  }
  const sessionCandidates = db
    .select({ id: AutomationTable.id, definitionID: AutomationTable.definition_id })
    .from(AutomationTable)
    .leftJoin(SessionTable, eq(SessionTable.id, AutomationTable.session_id))
    .where(
      and(
        eq(AutomationTable.scope, "session"),
        or(eq(AutomationTable.project_id, projectID), eq(SessionTable.project_id, projectID)),
      ),
    )
    .all()
  for (const { id, definitionID } of sessionCandidates) {
    if (latestAutomationDefinitionInTransaction(db, definitionID)?.id !== id) continue
    const row = assertMutationDefinitionInTransaction(db, definitionID, id)
    appendAutomationTombstoneInTransaction(db, row, now)
    publishAutomationDefinitionChange({ automationID: definitionID, change: "deleted" })
  }
}
