import { BashArity } from "@/permission/arity"
import { Filesystem } from "@/util/filesystem"
import { lazy } from "@/util/lazy"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { Language, type Node as SyntaxNode } from "web-tree-sitter"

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
  if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) {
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
    if (current[0] === "env") {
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
    if (current[0] === "command") {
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

export async function shellCommandAnalysis(command: string): Promise<{
  invocations: Array<{ executable: string; arguments: string[] }>
  hasFileWriteRedirect: boolean
}> {
  const syntax = await parser().then((value) => value.parse(command))
  if (!syntax) throw new Error("Permission shell scope parser returned no syntax tree")
  try {
    if (syntax.rootNode.hasError) throw new Error("Permission shell scope requires a syntactically valid command")
    const invocations = syntax.rootNode.descendantsOfType("command").flatMap((node) => {
      if (!node) return []
      const tokens = commandTokens(node)
      return tokens.length > 0 ? [unwrapCommandWrappers(tokens)] : []
    })
    const hasFileWriteRedirect = syntax.rootNode
      .descendantsOfType("file_redirect")
      .some((node) => Boolean(node?.children.some((child) => child && WRITE_REDIRECT_OPERATORS.has(child.type))))
    return { invocations, hasFileWriteRedirect }
  } finally {
    syntax.delete()
  }
}

export async function shellCommandInvocations(command: string): Promise<Array<{ executable: string; arguments: string[] }>> {
  return (await shellCommandAnalysis(command)).invocations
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
      positionalTokens.push(token)
    }
  }
  const understood = BashArity.prefix(positionalTokens)
  const consumed = new Set(positionalIndices.slice(0, understood.length))
  const remainingArguments = semantic.filter((_, idx) => !consumed.has(idx))
  return { subcommand: understood.slice(1), remainingArguments }
}

export async function canonicalShellScope(input: {
  command: string
  shell: string
  workingDirectory: string
}): Promise<Record<string, unknown>> {
  const syntax = await parser().then((value) => value.parse(input.command))
  const normalizedShell = Filesystem.normalizePath(input.shell)
  if (!syntax) {
    return {
      scope_type: "shell",
      parse_mode: "raw",
      shell: normalizedShell,
      working_directory: input.workingDirectory,
      command_sha256: digest(input.command),
      commands: [],
      environment_names: [],
      pipeline_count: 0,
      redirects: [],
      endpoints: [],
    }
  }
  try {
    if (syntax.rootNode.hasError) {
      return {
        scope_type: "shell",
        parse_mode: "raw",
        shell: normalizedShell,
        working_directory: input.workingDirectory,
        command_sha256: digest(input.command),
        commands: [],
        environment_names: [],
        pipeline_count: 0,
        redirects: [],
        endpoints: [],
      }
    }
    const commands = syntax.rootNode.descendantsOfType("command").flatMap((node) => {
      if (!node) return []
      const tokens = commandTokens(node)
      if (tokens.length === 0) return []
      const unwrapped = unwrapCommandWrappers(tokens)
      const semantic = [unwrapped.executable, ...unwrapped.arguments]
      const { subcommand, remainingArguments } = extractSubcommandAndArguments(semantic)
      return [{ executable: unwrapped.executable, subcommand, argument_sha256: digest(remainingArguments) }]
    })
    const environment_names = syntax.rootNode
      .descendantsOfType("variable_assignment")
      .flatMap((node) => (node ? [node.text.split("=", 1)[0]!] : []))
      .sort()
    const redirects = syntax.rootNode.descendantsOfType(["file_redirect", "heredoc_redirect", "herestring_redirect"]).flatMap((node) => {
      if (!node) return []
      const target = node.namedChildren.filter((child): child is SyntaxNode => Boolean(child)).at(-1)?.text
      return [{ operator_sha256: digest(node.children.filter(Boolean).map((child) => child!.type)), target_sha256: digest(target) }]
    })
    const endpoints = syntax.rootNode
      .descendantsOfType(["word", "string", "raw_string"])
      .flatMap((node) => (node ? [endpoint(stripQuotes(node.text))].filter((value): value is string => Boolean(value)) : []))
      .sort()
    return {
      scope_type: "shell",
      parse_mode: "ast",
      shell: normalizedShell,
      working_directory: input.workingDirectory,
      ast_sha256: digest(canonicalNode(syntax.rootNode)),
      commands,
      environment_names,
      pipeline_count: syntax.rootNode.descendantsOfType("pipeline").length,
      redirects,
      endpoints,
    }
  } finally {
    syntax.delete()
  }
}
