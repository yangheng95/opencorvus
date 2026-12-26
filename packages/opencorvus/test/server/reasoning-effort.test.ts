import { afterEach, expect, test } from "bun:test"
import { rm } from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { EffectiveConfig } from "@/config/effective"
import { Global } from "@/global"
import { configuredProjectedWorkerVariant } from "@/agent/model"
import { TestHooks as TaskControl, waitForIngressDeliveryHooksForTest } from "@/engine/task-root-ingress-delivery"
import { TaskCreationCommitTestHooks } from "@/task-api/creation"
import { Identifier } from "@/id/id"
import { requireTask } from "@/engine/store"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { controlledProviderDefinition, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { copyFixtureGit } from "../fixture/fixture"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

// Stop at the durable admission boundary in the actual owning project, including global allocations.
const runners: Disposable[] = []
const globalConfigFile = path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)
function isolateTaskExecution() {
  return TaskCreationCommitTestHooks.installBeforeAcceptedReconciliation(() => {
    runners.push(TaskControl.replaceTaskIngressRunner({ runner: async () => ({}) }))
  })
}

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await waitForIngressDeliveryHooksForTest()
  for (const runner of runners.splice(0).reverse()) runner[Symbol.dispose]()
  await rm(globalConfigFile, { force: true })
  Config.global.reset()
  await resetMemoryDatabase()
}, 30_000)

const model = "effort/reasoner"
const plain = "effort/plain"
function settings(url: string) {
  const provider = controlledProviderDefinition("reasoner", url)
  provider.models!.plain = { ...provider.models!.reasoner! }
  Object.assign(provider.models!.reasoner!, {
    reasoning: true, variants: { low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" } },
  })
  return { model, enabled_providers: ["effort"], provider: { effort: provider }, prompt_profile: { active: "base" } }
}

async function request(path: string, body: unknown, directory?: string, method = "POST") {
  const response = await Server.App().request(path, {
    method,
    headers: { "content-type": "application/json", ...(directory ? { "x-opencorvus-directory": directory } : {}) },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() as Record<string, unknown> }
}

test("turn binding freezes role and top-level choices while retaining live generation settings", () => {
  const bind = EffectiveConfig.bindTurnModelSelection(Config.Info.parse({
    model, variant: "high", agent: { chat: { model, variant: "low" } },
  }))
  const config = bind(Config.Info.parse({
    model: plain, variant: "low", agent: { chat: { model: plain, variant: "high", temperature: 0.25 } },
  }))
  expect(config).toMatchObject({ model, variant: "high", agent: { chat: { model, variant: "low", temperature: 0.25 } } })
})

test("streaming turns honor request, role and root selections through the physical provider", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({
        ...settings(provider.apiURL), variant: "low", agent: { chat: { variant: "high" } },
        command: { review: { template: "Review the file.", agent: "chat" } },
      })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review" })
      const run = (variant?: string) => SessionPrompt.command({ sessionID, command: "review", arguments: "", variant })
      try {
        await expect(run("unknown")).rejects.toMatchObject({ name: "ConfigCandidateValidationError" })
        await expect(SessionWake.wakeWithReceipt({
          sessionID, prompt: "Review", author: "user", agent: "chat", variant: "unknown",
          reason: { source: "scheduler.automation", jobID: "review", jobName: "Review", fireID: "fire", scope: "session", recurrence: null },
        })).rejects.toMatchObject({ name: "ConfigCandidateValidationError" })
        await run()
        await Session.mergeConfigOverlay({ sessionID, patch: { variant: "low" } })
        await run()
        const config = await EffectiveConfig.effective({ sessionID })
        expect(configuredProjectedWorkerVariant(config, { expertSquadID: "base", agentID: "reviewer", baseRole: "explore" })).toBe("low")
        await Session.mergeConfigOverlay({ sessionID, patch: { agent: { chat: { variant: "high" } } } })
        await run()
        await run("low")
      } finally {
        await SessionPromptState.release(sessionID, directory)
      }
      expect(provider.promptRequests().map(({ body }) => {
        const { model, stream, reasoning_effort } = body as Record<string, unknown>
        return { model, stream, reasoning_effort }
      })).toEqual(["high", "low", "high", "low"].map(reasoning_effort => ({ model: "reasoner", stream: true, reasoning_effort })))
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("conversation creation, validation, model switches and replay use the selected variant", async () => {
  await using project = await memoryDirectory()
  await copyFixtureGit(project.path, "unborn")
  await Config.updateGlobalPatch(settings("http://127.0.0.1:1/v1"))
  for (const path of ["/global/chat", "/global/work", "/coding/chat/session", "/coding/work/session"]) {
    const directory = path.startsWith("/global") ? undefined : project.path
    const input = { requestID: "chosen", model, variant: "high" }
    const created = await request(path, input, directory)
    expect(created).toMatchObject({ status: 201, body: { session: { metadata: { configOverlay: { model, variant: "high" } } } } })
    const { id, directory: owner } = created.body.session as Session.Info
    expect((await request(path, input, directory)).body.session).toMatchObject({ id })
    expect((await request(path, { ...input, variant: "low" }, directory)).status).toBe(409)
    expect(await request(`/session/${id}/message`, {
      messageID: Identifier.ascending("message"), variant: "bogus", parts: [{ type: "text", text: "Review" }],
    }, owner)).toMatchObject({
      status: 400, body: { name: "ConfigCandidateValidationError", data: {
        message: 'prompt.variant: Variant "bogus" is not available for effort/reasoner',
      } },
    })
    const patch = (body: unknown) => request(`/session/${id}/config`, body, owner, "PATCH")
    expect(await patch({ variant: "bogus" })).toMatchObject({
      status: 400, body: { name: "ConfigCandidateValidationError", data: {
        message: 'configOverlay.variant: Variant "bogus" is not available for effort/reasoner',
      } },
    })
    expect(await patch({ model: plain })).toMatchObject({ status: 200, body: { config: { model: plain } } })
    expect((await Session.get(id)).metadata?.configOverlay).toEqual({
      ...(directory ? {} : { prompt_profile: { active: "base" } }), model: plain,
    })
  }
  const invalid = { model, variant: "unsupported" }
  expect(await request("/global/chat", invalid)).toMatchObject({ status: 400, body: { name: "ConfigCandidateValidationError" } })
  expect(await request("/coding/work/session", invalid, project.path)).toMatchObject({
    status: 400, body: { name: "ConfigCandidateValidationError" },
  })
  const patch = (body: unknown) => request("/config", body, project.path, "PATCH")
  expect((await patch({ model, variant: "high" })).status).toBe(200)
  expect(await patch({ variant: "unknown" })).toMatchObject({
    status: 400, body: { success: false, data: { message: 'config.variant: Variant "unknown" is not available for effort/reasoner' } },
  })
  expect((await patch({ model: plain })).status).toBe(200)
  const config = await Instance.provide({ directory: project.path, fn: () => Config.get() })
  expect({ model: config.model, variant: config.variant ?? "default" }).toEqual({ model: plain, variant: "default" })
}, 120_000)

test("Mission wake, dispatch and Task messages bind the accepted variant and clear stale values", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  await copyFixtureGit(directory, "unborn")
  await Config.updateGlobalPatch(settings("http://127.0.0.1:1/v1"))
  using loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => {})
  const post = (path: string, body: unknown) => request(path, body, directory)
  const draft = await post("/mission/draft", {
    title: "Review", request: "Read the report.", productPillar: "work", expertSquadIDs: ["base"],
  })
  expect(draft).toMatchObject({ status: 200 })
  const { missionID, sessionID } = draft.body as { missionID: string; sessionID: string }
  expect(await post(`/mission/${missionID}/dispatch`, { model, variant: "high" })).toMatchObject({ status: 200 })
  expect((await Session.get(sessionID)).metadata?.configOverlay).toMatchObject({ model, variant: "high" })
  expect(await post(`/session/${sessionID}/inbox`, {
    requestID: "invalid-mission", variant: "invalid", wakeup: false, parts: [{ type: "text", text: "Check" }],
  })).toMatchObject({ status: 400, body: { name: "ConfigCandidateValidationError" } })
  const wake = (selection: object) => post("/mission/wake", {
    missionID, productPillar: "work", text: "Summarize it.", ...selection,
  })
  expect((await wake({ variant: "low" })).status).toBe(200)
  expect((await wake({ variant: "invalid" })).status).toBe(400)
  expect((await wake({ variant: null })).status).toBe(200)
  expect((await wake({ variant: "low" })).status).toBe(200)
  expect((await wake({ model: plain })).status).toBe(200)
  expect((await Session.get(sessionID)).metadata?.configOverlay).toEqual({ model: plain })
  expect((await Session.messages({ sessionID })).map(({ info }) => info.variant ?? "default")).toEqual(["high", "low", "default", "low", "default"])
  await Instance.provide({ directory, fn: async () => {
    using ingress = isolateTaskExecution()
    const create = { requestID: "review", productPillar: "code", request: "Review", promptProfile: "base", model, variant: "high" }
    expect((await post("/task", { ...create, variant: "invalid" })).status).toBe(400)
    const task = await post("/task", create)
    expect(task).toMatchObject({ status: 202 })
    const taskID = task.body.task_id as string
    expect((await post("/task", { ...create, variant: "low" })).status).toBe(409)
    const root = requireTask(taskID).session_id!
    expect((await Session.get(root)).metadata?.configOverlay).toMatchObject({ model, variant: "high" })
    const message = (selection: object) => post(`/task/${taskID}/message`, { text: "Continue", source: "panel", ...selection })
    expect(await message({ variant: "invalid" })).toMatchObject({ status: 400, body: { name: "ConfigCandidateValidationError" } })
    expect(await message({ variant: "low" })).toMatchObject({ status: 202, body: { user_message: { info: { variant: "low" } } } })
    expect((await message({ model: plain })).status).toBe(202)
    expect((await Session.get(root)).metadata?.configOverlay).toEqual({ model: plain, prompt_profile: { active: "base" } })
  } })
}, 120_000)

test("global start, inbox and allocation preserve the selected variant on retry", async () => {
  await Config.updateGlobalPatch(settings("http://127.0.0.1:1/v1"))
  using loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => {})
  const start = { requestID: "start-review", text: "Start a review.", model, variant: "low" }
  const created = await request("/global/chat/start", start)
  expect(created).toMatchObject({ status: 202, body: { session: { metadata: { configOverlay: { model, variant: "low" } } } } })
  const { id, directory } = created.body.session as Session.Info
  expect((await Session.messages({ sessionID: id }))[0]?.info).toMatchObject({ role: "user", variant: "low" })
  expect((await request("/global/chat/start", start)).body.messageID).toBe(created.body.messageID)
  expect((await request("/global/chat/start", { ...start, variant: "high" })).status).toBe(409)
  const queued = {
    requestID: "queue-review", wakeup: false, lane: "next_turn", model: { providerID: "effort", modelID: "reasoner" },
    variant: "high", parts: [{ type: "text", text: "Check the results." }],
  }
  const enqueue = (body: unknown) => request(`/session/${id}/inbox`, body, directory)
  expect(await enqueue({ ...queued, variant: "   " })).toMatchObject({ status: 400 })
  expect(await enqueue({ ...queued, variant: "invalid" })).toMatchObject({
    status: 400, body: { name: "ConfigCandidateValidationError" },
  })
  expect(await enqueue({ ...queued, variant: " high " })).toMatchObject({ status: 200, body: { item: { variant: "high" } } })
  expect(await enqueue(queued)).toMatchObject({ status: 200, body: { deduplicated: true, item: { variant: "high" } } })
  expect(await enqueue({ ...queued, variant: "low" })).toMatchObject({ status: 409, body: { name: "SessionInboxRequestConflictError" } })
  using ingress = isolateTaskExecution()
  const task = { requestID: "global-review", request: "Review", productPillar: "code", promptProfile: "base", model, variant: "high" }
  const accepted = await request("/global/tasks", task)
  expect(accepted).toMatchObject({ status: 202 })
  const root = requireTask(accepted.body.task_id as string).session_id!
  expect((await Session.get(root)).metadata?.configOverlay).toMatchObject({ model, variant: "high" })
  expect((await request("/global/tasks", task)).body.task_id).toBe(accepted.body.task_id)
  expect((await request("/global/tasks", { ...task, variant: "low" })).status).toBe(409)
}, 120_000)

test("authored role, template and projected worker variants resolve against their own model", async () => {
  const pair = { model: plain, variant: "high" }
  const config = settings("http://127.0.0.1:9/v1")
  for (const [root, selection] of [
    ["agent.chat", { agent: { chat: pair } }],
    ["runtime_templates.build", { runtime_templates: { build: pair } }],
    ["expert_squads.base.agents.reviewer.runtime", { expert_squads: { base: { agents: { reviewer: { runtime: pair } } } } }],
  ] as const) {
    const candidate = Config.Info.parse({ ...config, ...selection })
    await expect(validateConfigModelReferences(candidate, "config", "global")).rejects.toMatchObject({
      name: "ConfigCandidateValidationError",
      data: { message: `config.${root}.variant: Variant "high" is not available for effort/plain` },
    })
  }
})
