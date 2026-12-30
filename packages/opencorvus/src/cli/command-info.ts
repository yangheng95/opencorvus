// Shared by the root registry and commands also mounted by other entry points.
export const commands = {
  interactive: { command: "$0 [prompt..]", describe: "start an interactive assistant session" },
  run: { command: "run [message..]", describe: "run a headless turn (alias: exec)" },
  review: { command: "review [prompt..]", describe: "review uncommitted changes, a branch or a commit" },
  resume: { command: "resume [sessionID] [prompt..]", describe: "resume an assistant session" },
  fork: { command: "fork [sessionID] [prompt..]", describe: "fork an assistant session" },
  config: { command: "config [action] [key] [value]", describe: "inspect or edit configuration" },
  status: { command: "status", describe: "show workspace and server status" },
  github: { command: "github", describe: "manage GitHub agent" },
  pr: { command: "pr <number>", describe: "fetch and checkout a GitHub PR branch" },
  session: { command: "session", describe: "manage sessions" },
  export: { command: "export [sessionID]", describe: "export session data as JSON, Markdown, or text" },
  import: { command: "import <file>", describe: "import session data from JSON file" },
  stats: { command: "stats", describe: "show recorded usage and costs for existing sessions" },
  auth: { command: "auth", describe: "manage credentials" },
  models: { command: "models [provider]", describe: "list all available models" },
  project: { command: "project", describe: "list known projects" },
  agent: { command: "agent", describe: "list primary assistants" },
  squad: { command: "squad", describe: "list expert squads" },
  skill: { command: "skill", describe: "list available skills" },
  mcp: { command: "mcp", describe: "manage MCP (Model Context Protocol) servers" },
  doctor: { command: "doctor", describe: "diagnose CLI, server and desktop capabilities" },
  serve: { command: "serve", describe: "starts a headless opencorvus server" },
  acp: { command: "acp", describe: "start ACP (Agent Client Protocol) server" },
  mission: { command: "mission", describe: "create, dispatch, and observe Missions on a running server" },
  task: { command: "task", describe: "create, observe, and steer Tasks on a running server" },
  ledger: { command: "ledger", describe: "read the unified Mission, Task, and Chat Work Ledger on a running server" },
  permission: { command: "permission", describe: "review and decide operator permission requests on a running server" },
  question: { command: "question", describe: "list and answer pending assistant questions on a running server" },
  upgrade: { command: "upgrade [target]", describe: "upgrade opencorvus to the latest or a specific version" },
  uninstall: { command: "uninstall", describe: "uninstall opencorvus and remove all related files" },
  db: { command: "db", describe: "database tools" },
  debug: { command: "debug", describe: "debugging and troubleshooting tools" },
  generate: { command: "generate", describe: "generate the OpenAPI specification" },
} as const

export const externalCommands = {
  sandbox: { command: "sandbox <subcommand>", describe: "inspect and validate OS sandbox isolation" },
  completion: { command: "completion", describe: "generate shell completion script" },
} as const

export const mcpAuthCommand = "auth [name]"

export const sessionDeleteCommand = {
  command: "delete [sessionID]",
  aliases: ["rm", "remove"],
  confirmation: { name: "yes", option: { alias: "y", type: "boolean", default: false } },
} as const

export const mcpScanCommand = {
  command: "scan",
  aliases: ["discover"] as const,
} as const

export const authScanCommand = {
  command: "scan",
  aliases: ["discover"] as const,
} as const

export const jsonFlagSubcommands: Record<string, readonly MountedCommand[]> = {
  session: [
    { command: "list" },
    { command: "fork" },
    { command: "rewind" },
    { command: "rollout" },
    { command: "import-rollout" },
    { command: "context" },
  ],
  project: [{ command: "list", aliases: ["ls"] }],
  squad: [{ command: "list", aliases: ["ls"] }],
  mcp: [mcpScanCommand],
  auth: [authScanCommand],
  agent: [{ command: "list", aliases: ["ls"] }],
  skill: [{ command: "list", aliases: ["ls"] }],
  sandbox: [{ command: "check" }],
  db: [{ command: "doctor" }, { command: "repair" }],
}

export const formatJsonSubcommands: Record<string, readonly MountedCommand[]> = {
  session: [{ command: "list" }],
  project: [{ command: "list", aliases: ["ls"] }],
  squad: [{ command: "list", aliases: ["ls"] }],
  skill: [{ command: "list", aliases: ["ls"] }],
}

/** Single-source machine-output capability descriptor consumed by argument scanning and structured error reporting. */
export const cliOutputCapabilities = {
  formatJsonCommands: ["task", "mission", "ledger", "permission", "question", "export", "models", "stats"] as const,
  defaultJsonCommands: ["export"] as const,
  jsonFlagCommands: [
    "fork",
    "resume",
    "config",
    "status",
    "doctor",
    "models",
    "stats",
    "task",
    "mission",
    "ledger",
    "permission",
    "question",
  ] as const,
  formatJsonSubcommands,
  jsonFlagSubcommands,
} as const

type MountedCommand = { command?: string | readonly string[]; aliases?: string | readonly string[] }

export function commandName(spec: string) {
  return spec.split(" ")[0]!
}

export function commandNames(modules: readonly MountedCommand[]) {
  const names = new Set<string>()
  for (const { command, aliases } of modules) {
    for (const value of [command, aliases]) {
      for (const spec of typeof value === "string" ? [value] : value ?? []) {
        const name = commandName(spec)
        if (name && name !== "$0") names.add(name)
      }
    }
  }
  return names
}

export function registeredCommandNames(): string[] {
  const names = commandNames([...Object.values(commands), ...Object.values(externalCommands)])
  names.add("exec")
  return [...names].sort()
}
