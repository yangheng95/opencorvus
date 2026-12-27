import { afterEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { Hono } from "hono"
import { generateSpecs } from "hono-openapi"
import { buildPublishPackageJson } from "../../plugin/script/publish-package"
import { capturePersistedBrowserPreviewTarget } from "@/browser-preview/capture"
import { persistBrowserPreviewTarget } from "@/browser-preview/persist.targets"
import { Bus } from "@/bus"
import { createRightSidebarConversationSession } from "@/chat/session"
import { formatDbQueryOutput } from "@/cli/cmd/db"
import { patchEngineArtifact } from "@/engine/artifact"
import { Identifier } from "@/id/id"
import { createMissionDraft } from "@/mission/session"
import { ProductPillarSchema } from "@/mission/schema"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { acceptOccurrence } from "@/scheduler/event-acceptance"
import { create as createEventJob } from "@/scheduler/event-definitions"
import { EventJobTable, EventOccurrenceTable } from "@/scheduler/event.sql"
import { MissionRoutes } from "@/server/routes/mission"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionControl } from "@/session/control"
import { collectHabitGuardEvidence } from "@/session/habit-guard"
import { SessionLoop } from "@/session/loop"
import { settledSummaryForControl } from "@/session/loop-compaction-control"
import { Message } from "@/session/message"
import { createStagedCalls } from "@/session/processor-tool-batch"
import { createProcessorToolState } from "@/session/processor-tool-state"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { parseStrictExpirationTimestamp } from "@/skill/definition"
import { Discovery } from "@/skill/discovery"
import { skillDisabledReason } from "@/skill/eligibility"
import { Skill } from "@/skill/skill"
import { Database, eq } from "@/storage/db"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { toolSchemaModel } from "./fixture/tool-schema-model"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function withProject(run: (directory: string) => Promise<void>) {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: () => run(project.path) })
}

async function user(sessionID: string) {
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
    time: { created: Date.now() }, model: { providerID: "openai", modelID: "test" },
  })
  if (input.role !== "user") throw new Error("Expected a user input")
  return input
}

async function assistant(source: Message.User) {
  const message = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: source.sessionID, role: "assistant", author: "chat",
    parentID: source.id, acceptedInputMessageIDs: [source.id], time: { created: Date.now() },
    ...source.model, agent: "chat", path: { cwd: Instance.directory, root: Instance.directory }, cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  if (message.role !== "assistant") throw new Error("Expected an assistant reply")
  return message
}

test("CC-01 an all-draft first page and a healthy second page commit one immutable occurrence", () =>
  withProject(async () => {
    const draft = await createMissionDraft({
      title: "Draft", request: "Pending dispatch", productPillar: ProductPillarSchema.options[0]!,
      resolveExpertSquadIDs: async () => ["coding"],
    })
    const type = "custom.round22.page"
    const projectId = Instance.project.id
    const rows = Array.from({ length: 64 }, () => {
      const id = Identifier.ascending("event_job")
      return {
        id, definition_id: id, revision: 1, project_id: projectId, session_id: draft.id,
        name: id, event_type: type, match_json: {}, prompt: "draft", enabled: true,
        one_shot: false, cooldown_ms: 0, time_created: Date.now(),
      }
    })
    Database.use(db => db.insert(EventJobTable).values(rows).run())
    const healthy = await Session.create({ kind: "assistant", title: "Healthy" })
    const job = await createEventJob({ projectId, sessionId: healthy.id, name: "Healthy", eventType: type, prompt: "run" })
    const event = { type, occurrenceID: Identifier.ascending("call"), properties: {} }
    let pages = 0
    const accepted = acceptOccurrence(event, () => { pages++ })
    expect(pages).toBe(2)
    expect(accepted.fires.map(fire => fire.definition_id)).toEqual([job.id])
    expect(acceptOccurrence(event, () => {}).replayed).toBe(true)
    expect(Database.use(db => db.select({ id: EventOccurrenceTable.id }).from(EventOccurrenceTable)
      .where(eq(EventOccurrenceTable.id, event.occurrenceID)).all())).toEqual([{ id: event.occurrenceID }])
  }))

test("CC-03 foreground abort admits the bound input during preparation", () =>
  withProject(async directory => {
    const session = await createRightSidebarConversationSession("chat")
    const source = await user(session.id)
    const owner = SessionPromptState.start(session.id, directory)
    if (!owner) throw new Error("Expected prompt ownership")
    try {
      SessionPromptState.beginExecutionOccurrence(session.id, source.id, owner)
      let finished: Promise<boolean> | undefined
      owner.addEventListener("abort", () => {
        finished = SessionPromptState.finish(session.id, owner, directory, owner.reason)
      }, { once: true })
      const response = await runOutsideInstanceContext(() =>
        Server.App().request(`/coding/chat/session/${session.id}/abort`, {
          method: "POST", headers: { "x-opencorvus-directory": directory, "Content-Type": "application/json" },
          body: JSON.stringify({ stopKind: "foreground", expectedInputMessageID: source.id }),
        }))
      expect([response.status, await response.json()]).toEqual([200, true])
      await finished
      expect(owner.aborted).toBe(true)
    } finally {
      await SessionPromptState.finish(session.id, owner, directory)
    }
  }))

test("CC-04 physical owner release settles preparation before the first status publication", () =>
  withProject(async directory => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Release" })
    const { id: inputMessageID } = await user(sessionID)
    const owner = SessionPromptState.start(sessionID, directory)
    if (!owner) throw new Error("Expected prompt ownership")
    SessionPromptState.beginExecutionOccurrence(sessionID, inputMessageID, owner)
    expect(SessionStatus.getExecution(sessionID, inputMessageID)).toEqual({ type: "streaming" })
    const waiting = SessionStatus.waitForExecutionSettlement({ sessionID, inputMessageID, owner })
    await SessionPromptState.finish(sessionID, owner, directory)
    await waiting
    expect(SessionStatus.getExecution(sessionID, inputMessageID)).toEqual({ type: "idle" })
  }))

test("CC-06 failed durable promotion retires the exact published draft", () =>
  withProject(async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Draft" })
    const assistantMessage = await assistant(await user(sessionID))
    const input = { sessionID, assistantMessage, model: toolSchemaModel("test"), abort: new AbortController().signal }
    const tools = createProcessorToolState(input)
    const staged = createStagedCalls(input, tools)
    const draft: Message.ToolPart = {
      id: Identifier.ascending("part"), sessionID, messageID: assistantMessage.id, type: "tool",
      callID: "failed-promotion", tool: "list", state: { status: "pending", input: {}, raw: "", time: { start: Date.now() } },
    }
    const retired: string[] = []
    const unsubscribe = Bus.subscribe(Message.Event.PartRemoved, ({ properties }) => {
      if (properties.sessionID === sessionID) retired.push(properties.partID)
    })
    try {
      await tools.publishToolInputDraft(draft)
      staged.stagedCalls.set(draft.callID, { request: draft, draft })
      await expect(staged.commitStagedPhase1ToolParts(AbortSignal.abort(new Error("cancel write"))))
        .rejects.toThrow("cancel write")
      await staged.retireStagedPhase1Calls("abandoned")
      expect(retired).toEqual([draft.id])
    } finally {
      unsubscribe()
    }
  }))

test("CC-10 durable manual compaction replay preserves empty-session error identity and data", () =>
  withProject(async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Compaction" })
    const source = await user(sessionID)
    const control = await SessionCompaction.create({ sessionID, source, auto: false })
    const direct: unknown = await SessionLoop.TestHooks.executeCompactionControl({
      sessionID, control, run: leaseSignal => SessionCompaction.process({
        sessionID, parentID: source.id, auto: false, abort: new AbortController().signal, leaseSignal,
      }),
    }).catch((error: unknown) => error)
    if (!SessionCompaction.EmptySessionCompactionError.isInstance(direct)) throw direct
    expect(SessionControl.get(control.id)?.payload).toMatchObject({
      error_name: "EmptySessionCompactionError", error_reason: "empty_session",
    })
    const replay = settledSummaryForControl({ sessionID, sourceMessageID: source.id, controlID: control.id })
    await expect(replay).rejects.toBeInstanceOf(SessionCompaction.EmptySessionCompactionError)
    await expect(replay).rejects.toMatchObject({ data: direct.data })
  }))

test("CC-11 a skipped prompt outside the tool window preserves its independent batch sibling", () =>
  withProject(async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Questions" })
    const first = await assistant(await user(sessionID))
    function tool(messageID: string, name: string, input: Record<string, unknown>, output: string, metadata: Record<string, unknown>) {
      return Session.updatePart({
        id: Identifier.ascending("part"), messageID, sessionID, callID: Identifier.ascending("call"), tool: name, type: "tool",
        state: { status: "completed", title: name, input, output, metadata, time: { start: Date.now(), end: Date.now() + 1 } },
      })
    }
    await tool(first.id, "question", { questions: [{ question: "Region?" }, { question: "Budget?" }] },
      "West, standard", { status: "answered", answers: [["west"], ["standard"]] })
    await Session.updateMessage({ ...first, finish: "stop", time: { ...first.time, completed: Date.now() } })
    const source = await user(sessionID)
    const message = await assistant(source)
    await tool(message.id, "question", { questions: [{ question: " REGION? " }] },
      "Skipped", { status: "rejected", answers: null })
    for (let i = 0; i < 32; i++) await tool(message.id, "list", { path: String(i) }, "done", {})
    const evidence = collectHabitGuardEvidence({ message, source, replyText: "Summary" })
    expect(evidence.tools.length).toBe(32)
    expect(evidence.priorAnsweredQuestions).toEqual([
      { messageID: first.id, questions: ["Budget?"], answer: '"Budget?" -> ["standard"]' },
    ])
  }))

test("CC-15 capture binds the selected artifact even with a corrupt newer candidate", () =>
  withProject(async projectPath => {
    const taskID = await createEngineGitCheckpointTask({ projectPath, title: "Preview" }, prepareDirectoryTaskBinding)
    using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ready") })
    const persist = (path: string) => persistBrowserPreviewTarget({
      taskID, url: new URL(path, server.url).href,
      viewports: [{ id: "desktop", labelKey: "desktop", width: 1280, height: 720 }],
    })
    const selected = await persist("/selected")
    const newest = await persist("/newest")
    Database.immediateTransaction(db => patchEngineArtifact(db, {
      id: newest.id, label: "BrowserPreviewTarget", payload: { broken: true }, timeUpdated: Date.now() + 1000,
    }))
    const result = await capturePersistedBrowserPreviewTarget({
      taskID, targetID: selected.id, viewportIDs: ["desktop"],
      verify: async ({ target, targetLocator, projectRoot }) => {
        expect(targetLocator).toEqual(selected.locator)
        return { status: "passed", projectRoot, target, viewports: target.viewports, captures: {}, evidenceIDs: {}, diagnostics: [] }
      },
    })
    expect(result.target).toMatchObject({
      id: selected.id, url: selected.url, status: "ready", candidates: [{ id: selected.id, selected: true }],
    })
  }))

test("CC-19 discovery resolves the index and files under the requested path and query", async () => {
  const requested: string[] = []
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const url = new URL(request.url)
      requested.push(url.pathname + url.search)
      if (url.pathname.endsWith("index.json")) {
        return Response.json({ skills: [{ name: "sample", description: "Sample", files: ["SKILL.md"] }] })
      }
      return new Response("---\nname: sample\ndescription: Sample\n---\nSample instructions.")
    },
  })
  const source = new URL("/org/repo?ref=feature%2Fone#section", server.url)
  expect(await Discovery.pull(source.href)).toHaveLength(1)
  expect(requested).toEqual(["/org/repo/index.json?ref=feature%2Fone", "/org/repo/sample/SKILL.md?ref=feature%2Fone"])
})

test("CC-19 invalid calendar dates deny a grant even before its apparent expiration", () => {
  const expires_at = "2026-02-30t00:00:00Z"
  const skill = Skill.Info.parse({
    name: "sample", description: "Sample", location: "mission:sample", content: "Review", required_tools: [],
  })
  expect(skillDisabledReason({
    skill: { ...skill, expires_at }, now: Date.UTC(2026, 0, 1), toolAvailable: true,
    runtime: { options: {}, permission: [] }, allowedToolIDs: new Set(["skill"]),
  })).toBe("permission_denied")
  expect(parseStrictExpirationTimestamp(expires_at)).toBeNaN()
  expect(parseStrictExpirationTimestamp("2028-02-29T01:00:00+01:00")).toBe(Date.UTC(2028, 1, 29))
})

test("CC-20 JSON output preserves SQLite column identities", () => {
  using sqlite = new SQLite(":memory:")
  const statement = sqlite.query('SELECT 42 AS "__proto__", 3 AS n')
  const rows = statement.values()
  expect(JSON.parse(formatDbQueryOutput(statement.columnNames, rows, "json"))).toEqual([{ ["__proto__"]: 42, n: 3 }])
})

test("CC-21 Mission retention conflicts are declared on the operations that raise them", async () => {
  const { paths } = await generateSpecs(new Hono().route("/mission", MissionRoutes()), {
    documentation: { info: { title: "Mission retention", version: "1" } },
  })
  const conflicts = (...names: string[]) => ({
    content: {
      "application/json": {
        schema: {
          anyOf: expect.arrayContaining(names.map(name =>
            expect.objectContaining({ properties: expect.objectContaining({ name: { type: "string", const: name } }) }))),
        },
      },
    },
  })
  expect(paths?.["/mission/{missionID}/archive"]?.patch?.responses?.["409"]).toMatchObject(
    conflicts("MissionDeleteRetentionRequestedError", "MissionSessionAuthorityError"),
  )
  expect(paths?.["/mission/{missionID}"]?.delete?.responses?.["409"]).toMatchObject(
    conflicts("MissionDeleteRetentionOwnedError"),
  )
})

test("CC-CI-02 all SDK entry points resolve from source and publish exact compiled targets", async () => {
  const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).json()
  const sdk = await read("../../sdk/js/package.json")
  const util = await read("../../util/package.json")
  const root = await read("../../../package.json")
  const published = buildPublishPackageJson(sdk, {
    catalog: root.workspaces.catalog, workspace: { [util.name]: util.version },
  })
  const stems = {
    ".": "index", "./client": "client", "./gen/client": "gen/client/index", "./server": "server",
    "./defaults": "defaults", "./expert-squad-authoring": "expert-squad-authoring",
    "./expert-squad-manifest-v2": "expert-squad-manifest-v2",
    "./expert-squad-package-contract": "expert-squad-package-contract", "./project-path": "project-path",
  }
  const entries = Object.entries(stems)
  for (const [subpath, stem] of entries) {
    const specifier = sdk.name + subpath.slice(1)
    expect(Bun.resolveSync(specifier, import.meta.dir).replaceAll("\\", "/")).toEndWith(`/sdk/js/src/${stem}.ts`)
  }
  expect(sdk.exports).toEqual(Object.fromEntries(entries.map(([key, stem]) => {
    const source = `./src/${stem}.ts`
    const compiled = `./dist/${stem}.js`
    return [key, { source, bun: source, types: source, import: compiled, default: compiled }]
  })))
  expect(published.exports).toEqual(Object.fromEntries(entries.map(([key, stem]) => [
    key, { types: `./dist/${stem}.d.ts`, import: `./dist/${stem}.js`, default: `./dist/${stem}.js` },
  ])))
  expect(published).toMatchObject({ name: "@opencorvus-ai/sdk", version: sdk.version, dependencies: {
    [util.name]: util.version, zod: root.workspaces.catalog.zod,
  } })
})
