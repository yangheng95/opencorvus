import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../../src/project/instance"
import { Snapshot } from "../../src/snapshot"
import { ReplayHarness } from "../../src/rsi/replay-harness"
import { verifyWorkspace } from "../../src/rsi/verifiers/workspace"
import { rsiProject } from "./project"

test("two isolated indexes materialize one durable tree and check the edited artifact", async () => {
  await using project = await rsiProject("materialize")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const content = path.join(project.path, "result.json")
      await fs.writeFile(content, "{}")
      const frozen = await Snapshot.captureRequired("source")
      const signal = new AbortController().signal
      const runs: Awaited<ReturnType<typeof Snapshot.materialize>>[] = []
      try {
        for (const id of ["base", "candidate"]) runs.push(await Snapshot.materialize(frozen, id, signal))
        const [a, b] = runs
        await fs.writeFile(path.join(b!.root, "result.json"), '{"value":42}')
        const receipt = await verifyWorkspace(b!.root, {
          kind: "workspace",
          checkerID: "artifact-content",
          checkerRevision: "1",
          failureRef: "before",
          successRef: "after",
          expectedArtifactRefs: [JSON.stringify({ path: "result.json", format: "json", content: { value: 42 } })],
        })
        expect(receipt.checks).toEqual([{ path: "result.json", pass: true }])
        expect((await b!.finish()).diff).toContain("result.json")
        expect((await a!.finish()).finalWorkspaceTreeOID).toBe(frozen.snapshotTreeOID)
        expect(await fs.readFile(content, "utf8")).toBe("{}")
      } finally {
        for (const run of runs) await run.dispose()
      }
    },
  })
}, 30000)
if (process.platform === "win32")
  test("native enforcement reports sandbox_unavailable", () => {
    expect(() => ReplayHarness.assertIsolation(process.cwd())).toThrow("sandbox_unavailable")
  })
