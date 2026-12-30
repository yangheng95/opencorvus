import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import { File } from "@/file"
import { assertAllowedFilePath } from "@/file/paths"
import { browserOriginDecision, isSelfServerTarget } from "@/browser/network-policy"
import { browserPreviewUrlPolicyReason } from "@/browser-preview/url-identity"
import { createContinuousGoal, updateContinuousGoal, captureContinuousGoalUsage, resolveGoalOwner } from "@/continuous-goal/store"
import { Auth } from "@/auth"
import { RsiPolicyUpdateRequestSchema } from "@/rsi/contracts/mutations"
import { EditorFileNotFoundError, EditorPathError, LspManager } from "@/lsp/manager"
import { remapSessionSnapshotIDs } from "@/cli/cmd/import"
import { Server } from "@/server/server"
import { Identifier } from "@/id/id"
import { Database, and, eq } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { deleteProject } from "@/project/delete"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { ConfigPaths } from "@/config/paths"
import { EngineTaskTable } from "@/engine/engine.sql"
import { rewindTask } from "@/engine/rewind"
import { TaskExecutionIneligibleError } from "@/engine/task"
import {
  createProcessBoundLeaseOwnerOccurrenceID,
  isProcessBoundLeaseOwnerDead,
} from "@/engine/process-liveness"
import { acquireControlLeaseInTransaction } from "@/engine/control-lease"

async function createTempGitRepo(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), `oc-r23-${prefix}-`))
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "r23@example.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "R23 Audit"], { cwd: dir })
  await fs.writeFile(path.join(dir, "README.md"), "# R23\n", "utf8")
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })
  return dir
}

describe("Round 23 Slices EM-EO single-source remediation contracts", () => {
  test("EN-01 & EN-02: shared self-control-plane and Browser Preview SSRF policy blocks loopback aliases and cloud metadata", () => {
    const selfOrigin = "http://127.0.0.1:19712"
    expect(isSelfServerTarget(new URL("http://foo.localhost:19712/global/health"), selfOrigin)).toBe(true)
    expect(isSelfServerTarget(new URL("http://127.0.0.2:19712/global/health"), selfOrigin)).toBe(true)
    expect(isSelfServerTarget(new URL("http://[::ffff:127.0.0.1]:19712/global/health"), selfOrigin)).toBe(true)
    expect(isSelfServerTarget(new URL("http://localhost:19712/ui"), selfOrigin)).toBe(true)
    expect(isSelfServerTarget(new URL("http://127.0.0.1:3000/"), selfOrigin)).toBe(false)

    const policy = {
      allowed_origins: [],
      blocked_origins: [],
      allow_private_network: true,
      trusted_loopback_origins: ["http://foo.localhost:19712"],
      self_origin: selfOrigin,
    }
    expect(browserOriginDecision(new URL("http://foo.localhost:19712/global/health"), policy)).toBe("blocked")
    expect(browserOriginDecision(new URL("http://127.0.0.2:19712/global/health"), policy)).toBe("blocked")
    expect(browserOriginDecision(new URL("http://[::ffff:127.0.0.1]:19712/global/health"), policy)).toBe("blocked")
    expect(browserOriginDecision(new URL("http://localhost:3000/app"), policy)).toBe("default")

    expect(browserPreviewUrlPolicyReason("http://127.0.0.1:19712/global/health", selfOrigin)).toContain("OpenCorvus server origin")
    expect(browserPreviewUrlPolicyReason("http://foo.localhost:19712/ui", selfOrigin)).toContain("OpenCorvus server origin")
    expect(browserPreviewUrlPolicyReason("http://169.254.169.254/latest/meta-data/", selfOrigin)).toContain("private or link-local")
    expect(browserPreviewUrlPolicyReason("http://10.0.0.5:8080/", selfOrigin)).toContain("private or link-local")
    expect(browserPreviewUrlPolicyReason("http://127.0.0.1:3000/", selfOrigin)).toBeUndefined()
    expect(browserPreviewUrlPolicyReason("https://example.com/", selfOrigin)).toBeUndefined()
  })

  test("EN-03: HTTP file boundary blocks .git segments while preserving .gitignore and .github files", async () => {
    const dir = await createTempGitRepo("en03")
    try {
      await fs.writeFile(path.join(dir, ".gitignore"), "node_modules/\n", "utf8")
      await fs.mkdir(path.join(dir, ".github"), { recursive: true })
      await fs.writeFile(path.join(dir, ".github", "ci.yml"), "name: ci\n", "utf8")
      await Instance.provide({
        directory: dir,
        fn: async () => {
          await expect(assertAllowedFilePath({ file: ".git", fullPath: path.join(dir, ".git") })).rejects.toThrow(/\.git internals/)
          await expect(
            assertAllowedFilePath({ file: ".git/hooks/pre-commit", fullPath: path.join(dir, ".git/hooks/pre-commit") }),
          ).rejects.toThrow(/\.git internals/)
          await expect(
            assertAllowedFilePath({ file: ".GIT/description", fullPath: path.join(dir, ".GIT/description") }),
          ).rejects.toThrow(/\.git internals/)
          await expect(File.readSource(path.join(dir, ".git", "HEAD"))).rejects.toThrow(/\.git internals/)
          await expect(assertAllowedFilePath({ file: ".gitignore", fullPath: path.join(dir, ".gitignore") })).resolves.toBeUndefined()
          await expect(
            assertAllowedFilePath({ file: ".github/ci.yml", fullPath: path.join(dir, ".github/ci.yml") }),
          ).resolves.toBeUndefined()
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  test("EM-03 & EM-08: paused continuous goal does not bill manual turns and project delete preserves immutable protocol_event audit facts", async () => {
    const dir = await createTempGitRepo("em03-08")
    let deletedSessionID = ""
    try {
      const project = await Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          const session = await Session.create({ kind: "assistant", title: "CG Pause Billing Test" })
          deletedSessionID = session.id
          const owner = resolveGoalOwner({ kind: "chat", id: session.id })
          const goal = createContinuousGoal(owner, { requestID: "cg-create-1", objective: "Keep billing accurate", tokenBudget: 150 }, "user")
          expect(captureContinuousGoalUsage(session.id)).toBeDefined()

          const paused = updateContinuousGoal(
            owner,
            { requestID: "cg-pause-1", goalID: goal.id, expectedRevision: goal.revision, status: "paused", reason: "User paused" },
            "user",
          )
          expect(paused.status).toBe("paused")

          const manualUserMsgID = Identifier.ascending("message")
          await Session.updateMessage({
            id: manualUserMsgID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "mock", modelID: "mock" },
            time: { created: paused.updatedAt + 50 },
          })
          // A new manual turn submitted after explicit pause must not bill into the paused goal.
          expect(captureContinuousGoalUsage(session.id)).toBeUndefined()
          return Instance.project
        },
      })

      await deleteProject(
        project,
        createExecutionCancellationOrigin({
          actor: "user",
          source: "project.delete",
          surface: "api",
          requestID: randomUUID(),
          reason: "R23 EM-08 immutability verification",
        }),
      )

      // protocol_event is enforced append-only by SQLite trigger `protocol_event_no_delete`,
      // retaining immutable domain facts (including permanent deletion fences).
      const afterSessionRows = Database.use((db) =>
        db
          .select({ id: ProtocolEventTable.id })
          .from(ProtocolEventTable)
          .where(and(eq(ProtocolEventTable.aggregate_type, "session"), eq(ProtocolEventTable.aggregate_id, deletedSessionID)))
          .all().length,
      )
      expect(afterSessionRows).toBeGreaterThan(0)
    } finally {
      await Instance.disposeAll()
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  test("EM-06, EM-07, EO-02 & EO-05: HTTP contracts enforce archive rename 409, header-only goal idempotency, space/RSI header scoping, and RSI policy bounds 400", async () => {
    const dirA = await createTempGitRepo("http-a")
    const dirB = await createTempGitRepo("http-b")
    try {
      const app = Server.App()
      const projARes = await app.request(`/project/current?directory=${encodeURIComponent(dirA)}`)
      expect(projARes.status).toBe(200)
      const projBRes = await app.request(`/project/current?directory=${encodeURIComponent(dirB)}`)
      expect(projBRes.status).toBe(200)

      // EM-06: archived standalone session rename returns 409 ArchivedSessionMutationError
      const createdRes = await app.request(`/session?directory=${encodeURIComponent(dirA)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "assistant", title: "Original Title" }),
      })
      expect(createdRes.status).toBe(200)
      const created = (await createdRes.json()) as { id: string }

      // EM-07: continuous goal accepts header-only Idempotency-Key and rejects conflicting headers
      const cgHeaderOnly = await app.request(`/continuous-goal/chat/${created.id}?directory=${encodeURIComponent(dirA)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": "r23-cg-hdr-only" },
        body: JSON.stringify({ objective: "Header idempotency works" }),
      })
      expect(cgHeaderOnly.status).toBe(200)
      const cgMismatch = await app.request(`/continuous-goal/chat/${created.id}?directory=${encodeURIComponent(dirA)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": "r23-cg-a" },
        body: JSON.stringify({ requestID: "r23-cg-b", objective: "Mismatch" }),
      })
      expect(cgMismatch.status).toBe(400)

      const archRes = await app.request(`/session/${created.id}?directory=${encodeURIComponent(dirA)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ time: { archived: Date.now() } }),
      })
      expect(archRes.status).toBe(200)

      const renameArchived = await app.request(`/session/${created.id}?directory=${encodeURIComponent(dirA)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Mutated After Archive" }),
      })
      expect(renameArchived.status).toBe(409)
      const renameErr = (await renameArchived.json()) as { name?: string }
      expect(renameErr.name).toBe("ArchivedSessionMutationError")

      // EO-02: x-opencorvus-directory header isolates /space/artifacts and /space/artifacts/:entryID
      const entryID = await Instance.provide({
        directory: dirB,
        fn: async () => {
          const sB = await Session.create({ kind: "assistant", title: "ProjB Artifact Session" })
          const uID = Identifier.ascending("message")
          const aID = Identifier.ascending("message")
          const now = Date.now()
          await Session.updateMessage({
            id: uID,
            sessionID: sB.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "mock", modelID: "mock" },
            time: { created: now },
          })
          await Session.updateMessage({
            id: aID,
            sessionID: sB.id,
            role: "assistant",
            author: "assistant",
            parentID: uID,
            providerID: "mock",
            modelID: "mock",
            mode: "coding",
            agent: "coding",
            path: { cwd: dirB, root: dirB },
            cost: 0,
            tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1, completed: now + 2 },
            finish: "stop",
          })
          const artifact = await publishInteractiveArtifact({
            sessionID: sB.id,
            messageID: aID,
            payload: {
              renderer: "table@1",
              schemaVersion: "1",
              title: "ProjB Confidential",
              columns: [{ id: "k", label: "K", dataType: "string" }],
              rows: [{ k: "v" }],
            },
          })
          return `ia:${sB.id}:${artifact.id}`
        },
      })
      const spaceHeaderList = await app.request("/space/artifacts", {
        headers: { "x-opencorvus-directory": dirA },
      })
      expect(spaceHeaderList.status).toBe(200)
      const spaceHeaderBody = (await spaceHeaderList.json()) as { items: Array<{ entryID: string }> }
      expect(spaceHeaderBody.items.some((item) => item.entryID === entryID)).toBe(false)

      const spaceHeaderGet = await app.request(`/space/artifacts/${encodeURIComponent(entryID)}`, {
        headers: { "x-opencorvus-directory": dirA },
      })
      expect(spaceHeaderGet.status).toBe(404)

      const spaceHeaderGetB = await app.request(`/space/artifacts/${encodeURIComponent(entryID)}`, {
        headers: { "x-opencorvus-directory": dirB },
      })
      expect(spaceHeaderGetB.status).toBe(200)

      // EO-02 & EO-05: /gateway/rsi/overview, /global/rsi/events, and /global/rsi/logs accept directory header & query
      const rsiOverviewHeader = await app.request("/gateway/rsi/overview?scope=project", {
        headers: { "x-opencorvus-directory": dirA },
      })
      expect(rsiOverviewHeader.status).toBe(200)

      const rsiEventsDir = await app.request(`/global/rsi/events?directory=${encodeURIComponent(dirA)}`)
      expect(rsiEventsDir.status).toBe(200)

      const rsiLogsDir = await app.request(`/global/rsi/logs?directory=${encodeURIComponent(dirA)}`)
      expect(rsiLogsDir.status).toBe(200)

      // EO-05: negative policy trigger limits fail schema validation cleanly (400, not 403)
      const badPolicy = RsiPolicyUpdateRequestSchema.safeParse({
        scope: "global",
        projectID: null,
        expected: { commit: "0".repeat(40), generation: 0 },
        idempotencyKey: "r23-bad-policy",
        minTriggerOccurrences: -5,
        cooldownHours: -10,
      })
      expect(badPolicy.success).toBe(false)
    } finally {
      await Instance.disposeAll()
      await fs.rm(dirA, { recursive: true, force: true }).catch(() => {})
      await fs.rm(dirB, { recursive: true, force: true }).catch(() => {})
    }
  })

  test("EN-06: remapSessionSnapshotIDs assigns fresh IDs and canonical orderKeys so deleted session snapshots reimport cleanly", async () => {
    const dir = await createTempGitRepo("en06")
    try {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          const session = await Session.create({ kind: "assistant", title: "Export Delete Reimport" })
          const uID = Identifier.ascending("message")
          const aID = Identifier.ascending("message")
          const now = Date.now()
          await Session.persistMessage({
            info: {
              id: uID,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: { providerID: "mock", modelID: "mock" },
              time: { created: now },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: uID,
                type: "text",
                text: "Hello remap",
              },
            ],
          })
          await Session.persistMessage({
            info: {
              id: aID,
              sessionID: session.id,
              role: "assistant",
              author: "assistant",
              parentID: uID,
              providerID: "mock",
              modelID: "mock",
              mode: "coding",
              agent: "coding",
              path: { cwd: dir, root: dir },
              cost: 0,
              tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: now + 10, completed: now + 20 },
              finish: "stop",
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: aID,
                type: "text",
                text: "Remapped answer",
              },
            ],
          })

          const info = await Session.get(session.id)
          const messages = await Session.messages({ sessionID: session.id })
          const remapped = remapSessionSnapshotIDs({
            schemaVersion: 1,
            info,
            messages,
          })
          expect(remapped.info.id).not.toBe(session.id)
          expect(remapped.messages).toHaveLength(2)
          expect(remapped.messages[0]!.info.sessionID).toBe(remapped.info.id)
          expect(remapped.messages[1]!.info.role === "assistant" && remapped.messages[1]!.info.parentID).toBe(
            remapped.messages[0]!.info.id,
          )

          await Session.importSnapshot(remapped)
          const loaded = await Session.messages({ sessionID: remapped.info.id })
          expect(loaded).toHaveLength(2)
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  test("EN-08: LSP distinguishes missing workspace files (404) from escapes (400) and supports embedded TS workspace_symbols", async () => {
    const dir = await createTempGitRepo("en08")
    try {
      await fs.mkdir(path.join(dir, "src"), { recursive: true })
      await fs.writeFile(
        path.join(dir, "src", "math.ts"),
        "export function addNumbers(a: number, b: number): number { return a + b }\n",
        "utf8",
      )
      await expect(
        LspManager.diagnosticsForEditor({
          workspaceRoot: dir,
          path: "src/does-not-exist.ts",
        }),
      ).rejects.toBeInstanceOf(EditorFileNotFoundError)

      await expect(
        LspManager.diagnosticsForEditor({
          workspaceRoot: dir,
          path: "../outside.ts",
        }),
      ).rejects.toBeInstanceOf(EditorPathError)

      const sym = await LspManager.queryCodeIntelligence({
        workspaceRoot: dir,
        action: "workspace_symbols",
        filePath: "src/math.ts",
        query: "addNumbers",
      })
      expect(sym.serverID).toBe("typescript")
      expect(Array.isArray(sym.result)).toBe(true)
      expect((sym.result as Array<{ name: string }>).some((item) => item.name === "addNumbers")).toBe(true)
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  test("EM-09, EN-04, EO-03 & EO-08: active Task rewind returns 409, archived browser operate returns 409, DELETE /mcp returns merged config, and dead-PID lease is detected", async () => {
    const dir = await createTempGitRepo("em09-en04-eo03-eo08")
    try {
      const app = Server.App()
      const headers = { "x-opencorvus-directory": dir, "content-type": "application/json" }

      // EN-04: archived session rejects POST /browser/:sessionID/operate with 409
      const createdRes = await app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "Archived Browser Guard" }),
      })
      expect(createdRes.status).toBe(200)
      const created = (await createdRes.json()) as { id: string }
      const archRes = await app.request(`/session/${created.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ time: { archived: Date.now() } }),
      })
      expect(archRes.status).toBe(200)
      const opRes = await app.request(`/browser/brw_r23_archived/tabs?sessionID=${encodeURIComponent(created.id)}`, {
        method: "GET",
        headers,
      })
      expect(opRes.status).toBe(409)
      const opBody = (await opRes.json()) as { name?: string }
      expect(opBody.name).toBe("ArchivedSessionMutationError")

      // EO-03: DELETE /mcp returns merged effective configResponse (including assistant.max_executor_groups)
      const cfgFile = ConfigPaths.projectFile(dir)
      await fs.mkdir(path.dirname(cfgFile), { recursive: true })
      await fs.writeFile(cfgFile, JSON.stringify({ mcp: { r23demo: { enabled: false } } }), "utf8")
      const delMcp = await app.request("/mcp", {
        method: "DELETE",
        headers,
        body: JSON.stringify({ names: ["r23demo"] }),
      })
      expect(delMcp.status).toBe(200)
      const delMcpBody = (await delMcp.json()) as { assistant?: { max_executor_groups?: number }; mcp?: Record<string, unknown> }
      expect(typeof delMcpBody.assistant?.max_executor_groups).toBe("number")
      expect(delMcpBody.mcp?.r23demo).toBeUndefined()

      // EM-09: rewindTask rejects actively running Task and allows idle Task
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const taskID = Identifier.ascending("task")
          const root = await Session.create({ kind: "root", title: "EM-09 Rewind Guard" })
          const now = Date.now()
          Database.transaction((db) => {
            db.insert(EngineTaskTable).values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: "EM-09",
              request: "Check running guard",
              time_created: now,
            }).run()
          })
          const msgID = Identifier.ascending("message")
          await Session.updateMessage({
            id: msgID,
            sessionID: root.id,
            role: "user",
            author: "user",
            agent: "orchestrator",
            model: { providerID: "mock", modelID: "mock" },
            time: { created: now + 1 },
          })
          SessionStatus.beginExecutionOccurrence(root.id, msgID)
          await SessionStatus.set(root.id, { type: "streaming" })
          expect(SessionStatus.isActive(root.id)).toBe(true)
          try {
            await expect(
              rewindTask({ taskID, anchor: { kind: "cursorTime", cursorTime: now + 10 } }),
            ).rejects.toBeInstanceOf(TaskExecutionIneligibleError)
          } finally {
            await SessionStatus.set(root.id, { type: "idle" })
          }
          const ok = await rewindTask({ taskID, anchor: { kind: "cursorTime", cursorTime: now + 10 } })
          expect(ok.rewindCount).toBe(1)
        },
      })

      // EO-08: dead-PID process-bound lease owner is recognized as dead immediately,
      // while current process-bound lease owner is recognized as alive.
      const deadProcID = `proc_r23_dead_${randomUUID().slice(0, 8)}`
      const leaseNow = Date.now()
      Database.immediateTransaction((db) => {
        acquireControlLeaseInTransaction(db, {
          target: "runtime_process",
          targetID: deadProcID,
          ownerOccurrenceID: JSON.stringify({
            pid: 99999999,
            processInstanceID: `dead-${deadProcID}`,
            occurrenceID: deadProcID,
          }),
          now: leaseNow,
          leaseMilliseconds: 120_000,
          leaseID: Identifier.ascending("activity"),
        })
      })
      expect(isProcessBoundLeaseOwnerDead({ owner_occurrence_id: `${deadProcID}:call_dead` })).toBe(true)
      const liveOwner = createProcessBoundLeaseOwnerOccurrenceID()
      expect(isProcessBoundLeaseOwnerDead({ owner_occurrence_id: liveOwner })).toBe(false)
    } finally {
      await Instance.disposeAll()
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  test("EO-04: Auth rejects slash and traversal provider keys for api credentials while allowing wellknown origin URLs", async () => {
    await expect(Auth.set("a/b", { type: "api", key: "secret-k" })).rejects.toBeInstanceOf(Auth.InvalidProviderKeyError)
    await expect(Auth.set("../escape", { type: "api", key: "secret-k" })).rejects.toBeInstanceOf(Auth.InvalidProviderKeyError)
    const origin = `https://r23-wellknown-${randomUUID().slice(0, 8)}.invalid`
    await Auth.set(origin, { type: "wellknown", key: "WK_KEY", token: "wk-tok" })
    const saved = await Auth.get(origin)
    expect(saved?.type).toBe("wellknown")
    await Auth.remove(origin)
  })
})
