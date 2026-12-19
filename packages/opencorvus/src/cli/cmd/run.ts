import { ExitCode } from "../exit"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import path from "path"
import { pathToFileURL } from "node:url"
import { UI } from "../ui"
import { cmd } from "./cmd"
import { Flag } from "../../flag/flag"
import { EOL } from "os"
import type { OpenCorvusClient, PermissionRequest, ToolPart } from "@opencorvus-ai/sdk"
import { Identifier } from "../../id/id"
import type { CapabilityRules } from "../../capability/rules"
import type { Tool } from "../../tool/tool"
import type { GlobTool } from "../../tool/glob"
import type { SearchCodeTool } from "../../tool/grep"
import type { ListTool } from "../../tool/ls"
import type { ReadTool } from "../../tool/read"
import type { WebFetchTool } from "../../tool/webfetch"
import type { EditTool } from "../../tool/edit"
import type { WriteTool } from "../../tool/write"
import type { ExternalCodeSearchTool } from "../../tool/codesearch"
import type { WebSearchTool } from "../../tool/websearch"
import type { SkillTool } from "../../tool/skill"
import type { BashTool } from "../../tool/bash"
import type { TodoTool } from "../../tool/todo"
import { runErrorObject, writeRunError } from "../run-error"
import { FormatError } from "../error"

type ToolProps<T extends Tool.Info> = {
  input: Tool.InferParameters<T>
  metadata: Tool.InferMetadata<T>
  part: ToolPart
}

function props<T extends Tool.Info>(part: ToolPart): ToolProps<T> {
  const state = part.state
  return {
    input: state.input as Tool.InferParameters<T>,
    metadata: ("metadata" in state ? state.metadata : {}) as Tool.InferMetadata<T>,
    part,
  }
}

type Inline = {
  icon: string
  title: string
  description?: string
}

function inline(info: Inline) {
  const suffix = info.description ? UI.Style.TEXT_DIM + ` ${info.description}` + UI.Style.TEXT_NORMAL : ""
  UI.println(UI.Style.TEXT_NORMAL + info.icon, UI.Style.TEXT_NORMAL + info.title + suffix)
}

function block(info: Inline, output?: string) {
  UI.empty()
  inline(info)
  if (!output?.trim()) return
  UI.println(output)
  UI.empty()
}

function renderToolPartDefault(part: ToolPart) {
  const state = part.state
  const input = "input" in state ? state.input : undefined
  const title =
    ("title" in state && state.title ? state.title : undefined) ||
    (input && typeof input === "object" && Object.keys(input).length > 0 ? JSON.stringify(input) : "Unknown")
  inline({
    icon: "⚙",
    title: `${part.tool} ${title}`,
  })
}

function glob(info: ToolProps<typeof GlobTool>) {
  const root = info.input.path ?? ""
  const label =
    Array.isArray(info.input.patterns) && info.input.patterns.length > 0
      ? info.input.patterns.join(", ")
      : (info.input.pattern ?? "")
  const title = `Glob "${label}"`
  const suffix = root ? `in ${normalizePath(root)}` : ""
  const num = info.metadata.count
  const description =
    num === undefined ? suffix : `${suffix}${suffix ? " · " : ""}${num} ${num === 1 ? "match" : "matches"}`
  inline({
    icon: "✱",
    title,
    ...(description && { description }),
  })
}

function searchCode(info: ToolProps<typeof SearchCodeTool>) {
  const root = info.input.path ?? ""
  const title = `Search Code "${info.input.pattern}"`
  const suffix = root ? `in ${normalizePath(root)}` : ""
  const num = info.metadata.matches
  const description =
    num === undefined ? suffix : `${suffix}${suffix ? " · " : ""}${num} ${num === 1 ? "match" : "matches"}`
  inline({
    icon: "✱",
    title,
    ...(description && { description }),
  })
}

function list(info: ToolProps<typeof ListTool>) {
  const dir = info.input.path ? normalizePath(info.input.path) : ""
  inline({
    icon: "→",
    title: dir ? `List ${dir}` : "List",
  })
}

function read(info: ToolProps<typeof ReadTool>) {
  if ("files" in info.input) {
    const names = info.input.files.map((item) => normalizePath(typeof item === "string" ? item : item.filePath))
    const label = names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2} more`
    const missing = "missingIndexes" in info.metadata ? info.metadata.missingIndexes : undefined
    inline({
      icon: "→",
      title: `Read ${label}`,
      ...(Array.isArray(missing) && missing.length ? { description: `Not found: ${missing.map((index) => names[index]).join(", ")}` } : {}),
    })
    return
  }
  const file = normalizePath(info.input.filePath)
  const pairs = Object.entries(info.input).filter(([key, value]) => {
    if (key === "filePath") return false
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
  })
  const description = pairs.length ? `[${pairs.map(([key, value]) => `${key}=${value}`).join(", ")}]` : undefined
  inline({
    icon: "→",
    title: `Read ${file}`,
    ...(description && { description }),
  })
}

function write(info: ToolProps<typeof WriteTool>) {
  block(
    {
      icon: "←",
      title: `Write ${normalizePath(info.input.filePath)}`,
    },
    info.part.state.status === "completed" ? info.part.state.output : undefined,
  )
}

function webfetch(info: ToolProps<typeof WebFetchTool>) {
  inline({
    icon: "%",
    title: `WebFetch ${info.input.url}`,
  })
}

function edit(info: ToolProps<typeof EditTool>) {
  const title = normalizePath(info.input.filePath)
  const diff = info.metadata.diff
  block(
    {
      icon: "←",
      title: `Edit ${title}`,
    },
    diff,
  )
}

function externalCodeSearch(info: ToolProps<typeof ExternalCodeSearchTool>) {
  inline({
    icon: "◇",
    title: `External Code Search "${info.input.query}"`,
  })
}

function websearch(info: ToolProps<typeof WebSearchTool>) {
  inline({
    icon: "◈",
    title: `Exa Web Search "${info.input.query}"`,
  })
}

function skill(info: ToolProps<typeof SkillTool>) {
  const rawInput = info.part.state.input
  const input: Record<string, unknown> =
    rawInput && typeof rawInput === "object" && !Array.isArray(rawInput) ? (rawInput as Record<string, unknown>) : {}
  const name = typeof input.name === "string" && input.name.trim().length > 0 ? input.name : "unknown"
  inline({
    icon: "→",
    title: `Skill "${name}"`,
  })
}

function bash(info: ToolProps<typeof BashTool>) {
  const output = info.part.state.status === "completed" ? info.part.state.output?.trim() : undefined
  block(
    {
      icon: "$",
      title: `${info.input.command}`,
    },
    output,
  )
}

function todo(info: ToolProps<typeof TodoTool>) {
  const todos =
    info.input.action === "write"
      ? info.input.todos
      : info.part.state.status === "completed"
        ? info.metadata.todos
        : []
  block(
    {
      icon: "#",
      title: "Todos",
    },
    todos
      .map(
        (item: { status: string; content: string }) => `${item.status === "completed" ? "[x]" : "[ ]"} ${item.content}`,
      )
      .join("\n"),
  )
}

function normalizePath(input?: string) {
  if (!input) return ""
  if (path.isAbsolute(input)) return path.relative(process.cwd(), input) || "."
  return input
}

export async function resolveRunAgent(agent?: string) {
  if (!agent) return undefined
  const { PrimaryAssistantRegistry } = await import("../../agent/primary-assistant-registry")
  if (!PrimaryAssistantRegistry.isID(agent)) throw new Error(`agent "${agent}" is not a primary assistant`)
  return agent
}

export const RunCommand = cmd({
  ...commands.run,
  builder: (yargs: Argv) => {
    return yargs
      .positional("message", {
        describe: "message to send",
        type: "string",
        array: true,
        default: [],
      })
      .option("command", {
        describe: "the command to run, use message for args",
        type: "string",
      })
      .option("continue", {
        alias: ["c"],
        describe: "continue the last root session in this project (exclusive with --session)",
        type: "boolean",
      })
      .option("session", {
        alias: ["s"],
        describe: "session id to continue (exclusive with --continue)",
        type: "string",
      })
      .option("fork", {
        describe: "fork the session before continuing (requires --continue or --session)",
        type: "boolean",
      })
      .option("model", {
        type: "string",
        alias: ["m"],
        describe: "model to use in the format of provider/model",
      })
      .option("agent", {
        type: "string",
        describe: "agent to use",
      })
      .option("format", {
        type: "string",
        choices: ["default", "json"],
        default: "default",
        describe: "format: default (formatted) or json (raw JSON events)",
      })
      .option("file", {
        alias: ["f"],
        type: "string",
        array: true,
        requiresArg: true,
        describe: "file(s) to attach to message",
      })
      .option("title", {
        type: "string",
        describe: "title for the session (uses truncated prompt if no value provided)",
      })
      .option("attach", {
        type: "string",
        describe: "attach to a running opencorvus server (e.g., http://localhost:7878)",
      })
      .option("dir", {
        type: "string",
        describe: "directory to run in, path on remote server if attaching",
      })
      .option("variant", {
        type: "string",
        describe: "model variant (provider-specific reasoning effort, e.g., high, max, minimal)",
      })
      .option("thinking", {
        type: "boolean",
        describe: "show thinking blocks",
        default: false,
      })
      .check((args) => {
        for (const name of ["attach", "dir", "model", "agent", "variant", "command"] as const) {
          const value = args[name]
          if (value !== undefined && (typeof value !== "string" || !value.trim())) {
            throw new Error(`--${name} requires one non-empty value`)
          }
        }
        if (args.file?.some(path => !path.trim())) throw new Error("--file requires a path")
        if (Array.isArray(args.title)) throw new Error("--title accepts one value")
        if (args.session !== undefined) {
          if (args.continue) throw new Error("Cannot combine --continue and --session")
          if (!Identifier.schema("session").safeParse(args.session).success) {
            throw new Error("--session requires a valid session ID")
          }
        }
        if (args.fork && !args.continue && !args.session) {
          throw new Error("--fork requires --continue or --session")
        }
        return true
      })
  },
  handler: async (args) => {
    const { Filesystem } = await import("../../util/filesystem")
    const { createOpenCorvusClient } = await import("@opencorvus-ai/sdk")
    const { Command } = await import("../../command")
    const { deriveFileTitle, deriveTitle } = await import("../../title/derive")
    const { Provider } = await import("../../provider/provider")
    const { renderToolFailureCause } = await import("@/session/tool-failure-cause")
    const { inProcessRunClientOptions, runRequest } = await import("./run-client")
    const { runFileMime } = await import("./run-file")
    const { durablePendingPermissionsForSession } = await import("@/permission/pending-projection")
    let sessionID: string | undefined
    try {
      const words = [...args.message, ...(args["--"] || [])]
      const positional = args.command ? Command.formatArguments(words) : words.join(" ")

      const directory = (() => {
        if (!args.dir) return undefined
        if (args.attach) return args.dir
        try {
          process.chdir(args.dir)
          return process.cwd()
        } catch {
          throw new Error("Failed to change directory to " + args.dir)
        }
      })()

      const files: { type: "file"; url: string; filename: string; mime: string }[] = []
      for (const filePath of args.file ?? []) {
        const resolvedPath = path.resolve(process.cwd(), filePath)
        if (!(await Filesystem.exists(resolvedPath))) {
          throw new Error(`File not found: ${filePath}`)
        }
        files.push({
          type: "file",
          url: pathToFileURL(resolvedPath).href,
          filename: path.basename(resolvedPath),
          mime: await runFileMime(resolvedPath),
        })
      }

      const piped = process.stdin.isTTY ? "" : await Bun.stdin.text()
      const message = [positional, piped].filter(Boolean).join("\n")

      const text = message.trim() ? { type: "text" as const, text: message } : undefined
      if (!text && !files.length && !args.command) {
        throw new Error("You must provide a message, a file, or a command")
      }

      const rules: CapabilityRules.Ruleset = [
        {
          permission: "question",
          action: "deny",
          pattern: "*",
        },
      ]

      async function session(sdk: OpenCorvusClient, signal?: AbortSignal) {
        const baseID = args.continue
          ? (await runRequest("session.list", sdk.session.list({ roots: "true", limit: 1 }, { signal })))[0]?.id
          : args.session

        if (args.fork && !baseID) throw new Error("No root session to fork in this project")
        if (baseID && !args.fork) return baseID
        let title = args.title
        if (title === "") title = text ? deriveTitle(text.text) : deriveFileTitle(files[0]?.filename ?? "")
        if (baseID) {
          const forked = await runRequest(
            "session.fork",
            sdk.session.fork(
              {
                sessionID: baseID,
                ...(title ? { title } : {}),
              },
              { signal },
            ),
          )
          return forked.id
        }

        const result = await runRequest(
          "session.create",
          sdk.session.create({ kind: "assistant", title, permission: rules }, { signal }),
        )
        return result.id
      }

      async function execute(sdk: OpenCorvusClient) {
        const eventAbort = new AbortController()
        const requestAbort = new AbortController()
        const stallMs = (() => {
          const raw = Number(process.env.OPENCORVUS_RUN_STALL_TIMEOUT_MS ?? "300000")
          if (!Number.isFinite(raw)) return 300_000
          if (raw <= 0) return 0
          return Math.floor(raw)
        })()

        function tool(part: ToolPart) {
          try {
            if (part.tool === "bash") return bash(props<typeof BashTool>(part))
            if (part.tool === "glob") return glob(props<typeof GlobTool>(part))
            if (part.tool === "search_code") return searchCode(props<typeof SearchCodeTool>(part))
            if (part.tool === "list") return list(props<typeof ListTool>(part))
            if (part.tool === "read") return read(props<typeof ReadTool>(part))
            if (part.tool === "write") return write(props<typeof WriteTool>(part))
            if (part.tool === "webfetch") return webfetch(props<typeof WebFetchTool>(part))
            if (part.tool === "edit") return edit(props<typeof EditTool>(part))
            if (part.tool === "external_code_search") {
              return externalCodeSearch(props<typeof ExternalCodeSearchTool>(part))
            }
            if (part.tool === "websearch") return websearch(props<typeof WebSearchTool>(part))
            if (part.tool === "todo") return todo(props<typeof TodoTool>(part))
            if (part.tool === "skill") return skill(props<typeof SkillTool>(part))
            return renderToolPartDefault(part)
          } catch {
            return renderToolPartDefault(part)
          }
        }

        function emit(type: string, data: Record<string, unknown>) {
          if (args.format === "json") {
            process.stdout.write(JSON.stringify({ type, timestamp: Date.now(), sessionID, ...data }) + EOL)
            return true
          }
          return false
        }

        let error: unknown
        let last = Date.now()
        const messageID = Identifier.ascending("message")
        const connected = Promise.withResolvers<void>()

        async function loop() {
          const events = await sdk.event.subscribe(
            {},
            {
              signal: eventAbort.signal,
              sseMaxRetryAttempts: 1,
              onSseError(cause) {
                if (!eventAbort.signal.aborted) throw cause
              },
            },
          )
          const toggles = new Map<string, boolean>()
          const projectedPermissions = new Set<string>()
          const pendingAtAttach = new Map<string, { messageID: string; toolCallID: string }>()
          const pendingPermissions = () =>
            durablePendingPermissionsForSession({ sdk, sessionID: sessionID!, directory, signal: eventAbort.signal })
          const projectPermission = (current: PermissionRequest, attaching = false) => {
            projectedPermissions.add(current.id)
            if (attaching) pendingAtAttach.set(current.id, current)
            if (
              emit("permission_requested", {
                permission: {
                  requestID: current.id,
                  toolName: current.toolName,
                  summary: current.summary,
                },
              })
            ) {
              return
            }
            UI.println(
              UI.Style.TEXT_WARNING_BOLD + "!",
              UI.Style.TEXT_NORMAL +
                `permission requested: ${current.toolName} — ${current.summary}; waiting for operator reply`,
            )
          }
          for await (const event of events.stream) {
            if (event.type === "server.connected") {
              // The SDK connects on iteration. Decisions made during this read are now queued on the stream.
              for (const permission of await pendingPermissions()) projectPermission(permission, true)
              if (!pendingAtAttach.size) connected.resolve()
              continue
            }
            const eventSessionID =
              "sessionID" in event.properties
                ? event.properties.sessionID
                : event.type === "message.updated"
                  ? event.properties.info.sessionID
                  : event.type === "message.part.updated"
                    ? event.properties.part.sessionID
                    : undefined
            if (eventSessionID === sessionID) last = Date.now()
            // A new prompt can retire an ownerless tool before its operator
            // replies. An approval precedes execution, so await the exact result.
            if (pendingAtAttach.size && eventSessionID === sessionID) {
              if (event.type === "permission.terminated" ||
                  (event.type === "permission.replied" && event.properties.decision === "deny")) {
                pendingAtAttach.delete(event.properties.requestID)
              } else if (event.type === "message.part.updated") {
                const part = event.properties.part
                if (part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")) {
                  for (const [id, request] of pendingAtAttach) {
                    if (request.messageID === part.messageID && request.toolCallID === part.callID) pendingAtAttach.delete(id)
                  }
                }
              } else if (event.type === "message.updated") {
                const info = event.properties.info
                if (info.role === "assistant" && info.time.completed !== undefined) {
                  for (const [id, request] of pendingAtAttach) {
                    if (request.messageID === info.id) pendingAtAttach.delete(id)
                  }
                }
              }
              if (!pendingAtAttach.size) connected.resolve()
            }
            if (
              event.type === "message.updated" &&
              event.properties.info.role === "assistant" &&
              event.properties.info.sessionID === sessionID &&
              args.format !== "json" &&
              toggles.get("start") !== true
            ) {
              UI.empty()
              UI.println(`> ${event.properties.info.agent} · ${event.properties.info.modelID}`)
              UI.empty()
              toggles.set("start", true)
            }

            if (event.type === "message.part.updated") {
              const part = event.properties.part
              if (part.sessionID !== sessionID) continue

              if (part.type === "file") {
                if (emit("file", { part })) continue
              }

              if (part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")) {
                if (emit("tool_use", { part })) continue
                if (part.state.status === "completed") {
                  tool(part)
                  continue
                }
                inline({
                  icon: "✗",
                  title: `${part.tool} failed`,
                })
                UI.error(renderToolFailureCause((part.state as any).failure))
              }

              if (part.type === "step-start") {
                if (emit("step_start", { part })) continue
              }

              if (part.type === "step-finish") {
                if (emit("step_finish", { part })) continue
              }

              if (part.type === "text" && part.time?.end) {
                if (emit("text", { part })) continue
                const text = part.text.trim()
                if (!text) continue
                if (!process.stdout.isTTY) {
                  process.stdout.write(text + EOL)
                  continue
                }
                UI.empty()
                UI.println(text)
                UI.empty()
              }

              if (part.type === "reasoning" && part.time?.end && args.thinking) {
                if (emit("reasoning", { part })) continue
                const text = part.text.trim()
                if (!text) continue
                const line = `Thinking: ${text}`
                if (process.stdout.isTTY) {
                  UI.empty()
                  UI.println(`${UI.Style.TEXT_DIM}\u001b[3m${line}\u001b[0m${UI.Style.TEXT_NORMAL}`)
                  UI.empty()
                  continue
                }
                process.stdout.write(line + EOL)
              }
            }

            if (event.type === "message.part.delta") {
              const delta = event.properties
              if (delta.sessionID === sessionID && delta.partType === "text") emit("text_delta", delta)
            }

            if (
              event.type === "agent.execution.lifecycle" &&
              event.properties.sessionID === sessionID &&
              event.properties.inputMessageID === messageID &&
              (event.properties.status.type === "terminal" || event.properties.status.type === "idle")
            ) {
              const status = event.properties.status
              if (status.type === "terminal" && (status.reason === "error" || status.reason === "aborted")) {
                error ??= new Error(status.error ?? `Run ${status.reason}`)
              }
              // Cancel while the reader still owns its lock, before iterator return.
              eventAbort.abort()
              break
            }

            if (event.type === "permission.asked") {
              const { id, sessionID: owner } = event.properties
              if (owner !== sessionID || projectedPermissions.has(id)) continue
              const current = (await pendingPermissions()).find((request) => request.id === id)
              if (current) projectPermission(current)
            }
          }
          if (!eventAbort.signal.aborted) throw new Error("Event stream ended before the run settled")
        }

        const agent = await resolveRunAgent(args.agent)

        sessionID = await session(sdk, stallMs > 0 ? AbortSignal.timeout(stallMs) : undefined)
        if (!sessionID) {
          throw new Error("Session not found")
        }
        const probe =
          stallMs <= 0
            ? undefined
            : setInterval(
                () => {
                  if (requestAbort.signal.aborted) return
                  const age = Date.now() - last
                  if (age < stallMs) return
                  const timeout = Math.floor(stallMs / 1000)
                  const elapsed = Math.floor(age / 1000)
                  const message = `Event stream stalled for ${elapsed}s (timeout ${timeout}s)`
                  error ??= { name: "event_stream_stalled", data: { message, timeout, elapsed } }
                  connected.reject(error)
                  requestAbort.abort(error)
                  eventAbort.abort(message)
                },
                Math.min(5000, Math.max(1000, Math.floor(stallMs / 6))),
              )
        probe?.unref?.()

        const loopTask = loop().catch((cause) => {
          error ??= cause
          connected.reject(cause)
          requestAbort.abort(cause)
          eventAbort.abort()
        })
        let sendError: unknown
        let replyError: unknown
        try {
          await connected.promise
          if (args.command) {
            try {
              const result = await runRequest(
                "session.command",
                sdk.session.command(
                  {
                    sessionID,
                    messageID,
                    agent,
                    model: args.model,
                    command: args.command,
                    arguments: message,
                    variant: args.variant,
                    parts: files.length ? files : undefined,
                  },
                  { signal: requestAbort.signal },
                ),
              )
              replyError = result.info.error
            } catch (cause) {
              sendError = cause
            }
          } else {
            const model = args.model ? Provider.parseModel(args.model) : undefined
            try {
              const result = await runRequest(
                "session.prompt",
                sdk.session.prompt(
                  {
                    sessionID,
                    messageID,
                    agent,
                    model,
                    variant: args.variant,
                    parts: text ? [...files, text] : files,
                  },
                  { signal: requestAbort.signal },
                ),
              )
              // The completed reply belongs to this request's exact input;
              // session.error events have no input ID and can belong to a peer.
              if (result.info.role === "assistant") replyError = result.info.error
            } catch (cause) {
              sendError = cause
            }
          }

          if (sendError) eventAbort.abort("prompt request failed")
          await loopTask
        } finally {
          if (probe) clearInterval(probe)
          eventAbort.abort()
          await loopTask
        }
        if (replyError || sendError || error) {
          throw replyError ?? (requestAbort.signal.aborted ? error : sendError) ?? error
        }
      }

      if (args.attach) {
        const sdk = createOpenCorvusClient({
          baseUrl: args.attach,
          directory,
          username: Flag.OPENCORVUS_SERVER_USERNAME,
          password: Flag.OPENCORVUS_SERVER_PASSWORD,
        })
        return await execute(sdk)
      }

      const { bootstrap } = await import("../bootstrap")
      const { createInProcessFetch } = await import("@/server/in-process-client")
      await bootstrap(process.cwd(), async () => {
        const sdk = createOpenCorvusClient(inProcessRunClientOptions(process.cwd(), createInProcessFetch()))
        await execute(sdk)
      })
    } catch (cause) {
      if (args.format === "json") writeRunError(cause, sessionID)
      else UI.error(FormatError(cause) ?? String(runErrorObject(cause).data.message ?? runErrorObject(cause).name))
      process.exitCode = ExitCode.FAILURE
    }
  },
})
