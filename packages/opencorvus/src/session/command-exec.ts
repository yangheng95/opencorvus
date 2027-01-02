import { conversationExecutionAgent, conversationExecutionPrompt, rightSidebarConversationExperience } from "@/chat/identity"
import { sideChatIdentity } from "@/chat/side-chat-identity"
import z from "zod"
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js"
import { Identifier } from "../id/id"
import { Message } from "./message"
import { PrimaryAssistantRegistry } from "../agent/primary-assistant-registry"
import { Provider } from "../provider/provider"
import { Database } from "@/storage/db"
import {
  assertSessionExecutionNotArchived,
  assertSessionExecutionNotArchivedInTransaction,
} from "./archive-target"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import { resolveSessionMessageIdentity } from "./message-identity"
import { Bus } from "../bus"
import { Plugin } from "../plugin"
import { Command } from "../command"
import { ConfigMarkdown } from "../config/markdown"
import { EffectiveConfig } from "../config/effective"
import { NamedError } from "@opencorvus-ai/util/error"
import { Session } from "."
import { SessionInbox } from "./inbox"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus, sessionLifecycleOrderKey } from "./status"
import {
  preflightUserMessageModel,
  preparedUserMessageFromPreflight,
  resolvePromptParts,
  type PreparedUserMessage,
  type UserMessagePersistenceHooks,
} from "./prompt/parts"
import { PromptInput } from "./prompt/schema"
import { isExecutionCancellationError } from "./prompt/cancellation"
import { isCompletedReplyToUserMessage } from "./reply-boundary"
import { Project } from "../project/project"
import { Instance } from "../project/instance"
import { ProjectMemory } from "@/memory/project-memory"

export const McpPromptTemplateError = NamedError.create(
  "McpPromptTemplateError",
  z.object({ message: z.string(), command: z.string() }),
)

export namespace SessionCommand {
  const { log } = SessionPromptState
  const commandOrderQueues = new Map<string, Promise<unknown>>()

  function runInCommandOrder<T>(sessionID: string, fn: () => Promise<T>): Promise<T> {
    const previous = commandOrderQueues.get(sessionID) ?? Promise.resolve()
    const next = previous.then(fn)
    const tracked = next.then(() => undefined, () => undefined)
    void tracked.then(() => {
      if (commandOrderQueues.get(sessionID) === tracked) commandOrderQueues.delete(sessionID)
    })
    commandOrderQueues.set(sessionID, tracked)
    return next
  }

  /**
   * Wait until every older inbox entry that was already pending when this
   * slash command arrived has left the queue (and the active turn has settled
   * if the session was busy), preventing busy direct commands from overtaking
   * older queued inputs or merging into another input's assistant reply.
   */
  async function waitForPriorInboxEntries(sessionID: string, capturedItemIDs: ReadonlySet<string>) {
    if (capturedItemIDs.size === 0 && !SessionStatus.isActive(sessionID)) return
    const isReady = () => {
      const view = SessionInbox.view(sessionID)
      if (view.parked && !SessionStatus.isActive(sessionID)) return true
      const stillQueued =
        view.nextTurn.some((item) => capturedItemIDs.has(item.id)) ||
        view.nextStep.some((item) => capturedItemIDs.has(item.id))
      if (stillQueued) return false
      return !SessionStatus.isActive(sessionID)
    }
    if (isReady()) return
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const cleanups: Array<() => void> = []
      const finish = (err?: unknown) => {
        if (settled) return
        settled = true
        for (const cleanup of cleanups) cleanup()
        if (err) reject(err)
        else resolve()
      }
      const check = () => {
        try {
          if (isReady()) finish()
        } catch (err) {
          finish(err)
        }
      }
      cleanups.push(
        Bus.subscribe(SessionInbox.Event.Updated, (evt) => {
          if (evt.properties.view.sessionID === sessionID) check()
        }),
      )
      cleanups.push(
        Bus.subscribe(SessionStatus.Event.Status, (evt) => {
          if (evt.properties.sessionID === sessionID) check()
        }),
      )
      cleanups.push(
        Bus.subscribe(Session.Event.Deleted, (evt) => {
          if (evt.properties.info.id === sessionID) {
            finish(new NamedError.Unknown({ message: `Session ${sessionID} was deleted before command execution` }))
          }
        }),
      )
      // Re-check immediately after subscribing to close any race window.
      check()
    })
  }

  export const CommandInput = z.object({
    messageID: Identifier.schema("message").optional(),
    sessionID: Identifier.schema("session"),
    agent: z.string().optional(),
    model: z.string().optional(),
    arguments: z.string(),
    command: z.string(),
    variant: z.string().trim().min(1).nullable().optional(),
    /** Caller-owned durable facts merged onto the input Message (never part
     *  of the public route schema). */
    extra: z.record(z.string(), z.any()).optional(),
    parts: PromptInput.shape.parts.optional(),
  })
  export type CommandInput = z.infer<typeof CommandInput>

  function requireArguments(command: string, missing: string[]) {
    if (missing.length === 0) return
    throw new Command.ArgumentsError({
      command,
      reason: "missing_required",
      missing,
      message: `Command ${JSON.stringify(command)} requires ${missing.map((name) => JSON.stringify(name)).join(", ")}.`,
    })
  }

  function renderStaticTemplate(cmd: Command.LocalDefinition, args: string[], raw: string) {
    const lastPosition = Number(cmd.hints.findLast(marker => marker !== "$ARGUMENTS")?.slice(1))
    const missing = new Set<string>()
    const substitute = (value: string, file = false) => Command.substitute(value, cmd.worktree, (marker, parameter) => {
      const position = Number(parameter)
      const argument = parameter === "ARGUMENTS" ? raw
        : position === lastPosition ? args.slice(position - 1).join(" ") : args[position - 1] ?? ""
      // A missing component could otherwise select another file or the enclosing directory.
      if (file && !argument.trim()) missing.add(marker)
      return argument
    })
    const files = ConfigMarkdown.files(cmd.template).map(([, filename]) => substitute(filename, true))
    requireArguments(cmd.name, [...missing])
    const text = substitute(cmd.template) + (cmd.hints.length === 0 && raw.trim() ? "\n\n" + raw : "")
    return { text, files }
  }

  async function readMcpTemplate(cmd: Command.McpDefinition, args: string[], raw: string) {
    const missing = cmd.arguments.filter((arg, index) => arg.required && index >= args.length).map((arg) => arg.name)
    requireArguments(cmd.name, missing)
    const values = Object.fromEntries(
      cmd.arguments.slice(0, args.length).map((arg, index) => [
        arg.name,
        index === cmd.arguments.length - 1 ? args.slice(index).join(" ") : args[index],
      ]),
    )
    try {
      const template = await cmd.readTemplate(values)
      return cmd.arguments.length === 0 && raw.trim() ? template + "\n\n" + raw : template
    } catch (error) {
      if (
        error instanceof Command.ProjectionChangedError ||
        error instanceof Command.ArgumentsError ||
        error instanceof Message.AbortedError ||
        isExecutionCancellationError(error) ||
        (error instanceof Error && (error.name === "AbortError" || error.name === "ProcessAbortedError"))
      ) throw error
      if (error instanceof McpError && error.code === ErrorCode.InvalidParams) {
        throw new Command.ArgumentsError(
          {
            command: cmd.name,
            reason: "invalid",
            message: `The MCP server rejected the input for command ${JSON.stringify(cmd.name)}.`,
          },
          { cause: error },
        )
      }
      throw new McpPromptTemplateError(
        {
          command: cmd.name,
          message: `The MCP server did not provide a usable text prompt for command ${JSON.stringify(cmd.name)}.`,
        },
        { cause: error },
      )
    }
  }

  export async function command(
    input: CommandInput,
    prompt: (
      input: PromptInput,
      hooks: { prepared: PreparedUserMessage; preflightBundle?: UserMessagePersistenceHooks["preflightBundle"] },
    ) => Promise<Message.WithParts>,
    origin: "command" | "project_initialization" = "command",
  ) {
    log.info("command", input)
    // Capture inbox entries that were already ahead of this command when it
    // arrived, then serialize execution behind them so busy direct commands
    // never overtake older FIFO inbox items or share another item's reply.
    const capturedInbox = SessionInbox.view(input.sessionID)
    const priorInboxIDs = new Set<string>([
      ...capturedInbox.nextStep.map((item) => item.id),
      ...capturedInbox.nextTurn.map((item) => item.id),
    ])

    return await runInCommandOrder(input.sessionID, async () => {
      const session = await Session.get(input.sessionID)
      assertSessionExecutionNotArchived(session, input.messageID ?? "command")
      const initializing = origin === "project_initialization"
      if (
        initializing &&
        (session.projectID !== Instance.project.id || input.command !== Command.Default.INIT || !input.messageID)
      ) {
        throw new Error("Project initialization requires the active project's session and input message")
      }
      const cmd = initializing
        ? Command.initialization()
        : await Command.get(input.command, {
            sessionID: session.id,
            experience: sideChatIdentity(session.metadata) ? "chat" : rightSidebarConversationExperience(session),
          })
      const layers = await EffectiveConfig.layers({ sessionID: input.sessionID })
      const config = await layers.effective()
      const requestedAgentID = conversationExecutionAgent(session, cmd.agent ?? input.agent) ?? (await PrimaryAssistantRegistry.defaultID({ config }))
      if (!PrimaryAssistantRegistry.isID(requestedAgentID)) {
        const message = `Command agent ${JSON.stringify(requestedAgentID)} is not a primary assistant`
        const error = new Command.ArgumentsError({
          command: input.command,
          reason: "invalid",
          message,
        })
        await Bus.publishAfterCommit(Session.Event.Error, {
          sessionID: input.sessionID,
          orderKey: sessionLifecycleOrderKey(input.sessionID),
          error: new NamedError.Unknown({ message }).toObject(),
        })
        throw error
      }
      const identity = await resolveSessionMessageIdentity({ session, requestedAgentID, config })

      const args = Command.parseArguments(input.arguments)

      const template =
        cmd.source === "mcp"
          ? { text: await readMcpTemplate(cmd, args, input.arguments), files: [] }
          : renderStaticTemplate(cmd, args, input.arguments)

      const selected = initializing ? input.model : cmd.model || input.model
      const modelPreflight = await preflightUserMessageModel({
        prompt: {
          sessionID: input.sessionID,
          model: selected ? Provider.parseModel(selected) : undefined,
          variant: input.variant,
        },
        config, identity, layers,
        requireAvailableModel: true,
      }).catch(async e => {
        if (Provider.ModelNotFoundError.isInstance(e)) {
          const { providerID, modelID, suggestions } = e.data
          const hint = suggestions?.length ? ` Did you mean: ${suggestions.join(", ")}?` : ""
          await Bus.publishAfterCommit(Session.Event.Error, {
            sessionID: input.sessionID,
            orderKey: sessionLifecycleOrderKey(input.sessionID),
            error: new NamedError.Unknown({ message: `Model not found: ${providerID}/${modelID}.${hint}` }).toObject(),
          })
        }
        throw e
      })
      const templateParts = await resolvePromptParts(template.text.trim(), template.files)
      const { parts } = await Plugin.trigger(
        "command.execute.before",
        {
          command: input.command,
          sessionID: input.sessionID,
          arguments: input.arguments,
        },
        { parts: [...templateParts, ...(input.parts ?? [])] },
      )
      const hasContent = parts.some((part) => part.type !== "text" || part.text.trim().length > 0)
      if (!hasContent) {
        throw new Command.ArgumentsError({
          command: input.command,
          reason: "invalid",
          message: `Command ${JSON.stringify(input.command)} expanded to empty content.`,
        })
      }

      const promptInput = conversationExecutionPrompt(session, PromptInput.parse({
        sessionID: input.sessionID,
        author: "user",
        messageID: input.messageID,
        model: modelPreflight.model,
        agent: identity.agentID,
        byteMaterializationProjectID: session.projectID,
        extra: {
          ...ProjectMemory.userInputExtra({
            surface: "session.command",
            literalText: `/${input.command}${input.arguments ? ` ${input.arguments}` : ""}`,
          }),
          ...input.extra,
        },
        parts,
        variant: input.variant,
      }), typeof input.extra?.taskID === "string" ? input.extra.taskID : undefined)
      await waitForPriorInboxEntries(input.sessionID, priorInboxIDs)
      // Bind the final plugin-edited parts to the selection checked before expansion.
      Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        assertSessionExecutionNotArchivedInTransaction(db, input.sessionID, input.messageID ?? "command")
      })
      const prepared = preparedUserMessageFromPreflight({ prompt: promptInput, config, session, identity, modelPreflight })
      const result = await prompt(promptInput, {
        prepared,
        preflightBundle: (message) =>
          Database.use((db) => assertSessionExecutionNotArchivedInTransaction(db, input.sessionID, message.id)),
      })

      if (
        initializing && input.messageID &&
        result.info.sessionID === session.id &&
        isCompletedReplyToUserMessage(result, input.messageID)
      ) {
        await Project.completeInitialization(session.projectID)
      }
      await Bus.publishAfterCommit(Command.Event.Executed, {
        name: input.command,
        sessionID: input.sessionID,
        arguments: input.arguments,
        messageID: result.info.id,
      })

      return result
    })
  }
}
