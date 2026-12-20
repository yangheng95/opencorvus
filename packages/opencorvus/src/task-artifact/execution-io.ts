import { type ExecutionContext } from "./contracts"
import { type TaskArtifactSet, TaskArtifactSetSchema, type TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import { verifyCommittedSnapshot, readVerifiedTaskArtifactRef } from "./verification"
import { assertTaskScope } from "./authority"
import { assertArtifactRef } from "./snapshot-catalog"

export function readOperations({ scope, track }: ExecutionContext) {
  return {
    verify(input: TaskArtifactSet): Promise<void> {
      return track(async () => {
        const artifactSet = TaskArtifactSetSchema.parse(input)
        const snapshot = artifactSet.manifest.snapshot
        const verified = await verifyCommittedSnapshot(scope, snapshot, () => assertTaskScope(scope))
        const expected = verified.manifest.trees[artifactSet.manifest.tree]?.files
        if (!expected) throw new Error(`TaskArtifactStore: snapshot has no tree ${artifactSet.manifest.tree}`)
        if (artifactSet.artifacts.length !== expected.length) {
          throw new Error("TaskArtifactStore: artifact set does not match the complete manifest tree inventory")
        }
        for (const [index, artifact] of artifactSet.artifacts.entries()) {
          const declared = expected[index]!
          if (
            artifact.path !== declared.path ||
            artifact.media_type !== declared.media_type ||
            artifact.bytes !== declared.bytes ||
            artifact.sha256 !== declared.sha256
          ) {
            throw new Error("TaskArtifactStore: artifact set does not match the complete manifest tree inventory")
          }
          assertArtifactRef(verified.manifest, artifact)
        }
      })
    },

    read(refInput: TaskArtifactRef): Promise<Uint8Array> {
      return track(async () => (await readVerifiedTaskArtifactRef(scope, refInput, () => assertTaskScope(scope))).bytes)
    },
  }
}
