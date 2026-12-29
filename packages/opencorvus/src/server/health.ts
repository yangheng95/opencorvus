import { Installation } from "@/installation"
import { Database } from "@/storage/db"
import { samePath } from "@/project/project-identity"

export interface StartupRecoveryFailure {
  directory: string
  error: string
}

export interface StartupRecoveryHealth {
  status: "recovering" | "degraded"
  attempted: number
  initialized: number
  failures: StartupRecoveryFailure[]
}

let startupRecoveryState: StartupRecoveryHealth | undefined

export function setStartupRecoveryHealth(next: StartupRecoveryHealth | undefined): void {
  startupRecoveryState = next
    ? {
        ...next,
        failures: next.failures.map((failure) => ({ ...failure })),
      }
    : undefined
}

export function getStartupRecoveryHealth(): StartupRecoveryHealth | undefined {
  return startupRecoveryState
    ? {
        ...startupRecoveryState,
        failures: startupRecoveryState.failures.map((failure) => ({ ...failure })),
      }
    : undefined
}

export function markStartupRecoveryDirectoryConverged(directory: string): void {
  if (!startupRecoveryState || startupRecoveryState.failures.length === 0) return
  const remaining = startupRecoveryState.failures.filter(
    (failure) => !failure.directory || !samePath(failure.directory, directory),
  )
  if (remaining.length === startupRecoveryState.failures.length) return
  if (remaining.length === 0) {
    startupRecoveryState = undefined
    return
  }
  startupRecoveryState = {
    ...startupRecoveryState,
    initialized: Math.min(startupRecoveryState.attempted, startupRecoveryState.initialized + 1),
    failures: remaining,
  }
}

// The control plane stays readable even when opening the project database failed.
export async function serverHealth() {
  const { Global } = await import("@/global")
  const databaseUnavailable = Database.unavailable()
  const startupRecovery = getStartupRecoveryHealth()
  return {
    healthy: databaseUnavailable === undefined && startupRecovery?.status !== "degraded",
    version: Installation.VERSION,
    paths: {
      database: Database.Path(),
      data: Global.Path.data,
      home: Global.Path.home,
    },
    ...(databaseUnavailable ? { databaseUnavailable } : {}),
    ...(startupRecovery ? { startupRecovery } : {}),
  }
}
