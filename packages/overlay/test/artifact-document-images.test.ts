import { expect, test } from "bun:test"
import type { TaskArtifactRef, TaskArtifactSnapshotManifest } from "@opencorvus-ai/plugin/task-artifact"
import { resolveArtifactDocumentImage } from "../src/services/artifact-document-images"
import { ArtifactDocumentReferenceError } from "../src/services/artifact-document-reference"

const snapshot: TaskArtifactRef["snapshot"] = {
  schema_version: 2,
  project_id: "project-delivery",
  task_id: "task-delivery",
  snapshot_id: "728bb480-bbfa-5635-a8ee-b542d6f622c1",
  manifest_sha256: "a".repeat(64),
}
const file = (path: string, media_type = "image/png", bytes = 593, sha256 = "b".repeat(64)) => ({
  path,
  media_type,
  bytes,
  sha256,
})
const files = [
  file("delivery/docs/assets/%E5.png"),
  file("delivery/docs/assets/a#b%c.png"),
  file("delivery/docs/assets/bare%score.png"),
  file("delivery/docs/assets/现场 概览.png"),
  file("delivery/docs/原件#%.md", "text/markdown", 950, "e".repeat(64)),
  file("delivery/figures/数量 对比.png", "image/png", 416, "c".repeat(64)),
  file("delivery/summary.json", "application/json", 1900),
]
const manifest: TaskArtifactSnapshotManifest = {
  schema_version: 2,
  snapshot_kind: "catalog",
  project_id: snapshot.project_id,
  task_id: snapshot.task_id,
  snapshot_id: snapshot.snapshot_id,
  publication_sequence: 2,
  created_at_ms: 1796289381252,
  producer: { owner_kind: "core", component_id: "document-reader", operation_id: "publish" },
  trees: {
    other: {
      files: [
        file("delivery/docs/assets/foreign.png"),
        file("delivery/docs/assets/现场 概览.png", "image/png", 99, "d".repeat(64)),
      ],
    },
    resources: { files },
  },
}
const source: TaskArtifactRef = {
  snapshot,
  tree: "resources",
  path: "delivery/docs/原件#%.md",
  media_type: "text/markdown",
  bytes: 950,
  sha256: "e".repeat(64),
}

test.each([
  ["assets/现场%20概览.png", files[3]!, ""],
  ["../figures/数量%20对比.png", files[5]!, ""],
  ["./assets/../assets/现场%20概览.png?download=1#view", files[3]!, "#view"],
  ["assets/a%23b%25c.png", files[1]!, ""],
  ["assets/%E7%8E%B0%E5%9C%BA%20%E6%A6%82%E8%A7%88.png", files[3]!, ""],
  ["assets/%25E5.png", files[0]!, ""],
  ["assets/bare%score.png", files[2]!, ""],
])("relative document image %s returns its complete same-tree resource identity", (reference, target, fragment) => {
  expect(resolveArtifactDocumentImage(source, manifest, reference)).toEqual({
    ref: { snapshot, tree: "resources", ...target },
    fragment,
  })
})

test.each([
  ["assets/missing.png", "RESOURCE_NOT_FOUND"],
  ["assets/foreign.png", "RESOURCE_NOT_FOUND"],
  ["../summary.json", "RESOURCE_NOT_IMAGE"],
  ["https://example.invalid/image.png", "INVALID_REFERENCE"],
  ["/image.png", "INVALID_REFERENCE"],
  ["//example.invalid/image.png", "INVALID_REFERENCE"],
  ["#image", "INVALID_REFERENCE"],
  ["assets/a%2Fb.png", "INVALID_REFERENCE"],
  ["assets/a%5Cb.png", "INVALID_REFERENCE"],
  ["assets\\image.png", "INVALID_REFERENCE"],
  ["assets/%FF.png", "INVALID_REFERENCE"],
])("image reference %s reports the explicit %s contract", (reference, code) => {
  const error = (() => {
    try {
      resolveArtifactDocumentImage(source, manifest, reference)
    } catch (error) {
      return error
    }
  })()
  expect(error).toBeInstanceOf(ArtifactDocumentReferenceError)
  expect(error).toMatchObject({ name: "ArtifactDocumentReferenceError", code, reference })
})

test.each(["project_id", "task_id", "snapshot_id"] as const)(
  "different manifest %s reports snapshot identity mismatch",
  (field) => {
    expect(() =>
      resolveArtifactDocumentImage(
        source,
        { ...manifest, [field]: "11111111-1111-5111-8111-111111111111" },
        "assets/现场%20概览.png",
      ),
    ).toThrow(new ArtifactDocumentReferenceError("SNAPSHOT_MISMATCH", "assets/现场%20概览.png"))
  },
)
