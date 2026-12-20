import { type SQLiteBunDatabase } from "drizzle-orm/bun-sqlite"
import { type SQLiteTransaction } from "drizzle-orm/sqlite-core"
import { ApplicationSchema } from "./schema"

type Schema = typeof ApplicationSchema
export type Transaction = SQLiteTransaction<"sync", void, Schema>

type Client = SQLiteBunDatabase<Schema>
export type TxOrDb = Transaction | Client
