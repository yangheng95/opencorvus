import { afterEach, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import { readFile } from "node:fs/promises"
import { ConfigRoutes } from "@/server/routes/config"
import { SkillRoutes } from "@/server/routes/skill"
import { SkillMount } from "@/skill/mounts"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("a committed Project configuration publishes its declared public event", async () => {
  await using project = await memoryProject()
  const received: Array<{ directory?: string; payload: unknown }> = []
  const listener = (event: { directory?: string; payload: { type?: string } }) => {
    if (event.directory === project.path && event.payload.type === Config.Event.ProjectChanged.type) {
      received.push({ directory: event.directory, payload: BusEvent.payloads().parse(event.payload) })
    }
  }
  GlobalBus.on("event", listener)
  try {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const saved = await Config.updateProjectPatch({ assistant: { max_executor_groups: 4 } })
        expect(saved.assistant?.max_executor_groups).toBe(4)
        expect(received).toEqual([
          {
            directory: project.path,
            payload: {
              type: "project.config.changed",
              properties: Config.Info.parse(await Config.get()),
            },
          },
        ])
      },
    })
  } finally {
    GlobalBus.off("event", listener)
  }
})

test("a project read derives executor defaults from one effective configuration", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const app = new Hono().route("/config", ConfigRoutes())
    using reads = spyOn(Config, "get")
    const response = await app.request("/config")
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ assistant: { max_executor_groups: 5 } })
    expect(reads.mock.calls).toEqual([[]])
  } })
}, 60_000)

for (const route of ["/config", "/skill/mount"]) {
  test(`project ${route} returns the configuration committed by each overlapping request`, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const app = new Hono().route("/config", ConfigRoutes()).route("/skill", SkillRoutes())
      const agentID = "universal-build"
      const defaultSkillRef = "default/skill/design-taste-frontend"
      const write = (first: boolean) => app.request(route, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(route === "/config"
          ? { assistant: { max_executor_groups: first ? 3 : 4 } }
          : { scope: "project", expertSquadID: "base", agentID, defaultSkillRef, override: first }),
      })
      const stored = async () => JSON.parse(await readFile(Config.projectConfigFile(), "utf8"))
      const update = Config.updateProjectPatch
      let second!: Response
      const values: unknown[] = []
      using writes = spyOn(Config, "updateProjectPatch").mockImplementation(update).mockImplementationOnce(async (...args) => {
        const result = await update(...args)
        values.push(await stored())
        second = await write(false)
        values.push(await stored())
        return result
      })
      const first = await write(true)
      expect([first.status, second.status]).toEqual([200, 200])
      if (route === "/config") {
        expect(values).toMatchObject([{ assistant: { max_executor_groups: 3 } }, { assistant: { max_executor_groups: 4 } }])
        expect(await second.json()).toMatchObject({ assistant: { max_executor_groups: 4 } })
        expect(await first.json()).toMatchObject({ assistant: { max_executor_groups: 3 } })
      } else {
        const grant = async (response: Response) => SkillMount.Matrix.parse(await response.json()).matrix
          .find((row) => row.agent_id === agentID)?.grants.find((item) => item.ref === defaultSkillRef)
        const mounts = (override: boolean) => ({ skill_mounts: { base: { [agentID]: { [defaultSkillRef]: override } } } })
        expect(values).toMatchObject([mounts(true), mounts(false)])
        expect(await grant(second)).toMatchObject({ project_override: false, effective: false })
        expect(await grant(first)).toMatchObject({ project_override: true, effective: true })
      }
    } })
  }, 90_000)
}

test("the public Session configuration event retains its exact Session authority", () => {
  const sessionID = "ses_project_config_contract"
  expect(
    BusEvent.payloads().parse({
      type: Session.Event.ConfigChanged.type,
      properties: { sessionID },
    }),
  ).toEqual({
    type: "config.changed",
    properties: { sessionID },
  })
})
