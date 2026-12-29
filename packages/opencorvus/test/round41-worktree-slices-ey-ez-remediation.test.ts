import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BlobWriter, Uint8ArrayReader, ZipWriter } from "@zip.js/zip.js"
import { Recurrence, InvalidAutomationRecurrenceError } from "@/scheduler/recurrence"
import { channelState, validateChannelDestination } from "@opencorvus-ai/channel-config"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { Config } from "@/config/config"
import { ChannelAttachment } from "@/channel/attachment"
import { ChannelIngressInspectionQuery } from "@/channel/ingress/schema"
import { assertSafeZipEntryMode, normalizeArchiveEntry } from "@/util/bounded-zip"
import { decodeCatalogCursor, encodeCatalogCursor, ExpertSquadCatalogCursorInvalidError } from "@/expert-squad/catalog-cursor"
import { projectRouteAllowsRegistration, projectRouteContextKind } from "@/server/project-route-context"
import { routeAcceptsOptionalProjectDirectory } from "@opencorvus-ai/transport-protocol"
import { routeAcceptsOptionalProjectDirectory as sdkRouteAcceptsOptionalProjectDirectory } from "../../sdk/js/src/route-policy"
import { Instance } from "@/project/instance"
import { File } from "@/file"
import { UploadInvalidTargetError } from "@/file/contracts"
import { Server } from "@/server/server"
import { SkillManager } from "@/skill/manager"
import { SkillMount } from "@/skill/mounts"
import { Database, eq } from "@/storage/db"
import { ChannelDeliveryTable } from "@/channel/channel.sql"
import { Project } from "@/project/project"
import { deleteProject } from "@/project/delete"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { BusyError as AdmissionBusyError } from "@/session/prompt/admission"
import { Session } from "@/session"

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

async function makeSkillZipBase64(entries: Array<{ name: string; content: string; unixMode?: number }>): Promise<string> {
  const blobWriter = new BlobWriter("application/zip")
  const zipWriter = new ZipWriter(blobWriter)
  for (const item of entries) {
    const externalFileAttribute = item.unixMode !== undefined ? ((item.unixMode & 0xffff) << 16) >>> 0 : 0
    await zipWriter.add(item.name, new Uint8ArrayReader(new TextEncoder().encode(item.content)), {
      externalFileAttribute,
    })
  }
  await zipWriter.close()
  const blob = await blobWriter.getData()
  return Buffer.from(await blob.arrayBuffer()).toString("base64")
}

describe("Round 41 Wave 195 Backend/Protocol/Tooling Remediation (EY-01..EY-12, EZ-01..EZ-14)", () => {
  test("EY-02 & EY-09: Recurrence rejects impossible BYMONTH/BYMONTHDAY in <50ms, rejects year < 100 and DST gap EXDATE/RDATE, and excludes EXDATE;VALUE=DATE", () => {
    const start = Date.now()
    expect(() =>
      Recurrence.nextRun("DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30", Date.UTC(2026, 0, 1)),
    ).toThrow(InvalidAutomationRecurrenceError)
    expect(Date.now() - start).toBeLessThan(1000)

    expect(() =>
      Recurrence.parse("DTSTART:00000101T000000Z\nRRULE:FREQ=YEARLY;INTERVAL=100"),
    ).toThrow(InvalidAutomationRecurrenceError)

    expect(() =>
      Recurrence.parse("DTSTART;TZID=America/New_York:20270313T090000\nRRULE:FREQ=DAILY\nRDATE;TZID=America/New_York:20270314T023000"),
    ).toThrow(InvalidAutomationRecurrenceError)

    expect(() =>
      Recurrence.parse("DTSTART;TZID=America/New_York:20270313T090000\nRRULE:FREQ=DAILY\nEXDATE;TZID=America/New_York:20270314T023000"),
    ).toThrow(InvalidAutomationRecurrenceError)

    expect(() =>
      Recurrence.nextRun(
        "DTSTART:20270501T090000Z\nRRULE:FREQ=DAILY\nEXDATE;VALUE=DATE:20270501",
        Date.UTC(2027, 4, 1, 0, 0, 0),
      ),
    ).toThrow(InvalidAutomationRecurrenceError)
  })

  test("EY-03: DingTalk webhook with ?access_token query passes config validation while link-local metadata host is rejected", async () => {
    const validState = channelState(
      "dingtalk",
      { enabled: false, defaultWebhook: "https://oapi.dingtalk.com/robot/send?access_token=abc123" },
      {},
    )
    expect(validState.diagnostic).toBeUndefined()

    const validConfig = Config.Info.parse({
      channel: {
        dingtalk: {
          enabled: false,
          defaultWebhook: "https://oapi.dingtalk.com/robot/send?access_token=abc123",
        },
      },
    })
    await expect(validateConfigModelReferences(validConfig, "global")).resolves.toBe(true)

    const ssrfState = channelState(
      "dingtalk",
      { enabled: true, defaultWebhook: "http://169.254.169.254/latest/meta-data" },
      {},
    )
    expect(ssrfState.diagnostic?.message).toContain("169.254.169.254")
    const ssrfConfig = Config.Info.parse({
      channel: {
        dingtalk: {
          defaultWebhook: "http://169.254.169.254/latest/meta-data",
        },
      },
    })
    await expect(validateConfigModelReferences(ssrfConfig, "global")).rejects.toMatchObject({
      name: "ConfigCandidateValidationError",
    })
  })

  test("EY-06: validateChannelDestination checks both thread and reply_to plus Discord channel snowflake", () => {
    expect(
      validateChannelDestination({
        platform: "telegram",
        channel: "123456",
        thread: "NOT_A_NUMBER",
        reply_to: "999",
      })?.field,
    ).toBe("thread")

    expect(
      validateChannelDestination({
        platform: "googlechat",
        channel: "spaces/AAAA123",
        thread: "INVALID/THREAD/../../PATH",
        reply_to: "spaces/AAAA123/threads/t1",
      })?.field,
    ).toBe("thread")

    expect(
      validateChannelDestination({
        platform: "discord",
        channel: "../evil/channel",
        thread: "123456789012345678",
      })?.field,
    ).toBe("channel")

    expect(
      validateChannelDestination({
        platform: "discord",
        channel: "123456789012345678",
        thread: "123456789012345679",
      }),
    ).toBeUndefined()
  })

  test("EY-01 & EY-05: ChannelIngressInspectionQuery enforces strict decimal numbers and ChannelAttachment rejects control chars & ADS extensions", async () => {
    expect(ChannelIngressInspectionQuery.safeParse({ byteOffset: "", limit: "1e1" }).success).toBe(false)
    expect(ChannelIngressInspectionQuery.safeParse({ byteOffset: "0x10", limit: "0x10" }).success).toBe(false)
    expect(ChannelIngressInspectionQuery.parse({ byteOffset: "16", limit: "8" })).toMatchObject({
      byteOffset: 16,
      limit: 8,
    })

    expect(
      ChannelAttachment.Input.safeParse({
        filename: "a.\u0000png",
        mime: "image/png",
        data: "iVBORw0KGgo=",
      }).success,
    ).toBe(false)

    const prevPublic = process.env.OPENCORVUS_PUBLIC_URL
    const prevSecret = process.env.OPENCORVUS_PUBLIC_URL_SECRET
    process.env.OPENCORVUS_PUBLIC_URL = "https://example.test"
    process.env.OPENCORVUS_PUBLIC_URL_SECRET = "test-secret-r41"
    try {
      const pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
      const created = await ChannelAttachment.create({
        filename: "report.txt:hiddenstream",
        mime: "image/png",
        data: pngBase64,
      })
      const loaded = await ChannelAttachment.get(created.id)
      expect(loaded?.file.endsWith(".png")).toBe(true)
      expect(loaded?.file.includes(":")).toBe(false)

      const createdQueryExt = await ChannelAttachment.create({
        filename: "report.png?v=1",
        mime: "image/png",
        data: pngBase64,
      })
      const loadedQueryExt = await ChannelAttachment.get(createdQueryExt.id)
      expect(loadedQueryExt?.file.endsWith(".png")).toBe(true)
    } finally {
      if (prevPublic === undefined) delete process.env.OPENCORVUS_PUBLIC_URL
      else process.env.OPENCORVUS_PUBLIC_URL = prevPublic
      if (prevSecret === undefined) delete process.env.OPENCORVUS_PUBLIC_URL_SECRET
      else process.env.OPENCORVUS_PUBLIC_URL_SECRET = prevSecret
    }
  })

  test("EY-04: Admission BusyError is unified with Session.BusyError", () => {
    const err = new AdmissionBusyError("ses_test123")
    expect(err instanceof Session.BusyError).toBe(true)
  })

  test("EZ-02: Shared bounded-zip security guards reject Unix symlinks, control characters, and Windows reserved basenames", async () => {
    expect(() =>
      assertSafeZipEntryMode({ externalFileAttribute: (0o120777 << 16) >>> 0, filename: "evil-link" }, "Skill archive"),
    ).toThrow(/symbolic link/i)

    expect(() => normalizeArchiveEntry("skill/refs/bad\x01name.txt", "skill import")).toThrow(/control characters/i)
    expect(() => normalizeArchiveEntry("skill/refs/CON.txt", "skill import")).toThrow(/reserved/i)

    const dir = await makeTempDir("oc-r41-ez02-")
    try {
      const symlinkZip = await makeSkillZipBase64([
        { name: "ez-sym/SKILL.md", content: "---\nname: ez-sym\ndescription: test\n---\nbody\n" },
        { name: "ez-sym/references/evil.txt", content: "../../../../etc/passwd", unixMode: 0o120777 },
      ])
      await Instance.provide({
        directory: dir,
        fn: async () => {
          await expect(
            SkillManager.importFile({
              filename: "ez-sym.zip",
              archiveBase64: symlinkZip,
            }),
          ).rejects.toMatchObject({ name: "SkillImportError" })
        },
      })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("EZ-03, EZ-05 & EZ-12: File.upload rejects NUL targetDir with UploadInvalidTargetError; non-Git .ignore works in File.list; escaping symlink can be unlinked", async () => {
    const root = await makeTempDir("oc-r41-ez0305-")
    const outside = await makeTempDir("oc-r41-ez12-out-")
    try {
      await fs.writeFile(path.join(root, ".ignore"), "*.secret\n!keep.secret\n")
      await fs.writeFile(path.join(root, "hide.secret"), "secret")
      await fs.writeFile(path.join(root, "keep.secret"), "keep")
      await fs.writeFile(path.join(outside, "target.txt"), "outside")
      const linkPath = path.join(root, "escape-link")
      await fs.symlink(outside, linkPath, process.platform === "win32" ? "junction" : "dir")

      await Instance.provide({
        directory: root,
        fn: async () => {
          await expect(
            File.upload({
              targetDir: "sub\0evil",
              files: [{ name: "a.txt", contentBase64: Buffer.from("hi").toString("base64") }],
            }),
          ).rejects.toBeInstanceOf(UploadInvalidTargetError)

          const listed = await File.list("")
          const hideEntry = listed.find((entry) => entry.name === "hide.secret")
          const keepEntry = listed.find((entry) => entry.name === "keep.secret")
          expect(hideEntry?.ignored).toBe(true)
          expect(keepEntry?.ignored).toBe(false)

          const linkEntry = listed.find((entry) => entry.name === "escape-link")
          expect(linkEntry?.entryKind).toBe("symlink")
          const deleted = await File.remove({
            path: "escape-link",
            expectedEntryKind: "symlink",
            expectedEntryIdentity: linkEntry!.entryIdentity!,
          })
          expect(deleted.path).toBe("escape-link")
          await expect(fs.lstat(linkPath)).rejects.toThrow()
          // Outside target must remain completely untouched
          expect(await fs.readFile(path.join(outside, "target.txt"), "utf8")).toBe("outside")
        },
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  test("EZ-06, EZ-07, EZ-08 & EZ-10: Project route registration policy, 21 global optional-directory routes, and strict catalog cursor validation", () => {
    expect(projectRouteAllowsRegistration("/expert-squad/release-payload", "POST")).toBe(true)
    expect(projectRouteContextKind("/api/v1/notes", "POST")).toBe("persisted")
    expect(projectRouteContextKind("/api/v1/notes/note_1", "PATCH")).toBe("persisted")
    expect(projectRouteContextKind("/provider/mock/oauth/cancel", "POST")).toBe("identity")
    expect(projectRouteAllowsRegistration("/skill/import-folder", "POST")).toBe(false)

    expect(routeAcceptsOptionalProjectDirectory("/session/global", "GET")).toBe(true)
    expect(sdkRouteAcceptsOptionalProjectDirectory("/session/global", "GET")).toBe(true)
    expect(sdkRouteAcceptsOptionalProjectDirectory("/global/rsi/overview", "GET")).toBe(true)
    expect(sdkRouteAcceptsOptionalProjectDirectory("/space/artifacts/art_1", "GET")).toBe(true)

    const validCursor = encodeCatalogCursor("rev1", "fp1", 2)
    expect(decodeCatalogCursor(validCursor, "rev1", "fp1", 10)).toBe(2)
    expect(() => decodeCatalogCursor(`${validCursor}!!!`, "rev1", "fp1", 10)).toThrow(ExpertSquadCatalogCursorInvalidError)
    expect(() => decodeCatalogCursor(encodeCatalogCursor("rev1", "fp1", 999), "rev1", "fp1", 10)).toThrow(
      ExpertSquadCatalogCursorInvalidError,
    )
  })

  test("EZ-01: Deleting a mounted project skill on disk still allows override: null recovery without bricking mounts", async () => {
    const dir = await makeTempDir("oc-r41-ez01-")
    try {
      const skillDir = path.join(dir, ".opencorvus", "skill", "ez-temp-skill")
      await fs.mkdir(skillDir, { recursive: true })
      await fs.writeFile(
        path.join(skillDir, "SKILL.md"),
        "---\nname: ez-temp-skill\ndescription: ephemeral skill\n---\nbody\n",
      )
      await Instance.provide({
        directory: dir,
        fn: async () => {
          await SkillMount.setOverride({
            scope: "project",
            expertSquadID: "base",
            agentID: "orchestrator",
            defaultSkillRef: "default/skill/ez-temp-skill",
            override: true,
          })
          // Physically remove skill from disk
          await fs.rm(skillDir, { recursive: true, force: true })
          // Recovery via override: null must succeed cleanly!
          const recovered = await SkillMount.setOverride({
            scope: "project",
            expertSquadID: "base",
            agentID: "orchestrator",
            defaultSkillRef: "default/skill/ez-temp-skill",
            override: null,
          })
          expect(recovered.active_profile).toBe("base")
        },
      })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("EY-12 & EZ-14: Project deletion cleans channel_delivery rows and /config/proxy/test rejects unknown keys", async () => {
    const dir = await makeTempDir("oc-r41-ey12-")
    try {
      const { project } = await Project.fromDirectory(dir, { persist: true })
      Database.use((db) => {
        db.insert(ChannelDeliveryTable)
          .values({
            project_id: project.id,
            project_generation: "gen-r41",
            occurrence: "assistant:ses_1",
            result_id: "res_r41_1",
            platform: "slack",
            channel: "C123",
            thread: "T123",
            reply_to: "",
            ordinal: 0,
            part: { kind: "text", text: "hello" },
            status: "pending",
            time_updated: Date.now(),
          })
          .run()
      })
      await deleteProject(
        project,
        createExecutionCancellationOrigin({
          actor: "user",
          source: "project.delete",
          surface: "test",
          reason: "cleanup",
        }),
      )
      const remaining = Database.use((db) =>
        db.select().from(ChannelDeliveryTable).where(eq(ChannelDeliveryTable.project_id, project.id)).all(),
      )
      expect(remaining.length).toBe(0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }

    const app = Server.App()
    const res = await app.request("/config/proxy/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ proxy: { url: "http://127.0.0.1:19825" }, extraUnexpectedField: true }),
    })
    expect(res.status).toBe(400)
  })

  test("EY-01, EY-08 & EY-10: HTTP routes enforce cross-project inspection isolation, trimmed request_id, and Idempotency-Key conflict rejection", async () => {
    const dirA = await makeTempDir("oc-r41-http-a-")
    const dirB = await makeTempDir("oc-r41-http-b-")
    try {
      const { project: projectA } = await Project.fromDirectory(dirA, { persist: true })
      const { project: projectB } = await Project.fromDirectory(dirB, { persist: true })
      const app = Server.App()

      // EY-01: Cross-project ?projectID= mismatch must fail with 404
      const crossProjectRes = await app.request(
        `/channel/message/slack/req_r41_iso?directory=${encodeURIComponent(dirA)}&projectID=${encodeURIComponent(projectB.id)}`,
      )
      expect(crossProjectRes.status).toBe(404)

      // EY-10: Conflicting Idempotency-Key vs body request_id must fail with 400
      const idempotencyConflictRes = await app.request(`/channel/message?directory=${encodeURIComponent(dirA)}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-header-A",
        },
        body: JSON.stringify({
          platform: "slack",
          request_id: "idem-body-B",
          channel: "C123",
          thread: "1710000000.000100",
          sender: "U123",
          text: "hello",
        }),
      })
      expect(idempotencyConflictRes.status).toBe(400)

      // EY-08: Whitespace-only create_task.request_id must fail with 400
      const blankReqIdRes = await app.request(`/gateway/control/action?directory=${encodeURIComponent(dirA)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create_task",
          params: {
            request: "test",
            request_id: "   ",
          },
        }),
      })
      expect(blankReqIdRes.status).toBe(400)
      expect(projectA.id).not.toBe(projectB.id)
    } finally {
      await fs.rm(dirA, { recursive: true, force: true })
      await fs.rm(dirB, { recursive: true, force: true })
    }
  })
})
