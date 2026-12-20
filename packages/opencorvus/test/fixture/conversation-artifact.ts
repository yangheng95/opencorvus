import fs from "node:fs/promises"
import path from "node:path"
import { prepareDirectoryTaskBinding } from "./engine-git"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { Session } from "../../src/session"
import { createTaskArtifactStoreExecution } from "../../src/task-artifact/store"
import { createToolExecutionSurface } from "../../src/tool/execution-surface"
import type { TaskToolExecutionScope } from "../../src/tool/task-tool-execution-scope"
import { persistEstablishedTask } from "./engine-task"

type TaskFixture = {
  taskID: string
  scope: TaskToolExecutionScope
}
export async function createTask(directory: string, title: string): Promise<TaskFixture> {
  return Instance.provide({
    directory,
    fn: async () => {
      const taskID = Identifier.ascending("task")
      const now = Date.now()
      const packageRevision = {
        scope: "built_in" as const,
        projectID: null,
        namespace: "builtin",
        id: "base",
        version: "2026.08.31.1",
        packageDigest: "c".repeat(64),
      }
      const session = Session.prepareRootNext({ kind: "root", directory, title })
      persistEstablishedTask({
        taskID,
        rootSession: session,
        now,
        title,
        request: title,
        source: "test",
        productPillar: "code",
        metadata: { actor: "user" },
        projectID: Instance.project.id,
        packageRevision,
        executionCapsuleBinding: await prepareDirectoryTaskBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: directory,
          packageRevisionSHA256: packageRevision.packageDigest,
          timeCreated: now,
        }),
      })
      return {
        taskID,
        scope: Object.freeze({
          packageToolRef: null,
          kind: "task",
          projectID: Instance.project.id,
          projectDirectory: directory,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(directory, taskID),
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          toolCallID: Identifier.ascending("tool"),
          toolPartID: Identifier.ascending("part"),
          executionSurface: createToolExecutionSurface({
            toolIDs: ["artifact_search", "artifact_read"],
            permission: [],
          }),
          owner: Object.freeze({
            kind: "projected-scheduler",
            expertSquadID: "test-squad",
            packageRevision: {
              scope: "project" as const,
              projectID: Instance.project.id,
              namespace: "test",
              id: "test-squad",
              version: "1.0.0",
              packageDigest: "c".repeat(64),
            },
            agentID: "orchestrator",
            projectionHash: "a".repeat(64),
          }),
        }),
      }
    },
  })
}

export async function publishResources(
  scope: TaskToolExecutionScope,
  files: readonly { path: string; mediaType: string; bytes: Uint8Array }[],
) {
  const store = createTaskArtifactStoreExecution(scope)
  try {
    const stage = await store.stage({ trees: ["deliverables"] })
    for (const file of files) {
      const target = path.join(stage.treeDirectories.deliverables!, file.path)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, file.bytes)
    }
    return await store.publish(stage, {
      snapshot_kind: "catalog",
      files: files.map((file) => ({ tree: "deliverables", path: file.path, media_type: file.mediaType })),
    })
  } finally {
    await store.close()
  }
}
