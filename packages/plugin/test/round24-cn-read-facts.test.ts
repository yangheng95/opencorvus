import { expect, test } from "bun:test"
import { auditArtifactReadLocatorsFromFacts } from "../src/artifact/read-facts.js"

test("inline terminal windows must account for the exact resource size in bytes", () => {
  const locator = {
    source: "task_artifact_resource",
    ref: {
      snapshot: {
        schema_version: 2,
        project_id: "project",
        task_id: "task",
        snapshot_id: "00000000-0000-4000-8000-000000000000",
        manifest_sha256: "a".repeat(64),
      },
      tree: "assets",
      path: "note.txt",
      media_type: "text/plain",
      bytes: 2,
      sha256: "b".repeat(64),
    },
  } as const
  const request = { locator, byte_offset: 0, max_bytes: 2, delivery: "inline" } as const
  const read = (text: string) => {
    const bytes = new TextEncoder().encode(text).length
    const chunk = {
      locator,
      media_type: locator.ref.media_type,
      sha256: locator.ref.sha256,
      byte_start: 0,
      byte_end: bytes,
      total_bytes: bytes,
      next_offset: null,
      complete: true,
      attachment: false,
      text,
    }
    return auditArtifactReadLocatorsFromFacts([{ request, chunk }])
  }
  expect(read("a")).toEqual({ completeLocators: [], invalidLocators: [locator] })
  expect(read("é")).toEqual({ completeLocators: [locator], invalidLocators: [] })
})
