import path from "node:path"
import { pathToFileURL } from "node:url"
import { createRequire } from "node:module"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { decodeText, TextDecodingError } from "@opencorvus-ai/util/text-decoding"
import ts from "typescript"
import ignore from "ignore"
import { Filesystem } from "@/util/filesystem"

export const scriptExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]
export const maxFiles = 200
export const maxDiagnostics = 500
const declaration = /\.d\.[cm]?ts$/i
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

function resolveExtendsConfigTargets(fromConfig: string, specifier: string): string[] {
  const trimmed = specifier.trim()
  if (!trimmed) return []
  const dir = path.dirname(fromConfig)
  const isPathLike =
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith(".\\") ||
    trimmed.startsWith("..\\") ||
    path.isAbsolute(trimmed)
  if (isPathLike) {
    const base = path.resolve(dir, trimmed)
    const candidates = [base]
    if (!base.toLowerCase().endsWith(".json")) candidates.push(`${base}.json`)
    candidates.push(path.join(base, "tsconfig.json"))
    const existing = candidates.find((candidate) => ts.sys.fileExists(candidate))
    return existing ? [existing] : candidates
  }
  try {
    const req = createRequire(fromConfig)
    for (const candidateSpec of [trimmed, `${trimmed}.json`, `${trimmed}/tsconfig.json`]) {
      try {
        return [req.resolve(candidateSpec)]
      } catch {
        // Try next package specifier form.
      }
    }
  } catch {
    // Ignore unresolvable external package specifiers.
  }
  return []
}

function collectConfigDependencyPaths(configFile: string | undefined): string[] {
  if (!configFile) return []
  const deps: string[] = []
  const visited = new Set<string>()
  const queue = [path.resolve(configFile)]
  while (queue.length > 0) {
    const current = queue.shift()!
    const key = Filesystem.normalizeForCompare(current)
    if (visited.has(key)) continue
    visited.add(key)
    deps.push(current)
    if (!ts.sys.fileExists(current)) continue
    const parsed = ts.readConfigFile(current, ts.sys.readFile).config as { extends?: unknown } | undefined
    const rawExtends = parsed?.extends
    const specifiers =
      typeof rawExtends === "string"
        ? [rawExtends]
        : Array.isArray(rawExtends)
          ? rawExtends.filter((item): item is string => typeof item === "string")
          : []
    for (const specifier of specifiers) {
      for (const target of resolveExtendsConfigTargets(current, specifier)) {
        const targetKey = Filesystem.normalizeForCompare(target)
        if (!visited.has(targetKey)) queue.push(target)
      }
    }
  }
  return deps
}

function configStamp(root: string, configDeps: readonly string[]): string {
  const parts = configDeps.map((dep) => `${Filesystem.normalizeForCompare(dep)}=${version(dep)}`)
  parts.push(`gitignore=${version(path.join(root, ".gitignore"))}`)
  return parts.join("|")
}

function createWorkspace(
  root: string,
  configFile: string | undefined,
  configDeps: readonly string[],
  configVersion: string,
  serviceKey: string,
) {
  const configDirectory = configFile ? path.dirname(configFile) : root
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
    configDirectory,
    configFile ? { allowJs: true, noEmit: true } : defaults,
    configFile,
  )
  const settings = parsedProject.options
  let declarations: string[] = []
  let projectFiles: string[] = []
  let projectFilesSignature = ""
  const fileKey = (name: string) => {
    const normalized = path.normalize(name)
    return ts.sys.useCaseSensitiveFileNames ? normalized : normalized.toLowerCase()
  }
  const diskSnapshots = new Map<string, { text: string; version: string }>()
  const syncDeclarations = (projectFileNames?: readonly string[]) => {
    if (!configFile) {
      declarations = []
      if (projectFiles.length > 0) {
        projectFiles = []
        projectFilesSignature = ""
      }
      return
    }
    const rawNames =
      projectFileNames ??
      ts.parseJsonConfigFileContent(config ?? {}, ts.sys, configDirectory, settings, configFile).fileNames
    const nextProjectByKey = new Map<string, string>()
    const nextByKey = new Map<string, string>()
    for (const name of rawNames) {
      const resolved = path.resolve(name)
      const key = fileKey(resolved)
      if (!nextProjectByKey.has(key)) nextProjectByKey.set(key, resolved)
      if (!declaration.test(name)) continue
      if (!nextByKey.has(key)) nextByKey.set(key, resolved)
    }
    const nextSignature = [...nextProjectByKey.keys()].sort().join("\0")
    if (nextSignature !== projectFilesSignature) {
      for (const prev of projectFiles) {
        const key = fileKey(prev)
        if (!nextProjectByKey.has(key)) diskSnapshots.delete(key)
      }
      projectFiles = [...nextProjectByKey.values()]
      projectFilesSignature = nextSignature
    }
    for (const prev of declarations) {
      const key = fileKey(prev)
      if (!nextByKey.has(key)) diskSnapshots.delete(key)
    }
    declarations = [...nextByKey.values()]
  }
  let unresolvedProjectReferences = false
  const discoverProjectFiles = () => {
    unresolvedProjectReferences = false
    const rootProject = configFile
      ? ts.parseJsonConfigFileContent(config ?? {}, ts.sys, configDirectory, settings, configFile)
      : ts.parseJsonConfigFileContent(config ?? {}, ts.sys, root, settings)
    const visitedConfigs = new Set<string>()
    if (configFile) visitedConfigs.add(fileKey(path.resolve(configFile)))
    const queue: ts.ParsedCommandLine[] = [rootProject]
    const allFileNames: string[] = []
    while (queue.length > 0) {
      const current = queue.shift()!
      allFileNames.push(...current.fileNames)
      for (const ref of current.projectReferences ?? []) {
        const refPath = path.resolve(ts.resolveProjectReferencePath(ref))
        const refKey = fileKey(refPath)
        if (visitedConfigs.has(refKey)) continue
        const rel = workspaceRelative(root, refPath)
        if (!rel || !existsSync(refPath)) {
          unresolvedProjectReferences = true
          continue
        }
        visitedConfigs.add(refKey)
        const read = ts.readConfigFile(refPath, ts.sys.readFile)
        if (read.error || !read.config) {
          unresolvedProjectReferences = true
          continue
        }
        const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(refPath), settings, refPath)
        queue.push(parsed)
      }
    }
    // Compiler roots include ambient declarations even when the reportable
    // sources have filled the workspace scan budget.
    syncDeclarations(allFileNames)
    const selected = new Map<string, string>()
    for (const name of allFileNames) {
      if (selected.size > maxFiles) break
      if (!supportsScript(name) || declaration.test(name)) continue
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
  let revision = 0
  let projectVersion = 1
  const failedLookups = new Set<string>()
  const maxFailedLookups = 2048
  let timer: ReturnType<typeof setTimeout> | undefined
  const libDir = resolveDefaultLibDir()
  const canonicalPath = (name: string): string => {
    const resolved = path.resolve(name)
    try {
      return realpathSync.native(resolved)
    } catch {
      return resolved
    }
  }
  const readDiskText = (name: string): string | undefined => {
    try {
      const bytes = readFileSync(name)
      return decodeText(bytes, undefined, { ignoreBOM: true })
    } catch (error) {
      if (error instanceof TextDecodingError) return ts.sys.readFile(name)
      return ts.sys.readFile(name)
    }
  }
  const readDiskVersion = (name: string) => {
    const key = fileKey(name)
    const text = readDiskText(name)
    if (text === undefined) {
      if (diskSnapshots.delete(key)) projectVersion += 1
      return ""
    }
    const cached = diskSnapshots.get(key)
    if (cached && cached.text === text) return cached.version
    const next = { text, version: "disk:" + ++revision }
    diskSnapshots.set(key, next)
    projectVersion += 1
    return next.version
  }
  const revalidateFailedLookups = () => {
    let resolvedAny = false
    for (const candidate of [...failedLookups]) {
      if (!ts.sys.fileExists(candidate)) continue
      failedLookups.delete(candidate)
      resolvedAny = true
    }
    if (resolvedAny) {
      diskSnapshots.clear()
      if (buffer) {
        buffer = { ...buffer, version: "buffer:" + ++revision }
      }
      projectVersion += 1
    }
  }
  const service = ts.createLanguageService({
    ...ts.sys,
    fileExists: (name) => {
      const exists = ts.sys.fileExists(name)
      if (!exists && failedLookups.size < maxFailedLookups) {
        const resolved = path.resolve(name)
        if (
          Filesystem.contains(root, resolved) &&
          (supportsScript(resolved) || declaration.test(resolved) || path.basename(resolved) === "package.json")
        ) {
          failedLookups.add(resolved)
        }
      }
      return exists
    },
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCompilationSettings: () => settings,
    getCurrentDirectory: () => configDirectory,
    getProjectVersion: () => String(projectVersion),
    getDefaultLibFileName: (options) =>
      libDir ? path.join(libDir, ts.getDefaultLibFileName(options)) : ts.getDefaultLibFilePath(options),
    getScriptFileNames: () => {
      const seen = new Map<string, string>()
      for (const candidate of [...files, ...projectFiles, ...declarations]) {
        const key = fileKey(candidate)
        if (!seen.has(key)) seen.set(key, candidate)
      }
      return [...seen.values()]
    },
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
    syncDeclarations()
    revalidateFailedLookups()
    const canonical = canonicalPath(file)
    const key = fileKey(canonical)
    const existingIndex = files.findIndex((candidate) => fileKey(candidate) === key)
    if (existingIndex === -1) {
      files = [canonical, ...files.slice(0, maxFiles - 1)]
      projectVersion += 1
    } else if (files[existingIndex] !== canonical) {
      files = files.map((candidate, idx) => (idx === existingIndex ? canonical : candidate))
      projectVersion += 1
    }
    if (content === undefined) {
      if (buffer) {
        buffer = undefined
        projectVersion += 1
      }
      readDiskVersion(canonical)
    } else if (buffer?.key !== key || buffer.text !== content) {
      buffer = { key, file: canonical, text: content, version: "buffer:" + ++revision }
      projectVersion += 1
    }
    return canonical
  }

  function diagnostics(file: string) {
    // F-02: Never emit bogus semantic diagnostics ("Cannot find global type 'Array'")
    // when standard library declarations are unavailable in the runtime environment.
    const raw =
      !libDir && !settings.noLib
        ? service.getSyntacticDiagnostics(file)
        : [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)]
    return raw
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

  function ensureWorkspaceFiles() {
    if (configFile) {
      const discovered = discoverProjectFiles()
      const currentKeys = new Set(files.map(fileKey))
      let changed = false
      const next = files.filter((candidate) => {
        if (ts.sys.fileExists(candidate)) return true
        changed = true
        return false
      })
      for (const candidate of discovered) {
        if (next.length >= maxFiles) break
        const key = fileKey(candidate)
        if (!currentKeys.has(key)) {
          currentKeys.add(key)
          next.push(candidate)
          changed = true
        }
      }
      if (changed) {
        files = next
        projectVersion += 1
      }
      return
    }
    const discovered = discoverProjectFiles()
    const seen = new Map<string, string>()
    for (const candidate of [...files, ...discovered]) {
      if (seen.size >= maxFiles) break
      if (!ts.sys.fileExists(candidate)) continue
      const key = fileKey(candidate)
      if (!seen.has(key)) seen.set(key, candidate)
    }
    const next = [...seen.values()]
    const prevSignature = files.map(fileKey).join("\0")
    const nextSignature = next.map(fileKey).join("\0")
    if (prevSignature !== nextSignature) {
      files = next
      projectVersion += 1
    }
  }

  return {
    owner: Filesystem.normalizeForCompare(root),
    configFile,
    configDeps,
    configVersion,
    service,
    prepare,
    ensureWorkspaceFiles,
    diagnostics,
    position,
    projectFiles: discoverProjectFiles,
    touch(ms: number) {
      clearTimeout(timer)
      timer = setTimeout(() => disposeService(serviceKey), ms)
      timer.unref?.()
    },
    hasUnresolvedProjectReferences() {
      return unresolvedProjectReferences
    },
    dispose() {
      clearTimeout(timer)
      service.dispose()
    },
  }
}

function disposeService(key: string) {
  services.get(key)?.dispose()
  services.delete(key)
}

export function disposeWorkspace(root: string) {
  const owner = Filesystem.normalizeForCompare(root)
  for (const [key, service] of services) {
    if (service.owner === owner) disposeService(key)
  }
}

export function disposeAll() {
  for (const key of services.keys()) disposeService(key)
}

function owningConfig(root: string, file?: string) {
  let directory = file ? path.dirname(path.resolve(file)) : path.resolve(root)
  while (Filesystem.contains(root, directory)) {
    for (const name of ["tsconfig.json", "jsconfig.json"]) {
      const candidate = path.join(directory, name)
      if (ts.sys.fileExists(candidate) && workspaceRelative(root, candidate)) return candidate
    }
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
}

function workspace(root: string, idle?: number, file?: string) {
  const config = owningConfig(root, file)
  const key = Filesystem.normalizeForCompare(root) + "\0" + (config ? Filesystem.normalizeForCompare(config) : "")
  let current = services.get(key)
  if (current) {
    const currentStamp = configStamp(root, current.configDeps)
    if (current.configFile !== config || current.configVersion !== currentStamp) {
      disposeService(key)
      current = undefined
    }
  }
  if (!current && services.size >= maxWorkspaces) disposeService(services.keys().next().value!)
  if (!current) {
    const deps = collectConfigDependencyPaths(config)
    current = createWorkspace(root, config, deps, configStamp(root, deps), key)
  }
  services.delete(key)
  services.set(key, current)
  current.touch(idle ?? 300_000)
  return current
}

export function diagnostics(root: string, file: string, content?: string, idle?: number) {
  return documentDiagnostics(root, file, content, idle).slice(0, maxDiagnostics)
}

/** Workspace aggregation needs every severity before it clips display items. */
export function documentDiagnostics(root: string, file: string, content?: string, idle?: number) {
  const project = workspace(root, idle, file)
  const canonical = project.prepare(file, content)
  return project.diagnostics(canonical)
}

export function hover(root: string, file: string, line: number, character: number, content?: string, idle?: number) {
  const project = workspace(root, idle, file)
  const canonical = project.prepare(file, content)
  const pos = project.position(canonical, line, character)
  if (!pos) return { found: false }
  const info = project.service.getQuickInfoAtPosition(canonical, pos.offset)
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

function navigation(
  operation: "getDefinitionAtPosition" | "getReferencesAtPosition",
  root: string,
  file: string,
  line: number,
  character: number,
  content?: string,
  idle?: number,
) {
  const project = workspace(root, idle, file)
  const canonical = project.prepare(file, content)
  const pos = project.position(canonical, line, character)
  if (!pos) return []
  return (project.service[operation](canonical, pos.offset) ?? []).flatMap((target) => {
    const relative = workspaceRelative(root, target.fileName)
    const source = project.service.getProgram()?.getSourceFile(target.fileName)
    return source && relative
      ? [{ path: relative, ...span(source, target.textSpan.start, target.textSpan.length) }]
      : []
  })
}

export function definition(root: string, file: string, line: number, character: number, content?: string, idle?: number) {
  return navigation("getDefinitionAtPosition", root, file, line, character, content, idle)
}

export function references(root: string, file: string, line: number, character: number, content?: string, idle?: number) {
  const project = workspace(root, idle, file)
  project.ensureWorkspaceFiles()
  return navigation("getReferencesAtPosition", root, file, line, character, content, idle)
}

export type EmbeddedDocumentSymbol = {
  name: string
  kind: number
  range: { start: { line: number; character: number }; end: { line: number; character: number } }
  selectionRange: { start: { line: number; character: number }; end: { line: number; character: number } }
  children?: EmbeddedDocumentSymbol[]
}

function toZeroBasedSpan(source: ts.SourceFile, textSpan: ts.TextSpan) {
  const r = span(source, textSpan.start, textSpan.length)
  return {
    start: { line: Math.max(0, r.line - 1), character: Math.max(0, r.character - 1) },
    end: { line: Math.max(0, r.endLine - 1), character: Math.max(0, r.endCharacter - 1) },
  }
}

function convertNavigationTree(source: ts.SourceFile, node: ts.NavigationTree): EmbeddedDocumentSymbol | undefined {
  const fullSpan = node.spans[0]
  if (!fullSpan) return undefined
  const nameSpan = node.nameSpan ?? fullSpan
  const range = toZeroBasedSpan(source, fullSpan)
  const selectionRange = toZeroBasedSpan(source, nameSpan)
  const children = (node.childItems ?? [])
    .map((child) => convertNavigationTree(source, child))
    .filter((item): item is EmbeddedDocumentSymbol => item !== undefined)
  return {
    name: node.text,
    kind: scriptElementKindToLspSymbolKind(node.kind),
    range,
    selectionRange,
    ...(children.length > 0 ? { children } : {}),
  }
}

export function documentSymbols(
  root: string,
  file: string,
  content?: string,
  idle?: number,
): EmbeddedDocumentSymbol[] {
  const project = workspace(root, idle, file)
  const canonical = project.prepare(file, content)
  const source = project.service.getProgram()?.getSourceFile(canonical)
  if (!source) return []
  const tree = project.service.getNavigationTree(canonical)
  if (!tree) return []
  const isSyntheticRoot =
    tree.kind === ts.ScriptElementKind.scriptElement ||
    tree.kind === ts.ScriptElementKind.moduleElement ||
    tree.text === "<global>" ||
    tree.text === "<module>"
  if (isSyntheticRoot) {
    return (tree.childItems ?? [])
      .map((child) => convertNavigationTree(source, child))
      .filter((item): item is EmbeddedDocumentSymbol => item !== undefined)
  }
  const single = convertNavigationTree(source, tree)
  return single ? [single] : []
}

function scriptElementKindToLspSymbolKind(kind: ts.ScriptElementKind): number {
  switch (kind) {
    case ts.ScriptElementKind.moduleElement:
    case ts.ScriptElementKind.externalModuleName:
      return 2
    case ts.ScriptElementKind.classElement:
    case ts.ScriptElementKind.localClassElement:
      return 5
    case ts.ScriptElementKind.memberFunctionElement:
    case ts.ScriptElementKind.memberGetAccessorElement:
    case ts.ScriptElementKind.memberSetAccessorElement:
      return 6
    case ts.ScriptElementKind.memberVariableElement:
      return 7
    case ts.ScriptElementKind.constructorImplementationElement:
      return 9
    case ts.ScriptElementKind.enumElement:
      return 10
    case ts.ScriptElementKind.interfaceElement:
      return 11
    case ts.ScriptElementKind.functionElement:
    case ts.ScriptElementKind.localFunctionElement:
      return 12
    case ts.ScriptElementKind.constElement:
      return 14
    case ts.ScriptElementKind.enumMemberElement:
      return 22
    case ts.ScriptElementKind.typeElement:
      return 26
    default:
      return 13
  }
}

export function workspaceSymbols(root: string, query: string, file?: string, idle?: number) {
  const project = workspace(root, idle, file)
  project.ensureWorkspaceFiles()
  if (file) project.prepare(file)
  const items = project.service.getNavigateToItems(query, 100, undefined, false)
  const program = project.service.getProgram()
  return items.flatMap((item) => {
    const relative = workspaceRelative(root, item.fileName)
    if (!relative) return []
    const source = program?.getSourceFile(item.fileName)
    if (!source) return []
    const range = span(source, item.textSpan.start, item.textSpan.length)
    return [
      {
        name: item.name,
        kind: scriptElementKindToLspSymbolKind(item.kind),
        ...(item.containerName ? { containerName: item.containerName } : {}),
        location: {
          uri: pathToFileURL(item.fileName).href,
          range: {
            start: { line: Math.max(0, range.line - 1), character: Math.max(0, range.character - 1) },
            end: { line: Math.max(0, range.endLine - 1), character: Math.max(0, range.endCharacter - 1) },
          },
        },
      },
    ]
  })
}

export type Diagnostic = Omit<ReturnType<typeof diagnostics>[number], "severity" | "code" | "source"> & {
  severity: "error" | "warning" | "info" | "hint"
  source?: string
  code?: string | number
}

export type FileDiagnosticInspection = {
  diagnostics: Diagnostic[]
  totalErrors: number
  totalWarnings: number
  truncated?: boolean
  incomplete?: boolean
  status: "ok" | "unavailable" | "disabled"
  diagnosticStatus?: "received" | "unversioned" | "timeout" | "superseded" | "closed"
}

export async function workspaceProblems(
  root: string,
  options: {
    paths?: string[]
    includeWorkspace?: boolean
    limit?: number
    idle?: number
    signal?: AbortSignal
    inspect?: (file: string) => Promise<FileDiagnosticInspection>
  } = {},
) {
  const paths = options.paths ?? []
  const autoDiscover = paths.length === 0 || options.includeWorkspace
  const candidatesByKey = new Map<string, string>()
  const ws = autoDiscover ? workspace(root, options.idle) : undefined
  function addCandidate(candidate: string) {
    const resolved = path.resolve(candidate)
    const key = Filesystem.normalizeForCompare(resolved)
    if (!candidatesByKey.has(key)) candidatesByKey.set(key, resolved)
  }
  for (const file of paths) addCandidate(file)
  for (const file of ws?.projectFiles() ?? []) {
    if (!declaration.test(file)) addCandidate(file)
  }
  const candidateList = [...candidatesByKey.values()]
  const files: Array<{
    path: string
    errors: number
    warnings: number
    diagnostics: Diagnostic[]
    truncated?: boolean
    diagnosticStatus?: "received" | "unversioned" | "timeout" | "superseded" | "closed"
  }> = []
  const skippedFiles: Array<{ path: string; reason: "unavailable" | "disabled" }> = []
  let remaining = Math.min(options.limit ?? maxDiagnostics, maxDiagnostics)
  let totalErrors = 0
  let totalWarnings = 0
  let truncated = candidateList.length > maxFiles
  let incomplete = truncated || Boolean(ws?.hasUnresolvedProjectReferences())
  let checked = 0
  for (const file of candidateList) {
    options.signal?.throwIfAborted()
    if (checked++ >= maxFiles) break
    const relative = workspaceRelative(root, file)
    if (!relative) continue
    let summary: FileDiagnosticInspection
    if (options.inspect) {
      summary = await options.inspect(file)
    } else {
      await new Promise<void>((resolve) => setImmediate(resolve))
      options.signal?.throwIfAborted()
      const items = documentDiagnostics(root, file, undefined, options.idle)
      summary = {
        diagnostics: items,
        totalErrors: items.filter((item) => item.severity === "error").length,
        totalWarnings: items.filter((item) => item.severity === "warning").length,
        status: "ok",
      }
    }
    if (summary.status !== "ok") {
      skippedFiles.push({ path: relative, reason: summary.status })
      incomplete = true
      continue
    }
    if (summary.truncated) {
      truncated = true
      incomplete = true
    }
    if (summary.incomplete) {
      incomplete = true
    }
    const fileErrors = summary.totalErrors
    const fileWarnings = summary.totalWarnings
    totalErrors += fileErrors
    totalWarnings += fileWarnings
    const uncertainStatus = summary.diagnosticStatus !== undefined && summary.diagnosticStatus !== "received"
    if (!summary.diagnostics.length && fileErrors === 0 && fileWarnings === 0) {
      if (uncertainStatus) {
        files.push({
          path: relative,
          diagnostics: [],
          errors: 0,
          warnings: 0,
          diagnosticStatus: summary.diagnosticStatus,
        })
      }
      continue
    }
    if (remaining <= 0) {
      truncated = true
      continue
    }
    const diagnostics = summary.diagnostics.slice(0, remaining)
    const fileTruncated = Boolean(summary.truncated) || diagnostics.length < summary.diagnostics.length
    if (fileTruncated) truncated = true
    remaining -= diagnostics.length
    files.push({
      path: relative,
      diagnostics,
      errors: fileErrors,
      warnings: fileWarnings,
      ...(fileTruncated ? { truncated: true } : {}),
      ...(summary.diagnosticStatus ? { diagnosticStatus: summary.diagnosticStatus } : {}),
    })
  }
  return { files, totalErrors, totalWarnings, truncated, incomplete, skippedFiles }
}
