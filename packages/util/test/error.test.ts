import { describe, expect, test } from "bun:test"
import z from "zod"
import { NamedError } from "../src/error"

/**
 * 2026-04-30 — generic serialization paths (`String(err)`, `err.message`,
 * AI-SDK tool error envelopes, JSON.stringify(plainError)) only see
 * `Error.message`. The prior `super(name, options)` made every NamedError
 * report just its class name — the structured `data` (including the
 * canonical `message` field on every error schema) was hidden behind
 * `.data`, so 16+ extraction sites in orchestrator/tools.ts produced
 * messages like "WorktreeCreateFailedError: WorktreeCreateFailedError"
 * instead of the actual diagnostic. Fix folds `data.message` (or the full
 * payload as JSON) into `Error.message` at construction time so all
 * generic consumers see the real cause.
 */

describe("NamedError", () => {
  const SampleError = NamedError.create("SampleError", z.object({ message: z.string() }))

  const MultiFieldError = NamedError.create("MultiFieldError", z.object({ code: z.number(), reason: z.string() }))

  test("Error.message includes data.message when schema has a message field", () => {
    const err = new SampleError({ message: "head missing" })
    expect(err.message).toBe("SampleError: head missing")
    expect(err.toString()).toBe("SampleError: head missing")
    expect(String(err)).toBe("SampleError: head missing")
  })

  test("Error.message serializes full payload when there is no message field", () => {
    const err = new MultiFieldError({ code: 42, reason: "denied" })
    expect(err.message).toContain("MultiFieldError")
    expect(err.message).toContain("denied")
    expect(err.message).toContain("42")
  })

  test("serialized errors require the declared data envelope", () => {
    const envelope: unknown = JSON.parse(JSON.stringify(new SampleError({ message: "confirmed" }).toObject()))
    if (!SampleError.isInstance(envelope)) throw new Error("expected SampleError")
    expect(envelope.data.message).toBe("confirmed")
    for (const malformed of [{ name: "SampleError" }, { name: "SampleError", data: { message: 7 } }]) {
      expect(SampleError.isInstance(malformed)).toBe(false)
      const parsed = SampleError.Schema.safeParse(malformed)
      expect(parsed.error?.issues[0]?.code).toBe("invalid_type")
    }
    const Detail = NamedError.create("Detail", z.unknown())
    expect(new Detail(Symbol("unavailable")).message).toBe("Detail: Symbol(unavailable)")
  })

  test("structured data still readable via .data", () => {
    const err = new SampleError({ message: "head missing" })
    expect(err.data.message).toBe("head missing")
    expect(err.name).toBe("SampleError")
    expect(SampleError.isInstance(err)).toBe(true)
  })

  test("err.message survives generic catch + rethrow envelopes", () => {
    let captured = ""
    try {
      throw new SampleError({ message: "concrete diagnostic" })
    } catch (e) {
      captured = e instanceof Error ? e.message : String(e)
    }
    expect(captured).toContain("concrete diagnostic")
  })

  test("isInstance evaluates booleans safely across instances, serialized payloads, null, and primitives", () => {
    const err = new SampleError({ message: "ok" })
    const other = new MultiFieldError({ code: 1, reason: "other" })
    expect(SampleError.isInstance(err)).toBe(true)
    expect(SampleError.isInstance(err.toObject())).toBe(true)
    expect(SampleError.isInstance(other)).toBe(false)
    expect(SampleError.isInstance(null)).toBe(false)
    expect(SampleError.isInstance(undefined)).toBe(false)
    expect(SampleError.isInstance("SampleError")).toBe(false)
  })

  test("constructor formats null-prototype cyclic payloads with deterministic fallback text", () => {
    const CycleError = NamedError.create("CycleError", z.unknown())
    const cyclic = Object.create(null) as Record<string, unknown>
    cyclic.self = cyclic
    const err = new CycleError(cyclic)
    expect(err.name).toBe("CycleError")
    expect(err.message).toBe("CycleError: [Unserializable]")
  })
})
