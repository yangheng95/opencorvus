import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { recordEngineArtifact, updateEngineArtifact } from "@/engine/artifact"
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
  withTaskArtifactPublication,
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

async function createEstablishedTask(projectPath: string, taskID = Identifier.ascending("task")): Promise<string> {
  const rootSession = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title: "TaskArtifact bootstrap recovery contract",
  })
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

        const files: { sourcePath: string; resourcePath: string; mediaType: string }[] = []
        for (let index = 0; index < 20; index++) {
          const name = `item-${String(index).padStart(2, "0")}.bin`
          const src = path.join(stageDir, name)
          // Put the two corruption sites in separate digest lanes.
          const buf = index === 2 || index === 17 ? Buffer.alloc(9 * 1024 * 1024, 0x41) : Buffer.from(`payload-${index}\n`)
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

        const authority = { projectID: Instance.project.id, projectDirectory: project.path, taskID }
        const mismatch = { ...lateRef, bytes: lateRef.bytes + 1 }
        await expect(verifyTaskArtifactRefs({ ...authority, refs: [secondRef, mismatch] }))
          .rejects.toThrow("TaskArtifactStore: artifact bytes do not match ref")
        await expect(verifyTaskArtifactRefs({ ...authority, refs: [mismatch, secondRef] }))
          .rejects.toThrow("TaskArtifactStore: artifact ref does not match its manifest")
        await expect(verifyTaskArtifactRefs({ ...authority, refs: [secondRef, { ...lateRef, bytes: -1 }] }))
          .rejects.toThrow("TaskArtifactStore: artifact bytes do not match ref")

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
          removed: [],
          failures: [{ taskID, status: "corrupt", error: {
            name: "Error",
            message: `TaskArtifact recovery found an invalid resource reference in Engine Artifact ${artifactID}@${row.catalog_revision}: ${secondRef.tree}/${secondRef.path}`,
            cause: "Error: TaskArtifactStore: artifact bytes do not match ref",
          } }],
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

test("bootstrap waits for Task creation and the Engine receipt, then rechecks the committed resources", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const scope = { taskID: Identifier.ascending("task"), projectDirectory: project.path, projectID: Instance.project.id }
    const ready = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const root = ProjectRuntimePaths.taskArtifactRoot(project.path, scope.taskID)
    const publisher = withTaskArtifactPublication([scope], async () => {
      await fs.mkdir(root, { recursive: true })
      await fs.writeFile(path.join(root, ".database-owner"), Database.Identity())
      ready.resolve()
      await release.promise
      await createEstablishedTask(project.path, scope.taskID)
    })
    await Promise.race([ready.promise, publisher])
    const duringCreation = recoverTaskArtifactsDuringBootstrap(scope)
    await Bun.sleep(80)
    release.resolve()
    await publisher
    expect(await duringCreation).toEqual({ status: "completed", removed: [] })
    expect(await fs.readFile(path.join(root, ".database-owner"), "utf8")).toBe(Database.Identity())

    const sourcePath = path.join(ProjectRuntimePaths.taskRoot(project.path, scope.taskID), "evidence.txt")
    await fs.writeFile(sourcePath, "actual evidence")
    const producer = { owner_kind: "core" as const, component_id: "test", operation_id: "publish" }
    const publish = () => publishEngineArtifactResources({
      ...scope, producer, files: [{ sourcePath, resourcePath: "file.txt", mediaType: "text/plain" }],
    })
    const prepared = Promise.withResolvers<void>()
    const commit = Promise.withResolvers<void>()
    const receipt = withTaskArtifactPublication([scope], async () => {
      const publication = await publish()
      prepared.resolve()
      await commit.promise
      const id = recordEngineArtifact({
        taskID: scope.taskID, kind: "expert_output", label: "Committed",
        payload: {
          artifact_type: "contract/batch-evidence", schema_version: 1, producer, payload: {},
          resources: publication.artifacts, observed_artifact_locators: [], source_artifact_locators: [],
        }, timeCreated: Date.now(),
      })
      updateEngineArtifact({ id, payload: {
        artifact_type: "contract/batch-evidence", schema_version: 1, producer, payload: { revision: 2 },
        resources: [], observed_artifact_locators: [], source_artifact_locators: [],
      } })
      return publication.snapshot
    })
    await Promise.race([prepared.promise, receipt])
    const recovery = recoverTaskArtifactsDuringBootstrap(scope)
    await Bun.sleep(80)
    commit.resolve()
    const original = await receipt
    expect(await recovery).toEqual({ status: "completed", removed: [] })
    const foreign = await publish()
    const foreignRoot = ProjectRuntimePaths.taskArtifactSnapshotRoot(project.path, scope.taskID, foreign.snapshot.snapshot_id)
    await fs.writeFile(path.join(foreignRoot, ".database-owner"), crypto.randomUUID())
    const legacy = await publish()
    await fs.unlink(path.join(ProjectRuntimePaths.taskArtifactSnapshotRoot(project.path, scope.taskID, legacy.snapshot.snapshot_id), ".database-owner"))
    expect(await recoverTaskArtifactsDuringBootstrap(scope)).toEqual({ status: "completed", removed: [] })
    expect((await listTaskArtifactSnapshots(scope)).map(row => row.identity.snapshot_id).sort()).toEqual(
      [original.snapshot_id, foreign.snapshot.snapshot_id, legacy.snapshot.snapshot_id].sort(),
    )
  } })
})

test("a new database at the same path preserves the other database's published Task tree", async () => {
  await using project = await memoryProject()
  const published = await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEstablishedTask(project.path)
    const sourcePath = path.join(ProjectRuntimePaths.taskRoot(project.path, taskID), "input")
    await fs.mkdir(path.dirname(sourcePath), { recursive: true })
    await fs.writeFile(sourcePath, "foreign evidence")
    const { snapshot, artifacts } = await publishEngineArtifactResources({
      projectDirectory: project.path, projectID: Instance.project.id, taskID,
      producer: { owner_kind: "core", component_id: "contract", operation_id: "publish" },
      files: [{ sourcePath, resourcePath: "input.txt", mediaType: "text/plain" }],
    })
    const root = ProjectRuntimePaths.taskArtifactSnapshotRoot(project.path, taskID, snapshot.snapshot_id)
    return { path: Database.Path(), identity: Database.Identity(), root,
      file: path.join(root, artifacts[0]!.tree, artifacts[0]!.path) }
  } })
  await resetMemoryDatabase()
  await Instance.provide({ directory: project.path, fn: async () => {
    expect(Database.Path()).toBe(published.path)
    expect(new Set([Database.Identity(), published.identity]).size).toBe(2)
    expect(await recoverTaskArtifactsDuringBootstrap({ projectID: Instance.project.id, projectDirectory: project.path }))
      .toEqual({ status: "completed", removed: [] })
    expect(await fs.readFile(path.join(published.root, ".database-owner"), "utf8")).toBe(published.identity)
    expect(await fs.readFile(published.file, "utf8")).toBe("foreign evidence")
  } })
})

test("bootstrap reports a corrupt reservation per Task and still reclaims a healthy sibling", async () => {
  await using project = await memoryProject("wave62-artifact-isolation")
  await Instance.provide({ directory: project.path, fn: async () => {
    const owner = { projectDirectory: project.path, projectID: Instance.project.id }
    async function orphan() {
      const taskID = await createEstablishedTask(project.path)
      const sourcePath = path.join(ProjectRuntimePaths.taskRoot(project.path, taskID), "report.txt")
      await fs.mkdir(path.dirname(sourcePath), { recursive: true })
      await fs.writeFile(sourcePath, "reviewed")
      const { snapshot } = await publishEngineArtifactResources({
        ...owner, taskID, producer: { owner_kind: "core", component_id: "contract", operation_id: "publish" },
        files: [{ sourcePath, resourcePath: "report.txt", mediaType: "text/plain" }],
      })
      return { taskID, root: ProjectRuntimePaths.taskArtifactSnapshotRoot(project.path, taskID, snapshot.snapshot_id) }
    }
    const damaged = await orphan()
    const healthy = await orphan()
    const sequences = ProjectRuntimePaths.taskArtifactPublicationSequenceRoot(project.path, damaged.taskID)
    await fs.writeFile(path.join(sequences, "1"), "damaged\n")
    expect(await recoverTaskArtifactsDuringBootstrap(owner)).toMatchObject({
      status: "corrupt",
      failures: [{ taskID: damaged.taskID, status: "corrupt", error: {
        message: "TaskArtifactStore: publication sequence reservation 1 is corrupt",
      } }],
      removed: [healthy.root],
    })
    await fs.writeFile(path.join(sequences, "1"), "1\n")
    expect(await recoverTaskArtifactsDuringBootstrap(owner)).toEqual({ status: "completed", removed: [damaged.root] })
  } })
}, 60000)
