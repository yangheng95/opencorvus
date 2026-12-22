import { describe, expect, test } from "bun:test"
import { asSchema, jsonSchema, streamText, InvalidToolInputError, tool, type ToolExecutionOptions } from "ai"
import { createGoogleGenerativeAI } from "@ai-sdk/google"
import type { JSONSchema7 } from "@ai-sdk/provider"
import z from "zod"
import Ajv from "ajv"
import { createAzure } from "@ai-sdk/azure"
import { createOpenAI } from "@ai-sdk/openai"
import { panelLeafActionSchemaForAgent } from "@/panel/capability"
import { panelLeafToolID, type PanelActionID } from "@/panel/action-ids"
import { Provider } from "@/provider/provider"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Session } from "@/session"
import { LLM } from "@/session/llm"
import { ReadTool } from "@/tool/read"
import { BashTool } from "@/tool/bash"
import { GlobTool } from "@/tool/glob"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { ProviderTransform } from "@/provider/transform"
import { SessionLoop } from "@/session/loop"
import { ScheduleTool } from "@/tool/schedule"

function openAIModel(): Provider.Model {
  return {
    id: "gpt-5.6-terra",
    providerID: "openai",
    name: "GPT-5.6 Terra",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: true,
      temperature: false,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { id: "openai", npm: "@ai-sdk/openai", protocol: "openai-responses" },
    options: {},
  } as Provider.Model
}

function preparedMissionPanelTool(action: PanelActionID = "resume_task") {
  return SessionLoop.prepareProviderTool({
    name: panelLeafToolID(action),
    source: "registry",
    model: openAIModel(),
    tool: tool({
      inputSchema: panelLeafActionSchemaForAgent(action, "mission"),
      execute: async (input) => ({ action, ...(input as Record<string, unknown>) }),
    }),
  }) as {
    execute: (input: unknown, options: ToolExecutionOptions) => Promise<unknown>
  }
}

function azureModel(): Provider.Model {
  return {
    ...openAIModel(),
    providerID: "azure",
    api: { id: "azure-openai", npm: "@ai-sdk/azure", protocol: "openai-responses" },
  } as Provider.Model
}

function successfulResponsesFetch(capture: { body?: Record<string, any> }) {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capture.body = JSON.parse(String(init?.body)) as Record<string, any>
    const response = {
      id: "resp_serialized_tool_contract",
      created_at: 1,
      model: "gpt-5.6-terra",
      output: [
        {
          type: "message",
          role: "assistant",
          id: "msg_serialized_tool_contract",
          content: [{ type: "output_text", text: "done", annotations: [] }],
        },
      ],
      usage: {
        input_tokens: 1,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 1,
        output_tokens_details: { reasoning_tokens: 0 },
      },
    }
    const item = response.output[0]
    const events = [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, content: [], status: "in_progress" } },
      { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: "done" },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { ...response, status: "completed" } },
    ]
    return new Response(events.map((event, sequence_number) => `data: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    })
  }) as typeof fetch
}

function parallelToolRequestOptions(model: Provider.Model) {
  return ProviderTransform.providerOptions(
    model,
    ProviderTransform.optionsForToolRequest(
      model,
      { store: false, parallelToolCalls: true },
      { toolChoice: "auto" },
    ),
  )
}

const executionOptions = {
  toolCallId: "call_panel_provider_union",
  messages: [],
  abortSignal: new AbortController().signal,
  context: {},
} as ToolExecutionOptions

function acceptanceGap(
  readReference = "ar_1234567890abcdef",
  parameters: Record<string, unknown> = {},
) {
  return {
    gap_id: "gap-audit-receipt",
    current_ledger_revision_artifact_id: null,
    criteria: [
      {
        criterion_id: "audit-receipt",
        state: "open" as const,
        disposition: "failed" as const,
        finding: "The published audit receipt does not match the accepted output.",
        responsibility: { kind: "workflow_node" as const, workflow_id: "repair", workflow_node_id: "builder" },
        observation_evidence_read_refs: [readReference],
        repair_evidence_read_refs: [],
        resolution_evidence_read_refs: [],
        invalidating_evidence_read_refs: [],
        irreducible_blocker_evidence_read_refs: [],
        repair_action: {
          operation: "correct_artifact",
          target: "audit-receipt",
          expected_evidence_kind: "corrected-audit-receipt",
          parameters,
        },
      },
    ],
  }
}

describe("SessionLoop provider Tool execution input", () => {
  test("Gemini sends typed enums in either key order and executes the same literal values", async () => {
    const literal = { type: "row", enum: [3, false], properties: { label: "kept" } }
    const args = { first: 1, second: 2, enabled: false, row: { required: "title" }, selection: [2], cells: [2, "a", null] }
    const parameters: JSONSchema7 = {
      type: "object",
      properties: {
        first: { type: "integer", enum: [1, 2] },
        second: { enum: [1, 2], type: "integer" },
        enabled: { type: "boolean", enum: [true, false] },
        row: {
          type: ["object", "null"],
          properties: { type: { type: "string" }, required: { type: "string" } },
          required: ["required"],
        },
        selection: { type: "array", items: { enum: [1, 2] } },
        cells: { type: "array", items: {} },
      },
      examples: [literal],
      required: Object.keys(args),
    }
    const compiled = new Ajv({ strict: false }).compile(parameters)
    const inputSchema = jsonSchema(parameters, {
      validate: value => compiled(value)
        ? { success: true, value }
        : { success: false, error: new Error("Expected the original enum values") },
    })
    const calls: unknown[] = []
    let submitted: JSONSchema7 | undefined
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        const body = await request.json()
        submitted = body.tools[0].functionDeclarations[0].parametersJsonSchema
        const part = { functionCall: { name: "choose", args } }
        const chunk = { candidates: [{ content: { role: "model", parts: [part] }, index: 0, finishReason: "STOP" }] }
        return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { "content-type": "text/event-stream" } })
      },
    })
    try {
      const id = "gemini-2.5-flash"
      const baseURL = `http://127.0.0.1:${server.port}/v1beta`
      const google = createGoogleGenerativeAI({ baseURL, apiKey: "local-test-transport" })
      const model = { ...openAIModel(), id, providerID: "google",
        api: { id, npm: "@ai-sdk/google", protocol: "google-gemini" as const, url: baseURL } }
      const choose = SessionLoop.prepareProviderTool({
        name: "choose", source: "extra", model,
        tool: tool({ inputSchema, execute: async value => { calls.push(value); return "selected" } }),
      })
      const result = streamText({ model: google(id), tools: { choose }, prompt: "Choose the second row.", maxRetries: 0 })
      for await (const part of result.fullStream) if (part.type === "error") throw part.error
      expect(calls).toEqual([args])
      expect(submitted).toMatchObject(parameters)
      expect(submitted?.properties?.selection).toEqual({ type: "array", items: { type: "number", enum: [1, 2] } })
      expect(parameters.properties?.selection).toEqual({ type: "array", items: { enum: [1, 2] } })
      expect(new Ajv({ strict: false }).validate(submitted!, args)).toBe(true)
    } finally {
      server.stop(true)
    }
  })

  test("aliases sharing one endpoint send and execute their own union shape in either order", async () => {
    const providerID = "alias-contract"
    const upstream = "shared-deployment"
    const orders = [["plain", "gpt-alias"], ["gpt-alias", "plain"]]
    const endpoint = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: orders.flat().map((alias, index) => ({
        id: `call_alias_${index}`,
        name: "lookup",
        arguments: alias === "plain" ? { action: "read" } : { operation: { action: "read", note: null } },
      })),
    })
    try {
      await using project = await memoryDirectory()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const definition = controlledProviderDefinition(upstream, endpoint.apiURL)
          const deployment = { ...definition.models![upstream], id: upstream }
          await Config.updateProjectPatch({
            enabled_providers: [providerID],
            provider: { [providerID]: { ...definition, models: { plain: deployment, "gpt-alias": deployment } } },
          })
          const session = await Session.create({ kind: "assistant", title: "Tool alias projection" })
          const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat"))
          const values: unknown[] = []
          for (const order of orders) {
            const lookup = tool({
              inputSchema: z.union([
                z.object({ action: z.literal("read"), note: z.string().optional() }).strict(),
                z.object({ action: z.literal("list"), count: z.number().int() }).strict(),
              ]),
              execute: async value => {
                values.push(value)
                return "found"
              },
            })
            for (const alias of order) {
              const model = await Provider.getModel(providerID, alias)
              expect([model.id, model.api.id]).toEqual([alias, upstream])
              const response = await LLM.stream({
                requestID: `alias-${endpoint.requests.length}`, sessionID: session.id, model, agent, agentID: "chat",
                messages: [{ role: "user", content: "Look up the record." }],
                tools: { lookup: SessionLoop.prepareProviderTool({ name: "lookup", source: "extra", model, tool: lookup }) },
                system: [], abort: AbortSignal.timeout(15_000),
              })
              for await (const part of response.stream) if (part.type === "error") throw part.error
            }
          }
          const requests = endpoint.promptRequests().map(({ body }) => {
            const request = body as { stream: boolean; model: string; tools: Array<{ function: { name: string; parameters: { properties: object } } }> }
            const lookup = request.tools.find(item => item.function.name === "lookup")!
            return { stream: request.stream, model: request.model, fields: Object.keys(lookup.function.parameters.properties).sort() }
          })
          const plain = { stream: true, model: upstream, fields: ["action", "count", "note"] }
          const strict = { stream: true, model: upstream, fields: ["operation"] }
          expect(requests).toEqual([plain, strict, strict, plain])
          expect(values).toEqual(orders.flat().map(() => ({ action: "read" })))
        },
      })
    } finally {
      endpoint.server.stop(true)
      await resetMemoryDatabase()
    }
  }, 60_000)

  test("projects native OpenAI Responses tool definitions with parallel calls enabled when configured", async () => {
    const capture: { body?: Record<string, any> } = {}
    const respond = successfulResponsesFetch(capture)
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => respond(request.url, { body: await request.text() }),
    })
    try {
      await using project = await memoryProject("tool-policy-wire")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const target = { providerID: "openai", modelID: "gpt-5.6-terra" }
          await Config.updateProjectPatch({
            enabled_providers: [target.providerID],
            provider: {
              openai: {
                npm: "@ai-sdk/openai",
                api: `http://127.0.0.1:${server.port}/v1`,
                options: { apiKey: "local-test-transport" },
                models: {
                  [target.modelID]: {
                    name: "Local",
                    tool_call: true,
                    options: { parallelToolCalls: true },
                    limit: { context: 128000, output: 4096 },
                  },
                },
              },
            },
          })
          const model = await Provider.getModel(target.providerID, target.modelID)
          const session = await Session.create({ kind: "assistant", title: "Read three files" })
          const tools = Object.fromEntries(await Promise.all([ReadTool, GlobTool, BashTool].map(async (definition) => {
            const { description, parameters } = await definition.init()
            return [definition.id, SessionLoop.prepareProviderTool({
              name: definition.id, source: "registry", model,
              tool: tool({ description, inputSchema: parameters }),
            })]
          })))
          const response = await LLM.stream({
            requestID: "read-three-files", sessionID: session.id, model,
            agentID: "chat", agent: sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat")),
            messages: [{ role: "user", content: "Read three files." }], tools,
            system: [], abort: AbortSignal.timeout(15000),
          })
          for await (const part of response.stream) if (part.type === "error") throw part.error
          expect(await response.text).toBe("done")
          const body = capture.body!
          expect(body).toMatchObject({ stream: true, parallel_tool_calls: true })
          expect(body.tools.map((entry: { name: string }) => entry.name)).toEqual(["read", "glob", "bash"])
          const instructions = body.input
            .filter((entry: { role: string }) => entry.role === "developer" || entry.role === "system")
            .map((entry: { content: string }) => entry.content)
          expect(instructions.join("\n")).toContain(
            "Issue independent read-only calls (`read`, `glob`) in parallel",
          )
        },
      })
    } finally {
      server.stop(true)
      await resetMemoryDatabase()
    }
  }, 30000)

  test("executes minimal Mission creation through its exact Provider input contract", async () => {
    const prepared = preparedMissionPanelTool("create_task")
    const input = { title: "Duplex responder B", request: "Answer the exact scheduler request.", promptProfile: "base" }
    expect(await prepared.execute(input, executionOptions)).toEqual({ action: "create_task", ...input })
    await expect(
      prepared.execute({ ...input, allow_create_task: true }, executionOptions),
    ).rejects.toBeInstanceOf(InvalidToolInputError)
  })

  test("projects one exact OpenAI panel leaf with action-specific required fields", async () => {
    const prepared = preparedMissionPanelTool("query_task_artifacts") as unknown as { inputSchema: unknown }
    const schema = asSchema(prepared.inputSchema as never) as {
      jsonSchema: Record<string, any>
      validate?: (input: unknown) => Promise<{ success: boolean; value?: unknown; error?: unknown }>
    }
    expect(schema.jsonSchema.required).toEqual(["queries"])
    expect(schema.jsonSchema.properties.queries).toEqual(
      expect.objectContaining({ type: "array", minItems: 1, maxItems: 8 }),
    )
    const provider = schema.jsonSchema.properties.queries.items
    expect(provider.required).toEqual(expect.arrayContaining(["taskID", "page_number"]))
    expect(Object.keys(provider.properties).sort()).toEqual(
      [
        "artifact_types",
        "created_at_or_after_ms",
        "created_before_ms",
        "cursor",
        "goal_ids",
        "import_source_task_ids",
        "kinds",
        "labels",
        "media_types",
        "page_number",
        "producer_agent_ids",
        "producer_session_ids",
        "producer_squad_ids",
        "query",
        "sort",
        "sources",
        "taskID",
        "version_scope",
      ].sort(),
    )
    expect(provider.properties.page_number).toEqual(
      expect.objectContaining({ type: "integer", minimum: 1, maximum: 1_000 }),
    )
  })

  test("sends the prepared Tool in a parallel OpenAI Responses request", async () => {
    const capture: { body?: Record<string, any> } = {}
    const model = openAIModel()
    const openAI = createOpenAI({ apiKey: "fixture", fetch: successfulResponsesFetch(capture) })

    const result = streamText({
      model: openAI.responses("gpt-5.6-terra"),
      prompt: "Finish without calling a Tool.",
      tools: { panel_resume_task: preparedMissionPanelTool() as any },
      providerOptions: parallelToolRequestOptions(model),
    })
    expect(await result.text).toBe("done")

    expect(capture.body).toEqual(
      expect.objectContaining({
        parallel_tool_calls: true,
        stream: true,
        tools: [expect.objectContaining({ type: "function", name: "panel_resume_task", parameters: expect.any(Object) })],
      }),
    )
    const parameters = capture.body?.tools?.[0]?.parameters
    const openCriterion = (parameters.properties.acceptance_gap.properties.criteria.items.anyOf ??
      parameters.properties.acceptance_gap.properties.criteria.items.oneOf).find(
      (variant: Record<string, any>) => variant.properties?.state?.const === "open",
    )
    const mapSchema = openCriterion.properties.repair_action.properties.parameters
    expect(mapSchema).toEqual({ type: "object", additionalProperties: {} })
    const validate = new Ajv({ strict: false }).compile(mapSchema)
    expect(validate({ artifact_kind: "corrected-audit-receipt", retry_limit: 1, nested: { accepted: true }, evidence: [null, "receipt"] })).toBe(true)
  })

  test("sends the prepared Tool through Azure's dual production Responses namespace", async () => {
    const capture: { body?: Record<string, any> } = {}
    const model = azureModel()
    const options = parallelToolRequestOptions(model)
    const azure = createAzure({
      apiKey: "fixture",
      baseURL: "https://azure.example.invalid/openai",
      fetch: successfulResponsesFetch(capture),
    })

    expect(options).toEqual({
      openai: { store: false, parallelToolCalls: true },
      azure: { store: false, parallelToolCalls: true },
    })
    const result = streamText({
      model: azure.responses("gpt-5.6-terra"),
      prompt: "Finish without calling a Tool.",
      tools: {
        panel_resume_task: SessionLoop.prepareProviderTool({
          name: "panel_resume_task",
          source: "registry",
          model,
          tool: tool({
            inputSchema: panelLeafActionSchemaForAgent("resume_task", "mission"),
            execute: async (input) => input,
          }),
        }) as any,
      },
      providerOptions: options,
    })
    expect(await result.text).toBe("done")

    expect(capture.body).toEqual(
      expect.objectContaining({
        parallel_tool_calls: true,
        stream: true,
        tools: [expect.objectContaining({ type: "function", name: "panel_resume_task", parameters: expect.any(Object) })],
      }),
    )
  })

  test("preserves action-specific fields for a second production root-union Tool", async () => {
    const schedule = await ScheduleTool.init()
    const prepared = SessionLoop.prepareProviderTool({
      name: "schedule",
      source: "registry",
      model: openAIModel(),
      tool: tool({ inputSchema: schedule.parameters, execute: async (input) => input }),
    }) as unknown as { inputSchema: unknown }
    const provider = asSchema(prepared.inputSchema as never).jsonSchema as Record<string, any>
    const variants = provider.properties.operation.anyOf as Array<Record<string, any>>
    const history = variants.find(
      (variant) => variant.properties.action.const === "history" || variant.properties.action.enum?.includes("history"),
    )

    expect(Object.keys(provider.properties)).toEqual(["operation"])
    expect(history.required).toContain("automationId")
    expect(history.properties.automationId).toEqual(expect.objectContaining({ type: "string" }))
  })

  test("materializes the exact resume_task leaf from Provider input", async () => {
    const gap = acceptanceGap("ar_1234567890abcdef", {
      artifact_kind: "corrected-audit-receipt",
      retry_limit: 1,
    })
    const result = await preparedMissionPanelTool().execute(
      {
        taskID: "task-provider-union",
        acceptance_gap: gap,
      },
      executionOptions,
    )

    expect(result).toEqual({
      action: "resume_task",
      taskID: "task-provider-union",
      acceptance_gap: gap,
    })
  })

  test("preserves the exact cross-Task Artifact locator through provider Tool input", async () => {
    const artifactSources = [{
      authority: "task_artifact",
      source_task_id: "task-completed-source",
      locator: {
        source: "engine_artifact",
        artifact_id: "art_h7FGa4dozd4J1VYgsM2q",
        catalog_revision: 1,
        expected_sha256: "1bf3add5b5fb1130d6681ef6491d24132a15f28db5f1caef38d0e8bea9f7afdf",
      },
    }]
    const result = await preparedMissionPanelTool("create_task").execute(
      {
        title: "Analyze completed evidence",
        request: "Analyze the predecessor's declared delivery closure.",
        promptProfile: "review-debug",
        artifact_sources: artifactSources,
      },
      executionOptions,
    )

    expect(result).toEqual({
      action: "create_task",
      title: "Analyze completed evidence",
      request: "Analyze the predecessor's declared delivery closure.",
      promptProfile: "review-debug",
      artifact_sources: artifactSources,
    })
  })

  test("maps a property absent from every panel branch to the canonical typed input error", async () => {
    const execution = preparedMissionPanelTool("resume_task").execute(
      {
        taskID: "task-provider-union",
        acceptance_gap: acceptanceGap(),
        invented_provider_field: "must remain invalid",
      },
      executionOptions,
    )

    const error = await execution.then(
      () => undefined,
      (cause) => cause,
    )
    expect(error).toBeInstanceOf(InvalidToolInputError)
    expect(String(error?.cause)).toContain("invented_provider_field")
    expect(String(error?.cause)).toContain("unrecognized")
  })

  test("keeps a null required read Task ID as an explicit typed input error", async () => {
    const execution = preparedMissionPanelTool("read_task_artifact").execute(
      {
        reads: [{
          taskID: null,
          artifact_transport_version: 2,
          artifact_locator_ref: "al_1234567890abcdef",
          byte_offset: null,
          max_bytes: null,
          delivery: null,
        }],
      },
      executionOptions,
    )

    const error = await execution.then(
      () => undefined,
      (cause) => cause,
    )
    expect(error).toBeInstanceOf(InvalidToolInputError)
    expect(String(error?.cause)).toContain("taskID")
    expect(String(error?.cause)).toContain("received null")
  })
})
