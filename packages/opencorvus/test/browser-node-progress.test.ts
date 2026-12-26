import { expect, spyOn, test } from "bun:test"
import which from "which"
import {
  applyCapsuleBrowserExecutable,
  BrowserNodeSidecarError,
  runHostBrowserNodeSidecar,
} from "../src/browser/runtime/node-executor"
import { ProcessSupervisor } from "../src/shell/process-supervisor"

function nodePath(): string {
  const executable = which.sync("node")
  if (!executable) throw new Error("Browser progress tests require Node.js on PATH")
  return executable
}

test("a supervised Node operation retains completed stages across its inactivity windows", async () => {
  const run = await runHostBrowserNodeSidecar<{ stages: number[] }>(process.cwd(), {
    runtime: { nodeExecutable: nodePath(), playwrightRequirePath: "unused", packaged: false },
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

test("aborting during browser sidecar process creation terminates the supervised process and returns aborted error", async () => {
  const controller = new AbortController()
  const originalSpawn = ProcessSupervisor.spawnHostCommand.bind(ProcessSupervisor)
  let spawnedPid = 0
  let disposed = false
  const spy = spyOn(ProcessSupervisor, "spawnHostCommand").mockImplementation(async (options) => {
    const handle = await originalSpawn(options)
    spawnedPid = handle.pid
    controller.abort(new Error("cancelled during spawn"))
    const originalDispose = handle.dispose.bind(handle)
    handle.dispose = async () => {
      disposed = true
      await originalDispose()
    }
    return handle
  })
  try {
    let caught: unknown
    try {
      await runHostBrowserNodeSidecar<{ ok: boolean }>(process.cwd(), {
        runtime: { nodeExecutable: nodePath(), playwrightRequirePath: "unused", packaged: false },
        script: `process.stdout.write(JSON.stringify({ ok: true }));`,
        payload: {},
        inactivityTimeoutMs: 5_000,
        signal: controller.signal,
        label: "spawn-window abort",
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(BrowserNodeSidecarError)
    expect((caught as BrowserNodeSidecarError).kind).toBe("aborted")
    expect((caught as BrowserNodeSidecarError).message).toContain("cancelled during spawn")
    expect(spawnedPid).toBeGreaterThan(0)
    expect(disposed).toBe(true)
  } finally {
    spy.mockRestore()
  }
}, 20_000)

test("applyCapsuleBrowserExecutable rewrites both top-level and launchOptions executablePath", () => {
  const capsulePath = "/capsule/chromium/chrome"
  expect(
    applyCapsuleBrowserExecutable(
      {
        executablePath: "/host/chrome",
        launchOptions: { executablePath: "/host/chrome", headless: true },
        url: "http://127.0.0.1:3000",
      },
      capsulePath,
    ),
  ).toEqual({
    executablePath: capsulePath,
    launchOptions: { executablePath: capsulePath, headless: true },
    url: "http://127.0.0.1:3000",
  })
  expect(
    applyCapsuleBrowserExecutable({ launchOptions: { executablePath: "/host/chrome", timeout: 1000 } }, capsulePath),
  ).toEqual({
    launchOptions: { executablePath: capsulePath, timeout: 1000 },
  })
})
