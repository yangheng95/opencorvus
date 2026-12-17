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
import { PermissionExecutionResultTable } from "@/permission/permission.sql"
import type { Database } from "@/storage/db"
import { and, asc, desc, eq, gt, inArray, sql, type SQL } from "drizzle-orm"
import { isDeepStrictEqual } from "node:util"
import { compareCanonicalStrings } from "@/util/canonical-digest"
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

const assistantFields = {
  firstInputID: firstInputID(),
  agent: sql<string | null>`CASE WHEN json_extract(${MessageTable.data}, '$.role') = 'assistant'
    THEN json_extract(${MessageTable.data}, '$.agent') END`,
}

// Keep each request tied to its own step, even on a retained multi-step assistant.
const actionFields = {
  ...assistantFields,
  step: sql<string | null>`(
    SELECT json_array(p.time_created, p.id) FROM ${SessionPartTable} AS p INDEXED BY part_message_time_idx
    WHERE p.message_id = ${PartTable.message_id} AND json_extract(p.data, '$.type') = 'step-start'
      AND (p.time_created, p.id) < (${PartTable.time_created}, ${PartTable.id})
    ORDER BY p.time_created DESC, p.id DESC LIMIT 1
  )`,
}

type AssistantOwner = { firstInputID?: string; agent?: string | null }

function assistantTurn<T extends AssistantOwner>(sessionID: string, assistantMessageID: string, row?: T) {
  if (typeof row?.firstInputID !== "string" || typeof row.agent !== "string") {
    throw new Error(
      `Artifact provenance requires persisted assistant message ${assistantMessageID} in Session ${sessionID}.`,
    )
  }
  return { turn: { firstInputID: row.firstInputID, agent: row.agent }, row }
}

function assistantTurnFactScopeInTransaction(db: Database.TxOrDb, sessionID: string, assistantMessageID: string) {
  const owner = db.select({ ...assistantFields, timeCreated: MessageTable.time_created }).from(MessageTable)
    .where(and(eq(MessageTable.session_id, sessionID), eq(MessageTable.id, assistantMessageID))).get()
  const { turn, row } = assistantTurn(sessionID, assistantMessageID, owner)
  return { turn, throughMessage: { timeCreated: row.timeCreated, messageID: assistantMessageID } }
}

function actionScope(
  sessionID: string,
  assistantMessageID: string,
  toolPartID: string,
  action?: AssistantOwner & { id: string | null; step?: string | null },
) {
  const { turn, row } = assistantTurn(sessionID, assistantMessageID, action)
  if (row.id !== toolPartID) {
    throw new Error(
      `Artifact provenance requires persisted Tool Part ${toolPartID} on assistant ${assistantMessageID} in Session ${sessionID}.`,
    )
  }
  if (row.step == null) {
    throw new Error(
      `Artifact provenance requires a persisted Provider step boundary before Tool Part ${toolPartID} on assistant ${assistantMessageID}.`,
    )
  }
  const [timeCreated, partID]: [number, string] = JSON.parse(row.step)
  return { turn, before: { timeCreated, partID } }
}

export function assistantActionFactScopeInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  assistantMessageID: string,
  toolPartID: string,
) {
  const row = db.select({ ...actionFields, id: PartTable.id }).from(MessageTable)
    .leftJoin(PartTable, and(eq(PartTable.message_id, MessageTable.id), eq(PartTable.id, toolPartID)))
    .where(and(eq(MessageTable.session_id, sessionID), eq(MessageTable.id, assistantMessageID))).get()
  return actionScope(sessionID, assistantMessageID, toolPartID, row)
}

function completedArtifactTools(
  db: Database.TxOrDb,
  sessionID: string,
  scope: (ArtifactFactScope & { afterTimeCreated?: number }) | undefined,
  tools: readonly string[],
  options?: { filter?: SQL; includeAction?: boolean },
) {
  return db
    .select({
      id: PartTable.id,
      messageID: PartTable.message_id,
      request: PartTable.data,
      requested: PartTable.time_created,
      completed: ToolPartOutcomeTable.time_created,
      outcome: ToolPartOutcomeTable.data,
      storedResult: PermissionExecutionResultTable.result,
      ...(options?.includeAction ? actionFields : {}),
    })
    .from(PartTable)
    .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
    .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, PartTable.id))
    .leftJoin(
      PermissionExecutionResultTable,
      eq(PermissionExecutionResultTable.attempt_id, sql<string>`json_extract(${ToolPartOutcomeTable.data}, '$.resultAttemptID')`),
    )
    .where(and(
      eq(MessageTable.session_id, sessionID),
      ...factScopeConditions(scope),
      scope?.afterTimeCreated !== undefined ? gt(PartTable.time_created, scope.afterTimeCreated) : undefined,
      sql`json_extract(${PartTable.data}, '$.type') = 'tool-request'`,
      inArray(sql<string>`json_extract(${PartTable.data}, '$.tool')`, [...tools]),
      sql`json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'`,
      options?.filter,
    ))
    .orderBy(asc(PartTable.time_created), asc(PartTable.id))
}

function decodeArtifactOutput(
  row: { id: string; outcome: ToolOutcomePartData; storedResult: unknown },
  tool: string,
): unknown {
  const label = () => `Completed ${tool} tool part ${row.id}`
  const output = completedToolOutcomeOutput(row.outcome, row.storedResult, label)
  if (typeof output !== "string") throw new Error(`${label()} has no canonical string output.`)
  try {
    return JSON.parse(output)
  } catch (cause) {
    throw new Error(`${label()} output is not JSON.`, { cause })
  }
}

/** Match the recorded tool input within the producer's accepted input chain. */
export function completedToolIdentityForTurnInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; finalMessageID: string; tool: string; args: unknown },
) {
  const scope = assistantTurnFactScopeInTransaction(db, input.sessionID, input.finalMessageID)
  const row = completedArtifactTools(db, input.sessionID, scope, [input.tool])
    .all()
    .findLast(row => isDeepStrictEqual(row.request.input, input.args))
  if (!row) {
    throw new Error(`No matching completed ${input.tool} in the Turn of ${input.finalMessageID}`)
  }
  return { message_id: row.messageID, part_id: row.id, call_id: row.request.callID }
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
  const rows = completedArtifactTools(db, input.sessionID, scope, input.toolNames).all()
  return rows.flatMap(row => {
    if (input.acceptInput && !input.acceptInput(row.request.input)) return []
    return [decodeArtifactOutput(row, input.toolNames.join("/"))]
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

function readAtoms(requestData: unknown, output: unknown): ReadAtom[] {
  const data = requestData as { tool?: string; input?: unknown }
  const panel = data.tool === "panel_read_task_artifact"
  const inputs = artifactRequestValues(data.input).flatMap((value) => {
    const parsed = panel
      ? PanelArtifactReadReferenceInputSchema.safeParse({ action: "read_task_artifact", ...(value as object) })
      : ArtifactReadReferenceInputSchema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
  const result: ReadAtom[] = []
  for (const value of artifactResultValues(output)) {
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
  const filter = references
    ? sql`EXISTS (
        SELECT 1 FROM json_tree(CASE WHEN json_valid(${output}) THEN ${output} ELSE '{}' END) AS read_reference
        WHERE read_reference.key = 'artifact_read_ref' AND ${inArray(sql<string>`read_reference.value`, [...references])}
      )`
    : undefined
  return completedArtifactTools(db, sessionID, scope, ["artifact_read", "panel_read_task_artifact"], {
    filter,
  })
    .limit(references ? references.length + 1 : -1)
    .all()
    .map(row => ({
      id: row.id, requested: row.requested, completed: row.completed,
      atoms: readAtoms(row.request, decodeArtifactOutput(row, row.request.tool)),
    }))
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

function* selectionReads(db: Database.TxOrDb, sessionID: string, scope?: ArtifactFactScope) {
  const selections = completedArtifactTools(db, sessionID, scope, ["artifact_select"], {
    includeAction: true,
  }).all().map(row => ({ row, ...actionScope(sessionID, row.messageID, row.id, row) }))
  for (const group of Map.groupBy(selections, action => JSON.stringify(action.turn)).values()) {
    group.sort((a, b) => a.before.timeCreated - b.before.timeCreated ||
      compareCanonicalStrings(a.before.partID, b.before.partID))
    const { turn, before } = group[group.length - 1]!
    // A request is visible only after both its own position and its outcome.
    const receipts = readRowsForSession(db, sessionID, { turn, before }).sort((a, b) =>
      Math.max(a.requested, a.completed) - Math.max(b.requested, b.completed) ||
      a.requested - b.requested || compareCanonicalStrings(a.id, b.id))
    let count = 0
    let reads: ReturnType<typeof workerReadFacts> | undefined
    for (const { row, before } of group) {
      const previous = count
      while (count < receipts.length) {
        const receipt = receipts[count]!
        if (receipt.completed > before.timeCreated || receipt.requested > before.timeCreated ||
          (receipt.requested === before.timeCreated && receipt.id >= before.partID)) break
        count++
      }
      if (!reads || count !== previous) reads = workerReadFacts(receipts.slice(0, count))
      yield { row, reads }
    }
  }
}

function selectedArtifactFactsForSessionInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  options?: ArtifactFactScope,
): ArtifactSelectionFact[] {
  const facts = new Map<string, { locator: ArtifactReadLocator; purpose: string; references: Set<ArtifactSelectionReference> }>()
  for (const { row, reads } of selectionReads(db, sessionID, options)) {
    const input = row.request.input
    const decoded = decodeArtifactOutput(row, "artifact_select")
    const transportVersion =
      input && typeof input === "object" && !Array.isArray(input)
        ? (input as { artifact_transport_version?: unknown }).artifact_transport_version
        : undefined
    let canonical: ArtifactSelectOutput
    let reference: ArtifactSelectionReference | undefined
    let readReference: string | undefined
    if (transportVersion === 2) {
      const selected = ArtifactSelectReferenceInputSchema.parse(input)
      const output = ArtifactSelectReferenceOutputSchema.parse(decoded)
      canonical = output.selection
      reference = output.artifact_selection_ref
      readReference = selected.artifact_read_ref
      if (canonical.purpose !== selected.purpose) {
        throw new Error(`Completed artifact_select tool part ${row.id} output differs from its input.`)
      }
    } else {
      const selected = ArtifactSelectInputSchema.parse(input)
      canonical = ArtifactSelectOutputSchema.parse(decoded)
      if (
        artifactReadLocatorKey(canonical.locator) !== artifactReadLocatorKey(selected.locator) ||
        canonical.purpose !== selected.purpose
      ) {
        throw new Error(`Completed artifact_select tool part ${row.id} output differs from its input.`)
      }
    }
    const key = artifactReadLocatorKey(canonical.locator)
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
    const fact = facts.get(factKey) ?? { ...canonical, references: new Set<ArtifactSelectionReference>() }
    if (reference) fact.references.add(reference)
    facts.set(factKey, fact)
  }
  return Array.from(facts.values(), fact => ({ ...fact, references: [...fact.references].sort() })).sort(
    (left, right) =>
      artifactReadLocatorKey(left.locator).localeCompare(artifactReadLocatorKey(right.locator)) ||
      left.purpose.localeCompare(right.purpose),
  )
}

function workerReadFacts(rows: ReturnType<typeof readRowsForSession>) {
  const byReference = new Map<string, ArtifactReadLocator>()
  const facts: ArtifactReadWindowFact[] = []
  for (const row of rows) {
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
  const { byReference, complete } = workerReadFacts(readRowsForSession(db, input.sessionID, scope))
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
