import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import yargs from "yargs"
import { ServeCommand } from "@/cli/cmd/serve"
import { initialWorkspaceMessage } from "@/cli/cmd/serve-impl"
import {
  ImportFileInvalidJsonError,
  ImportFileMissingError,
  readSessionImportFile,
} from "@/cli/cmd/import"
import { FormatError } from "@/cli/error"
import { exportSession } from "@/cli/execution/export"
import { SessionRewind } from "@/session/rewind"
import { Server } from "@/server/server"
import { MissionVisibleExpertSquadCatalogError, recommendationCatalogSnapshot } from "@/expert-squad/prompt-profile-resolver/catalog"
import { tmpdir } from "./fixture/fixture"

describe("Slices AO-AP backend remediation contracts (AO-01..AO-06)", () => {
  test("AO-01: serve --project-dir describes initial discovery workspace while startup recovery covers all registered projects", async () => {
    let help = ""
    await yargs([])
      .wrap(null)
      .exitProcess(false)
      .command(ServeCommand)
      .parseAsync(["serve", "--help"], (error, _args, output) => {
        if (error) throw error
        help = output
      })

    expect(help).toMatch(/--project-dir.*(initial default workspace|初始默认工作区)/i)
    expect(help).toMatch(/(all registered projects|全部已注册项目)/i)
    expect(help).toContain("x-opencorvus-directory")
    expect(initialWorkspaceMessage("/workspace")).toMatch(/(Initial default workspace.*|.*初始默认工作区) \/workspace$/)
  })

  test("AO-02: SessionRewind.ResultSchema preserves completeness and evictedCount on wire responses", () => {
    const partial = SessionRewind.ResultSchema.parse({
      previewToken: "tok_partial_1",
      completeness: "partial",
      evictedCount: 2,
      sessionID: "ses_demo",
      targetMessageID: "msg_demo",
      messagesAfterTarget: 3,
      patchCount: 0,
      checkpointCount: 1,
      affectedFiles: ["catalog.txt"],
      skippedFiles: ["catalog.txt"],
      filesReverted: false,
    })
    expect(partial.completeness).toBe("partial")
    expect(partial.evictedCount).toBe(2)

    const complete = SessionRewind.ResultSchema.parse({
      previewToken: "tok_complete_1",
      completeness: "complete",
      evictedCount: 0,
      sessionID: "ses_demo",
      targetMessageID: "msg_demo",
      messagesAfterTarget: 1,
      patchCount: 1,
      checkpointCount: 1,
      affectedFiles: ["note.txt"],
      filesReverted: true,
    })
    expect(complete.completeness).toBe("complete")
    expect(complete.evictedCount).toBe(0)
  })

  test("AO-03 & AO-04: Mission draft/dispatch/wake preserve structured squad selection and ProviderModelNotFoundError responses and OpenAPI schemas", async () => {
    await using dir = await tmpdir({ git: true })
    const app = Server.App()

    const docRes = await app.request("/doc")
    expect(docRes.status).toBe(200)
    const doc = (await docRes.json()) as {
      paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>
    }
    expect(JSON.stringify(doc.paths["/mission/draft"]?.post?.responses?.["400"])).toContain(
      "MissionVisibleExpertSquadCatalogError",
    )
    expect(JSON.stringify(doc.paths["/mission/{missionID}/dispatch"]?.post?.responses?.["400"])).toContain(
      "ProviderModelNotFoundError",
    )
    expect(JSON.stringify(doc.paths["/mission/{missionID}/dispatch"]?.post?.responses?.["400"])).toContain(
      "MissingModelConfigError",
    )
    expect(JSON.stringify(doc.paths["/mission/wake"]?.post?.responses?.["400"])).toContain(
      "ProviderModelNotFoundError",
    )
    expect(JSON.stringify(doc.paths["/mission/wake"]?.post?.responses?.["400"])).toContain(
      "MissionVisibleExpertSquadCatalogError",
    )

    // AO-03: unknown squad returns structured MissionVisibleExpertSquadCatalogError with unknownCount and clear message
    const unknownRes = await app.request(`/mission/draft?directory=${encodeURIComponent(dir.path)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "AO-03 Unknown",
        request: "Verify unknown squad error",
        productPillar: "code",
        requestID: "ao03-unknown",
        expertSquadIDs: ["ao-nonexistent-squad"],
      }),
    })
    expect(unknownRes.status).toBe(400)
    const unknownBody = (await unknownRes.json()) as {
      name: string
      data: { message: string; unknownCount: number; incompatibleCount: number; heldCount: number }
    }
    expect(unknownBody.name).toBe("MissionVisibleExpertSquadCatalogError")
    expect(unknownBody.data.unknownCount).toBe(1)
    expect(unknownBody.data.incompatibleCount).toBe(0)
    expect(unknownBody.data.heldCount).toBe(1)
    expect(unknownBody.data.message).toContain("1 unknown Expert Squad")

    // Verify recommendationCatalogSnapshot directly distinguishes unknown selection
    let caught: unknown
    try {
      await recommendationCatalogSnapshot({
        projectDirectory: dir.path,
        productPillar: "work",
        restrictToExpertSquadIDs: ["ao-missing-work-squad"],
      })
    } catch (error) {
      caught = error
    }
    expect(MissionVisibleExpertSquadCatalogError.isInstance(caught)).toBe(true)

    // AO-04: Mission dispatch & wake preserve structured ProviderModelNotFoundError
    const draftRes = await app.request(`/mission/draft?directory=${encodeURIComponent(dir.path)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "AO-04 Dispatch",
        request: "Check model error",
        productPillar: "code",
        requestID: "ao04-draft",
      }),
    })
    expect(draftRes.status).toBe(200)
    const draft = (await draftRes.json()) as { missionID: string }
    const dispatchRes = await app.request(
      `/mission/${encodeURIComponent(draft.missionID)}/dispatch?directory=${encodeURIComponent(dir.path)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "nonexistent-provider/nonexistent-model",
          requestID: "ao04-dispatch-bad-model",
        }),
      },
    )
    expect(dispatchRes.status).toBe(400)
    const dispatchBody = (await dispatchRes.json()) as {
      name: string
      data: { providerID: string; modelID: string; suggestions: string[] }
    }
    expect(dispatchBody.name).toBe("ProviderModelNotFoundError")
    expect(dispatchBody.data.providerID).toBe("nonexistent-provider")
    expect(dispatchBody.data.modelID).toBe("nonexistent-model")
    expect(Array.isArray(dispatchBody.data.suggestions)).toBe(true)

    const wakeRes = await app.request(`/mission/wake?directory=${encodeURIComponent(dir.path)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        productPillar: "code",
        text: "Check wake model error",
        model: "nonexistent-provider/nonexistent-model",
        requestID: "ao04-wake-bad-model",
      }),
    })
    expect(wakeRes.status).toBe(400)
    const wakeBody = (await wakeRes.json()) as {
      name: string
      data: { providerID: string; modelID: string }
    }
    expect(wakeBody.name).toBe("ProviderModelNotFoundError")
    expect(wakeBody.data.providerID).toBe("nonexistent-provider")
    expect(wakeBody.data.modelID).toBe("nonexistent-model")
  }, 30_000)

  test("AO-05 & AO-06: import formats known file errors cleanly and export preserves attached 404 metadata", async () => {
    await using dir = await tmpdir()
    const missingFile = path.join(dir.path, "absent.json")
    const truncatedFile = path.join(dir.path, "truncated.json")
    await fs.writeFile(truncatedFile, '{"info":', "utf8")

    let missingErr: unknown
    try {
      await readSessionImportFile(missingFile)
    } catch (error) {
      missingErr = error
    }
    expect(ImportFileMissingError.isInstance(missingErr)).toBe(true)
    expect(FormatError(missingErr)).toBe(`Import file not found: ${missingFile}`)

    let invalidJsonErr: unknown
    try {
      await readSessionImportFile(truncatedFile)
    } catch (error) {
      invalidJsonErr = error
    }
    expect(ImportFileInvalidJsonError.isInstance(invalidJsonErr)).toBe(true)
    expect(FormatError(invalidJsonErr)).toBe(`Import file is not valid JSON: ${truncatedFile}`)

    // AO-06: exportSession preserves structured 404 metadata (name, operation, statusCode, requestID)
    const fakeResponse = new Response(
      JSON.stringify({ name: "NotFoundError", data: { message: "Session not found: ses_missing123456" } }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/json",
          "x-opencorvus-request-id": "req-ao06-test-404",
        },
      },
    )
    const fakeTarget = {
      remote: true,
      directory: dir.path,
      sdk: {
        session: {
          get: async () => ({
            data: undefined,
            error: { name: "NotFoundError", data: { message: "Session not found: ses_missing123456" } },
            response: fakeResponse,
          }),
          messages: async () => ({
            data: undefined,
            error: { name: "NotFoundError", data: { message: "Session not found: ses_missing123456" } },
            response: fakeResponse,
          }),
        },
      },
    } as unknown as Parameters<typeof exportSession>[0]

    let exportErr: unknown
    try {
      await exportSession(fakeTarget, "ses_missing123456", "json")
    } catch (error) {
      exportErr = error
    }
    const structured = exportErr as {
      name: string
      data: { operation: string; statusCode: number; requestID: string; message: string }
    }
    expect(structured.name).toBe("NotFoundError")
    expect(structured.data.operation).toBe("session.get")
    expect(structured.data.statusCode).toBe(404)
    expect(structured.data.requestID).toBe("req-ao06-test-404")
    expect(structured.data.message).toContain("ses_missing123456")
  })
})
