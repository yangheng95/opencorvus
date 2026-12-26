import { PortableInventory } from "@opencorvus-ai/util/portable-inventory"
import path from "node:path"
import fs from "node:fs/promises"
import { type ExecutionContext } from "./contracts"
import {
  type TaskArtifactStage,
  TaskArtifactTreeNameSchema,
  compareTaskArtifactPathsByUTF8,
} from "@opencorvus-ai/plugin/task-artifact"
import {
  withTaskArtifactPublication,
  ensureArtifactRoot,
  assertManagedDirectoryPath,
  assertTaskScope,
} from "./authority"
import { exactStrings, removeExact } from "./filesystem"
import { randomUUID } from "node:crypto"
import { ProjectRuntimePaths } from "@/project/runtime-paths"

export function stageOperations({ scope, stages, owner, track }: ExecutionContext) {
  return {
    stage(input: { trees: readonly string[] }): Promise<TaskArtifactStage> {
      return track(() =>
        withTaskArtifactPublication([scope], async () => {
          const trees = input.trees.map((tree) => TaskArtifactTreeNameSchema.parse(tree))
          if (trees.length === 0) throw new Error("TaskArtifactStore: stage requires at least one tree")
          const sorted = [...trees].sort(compareTaskArtifactPathsByUTF8)
          exactStrings(trees, sorted, "TaskArtifactStore stage trees")
          const inventory = new PortableInventory()
          if (trees.some(tree => inventory.add(tree))) {
            throw new Error("TaskArtifactStore: stage tree names must not collide")
          }
          const snapshotID = randomUUID()
          const root = ProjectRuntimePaths.taskArtifactStageRoot(scope.projectDirectory, scope.taskID, snapshotID)
          await ensureArtifactRoot(scope)
          let rootCreated = false
          try {
            await assertManagedDirectoryPath({
              projectDirectory: scope.projectDirectory,
              target: path.dirname(root),
              create: true,
              context: "TaskArtifactStore stage",
            })
            await fs.mkdir(root)
            rootCreated = true
            const treeDirectories: Record<string, string> = {}
            for (const tree of trees) {
              const directory = path.join(root, tree)
              await fs.mkdir(directory)
              treeDirectories[tree] = directory
            }
            const handle = Object.freeze({ id: randomUUID(), treeDirectories: Object.freeze(treeDirectories) })
            const record = { handle, execution: owner(), snapshotID, root, trees: Object.freeze([...trees]) }
            assertTaskScope(scope)
            stages.set(handle.id, record)
            return handle
          } catch (cause) {
            if (!rootCreated) throw cause
            try {
              await removeExact(root, "TaskArtifactStore stage")
            } catch (cleanupCause) {
              throw new AggregateError(
                [cause, cleanupCause],
                "TaskArtifactStore stage creation and cleanup both failed",
              )
            }
            throw cause
          }
        }),
      )
    },
  }
}
