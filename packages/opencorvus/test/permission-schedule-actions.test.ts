import { afterEach, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { conversationToolIdentity } from "@opencorvus-ai/transport-protocol"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { AutomationService } from "@/scheduler/automation-service"
import { EventService } from "@/scheduler/event-service"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { SessionPrompt } from "@/session/prompt"
import { ScheduleTool } from "@/tool/schedule"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { Tool } from "@/tool/tool"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { conversationAuthority } from "./fixture/conversation-authority"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("Ask me reads real Automation definitions, Fire history and current Project events", async () => {
  await using north = await memoryProject("schedule-read-north")
  await using south = await memoryProject("schedule-read-south")
  const recurrence = "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY"
  const review = "North review instructions".padEnd(199, ".") + "🌱 Keep the report in the project."
  const notice = "North event instructions".padEnd(199, ".") + "🔔 Include the exact receipt."
  const other = await Instance.provide({ directory: south.path, fn: async () => {
    const definition = await AutomationService.create({
      name: "South review", target: { scope: "project", projectIds: [Instance.project.id] },
      recurrence, prompt: "South review instructions",
    })
    await EventService.create({ projectId: Instance.project.id, name: "South receipt event",
      eventType: "test.schedule.read.south", prompt: "South event instructions" })
    return definition
  } })
  await Instance.provide({ directory: north.path, fn: async () => {
    await Config.updateProjectPatch({ permission_mode: "ask" })
    const session = await Session.create({ kind: "assistant", title: "Read scheduled facts" })
    const definition = await AutomationService.create({
      name: "North review", target: { scope: "project", projectIds: [Instance.project.id] },
      recurrence, prompt: review,
    })
    const event = await EventService.create({ projectId: Instance.project.id, name: "North receipt event",
      eventType: "test.schedule.read.north", prompt: notice })
    const tool = await ScheduleTool.init()
    const surface = Tool.executionSurface([ScheduleTool.id], [])
    const decisions: Promise<unknown>[] = []
    const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
      if (properties.sessionID === session.id) decisions.push(PermissionAuthority.reply({
        requestID: properties.id, decision: "deny", actorID: "read-only-operator", autoReply: false,
      }))
    })
    const read = async (args: Tool.InferParameters<typeof ScheduleTool>) => {
      const messageID = Identifier.ascending("message"), toolPartID = Identifier.ascending("part")
      const callID = `schedule-${toolPartID}`
      const context: Tool.Context = {
        sessionID: session.id, messageID, callID, agent: "work", messages: [],
        abort: new AbortController().signal, executionSurface: surface,
        extra: { projectID: Instance.project.id, toolPartID }, metadata() {},
      }
      return withTaskToolInvocation({
        projectID: Instance.project.id, sessionID: session.id, messageID, toolCallID: callID,
        toolPartID, providerName: "schedule", providerKind: "builtin", providerID: "builtin", args,
      }, surface, async () => JSON.parse((await tool.execute(args, context)).output))
    }
    try {
      const listed = await read({ action: "list" })
      expect(listed.automations.map((item: { id: string }) => item.id).sort())
        .toEqual([definition.id, other.id].sort())
      expect(listed.automations.find((item: { id: string }) => item.id === definition.id)).toMatchObject({
        name: "North review", status: "active", recurrence, prompt: review, revisionId: definition.revisionId,
        target: { scope: "project", projectIds: [Instance.project.id] }, nextRun: "2099-01-01T00:00:00.000Z",
      })
      expect(await read({ action: "history", automationId: definition.id })).toMatchObject({ fires: [{
        automationId: definition.id, automationRevisionId: definition.revisionId, origin: "scheduled",
        scheduledDueAt: Date.UTC(2099, 0, 1), state: "scheduled", attemptCount: 0, runs: [],
      }] })
      expect(await read({ action: "list_event" })).toMatchObject({ jobs: [{
        id: event.id, name: "North receipt event", eventType: "test.schedule.read.north",
        prompt: notice, enabled: true, lastRun: null,
      }] })
    } finally {
      stop()
      await Promise.all(decisions)
    }
  } })
})

test("an oversized scheduled instruction survives model delivery, reopening and import", async () => {
  await using project = await memoryProject("schedule-large")
  const directory = project.path
  const model = { providerID: "local-automation", modelID: "session-prompt-owner-model" }
  const prompt = "Review the weekly changes.\n".repeat(2200) + "Final instruction: keep the report private."
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [
      { id: "discover", name: "capability_search", arguments: { queries: ["schedule"] } },
      { id: "review", name: "schedule", arguments: { action: "list" } },
    ],
  })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    const { sessionID, definition } = await Instance.provide({ directory, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Read the full review plan" })
      const definition = await AutomationService.create({
        name: "Weekly review", target: { scope: "session", sessionId: session.id },
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=WEEKLY", prompt,
      })
      await SessionPrompt.prompt({
        sessionID: session.id, agent: "coding", author: "user", model,
        parts: [{ type: "text", text: "Show the weekly review schedule." }],
      })
      return { sessionID: session.id, definition }
    } })
    const body = provider.promptRequests()[2]!.body as { messages: { role: string; content: string }[] }
    const received = body.messages.findLast(message => message.role === "tool")!.content
    const summary = { collection: "automations", count: 1, truncated: true,
      preview: expect.stringMatching(/Weekly review.*keep the report private\./s) }
    expect(JSON.parse(received)).toMatchObject({ ...summary, full_output_path: expect.any(String) })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const imported = await Session.create({ kind: "assistant", title: "Imported review" })
      const archive = await SessionEventLog.exportJsonl(sessionID)
      const wrong = JSON.stringify({ ...JSON.parse(received), full_output_path: "another-review.txt" })
      await expect(SessionEventLog.importJsonl(imported.id, archive.replace(JSON.stringify(received), JSON.stringify(wrong))))
        .rejects.toMatchObject({ name: "SessionRolloutImportError",
          data: { code: "invalid_bundle", message: "Schedule result path does not match the tool output binding" } })
      await SessionEventLog.importJsonl(imported.id, archive)
      for (const id of [sessionID, imported.id]) {
        const part = (await Session.messages({ sessionID: id })).flatMap(row => row.parts)
          .find(part => part.type === "tool" && part.tool === "schedule")
        if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Expected the automation list")
        const { input, metadata, output } = part.state
        const file = metadata.outputPath
        if (typeof file !== "string") throw new Error("Expected a recoverable automation list")
        expect(conversationToolIdentity(part.tool, input, metadata, output)).toEqual({ kind: "schedule", action: "list", count: 1 })
        expect(JSON.parse(output)).toMatchObject({ ...summary, full_output_path: file })
        expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
          automations: [{ id: definition.id, revisionId: definition.revisionId, prompt }],
        })
      }
      const restricted = await (await ScheduleTool.init()).execute({ action: "list" }, {
        sessionID, messageID: Identifier.ascending("message"), callID: "read-long-review",
        agent: "work", messages: [], abort: new AbortController().signal, metadata() {},
        executionAuthority: await conversationAuthority(sessionID),
        executionSurface: Tool.executionSurface(["schedule"], []),
        extra: { toolPartID: Identifier.ascending("part") },
      })
      expect(JSON.parse(restricted.output)).toMatchObject({ ...summary, full_output_path: null })
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("large event lists and revision histories report their exact collection counts", async () => {
  await using project = await memoryProject("schedule-collections")
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Observe schedule history" })
    await EventService.create({
      projectId: Instance.project.id, name: "Review received", eventType: "test.schedule.receipt",
      prompt: "Include the supporting observations.\n".repeat(1800),
    })
    let current = await AutomationService.create({
      name: "Review", target: { scope: "session", sessionId: sessionID },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=WEEKLY", prompt: "Review first draft.",
    })
    for (let i = 1; i <= 160; i++) {
      current = await AutomationService.update({
        id: current.id, expectedRevisionId: current.revisionId, prompt: `Review draft ${i}.`,
      })
    }
    const tool = await ScheduleTool.init()
    const runTool = async (args: Parameters<typeof tool.execute>[0]) =>
      tool.execute(args, {
        sessionID, messageID: Identifier.ascending("message"), callID: args.action, agent: "work", messages: [],
        abort: new AbortController().signal, metadata() {}, executionAuthority: await conversationAuthority(sessionID),
        executionSurface: Tool.executionSurface(["schedule", "read"], []), extra: { toolPartID: Identifier.ascending("part") },
      })
    const eventsArgs = { action: "list_event" } as const
    const eventsResult = await runTool(eventsArgs)
    const eventsFile = "outputPath" in eventsResult.metadata ? eventsResult.metadata.outputPath : undefined
    if (typeof eventsFile !== "string") throw new Error("Expected a recoverable jobs list")
    expect(JSON.parse(eventsResult.output)).toMatchObject({ collection: "jobs", count: 1, truncated: true, full_output_path: eventsFile })
    expect(conversationToolIdentity("schedule", eventsArgs, eventsResult.metadata, eventsResult.output)).toMatchObject({ action: "list_event", count: 1 })
    expect(JSON.parse(await readFile(eventsFile, "utf8")).jobs).toHaveLength(1)

    const seenFireIDs = new Set<string>()
    let cursor: string | undefined
    const pageSizes: number[] = []
    do {
      const historyArgs = { action: "history", automationId: current.id, ...(cursor ? { cursor } : {}) } as const
      const { output, metadata } = await runTool(historyArgs)
      const parsed = JSON.parse(output) as { fires?: Array<{ fireId: string }>; nextCursor?: string }
      const rows = parsed.fires ?? []
      pageSizes.push(rows.length)
      expect(conversationToolIdentity("schedule", historyArgs, metadata, output)).toMatchObject({
        action: "history",
        count: rows.length,
      })
      for (const row of rows) seenFireIDs.add(row.fireId)
      cursor = parsed.nextCursor
    } while (cursor)
    expect(pageSizes).toEqual([50, 50, 50, 11])
    expect(seenFireIDs.size).toBe(161)
  } })
}, 90_000)

test("Schedule changes retain their concrete effect and resource descriptors", async () => {
  for (const action of ["create", "update", "pause", "resume", "delete", "run", "create_event", "cancel_event"]) {
    const effectClass = action === "cancel_event" ? "destructive" : "external_effect"
    expect(await permissionDescriptor({ providerKind: "builtin", providerID: "builtin",
      toolName: "schedule", args: { action } })).toMatchObject({
      providerKind: "builtin", toolName: "schedule", effectClass,
      scope: { effect_class: effectClass, resource: { scope_type: "schedule", action } },
    })
  }
})

test("a Schedule-named external provider retains its concrete authority", async () => {
  expect(await permissionDescriptor({ providerKind: "mcp", providerID: "calendar",
    providerDigest: "calendar-provider-version-1", toolName: "schedule", args: { action: "list" } }))
    .toMatchObject({ providerKind: "mcp", providerID: "calendar", effectClass: "external_effect",
      scope: { resource: { scope_type: "provider", operation: "schedule", arguments: { action: "list" } } },
    })
})
