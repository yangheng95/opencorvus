import { BusEvent } from "@/bus/bus-event"
import type { ConversationExperience } from "@/chat/identity"
import { ConversationCapability } from "@/conversation/capability"
import path from "node:path"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Config } from "../config/config"
import { ConfigMarkdown } from "../config/markdown"
import { Instance } from "../project/instance"
import { Identifier } from "../id/id"
import PROMPT_INITIALIZE from "./template/initialize.txt"
import PROMPT_REVIEW from "./template/review.txt"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { MCP } from "../mcp"
import { NotFoundError } from "../storage/db"
import { Flag } from "@/flag/flag"
import { claudeHome, codexHome } from "@/util/external-homes"
import { Filesystem } from "@/util/filesystem"
import { Glob } from "@/util/glob"
import { Log } from "@/util/log"
import { entries, values as objectValues } from "@/util/object"

export namespace Command {
  export const Event = {
    Executed: BusEvent.define(
      "command.executed",
      z.object({
        name: z.string(),
        sessionID: Identifier.schema("session"),
        arguments: z.string(),
        messageID: Identifier.schema("message"),
      }),
    ),
  }

  const Metadata = z.object({
    name: z.string(),
    description: z.string().optional(),
    agent: z.string().optional(),
    model: z.string().optional(),
    builtin: z.boolean().optional(),
    hints: z.array(z.string()),
  })
  const LocalInfo = Metadata.extend({ source: z.literal("command").optional(), template: z.string() })
  const PromptArgument = z.object({
    name: z.string(),
    description: z.string().optional(),
    required: z.boolean().optional(),
  })
  const McpInfo = Metadata.extend({
    source: z.literal("mcp"),
    arguments: z.array(PromptArgument),
    template: z.string().optional().describe("Template text for a remote prompt that takes no arguments"),
  })
  export const CatalogEntry = Metadata.pick({ name: true, description: true, builtin: true, hints: true }).extend({
    arguments: McpInfo.shape.arguments.optional(),
  })
  export const Info = z.union([LocalInfo, McpInfo]).meta({ ref: "Command" })

  export type Info = z.infer<typeof Info>
  export type McpDefinition = Omit<z.infer<typeof McpInfo>, "template"> & {
    readTemplate(args: Record<string, string>): Promise<string>
  }
  export type LocalDefinition = z.infer<typeof LocalInfo> & { worktree?: string }
  type Definition = LocalDefinition | McpDefinition

  export const ProjectionChangedError = NamedError.create(
    "CommandProjectionChangedError",
    z.object({ command: z.string(), message: z.string() }),
  )
  export const ArgumentsError = NamedError.create(
    "CommandArgumentsError",
    z.object({
      command: z.string(),
      reason: z.enum(["missing_required", "invalid"]),
      missing: z.array(z.string()).optional(),
      message: z.string(),
    }),
  )
  export const InvalidDefinitionError = NamedError.create(
    "CommandInvalidDefinitionError",
    z.object({
      command: z.string(),
      file: z.string(),
      message: z.string(),
    }),
  )

  const templatePlaceholder = /\$(ARGUMENTS\b|0*[1-9]\d*)|\$\{path\}/g

  // Only declarations are parsed. A bound path and user arguments are both literal data.
  export function substitute(value: string, worktree?: string, argument?: (marker: string, name: string) => string) {
    return value.replaceAll(templatePlaceholder, (marker, name) =>
      name === undefined ? worktree ?? marker : argument?.(marker, name) ?? marker,
    )
  }

  // Group whole arguments only. Doubling embedded quotes leaves backslashes
  // literal, including the final separator in a quoted Windows path.
  const argument = /"((?:[^"]|"")*)"(?=\s|$)|'([^']*)'(?=\s|$)|\[Image\s+\d+\]|\S+/gi

  export function parseArguments(text: string) {
    return Array.from(text.matchAll(argument), ([token, double, single]) => double?.replaceAll('""', '"') ?? single ?? token)
  }

  export function formatArguments(words: readonly string[]) {
    // An opening bracket could otherwise form an image reference across two words.
    return words.map(word => !word || /\s|^["'\[]/.test(word) ? `"${word.replaceAll('"', '""')}"` : word).join(" ")
  }

  export function hints(template: string): string[] {
    const markers = new Set<string>()
    for (const [marker, name] of template.matchAll(templatePlaceholder)) {
      if (name) markers.add(marker)
    }
    const raw = markers.delete("$ARGUMENTS")
    const result = [...markers].sort(
      (left, right) => Number(left.slice(1)) - Number(right.slice(1)) || left.localeCompare(right),
    )
    if (raw) result.push("$ARGUMENTS")
    return result
  }

  export const Default = {
    INIT: "init",
    REVIEW: "review",
  } as const

  const log = Log.create({ service: "command" })

  async function loadExternalCommandDirectory(rootDir: string, target: Record<string, Definition>, requested?: string) {
    if (!(await Filesystem.isDir(rootDir))) return
    let matches: string[]
    try {
      matches = await Glob.scan("**/*.md", {
        cwd: rootDir,
        absolute: true,
        include: "file",
        dot: true,
        symlink: true,
      })
    } catch (error) {
      log.warn("failed to scan external command directory", {
        rootDir,
        error: error instanceof Error ? error.message : String(error),
      })
      return
    }
    for (const item of matches.sort()) {
      try {
        const relative = path.relative(rootDir, item).replaceAll("\\", "/")
        const ext = path.posix.extname(relative)
        const name = (ext ? relative.slice(0, -ext.length) : relative).trim()
        if (!name || (requested !== undefined && name !== requested)) continue
        const raw = await Filesystem.readText(item)
        const stripped = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
        const parsed = /^---[ \t]*\r?\n/.test(stripped)
          ? ConfigMarkdown.parseText(stripped, item)
          : { data: {} as Record<string, unknown>, content: stripped }
        const template = parsed.content.trim()
        if (!template) continue
        const data =
          parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
            ? (parsed.data as Record<string, unknown>)
            : {}
        const description =
          typeof data.description === "string" && data.description.trim()
            ? data.description.trim()
            : typeof data["argument-hint"] === "string" && data["argument-hint"].trim()
              ? data["argument-hint"].trim()
              : undefined
        target[name] = {
          name,
          ...(description ? { description } : {}),
          source: "command",
          template,
          hints: hints(template),
        }
      } catch (error) {
        log.warn("ignored invalid external command template", {
          path: item,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  async function loadExternalCommands(target: Record<string, Definition>, requested?: string) {
    const roots = [path.join(codexHome(), "prompts")]
    if (!Flag.OPENCORVUS_DISABLE_CLAUDE_CODE) roots.push(path.join(claudeHome(), "commands"))
    const current = Instance.current()
    if (current && !Flag.OPENCORVUS_DISABLE_CLAUDE_CODE && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
      const projectClaudeRoots = await Array.fromAsync(
        Filesystem.up({
          targets: [".claude"],
          start: current.directory,
          stop: current.worktree,
        }),
      )
      for (const root of projectClaudeRoots.reverse()) roots.push(path.join(root, "commands"))
    }
    for (const root of roots) await loadExternalCommandDirectory(root, target, requested)
  }

  export function initialization(): LocalDefinition & { worktree: string } {
    return {
      name: Default.INIT,
      description: "create/update AGENTS.md",
      builtin: true,
      source: "command",
      template: PROMPT_INITIALIZE,
      worktree: Instance.worktree,
      hints: hints(PROMPT_INITIALIZE),
    }
  }

  type Scope = { sessionID?: string; experience?: ConversationExperience }

  async function definitions(requested?: string, { sessionID, experience }: Scope = {}) {
    const { config: cfg, commandDiagnostics } = await Config.getForProjectRuntimeState()

    const result: Record<string, Definition> = Object.create(null)
    // Preserve catalog order. A named lookup needs external files only if no higher-priority source owns it.
    if (requested === undefined) await loadExternalCommands(result)
    result[Default.INIT] = initialization()
    result[Default.REVIEW] = {
      name: Default.REVIEW,
      description: "review changes [commit|branch|pr], defaults to uncommitted",
      builtin: true,
      source: "command",
      template: PROMPT_REVIEW,
      hints: hints(PROMPT_REVIEW),
    }

    for (const [name, command] of entries((cfg.command ?? {}) as NonNullable<Config.Info["command"]>)) {
      if (requested !== undefined && requested !== name) continue
      result[name] = {
        name,
        agent: command.agent,
        model: command.model,
        description: command.description,
        source: "command",
        template: command.template,
        hints: hints(command.template),
      }
    }
    for (const name of Object.keys(commandDiagnostics)) {
      if (requested !== undefined && requested !== name) continue
      // A malformed higher-priority command override must shadow lower/built-in
      // definitions instead of silently executing the built-in prompt.
      delete result[name]
    }
    // Filter by the bound connection, not the public command name. Attached
    // prompts belong to their host session, not to project assignments.
    const prompts = await MCP.prompts(cfg)
    if (experience) {
      const assigned = new Set(await ConversationCapability.effectiveMcpServerRefs(cfg, experience))
      for (const [name, prompt] of entries(prompts)) {
        if (!assigned.has(prompt.client)) delete prompts[name]
      }
    }
    for (const [name, prompt] of entries({ ...prompts, ...sessionID ? HostSessionMcpRuntime.attachedPrompts(sessionID) : {} })) {
      if (requested !== undefined && requested !== name) continue
      const argumentsInfo = prompt.arguments ?? []
      result[name] = {
        name,
        source: "mcp",
        description: prompt.description,
        arguments: argumentsInfo,
        readTemplate(args) {
          return prompt.read(args).then(
            (template) =>
              template.messages
                .map((message) => {
                  const content = message.content
                  if (content.type === "text") return content.text
                  if (
                    content.type === "resource" &&
                    content.resource &&
                    "text" in content.resource &&
                    typeof content.resource.text === "string"
                  ) {
                    return content.resource.text
                  }
                  throw new Error(`MCP prompt "${name}" returned unsupported content type "${content.type}".`)
                })
                .join("\n"),
            (error) => {
              if (!(error instanceof MCP.CatalogBindingStaleError)) throw error
              throw new ProjectionChangedError(
                { command: name, message: `Command ${JSON.stringify(name)} changed while its template was being read.` },
                { cause: error },
              )
            },
          )
        },
        hints: argumentsInfo.map((_, i) => `$${i + 1}`),
      }
    }

    if (requested !== undefined && !Object.hasOwn(result, requested) && !Object.hasOwn(commandDiagnostics, requested)) {
      await loadExternalCommands(result, requested)
    }
    return result
  }

  export async function find(name: string, scope?: Scope): Promise<Definition | undefined> {
    return (await definitions(name, scope))[name]
  }

  export async function get(name: string, scope?: Scope) {
    const command = await find(name, scope)
    if (command) return command
    const { commandDiagnostics } = await Config.getForProjectRuntimeState()
    const invalid = commandDiagnostics[name]
    if (invalid) {
      throw new InvalidDefinitionError({
        command: name,
        file: invalid.file,
        message: `Command ${JSON.stringify(name)} in ${invalid.file} is invalid: ${invalid.message}`,
      })
    }
    throw new NotFoundError({ message: `Command not found: ${name}` })
  }

  export async function resolveInfo(name: string, scope?: Scope): Promise<Info> {
    const definition = await get(name, scope)
    if (definition.source !== "mcp") {
      const { worktree, ...command } = definition
      if (worktree) command.template = substitute(command.template, worktree)
      return command
    }
    const { readTemplate, ...command } = definition
    if (command.arguments.length) return command
    try {
      return { ...command, template: await readTemplate({}) }
    } catch (error) {
      log.warn("MCP command template unavailable", {
        command: command.name,
        error: error instanceof Error ? error.message : String(error),
      })
      return command
    }
  }

  export async function catalog(scope?: Scope) {
    return objectValues(await definitions(undefined, scope)).map((definition) => ({
      name: definition.name,
      description: definition.description,
      ...(definition.builtin ? { builtin: true } : {}),
      hints: definition.hints,
      arguments: definition.source === "mcp" ? definition.arguments : undefined,
    }))
  }

  export async function list(scope?: Scope): Promise<Info[]> {
    const available = objectValues(await definitions(undefined, scope))
    return Promise.all(
      available.map(async (definition) => {
        if (definition.source !== "mcp") {
          const { worktree, ...command } = definition
          if (worktree) command.template = substitute(command.template, worktree)
          return command
        }
        const { readTemplate, ...command } = definition
        if (command.arguments.length) return command
        try {
          return { ...command, template: await readTemplate({}) }
        } catch (error) {
          log.warn("MCP command template unavailable", {
            command: command.name,
            error: error instanceof Error ? error.message : String(error),
          })
          return command
        }
      }),
    )
  }
}
