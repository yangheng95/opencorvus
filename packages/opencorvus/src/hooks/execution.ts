import { lookup as dnsLookup } from "node:dns/promises"
import net from "node:net"
import path from "node:path"
import {
  MAX_TIMEOUT_MS,
  resolveDeclarativeHookKind,
  type DeclarativeHookEntry,
  type DeclarativeHookEvent,
} from "./matcher"
import { Global } from "@/global"
import { ProviderError } from "@/provider/error"
import { Sandbox } from "@/sandbox"
import { isPrivateOrLoopbackHost, normalizeHostname } from "@/sandbox/network-proxy"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { Filesystem } from "@/util/filesystem"
import { safeStringify } from "@/util/log-safety"
import { Process } from "@/util/process"
import { sliceUtf16 } from "@/util/utf8"
import { isHttpWebpageUrl } from "@/util/web-url"

export const DEFAULT_TIMEOUT_MS = 10_000
const MAX_HTTP_RESPONSE_BYTES = 16 * 1024
const MAX_COMMAND_OUTPUT_CHARS = 16 * 1024

export type HookExecutionResult = {
  exitCode: number | null
  timedOut: boolean
  stdout: string
  stderr: string
  truncated?: boolean
  transport?: "command" | "http"
  httpStatus?: number
}

async function captureHookText(
  source: AsyncIterable<Uint8Array> | null,
  transport: "http" | "command",
): Promise<{ text: string; truncated: boolean }> {
  if (!source) return { text: "", truncated: false }
  const decoder = new TextDecoder()
  let remaining = transport === "http" ? MAX_HTTP_RESPONSE_BYTES : MAX_COMMAND_OUTPUT_CHARS
  let truncated = false
  let text = ""
  try {
    for await (const chunk of source) {
      if (!remaining) {
        if (chunk.byteLength > 0) {
          truncated = true
        }
        continue // Drain the command pipe until the child exits.
      }
      if (transport === "http") {
        if (chunk.byteLength >= remaining) {
          truncated = true
          const bytes = chunk.subarray(0, remaining)
          text += decoder.decode(bytes, { stream: true })
          remaining = 0
          break
        }
        text += decoder.decode(chunk, { stream: true })
        remaining -= chunk.byteLength
      } else {
        const next = decoder.decode(chunk, { stream: true })
        if (next.length > remaining) {
          truncated = true
          text += sliceUtf16(next, 0, remaining)
          remaining = 0
        } else {
          text += next
          remaining -= next.length
        }
      }
    }
    // Only a real end of input can turn pending UTF-8 bytes into a replacement character.
    if (!truncated) text += decoder.decode()
  } catch (error) {
    if (transport === "http") throw error
    // A terminated command can close its pipes early. Keep its captured diagnostics.
  }
  return { text: text.trim(), truncated }
}

type ResolvedHostAddress = Readonly<{ address: string }>

export async function executeHttpHook(input: {
  entry: DeclarativeHookEntry
  event: DeclarativeHookEvent
  payload: Record<string, unknown>
  lookup?: (hostname: string) => Promise<readonly ResolvedHostAddress[]>
  signal?: AbortSignal
}): Promise<HookExecutionResult> {
  const timeoutMs = Math.min(input.entry.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
  const url = input.entry.url
  if (!url || !isHttpWebpageUrl(url)) {
    return {
      exitCode: 1,
      timedOut: false,
      stdout: "",
      stderr: "Invalid HTTP hook URL: must use an http: or https: URL with a host",
      transport: "http",
    }
  }
  if (input.signal?.aborted) {
    return { exitCode: null, timedOut: false, stdout: "", stderr: "HTTP hook aborted", transport: "http" }
  }
  const parsedUrl = new URL(url)
  const allowPrivate = input.entry.allow_private_network === true
  const controller = new AbortController()
  let timedOutByTimer = false
  const onExternalAbort = () => controller.abort(input.signal?.reason)
  input.signal?.addEventListener("abort", onExternalAbort, { once: true })
  const timer = setTimeout(() => {
    timedOutByTimer = true
    controller.abort()
  }, timeoutMs)
  timer.unref?.()
  try {
    if (!allowPrivate) {
      const normalizedHost = normalizeHostname(parsedUrl.hostname)
      if (isPrivateOrLoopbackHost(normalizedHost)) {
        return {
          exitCode: 1,
          timedOut: false,
          stdout: "",
          stderr: `Blocked HTTP hook target: private or loopback host '${parsedUrl.hostname}' is denied by default (set allow_private_network: true to allow)`,
          transport: "http",
        }
      }
      if (net.isIP(normalizedHost) === 0) {
        const lookupFn =
          input.lookup ??
          (async (hostname: string): Promise<readonly ResolvedHostAddress[]> => {
            const addresses = await dnsLookup(hostname, { all: true })
            return addresses.map((item) => ({ address: item.address }))
          })
        let resolved: readonly ResolvedHostAddress[]
        try {
          resolved = await new Promise<readonly ResolvedHostAddress[]>((resolve, reject) => {
            if (controller.signal.aborted) {
              reject(
                new Error(
                  timedOutByTimer ? `HTTP hook DNS lookup timed out after ${timeoutMs}ms` : "HTTP hook aborted",
                ),
              )
              return
            }
            const onAbort = () =>
              reject(
                new Error(
                  timedOutByTimer ? `HTTP hook DNS lookup timed out after ${timeoutMs}ms` : "HTTP hook aborted",
                ),
              )
            controller.signal.addEventListener("abort", onAbort, { once: true })
            lookupFn(normalizedHost).then(
              (result) => {
                controller.signal.removeEventListener("abort", onAbort)
                resolve(result)
              },
              (error) => {
                controller.signal.removeEventListener("abort", onAbort)
                reject(error)
              },
            )
          })
        } catch (error) {
          if (timedOutByTimer || input.signal?.aborted) {
            return {
              exitCode: null,
              timedOut: timedOutByTimer,
              stdout: "",
              stderr: error instanceof Error ? error.message : String(error),
              transport: "http",
            }
          }
          return {
            exitCode: 1,
            timedOut: false,
            stdout: "",
            stderr: `HTTP hook DNS lookup failed for '${parsedUrl.hostname}': ${error instanceof Error ? error.message : String(error)}`,
            transport: "http",
          }
        }
        if (resolved.length === 0) {
          return {
            exitCode: 1,
            timedOut: false,
            stdout: "",
            stderr: `HTTP hook DNS lookup returned no addresses for '${parsedUrl.hostname}'`,
            transport: "http",
          }
        }
        for (const candidate of resolved) {
          if (isPrivateOrLoopbackHost(candidate.address)) {
            return {
              exitCode: 1,
              timedOut: false,
              stdout: "",
              stderr: `Blocked HTTP hook target: host '${parsedUrl.hostname}' resolved to private or loopback address '${candidate.address}' (set allow_private_network: true to allow)`,
              transport: "http",
            }
          }
        }
      }
    }
    const redacted = ProviderError.redactSensitiveProviderValue(input.payload)
    const headers = new Headers()
    for (const [key, value] of Object.entries(input.entry.headers ?? {})) {
      headers.set(key, value)
    }
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json")
    }
    headers.set("x-opencorvus-hook-event", input.event)
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: safeStringify(redacted),
      signal: controller.signal,
      redirect: allowPrivate ? "follow" : "error",
    })
    const captured = await captureHookText(response.body, "http")
    const text = captured.text
    if (response.status === 403 || response.status === 422) {
      return {
        exitCode: 2,
        timedOut: false,
        stdout: text,
        stderr: text || `HTTP ${response.status}`,
        truncated: captured.truncated,
        transport: "http",
        httpStatus: response.status,
      }
    }
    if (!response.ok) {
      return {
        exitCode: 1,
        timedOut: false,
        stdout: text,
        stderr: `HTTP ${response.status}: ${text}`,
        truncated: captured.truncated,
        transport: "http",
        httpStatus: response.status,
      }
    }
    return {
      exitCode: 0,
      timedOut: false,
      stdout: text,
      stderr: "",
      truncated: captured.truncated,
      transport: "http",
      httpStatus: response.status,
    }
  } catch (error) {
    return {
      exitCode: timedOutByTimer || input.signal?.aborted ? null : 1,
      timedOut: timedOutByTimer,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      transport: "http",
    }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", onExternalAbort)
  }
}

export async function executeHookCommand(input: {
  entry: DeclarativeHookEntry
  event: DeclarativeHookEvent
  payload: Record<string, unknown>
  projectDir?: string
  sessionID?: string
  signal?: AbortSignal
}): Promise<HookExecutionResult> {
  const kind = resolveDeclarativeHookKind(input.entry)
  if (kind === "http") {
    if (Sandbox.replayRoot()) throw new Error("sandbox_unavailable")
    return executeHttpHook({ entry: input.entry, event: input.event, payload: input.payload, signal: input.signal })
  }
  if (input.signal?.aborted) {
    return { exitCode: null, timedOut: false, stdout: "", stderr: "Command hook aborted", transport: "command" }
  }

  const timeoutMs = Math.min(input.entry.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
  const rawCwd = input.entry.cwd
    ? Filesystem.windowsPath(Filesystem.expandHomePrefix(input.entry.cwd, Global.Path.home))
    : undefined
  const cwd = rawCwd
    ? path.isAbsolute(rawCwd)
      ? path.resolve(rawCwd)
      : path.resolve(input.projectDir ?? process.cwd(), rawCwd)
    : (input.projectDir ?? process.cwd())
  const env = sanitizeShellEnvironment(process.env, input.entry.env ?? {}, {
    OPENCORVUS_HOOK_EVENT: input.event,
    ...(input.projectDir ? { OPENCORVUS_PROJECT_DIR: input.projectDir } : {}),
    ...(input.sessionID ? { OPENCORVUS_SESSION_ID: input.sessionID } : {}),
  })

  const { Shell } = await import("@/shell/shell")
  const shell = Shell.acceptable()
  const isCmd = process.platform === "win32" && path.win32.basename(shell).toLowerCase() === "cmd.exe"
  const root = Sandbox.replayRoot()
  const wrapped = root
    ? Sandbox.wrapShellCommand({ policy: Sandbox.replayPolicy(root), shell, command: input.entry.command! })
    : undefined
  const argv = wrapped
    ? [wrapped.executable, ...wrapped.args]
    : isCmd
      ? [shell, "/d", "/c", input.entry.command!]
      : [shell, "-c", input.entry.command!]

  let exitError = ""
  let timedOut = false

  const redacted = ProviderError.redactSensitiveProviderValue(input.payload)
  const payloadBytes = Buffer.from(safeStringify(redacted), "utf8")

  let child: Process.Child
  try {
    child = await Process.spawnHost(argv, {
      cwd: root ?? cwd,
      exactEnv: root ? { PATH: "/usr/bin:/bin" } : env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      ownership: "process-group",
    })
  } catch (error) {
    return {
      exitCode: 1,
      timedOut: false,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      transport: "command",
    }
  }

  let settled = false
  const onExternalAbort = () => {
    void child.terminate().catch(() => undefined)
  }
  if (input.signal?.aborted) {
    onExternalAbort()
  } else {
    input.signal?.addEventListener("abort", onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    void child.terminate().catch(() => undefined)
  }, timeoutMs)
  timer.unref?.()

  try {
    // Hook scripts may exit immediately without reading stdin (e.g. fast deny exit 2);
    // ignore benign broken-pipe errors while writing the event payload.
    const writeStdin = child.stdin
      ? child.stdin
          .write(payloadBytes)
          .then(() => child.stdin?.close())
          .catch(() => undefined)
      : Promise.resolve()

    const [exitCode, stdoutCaptured, stderrCaptured] = await Promise.all([
      child.exited.catch((error) => {
        exitError = error instanceof Error ? error.message : String(error)
        return 1
      }),
      captureHookText(child.stdout, "command"),
      captureHookText(child.stderr, "command"),
      writeStdin,
    ])
    settled = true
    return {
      exitCode: timedOut || input.signal?.aborted ? null : exitCode,
      timedOut,
      stdout: stdoutCaptured.text,
      stderr: stderrCaptured.text || exitError,
      truncated: stdoutCaptured.truncated,
      transport: "command",
    }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", onExternalAbort)
    if (!settled) {
      await child.terminate().catch(() => undefined)
    }
  }
}
