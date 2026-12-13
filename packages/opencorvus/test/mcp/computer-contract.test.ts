import { describe, expect, spyOn, test } from "bun:test"
import type { CuaDriverLike, ToolResult } from "@trycua/cua-driver"
import { PNG } from "pngjs"
import { ComputerMCPBuiltin } from "../../src/mcp/computer/builtin"
import { BrowserMCPBuiltin } from "../../src/mcp/browser/builtin"
import {
  CuaComputerBackend,
  type ComputerBackend,
  type ComputerBackendAction,
  type ComputerBackendObservation,
} from "../../src/mcp/computer/backend"
import { ComputerController } from "../../src/mcp/computer/controller"
import { performComputerActions, type ComputerControlBackend } from "../../src/mcp/computer/actions"
import { ConversationCapability } from "../../src/conversation/capability"
import { HostSessionMcpRuntime } from "../../src/mcp/host-session-runtime"
import { Config } from "../../src/config/config"
import { Instance } from "../../src/project/instance"
import { memoryProject } from "../fixture/memory"
import { capabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { materializeMcpToolResult } from "../../src/mcp/materialize"
import { ExpertSquadConversationAuthoring } from "../../src/expert-squad/conversation-authoring"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { buildExpertSquadAuthorDefinition } from "../../src/tool/expert-squad-author"
import { MCP } from "../../src/mcp"
import { computerMcpPermissionKeyOf } from "../../src/mcp/computer/permission-plan"
import { computerRuntimeScopeIdentity } from "../../src/mcp/computer/runtime-scope"
import { searchCapabilityCatalog } from "../../src/capability/catalog"
import { RuntimeCapabilityCatalog } from "../../src/tool/capability-runtime-catalog"
import { ComputerHostRuntime, ComputerHostRuntimeAuthority } from "../../src/mcp/computer/host-runtime"
import { HostComputerBackend } from "../../src/mcp/computer/host-client"
import { ComputerRoutes } from "../../src/server/routes/computer"
import { EngineService } from "../../src/task-api"
import { configureTaskIngressRunner } from "../../src/engine/task-root-ingress-delivery"
import { artifactRuntimeNodeModuleNames } from "../../script/build-artifact"
import { SessionRuntimeContractStore } from "../../src/session/runtime-contract"
import { Session } from "../../src/session"
import { harnessGrantedRefs } from "../../src/capability/harness-projection"
import { HostAgentRegistry } from "../../src/agent/host-agent-registry"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { SessionProcessor } from "../../src/session/processor"
import { Identifier } from "../../src/id/id"
import { resolveTestCapabilityTools } from "../fixture/capability-occurrence"
import { requireTask } from "../../src/engine/store"
import { createRuntimeToolOwner } from "../../src/session/runtime-tool-owner"
import { testRuntimeToolFactories } from "../fixture/runtime-tool-owner"
import { prepareConversationMcpCatalog } from "../fixture/conversation-mcp"

function pngBase64(width: number, height: number) {
  const image = new PNG({ width, height })
  image.data.fill(255)
  return PNG.sync.write(image).toString("base64")
}

function controlBackend(backend: ComputerBackend): ComputerControlBackend {
  return {
    create: () => backend.create(),
    observe: (input) => backend.observe(input),
    act: (input) => performComputerActions(backend, input),
    destroy: (input) => backend.destroy(input),
    close: () => backend.close(),
  }
}

class RecordingBackend implements ComputerBackend {
  readonly actions: ComputerBackendAction[] = []
  observations: ComputerBackendObservation[] = [
    { computerId: "computer-1", displayId: "display-1", pngBase64: pngBase64(8, 6) },
    { computerId: "computer-1", displayId: "display-1", pngBase64: pngBase64(10, 7) },
  ]
  destroyCalls: string[] = []

  async create() {
    return {
      computerId: "computer-1",
      displayId: "display-1",
      driverVersion: "0.12.2",
    }
  }

  async observe() {
    return this.observations.shift()!
  }

  async act(action: ComputerBackendAction) {
    this.actions.push(action)
    return { accepted: true as const, backendActionId: `action-${this.actions.length}` }
  }

  async destroy(input: { computerId: string }) {
    this.destroyCalls.push(input.computerId)
    return { destroyed: true as const }
  }

  async close() {}
}

class LifecycleBackend implements ComputerBackend {
  readonly events: string[] = []
  private readonly screens = [pngBase64(8, 6), pngBase64(10, 7)]

  constructor(
    private readonly computerId = "computer-lifecycle",
    private readonly displayId = "display-lifecycle",
  ) {}

  async create() {
    this.events.push("desktop:create")
    return { computerId: this.computerId, displayId: this.displayId, driverVersion: "0.12.2" }
  }

  async observe(input: { computerId: string; displayId: string }) {
    this.events.push(`desktop:observe:${input.computerId}:${input.displayId}`)
    return { computerId: input.computerId, displayId: input.displayId, pngBase64: this.screens.shift()! }
  }

  async act() {
    this.events.push("desktop:act")
    return { accepted: true as const, backendActionId: "lifecycle-action" }
  }

  async destroy(input: { computerId: string }) {
    this.events.push(`desktop:destroy:${input.computerId}`)
    return { destroyed: true as const }
  }

  async close() {
    this.events.push("desktop:close")
  }
}

describe("Computer Use exact control contract", () => {
  test("publishes the complete narrow MCP tool reference set", () => {
    expect(ComputerMCPBuiltin.ImportableToolRefs).toEqual([
      "default/mcp/computer/tool/help",
      "default/mcp/computer/tool/session_create",
      "default/mcp/computer/tool/observe",
      "default/mcp/computer/tool/act",
      "default/mcp/computer/tool/session_destroy",
    ])
  })

  test("derives the exact host runtime owner identities for every supported execution surface", () => {
    expect(computerRuntimeScopeIdentity({ ownerKind: "session", sessionID: "session-1" })).toBe(
      "session:session-1:computer",
    )
    expect(computerRuntimeScopeIdentity({ ownerKind: "orchestrator", taskID: "task-1", sessionID: "session-2" })).toBe(
      "orchestrator:task-1:session-2",
    )
    expect(computerRuntimeScopeIdentity({ ownerKind: "worker", taskID: "task-1", sessionID: "session-3" })).toBe(
      "worker:task-1:session-3",
    )
  })

  test("preserves one host-owned desktop session across takeover and returns with a fresh adapter run", async () => {
    const runtime = new LifecycleBackend()
    const authority = new ComputerHostRuntimeAuthority({ entries: new Map(), authorizations: new Map() }, () => runtime)
    const firstAdapter = authority.adapter({
      runtimeScope: "session:session-lifecycle:computer",
    })
    const firstController = new ComputerController(
      new HostComputerBackend(
        firstAdapter.endpoint,
        firstAdapter.authorization,
        firstAdapter.runtimeScope,
        (input, init) => authority.fetch(new Request(input, init)),
      ),
    )
    const created = await firstController.create()
    const firstObservation = await firstController.observe({
      computerId: created.computerId,
      displayId: created.displayId,
    })
    expect(firstObservation).toMatchObject({ width: 8, height: 6 })
    expect(
      await authority.takeover({
        runtimeScope: firstAdapter.runtimeScope,
        computerId: created.computerId,
        displayId: created.displayId,
      }),
    ).toEqual({
      ownership: "human",
      computerId: "computer-lifecycle",
      displayId: "display-lifecycle",
      driverVersion: "0.12.2",
      desktopPreserved: true,
    })
    await firstController.close()

    expect(
      authority.returnControl({
        runtimeScope: firstAdapter.runtimeScope,
        computerId: created.computerId,
        displayId: created.displayId,
      }),
    ).toEqual({
      ownership: "agent",
      computerId: "computer-lifecycle",
      displayId: "display-lifecycle",
      driverVersion: "0.12.2",
      freshObservationRequired: true,
    })
    const secondAdapter = authority.adapter({
      runtimeScope: firstAdapter.runtimeScope,
    })
    expect(new Set([firstAdapter.authorization, secondAdapter.authorization]).size).toBe(2)
    const secondController = new ComputerController(
      new HostComputerBackend(
        secondAdapter.endpoint,
        secondAdapter.authorization,
        secondAdapter.runtimeScope,
        (input, init) => authority.fetch(new Request(input, init)),
      ),
    )
    expect(await secondController.create()).toEqual(created)
    expect(
      await secondController.observe({ computerId: created.computerId, displayId: created.displayId }),
    ).toMatchObject({ width: 10, height: 7 })
    expect(await secondController.destroy({ computerId: created.computerId })).toEqual({
      computerId: "computer-lifecycle",
      destroyed: true,
    })
    await secondController.close()
    await authority.close()
    expect(runtime.events).toEqual([
      "desktop:create",
      "desktop:observe:computer-lifecycle:display-lifecycle",
      "desktop:observe:computer-lifecycle:display-lifecycle",
      "desktop:destroy:computer-lifecycle",
      "desktop:close",
    ])
  })

  test("routes human takeover through connection-only settlement and destroys the desktop once at Session disposal", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionID = "ses_route_takeover_lifecycle"
        const scope = HostSessionMcpRuntime.computerOwnerIdentity(sessionID)
        const runtime = new LifecycleBackend("computer-route", "display-route")
        const authority = new ComputerHostRuntimeAuthority(
          { entries: new Map(), authorizations: new Map() },
          () => runtime,
        )
        const destroyCalls: string[] = []
        const adapter = spyOn(ComputerHostRuntime, "adapter").mockImplementation((input) => authority.adapter(input))
        const takeover = spyOn(ComputerHostRuntime, "takeover").mockImplementation((input) => authority.takeover(input))
        const status = spyOn(ComputerHostRuntime, "status").mockImplementation((input) => authority.status(input))
        const returnControl = spyOn(ComputerHostRuntime, "returnControl").mockImplementation((input) =>
          authority.returnControl(input),
        )
        const destroy = spyOn(ComputerHostRuntime, "destroy").mockImplementation(async (runtimeScope) => {
          destroyCalls.push(runtimeScope)
          await authority.destroy(runtimeScope)
        })
        const inspect = spyOn(MCP, "inspectScopedCapabilitySnapshot").mockResolvedValue({
          tool_definitions: [],
          prompt_definitions: [],
          resource_definitions: [],
          inventory_revision: "4".repeat(64),
        })
        try {
          await HostSessionMcpRuntime.prepareCatalog(await Config.get(), sessionID, [ComputerMCPBuiltin.ServerName])
          const hostAdapter = authority.adapter({ runtimeScope: scope })
          const controller = new ComputerController(
            new HostComputerBackend(
              hostAdapter.endpoint,
              hostAdapter.authorization,
              hostAdapter.runtimeScope,
              (input, init) => authority.fetch(new Request(input, init)),
            ),
          )
          const identity = await controller.create()
          const body = JSON.stringify({
            sessionID,
            computerID: identity.computerId,
            displayID: identity.displayId,
          })
          const app = ComputerRoutes()
          const human = await app.request("/takeover", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
          })
          const humanStatus = await app.request("/status", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
          })
          const returned = await app.request("/return", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
          })
          expect({
            takeover: await human.json(),
            status: await humanStatus.json(),
            returned: await returned.json(),
            identity: authority.identity(scope),
            destroyCalls,
          }).toEqual({
            takeover: { ownership: "human", ...identity, desktopPreserved: true },
            status: { ownership: "human", ...identity },
            returned: { ownership: "agent", ...identity, freshObservationRequired: true },
            identity,
            destroyCalls: [],
          })

          await HostSessionMcpRuntime.dispose(sessionID)
          expect({ destroyCalls, events: runtime.events }).toEqual({
            destroyCalls: [scope],
            events: ["desktop:create", "desktop:destroy:computer-route", "desktop:close"],
          })
          await controller.close()
          await authority.close()
        } finally {
          inspect.mockRestore()
          destroy.mockRestore()
          returnControl.mockRestore()
          status.mockRestore()
          takeover.mockRestore()
          adapter.mockRestore()
        }
      },
    })
  }, 60_000)

  test("keeps one adapter authority usable for a new desktop session after exact session destruction", async () => {
    const backends = [
      new LifecycleBackend("computer-generation-1", "display-generation-1"),
      new LifecycleBackend("computer-generation-2", "display-generation-2"),
    ]
    const authority = new ComputerHostRuntimeAuthority(
      { entries: new Map(), authorizations: new Map() },
      () => backends.shift()!,
    )
    const adapter = authority.adapter({ runtimeScope: "session:reusable-adapter:computer" })
    const controller = new ComputerController(
      new HostComputerBackend(adapter.endpoint, adapter.authorization, adapter.runtimeScope, (input, init) =>
        authority.fetch(new Request(input, init)),
      ),
    )

    const first = await controller.create()
    expect(await controller.destroy({ computerId: first.computerId })).toEqual({
      computerId: "computer-generation-1",
      destroyed: true,
    })
    const second = await controller.create()
    expect([first.computerId, second.computerId]).toEqual(["computer-generation-1", "computer-generation-2"])
    expect(await controller.observe({ computerId: second.computerId, displayId: second.displayId })).toMatchObject({
      computerId: "computer-generation-2",
      displayId: "display-generation-2",
      width: 8,
      height: 6,
    })

    await authority.close()
    expect(backends).toEqual([])
  })

  test("classifies a lost post-dispatch native session response as an unknown effect outcome", async () => {
    const runtime = new LifecycleBackend()
    const authority = new ComputerHostRuntimeAuthority({ entries: new Map(), authorizations: new Map() }, () => runtime)
    const adapter = authority.adapter({ runtimeScope: "session:lost-create-response:computer" })
    const backend = new HostComputerBackend(
      adapter.endpoint,
      adapter.authorization,
      adapter.runtimeScope,
      async (input, init) => {
        await authority.fetch(new Request(input, init))
        throw new Error("injected response loss")
      },
    )
    await expect(backend.create()).rejects.toMatchObject({
      code: "COMPUTER_OUTCOME_UNKNOWN",
      details: { operation: "session_create", runtimeScope: adapter.runtimeScope },
    })
    expect(authority.identity(adapter.runtimeScope)).toEqual({
      computerId: "computer-lifecycle",
      displayId: "display-lifecycle",
      driverVersion: "0.12.2",
    })
    await authority.destroy(adapter.runtimeScope)
    await authority.close()
  })

  test("settles an entered Agent input before publishing human desktop ownership", async () => {
    const timeline: string[] = []
    let markStarted!: () => void
    let releaseAction!: () => void
    const actionStarted = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const actionReleased = new Promise<void>((resolve) => {
      releaseAction = resolve
    })
    const runtime: ComputerBackend = {
      async create() {
        return { computerId: "computer-quiescence", displayId: "primary", driverVersion: "0.12.2" }
      },
      async observe() {
        return { computerId: "computer-quiescence", displayId: "primary", pngBase64: pngBase64(4, 4) }
      },
      async act() {
        markStarted()
        await actionReleased
        timeline.push("agent-input-settled")
        return { accepted: true, backendActionId: "action-quiescence" }
      },
      async destroy() {
        return { destroyed: true }
      },
      async close() {},
    }
    const authority = new ComputerHostRuntimeAuthority({ entries: new Map(), authorizations: new Map() }, () => runtime)
    const adapter = authority.adapter({ runtimeScope: "session:takeover-quiescence:computer" })
    const controller = new HostComputerBackend(
      adapter.endpoint,
      adapter.authorization,
      adapter.runtimeScope,
      (input, init) => authority.fetch(new Request(input, init)),
    )
    const created = await controller.create()
    const action = controller.act({
      computerId: created.computerId,
      displayId: created.displayId,
      actions: [{ kind: "click", x: 1, y: 1, button: "left" }],
    })
    await actionStarted
    const takeover = authority
      .takeover({
        runtimeScope: adapter.runtimeScope,
        computerId: created.computerId,
        displayId: created.displayId,
      })
      .then((result) => {
        timeline.push("human-ownership-published")
        return result
      })
    releaseAction()
    expect(await action).toMatchObject({ completedActions: [{ index: 0, kind: "click", backendActionId: "action-quiescence" }], observationError: { code: "COMPUTER_RUN_REVOKED" } })
    expect(await takeover).toMatchObject({ ownership: "human", desktopPreserved: true })
    expect(timeline).toEqual(["agent-input-settled", "human-ownership-published"])
    await authority.destroy(adapter.runtimeScope)
    await authority.close()
  })

  test("maps an observation-bound click to one exact backend action", async () => {
    const backend = new RecordingBackend()
    const controller = new ComputerController(controlBackend(backend))
    const created = await controller.create()
    const observed = await controller.observe({ computerId: created.computerId, displayId: created.displayId })
    const result = await controller.act(
      {
        computerId: observed.computerId,
        displayId: observed.displayId,
        observationId: observed.observationId,
        observationDigest: observed.observationDigest,
      },
      [{ kind: "click", x: 3, y: 4, button: "left" }],
    )

    expect(observed).toMatchObject({ width: 8, height: 6 })
    expect(observed.observationDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(backend.actions).toEqual([
      {
        kind: "click",
        computerId: "computer-1",
        displayId: "display-1",
        x: 3,
        y: 4,
        button: "left",
      },
    ])
    expect(result).toMatchObject({
      computerId: "computer-1",
      displayId: "display-1",
      sourceObservationId: observed.observationId,
      completedActions: [{ index: 0, kind: "click", backendActionId: "action-1" }],
      observation: { width: 10, height: 7 },
    })
  })

  test("returns the typed stale-observation contract after a newer screen becomes authoritative", async () => {
    const backend = new RecordingBackend()
    const controller = new ComputerController(controlBackend(backend))
    const created = await controller.create()
    const first = await controller.observe({ computerId: created.computerId, displayId: created.displayId })
    const second = await controller.observe({ computerId: created.computerId, displayId: created.displayId })

    expect(second).toMatchObject({ width: 10, height: 7 })
    await expect(
      controller.act(
        {
          computerId: first.computerId,
          displayId: first.displayId,
          observationId: first.observationId,
          observationDigest: first.observationDigest,
        },
        [{ kind: "type_text", text: "hello" }],
      ),
    ).rejects.toMatchObject({ code: "STALE_OBSERVATION" })
  })

  test("consumes one observation for the submitted group and returns a new bound screen", async () => {
    const backend = new RecordingBackend()
    const controller = new ComputerController(controlBackend(backend))
    const created = await controller.create()
    const observed = await controller.observe({ computerId: created.computerId, displayId: created.displayId })
    const binding = {
      computerId: observed.computerId,
      displayId: observed.displayId,
      observationId: observed.observationId,
      observationDigest: observed.observationDigest,
    }

    expect(await controller.act(binding, [{ kind: "keypress", keys: ["ENTER"] }])).toMatchObject({
      completedActions: [{ index: 0, kind: "keypress", backendActionId: "action-1" }],
      observation: { width: 10, height: 7 },
    })
    await expect(controller.act(binding, [{ kind: "keypress", keys: ["ENTER"] }])).rejects.toMatchObject({
      code: "STALE_OBSERVATION",
    })
    expect(backend.actions).toEqual([
      {
        kind: "keypress",
        computerId: "computer-1",
        displayId: "display-1",
        keys: ["ENTER"],
      },
    ])
  })

  test(
    "projects the exact Computer tool set into an assigned direct Work conversation",
    { timeout: 30_000 },
    async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await ConversationCapability.update("work", {
            kind: "mcp_server",
            ref: BrowserMCPBuiltin.ServerName,
            state: "disabled",
          })
          const settings = await ConversationCapability.update("work", {
            kind: "mcp_server",
            ref: ComputerMCPBuiltin.ServerName,
            state: "enabled",
          })
          expect(settings.mcp).toMatchObject({
            effective_server_refs: [ComputerMCPBuiltin.ServerName],
          })
          expect(settings.mcp.configured_server_refs).toContain(ComputerMCPBuiltin.ServerName)

          const config = await Config.get()
          const catalogSession = await Session.create({ kind: "assistant", title: "Computer Catalog contract" })
          const catalog = await prepareConversationMcpCatalog(
            config,
            "work",
            catalogSession.id,
          )
          expect(catalog.names).toEqual(
            ComputerMCPBuiltin.ImportableToolNames.map((name) => `computer_${name}`).sort(),
          )

          const executionMcpToolIDs = catalog.names
          const harnessGrants = await ConversationCapability.harnessGrants("work", {
            config,
            executionToolIDs: executionMcpToolIDs,
            executionMcpToolRefs: HostSessionMcpRuntime.catalogToolRefs(catalogSession.id),
          })
          const { caller, snapshot } = await RuntimeCapabilityCatalog.snapshot({
            config,
            sessionID: catalogSession.id,
            agentID: "work",
            executionToolIDs: executionMcpToolIDs,
            harnessGrants,
            permission: [],
          })
          const expectedMcpLocalRefs = ["browser", "computer", ...executionMcpToolIDs.sort()]
          const mcpEntries = expectedMcpLocalRefs.map((localRef) => {
            const exact = searchCapabilityCatalog(snapshot, caller, {
              queries: [localRef],
              kinds: ["mcp_server", "mcp_tool"],
              limit: 5,
            }).find((entry) => entry.ref.local_ref === localRef)
            if (!exact) throw new Error(`Bounded capability search did not return ${localRef}.`)
            return exact
          })
          const exactHostOwner = `host-session-mcp:${HostSessionMcpRuntime.computerOwnerIdentity(
            catalogSession.id,
          )}`
          expect(mcpEntries.map((entry) => [entry.ref.kind, entry.ref.local_ref, entry.availability])).toEqual([
            ["mcp_server", "browser", "installed_unbound"],
            ["mcp_server", "computer", "visible"],
            ...executionMcpToolIDs.sort().map((toolID) => ["mcp_tool", toolID, "visible"]),
          ])
          expect(
            mcpEntries
              .filter((entry) => entry.ref.kind === "mcp_tool")
              .map((entry) => [entry.ref.local_ref, entry.ref.owner_ref]),
          ).toEqual(executionMcpToolIDs.map((toolID) => [toolID, exactHostOwner]))
          expect(snapshot.owner_revisions[exactHostOwner]).toMatch(/^[a-f0-9]{64}$/)
          const harnessMcpRefs = new Set(
            harnessGrants.grants
              .filter((grant) => grant.ref.kind === "mcp_tool")
              .map((grant) => CapabilityRefCodec.encode(grant.ref)),
          )
          expect(
            mcpEntries
              .filter((entry) => entry.ref.kind === "mcp_tool")
              .map((entry) => harnessMcpRefs.has(CapabilityRefCodec.encode(entry.ref))),
          ).toEqual(executionMcpToolIDs.map(() => true))
          expect(
            executionMcpToolIDs.map((toolID) =>
              searchCapabilityCatalog(snapshot, caller, {
                queries: [toolID],
                next_owner_kinds: ["call_tool"],
                limit: 5,
              }).find((entry) => entry.ref.local_ref === toolID)?.ref.local_ref,
            ),
          ).toEqual(executionMcpToolIDs)
          expect(HostSessionMcpRuntime.computerOwnerIdentity("session-computer-catalog-contract")).toBe(
            "session:session-computer-catalog-contract:computer",
          )
          expect(HostSessionMcpRuntime.computerOwnerIdentity("session-computer-independent-contract")).toBe(
            "session:session-computer-independent-contract:computer",
          )
          await HostSessionMcpRuntime.dispose("session-computer-catalog-contract")
        },
      })
    },
  )

  test("materializes an observation with Computer identity and its persisted image attachment", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const observationDigest = "a".repeat(64)
        const result = await materializeMcpToolResult({
          projectID: Instance.project.id,
          serverName: ComputerMCPBuiltin.ServerName,
          result: {
            content: [{ type: "image", data: pngBase64(8, 6), mimeType: "image/png" }],
            structuredContent: {
              ok: true,
              computer_id: "computer-1",
              display_id: "display-1",
              observation_id: "observation-1",
              observation_digest: observationDigest,
              width: 8,
              height: 6,
              mime_type: "image/png",
            },
          },
        })

        expect(result.attachments).toHaveLength(1)
        expect(result.metadata).toEqual({
          computer: {
            computerId: "computer-1",
            displayId: "display-1",
            observationId: "observation-1",
            observationDigest,
            screenshot: {
              mimeType: "image/png",
              width: 8,
              height: 6,
              attachmentUrl: result.attachments[0]!.url,
              sha: result.attachments[0]!.sha,
            },
          },
          mcp_tool_result: { is_error: false },
        })

        expect(
          await materializeMcpToolResult({
            projectID: Instance.project.id,
            serverName: ComputerMCPBuiltin.ServerName,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    ok: true,
                    computer_id: "computer-1",
                    display_id: "display-1",
                    driver_version: "0.12.2",
                  }),
                },
              ],
              structuredContent: {
                ok: true,
                computer_id: "computer-1",
                display_id: "display-1",
                driver_version: "0.12.2",
              },
            },
          }),
        ).toMatchObject({
          attachments: [],
          metadata: {
            computer: {
              computerId: "computer-1",
              displayId: "display-1",
              driverVersion: "0.12.2",
            },
            mcp_tool_result: { is_error: false },
          },
        })
      },
    })
  })

  test(
    "projects enabled Computer tools and reports the disabled Expert Squad configuration contract",
    { timeout: 30_000 },
    async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const profileID = "computer-harness-contract"
          await ExpertSquadConversationAuthoring.author({
            projectDirectory: project.path,
            installationScope: "project",
            replace: false,
            definition: buildExpertSquadAuthorDefinition({
              schema_version: 2,
              namespace: "test",
              id: profileID,
              name: "Computer Harness Contract",
              label: "Computer Harness Contract",
              description: "Projects the exact Computer capability through an Expert Squad harness.",
              version: "2026.08.07.1",
              product_pillars: ["work"],
              readme: "# Computer Harness Contract\n\nExercises exact Computer projection.\n",
              selector: {
                summary: "Exercise exact Computer projection.",
                selection_guidance: "Select for the Computer harness contract.",
                instructions: "# Selection\n\nSelect for the Computer harness contract.\n",
              },
              scheduler: {
                prompt: "Coordinate the exact Computer harness contract.",
                capability_refs: [
                  CapabilityRefCodec.encode(
                    capabilityRef({
                      kind: "tool",
                      source: "platform",
                      owner_ref: "tool-registry",
                      local_ref: "capability_search",
                    }),
                  ),
                  ...ComputerMCPBuiltin.ImportableToolRefs.map((localRef) =>
                    CapabilityRefCodec.encode(
                      capabilityRef({
                        kind: "mcp_tool",
                        source: "project",
                        owner_ref: "default-mcp-registry",
                        local_ref: localRef,
                      }),
                    ),
                  ),
                ].sort(),
              },
              agents: {
                "computer-contract-worker": {
                  label: "Computer Contract Worker",
                  description: "Executes the exact projected Computer contract.",
                  base_role: "build",
                  prompt: "Execute the exact projected Computer contract.",
                },
              },
              virtual_workflows: {},
            }),
          })
          const disabledConfig = Config.Info.parse({
            prompt_profile: { active: profileID },
            mcp: {
              [ComputerMCPBuiltin.ServerName]: {
                ...ComputerMCPBuiltin.localConfig(),
                enabled: false,
              },
            },
          })
          await expect(
            PromptProfileResolver.resolveSchedulerCapability({
              projectDirectory: project.path,
              config: disabledConfig,
            }),
          ).rejects.toMatchObject({
            name: "ComputerMCPConfigurationError",
            data: {
              message: "Configured MCP server computer is disabled.",
              reason: "disabled",
              serverName: ComputerMCPBuiltin.ServerName,
            },
          })

          const config = Config.Info.parse({
            prompt_profile: { active: profileID },
            // The builtin Computer provider is a configured declaration, the
            // same one `materializeBuiltinMcp` writes for a project that has
            // not customized it. The squad projects that declaration; it does
            // not substitute a runtime of its own.
            mcp: { [ComputerMCPBuiltin.ServerName]: ComputerMCPBuiltin.localConfig() },
          })
          const { schedulerCapability: capability, skillProjection } =
            await PromptProfileResolver.resolveSchedulerTurnProjection({
              projectDirectory: project.path,
              config,
            })
          expect(capability.defaultMcpTools.map((entry) => entry.ref)).toEqual(
            [...ComputerMCPBuiltin.ImportableToolRefs].sort(),
          )

          configureTaskIngressRunner(async () => {})
          const taskID = await EngineService.createTask(
            {
              requestID: "computer-harness-contract-task",
              request: "Project the exact Computer tools through the Expert Squad harness",
              productPillar: "work",
              model: "firmware/gpt-5",
              promptProfile: profileID,
              expectedPackageDigest: capability.packageRevision.packageDigest,
            },
            { actor: "user" },
          )

          const harness = PromptProfileResolver.schedulerHarnessGrants({
            taskID,
            capability,
            projectedToolIDs: capability.builtInToolIDs.filter((toolID) => toolID !== "capability_search"),
          })
          expect(harness.grants.filter((grant) => grant.ref.kind === "mcp_tool").map((grant) => grant.ref)).toEqual(
            capability.defaultMcpTools
              .map((entry) => ({
                kind: "mcp_tool" as const,
                source: "project" as const,
                owner_ref: "default-mcp-registry",
                local_ref: entry.providerName,
              }))
              .sort((left, right) => left.local_ref.localeCompare(right.local_ref)),
          )

          const owner = MCP.createScopedConnectionOwner("test:computer-harness-contract")
          const catalogSessionID = (
            await Session.create({
              kind: "orchestrator",
              parentID: requireTask(taskID).session_id!,
              title: "Computer Harness contract scheduler",
            })
          ).id
          let contractInstalled = false
          try {
            const projected = Object.fromEntries(
              capability.builtInToolIDs
                .filter((toolID) => toolID !== "capability_search")
                .map((toolID) => [toolID, {}]),
            )
            expect(Object.keys(projected).sort()).toEqual(
              capability.builtInToolIDs.filter((toolID) => toolID !== "capability_search").sort(),
            )
            const initialScopedRevision = owner.catalogSnapshot().owner_revision
            SessionRuntimeContractStore.set(catalogSessionID, {
              identity: {
                identityKind: "projected-scheduler",
                sessionID: catalogSessionID,
                ...capability.identity,
                expertSquadID: capability.expertSquadID,
                packageRevision: capability.packageRevision,
                taskID,
                contractKind: "orchestrator-wake",
                installedAt: Date.now(),
              },
              skillProjection,
              harnessGrants: harness,
              projectDirectory: project.path,
              includeMcpTools: false,
              system: [],
              systemMode: "complete",
              resources: {
                mcp: owner,
                tools: createRuntimeToolOwner({
                  leaves: testRuntimeToolFactories(projected as never, "projected"),
                }),
              },
            })
            contractInstalled = true
            const taskCatalog = await RuntimeCapabilityCatalog.snapshot({
              config,
              sessionID: catalogSessionID,
              agentID: "orchestrator",
              executionToolIDs: harnessGrantedRefs(harness, "execute")
                .filter((ref) => ref.kind === "tool" || ref.kind === "mcp_tool")
                .map((ref) => ref.local_ref),
              permission: [],
            })
            expect(
              capability.defaultMcpTools.map((capabilityEntry) => {
                const exact = searchCapabilityCatalog(taskCatalog.snapshot, taskCatalog.caller, {
                  queries: [capabilityEntry.providerName],
                  kinds: ["mcp_tool"],
                  limit: 5,
                }).find((entry) => entry.ref.local_ref === capabilityEntry.providerName)
                return exact ? [exact.ref.local_ref, exact.availability] : undefined
              }),
            ).toEqual(
              capability.defaultMcpTools
                .map((entry) => [entry.providerName, "visible"])
                .sort(([left], [right]) => String(left).localeCompare(String(right))),
            )
            expect(taskCatalog.snapshot.owner_revisions[`scoped-mcp:${owner.id}`]).toBe(initialScopedRevision)
            const model = {
              id: "exact-computer-reveal-model",
              providerID: "exact-computer-reveal-provider",
              name: "Exact Computer reveal",
              limit: { context: 1_000_000, input: 900_000, output: 4_096 },
              cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
              capabilities: {
                toolcall: true,
                attachment: false,
                reasoning: false,
                temperature: true,
                input: { text: true, image: false, audio: false, video: false },
                output: { text: true, image: false, audio: false, video: false },
              },
              api: { id: "exact-computer-reveal", npm: "@ai-sdk/anthropic" },
              options: {},
            } as any
            const user = await Session.updateMessage({
              id: Identifier.ascending("message"),
              sessionID: catalogSessionID,
              role: "user",
              author: "orchestrator",
              agent: "orchestrator",
              time: { created: Date.now() },
              model: { providerID: model.providerID, modelID: model.id },
            })
            const assistant = {
              id: Identifier.ascending("message"),
              parentID: user.id,
              sessionID: catalogSessionID,
              role: "assistant" as const,
              author: "orchestrator",
              agent: "orchestrator",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: model.id,
              providerID: model.providerID,
              time: { created: Date.now() },
            }
            const processor = SessionProcessor.create({
              assistantMessage: assistant,
              sessionID: catalogSessionID,
              model,
              abort: new AbortController().signal,
            })
            const revealedProviderName = capability.defaultMcpTools[0]!.providerName
            const revealed = await resolveTestCapabilityTools({
              config,
              model,
              session: await Session.get(catalogSessionID),
              assistant,
              processor,
              agent: sessionRuntimeFromNativeAgent(await HostAgentRegistry.get("orchestrator", { config })),
              agentID: "orchestrator",
              messages: await Session.messages({ sessionID: catalogSessionID }),
              activeLocalRefs: [revealedProviderName],
            })
            expect(Object.keys(revealed.tools).sort()).toEqual(["capability_search", revealedProviderName].sort())
            const scopedCatalog = owner.catalogSnapshot()
            expect(scopedCatalog.owner_revision).toMatch(/^[a-f0-9]{64}$/)
            expect(
              scopedCatalog.entries.map((entry) => [entry.server_id, entry.connection_identity, entry.status]),
            ).toEqual(
              [[revealedProviderName, "default/mcp/computer", { status: "connected" }]],
            )
            expect(scopedCatalog.entries.every((entry) => /^[a-f0-9]{64}$/.test(entry.config_digest))).toBe(true)
            expect(typeof revealed.tools[revealedProviderName]?.execute).toBe("function")
            await owner.close()
            expect(() => owner.catalogSnapshot()).toThrow(
              expect.objectContaining<Partial<MCP.ScopedConnectionOwnerClosedError>>({
                name: "ScopedConnectionOwnerClosedError",
                owner_id: owner.id,
              }),
            )
            await expect(
              RuntimeCapabilityCatalog.snapshot({
                config,
                sessionID: catalogSessionID,
                agentID: "orchestrator",
                executionToolIDs: Object.keys(projected),
                permission: [],
              }),
            ).rejects.toMatchObject({
              name: "CapabilityOwnerUnavailableError",
              ownerRef: "scoped-mcp:orchestrator",
            })
            await SessionRuntimeContractStore.dispose(catalogSessionID)
            contractInstalled = false
          } finally {
            if (contractInstalled) await SessionRuntimeContractStore.dispose(catalogSessionID)
            else await owner.close()
          }
        },
      })
    },
  )
})

describe("embedded CUA Driver contract", () => {
  test("packages the pinned CUA SDK and exact native libraries for Windows and macOS", () => {
    expect(artifactRuntimeNodeModuleNames({ os: "win32", arch: "x64" })).toEqual(
      expect.arrayContaining(["@trycua/cua-driver", "@trycua/cua-driver-win32-x64-msvc", "@ubjs/node-win32-x64-msvc", "koffi", "@koromix/koffi-win32-x64"]),
    )
    expect(artifactRuntimeNodeModuleNames({ os: "darwin", arch: "arm64" })).toEqual(
      expect.arrayContaining(["@trycua/cua-driver", "@trycua/cua-driver-darwin-arm64", "@ubjs/node-darwin-arm64"]),
    )
  })

  test("maps one native desktop session and every Computer action through the typed SDK", async () => {
    const calls: Array<{ operation: string; input: unknown }> = []
    const ok = (operation: string, input: unknown): ToolResult => {
      calls.push({ operation, input })
      return { text: "ok", images: [], isError: false, degraded: false, rawJson: "{}" }
    }
    const driver = {
      isAvailable: () => true,
      metadata: async () => ({
        driverVersion: "0.12.2",
        contractVersion: "0.2.0",
        toolsListSchemaVersion: "1",
        capabilityVersion: "1",
        mcpProtocolVersion: "2025-06-18",
        pid: 42,
        embedded: true,
      }),
      startSession: async (input: unknown) => {
        calls.push({ operation: "startSession", input })
        return {
          active: true,
          revived: false,
          state: {
            session: (input as { session: string }).session,
            captureScope: 2,
            effectiveScope: 1,
            desktopUnlocked: true,
          },
        }
      },
      getDesktopState: async (input: unknown) => {
        calls.push({ operation: "getDesktopState", input })
        return {
          text: "desktop screenshot",
          images: [{ mimeType: "image/png", dataBase64: pngBase64(12, 9) }],
          structuredJson: JSON.stringify({
            display: "primary",
            platform: "windows",
            screen_width: 12,
            screen_height: 9,
            screenshot_width: 12,
            screenshot_height: 9,
            screenshot_mime_type: "image/png",
          }),
          isError: false,
          degraded: false,
          rawJson: "{}",
        }
      },
      click: async (input: unknown) => ok("click", input),
      typeText: async (input: unknown) => ok("typeText", input),
      pressKey: async (input: unknown) => ok("pressKey", input),
      hotkey: async (input: unknown) => ok("hotkey", input),
      scroll: async (input: unknown) => ok("scroll", input),
      drag: async (input: unknown) => ok("drag", input),
      endSession: async (input: unknown) => {
        calls.push({ operation: "endSession", input })
        return { session: (input as { session: string }).session, active: false }
      },
    } as unknown as CuaDriverLike
    const backend = new CuaComputerBackend(driver)
    const created = await backend.create()
    expect(created).toMatchObject({ displayId: "primary", driverVersion: "0.12.2" })
    expect(await backend.observe(created)).toMatchObject({
      computerId: created.computerId,
      displayId: "primary",
    })
    expect(await backend.act({ kind: "click", ...created, x: 2, y: 3, button: "left" })).toMatchObject({
      accepted: true,
    })
    expect(await backend.act({ kind: "type_text", ...created, text: "OpenCorvus" })).toMatchObject({ accepted: true })
    expect(await backend.act({ kind: "keypress", ...created, keys: ["ENTER"] })).toMatchObject({ accepted: true })
    expect(await backend.act({ kind: "keypress", ...created, keys: ["CTRL", "L"] })).toMatchObject({ accepted: true })
    expect(await backend.act({ kind: "scroll", ...created, x: 5, y: 6, direction: "down", amount: 3 })).toMatchObject({
      accepted: true,
    })
    expect(
      await backend.act({ kind: "drag", ...created, from: { x: 1, y: 2 }, to: { x: 8, y: 7 }, durationMs: 500 }),
    ).toMatchObject({ accepted: true })
    expect(await backend.destroy({ computerId: created.computerId })).toEqual({ destroyed: true })
    expect(calls.map((call) => call.operation)).toEqual([
      "startSession",
      "getDesktopState",
      "getDesktopState",
      "click",
      "typeText",
      "pressKey",
      "hotkey",
      "scroll",
      "drag",
      "endSession",
    ])
  })
})
