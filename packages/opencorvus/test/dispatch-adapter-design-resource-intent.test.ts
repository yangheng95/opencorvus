import { expect, test } from "bun:test"
import { DispatchAdapterContractRegistry } from "../src/agent/dispatch-adapter-contract"
import { createDesignResourceManifest, DesignResourceEntrySchema, designResourceManifestFileRefs } from "../src/frontend-design/design-resource-manifest"
import { AttachmentStore } from "../src/storage/attachment-store"
import { DesignResourceIntentSchema } from "../src/protocol/design-resource-intent"

test("Frontend Design dispatch and Manifest entry preserve one protocol-owned resource intent", () => {
  const intent = DesignResourceIntentSchema.parse("design_source")
  const dispatch = DispatchAdapterContractRegistry.inputSchema("frontend_design").parse({
    mode: "greenfield_original",
    reason: "Publish one exact Frontend Design resource contract.",
    attachment_bindings: [{ attachment_url: "attachment://design-source", intent }],
  })
  const entry = DesignResourceEntrySchema.parse({
    id: "resource_design_source",
    kind: "image",
    intent,
    origin: "attachment",
    mime: "image/png",
    sha256: "a".repeat(64),
    canonical_ref: "attachment://design-source",
    size: 128,
    materializer: "task-attachment",
    created_at: 1,
  })

  expect({
    protocol: intent,
    dispatch: dispatch.attachment_bindings?.[0]?.intent,
    manifest: entry.intent,
  }).toEqual({
    protocol: "design_source",
    dispatch: "design_source",
    manifest: "design_source",
  })
})

test("design references keep the source display name and identify its separate rendered file", () => {
  const html = AttachmentStore.describe("project", Buffer.from("<title>Brief</title>"), "text/html; charset=utf-8", "brief.html").reference
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg==", "base64")
  const png = AttachmentStore.describe("project", image, "image/png", "brief.html.reference.png").reference
  const manifest = createDesignResourceManifest({
    taskID: "task",
    resources: [{ ...html, intent: "design_source", source: "user-upload" }],
  })
  const source = manifest.entries[0]!
  const rendered = DesignResourceEntrySchema.parse({
    id: "render", kind: "image", origin: "rendered_design_source", intent: "visual_reference",
    mime: png.mime, sha256: png.sha, canonical_ref: png.url, size: png.size, region: source.region,
    materializer: "node_playwright_static_file", related_entries: [source.id], created_at: 1,
  })
  const refs = designResourceManifestFileRefs({ ...manifest, entries: [source, rendered] })
  expect(refs.map(({ filename, mime, url }) => ({ filename, mime, url }))).toEqual([
    { filename: "brief.html", mime: "text/html; charset=utf-8", url: source.canonical_ref },
    { filename: "brief.html.reference.png", mime: "image/png", url: rendered.canonical_ref },
  ])
})
