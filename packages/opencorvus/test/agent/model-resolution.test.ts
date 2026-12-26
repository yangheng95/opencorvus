import { afterEach, expect, spyOn, test } from "bun:test"
import { resolveAgentModel, resolveAgentModelRef, resolveProjectedWorkerModel, resolveProjectedWorkerModelRef } from "@/agent/model"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import * as SessionOwnership from "@/session/ownership-reader"
import { Database } from "@/storage/db"
import { Session } from "@/session"
import { materializeUserMessage, persistMaterializedUserMessage, prepareUserMessage } from "@/session/prompt/parts"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionShell } from "@/session/shell-exec"
import { controlledProviderDefinition, startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const identity = { expertSquadID: "base", agentID: "reviewer", baseRole: "explore" } as const
const initial = { providerID: "catalog-first", modelID: "original" }
const revised = { providerID: "catalog-next", modelID: "updated" }
const localAPI = "http://127.0.0.1:1/v1"

test.each(["a projected worker", "a fixed role", "a prepared input"] as const)("%s loads its selected model from the configuration it read", async role => {
  await using project = await memoryDirectory()
  await writeControlledProject(project.path, initial, localAPI)
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Model selection" })
    const opts = { sessionID: session.id }
    const provide = Instance.provideProjectIdentity
    using changes = spyOn(Instance, "provideProjectIdentity").mockImplementationOnce(async input => {
      const previous = await provide(input)
      expect(input.directory).toBe(Instance.project.worktree)
      expect(previous).toMatchObject({ model: "catalog-first/original" })
      await Config.updateProjectPatch({
        model: "catalog-next/updated", small_model: "catalog-next/updated",
        enabled_providers: [revised.providerID],
        provider: { [revised.providerID]: controlledProviderDefinition(revised.modelID, localAPI) },
      })
      return previous
    })
    if (role === "a prepared input") {
      const choices: Array<[string | undefined, typeof initial]> = []
      for (const text of ["First question", "Next question"]) {
        const input = {
          ...opts, author: "user", agent: "coding", parts: [{ type: "text" as const, text }],
        }
        const prepared = await prepareUserMessage(input)
        await persistMaterializedUserMessage(await materializeUserMessage(input, { prepared }))
        choices.push([prepared.config.model, prepared.model])
      }
      Database.close()
      const history = await Session.messages(opts)
      expect({ choices, delivered: history.map(({ info }) => info.role === "user" && info.model) }).toEqual({
        choices: [["catalog-first/original", initial], ["catalog-next/updated", revised]],
        delivered: [initial, revised],
      })
      return
    }
    const load = () => role === "a fixed role"
      ? resolveAgentModel("coding", opts)
      : resolveProjectedWorkerModel(identity, opts)
    const first = await load()
    const next = await load()
    expect([first, next].map(model => ({ providerID: model.providerID, modelID: model.id }))).toEqual([initial, revised])
    const ref = role === "a fixed role"
      ? await resolveAgentModelRef("coding", opts)
      : await resolveProjectedWorkerModelRef(identity, opts)
    expect(ref).toEqual(revised)
  } })
}, 90_000)

test.each(["command", "shell"] as const)("%s keeps the model from role selection through admission", async surface => {
  await using project = await memoryDirectory()
  const directory = project.path
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(directory, initial, provider.apiURL)
    await Instance.provide({ directory, fn: async () => {
      const config = controlledProviderDefinition(initial.modelID, provider.apiURL)
      const next = { ...initial, modelID: "revised" }
      Object.assign(config.models![initial.modelID]!, {
        reasoning: true, variants: { review: { reasoningEffort: "high" }, brief: { reasoningEffort: "low" } },
      })
      config.models![next.modelID] = { ...config.models![initial.modelID]! }
      await Config.updateProjectPatch({
        agent: { chat: { model: initial.providerID + "/" + initial.modelID, variant: "review" } },
        provider: { [initial.providerID]: config },
        command: { review: { template: "Review the current changes.", agent: "chat" } },
      })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Model change during preparation" })
      let changed = false
      const switchModel = async () => {
        if (changed) return
        changed = true
        await Session.mergeConfigOverlay({
          sessionID, patch: { agent: { chat: { model: next.providerID + "/" + next.modelID, variant: "brief" } } },
        })
      }
      if (surface === "shell") {
        SessionShell.TestHooks.afterPromptOwnerAcquired = switchModel
        try {
          for (let turn = 0; turn < 2; turn++) {
            const result = await SessionShell.shell({ sessionID, agent: "chat", command: "exit 0" })
            expect(result.parts[0]).toMatchObject({ type: "tool", state: { status: "completed", metadata: { exit: 0 } } })
          }
        } finally {
          SessionShell.TestHooks.afterPromptOwnerAcquired = undefined
        }
      } else {
        const get = PrimaryAssistantRegistry.get
        using selection = spyOn(PrimaryAssistantRegistry, "get").mockImplementation(async (...args) => {
          const role = await get(...args)
          if (args[0] === "chat") await switchModel()
          return role
        })
        try {
          for (let turn = 0; turn < 2; turn++) {
            await SessionPrompt.command({ sessionID, command: "review", arguments: "" })
          }
        } finally {
          await SessionPromptState.release(sessionID, directory)
        }
        const requests = provider.promptRequests().map(({ body }) => {
          const { model, stream, reasoning_effort } = body as { model: string; stream: boolean; reasoning_effort?: string }
          return { model, stream, reasoning_effort }
        })
        expect(requests).toEqual([
          { model: initial.modelID, stream: true, reasoning_effort: "high" },
          { model: next.modelID, stream: true, reasoning_effort: "low" },
        ])
      }
      Database.close()
      const history = await Session.messages({ sessionID })
      if (surface === "command") {
        expect(history.map(({ info }) => info.variant)).toEqual(["review", "review", "brief", "brief"])
      }
      expect(history.map(({ info }) => [info.role, info.role === "user" ? info.model.modelID : info.modelID])).toEqual([
        ["user", initial.modelID], ["assistant", initial.modelID],
        ["user", next.modelID], ["assistant", next.modelID],
      ])
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("projected selection honors explicit, per-agent, template and project models", async () => {
  await using project = await memoryDirectory()
  await writeControlledProject(project.path, initial, localAPI)
  await Instance.provide({ directory: project.path, fn: async () => {
    const models = ["manual", "review", "template"].map(id => controlledProviderDefinition(id, localAPI).models)
    await Config.updateProjectPatch({
      provider: { [initial.providerID]: { models: Object.assign({}, ...models) } },
    })
    const parent = await Session.create({ kind: "assistant", metadata: { configOverlay: {
      expert_squads: { base: { agents: { reviewer: { runtime: { model: "catalog-first/review" } } } } },
      runtime_templates: { explore: { model: "catalog-first/template" } },
    } } })
    const child = await Session.create({ kind: "assistant", parentID: parent.id })
    const opts = { sessionID: child.id }
    const explicit = { providerID: initial.providerID, modelID: "manual" }
    const results = await Promise.all([
      resolveProjectedWorkerModel(identity, { ...opts, explicitModel: explicit }),
      resolveProjectedWorkerModel(identity, opts),
      resolveProjectedWorkerModel({ ...identity, agentID: "another" }, opts),
      resolveProjectedWorkerModel({ ...identity, agentID: "another", baseRole: "build" }, opts),
    ])
    expect(results.map(model => model.id)).toEqual(["manual", "review", "template", "original"])
    expect(await resolveProjectedWorkerModelRef(identity, { ...opts, explicitModel: explicit })).toEqual(explicit)
  } })
}, 60_000)

test("a worker without a configured model reports its exact role", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await expect(resolveProjectedWorkerModel(identity)).rejects.toMatchObject({
      name: "MissingModelConfigError",
      data: { agent: "reviewer", message: expect.stringContaining("base/reviewer") },
    })
  } })
}, 60_000)

test("fixed model selection reads the descendant chain once and preserves layer priority", async () => {
  await using project = await memoryDirectory()
  await writeControlledProject(project.path, initial, localAPI)
  await Instance.provide({ directory: project.path, fn: async () => {
    const catalog = ["project-role", "session", "session-role"].map(id => controlledProviderDefinition(id, localAPI).models)
    await Config.updateProjectPatch({
      provider: { [initial.providerID]: { models: Object.assign({}, ...catalog) } },
      agent: { coding: { model: "catalog-first/project-role" } },
    })
    const parent = await Session.create({ kind: "assistant" })
    const child = await Session.create({ kind: "assistant", parentID: parent.id })
    const opts = { sessionID: child.id }
    {
      using roots = spyOn(SessionOwnership, "getRoot")
      using projects = spyOn(Instance, "provideProjectIdentity")
      const model = await resolveAgentModel("coding", opts)
      expect({
        selected: model.id,
        leaves: roots.mock.calls.map(([id]) => id),
        owners: await Promise.all(roots.mock.results.map(async result => {
          const owner = await result.value as Awaited<ReturnType<typeof SessionOwnership.getRoot>>
          return owner.id
        })),
        projects: projects.mock.calls.map(([input]) => input.directory),
      }).toEqual({
        selected: "project-role", leaves: [child.id], owners: [parent.id], projects: [Instance.project.worktree],
      })
    }
    expect(await resolveAgentModelRef("chat", opts)).toEqual(initial)
    await Session.mergeMetadata({ sessionID: parent.id, patch: {
      configOverlay: { model: "catalog-first/session", agent: { chat: { model: "catalog-first/session-role" } } },
    } })
    const models = await Promise.all([
      resolveAgentModel("coding", opts),
      resolveAgentModel("chat", opts),
      resolveAgentModel("chat", { ...opts, explicitModel: initial }),
    ])
    expect(models.map(model => model.id)).toEqual(["session", "session-role", "original"])
    expect(await resolveAgentModelRef("coding", opts)).toEqual({ providerID: initial.providerID, modelID: "session" })
  } })
}, 60_000)
