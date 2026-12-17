import {
  ArtifactReadChunkSchema,
  ArtifactReadInputSchema,
  ArtifactReadReferenceChunkSchema,
  ArtifactReadReferenceInputSchema,
  ArtifactReadReferenceSchema,
  ArtifactSelectInputSchema,
  ArtifactSelectOutputSchema,
  ArtifactSelectReferenceInputSchema,
  ArtifactSelectReferenceOutputSchema,
  artifactRequestValues,
  artifactResultValues,
  artifactReadLocatorKey,
  auditArtifactReadLocatorsFromFacts,
  type ArtifactReadLocator,
  type ArtifactReadWindowFact,
  type ArtifactSelectionReference,
  type ArtifactSelectOutput,
} from "@opencorvus-ai/plugin/artifact-catalog"
import {
  MessageTable,
  PartTable as SessionPartTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable as PartTable,
  type ToolOutcomePartData,
} from "@/session/session.sql"
import { completedToolOutcomeOutput } from "@/session/tool-outcome-facts"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { PermissionExecutionResultTable } from "@/permission/permission.sql"
import type { Database } from "@/storage/db"
import { and, asc, desc, eq, gt, inArray, or, sql } from "drizzle-orm"
import z from "zod"
import {
  TaskArtifactObservationFields,
  sameTaskArtifactObservation,
  sameTaskObservationAnchor,
  taskArtifactObservation,
  type TaskArtifactObservation,
  type TaskObservationAnchor,
} from "@/engine/task-observation-schema"

export const PanelArtifactReadReferenceFactSchema = ArtifactReadReferenceChunkSchema.extend({
  taskID: z.string().min(1),
  ...TaskArtifactObservationFields,
})

export const PanelArtifactReadReferenceInputSchema = z
  .object({
    action: z.literal("read_task_artifact"),
    taskID: z.string().min(1),
    ...ArtifactReadReferenceInputSchema.shape,
  })
  .strict()

export class ArtifactReferenceResolutionError extends Error {
  readonly code = "ARTIFACT_REFERENCE_UNRESOLVED"

  constructor(
    readonly reference: string,
    detail: string,
  ) {
    super(`${detail}: ${reference}`)
    this.name = "ArtifactReferenceResolutionError"
  }
}

export class ArtifactReferenceAmbiguityError extends Error {
  readonly code = "ARTIFACT_REFERENCE_AMBIGUOUS"

  constructor(
    readonly reference: string,
    detail: string,
  ) {
    super(`${detail}: ${reference}`)
    this.name = "ArtifactReferenceAmbiguityError"
  }
}

export type ArtifactFactScope = {
  after?: { timeCreated: number; partID: string }
  before?: { timeCreated: number; partID: string }
  turn?: { firstInputID: string; agent: string }
  throughMessage?: { timeCreated: number; messageID: string }
}

// Corrections append to the durable batch. Its first input remains the same
// across tool steps, including when resumed from an older single-input reply.
function firstInputID() {
  return sql<string>`CASE WHEN json_type(${MessageTable.data}, '$.acceptedInputMessageIDs') IS NULL
    THEN json_extract(${MessageTable.data}, '$.parentID')
    ELSE json_extract(${MessageTable.data}, '$.acceptedInputMessageIDs[0]') END`
}

function factScopeConditions(scope: ArtifactFactScope | undefined) {
  return [
    ...(scope?.after
      ? [sql`(${PartTable.time_created}, ${PartTable.id}) > (${scope.after.timeCreated}, ${scope.after.partID})`]
      : []),
    ...(scope?.before
      ? [
          sql`(${PartTable.time_created}, ${PartTable.id}) < (${scope.before.timeCreated}, ${scope.before.partID})`,
          // An earlier request may settle after the next provider step has begun.
          sql`${ToolPartOutcomeTable.time_created} <= ${scope.before.timeCreated}`,
        ]
      : []),
    ...(scope?.turn
      ? [
          eq(firstInputID(), scope.turn.firstInputID),
          sql`json_extract(${MessageTable.data}, '$.agent') = ${scope.turn.agent}`,
        ]
      : []),
    ...(scope?.throughMessage
      ? [sql`(${MessageTable.time_created}, ${MessageTable.id}) <= (${scope.throughMessage.timeCreated}, ${scope.throughMessage.messageID})`]
      : []),
  ]
}

function assistantTurnFactScopeInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  assistantMessageID: string,
) {
  const row = db
    .select({
      firstInputID: firstInputID(),
      agent: sql<string>`json_extract(${MessageTable.data}, '$.agent')`,
      timeCreated: MessageTable.time_created,
    })
    .from(MessageTable)
    .where(and(
      eq(MessageTable.session_id, sessionID),
      eq(MessageTable.id, assistantMessageID),
      sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
    ))
    .get()
  if (typeof row?.firstInputID !== "string" || typeof row.agent !== "string") {
    throw new Error(
      `Artifact provenance requires persisted assistant message ${assistantMessageID} in Session ${sessionID}.`,
    )
  }
  return {
    turn: { firstInputID: row.firstInputID, agent: row.agent },
    throughMessage: { timeCreated: row.timeCreated, messageID: assistantMessageID },
  }
}

export function assistantActionFactScopeInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  assistantMessageID: string,
  toolPartID: string,
) {
  const scope = assistantTurnFactScopeInTransaction(db, sessionID, assistantMessageID)
  const part = db
    .select({ messageID: PartTable.message_id, timeCreated: PartTable.time_created })
    .from(PartTable)
    .where(and(eq(PartTable.id, toolPartID), eq(PartTable.message_id, assistantMessageID)))
    .get()
  if (!part || part.messageID !== assistantMessageID) {
    throw new Error(
      `Artifact provenance requires persisted Tool Part ${toolPartID} on assistant ${assistantMessageID} in Session ${sessionID}.`,
    )
  }
  const stepStart = db
    .select({ id: SessionPartTable.id, timeCreated: SessionPartTable.time_created })
    .from(SessionPartTable)
    .where(
      and(
        eq(SessionPartTable.message_id, assistantMessageID),
        sql`json_extract(${SessionPartTable.data}, '$.type') = 'step-start'`,
        or(
          sql`${SessionPartTable.time_created} < ${part.timeCreated}`,
          and(eq(SessionPartTable.time_created, part.timeCreated), sql`${SessionPartTable.id} < ${toolPartID}`),
        ),
      ),
    )
    .orderBy(desc(SessionPartTable.time_created), desc(SessionPartTable.id))
    .get()
  if (!stepStart) {
    throw new Error(
      `Artifact provenance requires a persisted Provider step boundary before Tool Part ${toolPartID} on assistant ${assistantMessageID}.`,
    )
  }
  return {
    turn: scope.turn,
    before: { timeCreated: stepStart.timeCreated, partID: stepStart.id },
  }
}

export function completedToolOutputsBeforeActionInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    assistantMessageID: string
    toolPartID: string
    toolNames: readonly string[]
    acceptInput?: (input: unknown) => boolean
  },
): unknown[] {
  const scope = assistantActionFactScopeInTransaction(db, input.sessionID, input.assistantMessageID, input.toolPartID)
  const rows = db
    .select({ id: PartTable.id, request: PartTable.data, outcome: ToolPartOutcomeTable.data })
    .from(PartTable)
    .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, PartTable.id))
    .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
    .where(
      and(
        eq(MessageTable.session_id, input.sessionID),
        ...factScopeConditions(scope),
        sql`json_extract(${PartTable.data}, '$.type') = 'tool-request'`,
        sql`json_extract(${PartTable.data}, '$.tool') IN (${sql.join(
          input.toolNames.map((toolName) => sql`${toolName}`),
          sql`, `,
        )})`,
        sql`json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'`,
      ),
    )
    .orderBy(asc(PartTable.time_created), asc(PartTable.id))
    .all()
  return rows.flatMap(row => {
    const requestInput = (row.request as { input?: unknown }).input
    if (input.acceptInput && !input.acceptInput(requestInput)) return []
    const label = () => `Completed ${input.toolNames.join("/")} tool part ${row.id}`
    const output = completedToolOutcomeOutput(db, row.outcome as ToolOutcomePartData, label)
    if (typeof output !== "string") throw new Error(`${label()} has no canonical string output.`)
    try {
      return [JSON.parse(output)]
    } catch (cause) {
      throw new Error(`${label()} output is not JSON.`, { cause })
    }
  })
}

export function completedToolOutputValuesBeforeActionInTransaction(
  db: Database.TxOrDb,
  input: Parameters<typeof completedToolOutputsBeforeActionInTransaction>[1],
) {
  return completedToolOutputsBeforeActionInTransaction(db, input).flatMap(artifactResultValues)
}

type ReadAtom = {
  request: z.infer<typeof ArtifactReadReferenceInputSchema>
  chunk: z.infer<typeof ArtifactReadReferenceChunkSchema>
  taskID?: string
  observation?: TaskArtifactObservation
  fact: ArtifactReadWindowFact
}

function readAtoms(requestData: unknown, output: string): ReadAtom[] {
  const data = requestData as { tool?: string; input?: unknown }
  const panel = data.tool === "panel_read_task_artifact"
  const inputs = artifactRequestValues(data.input).flatMap((value) => {
    const parsed = panel
      ? PanelArtifactReadReferenceInputSchema.safeParse({ action: "read_task_artifact", ...(value as object) })
      : ArtifactReadReferenceInputSchema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
  const result: ReadAtom[] = []
  for (const value of artifactResultValues(JSON.parse(output))) {
    const parsed = panel
      ? PanelArtifactReadReferenceFactSchema.safeParse(value)
      : ArtifactReadReferenceChunkSchema.safeParse(value)
    if (!parsed.success) continue
    const chunk = parsed.data
    const taskID = "taskID" in chunk && typeof chunk.taskID === "string" ? chunk.taskID : undefined
    const matches = inputs.filter(
      (input) =>
        input.artifact_locator_ref === chunk.artifact_locator_ref &&
        input.byte_offset === chunk.byte_start &&
        (!panel || ("taskID" in input && input.taskID === taskID)),
    )
    if (matches.length !== 1)
      throw new ArtifactReferenceResolutionError(
        chunk.artifact_read_ref,
        "Artifact result must bind exactly one submitted read item",
      )
    const input = matches[0]!
    const request = ArtifactReadReferenceInputSchema.parse({
      artifact_transport_version: 2,
      artifact_locator_ref: input.artifact_locator_ref,
      byte_offset: input.byte_offset,
      max_bytes: input.max_bytes,
      delivery: input.delivery,
    })
    const { artifact_transport_version, artifact_locator_ref, artifact_read_ref, ...fields } = chunk
    const {
      taskID: _taskID,
      task_observation: _taskObservation,
      ...canonical
    } = fields as typeof fields & {
      taskID?: string
      task_observation?: TaskObservationAnchor
    }
    result.push({
      request,
      chunk,
      taskID,
      observation: _taskObservation ? taskArtifactObservation({ task_observation: _taskObservation }) : undefined,
      fact: {
        request: ArtifactReadInputSchema.parse({
          locator: chunk.locator,
          byte_offset: request.byte_offset,
          max_bytes: request.max_bytes,
          delivery: request.delivery,
        }),
        chunk: ArtifactReadChunkSchema.parse(canonical),
      },
    })
  }
  return result
}

/** One Session-indexed pass, including deferred Permission results, for all batch atoms. */
function readRowsForSession(
  db: Database.TxOrDb,
  sessionID: string,
  scope?: ArtifactFactScope & { afterTimeCreated?: number },
  references?: readonly string[],
) {
  // Match normalizeToolResult before filtering by reference. A Permission
  // receipt stores the original return value, not the projected Tool state.
  const result = PermissionExecutionResultTable.result
  const output = sql<string>`CASE
    WHEN json_type(${ToolPartOutcomeTable.data}, '$.resultAttemptID') IS NOT 'text'
      THEN json_extract(${ToolPartOutcomeTable.data}, '$.output')
    WHEN json_type(${result}, '$.value.output') = 'text' THEN json_extract(${result}, '$.value.output')
    WHEN json_type(${result}, '$.value.text') = 'text' THEN json_extract(${result}, '$.value.text')
    WHEN json_type(${result}, '$.value.output') IS NOT NULL THEN json_extract(${result}, '$.value.output')
    ELSE json_extract(${result}, '$.value') END`
  return db
    .select({
      id: PartTable.id,
      request: PartTable.data,
      outcome: ToolPartOutcomeTable.data,
      storedResult: PermissionExecutionResultTable.result,
    })
    .from(MessageTable)
    .innerJoin(PartTable, eq(PartTable.message_id, MessageTable.id))
    .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, PartTable.id))
    .leftJoin(
      PermissionExecutionResultTable,
      eq(
        PermissionExecutionResultTable.attempt_id,
        sql<string>`json_extract(${ToolPartOutcomeTable.data}, '$.resultAttemptID')`,
      ),
    )
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        ...factScopeConditions(scope),
        ...(scope?.afterTimeCreated !== undefined ? [gt(PartTable.time_created, scope.afterTimeCreated)] : []),
        sql`json_extract(${PartTable.data}, '$.tool') IN ('artifact_read', 'panel_read_task_artifact')`,
        sql`json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'`,
        ...(references
          ? [
              sql`EXISTS (
          SELECT 1 FROM json_tree(CASE WHEN json_valid(${output}) THEN ${output} ELSE '{}' END) AS read_reference
          WHERE read_reference.key = 'artifact_read_ref' AND ${inArray(sql<string>`read_reference.value`, [...references])}
        )`,
            ]
          : []),
      ),
    )
    .orderBy(asc(PartTable.time_created), asc(PartTable.id))
    .limit(references ? references.length + 1 : -1)
    .all()
    .map((row) => {
      const outcome = row.outcome as ToolOutcomePartData
      let output: string | undefined
      if ("resultAttemptID" in outcome && outcome.resultAttemptID) {
        const stored = row.storedResult as { kind?: string; value?: unknown } | undefined
        if (stored?.kind !== "json") throw new Error("Artifact read references an invalid durable Permission result")
        output = normalizeToolResult(stored.value).output
      } else if ("output" in outcome) output = outcome.output
      if (typeof output !== "string") throw new Error("Completed Artifact read has no canonical string output")
      return { id: row.id, atoms: readAtoms(row.request, output) }
    })
}

export function completeArtifactReadLocatorsForSessionInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  options?: ArtifactFactScope & { afterTimeCreated?: number },
): ArtifactReadLocator[] {
  if (options?.afterTimeCreated !== undefined && options.after !== undefined) {
    throw new Error("Artifact read fact boundary must use either afterTimeCreated or after, not both.")
  }
  const facts = readRowsForSession(db, sessionID, options)
    .flatMap((row) => row.atoms)
    .map((atom) => atom.fact)
  return auditArtifactReadLocatorsFromFacts(facts).completeLocators
}

export type ArtifactSelectionFact = {
  locator: ArtifactReadLocator
  purpose: string
  references: ArtifactSelectionReference[]
}

function selectedArtifactFactsForSessionInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  options?: ArtifactFactScope,
): ArtifactSelectionFact[] {
  const rows = db
    .select({
      id: PartTable.id,
      messageID: PartTable.message_id,
      messageTimeCreated: MessageTable.time_created,
      request: PartTable.data,
      outcome: ToolPartOutcomeTable.data,
    })
    .from(PartTable)
    .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, PartTable.id))
    .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        ...factScopeConditions(options),
        sql`json_extract(${PartTable.data}, '$.type') = 'tool-request'`,
        sql`json_extract(${PartTable.data}, '$.tool') = 'artifact_select'`,
        sql`json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'`,
      ),
    )
    .orderBy(asc(PartTable.time_created), asc(PartTable.id))
    .all()
    .map((row) => ({
      ...row,
      canonicalOutput: completedToolOutcomeOutput(
        db,
        row.outcome as ToolOutcomePartData,
        () => `Completed artifact_select tool part ${row.id}`,
      ),
    }))
  const facts = new Map<string, ArtifactSelectionFact>()
  for (const row of rows) {
    const state = { input: (row.request as { input?: unknown }).input, output: row.canonicalOutput }
    if (typeof state.output !== "string") {
      throw new Error(`Completed artifact_select tool part ${row.id} has no canonical string output.`)
    }
    let decoded: unknown
    try {
      decoded = JSON.parse(state.output)
    } catch (cause) {
      throw new Error(`Completed artifact_select tool part ${row.id} output is not JSON.`, { cause })
    }
    const transportVersion =
      state.input && typeof state.input === "object" && !Array.isArray(state.input)
        ? (state.input as { artifact_transport_version?: unknown }).artifact_transport_version
        : undefined
    let canonical: ArtifactSelectOutput
    let reference: ArtifactSelectionReference | undefined
    let readReference: string | undefined
    if (transportVersion === 2) {
      const selected = ArtifactSelectReferenceInputSchema.parse(state.input)
      const output = ArtifactSelectReferenceOutputSchema.parse(decoded)
      canonical = output.selection
      reference = output.artifact_selection_ref
      readReference = selected.artifact_read_ref
      if (canonical.purpose !== selected.purpose) {
        throw new Error(`Completed artifact_select tool part ${row.id} output differs from its input.`)
      }
    } else {
      const selected = ArtifactSelectInputSchema.parse(state.input)
      canonical = ArtifactSelectOutputSchema.parse(decoded)
      if (
        artifactReadLocatorKey(canonical.locator) !== artifactReadLocatorKey(selected.locator) ||
        canonical.purpose !== selected.purpose
      ) {
        throw new Error(`Completed artifact_select tool part ${row.id} output differs from its input.`)
      }
    }
    const key = artifactReadLocatorKey(canonical.locator)
    const selectionScope = assistantActionFactScopeInTransaction(db, sessionID, row.messageID, row.id)
    const reads = workerReadFacts(db, sessionID, selectionScope)
    if (!reads.complete.has(key)) {
      throw new Error(
        `Completed artifact_select tool part ${row.id} selected a locator that was not completely read in the same Turn.`,
      )
    }
    if (readReference) {
      const prior = reads.byReference.get(readReference)
      if (!prior || artifactReadLocatorKey(prior) !== key) {
        throw new Error(`Completed artifact_select tool part ${row.id} does not reference its canonical prior read.`)
      }
    }
    const factKey = `${key}\0${canonical.purpose}`
    const prior = facts.get(factKey)
    const references = new Set(prior?.references ?? [])
    if (reference) references.add(reference)
    facts.set(factKey, {
      locator: canonical.locator,
      purpose: canonical.purpose,
      references: [...references].sort(),
    })
  }
  return [...facts.values()].sort(
    (left, right) =>
      artifactReadLocatorKey(left.locator).localeCompare(artifactReadLocatorKey(right.locator)) ||
      left.purpose.localeCompare(right.purpose),
  )
}

function workerReadFacts(db: Database.TxOrDb, sessionID: string, scope: ArtifactFactScope) {
  const byReference = new Map<string, ArtifactReadLocator>()
  const facts: ArtifactReadWindowFact[] = []
  for (const row of readRowsForSession(db, sessionID, scope)) {
    for (const { taskID, chunk, fact } of row.atoms) {
      if (taskID !== undefined) continue
      const reference = chunk.artifact_read_ref
      const prior = byReference.get(reference)
      if (prior && artifactReadLocatorKey(prior) !== artifactReadLocatorKey(chunk.locator)) {
        throw new ArtifactReferenceAmbiguityError(reference, "Persisted Artifact read reference is ambiguous")
      }
      byReference.set(reference, chunk.locator)
      facts.push(fact)
    }
  }
  // The coverage audit already returns unique locators in canonical order.
  const complete = new Map(auditArtifactReadLocatorsFromFacts(facts).completeLocators
    .map(locator => [artifactReadLocatorKey(locator), locator] as const))
  return { byReference, complete }
}

export function publicationEvidenceInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; assistantMessageID: string; toolPartID: string; references: readonly string[] },
) {
  const scope = assistantActionFactScopeInTransaction(db, input.sessionID, input.assistantMessageID, input.toolPartID)
  const { byReference, complete } = workerReadFacts(db, input.sessionID, scope)
  const selected = new Set<string>()
  for (const reference of input.references) {
    const locator = byReference.get(reference)
    const key = locator && artifactReadLocatorKey(locator)
    if (!key || !complete.has(key)) {
      throw new ArtifactReferenceResolutionError(
        reference,
        `Artifact read reference is not backed by complete persisted reads in the current physical Turn of Session ${input.sessionID}`,
      )
    }
    selected.add(key)
  }
  return {
    observedArtifactLocators: [...complete.values()],
    sourceArtifactLocators: [...complete].flatMap(([key, locator]) => selected.has(key) ? [locator] : []),
  }
}

export function resolvePanelArtifactReadReferencesBeforeActionInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    assistantMessageID: string
    toolPartID: string
    taskID: string
    observation: TaskArtifactObservation
    references: readonly z.infer<typeof ArtifactReadReferenceSchema>[]
  },
): Map<string, ArtifactReadLocator> {
  const resolved = new Map<string, ArtifactReadLocator>()
  if (!input.references.length) return resolved
  const scope = assistantActionFactScopeInTransaction(db, input.sessionID, input.assistantMessageID, input.toolPartID)
  const byReference = new Map<string, { locator: ArtifactReadLocator; observation: TaskArtifactObservation }>()
  const facts: ArtifactReadWindowFact[] = []
  for (const row of readRowsForSession(db, input.sessionID, scope)) {
    for (const { taskID, observation, chunk, fact } of row.atoms) {
      if (taskID !== input.taskID || !observation) continue
      const reference = chunk.artifact_read_ref
      const prior = byReference.get(reference)
      if (prior && (artifactReadLocatorKey(prior.locator) !== artifactReadLocatorKey(chunk.locator) ||
        !sameTaskArtifactObservation(prior.observation, observation))) {
        throw new ArtifactReferenceAmbiguityError(reference,
          `Persisted panel Artifact read reference is ambiguous for Task ${input.taskID}`)
      }
      byReference.set(reference, { locator: chunk.locator, observation })
      if (sameTaskArtifactObservation(observation, input.observation)) facts.push(fact)
    }
  }
  const complete = new Set(auditArtifactReadLocatorsFromFacts(facts).completeLocators.map(artifactReadLocatorKey))
  for (const reference of input.references) {
    const resolvedReference = byReference.get(reference)
    if (
      !resolvedReference ||
      !sameTaskArtifactObservation(resolvedReference.observation, input.observation) ||
      !complete.has(artifactReadLocatorKey(resolvedReference.locator))
    ) {
      throw new ArtifactReferenceResolutionError(
        reference,
        `Panel Artifact read reference is not backed by a complete persisted read for Task ${input.taskID} at the requested Task observation in the current physical Turn of Session ${input.sessionID}`,
      )
    }
    resolved.set(reference, resolvedReference.locator)
  }
  return resolved
}

export type MissionArtifactReadAcceptanceInput = {
  taskID: string
  taskObservation: TaskObservationAnchor
  references: readonly z.infer<typeof ArtifactReadReferenceSchema>[]
}

export type MissionArtifactReadAcceptanceResolution = {
  taskID: string
  evidenceLocators: ArtifactReadLocator[]
}

export function resolveMissionArtifactReadAcceptancesBeforeCompletionInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    assistantMessageID: string
    toolPartID: string
    acceptances: readonly MissionArtifactReadAcceptanceInput[]
  },
): MissionArtifactReadAcceptanceResolution[] {
  if (input.acceptances.length === 0) return []
  const scope = assistantActionFactScopeInTransaction(db, input.sessionID, input.assistantMessageID, input.toolPartID)
  const acceptanceByTaskID = new Map<string, MissionArtifactReadAcceptanceInput>()
  const acceptanceByReference = new Map<string, MissionArtifactReadAcceptanceInput>()
  for (const acceptance of input.acceptances) {
    if (acceptanceByTaskID.has(acceptance.taskID)) {
      throw new Error(`Mission completion repeats Task ${acceptance.taskID}.`)
    }
    acceptanceByTaskID.set(acceptance.taskID, acceptance)
    for (const reference of acceptance.references) {
      if (acceptanceByReference.has(reference)) {
        throw new ArtifactReferenceAmbiguityError(reference, "Mission completion repeats one Artifact read reference")
      }
      acceptanceByReference.set(reference, acceptance)
    }
  }
  const references = [...acceptanceByReference.keys()]
  if (references.length === 0)
    return input.acceptances.map((acceptance) => ({ taskID: acceptance.taskID, evidenceLocators: [] }))

  const factsByTaskID = new Map<string, ArtifactReadWindowFact[]>()
  const locatorByReference = new Map<string, ArtifactReadLocator>()
  for (const row of readRowsForSession(db, input.sessionID, { before: scope.before }, references)) {
    for (const atom of row.atoms) {
      const reference = atom.chunk.artifact_read_ref
      const acceptance = acceptanceByReference.get(reference)
      if (!acceptance) continue
      if (locatorByReference.has(reference))
        throw new ArtifactReferenceAmbiguityError(reference, "Persisted Mission Artifact read reference is ambiguous")
      if (
        atom.taskID !== acceptance.taskID ||
        !atom.observation ||
        !sameTaskObservationAnchor(atom.observation.task_observation, acceptance.taskObservation)
      ) {
        throw new ArtifactReferenceResolutionError(
          reference,
          "Artifact read does not belong to the accepted Task observation",
        )
      }
      const facts = factsByTaskID.get(acceptance.taskID) ?? []
      facts.push(atom.fact)
      factsByTaskID.set(acceptance.taskID, facts)
      locatorByReference.set(reference, atom.chunk.locator)
    }
  }

  return input.acceptances.map((acceptance) => {
    const complete = new Set(
      auditArtifactReadLocatorsFromFacts(factsByTaskID.get(acceptance.taskID) ?? []).completeLocators.map((locator) =>
        artifactReadLocatorKey(locator),
      ),
    )
    const resolved = new Map<string, ArtifactReadLocator>()
    for (const reference of acceptance.references) {
      const locator = locatorByReference.get(reference)
      if (!locator || !complete.has(artifactReadLocatorKey(locator))) {
        throw new ArtifactReferenceResolutionError(
          reference,
          `Mission Artifact read reference set does not completely cover its exact current occurrence for Task ${acceptance.taskID}`,
        )
      }
      resolved.set(artifactReadLocatorKey(locator), locator)
    }
    return {
      taskID: acceptance.taskID,
      evidenceLocators: [...resolved.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, locator]) => locator),
    }
  })
}

export function selectedArtifactLocatorsBeforePublicationInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; assistantMessageID: string; toolPartID: string },
): ArtifactReadLocator[] {
  const scope = assistantActionFactScopeInTransaction(db, input.sessionID, input.assistantMessageID, input.toolPartID)
  const selected = new Map<string, ArtifactReadLocator>()
  for (const fact of selectedArtifactFactsForSessionInTransaction(db, input.sessionID, scope)) {
    selected.set(artifactReadLocatorKey(fact.locator), fact.locator)
  }
  return [...selected.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, locator]) => locator)
}

export function artifactProvenanceForSessionInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  options?: ArtifactFactScope,
) {
  const observedArtifactLocators = completeArtifactReadLocatorsForSessionInTransaction(db, sessionID, options)
  const selections = selectedArtifactFactsForSessionInTransaction(db, sessionID, options)
  const selected = new Map<string, ArtifactReadLocator>()
  for (const fact of selections) selected.set(artifactReadLocatorKey(fact.locator), fact.locator)
  return {
    observedArtifactLocators,
    sourceArtifactLocators: [...selected.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, locator]) => locator),
    selections,
  }
}

export function artifactProvenanceForAgentTurnInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  finalAssistantMessageID: string,
) {
  const scope = assistantTurnFactScopeInTransaction(db, sessionID, finalAssistantMessageID)
  return artifactProvenanceForSessionInTransaction(db, sessionID, scope)
}

export function artifactProvenanceFactHighWatermarkForSessionInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
): { timeCreated: number; partID: string } | undefined {
  const row = db
    .select({ partID: PartTable.id, timeCreated: PartTable.time_created })
    .from(PartTable)
    .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${PartTable.data}, '$.type') = 'tool-request'`,
        sql`json_extract(${PartTable.data}, '$.tool') IN ('artifact_read', 'artifact_select', 'panel_query_task_artifacts', 'panel_read_task_artifact')`,
      ),
    )
    .orderBy(desc(PartTable.time_created), desc(PartTable.id))
    .limit(1)
    .get()
  return row ? { timeCreated: row.timeCreated, partID: row.partID } : undefined
}
