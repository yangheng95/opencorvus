import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { AttachmentStore } from "../src/storage/attachment-store"
import { ReadTool } from "../src/tool/read"
import { Tool } from "../src/tool/tool"
import { WORK_ARTIFACT_PROFILE_IDS, WorkArtifactProfileRegistry } from "../src/work-artifact/profile-registry"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

async function context(): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Project Office source snapshot" })
  return {
    sessionID: session.id,
    messageID: "message_office_source_snapshot",
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    metadata() {},
    executionAuthority: {
      kind: "conversation",
      sessionID: session.id,
      projectID: Instance.project.id,
      directory: Instance.directory,
    },
    executionSurface: Tool.executionSurface(["read"], []),
  }
}

test("project Office reads capture exact immutable bytes, names, profiles and local source identity", async () => {
  await using project = await memoryProject("project-office-source")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const reader = await ReadTool.init(),
        ctx = await context()
      await fs.mkdir(path.join(project.path, "资料"))
      for (const [index, id] of WORK_ARTIFACT_PROFILE_IDS.entries()) {
        const extension = ["pptx", "docx", "xlsx"][index]!
        const filename = `已有原件（终版）.${extension}`
        const filePath = path.join(project.path, "资料", filename)
        // Snapshotting preserves opaque bytes. Native package inspection has its own real checker.
        const bytes = Buffer.from(`PK\u0003\u0004 snapshot-only ${extension}\u0000 原始字节`)
        await fs.writeFile(filePath, bytes)
        const result = await reader.execute({ filePath: path.relative(project.path, filePath) }, ctx)
        const payload = JSON.parse(result.output.slice(result.output.indexOf("\n") + 1))
        const profile = WorkArtifactProfileRegistry.require(id)
        expect(payload.profile).toBe(id)
        expect(payload.source).toMatchObject({ filename, mime: profile.mimeTypes[0], size: bytes.length })
        expect(result.metadata).toMatchObject({
          readType: "binary",
          lines: 0,
          totalLines: 0,
          truncated: false,
          profile: id,
          source: payload.source,
        })
        expect(result.sources![0]).toMatchObject({
          path: filePath,
          title: path.relative(project.path, filePath),
          provider: "opencorvus-read",
        })
        const snapshot = await AttachmentStore.readVerifiedReference({
          projectID: Instance.project.id,
          url: payload.source.url,
        })
        expect(snapshot.bytes).toEqual(bytes)
        expect(await fs.readFile(filePath)).toEqual(bytes)
        const canonical = await reader.execute({ filePath: payload.source.url }, ctx)
        if (!("source" in canonical.metadata)) throw new Error("Expected the canonical Office source")
        expect(canonical.metadata.source).toEqual(payload.source)
        expect(canonical.sources![0]).toMatchObject({ origin: "attachment", title: filename })

        const updated = Buffer.concat([bytes, Buffer.from("\nupdated source")])
        await fs.writeFile(filePath, updated)
        const next = await reader.execute({ filePath }, ctx)
        expect(
          (await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: payload.source.url }))
            .bytes,
        ).toEqual(bytes)
        const source = "source" in next.metadata ? next.metadata.source : undefined
        if (!source || typeof source !== "object" || !("url" in source) || typeof source.url !== "string") {
          throw new Error("Expected an updated Office source URL")
        }
        expect(
          (
            await AttachmentStore.readVerifiedReference({
              projectID: Instance.project.id,
              url: source.url,
            })
          ).bytes,
        ).toEqual(updated)
      }
    },
  })
}, 30_000)

test("oversized Office input returns its exact qualified size error", async () => {
  await using project = await memoryProject("project-office-size-contract")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const filePath = path.join(project.path, "oversized.xlsx")
      const limit = WorkArtifactProfileRegistry.require("office.spreadsheet@1").limits.inputBytes
      const file = await fs.open(filePath, "wx")
      try {
        await file.truncate(limit + 1)
      } finally {
        await file.close()
      }
      const reader = await ReadTool.init(),
        ctx = await context()
      await expect(reader.execute({ filePath }, ctx)).rejects.toThrow(
        `Office source exceeds ${limit} bytes: ${filePath}`,
      )
      expect((await fs.stat(filePath)).size).toBe(limit + 1)
    },
  })
}, 30_000)
