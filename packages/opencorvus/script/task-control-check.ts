import {
  observedProcessOccurrence,
  observeRuntimeProcessOccurrence,
  type RuntimeProcessOccurrenceInfo,
} from "@/runtime/process-occurrence"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { CredentialRedactor, RealProviderAudit, assertCopiedOAuthAccess } from "./real-provider-audit"
import fs from "node:fs/promises"
import { writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  applyIsolatedTestUserEnvironment,
  bootstrapIsolatedTestRuntime,
  isolatedTestChildEnvironment,
  type IsolatedTestRuntime,
} from "@opencorvus-ai/util/test-runtime-environment"
import { prepareTestProcessSupervisor } from "./prepare-test-process-supervisor"
import { CreateTaskInput } from "../src/engine/model"
import { PromptProfile } from "../src/agent/prompt-profile"
import { Config } from "../src/config/config"

function processOwners(pids: number[]) {
  return pids.map((pid) => {
    const owner = observedProcessOccurrence(pid)
    if (!owner) throw new Error("Cannot identify supervised process " + pid)
    return owner
  })
}

const ALLOW_REAL_PROVIDER = "TASK_CONTROL_CHECK_ALLOW_REAL_PROVIDER"
const AUTH_SOURCE = "TASK_CONTROL_CHECK_AUTH_SOURCE"
const CONFIG_SOURCE = "TASK_CONTROL_CHECK_CONFIG_SOURCE"
const MODEL = "TASK_CONTROL_CHECK_MODEL"
const RUNTIME_ROOT = "TASK_CONTROL_CHECK_RUNTIME_ROOT"
const PHASE = "TASK_CONTROL_CHECK_PHASE"
const OPENCORVUS_HOME = "OPENCORVUS_HOME"
const TASK_PROCESS_MODE = "OPENCORVUS_TASK_PROCESS_MODE"
const INACTIVITY_MS = 180_000
const POLL_INTERVAL_MS = 200
const CHECKPOINT_FILE = "task-control-checkpoint.json"

function checkerInlineConfig(): string {
  const configured = process.env.OPENCORVUS_CONFIG_CONTENT?.trim()
  const model = process.env[MODEL]?.trim()
  if (!model) throw new Error(`${MODEL} must explicitly select the authorized model`)
  if (!configured) return JSON.stringify({ permission_mode: "full_access", model, small_model: model })
  const parsed = JSON.parse(configured) as unknown
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("OPENCORVUS_CONFIG_CONTENT must be a JSON object for the Task-control checker")
  }
  return JSON.stringify({
    ...(parsed as Record<string, unknown>),
    permission_mode: "full_access",
    model,
    small_model: model,
  })
}

type StreamEvent = {
  type?: string
  sequence?: number
  payload?: Record<string, unknown>
  event_id?: string
  emittedAt?: number
}

type BoardArtifact = { id: string; kind: string; label: string; payload?: Record<string, unknown> }
type TaskRootIngress = {
  ingressID: string
  sourceID: string
  sequence: number
  activations: Array<{ activationID: string; activatedAt: number; ownerOccurrenceID: string }>
  decisions: Array<{ receiptID: string; command: string }>
  projection: { state: string; boundary?: string }
}
type Board = {
  task: {
    status: "running" | "inactive"
    cancellation?: import("zod").infer<typeof import("@/engine/cancellation-origin").TaskCancellationProjection>
  }
  artifacts: BoardArtifact[]
  executionProjection: {
    taskID: string
    stopBoundaries: { eventID: string; settledAt: number }[]
    occurrences: Array<{ sessionID: string; agent?: string; kind?: string; latest?: { status?: { type?: string } } }>
  }
}

function activeTaskRootIngresses(ingresses: TaskRootIngress[]): TaskRootIngress[] {
  return ingresses.filter((ingress) =>
    ["ready", "leased", "reconcile_required", "waiting", "cancelling", "closing"].includes(ingress.projection.state),
  )
}

type Checkpoint = {
  taskID: string
  lifecycleConvergence: {
    taskID: string
    childSessionID: string
    lifecycleEventID: string
    wakeID: string
    lifecycleEmittedAt: number
    taskSettledAt: number
  }
  progressIngressID: string
  recoveryIngressIDs: [string, string]
  childSessionID: string
  progressRunningWithinMs: number
  workerProcess: { live: number; owners: Record<string, { count: number; pids: number[] }> }
  cancellationAcceptedWithinMs?: number
  cancellationRequestEventID?: string
  cancellationRequestEventEmittedAt?: number
  cancellationRequestedAt?: number
  recoveryActivationTimes?: number[]
  recoveryListenerPublishedAt?: number
  recoveryFirstActivationAt?: number
  recoveryFirstActivationID?: string
  recoveryFirstAssistantMessageID?: string
  recoveryFirstAssistantCreatedAt?: number
  recoveryFirstProviderRequestID?: string
  recoveryFirstProviderStartedAt?: number
  recoveryExecutionAfterListenerMs?: number
  recoveryActivationAfterListenerMs?: number
  recoveryActivationOwnerOccurrenceIDs?: string[]
  cancellationWorkerProcess?: { live: number; owners: Record<string, { count: number; pids: number[] }> }
  processOwners: RuntimeProcessOccurrenceInfo[]
}

// Each observation owns one deadline across all its requests and body reads.
// A live event stream or child may move the deadline while a read is pending.
async function withinDeadline<T>(
  label: string,
  deadline: () => number,
  observe: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const expired = () => new Error(label + " exceeded its inactivity deadline")
  if (deadline() <= Date.now()) throw expired()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    const check = () => {
      const remaining = deadline() - Date.now()
      if (remaining > 0) {
        timer = setTimeout(check, remaining)
        return
      }
      const error = expired()
      controller.abort(error)
      reject(error)
    }
    check()
  })
  try {
    return await Promise.race([timeout, observe(controller.signal)])
  } finally {
    clearTimeout(timer)
  }
}

class ActivityStream {
  readonly events: StreamEvent[] = []
  private lastMeaningfulActivity = Date.now()
  private lastDeltaReport = 0
  private failure: unknown

  constructor(private readonly response: Response) {}

  start() {
    void this.consume().catch((error) => (this.failure = error))
  }

  private async consume() {
    if (!this.response.body) throw new Error("Task event stream has no response body")
    const decoder = new TextDecoder()
    let buffered = ""
    for await (const chunk of this.response.body) {
      buffered += decoder.decode(chunk, { stream: true })
      let separator = /\r?\n\r?\n/.exec(buffered)
      while (separator) {
        const frame = buffered.slice(0, separator.index)
        buffered = buffered.slice(separator.index + separator[0].length)
        for (const line of frame.split(/\r?\n/)) {
          if (!line.startsWith("data:")) continue
          const event = JSON.parse(line.slice(5).trim()) as StreamEvent
          this.events.push(event)
          if (event.type !== "task.heartbeat" && event.type !== "task.connected") {
            this.lastMeaningfulActivity = Date.now()
            const now = Date.now()
            if (event.type !== "message.part.delta" || now - this.lastDeltaReport >= 5_000) {
              if (event.type === "message.part.delta") this.lastDeltaReport = now
              process.stdout.write(`[task-control activity] ${event.type ?? "unknown"}\n`)
            }
          }
        }
        separator = /\r?\n\r?\n/.exec(buffered)
      }
    }
  }

  async waitFor<T>(
    label: string,
    observe: (signal: AbortSignal) => Promise<T | undefined>,
    inactivityMs = INACTIVITY_MS,
  ): Promise<T> {
    const started = Date.now()
    const deadline = () => Math.max(started, this.lastMeaningfulActivity) + inactivityMs
    while (Date.now() < deadline()) {
      if (this.failure) throw this.failure
      const value = await withinDeadline(label, deadline, observe)
      if (value !== undefined) return value
      await Bun.sleep(Math.max(0, Math.min(POLL_INTERVAL_MS, deadline() - Date.now())))
    }
    throw new Error(label + " produced no meaningful activity for " + inactivityMs + "ms")
  }
}

async function waitForPolling<T>(
  label: string,
  observe: (signal: AbortSignal) => Promise<T | undefined>,
  inactivityMs: number,
  activity?: (signal: AbortSignal) => Promise<string | undefined>,
): Promise<T> {
  let expiresAt = Date.now() + inactivityMs
  const deadline = () => expiresAt
  let lastKey = activity && await withinDeadline(label, deadline, activity)
  while (Date.now() < expiresAt) {
    const value = await withinDeadline(label, deadline, observe)
    if (value !== undefined) return value
    if (activity) {
      const key = await withinDeadline(label, deadline, activity)
      if (key !== undefined && key !== lastKey) {
        lastKey = key
        expiresAt = Date.now() + inactivityMs
        process.stdout.write("[task-control activity] " + label + ": " + key + "\n")
      }
    }
    await Bun.sleep(Math.max(0, Math.min(POLL_INTERVAL_MS, expiresAt - Date.now())))
  }
  throw new Error(label + " produced no durable activity for " + inactivityMs + "ms")
}

function requiredOptIn() {
  if (process.env[ALLOW_REAL_PROVIDER] !== "1") {
    throw new Error(`${ALLOW_REAL_PROVIDER}=1 is required because this checker performs real model calls.`)
  }
}

async function initRepository(directory: string) {
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(
    path.join(directory, "task-control-fixture.ts"),
    "export const taskControlFixture: string = 'ready'\n",
    "utf8",
  )
  for (const args of [
    ["init"],
    ["config", "user.email", "task-control-check@opencorvus.local"],
    ["config", "user.name", "OpenCorvus Task Control Checker"],
    ["add", "task-control-fixture.ts"],
    ["commit", "-m", "task-control checker fixture"],
  ]) {
    const result = Bun.spawnSync(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" })
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`)
  }
}

async function copyAuthorityFile(source: string | undefined, target: string) {
  if (!source?.trim()) return
  const resolved = path.resolve(source)
  const stat = await fs.stat(resolved)
  if (!stat.isFile()) throw new Error(`Authority source is not a file: ${resolved}`)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.copyFile(resolved, target)
}

function assertTemporaryRoot(runtimeRoot: string) {
  const resolvedTemp = path.resolve(os.tmpdir())
  const resolvedRoot = path.resolve(runtimeRoot)
  if (
    path.dirname(resolvedRoot) !== resolvedTemp ||
    !path.basename(resolvedRoot).startsWith("opencorvus-task-control-")
  ) {
    throw new Error(`Refusing to remove unexpected checker directory ${resolvedRoot}`)
  }
  return resolvedRoot
}

async function runPhaseProcess(
  phase: string,
  runtimeRoot: string,
  isolatedRuntime: IsolatedTestRuntime,
  remainingBudget: number | null,
  redactor: CredentialRedactor,
): Promise<string> {
  const openCorvusRuntimeRoot = path.join(runtimeRoot, "runtime")
  const child = Bun.spawn([process.execPath, import.meta.path], {
    env: {
      ...isolatedTestChildEnvironment(isolatedRuntime),
      [OPENCORVUS_HOME]: openCorvusRuntimeRoot,
      OPENCORVUS_TEST_HOME: openCorvusRuntimeRoot,
      OPENCORVUS_TEST_PROCESS_ROOT: runtimeRoot,
      OPENCORVUS_CONFIG_CONTENT: checkerInlineConfig(),
      [TASK_PROCESS_MODE]: "native",
      [RUNTIME_ROOT]: runtimeRoot,
      [PHASE]: phase,
      TASK_CONTROL_CHECK_MAX_REQUESTS: String(remainingBudget),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  let stdout = ""
  let stderr = ""
  let phaseDeadline = Date.now() + INACTIVITY_MS
  let mirroredStdoutRemainder = ""
  const mirrorTaskControlLines = (text: string) => {
    const lines = (mirroredStdoutRemainder + text).split(/\r?\n/)
    mirroredStdoutRemainder = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("[task-control")) continue
      phaseDeadline = Date.now() + INACTIVITY_MS
      process.stdout.write(`[task-control activity] ${phase} received progress\n`)
    }
  }
  const stopReaders = new AbortController()
  const collect = async (
    stream: ReadableStream<Uint8Array>,
    append: (text: string) => void,
    mirror: (text: string) => unknown,
  ) => {
    const decoder = new TextDecoder()
    await stream.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          const text = decoder.decode(chunk, { stream: true })
          append(text)
          mirror(text)
        },
      }),
      { signal: stopReaders.signal },
    )
  }
  const readers = [
    collect(child.stdout, (text) => (stdout += text), mirrorTaskControlLines),
    collect(
      child.stderr,
      (text) => (stderr += text),
      () => undefined,
    ),
  ]
  let exitCode: number
  try {
    exitCode = await withinDeadline(phase, () => phaseDeadline, async () => {
      const [code] = await Promise.all([child.exited, ...readers] as const)
      return code
    })
  } catch (error) {
    stopReaders.abort(error)
    if (child.exitCode === null && child.signalCode == null) child.kill("SIGKILL")
    const cleanupDeadline = Date.now() + 5_000
    try {
      await withinDeadline(phase + " forced cleanup", () => cleanupDeadline, async () => {
        await Promise.all([child.exited, Promise.allSettled(readers)])
      })
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Task-control child settlement failed")
    }
    throw error
  }
  redactor.collect(JSON.parse(await fs.readFile(path.join(openCorvusRuntimeRoot, "data", "auth.json"), "utf8")))
  stdout = redactor.redact(stdout)
  stderr = redactor.redact(stderr)
  await fs.writeFile(path.join(runtimeRoot, `${phase}.stdout.log`), stdout)
  await fs.writeFile(path.join(runtimeRoot, `${phase}.stderr.log`), stderr)
  if (exitCode !== 0) {
    const output = [`[task-control ${phase} stdout]`, stdout, `[task-control ${phase} stderr]`, stderr].join("\n")
    const evidenceMarker = output.lastIndexOf("[task-control failure evidence]")
    const recoveryLines = output
      .split(/\r?\n/)
      .filter((line) =>
        /bootstrapping|recover-interrupted|recover-interrupted|drain-persisted|interrupted Task|Task root ingress failed|task loop failed/i.test(
          line,
        ),
      )
      .slice(-80)
      .join("\n")
    const evidence = evidenceMarker >= 0 ? output.slice(evidenceMarker) : output.slice(-65_536)
    const excerpt = [recoveryLines, evidence].filter(Boolean).join("\n").trim()
    throw new Error(`Task-control ${phase} phase failed (${exitCode}): ${excerpt}`)
  }
  return stdout
}

async function runDriver() {
  const maxRequests: number | null = JSON.parse(process.env.TASK_CONTROL_CHECK_MAX_REQUESTS ?? "256")
  if (maxRequests !== null && (!Number.isSafeInteger(maxRequests) || maxRequests <= 0)) {
    throw new Error("Total request budget must be null or a positive integer")
  }
  let remainingBudget = maxRequests
  const redactor = new CredentialRedactor()
  redactor.collect(process.env)
  const testProcessSupervisor = prepareTestProcessSupervisor()
  const isolatedRuntime = await bootstrapIsolatedTestRuntime("runner")
  applyIsolatedTestUserEnvironment(isolatedRuntime)
  if (testProcessSupervisor) process.env.OPENCORVUS_PROCESS_SUPERVISOR = testProcessSupervisor
  const runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-task-control-"))
  let primaryFailure: unknown
  try {
    await initRepository(path.join(runtimeRoot, "project"))
    const authSource = process.env[AUTH_SOURCE]?.trim()
    if (!authSource) throw new Error(`${AUTH_SOURCE} must explicitly name the authorized credential file`)
    redactor.collect(JSON.parse(await fs.readFile(authSource, "utf8")))
    await copyAuthorityFile(authSource, path.join(runtimeRoot, "runtime", "data", "auth.json"))
    await copyAuthorityFile(
      path.join(path.dirname(path.resolve(authSource)), "models.json"),
      path.join(runtimeRoot, "runtime", "data", "models.json"),
    )
    const repositoryRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()
    await fs.writeFile(
      path.join(runtimeRoot, "source.patch"),
      execFileSync("git", ["diff", "HEAD", "--", "packages", "expert-squads", "script"], { cwd: repositoryRoot }),
    )
    await fs.writeFile(
      path.join(runtimeRoot, "run.json"),
      JSON.stringify(
        {
          maxRequests,
          budgetScope: "all-phases-cumulative",
          sourceSHA: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot, encoding: "utf8" }).trim(),
          model: process.env[MODEL],
          runtime: { executable: process.execPath, bun: Bun.version },
          checkerSHA256: createHash("sha256")
            .update(await fs.readFile(import.meta.filename))
            .digest("hex"),
          auditSHA256: createHash("sha256")
            .update(await fs.readFile(path.join(import.meta.dir, "real-provider-audit.ts")))
            .digest("hex"),
        },
        null,
        2,
      ),
    )
    process.stdout.write(`[task-control evidence] root=${runtimeRoot}\n`)
    for (const phase of ["seed-ingress", "seed-cancellation", "verify"]) {
      await runPhaseProcess(phase, runtimeRoot, isolatedRuntime, remainingBudget, redactor)
      const receipt = JSON.parse(await fs.readFile(path.join(runtimeRoot, `${phase}.audit.json`), "utf8"))
      if (!Array.isArray(receipt.requests) || (remainingBudget !== null && receipt.requests.length > remainingBudget))
        throw new Error("Invalid phase request accounting")
      if (remainingBudget !== null) remainingBudget -= receipt.requests.length
    }
  } catch (error) {
    primaryFailure = error
  } finally {
    let cleanupFailure: unknown
    const validatedRoot = assertTemporaryRoot(runtimeRoot)
    for (const name of ["auth.json", "models.json"]) {
      try {
        await fs.rm(path.join(validatedRoot, "runtime", "data", name), { force: true })
      } catch (error) {
        cleanupFailure = error
      }
    }
    const phaseAudits = await Promise.all(
      ["seed-ingress", "seed-cancellation", "verify"].map(async (phase) => {
        try {
          return JSON.parse(await fs.readFile(path.join(validatedRoot, `${phase}.audit.json`), "utf8"))
        } catch (error) {
          return { phase, status: "unavailable", error: error instanceof Error ? error.message : String(error) }
        }
      }),
    )
    const budgetExhausted = phaseAudits.some((audit) => audit?.status === "budget_exhausted")
    if (!primaryFailure && phaseAudits.some((audit) => audit.status !== "passed")) {
      primaryFailure = new Error(
        budgetExhausted ? "E2E_REQUEST_BUDGET_EXHAUSTED" : "Task-control phase audit is incomplete",
      )
    }
    await fs.writeFile(
      path.join(validatedRoot, "driver-result.json"),
      redactor.redact(
        JSON.stringify(
          {
            maxRequests,
            budgetScope: "all-phases-cumulative",
            observedRequests: phaseAudits.reduce(
              (sum, audit) => sum + (Array.isArray(audit.requests) ? audit.requests.length : 0),
              0,
            ),
            accountingComplete: phaseAudits.every((audit) => Array.isArray(audit.requests)),
            status: budgetExhausted ? "budget_exhausted" : primaryFailure ? "failed" : "passed",
            error:
              primaryFailure instanceof Error
                ? primaryFailure.message
                : primaryFailure === undefined
                  ? undefined
                  : String(primaryFailure),
            credentialCleanup: cleanupFailure ? "failed" : "passed",
            phases: phaseAudits,
          },
          null,
          2,
        ),
      ),
    )
    process.stdout.write(`[task-control evidence] retained=${validatedRoot}\n`)
    // runtimeRoot is nested under the isolation owner after TEMP is rebound.
    // Retain that owner as evidence too; deleting it would erase this run.
    const cleanupFailures = [cleanupFailure].filter((value) => value !== undefined)
    if (primaryFailure && cleanupFailures.length > 0) {
      throw new AggregateError(
        [primaryFailure, ...cleanupFailures].map(
          (error) => new Error(redactor.redact(error instanceof Error ? error.message : String(error))),
        ),
        "Task-control checker failed and cleanup left residue",
      )
    }
    if (primaryFailure)
      throw new Error(
        redactor.redact(primaryFailure instanceof Error ? primaryFailure.message : String(primaryFailure)),
      )
    if (cleanupFailures.length === 1) throw cleanupFailures[0]
    if (cleanupFailures.length > 1)
      throw new AggregateError(cleanupFailures, "Task-control checker cleanup left residue")
  }
}

async function runServerPhase(phase: string, runtimeRoot: string) {
  if (!["seed-ingress", "seed-cancellation", "verify"].includes(phase))
    throw new Error("Unknown Task-control checker phase")
  const projectDirectory = path.join(runtimeRoot, "project")
  const checkpointPath = path.join(runtimeRoot, CHECKPOINT_FILE)
  const openCorvusRuntimeRoot = path.join(runtimeRoot, "runtime")
  process.env[OPENCORVUS_HOME] = openCorvusRuntimeRoot
  process.env.OPENCORVUS_TEST_HOME = openCorvusRuntimeRoot
  process.env.OPENCORVUS_TEST_PROCESS_ROOT = runtimeRoot
  process.env[TASK_PROCESS_MODE] = "native"
  if (process.env[CONFIG_SOURCE]?.trim()) process.env.OPENCORVUS_CONFIG = path.resolve(process.env[CONFIG_SOURCE]!)

  const selectedModel = process.env[MODEL]!.trim()
  const separator = selectedModel.indexOf("/")
  if (separator <= 0) throw new Error("Authorized model must name Provider/model")
  const { Auth } = await import("@/auth")
  const credential = await Auth.get(selectedModel.slice(0, separator))
  if (!credential) throw new Error("Authorized Provider credential is unavailable in the isolated runtime")
  const copiedAuthority = credential.type === "oauth" ? { copiedOAuthExpiresAt: credential.expires } : undefined
  if (copiedAuthority) assertCopiedOAuthAccess(copiedAuthority.copiedOAuthExpiresAt)
  using audit = new RealProviderAudit(
    selectedModel.slice(separator + 1),
    JSON.parse(process.env.TASK_CONTROL_CHECK_MAX_REQUESTS ?? "256"),
    undefined,
    copiedAuthority,
  )
  process.stdout.write(
    `[task-control phase] ${phase} credential-present kind=${credential.type} copied-oauth-refresh=forbidden\n`,
  )
  const [
    { Provider },
    { SessionStatus },
    { listenWithRecoveredServerRuntime, requireRecoveredServerRuntime },
    { assertStartedTaskProjectRecoverySucceeded, recoverStartedTaskExecutions },
    { Database, eq, asc, sql },
    { MessageTable, ProviderActivityRequestTable },
    { Instance },
    { ProcessSupervisor },
    { ProtocolStore },
    { Session },
    { listOwnedPromptSessionsForTask },
    { listRecoverableTaskIDs },
  ] = await Promise.all([
    import("@/provider/provider"),
    import("@/session/status"),
    import("@/cli/server-runtime"),
    import("@/engine/host-recovery"),
    import("@/storage/db"),
    import("@/session/session.sql"),
    import("@/project/instance"),
    import("@/shell/process-supervisor"),
    import("@/protocol/store"),
    import("@/session"),
    import("@/engine/runtime"),
    import("@/engine/store"),
  ])
  const promptProfile = await Instance.provideProjectIdentity({
    directory: projectDirectory,
    fn: async () => {
      const projected = await Provider.getModel(selectedModel.slice(0, separator), selectedModel.slice(separator + 1))
      if (projected.api.id !== audit.modelID)
        throw new Error("Authorized model is not projected to the exact requested API model")
      return PromptProfile.activeID(await Config.get())
    },
  })
  const listeningServer = await listenWithRecoveredServerRuntime({
    options: { hostname: "127.0.0.1", port: 0, randomPort: true },
    recover: async () => {
      assertStartedTaskProjectRecoverySucceeded(await recoverStartedTaskExecutions())
    },
    disposeInstances: () => Instance.disposeAll(),
  })
  const listenerPublishedAt = Date.now()
  audit.localOrigins.add(listeningServer.server.url.origin)
  const preparedServer = await requireRecoveredServerRuntime(listeningServer)
  process.stdout.write(`[task-control phase] ${phase} production recovery ready\n`)
  const server = preparedServer.server
  const base = server.url.toString().replace(/\/$/, "")
  const abortStream = new AbortController()
  let taskID = ""
  let primaryFailure: unknown

  const taskUrl = (suffix = "") => {
    if (!taskID) throw new Error("Task identity is not available")
    const url = new URL(`${base}/task/${taskID}${suffix}`)
    url.searchParams.set("directory", projectDirectory)
    return url
  }
  const json = async <T,>(url: URL, init?: RequestInit, expectedStatus?: number): Promise<T> => {
    const response = await fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(INACTIVITY_MS) })
    if (!response.ok) {
      throw new Error(`${init?.method ?? "GET"} ${url.pathname} failed ${response.status}: ${await response.text()}`)
    }
    if (expectedStatus !== undefined && response.status !== expectedStatus) {
      throw new Error(
        `${init?.method ?? "GET"} ${url.pathname} returned ${response.status}, expected ${expectedStatus}`,
      )
    }
    return (await response.json()) as T
  }
  const board = (signal?: AbortSignal) => json<Board>(taskUrl("/board"), { signal })
  const debugProjection = async (signal?: AbortSignal) => {
    const projection = await json<
      { status: "available"; entries: TaskRootIngress[] } | { status: "unavailable"; error: string }
    >(taskUrl("/debug/task-root-ingresses"), { signal })
    if (projection.status !== "available") {
      throw new Error(`Task-root ingress debug projection unavailable: ${projection.error}`)
    }
    return projection.entries
  }
  const openStream = async () => {
    const deadline = Date.now() + INACTIVITY_MS
    const response = await withinDeadline("Task event stream connection", () => deadline, (signal) =>
      fetch(taskUrl("/events"), { signal: AbortSignal.any([abortStream.signal, signal]) }),
    )
    if (!response.ok) throw new Error(`Task SSE connection failed ${response.status}`)
    const stream = new ActivityStream(response)
    stream.start()
    return stream
  }
  const sendMessage = (text: string) =>
    json<{ wake_status: string; ingress_id: string; user_message?: { info?: { id?: string } } }>(
      taskUrl("/message"),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, source: "operator.check" }),
      },
      202,
    )
  const { TaskCancellationProjection } = await import("@/engine/cancellation-origin")
  const cancel = async (requestID: string) =>
    TaskCancellationProjection.parse(
      await json<unknown>(
        taskUrl("/cancel"),
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-request-id": requestID },
          body: JSON.stringify({ surface: "api", reason: "real task-control checker cancellation" }),
        },
        202,
      ),
    )
  const createTask = async (input: { title: string; request: string }) => {
    const createUrl = new URL(`${base}/task`)
    createUrl.searchParams.set("directory", projectDirectory)
    createUrl.searchParams.set("init-git", "false")
    return await json<{ task_id: string }>(createUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-request-id": `task-control-${Date.now()}` },
      body: JSON.stringify(
        CreateTaskInput.parse({
          productPillar: "code",
          promptProfile,
          source: "task-control-check",
          title: input.title,
          request: input.request,
          ...(process.env[MODEL]?.trim() ? { model: process.env[MODEL]!.trim() } : {}),
        }),
      ),
    })
  }

  try {
    if (phase === "seed-ingress") {
      const preflight = await audit.preflight({
        serverURL: server.url,
        model: selectedModel,
        inactivityMs: INACTIVITY_MS,
        activity: SessionStatus.getActivity,
      })
      await fs.writeFile(path.join(runtimeRoot, "provider-preflight.json"), JSON.stringify(preflight, null, 2))
      const lifecycleAccepted = await createTask({
        title: "Real terminal lifecycle convergence",
        request: [
          "Dispatch the current workflow's appropriate implementation worker to inspect task-control-fixture.ts with the current projected production tools.",
          "When that worker reaches its exact terminal completed lifecycle, use that current result and complete this Task in the same control wake.",
          "Do not leave the Task active, wait for another message, or describe a terminal worker as still running.",
        ].join(" "),
      })
      taskID = lifecycleAccepted.task_id
      const lifecycleStream = await openStream()
      const lifecycleConvergence = await lifecycleStream.waitFor(
        "terminal worker lifecycle control convergence",
        async (signal) => {
          const current = await board(signal)
          const lineage = current.artifacts.find((artifact) => artifact.kind === "dispatch_lineage")
          const childSessionID =
            typeof lineage?.payload?.child_session_id === "string" ? lineage.payload.child_session_id : undefined
          if (!childSessionID) return undefined
          const lifecycle = ProtocolStore.listTaskEvents(taskID).find(
            (event) =>
              event.type === "agent.execution.lifecycle" &&
              event.sessionID === childSessionID &&
              event.payload?.status &&
              typeof event.payload.status === "object" &&
              (event.payload.status as { type?: unknown; reason?: unknown }).type === "terminal" &&
              (event.payload.status as { type?: unknown; reason?: unknown }).reason === "completed",
          )
          if (!lifecycle) return undefined
          const ingresses = await debugProjection(signal)
          const wake = ingresses.find(
            (ingress) =>
              ingress.sourceID === lifecycle.id &&
              (ingress.projection.state === "resolved" ||
                (ingress.projection.state === "terminal_inapplicable" && ingress.projection.boundary === "closed")),
          )
          if (!wake) return undefined
          if (current.task.status !== "inactive" || current.task.cancellation) {
            const root = current.executionProjection.occurrences.find(
              (occurrence) => occurrence.sessionID !== childSessionID && occurrence.kind === "orchestrator",
            )
            const pendingWake = activeTaskRootIngresses(ingresses).length > 0
            const allWorkersTerminal = current.executionProjection.occurrences
              .filter((occurrence) => occurrence.kind !== "orchestrator")
              .every((occurrence) => occurrence.latest?.status?.type === "terminal")
            if (
              current.task.status === "running" &&
              root?.latest?.status?.type === "idle" &&
              allWorkersTerminal &&
              !pendingWake
            ) {
              throw new Error(
                `Terminal lifecycle ingress ${wake.ingressID} resolved while Task ${taskID} remained active with an idle Orchestrator`,
              )
            }
            return undefined
          }
          const completed = ProtocolStore.listTaskEvents(taskID).findLast((event) => event.type === "task.settled")
          if (
            !completed ||
            completed.time.emitted < lifecycle.time.emitted ||
            completed.payload?.ingressID !== wake.ingressID
          )
            return undefined
          const { currentTaskObservationAnchor } = await import("@/engine/task-observation")
          const anchor = currentTaskObservationAnchor(taskID)
          if (!anchor.settled || !anchor.latestOrchestratorMessageID || current.executionProjection.taskID !== taskID)
            return undefined
          const finalWorkerSessionID = lifecycle.sessionID
          const finalMessageID = (lifecycle.payload?.status as { final_message_id?: string }).final_message_id
          if (!finalMessageID || finalWorkerSessionID !== childSessionID)
            throw new Error("Worker settlement lacks final message")
          const messages = await Session.messages({ sessionID: childSessionID })
          if (
            !messages.some(
              ({ info }) =>
                info.id === finalMessageID && info.role === "assistant" && info.time.completed && !info.error,
            )
          )
            throw new Error("Worker settlement is missing its persisted reply")
          return {
            taskID,
            childSessionID: finalWorkerSessionID,
            lifecycleEventID: lifecycle.id,
            wakeID: wake.ingressID,
            lifecycleEmittedAt: lifecycle.time.emitted,
            taskSettledAt: completed.time.emitted,
          }
        },
      )

      const accepted = await createTask({
        title: "Real task control convergence",
        request: [
          "Immediately dispatch one implementation worker to inspect task-control-fixture.ts with the current projected production tools.",
          "Use the bash tool to run repository TypeScript or tsserver diagnostics, and keep that supervised diagnostic process performing useful read-only inspection until cancellation.",
          "Remain responsive to operator progress questions while that worker continues.",
        ].join(" "),
      })
      taskID = accepted.task_id
      const stream = await openStream()
      const workerProcessObserved = stream.waitFor("real Task-owned worker tool process", async () => {
        const metrics = ProcessSupervisor.taskMetricsSnapshot(taskID)
        return metrics.live > 0
          ? { metrics, owners: processOwners(Object.values(metrics.owners).flatMap((owner) => owner.pids)) }
          : undefined
      })
      const dispatched = await stream.waitFor("detached live worker with idle root ingress owner", async (signal) => {
        const current = await board(signal)
        const lineage = current.artifacts.find((artifact) => artifact.kind === "dispatch_lineage")
        const childSessionID =
          typeof lineage?.payload?.child_session_id === "string" ? lineage.payload.child_session_id : undefined
        const child = current.executionProjection.occurrences.find(
          (occurrence) => occurrence.sessionID === childSessionID,
        )
        const activeIngress = activeTaskRootIngresses(await debugProjection(signal)).length > 0
        return lineage && child && child.latest?.status?.type !== "terminal" && !activeIngress
          ? { childSessionID: childSessionID! }
          : undefined
      })
      const { metrics: workerProcess, owners: workerOwners } = await workerProcessObserved

      const progressStartedAt = performance.now()
      const progress = await sendMessage("What is running right now? Answer without stopping the worker.")
      const progressRunning = await stream.waitFor(
        "operator ingress running projection",
        async (signal) => {
          const ingress = (await debugProjection(signal)).find((entry) => entry.ingressID === progress.ingress_id)
          return ingress && ["leased", "resolved"].includes(ingress.projection.state) ? ingress : undefined
        },
        2_000,
      )
      const progressRunningWithinMs = performance.now() - progressStartedAt
      await stream.waitFor("progress response while child remains live", async (signal) => {
        const current = await board(signal)
        const ingress = (await debugProjection(signal)).find(
          (entry) =>
            entry.ingressID === progress.ingress_id &&
            entry.projection.state === "resolved" &&
            entry.activations.length === 1 &&
            entry.decisions.length === 1 &&
            entry.decisions[0]?.command === "no_action",
        )
        const child = current.executionProjection.occurrences.find(
          (occurrence) => occurrence.sessionID === dispatched.childSessionID,
        )
        return ingress && child?.latest?.status?.type !== "terminal" ? ingress : undefined
      })
      if (progressRunningWithinMs >= 2_000) {
        throw new Error(`Operator ingress running projection took ${progressRunningWithinMs.toFixed(1)}ms`)
      }

      const firstRecovery = await sendMessage("Recovery message one: answer this before recovery message two.")
      const secondRecovery = await sendMessage("Recovery message two: answer only after recovery message one.")
      if (firstRecovery.wake_status !== "accepted" || secondRecovery.wake_status !== "accepted") {
        throw new Error(`FIFO recovery seed failed: ${JSON.stringify({ firstRecovery, secondRecovery })}`)
      }
      await stream.waitFor("running ingress before abrupt restart", async (signal) => {
        const ingress = (await debugProjection(signal)).find((entry) => entry.ingressID === firstRecovery.ingress_id)
        return ingress?.projection.state === "leased" ? ingress : undefined
      })
      const checkpoint: Checkpoint = {
        taskID,
        lifecycleConvergence,
        progressIngressID: progress.ingress_id,
        recoveryIngressIDs: [firstRecovery.ingress_id, secondRecovery.ingress_id],
        childSessionID: dispatched.childSessionID,
        progressRunningWithinMs,
        workerProcess,
        processOwners: workerOwners,
      }
      await fs.writeFile(checkpointPath, JSON.stringify(checkpoint), "utf8")
      void progressRunning
      writeFileSync(
        path.join(runtimeRoot, `${phase}.audit.json`),
        JSON.stringify(
          { phase, status: audit.exhausted ? "budget_exhausted" : "passed", requests: audit.requests },
          null,
          2,
        ),
      )
      process.exit(0)
    }

    const checkpoint = JSON.parse(await fs.readFile(checkpointPath, "utf8")) as Checkpoint
    taskID = checkpoint.taskID
    process.stdout.write(`[task-control phase] ${phase} checkpoint loaded for ${taskID}\n`)
    const stream = phase === "verify" ? undefined : await openStream()
    if (stream) process.stdout.write(`[task-control phase] ${phase} event stream connected\n`)

    if (phase === "seed-cancellation") {
      if (!stream) throw new Error("Cancellation seed requires the real Task event stream")
      const { currentRuntimeOccurrenceID } = await import("@/runtime/process-occurrence")
      const recoveryOwnerOccurrenceID = currentRuntimeOccurrenceID()
      const recovered = await stream.waitFor("FIFO ingress recovery after backend restart", async (signal) => {
        await board(signal)
        const debug = await debugProjection(signal)
        const ingresses = checkpoint.recoveryIngressIDs.map((id) => debug.find((ingress) => ingress.ingressID === id))
        if (!ingresses.every((ingress) => ingress?.projection.state === "resolved")) return undefined
        const activationTimes = ingresses.map((ingress) => ingress?.activations.at(-1)?.activatedAt ?? 0)
        const ownerOccurrenceIDs = ingresses.map((ingress) => ingress?.activations.at(-1)?.ownerOccurrenceID)
        if (ownerOccurrenceIDs.some((owner) => owner !== recoveryOwnerOccurrenceID)) {
          throw new Error(
            "Recovery requires both accepted inputs to execute under the current physical process occurrence",
          )
        }
        const firstActivation = ingresses[0]?.activations.find(
          (activation) => activation.ownerOccurrenceID === recoveryOwnerOccurrenceID,
        )
        if (!firstActivation) throw new Error("Recovery requires the first exact current-process activation")
        return activationTimes[0]! > 0 && activationTimes[0]! <= activationTimes[1]!
          ? { activationTimes, firstActivation, ownerOccurrenceIDs: ownerOccurrenceIDs as string[] }
          : undefined
      })
      const admission = Database.use((db) =>
        db
          .select({
            assistantMessageID: MessageTable.id,
            assistantCreatedAt: MessageTable.time_created,
            providerRequestID: ProviderActivityRequestTable.id,
            providerStartedAt: ProviderActivityRequestTable.time_created,
          })
          .from(MessageTable)
          .innerJoin(
            ProviderActivityRequestTable,
            eq(ProviderActivityRequestTable.assistant_message_id, MessageTable.id),
          )
          .where(sql`json_extract(${MessageTable.data}, '$.activationID') = ${recovered.firstActivation.activationID}`)
          .orderBy(asc(ProviderActivityRequestTable.time_created), asc(ProviderActivityRequestTable.id))
          .get(),
      )
      if (!admission)
        throw new Error("The first recovered activation requires its real assistant and streamed Provider activity")
      const recoveryActivationAfterListenerMs = recovered.firstActivation.activatedAt - listenerPublishedAt
      const recoveryExecutionAfterListenerMs = admission.assistantCreatedAt - listenerPublishedAt
      if (recoveryExecutionAfterListenerMs >= 5_000) {
        throw new Error(
          `First recovered execution admission took ${recoveryExecutionAfterListenerMs}ms after listener publication`,
        )
      }
      process.stdout.write(
        `[task-control phase] ${phase} first recovered execution after listener=${recoveryExecutionAfterListenerMs}ms\n`,
      )
      const inherited = await ProcessSupervisor.spawnTaskCommand(
        { taskID, cwd: projectDirectory },
        {
          executable: process.execPath,
          args: [
            "-e",
            "const {spawn}=require('node:child_process'); const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','inherit','inherit']}); process.stdout.write(String(c.pid)+'\\n'); setInterval(()=>{},1000)",
          ],
          owner: "task-control-inherited-stream",
        },
      )
      let inheritedOutput = ""
      inherited.stdout?.setEncoding("utf8")
      inherited.stdout?.on("data", (chunk) => (inheritedOutput += String(chunk)))
      const inheritedChildPID = await stream.waitFor("inherited-stream descendant PID", async () => {
        const pid = Number(inheritedOutput.trim().split(/\s+/)[0])
        return Number.isInteger(pid) && pid > 0 ? pid : undefined
      })
      const cancellationWorkerProcess = await stream.waitFor(
        "live Task-owned supervised process tree immediately before cancellation",
        async () => {
          const metrics = ProcessSupervisor.taskMetricsSnapshot(taskID)
          return metrics.owners["task-control-inherited-stream"]?.count ? metrics : undefined
        },
      )
      const priorOwners = processOwners([
        inherited.pid,
        inheritedChildPID,
        ...Object.values(cancellationWorkerProcess.owners).flatMap((owner) => owner.pids),
      ])
      const cancellationStartedAt = performance.now()
      const cancellationRequestedAt = Date.now()
      const receipt = await cancel("task-control-cancel-first")
      const cancellationAcceptedWithinMs = performance.now() - cancellationStartedAt
      if (cancellationAcceptedWithinMs >= 1_000) {
        throw new Error(`Cancellation receipt took ${cancellationAcceptedWithinMs.toFixed(1)}ms`)
      }
      if (receipt.status !== "cancelling") {
        throw new Error(
          `Cancellation restart seed reached ${receipt.status} before a durable pending checkpoint existed`,
        )
      }
      const cancellationRequestEventEmittedAt = ProtocolStore.requireEvent(receipt.requestEventID).time.emitted
      await fs.writeFile(
        checkpointPath,
        JSON.stringify({
          ...checkpoint,
          recoveryActivationTimes: recovered.activationTimes,
          recoveryListenerPublishedAt: listenerPublishedAt,
          recoveryFirstActivationAt: recovered.firstActivation.activatedAt,
          recoveryFirstActivationID: recovered.firstActivation.activationID,
          recoveryFirstAssistantMessageID: admission.assistantMessageID,
          recoveryFirstAssistantCreatedAt: admission.assistantCreatedAt,
          recoveryFirstProviderRequestID: admission.providerRequestID,
          recoveryFirstProviderStartedAt: admission.providerStartedAt,
          recoveryExecutionAfterListenerMs,
          recoveryActivationAfterListenerMs,
          recoveryActivationOwnerOccurrenceIDs: recovered.ownerOccurrenceIDs,
          cancellationAcceptedWithinMs,
          cancellationRequestEventID: receipt.requestEventID,
          cancellationRequestEventEmittedAt,
          cancellationRequestedAt,
          cancellationWorkerProcess,
          processOwners: [...checkpoint.processOwners, ...priorOwners],
        }),
        "utf8",
      )
      writeFileSync(
        path.join(runtimeRoot, `${phase}.audit.json`),
        JSON.stringify(
          { phase, status: audit.exhausted ? "budget_exhausted" : "passed", requests: audit.requests },
          null,
          2,
        ),
      )
      process.exit(0)
    }

    if (phase !== "verify") throw new Error(`Unknown task-control checker phase: ${phase}`)
    process.stdout.write(`[task-control phase] ${phase} awaiting terminal cancellation\n`)
    await waitForPolling(
      "terminal cancellation after backend restart",
      async (signal) => {
        const current = await board(signal)
        return current.task.status === "inactive" &&
          !current.task.cancellation &&
          current.executionProjection.stopBoundaries.length
          ? true
          : undefined
      },
      15_000,
    )
    const cancellationTerminal = ProtocolStore.listTaskEvents(taskID).find(
      (event) => event.type === "task.stop.settled" && event.causationID === checkpoint.cancellationRequestEventID,
    )
    if (!cancellationTerminal || checkpoint.cancellationRequestEventEmittedAt === undefined)
      throw new Error("Cancellation timing requires exact request and terminal events")
    const cancellationTerminalWithinMs =
      cancellationTerminal.time.emitted - checkpoint.cancellationRequestEventEmittedAt
    const cancellationObservedAfterTerminalMs = Date.now() - cancellationTerminal.time.emitted
    if (cancellationTerminalWithinMs < 0) throw new Error("Cancellation terminal precedes its request")
    if (cancellationTerminalWithinMs >= 15_000) {
      throw new Error(`Cancellation terminal convergence took ${cancellationTerminalWithinMs}ms across restart`)
    }
    const dispatchSettlements = (await board()).artifacts.filter((artifact) => artifact.kind === "dispatch_settlement")
    const promptOwners = await Instance.provide({
      directory: projectDirectory,
      fn: async () => listOwnedPromptSessionsForTask(taskID),
    })
    const recoverable = await Instance.provide({
      directory: projectDirectory,
      fn: async () => listRecoverableTaskIDs({ projectID: Instance.project.id }),
    })
    const { taskActivityInTransaction, taskWorkInTransaction } = await import("@/engine/task-observation")
    const physical = Database.readSnapshot((db) => ({
      activity: taskActivityInTransaction(db, taskID),
      work: taskWorkInTransaction(db, taskID),
    }))
    if (
      physical.work !== "settled" ||
      physical.activity.activity_status !== "inactive" ||
      physical.activity.stopping ||
      promptOwners.length ||
      recoverable.includes(taskID)
    )
      throw new Error("Cancelled Task must have a settled physical execution frontier")
    const { settledTaskStopProjection } = await import("@/engine/cancellation-projection")
    const stop = settledTaskStopProjection(taskID, cancellationTerminal.id)
    if (!stop || stop.requestEventID !== checkpoint.cancellationRequestEventID)
      throw new Error("Persisted stop wave does not match the admitted request")
    const events = ProtocolStore.listTaskEvents(taskID)
    const requestEvents = events.filter(
      (event) => event.type === "task.stop.requested" && event.id === stop.requestEventID,
    )
    const terminalEvents = events.filter(
      (event) => event.type === "task.stop.settled" && event.causationID === checkpoint.cancellationRequestEventID,
    )
    if (requestEvents.length !== 1 || terminalEvents.length !== 1) {
      throw new Error(
        `Cancellation cardinality mismatch: requests=${requestEvents.length}, terminals=${terminalEvents.length}`,
      )
    }
    const finalBoard = await board()
    if (
      finalBoard.executionProjection.taskID !== taskID ||
      finalBoard.executionProjection.stopBoundaries.at(-1)?.eventID !== cancellationTerminal.id
    )
      throw new Error("Restart observed the wrong stop boundary")
    const ingressDispositions = (await debugProjection()).map((ingress) => ({
      id: ingress.ingressID,
      label: ingress.projection.state,
    }))
    const unsettledIngresses = ingressDispositions.filter(
      (ingress) => !["resolved", "terminal_inapplicable"].includes(ingress.label),
    )
    if (unsettledIngresses.length > 0) {
      throw new Error(`Cancellation left nonterminal ingress: ${JSON.stringify(unsettledIngresses)}`)
    }
    const processMetrics = ProcessSupervisor.metricsSnapshot()
    const taskProcessMetrics = ProcessSupervisor.taskMetricsSnapshot(taskID)
    if (taskProcessMetrics.live !== 0)
      throw new Error(
        `Cancellation left Task-owned supervised processes live: ${JSON.stringify({ taskProcessMetrics, processMetrics })}`,
      )
    const survivingOldPIDs = checkpoint.processOwners
      .filter((owner) => observeRuntimeProcessOccurrence(owner) !== "dead_or_reused")
      .map((owner) => owner.pid)
    if (survivingOldPIDs.length > 0) {
      throw new Error(`Cancellation/restart left prior-process PID(s) live: ${survivingOldPIDs.join(", ")}`)
    }
    process.stdout.write(
      `[task-control result] ${JSON.stringify({
        status: "passed",
        taskID,
        lifecycleConvergence: checkpoint.lifecycleConvergence,
        progressIngressID: checkpoint.progressIngressID,
        recoveryIngressIDs: checkpoint.recoveryIngressIDs,
        recoveryActivationTimes: checkpoint.recoveryActivationTimes,
        recoveryListenerPublishedAt: checkpoint.recoveryListenerPublishedAt,
        recoveryFirstActivationAt: checkpoint.recoveryFirstActivationAt,
        recoveryFirstActivationID: checkpoint.recoveryFirstActivationID,
        recoveryFirstAssistantMessageID: checkpoint.recoveryFirstAssistantMessageID,
        recoveryFirstAssistantCreatedAt: checkpoint.recoveryFirstAssistantCreatedAt,
        recoveryFirstProviderRequestID: checkpoint.recoveryFirstProviderRequestID,
        recoveryFirstProviderStartedAt: checkpoint.recoveryFirstProviderStartedAt,
        recoveryExecutionAfterListenerMs: checkpoint.recoveryExecutionAfterListenerMs,
        recoveryActivationAfterListenerMs: checkpoint.recoveryActivationAfterListenerMs,
        recoveryActivationOwnerOccurrenceIDs: checkpoint.recoveryActivationOwnerOccurrenceIDs,
        childSessionID: checkpoint.childSessionID,
        progressRunningWithinMs: checkpoint.progressRunningWithinMs,
        workerProcess: checkpoint.workerProcess,
        cancellationWorkerProcess: checkpoint.cancellationWorkerProcess,
        processOwners: checkpoint.processOwners,
        survivingOldPIDs,
        workerRemainedLiveThroughProgress: true,
        cancellationRequestEventID: checkpoint.cancellationRequestEventID,
        cancellationRequestEventEmittedAt: checkpoint.cancellationRequestEventEmittedAt,
        cancellationAcceptedWithinMs: checkpoint.cancellationAcceptedWithinMs,
        cancellationTerminalWithinMs,
        cancellationObservedAfterTerminalMs,
        cancellationTerminalEvents: terminalEvents.length,
        ingressDispositions,
        dispatchSettlements,
        physicalExecutionFrontier: { ...physical, promptOwners, recoverable },
        processMetrics,
        taskProcessMetrics,
        restartPhases: ["pending_ingress", "pending_cancellation"],
      })}\n`,
    )
  } catch (error) {
    primaryFailure = error
    if (taskID) {
      try {
        await Instance.provide({
          directory: projectDirectory,
          fn: async () => {
            const current = await board(AbortSignal.timeout(5_000))
            const assistantMessages = (
              await Promise.all(
                current.executionProjection.occurrences.map(async (occurrence) => ({
                  sessionID: occurrence.sessionID,
                  messages: (await Session.messages({ sessionID: occurrence.sessionID }))
                    .filter((message) => message.info.role === "assistant")
                    .slice(-3)
                    .map((message) => ({
                      id: message.info.id,
                      parts: message.parts.map((part) => {
                        if (part.type === "text" || part.type === "reasoning") {
                          return { type: part.type, characterCount: part.text.length }
                        }
                        if (part.type === "tool") {
                          return {
                            type: part.type,
                            tool: part.tool,
                            callID: part.callID,
                            status: part.state.status,
                          }
                        }
                        return { type: part.type }
                      }),
                    })),
                })),
              )
            ).filter((session) => session.messages.length > 0)
            const ownedPromptSessions = listOwnedPromptSessionsForTask(taskID)
            const evidence = {
              phase,
              taskID,
              currentProjectID: Instance.project.id,
              taskStatus: current.task.status,
              recoverableTaskIDs: listRecoverableTaskIDs({ projectID: Instance.project.id }),
              ownedPromptSessions,
              processMetrics: ProcessSupervisor.metricsSnapshot(),
              taskProcessMetrics: ProcessSupervisor.taskMetricsSnapshot(taskID),
              // `interruptedSessionEvidence` came from a projection removed in 627146cc when
              // execution state converged on immutable facts. The dynamic destructure kept
              // resolving to `undefined`, so this diagnostic threw for every task that had a
              // root session. Interrupted execution is now observable through the process
              // recovery facts this check already reports below.
              wakes: current.artifacts
                .filter((artifact) => artifact.kind === "task_root_ingress")
                .map((artifact) => ({ id: artifact.id, status: artifact.label })),
              lineages: current.artifacts
                .filter((artifact) => artifact.kind === "dispatch_lineage")
                .map((artifact) => ({ id: artifact.id, status: artifact.label })),
              recoveryArtifacts: current.artifacts
                .filter((artifact) => ["task-infrastructure-error", "task_wait_job"].includes(artifact.kind))
                .map((artifact) => ({ id: artifact.id, kind: artifact.kind, status: artifact.label })),
              executionCount: current.executionProjection.occurrences.length,
              assistantMessages,
              recentProtocolEvents: ProtocolStore.listTaskEvents(taskID)
                .slice(-20)
                .map((event) => ({
                  id: event.id,
                  type: event.type,
                  sessionID: event.sessionID,
                  emittedAt: event.time.emitted,
                })),
            }
            process.stderr.write(`[task-control failure evidence] ${JSON.stringify(evidence)}\n`)
          },
        })
      } catch (diagnosticError) {
        process.stderr.write(
          `[task-control failure evidence unavailable] ${
            diagnosticError instanceof Error ? diagnosticError.name : "UnknownDiagnosticError"
          }\n`,
        )
      }
    }
  } finally {
    abortStream.abort()
    const cleanupFailures: unknown[] = []
    try {
      await server.stop(true)
    } catch (error) {
      cleanupFailures.push(error)
      try {
        await Instance.disposeAll()
      } catch (disposeError) {
        cleanupFailures.push(disposeError)
      }
    }
    try {
      Database.close()
    } catch (error) {
      cleanupFailures.push(error)
    }
    await fs.writeFile(
      path.join(runtimeRoot, `${phase}.audit.json`),
      JSON.stringify(
        {
          phase,
          status: audit.exhausted ? "budget_exhausted" : primaryFailure ? "failed" : "passed",
          requests: audit.requests,
        },
        null,
        2,
      ),
    )
    if (primaryFailure && cleanupFailures.length > 0) {
      throw new AggregateError([primaryFailure, ...cleanupFailures], "Task-control phase failed during cleanup")
    }
    if (primaryFailure) throw primaryFailure
    if (cleanupFailures.length === 1) throw cleanupFailures[0]
    if (cleanupFailures.length > 1) throw new AggregateError(cleanupFailures, "Task-control phase cleanup failed")
  }
}

requiredOptIn()
const phase = process.env[PHASE]?.trim()
const runtimeRoot = process.env[RUNTIME_ROOT]?.trim()
if (!phase && !runtimeRoot) {
  await runDriver()
} else if (phase && runtimeRoot) {
  await runServerPhase(phase, assertTemporaryRoot(runtimeRoot))
} else {
  throw new Error(`${PHASE} and ${RUNTIME_ROOT} must be provided together`)
}
