import { afterEach, describe, expect, test } from "bun:test"
import { Database, eq } from "../src/storage/db"
import { Instance } from "../src/project/instance"
import { ProjectTable } from "../src/project/project.sql"
import { Server } from "../src/server/server"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function projectRequest(directory: string, method: string, route: string, body?: unknown) {
  const url = `http://localhost${route}?directory=${encodeURIComponent(directory)}`
  return Server.App().request(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

describe("Slices BI-BJ backend remediation (BI-01)", () => {
  test("PATCH /project/:projectID persists supported icon/name/commands updates and rejects unpersisted icon.override, unknown fields, and empty patches with typed 400", async () => {
    await using tmp = await memoryProject("bi-01-project-patch")

    const currentBefore = await projectRequest(tmp.path, "GET", "/project/current")
    expect(currentBefore.status).toBe(200)
    const project = (await currentBefore.json()) as { id: string; time: { updated: number } }

    const validUpdate = await projectRequest(tmp.path, "PATCH", `/project/${project.id}`, {
      icon: { url: "https://example.invalid/a.png", color: "red" },
    })
    expect(validUpdate.status).toBe(200)
    const afterValid = (await validUpdate.json()) as {
      id: string
      icon?: { url?: string; color?: string }
      time: { updated: number }
    }
    expect(afterValid.icon).toEqual({ url: "https://example.invalid/a.png", color: "red" })
    const baselineUpdated = afterValid.time.updated

    const dbRow = Database.use((db) =>
      db.select().from(ProjectTable).where(eq(ProjectTable.id, project.id)).get(),
    )
    expect(dbRow?.icon_url).toBe("https://example.invalid/a.png")
    expect(dbRow?.icon_color).toBe("red")
    expect(dbRow?.time_updated).toBe(baselineUpdated)

    // Unpersisted orphan icon.override must be rejected with structured 400 without moving time_updated.
    const overrideRes = await projectRequest(tmp.path, "PATCH", `/project/${project.id}`, {
      icon: { url: "https://example.invalid/b.png", color: "green", override: "BI-CJK" },
    })
    expect(overrideRes.status).toBe(400)
    const overrideBody = (await overrideRes.json()) as {
      error: Array<{ code: string; path: string[]; message: string }>
    }
    expect(overrideBody.error).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unrecognized_keys",
          path: ["icon"],
          message: expect.stringContaining("override"),
        }),
      ]),
    )

    // Unknown top-level field (e.g. time.archived) must be rejected with structured 400.
    const unknownTopRes = await projectRequest(tmp.path, "PATCH", `/project/${project.id}`, {
      time: { archived: 32767 },
    })
    expect(unknownTopRes.status).toBe(400)
    const unknownTopBody = (await unknownTopRes.json()) as {
      error: Array<{ code: string; message: string }>
    }
    expect(unknownTopBody.error).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unrecognized_keys",
          message: expect.stringContaining("time"),
        }),
      ]),
    )

    // Empty object and empty nested objects must return typed 400 instead of silently bumping time_updated.
    for (const emptyPayload of [{}, { icon: {} }, { commands: {} }]) {
      const res = await projectRequest(tmp.path, "PATCH", `/project/${project.id}`, emptyPayload)
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error: Array<{ code: string }> }
      expect(body.error.length).toBeGreaterThanOrEqual(1)
    }

    // Confirm durable state and timestamp stayed exact across all rejected requests.
    const dbAfterRejects = Database.use((db) =>
      db.select().from(ProjectTable).where(eq(ProjectTable.id, project.id)).get(),
    )
    expect(dbAfterRejects?.icon_url).toBe("https://example.invalid/a.png")
    expect(dbAfterRejects?.icon_color).toBe("red")
    expect(dbAfterRejects?.time_updated).toBe(baselineUpdated)

    // Partial color-only update preserves existing url and advances persisted state cleanly.
    const colorOnlyRes = await projectRequest(tmp.path, "PATCH", `/project/${project.id}`, {
      icon: { color: "blue" },
    })
    expect(colorOnlyRes.status).toBe(200)
    const afterColorOnly = (await colorOnlyRes.json()) as { icon?: { url?: string; color?: string } }
    expect(afterColorOnly.icon).toEqual({ url: "https://example.invalid/a.png", color: "blue" })

    const readBack = await projectRequest(tmp.path, "GET", "/project/current")
    expect(readBack.status).toBe(200)
    const finalProject = (await readBack.json()) as { icon?: { url?: string; color?: string } }
    expect(finalProject.icon).toEqual({ url: "https://example.invalid/a.png", color: "blue" })
  }, 120_000)
})
