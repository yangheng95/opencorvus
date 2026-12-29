import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { connect, createServer, type Socket } from "node:net"
import path from "node:path"
import { Readable } from "node:stream"
import { z } from "zod"
import { nonBlankUnicodeString } from "@/util/unicode-schema"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Log } from "@/util/log"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionStatus } from "@/session/status"
import { createInProcessRequest, IN_PROCESS_BASE_URL } from "./in-process-client"

import {
  BROWSER_RPC_TIMEOUT_MS, BrowserOperatorInput, BrowserOperatorNewTab, BrowserOperatorOpen,
  BrowserOperatorScreenshot, BrowserOperatorViewport, BrowserOperatorAttachTab,
  BROWSER_EXPRESSION_LIMIT, BrowserDevToolsInput, BrowserDevToolsClearInput, BrowserOperatorEvalInput, BrowserInspectElementInput,
} from "@/browser-use/protocol"

export const BrowserConversation = z.strictObject({
  sessionID: Identifier.schema("session").describe("Conversation that owns this browser session in the selected Project."),
})
export const ComputerOwnershipInput = z.strictObject({
  sessionID: nonBlankUnicodeString({ blankMessage: "sessionID must not be blank" }),
  computerID: nonBlankUnicodeString({ blankMessage: "computerID must not be blank" }).optional(),
})
export const BrowserSessionPath = z.strictObject({ browserSessionID: z.string().regex(/^[\w-]+$/) })
export const BrowserTabPath = BrowserSessionPath.extend({ tabId: z.string().regex(/^[\w-]+$/) })
const BrowserCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open"), body: BrowserOperatorOpen }),
  BrowserSessionPath.extend({ action: z.literal("close") }),
  BrowserSessionPath.extend({ action: z.literal("tabs") }),
  BrowserSessionPath.extend({ action: z.literal("newTab"), body: BrowserOperatorNewTab }),
  BrowserSessionPath.extend({ action: z.literal("attachTab"), body: BrowserOperatorAttachTab }),
  BrowserTabPath.extend({ action: z.literal("selectTab") }),
  BrowserTabPath.extend({ action: z.literal("closeTab") }),
  BrowserSessionPath.extend({ action: z.literal("input"), body: BrowserOperatorInput }),
  BrowserSessionPath.extend({ action: z.literal("viewport"), body: BrowserOperatorViewport }),
  BrowserSessionPath.extend({ action: z.literal("screenshot"), body: BrowserOperatorScreenshot }),
  BrowserSessionPath.extend({ action: z.literal("devtools"), ...BrowserDevToolsInput.shape }),
  BrowserSessionPath.extend({ action: z.literal("devtoolsClear"), body: BrowserDevToolsClearInput }),
  BrowserSessionPath.extend({ action: z.literal("eval"), body: BrowserOperatorEvalInput }),
  BrowserSessionPath.extend({ action: z.literal("inspect"), body: BrowserInspectElementInput }),
])
export type BrowserCommand = z.infer<typeof BrowserCommand>

// Parsing the public input here projects only the identity used by this kind of stop.
export const ConversationAbortTarget = z.discriminatedUnion("stopKind", [
  z.object({ stopKind: z.literal("foreground"), expectedInputMessageID: z.string().min(1) }),
  z.object({ stopKind: z.literal("background"), expectedUpdatedAt: z.number() }),
])

const Control = z.union([
  z.strictObject({
    kind: z.literal("abort"), sessionID: z.string().min(1),
    surface: z.literal("session"),
    clearInbox: z.boolean(),
    stopBackground: z.boolean().optional(),
    inputMessageID: z.string().min(1).nullable(),
    expectedInputMessageID: z.string().min(1).optional(),
    expectedControlID: z.string().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal("abort"), sessionID: z.string().min(1),
    surface: z.enum(["chat", "work"]),
    inputMessageID: z.string().min(1).nullable(),
    target: ConversationAbortTarget,
  }),
  BrowserConversation.extend({ kind: z.literal("list") }),
  BrowserConversation.extend({ kind: z.literal("browserOperator"), command: BrowserCommand }),
  BrowserConversation.extend({
    kind: z.literal("browser"), ...BrowserSessionPath.shape,
    action: z.enum(["takeover", "return", "stream"]),
  }),
  ComputerOwnershipInput.extend({
    kind: z.literal("computer"),
    action: z.enum(["status", "takeover", "return"]),
  }),
])
type Control = z.infer<typeof Control>
type Authority = SessionPromptOwner.Authority
type Dispatch = (request: Request) => Response | Promise<Response>
const HANDSHAKE_MS = 10_000
const MAX_HEADER_BYTES = 16 * 1024
const ownerHeader = "x-opencorvus-native-generation"
const inputHeader = "x-opencorvus-interrupt-input"
const log = Log.create({ service: "native-control-peer" })

function address(occurrenceID: string) {
  const hash = createHash("sha256").update(JSON.stringify([Global.Path.data, occurrenceID])).digest("hex").slice(0, 40)
  const name = "opencorvus-" + hash
  return {
    socket: process.platform === "win32" ? "\\\\.\\pipe\\" + name : "/tmp/" + name + ".sock",
    key: path.join(Global.Path.cache, "native-controls", name),
  }
}

// Prove access to the same runtime and server authentication domain without
// sending credentials to the pipe. Each connection accepts one signed command.
function proof(key: Buffer, challenge: string, owner: Authority, control: Control) {
  const auth = createInProcessRequest(IN_PROCESS_BASE_URL).headers.get("authorization")
  return createHmac("sha256", key).update(JSON.stringify([
    challenge, owner.owner_occurrence_id, owner.generation, owner.project_id, owner.directory, auth, control,
  ])).digest()
}

function operatorPath(command: BrowserCommand) {
  if (command.action === "open") return "browser/sessions/open"
  const root = "browser/" + command.browserSessionID + "/"
  switch (command.action) {
    case "newTab": return root + "tabs"
    case "attachTab": return root + "tabs/attach"
    case "selectTab": return root + "tabs/" + command.tabId + "/select"
    case "closeTab": return root + "tabs/" + command.tabId
    case "devtoolsClear": return root + "devtools/clear"
    default: return root + command.action
  }
}

function requestFor(control: Control, owner: Authority, signal: AbortSignal) {
  const route = control.kind === "list" ? "browser/sessions"
    : control.kind === "browserOperator" ? operatorPath(control.command)
    : control.kind === "browser" ? "browser/" + control.browserSessionID + "/" + control.action
    : control.kind === "computer" ? "computer/" + control.action
    : (control.surface === "session" ? "" : "coding/" + control.surface + "/") +
      "session/" + encodeURIComponent(control.sessionID) + "/abort"
  const url = new URL(route, IN_PROCESS_BASE_URL)
  url.searchParams.set("directory", owner.directory)
  const headers = new Headers({ [ownerHeader]: owner.generation })
  let body: string | undefined
  if (control.kind === "browserOperator") {
    const { command, sessionID } = control
    if (command.action !== "open") url.searchParams.set("sessionID", sessionID)
    if (command.action === "devtools" && command.tabId) url.searchParams.set("tabId", command.tabId)
    if ("body" in command) {
      headers.set("content-type", "application/json")
      body = JSON.stringify(command.action === "open" ? { sessionID, ...command.body } : command.body)
    }
    return createInProcessRequest(url, {
      method: command.action === "tabs" || command.action === "devtools" ? "GET" : command.action === "closeTab" ? "DELETE" : "POST",
      headers, body, signal,
    })
  }
  if (control.kind === "abort") {
    headers.set(inputHeader, control.inputMessageID ?? "")
    headers.set("content-type", "application/json")
    body = JSON.stringify(control.surface === "session"
      ? {
          clearInbox: control.clearInbox,
          ...(control.stopBackground ? { stopBackground: true } : {}),
          expectedInputMessageID: control.expectedInputMessageID,
          expectedControlID: control.expectedControlID,
        }
      : control.target)
  } else if (control.kind === "computer") {
    headers.set("content-type", "application/json")
    const { sessionID, computerID } = control
    body = JSON.stringify({ sessionID, computerID })
  } else {
    url.searchParams.set("sessionID", control.sessionID)
  }
  return createInProcessRequest(url, {
    method: control.kind === "list" || (control.kind === "browser" && control.action === "stream") ? "GET" : "POST",
    headers, body, signal,
  })
}

// Only the challenge and control headers are line framed. The response body
// flows as bytes, including SSE events split across arbitrary socket chunks.
function line(socket: Socket, limit = MAX_HEADER_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    const finish = () => {
      socket.pause()
      socket.off("data", receive)
      socket.off("close", closed)
    }
    const closed = () => {
      finish()
      reject(new Error("Native control peer disconnected during handshake"))
    }
    const receive = (chunk: Buffer) => {
      const end = chunk.indexOf(10)
      buffer = Buffer.concat([buffer, end < 0 ? chunk : chunk.subarray(0, end)])
      if (buffer.length > limit) {
        finish()
        return reject(new Error("Native control header is too large"))
      }
      if (end < 0) return
      finish()
      if (end + 1 < chunk.length) socket.unshift(chunk.subarray(end + 1))
      resolve(buffer.toString())
    }
    socket.on("data", receive)
    socket.once("close", closed)
    socket.resume()
  })
}

async function serve(socket: Socket, key: Buffer, dispatch: Dispatch) {
  const abort = new AbortController()
  socket.once("close", () => abort.abort())
  socket.setTimeout(HANDSHAKE_MS, () => socket.destroy())
  const challenge = randomBytes(32).toString("hex")
  socket.write(challenge + "\n")
  const input = JSON.parse(await line(socket, MAX_HEADER_BYTES + 6 * BROWSER_EXPRESSION_LIMIT))
  const control = Control.parse(input.control)
  const owner = SessionPromptOwner.current(control.sessionID)
  if (!owner || owner.owner_occurrence_id !== currentRuntimeProcessOccurrence().occurrenceID) return socket.destroy()
  const signature = Buffer.from(input.proof, "hex")
  if (signature.length !== 32 || !timingSafeEqual(signature, proof(key, challenge, owner, control))) return socket.destroy()
  socket.resume()
  if (control.kind === "browserOperator") socket.setTimeout(BROWSER_RPC_TIMEOUT_MS + HANDSHAKE_MS)
  const response = await dispatch(requestFor(control, owner, abort.signal))
  socket.setTimeout(0)
  socket.write(JSON.stringify([response.status, response.headers.get("content-type")]) + "\n")
  if (response.body) {
    const reader = response.body.getReader()
    const cancel = () => { void reader.cancel().catch(() => {}) }
    if (abort.signal.aborted) cancel()
    else abort.signal.addEventListener("abort", cancel, { once: true })
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (!socket.write(value)) await once(socket, "drain", { signal: abort.signal })
      }
    } finally {
      abort.signal.removeEventListener("abort", cancel)
      reader.releaseLock()
    }
  }
  socket.end()
}

// Several HTTP listeners can share one physical process and database. There
// is one control transport per root, never a second registry of sessions.
const peers = new Map<string, { users: number; close(): void }>()

export function retainNativeControlPeer(dispatch: Dispatch) {
  const { socket: endpoint, key: file } = address(currentRuntimeProcessOccurrence().occurrenceID)
  let peer = peers.get(endpoint)
  if (!peer) {
    const key = randomBytes(32)
    const clients = new Set<Socket>()
    const server = createServer((socket) => {
      clients.add(socket)
      socket.on("error", () => socket.destroy())
      socket.once("close", () => clients.delete(socket))
      void serve(socket, key, dispatch).catch(() => socket.destroy())
    })
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, key, { flag: "wx", mode: 0o600 })
    server.on("error", (error) => {
      log.error("Native control transport failed", { code: (error as NodeJS.ErrnoException).code })
    })
    try {
      server.listen(endpoint)
      server.unref()
    } catch (error) {
      rmSync(file, { force: true })
      throw error
    }
    peer = {
      users: 0,
      close() {
        for (const socket of clients) socket.destroy()
        server.close()
        rmSync(file, { force: true })
      },
    }
    peers.set(endpoint, peer)
  }
  peer.users++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--peer.users === 0) {
      peers.delete(endpoint)
      peer.close()
    }
  }
}

async function send(owner: Authority, control: Control, signal: AbortSignal) {
  const target = address(owner.owner_occurrence_id)
  const key = await readFile(target.key)
  signal.throwIfAborted()
  const socket = connect(target.socket)
  const abort = () => socket.destroy()
  socket.once("close", () => signal.removeEventListener("abort", abort))
  socket.on("error", abort)
  socket.setTimeout(HANDSHAKE_MS, abort)
  signal.addEventListener("abort", abort, { once: true })
  try {
    const challenge = await line(socket)
    const signature = proof(key, challenge, owner, control)
    socket.write(JSON.stringify({ control, proof: signature.toString("hex") }) + "\n")
    if (control.kind === "browserOperator") socket.setTimeout(BROWSER_RPC_TIMEOUT_MS + HANDSHAKE_MS)
    const [status, type] = JSON.parse(await line(socket))
    socket.setTimeout(0)
    const body = Readable.toWeb(socket, { strategy: { highWaterMark: 1 } }) as unknown as ReadableStream<Uint8Array>
    return new Response(body, { status, headers: type ? { "Content-Type": type } : undefined })
  } catch (error) {
    socket.destroy()
    throw error
  }
}

function unavailable() {
  const message = "Could not reach the process controlling this session."
  return Response.json({ success: false, data: { message }, error: [{ code: "NATIVE_CONTROL_UNAVAILABLE", message }] }, { status: 400 })
}

export function sessionAbortPeer(
  request: Request,
  sessionID: string,
  ...args:
    | [
        surface: "session",
        clearInbox: boolean | undefined,
        expectedInputMessageID: string | undefined,
        sessionDirectory: string | undefined,
        expectedControlID: string | undefined,
        stopBackground: boolean,
      ]
    | [
        surface: "chat" | "work",
        target: z.infer<typeof ConversationAbortTarget>,
        sessionDirectory?: string,
      ]
) {
  if (args[0] !== "session") {
    const [surface, target, sessionDirectory] = args
    return nativeControlPeer(
      request,
      { kind: "abort", sessionID, surface, target, inputMessageID: null },
      { sessionDirectory },
    )
  }
  const [surface, clearInbox = false, expectedInputMessageID, sessionDirectory, expectedControlID, stopBackground] = args
  return nativeControlPeer(
    request,
    {
      kind: "abort",
      sessionID,
      surface,
      clearInbox,
      ...(stopBackground ? { stopBackground: true } : {}),
      inputMessageID: null,
      expectedInputMessageID,
      expectedControlID,
    },
    { sessionDirectory },
  )
}

export function nativeControlPeer(
  request: Request,
  control: Control,
  options?: { sessionDirectory?: string },
) {
  const generation = request.headers.get(ownerHeader)
  const owner = SessionPromptOwner.current(control.sessionID)
  const local = currentRuntimeProcessOccurrence()
  const target = control.kind === "abort" && control.surface !== "session" ? control.target : undefined
  const expectedInput = control.kind === "abort" && control.surface === "session"
    ? control.expectedInputMessageID
    : target?.stopKind === "foreground" ? target.expectedInputMessageID : undefined
  const directoryMatches =
    owner !== undefined &&
    (Project.samePath(owner.directory, Instance.directory) ||
      (options?.sessionDirectory !== undefined && Project.samePath(owner.directory, options.sessionDirectory)))
  if (!owner || owner.project_id !== Instance.project.id || !directoryMatches) {
    if (owner || generation) return unavailable()
    return
  }
  if (owner.owner_occurrence_id === local.occurrenceID) {
    if (generation && generation !== owner.generation) return unavailable()
    if (generation && control.kind === "abort" && (control.surface !== "session" || !control.expectedControlID)) {
      const expected = request.headers.get(inputHeader)
      const current = SessionStatus.executionOccurrence(control.sessionID)
      if (expectedInput && current?.inputMessageID !== expectedInput)
        return Response.json(false)
      // The same standby owner can run several inputs. A delayed interrupt
      // must never cross that boundary or clear a successor's queue.
      if (expected === null || (expected
        ? current?.inputMessageID !== expected
        : SessionStatus.isActive(control.sessionID))) return unavailable()
    }
    return
  }
  if (generation) return unavailable()
  const observation = SessionPromptOwner.observation(owner)
  if (observation === "dead_or_reused") return
  if (observation === "unknown_live") return unavailable()
  if (control.kind === "abort") {
    const active = SessionPromptOwner.activeExecution(control.sessionID)
    if (target?.stopKind === "background" && active) return Response.json(false)
    if (expectedInput && active?.inputMessageID !== expectedInput)
      return Response.json(false)
    if (active && (active.authority.generation !== owner.generation || !active.inputMessageID)) return unavailable()
    control = { ...control, inputMessageID: active?.inputMessageID ?? null }
  }
  return send(owner, Control.parse(control), request.signal).catch(() => {
    request.signal.throwIfAborted()
    return unavailable()
  })
}
