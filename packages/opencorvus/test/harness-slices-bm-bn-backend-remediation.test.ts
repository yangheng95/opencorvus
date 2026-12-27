import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { $ } from "bun"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "@/project/instance"
import { Database, NotFoundError, eq } from "@/storage/db"
import { namedErrorStatus } from "@/server/error-handler"
import { RsiDomainError } from "@/rsi/contracts/genome"
import { Question } from "@/question"
import { Session } from "@/session"
import { Skill } from "@/skill/skill"
import { SkillManager } from "@/skill/manager"
import { ExpertSquadConfigurationStore } from "@/expert-squad/configuration"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { createPermissionContinuationRunner } from "@/session/permission-continuation"
import { SessionPromptState } from "@/session/prompt/state"
import { permissionMessageResult } from "./fixture/permission-message-result"
import { EngineService } from "@/task-api"
import { createContinuousGoal, readContinuousGoal } from "@/continuous-goal/store"
import { reconcileContinuousGoal } from "@/continuous-goal/controller"
import { inspectTaskRootIngressContinuation } from "@/engine/task-root-ingress-queries"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { recordTaskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { recordTaskInfrastructureErrorInTransaction } from "@/engine/persist"
import { Identifier } from "@/id/id"

async function writeMinimalSquadPackage(
  dir: string,
  input: {
    id: string
    version: string
    fieldType: "text" | "boolean"
  },
) {
  const baseRoot = path.resolve(import.meta.dir, "../src/expert-squad/builtin/base")
  await fs.cp(baseRoot, dir, { recursive: true })
  const manifestPath = path.join(dir, "expert-squad.jsonc")
  const raw = Bun.JSONC.parse(await fs.readFile(manifestPath, "utf8")) as Record<string, unknown>
  const rewriteRefs = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value
        .replaceAll(":package:base:", `:package:${input.id}:`)
        .replaceAll("base%2F", `${encodeURIComponent(input.id)}%2F`)
    }
    if (Array.isArray(value)) return value.map(rewriteRefs)
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewriteRefs(v)]))
    }
    return value
  }
  const rewritten = rewriteRefs(raw) as Record<string, unknown>
  rewritten.namespace = "local"
  rewritten.id = input.id
  rewritten.version = input.version
  rewritten.configuration = {
    fields: [
      {
        key: "mode_flag",
        label: "Mode Flag",
        type: input.fieldType,
        required: false,
      },
    ],
  }
  await fs.writeFile(manifestPath, JSON.stringify(rewritten, null, 2), "utf8")
}

describe("Slices BM–BN + BM-2 backend positive remediation contracts", () => {
  test("BM-06: RsiDomainError classifies retryable strictly by transient domain code and status", () => {
    expect(new RsiDomainError("idempotency_conflict").response().error.retryable).toBe(false)
    expect(new RsiDomainError("genome_conflict").response().error.retryable).toBe(false)
    expect(new RsiDomainError("staged_superseded").response().error.retryable).toBe(false)
    expect(new RsiDomainError("generation_not_head").response().error.retryable).toBe(false)
    expect(new RsiDomainError("revert_dependency_conflict").response().error.retryable).toBe(false)
    expect(new RsiDomainError("operation_cancelled").response().error.retryable).toBe(false)

    expect(new RsiDomainError("lease_busy").response().error.retryable).toBe(true)
    expect(new RsiDomainError("genome_budget_exhausted").response().error.retryable).toBe(true)
    expect(new RsiDomainError("provider_unavailable").response().error.retryable).toBe(true)
    expect(new RsiDomainError("timeout").response().error.retryable).toBe(true)
  })

  test("BM-05: SkillManager.install(kind=path) maps invalid UTF-8 and bad frontmatter to declared 400 errors", async () => {
    await using tmp = await tmpdir({ git: true })
    const badUtf8Dir = path.join(tmp.path, "bad-utf8-skill")
    await fs.mkdir(badUtf8Dir, { recursive: true })
    await fs.writeFile(path.join(badUtf8Dir, "SKILL.md"), Buffer.from([0xff, 0xfe, 0x00, 0x41]))

    const badYamlDir = path.join(tmp.path, "bad-yaml-skill")
    await fs.mkdir(badYamlDir, { recursive: true })
    await fs.writeFile(path.join(badYamlDir, "SKILL.md"), "---\nname: [unterminated\n---\nbody\n", "utf8")

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        let utf8Err: unknown
        try {
          await SkillManager.install({ kind: "path", value: badUtf8Dir })
        } catch (error) {
          utf8Err = error
        }
        expect(SkillManager.ImportError.isInstance(utf8Err)).toBe(true)
        if (SkillManager.ImportError.isInstance(utf8Err)) {
          expect(utf8Err.data.reason).toBe("invalid_utf8")
          expect(namedErrorStatus(utf8Err)).toBe(400)
        }

        let yamlErr: unknown
        try {
          await SkillManager.install({ kind: "path", value: badYamlDir })
        } catch (error) {
          yamlErr = error
        }
        expect(Skill.InvalidError.isInstance(yamlErr)).toBe(true)
        if (Skill.InvalidError.isInstance(yamlErr)) {
          expect(namedErrorStatus(yamlErr)).toBe(400)
        }
      },
    })
  })

  test("BM2-03: Question reply/reject replays identically as 200 and rejects conflicting terminal replays as 409", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Question idempotency" })

        const askPromise = Question.ask({
          sessionID: session.id,
          questions: [
            {
              question: "Pick a target",
              header: "Target",
              options: [
                { label: "Alpha", description: "First", value: "alpha" },
                { label: "Beta", description: "Second", value: "beta" },
              ],
            },
          ],
        })
        const [first] = await Question.list()
        expect(first).toBeDefined()

        await Question.reply({ requestID: first!.id, answers: [["alpha"]] })
        expect(await askPromise).toEqual([["alpha"]])

        // Identical replay is idempotent (resolves cleanly)
        await expect(Question.reply({ requestID: first!.id, answers: [["alpha"]] })).resolves.toBeUndefined()

        // Different answer or reject against replied question throws 409 AlreadyResolvedError
        let diffErr: unknown
        try {
          await Question.reply({ requestID: first!.id, answers: [["beta"]] })
        } catch (error) {
          diffErr = error
        }
        expect(Question.AlreadyResolvedError.isInstance(diffErr)).toBe(true)
        if (Question.AlreadyResolvedError.isInstance(diffErr)) {
          expect(diffErr.data.resolution).toBe("replied")
          expect(namedErrorStatus(diffErr)).toBe(409)
        }

        let rejectAfterReplyErr: unknown
        try {
          await Question.reject(first!.id)
        } catch (error) {
          rejectAfterReplyErr = error
        }
        expect(Question.AlreadyResolvedError.isInstance(rejectAfterReplyErr)).toBe(true)
        if (Question.AlreadyResolvedError.isInstance(rejectAfterReplyErr)) {
          expect(rejectAfterReplyErr.data.resolution).toBe("replied")
          expect(namedErrorStatus(rejectAfterReplyErr)).toBe(409)
        }

        // Reject idempotency + conflicting reply -> 409
        const askPromise2 = Question.ask({
          sessionID: session.id,
          questions: [
            {
              question: "Proceed?",
              header: "Confirm",
              options: [{ label: "Yes", description: "Continue", value: "yes" }],
            },
          ],
        })
        const [second] = await Question.list()
        expect(second).toBeDefined()
        await Question.reject(second!.id)
        await expect(askPromise2).rejects.toBeInstanceOf(Question.RejectedError)

        await expect(Question.reject(second!.id)).resolves.toBeUndefined()

        let replyAfterRejectErr: unknown
        try {
          await Question.reply({ requestID: second!.id, answers: [["yes"]] })
        } catch (error) {
          replyAfterRejectErr = error
        }
        expect(Question.AlreadyResolvedError.isInstance(replyAfterRejectErr)).toBe(true)
        if (Question.AlreadyResolvedError.isInstance(replyAfterRejectErr)) {
          expect(replyAfterRejectErr.data.resolution).toBe("rejected")
          expect(namedErrorStatus(replyAfterRejectErr)).toBe(409)
        }

        // Unknown ID remains 404 NotFoundError
        await expect(Question.reject("que_nonexistent00000000000000")).rejects.toBeInstanceOf(NotFoundError)
      },
    })
  })

  test("BM-02: Expert Squad package upgrade rejects incompatible stored configuration and preserves prior install", async () => {
    await using tmp = await tmpdir({ git: true })
    const squadID = `bm02-upgrade-${Date.now().toString(36)}`
    const v1Dir = path.join(tmp.path, "pkg-v1")
    const v2BadDir = path.join(tmp.path, "pkg-v2-bad")
    const v2OkDir = path.join(tmp.path, "pkg-v2-ok")
    await writeMinimalSquadPackage(v1Dir, { id: squadID, version: "2026.12.28.1", fieldType: "text" })
    await writeMinimalSquadPackage(v2BadDir, { id: squadID, version: "2026.12.28.2", fieldType: "boolean" })
    await writeMinimalSquadPackage(v2OkDir, { id: squadID, version: "2026.12.28.3", fieldType: "text" })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const installed = await ExpertSquadPackageManager.importDirectory({
          projectDirectory: tmp.path,
          sourceDirectory: v1Dir,
          installationScope: "project",
        })
        expect(installed.operation).toBe("installed")

        const identity = {
          installationScope: "project" as const,
          projectID: Instance.project.id,
          namespace: "local",
          id: squadID,
        }
        const textSchema = {
          fields: [{ key: "mode_flag", label: "Mode Flag", type: "text" as const, required: false }],
        }
        const boolSchema = {
          fields: [{ key: "mode_flag", label: "Mode Flag", type: "boolean" as const, required: false }],
        }
        await ExpertSquadConfigurationStore.update({
          identity,
          configuration: textSchema,
          updates: { mode_flag: "中文配置" },
        })

        // Incompatible upgrade (string stored vs new boolean schema) is rejected atomically
        await expect(
          ExpertSquadPackageManager.importDirectory({
            projectDirectory: tmp.path,
            sourceDirectory: v2BadDir,
            installationScope: "project",
            expectedCurrentPackageDigest: installed.after.packageDigest,
          }),
        ).rejects.toThrow(/mode_flag/)

        // Inspect/values also refuse to treat mismatched types as configured or pass them through
        const mismatchInspect = await ExpertSquadConfigurationStore.inspect({ identity, configuration: boolSchema })
        expect(mismatchInspect.fields[0]?.configured).toBe(false)
        expect(mismatchInspect.fields[0]?.value).toBeUndefined()
        expect(await ExpertSquadConfigurationStore.values({ identity, configuration: boolSchema })).toEqual({})

        // Original stored text value remains intact for original v1 schema and compatible v2.0.1 upgrade succeeds
        const replaced = await ExpertSquadPackageManager.importDirectory({
          projectDirectory: tmp.path,
          sourceDirectory: v2OkDir,
          installationScope: "project",
          expectedCurrentPackageDigest: installed.after.packageDigest,
        })
        expect(replaced.operation).toBe("replaced")
        const afterInspect = await ExpertSquadConfigurationStore.inspect({ identity, configuration: textSchema })
        expect(afterInspect.fields[0]?.configured).toBe(true)
        expect(afterInspect.fields[0]?.value).toBe("中文配置")

        await ExpertSquadConfigurationStore.remove(identity)
      },
    })
  })

  test("BM-01: Exhausted Task root ingress blocks active Continuous Goal durably across reconciliation", async () => {
    const previousMode = process.env.OPENCORVUS_TASK_PROCESS_MODE
    process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
    try {
      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const taskID = await EngineService.createTask(
            {
              requestID: `bm01-task-${Identifier.ascending("artifact")}`,
              title: "BM-01 exhausted ingress goal",
              request: "Initial task request",
              directory: tmp.path,
              productPillar: "code",
              promptProfile: "base",
            },
            { actor: "user" },
          )
          const goalView = createContinuousGoal(
            { kind: "task", id: taskID },
            {
              requestID: `bm01-goal-${Identifier.ascending("artifact")}`,
              objective: "Keep progressing until task completes",
            },
            "operator",
          )
          const owner = {
            kind: "task" as const,
            id: taskID,
            projectID: goalView.projectID,
            sessionID: goalView.sessionID,
            directory: goalView.directory,
          }

          const ingressRow = Database.use((db) =>
            db
              .select()
              .from(EngineTaskRootIngressTable)
              .where(eq(EngineTaskRootIngressTable.task_id, taskID))
              .get(),
          )
          expect(ingressRow).toBeDefined()
          Database.immediateTransaction((db) => {
            const now = Date.now()
            const gateID = Identifier.ascending("artifact")
            recordTaskInfrastructureErrorInTransaction(db, {
              id: gateID,
              taskID,
              component: "task-control",
              operation: "surface-operator-gated-ingress",
              reason: "Missing model configuration exhausted root ingress",
              context: { ingressID: ingressRow!.id, state: "exhausted", gateReason: "runtime_error" },
              now,
            })
            recordTaskRootIngressDispositionInTransaction(db, {
              taskID,
              ingressID: ingressRow!.id,
              executionEpoch: ingressRow!.execution_epoch,
              disposition: "exhausted",
              evidenceIDs: [gateID],
              now,
            })
          })

          const inspection = inspectTaskRootIngressContinuation(taskID)
          expect(inspection.status).toBe("blocked")
          if (inspection.status === "blocked") {
            expect(inspection.ingressID).toBe(ingressRow!.id)
            expect(inspection.reason).toStartWith("task_root_ingress_exhausted:")
          }

          const outcome = await reconcileContinuousGoal(owner)
          expect(outcome).toBe("blocked")

          const persisted = readContinuousGoal(owner)
          expect(persisted?.status).toBe("blocked")
          expect(persisted?.reason).toStartWith("task_root_ingress_exhausted:")
        },
      })
    } finally {
      if (previousMode === undefined) delete process.env.OPENCORVUS_TASK_PROCESS_MODE
      else process.env.OPENCORVUS_TASK_PROCESS_MODE = previousMode
    }
  })

  test("BM2-02: Cold permission continuation with backgroundLoop settles tool and returns before resumed LLM loop finishes", async () => {
    await using tmp = await tmpdir({ git: true })
    await using outside = await tmpdir()
    const outsideFile = path.join(outside.path, "external-read.txt")
    await fs.writeFile(outsideFile, "permission continuation background handoff proof\n", "utf8")

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const first = await permissionMessageResult(outsideFile)

        let loopCalled = false
        let markLoopStarted!: () => void
        const loopStartGate = new Promise<void>((resolve) => {
          markLoopStarted = resolve
        })
        let releaseLoop!: () => void
        const loopGate = new Promise<void>((resolve) => {
          releaseLoop = resolve
        })

        const runner = createPermissionContinuationRunner({
          resolveOccurrenceHarnessGrants: async () => ({}) as never,
          resolveTools: async () => ({}),
          structuredOutputReservation: () => undefined,
          prepareProjectedPermissionRuntime: async () => ({}),
          resumeLoop: async () => {
            loopCalled = true
            markLoopStarted()
            await loopGate
            return undefined
          },
        })

        // Runner with backgroundLoop: true returns immediately while resumeLoop is still blocked on loopGate
        const outcome = await runner(first.request, { backgroundLoop: true })
        expect(outcome).toBe("resumed")
        await loopStartGate
        expect(loopCalled).toBe(true)

        // Release the background loop and verify SessionPromptState settles cleanly
        releaseLoop()
        await new Promise((resolve) => setTimeout(resolve, 25))
        expect(SessionPromptState.hasOwnedPromptInAnyDirectory(first.session.id)).toBe(false)
      },
    })
  })

  test("BM2-04: Worktree-isolated fork records base HEAD commit and uncommitted source dirty state", async () => {
    await using tmp = await tmpdir({ git: true })
    await fs.writeFile(path.join(tmp.path, "README.md"), "# Base\n", "utf8")
    await $`git add README.md`.cwd(tmp.path).quiet()
    await $`git commit -m "initial commit"`.cwd(tmp.path).quiet()
    const headSha = (await $`git rev-parse HEAD`.cwd(tmp.path).text()).trim()

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Worktree fork provenance" })

        const cleanFork = await Session.fork({ sessionID: source.id, isolation: "worktree" })
        const cleanLineage = Session.forkLineage(cleanFork.metadata)
        expect(cleanLineage?.isolation).toBe("worktree")
        expect(cleanLineage?.worktreeBaseCommit).toBe(headSha)
        expect(cleanLineage?.worktreeSourceDirty).toBe(false)

        await fs.writeFile(path.join(tmp.path, "UNCOMMITTED.txt"), "local draft\n", "utf8")
        const dirtyFork = await Session.fork({ sessionID: source.id, isolation: "worktree" })
        const dirtyLineage = Session.forkLineage(dirtyFork.metadata)
        expect(dirtyLineage?.isolation).toBe("worktree")
        expect(dirtyLineage?.worktreeBaseCommit).toBe(headSha)
        expect(dirtyLineage?.worktreeSourceDirty).toBe(true)
      },
    })
  })
})
