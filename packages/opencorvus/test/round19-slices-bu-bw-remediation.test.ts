import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { WorkLedgerRowKey } from "@opencorvus-ai/transport-protocol"
import { Bus } from "@/bus"
import { mailboxCorrelationID, recordMailboxMessage } from "@/engine/mailbox"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Vcs } from "@/project/vcs"
import { Server } from "@/server/server"
import { serverErrorResponse } from "@/server/error-handler"
import { Session } from "@/session"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { SessionDeletionFenceError, SessionDeletionRuntimeNotSettledError } from "@/session/deletion-authority"
import { terminalizeRecoveredIncompleteAssistant } from "@/session/interrupted-assistant-recovery"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { hostGit } from "@/util/git"

async function runGit(cwd: string, args: string[]) {
  const res = await hostGit(args, { cwd })
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString()}`)
  }
  return res.text().trim()
}

async function initTempGitRepo(prefix: string, commitInitial = true) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  await runGit(root, ["init", "-b", "main"])
  await runGit(root, ["config", "user.email", "r19@example.com"])
  await runGit(root, ["config", "user.name", "Round19"])
  if (commitInitial) {
    await fs.writeFile(path.join(root, "file.txt"), "base\n", "utf8")
    await runGit(root, ["add", "file.txt"])
    await runGit(root, ["commit", "-m", "initial"])
  }
  return root
}

describe("Round 19 Slices BU-BW backend positive contract remediations", () => {
  test("BU-02: recovers committed send_mailbox_message receipt as completed without duplicating event", async () => {
    const repo = await initTempGitRepo("oc-r19-bu02-")
    try {
      const { project } = await Project.fromDirectory(repo)
      await Instance.provide({
        directory: repo,
        fn: async () => {
          const worker = await Session.create({ kind: "assistant", title: "BU-02 worker" })
          const taskID = Identifier.ascending("task")
          const now = Date.now()
          Database.immediateTransaction((db) => {
            db.insert(EngineTaskTable)
              .values({
                id: taskID,
                project_id: project.id,
                session_id: worker.id,
                title: "BU-02 mailbox task",
                description: "Verify mailbox recovery",
                request: "Verify mailbox recovery",
                source: "api",
                product_pillar: "code",
                priority: "normal",
                status: "active",
                time_created: now,
                time_updated: now,
              })
              .run()
          })

          const userMsgID = Identifier.ascending("message")
          await Session.updateMessage({
            id: userMsgID,
            sessionID: worker.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "test", modelID: "test" },
            time: { created: now },
          } as Message.User)

          const assistantMsgID = Identifier.ascending("message")
          await Session.updateMessage({
            id: assistantMsgID,
            sessionID: worker.id,
            role: "assistant",
            author: "coding",
            parentID: userMsgID,
            modelID: "test",
            providerID: "test",
            mode: "coding",
            agent: "coding",
            path: { cwd: repo, root: repo },
            cost: 0,
            tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1 },
          } as Message.Assistant)

          const callID = "call_r19_mailbox_recover"
          const partID = Identifier.ascending("part")
          await Session.updatePart({
            id: partID,
            sessionID: worker.id,
            messageID: assistantMsgID,
            type: "tool",
            callID,
            tool: "send_mailbox_message",
            state: {
              status: "running",
              input: {
                category: "notification",
                subject: "BU-02 subject",
                body: "BU-02 body",
                attention: true,
              },
              time: { start: now + 2 },
            },
          } as Message.ToolPart)

          const correlationID = mailboxCorrelationID({
            sessionID: worker.id,
            messageID: assistantMsgID,
            callID,
          })
          const committed = recordMailboxMessage({
            taskID,
            sessionID: worker.id,
            agentID: "coding",
            expertSquadID: "base",
            category: "notification",
            subject: "BU-02 subject",
            body: "BU-02 body",
            attention: true,
            evidenceLocators: [],
            summary: "BU-02 subject: BU-02 body",
            correlationID,
          })
          expect(committed.createdNow).toBe(true)

          const recovered = await terminalizeRecoveredIncompleteAssistant(worker.id)
          expect(recovered).toBe(true)

          const hydrated = await MessageStore.get({ sessionID: worker.id, messageID: assistantMsgID })
          const toolPart = hydrated.parts.find((part): part is Message.ToolPart => part.id === partID)
          expect(toolPart?.state.status).toBe("completed")
          if (toolPart?.state.status === "completed") {
            const payload = JSON.parse(toolPart.state.output)
            expect(payload.message_id).toBe(committed.id)
            expect(payload.task_id).toBe(taskID)
            expect(payload.replayed).toBe(true)
          }
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(repo, { recursive: true, force: true })
    }
  })

  test("BU-03 & BU-04: deletion contention maps to 409 and cascaded tree delete emits child session.deleted", async () => {
    const mockContext = {
      req: { method: "DELETE", path: "/session/ses_test", header: () => undefined, raw: {} },
      res: new Response(),
      header: () => undefined,
      json: (body: unknown, init?: { status?: number }) =>
        new Response(JSON.stringify(body), { status: init?.status ?? 200, headers: { "content-type": "application/json" } }),
      newResponse: (body: BodyInit | null, init?: ResponseInit) => new Response(body, init),
    } as any

    const fenceRes = await serverErrorResponse(new SessionDeletionFenceError("Session fenced"), mockContext)
    expect(fenceRes.status).toBe(409)
    expect(await fenceRes.json()).toEqual({
      name: "SessionDeletionFenceError",
      data: { message: "Session fenced" },
    })

    const unsettledRes = await serverErrorResponse(
      new SessionDeletionRuntimeNotSettledError("Session tree gained independent reference"),
      mockContext,
    )
    expect(unsettledRes.status).toBe(409)
    expect(await unsettledRes.json()).toEqual({
      name: "SessionDeletionRuntimeNotSettledError",
      data: { message: "Session tree gained independent reference" },
    })

    const repo = await initTempGitRepo("oc-r19-bu04-")
    try {
      const { project } = await Project.fromDirectory(repo)
      await Instance.provide({
        directory: repo,
        fn: async () => {
          const parent = await Session.create({ kind: "assistant", title: "BU-04 parent" })
          const child = await Session.create({ kind: "assistant", parentID: parent.id, title: "BU-04 child" })

          const deletedIDs: string[] = []
          const unsub = Bus.subscribe(Session.Event.Deleted, ({ properties }) => {
            deletedIDs.push(properties.info.id)
          })
          try {
            const deletion = await EngineService.deleteSession(parent.id, { projectID: project.id })
            expect(deletion.ok).toBe(true)
            expect(deletedIDs).toContain(parent.id)
            expect(deletedIDs).toContain(child.id)
          } finally {
            unsub()
          }
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(repo, { recursive: true, force: true })
    }
  })

  test("BV-01 & BV-02: rejects replaced independent Git repo in old sandbox and keeps junction alias deletable", async () => {
    const parentDir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r19-bv0102-"))
    const repoB = path.join(parentDir, "repo-b")
    const worktreeW = path.join(parentDir, "worktree-w")
    const aliasJ = path.join(parentDir, "alias-j")
    await fs.mkdir(repoB, { recursive: true })
    try {
      await runGit(repoB, ["init", "-b", "main"])
      await runGit(repoB, ["config", "user.email", "r19@example.com"])
      await runGit(repoB, ["config", "user.name", "Round19"])
      await fs.writeFile(path.join(repoB, "b.txt"), "b\n", "utf8")
      await runGit(repoB, ["add", "b.txt"])
      await runGit(repoB, ["commit", "-m", "init b"])
      await runGit(repoB, ["worktree", "add", "-b", "linked", worktreeW])

      const regB = await Project.fromDirectory(repoB)
      const regW = await Project.fromDirectory(worktreeW)
      expect(regW.project.id).toBe(regB.project.id)

      // BV-02: open via Windows junction / directory symlink and confirm canonical worktree is preserved
      await fs.symlink(repoB, aliasJ, process.platform === "win32" ? "junction" : "dir")
      const regAlias = await Project.fromDirectory(aliasJ)
      expect(regAlias.project.id).toBe(regB.project.id)
      expect(Project.get(regB.project.id)?.worktree).toBe(regB.project.worktree)
      expect(Project.findByRegisteredDirectory(aliasJ)?.project.id).toBe(regB.project.id)

      // Create right-sidebar chat in repoB and delete via aliasJ
      const created = await Server.App().request("/coding/chat/session", {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencorvus-directory": repoB },
        body: JSON.stringify({}),
      })
      expect(created.status).toBe(201)
      const createdBody = (await created.json()) as { session: { id: string } }

      const deleted = await Server.App().request(`/coding/chat/session/${createdBody.session.id}`, {
        method: "DELETE",
        headers: { "x-opencorvus-directory": aliasJ },
      })
      expect(deleted.status).toBe(200)

      // BV-01: remove linked worktree with native git, then re-init as an independent Git repository
      await runGit(repoB, ["worktree", "remove", "--force", worktreeW])
      await fs.mkdir(worktreeW, { recursive: true })
      await runGit(worktreeW, ["init", "-b", "fresh"])
      await runGit(worktreeW, ["config", "user.email", "r19@example.com"])
      await runGit(worktreeW, ["config", "user.name", "Round19"])
      await fs.writeFile(path.join(worktreeW, "fresh.txt"), "fresh\n", "utf8")
      await runGit(worktreeW, ["add", "fresh.txt"])
      await runGit(worktreeW, ["commit", "-m", "independent fresh"])

      const conflict = await Project.fromDirectory(worktreeW).catch((error) => error)
      expect(conflict).toBeInstanceOf(Project.RegisteredDirectoryConflictError)
      const visibleSandboxes = await Project.sandboxes(regB.project.id)
      expect(visibleSandboxes).toEqual([])
    } finally {
      await Instance.disposeAll()
      await fs.rm(parentDir, { recursive: true, force: true })
    }
  })

  test("BV-03 & BV-06: unborn stash reports unborn_head and zero-delta resolved merge commits with two parents", async () => {
    const unbornRepo = await initTempGitRepo("oc-r19-bv06-", false)
    const mergeRepo = await initTempGitRepo("oc-r19-bv03-", true)
    try {
      await fs.writeFile(path.join(unbornRepo, "x.txt"), "draft\n", "utf8")
      await Project.fromDirectory(unbornRepo)
      await Instance.provide({
        directory: unbornRepo,
        fn: async () => {
          const stashErr = await Vcs.stashPush({ includeUntracked: true }).catch((error) => error)
          expect(Vcs.PrerequisiteError.isInstance(stashErr)).toBe(true)
          if (Vcs.PrerequisiteError.isInstance(stashErr)) {
            expect(stashErr.data.reason).toBe("unborn_head")
          }
        },
      })

      // Set up a conflict where resolving to "ours" leaves zero tree delta while MERGE_HEAD is active
      await runGit(mergeRepo, ["checkout", "-b", "side"])
      await fs.writeFile(path.join(mergeRepo, "file.txt"), "theirs\n", "utf8")
      await runGit(mergeRepo, ["add", "file.txt"])
      await runGit(mergeRepo, ["commit", "-m", "side change"])
      await runGit(mergeRepo, ["checkout", "main"])
      await fs.writeFile(path.join(mergeRepo, "file.txt"), "ours\n", "utf8")
      await runGit(mergeRepo, ["add", "file.txt"])
      await runGit(mergeRepo, ["commit", "-m", "main change"])
      const mergeRes = await hostGit(["merge", "side"], { cwd: mergeRepo })
      expect(mergeRes.exitCode).not.toBe(0)
      await fs.writeFile(path.join(mergeRepo, "file.txt"), "ours\n", "utf8")
      await runGit(mergeRepo, ["add", "file.txt"])

      await Project.fromDirectory(mergeRepo)
      await Instance.provide({
        directory: mergeRepo,
        fn: async () => {
          const commitRes = await Vcs.commit("resolve ours", "main", { stageAll: false })
          expect(commitRes.commit).toBeTruthy()
          const parents = (await runGit(mergeRepo, ["rev-list", "--parents", "-n", "1", "HEAD"])).split(/\s+/)
          expect(parents.length).toBe(3)
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(unbornRepo, { recursive: true, force: true })
      await fs.rm(mergeRepo, { recursive: true, force: true })
    }
  })

  test("BW-03 & BW-04: duplicate JSON keys fail 400 on all config PATCH scopes and mismatched session skill matrix returns 400", async () => {
    const repo = await initTempGitRepo("oc-r19-bw0304-")
    try {
      await Project.fromDirectory(repo)
      const sessionRes = await Server.App().request("/session", {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencorvus-directory": repo },
        body: JSON.stringify({ kind: "assistant", title: "BW-03/04 session" }),
      })
      expect(sessionRes.status).toBe(200)
      const createdSession = (await sessionRes.json()) as { id: string }

      const dupBody = '{"model":"p/a","model":"p/b"}'
      const [projDup, globDup, sessDup] = await Promise.all([
        Server.App().request("/config", {
          method: "PATCH",
          headers: { "content-type": "application/json", "x-opencorvus-directory": repo },
          body: dupBody,
        }),
        Server.App().request("/global/config", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: dupBody,
        }),
        Server.App().request(`/session/${createdSession.id}/config`, {
          method: "PATCH",
          headers: { "content-type": "application/json", "x-opencorvus-directory": repo },
          body: dupBody,
        }),
      ])
      expect(projDup.status).toBe(400)
      expect(globDup.status).toBe(400)
      expect(sessDup.status).toBe(400)
      expect(((await globDup.json()) as { data?: { message?: string } }).data?.message).toBe(
        'Duplicate JSON object key at "model"',
      )
      expect(((await sessDup.json()) as { data?: { message?: string } }).data?.message).toBe(
        'Duplicate JSON object key at "model"',
      )

      // BW-04: session skill mount matrix with non-active expertSquadID returns typed 400 SkillMountReferenceError
      const matrixRes = await Server.App().request(
        `/skill/mounts?sessionID=${createdSession.id}&expertSquadID=non-active-squad-r19`,
        { headers: { "x-opencorvus-directory": repo } },
      )
      expect(matrixRes.status).toBe(400)
      const matrixBody = (await matrixRes.json()) as { name?: string }
      expect(matrixBody.name).toBe("SkillMountReferenceError")
    } finally {
      await Instance.disposeAll()
      await fs.rm(repo, { recursive: true, force: true })
    }
  })

  test("BV-05, BV-07, BV-08 & BX-03: strict work-ledger cursors, OpenAPI reserved-internal enum, directory-scoped session list, and control-free user turn count", async () => {
    const repo = await initTempGitRepo("oc-r19-bv0508-")
    const wt = path.join(path.dirname(repo), `${path.basename(repo)}-wt`)
    try {
      await runGit(repo, ["worktree", "add", "-b", "wt-branch", wt])
      await Project.fromDirectory(repo)
      await Project.fromDirectory(wt)

      // BV-05: reject unknown cursor param and malformed rowKey syntax
      const badParam = await Server.App().request("/work-ledger?cursor=nonsense")
      expect(badParam.status).toBe(400)
      const badRowKey = await Server.App().request(
        "/work-ledger?cursorPinned=true&cursorUpdated=1&cursorRowKey=%3F%3F%3F",
      )
      expect(badRowKey.status).toBe(400)
      expect(WorkLedgerRowKey.safeParse("project:prj_abc123").success).toBe(true)
      expect(WorkLedgerRowKey.safeParse("mission:my-mission-1").success).toBe(true)
      expect(WorkLedgerRowKey.safeParse("task:tsk_abc123").success).toBe(true)
      expect(WorkLedgerRowKey.safeParse("chat:ses_abc123").success).toBe(true)

      // BV-07: ProjectDirectoryIntegrityError schema exposes reserved-internal
      const doc = await Server.openapi()
      const integritySchema = (doc as any).components?.schemas?.ProjectDirectoryIntegrityError
      expect(integritySchema?.properties?.data?.properties?.reason?.enum).toEqual([
        "missing",
        "not-directory",
        "reserved-internal",
      ])

      // BV-08: explicit directory filter scopes Session.list to the exact worktree
      const primarySession = await Instance.provide({
        directory: repo,
        fn: () => Session.create({ kind: "assistant", title: "primary root" }),
      })
      const wtSession = await Instance.provide({
        directory: wt,
        fn: () => Session.create({ kind: "assistant", title: "worktree root" }),
      })
      const wtOnly = await Instance.provide({
        directory: wt,
        fn: () => [...Session.list({ roots: true, directory: wt })],
      })
      expect(wtOnly.map((s) => s.id)).toEqual([wtSession.id])

      // BX-03: internal orchestrator wake control message does not inflate userMessages turn count
      const now = Date.now()
      const report = SessionContextDiagnostics.analyzeMessages("ses_r19_turns", [
        {
          info: {
            id: "msg_1",
            sessionID: "ses_r19_turns",
            role: "user",
            author: "user",
            agent: "orchestrator",
            model: { providerID: "p", modelID: "m" },
            time: { created: now },
          } as Message.User,
          parts: [
            { id: "prt_1", sessionID: "ses_r19_turns", messageID: "msg_1", type: "text", text: "List inventory" },
          ],
        },
        {
          info: {
            id: "msg_2",
            sessionID: "ses_r19_turns",
            role: "user",
            author: "orchestrator",
            agent: "orchestrator",
            model: { providerID: "p", modelID: "m" },
            time: { created: now + 1 },
            extra: { orchestrator_control_ingress: { ingress_id: "wake_1" } },
          } as unknown as Message.User,
          parts: [
            {
              id: "prt_2",
              sessionID: "ses_r19_turns",
              messageID: "msg_2",
              type: "text",
              kind: "control",
              source: "system",
              text: "This is a wake message, not a user-authored message.",
            } as unknown as Message.TextPart,
          ],
        },
        {
          info: {
            id: "msg_3",
            sessionID: "ses_r19_turns",
            role: "assistant",
            parentID: "msg_1",
            modelID: "m",
            providerID: "p",
            mode: "orchestrator",
            agent: "orchestrator",
            path: { cwd: repo, root: repo },
            cost: 0,
            tokens: { input: 50, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 2, completed: now + 3 },
          } as Message.Assistant,
          parts: [{ id: "prt_3", sessionID: "ses_r19_turns", messageID: "msg_3", type: "text", text: "Done." }],
        },
      ])
      expect(report.userMessages).toBe(1)
      expect(report.assistantMessages).toBe(1)
    } finally {
      await Instance.disposeAll()
      await fs.rm(wt, { recursive: true, force: true })
      await fs.rm(repo, { recursive: true, force: true })
    }
  })
})
