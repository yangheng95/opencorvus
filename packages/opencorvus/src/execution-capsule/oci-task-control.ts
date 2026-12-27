import { createHash } from "node:crypto"
import { spawnHostCommand } from "@/shell/process-supervisor/spawn"
import { disposeAndWaitForExit } from "@/shell/process-supervisor/settlement"
import { awaitWithAbort } from "@/util/abort"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { Filesystem } from "../util/filesystem"

export type OciTaskContainerDescriptor = Readonly<{
  controllerUnit: string
  outerSourceRoot: string
  outerVisibleRoot: string
  runc: string
  systemctl: string
  systemdRun: string
  toolchainRoot: string
  resources: Readonly<{
    memoryMaxBytes: number
    tasksMax: number
    nofileMax: number
    tmpfsMaxBytes: number
    cpuQuotaPercent: number
  }>
}>

export type OciTaskContainerCommand = Readonly<{
  executable: string
  args: readonly string[]
  environment: readonly string[]
  cwd: string
}>

export type OciTaskContainerControlResult = Readonly<{ code: number | null; stdout: string; stderr: string }>

type OciTaskContainerDiagnostics = Readonly<{
  unitProperties: OciTaskContainerControlResult
  unitStatus: OciTaskContainerControlResult
  unitStop?: OciTaskContainerControlResult
  unitReset?: OciTaskContainerControlResult
}>

const ControlResultSchema = z.object({
  code: z.number().int().nullable(),
  stdout: z.string(),
  stderr: z.string(),
})

const TerminalEvidenceSchema = z.object({
  schema_version: z.literal(1),
  container_id: z.string().min(1),
  unit_name: z.string().min(1),
  observation: z.string(),
  unit_properties: ControlResultSchema,
  unit_status: ControlResultSchema,
})

type TerminalEvidence = z.infer<typeof TerminalEvidenceSchema>

export class OciTaskContainerUnavailableError extends Error {
  override readonly name = "OciTaskContainerUnavailableError"
  readonly code = "EXECUTION_CAPSULE_RUNTIME_UNAVAILABLE" as const

  constructor(
    message: string,
    readonly diagnostics?: OciTaskContainerDiagnostics,
  ) {
    super(message)
  }
}

export function taskContainerRuntimeStateError(input: {
  containerID: string
  lastState: string
  diagnostics: OciTaskContainerDiagnostics
}) {
  return new OciTaskContainerUnavailableError(
    [
      `Task Container ${input.containerID} produced no trusted runtime-state activity after ${input.lastState}`,
      `Unit properties:\n${input.diagnostics.unitProperties.stdout || input.diagnostics.unitProperties.stderr}`,
      `Unit status:\n${input.diagnostics.unitStatus.stdout || input.diagnostics.unitStatus.stderr}`,
    ].join("\n"),
    input.diagnostics,
  )
}

const DEFAULT_CONTROL_COMMAND_TIMEOUT_MS = 30_000

export async function controlCommand(input: {
  executable: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  timeoutMs?: number
}): Promise<OciTaskContainerControlResult> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_CONTROL_COMMAND_TIMEOUT_MS
  const child = await spawnHostCommand({
    executable: input.executable, args: input.args, cwd: input.cwd, env: input.env,
    owner: "oci-task-controller", stdin: "ignore", terminateChildrenOnRootExit: true,
  })
  let stdout = ""
  let stderr = ""
  child.stdout?.setEncoding("utf8").on("data", chunk => (stdout += chunk))
  child.stderr?.setEncoding("utf8").on("data", chunk => (stderr += chunk))
  const timeout = AbortSignal.timeout(timeoutMs)
  let result: Awaited<typeof child.terminalFact> | undefined
  let timedOut = false
  try {
    const [fact] = await awaitWithAbort(Promise.all([child.terminalFact, child.exited, child.outputSettled]), timeout)
    result = fact
  } catch (error) {
    if (error !== timeout.reason) throw error
    timedOut = true
  } finally {
    await disposeAndWaitForExit(child, "OCI task controller")
  }
  if (timedOut || !result) {
    throw new OciTaskContainerUnavailableError(
      `Execution Capsule control command ${input.executable} timed out after ${timeoutMs}ms: ${stderr.trim()}`,
    )
  }
  if (result.signal) {
    throw new OciTaskContainerUnavailableError(
      `Execution Capsule control command ${input.executable} exited by ${result.signal}: ${stderr.trim()}`,
    )
  }
  return { code: result.exitCode, stdout: stdout.trim(), stderr: stderr.trim() }
}

export async function captureFailedUnitDiagnostics(input: {
  systemctl: string
  cwd: string
  unitName: string
  environment: NodeJS.ProcessEnv
  runControl?: typeof controlCommand
  onTerminalFacts?: (facts: {
    unitProperties: OciTaskContainerControlResult
    unitStatus: OciTaskContainerControlResult
  }) => Promise<void>
}) {
  const runControl = input.runControl ?? controlCommand
  const unitProperties = await runControl({
    executable: input.systemctl,
    args: [
      "--user",
      "show",
      input.unitName,
      "--all",
      "--property=ActiveState,SubState,Result,ExecMainCode,ExecMainStatus,StatusText",
    ],
    cwd: input.cwd,
    env: input.environment,
  })
  const unitStatus = await runControl({
    executable: input.systemctl,
    args: ["--user", "status", input.unitName, "--no-pager", "--full", "--lines=80"],
    cwd: input.cwd,
    env: input.environment,
  })
  await input.onTerminalFacts?.({ unitProperties, unitStatus })
  const { unitStop, unitReset } = await cleanupFailedUnit({
    systemctl: input.systemctl,
    cwd: input.cwd,
    unitName: input.unitName,
    environment: input.environment,
    runControl,
  })
  return { unitProperties, unitStatus, unitStop, unitReset }
}

async function cleanupFailedUnit(input: {
  systemctl: string
  cwd: string
  unitName: string
  environment: NodeJS.ProcessEnv
  runControl?: typeof controlCommand
}) {
  const runControl = input.runControl ?? controlCommand
  const unitStop = await cleanupControlResult(runControl, {
    executable: input.systemctl,
    args: ["--user", "stop", input.unitName],
    cwd: input.cwd,
    env: input.environment,
  })
  const unitReset = await cleanupControlResult(runControl, {
    executable: input.systemctl,
    args: ["--user", "reset-failed", input.unitName],
    cwd: input.cwd,
    env: input.environment,
  })
  return { unitStop, unitReset }
}

async function cleanupControlResult(
  runControl: typeof controlCommand,
  input: Parameters<typeof controlCommand>[0],
): Promise<OciTaskContainerControlResult> {
  try {
    return await runControl(input)
  } catch (error) {
    return { code: null, stdout: "", stderr: error instanceof Error ? error.message : String(error) }
  }
}

export function taskIdentity(taskID: string) {
  return createHash("sha256").update(taskID).digest("hex").slice(0, 32)
}

function physicalIdentity(controllerUnit: string, taskID: string) {
  const identity = taskIdentity(`${controllerUnit}\0${taskID}`)
  return {
    containerID: `opencorvus-${identity}`,
    unitName: `opencorvus-task-container-${identity}.service`,
    sliceName: `opencorvus-task-${identity}.slice`,
    identity,
  }
}

export function containerPaths(descriptor: OciTaskContainerDescriptor, taskID: string) {
  const physical = physicalIdentity(descriptor.controllerUnit, taskID)
  const root = path.join(descriptor.outerSourceRoot, "control", "task-containers", physical.identity)
  return {
    ...physical,
    root,
    bundle: path.join(root, "bundle"),
    rootfs: path.join(root, "bundle", "rootfs"),
    config: path.join(root, "bundle", "config.json"),
    processes: path.join(root, "bundle", "processes"),
    terminalEvidence: path.join(root, "terminal-evidence.json"),
    stateRoot: path.join(descriptor.outerSourceRoot, "control", "runc-state"),
  }
}

type OciTaskContainerPaths = ReturnType<typeof containerPaths>

export async function readTerminalEvidence(paths: OciTaskContainerPaths): Promise<TerminalEvidence | undefined> {
  try {
    const evidence = TerminalEvidenceSchema.parse(JSON.parse(await readFile(paths.terminalEvidence, "utf8")))
    if (evidence.container_id !== paths.containerID || evidence.unit_name !== paths.unitName) {
      throw new OciTaskContainerUnavailableError(
        `Task Container ${paths.containerID} terminal evidence identity does not match its physical container path`,
      )
    }
    return evidence
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    if (error instanceof OciTaskContainerUnavailableError) throw error
    throw new OciTaskContainerUnavailableError(
      `Task Container ${paths.containerID} terminal evidence is invalid: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

async function persistTerminalEvidence(
  paths: OciTaskContainerPaths,
  input: {
    observation: string
    unitProperties: OciTaskContainerControlResult
    unitStatus: OciTaskContainerControlResult
  },
): Promise<TerminalEvidence> {
  const evidence = TerminalEvidenceSchema.parse({
    schema_version: 1,
    container_id: paths.containerID,
    unit_name: paths.unitName,
    observation: input.observation,
    unit_properties: input.unitProperties,
    unit_status: input.unitStatus,
  })
  const created = await Filesystem.writeAtomicIfAbsent(
    paths.terminalEvidence,
    `${JSON.stringify(evidence, null, 2)}\n`,
    0o600,
  )
  if (created) return evidence
  const existing = await readTerminalEvidence(paths)
  if (!existing) throw new OciTaskContainerUnavailableError(`Task Container ${paths.containerID} lost terminal evidence`)
  return existing
}

export async function replayTerminalEvidenceFailure(input: {
  descriptor: OciTaskContainerDescriptor
  paths: OciTaskContainerPaths
  brokerEnvironment: NodeJS.ProcessEnv
  evidence: TerminalEvidence
}) {
  const cleanup = await cleanupFailedUnit({
    systemctl: input.descriptor.systemctl,
    cwd: input.descriptor.outerVisibleRoot,
    unitName: input.paths.unitName,
    environment: input.brokerEnvironment,
  })
  return taskContainerRuntimeStateError({
    containerID: input.evidence.container_id,
    lastState: input.evidence.observation,
    diagnostics: {
      unitProperties: input.evidence.unit_properties,
      unitStatus: input.evidence.unit_status,
      ...cleanup,
    },
  })
}

export async function captureAndPersistTerminalFailure(input: {
  descriptor: OciTaskContainerDescriptor
  paths: OciTaskContainerPaths
  brokerEnvironment: NodeJS.ProcessEnv
  observation: string
}) {
  let evidence: TerminalEvidence | undefined
  const diagnostics = await captureFailedUnitDiagnostics({
    systemctl: input.descriptor.systemctl,
    cwd: input.descriptor.outerVisibleRoot,
    unitName: input.paths.unitName,
    environment: input.brokerEnvironment,
    async onTerminalFacts(facts) {
      evidence = await persistTerminalEvidence(input.paths, { observation: input.observation, ...facts })
    },
  })
  return taskContainerRuntimeStateError({
    containerID: evidence?.container_id ?? input.paths.containerID,
    lastState: evidence?.observation ?? input.observation,
    diagnostics: evidence
      ? {
          ...diagnostics,
          unitProperties: evidence.unit_properties,
          unitStatus: evidence.unit_status,
        }
      : diagnostics,
  })
}

const UNIT_RUNTIME_PROPERTIES =
  "LoadState,ActiveState,SubState,Result,ExecMainCode,ExecMainStatus,MainPID" as const

type UnitRuntime = Readonly<{
  loadState: string
  activeState: string
  subState: string
  result: string
  execMainCode: string
  execMainStatus: string
  mainPID: number
}>

function unitProperty(stdout: string, name: string): string {
  const prefix = `${name}=`
  const line = stdout.split("\n").find((item) => item.startsWith(prefix))
  if (!line) throw new OciTaskContainerUnavailableError(`Task Container unit inspection omitted ${name}`)
  return line.slice(prefix.length)
}

export async function inspectUnitRuntime(input: {
  descriptor: OciTaskContainerDescriptor
  paths: OciTaskContainerPaths
  brokerEnvironment: NodeJS.ProcessEnv
}): Promise<{ result: OciTaskContainerControlResult; runtime?: UnitRuntime }> {
  const result = await controlCommand({
    executable: input.descriptor.systemctl,
    args: ["--user", "show", input.paths.unitName, `--property=${UNIT_RUNTIME_PROPERTIES}`],
    cwd: input.descriptor.outerVisibleRoot,
    env: input.brokerEnvironment,
  })
  if (result.code !== 0) return { result }
  return {
    result,
    runtime: {
      loadState: unitProperty(result.stdout, "LoadState"),
      activeState: unitProperty(result.stdout, "ActiveState"),
      subState: unitProperty(result.stdout, "SubState"),
      result: unitProperty(result.stdout, "Result"),
      execMainCode: unitProperty(result.stdout, "ExecMainCode"),
      execMainStatus: unitProperty(result.stdout, "ExecMainStatus"),
      mainPID: Number(unitProperty(result.stdout, "MainPID")),
    },
  }
}

export function isTrustedRunningUnit(runtime: UnitRuntime) {
  return runtime.activeState === "active" && runtime.subState === "running" && Number.isInteger(runtime.mainPID) && runtime.mainPID > 0
}
