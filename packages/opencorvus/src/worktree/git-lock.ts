import fs from "fs/promises"
import { lstatSync, readFileSync } from "node:fs"
import os from "node:os"
import { randomUUID } from "node:crypto"
import path from "node:path"
import lockfile from "proper-lockfile"
import { Filesystem } from "@/util/filesystem"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { AsyncLocalStorage } from "node:async_hooks"
import { waitForRuntimeSettlementIdle } from "@/runtime/execution-settlement"

const STALE_MILLISECONDS = 30_000
const UPDATE_MILLISECONDS = 1_000
const WAIT_MILLISECONDS = 120_000
const RETRY_MILLISECONDS = 200

type ProjectGitLockOwner = {
  token: string
  pid: number
  hostname: string
  acquiredAt: number
  projectID: string
}

function isOwner(value: unknown): value is ProjectGitLockOwner {
  if (!value || typeof value !== "object") return false
  const owner = value as Partial<ProjectGitLockOwner>
  return (
    typeof owner.token === "string" &&
    owner.token.length > 0 &&
    typeof owner.pid === "number" &&
    Number.isInteger(owner.pid) &&
    owner.pid > 0 &&
    typeof owner.hostname === "string" &&
    owner.hostname.length > 0 &&
    typeof owner.acquiredAt === "number" &&
    Number.isFinite(owner.acquiredAt) &&
    typeof owner.projectID === "string" &&
    owner.projectID.length > 0
  )
}

export namespace ProjectGitLock {
  export class SettlementInactivityError extends Error {
    override readonly name = "ProjectGitLockSettlementInactivityError"

    constructor(
      public readonly activeLeaseCount: number,
      public readonly inactivityTimeoutMilliseconds: number,
    ) {
      super(
        `Project Git lock settlement made no progress for ${inactivityTimeoutMilliseconds}ms; ` +
          `${activeLeaseCount} lease lifecycle(s) remain`,
      )
    }
  }
  export type Lease = {
    owner: ProjectGitLockOwner
    lockPath: string
    readonly signal: AbortSignal
    assertOwned(): void
    release(): Promise<void>
  }

  const leaseContext = new AsyncLocalStorage<Lease>()
  export function currentSignal(): AbortSignal | undefined {
    return leaseContext.getStore()?.signal
  }

  /** Mutation helpers must run inside the same admitted Project lease, including nested calls. */
  export function requireOwned(): Lease {
    const lease = leaseContext.getStore()
    if (!lease) throw new Error("Project Git mutation requires a live lease")
    lease.assertOwned()
    return lease
  }

  const activeLeaseLifecycles = new Set<Promise<void>>()
  let settlementGate: symbol | undefined

  export type SettlementGate = Disposable & { waitForIdle(inactivityTimeoutMilliseconds?: number): Promise<void> }

  export function acquireSettlementGate(): SettlementGate {
    if (settlementGate) throw new Error("Project Git lock settlement is already in progress")
    const token = Symbol("project-git-lock-settlement")
    settlementGate = token
    return {
      async waitForIdle(inactivityTimeoutMilliseconds) {
        if (inactivityTimeoutMilliseconds === undefined) {
          while (activeLeaseLifecycles.size > 0) await Promise.allSettled([...activeLeaseLifecycles])
          return
        }
        await waitForRuntimeSettlementIdle({
          snapshot: () =>
            [...activeLeaseLifecycles].map((settled, index) => ({ label: `project-git-lock:${index}`, settled })),
          inactivityTimeoutMilliseconds,
          inactivityError: (labels) => new SettlementInactivityError(labels.length, inactivityTimeoutMilliseconds),
        })
      },
      [Symbol.dispose]() {
        if (settlementGate === token) settlementGate = undefined
      },
    }
  }

  export async function withLease<T>(
    input: { projectID: string; primaryWorktreeDir: string },
    fn: (lease: Lease) => Promise<T>,
  ): Promise<T> {
    const inherited = leaseContext.getStore()
    if (inherited) {
      const requestedLockPath = path.resolve(ProjectRuntimePaths.projectGitLock(input.primaryWorktreeDir))
      if (
        inherited.owner.projectID !== input.projectID ||
        Filesystem.normalizeForCompare(inherited.lockPath) !== Filesystem.normalizeForCompare(requestedLockPath)
      ) {
        throw new Error(
          `Cannot reuse project Git lock ${inherited.lockPath} for ${requestedLockPath}; nested lock authority differs`,
        )
      }
      inherited.assertOwned()
      const result = await fn(inherited)
      inherited.assertOwned()
      return result
    }
    if (settlementGate) throw new Error("Cannot start a project Git lock lifecycle during runtime settlement")
    let finishLifecycle!: () => void
    const lifecycle = new Promise<void>((resolve) => (finishLifecycle = resolve))
    activeLeaseLifecycles.add(lifecycle)
    try {
      const lockPath = ProjectRuntimePaths.projectGitLock(input.primaryWorktreeDir)
      let lease: Lease
      try {
        lease = await acquire(lockPath, input.projectID)
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error ? (error as NodeJS.ErrnoException).code : undefined
        if (code === "ELOCKED") {
          const owner = await readOwner(lockPath)
          throw new Error(`Timed out waiting for project git lock ${lockPath} held by pid ${owner?.pid ?? "unknown"}`)
        }
        throw error
      }
      let result: T | undefined
      let hasOperationError = false
      let operationError: unknown
      try {
        lease.assertOwned()
        result = await leaseContext.run(lease, () => fn(lease))
        lease.assertOwned()
      } catch (error) {
        hasOperationError = true
        operationError = error
      }
      try {
        await lease.release()
      } catch (releaseError) {
        if (hasOperationError) {
          throw new AggregateError([operationError, releaseError], "Project Git operation and lock release both failed")
        }
        throw releaseError
      }
      if (hasOperationError) throw operationError
      return result as T
    } finally {
      finishLifecycle()
      activeLeaseLifecycles.delete(lifecycle)
    }
  }

  /** Wait for every outer acquire/operate/release lifecycle in this process. */
  export async function waitForIdle(): Promise<void> {
    while (activeLeaseLifecycles.size > 0) await Promise.allSettled([...activeLeaseLifecycles])
  }

  export async function readOwner(target: string): Promise<ProjectGitLockOwner | undefined> {
    return fs
      .readFile(target, "utf8")
      .then((raw) => JSON.parse(raw) as unknown)
      .then((value) => (isOwner(value) ? value : undefined))
      .catch(() => undefined)
  }

  export async function acquire(target: string, projectID: string): Promise<Lease> {
    if (settlementGate) throw new Error("Cannot acquire a project Git lock during runtime settlement")
    await fs.mkdir(path.dirname(target), { recursive: true })
    const controller = new AbortController()
    const compromise = (cause: unknown) =>
      controller.abort(new Error(`Project Git lock ${target} was compromised`, { cause }))
    const releaseOwnership = await lockfile.lock(target, {
      realpath: false,
      stale: STALE_MILLISECONDS,
      update: UPDATE_MILLISECONDS,
      retries: {
        retries: Math.ceil(WAIT_MILLISECONDS / RETRY_MILLISECONDS),
        factor: 1,
        minTimeout: RETRY_MILLISECONDS,
        maxTimeout: RETRY_MILLISECONDS,
        randomize: false,
      },
      onCompromised(error) {
        compromise(error)
      },
    })
    const owner: ProjectGitLockOwner = {
      token: randomUUID(),
      pid: process.pid,
      hostname: os.hostname(),
      acquiredAt: Date.now(),
      projectID,
    }
    const observeLock = () => lstatSync(`${target}.lock`, { bigint: true })
    let acquired: ReturnType<typeof observeLock>
    try {
      acquired = observeLock()
      await Filesystem.writeAtomic(target, `${JSON.stringify(owner, null, 2)}\n`, 0o600)
    } catch (error) {
      await releaseOwnership().catch((releaseError) => {
        throw new AggregateError([error, releaseError], `Failed to publish and release project Git lock ${target}`)
      })
      throw error
    }

    function sameLockDirectory() {
      const current = observeLock()
      return (
        current.isDirectory() &&
        current.dev === acquired.dev &&
        current.ino === acquired.ino &&
        current.birthtimeNs === acquired.birthtimeNs
      )
    }

    let releasePromise: Promise<void> | undefined
    return {
      owner,
      lockPath: target,
      signal: controller.signal,
      assertOwned() {
        controller.signal.throwIfAborted()
        try {
          const metadata: unknown = JSON.parse(readFileSync(target, "utf8"))
          if (!sameLockDirectory() || !isOwner(metadata) || metadata.token !== owner.token)
            throw new Error("Project Git lease identity changed")
        } catch (error) {
          compromise(error)
          controller.signal.throwIfAborted()
        }
      },
      release() {
        releasePromise ??= (async () => {
          controller.abort(new Error(`Project Git lock ${target} was released`))
          const errors: unknown[] = []
          const current = await readOwner(target)
          if (!sameLockDirectory()) throw new Error(`Project Git lock ${target} was replaced before release`)
          if (current?.token === owner.token) {
            await fs.rm(target, { force: true }).catch((error) => errors.push(error))
          } else {
            errors.push(
              new Error(
                `Project Git lock ${target} owner changed before release: expected ${owner.token}, received ${current?.token ?? "missing"}`,
              ),
            )
          }
          await releaseOwnership().catch((error) => errors.push(error))
          if (errors.length === 1) throw errors[0]
          if (errors.length > 1) throw new AggregateError(errors, `Failed to release project Git lock ${target}`)
        })()
        return releasePromise
      },
    }
  }
}
