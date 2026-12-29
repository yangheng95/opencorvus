import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { AcpEvents } from "@/acp/agent-events"
import { Config } from "@/config/config"
import { File } from "@/file"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { testProviderConnection } from "@/provider/operations"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { terminalizeRecoveredIncompleteAssistant } from "@/session/interrupted-assistant-recovery"
import { start as startPromptOwner } from "@/session/prompt/admission"
import { finish as finishPromptOwner } from "@/session/prompt/owner-settlement"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionRewind } from "@/session/rewind"
import { DefaultSkillRefSchema } from "@/skill/default-skill-ref"
import { Snapshot } from "@/snapshot"
import { ProjectGitLock } from "@/worktree/git-lock"
import type { ToolPart } from "@opencorvus-ai/sdk"

const cleanupDirs: string[] = []
const cleanupServers: Array<ReturnType<typeof Bun.serve>> = []

async function makeTempDir(prefix: string, git = false): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  if (git) {
    execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "R36 Test"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "r36@example.invalid"], { cwd: dir, stdio: "ignore" })
    await fs.writeFile(path.join(dir, "README.md"), "r36 fixture\n", "utf8")
    execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" })
  }
  return dir
}

afterEach(async () => {
  while (cleanupServers.length > 0) {
    cleanupServers.pop()!.stop(true)
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Round 36 Worktree Remediation (EI-01..03, EJ-01..02, EJ-04..06, EL-04-BE)", () => {
  test("EI-01: rollout import marks imported assistant messages as non-local evidence and strips pendingDelivery on user messages", async () => {
    const dir = await makeTempDir("opencorvus-r36-ei01-", true)
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const source = await Session.create({ kind: "assistant", title: "EI-01 Source" })
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: userID,
          sessionID: source.id,
          role: "user",
          author: "user",
          agent: "work",
          model: { providerID: "openai", modelID: "gpt-4o" },
          time: { created: now },
          pendingDelivery: true,
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: source.id,
          messageID: userID,
          type: "text",
          text: "settled prompt",
        })
        await Session.updateMessage({
          id: assistantID,
          sessionID: source.id,
          role: "assistant",
          author: "work",
          parentID: userID,
          agent: "work",
          providerID: "openai",
          modelID: "gpt-4o",
          mode: "work",
          cost: 0,
          path: { cwd: dir, root: dir },
          tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: source.id,
          messageID: assistantID,
          type: "text",
          text: "open assistant evidence",
        })

        const exportedJsonl = await SessionEventLog.exportJsonl(source.id)

        const imported = await Session.create({ kind: "assistant", title: "EI-01 Imported" })
        await SessionEventLog.importJsonl(imported.id, exportedJsonl)

        const importedMessages = await Session.messages({ sessionID: imported.id })
        const importedUser = importedMessages.find((m) => m.info.role === "user")
        const importedAssistant = importedMessages.find((m) => m.info.role === "assistant")
        expect(importedUser?.info.role).toBe("user")
        if (importedUser?.info.role === "user") {
          expect(importedUser.info.pendingDelivery).toBeUndefined()
        }
        expect(importedAssistant?.info.role).toBe("assistant")
        if (importedAssistant?.info.role === "assistant") {
          expect(importedAssistant.info.copySources).toEqual([])
          expect(importedAssistant.info.error).toBeUndefined()
        }

        // Startup crash recovery must not mistake imported assistant evidence for an interrupted local turn.
        expect(SessionPromptOwner.unfinishedAssistantMessageIDs(imported.id)).toEqual([])
        const recovered = await terminalizeRecoveredIncompleteAssistant(imported.id)
        expect(recovered).toBe(false)
        const afterRecovery = await Session.messages({ sessionID: imported.id })
        const afterAssistant = afterRecovery.find((m) => m.info.role === "assistant")
        if (afterAssistant?.info.role === "assistant") {
          expect(afterAssistant.info.error).toBeUndefined()
          expect(afterAssistant.info.time.completed).toBeUndefined()
        }
      },
    })
  }, 90_000)

  test("EI-02: cross-project imported rollout messages do not claim target workspace rewind ownership while new local edits still rewind", async () => {
    const dirA = await makeTempDir("opencorvus-r36-ei02-a-", true)
    const dirB = await makeTempDir("opencorvus-r36-ei02-b-", true)

    const exportedJsonl = await Instance.provide({
      directory: dirA,
      fn: async () => {
        await Instance.ensureRegistered()
        const sessionA = await Session.create({ kind: "assistant", title: "EI-02 Project A" })
        const fileA = path.join(dirA, "from-project-a.txt")
        const beforeHash = await Snapshot.trackRequired()
        expect(beforeHash).toBeTruthy()
        await fs.writeFile(fileA, "written in project A\n", "utf8")

        const user1 = Identifier.ascending("message")
        const asst1 = Identifier.ascending("message")
        const user2 = Identifier.ascending("message")
        const asst2 = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: user1,
          sessionID: sessionA.id,
          role: "user",
          author: "user",
          agent: "work",
          model: { providerID: "openai", modelID: "gpt-4o" },
          time: { created: now },
        })
        await Session.updatePart({ id: Identifier.ascending("part"), sessionID: sessionA.id, messageID: user1, type: "text", text: "turn 1" })
        await Session.updateMessage({
          id: asst1,
          sessionID: sessionA.id,
          role: "assistant",
          author: "work",
          parentID: user1,
          agent: "work",
          providerID: "openai",
          modelID: "gpt-4o",
          mode: "work",
          cost: 0,
          path: { cwd: dirA, root: dirA },
          tokens: { total: 4, input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1 },
        })
        await Session.updatePart({ id: Identifier.ascending("part"), sessionID: sessionA.id, messageID: asst1, type: "text", text: "ok 1" })
        await Session.updateMessage({
          id: asst1,
          sessionID: sessionA.id,
          role: "assistant",
          author: "work",
          parentID: user1,
          agent: "work",
          providerID: "openai",
          modelID: "gpt-4o",
          mode: "work",
          cost: 0,
          path: { cwd: dirA, root: dirA },
          tokens: { total: 4, input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1, completed: now + 2 },
        })

        await Session.updateMessage({
          id: user2,
          sessionID: sessionA.id,
          role: "user",
          author: "user",
          agent: "work",
          model: { providerID: "openai", modelID: "gpt-4o" },
          time: { created: now + 3 },
        })
        await Session.updatePart({ id: Identifier.ascending("part"), sessionID: sessionA.id, messageID: user2, type: "text", text: "turn 2" })
        await Session.updateMessage({
          id: asst2,
          sessionID: sessionA.id,
          role: "assistant",
          author: "work",
          parentID: user2,
          agent: "work",
          providerID: "openai",
          modelID: "gpt-4o",
          mode: "work",
          cost: 0,
          path: { cwd: dirA, root: dirA },
          tokens: { total: 4, input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 4 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: sessionA.id,
          messageID: asst2,
          type: "patch",
          hash: beforeHash!,
          files: [fileA],
        })
        await Session.updatePart({ id: Identifier.ascending("part"), sessionID: sessionA.id, messageID: asst2, type: "text", text: "edited A" })
        await Session.updateMessage({
          id: asst2,
          sessionID: sessionA.id,
          role: "assistant",
          author: "work",
          parentID: user2,
          agent: "work",
          providerID: "openai",
          modelID: "gpt-4o",
          mode: "work",
          cost: 0,
          path: { cwd: dirA, root: dirA },
          tokens: { total: 4, input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 4, completed: now + 5 },
        })

        return SessionEventLog.exportJsonl(sessionA.id)
      },
    })

    await Instance.provide({
      directory: dirB,
      fn: async () => {
        await Instance.ensureRegistered()
        const target = await Session.create({ kind: "assistant", title: "EI-02 Project B Imported" })
        await SessionEventLog.importJsonl(target.id, exportedJsonl)

        const hydrated = await Session.get(target.id)
        expect(Array.isArray(hydrated.metadata?.rolloutImportedMessageIDs)).toBe(true)
        expect(hydrated.metadata?.rolloutImportedMessageIDs?.length).toBe(4)

        const messages = await Session.messages({ sessionID: target.id })
        const firstUser = messages.find((m) => m.info.role === "user")!
        const importedPreview = await SessionRewind.preview(target.id, firstUser.info.id)
        expect(importedPreview.patchCount).toBe(0)
        expect(importedPreview.affectedFiles).toEqual([])
        expect(importedPreview.messagesAfterTarget).toBe(3)

        // New local edit in Project B is still tracked and rewindable.
        const localFile = path.join(dirB, "local-after-import.txt")
        const localBeforeHash = await Snapshot.trackRequired()
        expect(localBeforeHash).toBeTruthy()
        await fs.writeFile(localFile, "local edit in project B\n", "utf8")

        const localUser = Identifier.ascending("message")
        const localAsst = Identifier.ascending("message")
        const now = Date.now() + 100
        await Session.updateMessage({
          id: localUser,
          sessionID: target.id,
          role: "user",
          author: "user",
          agent: "work",
          model: { providerID: "openai", modelID: "gpt-4o" },
          time: { created: now },
        })
        await Session.updatePart({ id: Identifier.ascending("part"), sessionID: target.id, messageID: localUser, type: "text", text: "local turn" })
        await Session.updateMessage({
          id: localAsst,
          sessionID: target.id,
          role: "assistant",
          author: "work",
          parentID: localUser,
          agent: "work",
          providerID: "openai",
          modelID: "gpt-4o",
          mode: "work",
          cost: 0,
          path: { cwd: dirB, root: dirB },
          tokens: { total: 4, input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: target.id,
          messageID: localAsst,
          type: "patch",
          hash: localBeforeHash!,
          files: [localFile],
        })
        await Session.updateMessage({
          id: localAsst,
          sessionID: target.id,
          role: "assistant",
          author: "work",
          parentID: localUser,
          agent: "work",
          providerID: "openai",
          modelID: "gpt-4o",
          mode: "work",
          cost: 0,
          path: { cwd: dirB, root: dirB },
          tokens: { total: 4, input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 1, completed: now + 2 },
        })

        const localPreview = await SessionRewind.preview(target.id, firstUser.info.id)
        expect(localPreview.patchCount).toBe(1)
        expect(localPreview.affectedFiles).toEqual([localFile])
      },
    })
  }, 90_000)

  test("EI-03: aborting a main-worktree session with zero worktree markers settles immediately while ProjectGitLock is held", async () => {
    const dir = await makeTempDir("opencorvus-r36-ei03-", true)
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "EI-03 Abort Under Git Lock" })

        const lockAcquired = Promise.withResolvers<void>()
        const releaseLock = Promise.withResolvers<void>()
        const lockHolder = ProjectGitLock.withLease(
          { projectID: Instance.project.id, primaryWorktreeDir: Instance.project.worktree },
          async () => {
            lockAcquired.resolve()
            await releaseLock.promise
          },
        )
        await lockAcquired.promise

        try {
          const started = startPromptOwner(session.id, dir)
          expect(started).toBeDefined()
          expect(SessionPromptOwner.current(session.id)?.session_id).toBe(session.id)

          const settled = await Promise.race([
            finishPromptOwner(session.id, started, dir).then(() => "settled"),
            new Promise<string>((resolve) => setTimeout(() => resolve("timed_out"), 2000)),
          ])
          expect(settled).toBe("settled")
          expect(SessionPromptOwner.current(session.id)).toBeUndefined()
        } finally {
          releaseLock.resolve()
          await lockHolder
        }
      },
    })
  }, 90_000)

  test("EJ-01: PATCH /skill/mount rejects uninstalled default Skill with HTTP 400 SkillSelectionError(not_installed)", async () => {
    const dir = await makeTempDir("opencorvus-r36-ej01-", true)
    const app = Server.App()
    const matrixRes = await app.request(`http://localhost/skill/mounts?directory=${encodeURIComponent(dir)}`)
    expect(matrixRes.status).toBe(200)
    const matrix = (await matrixRes.json()) as {
      active_profile: string
      agents: Array<{ agent_id: string; skill_mountable: boolean }>
    }
    const mountableAgent = matrix.agents.find((agent) => agent.skill_mountable)
    expect(mountableAgent).toBeDefined()

    const response = await app.request(`http://localhost/skill/mount?directory=${encodeURIComponent(dir)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "project",
        expertSquadID: matrix.active_profile,
        agentID: mountableAgent!.agent_id,
        defaultSkillRef: "default/skill/not-installed-r36-ej01",
        override: true,
      }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      name: "SkillSelectionError",
      data: {
        name: "default/skill/not-installed-r36-ej01",
        reason: "not_installed",
      },
    })
  }, 90_000)

  test("EJ-02: ACP tool replay includes structured locations on completed and failed tool_call_update notifications", async () => {
    class ToolReplayHarness extends AcpEvents {
      replayTool(part: ToolPart, directory: string) {
        return this.projectTool(part, directory, true)
      }
    }
    const updates: Array<{ update?: { sessionUpdate?: string; status?: string; locations?: Array<{ path: string }> } }> = []
    const harness = Object.create(ToolReplayHarness.prototype) as ToolReplayHarness
    Object.assign(harness, {
      toolProgress: new Map<string, string | undefined>(),
      connection: {
        async sessionUpdate(payload: (typeof updates)[number]) {
          updates.push(payload)
        },
      },
    })

    const completedPart = {
      id: "prt_ej02_done",
      sessionID: "ses_ej02",
      messageID: "msg_ej02",
      type: "tool",
      callID: "call_read",
      tool: "read",
      state: {
        status: "completed",
        input: { filePath: "/tmp/example/notes.ts" },
        output: "export const ok = true",
        title: "read notes.ts",
        metadata: {},
        time: { start: 1, end: 2 },
      },
    } as unknown as ToolPart

    const failedPart = {
      id: "prt_ej02_fail",
      sessionID: "ses_ej02",
      messageID: "msg_ej02",
      type: "tool",
      callID: "call_edit",
      tool: "edit",
      state: {
        status: "error",
        input: { filePath: "/tmp/example/broken.ts" },
        error: "oldString not found",
        failure: {
          kind: "tool_error",
          name: "EditFailed",
          message: "oldString not found",
          originSite: "tool.edit",
          classification: "tool-execution",
        },
        time: { start: 3, end: 4 },
      },
    } as unknown as ToolPart

    await harness.replayTool(completedPart, "/tmp/example")
    await harness.replayTool(failedPart, "/tmp/example")

    const completedUpdate = updates.find(
      (item) => item.update?.sessionUpdate === "tool_call_update" && item.update.status === "completed",
    )
    const failedUpdate = updates.find(
      (item) => item.update?.sessionUpdate === "tool_call_update" && item.update.status === "failed",
    )
    expect(completedUpdate?.update?.locations).toEqual([{ path: "/tmp/example/notes.ts" }])
    expect(failedUpdate?.update?.locations).toEqual([{ path: "/tmp/example/broken.ts" }])
  })

  test("EJ-04: CLI completion command enforces strict parsing and only emits script on valid zero-arg invocation", () => {
    const pkgDir = path.resolve(import.meta.dir, "..")
    const invalidWithPositional = spawnSync(
      process.execPath,
      ["./src/index.ts", "ej-nothing", "completion", "--strict-command"],
      { cwd: pkgDir, encoding: "utf8", timeout: 20_000 },
    )
    expect(invalidWithPositional.status).not.toBe(0)

    const invalidWithFlag = spawnSync(
      process.execPath,
      ["./src/index.ts", "completion", "--log-level", "invalid"],
      { cwd: pkgDir, encoding: "utf8", timeout: 20_000 },
    )
    expect(invalidWithFlag.status).not.toBe(0)

    const validCompletion = spawnSync(process.execPath, ["./src/index.ts", "completion"], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 20_000,
    })
    expect(validCompletion.status).toBe(0)
    expect(validCompletion.stdout).toContain("yargs_completions")
  }, 90_000)

  test("EJ-05: testProviderConnection projects statusCode, isRetryable, and errorKind for quota and auth failures", async () => {
    let mode: "quota" | "auth" = "quota"
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        if (mode === "quota") {
          return new Response(
            JSON.stringify({
              error: {
                message: "You exceeded your current quota, please check your plan and billing details.",
                type: "insufficient_quota",
                code: "insufficient_quota",
              },
            }),
            { status: 429, headers: { "content-type": "application/json" } },
          )
        }
        return new Response(
          JSON.stringify({
            error: {
              message: "Incorrect API key provided",
              type: "invalid_request_error",
              code: "invalid_api_key",
            },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        )
      },
    })
    cleanupServers.push(server)

    const config = Config.Info.parse({
      provider: {
        "r36-local": {
          name: "R36 Local Mock",
          npm: "@ai-sdk/openai-compatible",
          options: {
            baseURL: `${server.url.origin}/v1`,
            apiKey: "sk-r36-test-token",
          },
          models: {
            "r36-chat": {
              name: "R36 Chat",
              limit: { context: 16384, output: 1024 },
            },
          },
        },
      },
    })

    mode = "quota"
    const quotaResult = await testProviderConnection("r36-local", "r36-chat", {
      global: true,
      config: async () => config,
    })
    expect(quotaResult.status).toBe(200)
    expect(quotaResult.body).toMatchObject({
      ok: false,
      status: "error",
      code: "request_failed",
      providerID: "r36-local",
      modelID: "r36-chat",
      statusCode: 429,
      isRetryable: false,
      errorKind: "quota_exceeded",
    })

    mode = "auth"
    const authResult = await testProviderConnection("r36-local", "r36-chat", {
      global: true,
      config: async () => config,
    })
    expect(authResult.status).toBe(200)
    expect(authResult.body).toMatchObject({
      ok: false,
      status: "error",
      code: "request_failed",
      providerID: "r36-local",
      modelID: "r36-chat",
      statusCode: 401,
      isRetryable: false,
      errorKind: "auth_failed",
    })
  })

  test("EJ-06: DefaultSkillRefSchema exports JSON Schema pattern/examples and emits single descriptive issue on invalid values", () => {
    const schema = z.toJSONSchema(DefaultSkillRefSchema) as {
      type?: string
      pattern?: string
      description?: string
      examples?: string[]
    }
    expect(schema.type).toBe("string")
    expect(typeof schema.pattern).toBe("string")
    expect(schema.pattern?.startsWith("^default")).toBe(true)
    expect(schema.description).toContain("default/skill/<name>")
    expect(schema.examples).toEqual(["default/skill/code-review"])

    expect(DefaultSkillRefSchema.parse("default/skill/code-review")).toBe("default/skill/code-review")
    const invalidPrefix = DefaultSkillRefSchema.safeParse("archify")
    expect(invalidPrefix.success).toBe(false)
    if (!invalidPrefix.success) {
      expect(invalidPrefix.error.issues).toHaveLength(1)
      expect(invalidPrefix.error.issues[0]?.message).toBe("Default skill ref must match default/skill/<name>")
    }

    const invalidName = DefaultSkillRefSchema.safeParse("default/skill/bad/name")
    expect(invalidName.success).toBe(false)
    if (!invalidName.success) {
      expect(invalidName.error.issues).toHaveLength(1)
      expect(invalidName.error.issues[0]?.message).toContain("Default skill ref has invalid name:")
    }
  })

  test("EL-04-BE: File.status and GET /file/status project Git unmerged UU conflicts as conflicted", async () => {
    const dir = await makeTempDir("opencorvus-r36-el04-", true)
    await fs.writeFile(path.join(dir, "conflict.txt"), "base line\n", "utf8")
    execFileSync("git", ["add", "conflict.txt"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "add conflict base"], { cwd: dir, stdio: "ignore" })

    execFileSync("git", ["checkout", "-b", "branch-a"], { cwd: dir, stdio: "ignore" })
    await fs.writeFile(path.join(dir, "conflict.txt"), "branch A change\n", "utf8")
    execFileSync("git", ["commit", "-am", "branch A"], { cwd: dir, stdio: "ignore" })

    execFileSync("git", ["checkout", "main"], { cwd: dir, stdio: "ignore" })
    await fs.writeFile(path.join(dir, "conflict.txt"), "main change\n", "utf8")
    execFileSync("git", ["commit", "-am", "main change"], { cwd: dir, stdio: "ignore" })

    const merge = spawnSync("git", ["merge", "branch-a"], { cwd: dir, encoding: "utf8" })
    expect(merge.status).not.toBe(0)

    const entries = await Instance.provide({
      directory: dir,
      fn: () => File.status(),
    })
    expect(entries).toContainEqual(
      expect.objectContaining({
        path: "conflict.txt",
        status: "conflicted",
      }),
    )

    const res = await Server.App().request(`http://localhost/file/status?directory=${encodeURIComponent(dir)}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as Array<{ path: string; status: string }>
    expect(body).toContainEqual(
      expect.objectContaining({
        path: "conflict.txt",
        status: "conflicted",
      }),
    )
  }, 90_000)
})
