import whichPkg from "which"

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (Object.hasOwn(env, name)) return env[name]
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

function isBareCommand(cmd: string): boolean {
  return !cmd.includes("/") && !cmd.includes("\\")
}

function resolveOptions(cmd: string, env?: NodeJS.ProcessEnv) {
  const source = env ?? process.env
  const path = envValue(source, "PATH")
  // npm `which` falls back to `process.env.PATH` whenever `options.path` is empty/undefined.
  // When a caller provides an explicit `env` without a non-empty PATH, a bare command must
  // not leak the ambient host PATH.
  if (env !== undefined && !path && isBareCommand(cmd)) return null
  return {
    path,
    pathExt: envValue(source, "PATHEXT") ?? (env === undefined ? undefined : envValue(process.env, "PATHEXT")),
  }
}

export function which(cmd: string, env?: NodeJS.ProcessEnv) {
  if (!cmd) return null
  const opts = resolveOptions(cmd, env)
  if (!opts) return null
  const result = whichPkg.sync(cmd, { ...opts, nothrow: true })
  return typeof result === "string" ? result : null
}

export async function whichAsync(cmd: string, env?: NodeJS.ProcessEnv): Promise<string | null> {
  if (!cmd) return null
  const opts = resolveOptions(cmd, env)
  if (!opts) return null
  try {
    return await whichPkg(cmd, opts)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}
