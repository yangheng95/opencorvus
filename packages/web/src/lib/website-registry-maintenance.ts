import path from "node:path"
import { mkdir, open, rm, stat } from "node:fs/promises"
import { isMissing, quoteLiteral } from "./website-registry-schema"
import { RegistryConnection } from "./website-registry-connection"
import { assertViewSummary } from "./website-registry-views"
import { readiness } from "./website-registry-integrity"
import { WebsiteRegistryIntegrityError } from "./website-registry-contract"

export async function prepareForAtomicSwap(ctx: RegistryConnection) {
  const checkpoint = ctx.sqlite
    .query<{ busy: number; log: number; checkpointed: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)")
    .get()
  if (!checkpoint) throw new WebsiteRegistryIntegrityError("Website Registry checkpoint reported no result")
  if (checkpoint.busy !== 0 || checkpoint.log !== 0) {
    throw new WebsiteRegistryIntegrityError(
      `Website Registry checkpoint did not truncate the write-ahead log (busy=${checkpoint.busy}, log=${checkpoint.log}, checkpointed=${checkpoint.checkpointed})`,
    )
  }
  ctx.close()
  // Windows requires a writable handle to flush the checkpointed database.
  const database = await open(ctx.databasePath, "r+")
  try {
    await database.sync()
  } finally {
    await database.close()
  }

  const remaining: string[] = []
  for (const suffix of ["-wal", "-shm"] as const) {
    const sidecar = `${ctx.databasePath}${suffix}`
    const info = await stat(sidecar).catch((error) => {
      if (isMissing(error)) return null
      throw error
    })
    if (!info) continue
    if (suffix === "-wal" && info.size > 0) {
      throw new WebsiteRegistryIntegrityError(
        `Website Registry write-ahead log still holds ${info.size} bytes after a truncating checkpoint`,
      )
    }
    remaining.push(sidecar)
  }
  if (remaining.length === 0) return

  // Bun holds the SQLite handle until it is collected, so the files can still be locked here even
  // though the connection is closed — this method's own caller already collects before it cleans
  // up on the failure path, for the same reason. Release first, then retry the unlink.
  Bun.gc(true)
  await Bun.sleep(100)
  for (const sidecar of remaining) await rm(sidecar, { force: true, maxRetries: 10, retryDelay: 100 })
}

export async function backup(ctx: RegistryConnection, target: string) {
  await mkdir(path.dirname(target), { recursive: true })
  assertViewSummary(ctx)
  const checkpoint = ctx.sqlite
    .query<{ busy: number; log: number; checkpointed: number }, []>("PRAGMA wal_checkpoint(FULL)")
    .get()
  if (!checkpoint || checkpoint.busy !== 0 || checkpoint.log < 0 || checkpoint.log !== checkpoint.checkpointed)
    throw new WebsiteRegistryIntegrityError("Website registry backup checkpoint incomplete")
  ctx.sqlite.exec(`VACUUM INTO ${quoteLiteral(path.resolve(target))}`)
  const snapshot = new RegistryConnection(target, ctx.dataRoot, false)
  try {
    await readiness(snapshot)
  } finally {
    snapshot.close()
  }
  return target
}
