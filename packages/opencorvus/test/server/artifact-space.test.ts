import { afterEach, expect, test } from "bun:test"
import { ArtifactSpaceItem, ArtifactSpacePage, ArtifactSpacePinResult } from "@opencorvus-ai/transport-protocol"
import { interactiveSpaceEntryID } from "../../src/artifact-space/classify"
import { Identifier } from "../../src/id/id"
import { publishInteractiveArtifact } from "../../src/interactive-artifact/persist"
import type { InteractiveArtifactPayload } from "../../src/interactive-artifact/schema"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { Database } from "@/storage/db"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { recordEngineArtifact } from "../../src/engine/artifact"
import { createTask, publishResources } from "../fixture/conversation-artifact"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function publishInProject(directory: string, title: string, payload: InteractiveArtifactPayload) {
  return Instance.provide({
    directory,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title })
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "test-agent",
        time: { created: Date.now() },
        model: { providerID: "test", modelID: "test" },
      })
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "assistant",
        author: "test-agent",
        time: { created: Date.now(), completed: Date.now() + 1 },
        parentID: user.id,
        modelID: "test",
        providerID: "test",
        mode: "test",
        agent: "test-agent",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const record = await publishInteractiveArtifact({ sessionID: session.id, messageID: message.id, payload })
      return { sessionID: session.id, messageID: message.id, record, entryID: interactiveSpaceEntryID(session.id, record.id) }
    },
  })
}

test("GET /space/artifacts, GET /space/artifacts/:entryID, and PATCH /space/artifacts/:entryID/pin enforce contracts", async () => {
  await using first = await memoryProject("space-http-first")
  await using second = await memoryProject("space-http-second")

  const firstPublished = await publishInProject(first.path, "Design Session", {
    schemaVersion: "1",
    renderer: "document@1",
    title: "System Proposal",
    markdown: "# Proposal\nUnified artifact gallery.",
  })
  const secondPublished = await publishInProject(second.path, "Metrics Session", {
    schemaVersion: "1",
    renderer: "table@1",
    title: "KPI Metrics",
    columns: [{ id: "k", label: "Metric", dataType: "string" }],
    rows: [{ k: "Latency" }],
  })

  // Global list across projects (no directory header required).
  const listResp = await runOutsideInstanceContext(() => Server.App().request("/space/artifacts"))
  expect(listResp.status).toBe(200)
  const listPage = ArtifactSpacePage.parse(await listResp.json())
  expect(listPage.items).toHaveLength(2)
  expect(listPage.facets.total).toBe(2)
  expect(listPage.facets.projects).toHaveLength(2)

  // Filter by directory & category.
  const filteredResp = await runOutsideInstanceContext(() =>
    Server.App().request(
      `/space/artifacts?directory=${encodeURIComponent(second.path)}&category=spreadsheet`,
    ),
  )
  expect(filteredResp.status).toBe(200)
  const filteredPage = ArtifactSpacePage.parse(await filteredResp.json())
  expect(filteredPage.items).toHaveLength(1)
  expect(filteredPage.items[0]!.id).toBe(secondPublished.entryID)

  // Invalid partial cursor returns 400; sort=name without cursorName also returns 400.
  const badCursorResp = await runOutsideInstanceContext(() =>
    Server.App().request("/space/artifacts?cursorPinned=true"),
  )
  expect(badCursorResp.status).toBe(400)

  const missingNameCursorResp = await runOutsideInstanceContext(() =>
    Server.App().request(
      `/space/artifacts?sort=name&cursorPinned=false&cursorTime=1000&cursorID=${encodeURIComponent(firstPublished.entryID)}`,
    ),
  )
  expect(missingNameCursorResp.status).toBe(400)

  // Valid sort=name cursor pagination succeeds across pages.
  const namePage1Resp = await runOutsideInstanceContext(() =>
    Server.App().request("/space/artifacts?sort=name&limit=1"),
  )
  expect(namePage1Resp.status).toBe(200)
  const namePage1 = ArtifactSpacePage.parse(await namePage1Resp.json())
  expect(namePage1.items.map((item) => item.title)).toEqual(["KPI Metrics"])
  expect(namePage1.nextCursor?.name).toBe("kpi metrics")

  const namePage2Resp = await runOutsideInstanceContext(() =>
    Server.App().request(
      `/space/artifacts?sort=name&limit=1&cursorPinned=${namePage1.nextCursor!.pinned}&cursorTime=${namePage1.nextCursor!.time}&cursorName=${encodeURIComponent(namePage1.nextCursor!.name!)}&cursorID=${encodeURIComponent(namePage1.nextCursor!.id)}`,
    ),
  )
  expect(namePage2Resp.status).toBe(200)
  const namePage2 = ArtifactSpacePage.parse(await namePage2Resp.json())
  expect(namePage2.items.map((item) => item.title)).toEqual(["System Proposal"])
  expect(namePage2.nextCursor).toBeNull()

  // Single-entry read succeeds for existing entry and returns 404 for unknown entry.
  const detailResp = await runOutsideInstanceContext(() =>
    Server.App().request(`/space/artifacts/${encodeURIComponent(firstPublished.entryID)}`),
  )
  expect(detailResp.status).toBe(200)
  const detail = ArtifactSpaceItem.parse(await detailResp.json())
  expect(detail.title).toBe("System Proposal")
  expect(detail.locator.kind).toBe("interactive")

  const missingResp = await runOutsideInstanceContext(() =>
    Server.App().request("/space/artifacts/ia%3Ases_missing%3Aart_missing"),
  )
  expect(missingResp.status).toBe(404)

  // Pin succeeds in owning project and rejects cross-project directory with 404.
  const crossPinResp = await runOutsideInstanceContext(() =>
    Server.App().request(`/space/artifacts/${encodeURIComponent(firstPublished.entryID)}/pin`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-opencorvus-directory": second.path,
      },
      body: JSON.stringify({ pinned: true }),
    }),
  )
  expect(crossPinResp.status).toBe(404)

  const pinResp = await runOutsideInstanceContext(() =>
    Server.App().request(`/space/artifacts/${encodeURIComponent(firstPublished.entryID)}/pin`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "x-opencorvus-directory": first.path,
      },
      body: JSON.stringify({ pinned: true }),
    }),
  )
  expect(pinResp.status).toBe(200)
  const pinResult = ArtifactSpacePinResult.parse(await pinResp.json())
  expect(pinResult.pinned).toBe(true)
  expect(pinResult.entryID).toBe(firstPublished.entryID)

  const pinnedListResp = await runOutsideInstanceContext(() =>
    Server.App().request("/space/artifacts?pinnedOnly=true"),
  )
  expect(pinnedListResp.status).toBe(200)
  const pinnedPage = ArtifactSpacePage.parse(await pinnedListResp.json())
  expect(pinnedPage.items.map((item) => item.id)).toEqual([firstPublished.entryID])
})

test("GET /work-ledger/events emits space.artifact-changed when an artifact is published and pinned", async () => {
  await using project = await memoryProject("space-http-sse")

  const abort = new AbortController()
  const sseResp = await runOutsideInstanceContext(() =>
    Server.App().request("/work-ledger/events", { signal: abort.signal }),
  )
  expect(sseResp.status).toBe(200)
  const reader = sseResp.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const events: Array<{ type: string; entryID?: string; action?: string; sequence: number }> = []

  const readUntil = async (predicate: () => boolean) => {
    const deadline = Date.now() + 8_000
    while (!predicate() && Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) => setTimeout(() => resolve({ done: true, value: undefined }), 1_000)),
      ])
      if (next.done || !next.value) continue
      buffer += decoder.decode(next.value, { stream: true })
      const chunks = buffer.split("\n\n")
      buffer = chunks.pop() ?? ""
      for (const chunk of chunks) {
        const line = chunk.split("\n").find((row) => row.startsWith("data:"))
        if (!line) continue
        events.push(JSON.parse(line.slice(5).trim()))
      }
    }
  }

  try {
    await readUntil(() => events.some((event) => event.type === "work-ledger.connected"))

    const published = await publishInProject(project.path, "Live Stream Session", {
      schemaVersion: "1",
      renderer: "code@1",
      title: "Live Snippet",
      language: "typescript",
      source: "export const live = 1\n",
      editable: false,
    })

    await readUntil(() =>
      events.some((event) => event.type === "space.artifact-changed" && event.entryID === published.entryID && event.action === "upserted"),
    )
    expect(
      events.some(
        (event) =>
          event.type === "space.artifact-changed" && event.entryID === published.entryID && event.action === "upserted",
      ),
    ).toBe(true)

    const pinResp = await runOutsideInstanceContext(() =>
      Server.App().request(`/space/artifacts/${encodeURIComponent(published.entryID)}/pin`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-opencorvus-directory": project.path,
        },
        body: JSON.stringify({ pinned: true }),
      }),
    )
    expect(pinResp.status).toBe(200)

    await readUntil(() =>
      events.some((event) => event.type === "space.artifact-changed" && event.entryID === published.entryID && event.action === "pinned"),
    )
    expect(
      events.some(
        (event) =>
          event.type === "space.artifact-changed" && event.entryID === published.entryID && event.action === "pinned",
      ),
    ).toBe(true)

    const local = events.filter(event => event.type === "space.artifact-changed")
    expect(local.map(event => event.action)).toEqual(["upserted", "pinned"])
    expect(local[1]!.sequence).toBeGreaterThan(local[0]!.sequence)
    const peer = Bun.spawn([process.execPath, "-e", `
      import { Database } from "./src/storage/db"
      import { ArtifactSpace } from "./src/artifact-space"
      if (Database.Path() !== process.env.SPACE_TEST_DATABASE) throw new Error("Wrong peer database")
      const item = ArtifactSpace.get(process.env.SPACE_TEST_ENTRY)
      ArtifactSpace.setPin({ entryID: item.id, directory: item.directory, projectID: item.projectID, pinned: false })
      await Database.awaitEffectIdle(10000)
      Database.close()
    `], {
      env: { ...process.env, SPACE_TEST_DATABASE: Database.Path(), SPACE_TEST_ENTRY: published.entryID },
      stderr: "pipe", stdout: "ignore",
    })
    const [exit, diagnostic] = await Promise.all([peer.exited, new Response(peer.stderr).text()])
    if (exit !== 0) throw new Error(diagnostic)
    await readUntil(() => events.some(event => event.type === "space.artifact-changed" && event.sequence > local[1]!.sequence))
    const changes = events.filter(event => event.type === "space.artifact-changed")
    expect(changes.map(event => [event.entryID, event.action, event.sequence])).toEqual(
      Database.allFinalized<{ entry_id: string; action: string; revision: number }>(
        "SELECT entry_id, action, revision FROM artifact_space_change ORDER BY revision",
      ).map(row => [row.entry_id, row.action, row.revision]),
    )
    expect(changes[2]).toMatchObject({ entryID: published.entryID, action: "pinned" })
  } finally {
    abort.abort()
    await reader.cancel().catch(() => undefined)
  }
})

test("Space task_resource locator round-trips real snapshot bytes via POST /task/:taskID/artifact-read", async () => {
  await using project = await memoryProject("space-http-task-read")
  const csvText = "account,quarter,revenue\nEnterprise,Q4,52.3\nSMB,Q4,18.9\n"
  const task = await createTask(project.path, "Quarterly Revenue Ledger Task")
  const publication = await publishResources(task.scope, [
    { path: "finance/q4-revenue.csv", mediaType: "text/csv", bytes: Buffer.from(csvText, "utf8") },
  ])
  recordEngineArtifact({
    taskID: task.taskID,
    kind: "expert_output",
    label: "Q4 Ledger Export",
    payload: {
      schema_version: 1,
      artifact_type: "finance/q4-ledger",
      producer: { owner_kind: "core", component_id: "ledger-worker", operation_id: "op_ledger_1" },
      payload: { rows: 2 },
      source_artifact_locators: [],
      observed_artifact_locators: [],
      resources: publication.artifacts,
    },
  })

  const spaceResp = await runOutsideInstanceContext(() =>
    Server.App().request(`/space/artifacts?directory=${encodeURIComponent(project.path)}&ownerKind=task`),
  )
  expect(spaceResp.status).toBe(200)
  const page = ArtifactSpacePage.parse(await spaceResp.json())
  expect(page.items).toHaveLength(1)
  const item = page.items[0]!
  expect(item.title).toBe("q4-revenue.csv")
  expect(item.category).toBe("spreadsheet")
  expect(item.locator.kind).toBe("task_resource")
  if (item.locator.kind !== "task_resource") return

  const readResp = await runOutsideInstanceContext(() =>
    Server.App().request(`/task/${encodeURIComponent(item.locator.taskID)}/artifact-read`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-opencorvus-directory": project.path,
      },
      body: JSON.stringify({
        locator: item.locator.locator,
        byte_offset: 0,
        max_bytes: 65_536,
      }),
    }),
  )
  expect(readResp.status).toBe(200)
  expect(await readResp.text()).toBe(csvText)
  expect(readResp.headers.get("etag")).toBe(`"sha256:${publication.artifacts[0]!.sha256}"`)
})

test("Physical DELETE /session/:sessionID emits space.artifact-changed removed SSE and 404s deleted entry", async () => {
  await using project = await memoryProject("space-http-delete-sse")
  const published = await publishInProject(project.path, "Ephemeral Chat Session", {
    schemaVersion: "1",
    renderer: "document@1",
    title: "Temporary Memo",
    markdown: "# Temporary",
  })

  const beforeGet = await runOutsideInstanceContext(() =>
    Server.App().request(`/space/artifacts/${encodeURIComponent(published.entryID)}`),
  )
  expect(beforeGet.status).toBe(200)

  const abort = new AbortController()
  const sseResp = await runOutsideInstanceContext(() =>
    Server.App().request("/work-ledger/events", { signal: abort.signal }),
  )
  expect(sseResp.status).toBe(200)
  const reader = sseResp.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  const events: Array<{ type: string; action?: string }> = []

  const readUntil = async (predicate: () => boolean, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs
    while (!predicate() && Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: undefined }), 150),
        ),
      ])
      if (next.done || !next.value) continue
      buffer += decoder.decode(next.value, { stream: true })
      const chunks = buffer.split("\n\n")
      buffer = chunks.pop() ?? ""
      for (const chunk of chunks) {
        const line = chunk
          .split("\n")
          .find((entry) => entry.startsWith("data:"))
        if (!line) continue
        events.push(JSON.parse(line.slice(5).trim()))
      }
    }
  }

  try {
    await readUntil(() => events.some((event) => event.type === "work-ledger.connected"))

    const delResp = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${encodeURIComponent(published.sessionID)}`, {
        method: "DELETE",
        headers: { "x-opencorvus-directory": project.path },
      }),
    )
    expect(delResp.status).toBe(200)

    await readUntil(() =>
      events.some((event) => event.type === "space.artifact-changed" && event.action === "removed"),
    )
    expect(
      events.some((event) => event.type === "space.artifact-changed" && event.action === "removed"),
    ).toBe(true)

    const afterGet = await runOutsideInstanceContext(() =>
      Server.App().request(`/space/artifacts/${encodeURIComponent(published.entryID)}`),
    )
    expect(afterGet.status).toBe(404)

    const afterList = await runOutsideInstanceContext(() =>
      Server.App().request(`/space/artifacts?directory=${encodeURIComponent(project.path)}`),
    )
    expect(afterList.status).toBe(200)
    expect(ArtifactSpacePage.parse(await afterList.json()).items).toEqual([])
  } finally {
    abort.abort()
    await reader.cancel().catch(() => undefined)
  }
})
