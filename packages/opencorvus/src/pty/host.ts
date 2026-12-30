import type { PtyStreamEnd } from "@opencorvus-ai/transport-protocol"
import { sliceUtf16 } from "@/util/utf8"
import { Identifier } from "@/id/id"
import { Instance, runInstanceBackgroundWork, runOutsideInstanceContext } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import { nodeBridgePtyProcess, PtyBridgeOwner, type PtyPreparedCommand, type HostProcess, type ExitHandler, type PtyExitEvent } from "./node-bridge"
export { PtyBridgeOwner, type PtyPreparedCommand } from "./node-bridge"

const MAX_BUFFER_BYTES = 1_000_000
const BUFFER_CHUNK = 64 * 1024
const encoder = new TextEncoder()
const log = Log.create({ service: "pty" })
type HostStatus = "idle" | "running" | "exited"

interface HostConnection {
  send(chunk: string | Uint8Array<ArrayBuffer>): void
  close(event: PtyStreamEnd): void
}

interface HostSession {
  id: string
  title: string
  command: PtyPreparedCommand
  process: HostProcess | null
  status: HostStatus
  cols: number
  rows: number
  buffer: string
  bufferCursor: number
  cursor: number
  connections: Set<HostConnection>
  exitHandlers: Set<ExitHandler>
  exitCode: number | null
  createdAt: number
  updatedAt: number
  removing?: boolean
  removalPromise?: Promise<void>
  releaseLifetime?: () => void
}

const state = createInstanceState(
  () => ({
    sessions: new Map<string, HostSession>(),
    bridges: new PtyBridgeOwner(),
  }),
  async (s) => {
    const failures: unknown[] = []
    try {
      await s.bridges.stop()
    } catch (error) {
      failures.push(error)
    }
    for (const session of s.sessions.values()) {
      try {
        await closeSession(session, "PTY host stopped")
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `PTY host cleanup failed for ${failures.length} owner(s)`)
    }
    s.sessions.clear()
  },
  "pty-host",
)

function meta({ cursor, from, truncated }: ReturnType<typeof readPtyBuffer>) {
  const json = JSON.stringify({ cursor, from, truncated })
  const bytes = encoder.encode(json)
  const out = new Uint8Array(bytes.length + 1)
  out[0] = 0
  out.set(bytes, 1)
  return out
}

function appendBuffer(session: HostSession, chunk: string) {
  session.cursor += chunk.length
  session.buffer += chunk
  while (Buffer.byteLength(session.buffer, "utf8") > MAX_BUFFER_BYTES) {
    const remove = Math.max(1, Math.floor(session.buffer.length / 4))
    session.buffer = sliceUtf16(session.buffer, remove)
    session.bufferCursor = session.cursor - session.buffer.length
  }
  session.updatedAt = Date.now()
  for (const connection of session.connections) {
    try {
      connection.send(chunk)
    } catch {
      session.connections.delete(connection)
    }
  }
}

export function readPtyBuffer(session: Pick<HostSession, "cursor" | "buffer" | "bufferCursor">, cursor = 0) {
  const end = session.cursor
  const requested = cursor === -1 ? end : Number.isSafeInteger(cursor) ? Math.max(0, cursor) : 0
  const data = sliceUtf16(session.buffer, Math.max(0, requested - session.bufferCursor))
  return { data, cursor: end, from: end - data.length, truncated: requested < session.bufferCursor }
}

function info(session: HostSession | null) {
  if (!session) {
    return {
      id: null,
      running: false,
      status: "idle" as const,
      cols: null,
      rows: null,
      url: null,
      directory: Instance.current()?.directory ?? null,
      cwd: null,
      title: null,
      command: null,
      args: null,
      pid: null,
      exitCode: null,
      createdAt: null,
      updatedAt: null,
    }
  }
  return {
    id: session.id,
    running: session.status === "running" && !!session.process,
    status: session.status,
    cols: session.cols,
    rows: session.rows,
    url: session.command.url,
    directory: session.command.directory,
    cwd: session.command.cwd,
    title: session.title,
    command: session.command.command,
    args: session.command.args,
    pid: session.process?.pid ?? 0,
    exitCode: session.exitCode,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  }
}

async function closeSession(session: HostSession, reason: string) {
  const closeFailures: unknown[] = []
  for (const connection of [...session.connections]) {
    try {
      connection.close({ type: "close", code: 1000, reason })
      session.connections.delete(connection)
    } catch (error) {
      closeFailures.push(error)
    }
  }
  const process = session.process
  let processFailure: unknown
  try {
    await process?.kill()
  } catch (error) {
    processFailure = error
  }
  if (!processFailure) {
    if (session.process === process) session.process = null
    session.status = "exited"
    session.updatedAt = Date.now()
    session.releaseLifetime?.()
    session.releaseLifetime = undefined
  }
  const failures = [...closeFailures, ...(processFailure ? [processFailure] : [])]
  if (failures.length > 0) {
    throw new AggregateError(failures, `PTY session ${session.id} cleanup failed`)
  }
}

function assertSize(cols: number, rows: number) {
  if (!Number.isInteger(cols) || cols < 1 || cols > 500) throw new Error("cols must be an integer from 1 to 500")
  if (!Number.isInteger(rows) || rows < 1 || rows > 200) throw new Error("rows must be an integer from 1 to 200")
}

async function spawnPrepared(owner: ReturnType<typeof state>, signal: AbortSignal, input: {
  command: PtyPreparedCommand
  cols: number
  rows: number
  title?: string
  onData?: (id: string, chunk: string) => void
  onExit?: (id: string, event: PtyExitEvent) => void
}) {
  assertSize(input.cols, input.rows)
  const now = Date.now()
  const session: HostSession = {
    id: Identifier.ascending("pty"),
    title: input.title ?? "Pseudo Terminal",
    command: input.command,
    process: null,
    status: "running",
    cols: input.cols,
    rows: input.rows,
    buffer: "",
    bufferCursor: 0,
    cursor: 0,
    connections: new Set(),
    exitHandlers: new Set(),
    exitCode: null,
    createdAt: now,
    updatedAt: now,
  }
  if (input.onExit) session.exitHandlers.add((event) => input.onExit!(session.id, event))
  const env = Object.fromEntries(
    Object.entries({
      ...input.command.env,
      OPENCORVUS_PTY_HOST: "1",
    }).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  )
  // Long-lived PTY child listeners outlive the creating HTTP request lease; detach
  // them from request-scoped Instance/Database AsyncLocalStorage contexts on spawn.
  const proc = await Database.runOutsideContext(() =>
    runOutsideInstanceContext(() =>
      nodeBridgePtyProcess({
        bridges: owner.bridges,
        signal,
        command: input.command,
        cols: input.cols,
        rows: input.rows,
        env,
      }),
    ),
  )
  session.process = proc
  proc.onData((chunk) => {
    appendBuffer(session, chunk)
    input.onData?.(session.id, chunk)
  })
  proc.onError((error) => {
    log.warn("PTY process error", {
      id: session.id,
      command: session.command.command,
      error,
    })
    appendBuffer(session, `\r\n[PTY error] ${error.message}\r\n`)
  })
  proc.onExit((event) => {
    session.status = "exited"
    session.process = null
    session.exitCode = event.exitCode
    session.updatedAt = Date.now()
    session.releaseLifetime?.()
    session.releaseLifetime = undefined
    for (const connection of [...session.connections]) {
      try {
        connection.close({ type: "exit", exitCode: event.exitCode })
        session.connections.delete(connection)
      } catch (error) {
        log.warn("PTY connection close failed after process exit", {
          id: session.id,
          error,
        })
      }
    }
    for (const handler of session.exitHandlers) {
      try {
        handler(event)
      } catch (error) {
        log.warn("PTY exit handler failed", {
          id: session.id,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    session.exitHandlers.clear()
    if (session.connections.size === 0 && owner.sessions.get(session.id) === session) {
      owner.sessions.delete(session.id)
    }
  })
  return session
}

export namespace PtyHost {
  export type Info = ReturnType<typeof info>
  export type PreparedConnection = {
    attach(input: HostConnection): {
      onMessage(data: string): void
      onClose(): void
    }
  }

  export async function startPrepared(input: {
    signal?: AbortSignal
    command: PtyPreparedCommand
    cols?: number
    rows?: number
    title?: string
    onData?: (id: string, chunk: string) => void
    onExit?: (id: string, event: PtyExitEvent) => void
  }) {
    const s = state()
    return s.bridges.start(input.signal, async (signal) => {
      const session = await spawnPrepared(s, signal, {
        ...input, cols: input.cols ?? 100, rows: input.rows ?? 30,
      })
      if (session.status === "running") {
        s.sessions.set(session.id, session)
        let released = false
        let resolveLifetime: (() => void) | undefined
        const release = () => {
          if (released) return
          released = true
          resolveLifetime?.()
        }
        session.releaseLifetime = release
        void runInstanceBackgroundWork(`pty-session:${session.id}`, (teardownSignal) =>
          new Promise<void>((resolve) => {
            resolveLifetime = resolve
            if (released || session.status !== "running") {
              resolve()
              return
            }
            const onTeardown = () => {
              void closeSession(session, "PTY host stopped").finally(() => release())
            }
            if (teardownSignal.aborted) {
              onTeardown()
              return
            }
            teardownSignal.addEventListener("abort", onTeardown, { once: true })
          }),
        ).catch(() => undefined)
      }
      return info(session)
    })
  }

  export function list() {
    return Array.from(state().sessions.values()).map((session) => info(session))
  }

  export function get(id: string) {
    return info(state().sessions.get(id) ?? null)
  }

  export function preparePtyConnect(input: { id: string; cursor?: number }): PreparedConnection {
    const s = state()
    const session = s.sessions.get(input.id)
    if (!session?.process || session.status !== "running" || session.id !== input.id) {
      throw new Error("PTY session not found")
    }
    return {
      attach(connection) {
        if (!session.process || session.status !== "running") {
          connection.close(session.status === "exited"
            ? { type: "exit", exitCode: session.exitCode }
            : { type: "close", code: 4404, reason: "PTY session is not running" })
          return {
            onMessage() {},
            onClose() {},
          }
        }
        const retained = readPtyBuffer(session, input.cursor)
        session.connections.add(connection)
        if (retained.data) {
          for (let i = 0; i < retained.data.length;) {
            const chunk = sliceUtf16(retained.data, i, i + BUFFER_CHUNK)
            connection.send(chunk)
            i += chunk.length
          }
        }
        connection.send(meta(retained))
        return {
          onMessage(data) {
            if (!session.process || session.status !== "running") return
            session.process.write(data)
            session.updatedAt = Date.now()
          },
          onClose() {
            session.connections.delete(connection)
          },
        }
      },
    }
  }

  export function inputPty(input: { id: string; data: string }) {
    const session = state().sessions.get(input.id)
    if (!session?.process || session.status !== "running") return
    session.process.write(input.data)
    session.updatedAt = Date.now()
    return true
  }

  export function rename(input: { id: string; title: string }) {
    const session = state().sessions.get(input.id)
    if (!session || session.id !== input.id) throw new Error("PTY session not found")
    session.title = input.title
    session.updatedAt = Date.now()
    return info(session)
  }

  export function resizePty(input: { id: string; cols: number; rows: number }) {
    assertSize(input.cols, input.rows)
    const session = state().sessions.get(input.id)
    if (!session?.process || session.status !== "running") throw new Error("PTY session not found")
    session.process.resize(input.cols, input.rows)
    session.cols = input.cols
    session.rows = input.rows
    session.updatedAt = Date.now()
    return info(session)
  }

  export async function remove(input: { id: string }): Promise<boolean> {
    const s = state()
    const session = s.sessions.get(input.id)
    if (!session) return false
    if (session.removing) {
      await session.removalPromise?.catch(() => undefined)
      return false
    }
    session.removing = true
    const removal = (async () => {
      await closeSession(session, "PTY session removed")
      if (s.sessions.get(input.id) === session) {
        s.sessions.delete(input.id)
      }
    })()
    session.removalPromise = removal
    try {
      await removal
      return true
    } catch (error) {
      if (s.sessions.get(input.id) === session) {
        session.removing = false
        session.removalPromise = undefined
      }
      throw error
    }
  }
}
