import { persistEstablishedTask as persistTask } from "./engine-task"
import { prepareTaskProcessBinding, TASK_NATIVE_PROCESS_BINDING_PROTOCOL, TaskNativeProcessBindingPayloadSchema } from "../../src/engine/task-execution-capsule-binding"
import { executionCapsuleTreeDigest } from "../../src/execution-capsule/tree-digest"
import { Filesystem } from "../../src/util/filesystem"
import { realpath } from "node:fs/promises"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"

/** Isolated directories use the complete fixture tree, without a Git source index. */
export async function prepareDirectoryTaskBinding(input: Parameters<typeof prepareTaskProcessBinding>[0]) {
  const root = Filesystem.normalizePath(await realpath(input.rootDirectory))
  return TaskNativeProcessBindingPayloadSchema.parse({
    protocol: TASK_NATIVE_PROCESS_BINDING_PROTOCOL,
    task_id: input.taskID,
    project_id: input.projectID,
    package_revision_sha256: input.packageRevisionSHA256,
    mode: input.mode,
    logical_workspace_root: Filesystem.resolve(input.rootDirectory),
    workspace_root: root,
    initial_tree_sha256: await executionCapsuleTreeDigest(root),
    time_created: input.timeCreated,
  })
}

export async function createEngineGitCheckpointTask(input: {
  projectPath: string
  title: string
  packageDigestCharacter?: string
}, prepareBinding = prepareTaskProcessBinding) {
  const session = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: input.title })
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  const packageRevision = {
    scope: "built_in" as const,
    projectID: null,
    namespace: "builtin",
    id: "base",
    version: "2026.08.06.1",
    packageDigest: (input.packageDigestCharacter ?? "a").repeat(64),
  }
  persistTask({
    taskID,
    rootSession: session,
    now,
    title: input.title,
    request: `Checkpoint ${input.title}`,
    productPillar: "code",
    metadata: {},
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: input.projectPath,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  return taskID
}
