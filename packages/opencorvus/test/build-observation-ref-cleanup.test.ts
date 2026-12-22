import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { hostGit } from "@/util/git"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { buildObservationRefName, deleteBuildObservationRefs } from "@/engine/build-observation-ref"
import {
  beginBuildObservationCleanup,
  buildObservationCleanupRowsForTask,
  resolveBuildObservationGitDir,
  settleBuildObservationCleanup,
} from "@/engine/build-observation-cleanup"
import { pinBuildObservationTree } from "@/build/agent"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { persistEstablishedTask } from "./fixture/engine-task"

afterEach(async () => {
  await resetMemoryDatabase()
})

describe("build-observation ref cleanup", () => {
  test("reports cleanup failure when the owning repository is already absent", async () => {
    const missingRepository = path.join(os.tmpdir(), `opencorvus-missing-repository-${randomUUID()}`)
    await expect(
      deleteBuildObservationRefs({
        worktreeDir: missingRepository,
        observationIDs: ["art_missing_repository_cleanup"],
      }),
    ).rejects.toThrow()
  })

  test("pins LF files under core.autocrlf=true and settles multi-ref and zero-ref cleanups cleanly", async () => {
    await using project = await memoryProject("build-observation-cleanup-batch")
    const cfg = await hostGit(["config", "core.autocrlf", "true"], { cwd: project.path, timeoutProfile: "fast" })
    expect(cfg.exitCode).toBe(0)

    await Instance.provideProjectIdentity({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = Session.prepareRootNext({ kind: "root", directory: project.path, title: "Build cleanup batch" })
        const now = Date.now()
        const packageRevision = {
          scope: "built_in" as const,
          projectID: null,
          namespace: "builtin",
          id: "base",
          version: "2026.08.31.1",
          packageDigest: "d".repeat(64),
        }
        persistEstablishedTask({
          taskID,
          rootSession: root,
          now,
          title: "Build cleanup batch",
          request: "Verify build observation snapshot and batch ref cleanup",
          source: "test",
          productPillar: "code",
          metadata: { actor: "user" },
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: project.path,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })

        const gitDir = await resolveBuildObservationGitDir(project.path)

        // 1. Multi-ref cleanup after pinning LF files under core.autocrlf=true
        const observationWithRefs = Identifier.ascending("artifact")
        const begunWithRefs = beginBuildObservationCleanup({
          observationID: observationWithRefs,
          taskID,
          gitDir,
        })
        expect(begunWithRefs.activation).toBeDefined()

        await fs.writeFile(path.join(project.path, "trace.jsonl"), '{"step":1}\n{"step":2}\n', "utf8")
        const baseTree = await pinBuildObservationTree({
          worktreeDir: project.path,
          refName: buildObservationRefName(observationWithRefs, "base"),
        })
        expect(baseTree).toMatch(/^[0-9a-f]{40,64}$/)

        await fs.writeFile(path.join(project.path, "trace.jsonl"), '{"step":1}\n{"step":2}\n{"step":3}\n', "utf8")
        const headTree = await pinBuildObservationTree({
          worktreeDir: project.path,
          refName: buildObservationRefName(observationWithRefs, "head"),
        })
        expect(headTree).toMatch(/^[0-9a-f]{40,64}$/)

        await settleBuildObservationCleanup({
          observationID: observationWithRefs,
          activation: begunWithRefs.activation,
        })

        const remaining = await hostGit(
          [
            `--git-dir=${gitDir}`,
            "for-each-ref",
            "--format=%(refname)",
            `refs/opencorvus/build-observations/${observationWithRefs}/`,
          ],
          { cwd: project.path, timeoutProfile: "default" },
        )
        expect(remaining.exitCode).toBe(0)
        expect(remaining.text().trim()).toBe("")

        // 2. Zero-ref cleanup settles directly to complete
        const observationWithoutRefs = Identifier.ascending("artifact")
        const begunWithoutRefs = beginBuildObservationCleanup({
          observationID: observationWithoutRefs,
          taskID,
          gitDir,
        })
        expect(begunWithoutRefs.activation).toBeDefined()
        await settleBuildObservationCleanup({
          observationID: observationWithoutRefs,
          activation: begunWithoutRefs.activation,
        })

        const rows = buildObservationCleanupRowsForTask(taskID)
        expect(rows.find((row) => row.observation_id === observationWithRefs)?.status).toBe("complete")
        expect(rows.find((row) => row.observation_id === observationWithoutRefs)?.status).toBe("complete")
      },
    })
  })
})
