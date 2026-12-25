import { afterEach, expect, test } from "bun:test"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { deleteProject } from "@/project/delete"
import { Memory } from "@/memory"
import { Database, sql } from "@/storage/db"
import { AutomationService } from "@/scheduler/automation-service"
import { EventService } from "@/scheduler/event-service"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("project replacement inherits only newly authorized definitions and sibling targets stay live", async () => {
  await using first = await memoryProject("first-retirement")
  await using second = await memoryProject("second-retirement")
  const sibling = await Instance.provide({ directory: second.path, fn: () => Instance.project.id })
  const { id, event, shared, single } = await Instance.provide({
    directory: first.path,
    fn: async () => {
      const id = Instance.project.id
      Memory.writeFile({ projectId: id, title: "Retired", content: "retiredpassage", source: "user" })
      const create = (name: string, projectIds: string[]) =>
        AutomationService.create({
          name,
          target: { scope: "project", projectIds },
          prompt: "inspect",
          recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        })
      return {
        id,
        shared: await create("shared", [id, sibling]),
        single: await create("single", [id]),
        event: await EventService.create({
          name: "event",
          eventType: "test.scheduler.event.fact",
          projectId: id,
          prompt: "inspect",
        }),
      }
    },
  })
  const receipt = await deleteProject(Project.get(id)!, {
    actor: "user",
    source: "project.delete",
    surface: "api",
    requestID: "retire-schedules",
    reason: "Retire project",
  })
  expect(receipt).toMatchObject({ status: "committed", projectID: id })
  const retired = Database.use((db) =>
    db.get(sql`SELECT
    (SELECT revision FROM automation_definition_tombstone WHERE definition_id=${single.id}) AS automation,
    (SELECT revision FROM event_job_definition_tombstone WHERE definition_id=${event.id}) AS event,
    (SELECT count(*) FROM memory_fts WHERE project_id=${id}) AS indexed`),
  )
  expect(retired).toEqual({ automation: 2, event: 2, indexed: 0 })
  await Instance.provide({
    directory: first.path,
    fn: async () => {
      expect(Instance.project.id).toBe(id)
      const authorized = await EventService.create({
        name: "replacement",
        eventType: "test.scheduler.event.fact",
        projectId: id,
        prompt: "new",
      })
      expect(EventService.list(id).map((job) => job.id)).toEqual([authorized.id])
      expect(AutomationService.list().map((row) => [row.id, row.target])).toEqual([
        [shared.id, { scope: "project", projectIds: [sibling] }],
      ])
      using wake = AutomationService.TestHooks.installWakeExecutor(async (input) => ({
        sessionID: input.sessionID!,
        messageID: input.messageID!,
        activation: Promise.resolve({ owner: new AbortController().signal }),
        completion: Promise.resolve({ ok: true as const }),
      }))
      const runs = await AutomationService.runNow(shared.id, "surviving-member")
      expect(runs.map((run) => [run.targetProjectId, run.outcome])).toEqual([[sibling, "succeeded"]])
    },
  })
}, 90_000)
