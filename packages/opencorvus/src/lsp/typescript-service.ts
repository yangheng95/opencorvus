import path from "node:path"
import { realpathSync, statSync } from "node:fs"
import ts from "typescript"
import ignore from "ignore"
import { Filesystem } from "@/util/filesystem"

export const scriptExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]
export const maxFiles = 200
export const maxDiagnostics = 500
const maxWorkspaces = 4
const services = new Map<string, ReturnType<typeof createWorkspace>>()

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
  const settings = ts.parseJsonConfigFileContent(
    config ?? {},
    { ...ts.sys, readDirectory: () => [] },
    root,
    configFile ? { allowJs: true, noEmit: true } : defaults,
    configFile,
  ).options
  let files: string[] = []
  let buffer: { file: string; text: string; version: string } | undefined
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const service = ts.createLanguageService({
    ...ts.sys,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCompilationSettings: () => settings,
    getCurrentDirectory: () => root,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getScriptFileNames: () => files,
    getScriptVersion: (name) => (buffer?.file === path.normalize(name) ? buffer.version : version(name)),
    getScriptSnapshot(name) {
      const text = buffer?.file === path.normalize(name) ? buffer.text : ts.sys.readFile(name)
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
    },
  })

  function prepare(file: string, content?: string) {
    if (!files.includes(file)) files = [file, ...files.slice(0, maxFiles - 1)]
    if (content === undefined) buffer = undefined
    else if (buffer?.file !== file || buffer.text !== content) {
      buffer = { file, text: content, version: "buffer:" + ++revision }
    }
  }

  function diagnostics(file: string) {
    return [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)]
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
      const ignored = ignore().add(ts.sys.readFile(path.join(root, ".gitignore")) ?? "")
      const project = ts.parseJsonConfigFileContent(config ?? {}, ts.sys, root, settings, configFile)
      const selected = new Set(paths.filter(supportsScript))
      for (const name of project.fileNames) {
        if (selected.size >= maxFiles) break
        if (!supportsScript(name) || /\.d\.[cm]?ts$/i.test(name)) continue
        const relative = workspaceRelative(root, name)
        if (relative && !ignored.ignores(relative) && !/(^|\/)(node_modules|\.git|\.opencorvus)\//.test(relative)) {
          selected.add(path.resolve(name))
        }
      }
      files = [...selected].slice(0, maxFiles)
      buffer = undefined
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
  const candidates = new Set([...paths, ...project.projectFiles(paths)])
  const files: Array<{ path: string; errors: number; warnings: number; diagnostics: Diagnostic[] }> = []
  let remaining = Math.min(options.limit ?? maxDiagnostics, maxDiagnostics)
  let totalErrors = 0
  let totalWarnings = 0
  let checked = 0
  for (const file of candidates) {
    options.signal?.throwIfAborted()
    if (checked++ >= maxFiles || remaining <= 0) break
    const relative = workspaceRelative(root, file)
    if (!relative) continue
    const items = options.inspect ? await options.inspect(file) : project.diagnostics(file)
    if (!items.length) continue
    const diagnostics = items.slice(0, remaining)
    const errors = diagnostics.filter((item) => item.severity === "error").length
    const warnings = diagnostics.filter((item) => item.severity === "warning").length
    totalErrors += errors
    totalWarnings += warnings
    remaining -= diagnostics.length
    files.push({ path: relative, diagnostics, errors, warnings })
  }
  return { files, totalErrors, totalWarnings }
}
