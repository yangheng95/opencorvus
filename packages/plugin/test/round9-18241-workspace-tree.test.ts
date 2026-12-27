import { describe, expect, test } from "bun:test"
import { WorkspaceTreeSnapshotSchema, workspaceTreeDigest } from "../src/workspace-tree.js"

const B64 = Buffer.from("ok", "utf8").toString("base64")

describe("Round 9 WorkspaceTreeSnapshot cross-platform path collision contract (AE-13)", () => {
  test("accepts sorted, distinct paths and binds the digest to each path and its bytes", () => {
    const snapshot = WorkspaceTreeSnapshotSchema.parse({
      protocol: "opencorvus/workspace-tree@1",
      files: [
        { path: "README.md", bytes_base64: B64 },
        { path: "src/app.ts", bytes_base64: B64 },
      ],
    })
    expect(snapshot.files).toHaveLength(2)
    const digest = workspaceTreeDigest(snapshot)
    expect(workspaceTreeDigest(structuredClone(snapshot))).toBe(digest)

    const renamed = structuredClone(snapshot)
    renamed.files[1]!.path = "src/lib.ts"
    const edited = structuredClone(snapshot)
    edited.files[1]!.bytes_base64 = Buffer.from("hi").toString("base64")
    expect(new Set([digest, workspaceTreeDigest(renamed), workspaceTreeDigest(edited)]).size).toBe(3)
  })

  test("rejects case-only path collisions across sorted entries", () => {
    const parsed = WorkspaceTreeSnapshotSchema.safeParse({
      protocol: "opencorvus/workspace-tree@1",
      files: [
        { path: "README.md", bytes_base64: B64 },
        { path: "readme.md", bytes_base64: B64 },
      ],
    })
    expect(parsed.error?.issues).toMatchObject([
      {
        code: "custom",
        path: ["files", 1, "path"],
        message: 'workspace path "readme.md" conflicts case-insensitively with "README.md"',
      },
    ])
  })

  test("rejects file-versus-directory prefix collisions including case-folded prefixes", () => {
    const parsed = WorkspaceTreeSnapshotSchema.safeParse({
      protocol: "opencorvus/workspace-tree@1",
      files: [
        { path: "Src", bytes_base64: B64 },
        { path: "src/index.ts", bytes_base64: B64 },
      ],
    })
    expect(parsed.error?.issues).toMatchObject([
      {
        code: "custom",
        path: ["files", 1, "path"],
        message: 'workspace file path "src/index.ts" conflicts with a directory prefix (src, Src)',
      },
    ])
  })
})
