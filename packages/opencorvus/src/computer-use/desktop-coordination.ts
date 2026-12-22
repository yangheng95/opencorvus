import { randomUUID } from "node:crypto"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { withKeyedLock } from "@/util/lock"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import { WindowIdSchema, type WindowId } from "./protocol"
import type { RawWindowRecord } from "./backend"

const desktopQueue = new Map<string, Promise<unknown>>()

export function windowKey(pid: number, windowId: WindowId): string {
  return `${pid}:${WindowIdSchema.parse(windowId)}`
}

// These are ephemeral leases, never a copy of a snapshot or a user action.
// A lost cache invalidates all outstanding leases, including the first one.
export class DesktopVersions {
  constructor(private readonly file: string, private readonly versions: Record<string, string>) {}

  async observe(key: string) {
    if (this.versions[key]) return this.versions[key]
    const version = randomUUID()
    this.versions[key] = version
    await this.save()
    return version
  }

  current(key: string) {
    return this.versions[key]
  }

  async dispatch(input: { windows: RawWindowRecord[]; desktop: boolean; target?: string; closingPid?: number }) {
    // Every action retires the whole-desktop observation. A targeted
    // background action can leave other live windows alone.
    const live = new Set(input.windows.flatMap(win => win.pid ? [windowKey(win.pid, win.window_id)] : []))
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
    return withProcessLock(file, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY, signal }, async () => {
      const versions = await Filesystem.readJson<Record<string, string>>(file).catch((error) => {
        if (error.code === "ENOENT") return {}
        throw error
      })
      signal.throwIfAborted()
      return await run(new DesktopVersions(file, versions))
    })
  }, undefined, signal)
}
