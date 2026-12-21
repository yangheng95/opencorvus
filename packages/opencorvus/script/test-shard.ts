import path from "node:path"

/** Partition only the complete inventory. A targeted run keeps its caller's order. */
export function selectBackendTestFiles(cwd: string, selection: string[], shard = "1/1"): string[] {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard)
  const part = Number(match?.[1])
  const total = Number(match?.[2])
  if (!Number.isSafeInteger(total) || part > total) throw new Error("Expected --shard=<part>/<total> with 1 <= part <= total")

  const host = path.resolve(cwd, "test/isolated-test-entry.test.ts")
  if (selection.length) {
    if (total !== 1) throw new Error("Selected backend files require a single shard")
    const files = selection.map(file => path.resolve(cwd, file))
    if (files.includes(host)) throw new Error("test/isolated-test-entry.test.ts is the internal test host and cannot select itself")
    return files
  }

  const inventory = [...new Bun.Glob("test/**/*.test.ts").scanSync({ cwd })]
    .map(file => file.replaceAll("\\", "/"))
    .filter(file => path.resolve(cwd, file) !== host)
    .sort()
  return inventory.filter((_, i) => i % total === part - 1).map(file => path.resolve(cwd, file))
}
