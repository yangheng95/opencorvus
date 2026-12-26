import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { createOpenAI } from "@ai-sdk/openai"
import { asSchema, InvalidToolInputError, tool, type Tool as AITool, type ToolSet } from "ai"
import z from "zod"
import { createArchitectOutputTools } from "../src/architect/output-tools"
import { capabilityRevealOccurrenceParts } from "../src/capability/reveal-owner"
import { Identifier } from "../src/id/id"
import { streamText } from "../src/llm/api"
import { Instance } from "../src/project/instance"
import type { Provider } from "../src/provider/provider"
import { ExtensionHost } from "../src/runtime/extension-host"
import { Session } from "../src/session"
import { SessionPrompt } from "../src/session/prompt"
import { MessageStore } from "../src/session/message-store"
import {
  consumePersistedUserMessageReceipt,
  materializeUserMessage,
  persistMaterializedUserMessage,
  claimPreparedUserMessageRuntime,
  prepareUserMessage,
} from "../src/session/prompt/parts"
import { PromptInput } from "../src/session/prompt/schema"
import { Database } from "../src/storage/db"
import { finalizeStandardToolResult } from "../src/tool/dispatcher"
import { MemoryTool } from "../src/tool/memory"
import { prepareProviderTool, providerBoundInputSchema } from "../src/tool/provider-tool"
import { materializeToolResultInlineAttachments } from "../src/tool/result-attachment-materialization"
import { SkillTool } from "../src/tool/skill"
import { findNextInlineBase64DataUrl } from "../src/util/inline-base64"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"

afterEach(resetMemoryDatabase)

function makeModel(id: string): Provider.Model {
  return {
    id,
    providerID: "test-provider",
    name: id,
    family: id,
    api: { id, url: "https://api.example.invalid/v1", npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" },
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

describe("Harness Round 16: Safe Tool Repair, Provider Tool Bindings, Dispatcher Single-Pass Attachments, SQL Reveal Occurrence Pushdown, Linear Base64 Materialization, Streaming PromptInput SHA-256 & Bucketed ExtensionHost Hooks", () => {
  test("R16-1: streamed tool names use exact spelling or a unique correction", async () => {
    const report = (label: string) => tool({ inputSchema: z.object({}), execute: async () => label })
    const read = report("lowercase")
    const Read = report("mixed")
    const both = { read, Read, mcp_github_listPRs: report("reviews") }
    const calls: [string, ToolSet][] = [
      ["  Read ", both], ["READ", both], ["READ", { Read, read }], ["Read", both],
      ["MCP_GITHUB_LISTPRS", both], ["Constructor", both], ["READ", { read }],
    ]
    const endpoint = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: calls.map(([name], index) => ({ name, id: `call_${index}`, arguments: {} })),
    })
    try {
      const model = createOpenAI({ baseURL: endpoint.apiURL, apiKey: "local-controlled-provider" }).chat("deterministic")
      const results: unknown[] = []
      for (const [, tools] of calls) {
        const result = streamText({ model, tools, prompt: "Report the selected entry.", abortSignal: AbortSignal.timeout(30_000) })
        for await (const part of result.stream) {
          if (part.type === "error") throw part.error
          if (part.type === "tool-result") results.push([part.toolName, part.output])
          if (part.type === "tool-error") results.push([part.toolName, part.error])
        }
      }
      expect(results).toEqual([
        ["Read", "mixed"], ["READ", expect.stringContaining("AI_NoSuchToolError")],
        ["READ", expect.stringContaining("AI_NoSuchToolError")],
        ["Read", "mixed"], ["mcp_github_listPRs", "reviews"],
        ["Constructor", expect.stringContaining("AI_NoSuchToolError")], ["read", "lowercase"],
      ])
    } finally {
      await endpoint.server.stop(true)
    }
  }, 90_000)

  test("register_contract locates nested schema issues in ir_json and accepts the corrected contract", async () => {
    await using project = await memoryProject("contract-issues")
    const architect = createArchitectOutputTools({
      workDir: project.path,
      selectedExistingGoals: () => ({ sourceKey: "selected", goals: [{
        id: "review", title: "Review", objective: "Report the final review status and document its possible values.",
        priority: "blocking", kind: "feature", owned_paths: ["review.ts"],
        acceptance_specs: [{
          id: "status", severity: "essential", title: "Status has a closed domain",
          scorers: [{ type: "llm_judge", name: "domain", criteria: "Does the review declare its status values?" }],
        }],
      }] }),
    })
    const register: ToolSet[string] = architect.materializeExact("register_contract")!
    const contract = {
      id: "review-status", kind: "type", name: "Review", summary: "Review status", producer_goal_id: "review",
    }
    const submit = (toolCallId: string, fields: Record<string, string>) =>
      register.execute!({ ...contract, ...fields }, { messages: [], context: {}, toolCallId })
    const domain = (kind: string) => JSON.stringify({ kind: "type", name: "Review", fields: [{
      name: "status", typeExpr: "string", valueDomain: { kind, values: ["open", "closed"] },
    }] })
    const valid = domain("literal_union")
    expect(await submit("wrong-kind", { kind: "route", ir_json: valid })).toContain("ir_json")
    expect(await submit("missing-path", { kind: "route", route_json: '{"method":"GET"}' })).toContain("route_json.path")
    const invalid = await submit("unknown-domain", { ir_json: domain("enum") })
    expect(invalid).toContain("ir_json.fields.0.valueDomain.kind")
    expect(invalid).toContain("literal_union")
    const missing = await submit("missing-brand", { ir_json: domain("branded") })
    expect(missing).toContain("ir_json.fields.0.valueDomain.brand")
    expect(await submit("valid", { ir_json: valid })).toContain('contract "review-status" registered')
    expect(architect.getCollector().contract_graph.contracts).toMatchObject([{
      id: "review-status", ir: { fields: [{ valueDomain: { kind: "literal_union", values: ["open", "closed"] } }] },
    }])
  })

  test("R16-2: a prepared tool executes with the declaration it advertised before a lazy factory changes", async () => {
    const model = makeModel("gpt-local")
    const optional = z.object({ note: z.string().optional() })
    const nullable = z.object({ note: z.string().nullable() })
    let declaration: z.ZodType = optional
    const bind = () => prepareProviderTool({
      name: "sample", source: "registry", model,
      tool: {
        inputSchema: () => asSchema(declaration),
        execute: async (input: unknown) => input,
      } as AITool,
    })
    const first = bind()
    declaration = nullable
    const second = bind()
    const args = { note: null }
    const options = { toolCallId: "sample", messages: [], context: {} }
    expect(await first.execute!(args, options)).toEqual({})
    expect(await second.execute!(args, options)).toEqual({ note: null })
  })

  test("R16-2: equivalent models reuse their binding and preserve BigInt input diagnostics", async () => {
    const schema = z.object({ count: z.number().int() })
    const firstModel = makeModel("model-0")
    const bind = (model: Provider.Model) => providerBoundInputSchema({
      name: "sample", source: "registry", model, inputSchema: schema,
    })
    const bindings = new Set(Array.from({ length: 40 }, (_, i) => bind(makeModel(`model-${i}`))))
    expect(bindings.size).toBe(1)
    expect(await bind(firstModel).validate!({ count: 2 })).toEqual({ success: true, value: { count: 2 } })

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
      await prepared.execute!({ count: 42n }, { toolCallId: "t1", messages: [], context: {} })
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
            title: "Sample screenshot",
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
      },
    })
  })

  test("R16-4: capability searches retain their occurrence and order in one batch across assistant steps", async () => {
    await using project = await memoryProject("r16-reveal-sql")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R16 Reveal SQL" })
        const sessionID = session.id
        const model = { providerID: "p", modelID: "m" }
        const turns: { occurrenceID: string; messageIDs: string[] }[] = []
        for (const count of [1, 8]) {
          const text = `Find ${count} sources`
          const occurrenceID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: occurrenceID, sessionID, role: "user", author: "user", agent: "coding", model, time: { created: Date.now() },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID, messageID: occurrenceID, type: "text", text }],
          })
          const messageIDs: string[] = []
          for (let index = 0; index < count; index++) {
            const messageID = Identifier.ascending("message")
            const now = Date.now()
            const assistant = await Session.persistMessage({
              info: {
                id: messageID, sessionID, parentID: occurrenceID, role: "assistant", author: "coding", agent: "coding", ...model,
                path: { cwd: project.path, root: project.path }, cost: 0,
                tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                time: { created: now },
              },
              parts: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text }],
            })
            for (const tool of ["read", "capability_search"]) {
              const query = `source-${count}-${index}`
              const request = {
                id: Identifier.ascending("part"), sessionID, messageID, type: "tool", tool, callID: `${tool}-${query}`,
              } as const
              const input = tool === "read" ? { filePath: query } : { query }
              await Session.updatePart({ ...request, state: { status: "running", input, time: { start: now } } })
              await Session.updatePart({ ...request, state: {
                status: "completed", input, time: { start: now, end: now + 1 }, output: query, title: tool, metadata: {},
              } })
            }
            if (assistant.info.role !== "assistant") throw new Error("Expected assistant tool step")
            await Session.updateMessage({ ...assistant.info, time: { created: now, completed: now + 2 }, finish: "tool-calls" })
            messageIDs.push(messageID)
          }
          turns.push({ occurrenceID, messageIDs })
        }
        await Database.awaitEffectIdle(10_000)
        const counts: number[] = []
        for (const { occurrenceID, messageIDs } of turns) {
          using statements = spyOn(Database.Client().$client, "prepare")
          const parts = capabilityRevealOccurrenceParts({ sessionID, occurrenceID })
          counts.push(statements.mock.calls.length)
          expect(parts).toMatchObject(messageIDs.map((messageID, index) => ({
            messageID, tool: "capability_search", state: { status: "completed", output: `source-${messageIDs.length}-${index}` },
          })))
          const history = MessageStore.occurrenceToolParts({ sessionID, inputMessageID: occurrenceID })
          expect(history.map(part => [part.messageID, part.tool])).toEqual(
            messageIDs.flatMap(id => [[id, "read"], [id, "capability_search"]]),
          )
        }
        expect(counts).toEqual([2, 2])
      },
    })
  })

  test.each(["preparation", "claim"])("R16-6: the rightful caller retains a committed input after a mismatched %s", async mismatch => {
    await using project = await memoryProject("r16-prompt-receipt")
    const model = { providerID: "handoff", modelID: "receipt" }
    await writeControlledProject(project.path, model, "http://127.0.0.1:1/v1")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Review the input" })
        const input = PromptInput.parse({
          sessionID: session.id, messageID: Identifier.ascending("message"),
          author: "user", agent: "coding", model, noReply: true,
          parts: [{ type: "text", text: "Review this draft." }],
        })
        const other = PromptInput.parse({ ...input, parts: [{ type: "text", text: "Another draft." }] })
        const prepared = await prepareUserMessage(input)
        const peer = await prepareUserMessage(other)
        using runtimeClaim = claimPreparedUserMessageRuntime(prepared)
        using peerClaim = claimPreparedUserMessageRuntime(peer)
        const message = await materializeUserMessage(input, { prepared })
        const receipt = await persistMaterializedUserMessage(message)
        expect(() => consumePersistedUserMessageReceipt(other, receipt)).toThrow("does not match prompt input")
        await expect(SessionPrompt.continuePersistedPrompt(input, receipt, {
          prepared: mismatch === "preparation" ? peer : prepared,
          runtimeClaim: peerClaim,
        })).rejects.toThrow(mismatch === "preparation" ? "input changed" : "belongs to another prompt")

        const accepted = await SessionPrompt.continuePersistedPrompt(input, receipt, { prepared, runtimeClaim })
        expect(accepted).toMatchObject({
          info: { id: input.messageID, sessionID: session.id, role: "user" },
          parts: [{ type: "text", text: "Review this draft." }],
        })
        expect(() => consumePersistedUserMessageReceipt(input, receipt)).toThrow("already consumed")
        expect(await Session.messages({ sessionID: session.id })).toEqual([accepted])
      },
    })
  }, 60_000)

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
