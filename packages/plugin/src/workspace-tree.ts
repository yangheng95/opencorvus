import { createHash } from "node:crypto"
import z from "zod"
import { PortableInventory } from "@opencorvus-ai/util/portable-inventory"
import { TaskArtifactRelativePathSchema } from "./task-artifact.js"

const WorkspaceTreeFileSchema = z
  .object({
    path: TaskArtifactRelativePathSchema,
    bytes_base64: z.string(),
  })
  .strict()

/**
 * Canonical path comparator for `opencorvus/workspace-tree@1` (strict UTF-16
 * code-unit order). Frozen for `@1` to preserve persisted `initial_tree_sha256`
 * digests; distinct from `task-artifact` manifest UTF-8 byte order.
 */
export function compareWorkspaceTreePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export const WorkspaceTreeSnapshotSchema = z
  .object({
    protocol: z.literal("opencorvus/workspace-tree@1"),
    files: z.array(WorkspaceTreeFileSchema),
  })
  .strict()
  .superRefine((value, context) => {
    const paths = value.files.map((file) => file.path)
    if (paths.some((entry, index) => index > 0 && compareWorkspaceTreePaths(entry, paths[index - 1]!) <= 0)) {
      context.addIssue({
        code: "custom",
        path: ["files"],
        message: "workspace files must be strictly UTF-16 code-unit sorted and unique",
      })
    }
    const inventory = new PortableInventory()
    value.files.forEach((file, index) => {
      const collision = inventory.add(file.path)
      if (collision) {
        const { identity, kind, prior } = collision
        context.addIssue({
          code: "custom",
          path: ["files", index, "path"],
          message:
            kind !== prior.kind
              ? `workspace file path ${JSON.stringify(file.path)} conflicts with a directory prefix (${identity}, ${prior.identity})`
              : identity === prior.identity
                ? "workspace files must be sorted and unique"
                : `workspace path ${JSON.stringify(identity)} conflicts case-insensitively with ${JSON.stringify(prior.identity)}`,
        })
      }
      if (Buffer.from(file.bytes_base64, "base64").toString("base64") !== file.bytes_base64) {
        context.addIssue({
          code: "custom",
          path: ["files", index, "bytes_base64"],
          message: "workspace bytes must use canonical base64",
        })
      }
    })
  })

export type WorkspaceTreeSnapshot = z.infer<typeof WorkspaceTreeSnapshotSchema>

export function canonicalWorkspaceTreeJSON(input: WorkspaceTreeSnapshot): string {
  return JSON.stringify(WorkspaceTreeSnapshotSchema.parse(input))
}

export function workspaceTreeDigest(input: WorkspaceTreeSnapshot): string {
  const snapshot = WorkspaceTreeSnapshotSchema.parse(input)
  const digest = createHash("sha256")
  digest.update("opencorvus/execution-capsule-tree@1\0", "utf8")
  for (const file of snapshot.files) {
    const bytes = Buffer.from(file.bytes_base64, "base64")
    digest.update(`${Buffer.byteLength(file.path)}:${file.path}:${bytes.byteLength}:`, "utf8")
    digest.update(bytes)
  }
  return digest.digest("hex")
}
