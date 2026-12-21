import { spawnSync, type ChildProcess } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"

const SIGKILL_TIMEOUT_MS = 200

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
type PosixProcessSnapshotResult = {
  error?: Error
  status: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}
type PosixProcessIdentity = {
  pid: number
  ppid: number
  pgid: number
  started: string
  zombie: boolean
}

function defaultPosixProcessSnapshot(): PosixProcessSnapshotResult {
  const result = spawnSync("ps", ["-axo", "pid=,ppid=,pgid=,stat=,lstart="], {
    encoding: "utf8",
    timeout: 1000,
    env: { ...process.env, LC_ALL: "C" },
  })
  return {
    error: result.error,
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  }
}

function posixProcessIdentities(): PosixProcessIdentity[] {
  const failures: string[] = []
  let stdout: string | undefined
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = defaultPosixProcessSnapshot()
    if (!result.error && result.status === 0) {
      stdout = result.stdout
      break
    }
    failures.push(
      `attempt ${attempt}: ${result.error?.message ?? `exit=${result.status}, signal=${result.signal ?? "none"}`}` +
        `${result.stderr.trim() ? `, stderr=${result.stderr.trim()}` : ""}`,
    )
  }
  if (stdout === undefined) {
    throw new Error(`Failed to inspect owned POSIX process descendants after 2 attempts: ${failures.join("; ")}`)
  }
  const identities: PosixProcessIdentity[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/)
    if (!line.trim()) continue
    if (!match) throw new Error("Could not establish POSIX process group membership")
    identities.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      pgid: Number(match[3]),
      zombie: match[4].startsWith("Z"),
      started: match[5],
    })
  }
  if (!identities.length) throw new Error("Empty POSIX membership snapshot")
  return identities
}

function signalOwnedPosixProcess(pid: number, signal: NodeJS.Signals, label: string) {
  try {
    process.kill(pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return
    throw new Error(`${label} could not send ${signal} to owned process ${pid}: ${errorMessage(error)}`, {
      cause: error,
    })
  }
}

async function waitForOwnedChildExit(proc: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode !== null) return true
  return await new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      proc.off("exit", onExit)
      proc.off("close", onExit)
      resolve(value)
    }
    const onExit = () => finish(true)
    const timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref()
    proc.once("exit", onExit)
    proc.once("close", onExit)
  })
}

// Retain observed descendants across reparenting. Re-expand the tree from
// live members and the group on every pass, including after escalation.
export function posixMembership(root: number, label: string) {
  const known = new Map<number, string>()
  return (rows: readonly PosixProcessIdentity[]) => {
    const owned = new Set<number>()
    for (const row of rows) {
      const start = known.get(row.pid)
      if (start !== undefined && start !== row.started) {
        if (row.pid === root) throw new Error(label + " root process identifier was reused")
        known.delete(row.pid)
      }
      if (row.pgid === root || row.pid === root || known.has(row.pid)) owned.add(row.pid)
    }
    for (let previous = -1; previous !== owned.size; ) {
      previous = owned.size
      for (const row of rows) if (owned.has(row.ppid)) owned.add(row.pid)
    }
    if (owned.has(process.pid)) throw new Error(label + " includes the supervising process")
    for (const row of rows) if (owned.has(row.pid)) known.set(row.pid, row.started)
    return rows.filter((row) => !row.zombie && owned.has(row.pid)).map((row) => row.pid)
  }
}

// A detached launch creates a process group. Capture its membership before
// yielding to the event loop. A descendant that leaves both the group and
// ancestry before the first successful ps sample is outside portable POSIX evidence.
export function posixProcessTree(root: number, label: string) {
  const observe = posixMembership(root, label)
  const members = () => observe(posixProcessIdentities())
  function observeLaunch() {
    return members()
  }
  async function terminate(gracefulMs: number, child?: ChildProcess, deadlineAt = Infinity) {
    const initial = members()
    if (child && child.exitCode === null && child.signalCode === null && initial.includes(root)) {
      signalOwnedPosixProcess(root, "SIGTERM", label)
      const until = Math.min(Date.now() + gracefulMs, deadlineAt - SIGKILL_TIMEOUT_MS)
      while (Date.now() < until) {
        if (await waitForOwnedChildExit(child, Math.min(100, until - Date.now()))) break
        members()
      }
    }
    const escalate = Math.min(Date.now() + (child ? SIGKILL_TIMEOUT_MS : gracefulMs), deadlineAt - 100)
    const deadline = Math.min(deadlineAt, escalate + 1000)
    let empty = 0
    const notified = new Set<number>()
    for (;;) {
      const live = members()
      empty = live.length ? 0 : empty + 1
      if (empty >= 2) return
      if (Date.now() >= deadline) throw new Error(label + " membership unresolved after SIGKILL: " + live.join(", "))
      for (const pid of live) {
        if (Date.now() >= escalate) signalOwnedPosixProcess(pid, "SIGKILL", label)
        else if (!notified.has(pid)) {
          signalOwnedPosixProcess(pid, "SIGTERM", label)
          notified.add(pid)
        }
      }
      await delay(25)
    }
  }
  async function waitForEmpty(stopped: () => boolean) {
    let empty = 0
    while (!stopped()) {
      empty = members().length ? 0 : empty + 1
      if (empty >= 2) return
      await delay(100)
    }
  }
  return { observeLaunch, terminate, waitForEmpty }
}
