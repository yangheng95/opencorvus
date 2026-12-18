import { describe, expect, test } from "bun:test"
import type { TaskArtifactRef, TaskArtifactSnapshotManifest } from "@opencorvus-ai/plugin/task-artifact"
import { buildSnapshotHtmlPreviewDocument } from "../src/services/snapshot-html"
import type { ArtifactReadLocator, ConversationArtifactContent } from "../src/services/conversation-artifact"

describe("snapshot multi-file HTML preview builder", () => {
  test("inlines sibling CSS, JS, and PNG image from the same immutable TaskArtifactSnapshot", async () => {
    const snapshot = {
      project_id: "prj_demo",
      task_id: "tsk_demo",
      snapshot_id: "snap_demo",
      schema_version: "1" as const,
    }
    const cssFile = { path: "site/styles.css", media_type: "text/css", bytes: 28, sha256: "b".repeat(64) }
    const jsFile = { path: "site/app.js", media_type: "text/javascript", bytes: 24, sha256: "c".repeat(64) }
    const imgFile = { path: "site/assets/logo.png", media_type: "image/png", bytes: 4, sha256: "d".repeat(64) }
    const htmlFile = { path: "site/index.html", media_type: "text/html", bytes: 180, sha256: "a".repeat(64) }
    const source: TaskArtifactRef = { snapshot, tree: "output", ...htmlFile }

    const manifest: TaskArtifactSnapshotManifest = {
      ...snapshot,
      created_at: 1_700_000_000_000,
      trees: {
        output: {
          files: [htmlFile, cssFile, jsFile, imgFile],
        },
      },
    }

    const html = [
      "<!doctype html>",
      "<html><head>",
      '<link rel="stylesheet" href="./styles.css">',
      "</head><body>",
      '<img src="./assets/logo.png" alt="Logo">',
      '<script src="./app.js"></script>',
      "</body></html>",
    ].join("\n")

    const payloads = new Map<string, ConversationArtifactContent>([
      [
        "manifest",
        {
          locator: { source: "task_artifact_snapshot", snapshot },
          mediaType: "application/json",
          sha256: "0".repeat(64),
          totalBytes: JSON.stringify(manifest).length,
          text: JSON.stringify(manifest),
          bytes: new TextEncoder().encode(JSON.stringify(manifest)),
        },
      ],
      [
        "site/styles.css",
        {
          locator: { source: "task_artifact_resource", ref: { snapshot, tree: "output", ...cssFile } },
          mediaType: "text/css",
          sha256: cssFile.sha256,
          totalBytes: 28,
          text: "body { color: #123456; }",
          bytes: new TextEncoder().encode("body { color: #123456; }"),
        },
      ],
      [
        "site/app.js",
        {
          locator: { source: "task_artifact_resource", ref: { snapshot, tree: "output", ...jsFile } },
          mediaType: "text/javascript",
          sha256: jsFile.sha256,
          totalBytes: 24,
          text: "console.log('snapshot-ok')",
          bytes: new TextEncoder().encode("console.log('snapshot-ok')"),
        },
      ],
      [
        "site/assets/logo.png",
        {
          locator: { source: "task_artifact_resource", ref: { snapshot, tree: "output", ...imgFile } },
          mediaType: "image/png",
          sha256: imgFile.sha256,
          totalBytes: 4,
          bytes: new Uint8Array([137, 80, 78, 71]),
        },
      ],
    ])

    const built = await buildSnapshotHtmlPreviewDocument({
      html,
      source,
      taskID: "tsk_demo",
      directory: "/repo",
      readArtifact: async (locator: ArtifactReadLocator) => {
        if (locator.source === "task_artifact_snapshot") return payloads.get("manifest")!
        const ref = locator.ref as TaskArtifactRef
        const hit = payloads.get(ref.path)
        if (!hit) throw new Error(`Missing mock snapshot file ${ref.path}`)
        return hit
      },
    })

    expect(built.missing).toEqual([])
    expect(built.html).toContain("data:text/css;charset=utf-8")
    expect(built.html).toContain("data:text/javascript;charset=utf-8")
    expect(built.html).toContain("data:image/png;base64,iVBORw==")
  })
})
