import { Installation } from "@/installation"
import { Database } from "@/storage/db"

// The control plane stays readable even when opening the project database failed.
export async function serverHealth() {
  const { Global } = await import("@/global")
  const databaseUnavailable = Database.unavailable()
  return {
    healthy: databaseUnavailable === undefined,
    version: Installation.VERSION,
    paths: {
      database: Database.Path(),
      data: Global.Path.data,
      home: Global.Path.home,
    },
    ...(databaseUnavailable ? { databaseUnavailable } : {}),
  }
}
