import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Server } from "../src/server/server"
import { Instance } from "../src/project/instance"
import { Config } from "../src/config/config"
import { Question } from "../src/question"
import { parsePermissionRuleParts, PermissionRuleStringSchema } from "../src/permission/mode"
import { Format } from "../src/format"
import { Todo } from "../src/session/todo"
import { TodoStore } from "../src/session/todo-store"
import { Session } from "../src/session"
import { Database, eq } from "../src/storage/db"
import { ProjectTable } from "../src/project/project.sql"
import { Filesystem } from "../src/util/filesystem"

async function cleanupInstances(_dirPath?: string) {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
}

function removeProjectRowsForPaths(directories: readonly string[]) {
  const targets = new Set(directories.map((dir) => Filesystem.normalizeForCompare(Filesystem.resolve(dir))))
  Database.transaction((db) => {
    for (const row of db.select().from(ProjectTable).all()) {
      const matchesWorktree = targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(row.worktree)))
      const matchesSandbox = (row.sandboxes ?? []).some((sandbox) =>
        targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(sandbox))),
      )
      if (matchesWorktree || matchesSandbox) {
        db.delete(ProjectTable).where(eq(ProjectTable.id, row.id)).run()
      }
    }
  })
}

describe("Slices AC-AD Astra real-machine remediation contracts", () => {
  test("AC-01: deleting a broken command markdown invalidates cached config and POST /instance/dispose succeeds without bootstrap", async () => {
    await using dir = await tmpdir({ git: false })
    try {
      const cmdDir = path.join(dir.path, ".opencorvus", "command")
      const badFile = path.join(cmdDir, "badmodel.md")
      await fs.mkdir(cmdDir, { recursive: true })
      await fs.writeFile(badFile, "---\nmodel: ac-missing-provider/absent-model\n---\nCheck model\n", "utf8")

      const app = Server.App()
      const q = `?directory=${encodeURIComponent(dir.path)}`

      const broken = await app.request(`/command${q}`)
      expect(broken.status).toBe(400)
      const brokenBody = await broken.json()
      expect(brokenBody.name).toBe("ProviderModelNotFoundError")

      // Disposing the broken project instance must succeed cleanly on the identity route without bootstrapping broken config.
      const disposed = await app.request(`/instance/dispose${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
      expect(disposed.status).toBe(200)
      expect(await disposed.json()).toBe(true)

      // Removing the bad command file immediately invalidates the project config cache on the next read.
      await fs.unlink(badFile)
      const recovered = await app.request(`/command${q}`)
      expect(recovered.status).toBe(200)
      const commands = (await recovered.json()) as Array<{ name: string }>
      expect(commands.some((entry) => entry.name === "init")).toBe(true)
    } finally {
      await cleanupInstances(dir.path)
      removeProjectRowsForPaths([dir.path])
    }
  }, 30000)

  test("AC-02: POST /session/:id/command with an unknown caller-supplied agent returns typed 400 CommandArgumentsError", async () => {
    await using dir = await tmpdir({ git: true })
    try {
      const cmdDir = path.join(dir.path, ".opencorvus", "command")
      await fs.mkdir(cmdDir, { recursive: true })
      await fs.writeFile(path.join(cmdDir, "hello.md"), "HELLO $ARGUMENTS\n", "utf8")

      const app = Server.App()
      const q = `?directory=${encodeURIComponent(dir.path)}`
      const created = await app.request(`/session${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "assistant", title: "AC-02 command agent" }),
      })
      expect(created.status).toBe(200)
      const session = (await created.json()) as { id: string }

      const response = await app.request(`/session/${session.id}/command${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: "absent-primary-agent",
          command: "hello",
          arguments: "probe",
          messageID: "msg_ac02unknownagent01",
        }),
      })
      expect(response.status).toBe(400)
      const body = (await response.json()) as { name: string; data: { command: string; reason: string; message: string } }
      expect(body.name).toBe("CommandArgumentsError")
      expect(body.data.command).toBe("hello")
      expect(body.data.reason).toBe("invalid")
      expect(body.data.message).toContain("absent-primary-agent")
    } finally {
      await cleanupInstances(dir.path)
      removeProjectRowsForPaths([dir.path])
    }
  }, 30000)

  test("AC-03 & AC-04: closed questions require an enabled option and multiple-choice replies reject duplicate options while preserving order", async () => {
    expect(
      Question.AskInfo.safeParse({
        question: "Pick one",
        header: "AC",
        options: [],
        multiple: false,
        custom: false,
      }).success,
    ).toBe(false)

    expect(
      Question.AskInfo.safeParse({
        question: "Pick one",
        header: "AC",
        options: [{ value: "A", label: "A", description: "Disabled", disabled: true }],
        multiple: false,
        custom: false,
      }).success,
    ).toBe(false)

    // Free-text question with custom enabled remains valid.
    expect(
      Question.AskInfo.safeParse({
        question: "Describe your goal",
        header: "Free",
        options: [],
        custom: true,
      }).success,
    ).toBe(true)

    await using dir = await tmpdir({ git: true })
    try {
      await Instance.provide({
        directory: dir.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "AC-03/04 question" })
          const unanswerable = await Question.ask({
            sessionID: session.id,
            questions: [{ question: "Closed", header: "Closed", options: [], custom: false }],
          }).catch((error: unknown) => error)
          expect(Question.AnswerValidationError.isInstance(unanswerable)).toBe(true)

          const pendingAnswer = Question.ask({
            sessionID: session.id,
            questions: [
              {
                question: "Choose multiple",
                header: "Multi",
                multiple: true,
                custom: false,
                options: [
                  { value: "A", label: "A", description: "Option A" },
                  { value: "B", label: "B", description: "Option B" },
                ],
              },
            ],
          })

          // Wait briefly for the pending entry to register inside immediateTransaction effect.
          const pending = await Question.list()
          expect(pending.length).toBe(1)
          const requestID = pending[0]!.id

          const duplicateErr = await Question.reply({
            requestID,
            answers: [["A", "A"]],
          }).catch((error: unknown) => error)
          expect(Question.AnswerValidationError.isInstance(duplicateErr)).toBe(true)
          expect((duplicateErr as { data: { reason: string } }).data.reason).toContain('duplicate option "A"')

          await Question.reply({
            requestID,
            answers: [["B", "A"]],
          })
          expect(await pendingAnswer).toEqual([["B", "A"]])
        },
      })
    } finally {
      await cleanupInstances(dir.path)
      removeProjectRowsForPaths([dir.path])
    }
  }, 30000)

  test("AC-05: permission rule parser enforces balanced parentheses across the entire specifier", () => {
    expect(parsePermissionRuleParts("Bash")).toEqual({ raw: "Bash", tool: "Bash" })
    expect(parsePermissionRuleParts("Bash(git status:*)")).toEqual({
      raw: "Bash(git status:*)",
      tool: "Bash",
      specifier: "git status:*",
    })
    expect(parsePermissionRuleParts("Bash(echo (ok))")).toEqual({
      raw: "Bash(echo (ok))",
      tool: "Bash",
      specifier: "echo (ok)",
    })

    for (const invalid of ["Bash((label)", "Bash(label))", "Bash(a)(b)", "Bash(unclosed", "Bash)extra"]) {
      expect(PermissionRuleStringSchema.safeParse(invalid).success).toBe(false)
    }
  })

  test("AC-06: an offline missing sandbox in Project A does not block global config updates from healthy Project B", async () => {
    await using projA = await tmpdir({ git: true })
    await using projB = await tmpdir({ git: true })
    const heldDir = `${projA.path}-held-sandbox`
    let sandboxDir: string | undefined
    const previousUsername = (await Config.getGlobal()).username
    try {
      const app = Server.App()
      const createRes = await app.request(`/experimental/worktree?directory=${encodeURIComponent(projA.path)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "ac06-orphan" }),
      })
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as { directory: string }
      sandboxDir = created.directory

      // Ensure Project B is also registered and healthy.
      await Instance.provideProjectIdentity({ directory: projB.path, fn: () => undefined })

      // Move Project A's managed worktree offline on disk while preserving its durable DB registration.
      await fs.rename(sandboxDir, heldDir)

      const updated = await Config.updateGlobalPatch({ username: "ac06-healthy-global-update" })
      expect(updated.username).toBe("ac06-healthy-global-update")

      // Durable registration in ProjectTable must be preserved (not silently dropped).
      const rows = Database.use((db) => db.select().from(ProjectTable).all())
      const projARow = rows.find(
        (row) =>
          Filesystem.normalizeForCompare(Filesystem.resolve(row.worktree)) ===
          Filesystem.normalizeForCompare(Filesystem.resolve(projA.path)),
      )
      expect(projARow).toBeDefined()
      expect(
        (projARow?.sandboxes ?? []).some(
          (candidate) =>
            Filesystem.normalizeForCompare(Filesystem.resolve(candidate)) ===
            Filesystem.normalizeForCompare(Filesystem.resolve(sandboxDir!)),
        ),
      ).toBe(true)

      // Restoring the held directory restores normal filesystem presence.
      await fs.rename(heldDir, sandboxDir)
    } finally {
      await fs.rename(heldDir, sandboxDir ?? heldDir).catch(() => undefined)
      await Config.updateGlobalPatch({ username: previousUsername ?? null }).catch(() => undefined)
      await cleanupInstances(projA.path)
      await cleanupInstances(projB.path)
      if (sandboxDir) await cleanupInstances(sandboxDir)
      removeProjectRowsForPaths([projA.path, projB.path, ...(sandboxDir ? [sandboxDir] : [])])
    }
  }, 45000)

  test("AC-07, AC-08, AC-09, AC-11 & AD-06: OpenAPI 412, custom formatter probe, share schema honesty, todo nonblank write, and non-Git task error", async () => {
    // AC-07: experimental worktree mutation routes declare 412 WorktreeNotGitError.
    const spec = (await Server.openapi()) as {
      paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>
    }
    expect(spec.paths["/experimental/worktree"]?.post?.responses?.["412"]).toBeDefined()
    expect(spec.paths["/experimental/worktree"]?.delete?.responses?.["412"]).toBeDefined()
    expect(spec.paths["/experimental/worktree/reset"]?.post?.responses?.["412"]).toBeDefined()

    // AC-09: Config.Info.shape.share truthfully describes historical compatibility with no runtime effect.
    const shareDescription = Config.Info.shape.share.description ?? ""
    expect(shareDescription.toLowerCase()).toContain("compatibility")
    expect(shareDescription.toLowerCase()).toContain("no runtime effect")

    // AC-11: normalize valid content and report blank writes at the content field.
    const todo = { status: "in_progress", priority: "high" }
    for (const content of ["", "   "]) {
      const blank = Todo.WriteInfo.safeParse({ ...todo, content })
      expect(blank.error?.issues).toMatchObject([
        { code: "too_small", path: ["content"], message: "Todo content must not be empty" },
      ])
    }
    expect(Todo.WriteInfo.parse({ ...todo, content: "  Verify fix  " })).toEqual({
      content: "Verify fix",
      status: "in_progress",
      priority: "high",
    })

    await using dir = await tmpdir({ git: false })
    try {
      const cfgDir = path.join(dir.path, ".opencorvus")
      await fs.mkdir(cfgDir, { recursive: true })
      await fs.writeFile(
        path.join(cfgDir, "opencorvus.jsonc"),
        JSON.stringify({
          formatter: {
            "ac-missing-fmt": {
              command: ["ac-definitely-missing-formatter-exe-99182", "$FILE"],
              extensions: [".xyzac"],
            },
            "ac-real-fmt": {
              command: [process.execPath, "--version"],
              extensions: [".realac"],
            },
          },
        }),
        "utf8",
      )

      await Instance.provide({
        directory: dir.path,
        fn: async () => {
          // AC-08: Format.status probes custom executables truthfully.
          const statuses = await Format.status()
          expect(statuses.find((entry) => entry.name === "ac-missing-fmt")?.enabled).toBe(false)
          expect(statuses.find((entry) => entry.name === "ac-real-fmt")?.enabled).toBe(true)

          // AC-11: TodoStore.update rejects empty content, stores valid items, and clears on [].
          const session = await Session.create({ kind: "assistant", title: "AC-11 todo" })
          await expect(
            TodoStore.update({
              sessionID: session.id,
              todos: [{ content: "   ", status: "in_progress", priority: "medium" }],
            }),
          ).rejects.toThrow()
          const saved = await TodoStore.update({
            sessionID: session.id,
            todos: [{ content: "Ship clean todos", status: "in_progress", priority: "high" }],
          })
          expect(saved).toEqual([{ content: "Ship clean todos", status: "in_progress", priority: "high" }])
          expect(await TodoStore.update({ sessionID: session.id, todos: [] })).toEqual([])
        },
      })

      // AD-06 (backend): Non-Git task creation leads with the reason and omits raw HTTP endpoint text.
      const app = Server.App()
      const taskRes = await app.request(`/task?directory=${encodeURIComponent(dir.path)}&init-git=false`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productPillar: "work",
          request: "Test non-Git message",
          promptProfile: "base",
        }),
      })
      expect(taskRes.status).toBe(412)
      const taskBody = (await taskRes.json()) as { name: string; data: { message: string } }
      expect(taskBody.name).toBe("WorktreeNotGitError")
      expect(taskBody.data.message.startsWith("Directory is not a Git repository")).toBe(true)
      expect(taskBody.data.message.includes("POST /project/current/init-git")).toBe(false)
    } finally {
      await cleanupInstances(dir.path)
      removeProjectRowsForPaths([dir.path])
    }
  }, 30000)
})
