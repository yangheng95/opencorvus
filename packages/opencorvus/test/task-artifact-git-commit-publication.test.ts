import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { persistEstablishedTask as persistTask, settleEstablishedTaskIdle } from "./fixture/engine-task"
import { acceptTaskRootIngressInTransaction } from "../src/engine/task-root-fact-store"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import { Session } from "../src/session"
import {
  assertMergedPrimaryCommitToolAuthorityFromFacts,
  resolveArtifactSnapshotReadAuthorityFromFacts,
} from "../src/build/merge-back-publication-authority"
import type { SessionRuntimeContract } from "../src/session/runtime-contract"
import {
  TaskArtifactGitCommitUnavailableError,
  createTaskArtifactStoreExecution,
  listTaskArtifactSnapshots,
  publishEngineArtifactResources,
  publishTaskArtifactGitCommitSubtree,
  publishTaskArtifactProjectFiles,
  readTaskArtifactRef,
} from "../src/task-artifact/store"
import { createToolExecutionSurface } from "../src/tool/execution-surface"
import type { TaskToolExecutionScope } from "../src/tool/task-tool-execution-scope"
import { hostGit } from "../src/util/git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { ArtifactSnapshotTool, createArtifactSnapshotAiTool } from "../src/tool/artifact-catalog"
import { requireTask } from "../src/engine/store"
import { Database } from "../src/storage/db"
import { asSchema } from "ai"
import { bindRuntimeToolFactory, createRuntimeToolOwner } from "../src/session/runtime-tool-owner"
import { withWideFileIdentityMismatch } from "./fixture/wide-file-identity"

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "base",
  version: "2026.08.06.1",
  packageDigest: "a".repeat(64),
}

afterAll(async () => {
  await resetMemoryDatabase()
})

async function git(directory: string, args: string[]) {
  const result = await hostGit(args, { cwd: directory, timeoutProfile: "default" })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim())
  return result.stdout.toString().trim()
}

async function watchDirectory(directory: string) {
  const process = Bun.spawn(["node", path.join(import.meta.dir, "fixture/directory-watcher.mjs"), directory], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  })
  const reader = process.stdout.getReader()
  const ready = async () => expect(new TextDecoder().decode((await reader.read()).value)).toBe("ready\n")
  await ready()
  return {
    async synchronize() {
      process.stdin.write("scan\n")
      await ready()
    },
    async [Symbol.asyncDispose]() {
      reader.releaseLock()
      process.stdin.end()
      expect(await process.exited).toBe(0)
    },
  }
}

/**
 * Establish a projected-scheduler snapshot execution over one input file.
 *
 * A continued occurrence starts after the prior ingress settled on the same Task.
 */
async function establishProjectedSchedulerSnapshot(input: {
  projectPath: string
  file: string
  contents: string
  continued?: boolean
}) {
  await fs.mkdir(path.dirname(path.join(input.projectPath, input.file)), { recursive: true })
  await fs.writeFile(path.join(input.projectPath, input.file), input.contents)

  const rootSession = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title: "Scheduler snapshot contract",
  })
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  persistTask({
    taskID,
    rootSession: rootSession,
    now,
    title: "Scheduler snapshot contract",
    request: "Freeze exact current-project Task inputs before dispatch",
    productPillar: "work",
    metadata: { actor: "user" },
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: input.projectPath,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  if (input.continued) {
    settleEstablishedTaskIdle(taskID, now + 1)
    Database.immediateTransaction((db) => {
      acceptTaskRootIngressInTransaction(db, {
        taskID,
        executionEpoch: 1,
        source: "inline",
        sourceID: "continued-artifact-publication",
        inlinePayload: { purpose: "Publish the current file from the continued occurrence" },
        semanticTurnLimit: 1,
        activationLimit: 1,
        now: now + 5,
      })
    })
  }
  const messageID = Identifier.ascending("message")
  const partID = Identifier.ascending("part")
  const callID = Identifier.ascending("tool")
  await Session.updateMessage({
    id: messageID,
    sessionID: rootSession.id,
    role: "assistant",
    author: "orchestrator",
    time: { created: now + 10 },
    parentID: Identifier.ascending("message"),
    modelID: "test",
    providerID: "test",
    agent: "orchestrator",
    path: { cwd: input.projectPath, root: input.projectPath },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  })
  await Session.updatePart({
    id: partID,
    sessionID: rootSession.id,
    messageID,
    type: "tool",
    callID,
    tool: "artifact_snapshot",
    state: {
      status: "running",
      input: { files: [{ path: input.file, media_type: "text/markdown" }] },
      time: { start: now + 20 },
    },
  })
  const scope: TaskToolExecutionScope = Object.freeze({
    packageToolRef: null,
    kind: "task",
    projectID: Instance.project.id,
    projectDirectory: input.projectPath,
    taskID,
    taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(input.projectPath, taskID),
    sessionID: rootSession.id,
    messageID,
    toolCallID: callID,
    toolPartID: partID,
    executionSurface: createToolExecutionSurface({ toolIDs: ["artifact_snapshot"], permission: [] }),
    owner: Object.freeze({
      kind: "projected-scheduler",
      expertSquadID: "base",
      packageRevision,
      agentID: "orchestrator",
      projectionHash: "d".repeat(64),
    }),
  })
  const contract = {
    identity: {
      identityKind: "projected-scheduler",
      sessionID: rootSession.id,
      taskID,
      agentID: "orchestrator",
    },
    resources: { tools: createRuntimeToolOwner({ leaves: [] }) },
  } as unknown as SessionRuntimeContract
  const source = resolveArtifactSnapshotReadAuthorityFromFacts({
    scope,
    contract,
    messages: await Session.messages({ sessionID: rootSession.id }),
  })
  return { scope, source, taskID }
}

describe("Task Artifact immutable Git commit publication", () => {
  test("publishes repeated Engine resource snapshots and reads their exact bytes", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { scope, taskID } = await establishProjectedSchedulerSnapshot({
          projectPath: project.path,
          file: "publication-input.txt",
          contents: "resource publication authority",
        })
        const sourcePath = path.join(scope.taskRuntimeDirectory, "capture-source.bin")
        await fs.mkdir(path.dirname(sourcePath), { recursive: true })
        const bytes = Buffer.alloc(303115, 0x6b)
        await fs.writeFile(sourcePath, bytes)
        await using watcher = await watchDirectory(project.path)
        const publications = await Promise.all(
          Array.from({ length: 12 }, async (_, index) => {
            const publication = await publishEngineArtifactResources({
              projectID: scope.projectID,
              projectDirectory: project.path,
              taskID,
              producer: { owner_kind: "core", component_id: "publication-contract", operation_id: `capture-${index}` },
              files: [
                {
                  sourcePath,
                  resourcePath: "0001-desktop-989dbe413f611429.bin",
                  mediaType: "application/octet-stream",
                },
              ],
            })
            expect(Buffer.from(await readTaskArtifactRef({ ...scope, ref: publication.artifacts[0]! }))).toEqual(bytes)
            return publication
          }),
        )
        publications.sort((left, right) => left.manifest.publication_sequence - right.manifest.publication_sequence)
        expect(publications.map((publication) => publication.manifest.publication_sequence)).toEqual(
          Array.from({ length: 12 }, (_, index) => index + 1),
        )
        const unfinished = ProjectRuntimePaths.taskArtifactSnapshotRoot(project.path, taskID, crypto.randomUUID())
        await fs.mkdir(path.join(unfinished, "resources"), { recursive: true })
        await fs.writeFile(path.join(unfinished, "resources", "prepared.bin"), bytes)
        expect((await listTaskArtifactSnapshots(scope)).map((record) => record.identity)).toEqual(
          publications.map((publication) => publication.snapshot),
        )
      },
    })
  }, 60_000)

  test("publishes watched nested Task stages, reuses committed identity and recovers an unfinished idempotent target", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { scope } = await establishProjectedSchedulerSnapshot({
          projectPath: project.path,
          file: "authority.txt",
          contents: "projected publication",
        })
        await using watcher = await watchDirectory(project.path)
        const execution = createTaskArtifactStoreExecution(scope)
        try {
          const bytes = Buffer.from("exact nested watched resource")
          const publish = async (kind: "catalog" | "engine_resource" = "catalog") => {
            const stage = await execution.stage({ trees: ["resources"] })
            const resource = path.join(stage.treeDirectories.resources!, "nested/result.txt")
            await fs.mkdir(path.dirname(resource), { recursive: true })
            await fs.writeFile(resource, bytes)
            await watcher.synchronize()
            return execution.publish(stage, {
              snapshot_kind: kind,
              idempotent: true,
              files: [{ tree: "resources", path: "nested/result.txt", media_type: "text/plain" }],
            })
          }
          const first = await publish()
          const repeated = await publish()
          expect(repeated.snapshot).toEqual(first.snapshot)
          expect(Buffer.from(await readTaskArtifactRef({ ...scope, ref: first.artifacts[0]! }))).toEqual(bytes)
          const engineResource = await publish("engine_resource")
          const repeatedResource = await publish("engine_resource")
          expect(repeatedResource.snapshot).toEqual(engineResource.snapshot)
          expect(repeatedResource.manifest.snapshot_kind).toBe("engine_resource")
          expect(new Set([first.snapshot.snapshot_id, engineResource.snapshot.snapshot_id]).size).toBe(2)
          expect(Buffer.from(await readTaskArtifactRef({ ...scope, ref: repeatedResource.artifacts[0]! }))).toEqual(bytes)
          const destination = ProjectRuntimePaths.taskArtifactSnapshotRoot(
            project.path,
            scope.taskID,
            first.snapshot.snapshot_id,
          )
          // Model the exact on-disk state before the manifest-last commit.
          await fs.unlink(path.join(destination, "manifest.json"))
          const recovered = await publish()
          expect(recovered.snapshot.snapshot_id).toBe(first.snapshot.snapshot_id)
          expect(recovered.manifest.publication_sequence).toBe(engineResource.manifest.publication_sequence + 1)
          expect(Buffer.from(await readTaskArtifactRef({ ...scope, ref: recovered.artifacts[0]! }))).toEqual(bytes)
          expect((await listTaskArtifactSnapshots(scope)).map((record) => record.identity)).toEqual([
            engineResource.snapshot,
            recovered.snapshot,
          ])
          const resourceDestination = ProjectRuntimePaths.taskArtifactSnapshotRoot(
            project.path, scope.taskID, engineResource.snapshot.snapshot_id,
          )
          await fs.unlink(path.join(resourceDestination, "manifest.json"))
          const recoveredResource = await publish("engine_resource")
          expect(recoveredResource.snapshot.snapshot_id).toBe(engineResource.snapshot.snapshot_id)
          expect(recoveredResource.manifest.snapshot_kind).toBe("engine_resource")
          expect(recoveredResource.manifest.publication_sequence).toBe(recovered.manifest.publication_sequence + 1)
          expect(Buffer.from(await readTaskArtifactRef({ ...scope, ref: recoveredResource.artifacts[0]! }))).toEqual(bytes)
        } finally {
          await execution.close()
        }
      },
    })
  }, 60_000)

  test("projects snapshot inputs from the frozen current-project or managed-Build authority", async () => {
    const current = await ArtifactSnapshotTool.init({ artifactSnapshotSource: "current_task_project" })
    expect(current.description).toContain("take a fresh snapshot of the final reviewed set")
    expect(createArtifactSnapshotAiTool("snapshot-description").description).toBe(current.description)
    const managed = await ArtifactSnapshotTool.init({ artifactSnapshotSource: "merged_primary_commit" })
    const currentSchema = asSchema(current.parameters as never).jsonSchema as { properties: Record<string, unknown>; required?: string[] }
    const managedSchema = asSchema(managed.parameters as never).jsonSchema as { properties: Record<string, unknown>; required?: string[] }
    const files = [{ path: "artifacts/result.md", media_type: "text/markdown" }]

    expect({
      currentProperties: Object.keys(currentSchema.properties).sort(),
      currentRequired: currentSchema.required,
      currentInput: current.parameters.parse({ files }),
      managedProperties: Object.keys(managedSchema.properties).sort(),
      managedRequired: managedSchema.required,
      managedInput: managed.parameters.parse({ source_commit: "d".repeat(40), files }),
    }).toEqual({
      currentProperties: ["files"],
      currentRequired: ["files"],
      currentInput: { files },
      managedProperties: ["files", "source_commit"],
      managedRequired: ["source_commit", "files"],
      managedInput: { source_commit: "d".repeat(40), files },
    })
  })

  test("publishes exact current-project input bytes from a projected Task scheduler", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const file = "case/input.md"
        const expected = "# Frozen scheduler input\n\nExact Case bytes.\n"
        const { scope, source, taskID } = await establishProjectedSchedulerSnapshot({
          projectPath: project.path,
          file,
          contents: expected,
        })
        const publication = await publishTaskArtifactProjectFiles({
          scope,
          source,
          files: [{ path: file, mediaType: "text/markdown" }],
        })
        const published = Buffer.from(
          await readTaskArtifactRef({
            projectID: Instance.project.id,
            projectDirectory: project.path,
            taskID,
            ref: publication.artifacts[0]!,
          }),
        ).toString("utf8")

        expect({
          source,
          published,
          path: publication.artifacts[0]!.path,
          producer: publication.manifest.producer,
        }).toEqual({
          source: { kind: "current_task_project" },
          published: expected,
          path: file,
          producer: expect.objectContaining({
            owner_kind: "projected-scheduler",
            agent_id: "orchestrator",
          }),
        })
        const manifestPath = path.join(
          ProjectRuntimePaths.taskArtifactSnapshotRoot(project.path, taskID, publication.manifest.snapshot_id),
          "manifest.json",
        )
        await withWideFileIdentityMismatch(manifestPath, async () => {
          await expect(
            readTaskArtifactRef({
              projectID: Instance.project.id,
              projectDirectory: project.path,
              taskID,
              ref: publication.artifacts[0]!,
            }),
          ).rejects.toThrow("TaskArtifactStore manifest: opened file identity does not match its path")
        })
      },
    })
  })

  test("publishes for a continued occurrence whose previous execution already completed", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const file = "case/continued.md"
        const expected = "# Continued occurrence\n\nExact bytes after completion.\n"
        const { scope, source, taskID } = await establishProjectedSchedulerSnapshot({
          projectPath: project.path,
          file,
          contents: expected,
          continued: true,
        })
        const publication = await publishTaskArtifactProjectFiles({
          scope,
          source,
          files: [{ path: file, mediaType: "text/markdown" }],
        })
        const published = Buffer.from(
          await readTaskArtifactRef({
            projectID: Instance.project.id,
            projectDirectory: project.path,
            taskID,
            ref: publication.artifacts[0]!,
          }),
        ).toString("utf8")

        // The physical scope stays the only publication boundary: a project
        // root that moved under the execution still refuses, while a terminal
        // lifecycle word no longer decides anything.
        const movedRoot = await (async () => {
          try {
            await publishTaskArtifactProjectFiles({
              scope: { ...scope, projectDirectory: path.join(project.path, "moved") },
              source,
              files: [{ path: file, mediaType: "text/markdown" }],
            })
            return "accepted"
          } catch (error) {
            return error instanceof Error ? error.message : String(error)
          }
        })()

        expect({
          activityStatus: requireTask(taskID).activity_status,
          published,
          path: publication.artifacts[0]!.path,
          movedRoot,
        }).toEqual({
          activityStatus: "running",
          published: expected,
          path: file,
          movedRoot: "TaskArtifactStore: Task project root changed",
        })
      },
    })
  })

  test("publishes the exact merge_back commit bytes after the primary worktree advances", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const file = "artifacts/最终 report.md"
        const absolute = path.join(project.path, ...file.split("/"))
        await fs.mkdir(path.dirname(absolute), { recursive: true })
        await fs.writeFile(absolute, "# Exact merged report\n\nVersion one.\n")
        const packageRoot = "candidate/acme/sample"
        const packageReadme = `${packageRoot}/README.md`
        const packageManifest = `${packageRoot}/expert-squad.jsonc`
        await fs.mkdir(path.dirname(path.join(project.path, packageReadme)), { recursive: true })
        await fs.writeFile(path.join(project.path, packageReadme), "# Candidate package\n")
        await fs.writeFile(path.join(project.path, packageManifest), '{"schema_version":1}\n')
        await git(project.path, ["add", "--", file, packageRoot])
        await git(project.path, ["commit", "-m", "publish exact report version"])
        const sourceCommit = await git(project.path, ["rev-parse", "HEAD"])

        await fs.writeFile(absolute, "# Later primary report\n\nVersion two.\n")
        await git(project.path, ["add", "--", file])
        await git(project.path, ["commit", "-m", "advance primary report version"])
        const currentPrimary = await fs.readFile(absolute, "utf8")

        const rootSession = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Commit publication contract",
        })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        persistTask({
          taskID,
          rootSession: rootSession,
          now,
          title: "Commit publication contract",
          request: "Publish exact immutable merge result bytes",
          productPillar: "work",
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
        const workerSession = await Session.createNext({
          kind: "build",
          parentID: rootSession.id,
          directory: project.path,
          title: "Commit publication worker",
        })
        const assistantMessageID = Identifier.ascending("message")
        const mergePartID = Identifier.ascending("part")
        const snapshotPartID = Identifier.ascending("part")
        const mergeStarted = now + 10
        const snapshotStarted = now + 30
        await Session.updateMessage({
          id: assistantMessageID,
          sessionID: workerSession.id,
          role: "assistant",
          author: "base-developer",
          time: { created: mergeStarted },
          parentID: Identifier.ascending("message"),
          modelID: "test",
          providerID: "test",
          agent: "base-developer",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({
          id: mergePartID,
          sessionID: workerSession.id,
          messageID: assistantMessageID,
          type: "tool",
          callID: Identifier.ascending("tool"),
          tool: "merge_back",
          state: {
            status: "completed",
            input: {},
            output: JSON.stringify({
              status: "merged",
              primary_head: sourceCommit,
              primary_branch: "main",
            }),
            title: "Merged",
            metadata: {},
            time: { start: mergeStarted, end: mergeStarted + 10 },
          },
        })
        await Session.updatePart({
          id: snapshotPartID,
          sessionID: workerSession.id,
          messageID: assistantMessageID,
          type: "tool",
          callID: Identifier.ascending("tool"),
          tool: "artifact_snapshot",
          state: {
            status: "running",
            input: { source_commit: sourceCommit, files: [{ path: file, media_type: "text/markdown" }] },
            time: { start: snapshotStarted },
          },
        })
        const scope: TaskToolExecutionScope = Object.freeze({
          packageToolRef: null,
          kind: "task",
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(project.path, taskID),
          sessionID: workerSession.id,
          messageID: assistantMessageID,
          toolCallID: Identifier.ascending("tool"),
          toolPartID: snapshotPartID,
          executionSurface: createToolExecutionSurface({
            toolIDs: ["artifact_snapshot"],
            permission: [],
          }),
          owner: Object.freeze({
            kind: "projected-worker",
            expertSquadID: "base",
            packageRevision,
            agentID: "base-developer",
            projectionHash: "b".repeat(64),
            workerTurnDescriptorID: "descriptor-exact-commit",
            workerTurnDescriptorHash: "c".repeat(64),
          }),
        })
        const runtimeContract = {
          identity: {
            identityKind: "projected-worker",
            sessionID: workerSession.id,
            taskID,
            agentID: "base-developer",
            dispatchAdapterID: "build",
          },
          resources: {
            tools: createRuntimeToolOwner({
              leaves: [
                bindRuntimeToolFactory({
                  toolID: "merge_back",
                  kind: "stage",
                  factoryInput: { source: "test-merge-back" },
                  materialize: () => ({}) as never,
                }),
              ],
            }),
          },
        } as unknown as SessionRuntimeContract
        const messages = await Session.messages({ sessionID: workerSession.id })
        const source = resolveArtifactSnapshotReadAuthorityFromFacts({
          scope,
          claimedSourceCommit: sourceCommit,
          contract: runtimeContract,
          messages,
        })
        assertMergedPrimaryCommitToolAuthorityFromFacts({
          scope,
          claimedSourceCommit: sourceCommit,
          contract: runtimeContract,
          messages,
        })
        const publication = await publishTaskArtifactProjectFiles({
          scope,
          source,
          files: [{ path: file, mediaType: "text/markdown" }],
        })
        const published = Buffer.from(
          await readTaskArtifactRef({
            projectID: Instance.project.id,
            projectDirectory: project.path,
            taskID,
            ref: publication.artifacts[0]!,
          }),
        ).toString("utf8")

        const currentProjectSource = resolveArtifactSnapshotReadAuthorityFromFacts({
          scope,
          contract: {
            ...runtimeContract,
            resources: { tools: createRuntimeToolOwner({ leaves: [] }) },
          } as SessionRuntimeContract,
          messages,
        })
        const currentPublication = await publishTaskArtifactProjectFiles({
          scope,
          source: currentProjectSource,
          files: [{ path: file, mediaType: "text/markdown" }],
        })
        const currentPublished = Buffer.from(
          await readTaskArtifactRef({
            projectID: Instance.project.id,
            projectDirectory: project.path,
            taskID,
            ref: currentPublication.artifacts[0]!,
          }),
        ).toString("utf8")
        const committedPackage = await publishTaskArtifactGitCommitSubtree({
          scope,
          sourceCommit,
          sourceRoot: packageRoot,
        })
        const committedPackageFiles = await Promise.all(
          committedPackage.publication.artifacts.map(async (ref) => ({
            path: ref.path,
            text: Buffer.from(
              await readTaskArtifactRef({
                projectID: Instance.project.id,
                projectDirectory: project.path,
                taskID,
                ref,
              }),
            ).toString("utf8"),
          })),
        )

        expect({
          source,
          sourceCommit,
          currentPrimary,
          published,
          publishedPath: publication.artifacts[0]!.path,
          currentProjectSource,
          currentPublished,
          currentPublishedPath: currentPublication.artifacts[0]!.path,
          committedPackageTree: committedPackage.resourceSet.tree,
          committedPackageFiles,
        }).toEqual({
          source: { kind: "merged_primary_commit", commit: sourceCommit },
          sourceCommit,
          currentPrimary: "# Later primary report\n\nVersion two.\n",
          published: "# Exact merged report\n\nVersion one.\n",
          publishedPath: file,
          currentProjectSource: { kind: "current_task_project" },
          currentPublished: "# Later primary report\n\nVersion two.\n",
          currentPublishedPath: file,
          committedPackageTree: "package",
          committedPackageFiles: [
            { path: "README.md", text: "# Candidate package\n" },
            { path: "expert-squad.jsonc", text: '{"schema_version":1}\n' },
          ],
        })
      },
    })
  })

  test("materializes one exact committed tree and names every entry it cannot reproduce", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { scope } = await establishProjectedSchedulerSnapshot({
          projectPath: project.path,
          file: "materialization-authority.txt",
          contents: "commit materialization",
        })
        const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "commit-materialization-"))
        const index = path.join(scratch, "index")
        const blob = async (name: string, bytes: Uint8Array) => {
          await fs.writeFile(path.join(scratch, name), bytes)
          return git(project.path, ["hash-object", "-w", "--no-filters", path.join(scratch, name)])
        }
        // A private index keeps the constructed trees away from the project
        // worktree and applies no checkout filter to the committed bytes.
        const commitTree = async (entries: ReadonlyArray<readonly [string, string, string]>) => {
          await fs.rm(index, { force: true })
          for (const [mode, objectID, entryPath] of entries) {
            await hostGit(["-c", "core.ignorecase=false", "update-index", "--add", "--cacheinfo", `${mode},${objectID},${entryPath}`], {
              cwd: project.path,
              env: { GIT_INDEX_FILE: index },
              timeoutProfile: "default",
            }).then((result) => {
              if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim())
            })
          }
          const written = await hostGit(["write-tree"], {
            cwd: project.path,
            env: { GIT_INDEX_FILE: index },
            timeoutProfile: "default",
          })
          if (written.exitCode !== 0) throw new Error(written.stderr.toString().trim())
          const tree = written.stdout.toString().trim()
          return { tree, commit: await git(project.path, ["commit-tree", tree, "-m", "constructed exact tree"]) }
        }
        const readme = Buffer.from("# Exact subject\r\nline two\n")
        const binary = Buffer.from([0, 13, 10, 255, 1, 2, 3])
        const script = Buffer.from("#!/bin/sh\necho measured\n")
        const readmeID = await blob("readme", readme)
        const binaryID = await blob("binary", binary)
        const scriptID = await blob("script", script)
        const exact = await commitTree([
          ["100644", readmeID, "README.md"],
          ["100644", binaryID, "data/nested/crlf.bin"],
          ["100755", scriptID, "bin/run.sh"],
        ])

        const execution = createTaskArtifactStoreExecution(scope)
        let directory = ""
        try {
          const copy = await execution.materializeGitCommit(exact)
          directory = copy.directory
          expect(path.dirname(directory)).toBe(
            path.dirname(ProjectRuntimePaths.taskArtifactMaterializationRoot(project.path, scope.taskID, "probe")),
          )
          expect(copy).toMatchObject({ file_count: 3, byte_count: readme.length + binary.length + script.length })
          expect(await fs.readFile(path.join(directory, "README.md"))).toEqual(readme)
          expect(await fs.readFile(path.join(directory, "data", "nested", "crlf.bin"))).toEqual(binary)
          expect(await fs.readFile(path.join(directory, "bin", "run.sh"))).toEqual(script)
          expect((await fs.readdir(directory, { recursive: true })).map((entry) => entry.replaceAll("\\", "/")).sort()).toEqual([
            "README.md",
            "bin",
            "bin/run.sh",
            "data",
            "data/nested",
            "data/nested/crlf.bin",
          ])
          if (process.platform !== "win32") {
            expect((await fs.stat(path.join(directory, "bin", "run.sh"))).mode & 0o111).toBe(0o111)
          }

          const replacement = await commitTree([["100644", binaryID, "README.md"]])
          await git(project.path, ["replace", exact.tree, replacement.tree])
          let replacedCopy: Awaited<ReturnType<typeof execution.materializeGitCommit>>
          try {
            replacedCopy = await execution.materializeGitCommit(exact)
            expect(await fs.readFile(path.join(replacedCopy.directory, "README.md"))).toEqual(readme)
            expect(replacedCopy.file_count).toBe(3)
          } finally {
            await git(project.path, ["replace", "-d", exact.tree])
          }

          const unavailable = async (input: { commit: string; tree: string }) => {
            const failure = await execution.materializeGitCommit(input).then(
              () => undefined,
              (error: unknown) => error,
            )
            expect(failure).toBeInstanceOf(TaskArtifactGitCommitUnavailableError)
            return (failure as Error).message
          }
          expect(await unavailable({ commit: exact.commit, tree: "0".repeat(40) })).toBe(
            `TaskArtifactStore commit ${exact.commit} has tree ${exact.tree}; expected ${"0".repeat(40)}`,
          )
          expect(await unavailable({ commit: "e".repeat(40), tree: exact.tree })).toContain(
            `TaskArtifactStore commit ${"e".repeat(40)} is not a readable commit in this repository`,
          )
          expect(await unavailable(await commitTree([["120000", readmeID, "link"]]))).toEndWith(
            'contains "link" as a symbolic link, not a regular file',
          )
          expect(await unavailable(await commitTree([["160000", exact.commit, "vendor/nested"]]))).toEndWith(
            'contains "vendor/nested" as a gitlink to a nested repository, not a regular file',
          )
          expect(
            await unavailable(
              await commitTree([
                ["100644", readmeID, "README.md"],
                ["100644", readmeID, "readme.md"],
              ]),
            ),
          ).toEndWith("contains file paths that differ only by case")
          expect(
            await unavailable(
              await commitTree([
                ["100644", readmeID, "Docs"],
                ["100644", readmeID, "docs/guide.md"],
              ]),
            ),
          ).toEndWith('contains "Docs" as a file and as a directory of docs/guide.md')
          expect(
            await unavailable(
              await commitTree([
                ["100644", readmeID, "Docs/first.md"],
                ["100644", readmeID, "docs/second.md"],
              ]),
            ),
          ).toEndWith('contains directories "Docs" and "docs" that differ only by case')
          expect((await fs.readdir(path.dirname(directory))).sort()).toEqual(
            [path.basename(directory), path.basename(replacedCopy!.directory)].sort(),
          )
        } finally {
          await execution.close()
          await fs.rm(scratch, { recursive: true, force: true })
        }
        await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" })
      },
    })
  }, 60_000)
})
