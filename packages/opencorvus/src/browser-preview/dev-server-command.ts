import { canonicalBrowserPreviewUrl } from "./url-identity"

const FRONTEND_PACKAGE_MANAGERS = new Set(["npm", "pnpm", "bun", "yarn"])
const FRONTEND_EXEC_COMMANDS = new Set(["npx", "bunx"])
const PACKAGE_MANAGER_EXEC_SUBCOMMANDS = new Set(["exec", "dlx", "x"])
const FRONTEND_SERVER_SCRIPTS = new Set(["dev", "start", "serve", "preview"])
const DIRECT_FRONTEND_SERVER_COMMANDS = new Set([
  "astro",
  "next",
  "nuxt",
  "remix",
  "rsbuild",
  "svelte-kit",
  "vite",
  "vitepress",
  "webpack-dev-server",
])
const DIRECT_FRONTEND_SERVE_ONLY_COMMANDS = new Set(["angular", "ng"])
const DIRECT_FRONTEND_NON_SERVER_SUBCOMMANDS = new Set(["build", "check", "info", "lint", "test", "typecheck"])
const DIRECT_FRONTEND_INFORMATION_FLAGS = new Set(["--help", "--version", "-h", "-v"])
const OPTION_TAKES_VALUE = new Set([
  "-c",
  "-C",
  "-w",
  "--cwd",
  "--dir",
  "--filter",
  "--prefix",
  "--scope",
  "--workspace",
])
const COMMAND_SEPARATORS = new Set([";", "&", "&&", "||", "\n"])

function parseServerCommand(tokens: string[]) {
  const args: string[] = []
  let host: string | undefined
  let port: string | undefined
  for (let i = 0; i < tokens.length; i++) {
    const token = stripShellQuotes(tokens[i])
    if (!token || token === "--") continue
    if (!token.startsWith("-")) {
      args.push(normalizeCommandToken(token))
      continue
    }
    const equals = token.indexOf("=")
    const option = equals < 0 ? token : token.slice(0, equals)
    if (DIRECT_FRONTEND_INFORMATION_FLAGS.has(option)) return
    const isHost = option === "--host" || option === "-H"
    const isPort = option === "--port" || option === "-p"
    if (!isHost && !isPort && !OPTION_TAKES_VALUE.has(option)) continue
    const next = stripShellQuotes(tokens[i + 1] ?? "")
    let value: string | undefined
    if (equals >= 0) value = stripShellQuotes(token.slice(equals + 1))
    else if (next && !next.startsWith("-")) {
      value = next
      i++
    }
    if (isHost) host = value
    if (isPort) port = value
  }

  const [command, action] = args
  let target = 0
  if (FRONTEND_EXEC_COMMANDS.has(command)) target = 1
  if (FRONTEND_PACKAGE_MANAGERS.has(command)) {
    if (!PACKAGE_MANAGER_EXEC_SUBCOMMANDS.has(action)) {
      const script = action === "run" ? args[2] : action
      return FRONTEND_SERVER_SCRIPTS.has(script) ? { host, port } : undefined
    }
    target = 2
  }
  const executable = args[target]
  const subcommand = args[target + 1]
  if (DIRECT_FRONTEND_SERVE_ONLY_COMMANDS.has(executable)) return subcommand === "serve" ? { host, port } : undefined
  if (DIRECT_FRONTEND_SERVER_COMMANDS.has(executable) && !DIRECT_FRONTEND_NON_SERVER_SUBCOMMANDS.has(subcommand)) {
    return { host, port }
  }
}

export function isFrontendDevServerCommandTokens(tokens: string[]): boolean {
  return parseServerCommand(tokens) !== undefined
}

export function deriveBrowserPreviewUrlsFromDevServerCommand(command: string): string[] {
  const urls: string[] = []
  const seen = new Set<string>()
  for (const tokens of shellCommandTokenGroups(command)) {
    const parsed = parseServerCommand(tokens)
    if (!parsed?.port || !validPort(parsed.port)) continue
    const { port } = parsed
    const host = browserReachableHost(parsed.host)
    const normalized = canonicalBrowserPreviewUrl(`${host}:${port}`)
    if (!normalized) continue
    if (seen.has(normalized)) continue
    seen.add(normalized)
    urls.push(normalized)
  }
  return urls
}

function normalizeCommandToken(value: string) {
  const stripped = stripShellQuotes(value).split(/[\\/]/).pop() ?? ""
  return stripped.replace(/\.(?:cmd|exe|ps1)$/i, "").toLowerCase()
}

function validPort(value: string): boolean {
  const port = Number(value)
  return Number.isInteger(port) && port > 0 && port <= 65535
}

function browserReachableHost(value: string | undefined): string {
  const host = stripShellQuotes(value ?? "").trim()
  if (!host || host === "*") return "127.0.0.1"
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`
  return host
}

function shellCommandTokenGroups(command: string): string[][] {
  const groups: string[][] = []
  let current: string[] = []
  for (const token of shellTokens(command)) {
    if (COMMAND_SEPARATORS.has(token)) {
      if (current.length > 0) groups.push(current)
      current = []
      continue
    }
    current.push(token)
  }
  if (current.length > 0) groups.push(current)
  return groups
}

function shellTokens(command: string): string[] {
  const tokens: string[] = []
  let current = ""
  let quote: "'" | '"' | undefined
  for (let index = 0; index < command.length; index++) {
    const char = command[index]
    if (quote) {
      if (char === quote) {
        quote = undefined
      } else {
        current += char
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      continue
    }
    if (char === "\r") continue
    if (char === "\n" || /\s/.test(char)) {
      if (current) {
        tokens.push(current)
        current = ""
      }
      if (char === "\n") tokens.push("\n")
      continue
    }
    if (char === ";" || char === "&" || char === "|") {
      if (current) {
        tokens.push(current)
        current = ""
      }
      const next = command[index + 1]
      if ((char === "&" && next === "&") || (char === "|" && next === "|")) {
        tokens.push(char + next)
        index++
      } else {
        tokens.push(char)
      }
      continue
    }
    current += char
  }
  if (current) tokens.push(current)
  return tokens
}

function stripShellQuotes(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return ""
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}
