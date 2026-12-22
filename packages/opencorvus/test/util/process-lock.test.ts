/**
 * A compromised cross-process lock must fail the operation that lost it, not
 * the host process.
 *
 * `proper-lockfile` renews a held lock on a timer and calls `onCompromised`
 * when renewal falls outside the stale threshold or the lockfile disappears.
 * Its default is `(err) => { throw err }`, thrown from inside that timer — an
 * uncaught exception no caller can catch. Six call sites took the default, so
 * a suspended machine or a cleaned lock directory crashed the host over one
 * file.
 */
import { afterAll, describe, expect, test } from "bun:test"
import nativeFs from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { CROSS_PROCESS_LOCK_RETRY, ProcessLockCompromisedError, acquireProcessLock, withProcessLock } from "../../src/util/process-lock"

const roots: string[] = []

async function lockTarget(name: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `opencorvus-process-lock-${name}-`))
  roots.push(root)
  const target = path.join(root, "target.json")
  await fs.writeFile(target, "{}\n")
  return target
}

/**
 * Wait for the renewal timer to observe the removed lockfile. proper-lockfile
 * clamps `stale` to at least 2000ms and `update` to at least 1000ms, so the
 * first renewal cannot land sooner than a second no matter what is requested.
 */
const RENEWAL_INTERVAL_MS = 1_000
async function settleRenewal(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, RENEWAL_INTERVAL_MS + 500))
}

afterAll(async () => {
  for (const root of roots) await fs.rm(root, { recursive: true, force: true }).catch(() => undefined)
})

test("a missing lock parent returns the filesystem error and a repaired directory admits the retry", async () => {
  const parent = path.join(path.dirname(await lockTarget("missing-parent")), "subdir")
  const target = path.join(parent, "fact")
  const attempt = () => withProcessLock(
    target, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY, signal: AbortSignal.timeout(2_000) }, async () => "saved",
  )
  await expect(attempt()).rejects.toMatchObject({ code: "ENOENT" })
  await fs.mkdir(parent, { recursive: true })
  expect(await attempt()).toBe("saved")
})

test("cancellation during acquisition relinquishes the target to its next owner", async () => {
  const target = await lockTarget("cancel")
  const controller = new AbortController()
  const reason = new Error("retire the pending request")
  const first = acquireProcessLock(target, { realpath: false, signal: controller.signal })
  controller.abort(reason)
  await expect(first).rejects.toBe(reason)
  expect(await withProcessLock(target, { realpath: false }, async () => "next owner")).toBe("next owner")
})

if (process.platform === "win32") {
  test("a lock directory can be acquired after a transient Windows mkdir denial and reports persistent denial", async () => {
    const target = await lockTarget("mkdir")
    const denial = Object.assign(new Error("mkdir denied"), { code: "EPERM", syscall: "mkdir" })
    let denied = 1
    let attempts = 0
    const options = {
      realpath: false,
      retries: CROSS_PROCESS_LOCK_RETRY,
      fs: {
        ...nativeFs,
        mkdir(dir: string, callback: (error: NodeJS.ErrnoException | null) => void) {
          attempts++
          if (denied > 0) {
            denied--
            callback(denial)
            return
          }
          nativeFs.mkdir(dir, callback)
        },
      },
    }
    const acquire = () => withProcessLock(target, options, async () => (await fs.stat(`${target}.lock`)).isDirectory())
    expect(await acquire()).toBe(true)
    expect(attempts).toBe(2)
    attempts = 0
    denied = CROSS_PROCESS_LOCK_RETRY.windowsMkdirRetries + 1
    await expect(acquire()).rejects.toBe(denial)
    expect(attempts).toBe(1 + CROSS_PROCESS_LOCK_RETRY.windowsMkdirRetries)
    expect(await acquire()).toBe(true)
  })
}

describe("process lock compromise", () => {
  test("reports a lost lock from release instead of throwing out of the renewal timer", async () => {
    const target = await lockTarget("release")
    const release = await acquireProcessLock(target, { realpath: false, stale: 2_000, update: RENEWAL_INTERVAL_MS })

    // Removing the lockfile is what a cleaner, a crashed sibling, or a stale
    // sweep does. proper-lockfile sees ENOENT on renewal and declares the lock
    // compromised.
    await fs.rm(`${target}.lock`, { recursive: true, force: true })
    await settleRenewal()

    await expect(release()).rejects.toBeInstanceOf(ProcessLockCompromisedError)
  })

  test("names the target and keeps the underlying cause", async () => {
    const target = await lockTarget("cause")
    const release = await acquireProcessLock(target, { realpath: false, stale: 2_000, update: RENEWAL_INTERVAL_MS })
    await fs.rm(`${target}.lock`, { recursive: true, force: true })
    await settleRenewal()

    const error = await release().then(
      () => undefined,
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(ProcessLockCompromisedError)
    expect((error as ProcessLockCompromisedError).target).toBe(target)
    expect((error as ProcessLockCompromisedError).message).toContain("expected: sole ownership until release")
    expect((error as ProcessLockCompromisedError).cause).toBeDefined()
  })

  test("release is idempotent, so a caller releasing twice sees the same verdict", async () => {
    const target = await lockTarget("idempotent")
    const release = await acquireProcessLock(target, { realpath: false, stale: 2_000, update: RENEWAL_INTERVAL_MS })
    await fs.rm(`${target}.lock`, { recursive: true, force: true })
    await settleRenewal()

    await expect(release()).rejects.toBeInstanceOf(ProcessLockCompromisedError)
    await expect(release()).rejects.toBeInstanceOf(ProcessLockCompromisedError)
  })

  test("an uneventful lock releases cleanly and runs its operation once", async () => {
    const target = await lockTarget("clean")
    let runs = 0
    const result = await withProcessLock(target, { realpath: false }, async () => {
      runs += 1
      return "done"
    })
    expect(result).toBe("done")
    expect(runs).toBe(1)
    expect(await withProcessLock(target, { realpath: false }, async () => "next owner")).toBe("next owner")
  })

  test("withProcessLock surfaces a compromise rather than returning the value", async () => {
    const target = await lockTarget("scoped")
    const attempt = withProcessLock(target, { realpath: false, stale: 2_000, update: RENEWAL_INTERVAL_MS }, async () => {
      await fs.rm(`${target}.lock`, { recursive: true, force: true })
      await settleRenewal()
      return "written without exclusivity"
    })
    await expect(attempt).rejects.toBeInstanceOf(ProcessLockCompromisedError)
  })

  test("a body that throws keeps its own error and still releases", async () => {
    const target = await lockTarget("body-error")
    const failure = new Error("body failed")
    await expect(
      withProcessLock(target, { realpath: false }, async () => {
        throw failure
      }),
    ).rejects.toBe(failure)
    expect(await withProcessLock(target, { realpath: false }, async () => "next owner")).toBe("next owner")
  })
})
