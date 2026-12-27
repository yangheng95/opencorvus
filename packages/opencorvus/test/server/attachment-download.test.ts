import { afterAll, expect, test } from "bun:test"
import { Hono } from "hono"
import sharp from "sharp"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../../src/project/instance"
import { AttachmentRoutes } from "../../src/server/routes/attachment"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { badRequestBody } from "../../src/server/error"
import { serverErrorResponse } from "../../src/server/error-handler"

afterAll(resetMemoryDatabase)

test("named downloads preserve each caller filename and the canonical original receipt", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = Buffer.from([0x50, 0x4b, 0, 255])
    const original = await AttachmentStore.write(Instance.project.id, bytes, "application/zip", "原包.zip")
    const alias = await AttachmentStore.write(Instance.project.id, bytes, "application/zip", "复核 #1 (O'Brien)🙂%.zip")
    const app = new Hono().route("/attachment", AttachmentRoutes())
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: async request => Instance.provide({ directory: project.path, fn: () => app.fetch(request) }),
    })
    try {
      for (const filename of [original.filename!, alias.filename!]) {
        const response = await fetch(new URL(`${alias.url}?${new URLSearchParams({ download: filename })}`, server.url))
        expect({ status: response.status, mime: response.headers.get("content-type"),
          disposition: response.headers.get("content-disposition"), bytes: Buffer.from(await response.arrayBuffer()) })
          .toEqual({ status: 200, mime: "application/octet-stream",
            disposition: `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)}`, bytes })
      }
      const reference = await fetch(new URL(`${original.url}/reference`, server.url))
      expect(await reference.json()).toEqual(original)
    } finally { await server.stop(true) }
  } })
})

test("a named passive original downloads with its media and variant combinations return their input error", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const bytes = Buffer.from("原始文本\r\n"), filename = "本次原件.txt"
    const original = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "首次.txt")
    const app = new Hono().route("/attachment", AttachmentRoutes())
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: async request => Instance.provide({ directory: project.path, fn: () => app.fetch(request) }),
    })
    try {
      const action = `${original.url}?${new URLSearchParams({ download: filename })}`
      const response = await fetch(new URL(action, server.url))
      expect({ status: response.status, mime: response.headers.get("content-type"),
        disposition: response.headers.get("content-disposition"), bytes: Buffer.from(await response.arrayBuffer()) })
        .toEqual({ status: 200, mime: "text/plain; charset=utf-8", disposition: `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`, bytes })
      const invalid = await fetch(new URL(`${action}&variant=image-display`, server.url))
      expect({ status: invalid.status, body: await invalid.json() }).toEqual({
        status: 400,
        body: badRequestBody("Named downloads require the original attachment, without an image variant"),
      })
    } finally { await server.stop(true) }
  } })
})

test("image generation reports its named HTTP failure while original bytes and storage failures retain their contracts", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const app = new Hono().onError(serverErrorResponse).route("/attachment", AttachmentRoutes())
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => Instance.provide({ directory: project.path, fn: () => app.fetch(request) }),
      })
      try {
        // Upload admission and rendering stored originals are separate contracts.
        const upload = await fetch(new URL("/attachment?filename=invalid.png", server.url), {
          method: "POST", headers: { "content-type": "image/png" }, body: Buffer.from("invalid"),
        })
        expect({ status: upload.status, body: await upload.json() }).toMatchObject({
          status: 422, body: { name: "AttachmentInvalidImageError", data: { mime: "image/png", size: 7 } },
        })
        const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#426980" } }).png().toBuffer()
        const dataChunk = bytes.indexOf("IDAT")
        if (dataChunk < 0) throw new Error("Expected PNG image data")
        bytes[dataChunk + 4] = 0
        const reference = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "broken.png")
        expect({ mime: reference.mime, size: reference.size, filename: reference.filename }).toEqual({
          mime: "image/png", size: bytes.length, filename: "broken.png",
        })
        for (const variant of [AttachmentStore.IMAGE_PREVIEW_VARIANT, AttachmentStore.SCREENSHOT_BROWSER_THUMBNAIL_VARIANT]) {
          const response = await fetch(new URL(`${reference.url}?variant=${variant}`, server.url))
          const expected = {
            name: "AttachmentImageRenditionError" as const,
            data: { url: reference.url, variant, message: "Unable to generate an image rendition from this attachment." },
          }
          expect({ status: response.status, mime: response.headers.get("content-type"), body: await response.json() }).toEqual({
            status: 422, mime: "application/json", body: expected,
          })
          expect(response.headers.get("x-opencorvus-request-id")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
          let failure: unknown
          try {
            await AttachmentStore.readRepresentation(Instance.project.id, path.basename(reference.url), variant)
          } catch (error) {
            failure = error
          }
          expect(failure).toBeInstanceOf(AttachmentStore.ImageRenditionError)
          const error = failure as InstanceType<typeof AttachmentStore.ImageRenditionError>
          expect(error.cause).toBeInstanceOf(Error)
          expect(error.toObject()).toEqual(expected)
        }
        const original = await fetch(new URL(reference.url, server.url))
        expect({ status: original.status, mime: original.headers.get("content-type"), disposition: original.headers.get("content-disposition"), bytes: Buffer.from(await original.arrayBuffer()) }).toEqual({
          status: 200, mime: "image/png", disposition: "inline; filename*=UTF-8''broken.png", bytes,
        })

        const healthyBytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#3660ff" } }).png().toBuffer()
        const healthy = await AttachmentStore.write(Instance.project.id, healthyBytes, "image/png", "healthy.png")
        const healthyPath = AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(healthy.url))
        if (!healthyPath) throw new Error("Expected the current project's canonical image path")
        await fs.writeFile(healthyPath, Buffer.alloc(healthyBytes.length))
        const storageFailure = await fetch(new URL(`${healthy.url}?variant=image-preview`, server.url))
        expect({ status: storageFailure.status, body: await storageFailure.json() }).toEqual({
          status: 500,
          body: { name: "UnknownError", data: { message: "Internal server error. See x-opencorvus-request-id for diagnostics." } },
        })
        expect(storageFailure.headers.get("x-opencorvus-request-id")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
        await AttachmentStore.write(Instance.project.id, healthyBytes, healthy.mime, healthy.filename)
        const healthyOriginal = await fetch(new URL(healthy.url, server.url))
        expect({ status: healthyOriginal.status, bytes: Buffer.from(await healthyOriginal.arrayBuffer()) }).toEqual({ status: 200, bytes: healthyBytes })
      } finally {
        await server.stop(true)
      }
    },
  })
})

test("every image variant rechecks the original before using a prepared response", async () => {
  await using project = await memoryProject("verified-renditions")
  await Instance.provide({ directory: project.path, fn: async () => {
    const app = new Hono().onError(serverErrorResponse).route("/attachment", AttachmentRoutes())
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch: async (request) => Instance.provide({ directory: project.path, fn: () => app.fetch(request) }),
    })
    try {
      const projectID = Instance.project.id
      const raster = (background: string) =>
        sharp({ create: { width: 48, height: 32, channels: 3, background } }).png({ compressionLevel: 0 }).toBuffer()
      const red = await raster("#ff0000"), blue = await raster("#0000ff")
      expect(red.length).toBe(blue.length)
      const source = await AttachmentStore.write(projectID, red, "image/png", "report.png")
      const name = path.basename(source.url)
      const absolute = AttachmentStore.resolveAbsolute(projectID, name)!
      const get = (variant: string) => fetch(new URL(`${source.url}?variant=${variant}`, server.url))
      const thumbnail = AttachmentStore.SCREENSHOT_BROWSER_THUMBNAIL_VARIANT
      const preview = AttachmentStore.IMAGE_PREVIEW_VARIANT
      const warm = await get(thumbnail)
      expect(warm.status).toBe(200)
      const thumbnailBytes = Buffer.from(await warm.arrayBuffer())

      await fs.writeFile(absolute, blue)
      for (const variant of [thumbnail, preview, "image-display"]) {
        const response = await get(variant)
        expect(response.status).toBe(500)
        expect(await response.json()).toMatchObject({ name: "UnknownError" })
      }

      await AttachmentStore.write(projectID, red, source.mime, source.filename)
      const restored = await get(preview)
      expect([restored.status, restored.headers.get("content-type")]).toEqual([200, "image/webp"])
      const body = Buffer.from(await restored.arrayBuffer())
      expect(Number(restored.headers.get("content-length"))).toBe(body.length)
      const control = await AttachmentStore.write(projectID, red, source.mime, "same-original.dat")
      const controlResponse = await fetch(new URL(`${control.url}?variant=${preview}`, server.url))
      expect(controlResponse.status).toBe(200)
      expect(body).toEqual(Buffer.from(await controlResponse.arrayBuffer()))
      expect(Buffer.from(await (await get(thumbnail)).arrayBuffer())).toEqual(thumbnailBytes)
      const [a, b] = await Promise.all([0, 1].map(() => AttachmentStore.readRepresentation(projectID, name, preview)))
      expect(a).toBeInstanceOf(Blob)
      expect(a).toBe(b)
      expect(await AttachmentStore.readVerifiedReference({ projectID, url: source.url })).toEqual({ reference: source, bytes: red })
    } finally {
      await server.stop(true)
    }
  } })
}, 30_000)

test("concurrent thumbnail decodes preserve both error identities and the next healthy image", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const png = await sharp({ create: { width: 96, height: 48, channels: 3, background: "#208040" } }).png().toBuffer()
    const broken = await Promise.all([
      AttachmentStore.write(projectID, png.subarray(0, 42), "image/png", "truncated.png"),
      AttachmentStore.write(projectID, Buffer.from("plain text"), "image/png", "label.png"),
    ])
    const variant = AttachmentStore.SCREENSHOT_BROWSER_THUMBNAIL_VARIANT
    const render = (file: AttachmentStore.Reference) => AttachmentStore.readRepresentation(projectID, path.basename(file.url), variant)
    const expected = broken.map(({ url }) => ({
      name: "AttachmentImageRenditionError",
      data: { url, variant, message: "Unable to generate an image rendition from this attachment." },
    }))
    // Reuse the native worker pool across overlapping, different decoder errors.
    for (let round = 0; round < 128; round++) {
      const results = await Promise.allSettled(broken.map(render))
      expect(results.map((result) => {
        if (result.status === "fulfilled") return result.value
        if (!(result.reason instanceof AttachmentStore.ImageRenditionError)) throw result.reason
        return result.reason.toObject()
      })).toEqual(expected)
    }
    const healthy = await render(await AttachmentStore.write(projectID, png, "image/png", "healthy.png"))
    if (!(healthy instanceof Blob)) throw new Error("Expected thumbnail bytes")
    const { width, height, format } = await sharp(Buffer.from(await healthy.arrayBuffer())).metadata()
    expect({ width, height, format }).toEqual({ width: 96, height: 48, format: "webp" })
  } })
})

test("image preview and thumbnail serve their raster profiles while preserving the canonical SVG", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const app = new Hono().route("/attachment", AttachmentRoutes())
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => Instance.provide({ directory: project.path, fn: () => app.fetch(request) }),
      })
      try {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="800"><rect width="1000" height="800" fill="#3660ff"/></svg>')
        const reference = await AttachmentStore.write(Instance.project.id, svg, "image/svg+xml", "品牌.svg")
        const fullUrl = new URL(reference.url + "?variant=image-preview", server.url)
        const full = await fetch(fullUrl)
        expect({ status: full.status, mime: full.headers.get("content-type") }).toEqual({ status: 200, mime: "image/webp" })
        const fullBytes = Buffer.from(await full.arrayBuffer())
        const fullInfo = await sharp(fullBytes).metadata()
        expect({ width: fullInfo.width, height: fullInfo.height, format: fullInfo.format }).toEqual({ width: 1000, height: 800, format: "webp" })
        const pixels = await sharp(fullBytes).raw().toBuffer()
        expect([...pixels.subarray(0, 3)]).toEqual([54, 96, 255])
        const repeat = await fetch(fullUrl)
        expect({ status: repeat.status, bytes: Buffer.from(await repeat.arrayBuffer()) }).toEqual({ status: 200, bytes: fullBytes })
        const thumbnail = await fetch(new URL(reference.url + "?variant=screenshot-browser-thumbnail", server.url))
        expect({ status: thumbnail.status, mime: thumbnail.headers.get("content-type") }).toEqual({ status: 200, mime: "image/webp" })
        const thumbnailInfo = await sharp(Buffer.from(await thumbnail.arrayBuffer())).metadata()
        expect({ width: thumbnailInfo.width, height: thumbnailInfo.height }).toEqual({ width: 300, height: 240 })
        const original = await fetch(new URL(reference.url, server.url))
        expect({ status: original.status, mime: original.headers.get("content-type"), disposition: original.headers.get("content-disposition"), sniff: original.headers.get("x-content-type-options") }).toEqual({ status: 200, mime: "application/octet-stream", disposition: "attachment; filename*=UTF-8''%E5%93%81%E7%89%8C.svg", sniff: "nosniff" })
        expect(Buffer.from(await original.arrayBuffer())).toEqual(svg)
      } finally {
        await server.stop(true)
      }
    },
  })
})

test("canonical Office downloads preserve actual bytes, MIME and Unicode filenames over HTTP", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const app = new Hono().route("/attachment", AttachmentRoutes())
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => Instance.provide({ directory: project.path, fn: () => app.fetch(request) }),
      })
      try {
        for (const [filename, mime, encoded] of [
          [
            "周报.docx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "%E5%91%A8%E6%8A%A5.docx",
          ],
          ["工时.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "%E5%B7%A5%E6%97%B6.xlsx"],
          [
            "演示.pptx",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "%E6%BC%94%E7%A4%BA.pptx",
          ],
        ] as const) {
          // This verifies the transport contract; native Office readability is
          // covered by the Work Artifact lifecycle checker, not these bytes.
          const bytes = Buffer.from(`HTTP attachment contract: ${filename}`)
          const reference = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
          const response = await fetch(new URL(reference.url, server.url))
          expect({
            status: response.status,
            mime: response.headers.get("content-type"),
            disposition: response.headers.get("content-disposition"),
            size: response.headers.get("content-length"),
          }).toEqual({
            status: 200,
            mime,
            disposition: `attachment; filename*=UTF-8''${encoded}`,
            size: String(bytes.length),
          })
          expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
        }
      } finally {
        await server.stop(true)
      }
    },
  })
})

test("PDF stays inline and active SVG stays download-only with canonical names", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const app = new Hono().route("/attachment", AttachmentRoutes())
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => Instance.provide({ directory: project.path, fn: () => app.fetch(request) }),
      })
      try {
        for (const [filename, mime, bytes, servedMime, disposition] of [
          [
            "review.pdf",
            "application/pdf",
            Buffer.from("%PDF-1.7"),
            "application/pdf",
            "inline; filename*=UTF-8''review.pdf",
          ],
          [
            "vector.svg",
            "image/svg+xml",
            Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
            "application/octet-stream",
            "attachment; filename*=UTF-8''vector.svg",
          ],
        ] as const) {
          const reference = await AttachmentStore.write(Instance.project.id, bytes, mime, filename)
          const response = await fetch(new URL(reference.url, server.url))
          expect({
            status: response.status,
            mime: response.headers.get("content-type"),
            disposition: response.headers.get("content-disposition"),
            sniff: response.headers.get("x-content-type-options"),
          }).toEqual({ status: 200, mime: servedMime, disposition, sniff: "nosniff" })
          expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
        }
      } finally {
        await server.stop(true)
      }
    },
  })
})
