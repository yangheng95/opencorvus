import fs from "node:fs/promises"
import path from "node:path"
import { Process } from "../../src/util/process"
import { prepareWorkArtifactRuntimeEnvironment, type OfficeCliRunner } from "../../src/work-artifact/presentation"

// Keep the native qualification's existing business limits. Diagnostics observe
// the same owned child; they neither supply child activity nor retry its work.
const inactivityTimeoutMs = 45_000

export function observedNativeOfficeCli(executable: string): OfficeCliRunner {
  let sequence = 0
  let root: Promise<string> | undefined
  const directory = () => root ??= (async () => {
    const parent = process.env.OPENCORVUS_TEST_PROCESS_ROOT
    if (!parent) throw new Error("Native process diagnostics require the isolated test root")
    return fs.mkdtemp(path.join(parent, "office-process-diagnostics-"))
  })()
  return async (input) => {
    const id = ++sequence
    const startedAt = Date.now()
    const target = path.join(await directory(), String(id))
    let pid: number | undefined
    let occurrenceID: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let sampling: Promise<void> | undefined
    const write = async (name: string, data: unknown) => {
      await fs.mkdir(target, { recursive: true })
      await fs.writeFile(path.join(target, name), JSON.stringify(data, null, 2) + "\n")
    }
    const snapshot = async () => {
      const source = input.args[1]
      if (source && path.isAbsolute(source) && [".xlsx", ".docx", ".pptx"].includes(path.extname(source))) {
        await fs.mkdir(target, { recursive: true })
        await fs.copyFile(source, path.join(target, `input${path.extname(source)}`))
      }
    }
    const sample = async () => {
      await snapshot().catch((error) => console.error("Slow native Office input retention failed", error))
      if (process.platform !== "darwin" || !pid) return
      const identity = await Process.runHost(["/bin/ps", "-ww", "-p", String(pid), "-o", "comm="], { timeoutMs: 5000, nothrow: true })
      const stats = await Process.runHost(["/bin/ps", "-ww", "-p", String(pid), "-o", "pid=,ppid=,stat=,etime=,time=,%cpu=,comm="], { timeoutMs: 5000, nothrow: true })
      await write("process.json", { pid, occurrenceID, executable, identity: identity.stdout.toString(), identityExit: identity.code,
        stats: stats.stdout.toString(), statsExit: stats.code, elapsedMs: Date.now() - startedAt })
      if (identity.code === 0 && identity.stdout.toString().trim() === executable) {
        const result = await Process.runHost(["/usr/bin/sample", String(pid), "1", "-file", path.join(target, "sample.txt")], {
          timeoutMs: 10_000, maxOutputBytes: 1_000_000, nothrow: true,
        })
        await write("sample-result.json", { code: result.code, stdout: result.stdout.toString(), stderr: result.stderr.toString() })
      }
      console.error(`[native-office-observation] ${JSON.stringify({ target, pid, occurrenceID, elapsedMs: Date.now() - startedAt })}`)
    }
    try {
      const result = await Process.runHost([executable, ...input.args], {
        cwd: input.cwd, abort: input.abort,
        env: await prepareWorkArtifactRuntimeEnvironment(input.cwd),
        timeoutMs: input.timeoutMs, maxOutputBytes: input.maxOutputBytes,
        inactivityTimeoutMs,
        onSpawned(handle) {
          pid = handle.pid
          occurrenceID = handle.occurrenceID
          timer = setTimeout(() => {
            sampling = sample().catch(async (error) => {
              try { await write("diagnostic-error.json", { message: String(error) }) }
              catch (captureError) { console.error("Native Office diagnostic retention failed", captureError) }
            })
          }, inactivityTimeoutMs / 2)
        },
      })
      try {
        if (input.args[0] === "view" && input.args[2] === "html") {
          await snapshot()
          await fs.writeFile(path.join(target, "render-input.html"), result.stdout)
        }
        await fs.appendFile(path.join(await directory(), "commands.jsonl"), JSON.stringify({ id, pid, occurrenceID,
          executable, args: input.args, cwd: input.cwd, startedAt, elapsedMs: Date.now() - startedAt,
          exitCode: result.code, stdoutBytes: result.stdout.length, stderrBytes: result.stderr.length }) + "\n")
      } catch (captureError) { console.error("Native Office command observation failed", captureError) }
      console.error(`[native-office-command] ${JSON.stringify({ id, pid, command: input.args[0],
        elapsedMs: Date.now() - startedAt, exitCode: result.code,
        stdoutBytes: result.stdout.length, stderrBytes: result.stderr.length })}`)
      return result
    } catch (error) {
      try {
        await snapshot()
        await write("failure.json", { id, pid, occurrenceID, executable, args: input.args, cwd: input.cwd,
          startedAt, elapsedMs: Date.now() - startedAt, error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error) })
      } catch (captureError) {
        console.error("Native Office input retention failed", captureError)
      }
      throw error
    } finally {
      if (timer) clearTimeout(timer)
      await sampling?.catch((error) => console.error("Native Office process observation failed", error))
    }
  }
}
