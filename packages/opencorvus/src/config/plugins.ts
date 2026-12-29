import { pluginFileKind, readPluginManifest } from "@/plugin/host/contracts"
import { PackageInstallReceipt } from "@/bun/install-receipt"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import path from "path"
import { fileURLToPath, pathToFileURL } from "url"
import z from "zod"
import { unique } from "remeda"
import fs from "fs/promises"
import { isBunExecutable } from "@opencorvus-ai/util/node-runtime"
import { BunProc } from "@/bun"
import { ConfigMarkdown } from "./markdown"
import { constants, existsSync } from "fs"
import { Glob } from "../util/glob"
import { proxied } from "@/util/proxied"
import { Filesystem } from "@/util/filesystem"
import { Lock } from "@/util/lock"
import { installTargetVersion, PLUGIN_DEPENDENCY, log } from "./core"
import { Info, isRecord, McpLocal, Command, InvalidError } from "./schema"
import { ConfigPaths } from "./paths"

async function withDependencyInstallOwner<T>(dir: string, fn: (ownedDirectory: string) => Promise<T>): Promise<T> {
  const ownedDirectory = Filesystem.resolve(dir)
  const key = `config-dependency-install:${Filesystem.normalizePath(ownedDirectory)}`
  await fs.mkdir(ownedDirectory, { recursive: true })
  // Dependency installation has no fixed wall-clock bound: registry access,
  // extraction and lifecycle scripts may all make legitimate progress for
  // longer than the generic keyed mutex's 30-second queue. Join the current
  // directory owner without inventing a shorter admission timeout, then use
  // the same retrying process lock as the other shared installation owners.
  using _directoryOwner = await Lock.write(key)
  return await withProcessLock(ownedDirectory, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY }, () =>
    fn(ownedDirectory),
  )
}

export async function installDependencies(dir: string) {
  return withDependencyInstallOwner(dir, async (dir) => {
    // A second project Instance may have completed the shared installation
    // while this owner waited. Re-check under both the process-local and
    // cross-process directory owner before changing canonical files.
    if (!(await needsInstallOwned(dir))) return
    const pkg = path.join(dir, "package.json")
    const gitignore = path.join(dir, ".gitignore")
    const targetVersion = installTargetVersion()
    const packageSchema = z.object({ dependencies: z.record(z.string(), z.string()).optional() }).passthrough()
    const previousPackage = await Filesystem.readText(pkg).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    const json = previousPackage === undefined ? { dependencies: {} } : packageSchema.parse(JSON.parse(previousPackage))
    json.dependencies = {
      ...json.dependencies,
      "@opencorvus-ai/plugin": targetVersion,
    }

    // Open the target generation before any canonical mutation. This
    // retires a historical target receipt first, so a crash can never pair
    // that receipt with bytes from this attempt and report them Ready.
    const installOccurrenceID = await PackageInstallReceipt.begin({
      root: dir,
      package: PLUGIN_DEPENDENCY,
      requestedVersion: targetVersion,
    })

    try {
      // Once the occurrence is open, advance the selector to the desired
      // generation and never roll it back independently of the physical
      // tree. A failed `bun install` may already have rewritten node_modules;
      // retaining the target selector beside a rolled-back/unsettled target
      // receipt makes the next owner reinstall. Restoring an old selector
      // would let its historical committed receipt bless that partial tree.
      await Filesystem.writeAtomic(pkg, JSON.stringify(json, null, 2))
      await Filesystem.writeAtomicIfAbsent(
        gitignore,
        ["node_modules", "package.json", "bun.lock", ".gitignore"].join("\n"),
      )
      // Install any additional dependencies defined in package.json so
      // local plugins can use their declared external packages.
      await BunProc.run(
        [
          "install",
          // TODO: get rid of this case (see: https://github.com/oven-sh/bun/issues/19936)
          ...(proxied() || process.env.CI ? ["--no-cache"] : []),
        ],
        { cwd: dir },
      )
      // Readiness is published only after the resolved tree verifies, so a
      // killed install can never be read back as an installed one.
      const installedVersion = z
        .object({ version: z.string().min(1) })
        .passthrough()
        .parse(await Filesystem.readJson(path.join(dir, "node_modules", PLUGIN_DEPENDENCY, "package.json"))).version
      await PackageInstallReceipt.verifyAndPublish({
        occurrenceID: installOccurrenceID,
        root: dir,
        package: PLUGIN_DEPENDENCY,
        requestedVersion: targetVersion,
        resolvedVersion: installedVersion,
        moduleDirectory: path.join(dir, "node_modules", PLUGIN_DEPENDENCY),
        // `bun install` installed everything this config declares, so the
        // receipt has to certify all of it: a tree whose user-declared
        // extra dependency never completed must not read as installed.
        additionalDependencies: Object.keys(json.dependencies ?? {}),
      })
    } catch (cause) {
      await PackageInstallReceipt.rollback(
        installOccurrenceID,
        cause instanceof Error ? cause.message : String(cause),
      ).catch(() => undefined)
      throw cause
    }
  })
}

async function isWritable(dir: string) {
  try {
    await fs.access(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

async function needsInstallOwned(dir: string) {
  const nodeModules = path.join(dir, "node_modules")
  const pkg = path.join(dir, "package.json")
  const pkgExists = await Filesystem.exists(pkg)
  // Physical existence is not readiness. A killed `bun install` leaves a
  // node_modules tree and a package.json naming the right version behind,
  // and reading those as proof made every later load use an incomplete tree
  // forever. The completeness receipt for this exact tree and revision is
  // the authority, exactly as it is for the shared registry cache.
  let required = !existsSync(nodeModules) || !pkgExists
  if (!required) {
    const parsed = z
      .object({ dependencies: z.record(z.string(), z.string()).optional() })
      .passthrough()
      .parse(await Filesystem.readJson(pkg))
    const depVersion = parsed.dependencies?.["@opencorvus-ai/plugin"]
    if (!depVersion) required = true
    else {
      // The spec the install writes is the spec this compares against — one
      // spelling of the channel's target, so the receipt key and the manifest
      // entry cannot drift apart. The local channel's spec is a wildcard, and
      // every version satisfies a wildcard, so asking the registry whether it
      // was outdated was a network round trip whose only possible answer was
      // the one this comparison already gives.
      required = depVersion !== installTargetVersion()
    }
    if (!required) {
      const published = await PackageInstallReceipt.isPublished({
        root: dir,
        package: PLUGIN_DEPENDENCY,
        version: depVersion!,
      })
      if (!published) {
        log.info("config dependency tree has no completeness receipt, reinstalling", { dir, depVersion })
        required = true
      }
    }
  }
  if (!required) return false
  if (!(await isWritable(dir))) {
    throw new Error(`Config dependency installation is required but the directory is not writable: ${dir}`)
  }
  return true
}

export async function needsInstall(dir: string) {
  return withDependencyInstallOwner(dir, needsInstallOwned)
}

function rel(item: string, patterns: string[]) {
  const normalizedItem = item.replaceAll("\\", "/")
  for (const pattern of patterns) {
    const index = normalizedItem.indexOf(pattern)
    if (index === -1) continue
    return normalizedItem.slice(index + pattern.length)
  }
}

function trim(file: string) {
  const ext = path.extname(file)
  return ext.length ? file.slice(0, -ext.length) : file
}

export const legacyBuiltinKinds = ["browser", "computer"] as const

export const conversationAgents = ["chat", "work"] as const

function legacyBuiltinCommand(kind: (typeof legacyBuiltinKinds)[number], command: string[]): boolean {
  const [executable, argument, target] = command
  if (!executable || !argument) return false
  const bun = isBunExecutable(executable)
  if (command.length === 2 && kind === "computer" && bun) {
    return path.win32.isAbsolute(argument) && argument.replaceAll("\\", "/").endsWith("/src/mcp/computer/stdio.ts")
  }
  if (command.length !== 3 || argument !== "mcp" || target !== kind) return false
  const name = path.win32.basename(executable).toLowerCase()
  return name === "opencorvus" || name === "opencorvus.exe" || (kind === "browser" && bun)
}

export function migrateLegacyBuiltinMcp(value: Record<string, unknown>, base: Info): Record<string, unknown> {
  const mcp = value.mcp
  if (!isRecord(mcp)) return value
  let nextMcp: Record<string, unknown> | undefined
  const next = { ...value }
  for (const kind of legacyBuiltinKinds) {
    const entry = mcp[kind]
    if (!isRecord(entry)) continue
    // A project can disable an inherited external server with the same shorthand.
    const disabled = entry.enabled === false && Object.keys(entry).length === 1 && !base.mcp?.[kind]
    if (!disabled) {
      const local = McpLocal.safeParse(entry)
      if (!local.success || !legacyBuiltinCommand(kind, local.data.command)) continue
    }
    nextMcp ??= { ...mcp }
    delete nextMcp[kind]
    const native = value[kind]
    if (native === undefined || isRecord(native)) next[kind] = { enabled: entry.enabled !== false, ...native }
  }
  return nextMcp ? { ...next, mcp: nextMcp } : value
}

export type CommandLoadDiagnostic = {
  name: string
  file: string
  message: string
}

export async function loadCommandInventory(dir: string): Promise<{
  commands: Record<string, Command>
  diagnostics: Record<string, CommandLoadDiagnostic>
}> {
  const commands: Record<string, Command> = {}
  const diagnostics: Record<string, CommandLoadDiagnostic> = {}
  const scanned = (
    await Glob.scan("{command,commands}/**/*.md", {
      cwd: dir,
      absolute: true,
      dot: true,
      symlink: true,
    })
  ).toSorted((left, right) => left.localeCompare(right))

  const patterns = ["/.opencorvus/command/", "/.opencorvus/commands/", "/command/", "/commands/"]
  const grouped = new Map<string, string[]>()
  for (const item of scanned) {
    const file = rel(item, patterns) ?? path.basename(item)
    const name = trim(file)
    const entries = grouped.get(name) ?? []
    entries.push(item)
    grouped.set(name, entries)
  }

  for (const [name, items] of grouped) {
    if (items.length > 1) {
      log.warn("excluding duplicate command definitions in the same config directory", {
        dir,
        name,
        files: items,
      })
      diagnostics[name] = {
        name,
        file: items[0]!,
        message: `Duplicate command definitions in the same config directory: ${items.join(", ")}`,
      }
      continue
    }
    const item = items[0]!
    try {
      const md = await ConfigMarkdown.parse(item)
      const template = md.content.trim()
      if (!template) {
        log.warn("skipping empty command template", { dir, name, file: item })
        diagnostics[name] = {
          name,
          file: item,
          message: "Command template is empty",
        }
        continue
      }
      const parsed = Command.safeParse({ ...md.data, template })
      if (!parsed.success) {
        log.warn("quarantining invalid command definition", {
          dir,
          name,
          file: item,
          issues: parsed.error.issues,
        })
        diagnostics[name] = {
          name,
          file: item,
          message: parsed.error.issues.map((issue) => issue.message).join("; ") || "Invalid command schema",
        }
        continue
      }
      commands[name] = parsed.data
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log.warn("quarantining malformed command file", {
        dir,
        name,
        file: item,
        error: message,
      })
      diagnostics[name] = {
        name,
        file: item,
        message,
      }
    }
  }
  return { commands, diagnostics }
}

export async function loadCommand(dir: string) {
  return (await loadCommandInventory(dir)).commands
}

function packagedPluginRoots() {
  const explicit = (process.env.OPENCORVUS_PACKAGED_PLUGIN_DIR ?? "")
    .split(path.delimiter)
    .map((item) => item.trim())
    .filter(Boolean)
  return unique([...explicit, path.dirname(process.execPath)])
}

export async function loadPackagedPlugins() {
  const plugins: string[] = []
  for (const dir of packagedPluginRoots()) {
    plugins.push(...(await loadPlugin(dir)))
  }
  return plugins
}

export async function loadPlugin(dir: string) {
  const plugins: string[] = []

  for (const item of await Glob.scan("{plugin,plugins}/**/*.{ts,js,[jJ][sS][oO][nN],[jJ][sS][oO][nN][cC]}", {
    cwd: dir,
    absolute: true,
    dot: true,
    symlink: true,
  })) {
    plugins.push(pathToFileURL(item).href)
  }
  return plugins
}

function modulePath(specifier: string): string {
  return Filesystem.normalizeForCompare(fileURLToPath(specifier))
}

/**
 * Extracts a display name from a plugin specifier.
 * - File manifests are identified by the declared service. Modules use the filename stem.
 * - For npm packages: extracts package name without version
 *
 * @example
 * getPluginName("file:///path/to/plugin/foo.js") // "foo"
 * getPluginName("oh-my-opencorvus@2.4.3") // "oh-my-opencorvus"
 * getPluginName("@scope/pkg@1.0.0") // "@scope/pkg"
 */
function readConfiguredPluginManifest(plugin: string) {
  const manifestPath = plugin.startsWith("file://") ? fileURLToPath(plugin) : plugin
  try {
    return readPluginManifest(plugin)
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new InvalidError(
        {
          path: manifestPath,
          issues: error.issues,
          message: `Invalid plugin manifest ${manifestPath}`,
        },
        { cause: error },
      )
    }
    if (error instanceof SyntaxError) {
      throw new ConfigPaths.JsonError(
        {
          path: manifestPath,
          message: error.message,
        },
        { cause: error },
      )
    }
    if (error instanceof Error) {
      throw new ConfigPaths.ReadError(
        {
          path: manifestPath,
          message: error.message,
        },
        { cause: error },
      )
    }
    throw error
  }
}

export function getPluginName(plugin: string): string {
  if (plugin.startsWith("file://")) {
    if (pluginFileKind(plugin) !== "module") return "service:" + readConfiguredPluginManifest(plugin).manifest.serviceID
    return path.parse(modulePath(plugin)).name
  }
  const lastAt = plugin.lastIndexOf("@")
  if (lastAt > 0) {
    return plugin.substring(0, lastAt)
  }
  return plugin
}

/**
 * Deduplicates plugins by resolved module, service or package identity, with later entries (higher priority) winning.
 * Priority order (highest to lowest):
 * 1. Local plugin/ directory
 * 2. Local opencorvus.jsonc
 * 3. Global plugin/ directory
 * 4. Global opencorvus.jsonc
 *
 * Since plugins are added in low-to-high priority order,
 * we reverse, deduplicate (keeping first occurrence), then restore order.
 */
export function deduplicatePlugins(plugins: string[]): string[] {
  const seen = new Set<string>()

  // uniqueSpecifiers: full plugin specifiers to return
  // e.g., "oh-my-opencorvus@2.4.3", "file:///path/to/plugin.js"
  const uniqueSpecifiers: string[] = []

  for (const specifier of plugins.toReversed()) {
    const identity = specifier.startsWith("file://") && pluginFileKind(specifier) === "module"
      ? "module:" + modulePath(specifier)
      : getPluginName(specifier)
    if (!seen.has(identity)) {
      seen.add(identity)
      uniqueSpecifiers.push(specifier)
    }
  }

  return uniqueSpecifiers.toReversed()
}
