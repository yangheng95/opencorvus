import { describe, expect, test } from "bun:test"
import { WorkspaceTreeSnapshotSchema, workspaceTreeDigest } from "../src/workspace-tree"

const B64 = Buffer.from("ok", "utf8").toString("base64")

describe("Round 9 WorkspaceTreeSnapshot cross-platform path collision contract (AE-13)", () => {
  test("accepts sorted, distinct, collision-free workspace snapshots", () => {
    const snapshot = WorkspaceTreeSnapshotSchema.parse({
      protocol: "opencorvus/workspace-tree@1",
      files: [
        { path: "README.md", bytes_base64: B64 },
        { path: "src/app.ts", bytes_base64: B64 },
      ],
    })
    expect(snapshot.files).toHaveLength(2)
    expect(workspaceTreeDigest(snapshot)).toMatch(/^[a-f0-9]{64}$/)
  })

  test("rejects case-only path collisions across sorted entries", () => {
    const parsed = WorkspaceTreeSnapshotSchema.safeParse({
      protocol: "opencorvus/workspace-tree@1",
      files: [
        { path: "README.md", bytes_base64: B64 },
        { path: "readme.md", bytes_base64: B64 },
      ],
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.message.includes("conflicts case-insensitively"))).toBe(true)
    }
  })

  test("rejects file-versus-directory prefix collisions including case-folded prefixes", () => {
    const parsed = WorkspaceTreeSnapshotSchema.safeParse({
      protocol: "opencorvus/workspace-tree@1",
      files: [
        { path: "Src", bytes_base64: B64 },
        { path: "src/index.ts", bytes_base64: B64 },
      ],
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.message.includes("conflicts with a directory prefix"))).toBe(true)
    }
  })
})
