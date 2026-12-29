import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { projectRouteAllowsRegistration, projectRouteContextKind } from "@/server/project-route-context"
import { PromotionInput } from "@/project/promotion-contracts"
import { Pty } from "@/pty"
import { assertAllowedFilePath, assertUploadFileName } from "@/file/paths"
import { Filesystem } from "@/util/filesystem"
import { parseValidMimeType } from "@/storage/attachment-names"
import { createStreamSocketTransport } from "@/server/stream-socket"
import {
  STREAM_SOCKET_METHOD_HEADER,
  STREAM_SOCKET_PATH,
  STREAM_SOCKET_TARGET_HEADER,
} from "@opencorvus-ai/transport-protocol"
import { acquireControlLease } from "@/engine/control-lease"
import {
  createProcessBoundLeaseOwnerOccurrenceID,
  isProcessBoundLeaseOwnerDead,
} from "@/engine/process-liveness"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import {
  assertPublicSessionOperationAuthority,
  MissionSessionAuthorityError,
  RootSessionExecutionAuthorityError,
} from "@/mission/public-session-authority"
import { SessionRewindConflict } from "@/server/error"
import { ArchivedSessionMutationError } from "@/session/archive-target"
import { recordStandaloneUnmeasuredAttempt } from "@/usage/unmeasured-attempt"
import { ProviderUnmeasuredAttemptTable, ProviderUsageEventTable } from "@/usage/usage.sql"
import { Database, eq } from "@/storage/db"
import { Instance } from "@/project/instance"
import { Identifier } from "@/id/id"
import { assertValidCliBooleanFlags, executionInvocation } from "@/cli/run-error"
import { Recurrence } from "@/scheduler/recurrence"
import { PromptInput } from "@/session/prompt/schema"
import { ConfigCandidateValidationError, validateConfigCandidate } from "@/config/candidate-validation"
import { ChannelIngressInspectionQuery } from "@/channel/ingress/schema"
import { createHash } from "node:crypto"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

describe("Round 22 Slices ES-EU root-cause remediation positive contracts", () => {
  test("ES-01 & ES-09: route policies classify promote-anonymous as non-registering and all /api/v1/notes CRUD as persisted", () => {
    expect(projectRouteAllowsRegistration("/project/current/promote-anonymous", "POST")).toBe(false)
    expect(projectRouteContextKind("/api/v1/notes", "GET")).toBe("persisted")
    expect(projectRouteContextKind("/api/v1/notes/note_123", "GET")).toBe("persisted")
    expect(projectRouteContextKind("/api/v1/notes", "POST")).toBe("persisted")
    expect(projectRouteContextKind("/api/v1/notes/note_123", "PATCH")).toBe("persisted")
    expect(projectRouteContextKind("/api/v1/notes/note_123", "DELETE")).toBe("persisted")
  })

  test("ES-03 & EU-07: lone UTF-16 surrogates are rejected across basename, promotion, PTY title, prompt input, and config validation", async () => {
    expect(() => assertUploadFileName("bad\uD800file")).toThrow(/lone UTF-16 surrogates/i)

    const badPromoName = PromotionInput.safeParse({
      destinationParent: "/tmp",
      name: "proj\uDFFF",
    })
    expect(badPromoName.success).toBe(false)

    const badPromoParent = PromotionInput.safeParse({
      destinationParent: "/tmp/\uD800",
      name: "valid-proj",
    })
    expect(badPromoParent.success).toBe(false)

    const badPtyTitle = Pty.Title.safeParse("term-\uD800")
    expect(badPtyTitle.success).toBe(false)

    const badPrompt = PromptInput.safeParse({
      sessionID: "ses_1",
      parts: [{ type: "text", text: "hello \uD800 world" }],
    })
    expect(badPrompt.success).toBe(false)

    await expect(
      validateConfigCandidate({
        config: { username: "user-\uDFFF" },
        root: "config",
        providerScope: "global",
      }),
    ).rejects.toThrow(ConfigCandidateValidationError)
  })

  test("ES-04: Filesystem.resolve maps NUL bytes to InvalidDirectoryError(invalid-null-byte)", () => {
    let caught: unknown
    try {
      Filesystem.resolve("C:\\projects\\bad\0path")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Filesystem.InvalidDirectoryError)
    expect((caught as InstanceType<typeof Filesystem.InvalidDirectoryError>).data.reason).toBe("invalid-null-byte")
  })

  test("ES-06: assertAllowedFilePath rejects trailing path separators while allowing ordinary relative files", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const readme = path.join(project.path, "readme.txt")
        await fs.writeFile(readme, "ok", "utf8")
        await expect(assertAllowedFilePath({ file: "readme.txt", fullPath: readme })).resolves.toBeUndefined()

        await expect(
          assertAllowedFilePath({ file: "nested/", fullPath: path.join(project.path, "nested") }),
        ).rejects.toThrow(/must not end with a path separator/i)
        await expect(
          assertAllowedFilePath({ file: "nested\\", fullPath: path.join(project.path, "nested") }),
        ).rejects.toThrow(/must not end with a path separator/i)
      },
    })
  })

  test("ES-07: parseValidMimeType rejects wildcard media ranges and accepts concrete media types", () => {
    expect(parseValidMimeType("application/octet-stream")).toBe("application/octet-stream")
    expect(parseValidMimeType("text/plain; charset=UTF-8")).toBe("text/plain; charset=utf-8")
    expect(parseValidMimeType("*/*")).toBeUndefined()
    expect(parseValidMimeType("image/*")).toBeUndefined()
    expect(parseValidMimeType("text/*; charset=utf-8")).toBeUndefined()
  })

  test("ES-08: stream-socket prepare rejects self-referential trailing/duplicate/percent-encoded stream paths and malformed escapes while accepting valid targets", async () => {
    const transport = createStreamSocketTransport(async () =>
      new Response("data: ok\n\n", { headers: { "content-type": "text/event-stream" } }),
    )
    try {
      const sendTarget = async (targetPath: string) => {
        const req = new Request(`http://127.0.0.1:4096${STREAM_SOCKET_PATH}`, {
          method: "POST",
          headers: {
            [STREAM_SOCKET_METHOD_HEADER]: "POST",
            [STREAM_SOCKET_TARGET_HEADER]: targetPath,
          },
          body: JSON.stringify({ parts: [] }),
        })
        return transport.prepare(req)
      }

      const validRes = await sendTarget("/session/ses_1/message")
      expect(validRes.status).toBe(200)

      for (const selfTarget of [
        `${STREAM_SOCKET_PATH}/`,
        `${STREAM_SOCKET_PATH.replace("/", "//")}`,
        `${STREAM_SOCKET_PATH.slice(0, -1)}%${STREAM_SOCKET_PATH.charCodeAt(STREAM_SOCKET_PATH.length - 1).toString(16)}`,
        "/%E0%A4%A",
      ]) {
        const res = await sendTarget(selfTarget)
        expect(res.status).toBe(400)
        const json = (await res.json()) as { data?: { code?: string } }
        expect(json.data?.code).toBe("invalid-target")
      }
    } finally {
      transport.dispose()
    }
  })

  test("ET-01: lifecycle control lease immediately supersedes a lease owned by a proven dead OS process", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const liveOwner = createProcessBoundLeaseOwnerOccurrenceID()
        expect(liveOwner).toContain(":")

        const deadOccurrenceID = `proc_dead_${Identifier.ascending("call")}`
        const targetID = `mission:${Identifier.ascending("session")}`
        const now = Date.now()
        // Seed a runtime_process receipt with a non-existent PID (dead_or_reused).
        const deadReceipt = acquireControlLease({
          target: "runtime_process",
          targetID: deadOccurrenceID,
          ownerOccurrenceID: JSON.stringify({
            ...currentRuntimeProcessOccurrence(),
            pid: 999_999_991,
            occurrenceID: deadOccurrenceID,
          }),
          now,
          leaseMilliseconds: 600_000,
        })
        expect(deadReceipt.acquired).toBe(true)

        const first = acquireControlLease({
          target: "lifecycle",
          targetID,
          ownerOccurrenceID: `${deadOccurrenceID}:${Identifier.ascending("call")}`,
          now,
          leaseMilliseconds: 180_000,
        })
        expect(first.acquired).toBe(true)

        const second = acquireControlLease({
          target: "lifecycle",
          targetID,
          ownerOccurrenceID: liveOwner,
          now: now + 100,
          leaseMilliseconds: 180_000,
          shouldSupersedeActive: isProcessBoundLeaseOwnerDead,
        })
        expect(second.acquired).toBe(true)
        expect(second.lease.owner_occurrence_id).toBe(liveOwner)
        expect(second.lease.id).not.toBe(first.lease.id)
      },
    })
  })

  test("ET-02: session.rewind rejects root and mission sessions with authority errors and SessionRewindConflict schema accepts authority/archive conflicts", async () => {
    let caughtRoot: unknown
    try {
      assertPublicSessionOperationAuthority(
        { id: "ses_root", kind: "root" },
        "session.rewind",
      )
    } catch (error) {
      caughtRoot = error
    }
    expect(caughtRoot).toBeInstanceOf(RootSessionExecutionAuthorityError)

    let caughtMission: unknown
    try {
      assertPublicSessionOperationAuthority(
        { id: "ses_mission", kind: "mission" },
        "session.rewind",
      )
    } catch (error) {
      caughtMission = error
    }
    expect(caughtMission).toBeInstanceOf(MissionSessionAuthorityError)

    const schema = SessionRewindConflict.content["application/json"].schema
    const archivedCheck = await schema.validate(
      new ArchivedSessionMutationError({
        sessionID: "ses_1",
        archivedAt: 1_700_000_000_000,
        message: "Cannot rewind archived session",
      }).toObject(),
    )
    expect("issues" in archivedCheck ? archivedCheck.issues : undefined).toBeUndefined()

    const rootCheck = await schema.validate(
      (caughtRoot as InstanceType<typeof RootSessionExecutionAuthorityError>).toObject(),
    )
    expect("issues" in rootCheck ? rootCheck.issues : undefined).toBeUndefined()

    const openApi = await schema.toOpenAPISchema()
    expect(JSON.stringify(openApi)).toContain("ArchivedSessionMutationError")
    expect(JSON.stringify(openApi)).toContain("RootSessionExecutionAuthorityError")
    expect(JSON.stringify(openApi)).toContain("PublicSessionKindAuthorityError")
  })

  test("ET-03: FileCheckpoints.revertFiles honors restoredAfter across chained rewinds instead of skipping", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const target = path.join(project.path, "chained.txt")
        const sha = (text: string) => createHash("sha256").update(text).digest("hex")
        await fs.writeFile(target, "v1\n", "utf8")
        const sessionID = Identifier.ascending("session")
        const res = await FileCheckpoints.revertFiles(sessionID, [
          {
            filePath: target,
            existedBefore: true,
            beforeHash: sha("v0\n"),
            afterHash: sha("v2\n"),
            restoredAfter: {
              existedBefore: true,
              beforeHash: sha("v1\n"),
            },
            snapshot: {
              known: true,
              readBefore: async () => Buffer.from("v0\n", "utf8"),
            },
          },
        ])
        expect(res.revertedFiles).toEqual([target])
        expect(res.skippedFiles).toEqual([])
        expect(await fs.readFile(target, "utf8")).toBe("v0\n")
      },
    })
  })

  test("ET-05: recordStandaloneUnmeasuredAttempt does not duplicate an already-measured provider_usage_event", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const activityID = Identifier.ascending("call")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(ProviderUsageEventTable)
            .values({
              id: Identifier.ascending("activity"),
              provider_activity_id: activityID,
              occurred_at: now,
              project_id: Instance.project.id,
              provider_id: "test-provider",
              model_id: "test-model",
              agent_id: "memory",
              purpose: "project-memory",
              billing_status: "measured",
              input_tokens: 100,
              output_tokens: 50,
              reasoning_tokens: 0,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              total_tokens: 150,
              cost_usd: 0.001,
            })
            .run()
        })

        recordStandaloneUnmeasuredAttempt({
          activityID,
          attemptOrdinal: 1,
          occurredAt: now + 10,
          outcome: "error",
          projectID: Instance.project.id,
          providerID: "test-provider",
          modelID: "test-model",
          agentID: "memory",
        })

        const unmeasuredRows = Database.use((db) =>
          db
            .select()
            .from(ProviderUnmeasuredAttemptTable)
            .where(eq(ProviderUnmeasuredAttemptTable.request_id, activityID))
            .all(),
        )
        expect(unmeasuredRows).toEqual([])
      },
    })
  })

  test("EU-01 & EU-05: strict boolean CLI validation rejects invalid values on safety/network flags and normalizes --no-<flag>=true|false", () => {
    expect(() => assertValidCliBooleanFlags(["uninstall", "--dry-run=nope"])).toThrow(/must be true or false/i)
    expect(() => assertValidCliBooleanFlags(["uninstall", "--keep-config=bogus"])).toThrow(/must be true or false/i)
    expect(() => assertValidCliBooleanFlags(["uninstall", "--keep-data=maybe"])).toThrow(/must be true or false/i)
    expect(() => assertValidCliBooleanFlags(["uninstall", "--force=yes"])).toThrow(/must be true or false/i)
    expect(() => assertValidCliBooleanFlags(["uninstall", "-f=yes"])).toThrow(/must be true or false/i)
    expect(() => assertValidCliBooleanFlags(["serve", "--mdns=nope"])).toThrow(/must be true or false/i)
    expect(() => assertValidCliBooleanFlags(["db", "repair", "--apply=yes"])).toThrow(/must be true or false/i)

    const negatedJsonFalse = executionInvocation(["status", "--no-json=false"])
    expect(negatedJsonFalse.json).toBe(true)
    expect(negatedJsonFalse.args).toEqual(["status", "--json=true"])

    const negatedJsonTrue = executionInvocation(["status", "--no-json=true"])
    expect(negatedJsonTrue.json).toBe(false)
    expect(negatedJsonTrue.args).toEqual(["status", "--json=false"])

    const negatedDryRun = executionInvocation(["uninstall", "--no-dry-run=false"])
    expect(negatedDryRun.args).toEqual(["uninstall", "--dry-run=true"])

    const negatedMdns = executionInvocation(["serve", "--no-mdns=true"])
    expect(negatedMdns.args).toEqual(["serve", "--mdns=false"])
  })

  test("EU-03: Recurrence rejects VALUE=DATE on EXDATE and RDATE while keeping DATE-TIME TZID rules valid", () => {
    expect(() =>
      Recurrence.parse("DTSTART;TZID=America/New_York:20260301T090000\nRRULE:FREQ=DAILY;COUNT=3\nEXDATE;VALUE=DATE:20260302"),
    ).toThrow(/VALUE=DATE/i)

    expect(() =>
      Recurrence.parse("DTSTART;TZID=America/New_York:20260301T090000\nRRULE:FREQ=DAILY;COUNT=3\nRDATE;VALUE=DATE:20260305"),
    ).toThrow(/VALUE=DATE/i)

    const valid = Recurrence.parse(
      "DTSTART;TZID=America/New_York:20260301T090000\nRRULE:FREQ=DAILY;COUNT=3\nEXDATE;TZID=America/New_York:20260302T090000",
    )
    expect(valid.normalized).toContain("EXDATE:20260302T140000Z")
  })

  test("EU-10: ChannelIngressInspectionQuery enforces strict decimal byteOffset and limit", () => {
    const ok = ChannelIngressInspectionQuery.safeParse({ byteOffset: "0", limit: "16" })
    expect(ok.success).toBe(true)
    if (ok.success) {
      expect(ok.data).toEqual({ byteOffset: 0, field: "input", limit: 16 })
    }

    for (const invalid of [
      { byteOffset: "", limit: "16" },
      { byteOffset: "0x0", limit: "16" },
      { byteOffset: "+0", limit: "16" },
      { byteOffset: "0", limit: "0x10" },
      { byteOffset: "0", limit: "1e1" },
    ]) {
      expect(ChannelIngressInspectionQuery.safeParse(invalid).success).toBe(false)
    }
  })
})
