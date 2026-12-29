import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { Tool } from "./tool"
import { Log } from "../util/log"
import { Instance } from "../project/instance"
import { Shell } from "@/shell/shell"
import { shellResultOutput, type ShellTermination } from "@opencorvus-ai/util/shell-result"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Sandbox } from "@/sandbox"
import { writeScope } from "./external-directory"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { ShellOutputAccumulator, shellMetadataOutput } from "@/shell/output"
import { createBashSpawnDiagnostics, prepareShellToolOutput } from "./bash-command"
import { createBashNetwork } from "./bash-network"

export type BashOutputObserver = (input: { stream: "stdout" | "stderr"; chunk: string; output: string }) => void

export function bashParameters(declared: ReturnType<typeof Shell.forTool>) {
  return z.object({
    command: z.string().min(1, "command is required").describe("Command to run"),
    timeout: numericInput(z.number().finite().positive("Timeout must be a positive number").describe("Timeout ms")).optional(),
    workdir: z.string().describe(`Working dir (default ${Instance.directory})`).optional(),
    description: z.string().describe("5-10 word summary"),
    background: z.boolean().describe("Run in background (manage via `process`)").optional(),
    leaseTimeout: numericInput(
      z.number().finite().positive("leaseTimeout must be a positive number").describe("Background lease ms (default 3600000)"),
    ).optional(),
    yield_time_ms: numericInput(
      z.number().int().min(100).max(300_000).describe("Inline wait ms (100-300000) before background handoff"),
    ).optional(),
    shell_id: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_.-]+$/)
      .describe("Persistent shell ID (keeps env/vars/cwd)")
      .optional(),
    reset_shell: z.boolean().describe("Restart `shell_id` cleanly first").optional(),
    sandbox_permissions: z
      .enum(["use_default", "require_escalated"])
      .describe("'require_escalated' + `justification` for host execution")
      .optional(),
    justification: z.string().trim().min(1).max(500).describe("Required reason for 'require_escalated'").optional(),
    tty: z
      .boolean()
      .describe(
        declared.supportsTty
          ? "Allocate PTY for REPLs/TUIs"
          : "Use pipes (false) for Windows restricted-token commands",
      )
      .optional(),
    cols: numericInput(z.number().int().min(20).max(500).describe("PTY cols (default 120)")).optional(),
    rows: numericInput(z.number().int().min(5).max(200).describe("PTY rows (default 40)")).optional(),
  }).strict()
}

type PersistentContext = {
  params: z.infer<ReturnType<typeof bashParameters>>
  ctx: Tool.Context
  network: ReturnType<typeof createBashNetwork>
  deadline: Parameters<typeof createBashNetwork>[4]
  sandboxPolicy: Parameters<typeof createBashNetwork>[0]
  detectedSandboxBackend: Parameters<typeof createBashNetwork>[1]
  executionCapsuleActive: boolean
  childEnv: NodeJS.ProcessEnv
  sandboxFingerprint: string
  executionAuthority: ReturnType<typeof Tool.requireExecutionAuthority>
  shell: string
  cwd: string
  scope: Awaited<ReturnType<typeof writeScope>>
  validateAuthorization: Parameters<typeof PersistentShellRegistry.execute>[0]["validateAuthorization"]
  localEnvironment: { command: string }
  timeout: number
  handoffMs?: number
  leaseMs: number
  onBackgroundSettled?: ReturnType<typeof BackgroundWakeup.bindProcessSettlement>
  spawnDiagnostics: ReturnType<typeof createBashSpawnDiagnostics>
  log: ReturnType<typeof Log.create>
}

export async function runPersistentBash(shellID: string, context: PersistentContext) {
  const {
    params, ctx, network, deadline, sandboxPolicy, detectedSandboxBackend, executionCapsuleActive,
    childEnv, sandboxFingerprint, executionAuthority, shell, cwd, scope, validateAuthorization,
    localEnvironment, timeout, handoffMs, leaseMs, onBackgroundSettled, spawnDiagnostics, log,
  } = context
  const { acquireResources } = network
  const persistentSandboxBackend =
    sandboxPolicy.mode === "full-access"
      ? "none"
      : executionCapsuleActive
        ? "execution-capsule"
        : (detectedSandboxBackend?.backend ?? "none")
  const liveOutput = new ShellOutputAccumulator()
  ctx.metadata({ metadata: liveOutput.metadata(params.description) })
  const outputObserver =
    typeof ctx.extra?.bashOutputObserver === "function"
      ? (ctx.extra.bashOutputObserver as BashOutputObserver)
      : undefined

  let persistentWindowsSandboxProfile: ProcessSupervisor.WindowsSandboxProfile | undefined

  const res = await PersistentShellRegistry.execute({
    sessionID: ctx.sessionID,
    shellID,
    reset: params.reset_shell === true,
    validateAuthorization,
    command: localEnvironment.command,
    explicitWorkdir: params.workdir ? cwd : undefined,
    ...(handoffMs === undefined
      ? { timeoutMs: timeout }
      : { handoff: { afterMs: handoffMs, leaseMs, yielded: !params.background } }),
    abort: deadline.signal,
    onOutput: (stream, chunkText) => {
      const buf = Buffer.from(chunkText, "utf8")
      const text = liveOutput.append(stream, buf)
      outputObserver?.({ stream, chunk: text, output: liveOutput.result })
      const metadata = liveOutput.takeProgress(params.description)
      if (metadata) ctx.metadata({ metadata })
    },
    spawnInput: {
      shell,
      cwd,
      env: childEnv,
      sandboxFingerprint,
      deadlineAt: deadline.deadlineAt,
      acquireResources,
      sandboxBackend: persistentSandboxBackend,
      wrapCommand: (workerScript) => {
        if (sandboxPolicy.mode === "full-access") return workerScript
        const wrapped = Sandbox.wrapShellCommand({
          shell,
          command: workerScript,
          policy: sandboxPolicy,
          backend: detectedSandboxBackend,
          executionCapsuleActive,
          proxyPort: network.proxy?.port,
          proxyBridge: network.bridge
            ? {
                hostSocketPath: network.bridge.socketPath,
                containerSocketPath: network.bridge.containerSocketPath,
              }
            : undefined,
        })
        persistentWindowsSandboxProfile = wrapped.windowsSandboxProfile
        return wrapped.sandboxed &&
          wrapped.backend !== "execution-capsule" &&
          wrapped.backend !== "windows-restricted-token"
          ? Sandbox.toPosixShellCommand(wrapped)
          : workerScript
      },
      spawn: (spawnOpts) =>
        executionAuthority.kind === "task"
          ? ProcessSupervisor.spawnTaskShell(
              { taskID: executionAuthority.taskID, cwd: spawnOpts.cwd },
              {
                signal: spawnOpts.signal,
                deadlineAt: spawnOpts.deadlineAt,
                command: spawnOpts.command,
                shell: spawnOpts.shell,
                env: spawnOpts.env,
                stdin: spawnOpts.stdin,
                terminateChildrenOnRootExit: spawnOpts.terminateChildrenOnRootExit,
                ...(persistentWindowsSandboxProfile
                  ? { windowsSandboxProfile: persistentWindowsSandboxProfile }
                  : {}),
              },
            )
          : ProcessSupervisor.spawnHostShell({
              ...spawnOpts,
              ...(persistentWindowsSandboxProfile
                ? { windowsSandboxProfile: persistentWindowsSandboxProfile }
                : {}),
            }),
    },
    onBackgroundSettled,
  })
  log.info("persistent shell admission", {
    ...spawnDiagnostics,
    persistentShellReused: res.reused,
    sandboxBackend: res.sandboxBackend,
    sandboxPolicyDrifted: res.policyDrifted,
  })
  const { pid, stopped: stop } = res
  const processRef = res.backgrounded ? `shell:${res.shellID}` : null
  const resultMetadata = [`persistent shell_id: ${res.shellID}`]
  if (processRef) {
    liveOutput.detach()
    const status = res.yielded
      ? `command yielded to background after ${params.yield_time_ms} ms and continues running`
      : "bash tool returned while command continues running"
    resultMetadata.push(
      `background process_id: ${processRef}`,
      `${status} in persistent shell (pid=${pid ?? "unknown"}, next_cursor=${res.nextCursor})`,
      `background process lease timeout: ${leaseMs} ms`,
      `use the 'process' tool with action='output' (wait_ms, cursor=${res.nextCursor}) or action='stop' and process_id='${processRef}'`,
    )
  } else {
    liveOutput.end()
    if ((!stop || stop.kind === "exit") && res.cwd) await scope.checkDirectory(res.cwd)
    resultMetadata.push(`persistent shell cwd: ${res.cwd}`)
  }
  if (res.policyDrifted) {
    resultMetadata.push(`persistent shell '${shellID}' reset due to sandbox policy change`)
  }
  let termination: ShellTermination | undefined
  if (stop?.kind === "exit") {
    resultMetadata.push(`persistent shell '${shellID}' exited and will recreate cleanly on next call`)
  } else if (stop?.kind === "timeout") {
    termination = "timeout"
    const limit = params.background ? `background lease ${leaseMs} ms` : `timeout ${timeout} ms`
    resultMetadata.push(`bash tool terminated persistent shell '${shellID}' after exceeding ${limit}`)
  } else if (stop?.kind === "abort") {
    termination = stop.reason === deadline.timeoutReason ? "timeout" : "cancelled"
    if (termination === "timeout") {
      resultMetadata.push(
        "Tool execution deadline expired during persistent shell command (includes queue and startup time)",
      )
    } else if (ctx.abort.aborted && stop.reason === ctx.abort.reason) {
      resultMetadata.push("Command cancelled by caller")
    } else {
      resultMetadata.push("Command cancelled because the persistent shell session closed")
    }
  }
  const prepared = prepareShellToolOutput({
    stdout: res.stdout,
    stderr: res.stderr,
    exitCode: res.exitCode,
    details: resultMetadata,
  })
  return {
    title: params.description,
    metadata: {
      refused: false as boolean,
      command: params.command,
      output: shellMetadataOutput(prepared.output),
      output_bytes: Buffer.byteLength(res.stdout, "utf8") + Buffer.byteLength(res.stderr, "utf8"),
      exit: res.exitCode,
      ...(termination && { termination }),
      pid,
      process_id: processRef,
      ...(res.commandID && { commandID: res.commandID }),
      background: res.backgrounded,
      yielded: res.yielded,
      tty: false,
      shell_id: res.shellID,
      ...(stop ? { stoppedPersistentShellID: shellID } : {}),
      description: params.description,
    },
    output: prepared.output,
    logicalLines: prepared.logicalLines,
    summarize: prepared.summarize,
  }
}
