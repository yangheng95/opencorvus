import { statSync } from "node:fs"
import { Database } from "bun:sqlite"
import { isMissing, classifyRegistryError, assertSchema, provisionSchema } from "./website-registry-schema"
import { WebsiteRegistryMissingError, WebsiteRegistryStorageError } from "./website-registry-contract"

export class RegistryConnection {
  readonly sqlite: Database
  private closed = false

  constructor(
    readonly databasePath: string,
    readonly dataRoot: string,
    provision: boolean,
  ) {
    if (!provision) {
      try {
        if (!statSync(databasePath).isFile()) throw new WebsiteRegistryStorageError("Expected a database file")
      } catch (error) {
        if (isMissing(error)) throw new WebsiteRegistryMissingError("Website registry is missing", { cause: error })
        throw classifyRegistryError(error)
      }
    }
    let db: Database | undefined
    try {
      this.sqlite = db = new Database(databasePath, { create: provision, readwrite: true, strict: true })
      db.exec("PRAGMA busy_timeout = 5000")
      if (!provision) assertSchema(db)
      this.sqlite.exec(
        "PRAGMA encoding = 'UTF-8'; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; PRAGMA cache_size = -16384; PRAGMA journal_size_limit = 33554432;",
      )
      if (provision) {
        provisionSchema(db)
        assertSchema(db)
      }
    } catch (error) {
      db?.close()
      throw classifyRegistryError(error)
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    ;(this.sqlite as Database & { clearQueryCache(): void }).clearQueryCache()
    this.sqlite.close(false)
  }
}
