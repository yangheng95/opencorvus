import { randomUUID } from "node:crypto"
import { watch } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import { PROCESS_SETTLEMENT_TIMEOUT_MS } from "@opencorvus-ai/util/process"
import { createOpenCorvusTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { BunExecutable } from "@/bun/executable"
import z from "zod"

export const LaunchReceipt = z.object({
  processOccurrenceID: z.string().min(1),
  launcher: z.enum(["launched", "failed", "timed_out"]),
  exitCode: z.number().int().nullable(),
  signal: z.string().nullable(),
  commandStart: z.enum(["started", "failed", "timed_out", "unobserved"]),
}).meta({ ref: "SystemTerminalLaunchReceipt" })
export type LaunchReceipt = z.infer<typeof LaunchReceipt>

// Runs *inside* the new terminal, including Terminal.app's separate shell.
// Keep the target in the foreground with the terminal's stdio. Only the OS
// spawn event can acknowledge startup. An expired observer owns no processes.
const adapter = [
  "const {spawn} = require('node:child_process');",
  "const {mkdirSync} = require('node:fs');",
  "const plan = JSON.parse(Buffer.from(process.argv[1], 'base64url').toString());",
  "delete process.env.BUN_BE_BUN;",
  "function report(state) {",
  "  try { mkdirSync(plan.marker + state); } catch (error) { if (error.code === 'ENOENT') return; console.error(error); }",
  "}",
  "function failed(error) { report('failed'); console.error(error.message); process.exitCode = 126; }",
  "try {",
  "  const child = spawn(plan.command, plan.args, {cwd: plan.cwd, stdio: 'inherit', windowsVerbatimArguments: plan.windowsVerbatimArguments});",
  "  child.once('error', failed);",
  "  child.once('spawn', () => report('started'));",
  "  child.once('exit', code => { process.exitCode = code ?? 1; });",
  "} catch (error) { failed(error); }",
].join(" ")

export interface CommandSpec {
  command: string
  args: string[]
  windowsVerbatimArguments?: boolean
}

export async function launchDetached(input: {
  cwd: string
  env: NodeJS.ProcessEnv
  target: CommandSpec
  launcher: (adapter: CommandSpec) => CommandSpec
  waitForLauncherExit: boolean
  acknowledgementMs?: number
}): Promise<LaunchReceipt> {
  const processOccurrenceID = randomUUID()
  const directory = await createOpenCorvusTemporaryDirectory("terminal-")
  let observer: ReturnType<typeof watch> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const marker = path.join(directory, processOccurrenceID + ".")
    const plan = Buffer.from(JSON.stringify({ ...input.target, cwd: input.cwd, marker })).toString("base64url")
    const spec = input.launcher({ command: BunExecutable.resolve(), args: ["--no-env-file", "-e", adapter, plan] })
    const started = Promise.withResolvers<"started" | "failed">()
    observer = watch(directory, (_, name) => {
      if (name === processOccurrenceID + ".started") started.resolve("started")
      if (name === processOccurrenceID + ".failed") started.resolve("failed")
    })
    observer.on("error", () => observer?.close())
    const deadline = new Promise<"timed_out">(resolve => {
      timeout = setTimeout(() => resolve("timed_out"), input.acknowledgementMs ?? PROCESS_SETTLEMENT_TIMEOUT_MS)
    })
    const acknowledgement = Promise.race([started.promise, deadline])
    let child: Awaited<ReturnType<typeof NodeProcess.spawn>>
    try {
      child = await NodeProcess.spawn({
        occurrenceID: processOccurrenceID,
        command: { executable: spec.command, args: spec.args },
        cwd: input.cwd,
        ownership: "detached",
        env: input.env,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: false,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
      })
    } catch {
      return { processOccurrenceID, launcher: "failed", exitCode: null, signal: null, commandStart: "unobserved" }
    }
    child.unref()
    // cmd start and osascript hand off to a different process. A terminal
    // emulator or a foreground profile can instead live for the entire session.
    const terminal = child.terminal.catch(() => "launcher_error" as const)
    const observed = await Promise.race(input.waitForLauncherExit ? [terminal, deadline] : [terminal, acknowledgement])
    const exit = typeof observed === "object" ? observed : undefined
    const failed = exit ? exit.exitCode !== 0 : observed === "launcher_error"
    const status = failed ? "unobserved" : await acknowledgement
    const commandStart = status === "started" || status === "failed" ? status : await finalStart(marker, status)
    return {
      processOccurrenceID: child.occurrenceID,
      launcher: failed ? "failed" : observed === "timed_out" ? "timed_out" : "launched",
      exitCode: exit?.exitCode ?? null,
      signal: exit?.signal ?? null,
      commandStart,
    }
  } finally {
    clearTimeout(timeout)
    observer?.close()
    await removeManagedDirectoryTree(directory)
  }
}

// Exit can beat the filesystem notification. Read the exact occurrence at
// settlement even if the directory observer closed or coalesced events.
async function finalStart(marker: string, status: "timed_out" | "unobserved") {
  const entries = await fs.readdir(path.dirname(marker))
  for (const state of ["started", "failed"] as const) {
    if (entries.includes(path.basename(marker) + state)) return state
  }
  return status
}
