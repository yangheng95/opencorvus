import { Worker } from "node:worker_threads"
import { accessSync, constants, statSync } from "node:fs"
import path from "node:path"
import whichPkg from "which"
import { unwrapCommandQuotes } from "./command"
import { workerURL } from "../runtime/compiled-binary"

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (Object.hasOwn(env, name)) return env[name]
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

function isBareCommand(cmd: string): boolean {
  return !cmd.includes("/") && !cmd.includes("\\")
}

function resolveOptions(cmd: string, env?: NodeJS.ProcessEnv) {
  const source = env ?? process.env
  const path = envValue(source, "PATH")
  // npm `which` falls back to `process.env.PATH` whenever `options.path` is empty/undefined.
  // When a caller provides an explicit `env` without a non-empty PATH, a bare command must
  // not leak the ambient host PATH.
  if (env !== undefined && !path && isBareCommand(cmd)) return null
  return {
    directory: process.cwd(),
    path,
    pathExt: envValue(source, "PATHEXT") || envValue(process.env, "PATHEXT"),
  }
}

export function which(cmd: string, env?: NodeJS.ProcessEnv) {
  if (!cmd) return null
  const opts = resolveOptions(cmd, env)
  if (!opts) return null
  return lookupExecutable(cmd, opts)
}

/** Resolve profile commands once, before the launcher changes working directory. */
export function resolveExecutableFile(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const name = unwrapCommandQuotes(command)
  if (!name) return
  const opts = resolveOptions(name, env)
  if (!opts) return
  // Use the same extension order for lookup and admission, including when
  // the caller supplied a profile-specific environment.
  const extensions = process.platform === "win32"
    ? (envValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").map(value => value.trim()).filter(Boolean)
    : undefined
  if (extensions?.length === 0) return
  const candidate = path.isAbsolute(name) ? name : lookupExecutable(name, { ...opts, pathExt: extensions?.join(";") })
  if (!candidate) return
  const absolute = path.resolve(candidate)
  try {
    if (!statSync(absolute).isFile()) return
    if (extensions) {
      const ext = path.extname(absolute).toLowerCase()
      if (!extensions.some(value => value.toLowerCase() === ext)) return
    } else {
      accessSync(absolute, constants.X_OK)
    }
    return absolute
  } catch {
    return undefined
  }
}

type LookupOptions = NonNullable<ReturnType<typeof resolveOptions>>
export type ExecutableLookup = { id: number; cmd: string; opts: LookupOptions }

export function lookupExecutable(cmd: string, opts: LookupOptions) {
  if (process.platform !== "win32") return whichPkg.sync(cmd, { ...opts, nothrow: true })
  // A Windows worker can start after its caller changes directories. Give
  // which an absolute candidate so it never searches the worker's own cwd.
  const directories = isBareCommand(cmd) ? [opts.directory, ...(opts.path ?? "").split(path.delimiter)] : [""]
  for (const raw of directories) {
    const directory = raw.replace(/^"(.*)"$/, "$1")
    const prefix = !directory && /^\.[\\/]/.test(cmd) ? cmd.slice(0, 2) : ""
    const candidate = prefix + path.join(directory, cmd)
    const absolute = path.resolve(opts.directory, candidate)
    // which treats a dot anywhere in its argument as an explicit extension.
    // A dot introduced by the directory must not move the bare file ahead
    // of PATHEXT. Keep any later empty extension in its original position.
    const directoryDot = !cmd.includes(".") && absolute.includes(".") && !opts.pathExt?.startsWith(";")
    const matches = whichPkg.sync(absolute, { pathExt: opts.pathExt, nothrow: true, all: true })
    const match = matches?.[directoryDot && matches[0] === absolute ? 1 : 0]
    if (match) return candidate + match.slice(absolute.length)
  }
  return null
}

// Windows probes every PATH × PATHEXT candidate. Run the same ordered search
// off the event loop, with fresh filesystem checks and options on every call.
let windowsLookup: ReturnType<typeof startWindowsLookup> | undefined

function startWindowsLookup() {
  const worker = new Worker(workerURL("executableLookup"), { env: {} })
  let sequence = 0
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<string | null>>>()

  function fail(error: Error) {
    if (windowsLookup === lookup) windowsLookup = undefined
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  worker.once("error", fail)
  worker.once("exit", code => fail(new Error(`Executable lookup worker exited with code ${code}`)))
  worker.on("message", ({ id, result }: { id: number; result: string | null }) => {
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    if (pending.size === 0) worker.unref()
    request.resolve(result)
  })

  function lookup(cmd: string, opts: LookupOptions) {
    const id = ++sequence
    const request = Promise.withResolvers<string | null>()
    if (pending.size === 0) worker.ref()
    pending.set(id, request)
    try {
      worker.postMessage({ id, cmd, opts } satisfies ExecutableLookup)
    } catch (error) {
      pending.delete(id)
      if (pending.size === 0) worker.unref()
      request.reject(error)
    }
    return request.promise
  }
  return lookup
}

export async function whichAsync(cmd: string, env?: NodeJS.ProcessEnv): Promise<string | null> {
  if (!cmd) return null
  const opts = resolveOptions(cmd, env)
  if (!opts) return null
  if (process.platform === "win32") {
    windowsLookup ??= startWindowsLookup()
    return windowsLookup(cmd, opts)
  }
  try {
    return await whichPkg(cmd, opts)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}
