import { expect, test } from "bun:test"
import which from "which"
import { runHostBrowserNodeSidecar } from "../src/browser/runtime/node-executor"

test("a supervised Node operation retains completed stages across its inactivity windows", async () => {
  const run = await runHostBrowserNodeSidecar<{ stages: number[] }>(process.cwd(), {
    runtime: { nodeExecutable: which.sync("node"), playwrightRequirePath: "unused", packaged: false },
    script: `
const stages = [];
(async () => {
  for (let stage = 0; stage < 5; stage++) {
    await new Promise(resolve => setTimeout(resolve, 1_000));
    stages.push(stage);
    process.stderr.write(JSON.stringify({ completed: stage }) + '\\n');
  }
  process.stdout.write(JSON.stringify({ stages }));
})();`,
    payload: {},
    inactivityTimeoutMs: 3_000,
    label: "completed Node stages",
  })
  expect(run).toMatchObject({ exitCode: 0, result: { stages: [0, 1, 2, 3, 4] } })
  expect(run.stderr.trim().split("\n").map(line => JSON.parse(line))).toEqual(
    [0, 1, 2, 3, 4].map(completed => ({ completed })),
  )
}, 20_000)
