import { existsSync } from "fs"
import { createRequire } from "module"
import path from "path"
import { fileURLToPath } from "node:url"

function isBunExecutable(execPath: string): boolean {
  const base = path.basename(execPath).toLowerCase()
  return base === "bun" || base === "bun.exe"
}

function runtimePackageParent(execPath: string): string {
  const packagedPackageJson = path.join(path.dirname(execPath), "package.json")
  if (existsSync(packagedPackageJson)) {
    return packagedPackageJson
  }
  if (isBunExecutable(execPath)) {
    return fileURLToPath(import.meta.url)
  }
  throw new Error(
    `Packaged runtime is incomplete: missing ${packagedPackageJson}. ` +
      "Run the packaged runtime bundle directory or extract the release archive before starting opencorvus. " +
      "Refusing to resolve native runtime packages from parent node_modules.",
  )
}

export function runtimePackageRequire(): NodeJS.Require {
  return createRequire(runtimePackageParent(process.execPath))
}

/** A compiled importer's virtual file is outside the installed modules.
 * Resolve import-only exports from the same physical parent as require. */
export function resolveRuntimeImport(specifier: string): string {
  return import.meta.resolve(specifier, runtimePackageParent(process.execPath))
}

export function requireRuntimePackage<T>(specifier: string): T {
  return runtimePackageRequire()(specifier) as T
}
