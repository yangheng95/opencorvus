import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import { ExpertSquadIDSchema } from "./id"

export namespace ExpertSquadInstallLock {
  const leaseBrand: unique symbol = Symbol("opencorvus.expert-squad-install-lease")
  export type Lease = Readonly<{ id: string; [leaseBrand]: true }>
  const activeLeases = new WeakSet<object>()
  const localQueues = new Map<string, Promise<void>>()
  function parseLockID(id: string): string {
    const parsed = ExpertSquadIDSchema.safeParse(id)
    if (!parsed.success) throw new Error(`Expert squad install lock id is invalid: ${JSON.stringify(id)}`)
    return parsed.data
  }
  function target(id: string) {
    return path.join(Global.Path.config, "expert-squad-install-locks", parseLockID(id))
  }

  async function withInstallProcessLock<T>(id: string, run: (lease: Lease) => Promise<T>): Promise<T> {
    const lockTarget = target(id)
    await mkdir(path.dirname(lockTarget), { recursive: true })
    return withProcessLock(lockTarget, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY }, async () => {
      const lease = Object.freeze({ id, [leaseBrand]: true }) as Lease
      activeLeases.add(lease)
      try {
        return await run(lease)
      } finally {
        activeLeases.delete(lease)
      }
    })
  }

  export async function run<T>(id: string, operation: (lease: Lease) => Promise<T>): Promise<T> {
    const validID = parseLockID(id)
    const key = Filesystem.normalizePath(validID)
    const previous = localQueues.get(key) ?? Promise.resolve()
    let finish!: () => void
    const current = new Promise<void>((resolve) => {
      finish = resolve
    })
    const settledPrevious = previous.then(
      () => undefined,
      () => undefined,
    )
    const tail = settledPrevious.then(() => current)
    localQueues.set(key, tail)
    await settledPrevious
    try {
      return await withInstallProcessLock(validID, operation)
    } finally {
      finish()
      if (localQueues.get(key) === tail) localQueues.delete(key)
    }
  }

  export function assertHeld(lease: Lease, id: string) {
    if (!activeLeases.has(lease) || lease.id !== id)
      throw new Error(`Expert squad install lease does not own manifest ID ${id}`)
  }
}
