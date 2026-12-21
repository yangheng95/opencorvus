declare const OPENCORVUS_COMPILED_BINARY: boolean | undefined

export function isCompiledBinaryRuntime(): boolean {
  return typeof OPENCORVUS_COMPILED_BINARY === "boolean" && OPENCORVUS_COMPILED_BINARY
}

// Both launchers live at the source root. Standalone builds emit secondary
// entries relative to that root and resolve import.meta.url at the launcher.
export const workerModules = {
  script: "tool/run-script-worker",
  executableLookup: "util/which-worker",
  visualComparison: "browser-preview/visual/compare-worker",
  artifactDigest: "task-artifact/digest-worker",
} as const

export function workerURL(name: keyof typeof workerModules) {
  const module = workerModules[name]
  return new URL(isCompiledBinaryRuntime() ? `./${module}.js` : `../${module}.ts`, import.meta.url)
}
