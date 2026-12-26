import { expect, test } from "bun:test"
import type { TaskArtifactRef, TaskArtifactSnapshotManifest } from "@opencorvus-ai/plugin/task-artifact"
import { ArtifactDocumentReferenceError, resolveArtifactDocumentFileLink, resolveArtifactDocumentReference } from "../src/services/artifact-document-reference"

const snapshot: TaskArtifactRef["snapshot"] = {
  schema_version: 2, project_id: "project-delivery", task_id: "task-delivery",
  snapshot_id: "13ff9e2c-aded-5e82-a719-ddb2183e9604", manifest_sha256: "a".repeat(64),
}
const files = [
  { path: "delivery/docs/原件#%.md", media_type: "text/markdown", bytes: 717, sha256: "b".repeat(64) },
  { path: "delivery/data/补货 清单.csv", media_type: "text/csv", bytes: 205, sha256: "c".repeat(64) },
  { path: "delivery/data/核验 汇总.json", media_type: "application/json", bytes: 996, sha256: "d".repeat(64) },
  { path: "delivery/docs/附录/计算 说明.md", media_type: "text/markdown", bytes: 622, sha256: "e".repeat(64) },
  { path: "delivery/docs/%E5#%.txt", media_type: "text/plain", bytes: 21, sha256: "f".repeat(64) },
  { path: "delivery/src/汇总 程序.py", media_type: "text/x-python", bytes: 4282, sha256: "1".repeat(64) },
  { path: "delivery/src/汇总:65.py", media_type: "text/x-python", bytes: 88, sha256: "2".repeat(64) },
]
const source: TaskArtifactRef = { snapshot, tree: "resources", ...files[0]! }
const manifest: TaskArtifactSnapshotManifest = {
  schema_version: 2, snapshot_kind: "catalog", project_id: snapshot.project_id,
  task_id: snapshot.task_id, snapshot_id: snapshot.snapshot_id,
  publication_sequence: 5, created_at_ms: 1796294643700,
  producer: { owner_kind: "core", component_id: "document-reader", operation_id: "publish" },
  trees: {
    resources: { files },
    other: { files: [{ ...files[1]!, bytes: 9, sha256: "9".repeat(64) },
      { ...files[1]!, path: "delivery/data/other.csv" }] },
  },
}

test.each([
  ["../data/补货%20清单.csv", 1, ""],
  ["../data/核验%20汇总.json", 2, ""],
  ["附录/计算%20说明.md#补货口径", 3, "#%E8%A1%A5%E8%B4%A7%E5%8F%A3%E5%BE%84"],
  ["./附录/../原件%23%25.md#补货汇总", 0, "#%E8%A1%A5%E8%B4%A7%E6%B1%87%E6%80%BB"],
  ["%25E5%23%25.txt", 4, ""],
])("document URI %s selects the complete immutable resource and encoded section", (reference, index, fragment) => {
  expect(resolveArtifactDocumentReference(source, manifest, reference as string)).toEqual({
    ref: { snapshot, tree: "resources", ...files[index as number]! }, fragment,
  })
})

test("an appendix return link resolves from its own parent in the original snapshot", () => {
  const appendix: TaskArtifactRef = { snapshot, tree: "resources", ...files[3]! }
  expect(resolveArtifactDocumentReference(appendix, manifest, "../原件%23%25.md#补货汇总")).toEqual({
    ref: source, fragment: "#%E8%A1%A5%E8%B4%A7%E6%B1%87%E6%80%BB",
  })
})

test.each([
  ["../data/other.csv", "RESOURCE_NOT_FOUND"],
  ["../data/missing.csv", "RESOURCE_NOT_FOUND"],
  ["C:/project/data.csv", "INVALID_REFERENCE"],
  ["../data/%FF.csv", "INVALID_REFERENCE"],
])("document URI %s returns the explicit %s error", (reference, code) => {
  try {
    resolveArtifactDocumentReference(source, manifest, reference)
    throw new Error("Expected the documented reference error")
  } catch (error) {
    expect(error).toBeInstanceOf(ArtifactDocumentReferenceError)
    expect(error).toMatchObject({ name: "ArtifactDocumentReferenceError", code, reference })
  }
})

test("a different snapshot ID reports an identity mismatch", () => {
  expect(() => resolveArtifactDocumentReference(source, { ...manifest, snapshot_id: "13ff9e2c-aded-5e82-a719-ddb2183e9605" }, "../data/补货%20清单.csv"))
    .toThrow(new ArtifactDocumentReferenceError("SNAPSHOT_MISMATCH", "../data/补货%20清单.csv"))
})

test.each([
  ["../src/汇总%20程序.py#L15-L18", 5, { startLine: 15, endLine: 18 }],
  ["../src/汇总%20程序.py:65:1", 5, { startLine: 65, endLine: 65, startColumn: 1 }],
  ["../src/汇总%20程序.py:15–18", 5, { startLine: 15, endLine: 18 }],
  ["../src/汇总%3A65.py:9", 6, { startLine: 9, endLine: 9 }],
  ["附录/计算%20说明.md#补货口径", 3, { markdownSection: "%E8%A1%A5%E8%B4%A7%E5%8F%A3%E5%BE%84" }],
  ["附录/计算%20说明.md#L2-L4", 3, { startLine: 2, endLine: 4 }],
  ["../data/补货%20清单.csv", 1, undefined],
  ["%25E5%23%25.txt:3:2", 4, { startLine: 3, endLine: 3, startColumn: 2 }],
])("file link %s retains complete immutable identity and its canonical location", (reference, index, location) => {
  expect(resolveArtifactDocumentFileLink(source, manifest, reference)).toEqual({
    ref: { snapshot, tree: "resources", ...files[index]! }, location,
  })
})
