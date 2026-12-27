import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Hono } from "hono"
import sharp from "sharp"
import { ATTACHMENT_IMAGE_VARIANTS } from "@opencorvus-ai/transport-protocol"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Server } from "../src/server/server"
import { AttachmentRoutes } from "../src/server/routes/attachment"
import { ExportRoutes } from "../src/server/routes/export"
import { GlobalProviderRoutes } from "../src/server/routes/global-provider-routes"
import { MissionSkillRoutes } from "../src/server/routes/mission-skill"
import { ProviderRoutes } from "../src/server/routes/provider"
import { SessionRoutes } from "../src/server/routes/session"
import { serverErrorResponse } from "../src/server/error-handler"
import { AttachmentStore } from "../src/storage/attachment-store"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"

type OpenApiDocument = {
  paths: Record<
    string,
    Record<
      string,
      {
        parameters?: Array<{ name: string; schema?: { enum?: string[]; pattern?: string } }>
        requestBody?: {
          content?: Record<
            string,
            { schema?: { properties?: Record<string, { minLength?: number; maxLength?: number }> } }
          >
        }
        responses?: Record<string, unknown>
      }
    >
  >
}

let openapiDoc: OpenApiDocument

beforeAll(async () => {
  openapiDoc = (await Server.openapi()) as OpenApiDocument
}, 30_000)

afterAll(resetMemoryDatabase)

function collectSchemaText(node: unknown): string {
  return JSON.stringify(node ?? {})
}

describe("Slices AQ-AR backend contract remediation (AQ-01..AQ-05)", () => {
  test("AQ-01: project and global auth/prompts & auth/execute reject unknown provider/method with typed 400 errors declared in OpenAPI", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/provider", ProviderRoutes())
          .route("/global", GlobalProviderRoutes())

        for (const prefix of ["/provider", "/global/providers"]) {
          for (const action of ["prompts", "execute"]) {
            const unknownProvider = await app.request(`${prefix}/aq-unknown/auth/${action}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ method: 0 }),
            })
            expect(unknownProvider.status).toBe(400)
            expect(await unknownProvider.json()).toMatchObject({
              name: "ProviderAuthProviderNotFound",
              data: { providerID: "aq-unknown" },
            })

            const unknownMethod = await app.request(`${prefix}/openai/auth/${action}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ method: 999 }),
            })
            expect(unknownMethod.status).toBe(400)
            expect(await unknownMethod.json()).toMatchObject({
              name: "ProviderAuthMethodNotFound",
              data: { providerID: "openai", method: 999 },
            })
          }
        }
      },
    })

    for (const pathKey of [
      "/provider/{providerID}/auth/prompts",
      "/global/providers/{providerID}/auth/prompts",
      "/provider/{providerID}/auth/execute",
      "/global/providers/{providerID}/auth/execute",
    ]) {
      const schema400 = collectSchemaText(openapiDoc.paths[pathKey]?.post?.responses?.["400"])
      expect(schema400).toContain("ProviderAuthProviderNotFound")
      expect(schema400).toContain("ProviderAuthMethodNotFound")
    }
    for (const pathKey of [
      "/provider/{providerID}/auth/execute",
      "/global/providers/{providerID}/auth/execute",
    ]) {
      const schema400 = collectSchemaText(openapiDoc.paths[pathKey]?.post?.responses?.["400"])
      expect(schema400).toContain("ProviderAuthMethodExecutionTypeMismatch")
      expect(schema400).toContain("ProviderAuthExecuteFailed")
    }
  }, 30_000)

  test("AQ-02: archived session rejects inbox/resume/message with SessionInboxEditUnsupportedError declared in OpenAPI", async () => {
    await using project = await memoryProject()
    const model = { providerID: "aq02-archive-test", modelID: "fast-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const app = new Hono().onError(serverErrorResponse).route("/session", SessionRoutes())
          const created = await Session.create({ kind: "assistant", title: "AQ-02 Archived" })
          await Session.setArchived({ sessionID: created.id, time: Date.now() })

          const enqueue = await app.request(`/session/${created.id}/inbox`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              requestID: "aq02-enqueue",
              wakeup: false,
              parts: [{ type: "text", text: "Hello" }],
            }),
          })
          expect(enqueue.status).toBe(400)
          expect(await enqueue.json()).toMatchObject({
            name: "SessionInboxEditUnsupportedError",
            data: { sessionID: created.id, itemID: "aq02-enqueue" },
          })

          const resume = await app.request(`/session/${created.id}/inbox/resume`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          })
          expect(resume.status).toBe(400)
          expect(await resume.json()).toMatchObject({
            name: "SessionInboxEditUnsupportedError",
            data: { sessionID: created.id, itemID: "resume" },
          })

          const direct = await app.request(`/session/${created.id}/message`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              messageID: "msg_aq02archive0001",
              model,
              parts: [{ type: "text", text: "Direct turn" }],
            }),
          })
          expect(direct.status).toBe(400)
          expect(await direct.json()).toMatchObject({
            name: "SessionInboxEditUnsupportedError",
            data: { sessionID: created.id, itemID: "msg_aq02archive0001" },
          })
        },
      })
    } finally {
      await provider.server.stop(true)
    }

    for (const [pathKey, method] of [
      ["/session/{sessionID}/inbox", "post"],
      ["/session/{sessionID}/inbox/resume", "post"],
      ["/session/{sessionID}/inbox/{itemID}", "patch"],
      ["/session/{sessionID}/inbox/{itemID}", "delete"],
      ["/session/{sessionID}/message", "post"],
    ] as const) {
      const schema400 = collectSchemaText(openapiDoc.paths[pathKey]?.[method]?.responses?.["400"])
      expect(schema400).toContain("SessionInboxEditUnsupportedError")
    }
  }, 30_000)

  test("AQ-03: attachment variant publishes single enum vocabulary in OpenAPI and validates obsolete selectors cleanly", async () => {
    expect(ATTACHMENT_IMAGE_VARIANTS).toEqual([
      "image-display",
      "image-preview",
      "screenshot-browser-thumbnail",
    ])
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono().onError(serverErrorResponse).route("/attachment", AttachmentRoutes())
        const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#2255aa" } }).png().toBuffer()
        const ref = await AttachmentStore.write(Instance.project.id, png, "image/png", "aq03.png")

        const badVariant = await app.request(`${ref.url}?variant=thumbnail`)
        expect(badVariant.status).toBe(400)
        const badBody = (await badVariant.json()) as {
          success: boolean
          error: Array<{ path?: string[] }>
        }
        expect(badBody.success).toBe(false)
        expect(badBody.error[0]?.path).toEqual(["variant"])

        const validThumb = await app.request(`${ref.url}?variant=screenshot-browser-thumbnail`)
        expect(validThumb.status).toBe(200)
        expect(validThumb.headers.get("content-type")).toBe("image/webp")
      },
    })

    const variantParam = openapiDoc.paths["/attachment/{projectID}/{name}"]?.get?.parameters?.find(
      (p) => p.name === "variant",
    )
    expect(variantParam?.schema?.enum).toEqual([...ATTACHMENT_IMAGE_VARIANTS])
  }, 30_000)

  test("AQ-04 & AQ-05: canonical sessionID and Session.TitleSchema validation unify runtime 400 errors and OpenAPI schemas", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/session", SessionRoutes())
          .route("/export", ExportRoutes())
          .route("/mission-skill", MissionSkillRoutes())

        for (const url of [
          "/session/malformed/message",
          "/session/malformed/config",
          "/session/malformed/conversation",
          "/export/session/malformed",
          "/mission-skill/catalog?sessionID=malformed",
        ]) {
          const response = await app.request(url)
          expect(response.status).toBe(400)
          const body = (await response.json()) as {
            success: boolean
            error: Array<{ code?: string; path?: string[] }>
          }
          expect(body.success).toBe(false)
          expect(body.error[0]?.code).toBe("invalid_format")
          expect(body.error[0]?.path).toEqual(["sessionID"])
        }

        const created = await Session.create({ kind: "assistant", title: "AQ-05 Initial" })
        const tooLong = "Q".repeat(201)
        const maxAllowed = "Q".repeat(200)

        const rejectedLong = await app.request(`/session/${created.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: tooLong }),
        })
        expect(rejectedLong.status).toBe(400)
        const longBody = (await rejectedLong.json()) as {
          success: boolean
          error: Array<{ code?: string; path?: string[] }>
        }
        expect(longBody.success).toBe(false)
        expect(longBody.error[0]?.code).toBe("too_big")
        expect(longBody.error[0]?.path).toEqual(["title"])

        const rejectedBlank = await app.request(`/session/${created.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "   " }),
        })
        expect(rejectedBlank.status).toBe(400)
        const blankBody = (await rejectedBlank.json()) as {
          success: boolean
          error: Array<{ code?: string; path?: string[] }>
        }
        expect(blankBody.success).toBe(false)
        expect(blankBody.error[0]?.code).toBe("too_small")
        expect(blankBody.error[0]?.path).toEqual(["title"])

        const acceptedMax = await app.request(`/session/${created.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: `  ${maxAllowed}  ` }),
        })
        expect(acceptedMax.status).toBe(200)
        expect(((await acceptedMax.json()) as { title: string }).title).toBe(maxAllowed)
      },
    })

    for (const [pathKey, method] of [
      ["/session/{sessionID}/message", "get"],
      ["/session/{sessionID}/config", "get"],
      ["/export/session/{sessionID}", "get"],
      ["/mission-skill/catalog", "get"],
      ["/session/{sessionID}", "patch"],
    ] as const) {
      const param = openapiDoc.paths[pathKey]?.[method]?.parameters?.find((p) => p.name === "sessionID")
      expect(param?.schema?.pattern).toContain("^ses_")
    }
    const patchTitle =
      openapiDoc.paths["/session/{sessionID}"]?.patch?.requestBody?.content?.["application/json"]?.schema?.properties
        ?.title
    expect(patchTitle?.minLength).toBe(1)
    expect(patchTitle?.maxLength).toBe(200)
  }, 30_000)
})
