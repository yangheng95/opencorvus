import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { convertHTMLToMarkdown } from "@/tool/webfetch"
import { Server } from "@/server/server"
import { resolveRequestProjectDirectory } from "@/server/directory"
import { prepareTaskCreateDirectory } from "@/server/task-create-preflight"
import { Filesystem } from "@/util/filesystem"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { sha256 } from "@/snapshot/rewind-target"
import { SessionRewind } from "@/session/rewind"

describe("Round 26 Slices CI & CJ backend remediation", () => {
  test("CI-01: webfetch HTML-to-Markdown renders nested tables cleanly once inside their owning cell", () => {
    const simpleNested = [
      "<table>",
      "<thead><tr><th>Product</th><th>Detail</th></tr></thead>",
      "<tbody><tr><td>Alpha</td><td><table><tr><td>UniqueValue71</td></tr></table></td></tr></tbody>",
      "</table>",
    ].join("")
    const md = convertHTMLToMarkdown(simpleNested).trim()
    expect(md).toBe("| Product | Detail |\n| --- | --- |\n| Alpha | UniqueValue71 |")

    const multiCellNested = [
      "<table>",
      "<tr><th>Name</th><th>Specs</th><th>Notes</th></tr>",
      "<tr>",
      "<td><b>Harbor</b></td>",
      "<td><table><tr><td>K1</td><td>V1</td></tr><tr><td>K2</td><td>V2</td></tr></table></td>",
      "<td>Ready</td>",
      "</tr>",
      "</table>",
    ].join("")
    const multiMd = convertHTMLToMarkdown(multiCellNested).trim()
    expect(multiMd).toBe("| Name | Specs | Notes |\n| --- | --- | --- |\n| Harbor | K1 V1 K2 V2 | Ready |")
  })

  test("CI-02: optional JSON request body schemas emit OpenAPI 3.1.1 JSON Schema preserving nullable variant", async () => {
    const doc = (await Server.openapi()) as {
      openapi: string
      paths: Record<string, Record<string, { requestBody?: { required?: boolean; content?: Record<string, { schema?: Record<string, unknown> }> } }>>
    }
    expect(doc.openapi).toBe("3.1.1")

    const dispatchSchema = doc.paths["/mission/{missionID}/dispatch"]?.post?.requestBody?.content?.["application/json"]?.schema as {
      type?: string
      properties?: { variant?: { anyOf?: Array<Record<string, unknown>> } }
    }
    expect(dispatchSchema?.type).toBe("object")
    expect(dispatchSchema?.properties?.variant?.anyOf).toEqual([
      { type: "string", minLength: 1 },
      { type: "null" },
    ])

    for (const [routePath, method] of [
      ["/mailbox/read-all", "patch"],
      ["/session/{sessionID}/abort", "post"],
      ["/session/{sessionID}/side-chat", "post"],
    ] as const) {
      const requestBody = doc.paths[routePath]?.[method]?.requestBody
      expect(requestBody?.required).toBe(false)
      const schema = requestBody?.content?.["application/json"]?.schema as Record<string, unknown>
      expect(schema?.type).toBe("object")
      expect(Object.keys(schema)).toContain("properties")
    }
  })

  test("CI-03: HTTP project-directory selectors and task preflight reject relative or percent-encoded paths with 400 InvalidDirectoryError", async () => {
    const encodedWindows = "C%3A%5CUsers%5Cdemo%5Cproject-alpha"
    expect(() => resolveRequestProjectDirectory(encodedWindows)).toThrow(Filesystem.InvalidDirectoryError)
    try {
      resolveRequestProjectDirectory(encodedWindows)
    } catch (error) {
      expect(Filesystem.InvalidDirectoryError.isInstance(error)).toBe(true)
      if (Filesystem.InvalidDirectoryError.isInstance(error)) {
        expect(error.data.reason).toBe("relative-path")
        expect(error.data.message).toContain("unencoded absolute path")
      }
    }

    const relativeRes = await Server.App().request("http://localhost/project/current?directory=relative%2Fworkspace")
    expect(relativeRes.status).toBe(400)
    const relativeBody = (await relativeRes.json()) as { name: string; data: { reason: string; message: string } }
    expect(relativeBody.name).toBe("InvalidDirectoryError")
    expect(relativeBody.data.reason).toBe("relative-path")

    const encodedTaskRes = await Server.App().request("http://localhost/task", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-opencorvus-directory": encodedWindows,
      },
      body: JSON.stringify({ promptProfile: "code", prompt: "hello" }),
    })
    expect(encodedTaskRes.status).toBe(400)
    const encodedTaskBody = (await encodedTaskRes.json()) as { name: string; data: { reason: string } }
    expect(encodedTaskBody.name).toBe("InvalidDirectoryError")
    expect(encodedTaskBody.data.reason).toBe("relative-path")
    expect(existsSync(path.resolve(process.cwd(), encodedWindows))).toBe(false)

    await expect(
      prepareTaskCreateDirectory({ directory: encodedWindows, initGit: true }),
    ).rejects.toMatchObject({ name: "InvalidDirectoryError" })
  })

  test("CJ-02: checkpoint eligibility distinguishes external_change from backup_incomplete and SessionRewind schema accepts typed skippedFileDetails", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "oc-r26-rewind-"))
    try {
      const externalFile = path.join(dir, "dock-c.md")
      const incompleteFile = path.join(dir, "large.bin")
      const cleanFile = path.join(dir, "dock-d.md")

      const originalAfter = Buffer.from("recorded-after\n")
      writeFileSync(externalFile, "externally-edited-after-turn\n")
      writeFileSync(incompleteFile, "live-bytes\n")
      writeFileSync(cleanFile, originalAfter)

      const verdict = await FileCheckpoints.inspectRevertEligibility([
        {
          filePath: externalFile,
          existedBefore: false,
          afterHash: sha256(originalAfter),
        },
        {
          filePath: incompleteFile,
          existedBefore: true,
          // Missing beforeHash models an incomplete backup (e.g. >10 MiB file skipped at backup time)
          afterHash: sha256(Buffer.from("live-bytes\n")),
        },
        {
          filePath: cleanFile,
          existedBefore: false,
          afterHash: sha256(originalAfter),
        },
      ])

      expect(verdict.eligibleFiles).toEqual([path.resolve(cleanFile)])
      expect(verdict.skippedFileDetails).toEqual(
        [
          { filePath: path.resolve(externalFile), reason: "external_change" },
          { filePath: path.resolve(incompleteFile), reason: "backup_incomplete" },
        ].sort((a, b) => a.filePath.localeCompare(b.filePath)),
      )

      const parsed = SessionRewind.ResultSchema.parse({
        previewToken: "tok_r26",
        completeness: "partial",
        coverageIncomplete: false,
        evictedCount: 0,
        sessionID: "ses_1",
        targetMessageID: "msg_1",
        messagesAfterTarget: 3,
        patchCount: 0,
        checkpointCount: 2,
        affectedFiles: ["dock-d.md"],
        skippedFiles: ["dock-c.md"],
        skippedFileDetails: [{ path: "dock-c.md", reason: "external_change" }],
        filesReverted: false,
      })
      expect(parsed.coverageIncomplete).toBe(false)
      expect(parsed.skippedFileDetails).toEqual([{ path: "dock-c.md", reason: "external_change" }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
