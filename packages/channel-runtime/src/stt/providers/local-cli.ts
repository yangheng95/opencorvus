import { isAbsolute, join, resolve } from "node:path"
import { existsSync, rmSync } from "node:fs"
import { open, writeFile } from "node:fs/promises"
import { ProcessDeadlineExceededError, ProcessOutputLimitError } from "@opencorvus-ai/util/process"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import { LOCAL_CLI_DIAGNOSTIC_BYTES, LOCAL_CLI_TRANSCRIPT_BYTES } from "../limits"
import { SttError, type AudioBuffer, type STTProvider, type STTResult } from "../types"
import { SttTranscriptionError } from "../pipeline"
import { createManagedTemporaryDirectory } from "@opencorvus-ai/util/runtime-directories"
import { channelRuntimePaths } from "../../runtime-paths"

function audioExtensionFromMime(mime: string): string {
  const rawSubtype = mime.split(";")[0]?.split("/")[1]?.trim().toLowerCase() ?? ""
  const mapped =
    rawSubtype === "mpeg" ? "mp3" : rawSubtype === "x-wav" ? "wav" : rawSubtype === "x-m4a" ? "m4a" : rawSubtype
  return /^[a-z0-9]{1,10}$/.test(mapped) ? mapped : "ogg"
}

async function readTranscript(path: string) {
  const file = await open(path, "r")
  try {
    const bytes = Buffer.allocUnsafe(LOCAL_CLI_TRANSCRIPT_BYTES + 1)
    let used = 0
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used, null)
      if (!bytesRead) return bytes.toString("utf8", 0, used)
      used += bytesRead
    }
    throw new SttTranscriptionError("provider_failed", "CLI transcript exceeds byte limit")
  } finally {
    await file.close()
  }
}

export class LocalCLIProvider implements STTProvider {
  readonly name = "local-cli"
  private readonly base = process.cwd()
  private command?: string
  private timeoutMs: number

  private readonly temporary: string
  constructor(opts: { command?: string; timeoutMs?: number; temporary?: string }) {
    this.temporary = opts.temporary ?? channelRuntimePaths().temporary
    this.command = opts.command
    this.timeoutMs = opts.timeoutMs ?? 60_000
  }

  private arguments(command: string) {
    const parts = parseCommandTemplate(command)
    const bin = parts[0]
    if (bin && (bin.includes("/") || bin.includes("\\"))) parts[0] = resolve(this.base, bin)
    return parts
  }

  async isAvailable(): Promise<boolean> {
    if (!this.command?.trim()) return false
    try {
      const bin = this.arguments(this.command)[0]
      if (!bin) return false
      if (isAbsolute(bin)) {
        return existsSync(bin)
      }
      const probe = process.platform === "win32" ? "where.exe" : "which"
      const result = await runCommand([probe, bin], this.base, 5_000)
      return result.exitCode === 0
    } catch {
      return false
    }
  }

  async transcribe(
    audio: AudioBuffer,
    options?: { language?: string; prompt?: string; signal?: AbortSignal },
  ): Promise<STTResult> {
    if (!this.command?.trim()) throw new Error("local CLI command is empty")
    const start = performance.now()

    const outputDir = await createManagedTemporaryDirectory(this.temporary, "stt-")
    const ext = audioExtensionFromMime(audio.mime)
    const mediaPath = join(outputDir, `input.${ext}`)
    let primaryError: unknown
    let hasPrimaryError = false
    try {
      await writeFile(mediaPath, audio.data, { mode: 0o600 })
      // The template is split into arguments FIRST, honouring quotes, and the
      // placeholders are substituted inside each argument. Substituting first
      // and splitting on whitespace afterwards tore any value containing a
      // space into several arguments — and the media path is a temporary
      // directory, which on Windows always contains one.
      // A placeholder with no value is dropped together with the flag it
      // belongs to. Substituting an empty string handed the CLI an empty
      // argument for a flag that requires a value — one silent malformation
      // traded for another — and leaving the literal token was no better.
      const language = options?.language?.trim()
      const templateArguments = this.arguments(this.command)
      const parts: string[] = []
      for (let index = 0; index < templateArguments.length; index += 1) {
        const argument = templateArguments[index]!
        if (!language && argument.includes("{{Language}}")) {
          // Drop the preceding flag ONLY when the placeholder is a standalone value token,
          // not a combined `--language={{Language}}` argument.
          if (argument === "{{Language}}" && parts.length > 0 && parts[parts.length - 1]!.startsWith("-")) {
            parts.pop()
          }
          continue
        }
        parts.push(
          argument
            .replaceAll("{{MediaPath}}", mediaPath)
            .replaceAll("{{OutputDir}}", outputDir)
            .replaceAll("{{Language}}", language ?? ""),
        )
      }
      const result = await runCommand(parts, outputDir, this.timeoutMs, options?.signal).catch((error) => {
        if (error instanceof ProcessOutputLimitError) {
          throw new SttTranscriptionError("provider_failed", "CLI diagnostic output exceeds byte limit")
        }
        if (error instanceof ProcessDeadlineExceededError) {
          throw SttError.annotate(
            new SttTranscriptionError("timeout", `CLI timed out after ${this.timeoutMs}ms without completing`),
            { provider: this.name, timeoutMs: this.timeoutMs },
          )
        }
        throw error
      })
      if (result.exitCode !== 0) {
        throw SttError.annotate(
          new SttTranscriptionError("provider_failed", `CLI exited with code ${result.exitCode}`),
          { provider: this.name, exitCode: result.exitCode },
        )
      }

      const txtPath = join(outputDir, "input.txt")
      const text = await readTranscript(txtPath)

      return {
        text,
        provider: this.name,
        durationMs: Math.round(performance.now() - start),
      }
    } catch (error) {
      primaryError = error
      hasPrimaryError = true
      throw error
    } finally {
      try {
        rmSync(outputDir, { recursive: true, force: true })
      } catch (cleanupError) {
        if (hasPrimaryError) {
          throw new AggregateError(
            [primaryError, cleanupError],
            "CLI transcription and temporary-directory cleanup failed",
          )
        }
        throw cleanupError
      }
    }
  }
}

type CommandResult = {
  exitCode: number | null
}

/**
 * Split one configured command line into executable and arguments.
 *
 * A configured command is a command LINE, so a quoted segment is one argument
 * no matter how much whitespace it contains, and a backslash escapes the next
 * character outside single quotes. This is the argv a process facade needs;
 * whitespace splitting is not a parser.
 */
export function parseCommandTemplate(commandLine: string): string[] {
  const argv: string[] = []
  let current = ""
  let started = false
  let quote: '"' | "'" | undefined
  for (let index = 0; index < commandLine.length; index += 1) {
    const character = commandLine[index]!
    if (quote === undefined && /\s/.test(character)) {
      if (started) {
        argv.push(current)
        current = ""
        started = false
      }
      continue
    }
    if (quote === undefined && (character === '"' || character === "'")) {
      quote = character
      started = true
      continue
    }
    if (quote !== undefined && character === quote) {
      quote = undefined
      continue
    }
    const next = commandLine[index + 1]
    if (character === "\\" && quote !== "'" && (next === '"' || next === "'")) {
      // A backslash is special ONLY immediately before a quote. Consuming a
      // doubled backslash as an escape ate the leading separator out of every
      // UNC path (\\\\server\\share), which is a Windows path exactly as much as
      // a drive path is.
      current += next
      started = true
      index += 1
      continue
    }
    current += character
    started = true
  }
  if (quote !== undefined) {
    throw new Error(`Configured command has an unterminated ${quote} quote`)
  }
  if (started) argv.push(current)
  return argv
}

async function runCommand(
  command: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<CommandResult> {
  if (command.length === 0) throw new Error("local CLI command is empty")
  const result = await NodeProcess.run({
    command: { executable: command[0]!, args: command.slice(1) },
    cwd,
    ownership: "owned_tree",
    timeoutMs,
    signal,
    nothrow: true,
    maxOutputBytes: LOCAL_CLI_DIAGNOSTIC_BYTES,
  })
  return {
    exitCode: result.receipt.exitCode,
  }
}
