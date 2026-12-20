import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { CheckConfig } from "@/engine"
import { Filesystem } from "@/util/filesystem"
import fs from "fs/promises"
import path from "path"
import z from "zod"
import type { ProjectCheckCommand } from "./types"

export async function resolveConfig(metadata?: Record<string, unknown>) {
  return CheckConfig.parse(metadata?.checks ?? {})
}

/** Auto-enable judge check — always active at standard+ tier. */
function autoJudge(): Record<string, unknown> {
  return { judge: { enabled: true, mode: "strict" } }
}

/** Auto-enable artifact check — always active at standard+ tier. */
function autoArtifact(): Record<string, unknown> {
  return { artifact: { require_changed_files: true, require_diff: true, mode: "strict" } }
}

export function resolvedChecks(
  config: z.infer<typeof CheckConfig>,
  discovered: Awaited<ReturnType<typeof discoverChecks>>,
) {
  const next = {
    ...autoArtifact(),
    ...autoJudge(),
    ...config,
    spec_check: { enabled: true, mode: "strict", ...config.spec_check },
  }
  for (const key of ["build", "test", "lint"] as const) {
    if (config[key] === undefined && discovered[key].length > 0) {
      next[key] = discovered[key].map((item) => item.command)
    }
  }
  const named = { ...config.named }
  for (const [key, value] of Object.entries(discovered.named)) {
    named[key] = {
      label: value.label ?? checkLabel(key),
      family: value.family,
      commands: value.commands.map((item) => item.command),
      enabled: true,
      ...named[key],
    }
  }
  if (Object.keys(named).length > 0) next.named = named
  return CheckConfig.parse(next)
}

export async function discoverChecks(changedFiles?: unknown) {
  const cwd = await discoverPackageRoot(changedFiles)
  const pkgPath = path.join(cwd, "package.json")
  const json = await readPackageJson(pkgPath)
  const scripts = json?.scripts ?? {}
  const run = packageScriptRunner(json, cwd)
  const named = {
    ...(run && scripts.typecheck
      ? {
          typecheck: {
            name: "typecheck",
            label: "Type Check",
            family: "lint" as const,
            commands: run("typecheck"),
          },
        }
      : {}),
    ...(run && scripts.pycompile
      ? {
          py_compile: {
            name: "py_compile",
            label: "Python Compile",
            family: "build" as const,
            commands: run("pycompile"),
          },
        }
      : {}),
    ...(run && scripts.pytest
      ? {
          pytest: {
            name: "pytest",
            label: "Pytest",
            family: "test" as const,
            commands: run("pytest"),
          },
        }
      : {}),
  }
  return {
    build: run && scripts.build ? run("build") : [],
    test: run && scripts.test ? run("test") : [],
    lint: run && scripts.lint ? run("lint") : [],
    named,
  }
}

async function readPackageJson(
  pkgPath: string,
): Promise<{ scripts?: Record<string, string>; packageManager?: string } | undefined> {
  try {
    return JSON.parse(await fs.readFile(pkgPath, "utf8")) as {
      scripts?: Record<string, string>
      packageManager?: string
    }
  } catch (err) {
    const code = typeof err === "object" && err && "code" in err ? (err as { code?: unknown }).code : undefined
    if (code === "ENOENT") return undefined
    throw err
  }
}

function packageScriptRunner(
  pkg: { packageManager?: string } | undefined,
  cwd: string,
): ((name: string) => ProjectCheckCommand[]) | undefined {
  const manager = packageManagerName(pkg)
  if (!manager) return undefined
  if (!/^[a-z0-9._-]+$/i.test(manager)) return undefined
  return (name) => [{ command: `${manager} run ${name}`, cwd }]
}

function packageManagerName(pkg: { packageManager?: string } | undefined) {
  const raw = pkg?.packageManager?.trim()
  if (!raw) return undefined
  return raw.split("@", 1)[0]
}

function checkLabel(key: string) {
  const known = {
    build: "Build",
    test: "Unit Tests",
    lint: "Lint",
    verify_cmd: "Verify Command",
    py_compile: "Python Compile",
    pytest: "Pytest",
    typecheck: "Type Check",
  } as Record<string, string>
  if (known[key]) return known[key]
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map((item) => item[0]?.toUpperCase() + item.slice(1))
    .join(" ")
}

async function discoverPackageRoot(changedFiles?: unknown) {
  const root = Instance.directory
  const candidates = new Map<string, number>()
  const items = Array.isArray(changedFiles)
    ? changedFiles
        .filter((item): item is string => typeof item === "string" && item.length > 0)
        .filter(ProjectRuntimePaths.isSourceEnumerationAllowed)
    : []

  for (const file of items) {
    let current = path.dirname(path.resolve(root, file))
    while (Filesystem.contains(root, current)) {
      if (await Filesystem.exists(path.join(current, "package.json"))) {
        candidates.set(current, (candidates.get(current) ?? 0) + 1)
        break
      }
      const parent = path.dirname(current)
      if (parent === current) break
      current = parent
    }
  }

  if (candidates.size === 0) return root
  return [...candidates.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]![0]
}
