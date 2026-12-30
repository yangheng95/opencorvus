import { describe, expect, test } from "bun:test"
import { memoryQueryTerms } from "@/memory/search-text"
import { Reply as PermissionReply } from "@/permission/authority-contracts"
import { RsiMutationSchema } from "@/rsi/contracts/mutations"

describe("Round 50 backend Astra remediation contracts (GS/GT)", () => {
  test("GS-05: underscore-only query produces zero FTS terms so it routes to literal symbol search", () => {
    expect(memoryQueryTerms("__")).toEqual([])
    expect(memoryQueryTerms("__init__")).toEqual(["init"])
  })

  test("GT-03: lone UTF-16 surrogates are rejected by PermissionReply and RsiMutationSchema", () => {
    const badReply = PermissionReply.safeParse({
      requestID: "per_123",
      decision: "deny",
      actorID: "operator\ud800",
      message: "deny\ud800",
    })
    expect(badReply.success).toBe(false)

    const goodReply = PermissionReply.safeParse({
      requestID: "per_123",
      decision: "deny",
      actorID: "operator-1",
      message: "denied cleanly",
    })
    expect(goodReply.success).toBe(true)

    const badRsi = RsiMutationSchema.safeParse({
      scope: "global",
      projectID: null,
      expected: {
        scopeKey: "global",
        activationID: "00000000-0000-4000-8000-000000000000",
        commitSha: "factory",
        revision: 1,
      },
      idempotencyKey: "gt-note\ud800",
    })
    expect(badRsi.success).toBe(false)
  })
})
