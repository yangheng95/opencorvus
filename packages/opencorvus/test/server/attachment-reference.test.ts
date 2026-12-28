import { afterAll, expect, test } from "bun:test"
import { Hono } from "hono"
import { writeFile } from "node:fs/promises"
import sharp from "sharp"
import { generateOpenApiSpec } from "../../src/cli/cmd/generate"
import { AttachmentUploadReceipt } from "../../src/engine/upload-schema"
import { materializeToolResultInlineAttachments } from "../../src/tool/result-attachment-materialization"
import { routeRequiresProjectDirectory } from "@opencorvus-ai/transport-protocol"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { Instance } from "../../src/project/instance"
import { AttachmentRoutes } from "../../src/server/routes/attachment"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { serverErrorResponse } from "../../src/server/error-handler"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { conforms } from "../fixture/openapi"

afterAll(resetMemoryDatabase)

test("verified reads report damaged bytes through the published 500 contract and recover on republication", async () => {
  await using project = await memoryProject()
  const spec = await generateOpenApiSpec()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const app = new Hono().onError(serverErrorResponse).route("/attachment", AttachmentRoutes())
      const publish = async () => {
        const response = await app.request("/attachment?filename=original.txt", {
          method: "POST", headers: { "content-type": "text/plain" }, body: "original",
        })
        expect(response.status).toBe(200)
        return AttachmentUploadReceipt.parse(await response.json())
      }
      const receipt = await publish()
      const { projectID, name } = AttachmentStore.nameFromUrl(receipt.url)!
      // Equal length exercises content verification even when the file size still matches.
      await writeFile(AttachmentStore.resolveAbsolute(projectID, name)!, "tampered")
      expect(await AttachmentStore.readReference(projectID, name)).toEqual(receipt)
      for (const [id, path] of [
        ["attachment.reference", receipt.url + "/reference"],
        ["attachment.get", receipt.url],
      ] as const) {
        const response = await app.request(path)
        const failure = { status: response.status, body: await response.json() }
        expect(failure).toEqual({
          status: 500,
          body: {
            name: "UnknownError",
            data: { message: "Internal server error. See x-opencorvus-request-id for diagnostics." },
          },
        })
        conforms(spec, id, failure)
      }
      expect(await publish()).toEqual(receipt)
      const restored = await app.request(receipt.url + "/reference")
      const actual = { status: restored.status, body: await restored.json() }
      expect(actual).toEqual({ status: 200, body: receipt })
      conforms(spec, "attachment.reference", actual)
      expect(await (await app.request(receipt.url)).text()).toBe("original")
    },
  })
})

test("the public reference projects verified original media, names and bytes for authorized readers", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const app = new Hono().onError(serverErrorResponse).route("/attachment", AttachmentRoutes())
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) })
    try {
      const sdk = createOpenCorvusClient({ baseUrl: server.url.toString() })
      const cases = [
        { filename: "核对脚本.py", mime: "application/octet-stream", bytes: Buffer.from("print('只读原件')\n") },
        { filename: "empty.txt", mime: "text/plain", bytes: Buffer.alloc(0) },
        { filename: "page.txt", mime: "text/html; charset=utf-8", bytes: Buffer.from("<p>原件</p>") },
        { filename: "vector.png", mime: "image/svg+xml", bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') },
        { filename: "latin.pdf", mime: "text/plain; charset=iso-8859-1", bytes: Buffer.from("Caf\xe9", "latin1") },
      ]
      for (const input of cases) {
        const reference = await AttachmentStore.write(Instance.project.id, input.bytes, input.mime, input.filename)
        const name = AttachmentStore.nameFromUrl(reference.url)!.name
        const result = await sdk.attachment.reference({ projectID: Instance.project.id, name }, { throwOnError: true })
        expect({ status: result.response.status, reference: result.data }).toEqual({ status: 200, reference: { ...reference, filename: input.filename } })
        expect(routeRequiresProjectDirectory(`${reference.url}/reference`, "GET")).toBe(false)
        const downloaded = await fetch(new URL(result.data!.url, server.url))
        expect(downloaded.status).toBe(200)
        expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(input.bytes)
      }
      const unnamed = await AttachmentStore.write(Instance.project.id, Buffer.from("Unnamed original\n"), "text/plain")
      const storedName = AttachmentStore.nameFromUrl(unnamed.url)!.name
      const namedProjection = await sdk.attachment.reference(
        { projectID: Instance.project.id, name: storedName }, { throwOnError: true },
      )
      expect(namedProjection.data).toEqual({ ...unnamed, filename: storedName })
      const missing = await fetch(new URL(`/attachment/${Instance.project.id}/missing.txt/reference`, server.url))
      expect({ status: missing.status, message: await missing.text() }).toEqual({ status: 404, message: "Not found" })
    } finally {
      await server.stop(true)
    }
  } })
})


test("a named inline tool original retains its first filename over real reference and byte HTTP reads", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const app = new Hono().onError(serverErrorResponse).route("/attachment", AttachmentRoutes())
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) })
    try {
      const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 12, g: 34, b: 56 } } }).png().toBuffer()
      const filename = "单据 #24 [原件]+%20.png", mime = "image/png"
      const materialized = await materializeToolResultInlineAttachments({ projectID: Instance.project.id, value: {
        attachments: [{ type: "file", filename, mime, url: `data:${mime};base64,${bytes.toString("base64")}` }],
      } })
      const url = materialized.attachments[0]!.url
      const referenceResponse = await fetch(new URL(`${url}/reference`, server.url))
      const reference = await referenceResponse.json() as AttachmentStore.Reference
      expect({ status: referenceResponse.status, filename: reference.filename, mime: reference.mime, size: reference.size })
        .toEqual({ status: 200, filename, mime, size: bytes.length })
      const originalResponse = await fetch(new URL(url, server.url))
      expect({ status: originalResponse.status, mime: originalResponse.headers.get("content-type"), disposition: originalResponse.headers.get("content-disposition"), bytes: Buffer.from(await originalResponse.arrayBuffer()) })
        .toEqual({ status: 200, mime, disposition: `inline; filename*=UTF-8''${encodeURIComponent(filename)}`, bytes })
      expect(await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url, mime })).toEqual({ reference, bytes })
    } finally {
      await server.stop(true)
    }
  } })
})
