import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Session } from "@/session"
import { IntentBundle } from "@/intent/bundle"
import { createIntegrityAcceptanceToolFactory } from "@/integrity/acceptance-tools"
import { buildSingleSessionIntegrityPrompt } from "@/integrity/review-prompt"
import { Database } from "@/storage/db"
import type { Tool as AITool } from "ai"
import { z } from "zod"
import { assertResolvedTaskPathInWorkspace } from "@/tool/external-directory"
import { Log } from "@/util/log"
import { architectDecisionSection } from "@/decision-log/bundle"
import { createDecisionLog } from "@/decision-log"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject } from "./fixture/memory"
import { createManagedTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { hostGit } from "@/util/git"
import { EngineService } from "@/task-api"
import { Server } from "@/server/server"
import { TaskDeleteResult } from "@/task-api/contracts"

describe("committed Task intent projection", () => {
  test("projects and recovers the canonical Project bundle for an alternate execution directory", async () => {
    const processRoot = process.env.OPENCORVUS_TEST_PROCESS_ROOT
    if (!processRoot) throw new Error("Intent projection test requires the repository test runtime")
    await using project = await memoryProject()
    await Log.init({ print: false, dev: true, level: "INFO" })
    const executionDirectory = await createManagedTemporaryDirectory(processRoot, "intent-execution-directory-")
    try {
      const initialized = await hostGit(["init"], { cwd: executionDirectory, timeoutProfile: "default" })
      if (initialized.exitCode !== 0) throw new Error(initialized.stderr.toString().trim() || "git init failed")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const taskID = Identifier.ascending("task")
          const now = Date.now()
          const head = "文".repeat(799)
          const middle = "🦉" + "段".repeat(997)
          const tail = "🦉请保留末条约束"
          const request = head + middle + tail
          const packageRevision = {
            scope: "built_in" as const,
            projectID: null,
            namespace: "builtin",
            id: "base",
            version: "2026.08.31.1",
            packageDigest: "a".repeat(64),
          }
          const rootSession = Session.prepareRootNext({
            kind: "root",
            directory: executionDirectory,
            title: "Alternate-directory intent projection",
          })
          persistEstablishedTask({
            taskID,
            rootSession,
            now,
            title: "Alternate-directory intent projection",
            request,
            productPillar: "code",
            source: "test",
            metadata: { actor: "user" },
            projectID: Instance.project.id,
            packageRevision,
            executionCapsuleBinding: await prepareTaskProcessBinding({
              mode: "native",
              taskID,
              projectID: Instance.project.id,
              rootDirectory: executionDirectory,
              packageRevisionSHA256: packageRevision.packageDigest,
              timeCreated: now,
            }),
          })

          const canonical = ProjectRuntimePaths.intentPaths(project.path, taskID).absolute
          const first = await IntentBundle.ensure(taskID)
          expect({
            projection: path.resolve(first),
            canonical: path.resolve(canonical),
            request: await fs.readFile(first, "utf8"),
            executionDirectory: path.resolve(rootSession.directory),
          }).toEqual({
            projection: path.resolve(canonical),
            canonical: path.resolve(canonical),
            request: expect.stringContaining(request),
            executionDirectory: path.resolve(executionDirectory),
          })

          const alternate = ProjectRuntimePaths.intentPaths(executionDirectory, taskID).absolute
          await fs.mkdir(path.dirname(alternate), { recursive: true })
          await fs.writeFile(alternate, "unrelated execution copy")
          expect(() => assertResolvedTaskPathInWorkspace({ taskID, candidate: first, root: rootSession.directory }))
            .toThrow("outside exact process root")
          await Log.flush()
          const entry = (await Log.read({ lines: 200 })).lines.map(line => JSON.parse(line))
            .find(record => record.service === "intent-bundle" && record.message === "intent bundle written" && record.data?.taskID === taskID)
          expect(entry?.data?.bytes).toBe((await fs.stat(first)).size)

          await fs.rm(first)
          Database.close()
          const recovered = await IntentBundle.ensure(taskID)
          expect({
            projection: path.resolve(recovered),
            request: await fs.readFile(recovered, "utf8"),
          }).toEqual({
            projection: path.resolve(canonical),
            request: expect.stringContaining(request),
          })

          const refs = { taskID, instruction: "Check scope", goalIDs: [], artifactLocators: [], attachmentRefs: [] }
          const prompt = buildSingleSessionIntegrityPrompt(refs)
          expect(prompt).toContain(head + "\n\nTask request continues in inspect_integrity_evidence with section=task_request offset=799.")
          const inspect: AITool = createIntegrityAcceptanceToolFactory(refs).materializeExact("inspect_integrity_evidence")!
          const readPage = async (offset: number) => {
            if (!(inspect.inputSchema instanceof z.ZodType)) throw new Error("Expected typed evidence input")
            const input = inspect.inputSchema.parse({ section: "task_request", offset, max_chars: 1000 })
            return inspect.execute!(input, { toolCallId: `request-${offset}`, messages: [], context: {} })
          }
          expect(await readPage(799)).toBe(`offset=799 next_offset=1798 total_chars=${request.length}\n${middle}`)
          expect(await readPage(1798)).toBe(`offset=1798 next_offset=end total_chars=${request.length}\n${tail}`)
          await expect(readPage(800)).rejects.toThrow("Invalid evidence offset 800")
          expect(await fs.readFile(alternate, "utf8")).toBe("unrelated execution copy")

          createDecisionLog(taskID).append({ phase: "architect", key: "scope", value: "Task", reason: "Keep ownership" })
          const decisions = ProjectRuntimePaths.decisionLogPaths(executionDirectory, taskID).absolute
          expect(await architectDecisionSection(rootSession.directory, taskID)).toContain(decisions)
          const sibling = path.join(path.dirname(decisions), "retained.txt")
          await fs.writeFile(sibling, "retained")
          const deleted = await EngineService.deleteSession(rootSession.id, {
            deleteTasks: true,
            projectID: Instance.project.id,
            cancellationOrigin: {
              actor: "user",
              source: "session.delete",
              surface: "api",
              requestID: `delete-${taskID}`,
              reason: "verify committed intent projection retention",
            },
          })
          expect({ deleted, retained: await fs.readFile(sibling, "utf8") }).toEqual({
            deleted: {
              ok: true,
              status: "tombstoned",
              sessionID: rootSession.id,
              sessionHistoryRetained: true,
              authorizationAuditRetained: true,
              retainedProjectMemoryEntries: 1,
              residue: [],
            },
            retained: "retained",
          })

          // A directory at the derived file path cannot authorize a recursive removal.
          await fs.mkdir(decisions)
          const retained = path.join(decisions, "unrelated.txt")
          await fs.writeFile(retained, "keep")
          const retry = () => EngineService.deleteSession(rootSession.id, { deleteTasks: true, projectID: Instance.project.id })
          await expect(retry()).rejects.toMatchObject({
            name: "TaskArtifactDeletionCommittedError",
            data: { committed: true, taskIDs: [taskID], residuePaths: [decisions] },
          })
          const replayTask = async () => {
            const response = await Server.App().request(`/task/${taskID}`, {
              method: "DELETE",
              headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" },
              body: JSON.stringify({ surface: "api", reason: "Retry Task projection cleanup" }),
            })
            expect(response.status).toBe(200)
            return TaskDeleteResult.parse(await response.json())
          }
          const commitment = {
            taskID, committed: true, disposition: "tombstoned", auditGraphRetained: true, browserPreviewEvidenceRetained: false,
          }
          expect(await replayTask()).toMatchObject({
            ...commitment, outcome: "deleted_with_residue", residuePaths: [decisions],
          })
          expect(await fs.readFile(retained, "utf8")).toBe("keep")
          await fs.rename(decisions, path.join(path.dirname(decisions), "preserved"))
          expect(await replayTask()).toEqual({ ...commitment, outcome: "deleted" })

          // Repeating the same tombstoned deletion reclaims just the two projections.
          await fs.mkdir(path.dirname(recovered), { recursive: true })
          await fs.writeFile(recovered, "stale committed projection", { flag: "wx" })
          await fs.writeFile(decisions, "stale decision projection", { flag: "wx" })
          expect(await retry()).toEqual({
            ok: true,
            status: "tombstoned",
            sessionID: rootSession.id,
            sessionHistoryRetained: true,
            authorizationAuditRetained: true,
            retainedProjectMemoryEntries: 1,
            residue: [],
          })
          await fs.mkdir(path.dirname(recovered), { recursive: true })
          for (const location of [recovered, decisions]) await fs.writeFile(location, "reclaimed", { flag: "wx" })
          expect(await Promise.all([recovered, decisions, sibling].map(file => fs.readFile(file, "utf8"))))
            .toEqual(["reclaimed", "reclaimed", "retained"])
        },
      })
    } finally {
      await removeManagedDirectoryTree(executionDirectory)
    }
  }, 30_000)
})
