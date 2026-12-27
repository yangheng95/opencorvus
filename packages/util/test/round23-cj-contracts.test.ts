import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { WorkspaceTreeSnapshotSchema } from "../../plugin/src/workspace-tree.js"
import { DurablePublicationStore, setDurablePublicationTestCutHook } from "../src/durable-publication.js"

test("replaying visible intent, phase and terminal facts synchronizes the publishing directories", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "publication-replay-"))
  const store = new DurablePublicationStore(root)
  const kind = "replay"
  const common = { occurrenceID: "run", timeCreated: 1, payload: {} }
  const synced: string[] = []
  const steps = [
    ["occurrence", () => store.create({ ...common, kind, subject: "subject" })],
    ["phase", () => store.appendPhase(kind, { ...common, sequence: 1, name: "staged" })],
    ["terminal", () => store.settle(kind, { ...common, outcome: "committed" })],
  ] as const
  try {
    for (const [fact, publish] of steps) {
      setDurablePublicationTestCutHook((cut, subjectKind) => {
        if (subjectKind !== kind) return
        if (cut === fact + "-published") throw new Error("interrupted after " + fact)
        if (cut.endsWith("-directory-synced")) synced.push(cut)
      })
      await expect(publish()).rejects.toThrow("interrupted after " + fact)
      const replay = await publish()
      expect(replay.intent.occurrenceID).toBe("run")
    }
    expect(synced).toEqual(["occurrence-directory-synced", "phase-directory-synced", "terminal-directory-synced"])
    expect(await store.read(kind, "run")).toMatchObject({
      phases: [{ sequence: 1, name: "staged" }],
      terminal: { outcome: "committed" },
    })
  } finally {
    setDurablePublicationTestCutHook()
    await rm(root, { recursive: true, force: true })
  }
})

test("workspace diagnostics identify both original directory spellings at the conflicting prefix", () => {
  const result = WorkspaceTreeSnapshotSchema.safeParse({
    protocol: "opencorvus/workspace-tree@1",
    files: ["src/Lib/a.ts", "src/lib/b.ts"].map((path) => ({ path, bytes_base64: "" })),
  })
  expect(result.error?.issues).toEqual([
    {
      code: "custom",
      path: ["files", 1, "path"],
      message: 'workspace path "src/lib" conflicts case-insensitively with "src/Lib"',
    },
  ])
})
