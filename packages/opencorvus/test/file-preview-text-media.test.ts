import { afterEach, expect, test } from "bun:test"
import { Instance } from "@/project/instance"
import { AttachmentStore } from "@/storage/attachment-store"
import { canonicalPublishableInteractiveArtifactFromToolPayload } from "@/interactive-artifact/schema"
import { PublishInteractiveArtifactParameters } from "@/tool/publish-interactive-artifact"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

for (const [mime, filename, text] of [
  ["application/octet-stream", "source.py", 'print("附件原件")\n'],
  ["application/octet-stream", "雾湾周转站 #61.geojson", '{"type":"FeatureCollection","features":[]}\n'],
  ["application/octet-stream", "回收顺序.MMD", "flowchart LR\n  W2[西埠] --> S1[南栈]\n"],
  ["application/octet-stream", "库存变化.patch", "--- west.txt\n+++ west.txt\n@@ -1 +1 @@\n-west=18\n+west=16\n"],
  ["application/octet-stream", "交接计算.ipynb", '{"nbformat":4,"nbformat_minor":5,"metadata":{},"cells":[]}\n'],
  ["application/xml", "report.xml", "<report><net>35.60</net></report>\n"],
  ["application/schema+json", "schema.json", '{"type":"string"}\n'],
  ["application/javascript", "source.js", 'export const total = "35.60"\n'],
  ["text/x-python", "existing.py", "pass\n"],
  ["application/json", "existing.json", '{"ready":true}\n'],
  ["application/octet-stream", "日志 #14 [原件]+%20.jsonl", '{"id":"9007199254746001","note":"CAFÉ-Ω 中文"}\n{"phase":"READY"}\n'],
  ["application/octet-stream", "记录 #15 [对照]+%20.NDJSON", '{"id":"9007199254746002"}\r\n{"phase":"DONE"}\r\n'],
  ["application/jsonl", "original.data", '{"value":"6.60"}\n{"value":"20.10"}\n'],
  ["application/x-ndjson; charset=utf-8", "original.data", '{"note":"中文 # [] + %20"}\n'],
] as const) {
  test(`text preview preserves the canonical ${mime} original ${filename}`, async () => {
    await using project = await memoryProject("file-preview-text-media")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const bytes = Buffer.from(text)
        const source = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
        const input = {
          artifact: { schemaVersion: "1", title: "Original review", content: { renderer: "file-preview@1", kind: "text", source } },
        } as const
        const accepted = PublishInteractiveArtifactParameters.parse(input)
        expect(accepted).toEqual(input)
        expect(canonicalPublishableInteractiveArtifactFromToolPayload(accepted.artifact)).toEqual({
          schemaVersion: "1", title: "Original review", presentation: undefined,
          renderer: "file-preview@1", kind: "text", source,
        })
        expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: source.url, mime })).toEqual({
          reference: source, bytes,
        })
      },
    })
  }, 30_000)
}

test("opaque originals report the current preview-kind input issue", async () => {
  await using project = await memoryProject("file-preview-opaque-media")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const source = await AttachmentStore.write(Instance.project.id, Buffer.from([0, 31, 128, 255]), "application/octet-stream", "original.bin")
      const result = PublishInteractiveArtifactParameters.safeParse({
        artifact: { schemaVersion: "1", title: "Opaque original", content: { renderer: "file-preview@1", kind: "text", source } },
      })
      if (result.success) throw new Error("Expected the declared preview-kind error contract")
      expect(result.error.issues).toEqual([{
        code: "custom", message: "file preview kind must match attachment MIME", path: ["artifact", "content", "source", "mime"],
      }])
    },
  })
}, 30_000)
