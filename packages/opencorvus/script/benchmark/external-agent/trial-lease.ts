import { publishAtomic } from "./batch-artifact"
import { currentLeaseOwner, observeLeaseOwner } from "./lease-owner"
import fs from "node:fs/promises"
import path from "node:path"
import lockfile from "proper-lockfile"
import { type AutomationBenchTrialLease } from "./contract"

type ActiveLease = AutomationBenchTrialLease & ReturnType<typeof currentLeaseOwner>

export async function updateActiveLeases<T extends { active: ActiveLease[] }>(
  outputRoot: string,
  update: (active: ActiveLease[]) => T,
) {
  await fs.mkdir(outputRoot, { recursive: true })
  const statePath = path.join(outputRoot, ".automationbench-active-leases.json")
  const release = await lockfile.lock(statePath, {
    realpath: false,
    stale: 60_000,
    retries: { retries: 50, factor: 1.2, minTimeout: 20, maxTimeout: 500 },
  })
  try {
    const raw = await fs.readFile(statePath, "utf8").catch((error) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    const parsed: { schema_version: number; active: ActiveLease[] } =
      raw === undefined ? { schema_version: 1, active: [] } : JSON.parse(raw)
    if (parsed.schema_version !== 1 || !Array.isArray(parsed.active)) throw new Error("Invalid trial lease file")
    const live = parsed.active.filter((lease) => observeLeaseOwner(lease) !== "dead_or_reused")
    const next = update(live)
    await publishAtomic(statePath, JSON.stringify({ schema_version: 1, active: next.active }, null, 2) + "\n")
    return next
  } finally {
    await release()
  }
}
