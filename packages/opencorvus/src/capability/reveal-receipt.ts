import { createHash } from "node:crypto"
import z from "zod"
import type { Message } from "@/session/message"
import { canonicalDigestSource, canonicalJSONValue, compareCanonicalStrings } from "@/util/canonical-digest"
import { CapabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { Token } from "@/util/token"
import { CAPABILITY_SEARCH_MAX_ITEMS } from "./descriptor"

const SHA256 = /^[a-f0-9]{64}$/

export const CAPABILITY_REVEAL_RECEIPT_METADATA_KEY = "opencorvus_capability_reveal_v3"
export const CAPABILITY_SEARCH_INITIAL_MAX_CHARS = 4_000
export const CAPABILITY_SEARCH_INITIAL_MAX_TOKENS = 1_000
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

type MeasuredToolDefinition = Readonly<{
  digest: string
  chars: number
  tokens: number
}>

const frozenToolDefinitionMetrics = new WeakMap<object, MeasuredToolDefinition>()

function measureParsedToolDefinition(parsed: NormalizedProviderToolDefinition): MeasuredToolDefinition {
  if (Object.isFrozen(parsed)) {
    const cached = frozenToolDefinitionMetrics.get(parsed)
    if (cached) return cached
  }
  const canonicalSchema = canonicalJSONValue(parsed.input_schema)
  // Keys are strictly ordered: description < input_schema < name < strict.
  const canonicalPayload = `{"description":${JSON.stringify(parsed.description)},"input_schema":${canonicalSchema},"name":${JSON.stringify(parsed.name)},"strict":${parsed.strict ? "true" : "false"}}`
  const digest = createHash("sha256")
    .update('{"domain":"provider-tool-definition-v2","payload":')
    .update(canonicalPayload)
    .update("}")
    .digest("hex")
  const measured: MeasuredToolDefinition = {
    digest,
    chars: canonicalPayload.length,
    tokens: Token.estimate(parsed.name) + Token.estimate(parsed.description) + Token.estimate(canonicalSchema),
  }
  if (Object.isFrozen(parsed)) {
    frozenToolDefinitionMetrics.set(parsed, measured)
  }
  return measured
}

function measureToolDefinition(definition: NormalizedProviderToolDefinition): MeasuredToolDefinition {
  if (Object.isFrozen(definition)) {
    const cached = frozenToolDefinitionMetrics.get(definition)
    if (cached) return cached
  }
  const parsed = NormalizedProviderToolDefinition.parse(definition)
  const measured = measureParsedToolDefinition(parsed)
  if (Object.isFrozen(definition)) {
    frozenToolDefinitionMetrics.set(definition, measured)
  }
  return measured
}

export function providerToolDefinitionDigest(definition: NormalizedProviderToolDefinition): string {
  return measureToolDefinition(definition).digest
}

export function providerToolDefinitionChars(definition: NormalizedProviderToolDefinition): number {
  return measureToolDefinition(definition).chars
}

export function providerToolDefinitionTokens(definition: NormalizedProviderToolDefinition): number {
  return measureToolDefinition(definition).tokens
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
  ref: CapabilityRef | string,
  definition: NormalizedProviderToolDefinition,
) {
  const metrics = measureToolDefinition(definition)
  const { chars, tokens } = metrics
  if (chars > CAPABILITY_REVEAL_MAX_LEAF_CHARS || tokens > CAPABILITY_REVEAL_MAX_LEAF_TOKENS) {
    if (typeof ref === "string") throw new CapabilityToolDefinitionBudgetError(ref, chars, tokens)
    if (ref.kind !== "tool" || ref.source !== "platform" || ref.owner_ref !== "tool-registry") {
      throw new CapabilityToolDefinitionBudgetError(CapabilityRefCodec.encode(ref), chars, tokens)
    }
  }
  return metrics
}

type ToolUsage = Readonly<{ count: number; chars: number; tokens: number }>

const EMPTY_USAGE: ToolUsage = Object.freeze({ count: 0, chars: 0, tokens: 0 })

function addUsage(used: ToolUsage, chars: number, tokens: number): ToolUsage {
  return { count: used.count + 1, chars: used.chars + chars, tokens: used.tokens + tokens }
}

function withinExtensionBudget(usage: ToolUsage): boolean {
  return usage.count <= CAPABILITY_REVEAL_MAX_ACTIVE_REFS &&
    usage.chars <= CAPABILITY_REVEAL_MAX_ACTIVE_CHARS &&
    usage.tokens <= CAPABILITY_REVEAL_MAX_ACTIVE_TOKENS
}

/** Admit only the live definition. Historical sizes describe a previous surface. */
export function carriedToolUsage(
  ref: CapabilityRef,
  definition: NormalizedProviderToolDefinition,
  used: ToolUsage = EMPTY_USAGE,
): ToolUsage | undefined {
  const { chars, tokens } = assertCapabilityToolDefinitionBudget(ref, definition)
  const next = addUsage(used, chars, tokens)
  return withinExtensionBudget(next) ? next : undefined
}

export type CapabilityRevealBaseDefinition = Readonly<{
  carried?: ToolUsage
  providerNames: readonly string[]
  definitionDigest: string
  payloadChars: number
  payloadTokens: number
  providerDefinitionDigests?: Readonly<Record<string, string>>
  /** Exact encoded `executable_ref` bindings for session-carried-forward capabilities already mounted in the turn base. */
  providerExecutableRefs?: Readonly<Record<string, string>>
}>

function isStrictlySortedCanonical(values: readonly string[]): boolean {
  for (let i = 1; i < values.length; i += 1) {
    if (compareCanonicalStrings(values[i - 1]!, values[i]!) >= 0) return false
  }
  return true
}

export function capabilityRevealBaseDefinitions(
  definitions: readonly NormalizedProviderToolDefinition[],
  providerExecutableRefs?: Readonly<Record<string, string>>,
): CapabilityRevealBaseDefinition {
  const parsed = definitions
    .map((definition) => {
      const normalized = NormalizedProviderToolDefinition.parse(definition)
      return { normalized, metrics: measureParsedToolDefinition(normalized) }
    })
    .sort((left, right) => compareCanonicalStrings(left.normalized.name, right.normalized.name))
  const names = parsed.map((entry) => entry.normalized.name)
  if (!isStrictlySortedCanonical(names)) {
    throw new Error("Capability reveal base Provider Tool definitions must have unique names.")
  }
  const providerDefinitionDigests: Record<string, string> = {}
  const digestInputs: Array<{ name: string; definition_digest: string }> = []
  let payloadChars = 0
  let payloadTokens = 0
  let carried = EMPTY_USAGE
  for (const { normalized, metrics } of parsed) {
    if (providerExecutableRefs && Object.hasOwn(providerExecutableRefs, normalized.name)) {
      carried = addUsage(carried, metrics.chars, metrics.tokens)
    }
    providerDefinitionDigests[normalized.name] = metrics.digest
    digestInputs.push({ name: normalized.name, definition_digest: metrics.digest })
    payloadChars += metrics.chars
    payloadTokens += metrics.tokens
  }
  const normalizedExecutableRefs =
    providerExecutableRefs && Object.keys(providerExecutableRefs).length > 0
      ? Object.freeze({ ...providerExecutableRefs })
      : undefined
  return Object.freeze({
    providerNames: Object.freeze(names),
    providerDefinitionDigests: Object.freeze(providerDefinitionDigests),
    ...(normalizedExecutableRefs ? { providerExecutableRefs: normalizedExecutableRefs, carried: Object.freeze(carried) } : {}),
    definitionDigest: canonicalDigestSource(
      "capability-reveal-base-provider-tool-definitions-v2",
      digestInputs,
    ).sha256,
    payloadChars,
    payloadTokens,
  })
}

function parseBaseDefinition(value: CapabilityRevealBaseDefinition): CapabilityRevealBaseDefinition {
  const providerNamesResult = z.array(z.string().trim().min(1)).safeParse(value.providerNames)
  if (!providerNamesResult.success) throw new Error("Capability reveal base Tool definition is invalid.")
  const providerNames = providerNamesResult.data
  const providerDefinitionDigests = value.providerDefinitionDigests
  const providerDefinitionDigestEntries = providerDefinitionDigests
    ? Object.entries(providerDefinitionDigests).sort(([left], [right]) => compareCanonicalStrings(left, right))
    : undefined
  const digestEntriesValid =
    providerDefinitionDigestEntries === undefined ||
    (providerDefinitionDigestEntries.length === providerNames.length &&
      providerDefinitionDigestEntries.every(
        ([name, digest], index) => name === providerNames[index] && SHA256.test(digest),
      ))
  if (
    !isStrictlySortedCanonical(providerNames) ||
    !SHA256.test(value.definitionDigest) ||
    !Number.isSafeInteger(value.payloadChars) ||
    value.payloadChars < 0 ||
    !Number.isSafeInteger(value.payloadTokens) ||
    value.payloadTokens < 0 ||
    !digestEntriesValid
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
    const { digest, chars, tokens } = measureParsedToolDefinition(activation.definition)
    if (activation.definition_digest !== digest) {
      context.addIssue({
        code: "custom",
        path: ["definition_digest"],
        message: `Definition digest must equal ${digest}.`,
      })
    }
    if (activation.payload_chars !== chars) {
      context.addIssue({
        code: "custom",
        path: ["payload_chars"],
        message: `Definition payload chars must equal ${chars}.`,
      })
    }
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

export function activatedCapability(
  requested: CapabilityRef,
  executable: CapabilityRef,
  definition: NormalizedProviderToolDefinition,
): ActivatedCapability {
  const { digest, chars, tokens } = measureToolDefinition(definition)
  return {
    requested_ref: requested,
    executable_ref: executable,
    provider_name: definition.name,
    definition,
    definition_digest: digest,
    payload_chars: chars,
    payload_tokens: tokens,
  }
}

export const CapabilityRevealReceiptV3 = z
  .object({
    schema_version: z.literal(3),
    occurrence_id: z.string().min(1),
    search_call_id: z.string().min(1),
    prior_revision: z.number().int().nonnegative(),
    revision: z.number().int().positive(),
    result_refs: z.array(CapabilityRef).max(CAPABILITY_SEARCH_MAX_ITEMS),
    activated: z.array(ActivatedCapability).max(CAPABILITY_SEARCH_MAX_ITEMS),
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

/** Only the user occurrence is local. Call IDs and provider definitions are historical facts. */
export function copiedCapabilityRevealMetadata(metadata: Record<string, unknown>, messageIDs: ReadonlyMap<string, string>) {
  const raw = metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]
  if (raw === undefined) return metadata
  const parsed = CapabilityRevealReceiptV3.safeParse(raw)
  if (!parsed.success) return metadata
  const occurrence_id = messageIDs.get(parsed.data.occurrence_id)
  if (!occurrence_id) return metadata
  return { ...metadata, [CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: { ...parsed.data, occurrence_id } }
}

export type PriorSessionRevealedCapability = Readonly<{
  requestedRef: CapabilityRef
  executableRef: CapabilityRef
  providerName: string
}>

/**
 * Collect capabilities activated by earlier `capability_search` receipts within
 * the current post-compaction Session history for `(sessionID, agentID)` strictly
 * before `occurrenceID`, preserving original monotonic activation order so later
 * turns retain a byte-stable Byte-0 tool prefix without re-searching.
 */
export function priorSessionRevealedCapabilities(input: {
  messages: readonly Message.WithParts[]
  sessionID: string
  agentID: string
  occurrenceID: string
}): PriorSessionRevealedCapability[] {
  const boundary = input.messages.findIndex(({ info }) => info.role === "user" && info.id === input.occurrenceID)
  const limit = boundary >= 0 ? boundary : input.messages.length
  const searches: PriorSearch[] = []
  for (let i = 0; i < limit; i += 1) {
    const { info, parts } = input.messages[i]!
    if (info.role !== "assistant" || info.sessionID !== input.sessionID || info.agent !== input.agentID) continue
    if (info.parentID === input.occurrenceID) continue
    for (const part of parts) {
      if (part.type !== "tool" || part.tool !== "capability_search" || part.state.status !== "completed") continue
      searches.push({
        parentID: info.parentID,
        callID: part.callID,
        receipt: part.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY],
      })
    }
  }
  return priorCapabilitiesFromSearches(searches)
}

type PriorSearch = { parentID: string | null; callID: string | null; receipt: unknown }

export function priorCapabilitiesFromSearches(searches: readonly PriorSearch[]): PriorSessionRevealedCapability[] {
  const candidates = new Map<string, PriorSessionRevealedCapability>()
  const receiptsByOccurrence = new Map<string, CapabilityRevealReceiptV3[]>()
  for (const { parentID, callID, receipt } of searches) {
    if (!parentID || !callID || receipt == null) continue
    const parsed = CapabilityRevealReceiptV3.safeParse(receipt)
    if (!parsed.success || parsed.data.occurrence_id !== parentID || parsed.data.search_call_id !== callID) continue
    const bucket = receiptsByOccurrence.get(parentID)
    if (bucket) bucket.push(parsed.data)
    else receiptsByOccurrence.set(parentID, [parsed.data])
  }

  for (const receipts of receiptsByOccurrence.values()) {
    receipts.sort((left, right) => left.revision - right.revision)
    for (const receipt of receipts) {
      for (const activation of receipt.activated) {
        // A replacement with the same public name can have a different owner.
        // Select the first usable binding only after checking live grants.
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
      if (!matchesPermanentBaseDefinition(base, activation)) {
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
  const carried = base.carried ?? EMPTY_USAGE
  const added = definitions.reduce((usage, item) => addUsage(usage, item.payload_chars, item.payload_tokens), EMPTY_USAGE)
  const payloadChars = base.payloadChars + added.chars
  const payloadTokens = base.payloadTokens + added.tokens
  const extensions = { count: carried.count + added.count, chars: carried.chars + added.chars, tokens: carried.tokens + added.tokens }
  if (!withinExtensionBudget(extensions)) {
    throw new Error(
      `Session extension budget exceeded (${extensions.count}/${CAPABILITY_REVEAL_MAX_ACTIVE_REFS} tools, ` +
      `${extensions.chars}/${CAPABILITY_REVEAL_MAX_ACTIVE_CHARS} chars, ${extensions.tokens}/${CAPABILITY_REVEAL_MAX_ACTIVE_TOKENS} estimated tokens).`,
    )
  }
  const budget = {
    routine: { count: base.providerNames.length - carried.count, chars: base.payloadChars - carried.chars, tokens: base.payloadTokens - carried.tokens },
    carried,
    added,
    total: { count: base.providerNames.length + added.count, chars: payloadChars, tokens: payloadTokens },
  }
  const digest = canonicalDigestSource("active-provider-tool-definitions-v3", {
    base_definition_digest: base.definitionDigest,
    leaves: definitions.map((activation) => ({
      provider_name: activation.provider_name,
      executable_ref: activation.executable_ref,
      definition_digest: activation.definition_digest,
    })),
  }).sha256
  return { definitions, payloadChars, payloadTokens, digest, budget }
}

export function matchesPermanentBaseDefinition(
  base: CapabilityRevealBaseDefinition,
  activation: ActivatedCapability,
): boolean {
  if (!base.providerNames.includes(activation.provider_name)) return false
  const expectedDigest = base.providerDefinitionDigests?.[activation.provider_name]
  if (
    activation.executable_ref.kind === "tool" &&
    activation.executable_ref.source === "platform" &&
    activation.executable_ref.owner_ref === "tool-registry" &&
    activation.executable_ref.local_ref === activation.provider_name
  ) {
    return expectedDigest === undefined || expectedDigest === activation.definition_digest
  }
  const boundExecutableRef = base.providerExecutableRefs?.[activation.provider_name]
  if (
    boundExecutableRef !== undefined &&
    boundExecutableRef === CapabilityRefCodec.encode(activation.executable_ref) &&
    expectedDigest !== undefined &&
    expectedDigest === activation.definition_digest
  ) {
    return true
  }
  return false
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

/** Validate the full durable chain even when some tools are no longer available. */
export function readCapabilityRevealReceipts(input: {
  occurrenceID: string
  parts: readonly Message.Part[]
}): readonly CapabilityRevealReceiptV3[] {
  const entries = persistedRevealReceiptEntries(input.parts)
  entries.sort((left, right) => left.receipt.revision - right.receipt.revision)
  const callIDs = new Set<string>()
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
    revision = receipt.revision
  }
  return Object.freeze(entries.map((entry) => entry.receipt))
}

export function capabilityRevealState(
  receipts: readonly CapabilityRevealReceiptV3[],
  baseDefinition: CapabilityRevealBaseDefinition,
  active: ReadonlyMap<string, ActivatedCapability>,
): CapabilityRevealState {
  const revision = receipts.at(-1)?.revision ?? 0
  if (active.size > CAPABILITY_REVEAL_MAX_ACTIVE_REFS) {
    throw new CorruptCapabilityRevealError(`Capability reveal revision ${revision} exceeds active-ref budget.`)
  }
  const definitions = activeDefinitionState(active, baseDefinition)
  return Object.freeze({
    revision,
    active: new Map(active),
    definitions: Object.freeze(definitions.definitions),
    payloadChars: definitions.payloadChars,
    payloadTokens: definitions.payloadTokens,
    definitionDigest: definitions.digest,
    baseDefinition: parseBaseDefinition(baseDefinition),
    receipts,
  })
}

export function foldCapabilityRevealReceipts(input: {
  occurrenceID: string
  parts: readonly Message.Part[]
  baseDefinition: CapabilityRevealBaseDefinition
  project?: (activation: ActivatedCapability, revision: number) => ActivatedCapability | undefined
}): CapabilityRevealState {
  const receipts = readCapabilityRevealReceipts(input)
  const active = new Map<string, ActivatedCapability>()
  for (const receipt of receipts) {
    for (const activation of receipt.activated) {
      const encoded = CapabilityRefCodec.encode(activation.requested_ref)
      if (active.has(encoded)) continue
      const current = input.project ? input.project(activation, receipt.revision) : activation
      if (current) active.set(encoded, current)
    }
  }
  return capabilityRevealState(receipts, input.baseDefinition, active)
}

export function reduceCapabilityRevealCandidate(input: {
  prior: CapabilityRevealState
  activated: readonly ActivatedCapability[]
}) {
  const baseProviderNames = new Set(parseBaseDefinition(input.prior.baseDefinition).providerNames)
  const active = new Map(input.prior.active)
  for (const activation of uniqueOrderedActivations(input.activated)) {
    if (baseProviderNames.has(activation.provider_name)) {
      if (!matchesPermanentBaseDefinition(input.prior.baseDefinition, activation)) {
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
  return {
    active,
    budget: definitions.budget,
    activeRefs: uniqueOrderedRefs([...active.values()].map((activation) => activation.requested_ref)),
    definitions: definitions.definitions,
    payloadChars: definitions.payloadChars,
    payloadTokens: definitions.payloadTokens,
    definitionDigest: definitions.digest,
  }
}
