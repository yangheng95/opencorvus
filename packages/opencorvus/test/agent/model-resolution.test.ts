import { afterEach, expect, spyOn, test } from "bun:test"
import { resolveAgentModel, resolveAgentModelRef, resolveProjectedWorkerModel, resolveProjectedWorkerModelRef } from "@/agent/model"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Database } from "@/storage/db"
import { Session } from "@/session"
import { materializeUserMessage, persistMaterializedUserMessage, prepareUserMessage } from "@/session/prompt/parts"
import { controlledProviderDefinition, writeControlledProject } from "../fixture/controlled-streaming-provider"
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
    const get = Config.get
    let updated = false
    using changes = spyOn(Config, "get").mockImplementation(async () => {
      const previous = await get()
      if (!updated) {
        updated = true
        await Config.updateProjectPatch({
          model: "catalog-next/updated", small_model: "catalog-next/updated",
          enabled_providers: [revised.providerID],
          provider: { [revised.providerID]: controlledProviderDefinition(revised.modelID, localAPI) },
        })
      }
      return previous
    })
    if (role === "a prepared input") {
      const choices = []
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
      using leaf = spyOn(Session, "get")
      using ancestors = spyOn(Session, "getInProject")
      using base = spyOn(Config, "get")
      const lookup = Provider.getModel
      let reads = 0
      using catalog = spyOn(Provider, "getModel").mockImplementation((...args) => {
        reads = base.mock.calls.length
        return lookup(...args)
      })
      const model = await resolveAgentModel("coding", opts)
      expect({
        selected: model.id, leaf: leaf.mock.calls.map(([id]) => id),
        parents: ancestors.mock.calls.map(([input]) => input.sessionID), reads,
      }).toEqual({ selected: "project-role", leaf: [child.id], parents: [parent.id], reads: 1 })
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
