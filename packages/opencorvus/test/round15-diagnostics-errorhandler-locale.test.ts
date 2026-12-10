import { describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { namedErrorStatus, serverErrorResponse } from "../src/server/error-handler"
import { errorDiagnostic } from "../src/util/error-diagnostics"
import { Locale } from "../src/util/locale"

describe("Round 15: util/error-diagnostics DAG and non-Error safety contract", () => {
  test("preserves full diagnostics for shared non-circular causes across AggregateError children", () => {
    const sharedCause = Object.assign(new Error("shared root failure"), { code: "E_SHARED" })
    const branchA = new Error("branch A failed", { cause: sharedCause })
    const branchB = new Error("branch B failed", { cause: sharedCause })

    const diagnostic = errorDiagnostic(new AggregateError([branchA, branchB], "both branches failed"))

    expect(diagnostic.errors?.[0]?.cause).toMatchObject({
      name: "Error",
      message: "shared root failure",
      code: "E_SHARED",
    })
    expect(diagnostic.errors?.[1]?.cause).toMatchObject({
      name: "Error",
      message: "shared root failure",
      code: "E_SHARED",
    })
    expect(typeof diagnostic.errors?.[0]?.cause?.stack).toBe("string")
    expect(typeof diagnostic.errors?.[1]?.cause?.stack).toBe("string")
  })

  test("terminates on cyclic causes and survives null-prototype, throwing toString, Symbol, and non-iterable AggregateError", () => {
    const cycleA = new Error("cycle A") as Error & { cause?: unknown }
    const cycleB = new Error("cycle B", { cause: cycleA })
    cycleA.cause = cycleB

    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { reason: "null-proto" })
    const throwingToString = {
      name: "CustomBroken",
      toString() {
        throw new Error("toString boom")
      },
    }
    const brokenAggregate = new AggregateError([], "broken aggregate")
    Object.defineProperty(brokenAggregate, "errors", { value: 42 })

    const cyclicDiag = errorDiagnostic(cycleA)
    expect(cyclicDiag.message).toBe("cycle A")
    expect(cyclicDiag.cause?.message).toBe("cycle B")
    expect(cyclicDiag.cause?.cause).toEqual({ name: "Error", message: "cycle A" })

    expect(errorDiagnostic(nullProto)).toEqual({
      name: "NonError",
      message: '{"reason":"null-proto"}',
    })
    expect(errorDiagnostic(throwingToString)).toEqual({
      name: "CustomBroken",
      message: '{"name":"CustomBroken","toString":"[Function: toString]"}',
    })
    expect(errorDiagnostic(Symbol("fatal"))).toEqual({
      name: "NonError",
      message: "Symbol(fatal)",
    })
    expect(errorDiagnostic(brokenAggregate)).toMatchObject({
      name: "AggregateError",
      message: "broken aggregate",
    })
  })

  test("preserves plain error-like messages and isolates throwing getters on hostile objects", () => {
    const plainErrorLike = { name: "ProviderTimeout", message: "upstream timed out", code: "ETIMEDOUT" }
    const hostile = {}
    for (const key of ["name", "message", "stack", "code", "cause"]) {
      Object.defineProperty(hostile, key, {
        enumerable: true,
        get() {
          throw new Error(`getter ${key} boom`)
        },
      })
    }
    const hostileAggregate = new AggregateError([], "hostile aggregate")
    Object.defineProperty(hostileAggregate, "errors", {
      get() {
        throw new Error("errors getter boom")
      },
    })

    expect(errorDiagnostic(plainErrorLike)).toEqual({
      name: "ProviderTimeout",
      message: "upstream timed out",
      code: "ETIMEDOUT",
    })
    expect(errorDiagnostic(hostile)).toEqual({
      name: "NonError",
      message: "[object Object]",
    })
    expect(errorDiagnostic(hostileAggregate)).toMatchObject({
      name: "AggregateError",
      message: "hostile aggregate",
    })
  })
})

describe("Round 15: server/error-handler immutable response headers and status map contract", () => {
  test("clones immutable Response headers on HTTPException and attaches x-opencorvus-request-id", async () => {
    const app = new Hono()
      .onError(serverErrorResponse)
      .get("/redirect-boom", () => {
        throw new HTTPException(302, { res: Response.redirect("https://opencorvus.ai/docs", 302) })
      })

    const response = await app.request("/redirect-boom")
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe("https://opencorvus.ai/docs")
    expect(response.headers.get("x-opencorvus-request-id")).toMatch(/^[0-9a-f-]{36}$/)
  })

  test("preserves exact status mapping, prefix precedence, and prototype-safe unknown fallback", () => {
    const cases = {
      notFound: namedErrorStatus({ name: "NotFoundError" }),
      forbidden: namedErrorStatus({ name: "RequestOriginForbiddenError" }),
      providerAuthConflict: namedErrorStatus({ name: "ProviderAuthOAuthExchangeActiveError" }),
      providerAuthPrefix: namedErrorStatus({ name: "ProviderAuthUnlistedVariantError" }),
      worktreePrecondition: namedErrorStatus({ name: "WorktreeNotGitError" }),
      worktreeUnavailable: namedErrorStatus({ name: "WorktreeOwnershipObservationError" }),
      worktreePrefix: namedErrorStatus({ name: "WorktreeUnlistedVariantError" }),
      fileUploadConflict: namedErrorStatus({ name: "FileUploadConflictError" }),
      fileUploadPrefix: namedErrorStatus({ name: "FileUploadUnlistedVariantError" }),
      automationManualPending: namedErrorStatus({ name: "AutomationManualRunPendingError" }),
      automationReceiptUnavailable: namedErrorStatus({ name: "AutomationManualRunReceiptUnavailableError" }),
      upstreamGateway: namedErrorStatus({ name: "SkillMarketUpstreamError" }),
      prototypeKey: namedErrorStatus({ name: "toString" }),
      unknownName: namedErrorStatus({ name: "UnregisteredBoomError" }),
    }

    expect(cases).toEqual({
      notFound: 404,
      forbidden: 403,
      providerAuthConflict: 409,
      providerAuthPrefix: 400,
      worktreePrecondition: 412,
      worktreeUnavailable: 503,
      worktreePrefix: 400,
      fileUploadConflict: 409,
      fileUploadPrefix: 400,
      automationManualPending: 409,
      automationReceiptUnavailable: 409,
      upstreamGateway: 502,
      prototypeKey: 500,
      unknownName: 500,
    })
  })
})

describe("Round 15: util/locale truncate and timestamp formatting contract", () => {
  test("handles zero, negative, single-character, exact, and overflow truncation cleanly", () => {
    expect({
      negative: Locale.truncate("abcdef", -3),
      zero: Locale.truncate("abcdef", 0),
      one: Locale.truncate("abcdef", 1),
      exact: Locale.truncate("abc", 3),
      overflow: Locale.truncate("abcdef", 4),
    }).toEqual({
      negative: "",
      zero: "",
      one: "…",
      exact: "abc",
      overflow: "abc…",
    })

    const todayFormatted = Locale.todayTimeOrDateTime(Date.now())
    const pastFormatted = Locale.todayTimeOrDateTime(Date.UTC(2020, 0, 15, 12, 0, 0))
    expect(todayFormatted.length).toBeGreaterThan(0)
    expect(pastFormatted).toContain(" · ")
  })

  test("handles non-finite lengths and preserves whole UTF-16 surrogate pairs when truncating", () => {
    expect({
      nan: Locale.truncate("abcdef", Number.NaN),
      negInf: Locale.truncate("abcdef", Number.NEGATIVE_INFINITY),
      posInf: Locale.truncate("abcdef", Number.POSITIVE_INFINITY),
      emojiFit: Locale.truncate("a🌐b", 3),
      emojiTruncate: Locale.truncate("🌐🚀✨", 2),
      extBTruncate: Locale.truncate("𠀀𠀁𠀂", 2),
    }).toEqual({
      nan: "",
      negInf: "",
      posInf: "abcdef",
      emojiFit: "a🌐b",
      emojiTruncate: "🌐…",
      extBTruncate: "𠀀…",
    })
  })
})
