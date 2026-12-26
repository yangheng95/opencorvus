import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import { Config } from "../../src/config/config"
import { EffectiveConfig } from "../../src/config/effective"
import { ensureMissionSession } from "../../src/mission/session"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import { serverErrorResponse } from "../../src/server/error-handler"
import { SessionRoutes } from "../../src/server/routes/session"
import { Session } from "../../src/session"
import { SessionTable } from "../../src/session/session.sql"
import { Database, eq } from "../../src/storage/db"
import { Identifier } from "../../src/id/id"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const MODEL = "mission-overlay-provider/mission-overlay-model"

describe("Mission Session creation commits its model overlay", () => {
  test("initial deletions preserve project settings through configuration, fork and side chat", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ agent: { coding: { temperature: 0.4, top_p: 0.9 } } })
      const source = await Session.create({
        kind: "assistant",
        metadata: { configOverlay: { agent: { coding: { temperature: null, top_p: 0.7 } } } },
      })
      const app = new Hono().onError(serverErrorResponse).route("/session", SessionRoutes())
      const read = (id: string) => app.request("/session/" + id + "/config")
      const actual = await EffectiveConfig.effective({ sessionID: source.id })
      const response = await read(source.id)
      expect({
        status: response.status, temperature: actual.agent?.coding?.temperature, stored: source.metadata?.configOverlay,
      }).toEqual({ status: 200, temperature: 0.4, stored: { agent: { coding: { top_p: 0.7 } } } })
      const independent = await Session.fork({ sessionID: source.id })
      const side = await Session.fork({ sessionID: source.id, purpose: "side-chat" })
      const inherited = { agent: { coding: { temperature: 0.4, top_p: 0.7 } } }
      for (const session of [source, independent, side]) {
        expect(await (await read(session.id)).json()).toMatchObject({
          config: inherited, origin: { agent: { coding: { temperature: "project", top_p: "session" } } },
        })
      }
      const updated = await app.request("/session/" + source.id + "/config", {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent: { coding: { top_p: null } } }),
      })
      expect(await updated.json()).toMatchObject({ config: { agent: { coding: { temperature: 0.4, top_p: 0.9 } } } })
      expect((await Session.get(source.id)).metadata?.configOverlay).toEqual({ agent: { coding: {} } })
      expect(await EffectiveConfig.effective({ sessionID: side.id })).toMatchObject(inherited)
    } })
  }, 120_000)

  test("each overlapping configuration update returns its own committed values and origins", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ agent: { coding: { temperature: 0.4 } } })
      const session = await Session.create({ kind: "assistant" })
      const app = new Hono().onError(serverErrorResponse).route("/session", SessionRoutes())
      const url = "/session/" + session.id + "/config"
      const update = (temperature: number | null) => app.request(url, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent: { coding: { temperature } } }),
      })
      const reset = Provider.reset
      let second: Response | undefined
      // Both writes use the production route. Only the order of the post-commit work is controlled.
      using overlap = spyOn(Provider, "reset").mockImplementationOnce(async () => {
        await reset()
        second = await update(null)
      })
      const first = await update(0.6)
      expect([first.status, second?.status]).toEqual([200, 200])
      expect((await Session.get(session.id)).metadata?.configOverlay).toEqual({ agent: { coding: {} } })
      const inherited = {
        config: { agent: { coding: { temperature: 0.4 } } },
        origin: { agent: { coding: { temperature: "project" } } },
      }
      expect(await second!.json()).toMatchObject(inherited)
      expect(await (await app.request(url)).json()).toMatchObject(inherited)
      expect(await first.json()).toMatchObject({
        config: { agent: { coding: { temperature: 0.6 } } },
        origin: { agent: { coding: { temperature: "session" } } },
      })
    } })
  }, 90_000)

  test("a Mission Session is published already carrying its title and model overlay", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const missionID = `mission-${Identifier.ascending("session").slice(4).toLowerCase().replace(/[^a-z0-9]/g, "")}`
        const session = await ensureMissionSession({
          missionID,
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
          initialTitle: "Mission with an exact model",
          initialConfigOverlay: Config.Overlay.parse({ model: MODEL, prompt_profile: null }),
        })

        // The returned Session — the first published fact — already carries
        // both; there is no post-create patch window to lose.
        expect({
          title: session.title,
          overlay: session.metadata?.configOverlay,
        }).toEqual({
          title: "Mission with an exact model",
          overlay: { model: MODEL },
        })

        // The durable row is the same fact.
        const stored = await Session.get(session.id)
        expect(stored.metadata?.configOverlay).toEqual({ model: MODEL })
        expect((await EffectiveConfig.effective({ sessionID: stored.id })).prompt_profile).toEqual((await Config.get()).prompt_profile)
      },
    })
  }, 60_000)

  test("a stored deletion marker reports its exact path across execution, editing and copying", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const changed = await Session.mergeMetadata({
        sessionID, patch: { configOverlay: { agent: { coding: { temperature: null, top_p: 0.7 } } } },
      })
      expect(changed.metadata?.configOverlay).toEqual({ agent: { coding: { top_p: 0.7 } } })
      Database.immediateTransaction(db => db.update(SessionTable)
        .set({ metadata: { configOverlay: { agent: { coding: { temperature: null } } } } })
        .where(eq(SessionTable.id, sessionID)).run())
      const message = "Stored session overlay contains a null at configOverlay.agent.coding.temperature"
      await expect(EffectiveConfig.effective({ sessionID })).rejects.toThrow(message)
      await expect(Session.mergeConfigOverlay({ sessionID, patch: { model: MODEL } })).rejects.toThrow(message)
      await expect(Session.fork({ sessionID })).rejects.toThrow(message)
      await expect(Session.fork({ sessionID, purpose: "side-chat" })).rejects.toThrow(message)
    } })
  }, 90_000)

  test("re-ensuring an existing Mission Session keeps its committed identity", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const missionID = `mission-${Identifier.ascending("session").slice(4).toLowerCase().replace(/[^a-z0-9]/g, "")}`
        const first = await ensureMissionSession({
          missionID,
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
          initialTitle: "First title",
          initialConfigOverlay: Config.Overlay.parse({ model: MODEL, prompt_profile: null }),
        })
        const again = await ensureMissionSession({
          missionID,
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
          initialTitle: "A later request's title",
          initialConfigOverlay: Config.Overlay.parse({ model: "other/model", prompt_profile: null }),
        })
        expect({
          sameSession: again.id === first.id,
          title: again.title,
          model: ((again.metadata as { configOverlay?: { model?: string } } | undefined)?.configOverlay ?? {}).model,
        }).toEqual({
          sameSession: true,
          title: "First title",
          model: MODEL,
        })
      },
    })
  }, 60_000)
})
