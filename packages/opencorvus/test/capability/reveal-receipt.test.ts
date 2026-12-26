import { describe, expect, test } from "bun:test"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { Message } from "../../src/session/message"
import {
  CAPABILITY_REVEAL_RECEIPT_METADATA_KEY,
  ActivatedCapability,
  CapabilityRevealBaseDefinitionConflictError,
  capabilityRevealBaseDefinitions,
  carriedToolUsage,
  CorruptCapabilityRevealError,
  createCapabilityRevealReceipt,
  createTurnCapabilityProjection,
  foldCapabilityRevealReceipts,
  providerToolDefinitionChars,
  providerToolDefinitionDigest,
  providerToolDefinitionTokens,
  reduceCapabilityRevealCandidate,
} from "../../src/capability/reveal-receipt"

const occurrenceID = "message_reveal_occurrence"
const harnessProjectionHash = "1".repeat(64)
const catalogRevision = "2".repeat(64)

function makeToolActivation(name: string) {
  const ref = capabilityRef({
    kind: "tool",
    source: "platform",
    owner_ref: "tool-registry",
    local_ref: name,
  })
  const definition = {
    name,
    description: `Run ${name}.`,
    input_schema: { type: "object" as const, properties: { path: { type: "string" as const } }, required: ["path"] },
    strict: false,
  }
  return ActivatedCapability.parse({
    requested_ref: ref,
    executable_ref: ref,
    provider_name: name,
    definition,
    definition_digest: providerToolDefinitionDigest(definition),
    payload_chars: providerToolDefinitionChars(definition),
    payload_tokens: providerToolDefinitionTokens(definition),
  })
}

const zetaActivation = makeToolActivation("zeta_ext")
const alphaActivation = makeToolActivation("alpha_ext")
const readActivation = makeToolActivation("read")

const baseDefinition = {
  providerNames: ["capability_search"],
  definitionDigest: "4".repeat(64),
  payloadChars: 120,
  payloadTokens: 30,
}

function receiptPart(receipt: ReturnType<typeof createCapabilityRevealReceipt>, id: string): Message.ToolPart {
  return Message.ToolPart.parse({
    id,
    sessionID: "session_reveal",
    messageID: occurrenceID,
    type: "tool",
    callID: receipt.search_call_id,
    tool: "capability_search",
    state: {
      status: "completed",
      input: {
        queries: ["ext"],
        exact_refs: receipt.activated.map((entry) => entry.requested_ref),
        limit: 5,
      },
      output: "revealed",
      title: "Capability search",
      metadata: { [CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: receipt },
      time: { start: receipt.revision * 10, end: receipt.revision * 10 + 1 },
    },
  })
}

describe("monotonic occurrence capability reveal receipts", () => {
  test("fits live replacements into the remaining allowance in activation order", () => {
    const admitted: string[] = []
    let usage: ReturnType<typeof carriedToolUsage> = { count: 62, chars: 159_000, tokens: 39_000 }
    for (const item of [zetaActivation, makeToolActivation("grown"), alphaActivation, readActivation]) {
      const definition = item.provider_name === "grown"
        ? { ...item.definition, description: "Expanded ".repeat(200) }
        : item.definition
      const next = carriedToolUsage(item.requested_ref, definition, usage)
      if (next) {
        admitted.push(item.provider_name)
        usage = next
      }
    }
    expect(admitted).toEqual(["zeta_ext", "alpha_ext"])
    expect(usage).toEqual({
      count: 64,
      chars: 159_000 + zetaActivation.payload_chars + alphaActivation.payload_chars,
      tokens: 39_000 + zetaActivation.payload_tokens + alphaActivation.payload_tokens,
    })
    const changed = { ...alphaActivation.definition, description: "full ".repeat(7000) }
    expect(() => carriedToolUsage({ ...alphaActivation.requested_ref, owner_ref: "project-tools" }, changed))
      .toThrow("maximum is 32000 chars / 8000 estimated tokens")
  })

  test("counts inherited and newly activated definitions against one session allowance", () => {
    const carried = Array.from({ length: 63 }, (_, index) => makeToolActivation("prior_" + index))
    const base = capabilityRevealBaseDefinitions(
      [alphaActivation.definition, ...carried.map((item) => item.definition)],
      Object.fromEntries(carried.map((item) => [item.provider_name, item.provider_name])),
    )
    const prior = foldCapabilityRevealReceipts({ occurrenceID, parts: [], baseDefinition: base })
    const atLimit = reduceCapabilityRevealCandidate({ prior, activated: [zetaActivation] })
    expect(atLimit.budget).toMatchObject({
      routine: { count: 1, tokens: alphaActivation.payload_tokens }, carried: { count: 63 },
      added: { count: 1, tokens: zetaActivation.payload_tokens },
      total: { count: 65, tokens: base.payloadTokens + zetaActivation.payload_tokens },
    })
    expect(() => reduceCapabilityRevealCandidate({ prior, activated: [zetaActivation, makeToolActivation("more")] }))
      .toThrow("Session extension budget exceeded (65/64 tools")
  })

  test("folds sequential reveals strictly in monotonic activation order without alphabetical reordering", () => {
    const initial = foldCapabilityRevealReceipts({ occurrenceID, parts: [], baseDefinition })
    expect({ chars: initial.payloadChars, tokens: initial.payloadTokens }).toEqual({
      chars: baseDefinition.payloadChars,
      tokens: baseDefinition.payloadTokens,
    })

    // First reveal activates zeta_ext
    const firstCandidate = reduceCapabilityRevealCandidate({ prior: initial, activated: [zetaActivation] })
    const firstReceipt = createCapabilityRevealReceipt({
      occurrence_id: occurrenceID,
      search_call_id: "call_search_1",
      prior_revision: 0,
      revision: 1,
      result_refs: [zetaActivation.requested_ref],
      activated: [zetaActivation],
      active_refs: firstCandidate.activeRefs,
      active_definition_digest: firstCandidate.definitionDigest,
      active_payload_chars: firstCandidate.payloadChars,
      active_payload_tokens: firstCandidate.payloadTokens,
    })
    const afterFirst = foldCapabilityRevealReceipts({
      occurrenceID,
      parts: [receiptPart(firstReceipt, "part_search_1")],
      baseDefinition,
    })
    expect(afterFirst.definitions.map((item) => item.provider_name)).toEqual(["zeta_ext"])

    // Second reveal activates alpha_ext — MUST be appended AFTER zeta_ext (never re-sorted before it!)
    const secondCandidate = reduceCapabilityRevealCandidate({ prior: afterFirst, activated: [alphaActivation] })
    const secondReceipt = createCapabilityRevealReceipt({
      occurrence_id: occurrenceID,
      search_call_id: "call_search_2",
      prior_revision: 1,
      revision: 2,
      result_refs: [alphaActivation.requested_ref],
      activated: [alphaActivation],
      active_refs: secondCandidate.activeRefs,
      active_definition_digest: secondCandidate.definitionDigest,
      active_payload_chars: secondCandidate.payloadChars,
      active_payload_tokens: secondCandidate.payloadTokens,
    })
    // Pass parts out of order to verify folding orders by revision and preserves monotonic activation order
    const finalState = foldCapabilityRevealReceipts({
      occurrenceID,
      parts: [receiptPart(secondReceipt, "part_search_2"), receiptPart(firstReceipt, "part_search_1")],
      baseDefinition,
    })
    expect({
      revision: finalState.revision,
      definitions: finalState.definitions.map((item) => item.provider_name),
      payloadChars: finalState.payloadChars,
    }).toEqual({
      revision: 2,
      definitions: ["zeta_ext", "alpha_ext"],
      payloadChars: baseDefinition.payloadChars + zetaActivation.payload_chars + alphaActivation.payload_chars,
    })

    const projection = createTurnCapabilityProjection({
      occurrenceID,
      harnessProjectionHash,
      catalogRevision,
      permanentRefs: [
        capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: "capability_search" }),
      ],
      state: finalState,
    })
    expect(projection.active_refs.map((ref) => ref.local_ref)).toEqual(["capability_search", "zeta_ext", "alpha_ext"])
  })

  test("accounts for the permanent base while admitting an extension within its separate allowance", () => {
    const prior = foldCapabilityRevealReceipts({
      occurrenceID,
      parts: [],
      baseDefinition: {
        providerNames: ["capability_search"],
        definitionDigest: "5".repeat(64),
        payloadChars: 31_950,
        payloadTokens: 7_990,
      },
    })
    const candidate = reduceCapabilityRevealCandidate({ prior, activated: [readActivation] })
    expect({ chars: candidate.payloadChars, tokens: candidate.payloadTokens, refs: candidate.activeRefs }).toEqual({
      chars: 31_950 + readActivation.payload_chars,
      tokens: 7_990 + readActivation.payload_tokens,
      refs: [readActivation.requested_ref],
    })
  })

  test("reports a typed conflict when a reveal collides with a non-registry permanent base name", () => {
    const prior = foldCapabilityRevealReceipts({
      occurrenceID,
      parts: [],
      baseDefinition: capabilityRevealBaseDefinitions([
        {
          name: "capability_search",
          description: "Search.",
          input_schema: { type: "object" },
          strict: false,
        },
        {
          name: "custom_base",
          description: "Base.",
          input_schema: { type: "object" },
          strict: false,
        },
      ]),
    })
    const colliding = ActivatedCapability.parse({
      requested_ref: capabilityRef({ kind: "mcp_tool", source: "project", owner_ref: "mcp-config", local_ref: "custom_base" }),
      executable_ref: capabilityRef({ kind: "mcp_tool", source: "project", owner_ref: "mcp-config", local_ref: "custom_base" }),
      provider_name: "custom_base",
      definition: { name: "custom_base", description: "Collision", input_schema: { type: "object" }, strict: false },
      definition_digest: providerToolDefinitionDigest({
        name: "custom_base",
        description: "Collision",
        input_schema: { type: "object" },
        strict: false,
      }),
      payload_chars: providerToolDefinitionChars({
        name: "custom_base",
        description: "Collision",
        input_schema: { type: "object" },
        strict: false,
      }),
      payload_tokens: providerToolDefinitionTokens({
        name: "custom_base",
        description: "Collision",
        input_schema: { type: "object" },
        strict: false,
      }),
    })
    expect(() => reduceCapabilityRevealCandidate({ prior, activated: [colliding] })).toThrow(
      CapabilityRevealBaseDefinitionConflictError,
    )
  })

  test("rejects broken revision chains and duplicate call IDs", () => {
    const initial = foldCapabilityRevealReceipts({ occurrenceID, parts: [], baseDefinition })
    const candidate = reduceCapabilityRevealCandidate({ prior: initial, activated: [readActivation] })
    const gapReceipt = createCapabilityRevealReceipt({
      occurrence_id: occurrenceID,
      search_call_id: "call_gap",
      prior_revision: 1,
      revision: 2,
      result_refs: [readActivation.requested_ref],
      activated: [readActivation],
      active_refs: candidate.activeRefs,
      active_definition_digest: candidate.definitionDigest,
      active_payload_chars: candidate.payloadChars,
      active_payload_tokens: candidate.payloadTokens,
    })
    expect(() =>
      foldCapabilityRevealReceipts({
        occurrenceID,
        parts: [receiptPart(gapReceipt, "part_gap")],
        baseDefinition,
      }),
    ).toThrow(CorruptCapabilityRevealError)
  })
})
