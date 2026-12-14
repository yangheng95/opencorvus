import { afterEach, describe, expect, test } from "bun:test"
import { InvalidToolInputError, type Tool as AITool } from "ai"
import z from "zod"
import { capabilityRevealOccurrenceParts } from "../src/capability/reveal-owner"
import { Identifier } from "../src/id/id"
import { createToolCallRepair } from "../src/llm/repair-hint"
import { Instance } from "../src/project/instance"
import type { Provider } from "../src/provider/provider"
import { ExtensionHost } from "../src/runtime/extension-host"
import { Session } from "../src/session"
import {
  consumePersistedUserMessageReceipt,
  materializeUserMessage,
  persistMaterializedUserMessage,
  promptInputFingerprint,
} from "../src/session/prompt/parts"
import { PromptInput } from "../src/session/prompt/schema"
import { MessageTable, PartTable } from "../src/session/session.sql"
import { Database } from "../src/storage/db"
import { finalizeStandardToolResult, materializeToolResultAttachments } from "../src/tool/dispatcher"
import { MemoryTool } from "../src/tool/memory"
import { prepareProviderTool, providerBoundInputSchema } from "../src/tool/provider-tool"
import { materializeToolResultInlineAttachments } from "../src/tool/result-attachment-materialization"
import { SkillTool } from "../src/tool/skill"
import { findNextInlineBase64DataUrl } from "../src/util/inline-base64"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function makeModel(id: string): Provider.Model {
  return {
    id,
    providerID: "test-provider",
    name: id,
    family: id,
    api: { id, url: "https://api.example.invalid/v1", npm: "@ai-sdk/openai-compatible" },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128_000, output: 8_192 },
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "2026-12-01",
    variants: {},
  } as unknown as Provider.Model
}

describe("Harness Round 16: Safe Tool Repair, ProviderTool True-LRU & SafeStringify, Dispatcher Single-Pass Attachments, SQL Reveal Occurrence Pushdown, Linear Base64 Materialization, Streaming PromptInput SHA-256 & Bucketed ExtensionHost Hooks", () => {
  test("R16-1: createToolCallRepair matches mixed-case & padded own tool names and rejects Object.prototype names", async () => {
    const repair = createToolCallRepair({
      read: {} as AITool,
      mcp_github_listPRs: {} as AITool,
    })

    const call = (toolName: string) =>
      repair({
        toolCall: { type: "tool-call", toolCallId: "c1", toolName, input: "{}" },
        tools: {},
        inputSchema: async () => ({}),
        messages: [],
        error: new Error("no such tool") as never,
      })

    expect((await call("READ"))?.toolName).toBe("read")
    expect((await call("  read "))?.toolName).toBe("read")
    expect((await call("mcp_github_listprs"))?.toolName).toBe("mcp_github_listPRs")
    expect((await call("MCP_GITHUB_LISTPRS"))?.toolName).toBe("mcp_github_listPRs")
    expect(await call("Constructor")).toBeNull()
    expect(await call("ToString")).toBeNull()
    expect(await call("ValueOf")).toBeNull()
  })

  test("R16-2: providerBoundInputSchema refreshes true LRU on hits and prepareProviderTool serializes BigInt inputs safely on validation failure", async () => {
    const schema = z.object({ count: z.number().int() })
    const firstModel = makeModel("model-0")
    const firstBound = providerBoundInputSchema({
      name: "sample",
      source: "registry",
      model: firstModel,
      inputSchema: schema,
    })
    for (let i = 1; i < 32; i += 1) {
      providerBoundInputSchema({
        name: "sample",
        source: "registry",
        model: makeModel(`model-${i}`),
        inputSchema: schema,
      })
    }
    // Hit model-0 to promote it to MRU before inserting model-32 (which evicts model-1, keeping model-0).
    expect(
      providerBoundInputSchema({
        name: "sample",
        source: "registry",
        model: firstModel,
        inputSchema: schema,
      }),
    ).toBe(firstBound)
    providerBoundInputSchema({
      name: "sample",
      source: "registry",
      model: makeModel("model-32"),
      inputSchema: schema,
    })
    expect(
      providerBoundInputSchema({
        name: "sample",
        source: "registry",
        model: firstModel,
        inputSchema: schema,
      }),
    ).toBe(firstBound)

    const prepared = prepareProviderTool({
      name: "sample",
      source: "registry",
      model: firstModel,
      tool: {
        description: "sample",
        inputSchema: schema,
        execute: async () => "ok",
      } as unknown as AITool,
    })
    let caught: unknown
    try {
      await prepared.execute!({ count: 42n }, { toolCallId: "t1", messages: [] })
    } catch (error) {
      caught = error
    }
    expect(InvalidToolInputError.isInstance(caught)).toBe(true)
    expect((caught as InvalidToolInputError).toolInput).toContain("42n")
  })

  test("R16-3 & R16-5: finalizeStandardToolResult materializes attachments under caller projectID in one pass, and materializeString replaces multiple inline base64 URLs in O(L)", async () => {
    const pngA = `data:image/png;base64,${Buffer.from("png-alpha-bytes-001").toString("base64")}`
    const pngB = `data:image/png;base64,${Buffer.from("png-beta-bytes-002").toString("base64")}`

    const span1 = findNextInlineBase64DataUrl(`prefix ${pngA} mid ${pngB} tail`, 0)
    expect(span1?.mime).toBe("image/png")
    const span2 = findNextInlineBase64DataUrl(`prefix ${pngA} mid ${pngB} tail`, span1!.end)
    expect(span2?.mime).toBe("image/png")

    await using project = await memoryProject("r16-materialization")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const explicitProjectID = Instance.project.id
        const materialized = await materializeToolResultInlineAttachments({
          projectID: explicitProjectID,
          value: {
            output: `first=${pngA}; second=${pngB}; dup=${pngA}; end`,
          },
        })
        const parts = materialized.output.split("; ")
        expect(parts[0]).toMatch(/^first=\/attachment\//)
        expect(parts[1]).toMatch(/^second=\/attachment\//)
        expect(parts[2]!.replace(/^dup=/, "")).toBe(parts[0]!.replace(/^first=/, ""))
        expect(parts[3]).toBe("end")

        const finalized = await finalizeStandardToolResult({
          projectID: explicitProjectID,
          sessionID: "ses_r16",
          messageID: "msg_r16",
          tool: "sample",
          callID: "call_r16",
          args: {},
          runAfterHook: false,
          rawResult: {
            output: "ok",
            metadata: {},
            attachments: [{ type: "file", mime: "image/png", url: pngA, filename: "shot.png" }],
          },
        })
        const attachments = finalized.attachments as Array<{ id: string; sessionID: string; messageID: string; url: string }>
        expect(attachments.length).toBe(1)
        expect(attachments[0]!.sessionID).toBe("ses_r16")
        expect(attachments[0]!.messageID).toBe("msg_r16")
        expect(attachments[0]!.url).toStartWith(`/attachment/${explicitProjectID}/`)

        // Already-materialized attachments short-circuit cleanly.
        const passthrough = await materializeToolResultAttachments(attachments, explicitProjectID)
        expect(passthrough).toBe(attachments)
      },
    })
  })

  test("R16-4: capabilityRevealOccurrenceParts pushes role/parentID filter into SQLite for the exact occurrence", async () => {
    await using project = await memoryProject("r16-reveal-sql")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R16 Reveal SQL" })
        const occ1 = Identifier.ascending("message")
        const occ2 = Identifier.ascending("message")
        const asst1 = Identifier.ascending("message")
        const asst2 = Identifier.ascending("message")
        const now = Date.now()

        Database.immediateTransaction((db) => {
          for (const [id, parentID] of [
            [asst1, occ1],
            [asst2, occ2],
          ] as const) {
            db.insert(MessageTable)
              .values({
                id,
                session_id: session.id,
                time_created: now,
                time_updated: now,
                data: {
                  role: "assistant",
                  parentID,
                  modelID: "m",
                  providerID: "p",
                  mode: "coding",
                  agent: "coding",
                  path: { cwd: project.path, root: project.path },
                  cost: 0,
                  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                  time: { created: now },
                },
              })
              .run()
            db.insert(PartTable)
              .values({
                id: Identifier.ascending("part"),
                message_id: id,
                time_created: now,
                time_updated: now,
                data: { type: "text", text: `occ_${parentID}` } as never,
              })
              .run()
          }
        })

        const partsOcc1 = await capabilityRevealOccurrenceParts({ sessionID: session.id, occurrenceID: occ1 })
        const partsOcc2 = await capabilityRevealOccurrenceParts({ sessionID: session.id, occurrenceID: occ2 })
        expect(partsOcc1.map((p) => p.messageID)).toEqual([asst1])
        expect(partsOcc2.map((p) => p.messageID)).toEqual([asst2])
      },
    })
  })

  test("R16-6: promptInputFingerprint computes 64-char streaming SHA-256 and mismatch preserves receipt for rightful consumer", async () => {
    await using project = await memoryProject("r16-prompt-fingerprint")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R16 Fingerprint" })
        const validInput = PromptInput.parse({
          sessionID: session.id,
          author: "user",
          agent: "coding",
          model: { providerID: "deepseek", modelID: "deepseek-chat" },
          parts: [{ type: "text", text: "Hello R16" }],
        })
        const wrongInput = PromptInput.parse({
          sessionID: session.id,
          author: "user",
          agent: "coding",
          model: { providerID: "deepseek", modelID: "deepseek-chat" },
          parts: [{ type: "text", text: "Different text" }],
        })
        const fp1 = promptInputFingerprint(validInput)
        const fp2 = promptInputFingerprint(wrongInput)
        expect(fp1).toMatch(/^[a-f0-9]{64}$/)
        expect(fp2).toMatch(/^[a-f0-9]{64}$/)
        expect(new Set([fp1, fp2]).size).toBe(2)

        const materialized = await materializeUserMessage(validInput)
        expect(materialized.inputFingerprint).toBe(fp1)
        const receipt = await persistMaterializedUserMessage(materialized)

        // Mismatched caller throws without destroying the receipt; rightful caller consumes cleanly.
        expect(() => consumePersistedUserMessageReceipt(wrongInput, receipt)).toThrow("does not match prompt input")
        const consumed = consumePersistedUserMessageReceipt(validInput, receipt)
        expect(consumed.info.sessionID).toBe(session.id)
      },
    })
  })

  test("R16-7: ExtensionHost bucketed hooks preserve exact registration order across wildcard/exact events and slim tool descriptions keep contracts", async () => {
    const host = ExtensionHost.create({ profile: "cli-minimal" })
    const trace: string[] = []
    await host.register({
      id: "ext-wild-1",
      kind: "js-plugin",
      register(ctx) {
        ctx.registerHook("*", async (name) => {
          trace.push(`wild1:${name}`)
        })
      },
    })
    await host.register({
      id: "ext-exact",
      kind: "js-plugin",
      register(ctx) {
        ctx.registerHook("tool.execute.before", async () => {
          trace.push("exact:before")
        })
        ctx.registerHook("session.stop", async () => {
          trace.push("exact:stop")
        })
      },
    })
    await host.register({
      id: "ext-wild-2",
      kind: "js-plugin",
      register(ctx) {
        ctx.registerHook("*", async (name) => {
          trace.push(`wild2:${name}`)
        })
      },
    })

    expect(host.hasHook("tool.execute.before")).toBe(true)
    expect(host.hasHook("tool.execute.before", { excludeExtensionIDs: ["ext-wild-1", "ext-wild-2", "ext-exact"] })).toBe(false)
    await host.triggerHook("tool.execute.before", {}, {})
    expect(trace).toEqual(["wild1:tool.execute.before", "exact:before", "wild2:tool.execute.before"])
    await host.dispose()

    const memoryTool = await MemoryTool.init()
    expect(memoryTool.description).toMatch(/\bOrganizer\b.*\bautomatically\b/)
    expect(memoryTool.description).toContain("`write` saves a separate semantic note")

    const skillTool = await SkillTool.init({
      skillSurface: {
        agent: "coding",
        family: "production",
        scope: "conversation",
        tool_id: "skill",
        tool_available: true,
        mounted_pool_count: 0,
        unmounted_pool_count: 0,
        skills: [],
      } as never,
    })
    expect(skillTool.description).toContain("Current agent: coding.")
  })
})
