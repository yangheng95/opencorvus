import { expect, test } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { removeTemporaryPath, runtimeCycleReport, runtimeGraph } from "../script/check/module-topology"

test("a static import with a lazy return edge fails the combined runtime check outside the server", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wave58-topology-"))
  try {
    await writeFile(path.join(root, "entry.ts"), 'import "./worker"')
    await writeFile(path.join(root, "worker.ts"), 'export const load = () => import("./entry")')
    const report = runtimeCycleReport(await runtimeGraph(root, ["entry.ts", "worker.ts"]))
    expect(report.failures).toEqual([
      [
        "combined import cycle",
        "  component (2)",
        "    entry.ts",
        "    worker.ts",
        "  internal edges",
        "    entry.ts -> worker.ts",
        "    worker.ts -> entry.ts",
      ].join("\n"),
    ])
    expect([report.staticCycles.length, report.dynamicOnly.count, report.metrics.count]).toEqual([0, 0, 1])
  } finally {
    await removeTemporaryPath(root)
  }
})

test("a literal self-import is a one-module cyclic component", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wave58-self-import-"))
  try {
    await writeFile(path.join(root, "self.ts"), 'export const load = () => import("./self")')
    const report = runtimeCycleReport(await runtimeGraph(root, ["self.ts"]))
    expect(report.metrics).toMatchObject({ count: 1, largest: 1 })
    expect(report.failures[0]).toContain("self.ts -> self.ts")
  } finally {
    await removeTemporaryPath(root)
  }
})
