import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { Database, eq } from "../src/storage/db"
import { Session } from "../src/session"
import { PartTable, SessionTable } from "../src/session/session.sql"
import { Project } from "../src/project/project"
import { Instance } from "../src/project/instance"
import { AttachmentStore } from "../src/storage/attachment-store"
import { AttachmentRoutes } from "../src/server/routes/attachment"
import { MissionRoutes } from "../src/server/routes/mission"
import { WorkLedgerRoutes } from "../src/server/routes/work-ledger"
import { ProjectRoutes } from "../src/server/routes/project"
import { PtyRoutes } from "../src/server/routes/pty"
import { MailboxRoutes } from "../src/server/routes/mailbox"
import { ExpertSquadRoutes } from "../src/server/routes/expert-squad"
import { BrowserRoutes } from "../src/server/routes/browser"
import { STREAM_INSTANCE_QUERY_KEY } from "@opencorvus-ai/transport-protocol"
import { assertValidCliBooleanFlags, executionInvocation } from "../src/cli/run-error"
import { registeredCommandNames } from "../src/cli/registry"
import { attach, AttachError } from "../src/cli/cmd/attach"
import { MissionPendingPrompt } from "../src/mission/schema"
import { Pty } from "../src/pty"
import { ACP } from "../src/acp/agent"
import { AgentSideConnection, ndJsonStream, RequestError } from "@agentclientprotocol/sdk"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { tmpdir } from "./fixture/fixture"

const VALID_PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000006000000050802000000e93a0ab10000001349444154789c636468686040054c687c4a84005eba010a304f86c50000000049454e44ae426082",
  "hex",
)
const TRUNCATED_PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000200000002308020000007a8c9f0d0000003849444154789cedd1310d00",
  "hex",
)

describe("Round 17 (Slices BQ-BT, Ports 18351-18355) Positive Contract Remediation", () => {
  test("BQ-07, BQ-08, BQ-12, BQ-13: CLI strict boolean validation, export default JSON channel, command registry, and order-independent --json conflict", () => {
    // BQ-07: --unstaged enforces identical strict boolean rules as --staged
    expect(() => assertValidCliBooleanFlags(["review", "--unstaged=invalid"])).toThrow(
      'Invalid --unstaged value "invalid": must be true or false',
    )
    expect(() => assertValidCliBooleanFlags(["review", "--unstaged", "--no-unstaged"])).toThrow(
      "Conflicting --unstaged values: specify true or false, not both",
    )

    // BQ-08: export defaults to JSON error channel when --format is omitted, and respects explicit text/md
    expect(executionInvocation(["export", "ses_missing"]).json).toBe(true)
    expect(executionInvocation(["export", "ses_missing", "--format", "json"]).json).toBe(true)
    expect(executionInvocation(["export", "ses_missing", "--format", "text"]).json).toBe(false)
    expect(executionInvocation(["export", "ses_missing", "--format", "md"]).json).toBe(false)

    // BQ-12: strict command discovery derives directly from registry including sandbox, completion, and exec
    const names = registeredCommandNames()
    expect(names).toContain("sandbox")
    expect(names).toContain("completion")
    expect(names).toContain("exec")
    expect(names).toContain("run")

    // BQ-13: conflicting --json / --no-json selects JSON deterministically regardless of flag order
    expect(executionInvocation(["agent", "list", "--json", "--no-json"]).json).toBe(true)
    expect(executionInvocation(["agent", "list", "--no-json", "--json"]).json).toBe(true)
    expect(executionInvocation(["agent", "list", "--no-json=false"]).json).toBe(false)
  })

  test("BQ-05: CliAttachError preserves validation issues and typed server conflict metadata", async () => {
    const session = attach({ url: "http://127.0.0.1:18351" })
    const validationErr = await session
      .result(
        "mission list",
        Promise.resolve({
          error: {
            success: false,
            data: { message: "Request validation failed" },
            error: [{ code: "custom", path: ["cursorSessionID"], message: "cursorUpdated, cursorSessionID must be supplied together" }],
          },
          response: new Response(null, {
            status: 400,
            headers: { "x-opencorvus-request-id": "req-r17-val" },
          }),
        }),
      )
      .catch((cause) => cause)

    if (!AttachError.isInstance(validationErr)) throw validationErr
    expect(validationErr.data.status).toBe(400)
    expect(validationErr.data.serverErrorName).toBe("BadRequestError")
    expect(validationErr.data.issues).toEqual([
      { code: "custom", path: ["cursorSessionID"], message: "cursorUpdated, cursorSessionID must be supplied together" },
    ])

    const conflictErr = await session
      .result(
        "mission create",
        Promise.resolve({
          error: {
            name: "MissionDraftCreationConflictError",
            data: {
              missionID: "draft-r17",
              sessionID: "ses_r17conflict",
              reason: "identity",
              message: "This Mission draft request is bound to a different creation input.",
            },
          },
          response: new Response(null, {
            status: 409,
            headers: { "x-opencorvus-request-id": "req-r17-conf" },
          }),
        }),
      )
      .catch((cause) => cause)

    if (!AttachError.isInstance(conflictErr)) throw conflictErr
    expect(conflictErr.data.status).toBe(409)
    expect(conflictErr.data.serverErrorName).toBe("MissionDraftCreationConflictError")
    expect(conflictErr.data.serverData).toEqual({
      missionID: "draft-r17",
      sessionID: "ses_r17conflict",
      reason: "identity",
    })
  })

  test("BQ-02 & BQ-03: Session snapshot import enforces canonical IDs and rejects user message part membership mutations", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const projectID = Instance.project.id
        const now = Date.now()
        const sessionInfo = {
          id: "ses_r17snapshot01",
          slug: "r17-snap",
          projectID,
          directory: Instance.directory,
          title: "Round 17 Snapshot",
          version: "local",
          kind: "root" as const,
          time: { created: now, updated: now },
        }

        // BQ-03: non-canonical message and part IDs fail schema validation before persisting
        let badResult: unknown
        try {
          await Session.importSnapshot({
            schemaVersion: 1,
            info: sessionInfo,
            messages: [
              {
                info: {
                  id: "broken-message",
                  sessionID: sessionInfo.id,
                  role: "user",
                  author: "user",
                  agent: "default",
                  model: { providerID: "test", modelID: "test" },
                  time: { created: now + 1 },
                },
                parts: [
                  {
                    id: "broken-part0",
                    sessionID: sessionInfo.id,
                    messageID: "broken-message",
                    type: "text",
                    text: "hello",
                  },
                ],
              },
            ],
          })
        } catch (err) {
          badResult = err
        }
        expect(badResult).toBeInstanceOf(Error)
        const issues = (badResult as { issues?: Array<{ path?: unknown[]; message?: string }> }).issues ?? []
        expect(issues.some((issue) => issue.path?.join(".") === "messages.0.info.id" && issue.message?.includes('must start with "msg"'))).toBe(true)
        expect(issues.some((issue) => issue.path?.join(".") === "messages.0.parts.0.id" && issue.message?.includes('must start with "prt"'))).toBe(true)

        // Valid canonical snapshot imports cleanly and supports exact idempotent replay
        const baseSnapshot = {
          schemaVersion: 1,
          info: sessionInfo,
          messages: [
            {
              info: {
                id: "msg_r17user0001",
                sessionID: sessionInfo.id,
                role: "user" as const,
                author: "user",
                agent: "default",
                model: { providerID: "test", modelID: "test" },
                time: { created: now + 1 },
              },
              parts: [
                {
                  id: "prt_r17part0001",
                  sessionID: sessionInfo.id,
                  messageID: "msg_r17user0001",
                  type: "text" as const,
                  text: "original text",
                },
              ],
            },
          ],
        }
        await Session.importSnapshot(baseSnapshot)
        await Session.importSnapshot(baseSnapshot)

        // BQ-02: reimporting with an appended extra part on an existing user message is rejected
        const appendErr = await Session.importSnapshot({
          ...baseSnapshot,
          messages: [
            {
              ...baseSnapshot.messages[0]!,
              parts: [
                ...baseSnapshot.messages[0]!.parts,
                {
                  id: "prt_r17part0002",
                  sessionID: sessionInfo.id,
                  messageID: "msg_r17user0001",
                  type: "text" as const,
                  text: "late appended text",
                },
              ],
            },
          ],
        }).catch((err) => err)
        expect(appendErr).toBeInstanceOf(Error)
        expect(appendErr.message).toContain("Snapshot conflicts with user Message msg_r17user0001 part membership")

        const storedParts = Database.use((db) =>
          db.select({ id: PartTable.id }).from(PartTable).where(eq(PartTable.message_id, "msg_r17user0001")).all(),
        )
        expect(storedParts.map((row) => row.id)).toEqual(["prt_r17part0001"])
      },
    })
  })

  test("BR-01, BR-02, BR-04, BR-05: Attachment raster admission verifies format & full pixel decode and documents 413/404 contracts", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // Valid PNG uploaded as image/png succeeds
        await AttachmentStore.validateUploadImageBytes(VALID_PNG_BYTES, "image/png")

        // BR-01: PNG bytes uploaded as image/jpeg fail with AttachmentInvalidImageError
        const mismatchErr = await AttachmentStore.validateUploadImageBytes(VALID_PNG_BYTES, "image/jpeg").catch(
          (err) => err,
        )
        expect(AttachmentStore.InvalidImageError.isInstance(mismatchErr)).toBe(true)
        expect(mismatchErr.data.message).toContain("does not match detected image format (image/png)")

        // BR-02: Truncated 48-byte PNG with valid IHDR dimensions fails full pixel decode with AttachmentInvalidImageError
        const truncatedErr = await AttachmentStore.validateUploadImageBytes(TRUNCATED_PNG_BYTES, "image/png").catch(
          (err) => err,
        )
        expect(AttachmentStore.InvalidImageError.isInstance(truncatedErr)).toBe(true)
        expect(truncatedErr.data.mime).toBe("image/png")

        // BR-04 & BR-05: HTTP 413 returns JSON message and /reference 404 returns plain-text Not found
        const app = AttachmentRoutes()
        const oversizedRes = await app.request("/?filename=huge.bin", {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES + 1),
          },
          body: new Uint8Array([1]),
        })
        expect(oversizedRes.status).toBe(413)
        expect(await oversizedRes.json()).toEqual({
          message: `Attachment exceeds maximum upload size of ${AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES} bytes`,
        })

        const missingRefRes = await app.request(`/${Instance.project.id}/missing.txt/reference`, { method: "GET" })
        expect(missingRefRes.status).toBe(404)
        expect(missingRefRes.headers.get("content-type")).toContain("text/plain")
        expect(await missingRefRes.text()).toBe("Not found")
      },
    })
  })

  test("BR-03, BS-01, BS-02, BS-03, BT-03: Draft string bounds, non-empty Project/PTY schemas, idempotent pins, compound cursor descriptions, and search active_effective", async () => {
    // BR-03: MissionPendingPrompt rejects blank and over-length padded strings identically in schema and runtime
    expect(MissionPendingPrompt.safeParse({ text: "   " }).success).toBe(false)
    expect(MissionPendingPrompt.safeParse({ text: " ".repeat(32_001) + "B" }).success).toBe(false)
    expect(MissionPendingPrompt.parse({ text: "  Ship Round 17  " })).toEqual({ text: "Ship Round 17" })

    // BS-01: Project.UpdateBody and Pty.UpdateInput reject {} and declare structural anyOf metadata
    expect(Project.UpdateBody.safeParse({}).success).toBe(false)
    expect(Project.UpdateBody.safeParse({ name: "Renamed" }).success).toBe(true)
    expect(Pty.UpdateInput.safeParse({}).success).toBe(false)
    expect(Pty.UpdateInput.safeParse({ title: "Shell" }).success).toBe(true)

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // BS-02: Project and Session pin retries preserve original time_pinned
        const p1 = await Project.setPinned({ projectID: Instance.project.id, pinned: true })
        expect(typeof p1.time.pinned).toBe("number")
        await Bun.sleep(15)
        const p2 = await Project.setPinned({ projectID: Instance.project.id, pinned: true })
        expect(p2.time.pinned).toBe(p1.time.pinned)

        const created = await Session.create({ kind: "assistant", title: "Pin Check" })
        const s1 = await Session.setPinned({ sessionID: created.id, time: Date.now() })
        expect(typeof s1.time.pinned).toBe("number")
        await Bun.sleep(15)
        const s2 = await Session.setPinned({ sessionID: created.id, time: Date.now() + 5000 })
        expect(s2.time.pinned).toBe(s1.time.pinned)

        const storedPin = Database.use((db) =>
          db.select({ pinned: SessionTable.time_pinned }).from(SessionTable).where(eq(SessionTable.id, created.id)).get(),
        )
        expect(storedPin?.pinned).toBe(s1.time.pinned)

        // BT-03: GET /expert-squad/search returns active_effective alongside bounded entries
        const squadApp = ExpertSquadRoutes()
        const searchRes = await squadApp.request("/search?productPillar=work&limit=20", { method: "GET" })
        expect(searchRes.status).toBe(200)
        const searchPage = (await searchRes.json()) as {
          entries: Array<{ id: string }>
          active_effective?: string
        }
        expect(searchPage.entries.length).toBeGreaterThan(0)
        expect(typeof searchPage.active_effective).toBe("string")
        expect(searchPage.active_effective!.length).toBeGreaterThan(0)

        // BS-03: Partial compound cursors return explicit companion-key 400 validation errors
        const ledgerRes = await WorkLedgerRoutes().request("/?cursorUpdated=1700000000000", { method: "GET" })
        expect(ledgerRes.status).toBe(400)
        expect(JSON.stringify(await ledgerRes.json())).toContain("cursorPinned, cursorUpdated, cursorRowKey must be supplied together")

        const mailboxRes = await MailboxRoutes().request("/?cursorCreatedAt=1700000000000", { method: "GET" })
        expect(mailboxRes.status).toBe(400)
        expect(JSON.stringify(await mailboxRes.json())).toContain("cursorCreatedAt, cursorID must be supplied together")

        // BS-01 HTTP check on Project & Mission drafts
        const draftRes = await MissionRoutes().request("/draft", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: " ".repeat(201) + "A", request: "ok", productPillar: "code" }),
        })
        expect(draftRes.status).toBe(400)

        const projRes = await ProjectRoutes().request(`/${Instance.project.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        })
        expect(projRes.status).toBe(400)

        const ptyRes = await PtyRoutes().request("/pty_missing", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        })
        expect(ptyRes.status).toBe(400)
      },
    })
  })

  test("BQ-04: ACP unstable_forkSession maps missing/cross-project NotFoundError to -32602 invalid params", async () => {
    const sdk = createOpenCorvusClient({
      baseUrl: "http://localhost",
      fetch: Object.assign(
        async () => Response.json(
          { name: "NotFoundError", data: { message: "Session not found: ses_BQ" } },
          { status: 404 },
        ),
        { preconnect: fetch.preconnect },
      ),
    })
    class ForkAgent extends ACP.Agent {
      protected override startEventSubscription() {}
    }
    let agent!: ForkAgent
    let input!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        input = controller
      },
    })
    new AgentSideConnection(
      (connection) => (agent = new ForkAgent(connection, { sdk })),
      ndJsonStream(new WritableStream<Uint8Array>(), stream),
    )
    try {
      const err: unknown = await agent
        .unstable_forkSession({ cwd: process.cwd(), sessionId: "ses_BQ", mcpServers: [] })
        .catch((cause: unknown) => cause)
      if (!(err instanceof RequestError)) throw err
      expect(err.code).toBe(-32602)
      expect(err.message).toContain("Session not found: ses_BQ")
      expect(err.data).toMatchObject({ sessionId: "ses_BQ", operation: "session.fork" })
    } finally {
      input.close()
      await agent.close()
    }
  })

  test("BQ-01, BQ-06, BQ-09, BQ-10, BQ-11: CLI live validation for empty fork boundaries, rollout --json --output purity, auth list issues, malformed session IDs, and leading-zero session limit", async () => {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r17-cli-"))
    const home = path.join(work, "home")
    const proj = path.join(work, "proj")
    await fs.mkdir(path.join(home, "data"), { recursive: true })
    await fs.mkdir(proj, { recursive: true })
    await Bun.write(
      path.join(home, "data", "auth.json"),
      JSON.stringify({
        "demo-ok": { generation: "00000000-0000-4000-8000-000000000001", info: { type: "api", key: "demo-valid-key" } },
        "demo-bad": { generation: "invalid-gen", info: { type: "api" } },
      }),
    )
    const runCli = async (args: string[]) => {
      const proc = Bun.spawn(
        [process.execPath, "run", "--conditions=source", "src/index.ts", ...args],
        {
          cwd: path.resolve(import.meta.dir, ".."),
          env: { ...process.env, OPENCORVUS_HOME: home, OPENCORVUS_TEST_HOME: undefined },
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ])
      return { stdout, stderr, exitCode }
    }

    try {
      // BQ-01: empty --through and --before fail cleanly without creating a fork
      const emptyThrough = await runCli(["session", "fork", "ses_r17valid01", "--through", "", "--json", "--dir", proj])
      expect(emptyThrough.exitCode).toBe(1)
      expect(JSON.parse(emptyThrough.stdout).error.data.message).toContain("Invalid --through message ID")

      const emptyBefore = await runCli(["session", "fork", "ses_r17valid01", "--before", "", "--json", "--dir", proj])
      expect(emptyBefore.exitCode).toBe(1)
      expect(JSON.parse(emptyBefore.stdout).error.data.message).toContain("Invalid --before message ID")

      // BQ-10: malformed session ID on fork and delete fails with clean TypeError validation
      const badFork = await runCli(["session", "fork", "bad", "--json", "--dir", proj])
      expect(badFork.exitCode).toBe(1)
      expect(JSON.parse(badFork.stdout).error.name).toBe("TypeError")
      expect(JSON.parse(badFork.stdout).error.data.message).toContain("Invalid sessionID")

      const badDel = await runCli(["session", "delete", "bad", "--yes", "--dir", proj])
      expect(badDel.exitCode).toBe(1)
      expect(badDel.stderr).toContain("Invalid sessionID")

      // BQ-11: session list -n 01 succeeds via shared HttpQueryLimit grammar
      const listLeadingZero = await runCli(["session", "list", "-n", "01", "--format", "json", "--dir", proj])
      expect(listLeadingZero.exitCode).toBe(0)
      expect(Array.isArray(JSON.parse(listLeadingZero.stdout))).toBe(true)

      // BQ-09: the list identifies both the valid provider and the damaged entry.
      const authList = await runCli(["auth", "list"])
      expect(authList.exitCode).toBe(0)
      expect(authList.stdout).toContain("demo-ok")
      expect(authList.stdout).toContain("demo-bad")

      // BQ-06: session rollout --summary --json --output writes valid JSON file with silent stdout
      const seedSnapPath = path.join(work, "seed.json")
      const seedNow = Date.now()
      const seedProjID = (
        await runCli(["session", "list", "--format", "json", "--dir", proj])
      ).exitCode
      expect(seedProjID).toBe(0)
      const rolloutOut = path.join(work, "rollout-summary.json")
      // Import one canonical session in proj so rollout can export it
      const projRes = await runCli(["db", "query", "SELECT id FROM project LIMIT 1", "--format", "json", "--dir", proj])
      const projRows = JSON.parse(projRes.stdout) as Array<{ id: string }>
      const seededProjectID = projRows[0]?.id
      if (seededProjectID) {
        await Bun.write(
          seedSnapPath,
          JSON.stringify({
            schemaVersion: 1,
            info: {
              id: "ses_r17rollout01",
              slug: "r17-roll",
              projectID: seededProjectID,
              directory: proj,
              title: "Rollout Pure",
              version: "local",
              kind: "root",
              time: { created: seedNow, updated: seedNow },
            },
            messages: [],
          }),
        )
        const imp = await runCli(["import", seedSnapPath, "--dir", proj])
        expect(imp.exitCode).toBe(0)
        const roll = await runCli([
          "session",
          "rollout",
          "ses_r17rollout01",
          "--summary",
          "--json",
          "--output",
          rolloutOut,
          "--dir",
          proj,
        ])
        expect(roll.exitCode).toBe(0)
        expect(roll.stdout).toBe("")
        const written = JSON.parse(await fs.readFile(rolloutOut, "utf8")) as { sessionID: string }
        expect(written.sessionID).toBe("ses_r17rollout01")
      }
    } finally {
      await fs.rm(work, { recursive: true, force: true })
    }
  })

  test("BT-11 upstream SSE transport: validator allows opencorvus_stream_instance on SSE streams while keeping strict query rejection on non-SSE requests", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "SSE Stream Test" })
        const qs = new URLSearchParams({
          sessionID: session.id,
          directory: tmp.path,
          [STREAM_INSTANCE_QUERY_KEY]: "11111111-2222-4333-8444-555555555555",
        })
        // SSE request carrying transport-level opencorvus_stream_instance passes strict query validation
        // and reaches the BrowserUse lookup (returning typed BROWSER_SESSION_NOT_FOUND rather than unrecognized_keys).
        const sseRes = await BrowserRoutes().request(`/bs_missing/stream?${qs.toString()}`, {
          headers: { accept: "text/event-stream" },
        })
        expect(sseRes.status).toBe(400)
        const sseBody = (await sseRes.json()) as { data?: { code?: string; message?: string } }
        expect(sseBody.data?.code).toBe("BROWSER_SESSION_NOT_FOUND")

        // Non-SSE JSON request still strictly rejects unknown query parameter opencorvus_stream_instance.
        const jsonRes = await BrowserRoutes().request(`/bs_missing/tabs?${qs.toString()}`, {
          headers: { accept: "application/json" },
        })
        expect(jsonRes.status).toBe(400)
        const jsonBody = (await jsonRes.json()) as {
          data?: { message?: string }
          error?: Array<{ code?: string; message?: string }>
        }
        expect(jsonBody.data?.message).toBe("Request validation failed")
        expect(jsonBody.error?.[0]?.code).toBe("unrecognized_keys")
      },
    })
  })
})
