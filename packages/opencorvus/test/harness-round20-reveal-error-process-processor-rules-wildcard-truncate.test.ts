import { describe, expect, test } from "bun:test"
import { CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import {
  ActivatedCapability,
  activatedCapability,
  assertCapabilityToolDefinitionBudget,
  capabilityRevealBaseDefinitions,
  carriedToolUsage,
} from "../src/capability/reveal-receipt"
import { ProviderError } from "../src/provider/error"
import { Process } from "../src/util/process"
import { SessionProcessor } from "../src/session/processor"
import { CapabilityRules } from "../src/capability/rules"
import { Wildcard } from "../src/util/wildcard"
import { Truncate } from "../src/tool/truncation"

function lookupRef(): CapabilityRef {
  return { kind: "tool", source: "platform", owner_ref: "runtime-projection:worker", local_ref: "lookup" }
}

describe("Harness Round 20: Single-Pass Reveal Measurement, Linear ProviderError JSONC Redaction, Zero-Copy Process Buffers, Safe Processor Failure Keys, Zero-Alloc CapabilityRules/Wildcard & Lazy Truncate Cleanup", () => {
  test("R20-1: a prior activation retains the accepted schema after the caller edits nested fields", () => {
    const ref = lookupRef()
    const field = { type: "string", description: "Original path" }
    const definition = Object.freeze({
      name: "lookup", description: "Find a record", strict: false,
      input_schema: { type: "object", properties: { path: field }, required: ["path"] },
    })
    const prior = activatedCapability(ref, ref, definition)
    field.description = "New path with a longer name"
    const next = activatedCapability(ref, ref, definition)
    ref.local_ref = "subsequent"
    expect([prior.requested_ref.local_ref, prior.executable_ref.local_ref]).toEqual(["lookup", "lookup"])
    expect(ActivatedCapability.parse(prior).definition.input_schema)
      .toMatchObject({ properties: { path: { description: "Original path" } } })
    expect(ActivatedCapability.parse(next).definition.input_schema)
      .toMatchObject({ properties: { path: { description: field.description } } })
    const base = capabilityRevealBaseDefinitions([definition])
    expect(base.providerNames).toEqual(["lookup"])
    expect([next.payload_chars, next.payload_tokens]).toEqual([base.payloadChars, base.payloadTokens])
  })

  test("R20-7: carrying a shallow-frozen definition charges the live schema and enforces the leaf limit", () => {
    const ref = lookupRef()
    const field = { type: "string", description: "Short" }
    const definition = Object.freeze({
      name: "lookup", description: "Find a record", strict: false,
      input_schema: { type: "object", properties: { path: field } },
    })
    const first = assertCapabilityToolDefinitionBudget(ref, definition)
    expect(carriedToolUsage(ref, definition)).toEqual({ count: 1, chars: first.chars, tokens: first.tokens })
    field.description = "界".repeat(32_001)
    const live = capabilityRevealBaseDefinitions([definition])
    let outcome: unknown
    try {
      outcome = carriedToolUsage(ref, definition)
    } catch (error) {
      outcome = error
    }
    expect(outcome).toMatchObject({
      code: "capability_tool_definition_budget_exceeded", capabilityRef: CapabilityRefCodec.encode(ref),
      chars: live.payloadChars, tokens: live.payloadTokens,
    })
  })

  test("R20-2: ProviderError.redactSensitiveProviderPayload handles plain text, JSONC comments, nested JSON strings, and multi-secret objects linearly", () => {
    const plain = "Upstream failed: Authorization: Bearer sk-live-secret-token-999"
    const redactedPlain = ProviderError.redactSensitiveProviderPayload(plain)
    expect(redactedPlain).toBe("Upstream failed: Authorization: <redacted>")

    const standaloneBearer = ProviderError.redactSensitiveProviderPayload("Bearer sk-standalone-secret-456")
    expect(standaloneBearer).toBe("Bearer <redacted>")

    const jsonc = [
      "{",
      '  // api_key: leaked-comment-secret',
      '  "headers": { "x-api-key": "raw-header-secret", "x-request-id": "req-123" },',
      '  "nested": "{\\"token\\":\\"nested-token-secret\\",\\"ok\\":true}",',
      '  "plainField": "safe diagnostic message"',
      "}",
    ].join("\n")
    const redactedJsonc = ProviderError.redactSensitiveProviderPayload(jsonc)
    expect(redactedJsonc).toBe(
      [
        "{",
        "  // <redacted>",
        '  "headers": { "x-api-key": "<redacted>", "x-request-id": "req-123" },',
        '  "nested": "{\\"token\\":\\"<redacted>\\",\\"ok\\":true}",',
        '  "plainField": "safe diagnostic message"',
        "}",
      ].join("\n"),
    )
  })

  test("R20-3: Process.readBytes concatenates Uint8Array streams cleanly via zero-copy views and enforces maxBytes", async () => {
    async function* byteStream() {
      yield new Uint8Array([104, 101, 108]) // "hel"
      yield new Uint8Array([108, 111]) // "lo"
    }
    const buf = await Process.readBytes(byteStream(), { maxBytes: 16 })
    expect(buf.toString("utf8")).toBe("hello")

    await expect(Process.readBytes(byteStream(), { maxBytes: 4, label: "r20-stream" })).rejects.toThrow(
      "r20-stream exceeded 4 byte limit",
    )
  })

  test("R20-4: SessionProcessor distinguishes structured diagnostic data including null-prototype objects", () => {
    const loop = SessionProcessor.createToolLoopState("ses_r20_repeat")
    const now = Date.now()
    const distinctErrors = [
      { code: "ERR_STEP_1", detail: "first" },
      { code: "ERR_STEP_2", detail: "second" },
      Object.assign(Object.create(null), { code: "ERR_STEP_3", big: 123n }),
      { code: "ERR_STEP_4", detail: "fourth" },
    ]
    const actions: string[] = []
    for (let i = 0; i < distinctErrors.length; i += 1) {
      const decision = SessionProcessor.RepeatedCallTestHooks.evaluateRepeatedToolCall(
        loop,
        "probe_tool",
        { target: "same" },
        now + i * 10,
        `step_${i}`,
      )
      actions.push(decision.action)
      decision.recordFailure?.({ name: "ProbeError", message: "failed", data: distinctErrors[i] }, now + i * 10 + 1)
    }
    // Distinct structured failure payloads produce distinct comparison keys and stay allowed.
    expect(actions).toEqual(["allow", "allow", "allow", "allow"])

    // Identical structured failure payloads share a comparison key and escalate once the streak threshold is met.
    const sameLoop = SessionProcessor.createToolLoopState("ses_r20_repeat_same")
    const sameActions: string[] = []
    for (let i = 0; i < 4; i += 1) {
      const decision = SessionProcessor.RepeatedCallTestHooks.evaluateRepeatedToolCall(
        sameLoop,
        "probe_tool",
        { target: "same" },
        now + i * 10,
        `same_step_${i}`,
      )
      sameActions.push(decision.action)
      decision.recordFailure?.({
        name: "ProbeError", message: "failed", data: { code: "ERR_IDENTICAL", detail: "stuck" },
      }, now + i * 10 + 1)
    }
    expect(sameActions.slice(0, 3)).toEqual(["allow", "allow", "allow"])
    expect(sameActions[3]).toBe("advisory_allow")
  })

  test("R20-5 & R20-6: CapabilityRules evaluates in reverse order without merging arrays, Wildcard fast-paths match exact & wildcard patterns, and Truncate.cleanup completes cleanly", async () => {
    const baseRules = CapabilityRules.fromConfig({ "*": "allow", edit: "deny" })
    const overrideRules = CapabilityRules.fromConfig({ edit: "allow", bash: "deny" })

    expect(CapabilityRules.evaluate("write", "*", baseRules, undefined, overrideRules).action).toBe("allow")
    expect(CapabilityRules.evaluate("apply_patch", "*", baseRules).action).toBe("deny")
    expect(CapabilityRules.evaluate("bash", "*", baseRules, overrideRules).action).toBe("deny")
    expect(CapabilityRules.evaluate("read", "*", undefined, baseRules).action).toBe("allow")

    expect(Wildcard.match("anything/path", "*")).toBe(true)
    expect(Wildcard.match("read", "read")).toBe(true)
    expect(Wildcard.match("read", "write")).toBe(false)
    expect(Wildcard.match("ls", "ls *")).toBe(true)
    expect(Wildcard.match("ls -la", "ls *")).toBe(true)
    expect(Wildcard.match("src\\index.ts", "src/*.ts")).toBe(true)

    const cleanupReceipt = await Truncate.cleanup()
    expect(cleanupReceipt.scanned).toBeGreaterThanOrEqual(0)
  })
})
