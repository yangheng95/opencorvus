import { expect, test } from "bun:test"
import { ArtifactSpaceChangedEvent, artifactSpaceRemovalScope, WorkLedgerEvent } from "../src/index"

const removal = {
  type: "space.artifact-changed",
  sourceType: "artifact-space.changed",
  projectID: "project-a",
  directory: "D:/a",
  action: "removed",
  sequence: 14,
} as const

test("a project-only removal invalidates the window while explicit project deletion owns the whole project", () => {
  const invalidation = ArtifactSpaceChangedEvent.parse(removal)
  const deletion = ArtifactSpaceChangedEvent.parse({ ...removal, sourceType: "project.deleted" })
  expect([invalidation, deletion].map(artifactSpaceRemovalScope)).toEqual(["invalidate", "project"])
})

test("work ledger preserves exact entry, artifact and owner identities across removal events", () => {
  const identities = [
    { entryID: "entry-a" },
    { artifactID: "artifact-a", sessionID: "session-a" },
    { sessionID: "session-b" },
    { taskID: "task-a" },
  ]
  const events = identities.map(identity => WorkLedgerEvent.parse({ ...removal, ...identity }))
  expect(events).toEqual(identities.map(identity => ({ ...removal, ...identity })))
  expect(events.map(event => {
    if (event.type !== "space.artifact-changed") throw new TypeError("Expected an artifact change")
    return artifactSpaceRemovalScope(event)
  })).toEqual(["entry", "artifact", "owner", "owner"])
})
