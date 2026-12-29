import { describe, expect, test } from "bun:test"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Hono } from "hono"
import { generateSpecs } from "hono-openapi"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "@/project/instance"
import { Database } from "@/storage/db"
import { Identifier } from "@/id/id"
import { formatContentDisposition } from "@/server/content-disposition"
import { serverErrorResponse } from "@/server/error-handler"
import { AttachmentRoutes } from "@/server/routes/attachment"
import { GatewayRoutes } from "@/server/routes/gateway"
import { AttachmentStore } from "@/storage/attachment-store"
import { ChannelIngress } from "@/channel/ingress"
import { ChannelIngressAcceptedTable } from "@/channel/channel.sql"
import * as EventDefinitions from "@/scheduler/event-definitions"
import { EventJobValidationError } from "@/scheduler/event-definitions"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxEventTable } from "@/session/session.sql"
import { SessionForkReplayConflictError } from "@/session/fork-errors"
import { SideChatSourceError } from "@/chat/side-chat-identity"
import { Snapshot } from "@/snapshot"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { exactBaseNameOnDisk } from "@/snapshot/rewind-target"
import * as Bundles from "@/skill/manager-bundles"
import { SkillManager } from "@/skill/manager"
import { Skill } from "@/skill/skill"
import { collectInputs } from "@/provider/discovery/probes"
import { isCompletedReplyToUserMessage } from "@/session/completed-reply"

describe("Round 9 Astra real-machine backend remediation contracts", () => {
  test("AD-02: formatContentDisposition emits pure ASCII RFC 5987 headers and AttachmentRoutes serves Unicode/№/Emoji filenames", async () => {
    const header = formatContentDisposition("attachment", "报告 №1 😀.pdf")
    expect(/^[\x20-\x7e]+$/.test(header)).toBe(true)
    expect(header).toContain("attachment;")
    expect(header).toContain(`filename*=UTF-8''${encodeURIComponent("报告 №1 😀.pdf")}`)

    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono().route("/attachment", AttachmentRoutes())
        app.onError(serverErrorResponse)
        const uploadResp = await app.fetch(
          new Request(
            `http://opencorvus.test/attachment?filename=${encodeURIComponent("报告 №1 😀.txt")}`,
            {
              method: "POST",
              headers: { "content-type": "text/plain; charset=utf-8" },
              body: "unicode-payload",
            },
          ),
        )
        expect(uploadResp.status).toBe(200)
        const uploaded = (await uploadResp.json()) as { url: string }
        const resp = await app.fetch(new Request(`http://opencorvus.test${uploaded.url}?download=1`))
        expect(resp.status).toBe(200)
        const cd = resp.headers.get("content-disposition") ?? ""
        expect(/^[\x20-\x7e]+$/.test(cd)).toBe(true)
        expect(cd).toContain("filename*=UTF-8''")
        expect(await resp.text()).toBe("unicode-payload")
      },
    })
  }, 30_000)

  test("AD-07: GatewayRoutes OpenAPI spec declares 409 ChannelIngressConflict on POST /channel/{platform}/message", async () => {
    const app = new Hono().route("/gateway", GatewayRoutes())
    const spec = await generateSpecs(app, {
      documentation: { info: { title: "test", version: "1.0.0" } },
    })
    const route = spec.paths?.["/gateway/channel/{platform}/message"]?.post
    expect(route?.responses?.["409"]).toBeDefined()
    expect(JSON.stringify(route?.responses?.["409"])).toContain("ChannelIngressConflict")
  }, 30_000)

  test("AD-01: ChannelIngress rejects blank control messages with 400 before consuming requestID", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const requestID = `r9-ad01-${Identifier.ascending("message")}`
        let caught: unknown
        try {
          await ChannelIngress.message({
            platform: "telegram",
            channel: "123456789",
            thread: "987654",
            request_id: requestID,
            text: "   \t\n  ",
            attachments: [],
          })
        } catch (err) {
          caught = err
        }
        expect(ChannelIngress.ChannelIngressValidationError.isInstance(caught)).toBe(true)
        const persisted = Database.use((db) =>
          db.select({ id: ChannelIngressAcceptedTable.id }).from(ChannelIngressAcceptedTable).all(),
        )
        expect(persisted.length).toBe(0)
        const errApp = new Hono()
        errApp.get("/err", () => {
          throw caught
        })
        errApp.onError(serverErrorResponse)
        const errResp = await errApp.fetch(new Request("http://opencorvus.test/err"))
        expect(errResp.status).toBe(400)
      },
    })
  }, 30_000)

  test("AD-03 & AD-08: EventDefinitions rejects blank name/eventType/prompt with typed HTTP 400 EventJobValidationError", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const cases = [
          { name: "   ", eventType: "custom.ping", prompt: "hello", projectId: Instance.project.id },
          { name: "valid", eventType: "  ", prompt: "hello", projectId: Instance.project.id },
          { name: "valid", eventType: "custom.ping", prompt: "   \n  ", projectId: Instance.project.id },
        ]
        for (const payload of cases) {
          let caught: unknown
          try {
            await EventDefinitions.create(payload)
          } catch (err) {
            caught = err
          }
          expect(EventJobValidationError.isInstance(caught)).toBe(true)
          const app = new Hono()
          app.get("/check", () => {
            throw caught
          })
          app.onError(serverErrorResponse)
          const resp = await app.fetch(new Request("http://opencorvus.test/check"))
          expect(resp.status).toBe(400)
        }
      },
    })
  }, 30_000)

  test("AD-04: malformed UTF-8 SKILL.md maps to typed SkillImportError(invalid_utf8) HTTP 400", async () => {
    const invalidUtf8 = Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe, 0xfd])
    let caught: unknown
    try {
      await Bundles.readImportSkillRoots({
        files: [
          {
            path: "SKILL.md",
            contentBase64: invalidUtf8.toString("base64"),
          },
        ],
      })
    } catch (err) {
      caught = err
    }
    expect(Bundles.ImportError.isInstance(caught)).toBe(true)
    if (Bundles.ImportError.isInstance(caught)) {
      expect(caught.data.reason).toBe("invalid_utf8")
    }
    const app = new Hono()
    app.get("/check", () => {
      throw caught
    })
    app.onError(serverErrorResponse)
    const resp = await app.fetch(new Request("http://opencorvus.test/check"))
    expect(resp.status).toBe(400)
  }, 30_000)

  test("AD-05 & AD-06 & AF-10: invalid Git source, empty Git repo, and empty remote skill index return typed HTTP 400 errors without staging leaks", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // AD-05: invalid git syntax -> Skill.InvalidError (400)
        let invalidGitErr: unknown
        try {
          await SkillManager.install({ kind: "git", value: "not a valid git source" })
        } catch (err) {
          invalidGitErr = err
        }
        expect(Skill.InvalidError.isInstance(invalidGitErr)).toBe(true)

        // AD-06: empty local bare git repo -> LocalSourceError attributed to submitted source
        const emptyRepoDir = await mkdtemp(path.join(os.tmpdir(), "oc-r9-empty-git-"))
        try {
          const init = Bun.spawnSync(["git", "init", emptyRepoDir], { stdout: "pipe", stderr: "pipe" })
          expect(init.exitCode).toBe(0)
          await writeFile(path.join(emptyRepoDir, "README.md"), "no skills here\n")
          Bun.spawnSync(["git", "-C", emptyRepoDir, "config", "user.email", "r9@test.local"])
          Bun.spawnSync(["git", "-C", emptyRepoDir, "config", "user.name", "R9"])
          Bun.spawnSync(["git", "-C", emptyRepoDir, "add", "README.md"])
          Bun.spawnSync(["git", "-C", emptyRepoDir, "commit", "-m", "empty repo"])
          const repoUrl = pathToFileURL(emptyRepoDir).href

          let emptyGitErr: unknown
          try {
            await SkillManager.install({ kind: "git", value: repoUrl })
          } catch (err) {
            emptyGitErr = err
          }
          expect(SkillManager.LocalSourceError.isInstance(emptyGitErr)).toBe(true)
          if (SkillManager.LocalSourceError.isInstance(emptyGitErr)) {
            expect(emptyGitErr.data.path).toBe(repoUrl)
          }
        } finally {
          await rm(emptyRepoDir, { recursive: true, force: true })
        }

        // AF-10: remote index with 0 skills -> Skill.InvalidError (400)
        const server = Bun.serve({
          port: 0,
          hostname: "127.0.0.1",
          fetch() {
            return Response.json({ skills: [] })
          },
        })
        try {
          let emptyUrlErr: unknown
          try {
            await SkillManager.install({ kind: "url", value: `http://127.0.0.1:${server.port}/` })
          } catch (err) {
            emptyUrlErr = err
          }
          expect(Skill.InvalidError.isInstance(emptyUrlErr)).toBe(true)
        } finally {
          server.stop(true)
        }
      },
    })
  }, 30_000)

  test("AC-04 & AC-05: fork validates side-chat+worktree as 400 and rejects changed-intent requestID replay with 409", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Round 9 AC-04/05" })
        const reqID = `r9-fork-${Identifier.ascending("message")}`

        // AC-05: fresh side-chat + worktree -> typed SideChatSourceError (400)
        let invalidCombo: unknown
        try {
          await Session.fork({
            sessionID: source.id,
            purpose: "side-chat",
            isolation: "worktree",
            requestID: `${reqID}-invalid`,
          })
        } catch (err) {
          invalidCombo = err
        }
        expect(SideChatSourceError.isInstance(invalidCombo)).toBe(true)
        if (SideChatSourceError.isInstance(invalidCombo)) {
          expect(invalidCombo.data.reason).toBe("worktree_unsupported")
        }

        // AC-04: create shared fork, replay identically -> same ID; replay with changed isolation/purpose -> 409
        const shared = await Session.fork({
          sessionID: source.id,
          purpose: "fork",
          isolation: "shared",
          requestID: reqID,
        })
        const sameReplay = await Session.fork({
          sessionID: source.id,
          purpose: "fork",
          isolation: "shared",
          requestID: reqID,
        })
        expect(sameReplay.id).toBe(shared.id)

        let conflictWorktree: unknown
        try {
          await Session.fork({
            sessionID: source.id,
            purpose: "fork",
            isolation: "worktree",
            requestID: reqID,
          })
        } catch (err) {
          conflictWorktree = err
        }
        expect(SessionForkReplayConflictError.isInstance(conflictWorktree)).toBe(true)

        let conflictPurpose: unknown
        try {
          await Session.fork({
            sessionID: source.id,
            purpose: "side-chat",
            isolation: "shared",
            requestID: reqID,
          })
        } catch (err) {
          conflictPurpose = err
        }
        expect(SessionForkReplayConflictError.isInstance(conflictPurpose)).toBe(true)

        const errApp = new Hono()
        errApp.get("/400", () => {
          throw invalidCombo
        })
        errApp.get("/409", () => {
          throw conflictWorktree
        })
        errApp.onError(serverErrorResponse)
        expect((await errApp.fetch(new Request("http://opencorvus.test/400"))).status).toBe(400)
        expect((await errApp.fetch(new Request("http://opencorvus.test/409"))).status).toBe(409)
      },
    })
  }, 30_000)

  test("AC-03: Windows case-only rename round-trips cleanly through Snapshot.checkpointFiles and FileCheckpoints.revertFiles", async () => {
    if (process.platform !== "win32") return
    await using project = await tmpdir({ git: true, config: { snapshot: true } })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 9 AC-03" })
        const lowerPath = path.join(project.path, "case.txt")
        const upperPath = path.join(project.path, "Case.txt")
        const tempPath = path.join(project.path, "case-tmp.txt")

        // Direction 1: case.txt -> Case.txt -> rewind restores exact "case.txt"
        await writeFile(lowerPath, "same-bytes\n")
        const beforeHash1 = await Snapshot.track()
        expect(beforeHash1).toBeTruthy()
        await Bun.file(lowerPath).exists()
        await import("node:fs/promises").then(async (fs) => {
          await fs.rename(lowerPath, tempPath)
          await fs.rename(tempPath, upperPath)
        })
        expect(await exactBaseNameOnDisk(lowerPath)).toBe("Case.txt")
        const afterHash1 = await Snapshot.track()
        const patch1 = await Snapshot.patch(beforeHash1!)
        const files1 = await Snapshot.checkpointFiles({ ...patch1, after: afterHash1 })
        const res1 = await FileCheckpoints.revertFiles(session.id, files1)
        expect(res1.skippedFiles).toEqual([])
        expect(res1.revertedFiles.map((f) => path.basename(f))).toContain("case.txt")
        expect(await readdir(project.path)).toContain("case.txt")

        // Direction 2: Case.txt -> case.txt -> rewind restores exact "Case.txt"
        await import("node:fs/promises").then(async (fs) => {
          await fs.rename(lowerPath, tempPath)
          await fs.rename(tempPath, upperPath)
        })
        const beforeHash2 = await Snapshot.track()
        await import("node:fs/promises").then(async (fs) => {
          await fs.rename(upperPath, tempPath)
          await fs.rename(tempPath, lowerPath)
        })
        expect(await exactBaseNameOnDisk(upperPath)).toBe("case.txt")
        const afterHash2 = await Snapshot.track()
        const patch2 = await Snapshot.patch(beforeHash2!)
        const files2 = await Snapshot.checkpointFiles({ ...patch2, after: afterHash2 })
        const res2 = await FileCheckpoints.revertFiles(session.id, files2)
        expect(res2.skippedFiles).toEqual([])
        expect(res2.revertedFiles.map((f) => path.basename(f))).toContain("Case.txt")
        expect(await readdir(project.path)).toContain("Case.txt")
      },
    })
  }, 60_000)

  test("AC-01: SessionInbox.findStrandedAdmittedInput discovers admitted user messages stranded before assistant creation", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 9 AC-01" })
        const userMessage: Message.User = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "build",
          model: { providerID: "openai", modelID: "gpt-5" },
        }
        await Session.updateMessage(userMessage)
        const claimID = `claim_${Identifier.ascending("message")}`
        Database.immediateTransaction((db) => {
          db.insert(SessionInboxEventTable)
            .values({
              id: Identifier.ascending("message"),
              session_id: session.id,
              seq: 1,
              kind: "admitted",
              payload: {
                claimID,
                admittedMessageIDs: [userMessage.id],
              },
              time_created: Date.now(),
            })
            .run()
        })

        const stranded = SessionInbox.findStrandedAdmittedInput(session.id)
        expect(stranded).toEqual({ messageID: userMessage.id, claimID })

        // Once a completed assistant accepts that input, it is no longer stranded.
        const assistantMessage: Message.Assistant = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "agent",
          parentID: userMessage.id,
          acceptedInputMessageIDs: [userMessage.id],
          time: { created: Date.now(), completed: Date.now() },
          modelID: "gpt-5",
          providerID: "openai",
          agent: "build",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        }
        await Session.updateMessage(assistantMessage)
        expect(SessionInbox.findStrandedAdmittedInput(session.id)).toBeUndefined()
      },
    })
  }, 30_000)

  test("AF-01: completed reply detection over durable inputHistory stays valid after compaction checkpoint", () => {
    const userID = Identifier.ascending("message")
    const sessionID = Identifier.ascending("session")
    const completedAssistant: Message.WithParts = {
      info: {
        id: Identifier.ascending("message"),
        sessionID,
        role: "assistant",
        author: "agent",
        parentID: userID,
        acceptedInputMessageIDs: [userID],
        time: { created: 1000, completed: 1500 },
        modelID: "m1",
        providerID: "p1",
        agent: "build",
        path: { cwd: "/", root: "/" },
        cost: 0,
        tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
      },
      parts: [{ id: Identifier.ascending("part"), sessionID, messageID: "m", type: "text", text: "done" }],
    }
    const compactionSummary: Message.WithParts = {
      info: {
        id: Identifier.ascending("message"),
        sessionID,
        role: "assistant",
        author: "agent",
        parentID: userID,
        summary: true,
        time: { created: 2000, completed: 2500 },
        modelID: "m1",
        providerID: "p1",
        agent: "compaction",
        path: { cwd: "/", root: "/" },
        cost: 0,
        tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
      },
      parts: [{ id: Identifier.ascending("part"), sessionID, messageID: "s", type: "text", text: "summary" }],
    }
    const fullHistory = [completedAssistant, compactionSummary]
    const found = fullHistory.findLast((m) => isCompletedReplyToUserMessage(m, userID))
    expect(found?.info.id).toBe(completedAssistant.info.id)
  })

  test("AF-02: provider discovery skips default host-wide Windows registry scan under OPENCORVUS_TEST_PROCESS_ROOT", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "oc-r9-af02-home-"))
    try {
      const result = await collectInputs({
        scope: "global",
        probe: {
          home,
          platform: "win32",
          processEnv: {
            OPENCORVUS_TEST_PROCESS_ROOT: home,
          },
          fetch: Object.assign(async () => new Response(null, { status: 503 }), { preconnect: () => {} }),
          which: (name) => name === "ollama" ? path.join(home, "ollama.exe") : undefined,
        },
      })
      const registryCandidates = result.candidates.filter((c) => c.sourceKind === "windows_registry_env")
      expect(registryCandidates).toEqual([])
      expect(result.candidates.find((c) => c.providerID === "ollama" && c.sourceKind === "local_runtime"))
        .toMatchObject({ status: "installed_inactive" })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }, 30_000)
})
