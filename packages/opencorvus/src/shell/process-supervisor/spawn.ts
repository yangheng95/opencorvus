import { nodeProcessByteSink } from "@opencorvus-ai/util/process-node"
import {
  type SpawnOptions,
  type CommandSpawnOptions,
  type ShellStartAdmission,
  type Handle,
  type Factory,
  type CommandFactory,
} from "./contracts"
import { combineFailures } from "./errors"
import { disposeAndWaitForExit } from "./settlement"
import { spawnWindowsShell, spawnWindowsCommand } from "./windows-spawn"
import { spawnPosixCommand, spawnUnixShell } from "./posix-spawn"
import { trackLiveHandle } from "./registry"

let factory: Factory | undefined

let commandFactory: CommandFactory | undefined

export async function spawnHostShell(opts: SpawnOptions): Promise<Handle> {
  return trackLiveHandle(opts, await spawnNativeShell(opts))
}

export async function spawnHostShellGated(
  opts: Omit<SpawnOptions, "stdin">,
  admit: ShellStartAdmission,
): Promise<Handle> {
  const tracked = trackLiveHandle(opts, await defaultSpawnGatedShell(opts))
  return openShellStartGate(tracked, admit)
}

export async function spawnHostCommand(opts: CommandSpawnOptions): Promise<Handle> {
  return trackLiveHandle(opts, await spawnNativeCommand(opts))
}

export function setFactoryForTest(next: Factory | undefined) {
  const previous = factory
  factory = next
  return () => {
    factory = previous
  }
}

export function setCommandFactoryForTest(next: CommandFactory | undefined) {
  const previous = commandFactory
  commandFactory = next
  return () => {
    commandFactory = previous
  }
}

const GATED_PREV_BUN_BE_BUN_ENV_KEY = "__OPENCORVUS_GATED_PREV_BUN_BE_BUN"

function gatedRuntimeEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const source = env ?? process.env
  const previous = source.BUN_BE_BUN
  return {
    ...source,
    BUN_BE_BUN: "1",
    [GATED_PREV_BUN_BE_BUN_ENV_KEY]: previous === undefined ? "0" : `1:${previous}`,
  }
}

const GATED_RUNTIME_SHELL_SCRIPT = String.raw`
const { spawn } = require("node:child_process")
const plan = process.platform === "win32"
? JSON.parse(process.argv[1])
: { executable: process.argv[1], args: ["-c", process.argv[2]] }
const frames = ["start\n", "start\r\n"]
let frame = ""
function rejectFrame(reason) {
  console.error("shell_start_frame_" + reason)
  process.exit(125)
}
function readFrame(chunk) {
  if (frame.length + chunk.length > 7) rejectFrame("oversized")
  frame += chunk.toString("latin1")
  if (!frames.some(value => value.startsWith(frame))) rejectFrame("malformed")
  if (!frame.endsWith("\n")) return
  process.stdin.off("data", readFrame)
  process.stdin.pause()
  const childEnv = { ...process.env }
  const prevMarker = childEnv.__OPENCORVUS_GATED_PREV_BUN_BE_BUN
  delete childEnv.__OPENCORVUS_GATED_PREV_BUN_BE_BUN
  if (typeof prevMarker === "string" && prevMarker.startsWith("1:")) {
    childEnv.BUN_BE_BUN = prevMarker.slice(2)
  } else {
    delete childEnv.BUN_BE_BUN
  }
  const child = spawn(plan.executable, plan.args, {
    argv0: plan.argv0,
    windowsVerbatimArguments: plan.windowsVerbatimArguments === true,
    cwd: process.cwd(),
    env: childEnv,
    stdio: ["ignore", "inherit", "inherit"],
  })
  child.once("error", (error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(126)
  })
  child.once("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}
process.stdin.on("data", readFrame)
process.stdin.once("end", () => {
  if (!frame.endsWith("\n")) rejectFrame("incomplete")
})
process.stdin.resume()
`

function gatedRuntimeShellCommand(opts: Omit<SpawnOptions, "stdin"> & { cwd?: string }): CommandSpawnOptions {
  return {
    executable: process.execPath,
    args: ["-e", GATED_RUNTIME_SHELL_SCRIPT, opts.shell, opts.command],
    cwd: opts.cwd,
    env: gatedRuntimeEnv(opts.env),
    stdin: "pipe",
    gracefulTerminationMs: opts.gracefulTerminationMs,
    owner: opts.owner,
    taskCancellationRole: opts.taskCancellationRole,
    signal: opts.signal,
    deadlineAt: opts.deadlineAt,
    terminateChildrenOnRootExit: opts.terminateChildrenOnRootExit,
  }
}

export async function openShellStartGate(handle: Handle, admit: ShellStartAdmission): Promise<Handle> {
  try {
    const stdin = nodeProcessByteSink(handle.stdin)
    if (!stdin) throw new Error(`Gated shell process ${handle.pid} has no start-gate input`)
    await admit(handle)
    await stdin.write(Buffer.from("start\n"))
    await stdin.close()
    return handle
  } catch (error) {
    try {
      await disposeAndWaitForExit(handle, "gated shell admission")
    } catch (cleanupError) {
      throw combineFailures("Gated shell admission and cleanup failed", [error, cleanupError])
    }
    throw error
  }
}

async function defaultSpawnShell(opts: SpawnOptions): Promise<Handle> {
  if (process.platform === "win32") return await spawnWindowsShell(opts)
  return spawnUnixShell(opts)
}

export async function defaultSpawnGatedShell(opts: Omit<SpawnOptions, "stdin">): Promise<Handle> {
  if (process.platform === "win32") {
    return spawnWindowsShell(
      { ...opts, env: gatedRuntimeEnv(opts.env), stdin: "pipe" },
      {
        executable: process.execPath,
        script: GATED_RUNTIME_SHELL_SCRIPT,
      },
    )
  }
  return spawnNativeCommand(gatedRuntimeShellCommand(opts))
}

export async function defaultSpawnCommand(opts: CommandSpawnOptions) {
  opts.signal?.throwIfAborted()
  return process.platform === "win32" ? spawnWindowsCommand(opts) : spawnPosixCommand(opts)
}

export function spawnNativeShell(opts: SpawnOptions) {
  return (factory ?? defaultSpawnShell)(opts)
}

export function spawnNativeCommand(opts: CommandSpawnOptions) {
  return (commandFactory ?? defaultSpawnCommand)(opts)
}
