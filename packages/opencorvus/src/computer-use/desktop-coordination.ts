import { randomUUID } from "node:crypto"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { withKeyedLock } from "@/util/lock"
import { acquireProcessLock, CROSS_PROCESS_LOCK_RETRY } from "@/util/process-lock"
import type { RawWindowRecord } from "./backend"

const desktopQueue = new Map<string, Promise<unknown>>()

export function windowKey(pid: number, windowId: number): string {
  return `${pid}:${windowId}`
}

// Existing conversations can execute on different server processes even when
// both clients use the same endpoint. Waiting must still honor a takeover.
async function lockDesktop(file: string, signal: AbortSignal) {
  const retry = CROSS_PROCESS_LOCK_RETRY
  let interval: number = retry.minTimeout
  for (;;) {
    signal.throwIfAborted()
    try {
      return await acquireProcessLock(file, { realpath: false })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED") throw error
      await delay(interval, undefined, { signal }).catch((error) => {
        signal.throwIfAborted()
        throw error
      })
      interval = Math.min(retry.maxTimeout, interval * retry.factor)
    }
  }
}

// These are ephemeral leases, never a copy of a snapshot or a user action.
// A lost cache invalidates all outstanding leases, including the first one.
class DesktopVersions {
  constructor(private readonly file: string, private readonly versions: Record<string, string>) {}

  async observe(key: string) {
    if (this.versions[key]) return this.versions[key]
    const version = randomUUID()
    this.versions[key] = version
    await this.save()
    return version
  }

  current(key: string, version: string) {
    return this.versions[key] === version
  }

  async dispatch(input: { windows: RawWindowRecord[]; desktop: boolean; target?: string; closingPid?: number }) {
    // Every action retires the whole-desktop observation. A targeted
    // background action can leave other live windows alone.
    const live = new Set(input.windows.map((win) => windowKey(win.pid, win.window_id)))
    for (const key of Object.keys(this.versions)) {
      const closing = input.closingPid !== undefined && key.startsWith(`${input.closingPid}:`)
      if (input.desktop || !live.has(key) || closing) delete this.versions[key]
    }
    // Rotate before dispatch, including uncertain outcomes. Only a successful
    // readback or a fresh observation may bind this version to a session.
    if (input.target && this.versions[input.target]) this.versions[input.target] = randomUUID()
    await this.save()
  }

  private save() {
    return Filesystem.writeAtomic(this.file, JSON.stringify(this.versions), 0o600)
  }
}

export function withPhysicalDesktop<T>(signal: AbortSignal, run: (versions: DesktopVersions) => Promise<T>): Promise<T> {
  const file = path.join(Global.Path.cache, "computer-observations.json")
  return withKeyedLock(desktopQueue, file, async () => {
    await mkdir(path.dirname(file), { recursive: true })
    const release = await lockDesktop(file, signal)
    try {
      const versions = await Filesystem.readJson<Record<string, string>>(file).catch((error) => {
        if (error.code === "ENOENT") return {}
        throw error
      })
      signal.throwIfAborted()
      return await run(new DesktopVersions(file, versions))
    } finally {
      await release()
    }
  }, undefined, signal)
}
