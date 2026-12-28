import { Global } from "../global"
import { commands } from "./command-info"
import { VERSION, isLocal } from "../installation/version"
import { installRuntimeProcessShims } from "../runtime/shims"
import type { Log } from "../util/log"

type StartupOptions = Record<string, unknown> & {
  profile?: string
  printLogs?: boolean
  logLevel?: Log.Level
}

export async function startRuntime(options: StartupOptions, command: string, flags: string[]) {
  if (options.profile) {
    const { resolveRuntimeProfile } = await import("../runtime/extension-host")
    process.env.OPENCORVUS_RUNTIME_PROFILE = resolveRuntimeProfile(options.profile).id
  }
  if (command === commands.mcp.command) {
    const { isAttachedMcpList } = await import("./cmd/mcp")
    if (isAttachedMcpList(options)) {
      installRuntimeProcessShims()
      return
    }
  }
  // Only a validated command may initialize directories and refresh caches.
  await Global.bootstrap()
  installRuntimeProcessShims()
  const { Log } = await import("../util/log")
  await Log.init({ print: options.printLogs === true, dev: isLocal(), level: options.logLevel })
  const { installProcessErrorLogging } = await import("../util/process-error-logging")
  installProcessErrorLogging()
  Log.Default.info("opencorvus", { version: VERSION, command, flags })

  return async (error: unknown) => {
    const { errorDiagnostic } = await import("../util/error-diagnostics")
    const { NamedError } = await import("@opencorvus-ai/util/error")
    const namedData = error instanceof NamedError ? error.toObject().data : undefined
    Log.Default.error("fatal", {
      ...(namedData && typeof namedData === "object" && !Array.isArray(namedData)
        ? (namedData as Record<string, unknown>)
        : namedData !== undefined
          ? { data: namedData }
          : {}),
      ...(error instanceof Error ? errorDiagnostic(error) : {}),
      ...(error instanceof ResolveMessage && {
        code: error.code,
        specifier: error.specifier,
        referrer: error.referrer,
        position: error.position,
        importKind: error.importKind,
      }),
    })
    return Log.file()
  }
}
