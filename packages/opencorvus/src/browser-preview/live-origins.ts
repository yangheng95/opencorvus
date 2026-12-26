import { Database, sql } from "@/storage/db"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { BrowserPreviewToolID } from "@/tool/browser-preview-tool-ids"
import { BROWSER_PREVIEW_TARGET_KIND } from "@/browser-preview/persist.schema"
import { sessionBelongsToTask } from "@/engine/task-session-lineage"
import { isLoopbackHost } from "@/browser/network-policy"

import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, readlinkSync } from "node:fs"
import { requireRuntimePackage } from "@/runtime/package-require"
import { observedProcessOccurrence } from "@/runtime/process-occurrence"

function windowsBindings() {
  const koffi = requireRuntimePackage<typeof import("koffi")>("koffi")
  const ip = koffi.load("iphlpapi.dll")
  const kernel = koffi.load("kernel32.dll")
  return {
    tcp: ip.func("GetExtendedTcpTable", "uint32", ["void *", "void *", "int", "uint32", "uint32", "uint32"]),
    snapshot: kernel.func("CreateToolhelp32Snapshot", "intptr_t", ["uint32", "uint32"]),
    first: kernel.func("Process32FirstW", "int", ["intptr_t", "void *"]),
    next: kernel.func("Process32NextW", "int", ["intptr_t", "void *"]),
    close: kernel.func("CloseHandle", "int", ["intptr_t"]),
  }
}
let windows: ReturnType<typeof windowsBindings> | undefined

function windowsListenerOwners(port: number, matches: (address: string) => boolean) {
  const api = (windows ??= windowsBindings())
  const owners = new Set<number>()
  // TCP_TABLE_OWNER_PID_LISTENER. Rows are MIB_TCPROW_OWNER_PID and
  // MIB_TCP6ROW_OWNER_PID. Local ports use network byte order in both tables.
  for (const family of [4, 6]) {
    const size = Buffer.alloc(4)
    const table = Buffer.alloc(4 * 1024 * 1024)
    size.writeUInt32LE(table.length)
    if (api.tcp(table, size, 0, family === 4 ? 2 : 23, 3, 0) !== 0) return
    const stride = family === 4 ? 24 : 56
    const count = table.readUInt32LE()
    for (let index = 0; index < count; index++) {
      const offset = 4 + index * stride
      if (table.readUInt16BE(offset + (family === 4 ? 8 : 20)) !== port) continue
      const address =
        family === 4
          ? table.subarray(offset + 4, offset + 8).join(".")
          : new URL(
              "http://[" +
                table
                  .toString("hex", offset, offset + 16)
                  .match(/.{4}/g)!
                  .join(":") +
                "]/",
            ).hostname.slice(1, -1)
      if (matches(address)) owners.add(table.readUInt32LE(offset + stride - 4))
    }
  }
  return owners
}

function windowsParents() {
  const api = (windows ??= windowsBindings())
  const parents = new Map<number, number>()
  const handle = api.snapshot(2, 0) // TH32CS_SNAPPROCESS
  if (Number(handle) === -1) return parents
  try {
    // PROCESSENTRY32W has one pointer-sized field before th32ParentProcessID.
    const narrow = process.arch === "ia32"
    const entry = Buffer.alloc(narrow ? 556 : 568)
    entry.writeUInt32LE(entry.length)
    if (api.first(handle, entry)) {
      do {
        parents.set(entry.readUInt32LE(8), entry.readUInt32LE(narrow ? 24 : 32))
      } while (api.next(handle, entry))
    }
    return parents
  } finally {
    api.close(handle)
  }
}

function systemOutput(executable: string, args: string[]) {
  return execFileSync(executable, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 3000,
    maxBuffer: 4 * 1024 * 1024,
  })
}

// Reject ambiguous bindings (including port sharing and a competing localhost
// address family). A URL printed by a process is never a listener receipt.
function listenerOwner(pid: number, url: URL): number | undefined {
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80))
  const host = url.hostname.replace(/^\[|\]$/g, "")
  const addresses = new Set(host === "localhost" ? ["127.0.0.1", "::1"] : [host])
  const matches = (address: string) =>
    addresses.has(address) ||
    address === "*" ||
    (address === "0.0.0.0" && addresses.has("127.0.0.1")) ||
    address === "::"
  const owners = new Set<number>()
  let parents = new Map<number, number>()
  if (process.platform === "linux") {
    const sockets = new Set<string>()
    for (const family of ["tcp", "tcp6"]) {
      for (const line of readFileSync("/proc/net/" + family, "utf8")
        .trim()
        .split("\n")
        .slice(1)) {
        const columns = line.trim().split(/\s+/)
        const [hex, rawPort] = columns[1]!.split(":")
        if (columns[3] !== "0A" || parseInt(rawPort!, 16) !== port) continue
        const address =
          family === "tcp"
            ? [...Buffer.from(hex!, "hex")].reverse().join(".")
            : hex === "00000000000000000000000001000000"
              ? "::1"
              : /^0+$/.test(hex!)
                ? "::"
                : undefined
        if (address && matches(address)) sockets.add("socket:[" + columns[9] + "]")
      }
    }
    if (sockets.size !== 1) return
    const tree = new Set([pid])
    for (const member of tree) {
      for (const descriptor of readdirSync(`/proc/${member}/fd`)) {
        try {
          if (sockets.has(readlinkSync(`/proc/${member}/fd/${descriptor}`))) return member
        } catch {
          /* A descriptor closed during enumeration. */
        }
      }
      for (const thread of readdirSync(`/proc/${member}/task`)) {
        const children = readFileSync(`/proc/${member}/task/${thread}/children`, "utf8")
        for (const child of children.trim().split(/\s+/)) if (child) tree.add(Number(child))
      }
    }
    return
  }
  if (process.platform === "win32") {
    const listeners = windowsListenerOwners(port, matches)
    if (listeners?.size !== 1) return
    if (listeners.has(pid)) return pid
    for (const listener of listeners) owners.add(listener)
    parents = windowsParents()
  } else if (process.platform === "darwin") {
    const listeners = systemOutput("/usr/sbin/lsof", ["-nP", "-iTCP:" + port, "-sTCP:LISTEN", "-Fpn"])
    let current = 0
    for (const line of listeners.split("\n")) {
      if (line.startsWith("p")) current = Number(line.slice(1))
      if (line.startsWith("n") && matches(line.slice(1, line.lastIndexOf(":")).replace(/^\[|\]$/g, "")))
        owners.add(current)
    }
    const listing = systemOutput("/bin/ps", ["-axo", "pid=,ppid="])
    for (const line of listing.trim().split(/\r?\n/)) {
      const [child, parent] = line.trim().split(/\s+/).map(Number)
      if (child && parent) parents.set(child, parent)
    }
  } else return
  if (owners.size !== 1) return
  const [owner] = owners
  let member: number | undefined = owner
  while (member && member !== pid) {
    const parent = parents.get(member)
    parents.delete(member)
    member = parent
  }
  if (member === pid) return owner
}

export function verifiedPreviewListener(pid: number, raw: string) {
  try {
    const url = new URL(raw)
    if (
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      !isLoopbackHost(url.hostname) ||
      (url.protocol !== "http:" && url.protocol !== "https:")
    )
      return
    const owner = listenerOwner(pid, url)
    const occurrence = owner && observedProcessOccurrence(owner)
    if (occurrence) return { origin: url.origin, pid: owner, instance: occurrence.processInstanceID }
  } catch {
    // Unavailable operating-system evidence leaves the normal network policy in force.
    return
  }
}

// Only a completed preview startup can bind the selected target to a
// supervisor occurrence. A saved URL alone is navigation history.
export function livePreviewOrigins(taskID: string): ReadonlySet<string> | undefined {
  if (BackgroundProcessRegistry.runningSessionIDs().next().done) return
  const receipt = Database.use((db) =>
    db.get<{
      sessionID: string
      processID: string
      pid: number | null
      url: string
      endedAt: number
      origin: string
      listenerPID: number
      instance: string
    }>(sql`
    WITH selected AS (
      SELECT id, json_extract(payload,'$.url') url FROM engine_artifact
      WHERE task_id=${taskID} AND kind=${BROWSER_PREVIEW_TARGET_KIND}
      ORDER BY time_updated DESC, time_created DESC, id DESC LIMIT 1
    )
    SELECT m.session_id sessionID, json_extract(o.data,'$.metadata.process_id') processID,
      json_extract(o.data,'$.metadata.listener.origin') origin,
      json_extract(o.data,'$.metadata.listener.pid') listenerPID,
      json_extract(o.data,'$.metadata.listener.instance') instance,
      json_extract(o.data,'$.metadata.pid') pid, s.url, json_extract(o.data,'$.time.end') endedAt
    FROM selected s JOIN tool_part_outcome o ON json_extract(o.data,'$.metadata.targetID')=s.id
    JOIN tool_part_request r ON r.id=o.request_part_id JOIN message m ON m.id=r.message_id
    WHERE json_extract(r.data,'$.tool')=${BrowserPreviewToolID}
      AND json_extract(o.data,'$.outcome')='completed'
      AND json_extract(o.data,'$.metadata.targetStatus')='ready'
      AND json_extract(o.data,'$.metadata.targetUrl')=s.url
      AND EXISTS (SELECT 1 FROM json_each(o.data,'$.metadata.startupTargets') WHERE value=s.id)
    ORDER BY o.time_created DESC, o.rowid DESC LIMIT 1`),
  )
  if (!receipt?.processID || !URL.canParse(receipt.url)) return
  if (!sessionBelongsToTask(receipt.sessionID, taskID)) return
  const process = BackgroundProcessRegistry.find(receipt.sessionID, receipt.processID)
  if (
    !process ||
    process.status !== "running" ||
    process.stopping ||
    process.id !== receipt.processID ||
    process.pid !== receipt.pid ||
    process.startedAt > receipt.endedAt
  )
    return
  if (!receipt.pid || !receipt.origin) return
  const verified = verifiedPreviewListener(receipt.pid, receipt.url)
  if (
    verified &&
    verified.origin === receipt.origin &&
    verified.pid === receipt.listenerPID &&
    verified.instance === receipt.instance
  )
    return new Set([verified.origin.toLowerCase()])
}
