import { afterEach, expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { Server } from "@/server/server"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("project discovery can repair an unavailable model before conversation bootstrap", async () => {
  await using project = await memoryProject("discovery-repair")
  await writeFile(path.join(project.path, "opencorvus.jsonc"), JSON.stringify({ model: "openai/missing-local-model" }))
  const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
  const app = Server.App()
  const report = await app.request("/provider/discovery?refresh=true", { headers })
  expect(report.status).toBe(200)
  expect(await report.json()).toMatchObject({ scope: "project", items: expect.any(Array) })
  const activation = await app.request("/provider/discovery/activate", {
    method: "POST", headers, body: JSON.stringify({ targetID: "cli:missing:repair" }),
  })
  expect(activation.status).toBe(400)
  expect(await activation.json()).toMatchObject({ name: "ProviderDiscoveryTargetNotFoundError" })
  const dismissal = await app.request("/provider/discovery/dismiss", {
    method: "POST", headers, body: JSON.stringify({ fingerprints: ["discovery-repair"] }),
  })
  expect(dismissal.status).toBe(200)
  expect(await dismissal.json()).toMatchObject({ dismissedCount: 1 })
})
