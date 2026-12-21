import { Global } from "../global"
import { VERSION, isLocal } from "../installation/version"
import { installRuntimeProcessShims } from "../runtime/shims"
import type { Log } from "../util/log"

type StartupOptions = {
  profile?: string
  printLogs?: boolean
  logLevel?: Log.Level
}

export async function startRuntime(options: StartupOptions, command: string, flags: string[]) {
  if (options.profile) {
    const { resolveRuntimeProfile } = await import("../runtime/extension-host")
    process.env.OPENCORVUS_RUNTIME_PROFILE = resolveRuntimeProfile(options.profile).id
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
    Log.Default.error("fatal", {
      ...(error instanceof NamedError ? error.toObject().data : {}),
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
