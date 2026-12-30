import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { $ } from "bun"
import { unicodeNormalizedCaseFold, unicodeNormalizedCaseInsensitiveIncludes } from "@opencorvus-ai/util/unicode-search"
import { toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { Instance } from "@/project/instance"
import { tryRunWithIndependentProjectIdentity } from "@/project/independent-project-identity"
import { tryRunWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Question } from "@/question"
import { Session } from "@/session"
import { SkillManager } from "@/skill/manager"
import { Server } from "@/server/server"
import { Database, NotFoundError } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { insertEngineInteractionRequest } from "@/engine/interaction-request"
import { replyUserInteraction, rejectUserInteraction } from "@/task-api/interactions"
import { tmpdir } from "./fixture/fixture"

describe("Round 36 Slices DE & DF backend remediation", () => {
  test("DF-01: subagent question in managed worktree can be answered and rejected from parent project while staying isolated cross-project", async () => {
    await using repoA = await tmpdir({ git: true })
    await using repoB = await tmpdir({ git: true })
    const worktreeDir = path.join(repoA.path, ".worktree-subagent")
    await $`git worktree add -b feat/df01-question ${worktreeDir}`.cwd(repoA.path).quiet()

    try {
      let projectAID = ""
      await Instance.provide({
        directory: repoA.path,
        fn: async () => {
          await Instance.ensureRegistered()
          projectAID = Instance.project.id
        },
      })

      // Ask question inside the managed worktree instance (simulating a subagent worker)
      let workerSessionID = ""
      let pendingAnswerPromise: Promise<Question.Answer[]> | undefined
      let requestID = ""
      await Instance.provide({
        directory: worktreeDir,
        fn: async () => {
          const workerSession = await Session.create({ title: "DF-01 worker session", kind: "delegated-worker" })
          workerSessionID = workerSession.id
          pendingAnswerPromise = Question.ask({
            sessionID: workerSession.id,
            questions: [
              {
                header: "Heading",
                question: "Which heading should the report use?",
                options: [
                  { label: "North", value: "North", description: "Keep regional phrasing" },
                  { label: "Orbit", value: "Orbit", description: "Use project name" },
                ],
              },
            ],
          })
          // Wait until question is registered in worktree pending map
          for (let i = 0; i < 50; i++) {
            const list = await Question.list()
            const found = list.find((item) => item.sessionID === workerSession.id)
            if (found) {
              requestID = found.id
              break
            }
            await Bun.sleep(20)
          }
          expect(requestID).toBeTruthy()
        },
      })

      // Seed a durable engine task + interaction in project A referencing that worktree question
      const taskID = `tsk_df01_${Date.now()}`
      const now = Date.now()
      let interactionID = ""
      Database.immediateTransaction((db) => {
        db.insert(EngineTaskTable)
          .values({
            id: taskID,
            project_id: projectAID,
            session_id: workerSessionID,
            product_pillar: "work",
            title: "Orbit North audit",
            request: "Audit North heading",
            time_created: now,
          })
          .run()
        interactionID = insertEngineInteractionRequest(db, {
          taskID,
          sessionID: workerSessionID,
          externalID: requestID,
          requestType: "question",
          title: "Heading",
          body: "Which heading should the report use?",
          payload: {
            questions: [
              {
                header: "Heading",
                question: "Which heading should the report use?",
                options: [{ label: "North", value: "North", description: "Keep regional phrasing" }],
              },
            ],
          },
          eventSource: "test.df01",
          eventSummary: "DF-01 question interaction",
          timeCreated: now,
        })
      })

      // Cross-project reply from repoB must still fail with NotFoundError
      await Instance.provide({
        directory: repoB.path,
        fn: async () => {
          await expect(
            Question.reply({ requestID, answers: [["North"]] }),
          ).rejects.toBeInstanceOf(NotFoundError)
        },
      })

      // Replying from parent project repoA via task-api replyUserInteraction resolves the worktree waiter cleanly
      await Instance.provide({
        directory: repoA.path,
        fn: async () => {
          await replyUserInteraction(interactionID, {
            answers: [["North"]],
            userInput: { surface: "ui.task", text: "North" },
          })
        },
      })
      const answers = await pendingAnswerPromise!
      expect(answers).toEqual([["North"]])

      // Also verify rejection from parent project repoA resolves a second worktree question cleanly
      let rejectRequestID = ""
      let pendingRejectPromise: Promise<Question.Answer[]> | undefined
      await Instance.provide({
        directory: worktreeDir,
        fn: async () => {
          pendingRejectPromise = Question.ask({
            sessionID: workerSessionID,
            questions: [
              {
                header: "Confirm",
                question: "Continue?",
                options: [{ label: "Yes", value: "Yes", description: "Proceed" }],
              },
            ],
          })
          for (let i = 0; i < 50; i++) {
            const list = await Question.list()
            const found = list.find((item) => item.sessionID === workerSessionID && item.id !== requestID)
            if (found) {
              rejectRequestID = found.id
              break
            }
            await Bun.sleep(20)
          }
          expect(rejectRequestID).toBeTruthy()
        },
      })

      let rejectInteractionID = ""
      Database.immediateTransaction((db) => {
        rejectInteractionID = insertEngineInteractionRequest(db, {
          taskID,
          sessionID: workerSessionID,
          externalID: rejectRequestID,
          requestType: "question",
          title: "Confirm",
          body: "Continue?",
          payload: { questions: [] },
          eventSource: "test.df01",
          eventSummary: "DF-01 reject question interaction",
          timeCreated: now + 1,
        })
      })

      const rejectOutcome = pendingRejectPromise!.then(
        () => undefined,
        (error) => error,
      )
      await Instance.provide({
        directory: repoA.path,
        fn: async () => {
          await rejectUserInteraction(rejectInteractionID, {
            userInput: { surface: "ui.task", text: "Skip" },
          })
        },
      })
      expect(await rejectOutcome).toBeInstanceOf(Question.RejectedError)
    } finally {
      await $`git worktree remove --force ${worktreeDir}`.cwd(repoA.path).quiet().nothrow()
    }
  })

  test("DE-01: GlobalUserMemory search matches NFC-equivalent composed and decomposed Unicode notes without mutating stored text", async () => {
    const composed = "Caf\u00e9 \u4e2d\u6587\u6808 DE_alpha_unique_01"
    const decomposed = "Cafe\u0301 \u4e2d\u6587\u6808 DE_beta_unique_01"
    expect(unicodeNormalizedCaseFold(composed.slice(0, 4))).toBe(unicodeNormalizedCaseFold(decomposed.slice(0, 5)))
    expect(unicodeNormalizedCaseInsensitiveIncludes(composed, "cafe\u0301")).toBe(true)
    expect(unicodeNormalizedCaseInsensitiveIncludes(decomposed, "CAF\u00c9")).toBe(true)

    const n1 = GlobalUserMemory.addNote({ content: composed })
    const n2 = GlobalUserMemory.addNote({ content: decomposed })
    try {
      const byDecomposed = GlobalUserMemory.read({ search: "cafe\u0301 \u4e2d\u6587\u6808 DE_" })
      expect(byDecomposed.notesTotal).toBe(2)
      expect(byDecomposed.notes.map((n) => n.content).sort()).toEqual([composed, decomposed].sort())

      const byComposed = GlobalUserMemory.read({ search: "CAF\u00c9 \u4e2d\u6587\u6808 DE_" })
      expect(byComposed.notesTotal).toBe(2)

      // Verify pagination preserves exact filtered total and next cursor
      const page1 = GlobalUserMemory.read({ search: "cafe\u0301 \u4e2d\u6587\u6808 DE_", limit: 1 })
      expect(page1.notesTotal).toBe(2)
      expect(page1.notes).toHaveLength(1)
      expect(page1.notesNextCursor).not.toBeNull()
    } finally {
      GlobalUserMemory.removeNote(n1.id)
      GlobalUserMemory.removeNote(n2.id)
    }
  })

  test(
    "DE-02: RSI read routes publish x-opencorvus-directory header in OpenAPI and return field-specific 400 conflict diagnostics",
    async () => {
    const spec = (await Server.openapi()) as {
      paths?: Record<string, { get?: { parameters?: Array<{ in?: string; name?: string; description?: string }> } }>
    }
    for (const routePath of [
      "/global/rsi/overview",
      "/global/rsi/asset",
      "/global/rsi/generations",
      "/global/rsi/generation/diff",
      "/global/rsi/conversations",
      "/global/rsi/events",
      "/global/rsi/logs",
      "/global/rsi/skills",
    ]) {
      const params = spec.paths?.[routePath]?.get?.parameters ?? []
      const header = params.find((p) => p.in === "header" && p.name === "x-opencorvus-directory")
      expect(header, `${routePath} must publish x-opencorvus-directory header`).toBeDefined()
    }

    await using repo = await tmpdir({ git: true })
    await Instance.provide({
      directory: repo.path,
      fn: () => Instance.ensureRegistered(),
    })

    const app = Server.App()
    const conflictHeader = await app.request("http://localhost/global/rsi/overview?scope=global", {
      headers: { "x-opencorvus-directory": repo.path },
    })
    expect(conflictHeader.status).toBe(400)
    const headerBody = (await conflictHeader.json()) as { error?: { code?: string; message?: string } }
    expect(headerBody.error?.code).toBe("invalid_request")
    expect(headerBody.error?.message).toContain("x-opencorvus-directory header")

    const conflictQuery = await app.request(
      `http://localhost/global/rsi/asset?scope=global&directory=${encodeURIComponent(repo.path)}&path=meta%2Fcritic.md`,
    )
    expect(conflictQuery.status).toBe(400)
    const queryBody = (await conflictQuery.json()) as { error?: { code?: string; message?: string } }
    expect(queryBody.error?.code).toBe("invalid_request")
    expect(queryBody.error?.message).toContain("directory query parameter")
    },
    30_000,
  )

  test("DE-03: closing project admission yields typed project_closing decline for scheduled scans and recovers on rollback", async () => {
    await using repo = await tmpdir({ git: true })
    let projectID = ""
    await Instance.provide({
      directory: repo.path,
      fn: async () => {
        await Instance.ensureRegistered()
        projectID = Instance.project.id
      },
    })

    const admission = await Instance.closeProjectAdmission({
      projectID,
      directories: [repo.path],
    })
    try {
      const idOutcome = await tryRunWithIndependentProjectIdentity({
        directory: repo.path,
        fn: () => "should-not-run",
      })
      expect(idOutcome).toEqual({ admitted: false, reason: "project_closing" })

      const execOutcome = await tryRunWithInitializedIndependentProject({
        directory: repo.path,
        fn: () => "should-not-run",
      })
      expect(execOutcome).toEqual({ admitted: false, reason: "project_closing" })
    } finally {
      admission[Symbol.dispose]()
    }

    // After admission rollback, scheduled scan immediately rediscovers the project cleanly
    const recovered = await tryRunWithIndependentProjectIdentity({
      directory: repo.path,
      fn: () => Instance.project.id,
    })
    expect(recovered).toEqual({ admitted: true, value: projectID })
  })

  test("DF-03: toolExecutionStatus classifies ToolWavePreemptedError as skipped", () => {
    expect(
      toolExecutionStatus({
        status: "error",
        failure: {
          kind: "tool-wave-preempted",
          name: "ToolWavePreemptedError",
          message: "Skipped before execution because a new user steering message arrived; re-evaluating.",
          originSite: "session/processor-tool-batch",
          classification: "tool-execution",
        },
      }),
    ).toBe("skipped")

    expect(
      toolExecutionStatus({
        status: "error",
        failure: {
          kind: "tool-execution",
          name: "Error",
          message: "Actual tool crash",
          originSite: "tool/bash",
          classification: "tool-execution",
        },
      }),
    ).toBe("error")
  })

  test("DF-07: duplicate SkillManager.importFile throws SkillImportError(duplicate_identity) naming the existing SKILL.md source", async () => {
    await using repo = await tmpdir({ git: true })
    const existingDir = path.join(repo.path, "external-kit", "orbit-audit-df07")
    await fs.mkdir(existingDir, { recursive: true })
    const existingSkillFile = path.join(existingDir, "SKILL.md")
    const skillMd = [
      "---",
      "name: orbit-audit-df07",
      "description: Existing local skill for DF-07 contract test.",
      "---",
      "",
      "# Orbit Audit DF-07",
      "",
    ].join("\n")
    await fs.writeFile(existingSkillFile, skillMd, "utf8")

    await Instance.provide({
      directory: repo.path,
      fn: async () => {
        await Instance.ensureRegistered()
        await SkillManager.install({ kind: "path", value: existingDir })

        let caught: unknown
        try {
          await SkillManager.importFile({
            sourceName: "orbit-audit-df07.zip",
            files: [{ path: "orbit-audit-df07/SKILL.md", content: skillMd }],
          })
        } catch (error) {
          caught = error
        }

        expect(SkillManager.ImportError.isInstance(caught)).toBe(true)
        if (SkillManager.ImportError.isInstance(caught)) {
          expect(caught.data.reason).toBe("duplicate_identity")
          expect(caught.data.name).toBe("orbit-audit-df07")
          expect(path.resolve(caught.data.existingSource ?? "")).toBe(path.resolve(existingSkillFile))
        }
      },
    })
  })
})
