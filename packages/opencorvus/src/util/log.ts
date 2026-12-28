import path from "path"
import fs from "fs/promises"
import pino from "pino"
import { Global } from "../global"
import z from "zod"
import { Glob } from "./glob"
import {
  boundLogErrorText,
  safeStringify,
  sanitizeLogAttribute,
  sanitizeMessage,
  serializeLogError,
} from "./log-safety"
import { SessionObservability } from "./session-observability"
import { NamedError } from "@opencorvus-ai/util/error"
import { Lock } from "./lock"
import { ProviderError } from "@/provider/error"

export namespace Log {
  export const Level = z.enum(["DEBUG", "INFO", "WARN", "ERROR"]).meta({ ref: "LogLevel", description: "Log level" })
  export type Level = z.infer<typeof Level>

  type PinoLevel = "debug" | "info" | "warn" | "error"

  const pinoLevel: Record<Level, PinoLevel> = {
    DEBUG: "debug",
    INFO: "info",
    WARN: "warn",
    ERROR: "error",
  }

  export type Logger = {
    enabled(level: Level): boolean
    debug(message?: unknown, extra?: object): void
    info(message?: unknown, extra?: object): void
    error(message?: unknown, extra?: object): void
    warn(message?: unknown, extra?: object): void
    tag(key: string, value: string): Logger
    clone(): Logger
    time(
      message: string,
      extra?: object,
    ): {
      stop(): void
      [Symbol.dispose](): void
    }
    timeDebug(
      message: string,
      extra?: object,
    ): {
      stop(): void
      [Symbol.dispose](): void
    }
  }

  export interface Options {
    print: boolean
    dev?: boolean
    level?: Level
  }

  type DurableDestination = ReturnType<typeof pino.destination>

  type PendingRecord = {
    bindings: Record<string, unknown>
    level: PinoLevel
    message?: string
    attributes: Record<string, unknown>
  }

  const DEFAULT_LEVEL: Level = "INFO"
  const SEGMENT_BYTES = 8 * 1024 * 1024
  const KEEP_SEGMENTS = 2
  const MAX_STARTUP_BYTES = 1024 * 1024
  const MAX_STARTUP_RECORDS = 512
  export const retention = `One active file and ${KEEP_SEGMENTS} historical segments across development and production, up to ${SEGMENT_BYTES} bytes each.`
  let level: Level = DEFAULT_LEVEL
  let logpath = ""
  let generation = 0
  const stderrDestination = pino.destination(2)
  let durableDestination: ReturnType<typeof rotatingFile> | undefined
  let root = createRootLogger(stderrDestination, level)
  let pendingInitializations = 0
  const pendingRecords: { level: PinoLevel; bytes: Buffer }[] = []
  let pendingBytes = 0

  export const Default = create({ service: "default" })
  export const FileName = z.string().regex(/^[^/\\:]+\.log$/, {
    message: "Log file must be a .log file name without path separators or drive/name-stream separators",
  })
  export const FileNotFoundError = NamedError.create(
    "LogFileNotFoundError",
    z.object({
      directory: z.string(),
      file: z.string(),
      path: z.string(),
      message: z.string(),
    }),
  )

  export type FileName = z.infer<typeof FileName>

  export type FileInfo = {
    name: string
    path: string
    size: number
    modified: string
    current: boolean
  }

  export type ReadResult = {
    directory: string
    path: string
    file: string
    lines: string[]
  }

  export function directory() {
    return Global.Path.log
  }

  export function file() {
    return logpath
  }

  export async function init(options: Options) {
    pendingInitializations++
    try {
      await using _lock = await Lock.write("log.lifecycle")
      const nextLevel = options.level ?? DEFAULT_LEVEL
      const logDirectory = directory()
      await fs.mkdir(logDirectory, { recursive: true, mode: 0o700 })
      if (process.platform !== "win32") await fs.chmod(logDirectory, 0o700)
      await flushCurrent()
      const nextLogPath = path.join(logDirectory, logFileName(generation + 1))

      if (nextLogPath === logpath) await fs.appendFile(nextLogPath, "", { mode: 0o600 })
      else await fs.writeFile(nextLogPath, "", { mode: 0o600 })
      if (process.platform !== "win32") await fs.chmod(nextLogPath, 0o600)

      // Every JSON record exceeds one byte and still starts writing immediately.
      // A positive threshold also makes SonicBoom's flush callback join writes
      // already in flight; its default zero threshold completes flush eagerly.
      const nextFileDestination = await openDestination(nextLogPath)
      try {
        const file = rotatingFile(nextLogPath, nextFileDestination, (await fs.stat(nextLogPath)).size)
        const nextDestination = options.print
          ? pino.multistream([
              { stream: file, level: pinoLevel[nextLevel] },
              { stream: stderrDestination, level: pinoLevel[nextLevel] },
            ])
          : file
        const nextRoot = createRootLogger(nextDestination, nextLevel)
        const previousDestination = durableDestination

        level = nextLevel
        logpath = nextLogPath
        durableDestination = file
        root = nextRoot
        generation++
        await previousDestination?.close()
        await cleanup(logDirectory, nextLogPath)
      } catch (error) {
        if (durableDestination?.current() !== nextFileDestination) nextFileDestination.destroy()
        throw error
      }
    } finally {
      pendingInitializations--
      if (pendingInitializations === 0) drainPendingRecords()
    }
  }

  async function openDestination(filename: string) {
    const destination = pino.destination({ dest: filename, sync: false, mkdir: true, minLength: 1 })
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        destination.off("ready", onReady)
        destination.off("error", onError)
      }
      const onReady = () => {
        cleanup()
        resolve()
      }
      const onError = (error: Error) => {
        cleanup()
        reject(error)
      }
      destination.once("ready", onReady)
      destination.once("error", onError)
    })
    if (process.platform !== "win32") await fs.chmod(filename, 0o600)
    return destination
  }

  async function closeDestination(destination: DurableDestination | undefined) {
    if (!destination) return
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        destination.off("finish", onFinish)
        destination.off("error", onError)
      }
      const onFinish = () => {
        cleanup()
        resolve()
      }
      const onError = (error: Error) => {
        cleanup()
        reject(error)
      }
      destination.once("finish", onFinish)
      destination.once("error", onError)
      destination.end()
    })
  }

  function summarizeOversizedRecord(record: string, originalBytes: number) {
    // Keep the sanitized error, time and subject visible without splitting a
    // JSON line across files or admitting a single unlimited record.
    const { level, time, service, logDomain, sessionID, message, data } = JSON.parse(record)
    const excerpt = (value: unknown) => typeof value === "string" ? value.slice(0, 4096) : undefined
    return JSON.stringify({
      level, time, logDomain,
      service: excerpt(service),
      sessionID: excerpt(sessionID),
      message: excerpt(message),
      data: {
        truncated: true,
        originalBytes,
        error: excerpt(data?.error?.message ?? data?.error ?? data?.err?.message ?? data?.err),
      },
    }) + "\n"
  }

  function rotatingFile(filename: string, destination: DurableDestination, bytes: number) {
    const segment = (index: number) => index === 0 ? filename : filename.slice(0, -4) + "." + index + ".log"
    const pending: { records: string[]; bytes: number }[] = []
    let rotating: Promise<void> | undefined

    async function rotate() {
      while (pending.length) {
        // Windows cannot replace an archive that still owns an async write.
        // Wait for the file's actual close before moving any of the segments.
        await closeDestination(destination)
        for (let index = KEEP_SEGMENTS; index > 0; index--) {
          try {
            await fs.rename(segment(index - 1), segment(index))
          } catch (error) {
            if (!isMissingFile(error) || index === 1) throw error
          }
        }
        destination = await openDestination(filename)
        await cleanup(path.dirname(filename), filename)
        const next = pending.shift()!
        for (const record of next.records) destination.write(record)
        bytes = next.bytes
      }
      rotating = undefined
    }

    return {
      current: () => destination,
      write(record: string) {
        let size = Buffer.byteLength(record)
        if (size > SEGMENT_BYTES) {
          record = summarizeOversizedRecord(record, size)
          size = Buffer.byteLength(record)
        }
        if (!rotating && bytes + size <= SEGMENT_BYTES) {
          bytes += size
          return destination.write(record)
        }
        // Apply the same retention window to a burst during rotation. A full
        // queued segment older than every retained file has already expired.
        let next = pending.at(-1)
        if (!next || next.bytes + size > SEGMENT_BYTES) {
          next = { records: [], bytes: 0 }
          pending.push(next)
          if (pending.length > KEEP_SEGMENTS + 1) pending.shift()
        }
        next.records.push(record)
        next.bytes += size
        if (!rotating) {
          rotating = rotate()
          // Preserve the rejected operation for flush/close and make a file
          // failure visible even to a process which never explicitly flushes.
          void rotating.catch(error => console.error("Log rotation failed", error))
        }
        return true
      },
      async flush() {
        if (rotating) await rotating
        await new Promise<void>((resolve, reject) => {
          destination.flush((error) => error ? reject(error) : resolve())
        })
      },
      async close() {
        if (rotating) await rotating
        await closeDestination(destination)
      },
    }
  }

  function logFileName(nextGeneration: number) {
    const timestamp = new Date().toISOString().split(".")[0].replace(/:/g, "")
    return `${timestamp}-${process.pid}-${nextGeneration}.log`
  }

  function logFileOwnerPid(basename: string): number | undefined {
    const match = /^\d{4}-\d\d-\d\dT\d{6}-(\d+)-\d+(?:\.\d+)?\.log$/.exec(basename)
    if (!match) return undefined
    const pid = Number(match[1])
    return Number.isInteger(pid) && pid > 0 ? pid : undefined
  }

  function isPeerProcessAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === "EPERM"
    }
  }

  function isMissingFile(error: unknown): boolean {
    return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "ENOENT")
  }

  function isRemovablePeerConflict(error: unknown): boolean {
    const code = error && typeof error === "object" ? (error as { code?: string }).code : undefined
    return code === "ENOENT" || code === "EBUSY" || code === "EPERM"
  }

  async function cleanup(dir: string, current: string) {
    const files = await Glob.scan("*.log", {
      cwd: dir,
      absolute: true,
      include: "file",
    })
    const stats = await Promise.all(
      files
        .filter((file) => {
          if (path.resolve(file) === path.resolve(current)) return false
          const basename = path.basename(file)
          if (!/^(?:dev|\d{4}-\d\d-\d\dT\d{6}-\d+-\d+)(?:\.\d+)?\.log$/.test(basename)) return false
          const ownerPid = logFileOwnerPid(basename)
          if (ownerPid !== undefined && isPeerProcessAlive(ownerPid)) return false
          return true
        })
        .map(async (file) => {
          const stat = await fs.stat(file).catch((error) => {
            if (isMissingFile(error)) return undefined
            throw error
          })
          if (!stat) return undefined
          return { file, modified: stat.mtimeMs, size: stat.size }
        }),
    )
    let retained = 0
    const filesToDelete = stats.filter(entry => entry !== undefined)
      .sort((left, right) => right.modified - left.modified || left.file.localeCompare(right.file))
      .filter(entry => entry.size > SEGMENT_BYTES || ++retained > KEEP_SEGMENTS)
    await Promise.all(
      filesToDelete.map((entry) =>
        fs.unlink(entry.file).catch((error) => {
          if (isRemovablePeerConflict(error)) return
          throw error
        }),
      ),
    )
  }

  export async function files(): Promise<FileInfo[]> {
    const dir = directory()
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error) => {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return []
      throw error
    })
    const list = (
      await Promise.all(
        entries
          .filter((entry) => entry.isFile() && FileName.safeParse(entry.name).success)
          .map(async (entry) => {
            const pathname = path.join(dir, entry.name)
            const stat = await fs.stat(pathname).catch((error) => {
              if (isMissingFile(error)) return undefined
              throw error
            })
            if (!stat) return undefined
            return {
              name: entry.name,
              path: pathname,
              size: stat.size,
              modified: stat.mtime.toISOString(),
              current: pathname === logpath,
            } satisfies FileInfo
          }),
      )
    ).filter((entry): entry is FileInfo => entry !== undefined)
    return list.sort((left, right) => right.modified.localeCompare(left.modified))
  }

  export async function read(input: { file?: FileName; lines: number }): Promise<ReadResult> {
    const dir = directory()
    const requestedFile = input.file ? FileName.parse(input.file) : undefined
    const pathname = requestedFile ? path.join(dir, requestedFile) : logpath
    if (!pathname) {
      throw new FileNotFoundError({
        directory: dir,
        file: requestedFile ?? "",
        path: "",
        message: requestedFile ? `Log file does not exist: ${requestedFile}` : "Current log file is not initialized",
      })
    }
    const lines = await readTailLines(pathname, input.lines).catch((error) => {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        throw new FileNotFoundError({
          directory: dir,
          file: requestedFile ?? path.basename(pathname),
          path: pathname,
          message: `Log file does not exist: ${requestedFile ?? path.basename(pathname)}`,
        })
      }
      throw error
    })
    return {
      directory: dir,
      path: pathname,
      file: path.basename(pathname),
      lines,
    }
  }

  export async function flush() {
    await using _lock = await Lock.write("log.lifecycle")
    await flushCurrent()
  }

  export async function close() {
    await using _lock = await Lock.write("log.lifecycle")
    const previousDestination = durableDestination
    await flushCurrent()
    durableDestination = undefined
    logpath = ""
    root = createRootLogger(stderrDestination, level)
    generation++
    await previousDestination?.close()
  }

  async function flushCurrent() {
    const currentDestination = durableDestination
    if (!currentDestination) return
    // File completion belongs to the file destination, not the optional Pino
    // multistream wrapper (which has no asynchronous flush contract).
    await currentDestination.flush()
  }

  const TAIL_READ_CHUNK_BYTES = 64 * 1024

  async function readTailLines(pathname: string, lines: number): Promise<string[]> {
    const stat = await fs.stat(pathname)
    const limit = Number.isFinite(lines) ? Math.floor(lines) : 0
    if (stat.size === 0 || limit <= 0) return []
    const chunks: Buffer[] = []
    let position = stat.size
    let newlineCount = 0
    const handle = await fs.open(pathname, "r")
    try {
      while (position > 0 && newlineCount <= limit) {
        const length = Math.min(TAIL_READ_CHUNK_BYTES, position)
        position -= length
        const buffer = Buffer.allocUnsafe(length)
        const { bytesRead } = await handle.read(buffer, 0, length, position)
        if (bytesRead === 0) break
        const chunk = bytesRead === length ? buffer : buffer.subarray(0, bytesRead)
        chunks.unshift(chunk)
        for (let index = 0; index < chunk.length; index++) {
          if (chunk[index] === 10) newlineCount++
        }
      }
    } finally {
      await handle.close()
    }
    const split = Buffer.concat(chunks).toString("utf8").split("\n")
    if (position > 0) split.shift()
    return split.filter((line) => line.length > 0).slice(-limit)
  }

  function createRootLogger(destination: pino.DestinationStream, selectedLevel: Level) {
    return pino(
      {
        base: undefined,
        level: pinoLevel[selectedLevel],
        messageKey: "message",
        nestedKey: "data",
        errorKey: "error",
        timestamp: pino.stdTimeFunctions.isoTime,
        formatters: {
          level(label) {
            return { level: label }
          },
        },
        serializers: {
          error: serializeLogError,
          err: serializeLogError,
        },
      },
      destination,
    )
  }

  function sanitizeRecord(input?: object): Record<string, unknown> {
    if (!input) return {}
    const output: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined || value === null) continue
      const safeValue = ProviderError.safeProviderErrorDiagnostic(value)
      const isErrorField = key === "error" || key === "err"
      if (typeof safeValue === "string") {
        const sanitized = sanitizeMessage(safeValue)
        output[key] = isErrorField ? boundLogErrorText(sanitized) : sanitized
      } else if (isErrorField && safeValue instanceof Error) {
        output[key] = safeValue
      } else {
        output[key] = sanitizeLogAttribute(safeValue, isErrorField)
      }
    }
    return output
  }

  function prepareRecord(
    tags: Record<string, unknown>,
    extra: object | undefined,
    ambient: Record<string, string>,
  ) {
    const { service, ...subjectTags } = tags
    return {
      bindings: { ...(service === undefined ? {} : { service }), ...ambient },
      attributes: { ...subjectTags, ...sanitizeRecord(extra) },
    }
  }

  function dispatch(record: PendingRecord) {
    root.child(record.bindings)[record.level](record.attributes, record.message)
  }

  function emit(tags: Record<string, unknown>, recordLevel: PinoLevel, message: unknown, extra?: object) {
    if (pendingInitializations === 0 && !root.isLevelEnabled(recordLevel)) return
    const prepared = prepareRecord(tags, extra, SessionObservability.logTags())
    const safeMessage = message === undefined || message === null ? undefined : sanitizeMessage(message)
    if (pendingInitializations > 0) {
      // Detach the bounded record from arbitrary caller object graphs while
      // initialization owns the destination. Preserve higher severity first.
      const record = { ...prepared, level: recordLevel, message: safeMessage }
      let bytes = Buffer.from(safeStringify(record))
      if (bytes.length > MAX_STARTUP_BYTES) {
        bytes = Buffer.from(safeStringify({
          bindings: { service: String(prepared.bindings.service ?? "").slice(0, 4096), ...SessionObservability.logTags() },
          level: recordLevel,
          message: safeMessage?.slice(0, 4096),
          attributes: { truncated: true, originalBytes: bytes.length },
        }))
      }
      pendingRecords.push({ level: recordLevel, bytes })
      pendingBytes += bytes.length
      while (pendingBytes > MAX_STARTUP_BYTES || pendingRecords.length > MAX_STARTUP_RECORDS) {
        const victim = pendingRecords.reduce((index, item, i) =>
          root.levels.values[item.level]! < root.levels.values[pendingRecords[index]!.level]! ? i : index, 0)
        pendingBytes -= pendingRecords.splice(victim, 1)[0]!.bytes.length
      }
      return
    }
    dispatch({ ...prepared, level: recordLevel, message: safeMessage })
  }

  function drainPendingRecords() {
    pendingBytes = 0
    for (const { bytes } of pendingRecords.splice(0)) dispatch(JSON.parse(bytes.toString()))
  }

  export function create(tags?: Record<string, unknown>) {
    const ownTags = sanitizeRecord(tags)

    const result: Logger = {
      enabled(selectedLevel: Level) {
        return pendingInitializations > 0 || root.isLevelEnabled(pinoLevel[selectedLevel])
      },
      debug(message, extra) {
        emit(ownTags, "debug", message, extra)
      },
      info(message, extra) {
        emit(ownTags, "info", message, extra)
      },
      error(message, extra) {
        emit(ownTags, "error", message, extra)
      },
      warn(message, extra) {
        emit(ownTags, "warn", message, extra)
      },
      tag(key: string, value: string) {
        return Log.create({ ...ownTags, [key]: value })
      },
      clone() {
        return Log.create({ ...ownTags })
      },
      time(message, extra) {
        return timed("INFO", message, extra)
      },
      timeDebug(message, extra) {
        return timed("DEBUG", message, extra)
      },
    }

    function timed(selectedLevel: Level, message: string, extra?: object) {
      const write = selectedLevel === "DEBUG" ? result.debug : result.info
      if (!result.enabled(selectedLevel)) {
        return {
          stop() {},
          [Symbol.dispose]() {},
        }
      }
      const now = Date.now()
      write(message, { status: "started", ...extra })
      let stopped = false
      function stop() {
        if (stopped) return
        stopped = true
        write(message, {
          status: "completed",
          duration: Date.now() - now,
          ...extra,
        })
      }
      return {
        stop,
        [Symbol.dispose]() {
          stop()
        },
      }
    }

    return result
  }
}
