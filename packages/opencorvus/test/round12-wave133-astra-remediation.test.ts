import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import type { LanguageModelUsage } from "ai"
import { tmpdir } from "./fixture/fixture"
import { Session } from "../src/session"
import type { Provider } from "../src/provider/provider"
import { UsageLedger } from "../src/usage"
import { ProviderUsageEventTable } from "../src/usage/usage.sql"
import { Database, eq } from "../src/storage/db"
import { AcceptanceSpecSchema } from "../src/acceptance/types"
import { MemoryInjection } from "../src/memory/injection"
import {
  coerceDeleteSearch,
  targetDirectory,
  validateRolloutViewSelection,
  validateSessionDeleteSelector,
} from "../src/cli/cmd/session"
import { coerceOutputPath } from "../src/cli/output/result"
import { t } from "../src/cli/interactive/i18n"

function paidModel(): Provider.Model {
  return {
    id: "paid",
    providerID: "astra",
    name: "Astra Paid",
    api: {
      id: "paid",
      npm: "@ai-sdk/openai-compatible",
      protocol: "openai-compatible",
      url: "http://127.0.0.1:18021/v1",
    },
    status: "active",
    headers: {},
    options: {},
    cost: {
      available: true,
      input: 2,
      output: 4,
      cache: { read: 1, write: 0 },
    },
    limit: { context: 128_000, output: 8_192 },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "2026-12-01",
  }
}

describe("Round 12 Wave 133 Astra remediation positive contracts", () => {
  test("AS-02 & AS-03: getUsage normalizes fractional, exceeding, and negative breakdowns to safe-integer parent totals with zero unsupported cost", () => {
    const model = paidModel()

    // Valid conserved partition control
    const valid = Session.getUsage({
      model,
      usage: {
        inputTokens: 100,
        inputTokenDetails: { noCacheTokens: 70, cacheReadTokens: 30, cacheWriteTokens: 0 },
        outputTokens: 20,
        outputTokenDetails: { textTokens: 15, reasoningTokens: 5 },
        totalTokens: 120,
        raw: {
          prompt_tokens: 100,
          completion_tokens: 20,
          total_tokens: 120,
          prompt_tokens_details: { cached_tokens: 30 },
          completion_tokens_details: { reasoning_tokens: 5 },
        },
      } as LanguageModelUsage,
    })
    expect(valid).toEqual({
      billing: { status: "priced" },
      cost: 0.00025,
      tokens: { total: 120, input: 70, output: 15, reasoning: 5, cache: { read: 30, write: 0 } },
    })

    // AS-02: fractional cached_tokens: 2.5 -> safe integers, total=120, unknown billing, cost=0, accepted by UsageLedger.record
    const fractional = Session.getUsage({
      model,
      usage: {
        inputTokens: 100,
        inputTokenDetails: { noCacheTokens: 97.5, cacheReadTokens: 2.5, cacheWriteTokens: 0 },
        outputTokens: 20,
        outputTokenDetails: { textTokens: 15, reasoningTokens: 5 },
        totalTokens: 120,
        raw: {
          prompt_tokens: 100,
          completion_tokens: 20,
          total_tokens: 120,
          prompt_tokens_details: { cached_tokens: 2.5 },
          completion_tokens_details: { reasoning_tokens: 5 },
        },
      } as LanguageModelUsage,
    })
    expect(fractional).toEqual({
      billing: undefined,
      cost: 0,
      tokens: { total: 120, input: 100, output: 15, reasoning: 5, cache: { read: 0, write: 0 } },
    })
    const ledgerID = UsageLedger.record({
      providerID: "astra",
      modelID: "paid",
      tokens: fractional.tokens,
      costUSD: fractional.cost,
      billing: fractional.billing,
    })
    const row = Database.use((db) =>
      db.select().from(ProviderUsageEventTable).where(eq(ProviderUsageEventTable.id, ledgerID)).get(),
    )
    expect(row).toMatchObject({
      id: ledgerID,
      input_tokens: 100,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      output_tokens: 15,
      reasoning_tokens: 5,
      total_tokens: 120,
      cost_usd: 0,
      billing_status: "unknown",
    })

    // AS-03: cached_tokens exceeding inputTokens (300 > 100) must not inflate total to 320 or bill cost
    const excessCache = Session.getUsage({
      model,
      usage: {
        inputTokens: 100,
        inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 300, cacheWriteTokens: 0 },
        outputTokens: 20,
        outputTokenDetails: { textTokens: 15, reasoningTokens: 5 },
        totalTokens: 120,
        raw: {
          prompt_tokens: 100,
          completion_tokens: 20,
          total_tokens: 120,
          prompt_tokens_details: { cached_tokens: 300 },
          completion_tokens_details: { reasoning_tokens: 5 },
        },
      } as LanguageModelUsage,
    })
    expect(excessCache).toEqual({
      billing: undefined,
      cost: 0,
      tokens: { total: 120, input: 100, output: 15, reasoning: 5, cache: { read: 0, write: 0 } },
    })

    // AS-03: reasoning_tokens exceeding outputTokens (55 > 20) must not inflate total to 155 or bill cost
    const excessReasoning = Session.getUsage({
      model,
      usage: {
        inputTokens: 100,
        inputTokenDetails: { noCacheTokens: 70, cacheReadTokens: 30, cacheWriteTokens: 0 },
        outputTokens: 20,
        outputTokenDetails: { textTokens: 0, reasoningTokens: 55 },
        totalTokens: 120,
        raw: {
          prompt_tokens: 100,
          completion_tokens: 20,
          total_tokens: 120,
          prompt_tokens_details: { cached_tokens: 30 },
          completion_tokens_details: { reasoning_tokens: 55 },
        },
      } as LanguageModelUsage,
    })
    expect(excessReasoning).toEqual({
      billing: undefined,
      cost: 0,
      tokens: { total: 120, input: 70, output: 20, reasoning: 0, cache: { read: 30, write: 0 } },
    })

    // AS-03: negative cached_tokens (-10) must not inflate total to 130
    const negativeCache = Session.getUsage({
      model,
      usage: {
        inputTokens: 100,
        inputTokenDetails: { noCacheTokens: 110, cacheReadTokens: -10, cacheWriteTokens: 0 },
        outputTokens: 20,
        outputTokenDetails: { textTokens: 15, reasoningTokens: 5 },
        totalTokens: 120,
        raw: {
          prompt_tokens: 100,
          completion_tokens: 20,
          total_tokens: 120,
          prompt_tokens_details: { cached_tokens: -10 },
          completion_tokens_details: { reasoning_tokens: 5 },
        },
      } as LanguageModelUsage,
    })
    expect(negativeCache).toEqual({
      billing: undefined,
      cost: 0,
      tokens: { total: 120, input: 100, output: 15, reasoning: 5, cache: { read: 0, write: 0 } },
    })
  })

  test("AS-04: AcceptanceSpecSchema rejects whitespace-only criteria, scorer name, and shell command while accepting substantive checks", () => {
    const baseSpec = {
      id: "acc-as",
      title: "Item",
      severity: "essential" as const,
    }
    expect(
      AcceptanceSpecSchema.safeParse({
        ...baseSpec,
        scorers: [{ type: "llm_judge", name: "Item judge", criteria: "          " }],
      }).success,
    ).toBe(false)
    expect(
      AcceptanceSpecSchema.safeParse({
        ...baseSpec,
        scorers: [{ type: "llm_judge", name: "   ", criteria: "Does item.txt contain initial?" }],
      }).success,
    ).toBe(false)
    expect(
      AcceptanceSpecSchema.safeParse({
        ...baseSpec,
        scorers: [{ type: "llm_judge", name: "Item judge", criteria: "\t \t \t \t \t " }],
      }).success,
    ).toBe(false)
    expect(
      AcceptanceSpecSchema.safeParse({
        ...baseSpec,
        scorers: [{ type: "heuristic", name: "check", spec: { kind: "shell", cmd: "   " } }],
      }).success,
    ).toBe(false)

    const validJudge = AcceptanceSpecSchema.safeParse({
      ...baseSpec,
      scorers: [{ type: "llm_judge", name: "Item judge", criteria: "Is item.txt present and equal to initial?" }],
    })
    expect(validJudge.success).toBe(true)

    const validShell = AcceptanceSpecSchema.safeParse({
      ...baseSpec,
      scorers: [{ type: "heuristic", name: "check", spec: { kind: "shell", cmd: " echo ok " } }],
    })
    expect(validShell.success).toBe(true)
    if (validShell.success && validShell.data.scorers[0]?.type === "heuristic" && validShell.data.scorers[0].spec.kind === "shell") {
      expect(validShell.data.scorers[0].spec.cmd).toBe(" echo ok ")
    }
  })

  test("AT-02: readWorkspaceMemoryMarkdown preserves truncation notice when lookahead byte at 25600 is whitespace", async () => {
    await using tmp = await tmpdir()
    const memDir = path.join(tmp.path, ".opencorvus")
    await fs.mkdir(memDir, { recursive: true })
    const header = "AT-MEM-BEGIN\n"
    const filler = "a".repeat(25_600 - Buffer.byteLength(header, "utf8"))
    for (const separator of ["\n", " ", "X"]) {
      await fs.writeFile(path.join(memDir, "MEMORY.md"), `${header}${filler}${separator}AT-MEM-TAIL\n`, "utf8")
      const rendered = await MemoryInjection.readWorkspaceMemoryMarkdown(tmp.path)
      expect(rendered?.includes("[Truncated to first 200 lines / 25600 bytes; read .opencorvus/MEMORY.md for full notes.]")).toBe(true)
    }

    // Exact 25,600-byte file without overflow stays clean (single-line check)
    await fs.writeFile(path.join(memDir, "MEMORY.md"), `${header}${filler}`, "utf8")
    const exact = await MemoryInjection.readWorkspaceMemoryMarkdown(tmp.path)
    expect(exact?.startsWith("## Workspace .opencorvus/MEMORY.md")).toBe(true)
    expect(exact?.endsWith("aaaaaa")).toBe(true)
  })

  test("AT-01, AT-03, AT-04, AT-05, AT-06: CLI validators enforce nonblank search/output, scalar options, exclusive views, and retired interaction copy", () => {
    // AT-01: search validation and selector exclusivity
    expect(coerceDeleteSearch(undefined)).toBeUndefined()
    expect(coerceDeleteSearch("alpha")).toBe("alpha")
    for (const badSearch of ["", "   ", ["a", "b"]]) {
      let caught: unknown
      try {
        coerceDeleteSearch(badSearch)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(TypeError)
    }
    expect(validateSessionDeleteSelector({ sessionID: "ses_1" })).toBeUndefined()
    expect(validateSessionDeleteSelector({ all: true, search: "alpha" })).toBeUndefined()
    for (const conflicting of [
      { sessionID: "ses_1", search: "alpha" },
      { sessionID: "ses_1", all: true },
    ]) {
      let caught: unknown
      try {
        validateSessionDeleteSelector(conflicting)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Error)
    }

    // AT-03: output destination coercion
    expect(coerceOutputPath(undefined)).toBeUndefined()
    expect(coerceOutputPath("out.json")).toBe("out.json")
    for (const badOutput of ["", "   ", ["one.log", "two.log"]]) {
      let caught: unknown
      try {
        coerceOutputPath(badOutput)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(TypeError)
    }

    // AT-04: retired interaction messages distinguish cancelled/abandoned requests from pending ones
    const retiredPerm = t("retiredPermission", { requestID: "per_1", sessionID: "ses_1" })
    const retiredQues = t("retiredQuestion", { requestID: "que_1", sessionID: "ses_1" })
    expect(retiredPerm.includes("per_1") && retiredPerm.includes("ses_1")).toBe(true)
    expect(retiredQues.includes("que_1") && retiredQues.includes("ses_1")).toBe(true)

    // AT-05: repeated --dir rejected cleanly
    let dirErr: unknown
    try {
      targetDirectory([".", "."] as unknown as string)
    } catch (err) {
      dirErr = err
    }
    expect(dirErr).toBeInstanceOf(TypeError)

    // AT-06: mutually exclusive rollout views
    expect(validateRolloutViewSelection({ summary: true })).toBeUndefined()
    expect(validateRolloutViewSelection({ timeline: true })).toBeUndefined()
    expect(validateRolloutViewSelection({ benchmark: true })).toBeUndefined()
    let viewErr: unknown
    try {
      validateRolloutViewSelection({ summary: true, timeline: true })
    } catch (err) {
      viewErr = err
    }
    expect(viewErr).toBeInstanceOf(Error)
  })
})
