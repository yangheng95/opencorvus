import { asSchema, type Tool as AITool } from "ai"
import { and, asc, eq, inArray, lt, or, sql } from "drizzle-orm"
import type { Provider } from "@/provider/provider"
import { Database } from "@/storage/db"
import { Message, Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { MessageTable, ToolPartOutcomeTable, ToolPartRequestTable } from "@/session/session.sql"
import { projectToolPartInTransaction } from "@/session/tool-part-facts"
import { EXACT_CAPABILITY_NAME_SCORE, projectCapabilityCatalogSearch } from "./catalog"
import { CAPABILITY_SEARCH_MAX_ITEMS, CapabilitySearchInput, type CapabilityDescriptor } from "./descriptor"
import type { LiveCapabilityCatalog } from "./catalog-binding"
import { harnessGrantAllows, type HarnessGrantSet, type HarnessProjection } from "./harness-projection"
import {
  assertCapabilityToolDefinitionBudget,
  CAPABILITY_REVEAL_RECEIPT_METADATA_KEY,
  CapabilityRevealReceiptV3,
  ActivatedCapability,
  CorruptCapabilityRevealError,
  createCapabilityRevealReceipt,
  foldCapabilityRevealReceipts,
  matchesPermanentBaseDefinition,
  providerToolDefinitionChars,
  providerToolDefinitionDigest,
  providerToolDefinitionTokens,
  reduceCapabilityRevealCandidate,
  type CapabilityRevealBaseDefinition,
  type NormalizedProviderToolDefinition,
  type PriorSessionRevealedCapability,
} from "./reveal-receipt"
import { canonicalJSONValue, compareCanonicalStrings } from "@/util/canonical-digest"
import { TOOL_SELF_COMMITTED_METADATA_KEY } from "@/tool/execution-mode"
import { CapabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { capabilityRecoveryGuidance } from "./recovery-guidance"

export const CAPABILITY_REVEAL_OWNER_EXTRA_KEY = "opencorvusCapabilityRevealOwnerV2" as const

type MaterializedExecutable = {
  providerName: string
  executableRef: CapabilityRef
  tool: AITool
}

export interface CapabilityRevealOwner {
  execute(
    rawInput: unknown,
    context: { callID?: string; messageID: string; sessionID: string; toolPartID: string },
  ): Promise<{
    title: string
    output: string
    metadata: Record<string, unknown>
  }>
}

export type MissionCapabilitySearchAuthority = {
  productPillar: "code" | "work"
  heldExpertSquadCount: number
}

export class CapabilityRevealConflictError extends Error {
  override readonly name = "CapabilityRevealConflictError"
}

export class CapabilityRevealAuthorizationError extends Error {
  override readonly name = "CapabilityRevealAuthorizationError"

  constructor(
    public readonly code: "execution_not_granted",
    message: string,
  ) {
    super(message)
  }
}

function behaviorExecutableRef(descriptor: CapabilityDescriptor): CapabilityRef {
  const behavior = descriptor.behavior
  switch (behavior.kind) {
    case "call_tool":
      return behavior.tool_ref
    case "open_skill":
    case "open_mission_skill":
      return behavior.loader_tool_ref
    case "create_task":
    case "inspect_mcp":
    case "open_mcp_prompt":
    case "open_mcp_resource":
    case "manage":
      return behavior.action_tool_ref
    case "unavailable":
      throw new Error(
        `Capability ${CapabilityRefCodec.encode(descriptor.ref)} has no executable behavior (${behavior.reason_code}).`,
      )
  }
}

export function normalizedProviderToolDefinition(
  providerName: string,
  tool: AITool,
): NormalizedProviderToolDefinition {
  const description = typeof tool.description === "string" ? tool.description : ""
  const inputSchema = (tool as { inputSchema?: unknown }).inputSchema
  if (inputSchema === undefined || inputSchema === null) {
    throw new Error(`Capability executable ${providerName} has no Provider input schema.`)
  }
  const schema = asSchema(inputSchema as never).jsonSchema ?? {}
  return {
    name: providerName,
    description,
    input_schema: JSON.parse(JSON.stringify(schema)),
    strict: (tool as { strict?: unknown }).strict === true,
  }
}

interface CatalogEncodedIndex {
  readonly descriptorsByRef: Map<string, CapabilityDescriptor[]>
  readonly viewsByRef: Map<string, LiveCapabilityCatalog["snapshot"]["views"][number]>
}

const catalogEncodedIndexCache = new WeakMap<object, CatalogEncodedIndex>()

function encodedCatalogIndex(catalog: LiveCapabilityCatalog): CatalogEncodedIndex {
  const existing = catalogEncodedIndexCache.get(catalog.snapshot)
  if (existing) return existing
  const descriptorsByRef = new Map<string, CapabilityDescriptor[]>()
  for (const descriptor of catalog.snapshot.descriptors) {
    const encoded = CapabilityRefCodec.encode(descriptor.ref)
    const bucket = descriptorsByRef.get(encoded)
    if (bucket) bucket.push(descriptor)
    else descriptorsByRef.set(encoded, [descriptor])
  }
  const viewsByRef = new Map<string, LiveCapabilityCatalog["snapshot"]["views"][number]>()
  for (const view of catalog.snapshot.views) {
    const encoded = CapabilityRefCodec.encode(view.descriptor_ref)
    if (!viewsByRef.has(encoded)) viewsByRef.set(encoded, view)
  }
  const built: CatalogEncodedIndex = { descriptorsByRef, viewsByRef }
  catalogEncodedIndexCache.set(catalog.snapshot, built)
  return built
}

export function exactLiveCapabilityDescriptor(
  catalog: LiveCapabilityCatalog,
  ref: CapabilityRef,
): CapabilityDescriptor {
  const encoded = CapabilityRefCodec.encode(ref)
  const matches = encodedCatalogIndex(catalog).descriptorsByRef.get(encoded) ?? []
  if (matches.length !== 1) throw new Error(`Live catalog publishes ${matches.length} descriptors for ${encoded}.`)
  return matches[0]!
}

function assertRevealable(
  catalog: LiveCapabilityCatalog,
  requested: CapabilityRef,
  recovery: string,
): CapabilityDescriptor {
  const encoded = CapabilityRefCodec.encode(requested)
  const index = encodedCatalogIndex(catalog)
  const matches = index.descriptorsByRef.get(encoded)
  if (!matches || matches.length === 0) {
    throw new Error(`Capability ${encoded} is not present in the current catalog. ${recovery}`)
  }
  if (matches.length !== 1) {
    throw new Error(`Live catalog publishes ${matches.length} descriptors for ${encoded}.`)
  }
  const descriptor = matches[0]!
  const view = index.viewsByRef.get(encoded)
  if (!view || !view.discoverable_by.includes(catalog.snapshot.context.caller)) {
    throw new Error(`Capability ${encoded} is not discoverable by ${catalog.snapshot.context.caller}. ${recovery}`)
  }
  if (view.availability === "denied" || view.availability === "requires_auth" || view.availability === "unavailable") {
    throw new Error(
      `Capability ${encoded} is ${view.availability} and cannot be activated. next_owner=${JSON.stringify(view.next_owner)}. ${recovery}`,
    )
  }
  if (view.next_owner.kind === "open_settings" || view.next_owner.kind === "unavailable") {
    throw new Error(
      `Capability ${encoded} has no executable next owner: ${JSON.stringify(view.next_owner)}. ${recovery}`,
    )
  }
  return descriptor
}

export function hasExecutableCapabilityGrant(
  catalog: LiveCapabilityCatalog,
  harness: HarnessGrantSet | HarnessProjection,
  requested: CapabilityRef,
  executable: CapabilityRef,
): boolean {
  const target = CapabilityRefCodec.encode(executable)
  const direct = harness.grants.find((grant) => CapabilityRefCodec.encode(grant.ref) === target)
  if (direct && harnessGrantAllows(direct, "execute")) return true
  if (
    executable.kind === "mcp_tool" &&
    catalog.mcpToolParentBindings.some((binding) => {
      if (CapabilityRefCodec.encode(binding.tool_ref) !== target) return false
      const parent = CapabilityRefCodec.encode(binding.server_ref)
      return harness.grants.some(
        (grant) =>
          CapabilityRefCodec.encode(grant.ref) === parent &&
          harnessGrantAllows(grant, "execute") &&
          grant.descendant_scope?.includes("mcp_tool"),
      )
    })
  ) {
    return true
  }
  const requestedID = CapabilityRefCodec.encode(requested)
  const requestedGrant = harness.grants.find((grant) => CapabilityRefCodec.encode(grant.ref) === requestedID)
  if (
    requestedGrant &&
    harnessGrantAllows(requestedGrant, "execute") &&
    (requested.kind === "skill" || requested.kind === "mission_skill") &&
    executable.kind === "tool"
  ) {
    return true
  }
  return false
}

function assertExecutableGrant(
  catalog: LiveCapabilityCatalog,
  harness: HarnessGrantSet | HarnessProjection,
  requested: CapabilityRef,
  executable: CapabilityRef,
  recovery: string,
): void {
  if (hasExecutableCapabilityGrant(catalog, harness, requested, executable)) return
  const target = CapabilityRefCodec.encode(executable)
  throw new CapabilityRevealAuthorizationError(
    "execution_not_granted",
    `Current harness grants do not authorize execution of ${target}. ${recovery}`,
  )
}

function occurrenceAssistantMessageIDsInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  occurrenceID: string,
): string[] {
  return db
    .select({ id: MessageTable.id })
    .from(MessageTable)
    .where(
      and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        sql`json_extract(${MessageTable.data}, '$.parentID') = ${occurrenceID}`,
      ),
    )
    .all()
    .map((row) => row.id)
}

function transactionParts(db: Database.TxOrDb, sessionID: string, occurrenceID: string): Message.ToolPart[] {
  const messageIDs = occurrenceAssistantMessageIDsInTransaction(db, sessionID, occurrenceID)
  if (messageIDs.length === 0) return []
  return db
    .select()
    .from(ToolPartRequestTable)
    .where(inArray(ToolPartRequestTable.message_id, messageIDs))
    .all()
    .flatMap((row) => {
      const part = projectToolPartInTransaction(db, row)
      return part ? [part] : []
    })
}

export async function capabilityRevealOccurrenceParts(input: {
  sessionID: string
  occurrenceID: string
}): Promise<Message.Part[]> {
  const messageIDs = Database.use((db) =>
    occurrenceAssistantMessageIDsInTransaction(db, input.sessionID, input.occurrenceID),
  )
  return (await Promise.all(messageIDs.map((messageID) => MessageStore.parts(messageID)))).flat()
}

/**
 * Queries completed `capability_search` receipts across the full persisted
 * Session history (including pre-compaction turns hidden by
 * `Message.filterCompacted`) strictly before `occurrenceID`, so activated
 * capabilities remain monotonically mounted across compaction checkpoints.
 */
export function persistedPriorSessionRevealedCapabilities(input: {
  sessionID: string
  agentID: string
  occurrenceID: string
}): PriorSessionRevealedCapability[] {
  try {
    return Database.use((db) => {
      const boundary = db
        .select({ id: MessageTable.id, timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(and(eq(MessageTable.session_id, input.sessionID), eq(MessageTable.id, input.occurrenceID)))
        .get()

      const conditions = [
        eq(MessageTable.session_id, input.sessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        sql`json_extract(${MessageTable.data}, '$.agent') = ${input.agentID}`,
        sql`json_extract(${MessageTable.data}, '$.parentID') != ${input.occurrenceID}`,
        sql`json_extract(${ToolPartRequestTable.data}, '$.tool') = 'capability_search'`,
        sql`json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'`,
      ]
      if (boundary) {
        conditions.push(
          or(
            lt(MessageTable.time_created, boundary.timeCreated),
            and(eq(MessageTable.time_created, boundary.timeCreated), lt(MessageTable.id, boundary.id)),
          )!,
        )
      }

      const rows = db
        .select({
          parentID: sql<string | null>`json_extract(${MessageTable.data}, '$.parentID')`,
          callID: sql<string | null>`json_extract(${ToolPartRequestTable.data}, '$.callID')`,
          outcomeData: ToolPartOutcomeTable.data,
        })
        .from(ToolPartRequestTable)
        .innerJoin(MessageTable, eq(MessageTable.id, ToolPartRequestTable.message_id))
        .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
        .where(and(...conditions))
        .orderBy(
          asc(MessageTable.time_created),
          asc(MessageTable.id),
          asc(ToolPartRequestTable.time_created),
          asc(ToolPartRequestTable.id),
        )
        .all()

      const candidates = new Map<string, PriorSessionRevealedCapability>()
      const receiptsByOccurrence = new Map<string, CapabilityRevealReceiptV3[]>()
      for (const row of rows) {
        if (!row.parentID || !row.callID || row.outcomeData.outcome !== "completed") continue
        const rawReceipt = row.outcomeData.metadata?.[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]
        const parsed = CapabilityRevealReceiptV3.safeParse(rawReceipt)
        if (!parsed.success) continue
        const receipt = parsed.data
        if (receipt.occurrence_id !== row.parentID || receipt.search_call_id !== row.callID) continue
        let bucket = receiptsByOccurrence.get(row.parentID)
        if (!bucket) {
          bucket = []
          receiptsByOccurrence.set(row.parentID, bucket)
        }
        bucket.push(receipt)
      }

      for (const receipts of receiptsByOccurrence.values()) {
        receipts.sort((left, right) => left.revision - right.revision)
        for (const receipt of receipts) {
          for (const activation of receipt.activated) {
            const key = CapabilityRefCodec.encode(activation.executable_ref)
            if (candidates.has(key)) continue
            candidates.set(key, {
              requestedRef: activation.requested_ref,
              executableRef: activation.executable_ref,
              providerName: activation.provider_name,
            })
          }
        }
      }
      return [...candidates.values()]
    })
  } catch {
    return []
  }
}

function toolPartByID(db: Database.TxOrDb, messageID: string, partID: string): Message.ToolPart {
  const row = db
    .select()
    .from(ToolPartRequestTable)
    .where(and(eq(ToolPartRequestTable.id, partID), eq(ToolPartRequestTable.message_id, messageID)))
    .get()
  const part = row ? projectToolPartInTransaction(db, row) : undefined
  if (!part) throw new CapabilityRevealConflictError(`Capability search ToolPart ${partID} disappeared.`)
  return part
}

export function createCapabilityRevealOwner(input: {
  projectID: string
  model: Provider.Model
  occurrenceID: string
  baseDefinition: CapabilityRevealBaseDefinition
  loadLiveCatalog: () => Promise<{ catalog: LiveCapabilityCatalog; harness: HarnessProjection }>
  resolveMissionSearchAuthority?: (sessionID: string) => Promise<MissionCapabilitySearchAuthority>
  materialize: (
    requestedRef: CapabilityRef,
    executableRef: CapabilityRef,
    catalog: LiveCapabilityCatalog,
  ) => Promise<MaterializedExecutable>
}): CapabilityRevealOwner {
  return {
    async execute(rawInput, context) {
      const params = CapabilitySearchInput.parse(rawInput)
      const callID = context.callID?.trim()
      if (!callID) throw new Error("capability_search requires a Provider Tool call identity.")
      const assistant = await MessageStore.get({ sessionID: context.sessionID, messageID: context.messageID })
      if (assistant.info.role !== "assistant" || assistant.info.parentID !== input.occurrenceID) {
        throw new Error(`Capability search Message ${context.messageID} is outside occurrence ${input.occurrenceID}.`)
      }
      const parts = await capabilityRevealOccurrenceParts({
        sessionID: context.sessionID,
        occurrenceID: input.occurrenceID,
      })
      const prior = foldCapabilityRevealReceipts({
        occurrenceID: input.occurrenceID,
        parts,
        baseDefinition: input.baseDefinition,
      })
      const priorCalls = parts.filter(
        (part): part is Message.ToolPart =>
          part.type === "tool" &&
          part.tool === "capability_search" &&
          part.callID === callID &&
          part.state.status === "completed",
      )
      if (priorCalls.length > 1) {
        throw new CorruptCapabilityRevealError(`Capability search call ${callID} has multiple completed receipts.`)
      }
      const priorCall = priorCalls[0]
      if (priorCall) {
        if (priorCall.state.status !== "completed") {
          throw new CorruptCapabilityRevealError(`Capability search call ${callID} is not completed.`)
        }
        if (
          priorCall.id !== context.toolPartID ||
          canonicalJSONValue(priorCall.state.input) !== canonicalJSONValue(params)
        ) {
          throw new CapabilityRevealConflictError(`Capability search call ${callID} changed identity or input.`)
        }
        return {
          title: priorCall.state.title,
          output: priorCall.state.output,
          metadata: priorCall.state.metadata,
        }
      }

      // Live in-memory catalog derivation: reflects hot-reloaded config, MCP, and Skills immediately.
      const { catalog, harness } = await input.loadLiveCatalog()
      const snapshot = catalog.snapshot
      const missionAuthority =
        snapshot.context.caller === "mission" ? await input.resolveMissionSearchAuthority?.(context.sessionID) : undefined
      if (snapshot.context.caller === "mission" && !missionAuthority) {
        throw new Error("Mission capability search requires its canonical Mission authority.")
      }
      if (
        missionAuthority &&
        (!Number.isSafeInteger(missionAuthority.heldExpertSquadCount) || missionAuthority.heldExpertSquadCount < 0)
      ) {
        throw new Error("Mission held Expert Squad count must be a non-negative safe integer.")
      }
      const effectiveParams = missionAuthority ? { ...params, product_pillar: missionAuthority.productPillar } : params
      const search = projectCapabilityCatalogSearch(snapshot, snapshot.context.caller, effectiveParams)
      const results = search.results
      const visibleExpertSquadCount = snapshot.views.filter(
        (entry) =>
          entry.descriptor_ref.kind === "expert_squad" && entry.discoverable_by.includes(snapshot.context.caller),
      ).length
      const productPillar = missionAuthority?.productPillar ?? params.product_pillar
      const requestedProductPillar = params.product_pillar
      const recovery = capabilityRecoveryGuidance(input.baseDefinition.providerNames)

      const materializeRequestedRef = async (requestedRef: CapabilityRef) => {
        if (
          requestedRef.kind === "tool" &&
          requestedRef.owner_ref === "tool-registry" &&
          requestedRef.local_ref === "capability_search"
        ) {
          throw new Error("capability_search is the permanent discovery Tool and is not a revealable active leaf.")
        }
        const descriptor = assertRevealable(catalog, requestedRef, recovery)
        const executableRef = behaviorExecutableRef(descriptor)
        assertExecutableGrant(catalog, harness, requestedRef, executableRef, recovery)
        const materialized = await input.materialize(requestedRef, executableRef, catalog)
        if (CapabilityRefCodec.encode(materialized.executableRef) !== CapabilityRefCodec.encode(executableRef)) {
          throw new Error(
            `Capability materializer returned ${CapabilityRefCodec.encode(materialized.executableRef)} for ${CapabilityRefCodec.encode(executableRef)}.`,
          )
        }
        const definition = normalizedProviderToolDefinition(materialized.providerName, materialized.tool)
        const payloadChars = providerToolDefinitionChars(definition)
        const activation = ActivatedCapability.parse({
          requested_ref: requestedRef,
          executable_ref: executableRef,
          provider_name: materialized.providerName,
          definition,
          definition_digest: providerToolDefinitionDigest(definition),
          payload_chars: payloadChars,
          payload_tokens: providerToolDefinitionTokens(definition),
        })
        if (!matchesPermanentBaseDefinition(input.baseDefinition, activation)) {
          assertCapabilityToolDefinitionBudget(requestedRef, definition)
        }
        return activation
      }

      const shouldAutoReveal =
        params.auto_reveal !== false &&
        params.exact_refs.length === 0 &&
        params.queries.some((query) => query.trim().length > 0)
      let activated: ActivatedCapability[]
      if (params.exact_refs.length > 0) {
        activated = await Promise.all(params.exact_refs.map(materializeRequestedRef))
      } else if (shouldAutoReveal) {
        activated = []
        const permanentNames = new Set(input.baseDefinition.providerNames)
        const activeKeys = new Set(prior.active.keys())
        for (const result of results) {
          if (result.score !== EXACT_CAPABILITY_NAME_SCORE && params.auto_reveal !== true) continue
          if (activated.length >= CAPABILITY_SEARCH_MAX_ITEMS) break
          if (result.availability !== "visible") continue
          if (result.next_owner.kind === "open_settings" || result.next_owner.kind === "unavailable") continue
          const encoded = CapabilityRefCodec.encode(result.ref)
          if (activeKeys.has(encoded)) continue
          if (
            result.ref.kind === "tool" &&
            result.ref.owner_ref === "tool-registry" &&
            result.ref.local_ref === "capability_search"
          ) {
            continue
          }
          const descriptor = exactLiveCapabilityDescriptor(catalog, result.ref)
          if (descriptor.behavior.kind === "unavailable") continue
          const executableRef = behaviorExecutableRef(descriptor)
          const encodedExecutable = CapabilityRefCodec.encode(executableRef)
          if (executableRef.kind === "tool" && permanentNames.has(executableRef.local_ref)) continue
          if (input.baseDefinition.providerExecutableRefs?.[executableRef.local_ref] === encodedExecutable) continue
          if (!hasExecutableCapabilityGrant(catalog, harness, result.ref, executableRef)) continue
          try {
            const activation = await materializeRequestedRef(result.ref)
            if (matchesPermanentBaseDefinition(input.baseDefinition, activation)) continue
            reduceCapabilityRevealCandidate({
              prior,
              activated: [...activated, activation],
            })
            activated.push(activation)
            activeKeys.add(encoded)
          } catch (error) {
            if (result.score === EXACT_CAPABILITY_NAME_SCORE) throw error
          }
        }
      } else {
        activated = []
      }

      const candidate = reduceCapabilityRevealCandidate({
        prior,
        activated,
      })
      const resultRefs = results.map((result) => result.ref)
      const receipt = createCapabilityRevealReceipt({
        occurrence_id: input.occurrenceID,
        search_call_id: callID,
        prior_revision: prior.revision,
        revision: prior.revision + 1,
        result_refs: resultRefs,
        activated,
        active_refs: candidate.activeRefs,
        active_definition_digest: candidate.definitionDigest,
        active_payload_chars: candidate.payloadChars,
        active_payload_tokens: candidate.payloadTokens,
      })
      const visible = {
        catalog_revision: snapshot.catalog_revision,
        caller: snapshot.context.caller,
        reveal_revision: receipt.revision,
        active_refs: receipt.active_refs,
        active_payload_chars: receipt.active_payload_chars,
        active_payload_tokens: receipt.active_payload_tokens,
        tool_budget: candidate.budget,
        visible_expert_squad_count: visibleExpertSquadCount,
        ...(missionAuthority ? { held_expert_squad_count: missionAuthority.heldExpertSquadCount } : {}),
        ...(productPillar ? { product_pillar: productPillar } : {}),
        ...(requestedProductPillar && requestedProductPillar !== productPillar
          ? { requested_product_pillar: requestedProductPillar }
          : {}),
        filter_diagnostic: search.filterDiagnostic,
        search_window: search.resultWindow,
        ...(results.length === 0 && params.exact_refs.length === 0 ? { recovery_guidance: recovery } : {}),
        results,
      }
      const output = JSON.stringify(visible, null, 2)
      const metadata = {
        catalog_revision: snapshot.catalog_revision,
        caller: snapshot.context.caller,
        result_count: results.length,
        reveal_revision: receipt.revision,
        active_ref_count: receipt.active_refs.length,
        active_payload_chars: receipt.active_payload_chars,
        active_payload_tokens: receipt.active_payload_tokens,
        tool_budget: candidate.budget,
        visible_expert_squad_count: visibleExpertSquadCount,
        ...(missionAuthority ? { held_expert_squad_count: missionAuthority.heldExpertSquadCount } : {}),
        ...(productPillar ? { product_pillar: productPillar } : {}),
        ...(requestedProductPillar && requestedProductPillar !== productPillar
          ? { requested_product_pillar: requestedProductPillar }
          : {}),
        ...(search.filterDiagnostic ? { filter_diagnostic_code: search.filterDiagnostic.code } : {}),
        [TOOL_SELF_COMMITTED_METADATA_KEY]: true,
        [CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: receipt,
        truncated: false,
      }
      const committed = Message.ToolPart.parse({
        id: context.toolPartID,
        messageID: context.messageID,
        sessionID: context.sessionID,
        type: "tool",
        callID,
        tool: "capability_search",
        state: {
          status: "completed",
          input: params,
          output,
          title: "Capability search",
          metadata,
          time: { start: 0, end: 1 },
        },
      })
      Database.immediateTransaction((db) => {
        const message = db
          .select({ id: MessageTable.id, sessionID: MessageTable.session_id, data: MessageTable.data })
          .from(MessageTable)
          .where(and(eq(MessageTable.id, context.messageID), eq(MessageTable.session_id, context.sessionID)))
          .get()
        const messageData = message?.data as { role?: unknown; parentID?: unknown } | undefined
        if (!message || messageData?.role !== "assistant" || messageData.parentID !== input.occurrenceID) {
          throw new CapabilityRevealConflictError(`Capability occurrence ${context.messageID} changed identity.`)
        }
        const current = toolPartByID(db, context.messageID, context.toolPartID)
        if (current.tool !== "capability_search" || current.callID !== callID || current.state.status !== "running") {
          throw new CapabilityRevealConflictError(
            `Capability search ${callID} is ${current.state.status}; reveal commit requires its running request.`,
          )
        }
        if (canonicalJSONValue(current.state.input) !== canonicalJSONValue(params)) {
          throw new CapabilityRevealConflictError(`Capability search ${callID} input changed before reveal commit.`)
        }
        const currentParts = transactionParts(db, context.sessionID, input.occurrenceID)
        const openExecutions = currentParts.filter(
          (part) =>
            part.id !== context.toolPartID &&
            part.tool !== "capability_search" &&
            (part.state.status === "pending" || part.state.status === "running"),
        )
        if (openExecutions.length > 0) {
          throw new CapabilityRevealConflictError(
            `Capability reveal cannot change the active set while Tool calls ${openExecutions
              .map((part) => part.callID)
              .sort(compareCanonicalStrings)
              .join(", ")} are open.`,
          )
        }
        const currentState = foldCapabilityRevealReceipts({
          occurrenceID: input.occurrenceID,
          parts: currentParts,
          baseDefinition: input.baseDefinition,
        })
        if (currentState.revision !== prior.revision) {
          throw new CapabilityRevealConflictError(
            `Capability reveal compare-and-swap expected revision ${prior.revision}, current is ${currentState.revision}.`,
          )
        }
        const currentCandidate = reduceCapabilityRevealCandidate({
          prior: currentState,
          activated,
        })
        if (
          currentCandidate.definitionDigest !== candidate.definitionDigest ||
          currentCandidate.payloadChars !== candidate.payloadChars ||
          currentCandidate.payloadTokens !== candidate.payloadTokens ||
          canonicalJSONValue(currentCandidate.activeRefs) !== canonicalJSONValue(candidate.activeRefs)
        ) {
          throw new CapabilityRevealConflictError("Capability reveal candidate changed before commit.")
        }
        Session.writePartInTransaction(
          db,
          Message.ToolPart.parse({
            id: committed.id,
            messageID: committed.messageID,
            sessionID: committed.sessionID,
            type: "tool",
            callID: committed.callID,
            tool: committed.tool,
            metadata: current.metadata,
            state: {
              status: "completed",
              input: params,
              output,
              title: "Capability search",
              metadata,
              time: {
                start: current.state.time.start,
                end: Math.max(Date.now(), current.state.time.start + 1),
              },
            },
          }),
          {
            publish: true,
            // The reducer already coalesces aliases, repeat selections and
            // definitions carried on the permanent provider surface.
            addedProviderTools: currentCandidate.definitions.length - currentState.definitions.length,
          },
        )
      })
      return { title: "Capability search", output, metadata }
    },
  }
}
