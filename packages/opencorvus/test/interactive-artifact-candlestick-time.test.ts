import { afterEach, expect, test } from "bun:test"
import { Identifier } from "../src/id/id"
import { findInteractiveArtifact, publishInteractiveArtifact } from "../src/interactive-artifact/persist"
import { InteractiveArtifactPayload } from "../src/interactive-artifact/schema"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function publicationOwner() {
  const session = await Session.create({ kind: "assistant", title: "Interval source ownership" })
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user",
    time: { created: 1 }, agent: "coding", model: { providerID: "fixture", modelID: "fixture" },
  })
  const message = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id, parentID: user.id,
    role: "assistant", author: "coding", agent: "coding", time: { created: 2 },
    providerID: "fixture", modelID: "fixture", path: { cwd: Instance.directory, root: Instance.directory }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  })
  return { sessionID: session.id, messageID: message.id }
}

const intervals = [
  { time: 300, open: 20.5, high: 20.535, low: 20.48, close: 20.515, volume: 0 },
  { time: 100, open: 20, high: 20.035, low: 19.98, close: 20.015 },
  { time: 200, open: 20.2, high: 20.235, low: 20.18, close: 20.215, volume: 12 },
]

test("publishes and reads all interval values in their original arrival order", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const owner = await publicationOwner()
    const payload = { schemaVersion: "1" as const, renderer: "candlestick@1" as const, title: "Original interval sequence", series: intervals }
    const published = await publishInteractiveArtifact({ ...owner, payload })
    expect(findInteractiveArtifact({ sessionID: owner.sessionID, artifactID: published.id, projectID: Instance.project.id }))
      .toStrictEqual({ ...published, payload })
  } })
})

test("publishing two independent observations at one time returns the exact source conflict", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const owner = await publicationOwner()
    await expect(publishInteractiveArtifact({
      ...owner,
      payload: { schemaVersion: "1", renderer: "candlestick@1", title: "Conflicting intervals", series: [...intervals, { ...intervals[1], open: 20.01 }] },
    })).rejects.toMatchObject({
      name: "InteractiveArtifactCandlestickTimeConflictError",
      data: {
        time: 100,
        rows: [2, 4],
        message: "Candlestick rows 2 and 4 share time 100. Each time can represent only one interval; use a table to preserve separate same-time observations without merging or changing timestamps.",
      },
    })
  } })
})

test("publishes and reads the inclusive date boundary in complete original order", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const owner = await publicationOwner()
    const payload = { schemaVersion: "1" as const, renderer: "candlestick@1" as const, title: "Supported date boundary",
      series: [{ ...intervals[0], time: 8_640_000_000_000 }, { ...intervals[1], time: 8_639_999_999_100 }] }
    const published = await publishInteractiveArtifact({ ...owner, payload })
    expect(findInteractiveArtifact({ sessionID: owner.sessionID, artifactID: published.id, projectID: Instance.project.id }))
      .toStrictEqual({ ...published, payload })
  } })
})

test("publishing an unsupported date returns its exact original row and supported maximum", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const owner = await publicationOwner()
    await expect(publishInteractiveArtifact({ ...owner, payload: {
      schemaVersion: "1", renderer: "candlestick@1", title: "Original unsupported timestamp",
      series: [intervals[0], { ...intervals[1], time: 9_000_000_000_000 }],
    } })).rejects.toMatchObject({
      name: "InteractiveArtifactCandlestickTimeRangeError",
      data: {
        time: 9_000_000_000_000, row: 2, maxTime: 8_640_000_000_000,
        message: "Candlestick row 2 has time 9000000000000 Unix seconds, exceeding the supported date maximum 8640000000000. Preserve the original timestamp in the source.",
      },
    })
  } })
})

test("canonical historical parsing preserves a complete source beyond the publication date range", () => {
  const payload = { schemaVersion: "1" as const, renderer: "candlestick@1" as const, title: "Original date record",
    series: [intervals[0], { ...intervals[1], time: 9_000_000_000_000 }] }
  expect(InteractiveArtifactPayload.parse(payload)).toStrictEqual(payload)
})
