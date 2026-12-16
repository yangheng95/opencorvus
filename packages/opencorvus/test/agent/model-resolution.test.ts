import { afterEach, expect, spyOn, test } from "bun:test"
import { resolveProjectedWorkerModel, resolveProjectedWorkerModelRef } from "@/agent/model"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { controlledProviderDefinition, writeControlledProject } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const identity = { expertSquadID: "base", agentID: "reviewer", baseRole: "explore" } as const
const initial = { providerID: "catalog-first", modelID: "original" }
const revised = { providerID: "catalog-next", modelID: "updated" }
const localAPI = "http://127.0.0.1:1/v1"

test("a projected worker loads its selected model from the configuration it read", async () => {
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
    const first = await resolveProjectedWorkerModel(identity, opts)
    const next = await resolveProjectedWorkerModel(identity, opts)
    expect([first, next].map(model => ({ providerID: model.providerID, modelID: model.id }))).toEqual([initial, revised])
    expect(await resolveProjectedWorkerModelRef(identity, opts)).toEqual(revised)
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
