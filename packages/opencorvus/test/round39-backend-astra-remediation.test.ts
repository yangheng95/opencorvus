import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ConfigPaths } from "@/config/paths"
import { getPluginName } from "@/config/plugins"
import { getUsage } from "@/session/usage-cost"
import { SkillManager } from "@/skill/manager"
import { Skill } from "@/skill/skill"
import type { Provider } from "@/provider/provider"
import { createRsiRoutes } from "@/server/routes/rsi"

const pricedModel = {
  id: "test-model",
  providerID: "test-provider",
  name: "Test Model",
  api: {
    id: "test-model",
    url: "https://example.invalid/v1",
    npm: "@ai-sdk/openai-compatible",
    protocol: "openai-compatible",
  },
  cost: {
    available: true,
    input: 2,
    output: 6,
    cache: { read: 0.5, write: 1 },
  },
  limit: { context: 128_000, output: 8_192 },
  status: "active",
  options: {},
  headers: {},
  release_date: "2026-01-01",
  capabilities: {
    temperature: true,
    reasoning: false,
    attachment: false,
    toolcall: true,
    input: { text: true, audio: false, image: false, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
    interleaved: false,
  },
} as unknown as Provider.Model

describe("Round 39 Wave 200 backend Astra remediation contracts", () => {
  test("FA-05: missing or directory local plugin manifest throws ConfigReadError instead of ConfigJsonError", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "r39-fa05-"))
    try {
      const missingJson = pathToFileURL(path.join(tmp, "missing-plugin.json")).href
      expect(() => getPluginName(missingJson)).toThrow(ConfigPaths.ReadError)

      const dirAsJson = path.join(tmp, "dir-plugin.json")
      await fs.mkdir(dirAsJson)
      expect(() => getPluginName(pathToFileURL(dirAsJson).href)).toThrow(ConfigPaths.ReadError)

      const badSyntax = path.join(tmp, "bad-syntax.json")
      await fs.writeFile(badSyntax, "{ not valid json", "utf8")
      expect(() => getPluginName(pathToFileURL(badSyntax).href)).toThrow(ConfigPaths.JsonError)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test("FB-01: contradictory raw total_tokens or missing prompt/completion counts produce unknown billing coverage", () => {
    const consistent = getUsage({
      model: pricedModel,
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        raw: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      } as never,
    })
    expect(consistent.billing).toEqual({ status: "priced" })
    expect(consistent.tokens.total).toBe(120)

    const contradictoryTotal = getUsage({
      model: pricedModel,
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        raw: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 190 },
      } as never,
    })
    expect(contradictoryTotal.billing).toBeUndefined()
    expect(contradictoryTotal.tokens.total).toBe(120)

    const missingCompletion = getUsage({
      model: pricedModel,
      usage: {
        inputTokens: 100,
        outputTokens: 0,
        totalTokens: 100,
        raw: { prompt_tokens: 100, total_tokens: 100 },
      } as never,
    })
    expect(missingCompletion.billing).toBeUndefined()
  })

  test("FA-04: SkillManager.install rejects duplicate SKILL.md names inside one local directory", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "r39-fa04-"))
    try {
      const dirA = path.join(tmp, "a")
      const dirB = path.join(tmp, "b")
      await fs.mkdir(dirA, { recursive: true })
      await fs.mkdir(dirB, { recursive: true })
      const content = "---\nname: dup-local-skill\ndescription: Duplicate local skill test\n---\nBody\n"
      await fs.writeFile(path.join(dirA, "SKILL.md"), content, "utf8")
      await fs.writeFile(path.join(dirB, "SKILL.md"), content, "utf8")

      await expect(
        SkillManager.install({
          kind: "path",
          value: tmp,
        }),
      ).rejects.toThrow(Skill.InvalidError)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test("FB-05: RSI policy route rejects sub-microdollar and negative-zero-underflow raw JSON literals with 400", async () => {
    const app = createRsiRoutes("global")
    const baseExpected = { scopeKey: "global", revision: 1, generationID: "gen-1" }

    const resSubMicro = await app.request("/policy", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: `{"scope":"global","idempotencyKey":"r39-submicro","expected":${JSON.stringify(baseExpected)},"dailyBudgetUsd":1.23456699999999999}`,
    })
    expect(resSubMicro.status).toBe(400)
    const bodySubMicro = (await resSubMicro.json()) as { error?: { code?: string; message?: string } }
    expect(bodySubMicro.error?.code).toBe("invalid_request")
    expect(bodySubMicro.error?.message).toContain("dailyBudgetUsd")

    const resNegUnderflow = await app.request("/policy", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: `{"scope":"global","idempotencyKey":"r39-negunderflow","expected":${JSON.stringify(baseExpected)},"operationLimitUsd":-1e-400}`,
    })
    expect(resNegUnderflow.status).toBe(400)
    const bodyNegUnderflow = (await resNegUnderflow.json()) as { error?: { code?: string; message?: string } }
    expect(bodyNegUnderflow.error?.code).toBe("invalid_request")
    expect(bodyNegUnderflow.error?.message).toContain("operationLimitUsd")
  })
})
