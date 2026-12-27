import path from "node:path"
import { createRequire } from "node:module"
import { existsSync, realpathSync, statSync } from "node:fs"
import ts from "typescript"
import ignore from "ignore"
import { Filesystem } from "@/util/filesystem"

export const scriptExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]
export const maxFiles = 200
export const maxDiagnostics = 500
const maxWorkspaces = 4
const STDLIB_SENTINEL = "lib.es5.d.ts"
let cachedDefaultLibDir: string | null | undefined
const services = new Map<string, ReturnType<typeof createWorkspace>>()

function defaultLibDirCandidates(): string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const push = (dir: string | undefined) => {
    if (!dir) return
    const resolved = path.resolve(dir)
    const key = Filesystem.normalizeForCompare(resolved)
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(resolved)
  }
  try {
    push(path.dirname(ts.getDefaultLibFilePath({ target: ts.ScriptTarget.ESNext })))
  } catch {
    // Ignore virtual path resolution failures inside compiled binaries.
  }
  try {
    const req = createRequire(import.meta.url)
    push(path.join(path.dirname(req.resolve("typescript/package.json")), "lib"))
  } catch {
    // Compiled single-file executables resolve packaged node_modules next to process.execPath.
  }
  const execDir = path.dirname(process.execPath)
  push(path.join(execDir, "node_modules", "typescript", "lib"))
  push(path.join(execDir, "..", "node_modules", "typescript", "lib"))
  return candidates
}

/**
 * Resolve a physical directory containing TypeScript standard library
 * declarations (`lib.*.d.ts`), supporting both source checkouts and compiled
 * single-file binaries whose bundled `ts.getDefaultLibFilePath` points inside
 * a virtual filesystem.
 */
export function resolveDefaultLibDir(candidates?: readonly string[]): string | undefined {
  if (!candidates && cachedDefaultLibDir !== undefined) return cachedDefaultLibDir ?? undefined
  const dirs = candidates ?? defaultLibDirCandidates()
  for (const dir of dirs) {
    if (!dir) continue
    try {
      if (existsSync(path.join(dir, STDLIB_SENTINEL))) {
        if (!candidates) cachedDefaultLibDir = dir
        return dir
      }
    } catch {
      // Skip inaccessible candidate directories.
    }
  }
  if (!candidates) cachedDefaultLibDir = null
  return undefined
}

export function supportsScript(file: string) {
  return scriptExtensions.includes(path.extname(file).toLowerCase())
}

export function workspaceRelative(root: string, file: string) {
  const relative = path.relative(root, file)
  if (!relative || !Filesystem.contains(root, file)) return
  try {
    if (Filesystem.contains(realpathSync.native(root), realpathSync.native(file)))
      return relative.split(path.sep).join("/")
  } catch {
    return
  }
}

function span(file: ts.SourceFile, start: number, length: number) {
  const a = file.getLineAndCharacterOfPosition(start)
  const b = file.getLineAndCharacterOfPosition(start + length)
  return { line: a.line + 1, character: a.character + 1, endLine: b.line + 1, endCharacter: b.character + 1 }
}

function version(file: string) {
  const stat = statSync(file, { throwIfNoEntry: false })
  return stat ? String(stat.mtimeMs) + ":" + stat.size : ""
}

function createWorkspace(root: string, configFile: string | undefined, configVersion: string) {
  const defaults: ts.CompilerOptions = {
    allowJs: true,
    checkJs: true,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
  }
  const config = configFile
    ? ts.readConfigFile(configFile, ts.sys.readFile).config
    : {
        exclude: ["node_modules", "vendor", "dist", "build", "coverage", ".git", ".opencorvus"],
      }
  const ignored = ignore().add(ts.sys.readFile(path.join(root, ".gitignore")) ?? "")
  const parsedProject = ts.parseJsonConfigFileContent(
    config ?? {},
    configFile ? ts.sys : { ...ts.sys, readDirectory: () => [] },
    root,
    configFile ? { allowJs: true, noEmit: true } : defaults,
    configFile,
  )
  const settings = parsedProject.options
  const discoverProjectFiles = () => {
    const project = configFile
      ? ts.parseJsonConfigFileContent(config ?? {}, ts.sys, root, settings, configFile)
      : ts.parseJsonConfigFileContent(config ?? {}, ts.sys, root, settings)
    const selected = new Map<string, string>()
    for (const name of project.fileNames) {
      if (selected.size >= maxFiles) break
      if (!supportsScript(name) || /\.d\.[cm]?ts$/i.test(name)) continue
      const relative = workspaceRelative(root, name)
      if (relative && !ignored.ignores(relative) && !/(^|\/)(node_modules|\.git|\.opencorvus)\//.test(relative)) {
        const resolved = path.resolve(name)
        const key = Filesystem.normalizeForCompare(resolved)
        if (!selected.has(key)) selected.set(key, resolved)
      }
    }
    return [...selected.values()]
  }
  let files: string[] = configFile ? discoverProjectFiles() : []
  let buffer: { key: string; file: string; text: string; version: string } | undefined
  const diskSnapshots = new Map<string, { text: string; version: string }>()
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const libDir = resolveDefaultLibDir()
  const fileKey = (name: string) => {
    const normalized = path.normalize(name)
    return ts.sys.useCaseSensitiveFileNames ? normalized : normalized.toLowerCase()
  }
  const readDiskVersion = (name: string) => {
    const key = fileKey(name)
    const text = ts.sys.readFile(name)
    if (text === undefined) {
      diskSnapshots.delete(key)
      return ""
    }
    const cached = diskSnapshots.get(key)
    if (cached && cached.text === text) return cached.version
    const next = { text, version: "disk:" + ++revision }
    diskSnapshots.set(key, next)
    return next.version
  }
  const service = ts.createLanguageService({
    ...ts.sys,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCompilationSettings: () => settings,
    getCurrentDirectory: () => root,
    getDefaultLibFileName: (options) =>
      libDir ? path.join(libDir, ts.getDefaultLibFileName(options)) : ts.getDefaultLibFilePath(options),
    getScriptFileNames: () => files,
    getScriptVersion: (name) => (buffer?.key === fileKey(name) ? buffer.version : readDiskVersion(name)),
    getScriptSnapshot(name) {
      const key = fileKey(name)
      if (buffer?.key === key) return ts.ScriptSnapshot.fromString(buffer.text)
      readDiskVersion(name)
      const cached = diskSnapshots.get(key)
      return cached === undefined ? undefined : ts.ScriptSnapshot.fromString(cached.text)
    },
  })

  function prepare(file: string, content?: string) {
    const key = fileKey(file)
    const existingIndex = files.findIndex((candidate) => fileKey(candidate) === key)
    if (existingIndex === -1) {
      files = [file, ...files.slice(0, maxFiles - 1)]
    } else if (files[existingIndex] !== file) {
      files = files.map((candidate, idx) => (idx === existingIndex ? file : candidate))
    }
    if (content === undefined) {
      buffer = undefined
      readDiskVersion(file)
    } else if (buffer?.key !== key || buffer.text !== content) {
      buffer = { key, file, text: content, version: "buffer:" + ++revision }
    }
  }

  function diagnostics(file: string) {
    // F-02: Never emit bogus semantic diagnostics ("Cannot find global type 'Array'")
    // when standard library declarations are unavailable in the runtime environment.
    const raw =
      !libDir && !settings.noLib
        ? service.getSyntacticDiagnostics(file)
        : [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)]
    return raw
      .slice(0, maxDiagnostics)
      .map((item) => ({
        ...span(item.file!, item.start ?? 0, item.length ?? 0),
        severity:
          item.category === ts.DiagnosticCategory.Error
            ? ("error" as const)
            : item.category === ts.DiagnosticCategory.Warning
              ? ("warning" as const)
              : ("info" as const),
        message: ts.flattenDiagnosticMessageText(item.messageText, "\n"),
        code: item.code,
        source: "ts",
      }))
  }

  function position(file: string, line: number, character: number) {
    const source = service.getProgram()?.getSourceFile(file)
    if (!source || line > source.getLineStarts().length) return
    const start = source.getPositionOfLineAndCharacter(line - 1, 0)
    return { source, offset: Math.min(source.getLineEndOfPosition(start), start + character - 1) }
  }

  return {
    configFile,
    configVersion,
    service,
    prepare,
    diagnostics,
    position,
    projectFiles(paths: string[]) {
      const discovered = discoverProjectFiles()
      const merged = new Map<string, string>()
      for (const candidate of [...paths, ...discovered]) {
        if (!supportsScript(candidate)) continue
        const resolved = path.resolve(candidate)
        const key = Filesystem.normalizeForCompare(resolved)
        if (!merged.has(key)) merged.set(key, resolved)
      }
      files = [...merged.values()].slice(0, maxFiles)
      buffer = undefined
      if (paths.length > 0) {
        const requested = new Map<string, string>()
        for (const candidate of paths) {
          if (!supportsScript(candidate)) continue
          const resolved = path.resolve(candidate)
          const key = Filesystem.normalizeForCompare(resolved)
          if (!requested.has(key)) requested.set(key, resolved)
        }
        return [...requested.values()]
      }
      return files
    },
    touch(ms: number) {
      clearTimeout(timer)
      timer = setTimeout(() => disposeWorkspace(root), ms)
      timer.unref?.()
    },
    dispose() {
      clearTimeout(timer)
      service.dispose()
    },
  }
}

export function disposeWorkspace(root: string) {
  const key = Filesystem.normalizeForCompare(root)
  services.get(key)?.dispose()
  services.delete(key)
}

export function disposeAll() {
  for (const root of services.keys()) disposeWorkspace(root)
}

function workspace(root: string, idle?: number) {
  const key = Filesystem.normalizeForCompare(root)
  const config = ["tsconfig.json", "jsconfig.json"].map((file) => path.join(root, file)).find(ts.sys.fileExists)
  const stamp = config ? version(config) : ""
  let current = services.get(key)
  if (current && (current.configFile !== config || current.configVersion !== stamp)) {
    disposeWorkspace(root)
    current = undefined
  }
  if (!current && services.size >= maxWorkspaces) disposeWorkspace(services.keys().next().value!)
  current ??= createWorkspace(root, config, stamp)
  services.delete(key)
  services.set(key, current)
  current.touch(idle ?? 300_000)
  return current
}

export function diagnostics(root: string, file: string, content?: string, idle?: number) {
  const project = workspace(root, idle)
  project.prepare(file, content)
  return project.diagnostics(file)
}

export function hover(root: string, file: string, line: number, character: number, content?: string, idle?: number) {
  const project = workspace(root, idle)
  project.prepare(file, content)
  const pos = project.position(file, line, character)
  if (!pos) return { found: false }
  const info = project.service.getQuickInfoAtPosition(file, pos.offset)
  if (!info) return { found: false }
  return {
    found: true,
    contents: [
      ts.displayPartsToString(info.displayParts),
      ts.displayPartsToString(info.documentation),
      ...(info.tags ?? []).map((tag) => "@" + tag.name + " " + ts.displayPartsToString(tag.text)),
    ]
      .filter(Boolean)
      .join("\n\n"),
    range: span(pos.source, info.textSpan.start, info.textSpan.length),
  }
}

export function definition(
  root: string,
  file: string,
  line: number,
  character: number,
  content?: string,
  idle?: number,
) {
  const project = workspace(root, idle)
  project.prepare(file, content)
  const pos = project.position(file, line, character)
  if (!pos) return []
  return (project.service.getDefinitionAtPosition(file, pos.offset) ?? []).flatMap((target) => {
    const relative = workspaceRelative(root, target.fileName)
    const source = project.service.getProgram()?.getSourceFile(target.fileName)
    return source && relative
      ? [{ path: relative, ...span(source, target.textSpan.start, target.textSpan.length) }]
      : []
  })
}

export type Diagnostic = Omit<ReturnType<typeof diagnostics>[number], "severity" | "code" | "source"> & {
  severity: "error" | "warning" | "info" | "hint"
  source?: string
  code?: string | number
}

export async function workspaceProblems(
  root: string,
  options: {
    paths?: string[]
    limit?: number
    idle?: number
    signal?: AbortSignal
    inspect?: (file: string) => Promise<Diagnostic[]>
  } = {},
) {
  const project = workspace(root, options.idle)
  const paths = options.paths ?? []
  const discovered = project.projectFiles(paths)
  const candidatesByKey = new Map<string, string>()
  const sourceList = paths.length > 0 ? paths : discovered
  for (const candidate of sourceList) {
    const resolved = path.resolve(candidate)
    const key = Filesystem.normalizeForCompare(resolved)
    if (!candidatesByKey.has(key)) candidatesByKey.set(key, resolved)
  }
  const candidates = candidatesByKey.values()
  const files: Array<{ path: string; errors: number; warnings: number; diagnostics: Diagnostic[] }> = []
  let remaining = Math.min(options.limit ?? maxDiagnostics, maxDiagnostics)
  let totalErrors = 0
  let totalWarnings = 0
  let checked = 0
  for (const file of candidates) {
    options.signal?.throwIfAborted()
    if (checked++ >= maxFiles) break
    const relative = workspaceRelative(root, file)
    if (!relative) continue
    const items = options.inspect ? await options.inspect(file) : project.diagnostics(file)
    if (!items.length) continue
    const fileErrors = items.filter((item) => item.severity === "error").length
    const fileWarnings = items.filter((item) => item.severity === "warning").length
    totalErrors += fileErrors
    totalWarnings += fileWarnings
    if (remaining <= 0) continue
    const diagnostics = items.slice(0, remaining)
    remaining -= diagnostics.length
    files.push({ path: relative, diagnostics, errors: fileErrors, warnings: fileWarnings })
  }
  return { files, totalErrors, totalWarnings }
}
