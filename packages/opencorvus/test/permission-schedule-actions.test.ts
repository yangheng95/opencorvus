import { afterEach, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { permissionDescriptor } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { AutomationService } from "@/scheduler/automation-service"
import { EventService } from "@/scheduler/event-service"
import { Session } from "@/session"
import { ScheduleTool } from "@/tool/schedule"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { Tool } from "@/tool/tool"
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

test("an oversized scheduled instruction remains complete in the session's recoverable result", async () => {
  await using project = await memoryProject("schedule-large")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Read the full review plan" })
    const prompt = "Review the weekly changes.\n".repeat(2200) + "Final instruction: keep the report private."
    const definition = await AutomationService.create({
      name: "Weekly review", target: { scope: "session", sessionId: session.id },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=WEEKLY", prompt,
    })
    const result = await (await ScheduleTool.init()).execute({ action: "list" }, {
      sessionID: session.id, messageID: Identifier.ascending("message"), callID: "read-long-review",
      agent: "work", messages: [], abort: new AbortController().signal, metadata() {},
      executionAuthority: await conversationAuthority(session.id),
      executionSurface: Tool.executionSurface(["schedule", "read"], []),
      extra: { toolPartID: Identifier.ascending("part") },
    })
    const file = "outputPath" in result.metadata ? result.metadata.outputPath : undefined
    if (typeof file !== "string") throw new Error("Expected a recoverable automation list")
    expect(result.output).toContain(file)
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      automations: [{ id: definition.id, revisionId: definition.revisionId, prompt }],
    })
  } })
})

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
