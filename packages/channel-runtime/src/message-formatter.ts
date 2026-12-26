import { truncateUnicode } from "@opencorvus-ai/channel-config"

const CHANNEL_DEBUG_TOOL_INPUT_ENV = "OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT"

type Env = Record<string, string | undefined>

type ToolInput = {
  command?: string
  filePath?: string
  name?: string
  action?: string
  mode?: string
  actions?: { kind?: string }[]
}

function bool(input: string | undefined) {
  if (!input) return false
  const value = input.trim().toLowerCase()
  return value === "1" || value === "true" || value === "yes" || value === "on"
}

function inputData(input: unknown): ToolInput {
  if (!input || typeof input !== "object") return {}
  return input as ToolInput
}

export function toolInputDebug(env: Env = {}) {
  return bool(env[CHANNEL_DEBUG_TOOL_INPUT_ENV])
}

export { polishText, splitText } from "@opencorvus-ai/channel-config"

export function isNativeTool(tool: string) {
  return tool.startsWith("computer_") || tool.startsWith("browser_")
}

/** Format a brief status message for important tool completions */
export function formatToolStatus(tool: string, input: unknown, env: Env = {}): string | null {
  const data = inputData(input)
  const debug = toolInputDebug(env)
  switch (tool) {
    case "bash": {
      if (!debug) return "`$ bash`"
      const cmd = data.command ?? ""
      const short = truncateUnicode(cmd, 80, "...")
      return `\`$ ${short}\``
    }
    case "edit":
      if (!debug) return "`edit`"
      return `\`edit ${data.filePath ?? "file"}\``
    case "write":
      if (!debug) return "`write`"
      return `\`write ${data.filePath ?? "file"}\``
    case "skill":
      if (!debug) return "`skill`"
      return `\`skill: ${data.name ?? "?"}\``
    default: {
      if (!isNativeTool(tool)) return null
      // Only report operation names. Text, URLs, expressions and targets can be private.
      const actions = Array.isArray(data.actions) ? data.actions.map((entry) => entry?.kind) : []
      const operations = actions.length ? actions : [data.action ?? data.mode]
      const names = operations.filter((name): name is string => typeof name === "string" && /^[a-z_]{1,40}$/.test(name))
      const suffix = names.length ? "." + names.slice(0, 3).join(", ") + (names.length > 3 ? "…" : "") : ""
      return `\`${tool}${suffix}\``
    }
  }
}
