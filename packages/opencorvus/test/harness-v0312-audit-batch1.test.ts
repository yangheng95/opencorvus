import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Hono } from "hono"
import z from "zod"
import { Config } from "../src/config/config"
import { ConfigCandidateValidationError } from "../src/config/candidate-error"
import { EngineProtocol } from "../src/engine/protocol"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { insertEngineInteractionRequest } from "../src/engine/interaction-request"
import { acknowledgeMailboxItem, listMailbox, MailboxItemNotFoundError, recordMailboxMessage } from "../src/engine/mailbox"
import { Event } from "../src/engine/model"
import { Format } from "../src/format"
import { DeclarativeHooks } from "../src/hooks"
import { Identifier } from "../src/id/id"
import { collectActiveGlobalSources } from "../src/memory/global-user-memory-facts"
import { MemoryRolloutSummaryTable } from "../src/memory/memory.sql"
import { Instance } from "../src/project/instance"
import { Question } from "../src/question"
import { serverErrorResponse } from "../src/server/error-handler"
import { AttachmentRoutes } from "../src/server/routes/attachment"
import { ExportRoutes } from "../src/server/routes/export"
import { GatewayRoutes } from "../src/server/routes/gateway"
import { SessionRoutes } from "../src/server/routes/session"
import { validatedRightSidebarConversationTaskID } from "../src/server/routes/session/shared"
import { validator } from "../src/server/validator"
import { probeWebEmbedUrl, WebEmbedProbeInvalidUrlError } from "../src/server/web-embed-probe"
import { Session } from "../src/session"
import { resolveSessionMessageIdentity } from "../src/session/message-identity"
import { SessionShell } from "../src/session/shell-exec"
import { SessionTable } from "../src/session/session.sql"
import { ProcessSupervisor } from "../src/shell/process-supervisor"
import { Shell } from "../src/shell/shell"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { Database, eq, NotFoundError } from "../src/storage/db"
import { EngineService } from "../src/task-api"
import { replyUserInteraction } from "../src/task-api/interactions"
import { nativeToolFiles } from "../src/tool/execution-files"
import { fileMutations } from "../src/tool/file-mutations"
import { requireWorkArtifactValidationAuthority } from "../src/work-artifact/validation-authority"
import { WORK_ARTIFACT_VALIDATION_RECEIPT_MIME } from "../src/work-artifact/office-runtime-base"
import { WORK_ARTIFACT_VALIDATE_TOOL_ID } from "../src/work-artifact/profile-registry"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await resetMemoryDatabase()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("v0.3.12 271-audit Batch 1 remediation contracts", () => {
  test("B1-02 (F-29): gated runtime shell injects BUN_BE_BUN only for outer gate and restores child env", async () => {
    const dir = await createTempDir("oc-b1-02-")
    const shell = Shell.preferred()
    const isPowerShell = process.platform === "win32" && /powershell|pwsh/i.test(path.basename(shell))
    const command = isPowerShell
      ? 'Write-Output "VAL=[$env:BUN_BE_BUN]"'
      : 'printf "VAL=[%s]\\n" "${BUN_BE_BUN:-}"'

    const unsetEnv: NodeJS.ProcessEnv = { ...process.env }
    delete unsetEnv.BUN_BE_BUN
    const handleUnset = await ProcessSupervisor.spawnHostShellGated(
      { shell, command, cwd: dir, env: unsetEnv, owner: "test-b1-02-unset" },
      async () => {},
    )
    let outUnset = ""
    handleUnset.stdout?.on("data", (chunk: Buffer) => {
      outUnset += chunk.toString("utf8")
    })
    const codeUnset = await handleUnset.exited
    await ProcessSupervisor.disposeAndWaitForExit(handleUnset, "test-b1-02-unset")
    expect(codeUnset).toBe(0)
    expect(outUnset.trim()).toContain("VAL=[]")

    const customEnv: NodeJS.ProcessEnv = { ...process.env, BUN_BE_BUN: "preserved-value" }
    const handleCustom = await ProcessSupervisor.spawnHostShellGated(
      { shell, command, cwd: dir, env: customEnv, owner: "test-b1-02-custom" },
      async () => {},
    )
    let outCustom = ""
    handleCustom.stdout?.on("data", (chunk: Buffer) => {
      outCustom += chunk.toString("utf8")
    })
    const codeCustom = await handleCustom.exited
    await ProcessSupervisor.disposeAndWaitForExit(handleCustom, "test-b1-02-custom")
    expect(codeCustom).toBe(0)
    expect(outCustom.trim()).toContain("VAL=[preserved-value]")
  })

  test("B1-03 (F-226): SessionShell enforces read-only preset, bash deny rules, and maps unknown agent to 400", async () => {
    await using project = await memoryProject("b1-03-shell-guard")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Shell Guard" })

        await expect(
          resolveSessionMessageIdentity({
            session,
            requestedAgentID: "nonexistent-agent-id",
            config: Config.Info.parse({}),
          }),
        ).rejects.toBeInstanceOf(ConfigCandidateValidationError)

        await Session.mergeConfigOverlayInProject({
          sessionID: session.id,
          projectID: Instance.project.id,
          patch: { security_preset: "read-only" },
        })
        await expect(
          SessionShell.shell({
            sessionID: session.id,
            agent: "chat",
            model: { providerID: "test", modelID: "test-model" },
            command: "echo blocked",
          }),
        ).rejects.toBeInstanceOf(ConfigCandidateValidationError)
      },
    })

    await using denyProject = await memoryProject("b1-03-shell-deny")
    await mkdir(path.join(denyProject.path, ".opencorvus"), { recursive: true })
    await writeFile(
      path.join(denyProject.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({ permission_rules: { deny: ["bash"] } }),
      "utf8",
    )
    await Instance.provide({
      directory: denyProject.path,
      fn: async () => {
        const denySession = await Session.create({ kind: "assistant", title: "Shell Deny Rule" })
        await expect(
          SessionShell.shell({
            sessionID: denySession.id,
            agent: "chat",
            model: { providerID: "test", modelID: "test-model" },
            command: "echo denied",
          }),
        ).rejects.toBeInstanceOf(ConfigCandidateValidationError)
      },
    })
  }, 20_000)

  test("B1-04 (F-02/F-60): collectActiveGlobalSources respects session-level global_enabled=false opt-out", async () => {
    await using project = await memoryProject("b1-04-memory-optout")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const allowedSession = await Session.create({ kind: "assistant", title: "Allowed Session" })
        const optedOutSession = await Session.create({ kind: "assistant", title: "Opted-Out Session" })
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.update(SessionTable)
            .set({ metadata: { configOverlay: { experimental: { memory: { global_enabled: false } } } } })
            .where(eq(SessionTable.id, optedOutSession.id))
            .run()
          for (const [sessionID, slug, signal] of [
            [allowedSession.id, "allowed", "Prefer concise TypeScript answers"],
            [optedOutSession.id, "sandbox-audit", "Audit-only instruction must stay isolated"],
          ] as const) {
            db.insert(MemoryRolloutSummaryTable)
              .values({
                session_id: sessionID,
                project_id: Instance.project.id,
                directory: project.path,
                slug,
                title: slug,
                outcome: "completed",
                handoff_summary: slug,
                rollout_summary: slug,
                keywords: [],
                pointers: [],
                global_preference_signals: [signal],
                token_count: 10,
                source_updated_at: now,
                extraction_status: "ready",
                usage_count: 1,
                time_created: now,
                time_updated: now,
              })
              .run()
          }
        })
        const active = Database.use((db) => collectActiveGlobalSources(db))
        expect(active.allSources.map((source) => source.sourceKey)).toEqual([`rollout:${allowedSession.id}`])
      },
    })
  })

  test("B1-05 (F-13): strict project-scoped query validator accepts middleware directory and still rejects unknown keys", async () => {
    const app = new Hono()
    app.get(
      "/skill/market/search",
      validator(
        "query",
        z.strictObject({
          query: z.string().trim().min(2),
        }),
      ),
      (c) => c.json(c.req.valid("query")),
    )

    const okRes = await app.request("/skill/market/search?directory=/sandbox&query=audit")
    expect(okRes.status).toBe(200)
    expect(await okRes.json()).toEqual({ query: "audit" })

    const badRes = await app.request("/skill/market/search?directory=/sandbox&query=audit&unknown=1")
    expect(badRes.status).toBe(400)
  })

  test("B1-06 (F-105): directory-reference enforces project workspace and web-embed-probe blocks self-origin, private IPs, and SSRF redirects", async () => {
    await using project = await memoryProject("b1-06-boundaries")
    const outsideDir = await createTempDir("oc-b1-06-outside-")
    const nestedDir = path.join(project.path, "sub")
    await mkdir(nestedDir, { recursive: true })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono().route("/attachment", AttachmentRoutes())
        const dotRes = await app.request("/attachment/directory-reference", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: "." }),
        })
        expect(dotRes.status).toBe(200)
        const dotPayload = (await dotRes.json()) as { kind: string; path: string }
        expect(dotPayload.kind).toBe("folder")
        expect(path.resolve(dotPayload.path).toLowerCase()).toBe(path.resolve(project.path).toLowerCase())

        const outsideRes = await app.request("/attachment/directory-reference", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: outsideDir }),
        })
        expect(outsideRes.status).toBe(400)
      },
    })

    await expect(
      probeWebEmbedUrl({
        url: "http://127.0.0.1:7878/global/health",
        selfOrigin: "http://127.0.0.1:7878",
      }),
    ).rejects.toBeInstanceOf(WebEmbedProbeInvalidUrlError)

    await expect(
      probeWebEmbedUrl({
        url: "http://localhost:7878/global/user-memory",
        selfOrigin: "http://127.0.0.1:7878",
      }),
    ).rejects.toBeInstanceOf(WebEmbedProbeInvalidUrlError)

    await expect(
      probeWebEmbedUrl({
        url: "http://169.254.169.254/latest/meta-data/",
        selfOrigin: "http://127.0.0.1:7878",
      }),
    ).rejects.toBeInstanceOf(WebEmbedProbeInvalidUrlError)

    await expect(
      probeWebEmbedUrl({
        url: "https://public.example.test/start",
        selfOrigin: "http://127.0.0.1:7878",
        fetchImpl: Object.assign(
          async () => new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1:7878/global/health" },
          }),
          { preconnect: globalThis.fetch.preconnect },
        ),
      }),
    ).rejects.toBeInstanceOf(WebEmbedProbeInvalidUrlError)
  })

  test("B1-07 (F-227/F-232): failed formatter preserves committed bytes and timeout-only builtin override keeps detector", async () => {
    const dir = await createTempDir("oc-b1-07-")
    const targetFile = path.join(dir, "sample.ts")
    const original = Buffer.from("export const v = 1\n", "utf8")
    const controller = new AbortController()
    const mutations = fileMutations(nativeToolFiles, {
      sessionID: Identifier.ascending("session"),
      messageID: Identifier.ascending("message"),
      abort: controller.signal,
    })
    await mutations.create(targetFile, original)
    const { formatted, afterBytes } = await mutations.format(targetFile, async (candidate) => {
      await writeFile(candidate, "CORRUPTED PARTIAL FORMAT OUTPUT", "utf8")
      return { warning: "Formatter exited with code 1", failed: true as const }
    })
    expect(formatted).toEqual({ warning: "Formatter exited with code 1", failed: true })
    expect(afterBytes.toString("utf8")).toBe("export const v = 1\n")
    expect(await readFile(targetFile, "utf8")).toBe("export const v = 1\n")

    await using project = await memoryProject("b1-07-format-timeout")
    await mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await writeFile(
      path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({ formatter: { ruff: { timeout: 12000 } } }),
      "utf8",
    )
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const target = path.join(project.path, "demo.py")
        await writeFile(target, "x=1\n", "utf8")
        // Timeout-only override on a builtin must not implicitly enable tool_write auto-formatting
        expect(await Format.file(target, { kind: "host", cwd: project.path }, { trigger: "tool_write" })).toBe(false)
      },
    })
  })

  test("B1-08 (F-249/F-254): hook schema rejects async+fail_closed and invalid regex; HTTP hook bounds slow DNS by timeout_ms", async () => {
    const conflict = DeclarativeHooks.DeclarativeHookEntrySchema.safeParse({
      command: "echo check",
      async: true,
      fail_closed: true,
    })
    expect(conflict.success).toBe(false)
    if (!conflict.success) {
      expect(conflict.error.issues[0]?.path).toEqual(["fail_closed"])
    }

    const badRegex = DeclarativeHooks.DeclarativeHookEntrySchema.safeParse({
      command: "echo check",
      matcher: "/[unterminated/",
    })
    expect(badRegex.success).toBe(false)
    if (!badRegex.success) {
      expect(badRegex.error.issues[0]?.path).toEqual(["matcher"])
    }

    const validRegex = DeclarativeHooks.DeclarativeHookEntrySchema.safeParse({
      command: "echo check",
      matcher: "/^bash$/",
    })
    expect(validRegex.success).toBe(true)

    const slowDnsResult = await DeclarativeHooks.executeHttpHook({
      entry: {
        type: "http",
        url: "https://slow-dns.example.invalid/hook",
        timeout_ms: 40,
      },
      event: "PreToolUse",
      payload: { tool: "bash" },
      lookup: () => new Promise(() => {}),
    })
    expect(slowDnsResult.timedOut).toBe(true)
    expect(slowDnsResult.exitCode).toBeNull()
  })

  test("B1-09 (F-162/F-250): checkpoint tracks eviction count beyond 100 entries and stores afterMode", async () => {
    const dir = await createTempDir("oc-b1-09-")
    const targetFile = path.join(dir, "tracked.txt")
    const sessionID = Identifier.ascending("session")
    let lastWarning: string | undefined
    for (let index = 0; index < FileCheckpoints.MAX_CHECKPOINTS_PER_SESSION + 2; index++) {
      const before = Buffer.from(`v${index}\n`, "utf8")
      const after = Buffer.from(`v${index + 1}\n`, "utf8")
      await writeFile(targetFile, after)
      lastWarning = await FileCheckpoints.recordCommitted({
        sessionID,
        messageID: Identifier.ascending("message"),
        tool: "edit",
        files: [
          {
            filePath: targetFile,
            existedBefore: index > 0,
            ...(index > 0 ? { beforeBytes: before, beforeMode: 0o644 } : {}),
            afterMode: 0o644,
            afterBytes: after,
          },
        ],
      })
    }
    expect(lastWarning).toContain("2 earliest checkpoint(s) were evicted")
    const eviction = await FileCheckpoints.eviction(sessionID)
    expect(eviction?.evictedCount).toBe(2)
    expect(typeof eviction?.earliestRetainedCreatedAt).toBe("number")
    await FileCheckpoints.clearSession(sessionID)
  })

  test("B1-10 (F-212): work_artifact_deliver reads authoritative truncated output file over >50 KiB", async () => {
    await using project = await memoryProject("b1-10-work-artifact-auth")
    const truncationDir = await createTempDir("oc-b1-10-out-")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Office Truncated Validate" })
        const userMsgID = Identifier.ascending("message")
        const assistantMsgID = Identifier.ascending("message")
        const receiptSha = "a".repeat(64)
        const sourceSha = "b".repeat(64)
        const renderSha = "c".repeat(64)
        const lockSha = "d".repeat(64)
        const pkgSha = "e".repeat(64)
        const receiptUrl = `/attachment/${Instance.project.id}/${receiptSha}.json`
        const sourceUrl = `/attachment/${Instance.project.id}/${sourceSha}.pptx`
        const renderUrl = `/attachment/${Instance.project.id}/${renderSha}.png`
        const fullOutputPath = path.join(truncationDir, "validate-output.json")
        const fullPayload = {
          validation_receipt: {
            url: receiptUrl,
            sha: receiptSha,
            mime: WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
          },
          validation_receipt_payload: {
            schema_version: 2,
            profile: "office.presentation@1",
            source_url: sourceUrl,
            source_sha: sourceSha,
            runtime: {
              id: "officecli",
              version: "1.0.0",
              lock_revision: lockSha,
              package_sha: pkgSha,
            },
            renderer: {
              id: "officecli-html-browser@1",
              version: "1.0.0",
              playwright_version: "1.50.0",
              node_version: "22.0.0",
            },
            resource_usage: {
              input_bytes: 12000,
              runtime_output_bytes: 60000,
              render_bytes: 40000,
              wall_clock_ms: 120,
            },
            renders: [{ slide: 1, sha: renderSha, url: renderUrl }],
          },
          speaker_notes_transcript: "x".repeat(60_000),
        }
        await writeFile(fullOutputPath, JSON.stringify(fullPayload), "utf8")
        const created = Date.now()
        await Session.updateMessage({
          id: userMsgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "work",
          model: { providerID: "test", modelID: "test-model" },
          time: { created },
        })
        await Session.updateMessage({
          id: assistantMsgID,
          sessionID: session.id,
          role: "assistant",
          author: "work",
          parentID: userMsgID,
          agent: "work",
          providerID: "test",
          modelID: "test-model",
          cost: 0,
          path: { cwd: project.path, root: project.path },
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: created + 1 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistantMsgID,
          type: "tool",
          callID: "call_validate_1",
          tool: WORK_ARTIFACT_VALIDATE_TOOL_ID,
          state: {
            status: "completed",
            input: {
              profile: "office.presentation@1",
              source_url: sourceUrl,
              source_filename: "deck.pptx",
            },
            output: "The tool output was truncated. Full output saved to: " + fullOutputPath,
            title: "Validated deck.pptx",
            metadata: {
              truncated: true,
              outputPath: fullOutputPath,
            },
            time: { start: created + 1, end: created + 2 },
          },
        })
        await Session.updateMessage({
          id: assistantMsgID,
          sessionID: session.id,
          role: "assistant",
          author: "work",
          parentID: userMsgID,
          agent: "work",
          providerID: "test",
          modelID: "test-model",
          cost: 0,
          path: { cwd: project.path, root: project.path },
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: created + 1, completed: created + 2 },
        })

        const resolved = await requireWorkArtifactValidationAuthority({
          sessionID: session.id,
          receiptUrl,
          receiptSha,
        })
        expect(resolved.sourceFilename).toBe("deck.pptx")
        expect(resolved.payload.source_url).toBe(sourceUrl)
      },
    })
  })

  test("B1-11 (F-190/F-107): mailbox excludes deleted task events and returns MailboxItemNotFoundError instead of 500", async () => {
    await using project = await memoryProject("b1-11-mailbox")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const rootSession = await Session.create({ title: "Mailbox Task Root", kind: "root" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              source: "api",
              product_pillar: "code",
              title: "Deletable Task",
              request: "Check mailbox after task deletion",
              priority: "normal",
              time_created: now,
            })
            .run()
        })
        const recorded = recordMailboxMessage({
          taskID,
          sessionID: rootSession.id,
          agentID: "orchestrator",
          expertSquadID: "base",
          category: "status",
          attention: true,
          subject: "Before delete",
          summary: "Before delete",
          body: "Task progress note",
          evidenceLocators: [],
          correlationID: "corr-b1-11",
        })
        expect(listMailbox({}).items.map((item) => item.id)).toEqual([recorded.id])

        Database.immediateTransaction(() => {
          EngineProtocol.emitInTransaction(
            Event.TaskDeleted,
            { taskID, summary: "Deleted in test" },
            { source: "operator" },
          )
        })

        const afterDelete = listMailbox({})
        expect(afterDelete.items).toEqual([])
        expect(afterDelete.unreadCount).toBe(0)
        expect(() => acknowledgeMailboxItem({ messageID: recorded.id, action: "read" })).toThrow(
          MailboxItemNotFoundError,
        )
      },
    })
  })

  test("B1-12 (F-176/F-181): unified interaction reply rejects missing permission decision, missing answers, and expired questions with 400", async () => {
    await using project = await memoryProject("b1-12-interactions")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const rootSession = await Session.create({ title: "Interaction Task Root", kind: "root" })
        const taskID = Identifier.ascending("task")
        let permIntID = ""
        let questionIntID = ""
        let expiredIntID = ""
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              source: "api",
              product_pillar: "code",
              title: "Interaction Validation Task",
              request: "Validate interaction replies",
              priority: "normal",
              time_created: now,
            })
            .run()
          permIntID = insertEngineInteractionRequest(db, {
            taskID,
            sessionID: rootSession.id,
            externalID: Identifier.ascending("permission"),
            requestType: "permission",
            title: "Approve shell",
            body: "Run command",
            payload: {},
            eventSource: "test",
            eventSummary: "Permission requested",
            timeCreated: now,
          })
          questionIntID = insertEngineInteractionRequest(db, {
            taskID,
            sessionID: rootSession.id,
            externalID: Identifier.ascending("question"),
            requestType: "question",
            title: "Clarify choice",
            body: "Pick A or B",
            payload: {},
            eventSource: "test",
            eventSummary: "Question requested",
            timeCreated: now,
          })
          expiredIntID = insertEngineInteractionRequest(db, {
            taskID,
            sessionID: rootSession.id,
            externalID: Identifier.ascending("question"),
            requestType: "question",
            title: "Expired question",
            body: "Too late",
            payload: { expiry: { origin: "deadline", timeoutMs: 1000, timeExpires: now - 5_000 } },
            eventSource: "test",
            eventSummary: "Expired question requested",
            timeCreated: now - 6_000,
          })
        })

        const userInput = { surface: "http.interaction", text: "" }
        await expect(replyUserInteraction(permIntID, { userInput })).rejects.toBeInstanceOf(
          ConfigCandidateValidationError,
        )
        await expect(replyUserInteraction(questionIntID, { userInput })).rejects.toBeInstanceOf(
          Question.AnswerValidationError,
        )
        await expect(replyUserInteraction(expiredIntID, { answers: [["A"]], userInput })).rejects.toBeInstanceOf(
          Question.AnswerValidationError,
        )
      },
    })
  })

  test("B1-13 (F-132/F-92): deleted selectedTaskID unblocks right-sidebar session and Mission deletion cascades metadata-bound tasks", async () => {
    await using project = await memoryProject("b1-13-session-task-cascade")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const chatSession = await Session.create({ kind: "assistant", title: "Right Sidebar Chat" })
        const deletedTaskID = Identifier.ascending("task")
        Database.immediateTransaction((db) => {
          db.update(SessionTable)
            .set({
              metadata: {
                rightSidebarConversation: {
                  experience: "chat",
                  selectedTaskID: deletedTaskID,
                },
              },
            })
            .where(eq(SessionTable.id, chatSession.id))
            .run()
        })
        const refreshedChat = await Session.get(chatSession.id)
        expect(await validatedRightSidebarConversationTaskID(refreshedChat)).toBeUndefined()

        const missionID = "mission-b1-13"
        const missionSession = await Session.create({
          title: "Mission Owner",
          kind: "mission",
          metadata: {
            mission: {
              id: missionID,
              channelKey: `mission:${missionID}`,
              cwd: Instance.directory,
              productPillar: "code",
              visibleExpertSquadIDs: ["base"],
            },
          },
        })
        const childTaskRoot = await Session.create({ title: "Child Task Root", kind: "root" })
        const childTaskID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: childTaskID,
              project_id: Instance.project.id,
              session_id: childTaskRoot.id,
              source: "mission",
              product_pillar: "code",
              title: "Derived Mission Child Task",
              request: "Do work",
              priority: "normal",
              metadata: {
                actor: "mission",
                mission: { id: missionID, session_id: missionSession.id },
              },
              time_created: now,
            })
            .run()
        })

        const deleteResult = await EngineService.deleteSession(missionSession.id, {
          projectID: Instance.project.id,
          deleteTasks: true,
        })
        expect(deleteResult.ok).toBe(true)
        expect(deleteResult.status).toBe("tombstoned")
        await expect(EngineService.getTask(childTaskID)).rejects.toBeInstanceOf(NotFoundError)
      },
    })
  }, 20_000)

  test("B1-14 (F-31/F-178/F-213/F-229): operator-model-context works outside Instance, invalid sessionID/empty parts/bad data URL return 400, and gateway stats scopes to header project", async () => {
    await using projectA = await memoryProject("b1-14-proj-a")
    await using projectB = await memoryProject("b1-14-proj-b")
    await mkdir(path.join(projectA.path, ".opencorvus"), { recursive: true })
    await writeFile(
      path.join(projectA.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({ model: "openai/gpt-6.3-astra" }),
      "utf8",
    )

    let taskAID = ""
    let sessionAID = ""
    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        const rootSession = await Session.create({ title: "Op Model Root", kind: "root" })
        const chatSession = await Session.create({ kind: "assistant", title: "Prompt Edge Session" })
        sessionAID = chatSession.id
        taskAID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskAID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              source: "api",
              product_pillar: "code",
              title: "Project A Task",
              request: "Resolve operator model context",
              priority: "normal",
              time_created: now,
            })
            .run()
        })

        const app = new Hono()
        app.onError(serverErrorResponse)
        app.route("/session", SessionRoutes())
        app.route("/export", ExportRoutes())

        for (const badPath of [
          "/session/bad-id/context",
          "/session/bad-id/config",
          "/session/bad-id/conversation",
          "/export/session/bad-id",
        ]) {
          const res = await app.request(badPath)
          expect(res.status, badPath).toBe(400)
        }

        const emptyPartsRes = await app.request(`/session/${sessionAID}/message`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ parts: [] }),
        })
        expect(emptyPartsRes.status).toBe(400)

        const badDataUrlRes = await app.request(`/session/${sessionAID}/message`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            parts: [{ type: "file", mime: "image/png", url: "data:image/png;base64,!!!not-base64!!!" }],
          }),
        })
        expect(badDataUrlRes.status).toBe(400)
      },
    })

    // Called OUTSIDE Instance.provide (matching taskID-keyed GET /task/:taskID/operator-model-context)
    const opCtx = await EngineService.getTaskOperatorModelContext(taskAID)
    expect(opCtx.taskID).toBe(taskAID)
    expect(opCtx.model).toEqual({ providerID: "openai", modelID: "gpt-6.3-astra" })

    // Gateway stats called in projectB without ?directory= query param must scope to projectB (0 tasks), not leak projectA's task
    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        const app = new Hono()
        app.onError(serverErrorResponse)
        app.route("/gateway", GatewayRoutes())
        const res = await app.request("/gateway/stats")
        expect(res.status).toBe(200)
        const stats = (await res.json()) as { project: { directory: string }; tasks: { total: number; recent: unknown[] } }
        expect(path.resolve(stats.project.directory).toLowerCase()).toBe(path.resolve(projectB.path).toLowerCase())
        expect(stats.tasks.total).toBe(0)
        expect(stats.tasks.recent).toEqual([])
      },
    })
  })
})
