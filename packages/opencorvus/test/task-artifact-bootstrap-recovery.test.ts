import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { recordEngineArtifact } from "@/engine/artifact"
import { EngineArtifactTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { recoverTaskArtifactsDuringBootstrap } from "@/task-artifact/recovery"
import {
  listTaskArtifactSnapshots,
  publishEngineArtifactResources,
  verifyTaskArtifactRef,
  verifyTaskArtifactRefs,
} from "@/task-artifact/store"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "base",
  version: "2026.08.06.1",
  packageDigest: "a".repeat(64),
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function createEstablishedTask(projectPath: string): Promise<string> {
  const rootSession = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title: "TaskArtifact bootstrap recovery contract",
  })
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  persistEstablishedTask({
    taskID,
    rootSession,
    now,
    title: "TaskArtifact bootstrap recovery contract",
    request: "Verify multi-resource streaming digest and unreferenced snapshot recovery",
    productPillar: "work",
    metadata: { actor: "user" },
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: projectPath,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  return taskID
}

describe("TaskArtifact bootstrap batch digest verification and recovery", () => {
  test("verifies multi-chunk and multi-resource snapshots in one catalog pass and reclaims unreferenced engine_resource snapshots", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEstablishedTask(project.path)
        const stageDir = path.join(ProjectRuntimePaths.taskRoot(project.path, taskID), "source-inputs")
        await fs.mkdir(stageDir, { recursive: true })

        const largePayload = Buffer.alloc(2_400_000)
        for (let i = 0; i < largePayload.length; i++) {
          largePayload[i] = (i * 31 + 17) & 0xff
        }
        const largeSource = path.join(stageDir, "checkpoint.npz")
        await fs.writeFile(largeSource, largePayload)

        const files = [
          {
            sourcePath: largeSource,
            resourcePath: "checkpoints/checkpoint.npz",
            mediaType: "application/octet-stream",
          },
        ]
        for (let index = 1; index < 20; index++) {
          const name = `item-${String(index).padStart(2, "0")}.txt`
          const src = path.join(stageDir, name)
          await fs.writeFile(src, `resource-${index}-payload\n`)
          files.push({
            sourcePath: src,
            resourcePath: `metrics/${name}`,
            mediaType: "text/plain",
          })
        }

        const producer = {
          owner_kind: "core" as const,
          component_id: "bootstrap-recovery-contract",
          operation_id: "publish-batch",
        }
        const referenced = await publishEngineArtifactResources({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          producer,
          files,
        })
        recordEngineArtifact({
          taskID,
          kind: "expert_output",
          label: "Batch resource receipt",
          payload: {
            artifact_type: "contract/batch-evidence",
            schema_version: 1,
            producer,
            payload: { count: referenced.artifacts.length },
            resources: referenced.artifacts,
            observed_artifact_locators: [],
            source_artifact_locators: [],
          },
          timeCreated: Date.now(),
        })

        const orphanSource = path.join(stageDir, "orphan.txt")
        await fs.writeFile(orphanSource, "uncommitted orphan resource\n")
        const orphan = await publishEngineArtifactResources({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          producer,
          files: [{ sourcePath: orphanSource, resourcePath: "orphan.txt", mediaType: "text/plain" }],
        })
        const orphanRoot = ProjectRuntimePaths.taskArtifactSnapshotRoot(
          project.path,
          taskID,
          orphan.snapshot.snapshot_id,
        )

        await verifyTaskArtifactRef({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          ref: referenced.artifacts[0]!,
        })
        await verifyTaskArtifactRefs({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          refs: referenced.artifacts,
        })

        const report = await recoverTaskArtifactsDuringBootstrap({
          projectID: Instance.project.id,
          projectDirectory: project.path,
        })
        expect(report).toEqual({
          status: "completed",
          removed: [orphanRoot],
        })

        const remaining = await listTaskArtifactSnapshots({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
        })
        expect(remaining.map((record) => record.identity)).toEqual([referenced.snapshot])
      },
    })
  }, 60_000)

  test("maps second-chunk byte corruption and multi-failure batches to the deterministic earliest resource error", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEstablishedTask(project.path)
        const stageDir = path.join(ProjectRuntimePaths.taskRoot(project.path, taskID), "tamper-inputs")
        await fs.mkdir(stageDir, { recursive: true })

        const files = []
        for (let index = 0; index < 20; index++) {
          const name = `item-${String(index).padStart(2, "0")}.bin`
          const src = path.join(stageDir, name)
          const buf = index === 2 ? Buffer.alloc(1_800_000, 0x41) : Buffer.from(`payload-${index}\n`)
          await fs.writeFile(src, buf)
          files.push({
            sourcePath: src,
            resourcePath: `batch/${name}`,
            mediaType: "application/octet-stream",
          })
        }

        const producer = {
          owner_kind: "core" as const,
          component_id: "bootstrap-recovery-contract",
          operation_id: "tamper-check",
        }
        const published = await publishEngineArtifactResources({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          producer,
          files,
        })
        const artifactID = recordEngineArtifact({
          taskID,
          kind: "expert_output",
          label: "Tamper target receipt",
          payload: {
            artifact_type: "contract/tamper-evidence",
            schema_version: 1,
            producer,
            payload: { count: published.artifacts.length },
            resources: published.artifacts,
            observed_artifact_locators: [],
            source_artifact_locators: [],
          },
          timeCreated: Date.now(),
        })
        const row = Database.use((db) =>
          db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, artifactID)).get(),
        )!

        const snapshotRoot = ProjectRuntimePaths.taskArtifactSnapshotRoot(
          project.path,
          taskID,
          published.snapshot.snapshot_id,
        )
        const secondRef = published.artifacts[2]!
        const lateRef = published.artifacts[17]!
        const secondChunkTarget = path.join(snapshotRoot, secondRef.tree, ...secondRef.path.split("/"))
        const lateTarget = path.join(snapshotRoot, lateRef.tree, ...lateRef.path.split("/"))

        const handle = await fs.open(secondChunkTarget, "r+")
        try {
          // Flip a single byte inside the second 1 MiB streaming digest chunk without changing file size.
          await handle.write(Buffer.from([0x42]), 0, 1, 1_572_864)
        } finally {
          await handle.close()
        }
        await fs.writeFile(lateTarget, Buffer.from("corrupted-17\n"))

        await expect(
          verifyTaskArtifactRefs({
            projectID: Instance.project.id,
            projectDirectory: project.path,
            taskID,
            refs: published.artifacts,
          }),
        ).rejects.toThrow("TaskArtifactStore: artifact bytes do not match ref")

        const report = await recoverTaskArtifactsDuringBootstrap({
          projectID: Instance.project.id,
          projectDirectory: project.path,
        })
        expect(report).toEqual({
          status: "corrupt",
          error: {
            name: "Error",
            message: `TaskArtifact recovery found an invalid resource reference in Engine Artifact ${artifactID}@${row.catalog_revision}: ${secondRef.tree}/${secondRef.path}`,
            cause: "Error: TaskArtifactStore: artifact bytes do not match ref",
          },
        })

        const snapshotsAfter = await listTaskArtifactSnapshots({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
        })
        expect(snapshotsAfter.map((record) => record.identity)).toEqual([published.snapshot])
      },
    })
  }, 60_000)
})
