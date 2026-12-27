import { expect, test } from "bun:test"
import { auditArtifactReadLocatorsFromFacts } from "../src/artifact/read-facts.js"

test("each verified read window carries exactly the requested delivery form", () => {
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
  const base = {
    locator,
    byte_start: 0,
    byte_end: 2,
    total_bytes: 2,
    complete: true,
    next_offset: null,
    sha256: locator.ref.sha256,
    media_type: locator.ref.media_type,
    attachment: false,
  }
  const text = "ok"
  const materialized_path = "/owned/note.txt"
  for (const delivery of ["inline", "materialized_file"] as const) {
    const request = { locator, delivery, byte_offset: 0, max_bytes: 2 }
    const chunk = delivery === "inline" ? { ...base, text } : { ...base, materialized_path }
    expect(auditArtifactReadLocatorsFromFacts([{ request, chunk }]).completeLocators).toEqual([locator])
    const mixed = { ...base, text, materialized_path }
    expect(auditArtifactReadLocatorsFromFacts([{ request, chunk: mixed }]).invalidLocators).toEqual([locator])
  }
})
