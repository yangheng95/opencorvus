import { windowsSupervisorBuildDirectory } from "../src/util/windows-supervisor-build"
import path from "node:path"

export function expectedTestProcessSupervisor(): string | undefined {
  if (process.platform !== "win32") return undefined
  const nativeRoot = path.resolve(import.meta.dir, "../native/process-supervisor")
  return path.join(
    windowsSupervisorBuildDirectory(path.join(nativeRoot, "Cargo.toml")),
    "published",
    "opencorvus-process-supervisor.exe",
  )
}
