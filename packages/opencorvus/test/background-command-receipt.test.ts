import { afterAll, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { closeMissionExecutionOperation } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { Instance } from "@/project/instance"
import { SessionCompaction } from "@/session/compaction"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { Message, Session } from "@/session"
import { ToolPartProgressTable } from "@/session/session.sql"
import { Database, asc, eq } from "@/storage/db"
import { SessionProcessor } from "@/session/processor"
import { detectPersistentShellFlavor, PersistentShellRegistry } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import * as ShellTimeout from "@/shell/timeout"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { BashTool } from "@/tool/bash"
import { bindToolRepeatCallPolicy, ToolResultDelivery } from "@/tool/execution-mode"
import { createToolExecutionBatchMonitor, executeCollectedToolCalls } from "@/runtime/tool-pipeline"
import { tool } from "ai"
import { LIVE_PROCESS_POLL_SOFT_THRESHOLD, ProcessTool } from "@/tool/process"
import { Tool } from "@/tool/tool"
import { shellResultOutput } from "@opencorvus-ai/util/shell-result"
import { persistEstablishedTask } from "./fixture/engine-task"
import { configurePermissionProject, controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"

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
  return toolContext(sessionID, taskID)
}

async function toolContext(sessionID: string, taskID?: string): Promise<Tool.Context> {
  return { sessionID, messageID: "msg_background_receipt", callID: "call_background_receipt", agent: "coding",
    abort: new AbortController().signal, messages: [], metadata() {},
    executionAuthority: await resolveSessionExecutionAuthority({ sessionID, projectID: Instance.project.id,
      expected: taskID ? { kind: "task", taskID } : { kind: "conversation" } }),
    executionSurface: Tool.executionSurface(["bash", "process", "read"], []),
  }
}

function command(file: string) {
  return `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} ${file}`
}

function terminalReceipt(exit: number, pid: unknown, processID: unknown, reason?: string) {
  return [
    `background process_id: ${processID}`,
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
      const ctx = await context(kind)
      const result = await (await BashTool.init()).execute({ command: command("completed.cjs"),
        description: "Observe a real completed background command", background: true, timeout: 10_000 }, ctx)
      const { pid, process_id: processID } = result.metadata
      expect({ ...result.metadata }).toMatchObject({ background: true, pid: expect.any(Number), process_id: expect.any(String) })
      expect(result.metadata.output).toBe(result.output)
      if (result.metadata.exit === null) {
        expect(result.output).toContain(`bash tool returned while command continues running in background (pid=${pid})`)
      } else {
        expect(result.metadata.exit).toBe(exit)
        expect(result.output).toBe(shellResultOutput(JSON.stringify({ stdout, stderr }, null, 2), exit,
          terminalReceipt(exit, pid, processID)))
      }

      const processTool = await ProcessTool.init()
      const deadline = performance.now() + 15_000
      try {
        let observed = await processTool.execute({ action: "output", process_id: processID! }, ctx)
        while (observed.metadata.snapshot?.status === "running" && performance.now() < deadline) {
          observed = await processTool.execute({ action: "output", process_id: processID!,
            cursor: observed.metadata.nextCursor, wait_ms: Math.max(0, Math.ceil(deadline - performance.now())) }, ctx)
        }
        expect(observed.metadata.snapshot).toMatchObject({ id: processID, sessionID: ctx.sessionID,
          pid, status: "exited", exitCode: exit, endedAt: expect.any(Number) })
        const finalOutput = await processTool.execute({ action: "output", process_id: processID! }, ctx)
        expect(finalOutput.output).toContain(stdout)
        expect(finalOutput.output).toContain(stderr)
        expect(finalOutput.metadata.snapshot?.outputBytes).toBe(Buffer.byteLength(stdout + stderr))
        const settled = await processTool.execute({ action: "stop", process_id: processID! }, ctx)
        expect(settled.metadata.snapshot).toEqual(finalOutput.metadata.snapshot)
        expect(settled.output).toContain(`Background process ${processID} already exited`)
      } finally {
        await ProcessSupervisor.disposeLiveProcessesUnder(project.path)
      }
    } })
  }, 30_000,
)

async function writeRunning(directory: string) {
  await fs.writeFile(path.join(directory, "running.cjs"),
    "process.stdout.write('BACKGROUND_READY\\n'); setInterval(() => {}, 1000);\n")
}

test("concurrent persistent shell starts reserve session capacity until the worker is registered", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { sessionID } = await context()
    const limit = PersistentShellRegistry.MAX_SHELLS_PER_SESSION
    const ready = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let held = 0
    const open = (shellID: string, pause: boolean) => PersistentShellRegistry.execute({
      sessionID, shellID, command: "echo ready", timeoutMs: 15_000, abort: new AbortController().signal,
      spawnInput: {
        shell: Shell.preferred(), cwd: project.path, env: process.env,
        async spawn(options) {
          const worker = await ProcessSupervisor.spawnHostShell(options)
          if (pause) {
            if (++held === limit) ready.resolve()
            await release.promise
          }
          return worker
        },
      },
    })
    const starting = Array.from({ length: limit }, (_, index) => open("worker-" + index, true))
    const all = Promise.all(starting)
    void all.catch(ready.reject)
    let overflow
    try {
      await ready.promise
      overflow = await open("next", false).catch(error => error.message)
    } finally {
      release.resolve()
    }
    expect((await all).map(item => item.stdout.trim())).toEqual(Array(limit).fill("ready"))
    expect(overflow).toBe(`Session ${sessionID} already has ${limit} active persistent shells; reset or close one before opening 'next'.`)
    expect(await PersistentShellRegistry.stop(sessionID, "worker-0")).toBe("worker-0")
    expect((await open("next", false)).exitCode).toBe(0)
    expect(PersistentShellRegistry.list(sessionID)).toHaveLength(limit)
  } })
})

test.each(["session", "registry"] as const)("retiring a %s settles a physical cold start and its waiting successor", async scope => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const { sessionID } = ctx
    const sibling = await context()
    const bash = await BashTool.init()
    const probe = { shell_id: "worker", command: "echo fresh", description: "Observe the session worker" }
    await bash.execute(probe, sibling)
    const ready = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const events: string[] = []
    const input = {
      sessionID, shellID: "worker", command: "echo ready", timeoutMs: 15_000, abort: new AbortController().signal,
      spawnInput: {
        shell: Shell.preferred(), cwd: project.path, env: process.env,
        async spawn(options: Parameters<typeof ProcessSupervisor.spawnHostShell>[0]) {
          const worker = await ProcessSupervisor.spawnHostShell(options)
          void worker.exited.then(() => events.push("exited"))
          ready.resolve()
          await release.promise
          return worker
        },
        async closeResources() { events.push("released") },
      },
    }
    const start = () => PersistentShellRegistry.execute(input).then(
      result => result.stdout.trim(), error => error.name,
    )
    const first = start()
    await ready.promise
    const second = start()
    const busy = new Set(PersistentShellRegistry.busySessionIDs()).has(sessionID)
    const retire = () => scope === "session"
      ? PersistentShellRegistry.disposeSession(sessionID)
      : PersistentShellRegistry.disposeAll("registry closed")
    const cleanup = retire().then(() => events.push("retired"))
    const joined = retire()
    const late = start()
    release.resolve()
    const results = await Promise.all([first, second, late])
    await Promise.all([cleanup, joined])
    expect({ busy, results, events }).toEqual({
      busy: true, results: ["AbortError", "AbortError", "AbortError"], events: ["exited", "released", "retired"],
    })
    await bash.execute(probe, sibling)
    expect(PersistentShellRegistry.find(sibling.sessionID, "worker")?.commandCount).toBe(scope === "session" ? 2 : 1)
    const again = await bash.execute(probe, ctx)
    expect(again.output).toContain("fresh")
    expect(PersistentShellRegistry.find(sessionID, "worker")).toMatchObject({ commandCount: 1, lastExitCode: 0 })
  } })
})

function waitForReleaseCommand(shell: string) {
  return detectPersistentShellFlavor(shell) === "powershell"
    ? "while (!(Test-Path -LiteralPath release.flag)) { Start-Sleep -Milliseconds 50 }"
    : "while [ ! -f release.flag ]; do sleep 0.05; done"
}

test("cancelling a queued shell input preserves its predecessor and the same worker for retry", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const shellID = "admission"
    const bash = await BashTool.init()
    const proc = await ProcessTool.init()
    const run = (command: string) => ({ command, description: "Check queue admission", shell_id: shellID })
    await bash.execute(run("echo ready"), ctx)
    const [worker] = PersistentShellRegistry.list(ctx.sessionID)
    const delay = detectPersistentShellFlavor(worker!.shell) === "powershell" ? "Start-Sleep -Milliseconds 500" : "sleep 0.5"
    const target = { sessionID: ctx.sessionID, shellID }
    const first = PersistentShellRegistry.writeInput({ ...target, data: delay + "; echo retained", waitMs: 10_000 })
    const cancel = new AbortController()
    const reason = new Error("Input withdrawn before admission")
    const queued = PersistentShellRegistry.writeInput({ ...target, data: "", eof: true, abort: cancel.signal })
    cancel.abort(reason)
    const observed = await queued.catch(error => error)
    const during = PersistentShellRegistry.find(ctx.sessionID, shellID)
    expect((await first)?.output.trim()).toBe("retained")
    expect(observed).toBe(reason)
    expect(during).toMatchObject({ pid: worker!.pid, busy: true })
    const cancelled = { ...ctx, abort: cancel.signal }
    await expect(proc.execute({ action: "stop", process_id: "shell:" + shellID }, cancelled)).rejects.toBe(reason)
    await expect(bash.execute({ ...run("echo cancelled"), reset_shell: true }, cancelled)).rejects.toBe(reason)
    const hold = waitForReleaseCommand(worker!.shell)
    const yielded = await bash.execute({ ...run(hold), yield_time_ms: 100, timeout: 30_000 }, ctx)
    expect(yielded.metadata).toMatchObject({ background: true, process_id: "shell:" + shellID, pid: worker!.pid })
    expect(yielded.output).toContain(`continues running in persistent shell (pid=${worker!.pid}, next_cursor=`)
    try {
      const active = await proc.execute({ action: "output", process_id: "shell:" + shellID }, ctx)
      await expect(proc.execute({ action: "input", process_id: "shell:" + shellID, input: "echo busy" }, ctx))
        .rejects.toThrow(`process_id='shell:${shellID}', cursor=${active.metadata.nextCursor}, wait_ms=15000`)
      const expired = await bash.execute({ ...run("echo expired"), timeout: 100 }, ctx).catch(error => error)
      expect(expired).toMatchObject({ name: "TimeoutError" })
      expect(PersistentShellRegistry.find(ctx.sessionID, shellID)).toMatchObject({ pid: worker!.pid, busy: true })
    } finally {
      await fs.writeFile(path.join(project.path, "release.flag"), "release")
    }
    const retry = await bash.execute(run("echo retried"), ctx)
    expect(retry.output).toContain("retried")
    expect(PersistentShellRegistry.find(ctx.sessionID, shellID)).toMatchObject({
      pid: worker!.pid, commandCount: 4, lastExitCode: 0,
    })
    const finished = await bash.execute(run("exit 7"), ctx)
    expect(finished.metadata).toMatchObject({ exit: 7, pid: worker!.pid, stoppedPersistentShellID: shellID })
  } })
})

test("persistent input keeps each queued command and the last page on the original shell", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const shellID = "receipts"
    const process_id = "shell:" + shellID
    const bash = await BashTool.init()
    const proc = await ProcessTool.init()
    const open = () => bash.execute({ command: "echo ready", shell_id: shellID, description: "Start a shell" }, ctx)
    await open()
    const payload = "X".repeat(256) + "LAST"
    const first = await proc.execute({
      action: "input", process_id, input: "echo " + payload, eof: true, wait_ms: 10_000, max_chars: 256,
    }, ctx)
    expect(first.metadata).toMatchObject({
      pageChars: 256, hasMore: true, snapshot: { status: "stopped", exitCode: 0, canAcceptInput: false },
    })
    const tail = await proc.execute({ action: "output", process_id, cursor: first.metadata.nextCursor }, ctx)
    const body = (text: string) => text.slice(text.indexOf("\n\n") + 2)
    expect((body(first.output) + body(tail.output)).trimEnd()).toBe(payload)
    expect(tail.metadata).toMatchObject({ hasMore: false, snapshot: { status: "stopped" } })
    expect(tail.output).toContain("shell_state: closed | command_status: stopped")

    await open()
    const silent = await proc.execute({ action: "input", process_id, input: "cd .", wait_ms: 10_000 }, ctx)
    expect(silent.metadata.snapshot).toMatchObject({ command: "cd .", status: "exited", exitCode: 0, canAcceptInput: true })
    expect(body(silent.output)).toBe("(command completed with no output)")
    const queued = await Promise.all(["first", "second"].map(data => PersistentShellRegistry.writeInput({
      sessionID: ctx.sessionID, shellID, data: "echo " + data, waitMs: 10_000,
    })))
    expect(queued.map(page => page?.output.trim())).toEqual(["first", "second"])
    const exit = await proc.execute({
      action: "input", process_id, input: "echo final; exit 7", wait_ms: 10_000,
    }, ctx)
    expect(body(exit.output).trim()).toBe("final")
    expect(exit.metadata.snapshot).toMatchObject({ status: "stopped", exitCode: 7 })

    await open()
    const shell = PersistentShellRegistry.list(ctx.sessionID)[0]!
    const delay = detectPersistentShellFlavor(shell.shell) === "powershell" ? "Start-Sleep -Milliseconds 500" : "sleep 0.5"
    const pending = await proc.execute({
      action: "input", process_id, input: delay + "; echo delivered", eof: true, wait_ms: 50,
    }, ctx)
    expect(pending.metadata.snapshot?.status).toBe("running")
    expect(pending.output).toContain("shell_state: busy | command_status: running")
    const deadline = performance.now() + 10_000
    let completed = pending
    let received = ""
    while (completed.metadata.snapshot?.status === "running" && performance.now() < deadline) {
      completed = await proc.execute({
        action: "output", process_id, cursor: completed.metadata.nextCursor, wait_ms: 10_000,
      }, ctx)
      if (completed.metadata.pageChars) received += body(completed.output)
    }
    expect(received.trim()).toBe("delivered")
    expect(completed.metadata.snapshot).toMatchObject({ status: "stopped", exitCode: 0, canAcceptInput: false })
  } })
})

test.each([
  ["timer", "after exceeding timeout 3000 ms"],
  ["caller", "Command cancelled by caller"],
  ["retirement", "Command cancelled because the persistent shell session closed"],
] as const)("a running persistent command keeps its first stop cause on %s", async (cause, message) => {
  await using project = await memoryDirectory()
  await fs.writeFile(path.join(project.path, "hold.cjs"),
    "process.stdout.write('ENTERED' + '.'.repeat(1024)); setInterval(() => {}, 1000)")
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const controller = new AbortController()
    const bash = await BashTool.init()
    const shell_id = "cause"
    const ready = await bash.execute({ shell_id, command: "echo ready", description: "Warm up worker" }, ctx)
    expect(ready.metadata.pid).toEqual(expect.any(Number))
    let retiring: Promise<void> | undefined
    const result = await bash.execute({
      shell_id, command: command("hold.cjs"), description: "Observe first stop cause", timeout: cause === "timer" ? 3000 : 15_000,
    }, {
      ...ctx, abort: controller.signal, extra: {
        bashOutputObserver({ output }: { output: string }) {
          if (!output.includes("ENTERED") || cause === "timer" || controller.signal.aborted) return
          if (cause === "retirement") retiring = PersistentShellRegistry.disposeSession(ctx.sessionID)
          controller.abort(new DOMException("Caller cancelled", "TimeoutError"))
        },
      },
    })
    await retiring
    expect(result.metadata).toMatchObject({
      shell_id, exit: null, pid: ready.metadata.pid, stoppedPersistentShellID: shell_id,
      termination: cause === "timer" ? "timeout" : "cancelled",
    })
    expect(result.output).toContain("ENTERED")
    expect(result.output).toContain(message)
  } })
}, 45_000)

const processModel = { providerID: "local-process", modelID: "session-prompt-owner-model" }

type ProcessCall = { id: string; name: string; arguments: Record<string, unknown> }

async function withProcessProvider(
  directory: string,
  run: (provider: ReturnType<typeof startControlledStreamingProvider>, calls: ProcessCall[]) => Promise<void>,
) {
  const calls: ProcessCall[] = []
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  try {
    await configurePermissionProject(directory, processModel, provider.apiURL)
    const config = controlledProviderDefinition(processModel.modelID, provider.apiURL)
    Object.assign(config.models![processModel.modelID]!, {
      reasoning: true, variants: { review: { reasoningEffort: "high" } },
    })
    await Instance.provide({
      directory, fn: () => Config.updateProjectPatch({ provider: { [processModel.providerID]: config } }),
    })
    await run(provider, calls)
  } finally {
    await provider.server.stop(true)
  }
}

async function withProcessInbox(directory: string, run: (sessionID: string, call: () => Tool.Context) => Promise<void>) {
  await withProcessProvider(directory, async () => {
    await Instance.provide({ directory, fn: async () => {
      const ctx = await context()
      const sessionID = ctx.sessionID
      const origin = await SessionPrompt.prompt({
        sessionID, agent: "coding", author: "user", model: processModel, variant: "review", noReply: true,
        parts: [{ type: "text", text: "Collect the two reports." }],
      })
      const call = () => ({ ...ctx, messageID: origin.info.id, callID: Identifier.ascending("call") })
      const owner = SessionPromptState.start(sessionID, directory)
      if (!owner) throw new Error("Expected an active parent")
      try {
        await run(sessionID, call)
      } finally {
        await PersistentShellRegistry.disposeSession(sessionID)
        await BackgroundProcessRegistry.disposeSession(sessionID)
        await SessionPromptState.finish(sessionID, owner, directory)
      }
    } })
  })
}

test.each([false, true])("a slow startup preserves the live background lease (tty=%s)", async tty => {
  await using project = await memoryDirectory()
  await writeRunning(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({
      permission_mode: "full_access",
      snapshot: false,
      ...(tty ? { sandbox: { mode: "full-access" } } : {}),
    })
    const ctx = await context()
    try {
      const result = await (await BashTool.init()).execute({
        command: command("running.cjs"), description: "Hand off the monitor after slow preparation",
        background: true, tty, timeout: 10_000,
      }, { ...ctx, extra: {
        async toolExecutionDeadlineObserver() {
          await Bun.sleep(2_400)
        },
      } })
      expect(result.metadata).toMatchObject({ background: true, exit: null, tty })
      const job = BackgroundProcessRegistry.list(ctx.sessionID)
      expect(job).toMatchObject([{ id: result.metadata.process_id, status: "running" }])
    } finally {
      await BackgroundProcessRegistry.disposeSession(ctx.sessionID)
    }
  } })
}, 60_000)

test.each([false, true])("background readiness outlasts the tool idle window and hands off a live process (tty=%s)", async tty => {
  await using project = await memoryDirectory()
  await writeRunning(project.path)
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({
        permission_mode: "full_access",
        snapshot: false,
        ...(tty ? { sandbox: { mode: "full-access" } } : {}),
        assistant: { activity: { session_tool_idle_ms: 1_000 } },
      })
      const ctx = await context()
      const { sessionID } = ctx
      calls.push({ id: "start", name: "bash", arguments: {
        command: command("running.cjs"), description: "Keep the monitor running", background: true, tty,
      } })
      try {
        await SessionHarnessDriver.open(sessionID).submit({
          type: "user_turn", text: "Start the monitor in the background.", agent: "coding", model: processModel, wait: true,
        })
        const history = await Session.messages({ sessionID })
        const start = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "start")
        if (start?.type !== "tool" || start.state.status !== "completed") throw new Error("Expected a startup receipt")
        const id = start.state.metadata.process_id
        expect(start.state.metadata).toMatchObject({ background: true, tty, exit: null })
        expect(BackgroundProcessRegistry.list(sessionID)).toMatchObject([{ id, status: "running" }])
        const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
        expect(next.messages.findLast(message => message.role === "tool")?.content).toBe(start.state.output)
        const progress = Database.use(db => db.select().from(ToolPartProgressTable).all())
          .find(row => row.request_part_id === start.id && row.metadata?.execution_deadline)
        expect(progress?.metadata?.execution_deadline).toMatchObject({
          deadline_at: expect.any(Number), settlement_deadline_at: expect.any(Number),
        })
        const tool = await ProcessTool.init()
        const page = await tool.execute({ action: "output", process_id: id, wait_ms: 10_000 }, ctx)
        expect(page.output).toContain("BACKGROUND_READY")
        const stopped = await tool.execute({ action: "stop", process_id: id }, ctx)
        expect(stopped.metadata.snapshot).toMatchObject({ id, status: "stopped" })
      } finally {
        await BackgroundProcessRegistry.disposeSession(sessionID)
      }
    } })
  })
}, 120_000)

test("a live command preview keeps whole characters in the first request after compaction", async () => {
  await using project = await memoryDirectory()
  await writeRunning(project.path)
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const { sessionID } = await context()
      const prefix = "echo ".padEnd(119, "x")
      const launch = prefix + "🌱\n" + command("running.cjs")
      calls.push({ id: "monitor", name: "bash", arguments: {
        command: launch, description: "Monitor the build", background: true,
      } })
      const port = SessionHarnessDriver.open(sessionID)
      const submit = (text: string) => port.submit({ type: "user_turn", text, agent: "coding", model: processModel, wait: true })
      try {
        using processes = spyOn(BackgroundProcessRegistry, "list")
        using shells = spyOn(PersistentShellRegistry, "list")
        await submit("Start the build monitor.")
        const [job] = BackgroundProcessRegistry.list(sessionID)
        expect(job).toMatchObject({ command: launch, status: "running" })
        await submit("Check the build monitor status.")
        const parentID = (await Session.messages({ sessionID })).find(row => row.info.role === "user")!.info.id
        const fold = await SessionCompaction.process({
          sessionID, parentID, model: processModel, auto: false, overflow: true, abort: AbortSignal.timeout(60_000),
        })
        expect(fold.status).toBe("completed")
        await submit("Which build monitor is running?")
        // The process is observed by this test, on the next input, in the ledger and after the fold.
        // Only the ledger and post-fold request need to discover unmentioned shells.
        expect(processes.mock.calls).toEqual([[sessionID], [sessionID], [sessionID], [sessionID]])
        expect(shells.mock.calls).toEqual([[sessionID], [sessionID]])
        const notice = (await Session.messages({ sessionID })).flatMap(row => row.parts).find(part =>
          part.type === "text" && SessionRuntimeContext.readEphemeralHandlesSnapshot(part.metadata))
        if (notice?.type !== "text") throw new Error("Expected the persisted process notice")
        const line = `- Background process process_id=${job!.id}: ${prefix}\n`
        expect(notice.text).toContain(line)
        const request = provider.promptRequests().at(-1)!.body as { messages: { role: string; content: unknown }[] }
        const user = request.messages.findLast(message => message.role === "user")
        expect(JSON.stringify(user?.content)).toContain(JSON.stringify(line).slice(1, -1))
      } finally {
        await BackgroundProcessRegistry.disposeSession(sessionID)
      }
    } })
  })
}, 120_000)

test("mission closure stops the first command and reopening delivers the new command's wake and output", async () => {
  await using project = await memoryProject("mission-command")
  await Instance.provide({ directory: project.path, fn: async () => {
    const missionID = "mission-command"
    const { id: sessionID } = await ensureMissionSession({
      missionID, defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const target = { missionID, sessionID }
    const flag = path.join(project.path, "release.flag")
    const bash = await BashTool.init()
    async function launch(report: string) {
      const origin = (await Session.messages({ sessionID })).findLast(row => row.info.role === "user")
      if (!origin) throw new Error("Expected the persisted opening message")
      const ctx = { ...await toolContext(sessionID), agent: "mission", messageID: origin.info.id }
      const job = await bash.execute({
        description: report, yield_time_ms: 100, timeout: 60_000,
        command: waitForReleaseCommand(Shell.preferred()) + "; echo " + report,
      }, ctx)
      expect(job.metadata.background).toBe(true)
      if (!job.metadata.process_id) throw new Error("Expected the issued process ID")
      return { id: job.metadata.process_id, ctx }
    }
    await openMissionThroughRealWake({ ...target, source: "mission.dispatch", requestID: "launch" })
    const previous = await launch("PreviousReport")
    const previousWait = BackgroundProcessRegistry.readOutput({
      sessionID, processID: previous.id, cursor: 0, waitMs: 30_000,
    })
    const closed = await closeMissionExecutionOperation({
      ...target, source: "mission.abort", requestID: "pause",
      provenance: { kind: "request", surface: "api", reason: "Pause the report" },
    })
    expect(closed.state).toBe("closed")
    expect((await previousWait)?.snapshot).toMatchObject({ id: previous.id, status: "stopped" })
    await openMissionThroughRealWake({ ...target, source: "mission.wake", requestID: "resume" })
    const owner = SessionPromptState.start(sessionID, project.path)
    if (!owner) throw new Error("Expected the reopened mission owner")
    try {
      const limit = AbortSignal.timeout(30_000)
      const current = await launch("CurrentReport")
      await fs.writeFile(flag, "release")
      const pending = () => SessionInbox.state(sessionID).nextTurn
      const request = "process-settled:" + current.id
      while (!pending().some(item => item.requestID === request) && !limit.aborted) await Bun.sleep(25)
      expect(pending().map(item => item.requestID)).toEqual([request])
      expect(pending()[0]!.textPreview).toContain("CurrentReport")
      const output = await (await ProcessTool.init()).execute({ action: "output", process_id: current.id }, current.ctx)
      expect(output.metadata.snapshot).toMatchObject({ id: current.id, status: "exited", exitCode: 0 })
      expect(output.output).toContain("CurrentReport")
    } finally {
      await BackgroundProcessRegistry.disposeSession(sessionID)
      await SessionPromptState.finish(sessionID, owner, project.path)
    }
  } })
}, 120_000)

test("a user quoting a process receipt still receives the lost handle after reopening", async () => {
  await using project = await memoryDirectory()
  await withProcessProvider(project.path, async provider => {
    const processID = "bg_interrupted_report"
    const sessionID = await Instance.provide({ directory: project.path, fn: async () => {
      const { sessionID } = await context()
      const origin = await SessionPrompt.prompt({
        sessionID, agent: "coding", author: "user", model: processModel, noReply: true,
        parts: [{ type: "text", text: "Start the report." }],
      })
      const messageID = Identifier.ascending("message")
      const now = Date.now()
      await Session.persistMessage({
        info: {
          sessionID, id: messageID, role: "assistant", parentID: origin.info.id, author: "coding", agent: "coding",
          ...processModel, path: { cwd: project.path, root: project.path }, time: { created: now, completed: now + 2 },
          finish: "stop", cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [{
          id: Identifier.ascending("part"), sessionID, messageID, type: "tool", tool: "bash", callID: "report",
          state: {
            status: "completed", input: { command: "report", background: true }, output: processID, title: "Report",
            metadata: { background: true, process_id: processID, exit: null }, time: { start: now, end: now + 1 },
          },
        }],
      })
      return sessionID
    } })
    await Instance.disposeAll()
    await Database.awaitEffectIdle(10_000)
    Database.close()
    await Instance.provide({ directory: project.path, fn: async () => {
      const text = "Did this report survive the restart?"
      await SessionPrompt.prompt({
        sessionID, agent: "coding", author: "user", model: processModel, parts: [{ type: "text", text }],
        extra: { backgroundWakeup: { kind: "process", processID, exitCode: 0 } },
      })
      const history = await Session.messages({ sessionID })
      const question = history.findLast(row => row.info.role === "user")!
      expect(question.info).toMatchObject({ author: "user", extra: { backgroundWakeup: { processID } } })
      const notices = question.parts.flatMap(part => {
        if (part.type !== "text") return []
        const snapshot = SessionRuntimeContext.readEphemeralHandlesSnapshot(part.metadata)
        return snapshot ? [{ text: part.text, lost: JSON.parse(snapshot).lostProcesses }] : []
      })
      expect(notices.map(entry => entry.lost)).toEqual([[processID]])
      expect(JSON.stringify(provider.promptRequests().at(-1)!.body)).toContain(JSON.stringify(notices[0]!.text).slice(1, -1))
      expect((await SessionContextDiagnostics.inspect(sessionID)).composition.userDetail.activeMessages).toBe(2)
    } })
  })
}, 120_000)

test.each(["launch", "list", "output"])("a delivered worker exit leaves only independently lost shells after %s", async observation => {
  await using project = await memoryDirectory()
  await withProcessProvider(project.path, async (provider, calls) => {
    calls.push(
      { id: "idle", name: "bash", arguments: {
        shell_id: "idle", command: "echo ready", description: "Open the second shell",
      } },
      { id: "report", name: "bash", arguments: {
        shell_id: "report", command: waitForReleaseCommand(Shell.preferred()) + "; echo ReportReady; exit 7",
        description: "Check the report", yield_time_ms: 100,
      } },
    )
    if (observation !== "launch") calls.push({
      id: "observe", name: "process",
      arguments: observation === "list" ? { action: "list" } : { action: "output", process_id: "shell:report" },
    })
    const resumeIndex = calls.length + 1
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const { sessionID } = await context()
      const port = SessionHarnessDriver.open(sessionID)
      try {
        await port.submit({ type: "user_turn", text: "Open the shells and check the report.", model: processModel, wait: true })
        expect(await PersistentShellRegistry.stop(sessionID, "idle")).toBe("idle")
        await fs.writeFile(path.join(project.path, "release.flag"), "release")
        const deadline = AbortSignal.timeout(60_000)
        while (!provider.promptRequests()[resumeIndex]) {
          deadline.throwIfAborted()
          await Bun.sleep(25)
        }
        await Array.fromAsync(port.events({ follow: true, stopWhenIdle: true, signal: deadline }))
        const history = await Session.messages({ sessionID })
        const wake = history.find(row => row.info.author === "process")!
        if (wake.info.role !== "user") throw new Error("Expected the process receipt")
        const receipt = wake.info.extra?.backgroundWakeup
        expect(receipt).toMatchObject({ shellID: "report", commandID: expect.any(String), closed: true, exitCode: 7 })
        const launch = history.flatMap(row => row.parts).find(part => part.type === "tool" && part.callID === "report")
        expect(launch).toMatchObject({ state: { metadata: { commandID: receipt.commandID } } })
        const updates = wake.parts.flatMap(part => {
          if (part.type !== "text") return []
          const snapshot = SessionRuntimeContext.readEphemeralHandlesSnapshot(part.metadata)
          return snapshot ? [{ text: part.text, lost: JSON.parse(snapshot).lostShells }] : []
        })
        expect(updates.map(update => update.lost)).toEqual([["idle"]])
        const request = JSON.stringify(provider.promptRequests()[resumeIndex]!.body)
        expect(request).toContain(JSON.stringify(updates[0]!.text).slice(1, -1))
        expect(request).toContain("ReportReady")
        if (observation === "launch") {
          await fs.unlink(path.join(project.path, "release.flag"))
          calls[provider.promptRequests().length] = { ...calls[1]!, id: "successor" }
          await port.submit({ type: "user_turn", text: "Restart the report.", model: processModel, wait: true })
          const successor = (await Session.messages({ sessionID })).find(row =>
            row.parts.some(part => part.type === "tool" && part.callID === "successor"),
          )!
          expect(await PersistentShellRegistry.stop(sessionID, "report")).toBe("report")
          // Replay the two persisted messages with the old receipt delivered late.
          const replay = SessionRuntimeContext.ephemeralHandlesUpdate({
            messages: [successor, wake], liveProcesses: [], liveShells: PersistentShellRegistry.list(sessionID),
            resolveSubagents: () => [],
          })
          expect(replay && JSON.parse(replay.snapshot).lostShells).toEqual(["report"])
        }
      } finally {
        await PersistentShellRegistry.disposeSession(sessionID)
      }
    } })
  })
}, 120_000)

test("the process inbox records the explicit review variant on its originating user input", async () => {
  await using project = await memoryDirectory()
  await withProcessInbox(project.path, async sessionID => {
    const messages = await Session.messages({ sessionID })
    expect(messages.at(-1)?.info).toMatchObject({ role: "user", model: processModel, variant: "review" })
  })
})

test("a background exit resumes the originating model variant on the wire", async () => {
  await using project = await memoryDirectory()
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const { sessionID } = await context()
      const port = SessionHarnessDriver.open(sessionID)
      calls.push({ id: "report", name: "bash", arguments: {
        command: waitForReleaseCommand(Shell.preferred()) + "; echo ReportReady",
        description: "Read the report when available", background: true, timeout: 90_000,
      } })
      try {
        await port.submit({ type: "user_turn", text: "Check the report.", model: processModel, variant: "review" })
        await fs.writeFile(path.join(project.path, "release.flag"), "release")
        const deadline = AbortSignal.timeout(60_000)
        while (!provider.promptRequests()[2]) {
          deadline.throwIfAborted()
          await Bun.sleep(25)
        }
        await Array.fromAsync(port.events({ follow: true, stopWhenIdle: true, signal: deadline }))
        const history = await Session.messages({ sessionID })
        const wake = history.find(row => row.info.role === "user" && row.info.author === "process")!
        expect(wake.parts.find(part => part.type === "text")?.text).toContain("ReportReady")
        const efforts = provider.promptRequests().map(({ body }) => (body as { reasoning_effort?: string }).reasoning_effort)
        expect(efforts).toEqual(["high", "high", "high"])
        expect(wake.info).toMatchObject({ model: processModel, variant: "review" })
        expect(history.at(-1)?.info).toMatchObject({ parentID: wake.info.id, variant: "review", finish: "stop" })
        const { toolDetail } = (await SessionContextDiagnostics.inspect(sessionID)).composition
        expect(toolDetail.activeToolCalls).toBe(1)
        expect(Object.fromEntries(toolDetail.tools.map(t => [t.tool, t.calls]))).toEqual({ bash: 1, process: 0 })
      } finally {
        await BackgroundProcessRegistry.disposeSession(sessionID)
      }
    } })
  })
}, 150_000)

test.each([false, true])("the process inbox receives the actual background handoff across the readiness boundary (tty=%s)", async tty => {
  await using project = await memoryDirectory()
  await withProcessInbox(project.path, async (sessionID, call) => {
    if (tty) await Config.updateProjectPatch({ sandbox: { mode: "full-access" } })
    const bash = await BashTool.init()
    const immediate = await bash.execute({
      command: "echo InlineReport", description: "Immediate report", background: true, tty,
    }, call())
    expect(immediate.metadata).toMatchObject({ background: true, tty })
    if (immediate.metadata.exit !== null) {
      expect(immediate.metadata.exit).toBe(0)
      expect(immediate.output).toContain("InlineReport")
    }
    const later = await bash.execute({
      command: waitForReleaseCommand(Shell.preferred()) + "; echo DeferredReport",
      description: "Deferred report", yield_time_ms: 100, timeout: 60_000, tty,
    }, call())
    expect(later.metadata).toMatchObject({ background: true, yielded: true, tty })
    const id = later.metadata.process_id!
    await fs.writeFile(path.join(project.path, "release.flag"), "release")
    const limit = AbortSignal.timeout(30_000)
    const pending = () => SessionInbox.state(sessionID).nextTurn
    const expected = [immediate, later].filter(result => result.metadata.exit === null)
      .map(result => "process-settled:" + result.metadata.process_id)
    while (!expected.every(requestID => pending().some(item => item.requestID === requestID)) && !limit.aborted) await Bun.sleep(25)
    expect(pending().map(item => item.requestID).sort()).toEqual(expected.sort())
    expect(pending().find(item => item.requestID === "process-settled:" + id))
      .toMatchObject({ model: processModel, variant: "review" })
    expect(pending().find(item => item.requestID === "process-settled:" + id)!.textPreview).toContain("DeferredReport")
    const proc = await ProcessTool.init()
    const ctx = call()
    const monitor = createToolExecutionBatchMonitor({ idleMs: 10_000, signal: ctx.abort })
    const failure = new Error("Receipt rejected")
    try {
      const failed = await executeCollectedToolCalls({
        calls: [{ toolName: "process", toolCallId: ctx.callID!, input: { action: "output", process_id: id } }],
        messages: [], monitor,
        tools: { process: tool({
          inputSchema: proc.parameters,
          execute: (input, { context }) => {
            if (!(context instanceof ToolResultDelivery)) throw new Error("Expected process delivery")
            return proc.execute(input, { ...ctx, delivery: context })
          },
        }) },
        onCompleted() { throw failure },
        onError() {},
      })
      expect(failed.outcomes).toMatchObject([{ status: "error", error: failure }])
      expect(pending().map(item => item.requestID).sort()).toEqual(expected)
    } finally {
      monitor.dispose()
    }
    const result = await proc.execute({ action: "output", process_id: id }, call())
    expect(result.metadata.snapshot).toMatchObject({ id, status: "exited", exitCode: 0 })
    expect(result.output).toContain("DeferredReport")
    const first = await (await ProcessTool.init()).execute({ action: "output", process_id: immediate.metadata.process_id! }, call())
    expect(first.metadata.snapshot).toMatchObject({ status: "exited", exitCode: 0 })
    expect(first.output).toContain("InlineReport")
  })
}, 120_000)

test.each(["pipe", "tty", "persistent"])("an expired %s lease wakes the owner until its terminal page is delivered", async mode => {
  await using project = await memoryDirectory()
  await withProcessInbox(project.path, async (sessionID, call) => {
    if (mode === "tty") await Config.updateProjectPatch({ sandbox: { mode: "full-access" } })
    const proc = await ProcessTool.init()
    const launch = await (await BashTool.init()).execute({
      command: waitForReleaseCommand(Shell.preferred()), description: "Collect a timed report",
      tty: mode === "tty", shell_id: mode === "persistent" ? "expired" : undefined,
      yield_time_ms: 100, leaseTimeout: 800,
    }, call())
    const process_id = launch.metadata.process_id!
    expect(launch.metadata).toMatchObject({ background: true, yielded: true, process_id: expect.any(String) })
    const delivery = new ToolResultDelivery()
    const read = (cursor: number) => proc.execute(
      { action: "output", process_id, cursor, wait_ms: 10_000 }, { ...call(), delivery },
    )
    const limit = AbortSignal.timeout(15_000)
    let page = await read(0)
    while (page.metadata.snapshot?.status === "running" && !limit.aborted) page = await read(page.metadata.nextCursor!)
    expect(page.metadata.snapshot).toMatchObject({ id: process_id, status: "stopped" })
    const pending = () => SessionInbox.state(sessionID).nextTurn
    const published = AbortSignal.timeout(5_000)
    while (!pending().length && !published.aborted) await Bun.sleep(50)
    expect(pending().map(item => item.metadata?.backgroundWakeup)).toMatchObject([{
      kind: mode === "persistent" ? "persistent_shell" : "process", processID: process_id,
      exitCode: page.metadata.snapshot?.exitCode, termination: "timeout",
    }])
    expect(pending()[0]?.textPreview).toContain("background lease expired")
    expect(page.metadata.snapshot).toMatchObject({ termination: "timeout" })
    expect(page.output).toContain("termination: timeout")
    const next = SessionInbox.enqueue({
      sessionID, requestID: "continue", parts: [{ type: "text", text: "Continue the review." }],
    }, { wakeup: false })
    delivery.delivered()
    expect(pending().map(item => item.id)).toEqual([next.item.id])
  })
}, 90_000)

test.each([false, true])("a waiting reader keeps the exit notice until delivery (persistent=%s)", async persistent => {
  await using project = await memoryDirectory()
  await withProcessInbox(project.path, async (sessionID, call) => {
    const launch = await (await BashTool.init()).execute({
      shell_id: persistent ? "pending" : undefined, yield_time_ms: 100, timeout: 60_000,
      command: waitForReleaseCommand(Shell.preferred()), description: "Wait for release",
    }, call())
    const id = launch.metadata.process_id!
    expect(launch.metadata.background).toBe(true)
    const delivery = new ToolResultDelivery()
    const options = { sessionID, delivery, waitMs: 30_000 }
    const pending = persistent
      ? PersistentShellRegistry.readOutput({ ...options, shellID: id })
      : BackgroundProcessRegistry.readOutput({ ...options, processID: id })
    await fs.writeFile(path.join(project.path, "release.flag"), "release")
    expect(await pending).toMatchObject({ output: "", nextCursor: 0, snapshot: { id, status: "exited", exitCode: 0 } })
    const notices = () => SessionInbox.state(sessionID).nextTurn
    const limit = AbortSignal.timeout(10_000)
    while (!notices().length && !limit.aborted) await Bun.sleep(25)
    const [notice] = notices()
    expect(notice).toMatchObject({ metadata: { backgroundWakeup: { processID: id, exitCode: 0 } } })
    const next = SessionInbox.enqueue({
      sessionID, requestID: "follow-up", parts: [{ type: "text", text: "Review the report." }],
    }, { wakeup: false })
    delivery.delivered()
    expect(notices().map(item => item.id)).toEqual([next.item.id])
  })
}, 90_000)

test.each(["evicted", "advanced", "reset"])("exit notification identifies an unavailable original command after it was %s", async mode => {
  await using project = await memoryDirectory()
  await withProcessInbox(project.path, async (sessionID, call) => {
    const shell = Shell.preferred()
    const command = waitForReleaseCommand(shell) + "; echo OriginalReport"
    const flag = path.join(project.path, "release.flag")
    const ctx = call()
    let id: string
    if (mode === "evicted") {
      const result = await (await BashTool.init()).execute({
        command, description: "Report before eviction", yield_time_ms: 100, timeout: 60_000,
      }, ctx)
      id = result.metadata.process_id!
      const limit = BackgroundProcessRegistry.MAX_ENTRIES_PER_SESSION
      for (let i = 0; i < limit; i++) BackgroundProcessRegistry.register({
        sessionID, id: `bg_held_${i}`, command: "report", description: "Report", pid: null,
        cwd: project.path, stop: async () => 0,
      })
      await fs.writeFile(flag, "release")
    } else {
      const publish = Promise.withResolvers<() => void>()
      const notify = BackgroundWakeup.bindProcessSettlement(ctx)
      const worker = {
        sessionID, shellID: "reports", abort: ctx.abort,
        spawnInput: { shell, cwd: project.path, env: process.env, spawn: ProcessSupervisor.spawnHostShell },
      }
      await PersistentShellRegistry.execute({
        ...worker, command, handoff: { afterMs: 100, leaseMs: 60_000, yielded: true },
        onBackgroundSettled(event) {
          publish.resolve(() => notify(event))
          return undefined
        },
      })
      await fs.writeFile(flag, "release")
      const deliver = await publish.promise
      const next = await PersistentShellRegistry.execute({
        ...worker, command: "echo Successor", timeoutMs: 60_000, reset: mode === "reset",
      })
      expect(next.stdout.trim()).toBe("Successor")
      id = "shell:reports"
      deliver()
    }
    const pending = () => SessionInbox.state(sessionID).nextTurn
    const limit = AbortSignal.timeout(30_000)
    while (!pending().length && !limit.aborted) await Bun.sleep(25)
    const [notice] = pending()
    expect(notice?.metadata).toMatchObject({ backgroundWakeup: { processID: id, exitCode: 0 } })
    expect(notice?.textPreview).toContain("OriginalReport")
    expect(notice?.textPreview).toContain("This handle no longer identifies the completed command.")
    if (mode === "evicted") {
      expect(BackgroundProcessRegistry.list(sessionID).map(row => row.status))
        .toEqual(Array(BackgroundProcessRegistry.MAX_ENTRIES_PER_SESSION).fill("running"))
    }
  })
}, 120_000)

test.each([
  "input", "deferred input", "reset", "unicode", "worker exit", "input exit", "active stop",
])("unclaimed shell commands keep their own notifications across %s", async mode => {
  await using project = await memoryDirectory()
  await withProcessInbox(project.path, async (sessionID, call) => {
    const shell_id = "reports"
    const process_id = "shell:" + shell_id
    const bash = await BashTool.init()
    const proc = await ProcessTool.init()
    const flag = path.join(project.path, "release.flag")
    const pending = () => SessionInbox.state(sessionID).nextTurn
    const exiting = mode === "worker exit" || mode === "input exit"
    async function commandReport(text: string, reset_shell: boolean, count: number) {
      const command = waitForReleaseCommand(Shell.preferred()) + "; echo " + text + (exiting && count === 2 ? "; exit 7" : "")
      if ((mode === "deferred input" || mode === "input exit") && count === 2) {
        const result = await proc.execute({ action: "input", process_id, input: command, wait_ms: 100 }, call())
        expect(result.metadata.snapshot).toMatchObject({ id: process_id, status: "running" })
      } else {
        const result = await bash.execute({
          shell_id, reset_shell, yield_time_ms: 100, timeout: 60_000, description: "Prepare a report", command,
        }, call())
        expect(result.metadata).toMatchObject({ process_id, background: true })
      }
      await fs.writeFile(flag, "release")
      const limit = AbortSignal.timeout(15_000)
      while (pending().length < count && !limit.aborted) await Bun.sleep(25)
      await fs.rm(flag)
      return pending()
    }
    if (mode === "active stop") {
      const active = await bash.execute({
        shell_id, command: waitForReleaseCommand(Shell.preferred()), yield_time_ms: 100, description: "Wait for an explicit stop",
      }, call())
      expect(active.metadata).toMatchObject({ process_id, yielded: true })
      const waiting = PersistentShellRegistry.readOutput({ sessionID, shellID: process_id, cursor: 0, waitMs: 15_000 })
      const stopped = await proc.execute({ action: "stop", process_id }, call())
      expect(stopped.metadata).toMatchObject({ stoppedPersistentShellID: shell_id })
      expect((await waiting)?.snapshot).toMatchObject({ id: process_id, status: "stopped", canAcceptInput: false })
    }
    const [first] = await commandReport("FirstReport", false, 1)
    expect(first?.sourceKind).toBe("tool_context")
    expect(first).toMatchObject({ model: processModel, variant: "review" })
    if (mode === "input") {
      const reply = await proc.execute({ action: "input", process_id, input: "echo Interactive", wait_ms: 10_000 }, call())
      expect(reply.output).toContain("Interactive")
      expect(pending().map(item => item.id)).toEqual([first!.id])
    }
    const suffix = "SecondReport".padStart(1199, "单")
    const text = mode === "unicode" ? "🧾" + suffix : "SecondReport"
    const notices = await commandReport(text, mode === "reset", 2)
    expect(notices).toMatchObject([
      { id: first!.id, requestID: first!.requestID, metadata: { backgroundWakeup: { commandCount: 1 } } },
      {
        sourceKind: "tool_context",
        model: processModel, variant: "review",
        metadata: { backgroundWakeup: {
          processID: process_id, exitCode: exiting ? 7 : 0, commandCount: mode === "reset" ? 1 : mode === "input" ? 3 : 2,
        } },
      },
    ])
    const reports = notices.map(notice => SessionInbox.literalText(notice.parts).split(/\r?\n/))
    expect(reports[0]).toContain("FirstReport")
    expect(reports[1]).toContain(mode === "unicode" ? "..." + suffix : text)
    const delivery = new ToolResultDelivery()
    const ctx = { ...call(), delivery }
    if (mode === "reset") {
      const stopped = await proc.execute({ action: "stop", process_id }, ctx)
      expect(stopped.metadata).toMatchObject({ stoppedPersistentShellID: shell_id })
    } else {
      const output = await proc.execute({ action: "output", process_id }, ctx)
      expect(output.output).toContain(text)
      if (exiting) expect(output.metadata.snapshot).toMatchObject({ status: "stopped", exitCode: 7, canAcceptInput: false })
    }
    expect(pending().map(item => item.id)).toEqual(notices.map(item => item.id))
    delivery.delivered()
    expect(pending().map(item => item.id)).toEqual([first!.id])
  })
}, 180_000)

test.each([false, true])("a large output window keeps absolute progress across handoff (tty=%s)", async tty => {
  await using project = await memoryDirectory()
  await fs.writeFile(path.join(project.path, "large.cjs"), [
    "const fs = require('node:fs')",
    "process.stdout.write('head'.repeat(4096) + '🙂' + 'z'.repeat(524287))",
    "const poll = setInterval(() => {",
    "  if (fs.existsSync('release.flag')) { clearInterval(poll); process.stdout.write('AFTER') }",
    "}, 50)",
  ].join("\n"))
  await withProcessProvider(project.path, async (_provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({
        permission_mode: "full_access",
        snapshot: false,
        ...(tty ? { sandbox: { mode: "full-access" } } : {}),
      })
      const ctx = await context()
      const chunks: string[] = []
      const started = await (await BashTool.init()).execute({
        command: command("large.cjs"), description: "Yield after output exceeds the window", tty, yield_time_ms: 6_000,
      }, { ...ctx, extra: { bashOutputObserver: ({ chunk }: { chunk: string }) => chunks.push(chunk) } })
      const process_id = started.metadata.process_id!
      const transcript = chunks.join("")
      const tool = await ProcessTool.init()
      try {
        const total = Buffer.byteLength(transcript)
        expect(started.metadata).toMatchObject({ yielded: true, background: true, tty, output_bytes: total })
        expect(transcript.length).toBeGreaterThan(524_288)
        const end = transcript.length
        const window = transcript.slice(-524_288).replace(/^[\uDC00-\uDFFF]/, "")
        const retainedBytes = Buffer.byteLength(window)
        calls.push({ id: "page", name: "process", arguments: { action: "output", process_id, max_chars: 256 } })
        await SessionHarnessDriver.open(ctx.sessionID).submit({
          type: "user_turn", text: "Read the first retained page.", agent: "coding", model: processModel, wait: true,
        })
        const history = await Session.messages({ sessionID: ctx.sessionID })
        const page = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "page")
        expect(page).toMatchObject({ state: { status: "completed", metadata: {
          truncated: true, hasMore: true, nextCursor: end - window.length + 256,
          snapshot: { outputBytes: total, retainedBytes, droppedBytes: total - retainedBytes },
        }, output: expect.stringContaining(window.slice(0, 256)) } })
        await fs.writeFile(path.join(project.path, "release.flag"), "go")
        const tail = await tool.execute({ action: "output", process_id, cursor: end, wait_ms: 10_000 }, ctx)
        expect(tail.output).toContain("AFTER")
        expect(tail.metadata.nextCursor).toBeGreaterThan(end)
      } finally {
        await tool.execute({ action: "stop", process_id }, ctx)
      }
    } })
  })
}, 90_000)

test("each process action reports the missing persistent shell handle to the next model step", async () => {
  await using project = await memoryDirectory()
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const { sessionID } = await context()
      const process_id = "shell:missing"
      calls.push(
        { id: "read", name: "process", arguments: { action: "output", process_id } },
        { id: "send", name: "process", arguments: { action: "input", process_id, input: "echo ready" } },
        { id: "stop", name: "process", arguments: { action: "stop", process_id } },
      )
      await SessionHarnessDriver.open(sessionID).submit({
        type: "user_turn", text: "Check the missing persistent shell.", agent: "coding", model: processModel, wait: true,
      })
      const history = await Session.messages({ sessionID })
      const tools = history.flatMap(message => message.parts.filter(part => part.type === "tool"))
      const message = `Persistent shell '${process_id}' was not found in session ${sessionID}.`
      expect(tools).toMatchObject(calls.map(call => ({
        callID: call.id, state: { status: "error", failure: { message } },
      })))
      const requests = provider.promptRequests()
      for (const index of calls.keys()) {
        const request = requests[index + 1]!.body as { messages: { role: string; content: string }[] }
        expect(request.messages.findLast(m => m.role === "tool")?.content).toContain(message)
      }
    } })
  })
}, 90_000)

test("live persistent output keeps complete characters in both streams and the persisted process page", async () => {
  await using project = await memoryDirectory()
  const streams = { stdout: "🙂".repeat(1024), stderr: "🪶".repeat(1024) + "!" }
  const bytes = Buffer.byteLength(streams.stdout + streams.stderr)
  await fs.writeFile(path.join(project.path, "stream.cjs"), [
    `process.stdout.write(${JSON.stringify(streams.stdout)})`,
    `process.stderr.write(${JSON.stringify(streams.stderr)})`,
    "const timer = setInterval(() => { if (require('node:fs').existsSync('release.flag')) clearInterval(timer) }, 25)",
  ].join("\n"))
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const ctx = await context()
      const live = { stdout: "", stderr: "" }
      let combined = ""
      let release: Promise<void> | undefined
      const result = await (await BashTool.init()).execute({
        shell_id: "symbols", command: command("stream.cjs"), description: "Observe both Unicode streams", timeout: 20_000,
      }, {
        ...ctx, extra: {
          bashOutputObserver({ stream, chunk }: { stream: keyof typeof streams; chunk: string }) {
            live[stream] += chunk
            combined += chunk
            if (live.stdout && live.stderr) {
              release ??= fs.writeFile(path.join(project.path, "release.flag"), "go")
            }
          },
        },
      })
      await release
      expect(result.metadata).toMatchObject({ exit: 0, output_bytes: bytes })
      calls.push({ name: "process", id: "symbols", arguments: { action: "output", process_id: "shell:symbols" } })
      await SessionHarnessDriver.open(ctx.sessionID).submit({
        type: "user_turn", text: "Read the two output streams.", agent: "coding", model: processModel, wait: true,
      })
      const history = await Session.messages({ sessionID: ctx.sessionID })
      const page = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "symbols")
      expect(page).toMatchObject({ state: { status: "completed", metadata: {
        nextCursor: streams.stdout.length + streams.stderr.length, snapshot: { outputBytes: bytes, retainedBytes: bytes },
      } } })
      expect(live).toEqual(streams)
      const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
      expect(next.messages.findLast(message => message.role === "tool")?.content.split("\n\n").at(-1)).toBe(combined)
    } })
  })
}, 90_000)

test.each(["output", "input", "script"] as const)("process %s waits through a quiet interval for the requested result", async action => {
  await using project = await memoryDirectory()
  await withProcessProvider(project.path, async (provider, calls) => {
    const directory = project.path
    await fs.writeFile(path.join(directory, "follow.cjs"), `
      const report = () => console.log("DELAYED_REPORT")
      process.stdin.once("data", () => setTimeout(report, 2000))
      const timer = setInterval(() => {
        if (require("node:fs").existsSync("release.flag")) {
          clearInterval(timer)
          report()
        }
      }, 50)
      console.log("MONITOR_READY")
    `)
    await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({
        permission_mode: "full_access", snapshot: false, assistant: { activity: { session_tool_idle_ms: 1_000 } },
      })
      const ctx = await context()
      const { sessionID } = ctx
      const started = await (await BashTool.init()).execute({
        command: command("follow.cjs"), description: "Prepare a delayed report", background: true,
      }, ctx)
      const process_id = started.metadata.process_id!
      let release: Promise<void> | undefined
      const unsubscribe = Bus.subscribe(Message.Event.PartUpdated, event => {
        const part = event.properties.part
        if (action !== "input" && part.type === "tool" && part.callID === "observe" && part.state.status === "running")
          release ??= Bun.sleep(action === "script" ? 4_000 : 2_000)
            .then(() => fs.writeFile(path.join(directory, "release.flag"), "go"))
      })
      try {
        const ready = await (await ProcessTool.init()).execute({ action: "output", process_id, wait_ms: 15_000 }, ctx)
        expect(ready.output).toContain("MONITOR_READY")
        const page = { action: "output", process_id, wait_ms: 15_000, cursor: ready.metadata.nextCursor }
        if (action === "script") {
          await fs.writeFile(path.join(directory, "source.txt"), "Current reading")
          calls.push({ id: "observe", name: "run_script", arguments: {
            timeout_ms: 15_000,
            code: `console.log("Waiting for the report")
              await new Promise(resolve => setTimeout(resolve, 2000))
              const source = await tools.read({ filePath: "source.txt" })
              const page = await tools.process(${JSON.stringify(page)})
              return [source.output, page.output]`,
          } })
        } else {
          calls.push({ id: "observe", name: "process", arguments: action === "output"
            ? page : { action, process_id, wait_ms: 15_000, input: "report\n" } })
        }
        await SessionHarnessDriver.open(sessionID).submit({
          type: "user_turn", text: "Wait for the next report.", agent: "coding", model: processModel, wait: true,
        })
        const part = (await Session.messages({ sessionID })).flatMap(m => m.parts)
          .find(p => p.type === "tool" && p.callID === "observe")
        if (part?.type === "tool" && part.state.status === "error") throw new Error(part.state.failure.message)
        if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a process result")
        expect(part.state.output).toContain("DELAYED_REPORT")
        const progress = Database.use(db => db.select().from(ToolPartProgressTable)
          .where(eq(ToolPartProgressTable.request_part_id, part.id))
          .orderBy(asc(ToolPartProgressTable.time_created), asc(ToolPartProgressTable.id)).all())
        const deadlines = progress.map(row => row.metadata?.execution_deadline)
        expect(deadlines).toEqual(progress.map(() => deadlines[0]))
        expect(deadlines[0]).toEqual({ deadline_at: expect.any(Number), settlement_deadline_at: expect.any(Number) })
        const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
        expect(next.messages.findLast(message => message.role === "tool")?.content).toBe(part.state.output)
        if (action === "script") {
          expect(progress.at(-1)?.metadata?.output).toContain("Waiting for the report")
          expect(part.state.output).toContain("Current reading")
          expect(part.state.metadata).toMatchObject({ rpcCalls: 2, hasResult: true })
        } else {
          expect(part.state.metadata.nextCursor).toBeGreaterThan(ready.metadata.nextCursor!)
          expect(part.state.metadata.snapshot).toMatchObject({ id: process_id, status: "running" })
        }
      } finally {
        unsubscribe()
        await release
        await BackgroundProcessRegistry.disposeSession(sessionID)
      }
    } })
  })
}, 120_000)

test("a persistent background lease expiring during readiness reaches the next streamed request", async () => {
  await using project = await memoryDirectory()
  const shell_id = "short-lease"
  await withProcessProvider(project.path, async (provider, calls) => {
    calls.push({ id: "short_lease", name: "bash", arguments: {
      command: waitForReleaseCommand(Shell.preferred()), description: "Wait for release", shell_id,
      background: true, timeout: 60_000, leaseTimeout: 300,
    } })
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const { sessionID } = await context()
      try {
        await SessionHarnessDriver.open(sessionID).submit({
          type: "user_turn", text: "Wait on the persistent shell for at most 300 ms in the background.",
          agent: "coding", model: processModel, wait: true,
        })
        const parts = (await Session.messages({ sessionID })).flatMap(message => message.parts)
        const receipt = parts.find(part => part.type === "tool" && part.callID === "short_lease")
        expect(receipt).toMatchObject({ state: { status: "completed", metadata: {
          stoppedPersistentShellID: shell_id, termination: "timeout", process_id: null, exit: null,
        } } })
        const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
        expect(next.messages.findLast(message => message.role === "tool")?.content).toContain("background lease 300 ms")
      } finally {
        await PersistentShellRegistry.disposeSession(sessionID)
      }
    } })
  })
}, 90_000)

test.each([true, false])("a persistent command keeps its background lease after handoff (explicit=%s)", async background => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const shell_id = "handoff"
    const bash = await BashTool.init()
    const description = "Wait for release"
    try {
      await bash.execute({ shell_id, description, command: "echo ready" }, ctx)
      const worker = PersistentShellRegistry.find(ctx.sessionID, shell_id)!
      const leaseTimeout = background ? 30_000 : 600
      const result = await bash.execute({
        command: waitForReleaseCommand(worker.shell), shell_id, description, leaseTimeout,
        ...(background ? { background, timeout: 1_000 } : { yield_time_ms: 100, timeout: 60_000 }),
      }, ctx)
      const id = "shell:" + shell_id
      expect(result.metadata).toMatchObject({ background: true, yielded: !background, process_id: id, pid: worker.pid })
      if (background) await fs.writeFile(path.join(project.path, "release.flag"), "release")
      const page = await PersistentShellRegistry.readOutput({
        sessionID: ctx.sessionID, shellID: id, cursor: worker.retainedChars, waitMs: 5_000,
      })
      expect(page?.snapshot).toMatchObject(background
        ? { id, status: "exited", exitCode: 0, canAcceptInput: true }
        : { id, status: "stopped", exitCode: null, canAcceptInput: false })
      expect(result.output).toContain(`background process lease timeout: ${leaseTimeout} ms`)
    } finally {
      await PersistentShellRegistry.disposeSession(ctx.sessionID)
    }
  } })
}, 60_000)

test("a queued persistent command reports the published deadline to the next model step", async () => {
  await using project = await memoryDirectory()
  const shell_id = "deadline"
  await withProcessProvider(project.path, async (provider, calls) => {
    calls.push(
      { id: "queued", name: "bash", arguments: {
        command: command("observe.cjs"), description: "Observe deadline after queue admission", shell_id, timeout: 5_000,
      } },
      { id: "retry", name: "bash", arguments: { command: "echo restarted", description: "Retry", shell_id } },
    )
    await fs.writeFile(path.join(project.path, "observe.cjs"),
      "require('node:fs').writeFileSync('entered.flag', 'started'); setInterval(() => {}, 1000)")
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const ctx = await context()
      const hold = waitForReleaseCommand(Shell.preferred())
      const first = await (await BashTool.init()).execute({
        command: hold, description: "Hold the same shell until the next tool has a deadline", shell_id, yield_time_ms: 100,
      }, ctx)
      const owner = PersistentShellRegistry.find(ctx.sessionID, shell_id)!.pid
      expect(owner).toEqual(expect.any(Number))
      expect(first.metadata).toMatchObject({ background: true, process_id: "shell:" + shell_id, pid: owner })
      let release: Promise<void> | undefined
      const unsubscribe = Bus.subscribe(Message.Event.PartUpdated, event => {
        const part = event.properties.part
        if (part.type === "tool" && part.callID === "queued" && part.state.status === "running" &&
            part.state.metadata?.execution_deadline) {
          release ??= Bun.sleep(1500).then(() => fs.writeFile(path.join(project.path, "release.flag"), "release"))
        }
      })
      try {
        await SessionHarnessDriver.open(ctx.sessionID).submit({
          type: "user_turn", text: "Run the command on the busy shell and retry after timeout.", agent: "coding", model: processModel, wait: true,
        })
      } finally {
        unsubscribe()
        await release
      }
      const tools = (await Session.messages({ sessionID: ctx.sessionID }))
        .flatMap(message => message.parts.filter(part => part.type === "tool"))
      const queued = tools.find(part => part.callID === "queued")!
      const progress = Database.use(db => db.select().from(ToolPartProgressTable).all())
      const deadline = progress.find(row => row.request_part_id === queued.id && row.metadata?.execution_deadline)
      expect(deadline?.metadata?.execution_deadline).toMatchObject({
        deadline_at: expect.any(Number), settlement_deadline_at: expect.any(Number),
      })
      expect(await fs.readFile(path.join(project.path, "entered.flag"), "utf8")).toBe("started")
      const current = PersistentShellRegistry.find(ctx.sessionID, shell_id)!
      expect(current.commandCount).toBe(1)
      expect(current.pid).toEqual(expect.any(Number))
      expect(tools.find(part => part.callID === "retry")?.state).toMatchObject({
        status: "completed", metadata: { exit: 0, shell_id, pid: current.pid }, output: expect.stringContaining("restarted"),
      })
      expect(queued.state).toMatchObject({
        status: "completed", metadata: { stoppedPersistentShellID: shell_id, exit: null, pid: owner },
        output: expect.stringContaining("execution deadline expired during persistent shell command"),
      })
      const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
      expect(next.messages.findLast(message => message.role === "tool")?.content).toContain(
        "execution deadline expired during persistent shell command",
      )
    } })
  })
}, 90_000)

test("process corrects a boolean cursor on the next streamed request and accepts a decimal string", async () => {
  await using project = await memoryDirectory()
  await writeRunning(project.path)
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const ctx = await context()
      try {
        const started = await (await BashTool.init()).execute({
          command: command("running.cjs"), description: "Check output pages", background: true,
        }, ctx)
        const process_id = started.metadata.process_id!
        const ready = await (await ProcessTool.init()).execute({ action: "output", process_id, wait_ms: 10_000 }, ctx)
        expect(ready.output).toContain("BACKGROUND_READY")
        calls.push(
          { id: "bad_page", name: "process", arguments: { action: "output", process_id, cursor: false } },
          { id: "first_page", name: "process", arguments: { action: "output", process_id, cursor: "0" } },
          { id: "finish_job", name: "process", arguments: { action: "stop", process_id } },
        )
        await SessionHarnessDriver.open(ctx.sessionID).submit({
          type: "user_turn", text: "Read the beginning of the job output, then stop it.",
          agent: "coding", model: processModel, wait: true,
        })
        const history = await Session.messages({ sessionID: ctx.sessionID })
        const results = history.flatMap(message => message.parts.filter(part => part.type === "tool"))
        expect(results.map(part => [part.callID, part.state.status])).toEqual([
          ["bad_page", "error"], ["first_page", "completed"], ["finish_job", "completed"],
        ])
        expect(results[1]?.state).toMatchObject({ output: expect.stringContaining("BACKGROUND_READY") })
        const second = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
        expect(second.messages.findLast(m => m.role === "tool")?.content).toContain("cursor")
      } finally {
        await BackgroundProcessRegistry.disposeSession(ctx.sessionID)
      }
    } })
  })
}, 120_000)

test("a skipped live list delivers usable output polling instructions to the next model step", async () => {
  await using project = await memoryDirectory()
  await writeRunning(project.path)
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const ctx = await context()
      const started = await (await BashTool.init()).execute({
        command: command("running.cjs"), description: "Observe a stable process list", background: true,
      }, ctx)
      const process_id = started.metadata.process_id!
      const tool = await ProcessTool.init()
      const ready = await tool.execute({ action: "output", process_id, wait_ms: 10_000 }, ctx)
      expect(ready.output).toContain("BACKGROUND_READY")
      const invalid = tool.parameters.safeParse({ action: "list", wait_ms: 15_000 })
      expect(invalid.error?.issues).toMatchObject([{ code: "unrecognized_keys", keys: ["wait_ms"] }])
      const polls = LIVE_PROCESS_POLL_SOFT_THRESHOLD + 1
      for (let i = 1; i <= polls; i++) calls.push({ id: `list_${i}`, name: "process", arguments: { action: "list" } })
      calls.push(
        { id: "follow", name: "process", arguments: { action: "output", process_id, wait_ms: 30_000 } },
        { id: "tail", name: "process", arguments: { action: "output", process_id, cursor: ready.metadata.nextCursor } },
        { id: "stop", name: "process", arguments: { action: "stop", process_id } },
      )
      await SessionHarnessDriver.open(ctx.sessionID).submit({
        type: "user_turn", text: "Observe the active job, read its output and stop it.", agent: "coding", model: processModel, wait: true,
      })
      const history = await Session.messages({ sessionID: ctx.sessionID })
      const tools = history.flatMap(message => message.parts.filter(part => part.type === "tool"))
      const warning = tools.find(part => part.callID === `list_${polls}`)?.state
      expect(warning).toMatchObject({ status: "error", metadata: { repeat_call_guard: { action: "soft_warn", count: polls } } })
      if (warning?.status !== "error") throw new Error("Expected a persisted process polling warning")
      const request = provider.promptRequests()[polls]!.body as { messages: { role: string; content: string }[] }
      expect(request.messages.findLast(m => m.role === "tool")?.content).toContain(warning.failure.message)
      expect(tools.find(part => part.callID === "follow")?.state).toMatchObject({
        status: "completed", output: expect.stringContaining("BACKGROUND_READY"),
        metadata: { nextCursor: ready.metadata.nextCursor, snapshot: { id: process_id, status: "running" } },
      })
      expect(tools.find(part => part.callID === "tail")?.state).toMatchObject({
        status: "completed", metadata: { pageChars: 0, hasMore: false },
        output: expect.stringContaining(`process_id="${process_id}", cursor=${ready.metadata.nextCursor} and wait_ms=30000`),
      })
      expect(warning.failure.message).toContain('action="output" with the process_id')
      expect(warning.failure.message).toContain("next_cursor as cursor")
    } })
  })
}, 120_000)

test("a long command keeps the live process and shell addressable in the list delivered to the model", async () => {
  await using project = await memoryDirectory()
  await writeRunning(project.path)
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const ctx = await context()
      const bash = await BashTool.init()
      await bash.execute({ command: "echo ready", shell_id: "monitor", description: "Prepare the monitor" }, ctx)
      const script = command("running.cjs") + "\n#\n".repeat(1_100) + "# End of monitoring script"
      const started = await bash.execute({ command: script, description: "Keep a monitor running", background: true }, ctx)
      const process_id = started.metadata.process_id!
      const tool = await ProcessTool.init()
      try {
        const ready = await tool.execute({ action: "output", process_id, wait_ms: 10_000 }, ctx)
        expect(ready.output).toContain("BACKGROUND_READY")
        const list = { action: "list" } as const
        using jobs = spyOn(BackgroundProcessRegistry, "list")
        using shells = spyOn(PersistentShellRegistry, "list")
        expect(await SessionHarnessDriver.open(ctx.sessionID).snapshot()).toMatchObject({
          activeBackgroundProcesses: 1, activePersistentShells: 1,
        })
        const full = await (await ProcessTool.init({ resultConsumer: "script" })).execute(list, ctx)
        expect(full.output).toContain(script)
        expect(jobs.mock.calls).toEqual([[ctx.sessionID]])
        expect(shells.mock.calls).toEqual([[ctx.sessionID]])
        calls.push({ id: "inventory", name: "process", arguments: list })
        await SessionHarnessDriver.open(ctx.sessionID).submit({
          type: "user_turn", text: "Identify the running process and the monitoring shell.", agent: "coding", model: processModel, wait: true,
        })
        const history = await Session.messages({ sessionID: ctx.sessionID })
        const part = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "inventory")
        if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed process list")
        const { output, metadata } = part.state
        expect(metadata).toMatchObject({ count: 2, truncated: true, processes: [{ id: process_id, status: "running" }],
          persistentShells: [{ shellID: "monitor", busy: false }] })
        expect(await fs.readFile(String(metadata.outputPath), "utf8")).toBe(full.output)
        const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
        expect(next.messages.findLast(message => message.role === "tool")?.content).toBe(output)
        const limited = await tool.execute(list, { ...ctx, executionSurface: Tool.executionSurface(["process"], []) })
        expect(limited.output.split("\n")).toEqual([
          "Background processes (2). Showing status only.",
          expect.stringMatching(new RegExp(`^- ${process_id} .*status=running`)),
          expect.stringMatching(/^- shell:monitor .*busy=false/),
        ])
        expect(output.split("\n").slice(0, 3)).toEqual(limited.output.split("\n"))
        expect(output).toContain(String(metadata.outputPath))
      } finally {
        await tool.execute({ action: "stop", process_id }, ctx)
      }
      expect(await SessionHarnessDriver.open(ctx.sessionID).snapshot()).toMatchObject({
        activeBackgroundProcesses: 0, activePersistentShells: 1,
      })
      expect(BackgroundProcessRegistry.list(ctx.sessionID)).toMatchObject([{ id: process_id, status: "stopped" }])
    } })
  })
}, 180_000)

test("reopened process lists recover active jobs and shells after their launch messages leave the window", async () => {
  await using project = await memoryDirectory()
  await writeRunning(project.path)
  await withProcessProvider(project.path, async (provider, calls) => {
    const { sessionID, job, invokedAt, endedAt } = await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const ctx = await context()
      const bash = await BashTool.init()
      await bash.execute({ command: "echo ready", description: "Keep an idle shell", shell_id: "idle" }, ctx)
      const started = await bash.execute({
        command: command("running.cjs"), description: "Run during the first listing", background: true,
      }, ctx)
      const job = started.metadata.process_id!
      const tool = await ProcessTool.init()
      const ready = await tool.execute({ action: "output", process_id: job, wait_ms: 10_000 }, ctx)
      expect(ready.output).toContain("BACKGROUND_READY")
      const run = SessionProcessor.createToolLoopState(ctx.sessionID)
      const definition = bindToolRepeatCallPolicy({}, tool.repeatCallPolicy!)
      const args = { action: "list" } as const
      const poll = (step: number) => SessionProcessor.RepeatedCallTestHooks.evaluateRepeatedToolCall(
        run, "process", args, Date.now(), String(step), definition, ctx.messageID,
      )
      for (let step = 1; step <= LIVE_PROCESS_POLL_SOFT_THRESHOLD; step++) {
        const check = poll(step)
        expect(check).toMatchObject({ action: "allow", count: step })
        check.recordCompletion?.(await tool.execute(args, ctx))
      }
      const before = PersistentShellRegistry.find(ctx.sessionID, "idle")!
      await fs.mkdir(path.join(project.path, "silent"))
      const invokedAt = Date.now()
      const changed = await bash.execute({ command: "cd silent", shell_id: "idle", description: "Move without output" }, ctx)
      expect(changed.metadata).toMatchObject({ exit: 0, output_bytes: 0 })
      const after = PersistentShellRegistry.find(ctx.sessionID, "idle")!
      expect({ count: after.commandCount, directory: path.basename(after.cwd), bytes: after.outputBytes }).toEqual({
        count: 2, directory: "silent", bytes: before.outputBytes,
      })
      expect(poll(LIVE_PROCESS_POLL_SOFT_THRESHOLD + 1)).toMatchObject({ action: "allow", count: 1 })
      calls.push(
        { id: "running", name: "process", arguments: { action: "output", process_id: job } },
        { id: "idle", name: "process", arguments: { action: "output", process_id: "shell:idle" } },
        { id: "before", name: "process", arguments: { action: "list" } },
        { id: "stop", name: "process", arguments: { action: "stop", process_id: job } },
        { id: "after", name: "process", arguments: { action: "list" } },
      )
      await SessionHarnessDriver.open(ctx.sessionID).submit({
        type: "user_turn", text: "Report the job before and after stopping it", agent: "coding", model: processModel, wait: true,
      })
      return { sessionID: ctx.sessionID, job, invokedAt, endedAt: after.lastUsedAt }
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory: project.path, fn: async () => {
      const history = await Session.messages({ sessionID })
      const window = (...ids: string[]) => history.filter(message => message.parts.some(part =>
        part.type === "tool" && part.tool === "process" && ids.includes(part.callID),
      ))
      const idle = history.flatMap(message => message.parts).find(part => part.type === "tool" && part.callID === "idle")
      if (idle?.type !== "tool" || idle.state.status !== "completed") throw new Error("Expected a completed shell read")
      const snapshot = idle.state.metadata.snapshot as { startedAt: number; endedAt: number }
      expect(snapshot).toMatchObject({ command: "cd silent", endedAt, exitCode: 0, canAcceptInput: true })
      expect(snapshot.startedAt).toBeGreaterThanOrEqual(invokedAt)
      expect(snapshot.startedAt).toBeLessThanOrEqual(endedAt)
      expect(idle.state.output).toContain("shell_state: idle | command_status: exited | exit_code: 0")
      expect(idle.state.output).toContain(`elapsed_ms: ${endedAt - snapshot.startedAt}`)
      const next = provider.promptRequests()[2]!.body as { messages: { role: string; content: string }[] }
      expect(next.messages.findLast(message => message.role === "tool")?.content).toBe(idle.state.output)
      const lists = window("before", "after")
      expect(lists.map(message => message.parts.find(part => part.type === "tool"))).toMatchObject(
        ["running", "stopped"].map(status => ({
          state: { status: "completed", metadata: {
            processes: [{ id: job, status }], persistentShells: [{ shellID: "idle", commandCount: 2 }],
          } },
        })),
      )
      const notices = [window("running", "idle"), lists.slice(0, 1), lists, window("before", "stop")].map(messages => {
        const notice = SessionRuntimeContext.ephemeralHandlesUpdate({
          messages, liveProcesses: BackgroundProcessRegistry.list(sessionID),
          liveShells: PersistentShellRegistry.list(sessionID), resolveSubagents: () => [],
        })
        return notice && JSON.parse(notice.snapshot)
      })
      const active = { lostProcesses: [job], lostShells: ["idle"] }
      const stopped = { lostProcesses: [], lostShells: ["idle"] }
      expect(notices).toMatchObject([active, active, stopped, stopped])
    } })
  })
})

test("an over-capacity session retains in-flight stop receipts and bounds the next model list", async () => {
  await using project = await memoryDirectory()
  await writeRunning(project.path)
  await withProcessProvider(project.path, async (provider, calls) => {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const ctx = await context()
      const { sessionID } = ctx
      const limit = BackgroundProcessRegistry.MAX_ENTRIES_PER_SESSION
      const jobs = Array.from({ length: limit }, (_, i) => BackgroundProcessRegistry.register({
        sessionID, id: `bg_pending_${i}`, command: "report", description: "Report", pid: null,
        cwd: project.path, stop: async () => 0,
      }))
      const started = await (await BashTool.init()).execute({
        command: command("running.cjs"), description: "Observe a busy session", background: true,
      }, ctx)
      const process_id = started.metadata.process_id!
      const tool = await ProcessTool.init()
      const ready = await tool.execute({ action: "output", process_id, wait_ms: 10_000 }, ctx)
      expect(ready.output).toContain("BACKGROUND_READY")
      expect(BackgroundProcessRegistry.list(sessionID).filter(row => row.status === "running")).toHaveLength(limit + 1)
      const [observer, stopped] = await Promise.all([
        tool.execute({ action: "output", process_id, cursor: ready.metadata.nextCursor, wait_ms: 30_000 }, ctx),
        tool.execute({ action: "stop", process_id }, ctx),
      ])
      expect(stopped.metadata.snapshot).toMatchObject({ id: process_id, status: "stopped" })
      expect(observer.metadata.snapshot).toEqual(stopped.metadata.snapshot)
      jobs.forEach((job, i) => job.markExited(i))
      calls.push({ id: "retained", name: "process", arguments: { action: "list" } })
      await SessionHarnessDriver.open(sessionID).submit({
        type: "user_turn", text: "Report the retained jobs.", agent: "coding", model: processModel, wait: true,
      })
      const history = await Session.messages({ sessionID })
      const part = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "retained")
      if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Expected a completed process list")
      const next = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
      expect(next.messages.findLast(message => message.role === "tool")?.content).toBe(part.state.output)
      expect(part.state.metadata.count).toBe(limit)
      expect(part.state.output.split("\n").sort()).toEqual(jobs.map((_, i) =>
        `- bg_pending_${i} (pid=unknown, tty=false, status=exited, exit=${i}, bytes=0): Report [report]`,
      ).sort())
    } })
  })
}, 180_000)

test("a concurrent wave across sessions retains the latest completed entries without another launch", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const limit = BackgroundProcessRegistry.MAX_TOTAL_ENTRIES
    const sessions = Array.from({ length: limit + 2 }, (_, i) => `ses_wave_${i}`)
    const jobs = sessions.map((sessionID, i) => BackgroundProcessRegistry.register({
      sessionID, id: `bg_wave_${i}`, command: "report", description: "Report", pid: null,
      cwd: project.path, stop: async () => 7,
    }))
    const listed = () => sessions.flatMap(id => BackgroundProcessRegistry.list(id))
    expect(listed().filter(row => row.status === "running")).toHaveLength(sessions.length)
    jobs.at(-1)!.markExited(0)
    expect(await jobs[0]!.stop("complete")).toBe(7)
    jobs.slice(1, -1).forEach(job => job.markExited(0))
    expect(listed().map(row => row.sessionID)).toEqual(sessions.slice(1, -1))
  } })
})

test("an explicit background stop and its concurrent observers retain the stopped receipt", async () => {
  await using project = await memoryProject()
  await writeRunning(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    try {
      const started = await (await BashTool.init()).execute({
        command: command("running.cjs"), description: "Stop an owned job", background: true, timeout: 10000,
      }, ctx)
      const processID = started.metadata.process_id!
      const processTool = await ProcessTool.init()
      const [first, second] = await Promise.all([
        processTool.execute({ action: "stop", process_id: processID }, ctx),
        processTool.execute({ action: "stop", process_id: started.metadata.pid! }, ctx),
      ])
      const final = await processTool.execute({ action: "output", process_id: processID }, ctx)
      expect(first.metadata.snapshot).toMatchObject({ id: processID, status: "stopped" })
      expect(first.metadata.snapshot!.exitCode).toBeNumber()
      expect(second.metadata.snapshot).toEqual(first.metadata.snapshot)
      expect(final.metadata.snapshot).toEqual(first.metadata.snapshot)
      expect(final.output).toContain(`status: stopped | exit_code: ${first.metadata.snapshot!.exitCode}`)
    } finally {
      await ProcessSupervisor.disposeLiveProcessesUnder(project.path)
    }
  } })
}, 30000)

test("fragmented process output retains exact pages across the rolling Unicode boundary", async () => {
  const sessionID = "ses_fragmented_pages"
  const processID = "bg_fragmented"
  const job = BackgroundProcessRegistry.register({
    sessionID, id: processID, pid: null, command: "report", description: "Pages", cwd: process.cwd(), stop: async () => 0,
  })
  try {
    const prefix = "x".repeat(8192)
    const retained = "界".repeat(255) + "🙂" + "z".repeat(BackgroundProcessRegistry.MAX_RETAINED_CHARS - 260) + "尾声"
    const text = prefix + "🙂" + retained
    for (const character of text) job.append(character)
    const page = (cursor: number) => BackgroundProcessRegistry.readOutput({ sessionID, processID, cursor, maxChars: 256 })
    const start = prefix.length + 2
    expect(await page(0)).toMatchObject({
      output: "界".repeat(255), nextCursor: start + 255, truncated: true, hasMore: true,
      snapshot: { droppedBytes: Buffer.byteLength(prefix + "🙂"), retainedBytes: Buffer.byteLength(retained) },
    })
    expect(await page(start + 256)).toMatchObject({ output: "🙂" + "z".repeat(254), nextCursor: start + 511 })
    const tail = await page(text.length - 2)
    expect(tail).toMatchObject({ output: "尾声", nextCursor: text.length, hasMore: false })
    const next = BackgroundProcessRegistry.readOutput({ sessionID, processID, cursor: text.length, waitMs: 5000 })
    job.append("✓")
    expect(await next).toMatchObject({ output: "✓", nextCursor: text.length + 1 })
  } finally {
    await BackgroundProcessRegistry.disposeSession(sessionID)
  }
})

test("exit reaches remaining readers with the complete tail after one withdraws", async () => {
  const sessionID = "ses_output_waiters"
  const id = "bg_output_waiters"
  const settled = Promise.withResolvers<unknown>()
  const job = BackgroundProcessRegistry.register({
    sessionID, id, pid: null, command: "report", description: "Report output", cwd: process.cwd(),
    stop: async () => 0, onExited: event => {
      settled.resolve(event)
      return undefined
    },
  })
  try {
    const text = "🙂" + "a".repeat(1599)
    job.append(text)
    const read = (abort?: AbortSignal) => BackgroundProcessRegistry.readOutput({
      sessionID, processID: id, cursor: text.length, waitMs: 15_000, abort,
    })
    const controller = new AbortController()
    const first = read(controller.signal)
    const remaining = [read(), read()]
    controller.abort()
    expect(await first).toMatchObject({ nextCursor: text.length, snapshot: { status: "running" } })
    job.markExited(7)
    for (const page of await Promise.all(remaining)) {
      expect(page).toMatchObject({ nextCursor: text.length, snapshot: { status: "exited", exitCode: 7 } })
    }
    expect(await settled.promise).toMatchObject({ snapshot: { id, status: "exited", exitCode: 7 }, outputTail: text })
  } finally {
    await BackgroundProcessRegistry.disposeSession(sessionID)
  }
})

test("numeric identifiers follow the current registration within a session and exact IDs retain history", async () => {
  const sessionID = "ses_process_reuse"
  const otherID = "ses_process_other"
  const job = { command: "inspect", description: "Inspect", cwd: process.cwd(), pid: 9876, stop: async () => 3 }
  const previous = BackgroundProcessRegistry.register({ ...job, sessionID, id: "bg_previous" })
  previous.markExited(0)
  BackgroundProcessRegistry.register({ ...job, sessionID, id: "bg_current" })
  BackgroundProcessRegistry.register({ ...job, sessionID: otherID, id: "bg_other" })
  try {
    const read = await BackgroundProcessRegistry.readOutput({ sessionID, processID: String(job.pid) })
    expect(read?.snapshot).toMatchObject({ id: "bg_current", status: "running" })
    const stopped = await BackgroundProcessRegistry.stop({ sessionID, processID: job.pid })
    expect(stopped?.snapshot).toMatchObject({ id: "bg_current", status: "stopped", exitCode: 3 })
    expect(BackgroundProcessRegistry.find(sessionID, "bg_previous")).toMatchObject({ status: "exited", exitCode: 0 })
    expect(BackgroundProcessRegistry.find(otherID, job.pid)).toMatchObject({ id: "bg_other", status: "running" })
  } finally {
    await BackgroundProcessRegistry.disposeSession(sessionID)
    await BackgroundProcessRegistry.disposeSession(otherID)
  }
})

test("failed cleanup reports its error and a later observed exit preserves its unknown code", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const processID = "bg_cleanup_error"
    const registration = BackgroundProcessRegistry.register({
      id: processID, sessionID: ctx.sessionID, pid: null, cwd: project.path, command: "inspect",
      description: "Observe a cleanup error", stop: async () => { throw new Error("cleanup timed out") },
    })
    try {
      const proc = await ProcessTool.init()
      await expect(proc.execute({ action: "stop", process_id: processID }, ctx)).rejects.toThrow("cleanup timed out")
      expect(BackgroundProcessRegistry.find(ctx.sessionID, processID)?.status).toBe("running")
      registration.markExited(null)
      const final = await proc.execute({ action: "output", process_id: processID }, ctx)
      expect(final.output).toContain("status: exited | exit_code: unavailable")
    } finally {
      await BackgroundProcessRegistry.disposeSession(ctx.sessionID)
    }
  } })
})

test("a real live background snapshot retains its current lease and exact owned cleanup", async () => {
  await using project = await memoryProject()
  await writeRunning(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    try {
      const ctx = await context()
      let observedOutput = ""
      ctx.extra = { bashOutputObserver: ({ output }: { output: string }) => { observedOutput = output } }
      const result = await (await BashTool.init()).execute({ command: command("running.cjs"),
        description: "Observe a live background command", background: true, timeout: 10_000 }, ctx)
      const initialOutput = observedOutput
      expect({ ...result.metadata }).toMatchObject({ background: true, exit: null, pid: expect.any(Number), process_id: expect.any(String) })
      expect(result.metadata.output_bytes).toBe(Buffer.byteLength(initialOutput))
      expect(result.output).toBe(shellResultOutput(initialOutput ? JSON.stringify({ stdout: initialOutput, stderr: "" }, null, 2) : "", null, [
        `background process_id: ${result.metadata.process_id}`,
        `bash tool returned while command continues running in background (pid=${result.metadata.pid})`,
        "background process lease timeout: 3600000 ms",
        "OpenCorvus will terminate this process tree when the lease expires unless you stop it first",
        `use the 'process' tool with action='output', 'input', or 'stop' and process_id='${result.metadata.process_id}' to interact with or stop this process`,
      ]))
      const observed = await (await ProcessTool.init()).execute({ action: "output", process_id: result.metadata.process_id!, wait_ms: 15_000 }, ctx)
      expect(observed.metadata.snapshot).toMatchObject({ id: result.metadata.process_id, sessionID: ctx.sessionID,
        pid: result.metadata.pid, status: "running", exitCode: null })
      expect(observed.output).toContain("BACKGROUND_READY\n")
      if (result.metadata.pid === null) throw new Error("Expected the running process identifier")
      expect(await ProcessSupervisor.disposeLiveProcessesUnder(project.path))
        .toEqual({ disposed: 1, pids: [result.metadata.pid] })
    } finally { await ProcessSupervisor.disposeLiveProcessesUnder(project.path) }
  } })
}, 30_000)

test.each([
  [true, undefined],
  [true, 10_000],
  [false, 10_000],
] as const)("a foreground cancellation keeps partial output before handoff (tty=%s, yield=%s)", async (tty, yieldTime) => {
  await using project = await memoryProject()
  await writeRunning(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    if (tty) await Config.updateProjectPatch({ sandbox: { mode: "full-access" } })
    const controller = new AbortController()
    const ctx = await context()
    try {
      const result = await (await BashTool.init()).execute({
        command: command("running.cjs"), description: "Cancel on output before handoff",
        tty, yield_time_ms: yieldTime, timeout: 15_000,
      }, {
        ...ctx, abort: controller.signal,
        extra: { bashOutputObserver({ output }: { output: string }) {
          if (output.includes("BACKGROUND_READY")) controller.abort()
        } },
      })
      expect(result.metadata).toMatchObject({ tty, termination: "cancelled", background: false, yielded: false })
      expect(result.output).toContain("BACKGROUND_READY")
    } finally {
      await BackgroundProcessRegistry.disposeSession(ctx.sessionID)
    }
  } })
}, 40_000)

test.each(["lease", "abort"] as const)("a real background %s returns after its original physical settlement", async (reason) => {
  await using project = await memoryProject()
  await writeRunning(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    const controller = new AbortController(), ctx = await context()
    ctx.abort = controller.signal
    let observedOutput = ""
    ctx.extra = { bashOutputObserver: ({ output }: { output: string }) => {
      observedOutput = output
      if (reason === "abort" && output === "BACKGROUND_READY\n") controller.abort()
    } }
    try {
      const result = await (await BashTool.init()).execute({ command: command("running.cjs"),
        description: "Observe background physical settlement", background: true, timeout: 10_000,
        ...(reason === "lease" ? { leaseTimeout: 1000 } : {}),
      }, ctx)
      // A lease includes native startup and can expire before the first byte.
      // Abort is instead triggered by the actual readiness output above.
      if (reason === "abort") expect(observedOutput).toBe("BACKGROUND_READY\n")
      else expect(["", "BACKGROUND_READY\n"]).toContain(observedOutput)
      expect(result.metadata).toMatchObject({ termination: reason === "lease" ? "timeout" : "cancelled" })
      expect({ ...result.metadata }).toMatchObject({ background: true, exit: expect.any(Number), pid: expect.any(Number),
        process_id: expect.any(String), output_bytes: Buffer.byteLength(observedOutput) })
      if (result.metadata.exit === null) throw new Error("Expected the settled command exit code")
      expect(result.output).toBe(shellResultOutput(observedOutput ? JSON.stringify({ stdout: observedOutput, stderr: "" }, null, 2) : "",
        result.metadata.exit, terminalReceipt(result.metadata.exit, result.metadata.pid, result.metadata.process_id,
          reason === "lease" ? "background process exceeded lease before readiness window" : "background process aborted before readiness window")))
      expect(result.metadata.output).toBe(result.output)
      expect(BackgroundProcessRegistry.find(ctx.sessionID, result.metadata.process_id!)).toMatchObject({
        status: "stopped", exitCode: result.metadata.exit,
      })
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
      if (result.metadata.pid === null) throw new Error("Expected the project-owned process identifier")
      return { projectID, pid: result.metadata.pid }
    } })))
    expect(new Set(results.map(result => result.projectID)).size).toBe(2)
    for (const [index, project] of [first, second].entries()) {
      expect(await ProcessSupervisor.disposeLiveProcessesUnder(project.path)).toEqual({ disposed: 1, pids: [results[index]!.pid] })
    }
  } finally { await Promise.all([first, second].map(project => ProcessSupervisor.disposeLiveProcessesUnder(project.path))) }
}, 30_000)

test("repeated input compares complete replies and starts a fresh run after each partial page", async () => {
  await using project = await memoryProject()
  await fs.writeFile(path.join(project.path, "ledger.cjs"), [
    "const lines = require('node:readline').createInterface({ input: process.stdin })",
    "const counts = new Map()",
    "lines.on('line', mode => {",
    "  const n = (counts.get(mode) || 0) + 1",
    "  counts.set(mode, n)",
    "  const value = mode === 'stable' ? 1 : mode === 'alternating' ? n % 2 : n",
    "  const extra = mode === 'paged' ? 'x'.repeat(300) : ''",
    "  process.stdout.write('凭证🙂' + value + extra + '\\n')",
    "})",
  ].join("\n"))
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    try {
      const started = await (await BashTool.init()).execute({
        command: command("ledger.cjs"), description: "Collect interactive receipts", background: true, timeout: 10_000,
      }, ctx)
      const tool = await ProcessTool.init()
      const definition = bindToolRepeatCallPolicy({}, tool.repeatCallPolicy!)
      for (const [mode, allowed] of [["advancing", 8], ["stable", 3], ["alternating", 7], ["paged", 8]] as const) {
        const run = SessionProcessor.createToolLoopState(ctx.sessionID)
        const args = { action: "input" as const, process_id: started.metadata.process_id!,
          input: mode + "\n", wait_ms: 5000, max_chars: 256 }
        const actions: string[] = []
        for (let step = 1; step <= Math.min(allowed + 1, 8); step++) {
          const decision = SessionProcessor.RepeatedCallTestHooks.evaluateRepeatedToolCall(
            run, "process", args, Date.now(), String(step), definition,
          )
          actions.push(decision.action)
          if (decision.action !== "allow" && decision.action !== "advisory_allow") break
          const result = await tool.execute(args, ctx)
          const value = mode === "stable" ? 1 : mode === "alternating" ? step % 2 : step
          expect(result.output).toContain("凭证🙂" + value)
          if (mode === "paged") {
            expect(result.metadata).toMatchObject({ hasMore: true, pageChars: args.max_chars })
            expect(decision.count).toBe(1)
          }
          const reminder = decision.recordCompletion?.(result)
          if (step > allowed) {
            expect(reminder).toEqual(expect.any(String))
            expect(reminder).toBe(decision.message)
          }
        }
        expect(actions).toEqual([...Array(allowed).fill("allow"), ...(allowed < 8 ? ["advisory_allow"] : [])])
      }
    } finally {
      await BackgroundProcessRegistry.disposeSession(ctx.sessionID)
      await ProcessSupervisor.disposeLiveProcessesUnder(project.path)
    }
  } })
}, 30_000)

test("process action='input' streams interactive stdin lines, supports EOF exit, and rejects writes to exited or foreign processes", async () => {
  await using project = await memoryProject()
  await fs.writeFile(
    path.join(project.path, "repl.cjs"),
    [
      "const readline = require('readline');",
      "process.stdout.write('REPL_READY\\n');",
      "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
      "rl.on('line', (line) => {",
      "  process.stdout.write(`ECHO:${line.toUpperCase()}\\n`);",
      "});",
      "rl.on('close', () => {",
      "  process.stdout.write('REPL_BYE\\n');",
      "  process.exit(0);",
      "});",
    ].join("\n"),
  )
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      try {
        const ctx = await context("conversation")
        const foreignCtx = await context("conversation")
        const bash = await BashTool.init()
        const proc = await ProcessTool.init()

        const started = await bash.execute(
          { command: command("repl.cjs"), description: "Start interactive REPL", background: true, timeout: 10_000 },
          ctx,
        )
        const processID = started.metadata.process_id!
        expect(processID).toBeDefined()
        expect(started.output).toContain("REPL_READY")

        const listed = await proc.execute({ action: "list" }, ctx)
        expect(listed.metadata.processes?.[0]).toMatchObject({
          id: processID,
          status: "running",
          canAcceptInput: true,
        })

        // Cross-session isolation rejects foreign session stdin write
        await expect(
          proc.execute({ action: "input", process_id: processID, input: "hack\n" }, foreignCtx),
        ).rejects.toThrow("was not found in session")

        // First interactive line produces immediate response
        const first = await proc.execute(
          { action: "input", process_id: processID, input: "hello world\n", wait_ms: 5_000 },
          ctx,
        )
        expect(first.output).toContain("ECHO:HELLO WORLD")
        expect(first.metadata.snapshot).toMatchObject({ id: processID, status: "running", canAcceptInput: true })
        expect(first.metadata.hasMore).toBe(false)
        const long = await proc.execute(
          { action: "input", process_id: processID, input: "a".repeat(300) + "\n", wait_ms: 5000, max_chars: 256 },
          ctx,
        )
        expect(long.metadata).toMatchObject({ hasMore: true, truncated: false })
        expect(long.output).toContain("has_more: true")
        const rest = await proc.execute(
          { action: "output", process_id: processID, cursor: long.metadata.nextCursor, max_chars: 256 },
          ctx,
        )
        expect(rest.output.split("\n\n").at(-1)).toBe("A".repeat(49) + "\n")
        expect(rest.metadata.hasMore).toBe(false)

        // Second line + EOF triggers graceful close and exit 0
        const closing = await proc.execute(
          { action: "input", process_id: processID, input: "final line\n", eof: true, wait_ms: 5_000 },
          ctx,
        )
        expect(closing.output).toContain("ECHO:FINAL LINE")
        let finalOutput = closing.output
        let currentCursor = closing.metadata.nextCursor
        let finalStatus = closing.metadata.snapshot?.status
        let finalExitCode = closing.metadata.snapshot?.exitCode
        let finalCanAcceptInput = closing.metadata.snapshot?.canAcceptInput
        for (let i = 0; i < 4 && (finalStatus === "running" || !finalOutput.includes("REPL_BYE")); i++) {
          const tail = await proc.execute(
            { action: "output", process_id: processID, cursor: currentCursor, wait_ms: 3_000 },
            ctx,
          )
          finalOutput += tail.output
          currentCursor = tail.metadata.nextCursor
          finalStatus = tail.metadata.snapshot?.status
          finalExitCode = tail.metadata.snapshot?.exitCode
          finalCanAcceptInput = tail.metadata.snapshot?.canAcceptInput
        }
        expect({ status: finalStatus, exitCode: finalExitCode, canAcceptInput: finalCanAcceptInput }).toEqual({
          status: "exited",
          exitCode: 0,
          canAcceptInput: false,
        })
        expect(finalOutput).toContain("REPL_BYE")

        // Writing to an exited process returns an explicit error
        await expect(
          proc.execute({ action: "input", process_id: processID, input: "late\n" }, ctx),
        ).rejects.toThrow("cannot accept stdin input")
      } finally {
        await ProcessSupervisor.disposeLiveProcessesUnder(project.path)
      }
    },
  })
}, 30_000)

test.each(["explicit", "yield"] as const)("expired tool deadline settles the %s pipe before handoff", async (mode) => {
  await using project = await memoryProject("pipe-handoff-deadline")
  await writeRunning(project.path)
  await Instance.provide({ directory: project.path, fn: async () => {
    const ctx = await context()
    const bash = await BashTool.init()
    let deadlineAt = 0
    ctx.extra = { toolExecutionDeadlineObserver: async (deadline: { deadlineAt: number }) => {
      deadlineAt = deadline.deadlineAt
    } }
    const now = Date.now
    using clock = spyOn(Date, "now").mockImplementation(now)
    using readiness = spyOn(ShellTimeout, "waitForBackgroundReadiness").mockImplementation(async () => {
      clock.mockReturnValueOnce(deadlineAt)
    })
    try {
      const result = await bash.execute({
        command: command("running.cjs"), description: "Observe a timed out readiness window", timeout: 10000,
        ...(mode === "explicit" ? { background: true } : { yield_time_ms: 100 }),
      }, ctx)
      expect(result.metadata).toMatchObject({ termination: "timeout", exit: expect.any(Number), yielded: false })
      if (mode === "explicit") {
        expect(BackgroundProcessRegistry.find(ctx.sessionID, result.metadata.process_id!)).toMatchObject({
          status: "stopped", exitCode: result.metadata.exit,
        })
      }
    } finally {
      await ProcessSupervisor.disposeLiveProcessesUnder(project.path)
    }
  } })
}, 30000)
