import z from "zod"
import type { Message } from "@/session/message"
import { canonicalDigestSource, canonicalJSONValue, compareCanonicalStrings } from "@/util/canonical-digest"
import { CapabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { Token } from "@/util/token"

const SHA256 = /^[a-f0-9]{64}$/

export const CAPABILITY_REVEAL_RECEIPT_METADATA_KEY = "opencorvus_capability_reveal_v3"
export const CAPABILITY_SEARCH_INITIAL_MAX_CHARS = 4_000
export const CAPABILITY_SEARCH_INITIAL_MAX_TOKENS = 1_000
export const CAPABILITY_REVEAL_MAX_RESULTS = 5
export const CAPABILITY_REVEAL_MAX_ACTIVE_REFS = 64
export const CAPABILITY_REVEAL_MAX_LEAF_CHARS = 32_000
export const CAPABILITY_REVEAL_MAX_LEAF_TOKENS = 8_000
export const CAPABILITY_REVEAL_MAX_ACTIVE_CHARS = 160_000
export const CAPABILITY_REVEAL_MAX_ACTIVE_TOKENS = 40_000

export const NormalizedProviderToolDefinition = z
  .object({
    name: z.string().trim().min(1),
    description: z.string(),
    input_schema: z.json(),
    strict: z.boolean(),
  })
  .strict()
export type NormalizedProviderToolDefinition = z.infer<typeof NormalizedProviderToolDefinition>

export function providerToolDefinitionDigest(definition: NormalizedProviderToolDefinition): string {
  return canonicalDigestSource("provider-tool-definition-v2", NormalizedProviderToolDefinition.parse(definition)).sha256
}

export function providerToolDefinitionChars(definition: NormalizedProviderToolDefinition): number {
  return canonicalJSONValue(NormalizedProviderToolDefinition.parse(definition)).length
}

export function providerToolDefinitionTokens(definition: NormalizedProviderToolDefinition): number {
  const parsed = NormalizedProviderToolDefinition.parse(definition)
  return (
    Token.estimate(parsed.name) +
    Token.estimate(parsed.description) +
    Token.estimate(canonicalJSONValue(parsed.input_schema))
  )
}

class CapabilityToolDefinitionBudgetError extends Error {
  readonly code = "capability_tool_definition_budget_exceeded"
  constructor(
    readonly capabilityRef: string,
    readonly chars: number,
    readonly tokens: number,
  ) {
    super(
      `Capability ${capabilityRef} Tool definition is ${chars} chars / ${tokens} estimated tokens; maximum is ${CAPABILITY_REVEAL_MAX_LEAF_CHARS} chars / ${CAPABILITY_REVEAL_MAX_LEAF_TOKENS} estimated tokens. Split an irreducibly oversized action into canonical leaves.`,
    )
    this.name = "CapabilityToolDefinitionBudgetError"
  }
}

export function assertCapabilityToolDefinitionBudget(
  capabilityRef: string,
  definition: NormalizedProviderToolDefinition,
): void {
  const chars = providerToolDefinitionChars(definition)
  const tokens = providerToolDefinitionTokens(definition)
  if (chars > CAPABILITY_REVEAL_MAX_LEAF_CHARS || tokens > CAPABILITY_REVEAL_MAX_LEAF_TOKENS) {
    throw new CapabilityToolDefinitionBudgetError(capabilityRef, chars, tokens)
  }
}

export type CapabilityRevealBaseDefinition = Readonly<{
  providerNames: readonly string[]
  definitionDigest: string
  payloadChars: number
  payloadTokens: number
  providerDefinitionDigests?: Readonly<Record<string, string>>
}>

export function capabilityRevealBaseDefinitions(
  definitions: readonly NormalizedProviderToolDefinition[],
): CapabilityRevealBaseDefinition {
  const parsed = definitions
    .map((definition) => NormalizedProviderToolDefinition.parse(definition))
    .sort((left, right) => compareCanonicalStrings(left.name, right.name))
  const names = parsed.map((definition) => definition.name)
  if (new Set(names).size !== names.length) {
    throw new Error("Capability reveal base Provider Tool definitions must have unique names.")
  }
  return Object.freeze({
    providerNames: Object.freeze(names),
    providerDefinitionDigests: Object.freeze(
      Object.fromEntries(parsed.map((definition) => [definition.name, providerToolDefinitionDigest(definition)])),
    ),
    definitionDigest: canonicalDigestSource(
      "capability-reveal-base-provider-tool-definitions-v2",
      parsed.map((definition) => ({
        name: definition.name,
        definition_digest: providerToolDefinitionDigest(definition),
      })),
    ).sha256,
    payloadChars: parsed.reduce((total, definition) => total + providerToolDefinitionChars(definition), 0),
    payloadTokens: parsed.reduce((total, definition) => total + providerToolDefinitionTokens(definition), 0),
  })
}

function parseBaseDefinition(value: CapabilityRevealBaseDefinition): CapabilityRevealBaseDefinition {
  const providerNamesResult = z.array(z.string().trim().min(1)).safeParse(value.providerNames)
  if (!providerNamesResult.success) throw new Error("Capability reveal base Tool definition is invalid.")
  const providerNames = providerNamesResult.data
  const sortedProviderNames = [...providerNames].sort(compareCanonicalStrings)
  const providerDefinitionDigests = value.providerDefinitionDigests
  const providerDefinitionDigestEntries = providerDefinitionDigests
    ? Object.entries(providerDefinitionDigests).sort(([left], [right]) => compareCanonicalStrings(left, right))
    : undefined
  if (
    new Set(providerNames).size !== providerNames.length ||
    canonicalJSONValue(providerNames) !== canonicalJSONValue(sortedProviderNames) ||
    !SHA256.test(value.definitionDigest) ||
    !Number.isSafeInteger(value.payloadChars) ||
    value.payloadChars < 0 ||
    !Number.isSafeInteger(value.payloadTokens) ||
    value.payloadTokens < 0 ||
    (providerDefinitionDigestEntries !== undefined &&
      (canonicalJSONValue(providerDefinitionDigestEntries.map(([name]) => name)) !==
        canonicalJSONValue(providerNames) ||
        providerDefinitionDigestEntries.some(([, digest]) => !SHA256.test(digest))))
  ) {
    throw new Error("Capability reveal base Tool definition is invalid.")
  }
  return Object.freeze({
    ...value,
    providerNames: Object.freeze(providerNames),
    ...(providerDefinitionDigestEntries
      ? { providerDefinitionDigests: Object.freeze(Object.fromEntries(providerDefinitionDigestEntries)) }
      : {}),
  })
}

export const ActivatedCapability = z
  .object({
    requested_ref: CapabilityRef.refine((ref) => ref.kind !== "capability_set", {
      message: "A reveal activates an exact leaf reference.",
    }),
    executable_ref: CapabilityRef.refine((ref) => ref.kind === "tool" || ref.kind === "mcp_tool", {
      message: "A reveal must materialize an executable Tool reference.",
    }),
    provider_name: z.string().trim().min(1),
    definition: NormalizedProviderToolDefinition,
    definition_digest: z.string().regex(SHA256),
    payload_chars: z.number().int().nonnegative(),
    payload_tokens: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((activation, context) => {
    const digest = providerToolDefinitionDigest(activation.definition)
    if (activation.definition_digest !== digest) {
      context.addIssue({
        code: "custom",
        path: ["definition_digest"],
        message: `Definition digest must equal ${digest}.`,
      })
    }
    const chars = providerToolDefinitionChars(activation.definition)
    if (activation.payload_chars !== chars) {
      context.addIssue({
        code: "custom",
        path: ["payload_chars"],
        message: `Definition payload chars must equal ${chars}.`,
      })
    }
    const tokens = providerToolDefinitionTokens(activation.definition)
    if (activation.payload_tokens !== tokens) {
      context.addIssue({
        code: "custom",
        path: ["payload_tokens"],
        message: `Definition payload tokens must equal ${tokens}.`,
      })
    }
    if (activation.provider_name !== activation.definition.name) {
      context.addIssue({
        code: "custom",
        path: ["provider_name"],
        message: "Provider name must equal the normalized definition name.",
      })
    }
  })
export type ActivatedCapability = z.infer<typeof ActivatedCapability>

const CapabilityRevealReceiptV3 = z
  .object({
    schema_version: z.literal(3),
    occurrence_id: z.string().min(1),
    search_call_id: z.string().min(1),
    prior_revision: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
    result_refs: z.array(CapabilityRef).max(CAPABILITY_REVEAL_MAX_RESULTS),
    activated: z.array(ActivatedCapability).max(CAPABILITY_REVEAL_MAX_RESULTS),
    active_refs: z.array(CapabilityRef).max(CAPABILITY_REVEAL_MAX_ACTIVE_REFS),
    active_definition_digest: z.string().regex(SHA256),
    active_payload_chars: z.number().int().min(0),
    active_payload_tokens: z.number().int().min(0),
  })
  .strict()
  .superRefine((receipt, context) => {
    if (receipt.revision !== receipt.prior_revision + 1) {
      context.addIssue({
        code: "custom",
        path: ["revision"],
        message: "Reveal revision must advance the prior revision by exactly one.",
      })
    }
    for (const field of ["result_refs", "active_refs"] as const) {
      const encoded = receipt[field].map(CapabilityRefCodec.encode)
      if (new Set(encoded).size !== encoded.length) {
        context.addIssue({ code: "custom", path: [field], message: `${field} must contain unique references.` })
      }
    }
    const activatedRefs = receipt.activated.map((entry) => CapabilityRefCodec.encode(entry.requested_ref))
    if (new Set(activatedRefs).size !== activatedRefs.length) {
      context.addIssue({ code: "custom", path: ["activated"], message: "Activated references must be unique." })
    }
  })
export type CapabilityRevealReceiptV3 = z.infer<typeof CapabilityRevealReceiptV3>

// Earlier receipts supply only names and ordering. Their definitions, grants
// and revision chains belong to the old occurrence and cannot be replayed here.
const PriorRevealIdentity = z.object({
  schema_version: CapabilityRevealReceiptV3.shape.schema_version,
  occurrence_id: CapabilityRevealReceiptV3.shape.occurrence_id,
  search_call_id: CapabilityRevealReceiptV3.shape.search_call_id,
  active_refs: CapabilityRevealReceiptV3.shape.active_refs,
})

export function priorRegistryToolNames(input: {
  messages: readonly Message.WithParts[]
  sessionID: string
  agentID: string
  occurrenceID: string
  eligible: ReadonlyMap<string, { metadataKey: string; ids: readonly string[] }>
}): string[] {
  const candidates: Array<{ occurrence: string; name: string }> = []
  const connections = new Map<string, Set<string>>()
  const boundary = input.messages.findIndex(({ info }) => info.role === "user" && info.id === input.occurrenceID)
  for (let i = 0; i < boundary; i++) {
    const { info, parts } = input.messages[i]!
    if (info.role !== "assistant" || info.sessionID !== input.sessionID || info.agent !== input.agentID) continue
    for (const part of parts) {
      if (part.type !== "tool" || part.state.status !== "completed") continue
      const provider = input.eligible.get(part.tool)
      if (provider) {
        const binding = part.state.metadata[provider.metadataKey] as { sessionId?: unknown } | undefined
        if (typeof binding?.sessionId !== "string" || !provider.ids.includes(binding.sessionId)) continue
        const used = connections.get(info.parentID) ?? new Set<string>()
        used.add(provider.metadataKey)
        connections.set(info.parentID, used)
      }
      if (part.tool !== "capability_search") continue
      const receipt = PriorRevealIdentity.safeParse(part.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY])
      if (!receipt.success || receipt.data.occurrence_id !== info.parentID || receipt.data.search_call_id !== part.callID) continue
      for (const ref of receipt.data.active_refs) {
        if (ref.kind === "tool" && ref.source === "platform" && ref.owner_ref === "tool-registry" && input.eligible.has(ref.local_ref)) {
          candidates.push({ occurrence: info.parentID, name: ref.local_ref })
        }
      }
    }
  }
  // The reveal usually precedes the open receipt. Join by occurrence only
  // after locating the sessions that are still owned by this conversation.
  const ordered = new Set<string>()
  for (const { occurrence, name } of candidates) {
    if (connections.get(occurrence)?.has(input.eligible.get(name)!.metadataKey)) ordered.add(name)
  }
  return [...ordered]
}

export class CorruptCapabilityRevealError extends Error {
  override readonly name = "CorruptCapabilityRevealError"
}

export class CapabilityRevealBaseDefinitionConflictError extends Error {
  override readonly name = "CapabilityRevealBaseDefinitionConflictError"
}

function persistedRevealReceiptEntries(parts: readonly Message.Part[]) {
  return parts.flatMap((part) => {
    if (part.type !== "tool" || part.tool !== "capability_search" || part.state.status !== "completed") return []
    const raw = part.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]
    if (raw === undefined) return []
    try {
      return [{ part, receipt: CapabilityRevealReceiptV3.parse(raw) }]
    } catch (error) {
      throw new CorruptCapabilityRevealError(`Capability reveal receipt on ToolPart ${part.id} is invalid.`, {
        cause: error,
      })
    }
  })
}

function uniqueOrderedRefs(refs: readonly CapabilityRef[]): CapabilityRef[] {
  const seen = new Set<string>()
  const result: CapabilityRef[] = []
  for (const value of refs) {
    const ref = CapabilityRef.parse(value)
    const encoded = CapabilityRefCodec.encode(ref)
    if (seen.has(encoded)) throw new Error(`Capability reveal repeats reference ${encoded}.`)
    seen.add(encoded)
    result.push(ref)
  }
  return result
}

function canonicalRefs(refs: readonly CapabilityRef[]): CapabilityRef[] {
  return uniqueOrderedRefs(refs).sort((left, right) =>
    compareCanonicalStrings(CapabilityRefCodec.encode(left), CapabilityRefCodec.encode(right)),
  )
}

function uniqueOrderedActivations(values: readonly ActivatedCapability[]): ActivatedCapability[] {
  const seen = new Set<string>()
  const result: ActivatedCapability[] = []
  for (const value of values) {
    const parsed = ActivatedCapability.parse(value)
    const encoded = CapabilityRefCodec.encode(parsed.requested_ref)
    if (seen.has(encoded)) throw new Error(`Capability reveal repeats activated reference ${encoded}.`)
    seen.add(encoded)
    result.push(parsed)
  }
  return result
}

/**
 * Derive active Provider tool definitions in strict monotonic activation order
 * (insertion order of `active`). Never sorts dynamically revealed extensions
 * alphabetically so earlier tool definitions stay at stable KV-cache prefix
 * positions when later searches append new tools.
 */
function activeDefinitionState(
  active: ReadonlyMap<string, ActivatedCapability>,
  baseDefinition: CapabilityRevealBaseDefinition,
) {
  const base = parseBaseDefinition(baseDefinition)
  const baseProviderNames = new Set(base.providerNames)
  const byProviderName = new Map<string, ActivatedCapability>()
  for (const activation of active.values()) {
    if (baseProviderNames.has(activation.provider_name)) {
      if (!matchesPermanentRegistryTool(base, activation)) {
        throw new CapabilityRevealBaseDefinitionConflictError(
          `Provider Tool name ${activation.provider_name} conflicts with the permanent base definition.`,
        )
      }
      continue
    }
    const previous = byProviderName.get(activation.provider_name)
    if (
      previous &&
      CapabilityRefCodec.encode(previous.executable_ref) !== CapabilityRefCodec.encode(activation.executable_ref)
    ) {
      throw new CorruptCapabilityRevealError(
        `Provider Tool name ${activation.provider_name} maps to conflicting active executable definitions.`,
      )
    }
    if (!previous) {
      byProviderName.set(activation.provider_name, activation)
    }
  }
  const definitions = [...byProviderName.values()]
  const payloadChars = definitions.reduce((total, activation) => total + activation.payload_chars, base.payloadChars)
  const payloadTokens = definitions.reduce((total, activation) => total + activation.payload_tokens, base.payloadTokens)
  const digest = canonicalDigestSource("active-provider-tool-definitions-v3", {
    base_definition_digest: base.definitionDigest,
    leaves: definitions.map((activation) => ({
      provider_name: activation.provider_name,
      executable_ref: activation.executable_ref,
      definition_digest: activation.definition_digest,
    })),
  }).sha256
  return { definitions, payloadChars, payloadTokens, digest }
}

export function matchesPermanentRegistryTool(
  base: CapabilityRevealBaseDefinition,
  activation: ActivatedCapability,
): boolean {
  return (
    base.providerNames.includes(activation.provider_name) &&
    activation.executable_ref.kind === "tool" &&
    activation.executable_ref.source === "platform" &&
    activation.executable_ref.owner_ref === "tool-registry" &&
    activation.executable_ref.local_ref === activation.provider_name
  )
}

export function createCapabilityRevealReceipt(input: Omit<CapabilityRevealReceiptV3, "schema_version">) {
  return CapabilityRevealReceiptV3.parse({
    schema_version: 3,
    ...input,
    result_refs: uniqueOrderedRefs(input.result_refs),
    activated: uniqueOrderedActivations(input.activated),
    active_refs: uniqueOrderedRefs(input.active_refs),
  })
}

export type CapabilityRevealState = Readonly<{
  revision: number
  active: ReadonlyMap<string, ActivatedCapability>
  definitions: readonly ActivatedCapability[]
  payloadChars: number
  payloadTokens: number
  definitionDigest: string
  baseDefinition: CapabilityRevealBaseDefinition
  receipts: readonly CapabilityRevealReceiptV3[]
}>

export const TurnCapabilityProjectionV3 = z
  .object({
    schema_version: z.literal(3),
    occurrence_id: z.string().min(1),
    revision: z.number().int().nonnegative(),
    harness_projection_hash: z.string().regex(SHA256),
    catalog_revision: z.string().regex(SHA256),
    active_refs: z.array(CapabilityRef),
    active_definition_digest: z.string().regex(SHA256),
    active_payload_chars: z.number().int().min(0),
    active_payload_tokens: z.number().int().min(0),
    projection_hash: z.string().regex(SHA256),
  })
  .strict()
export type TurnCapabilityProjectionV3 = z.infer<typeof TurnCapabilityProjectionV3>

export function createTurnCapabilityProjection(input: {
  occurrenceID: string
  harnessProjectionHash: string
  catalogRevision: string
  permanentRefs: readonly CapabilityRef[]
  state: CapabilityRevealState
}): TurnCapabilityProjectionV3 {
  const permanentRefs = canonicalRefs(input.permanentRefs)
  const permanentKeys = new Set(permanentRefs.map(CapabilityRefCodec.encode))
  const revealedRefs = uniqueOrderedRefs([...input.state.active.values()].map((activation) => activation.requested_ref))
  const value = {
    schema_version: 3 as const,
    occurrence_id: input.occurrenceID,
    revision: input.state.revision,
    harness_projection_hash: input.harnessProjectionHash,
    catalog_revision: input.catalogRevision,
    active_refs: [
      ...permanentRefs,
      ...revealedRefs.filter((ref) => !permanentKeys.has(CapabilityRefCodec.encode(ref))),
    ],
    active_definition_digest: input.state.definitionDigest,
    active_payload_chars: input.state.payloadChars,
    active_payload_tokens: input.state.payloadTokens,
  }
  return TurnCapabilityProjectionV3.parse({
    ...value,
    projection_hash: canonicalDigestSource("turn-capability-projection-v3", value).sha256,
  })
}

export function foldCapabilityRevealReceipts(input: {
  occurrenceID: string
  parts: readonly Message.Part[]
  baseDefinition: CapabilityRevealBaseDefinition
}): CapabilityRevealState {
  const entries = persistedRevealReceiptEntries(input.parts)
  entries.sort((left, right) => left.receipt.revision - right.receipt.revision)
  const callIDs = new Set<string>()
  const active = new Map<string, ActivatedCapability>()
  let revision = 0
  for (const { part, receipt } of entries) {
    if (receipt.occurrence_id !== input.occurrenceID) {
      throw new CorruptCapabilityRevealError(
        `Capability reveal receipt on ToolPart ${part.id} belongs to occurrence ${receipt.occurrence_id}, not ${input.occurrenceID}.`,
      )
    }
    if (receipt.search_call_id !== part.callID) {
      throw new CorruptCapabilityRevealError(
        `Capability reveal receipt on ToolPart ${part.id} belongs to call ${receipt.search_call_id}, not ${part.callID}.`,
      )
    }
    if (callIDs.has(receipt.search_call_id)) {
      throw new CorruptCapabilityRevealError(
        `Capability search call ${receipt.search_call_id} has multiple completed receipts.`,
      )
    }
    callIDs.add(receipt.search_call_id)
    if (receipt.prior_revision !== revision || receipt.revision !== revision + 1) {
      throw new CorruptCapabilityRevealError(
        `Capability reveal revision chain expected ${revision + 1}, found ${receipt.revision}.`,
      )
    }
    for (const activation of receipt.activated) {
      const encoded = CapabilityRefCodec.encode(activation.requested_ref)
      if (!active.has(encoded)) {
        active.set(encoded, activation)
      }
    }
    if (active.size > CAPABILITY_REVEAL_MAX_ACTIVE_REFS) {
      throw new CorruptCapabilityRevealError(
        `Capability reveal revision ${receipt.revision} exceeds active-ref budget.`,
      )
    }
    revision = receipt.revision
  }
  const definitions = activeDefinitionState(active, input.baseDefinition)
  return Object.freeze({
    revision,
    active: new Map(active),
    definitions: Object.freeze(definitions.definitions),
    payloadChars: definitions.payloadChars,
    payloadTokens: definitions.payloadTokens,
    definitionDigest: definitions.digest,
    baseDefinition: Object.freeze({ ...parseBaseDefinition(input.baseDefinition) }),
    receipts: Object.freeze(entries.map((entry) => entry.receipt)),
  })
}

export function reduceCapabilityRevealCandidate(input: {
  prior: CapabilityRevealState
  activated: readonly ActivatedCapability[]
}) {
  const baseProviderNames = new Set(parseBaseDefinition(input.prior.baseDefinition).providerNames)
  const active = new Map(input.prior.active)
  for (const activation of uniqueOrderedActivations(input.activated)) {
    if (baseProviderNames.has(activation.provider_name)) {
      if (!matchesPermanentRegistryTool(input.prior.baseDefinition, activation)) {
        throw new CapabilityRevealBaseDefinitionConflictError(
          `Provider Tool name ${activation.provider_name} conflicts with the permanent base definition.`,
        )
      }
    }
    const encoded = CapabilityRefCodec.encode(activation.requested_ref)
    if (!active.has(encoded)) {
      active.set(encoded, activation)
    }
  }
  if (active.size > CAPABILITY_REVEAL_MAX_ACTIVE_REFS) {
    throw new Error(
      `Capability reveal would activate ${active.size} refs; maximum is ${CAPABILITY_REVEAL_MAX_ACTIVE_REFS}.`,
    )
  }
  const definitions = activeDefinitionState(active, input.prior.baseDefinition)
  if (definitions.payloadChars - input.prior.baseDefinition.payloadChars > CAPABILITY_REVEAL_MAX_ACTIVE_CHARS) {
    throw new Error(
      `Capability reveal extension Tool payload would be ${definitions.payloadChars - input.prior.baseDefinition.payloadChars} chars; maximum is ${CAPABILITY_REVEAL_MAX_ACTIVE_CHARS}.`,
    )
  }
  if (definitions.payloadTokens - input.prior.baseDefinition.payloadTokens > CAPABILITY_REVEAL_MAX_ACTIVE_TOKENS) {
    throw new Error(
      `Capability reveal extension Tool payload would be ${definitions.payloadTokens - input.prior.baseDefinition.payloadTokens} estimated tokens; maximum is ${CAPABILITY_REVEAL_MAX_ACTIVE_TOKENS}.`,
    )
  }
  return {
    active,
    activeRefs: uniqueOrderedRefs([...active.values()].map((activation) => activation.requested_ref)),
    definitions: definitions.definitions,
    payloadChars: definitions.payloadChars,
    payloadTokens: definitions.payloadTokens,
    definitionDigest: definitions.digest,
  }
}
