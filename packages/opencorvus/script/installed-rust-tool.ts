import { spawnSync } from "node:child_process"
import { statSync } from "node:fs"
import path from "node:path"

type RustTools = { CARGO: string; RUSTC: string }

export function installedRustTools(environment: NodeJS.ProcessEnv): RustTools
export function installedRustTools(environment: NodeJS.ProcessEnv, mode: "optional"): RustTools | undefined
export function installedRustTools(environment: NodeJS.ProcessEnv, mode?: "optional") {
  const env = { ...environment, RUSTUP_AUTO_INSTALL: "0", RUSTUP_SKIP_UPDATE_CHECK: "1" }
  const CARGO = resolve("cargo", environment.CARGO, env, mode)
  if (!CARGO) return
  const RUSTC = resolve("rustc", environment.RUSTC, env, mode)
  if (RUSTC) return { CARGO, RUSTC }
}

function resolve(name: string, explicit: string | undefined, env: NodeJS.ProcessEnv, mode?: "optional") {
  if (explicit) {
    if (mode === "optional") return explicit
    if (!path.isAbsolute(explicit) || !statSync(explicit).isFile())
      throw new Error(`Configured ${name} is not an installed absolute executable: ${explicit}`)
    return explicit
  }
  const result = spawnSync("rustup", ["which", name], {
    encoding: "utf8",
    windowsHide: true,
    env,
  })
  if (mode === "optional" && result.status !== 0) return
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`rustup could not resolve installed ${name}: ${result.stderr.trim()}`)
  const resolved = result.stdout.trim()
  if (!path.isAbsolute(resolved)) throw new Error(`rustup returned a non-absolute ${name} path: ${resolved}`)
  return resolved
}
