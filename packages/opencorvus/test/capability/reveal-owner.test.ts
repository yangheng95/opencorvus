import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { tool } from "ai"
import z from "zod"
import fs from "node:fs/promises"
import path from "node:path"
import { capabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Message, Session } from "../../src/session"
import { SessionEventLog } from "../../src/session/event-log"
import { Database } from "../../src/storage/db"
import { MessageStore } from "../../src/session/message-store"
import { Config } from "../../src/config/config"
import { ExpertSquadPackageManager } from "../../src/expert-squad/manager"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { materializeMirrorPrismPackage } from "../fixture/expert-squad"
import { RuntimeCapabilityCatalog } from "../../src/tool/capability-runtime-catalog"
import type { LiveCapabilityCatalog, McpToolParentBindingV2 } from "../../src/capability/catalog-binding"
import { createCapabilityCatalogSnapshot } from "../../src/capability/catalog"
import {
  CapabilitySearchInput,
  createCapabilityCatalogProjection,
  createCapabilityCatalogSource,
  createCapabilityCatalogViewEntry,
  createCapabilityDescriptor,
} from "../../src/capability/descriptor"
import { bindHarnessProjection, createHarnessGrantSet } from "../../src/capability/harness-projection"
import {
  CapabilityRevealConflictError,
  canReplayCapability,
  createCapabilityRevealOwner,
  exactLiveCapabilityDescriptor,
  persistedPriorSessionRevealedCapabilities,
} from "../../src/capability/reveal-owner"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY, capabilityRevealState, foldCapabilityRevealReceipts } from "../../src/capability/reveal-receipt"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

const SHA_A = "a".repeat(64)
const SHA_B = "b".repeat(64)
const PERMANENT_BASE_DEFINITION = {
  providerNames: ["capability_search"],
  definitionDigest: "e".repeat(64),
  payloadChars: 120,
  payloadTokens: 30,
}
const searchRef = capabilityRef({
  kind: "tool",
  source: "platform",
  owner_ref: "tool-registry",
  local_ref: "capability_search",
})
const readRef = capabilityRef({
  kind: "tool",
  source: "platform",
  owner_ref: "tool-registry",
  local_ref: "read",
})
const createTaskRef = capabilityRef({
  kind: "tool",
  source: "platform",
  owner_ref: "tool-registry",
  local_ref: "panel_create_task",
})
const baseSquadRef = capabilityRef({
  kind: "expert_squad",
  source: "platform",
  owner_ref: "expert-squad-registry",
  local_ref: "base",
})

function catalogSnapshot(options: { includeExpertSquad?: boolean } = {}) {
  const search = createCapabilityDescriptor({
    ref: searchRef,
    name: "Capability search",
    description: "Search and reveal exact capabilities.",
    aliases: [],
    search_terms: ["discover"],
    behavior: { kind: "call_tool", tool_ref: searchRef },
  })
  const read = createCapabilityDescriptor({
    ref: readRef,
    name: "Read",
    description: "Read one exact file.",
    aliases: [],
    search_terms: ["file"],
    behavior: { kind: "call_tool", tool_ref: readRef },
  })
  const createTask = createCapabilityDescriptor({
    ref: createTaskRef,
    name: "Panel Create Task",
    description: "Create one fixed-profile Task.",
    aliases: [],
    search_terms: ["Task"],
    behavior: { kind: "call_tool", tool_ref: createTaskRef },
  })
  const base = options.includeExpertSquad
    ? createCapabilityDescriptor({
        ref: baseSquadRef,
        name: "Base",
        description: "General fixed-profile delivery Task owner.",
        aliases: ["base"],
        search_terms: ["code", "work"],
        product_pillars: ["code", "work"],
        behavior: { kind: "create_task", action_tool_ref: createTaskRef, profile_id: "base" },
      })
    : undefined
  return createCapabilityCatalogSnapshot({
    context: { caller: "conversation", context_ref: "conversation:work", context_revision: SHA_A },
    sources: [
      createCapabilityCatalogSource({
        owner_ref: "tool-registry",
        owner_revision: SHA_A,
        descriptors: [search, read, createTask],
        sets: [],
      }),
      ...(base
        ? [
            createCapabilityCatalogSource({
              owner_ref: "expert-squad-registry",
              owner_revision: SHA_B,
              descriptors: [base],
              sets: [],
            }),
          ]
        : []),
    ],
    projections: [
      createCapabilityCatalogProjection({
        owner_ref: "tool-registry",
        projection_revision: SHA_B,
        entries: [search, read, createTask].map((descriptor) =>
          createCapabilityCatalogViewEntry({
            descriptor_ref: descriptor.ref,
            descriptor_digest: descriptor.metadata_digest,
            discoverable_by: ["conversation"],
            availability: "visible",
            next_owner: { kind: "call_tool", tool_id: descriptor.ref.local_ref },
          }),
        ),
      }),
      ...(base
        ? [
            createCapabilityCatalogProjection({
              owner_ref: "expert-squad-registry",
              projection_revision: SHA_A,
              entries: [
                createCapabilityCatalogViewEntry({
                  descriptor_ref: base.ref,
                  descriptor_digest: base.metadata_digest,
                  discoverable_by: ["conversation"],
                  availability: "installed_unbound",
                  next_owner: { kind: "create_task_with_expert_squad", profile_id: "base" },
                }),
              ],
            }),
          ]
        : []),
    ],
  })
}

function assistant(sessionID: string, parentID: string) {
  return Message.Assistant.parse({
    id: Identifier.ascending("message"),
    sessionID,
    parentID,
    acceptedInputMessageIDs: [parentID],
    role: "assistant",
    author: "work",
    agent: "work",
    providerID: "test-provider",
    modelID: "test-model",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  })
}

async function runningSearchPart(input: {
  sessionID: string
  messageID: string
  callID: string
  params: z.output<typeof CapabilitySearchInput>
}) {
  return Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: input.sessionID,
    messageID: input.messageID,
    type: "tool",
    callID: input.callID,
    tool: "capability_search",
    state: { status: "running", input: input.params, time: { start: Date.now() } },
  }) as Promise<Message.ToolPart>
}

async function boundOccurrence(snapshot = catalogSnapshot()) {
  const session = await Session.create({ kind: "assistant", title: "Reveal occurrence" })
  const userMessageID = Identifier.ascending("message")
  await Session.persistMessage({
    info: {
      id: userMessageID,
      sessionID: session.id,
      role: "user",
      author: "user",
      agent: "work",
      model: { providerID: "test-provider", modelID: "test-model" },
      time: { created: Date.now() },
    },
    parts: [
      {
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: userMessageID,
        type: "text",
        text: "Read a file.",
        kind: "user_content",
      },
    ],
  })
  const first = assistant(session.id, userMessageID)
  await Session.beginAssistantReply(first)
  return { session, userMessageID, snapshot, first }
}

type CatalogInput = {
  snapshot: ReturnType<typeof catalogSnapshot>
  mcpToolParentBindings?: readonly McpToolParentBindingV2[]
  extraGrants?: readonly (typeof readRef)[]
}

function liveBinding(input: CatalogInput) {
  const catalog: LiveCapabilityCatalog = {
    snapshot: input.snapshot,
    mcpToolParentBindings: input.mcpToolParentBindings ?? [],
  }
  const harness = bindHarnessProjection(
    createHarnessGrantSet({
      context: { kind: "conversation", agent_id: "work" },
      owner_revision: SHA_A,
      grants: [searchRef, readRef, ...(input.extraGrants ?? [])].map((ref) => ({
        ref,
        access: "discover_execute" as const,
      })),
    }),
    { catalogRevision: input.snapshot.catalog_revision },
  )
  return { catalog, harness }
}

function revealOwner(input: CatalogInput & { occurrenceID: string; barrier?: () => Promise<void> }) {
  const { catalog, harness } = liveBinding(input)
  return createCapabilityRevealOwner({
    occurrenceID: input.occurrenceID,
    initialState: capabilityRevealState([], PERMANENT_BASE_DEFINITION, new Map()),
    async loadLiveCatalog() {
      return { catalog, harness }
    },
    async materialize(_requestedRef, executableRef) {
      await input.barrier?.()
      return {
        providerName: executableRef.local_ref,
        executableRef,
        tool: tool({
          description: `Execute ${executableRef.local_ref}.`,
          inputSchema: z.object({ path: z.string() }).strict(),
          async execute() {
            return { output: "unused", title: executableRef.local_ref, metadata: {} }
          },
        }),
      }
    },
  })
}

afterAll(async () => {
  await resetMemoryDatabase()
})

describe("occurrence capability reveal owner", () => {
  test("preserves explicit empty queries and the established omitted-query defaults", () => {
    expect(CapabilitySearchInput.parse({ queries: [], exact_refs: [readRef] })).toEqual({
      queries: [], exact_refs: [readRef], limit: 5,
    })
    expect(CapabilitySearchInput.parse({ exact_refs: [readRef] })).toEqual({
      queries: [""], exact_refs: [readRef], limit: 5,
    })
    const queries = ["read", "file", "ledger", "records", "inspect", "lookup", "paths", "tables"]
    expect(CapabilitySearchInput.parse({ queries })).toMatchObject({ queries, limit: 8 })
    const tooMany = CapabilitySearchInput.safeParse({ queries: [...queries, "ninth"] })
    if (tooMany.success) throw new Error("Nine search queries must produce the bounded-input error")
    expect(tooMany.error.issues).toEqual([
      expect.objectContaining({ code: "too_big", path: ["queries"], maximum: 8 }),
    ])
  })

  test("resolves one live descriptor and reports exact missing or ambiguous bindings", () => {
    const snapshot = catalogSnapshot()
    const catalog: LiveCapabilityCatalog = { snapshot, mcpToolParentBindings: [] }
    const descriptor = exactLiveCapabilityDescriptor(catalog, readRef)
    expect(descriptor.behavior).toEqual({ kind: "call_tool", tool_ref: readRef })
    expect(() => exactLiveCapabilityDescriptor(catalog, baseSquadRef)).toThrow(
      "Live catalog publishes 0 descriptors",
    )
    expect(() =>
      exactLiveCapabilityDescriptor(
        {
          snapshot: {
            ...snapshot,
            descriptors: [...snapshot.descriptors, descriptor],
          },
          mcpToolParentBindings: [],
        },
        readRef,
      ),
    ).toThrow("Live catalog publishes 2 descriptors")
  })

  test("counts visible squads in the effective product pillar across bounded searches and replay", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await ExpertSquadPackageManager.importDirectory({
          projectDirectory: project.path,
          sourceDirectory: await materializeMirrorPrismPackage(path.join(project.path, "source-prism")),
          installationScope: "project",
        })
        const { session, userMessageID, first } = await boundOccurrence()
        const { snapshot } = await RuntimeCapabilityCatalog.snapshot({
          config: await Config.get(), sessionID: session.id, agentID: "work",
          executionToolIDs: ["capability_search", "panel_create_task"], permission: [],
        })
        const owner = revealOwner({ occurrenceID: userMessageID, snapshot, extraGrants: [createTaskRef] })
        for (const pillar of ["code", "work", undefined] as const) {
          const catalog = pillar
            ? await PromptProfileResolver.recommendationCatalogSnapshot({ projectDirectory: project.path, productPillar: pillar })
            : await PromptProfileResolver.catalogIndexSnapshot(project.path)
          const count = catalog.entries.length
          expect(count).toBeGreaterThan(1)
          const params = CapabilitySearchInput.parse({
            ...(pillar ? { product_pillar: pillar } : {}), kinds: ["expert_squad"], limit: 1,
          })
          const callID = `call_pillar_${pillar ?? "all"}`
          const context = { sessionID: session.id, messageID: first.id, callID }
          const part = await runningSearchPart({ ...context, params })
          const execution = { ...context, toolPartID: part.id }
          const result = await owner.execute(params, execution)
          const visible = JSON.parse(result.output)
          expect(visible.search_window).toEqual({
            candidate_count: count, matched_count: count, returned_count: 1, complete: false,
          })
          expect(visible.visible_expert_squad_count).toBe(count)
          const persisted = (await MessageStore.parts(first.id)).find(candidate => candidate.id === part.id)
          expect(persisted).toMatchObject({
            state: { status: "completed", output: result.output, metadata: { visible_expert_squad_count: count } },
          })
          expect(await owner.execute(params, execution)).toEqual(result)
        }
      },
    })
  })

  test("persists bounded search coverage and replays the exact completed result", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const occurrence = await boundOccurrence()
        const owner = revealOwner({ occurrenceID: occurrence.userMessageID, snapshot: occurrence.snapshot })
        const searches = [
          { queries: [], limit: 1, matched: 3, returned: 1, complete: false },
          { queries: [""], limit: 1, matched: 3, returned: 1, complete: false },
          { queries: ["read"], limit: 1, matched: 2, returned: 1, complete: false },
          { queries: ["read"], limit: 5, matched: 2, returned: 2, complete: true },
          { queries: ["zzzzzzzzzzzz"], limit: 5, matched: 0, returned: 0, complete: true },
        ]
        for (const [index, search] of searches.entries()) {
          const params = CapabilitySearchInput.parse({ queries: search.queries, limit: search.limit })
          const callID = `call_window_${index}`
          const part = await runningSearchPart({
            sessionID: occurrence.session.id, messageID: occurrence.first.id, callID, params,
          })
          const execution = { callID, messageID: occurrence.first.id, sessionID: occurrence.session.id, toolPartID: part.id }
          const result = await owner.execute(params, execution)
          const visible = JSON.parse(result.output)
          expect(visible.search_window).toEqual({
            candidate_count: 3, matched_count: search.matched, returned_count: search.returned, complete: search.complete,
          })
          if (search.matched === 0) {
            expect(visible.filter_diagnostic).toBeNull()
            expect(visible.recovery_guidance).toContain("this occurrence has no callable permission-request tool")
          } else if (search.queries.some((query) => query)) expect(visible.results[0].ref).toEqual(readRef)
          const persisted = (await MessageStore.parts(occurrence.first.id)).find((candidate) => candidate.id === part.id)
          expect(persisted?.type === "tool" && persisted.state.status === "completed" && persisted.state.output).toBe(result.output)
          expect(await owner.execute(params, execution)).toEqual(result)
        }
      },
    })
  })

  test.each([
    { filters: { kinds: ["expert_squad"] }, next: "call_tool", available: ["create_task_with_expert_squad"] },
    { filters: { owner_refs: ["expert-squad-registry"] }, next: "call_tool", available: ["create_task_with_expert_squad"] },
    { filters: { kinds: [], owner_refs: ["tool-registry"] }, next: "load_skill", available: ["call_tool"] },
    { filters: {}, next: "load_skill", available: ["call_tool", "create_task_with_expert_squad"] },
  ])("persists an exact diagnostic for mutually exclusive filters %j", async ({ filters, next, available }) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const occurrence = await boundOccurrence(catalogSnapshot({ includeExpertSquad: true }))
        const params = CapabilitySearchInput.parse({
          queries: [""],
          ...filters,
          next_owner_kinds: [next],
          product_pillar: "work",
        })
        const part = await runningSearchPart({
          sessionID: occurrence.session.id,
          messageID: occurrence.first.id,
          callID: "call_expert_squad_filter_diagnostic",
          params,
        })
        const owner = revealOwner({
          occurrenceID: occurrence.userMessageID,
          snapshot: occurrence.snapshot,
        })
        const execution = {
          callID: "call_expert_squad_filter_diagnostic",
          messageID: occurrence.first.id,
          sessionID: occurrence.session.id,
          toolPartID: part.id,
        }
        const result = await owner.execute(params, execution)
        expect(JSON.parse(result.output)).toMatchObject({
          caller: "conversation",
          visible_expert_squad_count: 1,
          product_pillar: "work",
          filter_diagnostic: {
            code: "incompatible_structural_filters",
            requested_kinds: params.kinds ?? [],
            requested_next_owner_kinds: [next],
            compatible_next_owner_kinds: available,
            message: `No visible candidate matches next_owner_kinds. Use one of ${JSON.stringify(available)} or omit next_owner_kinds.`,
          },
          search_window: { candidate_count: 0, matched_count: 0, returned_count: 0, complete: true },
          results: [],
        })
        expect(result.metadata).toMatchObject({
          result_count: 0,
          visible_expert_squad_count: 1,
          product_pillar: "work",
          filter_diagnostic_code: "incompatible_structural_filters",
          reveal_revision: 1,
        })
        const persisted = await MessageStore.parts(occurrence.first.id)
        const completed = persisted.find(
          (candidate): candidate is Message.ToolPart => candidate.type === "tool" && candidate.id === part.id,
        )
        expect(completed?.state).toMatchObject({ status: "completed", output: result.output })
        expect(await owner.execute(params, execution)).toEqual(result)
      },
    })
  })

  test("binds an MCP server execute grant to that server's exact child Tools", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const serverA = capabilityRef({
          kind: "mcp_server",
          source: "project",
          owner_ref: "mcp-config",
          local_ref: "alpha",
        })
        const serverB = capabilityRef({
          kind: "mcp_server",
          source: "project",
          owner_ref: "mcp-config",
          local_ref: "beta",
        })
        const toolA = capabilityRef({
          kind: "mcp_tool",
          source: "project",
          owner_ref: "mcp-config",
          local_ref: "alpha_run",
        })
        const toolB = capabilityRef({
          kind: "mcp_tool",
          source: "project",
          owner_ref: "mcp-config",
          local_ref: "beta_run",
        })
        const serverDescriptors = [serverA, serverB].map((ref) =>
          createCapabilityDescriptor({
            ref,
            name: ref.local_ref,
            description: `${ref.local_ref} MCP server`,
            aliases: [],
            search_terms: [ref.local_ref],
            behavior: { kind: "unavailable", reason_code: "mcp_server_managed_in_settings" },
          }),
        )
        const toolDescriptors = [toolA, toolB].map((ref) =>
          createCapabilityDescriptor({
            ref,
            name: ref.local_ref,
            description: `${ref.local_ref} MCP Tool`,
            aliases: [],
            search_terms: [ref.local_ref],
            behavior: { kind: "call_tool", tool_ref: ref },
          }),
        )
        const snapshot = createCapabilityCatalogSnapshot({
          context: { caller: "conversation", context_ref: "conversation:mcp", context_revision: SHA_A },
          sources: [
            createCapabilityCatalogSource({
              owner_ref: "mcp-config",
              owner_revision: SHA_A,
              descriptors: [...serverDescriptors, ...toolDescriptors],
              sets: [],
            }),
          ],
          projections: [
            createCapabilityCatalogProjection({
              owner_ref: "mcp-config",
              projection_revision: SHA_B,
              entries: toolDescriptors.map((descriptor) =>
                createCapabilityCatalogViewEntry({
                  descriptor_ref: descriptor.ref,
                  descriptor_digest: descriptor.metadata_digest,
                  discoverable_by: ["conversation"],
                  availability: "visible",
                  next_owner: { kind: "call_tool", tool_id: descriptor.ref.local_ref },
                }),
              ),
            }),
          ],
        })
        const session = await Session.create({ kind: "assistant", title: "MCP parent reveal authority" })
        const userMessageID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: userMessageID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "work",
            model: { providerID: "test-provider", modelID: "test-model" },
            time: { created: Date.now() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: userMessageID,
              type: "text",
              text: "Use one exact MCP Tool.",
              kind: "user_content",
            },
          ],
        })
        const current = assistant(session.id, userMessageID)
        await Session.beginAssistantReply(current)
        const catalog: LiveCapabilityCatalog = {
          snapshot,
          mcpToolParentBindings: [
            { tool_ref: toolA, server_ref: serverA },
            { tool_ref: toolB, server_ref: serverB },
          ],
        }
        const harness = bindHarnessProjection(
          createHarnessGrantSet({
            context: { kind: "conversation", agent_id: "work" },
            owner_revision: SHA_A,
            grants: [
              { ref: searchRef, access: "discover_execute" },
              { ref: serverA, access: "discover_execute", descendant_scope: ["mcp_tool"] },
              { ref: serverB, access: "discover", descendant_scope: ["mcp_tool"] },
            ],
          }),
          { catalogRevision: snapshot.catalog_revision },
        )
        const owner = createCapabilityRevealOwner({
          occurrenceID: userMessageID,
          initialState: capabilityRevealState([], PERMANENT_BASE_DEFINITION, new Map()),
          async loadLiveCatalog() {
            return { catalog, harness }
          },
          async materialize(_requestedRef, executableRef) {
            return {
              providerName: executableRef.local_ref,
              executableRef,
              tool: tool({
                description: executableRef.local_ref,
                inputSchema: z.object({}).strict(),
                execute: async () => executableRef.local_ref,
              }),
            }
          },
        })

        const denied = CapabilitySearchInput.parse({ queries: ["beta"], exact_refs: [toolB] })
        const deniedPart = await runningSearchPart({
          sessionID: session.id,
          messageID: current.id,
          callID: "call_beta_denied",
          params: denied,
        })
        await expect(
          owner.execute(denied, {
            callID: "call_beta_denied",
            messageID: current.id,
            sessionID: session.id,
            toolPartID: deniedPart.id,
          }),
        ).rejects.toMatchObject({
          name: "CapabilityRevealAuthorizationError",
          code: "execution_not_granted",
          message: expect.stringContaining("Operation approval is requested by invoking an already granted tool"),
        })

        const allowed = CapabilitySearchInput.parse({ queries: ["alpha"], exact_refs: [toolA] })
        const allowedPart = await runningSearchPart({
          sessionID: session.id,
          messageID: current.id,
          callID: "call_alpha_allowed",
          params: allowed,
        })
        const result = await owner.execute(allowed, {
          callID: "call_alpha_allowed",
          messageID: current.id,
          sessionID: session.id,
          toolPartID: allowedPart.id,
        })
        expect(result.metadata).toMatchObject({ active_ref_count: 1, reveal_revision: 1 })
      },
    })
  })

  test("restores the direct task tool after a squad sharing it leaves the catalog", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { session, userMessageID, first, snapshot } = await boundOccurrence(catalogSnapshot({ includeExpertSquad: true }))
      const params = CapabilitySearchInput.parse({ queries: [], exact_refs: [baseSquadRef, createTaskRef] })
      const owner = revealOwner({ occurrenceID: userMessageID, snapshot, extraGrants: [createTaskRef] })
      const part = await runningSearchPart({ sessionID: session.id, messageID: first.id, callID: "shared_task", params })
      const result = await owner.execute(params, {
        sessionID: session.id, messageID: first.id, toolPartID: part.id, callID: part.callID,
      })
      expect(JSON.parse(result.output).active_refs).toEqual([baseSquadRef, createTaskRef])
      const next = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user", agent: "work",
        model: { providerID: "test-provider", modelID: "test-model" }, time: { created: Date.now() },
      })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const { catalog, harness } = liveBinding({ snapshot: catalogSnapshot(), extraGrants: [createTaskRef] })
      const restored = persistedPriorSessionRevealedCapabilities({
        sessionID: session.id, agentID: "work", occurrenceID: next.id,
      }).filter(ref => canReplayCapability(catalog, harness, ref.requestedRef, ref.executableRef, ref.providerName))
      expect(restored).toEqual([{
        requestedRef: createTaskRef, executableRef: createTaskRef, providerName: createTaskRef.local_ref,
      }])
    } })
  })

  test("commits a receipt on one assistant step and monotonically appends on subsequent steps", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const occurrence = await boundOccurrence()
        const params = CapabilitySearchInput.parse({ queries: [], exact_refs: [readRef] })
        const part = await runningSearchPart({
          sessionID: occurrence.session.id,
          messageID: occurrence.first.id,
          callID: "call_reveal_read",
          params,
        })
        const owner = revealOwner({
          occurrenceID: occurrence.userMessageID,
          snapshot: occurrence.snapshot,
          extraGrants: [createTaskRef],
        })
        const result = await owner.execute(params, {
          callID: "call_reveal_read",
          messageID: occurrence.first.id,
          sessionID: occurrence.session.id,
          toolPartID: part.id,
        })
        expect(result.metadata).toMatchObject({ reveal_revision: 1, active_ref_count: 1, truncated: false })
        const replayed = await owner.execute(params, {
          callID: "call_reveal_read",
          messageID: occurrence.first.id,
          sessionID: occurrence.session.id,
          toolPartID: part.id,
        })
        expect(replayed).toEqual(result)
        const persisted = await MessageStore.parts(occurrence.first.id)
        const completed = persisted.find(
          (candidate): candidate is Message.ToolPart => candidate.type === "tool" && candidate.id === part.id,
        )
        expect(completed?.state.status).toBe("completed")
        if (!completed || completed.state.status !== "completed") throw new Error("Reveal ToolPart did not complete")
        expect(completed.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]).toMatchObject({
          occurrence_id: occurrence.userMessageID,
          revision: 1,
          result_refs: [readRef],
          active_refs: [readRef],
        })

        const second = assistant(occurrence.session.id, occurrence.userMessageID)
        await Session.beginAssistantReply(second)
        const append = CapabilitySearchInput.parse({ queries: [], exact_refs: [readRef, createTaskRef] })
        expect(append).toEqual({
          queries: [],
          exact_refs: [readRef, createTaskRef],
          limit: 5,
        })
        const secondPart = await runningSearchPart({
          sessionID: occurrence.session.id,
          messageID: second.id,
          callID: "call_append_create_task",
          params: append,
        })
        const secondResult = await owner.execute(append, {
          callID: "call_append_create_task",
          messageID: second.id,
          sessionID: occurrence.session.id,
          toolPartID: secondPart.id,
        })
        expect(secondResult.metadata).toMatchObject({ reveal_revision: 2, active_ref_count: 2 })
        expect(JSON.parse(secondResult.output).active_refs).toEqual([readRef, createTaskRef])

        const third = assistant(occurrence.session.id, occurrence.userMessageID)
        await Session.beginAssistantReply(third)
        const idempotentPart = await runningSearchPart({
          sessionID: occurrence.session.id,
          messageID: third.id,
          callID: "call_append_read_again",
          params,
        })
        const idempotentResult = await owner.execute(params, {
          callID: "call_append_read_again",
          messageID: third.id,
          sessionID: occurrence.session.id,
          toolPartID: idempotentPart.id,
        })
        expect(idempotentResult.metadata).toMatchObject({ reveal_revision: 3, active_ref_count: 2 })
        expect(JSON.parse(idempotentResult.output).active_refs).toEqual([readRef, createTaskRef])
        const events = SessionEventLog.list(occurrence.session.id, { kinds: ["tool_result"] })
        expect(events.map(({ ref_id, payload }) => [ref_id, payload.capability_reveal_tools ?? 0])).toEqual([
          [part.id, 1],
          [secondPart.id, 1],
          [idempotentPart.id, 0],
        ])
        expect(SessionEventLog.evaluateHarnessScorecard(occurrence.session.id).capabilityToolRevealEvents).toBe(2)
      },
    })
  })

  test("settles concurrent reveal preparation through one revision compare-and-swap winner", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const occurrence = await boundOccurrence()
        const second = assistant(occurrence.session.id, occurrence.userMessageID)
        await Session.beginAssistantReply(second)
        const params = CapabilitySearchInput.parse({ queries: ["read"], exact_refs: [readRef] })
        const [leftPart, rightPart] = await Promise.all([
          runningSearchPart({
            sessionID: occurrence.session.id,
            messageID: occurrence.first.id,
            callID: "call_reveal_left",
            params,
          }),
          runningSearchPart({
            sessionID: occurrence.session.id,
            messageID: second.id,
            callID: "call_reveal_right",
            params,
          }),
        ])
        let arrivals = 0
        let release!: () => void
        const ready = new Promise<void>((resolve) => {
          release = resolve
        })
        const owner = revealOwner({
          occurrenceID: occurrence.userMessageID,
          snapshot: occurrence.snapshot,
          barrier: async () => {
            arrivals += 1
            if (arrivals === 2) release()
            await ready
          },
        })
        const results = await Promise.allSettled([
          owner.execute(params, {
            callID: "call_reveal_left",
            messageID: occurrence.first.id,
            sessionID: occurrence.session.id,
            toolPartID: leftPart.id,
          }),
          owner.execute(params, {
            callID: "call_reveal_right",
            messageID: second.id,
            sessionID: occurrence.session.id,
            toolPartID: rightPart.id,
          }),
        ])
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
        const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected")
        expect(failure?.reason).toBeInstanceOf(CapabilityRevealConflictError)
        expect((failure?.reason as Error).message).toContain("compare-and-swap expected revision 0, current is 1")
      },
    })
  })

  test("settles the revision compare-and-swap across two operating-system processes", async () => {
    await using project = await memoryProject()
    const statePath = path.join(project.path, "capability-reveal-process-state.json")
    const setup = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const occurrence = await boundOccurrence()
        const second = assistant(occurrence.session.id, occurrence.userMessageID)
        await Session.beginAssistantReply(second)
        const params = CapabilitySearchInput.parse({ queries: ["read"], exact_refs: [readRef] })
        const [left, right] = await Promise.all([
          runningSearchPart({
            sessionID: occurrence.session.id,
            messageID: occurrence.first.id,
            callID: "call_process_reveal_left",
            params,
          }),
          runningSearchPart({
            sessionID: occurrence.session.id,
            messageID: second.id,
            callID: "call_process_reveal_right",
            params,
          }),
        ])
        const workers = [
          {
            occurrenceID: occurrence.userMessageID,
            sessionID: occurrence.session.id,
            messageID: occurrence.first.id,
            callID: "call_process_reveal_left",
            toolPartID: left.id,
          },
          {
            occurrenceID: occurrence.userMessageID,
            sessionID: occurrence.session.id,
            messageID: second.id,
            callID: "call_process_reveal_right",
            toolPartID: right.id,
          },
        ]
        await fs.writeFile(statePath, JSON.stringify(workers))
        return { occurrence, workers }
      },
    })
    await Instance.disposeAll()

    const processes = setup.workers.map((worker, index) => {
      const workerStatePath = `${statePath}.${index}.json`
      return fs.writeFile(workerStatePath, JSON.stringify(worker)).then(() => ({
        workerStatePath,
        child: Bun.spawn(
          [process.execPath, "test/fixture/capability-reveal-process-worker.ts", project.path, workerStatePath, String(index)],
          {
            cwd: path.resolve(import.meta.dir, "../.."),
            env: { ...process.env },
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      }))
    })
    const children = await Promise.all(processes)
    const readyDeadline = Date.now() + 20_000
    for (const { workerStatePath } of children) {
      while (true) {
        try {
          await fs.access(`${workerStatePath}.${children.findIndex((entry) => entry.workerStatePath === workerStatePath)}.ready`)
          break
        } catch {
          if (Date.now() >= readyDeadline) throw new Error("Cross-process capability reveal did not reach its barrier.")
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      }
    }
    await Promise.all(children.map(({ workerStatePath }) => fs.writeFile(`${workerStatePath}.release`, "release")))
    const results = await Promise.all(
      children.map(async ({ child }) => {
        const [exitCode, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ])
        expect(exitCode, stderr).toBe(0)
        const marker = stdout
          .split(/\r?\n/)
          .find((line) => line.startsWith("CAPABILITY_REVEAL_RESULT="))
        if (!marker) throw new Error(`Capability reveal worker returned no result marker: ${stdout}`)
        return JSON.parse(marker.slice("CAPABILITY_REVEAL_RESULT=".length)) as { status: string }
      }),
    )
    expect(results.map((result) => result.status).sort()).toEqual(["conflict", "fulfilled"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const parts = (
          await Promise.all(setup.workers.map((worker) => MessageStore.parts(worker.messageID)))
        ).flat()
        expect(
          parts.filter(
            (part) =>
              part.type === "tool" &&
              part.tool === "capability_search" &&
              part.state.status === "completed" &&
              part.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY] !== undefined,
          ),
        ).toHaveLength(1)
      },
    })
  }, 60_000)

  test("auto-reveals matched visible authorized extension leaves in one call and supports auto_reveal=false metadata browsing", async () => {
    await using project = await memoryProject("capability-auto-reveal")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { session, userMessageID, snapshot, first } = await boundOccurrence()
        const owner = revealOwner({ occurrenceID: userMessageID, snapshot })

        // 1. auto_reveal=false returns metadata only without activating leaves
        const browseParams = CapabilitySearchInput.parse({ queries: ["read"], auto_reveal: false })
        const browsePart = await runningSearchPart({
          sessionID: session.id,
          messageID: first.id,
          callID: "call_browse_only",
          params: browseParams,
        })
        const browseResult = await owner.execute(browseParams, {
          callID: "call_browse_only",
          messageID: first.id,
          sessionID: session.id,
          toolPartID: browsePart.id,
        })
        expect(JSON.parse(browseResult.output).active_refs).toEqual([])

        // 2. Non-empty query with default auto_reveal activates matched visible authorized read leaf in one call
        const autoParams = CapabilitySearchInput.parse({ queries: ["read"] })
        const autoPart = await runningSearchPart({
          sessionID: session.id,
          messageID: first.id,
          callID: "call_auto_reveal",
          params: autoParams,
        })
        const execution = {
          callID: "call_auto_reveal", messageID: first.id, sessionID: session.id, toolPartID: autoPart.id,
        }
        const read = {
          id: Identifier.ascending("part"), sessionID: session.id, messageID: first.id,
          type: "tool", tool: "read", callID: "parallel_read",
        } as const
        const start = Date.now()
        const input = { filePath: "notes.txt" }
        await Session.updatePart({ ...read, state: { status: "running", input, time: { start } } })
        using history = spyOn(MessageStore, "occurrenceToolParts")
        const commitCalls = () => {
          const result = history.mock.results.at(-1)!
          if (result.type !== "return") throw result.value
          return result.value.map(part => part.callID)
        }
        await expect(owner.execute(autoParams, execution)).rejects.toThrow(
          "Capability reveal cannot change the active set while Tool calls parallel_read are open.",
        )
        expect(commitCalls()).toEqual(["call_browse_only", "call_auto_reveal", read.callID])
        await Session.updatePart({ ...read, state: {
          status: "completed", input, output: "Saved notes.".repeat(4096), title: "Notes", metadata: {},
          time: { start, end: start + 1 },
        } })
        const autoResult = await owner.execute(autoParams, execution)
        expect(commitCalls()).toEqual(["call_browse_only", "call_auto_reveal"])
        const parsedAuto = JSON.parse(autoResult.output)
        expect(parsedAuto.active_refs).toEqual([readRef])
        expect(parsedAuto.reveal_revision).toBe(2)

        // 3. Replaying the persisted auto-reveal receipt folds cleanly into active state
        const persistedParts = await MessageStore.parts(first.id)
        const folded = foldCapabilityRevealReceipts({
          occurrenceID: userMessageID,
          parts: persistedParts,
          baseDefinition: PERMANENT_BASE_DEFINITION,
        })
        expect(folded.revision).toBe(2)
        expect(folded.active.has(CapabilityRefCodec.encode(readRef))).toBe(true)
      },
    })
  })
})
