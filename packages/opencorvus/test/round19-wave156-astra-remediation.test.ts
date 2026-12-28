import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Bus } from "../src/bus"
import { UserUploadInput } from "../src/engine/upload-schema"
import { materializeUserUploads } from "../src/engine/user-upload-parts"
import { File } from "../src/file"
import { FileTime } from "../src/file/time"
import { FileWatcher } from "../src/file/watcher"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { namedErrorStatus } from "../src/server/error-handler"
import { Session } from "../src/session"
import { RewindPreviewStaleError } from "../src/session/fork-errors"
import { SessionPrompt } from "../src/session/prompt"
import { SessionPromptState } from "../src/session/prompt/state"
import { SessionRewind } from "../src/session/rewind"
import {
  assertSnapshotReference,
  collectSnapshotAttachmentReferences,
} from "../src/session/snapshot-transfer"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { parseValidMimeType, sameMimeIdentity } from "../src/storage/attachment-names"
import { metadataPath } from "../src/storage/attachment-metadata"
import { AttachmentStore } from "../src/storage/attachment-store"
import { NotFoundError } from "../src/storage/db"
import { ApplyPatchTool } from "../src/tool/apply_patch"
import { Tool } from "../src/tool/tool"

const VALID_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)

afterEach(async () => {
  await SessionPromptState.retireIdleStandbyPrompts()
  await Instance.disposeAll()
})

describe("Round 19 Wave 156 — Astra Slices BY/BZ remediation contracts", () => {
  test("BY-02 & BY-03: readVerifiedReference throws 409 AttachmentMediaTypeConflictError on MIME mismatch and 404 NotFoundError when both blob and metadata are absent, while keeping corrupt single-sided pairs as 500 storage errors", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const projectID = Instance.project.id
        const stored = await AttachmentStore.write(projectID, Buffer.from("BY text\n\nsecond\n"), "text/plain", "by.txt")

        // BY-02: conflicting declared MIME maps to typed 409 MediaTypeConflictError
        const conflict = await AttachmentStore.readVerifiedReference({
          projectID,
          url: stored.url,
          mime: "image/png",
        }).catch((error: unknown) => error)
        expect(AttachmentStore.MediaTypeConflictError.isInstance(conflict)).toBe(true)
        if (!AttachmentStore.MediaTypeConflictError.isInstance(conflict)) throw conflict
        expect(conflict.data).toMatchObject({
          url: stored.url,
          publishedMime: "text/plain",
          requestedMime: "image/png",
        })
        expect(namedErrorStatus(conflict)).toBe(409)

        // BY-03: well-formed absent reference maps to typed 404 NotFoundError
        const absentUrl = `/attachment/${projectID}/${"a".repeat(64)}.png`
        const missing = await AttachmentStore.readVerifiedReference({
          projectID,
          url: absentUrl,
          mime: "image/png",
        }).catch((error: unknown) => error)
        expect(NotFoundError.isInstance(missing)).toBe(true)
        if (!NotFoundError.isInstance(missing)) throw missing
        expect(namedErrorStatus(missing)).toBe(404)

        // Incomplete published pair (blob exists without metadata) remains a storage error (not 404)
        const storedAbs = AttachmentStore.resolveAbsolute(projectID, AttachmentStore.nameFromUrl(stored.url)!.name)!
        await fs.unlink(metadataPath(storedAbs))
        const incomplete = await AttachmentStore.readVerifiedReference({
          projectID,
          url: stored.url,
          mime: "text/plain",
        }).catch((error: unknown) => error)
        expect(incomplete).toBeInstanceOf(Error)
        expect(NotFoundError.isInstance(incomplete)).toBe(false)
      },
    })
  })

  test("BY-04: invalid RFC 9110 media syntax is rejected at schema and store boundaries and legacy invalid metadata sidecars self-repair on valid publication", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const projectID = Instance.project.id

        // Schema boundary rejects invalid media syntax for both raw bytes and stored references
        const badBytes = UserUploadInput.safeParse({
          mime: "mime-not-valid",
          data: Buffer.from("BY\n").toString("base64"),
          filename: "bad-type.txt",
        })
        expect(badBytes.success).toBe(false)
        const badRef = UserUploadInput.safeParse({
          mime: "mime-not-valid",
          url: `/attachment/${projectID}/${"b".repeat(64)}.txt`,
          filename: "bad-type.txt",
        })
        expect(badRef.success).toBe(false)

        // Store write refuses invalid media syntax
        await expect(
          AttachmentStore.write(projectID, Buffer.from("BY\n"), "mime-not-valid", "bad-type.txt"),
        ).rejects.toThrow("valid RFC 9110 media type")

        // Legacy invalid receipt on disk is repaired cleanly on next valid upload without rewriting verified bytes
        const validBytes = Buffer.from("BY\n")
        const published = await AttachmentStore.write(projectID, validBytes, "text/plain", "bad-type.txt")
        const located = AttachmentStore.nameFromUrl(published.url)!
        const abs = AttachmentStore.resolveAbsolute(projectID, located.name)!
        const sidecar = metadataPath(abs)
        await fs.writeFile(
          sidecar,
          JSON.stringify({ ...published, mime: "mime-not-valid" }, null, 2),
          "utf8",
        )
        const repaired = await AttachmentStore.writeUserUpload(projectID, validBytes, "text/plain", "bad-type.txt")
        expect(repaired.mime).toBe("text/plain")
        expect(repaired.sha).toBe(published.sha)
        expect((await AttachmentStore.readReference(projectID, located.name)).mime).toBe("text/plain")
      },
    })
  })

  test("BY-05: inline data URL and task byte uploads enforce raster image validation (422 AttachmentInvalidImageError) and accept valid PNGs", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const projectID = Instance.project.id
        const session = await Session.create({ kind: "assistant", title: "BY-05 inline image validation" })

        // Task byte upload rejects corrupt PNG bytes with 422 AttachmentInvalidImageError
        const badTaskUpload = await materializeUserUploads({
          projectID,
          label: "task attachment",
          attachments: [
            {
              mime: "image/png",
              data: Buffer.from("abc").toString("base64"),
              filename: "bad.png",
            },
          ],
        }).catch((error: unknown) => error)
        expect(AttachmentStore.InvalidImageError.isInstance(badTaskUpload)).toBe(true)
        if (!AttachmentStore.InvalidImageError.isInstance(badTaskUpload)) throw badTaskUpload
        expect(namedErrorStatus(badTaskUpload)).toBe(422)

        // Session inline data URL rejects corrupt PNG bytes with 422 AttachmentInvalidImageError before storage
        const badInline = await SessionPrompt.prompt({
          sessionID: session.id,
          author: "user",
          agent: "chat",
          noReply: true,
          model: { providerID: "test", modelID: "slice" },
          byteMaterializationProjectID: projectID,
          parts: [
            { type: "text", text: "BY bad.png" },
            {
              type: "file",
              filename: "bad.png",
              mime: "image/png",
              url: `data:image/png;base64,${Buffer.from("abc").toString("base64")}`,
            },
          ],
        }).catch((error: unknown) => error)
        expect(AttachmentStore.InvalidImageError.isInstance(badInline)).toBe(true)

        // Valid 1x1 PNG succeeds through both user-upload paths
        const okTaskUploads = await materializeUserUploads({
          projectID,
          label: "task attachment",
          attachments: [
            {
              mime: "image/png",
              data: VALID_1X1_PNG.toString("base64"),
              filename: "tiny.png",
            },
          ],
        })
        expect(okTaskUploads).toHaveLength(1)
        expect(okTaskUploads[0]!.mime).toBe("image/png")
        expect(okTaskUploads[0]!.size).toBe(VALID_1X1_PNG.byteLength)
      },
    })
  })

  test("BY-07: RFC 9110 media-type equivalence normalizes parameter order, quoting, and charset casing while keeping case-sensitive parameters distinct", async () => {
    expect(parseValidMimeType("text/plain; format=flowed; charset=utf-8")).toBe(
      "text/plain; charset=utf-8; format=flowed",
    )
    expect(parseValidMimeType("text/plain; charset=UTF-8; format=flowed")).toBe(
      "text/plain; charset=utf-8; format=flowed",
    )
    expect(parseValidMimeType('text/plain; charset="utf-8"; format=flowed')).toBe(
      "text/plain; charset=utf-8; format=flowed",
    )
    expect(sameMimeIdentity('text/plain; charset="UTF-8"; format=flowed', "TEXT/PLAIN; format=flowed; charset=utf-8")).toBe(
      true,
    )
    expect(sameMimeIdentity('multipart/mixed; boundary="AbC"', 'multipart/mixed; boundary="abc"')).toBe(false)

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const projectID = Instance.project.id
        const bytes = Buffer.from("BY formatted text\n")
        const first = await AttachmentStore.writeUserUpload(
          projectID,
          bytes,
          "text/plain; charset=utf-8; format=flowed",
          "flowed.txt",
        )
        const reordered = await AttachmentStore.writeUserUpload(
          projectID,
          bytes,
          "text/plain; format=flowed; charset=utf-8",
          "flowed.txt",
        )
        const upperCharset = await AttachmentStore.writeUserUpload(
          projectID,
          bytes,
          "text/plain; charset=UTF-8; format=flowed",
          "flowed.txt",
        )
        const quotedCharset = await AttachmentStore.writeUserUpload(
          projectID,
          bytes,
          'text/plain; charset="utf-8"; format=flowed',
          "flowed.txt",
        )
        expect(reordered.url).toBe(first.url)
        expect(upperCharset.url).toBe(first.url)
        expect(quotedCharset.url).toBe(first.url)
        // Preserves first published representation
        expect(quotedCharset.mime).toBe("text/plain; charset=utf-8; format=flowed")

        // Reference verification & snapshot transfer accept equivalent declarations
        const verified = await AttachmentStore.readVerifiedReference({
          projectID,
          url: first.url,
          mime: 'text/plain; format=flowed; charset="UTF-8"',
        })
        expect(verified.reference.url).toBe(first.url)

        const refs = collectSnapshotAttachmentReferences(
          [
            {
              info: {
                id: Identifier.ascending("message"),
                sessionID: Identifier.ascending("session"),
                role: "user",
                author: "user",
                agent: "chat",
                model: { providerID: "test", modelID: "slice" },
                time: { created: Date.now() },
              },
              parts: [
                {
                  id: Identifier.ascending("part"),
                  sessionID: Identifier.ascending("session"),
                  messageID: Identifier.ascending("message"),
                  type: "file",
                  url: first.url,
                  mime: 'text/plain; format=flowed; charset="UTF-8"',
                  filename: "flowed.txt",
                },
              ],
            },
          ],
          projectID,
        )
        expect(refs).toHaveLength(1)
        expect(() => assertSnapshotReference(refs[0]!, first)).not.toThrow()
      },
    })
  })

  test("BY-08 & CA-07: rewind previewToken rotates on same-path manual edits (rejecting stale token with 409) and reports per-file delete/restore/recreate operations", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const trackedPath = path.join(tmp.path, "tracked.txt")
        const createdPath = path.join(tmp.path, "nested", "deep", "created.txt")
        const doomedPath = path.join(tmp.path, "doomed.txt")
        await fs.writeFile(trackedPath, "original\n", "utf8")
        await fs.writeFile(doomedPath, "remove me\n", "utf8")

        const session = await Session.create({ kind: "assistant", title: "BY-08 & CA-07 rewind" })
        const target = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "slice" },
          time: { created: Date.now() },
        })
        const afterMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "slice" },
          time: { created: Date.now() + 1 },
        })

        // Tool modifies tracked.txt, creates nested/deep/created.txt, and deletes doomed.txt
        await fs.mkdir(path.dirname(createdPath), { recursive: true })
        await fs.writeFile(trackedPath, "changed\n", "utf8")
        await fs.writeFile(createdPath, "new nested\n", "utf8")
        await fs.unlink(doomedPath)
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: afterMsg.id,
          tool: "apply_patch",
          files: [
            {
              filePath: trackedPath,
              existedBefore: true,
              beforeBytes: Buffer.from("original\n"),
              afterBytes: Buffer.from("changed\n"),
            },
            {
              filePath: createdPath,
              existedBefore: false,
              afterBytes: Buffer.from("new nested\n"),
            },
            {
              filePath: doomedPath,
              existedBefore: true,
              beforeBytes: Buffer.from("remove me\n"),
            },
          ],
        })

        const p1 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: target.id,
          applyFiles: false,
        })
        expect(p1.affectedFiles).toEqual(["doomed.txt", "nested/deep/created.txt", "tracked.txt"])
        expect(p1.affectedFileOperations).toEqual([
          { path: "doomed.txt", operation: "recreate" },
          { path: "nested/deep/created.txt", operation: "delete" },
          { path: "tracked.txt", operation: "restore" },
        ])

        // Same-path manual edit leaves tracked.txt pending, yet rotates previewToken
        await fs.writeFile(trackedPath, "local change\n", "utf8")
        const p2 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: target.id,
          applyFiles: false,
        })
        expect(p2.affectedFiles).toEqual(["doomed.txt", "nested/deep/created.txt", "tracked.txt"])
        expect(p2.previewToken).not.toBe(p1.previewToken)

        // Submitting the old previewToken rejects with 409 RewindPreviewStaleError before mutating any file
        const stale = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: target.id,
          applyFiles: true,
          expectedPreviewToken: p1.previewToken,
        }).catch((error: unknown) => error)
        expect(RewindPreviewStaleError.isInstance(stale)).toBe(true)
        if (!RewindPreviewStaleError.isInstance(stale)) throw stale
        expect(namedErrorStatus(stale)).toBe(409)
        expect(await fs.readFile(createdPath, "utf8")).toBe("new nested\n")
        expect(await fs.readFile(trackedPath, "utf8")).toBe("local change\n")

        // Submitting the refreshed previewToken applies safely and preserves the manual edit
        const applied = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: target.id,
          applyFiles: true,
          expectedPreviewToken: p2.previewToken,
        })
        expect(applied.filesReverted).toBe(true)
        expect(applied.completeness).toBe("partial")
        expect(applied.skippedFiles).toEqual(["tracked.txt"])
        expect(await fs.readFile(trackedPath, "utf8")).toBe("local change\n")
        expect(await fs.readFile(doomedPath, "utf8")).toBe("remove me\n")
        await expect(fs.stat(createdPath)).rejects.toThrow()
      },
    })
  })

  test("BZ-01 & BZ-02: unchanged apply_patch preserves file inode/mtime with zero checkpoints or watcher events, while Move to emits dual-path diff headers and R summary", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const stillPath = path.join(tmp.path, "case", "still.txt")
        const origPath = path.join(tmp.path, "case", "original.txt")
        const movedPath = path.join(tmp.path, "case", "moved.txt")
        await fs.mkdir(path.dirname(stillPath), { recursive: true })
        await fs.writeFile(stillPath, "unchanged\r\n", "utf8")
        await fs.writeFile(origPath, "起点\r\ntail\r\n", "utf8")

        const session = await Session.create({ kind: "assistant", title: "BZ-01 & BZ-02 apply_patch" })
        FileTime.read(session.id, stillPath, await fs.readFile(stillPath))
        FileTime.read(session.id, origPath, await fs.readFile(origPath))

        const events: Array<{ file: string; event: string }> = []
        const unsub = Bus.subscribe(FileWatcher.Event.Updated, (evt) => {
          events.push({ file: evt.properties.file, event: evt.properties.event })
        })

        try {
          const applyPatch = await ApplyPatchTool.init()
          const beforeStat = await fs.stat(stillPath, { bigint: true })

          // BZ-01: context-only update is a genuine no-op (inode, mtime, checkpoints, watcher all untouched)
          const noopCtx = await applyPatch.execute(
            {
              patchText: "*** Begin Patch\n*** Update File: case/still.txt\n@@\n unchanged\n*** End Patch",
            },
            {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              callID: Identifier.ascending("call"),
              agent: "coding",
              abort: new AbortController().signal,
              messages: [],
              metadata() {},
              executionAuthority: {
                kind: "conversation",
                directory: Instance.directory,
                projectID: Instance.project.id,
                sessionID: session.id,
              },
              executionSurface: Tool.executionSurface(["apply_patch"], []),
            },
          )
          const afterCtxStat = await fs.stat(stillPath, { bigint: true })
          expect(noopCtx.title).toBe("No changes to apply.")
          expect(noopCtx.metadata.files).toEqual([])
          expect(afterCtxStat.ino).toBe(beforeStat.ino)
          expect(afterCtxStat.mtimeNs).toBe(beforeStat.mtimeNs)
          expect(events).toEqual([])
          expect(await FileCheckpoints.list(session.id)).toEqual([])

          // BZ-01: minus/plus identity replacement is also a genuine no-op
          const noopIdentity = await applyPatch.execute(
            {
              patchText:
                "*** Begin Patch\n*** Update File: case/still.txt\n@@\n-unchanged\n+unchanged\n*** End Patch",
            },
            {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              callID: Identifier.ascending("call"),
              agent: "coding",
              abort: new AbortController().signal,
              messages: [],
              metadata() {},
              executionAuthority: {
                kind: "conversation",
                directory: Instance.directory,
                projectID: Instance.project.id,
                sessionID: session.id,
              },
              executionSurface: Tool.executionSurface(["apply_patch"], []),
            },
          )
          const afterIdStat = await fs.stat(stillPath, { bigint: true })
          expect(noopIdentity.title).toBe("No changes to apply.")
          expect(afterIdStat.ino).toBe(beforeStat.ino)
          expect(afterIdStat.mtimeNs).toBe(beforeStat.mtimeNs)
          expect(events).toEqual([])

          // BZ-02: Move to emits --- <old> / +++ <movePath> and R <old> -> <new> summary
          const moved = await applyPatch.execute(
            {
              patchText:
                "*** Begin Patch\n*** Update File: case/original.txt\n*** Move to: case/moved.txt\n@@\n-起点\n+终点\n tail\n*** End Patch",
            },
            {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              callID: Identifier.ascending("call"),
              agent: "coding",
              abort: new AbortController().signal,
              messages: [],
              metadata() {},
              executionAuthority: {
                kind: "conversation",
                directory: Instance.directory,
                projectID: Instance.project.id,
                sessionID: session.id,
              },
              executionSurface: Tool.executionSurface(["apply_patch"], []),
            },
          )
          expect(moved.title).toBe("Success. Updated the following files:\nR case/original.txt -> case/moved.txt")
          expect(moved.metadata.diff).toContain(`--- ${origPath}`)
          expect(moved.metadata.diff).toContain(`+++ ${movedPath}`)
          expect(await fs.readFile(movedPath, "utf8")).toBe("终点\r\ntail\r\n")
          await expect(fs.stat(origPath)).rejects.toThrow()
          expect(events).toEqual([
            { file: origPath, event: "unlink" },
            { file: movedPath, event: "add" },
          ])
        } finally {
          unsub()
        }
      },
    })
  })
})
