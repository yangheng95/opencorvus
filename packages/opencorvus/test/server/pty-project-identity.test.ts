import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ConfigPaths } from "../../src/config/paths"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { projectRouteContextKind } from "../../src/server/project-route-context"
import { Server } from "../../src/server/server"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("terminal profile and PTY routes resolve under Project identity authority", () => {
  expect({
    profiles: projectRouteContextKind("/terminal/profiles", "GET"),
    openTerminal: projectRouteContextKind("/terminal/open", "POST"),
    listPty: projectRouteContextKind("/pty", "GET"),
    createPty: projectRouteContextKind("/pty", "POST"),
    getPty: projectRouteContextKind("/pty/pty_1", "GET"),
    updatePty: projectRouteContextKind("/pty/pty_1", "PUT"),
    deletePty: projectRouteContextKind("/pty/pty_1", "DELETE"),
    outputPty: projectRouteContextKind("/pty/pty_1/output", "GET"),
    inputPty: projectRouteContextKind("/pty/pty_1/input", "POST"),
  }).toEqual({
    profiles: "identity",
    openTerminal: "identity",
    listPty: "identity",
    createPty: "identity",
    getPty: "identity",
    updatePty: "identity",
    deletePty: "identity",
    outputPty: "identity",
    inputPty: "identity",
  })
})

test("GET /terminal/profiles and GET /pty work on an unconfigured project without an executable model", async () => {
  await using project = await memoryProject("pty-cold-identity")
  const config = ConfigPaths.projectFile(project.path)
  await fs.mkdir(path.dirname(config), { recursive: true })
  await fs.writeFile(config, JSON.stringify({ model: "missing-pty-model/model", small_model: "missing-pty-model/model" }))

  const profilesRes = await runOutsideInstanceContext(() =>
    Server.App().request("/terminal/profiles", {
      headers: { "x-opencorvus-directory": project.path },
    }),
  )
  expect(profilesRes.status).toBe(200)
  const profilesBody = (await profilesRes.json()) as {
    defaultProfileID: string
    profiles: Array<{ id: string; label: string; icon: string }>
  }
  expect(profilesBody.defaultProfileID.length).toBeGreaterThan(0)
  expect(profilesBody.profiles.map((item) => item.id)).toContain(profilesBody.defaultProfileID)

  const listRes = await runOutsideInstanceContext(() =>
    Server.App().request("/pty", {
      headers: { "x-opencorvus-directory": project.path },
    }),
  )
  expect(listRes.status).toBe(200)
  expect(await listRes.json()).toEqual([])
}, 30_000)

test("PTY spawned under Project identity exits cleanly after its creating request lease closes", async () => {
  await using project = await memoryProject("pty-exit-after-lease")
  const profilesRes = await runOutsideInstanceContext(() =>
    Server.App().request("/terminal/profiles", {
      headers: { "x-opencorvus-directory": project.path },
    }),
  )
  expect(profilesRes.status).toBe(200)
  const { defaultProfileID } = (await profilesRes.json()) as { defaultProfileID: string }

  const createRes = await runOutsideInstanceContext(() =>
    Server.App().request("/pty", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-opencorvus-directory": project.path,
      },
      body: JSON.stringify({ profileID: defaultProfileID, cwd: project.path }),
    }),
  )
  expect(createRes.status).toBe(200)
  const created = (await createRes.json()) as { id: string; status: string }
  expect(created.status).toBe("running")

  const inputRes = await runOutsideInstanceContext(() =>
    Server.App().request(`/pty/${encodeURIComponent(created.id)}/input`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-opencorvus-directory": project.path,
      },
      body: JSON.stringify({ data: "exit\r" }),
    }),
  )
  expect(inputRes.status).toBe(200)

  // Wait for the child shell process to exit asynchronously after POST /pty's identity lease closed.
  const deadline = Date.now() + 10_000
  let remaining: unknown[] = [created]
  while (Date.now() < deadline) {
    const poll = await runOutsideInstanceContext(() =>
      Server.App().request("/pty", {
        headers: { "x-opencorvus-directory": project.path },
      }),
    )
    expect(poll.status).toBe(200)
    remaining = (await poll.json()) as unknown[]
    if (remaining.length === 0) break
    await Bun.sleep(150)
  }
  expect(remaining).toEqual([])
}, 30_000)
