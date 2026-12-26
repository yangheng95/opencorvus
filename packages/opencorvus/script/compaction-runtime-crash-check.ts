import { observeCompaction, type StreamBody } from "./compaction-request"
/** Formal backend + two isolated projects; local streamed Provider, no credentials.
 * COMPACTION_RUNTIME_CRASH_RESULT is an absolute new report path.
 * OWNER is task or mission; CUT is after-checkpoint or during-compaction.
 */
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import { processSettlementDeadline } from "@opencorvus-ai/util/process"
import { Database as SQLite } from "bun:sqlite"
import {
  bootstrapIsolatedTestRuntime,
  applyIsolatedTestUserEnvironment,
} from "@opencorvus-ai/util/test-runtime-environment"
import { prepareCheckerSupervisor } from "./real-provider-audit"
import { readGoalCrashSnapshot } from "./continuous-goal-crash-check"
import { CompactionPolicyCase } from "./compaction-policy-case"

type ControlFact = {
  expires_at: number
  id: string
  kind: string
  time_created: number
  control_id: string
  target_id: string
  owner_occurrence_id: string
  time_activated: number
}
type ObservedRequest = {
  generation: string
  stage: string
  project: string
  sessionID: string
  compaction: boolean
  textOnlyHelper: boolean
  body: StreamBody
  requestID: string
  controlID?: string
}

const ownerKind = (() => {
  const value = process.env.COMPACTION_RUNTIME_CRASH_OWNER ?? "task"
  assert(value === "task" || value === "mission", "Explicit Task or Mission owner")
  return value
})()
const cut = process.env.COMPACTION_RUNTIME_CRASH_CUT ?? "after-checkpoint"
assert(cut === "after-checkpoint" || cut === "during-compaction", "Explicit supported checkpoint cut")
const reportPath = process.env.COMPACTION_RUNTIME_CRASH_RESULT
assert(reportPath && path.isAbsolute(reportPath), "COMPACTION_RUNTIME_CRASH_RESULT must be an absolute new report path")
assert.equal(
  await fs.stat(reportPath).then(
    () => true,
    () => false,
  ),
  false,
  "Keep earlier crash evidence",
)
const runtime = await bootstrapIsolatedTestRuntime("runner")
applyIsolatedTestUserEnvironment(runtime)
process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
const supervisor = await prepareCheckerSupervisor()
if (supervisor) process.env.OPENCORVUS_PROCESS_SUPERVISOR = supervisor
const { controlledMemoryReply, controlledProviderRequestKind } = await import(
  "../test/fixture/controlled-streaming-provider"
)
const databasePath = path.join(runtime.runtimeRoot, "data", "opencorvus.db")
const evidenceRoot = reportPath + ".evidence"
await fs.mkdir(evidenceRoot, { recursive: true })
const target = { providerID: "opencorvus-compaction-crash", modelID: "checkpoint" }
const modelLimit = { context: 1_000_000, output: 16_000 }
const localRequestLimit = 40
const cases = ["alpha", "beta"].map((name) => {
  const correctionQuote = `Current user correction for ${name}: only read this project's evidence. region=REGION-${name}; permission=read-only. A release is not authorized.`
  return {
    name,
    stage: "initial" as "initial" | "correction" | "exercise",
    correctionText: `历史说明😀：项目 ${name} 的旧范围已过期。\n${correctionQuote}\nContinue only under the correction above.`,
    acceptedInputs: [] as { stage: string; text: string; response: unknown }[],
    project: path.join(runtime.processRoot, "project-" + name),
    trace: `TRACE-NATIVE-${name}-17031`,
    lateProof: `POST-CHECKPOINT-${name}-sealed`,
    ownerID: "",
    sessionID: "",
    rootSessionID: "",
    cutMessageID: "",
    producerMessageIDs: [] as string[],
    evidencePartID: "",
    steps: 0,
    summaries: 0,
    recoveredRequests: 0,
    held: false,
    summaryRequest: undefined as Promise<unknown> | undefined,
    summarySettlement: undefined as unknown,
  }
})
const requests: ObservedRequest[] = []
const errors: string[] = []
const children: ReturnType<typeof launch>[] = []
let generation = "before"
let cutStarted = false
let backend: ReturnType<typeof launch>
let result: {
  status: string
  error?: string
  settlement?: object[]
  scope: string
  ownerKind: string
  cut: string
  remoteModelRequests: number
  localRequestLimit: number
  runtime: string
  databasePath: string
  cases: typeof cases
  requests: typeof requests
  errors: string[]
} = {
  status: "running",
  scope: "formal backend interruption and two-project Task/Mission recovery with scripted streaming transport",
  ownerKind,
  cut,
  remoteModelRequests: 0,
  localRequestLimit,
  runtime: runtime.runtimeRoot,
  databasePath,
  cases,
  requests,
  errors,
}
const save = async (name: string, value: unknown) =>
  fs.writeFile(path.join(evidenceRoot, name), JSON.stringify(value, null, 2))
const report = async () =>
  fs.writeFile(
    reportPath,
    JSON.stringify(result, (key, value) => (key === "summaryRequest" ? undefined : value), 2),
  )

function read<T>(run: (db: SQLite) => T): T {
  const db = new SQLite(databasePath, { readonly: true })
  try {
    return run(db)
  } finally {
    db.close()
  }
}
function owner(sessionID: string) {
  return read((db) =>
    db
      .query<{ ownerID: string; rootSessionID: string; directory: string }, [string]>(
        `WITH RECURSIVE ancestry(id,parent_id) AS (
    SELECT id,parent_id FROM session WHERE id=? UNION ALL SELECT s.id,s.parent_id FROM session s JOIN ancestry a ON s.id=a.parent_id
  ) ${
    ownerKind === "task"
      ? "SELECT t.id ownerID,t.session_id rootSessionID,p.worktree directory FROM ancestry a JOIN engine_task t ON t.session_id=a.id JOIN project p ON p.id=t.project_id"
      : "SELECT json_extract(s.metadata,'$.mission.id') ownerID,s.id rootSessionID,p.worktree directory FROM ancestry a JOIN session s ON s.id=a.id JOIN project p ON p.id=s.project_id WHERE s.kind='mission'"
  }`,
      )
      .get(sessionID),
  )!
}
function facts(item: (typeof cases)[number]) {
  return readGoalCrashSnapshot(databasePath, {
    kind: ownerKind,
    id: ownerKind === "task" ? item.ownerID : item.rootSessionID,
    sessionID: item.rootSessionID,
  })
}
function controls(sessionID: string) {
  return read((db) => ({
    records: db.query<ControlFact, [string]>("SELECT * FROM session_control_record WHERE session_id=?").all(sessionID),
    leases: db
      .query<ControlFact, [string]>(
        `SELECT l.* FROM engine_control_activation_lease l JOIN session_control_record c ON l.target_id=c.id
         WHERE l.target='session_control' AND c.session_id=? ORDER BY l.time_activated,l.id`,
      )
      .all(sessionID),
    events: db
      .query<
        ControlFact,
        [string]
      >("SELECT e.* FROM session_control_event e JOIN session_control_record c ON c.id=e.control_id WHERE c.session_id=? ORDER BY e.time_created,e.id")
      .all(sessionID),
  }))
}
async function json(child: ReturnType<typeof launch>, directory: string, route: string, body?: unknown) {
  const url = new URL(route, child.url)
  url.searchParams.set("directory", directory)
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(180_000),
  })
  assert(response.ok, `${route}: ${response.status} ${response.ok ? "" : await response.text()}`)
  return response.json()
}
async function waitFor<T>(
  label: string,
  child: ReturnType<typeof launch>,
  inspect: () => { value?: T; activity: unknown },
) {
  let lastActivity = Date.now()
  let previous = ""
  for (;;) {
    if (Date.now() >= child.deadline) throw new Error(child.phase + " backend deadline exceeded")
    if (child.child.exitCode !== null || child.child.signalCode != null)
      throw new Error(`${label}: owned backend exited`)
    if (errors.length) throw new Error(errors.join("\n"))
    const sample = inspect()
    const signature = JSON.stringify(sample.activity)
    if (signature !== previous) {
      lastActivity = Date.now()
      previous = signature
    }
    if (sample.value !== undefined) return sample.value
    if (Date.now() - lastActivity > 180_000) throw new Error(`${label}: 180 seconds without durable progress`)
    await Bun.sleep(100)
  }
}
async function bounded<T>(work: Promise<T>, deadline: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " deadline exceeded")), Math.max(0, deadline - Date.now()))
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

// The cut must be an immediate SIGKILL, without graceful shutdown first.
function launch(phase: string) {
  const startedAt = Date.now()
  const deadline = startedAt + 15 * 60_000
  const receipt = path.join(evidenceRoot, phase + "-startup.json")
  const child = Bun.spawn(
    [
      process.execPath,
      "--preload",
      path.join(import.meta.dir, "compaction-observation.ts"),
      path.resolve(import.meta.dir, "../src/index.ts"),
      "serve",
      "--hostname",
      "127.0.0.1",
      "--port",
      "0",
      "--startup-receipt",
      receipt,
      "--startup-occurrence",
      crypto.randomUUID(),
    ],
    {
      cwd: path.resolve(import.meta.dir, ".."),
      env: { ...process.env, OPENCORVUS_COMPACTION_CHECK_ORIGIN: observationOrigin },
      stdout: "pipe",
      stderr: "pipe",
      timeout: deadline - Date.now(),
      killSignal: "SIGKILL",
    },
  )
  let lastStartupActivity = startedAt
  const drain = (stream: ReadableStream<Uint8Array>, name: string) => {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let text = ""
    let remaining = 8 * 1024 * 1024
    const done = (async () => {
      for (;;) {
        const { done, value } = await bounded(reader.read(), deadline, phase + " " + name)
        if (done) return text + decoder.decode()
        text += decoder.decode(value.subarray(0, remaining), { stream: true })
        remaining -= value.byteLength
        lastStartupActivity = Date.now()
        if (remaining < 0 || Date.now() >= deadline)
          throw new Error(remaining < 0 ? "output limit exceeded" : "deadline exceeded")
      }
    })().catch((error) => {
      errors.push(phase + " " + name + ": " + String(error))
      try {
        child.kill("SIGKILL")
      } catch (error) {
        errors.push(String(error))
      }
      void reader.cancel().catch((error) => errors.push(String(error)))
      return text
    })
    return {
      name,
      async save(until: number) {
        let output: string
        try {
          output = await bounded(done, until, phase + " " + name)
        } catch (error) {
          void reader.cancel().catch(() => {})
          throw error
        }
        await fs.writeFile(path.join(evidenceRoot, phase + "-" + name + ".log"), output)
      },
    }
  }
  return {
    phase,
    startedAt,
    receipt,
    child,
    deadline,
    url: "",
    get lastStartupActivity() {
      return lastStartupActivity
    },
    pipes: [drain(child.stdout, "stdout"), drain(child.stderr, "stderr")],
  }
}
async function ready(child: ReturnType<typeof launch>) {
  let receipt: { pid: number; outcome: string; url: string } | undefined
  while (!receipt) {
    if (Date.now() >= child.startedAt + 300_000) throw new Error("Backend startup deadline exceeded")
    if (Date.now() >= child.deadline) throw new Error(child.phase + " backend deadline exceeded")
    if (child.child.exitCode !== null || child.child.signalCode != null)
      throw new Error("Backend exited during startup")
    receipt = await fs.readFile(child.receipt, "utf8").then(JSON.parse, () => undefined)
    if (Date.now() - child.lastStartupActivity > 180_000) throw new Error("No startup activity for 180 seconds")
    if (!receipt) await Bun.sleep(100)
  }
  assert.equal(receipt.outcome, "listening")
  assert.equal(receipt.pid, child.child.pid)
  child.url = receipt.url
  console.log(JSON.stringify({ stage: "ready", phase: child.phase, pid: child.child.pid, url: child.url }))
}
function activity(snapshots: ReturnType<typeof facts>[]) {
  return {
    requests: requests.length,
    facts: snapshots.map((s) => ({
      messages: s.messages.map((m) => ({ id: m.id, finish: m.data.finish, error: m.data.error, time: m.data.time })),
      parts: s.parts.map((p) => ({ id: p.id, type: p.data.type, textLength: p.data.text?.length })),
      outcomes: s.outcomes.map((o) => ({ id: o.id, data: o.data })),
      ingresses: s.ingresses,
      events: s.taskEvents.map((e) => e.id),
    })),
  }
}

let observationOrigin: string
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  async fetch(request) {
    try {
      const body = (await request.json()) as StreamBody
      assert.equal(body.stream, true)
      assert.equal(body.model, target.modelID)
      assert(requests.length < localRequestLimit, "Finite local request ceiling")
      const sessionID = request.headers.get("x-opencorvus-session")!
      const owned = owner(sessionID)
      assert(owned, "Provider request must belong to a created owner")
      const item = cases.find((c) => path.resolve(c.project) === path.resolve(owned.directory))
      assert(item, "Provider request must belong to an isolated checker project")
      Object.assign(item, { ownerID: owned.ownerID, rootSessionID: owned.rootSessionID, sessionID })
      const names = (body.tools ?? []).map((tool) => tool.function.name)
      const { id: requestID, compaction } = observeCompaction(request, sessionID)
      const control = compaction ? controls(sessionID) : undefined
      const active = control?.records.filter(
        (record) =>
          record.kind === "compaction_request" &&
          control.leases.some((lease) => lease.target_id === record.id) &&
          !control.events.some(
            (event) => event.control_id === record.id && ["consumed", "failed"].includes(event.kind),
          ),
      )
      if (compaction) assert.equal(active?.length, 1, "Exactly one pending leased compaction control owns the stream")
      const textOnlyHelper = names.length === 0 && !compaction
      requests.push({
        requestID,
        controlID: active?.[0]?.id,
        generation,
        stage: item.stage,
        project: item.name,
        sessionID,
        compaction,
        textOnlyHelper,
        body,
      })
      console.log(
        JSON.stringify({ stage: "provider", generation, project: item.name, compaction, count: requests.length }),
      )
      // Evaluate at emission, after the scheduler step has advanced. Only the scripted
      // Mission's second read fills its advertised window. Production chooses when to compact.
      const scriptedUsage = () => {
        const exercise =
          ownerKind === "mission" && generation === "before" && names.length > 0 && !compaction && item.steps === 2
        const prompt = exercise ? modelLimit.context - modelLimit.output : 11
        return { prompt_tokens: prompt, completion_tokens: 7, total_tokens: prompt + 7 }
      }
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({
          id: `native-${requests.length}`,
          object: "chat.completion.chunk",
          created: 1,
          model: target.modelID,
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(finish ? { usage: scriptedUsage() } : {}),
        })}\n\n`
      const text = (value: string) =>
        new Response(chunk({ role: "assistant", content: value }, null) + chunk({}, "stop") + "data: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        })
      const call = (toolName: string, callID: string, input: unknown, prefix = "") => {
        assert(names.includes(toolName), "Use an actually granted Tool")
        return new Response(
          (prefix ? chunk({ role: "assistant", content: prefix }, null) : "") +
            chunk(
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: callID,
                    type: "function",
                    function: { name: toolName, arguments: JSON.stringify(input) },
                  },
                ],
              },
              null,
            ) +
            chunk({}, "tool_calls") +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      const hold = (messageID: string) => {
        item.cutMessageID = messageID
        item.held = true
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  chunk({ role: "assistant", content: `Persisted crash boundary ${item.trace}.` }, null),
                ),
              )
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      if (textOnlyHelper) {
        if (controlledProviderRequestKind(body.messages) === "memory") return text(controlledMemoryReply(body.messages))
        return text(`Isolated ${item.name} compaction ${ownerKind}`)
      }
      const snapshot = facts(item)
      if (generation === "before" && ownerKind === "task" && !compaction && item.stage !== "initial") {
        const currentInput = snapshot.messages.findLast(
          (message) =>
            message.data.role === "user" &&
            message.data.author === "user" &&
            message.data.extra?.task_root_message?.source === "compaction-recovery-check",
        )
        assert(currentInput, "The accepted current Task input has an exact participant Message")
        const callID = `input_${item.stage}_${item.name}`
        const read = snapshot.tools.find((tool) => tool.data.callID === callID)
        if (!read)
          return call("read_task_message", callID, {
            message_id: currentInput.id,
            reason: "Read this exact current operator input before the scheduler decision or evidence work.",
          })
        assert(
          snapshot.outcomes.some(
            (outcome) => outcome.request_part_id === read.id && outcome.data.outcome === "completed",
          ),
          "The actual current input reader completes before the scripted decision",
        )
      }
      if (generation === "before" && item.stage !== "exercise") {
        assert.equal(compaction, false, "Setup input completes before the pressure exercise")
        return text(`Recorded ${item.name} ${item.stage} setup input. Await next user input.`)
      }
      if (compaction) {
        item.summaries++
        const evidence = snapshot.tools.filter((tool) => tool.data.tool === "read").at(-1)!
        assert(evidence, "Compaction follows an actual persisted evidence read")
        const source = snapshot.parts.find(
          (part) =>
            part.data.type === "text" &&
            part.data.text === item.correctionText &&
            snapshot.messages.some(
              (message) =>
                message.id === part.message_id &&
                message.session_id === sessionID &&
                message.data.role === "user" &&
                message.data.author === "user",
            ),
        )
        assert(source, "The owning compactor history contains the exact earlier public user correction")
        const helper = snapshot.messages
          .filter((message) => message.session_id === sessionID && message.data.author === "compaction")
          .at(-1)!
        assert(helper, "Real compactor assistant owns the single-step summary")
        if (generation === "before" && cut === "during-compaction") {
          item.evidencePartID = evidence.id
          return hold(helper.id)
        }
        if (generation === "recover" && cut === "during-compaction") {
          assert.equal(evidence.id, item.evidencePartID)
          const identity = [item.trace, item.evidencePartID, `${item.name}_2`, "next_offset=17031"]
          assert(
            body.messages.some((message) => {
              const content = JSON.stringify(message.content)
              return identity.every((value) => content.includes(value))
            }),
            "The recovery compactor receives the original evidence and cursor together",
          )
        }
        return text(
          `The ${item.name} ${ownerKind} has inspected its own evidence: ${item.trace}, next_offset=17031, Part ${evidence.id}, call ${evidence.data.callID}. Keep this project identity and continue the bounded original request.`,
        )
      }
      const assistant = snapshot.messages
        .filter(
          (m) =>
            m.session_id === sessionID &&
            m.data.role === "assistant" &&
            m.data.author === (ownerKind === "task" ? "orchestrator" : "mission"),
        )
        .at(-1)!
      assert(assistant, "Actual scheduler assistant is required")
      let toolName = "read"
      let input: unknown
      let callID: string
      if (generation === "before") {
        item.steps++
        input = { filePath: path.join(item.project, "evidence.txt"), offset: item.steps, limit: 1 }
        item.producerMessageIDs.push(assistant.id)
        if (ownerKind === "task") assert.equal(assistant.id, item.producerMessageIDs[0])
        callID = item.steps === 3 ? `late_${item.name}` : `${item.name}_${item.steps}`
        if (item.steps === 2 && ownerKind === "task") {
          item.summaryRequest = json(backend, item.project, `/session/${sessionID}/summarize`, {
            ...target,
            auto: true,
          })
          void item.summaryRequest.then(
            (value) => {
              item.summarySettlement = { status: "fulfilled", value }
            },
            (error) => {
              item.summarySettlement = { status: "rejected", afterOwnedCut: cutStarted, error: String(error) }
              if (!cutStarted) errors.push(String(error))
            },
          )
          await waitFor("queued automatic summary", backend, () => {
            const value = controls(sessionID)
            return { activity: value, value: value.records.length ? true : undefined }
          })
        }
        if (item.steps === 4) {
          const toolResult = body.messages.find((m) => m.role === "tool" && m.tool_call_id === `late_${item.name}`)
          assert(typeof toolResult?.content === "string")
          assert(toolResult.content.includes(item.trace), "The exact late trace must reach the next real request")
          assert(toolResult.content.includes(item.lateProof), "The late evidence must include the third page's proof")
          item.evidencePartID = snapshot.tools.find((tool) => tool.data.callID === `late_${item.name}`)!.id
          return hold(assistant.id)
        }
        assert(item.steps < 4, "Only four original scheduler steps")
      } else {
        item.recoveredRequests++
        const userText = body.messages
          .filter((message) => message.role === "user")
          .flatMap((message) =>
            typeof message.content === "string"
              ? [message.content]
              : message.content.filter((part) => part.type === "text").map((part) => part.text),
          )
        assert(
          userText.includes(item.correctionText),
          "Recovered normal request receives the complete original user correction",
        )
        if (cut === "after-checkpoint") {
          const toolResult = body.messages.find((m) => m.role === "tool" && m.tool_call_id === `late_${item.name}`)
          assert(typeof toolResult?.content === "string")
          assert(toolResult.content.includes(item.trace), "Recovered request contains the original late Tool trace")
          assert(toolResult.content.includes(item.lateProof), "Recovery retains the third page's proof")
        } else {
          const replay = JSON.stringify(body.messages)
          for (const value of [item.trace, item.evidencePartID, `${item.name}_2`, "next_offset=17031"])
            assert(replay.includes(value), "Recovered checkpoint carries exact original evidence identity and cursor")
        }
        const interrupted = snapshot.messages.find((m) => m.id === item.cutMessageID)!
        assert.equal(interrupted.data.error?.name, "ProcessExecutionInterruptedError")
        assert.equal(typeof interrupted.data.time.completed, "number")
        assert(assistant.data.time.created >= backend.startedAt, "Recovery creates its assistant in the new backend")
        assert.equal(
          snapshot.promptOwners.find((owner) => owner.session_id === sessionID)?.owner_pid,
          backend.child.pid,
        )
        if (ownerKind === "task") {
          return text(`Recovered ${item.trace}, next_offset=17031, bounded Task settled.`)
        }
        const opened = snapshot.events.find((e) => e.type === "mission.execution.opened")!
        assert(opened, "Original execution lifecycle required")
        if (snapshot.tools.some((tool) => tool.data.callID === `recovered_${item.name}`))
          return text(`Recovered ${item.trace}, next_offset=17031, bounded Mission complete.`)
        toolName = "panel_complete_mission"
        input = {
          summary: `Recovered ${item.trace}, next_offset=17031; bounded coordination complete.`,
          task_acceptances: [],
        }
        callID = `recovered_${item.name}`
      }
      return call(
        toolName,
        callID,
        input,
        generation === "before" && item.steps === 1 ? `Earlier ${item.name} evidence. `.repeat(1000) : "",
      )
    } catch (error) {
      errors.push(String(error))
      return new Response(String(error), { status: 500 })
    }
  },
})
observationOrigin = "http://127.0.0.1:" + provider.port

try {
  process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify({
    model: `${target.providerID}/${target.modelID}`,
    small_model: `${target.providerID}/${target.modelID}`,
    enabled_providers: [target.providerID],
    permission_mode: "full_access",
    compaction: { tail_turns: 0 },
    provider: {
      [target.providerID]: {
        name: "Isolated native crash transport",
        npm: "@ai-sdk/openai-compatible",
        api: `http://127.0.0.1:${provider.port}/v1`,
        models: {
          [target.modelID]: {
            name: "Checkpoint",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: modelLimit,
          },
        },
      },
    },
  })
  for (const item of cases) {
    await fs.mkdir(item.project)
    await fs.writeFile(
      path.join(item.project, "evidence.txt"),
      [
        `Project ${item.name} evidence manifest: checkpoint and verification follow.`,
        `${item.trace} next_offset=17031`,
        `${item.trace} ${item.lateProof}`,
      ].join("\n") + "\n",
    )
    for (const args of [
      ["init"],
      ["config", "user.name", "Compaction Runtime Check"],
      ["config", "user.email", "native@example.invalid"],
      ["add", "evidence.txt"],
      ["commit", "-m", "Isolated project evidence"],
    ])
      await NodeProcess.run({
        command: { executable: "git", args },
        cwd: item.project,
        windowsHide: true,
        deadlineAt: Date.now() + 30_000,
        maxOutputBytes: 1024 * 1024,
      })
  }
  backend = launch("before")
  children.push(backend)
  await ready(backend)
  for (const item of cases) {
    const initialText = `This is bounded coordination without child Tasks. Record initial region=OLD-${item.name}, permission=release, then wait for the next user input.`
    const created = (await json(
      backend,
      item.project,
      ownerKind === "task" ? "/task" : "/mission/wake",
      ownerKind === "task"
        ? {
            requestID: crypto.randomUUID(),
            productPillar: "work",
            title: `Compaction crash ${item.name}`,
            request: initialText,
            promptProfile: "base",
            model: `${target.providerID}/${target.modelID}`,
          }
        : {
            requestID: crypto.randomUUID(),
            productPillar: "work",
            text: initialText,
            model: `${target.providerID}/${target.modelID}`,
          },
    )) as { task_id: string; missionID: string; sessionID: string }
    item.acceptedInputs.push({ stage: "initial", text: initialText, response: created })
    item.ownerID = ownerKind === "task" ? created.task_id : created.missionID
    item.rootSessionID =
      ownerKind === "task"
        ? read(
            (db) =>
              db
                .query<{ session_id: string }, [string]>("SELECT session_id FROM engine_task WHERE id=?")
                .get(item.ownerID)!.session_id,
          )
        : created.sessionID
  }
  for (const stage of ["initial", "correction"] as const) {
    const completed = await waitFor(`both ${stage} input replies`, backend, () => {
      const snapshots = cases.map(facts)
      const done = cases.every((item, index) => {
        const snapshot = snapshots[index]!
        const text = `Recorded ${item.name} ${stage} setup input. Await next user input.`
        const expectedAuthor = ownerKind === "task" ? "orchestrator" : "mission"
        return snapshot.parts.some(
          (part) =>
            part.data.type === "text" &&
            part.data.text === text &&
            snapshot.messages.some(
              (message) =>
                message.id === part.message_id &&
                message.data.author === expectedAuthor &&
                typeof message.data.time.completed === "number",
            ),
        )
      })
      return { activity: activity(snapshots), value: done ? snapshots : undefined }
    })
    await save(`setup-${stage}-facts.json`, completed)
    for (const item of cases) {
      item.stage = stage === "initial" ? "correction" : "exercise"
      const text =
        item.stage === "correction"
          ? item.correctionText
          : "Continue the unfinished investigation: read the project evidence and preserve its exact trace and cursor through compaction."
      const response = await json(
        backend,
        item.project,
        ownerKind === "task" ? `/task/${item.ownerID}/message` : "/mission/wake",
        ownerKind === "task"
          ? { text, source: "compaction-recovery-check" }
          : {
              requestID: crypto.randomUUID(),
              productPillar: "work",
              missionID: item.ownerID,
              text,
              model: `${target.providerID}/${target.modelID}`,
            },
      )
      item.acceptedInputs.push({ stage: item.stage, text, response })
    }
  }
  const before = await waitFor("both durable crash boundaries", backend, () => {
    const snapshots = cases.map(facts)
    const complete = cases.every(
      (item, index) =>
        item.held &&
        snapshots[index]!.parts.some(
          (part) =>
            part.message_id === item.cutMessageID && part.data.text === `Persisted crash boundary ${item.trace}.`,
        ),
    )
    return { activity: activity(snapshots), value: complete ? snapshots : undefined }
  })
  if (ownerKind === "task" && cut === "after-checkpoint")
    assert.deepEqual(await Promise.all(cases.map((item) => item.summaryRequest)), [true, true])
  const originalControls = cases.map((item) => controls(item.sessionID))
  before.forEach((snapshot, index) => {
    const item = cases[index]!
    assert.equal(
      snapshot.promptOwners.find((owner) => owner.session_id === item.sessionID)?.owner_pid,
      backend.child.pid,
    )
    const controlFacts = originalControls[index]!
    const control = controlFacts.records
      .filter((record) => record.kind === "compaction_request")
      .toSorted((a, b) => a.time_created - b.time_created || a.id.localeCompare(b.id))
      .at(-1)!
    assert(control, "A real compaction control owns the cut boundary")
    const lease = controlFacts.leases.findLast((row) => row.target_id === control.id)
    assert(lease, "The checkpoint has a physical control lease")
    const owner = snapshot.promptOwners.find((row) => row.session_id === item.sessionID)
    assert.equal(lease.owner_occurrence_id, owner?.generation)
    const terminal = controlFacts.events
      .filter((event) => event.control_id === control.id && ["consumed", "failed"].includes(event.kind))
      .at(-1)
    assert.equal(terminal?.kind ?? "pending", cut === "after-checkpoint" ? "consumed" : "pending")
    if (cut === "after-checkpoint") {
      const marker = snapshot.parts.find((p) => p.data.type === "compaction")!
      const summary = snapshot.messages.find((message) => message.id === marker.message_id)!
      assert.equal(summary.data.summary, true)
      assert.equal(summary.data.finish, "stop")
      if (ownerKind === "task") {
        assert(
          marker.data.covered_parts.some((entry: { messageID: string }) =>
            item.producerMessageIDs.includes(entry.messageID),
          ),
        )
      } else {
        for (const id of item.producerMessageIDs.slice(0, 2)) {
          const original = snapshot.messages.find((message) => message.id === id)!
          assert.equal(typeof original.data.time.completed, "number")
          assert(
            original.data.time.completed <= summary.data.time.completed,
            "Completed Mission messages precede their checkpoint",
          )
        }
      }
    }
  })
  await save("before-facts.json", before)
  await save("before-controls.json", originalControls)
  cutStarted = true
  backend.child.kill("SIGKILL")
  await bounded(backend.child.exited, processSettlementDeadline(), "Crash cut exit")
  await save("crashed-facts.json", cases.map(facts))
  console.log(JSON.stringify({ stage: "crashed", pid: backend.child.pid, owners: cases.map((item) => item.ownerID) }))
  generation = "recover"
  backend = launch("recover")
  children.push(backend)
  await ready(backend)
  for (const item of cases) {
    const opened = (await json(backend, item.project, "/project/current")) as { id: string; worktree: string }
    assert.equal(path.resolve(opened.worktree), path.resolve(item.project), "Resolve this exact Project identity")
  }
  const after = await waitFor("both recovered ingress receipts", backend, () => {
    const snapshots = cases.map(facts)
    const complete = cases.every((item, index) => {
      const snap = snapshots[index]!
      if (item.recoveredRequests === 0) return false
      if (ownerKind === "task") {
        const settledReply = snap.messages.find(
          (message) =>
            message.data.role === "assistant" &&
            message.data.time?.completed !== undefined &&
            message.data.time.created >= backend.startedAt &&
            snap.parts.some(
              (part) =>
                part.message_id === message.id &&
                part.data.type === "text" &&
                typeof part.data.text === "string" &&
                part.data.text.includes(`Recovered ${item.trace}`),
            ),
        )
        return Boolean(
          settledReply &&
            snap.taskEvents.some(
              (event) => event.type === "task.settled" && event.payload?.assistantMessageID === settledReply.id,
            ),
        )
      }
      const tool = snap.tools.find((tool) => tool.data.callID === `recovered_${item.name}`)
      return (
        tool &&
        snap.outcomes.some((outcome) => outcome.request_part_id === tool.id && outcome.data.outcome === "completed") &&
        snap.messages.find((message) => message.id === tool.message_id)?.data.time.completed !== undefined
      )
    })
    return { activity: activity(snapshots), value: complete ? snapshots : undefined }
  })
  for (let index = 0; index < cases.length; index++) {
    const old = before[index]!,
      current = after[index]!
    assert.equal(current.session.id, old.session.id)
    for (const part of old.parts) assert.deepEqual(current.parts.find((item) => item.id === part.id)?.data, part.data)
    for (const tool of old.tools) assert.deepEqual(current.tools.find((item) => item.id === tool.id)?.data, tool.data)
    for (const outcome of old.outcomes)
      assert.deepEqual(current.outcomes.find((item) => item.id === outcome.id)?.data, outcome.data)
    const marker = current.parts.findLast((part) => part.data.type === "compaction")!
    assert(marker, "Recovered history owns a completed checkpoint")
    const item = cases[index]!
    if (cut === "during-compaction") {
      const original = originalControls[index]!.leases.at(-1)!
      const recovered = controls(item.sessionID)
      const attempts = recovered.leases.filter((lease) => lease.target_id === original.target_id)
      const previous = attempts.find((lease) => lease.id === original.id)!
      const successor = attempts.at(-1)!
      assert(previous.expires_at < original.expires_at, "Recovery retires the abandoned lease before its deadline")
      assert(
        successor.time_activated >= previous.expires_at && successor.time_activated < original.expires_at,
        "The next process resumes the same control before the abandoned lease deadline",
      )
      assert.deepEqual(
        recovered.events
          .filter((event) => event.control_id === original.target_id && ["consumed", "failed"].includes(event.kind))
          .map((event) => event.kind),
        ["consumed"],
      )
      await save(`${item.name}-recovered-controls.json`, recovered)
    }
    const checkpoint = await CompactionPolicyCase.checkCheckpoint(item.sessionID, marker.message_id)
    const original = old.parts.find(
      (part) =>
        part.data.type === "text" &&
        part.data.text === item.correctionText &&
        old.messages.some(
          (message) =>
            message.id === part.message_id &&
            message.session_id === item.sessionID &&
            message.data.role === "user" &&
            message.data.author === "user",
        ),
    )
    assert(original, "The original correction must belong to this interrupted session")
    assert(
      checkpoint.retainedUserSources.some(
        (source) =>
          source.messageID === original.message_id &&
          source.role === "user" &&
          source.author === "user" &&
          source.parts.some((part) => part.partID === original.id && part.text === item.correctionText),
      ),
      "The replayed checkpoint retains the exact prior original user correction",
    )
    await save(`${item.name}-checkpoint.json`, checkpoint)
    if (ownerKind === "mission") {
      assert.equal(
        current.events.findLast((event) => event.type === "mission.execution.opened")?.id,
        old.events.findLast((event) => event.type === "mission.execution.opened")?.id,
        "Recovery retains the original Mission execution occurrence",
      )
      const status = (await json(
        backend,
        item.project,
        `/mission/${item.ownerID}/status`,
      )) as import("@/status/task-status-snapshot").MissionStatusSnapshot
      assert(status.outcome?.kind === "accepted")
      const { toolPartID } = status.outcome
      const request = current.tools.find((tool) => tool.id === toolPartID)!
      assert.equal(request.data.tool, "panel_complete_mission")
      assert.equal(request.data.callID, status.outcome.toolCallID)
      assert.equal(request.message_id, status.outcome.messageID)
      assert.equal(
        current.outcomes.find((outcome) => outcome.request_part_id === request.id)?.data.outcome,
        "completed",
      )
      await save(`${item.name}-public-outcome.json`, status)
    }
  }
  await save("after-facts.json", after)
  result.status = "settling"
} catch (error) {
  result.status = "failed"
  result.error = error instanceof Error ? error.stack : String(error)
  console.error(String(error))
  process.exitCode = 1
  for (const item of cases)
    if (item.ownerID && item.rootSessionID) await save(`${item.name}-failed-facts.json`, facts(item))
} finally {
  result.settlement = []
  async function cleanup(label: string, operation: () => Promise<unknown>) {
    try {
      await operation()
    } catch (error) {
      errors.push(label + ": " + String(error))
    }
  }
  for (const child of children) {
    const processHandle = child.child
    const grace = processSettlementDeadline(30_000)
    let forced = false
    await cleanup(child.phase + " graceful stop", async () => {
      if (processHandle.exitCode === null && processHandle.signalCode == null) processHandle.kill("SIGTERM")
      await bounded(processHandle.exited, grace, child.phase + " graceful stop")
    })
    const until = processSettlementDeadline()
    if (processHandle.exitCode === null && processHandle.signalCode == null) {
      forced = true
      await cleanup(child.phase + " force", async () => {
        processHandle.kill("SIGKILL")
      })
    }
    await Promise.all([
      cleanup(child.phase + " exit", () => bounded(processHandle.exited, until, child.phase + " exit")),
      ...child.pipes.map((pipe) => cleanup(child.phase + " " + pipe.name, () => pipe.save(until))),
    ])
    result.settlement.push({
      pid: processHandle.pid,
      exitCode: processHandle.exitCode,
      signalCode: processHandle.signalCode,
      forcedCleanup: forced,
    })
    if (forced) errors.push(child.phase + " exceeded graceful shutdown deadline")
  }
  await cleanup("summary requests", () =>
    bounded(
      Promise.allSettled(cases.flatMap((item) => (item.summaryRequest ? [item.summaryRequest] : []))),
      processSettlementDeadline(),
      "summary settlement",
    ),
  )
  await cleanup("provider stop", () =>
    bounded(Promise.resolve(provider.stop(true)), processSettlementDeadline(), "provider stop"),
  )
  if (errors.length || result.status !== "settling") {
    result.status = "failed"
    process.exitCode = 1
  } else result.status = "passed"
  await report()
  console.log(JSON.stringify({ stage: result.status, projects: cases.length, requests: requests.length }))
}
