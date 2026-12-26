import path from "path"

type PackageJson = {
  workspaces?: { catalog?: Record<string, string> }
  dependencies?: Record<string, string>
  patchedDependencies?: Record<string, string>
}

const runtimeMajors = new Map([
  ["ai", 7],
  ["@ai-sdk/provider", 4],
  ["@ai-sdk/provider-utils", 5],
  ["@openrouter/ai-sdk-provider", 3],
])

// venice-ai-sdk-provider@2.0.2 declares ai ^6.0.90 as a peer. This exception
// belongs only to that peer's lock slot, never to the host or another provider.
const nestedMajors = new Map([["venice-ai-sdk-provider/ai", 6]])

export function inspectAiRuntimeLock(source: string) {
  const lock = Bun.JSONC.parse(source) as { packages?: Record<string, unknown> }
  const issues: string[] = []
  const topLevel = new Map<string, string>()
  const nested = new Map<string, string>()
  for (const [slot, entry] of Object.entries(lock.packages ?? {})) {
    const resolution: unknown = Array.isArray(entry) ? entry[0] : undefined
    if (typeof resolution !== "string") continue
    const separator = resolution.lastIndexOf("@")
    const name = resolution.slice(0, separator)
    const required = runtimeMajors.get(name)
    if (required === undefined) continue
    const version = resolution.slice(separator + 1)
    if (slot === name) topLevel.set(name, version)
    else nested.set(slot, resolution)
    const expected = slot.endsWith(`/${name}`) ? (nestedMajors.get(slot) ?? required) : required
    if (major(version) !== expected) {
      issues.push(`bun.lock packages[${slot}] resolves ${resolution}, expected ${name} major ${expected}`)
    }
  }
  for (const name of runtimeMajors.keys()) {
    if (!topLevel.has(name)) issues.push(`bun.lock must resolve ${name} at the top level`)
  }
  return { issues, topLevel, nested }
}

async function main() {
  const root = path.resolve(import.meta.dir, "..")
  const rootPackage = await readPackage(path.join(root, "package.json"))
  const opencorvusPackage = await readPackage(path.join(root, "packages", "opencorvus", "package.json"))
  const { issues, topLevel, nested } = inspectAiRuntimeLock(await Bun.file(path.join(root, "bun.lock")).text())

  const catalogAI = rootPackage.workspaces?.catalog?.ai
  if (!catalogAI) {
    issues.push("root workspace catalog must own the ai version")
  } else if (major(catalogAI) !== runtimeMajors.get("ai")) {
    issues.push(`root workspace catalog ai must stay on major 7 for this runtime, got ${catalogAI}`)
  }

  if (opencorvusPackage.dependencies?.ai !== "catalog:") {
    issues.push(
      `packages/opencorvus must use ai from catalog:, got ${opencorvusPackage.dependencies?.ai ?? "<missing>"}`,
    )
  }

  const openRouterVersion = opencorvusPackage.dependencies?.["@openrouter/ai-sdk-provider"]
  if (!openRouterVersion) {
    issues.push("packages/opencorvus must declare @openrouter/ai-sdk-provider")
  } else if (major(openRouterVersion) !== runtimeMajors.get("@openrouter/ai-sdk-provider")) {
    issues.push(`@openrouter/ai-sdk-provider must stay on major 3 while the runtime is ai v7, got ${openRouterVersion}`)
  }

  const openRouterPatch = Object.keys(rootPackage.patchedDependencies ?? {}).find((item) =>
    item.startsWith("@openrouter/ai-sdk-provider@"),
  )
  if (openRouterVersion && openRouterPatch && openRouterPatch !== `@openrouter/ai-sdk-provider@${openRouterVersion}`) {
    issues.push(
      `patched @openrouter/ai-sdk-provider must match package dependency ${openRouterVersion}, got ${
        openRouterPatch ?? "<missing>"
      }`,
    )
  }

  if (topLevel.get("@openrouter/ai-sdk-provider") !== openRouterVersion) {
    issues.push("bun.lock must resolve @openrouter/ai-sdk-provider to its declared ai v7-compatible package")
  }

  if (issues.length > 0) {
    console.error("AI runtime dependency check failed:")
    for (const issue of issues) console.error(`- ${issue}`)
    process.exit(1)
  }

  const aligned = [...topLevel].map(([name, version]) => `${name} v${major(version)}`).join(", ")
  console.log(`ai runtime check passed (${aligned})`)
  for (const [slot, resolution] of nested) console.log(`  nested ${slot}: ${resolution}`)
}

async function readPackage(file: string): Promise<PackageJson> {
  return JSON.parse(await Bun.file(file).text()) as PackageJson
}

function major(version: string): number {
  const match = version.match(/^(\d+)/)
  return match ? Number(match[1]) : Number.NaN
}

if (import.meta.main) await main()
