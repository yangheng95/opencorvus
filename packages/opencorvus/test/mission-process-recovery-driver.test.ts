import { expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { observeRuntimeProcessOccurrence, type RuntimeProcessOccurrenceInfo } from "@/runtime/process-occurrence"
import { missionProcessRecoveryFrontierDigest } from "@/session/mission-process-recovery-schema"
import { controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"

type WorkerMode =
  | "live-owner"
  | "writeahead-blocked"
  | "recovery-run"
  | "close-route"
  | "delete-route-blocked"
  | "host-driver"

const WORKER_STAGE_MS = 45_000

function fixture(label: string) {
  const root = mkdtempSync(path.join(tmpdir(), `opencorvus-mission-recovery-${label}-`))
  const home = path.join(root, "home")
  const projectPath = path.join(root, "project")
  const barrier = path.join(root, "barrier")
  mkdirSync(home, { recursive: true })
  mkdirSync(projectPath, { recursive: true })
  mkdirSync(barrier, { recursive: true })
  const initialized = Bun.spawnSync(["git", "init"], { cwd: projectPath, stdout: "pipe", stderr: "pipe" })
  if (initialized.exitCode !== 0) throw new Error(initialized.stderr.toString())
  const provider = startControlledStreamingProvider()
  const configDir = path.join(projectPath, ".opencorvus")
  mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(path.join(configDir, "opencorvus.jsonc"), JSON.stringify({
    model: "mission-recovery-driver-test/recovery-model",
    provider: { "mission-recovery-driver-test": controlledProviderDefinition("recovery-model", provider.apiURL) },
  }))
  return { root, home, projectPath, barrier, provider, databasePath: path.join(home, "data", "opencorvus.db") }
}

function startWorker(
  mode: WorkerMode,
  input: ReturnType<typeof fixture>,
  options: {
    label?: string
    deadlineMilliseconds?: number
    callerAbortMilliseconds?: number
    callerAbortKind?: "typed"
  } = {},
) {
  const child = Bun.spawn(
    [
      process.execPath,
      `--config=${path.join(import.meta.dir, "empty-bunfig.toml")}`,
      path.join(import.meta.dir, "fixture", "mission-process-recovery-driver-worker.ts"),
      mode,
      input.projectPath,
      input.barrier,
      options.label ?? "first",
      String(options.deadlineMilliseconds ?? 0),
      String(options.callerAbortMilliseconds ?? 0),
      options.callerAbortKind ?? "ordinary",
    ],
    {
      cwd: path.resolve(import.meta.dir, "../../.."),
      env: { ...process.env, OPENCORVUS_HOME: input.home },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  return {
    child,
    loaded: () => fs.existsSync(path.join(input.barrier, `loaded-${child.pid}.json`)),
    stdout: new Response(child.stdout).text(),
    stderr: new Response(child.stderr).text(),
  }
}

function workerExited(started: ReturnType<typeof startWorker>) {
  return started.child.exitCode !== null || started.child.signalCode != null
}

function workerFailure(message: string, started: ReturnType<typeof startWorker>, stdout: string, stderr: string) {
  const termination = started.child.signalCode ? `signal ${started.child.signalCode}` : `exit ${started.child.exitCode}`
  return new Error(
    `${message} (${termination})\nSTDERR TAIL:\n${stderr.slice(-2000)}\nSTDOUT TAIL:\n${stdout.slice(-1000)}\nFULL STDERR:\n${stderr}\nFULL STDOUT:\n${stdout}`,
  )
}

async function finishWorker(started: ReturnType<typeof startWorker>, mode: WorkerMode) {
  const [exitCode, stdout, stderr] = await Promise.all([started.child.exited, started.stdout, started.stderr])
  if (exitCode !== 0) throw workerFailure(`Mission ${mode} worker failed`, started, stdout, stderr)
  return stdout
}

async function waitForWorker(started: ReturnType<typeof startWorker>, target: string, ready: () => boolean) {
  // A cold worker imports the application before it can begin the requested operation.
  let loading = !started.loaded()
  let deadline = Date.now() + WORKER_STAGE_MS
  while (!ready()) {
    if (workerExited(started)) {
      const [stdout, stderr] = await Promise.all([started.stdout, started.stderr])
      throw workerFailure(`Mission worker exited before ${target}`, started, stdout, stderr)
    }
    if (loading && started.loaded()) {
      loading = false
      deadline = Date.now() + WORKER_STAGE_MS
    }
    if (Date.now() >= deadline) {
      started.child.kill()
      const [stdout, stderr] = await Promise.all([started.stdout, started.stderr, started.child.exited])
      throw workerFailure(`Timed out waiting for ${loading ? "worker imports" : target}`, started, stdout, stderr)
    }
    await Bun.sleep(10)
  }
}

function waitForFile(file: string, started: ReturnType<typeof startWorker>) {
  return waitForWorker(started, file, () => fs.existsSync(file))
}

function waitForProviderRequests(
  provider: ReturnType<typeof startControlledStreamingProvider>,
  count: number,
  started: ReturnType<typeof startWorker>,
) {
  return waitForWorker(started, `Provider request ${count}`, () => provider.promptRequests().length >= count)
}

test("a failed recovery worker exposes its exit and final diagnostics before verbose startup output", async () => {
  const provider = startControlledStreamingProvider()
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      'console.error("startup ".repeat(2000)); console.error("RecoveryDiagnostic: final failure"); console.log(JSON.stringify({ phase: "recovery", outcome: "failed" })); process.exit(7)',
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  const started = { child, loaded: () => true, stdout: new Response(child.stdout).text(), stderr: new Response(child.stderr).text() }
  try {
    await child.exited
    let failure: unknown
    try {
      await waitForProviderRequests(provider, 2, started)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(Error)
    const summary = (failure as Error).message.slice(0, 3200)
    expect(summary).toContain("Mission worker exited before Provider request 2 (exit 7)")
    expect(summary).toContain("RecoveryDiagnostic: final failure")
    expect(summary).toContain('{"phase":"recovery","outcome":"failed"}')
    expect((failure as Error).message).toContain("startup ".repeat(2000))
  } finally {
    provider.server.stop(true)
    if (!workerExited(started)) child.kill()
    await child.exited
  }
})

function recoveryFacts(databasePath: string, sessionID: string) {
  const sqlite = new SQLite(databasePath, { readonly: true })
  try {
    const owners = sqlite
      .query<RuntimeProcessOccurrenceInfo & { generation: string; activeInput: string | null }, [string]>(
        `SELECT owner_pid AS pid, owner_process_instance_id AS processInstanceID,
                owner_occurrence_id AS occurrenceID, generation, active_input_message_id AS activeInput
         FROM session_prompt_owner WHERE session_id=?`,
      )
      .all(sessionID)
    return {
      wakes: sqlite
        .query<{ id: string; data: string }, [string]>(
          `SELECT id,data FROM message WHERE session_id=?
           AND json_extract(data,'$.role')='user'
           AND json_extract(data,'$.extra.wake_reason.source')='mission.process_recovery'
           ORDER BY time_created,id`,
        )
        .all(sessionID)
        .map((row) => ({ id: row.id, data: JSON.parse(row.data) })),
      controls: sqlite
        .query<
          { id: string },
          [string]
        >(`SELECT id FROM session_control_record WHERE session_id=? AND source='mission.process_recovery'`)
        .all(sessionID),
      owner: owners[0],
      owners: owners.length,
      incompleteAssistants: sqlite
        .query<{ count: number }, [string]>(
          `SELECT COUNT(*) AS count FROM message WHERE session_id=?
           AND json_extract(data,'$.role')='assistant'
           AND json_extract(data,'$.time.completed') IS NULL`,
        )
        .get(sessionID)!.count,
      recoveryReplies: sqlite
        .query<{ id: string; data: string }, [string]>(
          `SELECT reply.id,reply.data
           FROM message AS reply
           INNER JOIN message AS wake
             ON wake.id=json_extract(reply.data,'$.parentID')
            AND wake.session_id=reply.session_id
           WHERE reply.session_id=?
             AND json_extract(reply.data,'$.role')='assistant'
             AND json_extract(reply.data,'$.time.completed') IS NOT NULL
             AND json_extract(wake.data,'$.extra.wake_reason.source')='mission.process_recovery'
           ORDER BY reply.time_created,reply.id`,
        )
        .all(sessionID)
        .map((row) => ({ id: row.id, data: JSON.parse(row.data) })),
    }
  } finally {
    sqlite.close()
  }
}

async function waitForStreamedOwner(
  input: ReturnType<typeof fixture>,
  started: ReturnType<typeof startWorker>,
  requestNumber = 1,
) {
  const file = path.join(input.barrier, "owner-ready.json")
  await waitForFile(file, started)
  const { sessionID, messageID } = JSON.parse(fs.readFileSync(file, "utf8")) as { sessionID: string; messageID: string }
  const deadline = Date.now() + WORKER_STAGE_MS
  await waitForProviderRequests(input.provider, requestNumber, started)
  const { owner, incompleteAssistants } = recoveryFacts(input.databasePath, sessionID)
  if (!owner) throw new Error(`Missing streamed Mission owner for ${sessionID}`)
  expect({
    pid: owner.pid, activeInput: owner.activeInput, incompleteAssistants, observation: observeRuntimeProcessOccurrence(owner),
  }).toEqual({ pid: started.child.pid, activeInput: messageID, incompleteAssistants: 1, observation: "exact_live" })
  return {
    sessionID,
    generation: owner.generation,
    interrupt: async () => {
      started.child.kill()
      await Promise.all([started.child.exited, started.stdout, started.stderr])
      // The one-shot recovery command consults this same physical occurrence, not the parent's exit receipt.
      let state = observeRuntimeProcessOccurrence(owner)
      while (state !== "dead_or_reused" && Date.now() < deadline) {
        await Bun.sleep(20)
        state = observeRuntimeProcessOccurrence(owner)
      }
      expect(state).toBe("dead_or_reused")
    },
  }
}

function deleteRetentionFacts(databasePath: string, sessionID: string) {
  const sqlite = new SQLite(databasePath, { readonly: true })
  try {
    const events = sqlite
      .query<{ type: string; source: string; payload: string }, [string]>(
        `SELECT type,source,payload FROM protocol_event
         WHERE aggregate_type='session' AND aggregate_id=?
           AND type IN ('mission.execution.closed','mission.retention.delete_requested','session.deleted')
         ORDER BY seq,id`,
      )
      .all(sessionID)
    return {
      close: events
        .filter((event) => event.type === "mission.execution.closed")
        .map((event) => ({ source: event.source, payload: JSON.parse(event.payload) })),
      deleteRequests: events.filter((event) => event.type === "mission.retention.delete_requested").length,
      deletedBoundaries: events.filter((event) => event.type === "session.deleted").length,
      retainedSessionRows: sqlite
        .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM session WHERE id=?")
        .get(sessionID)!.count,
      boundTasks: sqlite
        .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM engine_task WHERE session_id=?")
        .get(sessionID)!.count,
    }
  } finally {
    sqlite.close()
  }
}

async function waitForRecoveryReplySettlement(
  input: ReturnType<typeof fixture>,
  sessionID: string,
  started: ReturnType<typeof startWorker>,
) {
  const deadline = Date.now() + 45_000
  while (true) {
    const facts = recoveryFacts(input.databasePath, sessionID)
    // A live Prompt process deliberately retains its durable owner for reuse.
    // The reply is settled once no assistant frontier remains; the worker's
    // normal Instance disposal must subsequently release that owner.
    if (facts.incompleteAssistants === 0) return facts
    if (workerExited(started)) {
      const [stdout, stderr] = await Promise.all([started.stdout, started.stderr])
      throw workerFailure("Mission recovery worker exited before settlement", started, stdout, stderr)
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for Mission recovery settlement: ${JSON.stringify(facts)}`)
    }
    await Bun.sleep(20)
  }
}

async function waitForRecoveryLeaseRelease(
  input: ReturnType<typeof fixture>,
  sessionID: string,
  started: ReturnType<typeof startWorker>,
) {
  const deadline = Date.now() + 10_000
  while (true) {
    const sqlite = new SQLite(input.databasePath, { readonly: true })
    const lease = (() => {
      try {
        return sqlite
          .query<
            { expires_at: number },
            [string]
          >("SELECT expires_at FROM engine_control_activation_lease WHERE target='lifecycle' AND target_id=?")
          .get(`mission:${sessionID}`)
      } finally {
        sqlite.close()
      }
    })()
    if (!lease || lease.expires_at <= Date.now()) return
    if (workerExited(started)) {
      const [stdout, stderr] = await Promise.all([started.stdout, started.stderr])
      throw workerFailure("Deadline owner exited before its lease handback", started, stdout, stderr)
    }
    if (Date.now() >= deadline) throw new Error(`Mission recovery deadline did not release lifecycle ownership`)
    await Bun.sleep(20)
  }
}

function removeFixture(root: string) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error
  }
}

test("write-ahead takeover preserves one Message and a later owner death in the same opened occurrence gets a new identity", async () => {
  const input = fixture("writeahead-takeover")
  const { provider } = input
  let owner: ReturnType<typeof startWorker> | undefined
  let blocked: ReturnType<typeof startWorker> | undefined
  let takeover: ReturnType<typeof startWorker> | undefined
  let secondOwner: ReturnType<typeof startWorker> | undefined
  let secondRecovery: ReturnType<typeof startWorker> | undefined
  try {
    owner = startWorker("live-owner", input)
    const ownerReady = await waitForStreamedOwner(input, owner)
    await ownerReady.interrupt()

    blocked = startWorker("writeahead-blocked", input)
    await waitForFile(path.join(input.barrier, "writeahead-ready.json"), blocked)
    const writeAhead = JSON.parse(fs.readFileSync(path.join(input.barrier, "writeahead-ready.json"), "utf8")) as {
      sessionID: string
      wakeMessageID: string
    }
    const afterClaim = recoveryFacts(input.databasePath, ownerReady.sessionID)
    blocked.child.kill()
    await blocked.child.exited
    const writable = new SQLite(input.databasePath)
    try {
      writable.run("UPDATE engine_control_activation_lease SET expires_at=? WHERE target='lifecycle' AND target_id=?", [
        Date.now() - 1,
        `mission:${ownerReady.sessionID}`,
      ])
    } finally {
      writable.close()
    }

    takeover = startWorker("recovery-run", input)
    await waitForProviderRequests(provider, 2, takeover)
    provider.promptRequests()[1]!.release()
    await waitForFile(path.join(input.barrier, "recovery-ready.json"), takeover)
    const settled = await waitForRecoveryReplySettlement(input, ownerReady.sessionID, takeover)
    fs.writeFileSync(path.join(input.barrier, "recovery-exit"), "exit")
    await finishWorker(takeover, "recovery-run")
    const disposed = recoveryFacts(input.databasePath, ownerReady.sessionID)

    fs.rmSync(path.join(input.barrier, "owner-ready.json"), { force: true })
    fs.rmSync(path.join(input.barrier, "recovery-ready.json"), { force: true })
    fs.rmSync(path.join(input.barrier, "recovery-exit"), { force: true })
    secondOwner = startWorker("live-owner", input, { label: "second" })
    const nextOwner = await waitForStreamedOwner(input, secondOwner, 3)
    expect(nextOwner.sessionID).toBe(ownerReady.sessionID)
    await nextOwner.interrupt()

    secondRecovery = startWorker("recovery-run", input, { label: "second-recovery" })
    await waitForProviderRequests(provider, 4, secondRecovery)
    provider.promptRequests()[3]!.release()
    await waitForFile(path.join(input.barrier, "recovery-ready.json"), secondRecovery)
    const secondSettled = await waitForRecoveryReplySettlement(input, ownerReady.sessionID, secondRecovery)
    fs.writeFileSync(path.join(input.barrier, "recovery-exit"), "exit")
    await finishWorker(secondRecovery, "recovery-run")
    const secondDisposed = recoveryFacts(input.databasePath, ownerReady.sessionID)

    expect({ writeAhead, afterClaim, settled, disposed, secondSettled, secondDisposed }).toMatchObject({
      writeAhead: { sessionID: ownerReady.sessionID },
      afterClaim: {
        wakes: [{ id: writeAhead.wakeMessageID }],
        controls: [{ id: expect.any(String) }],
        owners: 0,
        incompleteAssistants: 1,
      },
      settled: {
        wakes: [{ id: writeAhead.wakeMessageID }],
        controls: [{ id: expect.any(String) }],
        owners: 1,
        incompleteAssistants: 0,
      },
      disposed: {
        wakes: [{ id: writeAhead.wakeMessageID }],
        controls: [{ id: expect.any(String) }],
        owners: 0,
        incompleteAssistants: 0,
      },
      secondSettled: {
        wakes: [{ id: writeAhead.wakeMessageID }, { id: expect.any(String) }],
        owners: 1,
        incompleteAssistants: 0,
      },
      secondDisposed: {
        wakes: [{ id: writeAhead.wakeMessageID }, { id: expect.any(String) }],
        owners: 0,
        incompleteAssistants: 0,
      },
    })
    const reasons = secondDisposed.wakes.map((wake) => wake.data.extra.wake_reason)
    expect({
      distinctWakeIDs: new Set(secondDisposed.wakes.map((wake) => wake.id)).size,
      distinctDeadOwnerGenerations: new Set(reasons.map((reason) => reason.deadOwnerGeneration)).size,
      exactDigests: reasons.map(
        (reason) =>
          reason.interruptedFrontierDigest ===
          missionProcessRecoveryFrontierDigest(reason.interruptedAssistantMessageIDs),
      ),
    }).toEqual({ distinctWakeIDs: 2, distinctDeadOwnerGenerations: 2, exactDigests: [true, true] })
  } finally {
    for (const request of provider.promptRequests()) request.release()
    provider.server.stop(true)
    for (const started of [owner, blocked, takeover, secondOwner, secondRecovery]) {
      if (started && !workerExited(started)) {
        started.child.kill()
        await started.child.exited
      }
    }
    removeFixture(input.root)
  }
}, 120_000)

test("the production close route takes over a dead recovery write-ahead owner before committing closed", async () => {
  const input = fixture("writeahead-close-takeover")
  const { provider } = input
  let owner: ReturnType<typeof startWorker> | undefined
  let blocked: ReturnType<typeof startWorker> | undefined
  let close: ReturnType<typeof startWorker> | undefined
  try {
    owner = startWorker("live-owner", input)
    const ownerReady = await waitForStreamedOwner(input, owner)
    await ownerReady.interrupt()

    blocked = startWorker("writeahead-blocked", input)
    await waitForFile(path.join(input.barrier, "writeahead-ready.json"), blocked)
    const writeAhead = JSON.parse(fs.readFileSync(path.join(input.barrier, "writeahead-ready.json"), "utf8")) as {
      wakeMessageID: string
    }
    blocked.child.kill()
    await blocked.child.exited
    const writable = new SQLite(input.databasePath)
    try {
      writable.run("UPDATE engine_control_activation_lease SET expires_at=? WHERE target='lifecycle' AND target_id=?", [
        Date.now() - 1,
        `mission:${ownerReady.sessionID}`,
      ])
    } finally {
      writable.close()
    }

    close = startWorker("close-route", input)
    await finishWorker(close, "close-route")
    const settled = recoveryFacts(input.databasePath, ownerReady.sessionID)
    const sqlite = new SQLite(input.databasePath, { readonly: true })
    try {
      const closure = sqlite
        .query<{ type: string }, [string]>(
          `SELECT type FROM protocol_event
           WHERE aggregate_type='session' AND aggregate_id=?
             AND type IN ('mission.execution.closing','mission.execution.closed')
           ORDER BY seq,id`,
        )
        .all(ownerReady.sessionID)
      expect({
        settled,
        closure: closure.map((event) => event.type),
        providerRequests: provider.promptRequests().length,
      }).toMatchObject({
        settled: {
          wakes: [{ id: writeAhead.wakeMessageID }],
          controls: [{ id: expect.any(String) }],
          owners: 0,
          incompleteAssistants: 0,
          recoveryReplies: [
            {
              id: expect.any(String),
              data: {
                parentID: writeAhead.wakeMessageID,
                finish: "error",
                error: { name: "MessageAbortedError" },
                time: { completed: expect.any(Number) },
              },
            },
          ],
        },
        closure: ["mission.execution.closing", "mission.execution.closed"],
        providerRequests: 1,
      })
    } finally {
      sqlite.close()
    }
  } finally {
    for (const request of provider.promptRequests()) request.release()
    provider.server.stop(true)
    for (const started of [owner, blocked, close]) {
      if (started && !workerExited(started)) {
        started.child.kill()
        await started.child.exited
      }
    }
    removeFixture(input.root)
  }
}, 120_000)

async function verifyHungRecoveryOwnerTakeover(fence: "deadline" | "caller-abort") {
  const input = fixture(`${fence}-takeover`)
  const { provider } = input
  let owner: ReturnType<typeof startWorker> | undefined
  let deadlineOwner: ReturnType<typeof startWorker> | undefined
  let successor: ReturnType<typeof startWorker> | undefined
  try {
    owner = startWorker("live-owner", input)
    const ownerReady = await waitForStreamedOwner(input, owner)
    await ownerReady.interrupt()

    deadlineOwner = startWorker("writeahead-blocked", input, {
      ...(fence === "deadline" ? { deadlineMilliseconds: 750 } : { callerAbortMilliseconds: 750 }),
    })
    await waitForFile(path.join(input.barrier, "writeahead-ready.json"), deadlineOwner)
    const writeAhead = JSON.parse(fs.readFileSync(path.join(input.barrier, "writeahead-ready.json"), "utf8")) as {
      wakeMessageID: string
    }
    await waitForRecoveryLeaseRelease(input, ownerReady.sessionID, deadlineOwner)

    successor = startWorker("recovery-run", input, { label: `${fence}-successor` })
    await waitForProviderRequests(provider, 2, successor)
    provider.promptRequests()[1]!.release()
    await waitForFile(path.join(input.barrier, "recovery-ready.json"), successor)
    const settled = await waitForRecoveryReplySettlement(input, ownerReady.sessionID, successor)
    fs.writeFileSync(path.join(input.barrier, "recovery-exit"), "exit")
    await finishWorker(successor, "recovery-run")
    const disposed = recoveryFacts(input.databasePath, ownerReady.sessionID)

    expect({ settled, disposed }).toMatchObject({
      settled: {
        wakes: [{ id: writeAhead.wakeMessageID }],
        owners: 1,
        incompleteAssistants: 0,
      },
      disposed: {
        wakes: [{ id: writeAhead.wakeMessageID }],
        owners: 0,
        incompleteAssistants: 0,
      },
    })
  } finally {
    for (const request of provider.promptRequests()) request.release()
    provider.server.stop(true)
    for (const started of [owner, deadlineOwner, successor]) {
      if (started && !workerExited(started)) {
        started.child.kill()
        await started.child.exited
      }
    }
    removeFixture(input.root)
  }
}

test(
  "an absolute deadline fences a live hung recovery owner and a successor resumes its write-ahead Message",
  () => verifyHungRecoveryOwnerTakeover("deadline"),
  120_000,
)

test(
  "caller abort fences a live hung recovery owner and a successor resumes its write-ahead Message",
  () => verifyHungRecoveryOwnerTakeover("caller-abort"),
  120_000,
)

for (const mode of ["admission-deadline", "caller-abort", "typed-caller-abort"] as const) {
  test(`an admitted Mission recovery ${mode === "admission-deadline" ? "completes beyond its admission deadline" : `settles its ${mode} origin`}`, async () => {
    const input = fixture(`admitted-${mode}`)
    const { provider } = input
    let owner: ReturnType<typeof startWorker> | undefined
    let recovery: ReturnType<typeof startWorker> | undefined
    try {
      owner = startWorker("live-owner", input)
      const { sessionID, generation, interrupt } = await waitForStreamedOwner(input, owner)
      await interrupt()
      recovery = startWorker("recovery-run", input, {
        ...(mode === "admission-deadline" ? { deadlineMilliseconds: 15_000 } : { callerAbortMilliseconds: 1 }),
        ...(mode === "typed-caller-abort" ? { callerAbortKind: "typed" as const } : {}),
      })
      await waitForProviderRequests(provider, 2, recovery)
      if (mode === "admission-deadline") {
        await waitForFile(path.join(input.barrier, "admission-deadline.json"), recovery)
        const { admissionDeadlineAt } = JSON.parse(
          fs.readFileSync(path.join(input.barrier, "admission-deadline.json"), "utf8"),
        ) as { admissionDeadlineAt: number }
        const remaining = admissionDeadlineAt - Date.now()
        if (remaining > 0) await Bun.sleep(remaining + 300)
        else await Bun.sleep(300)
        provider.promptRequests()[1]!.release()
        await waitForFile(path.join(input.barrier, "recovery-ready.json"), recovery)
        const settled = await waitForRecoveryReplySettlement(input, sessionID, recovery)
        expect(settled.recoveryReplies[0]?.data.time.completed).toBeGreaterThan(admissionDeadlineAt)
        expect(settled).toMatchObject({
          wakes: [{ data: { extra: { wake_reason: { deadOwnerGeneration: generation } } } }],
          recoveryReplies: [{ data: { finish: "stop", time: { completed: expect.any(Number) } } }],
          incompleteAssistants: 0,
        })
        fs.writeFileSync(path.join(input.barrier, "recovery-exit"), "exit")
        await finishWorker(recovery, "recovery-run")
      } else {
        fs.writeFileSync(path.join(input.barrier, "caller-abort"), "abort admitted Provider request")
        expect(await recovery.child.exited).toBe(1)
        expect(recoveryFacts(input.databasePath, sessionID)).toMatchObject({
          recoveryReplies: [
            {
              data: {
                finish: "error",
                error: {
                  name: "MessageAbortedError",
                  data: {
                    cancellation: {
                      ...(mode === "typed-caller-abort"
                        ? {
                            actor: "user",
                            source: "session.abort",
                            surface: "api",
                            requestID: "exact-caller-cancellation",
                          }
                        : { actor: "runtime", source: "runtime.prompt_owner", surface: "session-wake-loop" }),
                      targetSessionID: sessionID,
                      reason: "Mission recovery fixture caller aborted",
                    },
                  },
                },
                time: { completed: expect.any(Number) },
              },
            },
          ],
          incompleteAssistants: 0,
        })
      }
    } finally {
      for (const request of provider.promptRequests()) request.release()
      provider.server.stop(true)
      for (const worker of [owner, recovery]) {
        if (worker && !workerExited(worker)) {
          worker.child.kill()
          await worker.child.exited
        }
      }
      removeFixture(input.root)
    }
  }, 120_000)
}

test("the live Project driver preserves a peer owner and takes over after that owner dies without restart", async () => {
  const input = fixture("continuous-driver")
  const { provider } = input
  let owner: ReturnType<typeof startWorker> | undefined
  let peer: ReturnType<typeof startWorker> | undefined
  let driver: ReturnType<typeof startWorker> | undefined
  try {
    owner = startWorker("live-owner", input)
    const ownerReady = await waitForStreamedOwner(input, owner)

    peer = startWorker("recovery-run", input)
    await expect(waitForProviderRequests(provider, 2, peer)).rejects.toThrow("Mission recovery settled before the expected stream: live")
    expect(JSON.parse(await peer.stdout)).toEqual({
      mode: "recovery-run",
      recovered: { status: "live", sessionID: ownerReady.sessionID, ownerGeneration: ownerReady.generation },
    })

    driver = startWorker("host-driver", input)
    await waitForFile(path.join(input.barrier, "driver-ready.json"), driver)
    const driverReady = JSON.parse(fs.readFileSync(path.join(input.barrier, "driver-ready.json"), "utf8")) as {
      result: {
        missionAttempted: number
        missionWoken: number
        missionCompleted: number
        failures: unknown[]
      }
    }
    await Bun.sleep(1_500)
    expect({
      initial: driverReady.result,
      persisted: recoveryFacts(input.databasePath, ownerReady.sessionID),
    }).toMatchObject({
      initial: { missionAttempted: 1, missionWoken: 0, missionCompleted: 0, failures: [] },
      persisted: { owners: 1, incompleteAssistants: 1 },
    })

    await ownerReady.interrupt()
    await waitForProviderRequests(provider, 2, driver)
    const claimed = recoveryFacts(input.databasePath, ownerReady.sessionID)
    provider.promptRequests()[1]!.release()
    const settled = await waitForRecoveryReplySettlement(input, ownerReady.sessionID, driver)
    fs.writeFileSync(path.join(input.barrier, "driver-exit"), "exit")
    await finishWorker(driver, "host-driver")
    const disposed = recoveryFacts(input.databasePath, ownerReady.sessionID)

    expect({ claimed, settled, disposed }).toMatchObject({
      claimed: {
        wakes: [{ id: expect.any(String) }],
        controls: [{ id: expect.any(String) }],
        owners: 1,
      },
      settled: {
        wakes: [{ id: claimed.wakes[0]!.id }],
        controls: [{ id: expect.any(String) }],
        owners: 1,
        incompleteAssistants: 0,
      },
      disposed: {
        wakes: [{ id: claimed.wakes[0]!.id }],
        controls: [{ id: expect.any(String) }],
        owners: 0,
        incompleteAssistants: 0,
      },
    })
  } finally {
    for (const request of provider.promptRequests()) request.release()
    provider.server.stop(true)
    for (const started of [owner, peer, driver]) {
      if (started && !workerExited(started)) {
        started.child.kill()
        await started.child.exited
      }
    }
    removeFixture(input.root)
  }
}, 120_000)

test("startup takes over an abort-closed delete intent after the route owner dies", async () => {
  const input = fixture("delete-intent-takeover")
  const { provider } = input
  let routeOwner: ReturnType<typeof startWorker> | undefined
  let driver: ReturnType<typeof startWorker> | undefined
  try {
    routeOwner = startWorker("delete-route-blocked", input)
    const readyPath = path.join(input.barrier, "delete-intent-ready.json")
    await waitForFile(readyPath, routeOwner)
    const ready = JSON.parse(fs.readFileSync(readyPath, "utf8")) as { sessionID: string; eventID: string }
    const admitted = deleteRetentionFacts(input.databasePath, ready.sessionID)
    expect(admitted).toMatchObject({
      close: [
        {
          source: "mission.abort",
          payload: {
            missionID: "mission-process-recovery-driver",
            provenance: {
              kind: "request",
              surface: "api",
              reason: "Close before accepting the cross-process delete request",
            },
          },
        },
      ],
      deleteRequests: 1,
      deletedBoundaries: 0,
      retainedSessionRows: 1,
      boundTasks: 0,
    })

    routeOwner.child.kill()
    await routeOwner.child.exited
    driver = startWorker("host-driver", input)
    await waitForFile(path.join(input.barrier, "driver-ready.json"), driver)
    const driverResult = JSON.parse(fs.readFileSync(path.join(input.barrier, "driver-ready.json"), "utf8")) as {
      result: { missionAttempted: number; missionCompleted: number; failures: unknown[] }
    }
    const recovered = deleteRetentionFacts(input.databasePath, ready.sessionID)
    fs.writeFileSync(path.join(input.barrier, "driver-exit"), "exit")
    await finishWorker(driver, "host-driver")

    expect({ driver: driverResult.result, recovered }).toMatchObject({
      driver: { missionAttempted: 1, missionCompleted: 1, failures: [] },
      recovered: {
        close: admitted.close,
        deleteRequests: 1,
        deletedBoundaries: 1,
        retainedSessionRows: 1,
        boundTasks: 0,
      },
    })
  } finally {
    provider.server.stop(true)
    for (const started of [routeOwner, driver]) {
      if (started && !workerExited(started)) {
        started.child.kill()
        await started.child.exited
      }
    }
    removeFixture(input.root)
  }
}, 120_000)
