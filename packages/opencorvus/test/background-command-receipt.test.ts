import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { BashTool } from "@/tool/bash"
import { Tool } from "@/tool/tool"
import { shellResultOutput } from "@opencorvus-ai/util/shell-result"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

async function context(kind: "conversation" | "task" = "conversation"): Promise<Tool.Context> {
  let sessionID: string
  let taskID: string | undefined
  if (kind === "task") {
    const session = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Background receipt" })
    sessionID = session.id
    taskID = Identifier.ascending("task")
    const now = Date.now()
    const packageRevision = { scope: "built_in" as const, projectID: null, namespace: "builtin",
      id: "base", version: "2026.08.06.1", packageDigest: "a".repeat(64) }
    persistEstablishedTask({ taskID, rootSession: session, now, title: "Background receipt",
      request: "Observe the exact background process receipt", productPillar: "code", metadata: {},
      projectID: Instance.project.id, packageRevision,
      executionCapsuleBinding: await prepareTaskProcessBinding({ mode: "native", taskID,
        projectID: Instance.project.id, rootDirectory: Instance.directory,
        packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now }),
    })
  } else sessionID = (await Session.create({ kind: "assistant", title: "Background receipt" })).id
  return { sessionID, messageID: "msg_background_receipt", callID: "call_background_receipt", agent: "coding",
    abort: new AbortController().signal, messages: [], metadata() {},
    executionAuthority: await resolveSessionExecutionAuthority({ sessionID, projectID: Instance.project.id,
      expected: taskID ? { kind: "task", taskID } : { kind: "conversation" } }),
    executionSurface: Tool.executionSurface(["bash", "read"], []),
  }
}

function command(file: string) {
  return `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} ${file}`
}

function terminalReceipt(exit: number, pid: unknown, reason?: string) {
  return [
    `background process exited before readiness window (exit=${exit})`,
    `background process PID: ${pid}`,
    "background process is settled; no stop is required",
    ...(reason ? [reason] : []),
  ]
}

test.each([["conversation", 0], ["conversation", 7], ["task", 0], ["task", 7]] as const)(
  "a real %s background exit %i returns its settled receipt and exact streams",
  async (kind, exit) => {
    await using project = await memoryProject()
    const stdout = "BACKGROUND_RESULT_READY\n", stderr = "diagnostic\n"
    await fs.writeFile(path.join(project.path, "completed.cjs"),
      `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = ${exit};\n`)
    await Instance.provide({ directory: project.path, fn: async () => {
      const result = await (await BashTool.init()).execute({ command: command("completed.cjs"),
        description: "Observe a real completed background command", background: true, timeout: 10_000 }, await context(kind))
      expect({ ...result.metadata }).toMatchObject({ background: true, exit, pid: expect.any(Number) })
      expect(result.output).toBe(shellResultOutput(JSON.stringify({ stdout, stderr }, null, 2), exit,
        terminalReceipt(exit, result.metadata.pid)))
      expect(result.metadata.output).toBe(result.output)
    } })
  }, 30_000,
)

async function writeRunning(directory: string) {
  await fs.writeFile(path.join(directory, "running.cjs"),
    "process.stdout.write('BACKGROUND_READY\\n'); setInterval(() => {}, 1000);\n")
}

test("a real live background snapshot retains its current lease and exact owned cleanup", async () => {
  await using project = await memoryProject()
  await writeRunning(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    try {
      const result = await (await BashTool.init()).execute({ command: command("running.cjs"),
        description: "Observe a live background command", background: true, timeout: 10_000 }, await context())
      expect({ ...result.metadata }).toMatchObject({ background: true, exit: null, pid: expect.any(Number) })
      expect(result.output).toBe(shellResultOutput(JSON.stringify({ stdout: "BACKGROUND_READY\n", stderr: "" }, null, 2), null, [
        `bash tool returned while command continues running in background (pid=${result.metadata.pid})`,
        "background process lease timeout: 3600000 ms",
        "OpenCorvus will terminate this process tree when the lease expires unless you stop it first",
        `stop it later with the process-specific PID ${result.metadata.pid} (or kill by port)`,
      ]))
      expect(await ProcessSupervisor.disposeLiveProcessesUnder(project.path))
        .toEqual({ disposed: 1, pids: [result.metadata.pid] })
    } finally { await ProcessSupervisor.disposeLiveProcessesUnder(project.path) }
  } })
}, 30_000)

test.each(["lease", "abort"] as const)("a real background %s returns after its original physical settlement", async (reason) => {
  await using project = await memoryProject()
  await writeRunning(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    const controller = new AbortController(), ctx = await context()
    ctx.abort = controller.signal
    if (reason === "abort") ctx.extra = { bashOutputObserver: ({ output }: { output: string }) => {
      if (output === "BACKGROUND_READY\n") controller.abort()
    } }
    try {
      const result = await (await BashTool.init()).execute({ command: command("running.cjs"),
        description: "Observe background physical settlement", background: true, timeout: 10_000,
        ...(reason === "lease" ? { leaseTimeout: 1000 } : {}),
      }, ctx)
      expect({ ...result.metadata }).toMatchObject({ background: true, exit: expect.any(Number), pid: expect.any(Number) })
      expect(result.output).toBe(shellResultOutput(JSON.stringify({ stdout: "BACKGROUND_READY\n", stderr: "" }, null, 2),
        result.metadata.exit, terminalReceipt(result.metadata.exit, result.metadata.pid,
          reason === "lease" ? "background process exceeded lease before readiness window" : "background process aborted before readiness window")))
      expect(result.metadata.output).toBe(result.output)
    } finally { await ProcessSupervisor.disposeLiveProcessesUnder(project.path) }
  } })
}, 30_000)

test("two Projects own parallel background snapshots and each exact physical cleanup", async () => {
  await using first = await memoryProject("background-first")
  await using second = await memoryProject("background-second")
  await Promise.all([first, second].map(project => writeRunning(project.path)))
  try {
    const results = await Promise.all([first, second].map(project => Instance.provide({ directory: project.path, fn: async () => {
      const projectID = Instance.project.id
      const result = await (await BashTool.init()).execute({ command: command("running.cjs"),
        description: "Observe project-owned background snapshot", background: true, timeout: 10_000 }, await context())
      expect({ ...result.metadata }).toMatchObject({ background: true, exit: null, pid: expect.any(Number) })
      return { projectID, pid: result.metadata.pid }
    } })))
    expect(new Set(results.map(result => result.projectID)).size).toBe(2)
    for (const [index, project] of [first, second].entries()) {
      expect(await ProcessSupervisor.disposeLiveProcessesUnder(project.path)).toEqual({ disposed: 1, pids: [results[index]!.pid] })
    }
  } finally { await Promise.all([first, second].map(project => ProcessSupervisor.disposeLiveProcessesUnder(project.path))) }
}, 30_000)
