import { afterEach, expect, test } from "bun:test"
import {
  CONVERSATION_ACTIVITY_ITEM_BYTES,
  projectConversationAgentActivityPart,
} from "@opencorvus-ai/transport-protocol"
import { Instance } from "../../src/project/instance"
import { Server } from "../../src/server/server"
import { TaskConversationHydration } from "../../src/engine/model"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { longConversation } from "../fixture/long-conversation"

afterEach(resetMemoryDatabase)

test("one deeply nested tool preview retains status within the encoded byte budget", () => {
  const input = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i, Array(8).fill("测".repeat(4000))]))
  const item = projectConversationAgentActivityPart({
    id: "prt_run",
    messageID: "msg_run",
    orderKey: "part:1",
    tool: "report",
    type: "tool",
    state: { status: "completed", input, metadata: input, output: "x".repeat(10000) },
  })
  expect(item).toMatchObject({ type: "tool", tool: "report", state: { status: "completed" } })
  expect(Buffer.byteLength(JSON.stringify(item))).toBeLessThanOrEqual(CONVERSATION_ACTIVITY_ITEM_BYTES)
})

test("609 rounds and 1561 large logs hydrate a pageable conversation and resolve exact artifact bytes", async () => {
  await using project = await memoryProject()
  const { taskID, last, payload, turns } = await Instance.provide({ directory: project.path, fn: longConversation })
  const headers = { "x-opencorvus-directory": project.path }
  const get = (suffix: string) => Server.App().request(`/task/${taskID}/conversation${suffix}`, { headers })
  const start = performance.now()
  const response = await get("?tail_limit=80")
  const bytes = await response.arrayBuffer()
  console.info("Task conversation", { ms: Math.round(performance.now() - start), bytes: bytes.byteLength })
  const raw = JSON.parse(new TextDecoder().decode(bytes))
  expect(response.status, JSON.stringify(raw).slice(0, 300)).toBe(200)
  const page = TaskConversationHydration.parse(raw)
  const short = TaskConversationHydration.parse(await (await get("?tail_limit=8")).json())
  expect(short.activity).toEqual(page.activity)
  const failure = page.events.find((event) => event.type === "task.infrastructure.failed")
  expect(failure?.causation_id).toEqual(failure?.correlation_id)
  expect(failure?.causation_id).toEqual(expect.stringMatching(/^art/))
  expect(page.transcript).toHaveLength(80)
  expect(page.history.hasMore).toBe(true)
  expect(page.board.executionProjection.total).toBe(turns.length)
  expect(page.board.executionProjection.occurrences).toHaveLength(80)
  expect(page.agentView.topLevelExecutionIDs).toEqual(turns.slice(-80).map((row) => row.input))
  expect(page.agentView.sessions.at(-1)).toMatchObject({
    inputMessageID: last.input,
    status: "completed",
    activity: [{ type: "text", messageID: last.reply }],
  })
  expect(bytes.byteLength).toBeLessThan(1024 * 1024)
  expect(page.board.artifacts).toHaveLength(80)
  const latest = page.board.artifacts.at(-1)!
  expect(latest).toMatchObject({ label: "Log 1560", locator: { source: "engine_artifact", artifact_id: latest.id } })
  const board = await (await get("/board")).json()
  expect(board.artifacts).toEqual(page.board.artifacts)
  const sessionID = page.transcript.at(-1)!.info.sessionID
  const member = await (await get(`/session/${sessionID}?limit=12`)).json()
  expect(member.history).toMatchObject({ hasMore: true, oldestMessageID: turns.at(-6)!.input, limit: 12 })
  expect(member.transcript.map((row: { info: { id: string } }) => row.info.id)).toEqual(turns.slice(-6).flatMap(t => [t.input, t.reply]))
  const cursor = new URLSearchParams({
    before: String(member.history.oldestTimestamp),
    before_order_key: member.history.oldestOrderKey,
    before_id: member.history.oldestMessageID,
    limit: "12",
  })
  const older = await (await get(`/session/${sessionID}?${cursor}`)).json()
  expect(older.transcript.map((row: { info: { id: string } }) => row.info.id)).toEqual(turns.slice(-12, -6).flatMap(t => [t.input, t.reply]))
  const search = await (await get("/history?limit=12")).json()
  expect(search.history).toEqual(member.history)
  expect(search.turnArtifacts).toEqual(page.turnArtifacts)
  const sessionPage = await Server.App().request(`/session/${sessionID}/conversation/history?scope=session&limit=12`, { headers })
  expect((await sessionPage.json()).history).toEqual(member.history)
  const previous = await (
    await get(
      `/history?${new URLSearchParams({
        before: String(page.history.oldestTimestamp),
        before_order_key: page.history.oldestOrderKey!,
        limit: "160",
      })}`,
    )
  ).json()
  expect(previous.transcript[0].info.id).toBe(turns.at(-120)!.input)
  expect(previous.agentView.topLevelExecutionIDs).toEqual(turns.slice(-120, -40).map((row) => row.input))
  expect(page.turnArtifacts).toMatchObject([{ scope: "task", messageID: last.reply, userMessageID: last.input }])
  const manifest = await Server.App().request(`/task/${taskID}/turn-artifacts`, { headers })
  expect(await manifest.json()).toEqual(page.turnArtifacts)
  const details = await Server.App().request(`/task/${taskID}/turn-artifacts/detail?scope=task&message_ids=${last.reply}`, { headers })
  expect(await details.json()).toMatchObject([{ messageID: last.reply, entries: [{ label: "Track A report" }] }])
  const content = await Server.App().request(`/task/${taskID}/artifact-read`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ locator: latest.locator, byte_offset: 0, max_bytes: 65536 }),
  })
  expect(await content.json()).toEqual(payload)
}, 120_000)
