import { SCHEMA_DDL } from "../../src/storage/ddl"
import { DATABASE_MIGRATIONS } from "../../src/storage/migrations"
import { DATABASE_APPLICATION_ID, validateMigrationRegistry } from "../../src/storage/schema-migration"

export function checkDatabaseMigrations() {
  const version = validateMigrationRegistry(DATABASE_MIGRATIONS, SCHEMA_DDL)
  console.log(
    `database-migrations check ok — OCV2 (0x${DATABASE_APPLICATION_ID.toString(16)}) target version ${version}, in-memory SQLite replay matches SCHEMA_DDL`,
  )
}

if (import.meta.main) checkDatabaseMigrations()
