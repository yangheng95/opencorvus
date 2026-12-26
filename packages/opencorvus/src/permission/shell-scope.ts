import path from "node:path"
import { AsyncLruCache } from "@/util/lru-cache"
import { BashArity } from "@/permission/arity"
import { parsePowerShellCommandAst } from "@/permission/powershell-ast"
import { detectPersistentShellFlavor } from "@/shell/persistent-shell"
import { Shell } from "@/shell/shell"
import { Filesystem } from "@/util/filesystem"
import { lazy } from "@opencorvus-ai/util/lazy"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { Language, type Node as SyntaxNode } from "web-tree-sitter"

export type ShellSafetyTier = "read_only_safe" | "standard" | "destructive"

const parser = lazy(async () => {
  const { Parser } = await import("web-tree-sitter")
  const { default: treeWasm } = await import("web-tree-sitter/tree-sitter.wasm" as string, {
    with: { type: "wasm" },
  })
  const assetPath = (asset: string) => {
    if (asset.startsWith("file://")) return fileURLToPath(asset)
    if (asset.startsWith("/") || /^[a-z]:/i.test(asset)) return asset
    return fileURLToPath(new URL(asset, import.meta.url))
  }
  await Parser.init({ locateFile: () => assetPath(treeWasm) })
  const { default: bashWasm } = await import("tree-sitter-bash/tree-sitter-bash.wasm" as string, {
    with: { type: "wasm" },
  })
  const language = await Language.load(assetPath(bashWasm))
  const result = new Parser()
  result.setLanguage(language)
  return result
})

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

function stripQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))
  ) {
    return value.slice(1, -1)
  }
  return value
}

function canonicalNode(node: SyntaxNode): unknown {
  if (node.childCount === 0) return node.isNamed ? [node.type, node.text] : node.type
  const children: unknown[] = []
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index)
    if (!child || child.type === "comment") continue
    children.push([node.fieldNameForChild(index) ?? "", canonicalNode(child)])
  }
  return [node.type, children]
}

const NON_ARGUMENT_NODE_TYPES = new Set([
  "variable_assignment",
  "file_redirect",
  "heredoc_redirect",
  "herestring_redirect",
  "comment",
])

function commandTokens(node: SyntaxNode): string[] {
  const result: string[] = []
  for (let index = 0; index < node.childCount; index += 1) {
    const child = node.child(index)
    if (!child || !child.isNamed || NON_ARGUMENT_NODE_TYPES.has(child.type)) continue
    result.push(stripQuotes(child.text))
  }
  return result
}

const ENV_VALUE_FLAGS = new Set([
  "-u",
  "--unset",
  "-C",
  "--chdir",
  "-a",
  "--argv0",
  "-S",
  "--split-string",
  "--block-signal",
  "--default-signal",
  "--ignore-signal",
])

function unwrapCommandWrappers(tokens: string[]): { executable: string; arguments: string[] } {
  let current = tokens
  while (current.length > 0) {
    const head = normalizeExecutableName(current[0]!)
    if (head === "env") {
      let index = 1
      while (index < current.length) {
        const token = current[index]!
        if (token === "--") {
          index += 1
          break
        }
        if (ENV_VALUE_FLAGS.has(token)) {
          index += 2
          continue
        }
        if (token.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
          index += 1
          continue
        }
        break
      }
      if (index >= current.length) break
      current = current.slice(index)
      continue
    }
    if (head === "command") {
      let index = 1
      let queryOnly = false
      while (index < current.length) {
        const token = current[index]!
        if (token === "--") {
          index += 1
          break
        }
        if (token === "-v" || token === "-V" || /^-p*[vV][pvV]*$/.test(token)) {
          queryOnly = true
          break
        }
        if (token === "-p") {
          index += 1
          continue
        }
        break
      }
      if (queryOnly || index >= current.length) break
      current = current.slice(index)
      continue
    }
    break
  }
  return { executable: current[0]!, arguments: current.slice(1) }
}

const WRITE_REDIRECT_OPERATORS = new Set([">", ">>", ">|", "&>", "&>>", "<>"])

export function normalizeExecutableName(executable: string): string {
  const base = executable.replace(/^.*[\\/]/, "").toLowerCase()
  return base.replace(/\.(exe|cmd|bat|ps1)$/i, "")
}

const UNCONDITIONAL_DESTRUCTIVE_EXECUTABLES = new Set([
  "mkfs",
  "fdisk",
  "sfdisk",
  "parted",
  "diskpart",
  "format-volume",
  "clear-disk",
  "initialize-disk",
  "stop-computer",
  "restart-computer",
  "shutdown",
  "reboot",
  "poweroff",
  "halt",
  "dropdb",
  "shred",
])

const READ_ONLY_SIMPLE_EXECUTABLES = new Set([
  "pwd",
  "whoami",
  "uname",
  "which",
  "where",
  "ls",
  "dir",
  "cat",
  "head",
  "tail",
  "wc",
  "stat",
  "get-location",
  "gl",
  "get-childitem",
  "gci",
  "get-content",
  "gc",
  "get-item",
  "gi",
  "test-path",
  "resolve-path",
  "select-string",
  "sls",
  "measure-object",
  "select-object",
  "where-object",
  "sort-object",
  "format-table",
  "format-list",
  "out-string",
])

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "blame",
  "describe",
])

function hasShortFlagChar(args: readonly string[], chars: string): boolean {
  for (const arg of args) {
    if (arg === "--") break
    if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 1) {
      const cluster = arg.slice(1)
      for (const ch of chars) {
        if (cluster.includes(ch)) return true
      }
    }
  }
  return false
}

function isDestructiveInvocation(inv: { executable: string; arguments: readonly string[] }): boolean {
  const exe = normalizeExecutableName(inv.executable)
  if (!exe) return false
  if (UNCONDITIONAL_DESTRUCTIVE_EXECUTABLES.has(exe) || exe.startsWith("mkfs.")) {
    return true
  }
  const lowerArgs = inv.arguments.map((a) => a.toLowerCase())

  if (exe === "rm") {
    if (
      hasShortFlagChar(inv.arguments, "rRf") ||
      lowerArgs.includes("--recursive") ||
      lowerArgs.includes("--force") ||
      lowerArgs.includes("--no-preserve-root") ||
      inv.arguments.some((a) => a === "/" || a === "/*" || a === "~")
    ) {
      return true
    }
  }

  if (exe === "remove-item" || exe === "ri" || exe === "del" || exe === "erase" || exe === "rd" || exe === "rmdir") {
    if (
      lowerArgs.some(
        (a) =>
          a === "-recurse" ||
          a === "-r" ||
          a === "-force" ||
          a === "-fo" ||
          a === "/s" ||
          a === "/q" ||
          a.startsWith("-recurse:") ||
          a.startsWith("-force:"),
      )
    ) {
      return true
    }
  }

  if (exe === "dd" && lowerArgs.some((a) => a.startsWith("of=/dev/"))) {
    return true
  }

  if (exe === "git") {
    // Skip leading global git flags like `-C <dir>`, `--no-pager`, `-c k=v`
    let subIdx = 0
    while (subIdx < inv.arguments.length) {
      const tok = inv.arguments[subIdx]!
      if (tok === "-C" || tok === "-c" || tok === "--git-dir" || tok === "--work-tree") {
        subIdx += 2
        continue
      }
      if (tok.startsWith("-")) {
        subIdx += 1
        continue
      }
      break
    }
    const sub = inv.arguments[subIdx]?.toLowerCase()
    const subArgs = inv.arguments.slice(subIdx + 1)
    const lowerSubArgs = subArgs.map((a) => a.toLowerCase())

    if (sub === "reset" && (lowerSubArgs.includes("--hard") || lowerSubArgs.includes("--merge"))) {
      return true
    }
    if (sub === "clean" && (hasShortFlagChar(subArgs, "f") || lowerSubArgs.includes("--force"))) {
      return true
    }
    if (
      sub === "push" &&
      (hasShortFlagChar(subArgs, "f") ||
        lowerSubArgs.some(
          (a) =>
            a === "--force" ||
            a === "--force-with-lease" ||
            a.startsWith("--force-with-lease=") ||
            a === "--force-if-includes" ||
            a === "--delete",
        ) ||
        subArgs.some((a) => a.startsWith("+") && a.length > 1))
    ) {
      return true
    }
    if (sub === "branch" && subArgs.includes("-D")) {
      return true
    }
    if (
      sub === "checkout" &&
      (hasShortFlagChar(subArgs, "f") || lowerSubArgs.includes("--force") || subArgs.includes("--"))
    ) {
      return true
    }
    if (
      sub === "restore" &&
      !lowerSubArgs.includes("--staged") &&
      (subArgs.includes(".") || lowerSubArgs.includes("--worktree") || hasShortFlagChar(subArgs, "W"))
    ) {
      return true
    }
  }

  if ((exe === "docker" || exe === "podman") && lowerArgs[0] === "system" && lowerArgs[1] === "prune") {
    return true
  }

  return false
}

function isReadOnlyInvocation(inv: { executable: string; arguments: readonly string[] }): boolean {
  const exe = inv.executable.toLowerCase()
  const args = inv.arguments
  if (!/^[a-z][a-z0-9-]*$/.test(exe)) return false
  if (args.some((arg) => /[$\x60]/.test(arg) || /^-(?:o|-output)/i.test(arg))) return false
  if (exe === "hostname" || exe === "date") return args.length === 0
  if (exe === "file") return args.every((arg) => !arg.startsWith("-") || /^-[biL]+$/.test(arg))
  if (READ_ONLY_SIMPLE_EXECUTABLES.has(exe)) return true
  if (exe !== "git") return false
  let index = 0
  while (args[index] === "--no-pager" || args[index] === "--no-optional-locks") index++
  const sub = args[index]
  const subArgs = args.slice(index + 1)
  if (!sub) return false
  if (sub === "branch") {
    return subArgs.every((arg) => ["--show-current", "--list", "-a", "--all", "-r", "--remotes", "-v", "-vv"].includes(arg))
  }
  if (sub === "remote") return subArgs.every((arg) => arg === "-v" || arg === "--verbose")
  if (!GIT_READ_ONLY_SUBCOMMANDS.has(sub)) return false
  // Admit known inspection switches only. Git accepts abbreviated long options,
  // external diff drivers, output paths and options that update the index.
  return subArgs.every((arg) => !arg.startsWith("-") ||
    /^(?:--|-[0-9]+|-n[0-9]*|-[sbpzuv]+|--(?:short|branch|porcelain(?:=v?[12])?|oneline|stat|name-only|name-status|cached|staged|no-color|no-ext-diff|no-textconv|no-patch|show-toplevel|abbrev-ref|verify|all|graph|decorate|max-count=[0-9]+))$/.test(arg))
}

function classifyShellSafety(input: {
  invocations: ReadonlyArray<{ executable: string; arguments: readonly string[] }>
  hasFileWriteRedirect: boolean
  parseMode: "ast" | "raw"
}): ShellSafetyTier {
  if (input.invocations.some((inv) => isDestructiveInvocation(inv))) {
    return "destructive"
  }
  if (
    input.parseMode === "ast" &&
    input.invocations.length > 0 &&
    !input.hasFileWriteRedirect &&
    input.invocations.every((inv) => isReadOnlyInvocation(inv))
  ) {
    return "read_only_safe"
  }
  return "standard"
}

function endpoint(value: string): string | undefined {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "")
    if (!host) return undefined
    return `${parsed.protocol}//${host}:${parsed.port || (parsed.protocol === "https:" ? "443" : "80")}${parsed.pathname}`
  } catch {
    return undefined
  }
}

function extractSubcommandAndArguments(semantic: readonly string[]): {
  subcommand: string[]
  remainingArguments: string[]
} {
  const positionalIndices: number[] = []
  const positionalTokens: string[] = []
  for (let i = 0; i < semantic.length && positionalTokens.length < 4; i += 1) {
    const token = semantic[i]!
    if (i === 0 || !token.startsWith("-")) {
      positionalIndices.push(i)
      positionalTokens.push(i === 0 ? normalizeExecutableName(token) || token : token)
    }
  }
  const understood = BashArity.prefix(positionalTokens)
  const consumed = new Set(positionalIndices.slice(0, understood.length))
  const remainingArguments = semantic.filter((_, idx) => !consumed.has(idx))
  return { subcommand: understood.slice(1), remainingArguments }
}

function rawShellScope(normalizedShell: string, workingDirectory: string, command: string): Record<string, unknown> {
  return {
    scope_type: "shell",
    parse_mode: "raw",
    safety_tier: "standard" as ShellSafetyTier,
    shell: normalizedShell,
    working_directory: workingDirectory,
    command_sha256: digest(command),
    commands: [],
    environment_names: [],
    pipeline_count: 0,
    redirects: [],
    endpoints: [],
  }
}

// The parser result depends only on the grammar and exact command. Never
// retain a working directory, policy decision or mutable syntax tree here.
const analyses = new AsyncLruCache<string, Awaited<ReturnType<typeof parseCommand>> & { length: number }>(64, {
  max: 2 * 1024 * 1024,
  size: (entry) => entry.length,
})

function freezeAnalysis<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freezeAnalysis(item)
    Object.freeze(value)
  }
  return value
}

function analyze(command: string, shell: string) {
  const detected = detectPersistentShellFlavor(shell)
  const flavor = detected === "posix" && !/(?:^|[\\/])(?:bash|sh|dash|zsh|ksh)(?:\.exe)?$/i.test(shell)
    ? "unsupported"
    : detected
  const parse = async () => freezeAnalysis({ ...(await parseCommand(command, flavor)), length: command.length })
  return analyses.load(`${flavor}:${command}`, parse)
}

type PathInvocation = {
  executable: string
  arguments: readonly string[]
  directoryTargets?: readonly string[]
}

const directoryCommands = new Set(["cd", "chdir", "set-location", "sl"])

export function directoryChangeTargets(invocation: PathInvocation): readonly string[] {
  if (invocation.directoryTargets) return invocation.directoryTargets
  if (!directoryCommands.has(invocation.executable.toLowerCase())) return []
  return invocation.arguments.map(arg => arg.replace(/^-(?:literal)?path:/i, "")).filter(arg => !arg.startsWith("-"))
}

// Keep paths relative to the launch directory so cached syntax never captures
// an instance. Redirects are opened before the command changes directory.
function pathSequence() {
  let directory: string | undefined = ""
  const resolve = (value: string) => {
    if (/[*?[\]{}$`~]/.test(value)) return
    const target = Filesystem.windowsPath(value)
    if (path.isAbsolute(target)) return target
    if (directory !== undefined) return directory ? path.join(directory, target) : value
  }
  return {
    redirect(value: string) {
      return resolve(value) ?? (directory !== undefined ? value : undefined)
    },
    advance<T extends PathInvocation>(invocation: T, uncertain: boolean): T & PathInvocation {
      const command = invocation.executable.toLowerCase()
      if (["pushd", "popd", "push-location", "pop-location"].includes(command)) directory = undefined
      if (!directoryCommands.has(command)) return invocation
      const targets = directoryChangeTargets(invocation)
      const target = targets.length === 1 && targets[0] ? resolve(targets[0]) : undefined
      directory = uncertain ? undefined : target
      return { ...invocation, directoryTargets: target ? [target] : [] }
    },
  }
}

export async function shellCommandAnalysis(command: string, options?: { shell?: string }) {
  const result = await analyze(command, options?.shell ?? Shell.acceptable())
  if ("error" in result) throw new Error(result.error)
  return result.analysis
}

export async function shellCommandInvocations(command: string) {
  return (await shellCommandAnalysis(command)).invocations
}

export async function canonicalShellScope(input: {
  command: string
  shell: string
  workingDirectory: string
}): Promise<Record<string, unknown>> {
  const shell = Filesystem.normalizePath(input.shell)
  const result = await analyze(input.command, input.shell)
  if ("error" in result) return rawShellScope(shell, input.workingDirectory, input.command)
  return {
    scope_type: "shell",
    parse_mode: "ast",
    safety_tier: result.analysis.safetyTier,
    shell,
    working_directory: input.workingDirectory,
    ...result.scope,
  }
}

async function parseCommand(command: string, flavor: ReturnType<typeof detectPersistentShellFlavor>) {
  if (flavor === "unsupported") return { error: "Permission shell scope requires a supported shell" }
  if (flavor === "powershell") {
    const ps = parsePowerShellCommandAst(command)
    if (!ps.ok)
      return { error: `Permission PowerShell scope requires a syntactically valid static command: ${ps.reason}` }
    const sequence = pathSequence()
    const fileWriteRedirectTargets: string[] = []
    // Use statement boundaries only when the parser confirms the exact same
    // invocation and redirect inventory, including quoted separators.
    const statements = command.split(/(?:;|\r?\n|&&|\|\|)/).filter(value => value.trim()).map(value => parsePowerShellCommandAst(value))
    const ordered = statements.every(item => item.ok) &&
      JSON.stringify(statements.flatMap(item => item.ok ? item.invocations : [])) === JSON.stringify(ps.invocations) &&
      JSON.stringify(statements.flatMap(item => item.ok ? item.redirects : [])) === JSON.stringify(ps.redirects)
    const invocations = (ordered ? statements : [ps]).flatMap(item => {
      if (!item.ok) return []
      for (const redirect of item.redirects) {
        if (!redirect.isFileWrite) continue
        const target = sequence.redirect(stripQuotes(redirect.target).trim())
        if (target) fileWriteRedirectTargets.push(target)
      }
      return item.invocations.map(invocation =>
        sequence.advance(invocation, !ordered || item.hasDynamicSyntax || item.pipelineCount > 0))
    })
    const commands = ps.invocations.map((inv) => {
      const semantic = [inv.executable, ...inv.arguments]
      const { subcommand, remainingArguments } = extractSubcommandAndArguments(semantic)
      return {
        executable: inv.executable,
        subcommand,
        argument_sha256: digest(remainingArguments),
      }
    })
    const redirects = ps.redirects.map((r) => ({
      operator_sha256: digest([r.operator]),
      target_sha256: digest(r.target),
    }))
    const endpoints = ps.literalTokens
      .map((tok) => endpoint(stripQuotes(tok)))
      .filter((value): value is string => Boolean(value))
      .sort()
    const safetyTier = classifyShellSafety({
      invocations: ps.invocations,
      hasFileWriteRedirect: ps.redirects.length > 0,
      parseMode: ps.hasDynamicSyntax ? "raw" : "ast",
    })
    return {
      analysis: {
        invocations,
        hasFileWriteRedirect: ps.hasFileWriteRedirect,
        fileWriteRedirectTargets,
        safetyTier,
      },
      scope: {
        ast_sha256: digest(ps.canonicalAst),
        commands,
        environment_names: ps.environmentNames,
        pipeline_count: ps.pipelineCount,
        redirects,
        endpoints,
      },
    }
  }

  const syntax = await parser().then((value) => value.parse(command))
  if (!syntax) {
    return { error: "Permission shell scope parser returned no syntax tree" }
  }
  try {
    if (syntax.rootNode.hasError) {
      return { error: "Permission shell scope requires a syntactically valid command" }
    }
    let wrapped = false
    const sequence = pathSequence()
    const steps: Array<{ end: number; apply: () => void }> = []
    const rawInvocations: Array<{ executable: string; arguments: string[]; directoryTargets?: readonly string[] }> = []
    const commands = syntax.rootNode.descendantsOfType("command").flatMap((node) => {
      if (!node) return []
      const tokens = commandTokens(node)
      if (tokens.length === 0) return []
      const unwrapped = unwrapCommandWrappers(tokens)
      if (tokens[0] !== unwrapped.executable) wrapped = true
      const statement = node.parent?.type === "redirected_statement" ? node.parent : node
      const uncertain = !["program", "list"].includes(statement.parent?.type ?? "") ||
        statement.parent?.children.some(child => child?.type === "||") === true
      steps.push({ end: statement.endIndex, apply: () => {
        rawInvocations.push(sequence.advance(unwrapped, uncertain))
      } })
      const semantic = [unwrapped.executable, ...unwrapped.arguments]
      const { subcommand, remainingArguments } = extractSubcommandAndArguments(semantic)
      return [{ executable: unwrapped.executable, subcommand, argument_sha256: digest(remainingArguments) }]
    })
    const environment_names = syntax.rootNode
      .descendantsOfType("variable_assignment")
      .flatMap((node) => (node ? [node.text.split("=", 1)[0]!] : []))
      .sort()
    let hasFileWriteRedirect = false
    const fileWriteRedirectTargets: string[] = []
    const redirects = syntax.rootNode
      .descendantsOfType(["file_redirect", "heredoc_redirect", "herestring_redirect"])
      .flatMap((node) => {
        if (!node) return []
        const target = node.namedChildren.filter((child): child is SyntaxNode => Boolean(child)).at(-1)?.text
        if (
          node.type === "file_redirect" &&
          node.children.some((child) => child && WRITE_REDIRECT_OPERATORS.has(child.type))
        ) {
          hasFileWriteRedirect = true
          const targetPath = target && stripQuotes(target).trim()
          const isWindowsNullDevice =
            process.platform === "win32" && Boolean(targetPath && /^(?:\\\\\.\\|\/\/\.\/)?nul$/i.test(targetPath))
          if (targetPath && targetPath !== "/dev/null" && !isWindowsNullDevice && !targetPath.startsWith("&")) {
            steps.push({ end: node.startIndex, apply: () => {
              const target = sequence.redirect(targetPath)
              if (target) fileWriteRedirectTargets.push(target)
            } })
          }
        }
        return [
          {
            operator_sha256: digest(node.children.filter(Boolean).map((child) => child!.type)),
            target_sha256: digest(target),
          },
        ]
      })
    for (const step of steps.sort((a, b) => a.end - b.end)) step.apply()
    const endpoints = syntax.rootNode
      .descendantsOfType(["word", "string", "raw_string"])
      .flatMap((node) =>
        node ? [endpoint(stripQuotes(node.text))].filter((value): value is string => Boolean(value)) : [],
      )
      .sort()
    const safetyTier = classifyShellSafety({
      invocations: rawInvocations,
      hasFileWriteRedirect: redirects.length > 0,
      parseMode: wrapped || environment_names.length || syntax.rootNode.descendantsOfType([
        "command_substitution", "process_substitution", "expansion", "simple_expansion", "function_definition",
      ]).length ? "raw" : "ast",
    })
    return {
      analysis: { invocations: rawInvocations, hasFileWriteRedirect, fileWriteRedirectTargets, safetyTier },
      scope: {
        ast_sha256: digest(canonicalNode(syntax.rootNode)),
        commands,
        environment_names,
        pipeline_count: syntax.rootNode.descendantsOfType("pipeline").length,
        redirects,
        endpoints,
      },
    }
  } finally {
    syntax.delete()
  }
}
