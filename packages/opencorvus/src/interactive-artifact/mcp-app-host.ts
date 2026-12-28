import { removePartInTransaction } from "@/session/message-part-operations"
import { upsertMessageRow } from "@/session/message-row-writers"
import { Database, NotFoundError } from "@/storage/db"
import { appendEvent } from "@/permission/authority-ledger"
import { collectMcpToolPages } from "@/mcp/pagination"
import { isToolVisibilityModelOnly } from "@modelcontextprotocol/ext-apps/app-bridge"
import {
  CallToolResultSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js"
import { Identifier } from "@/id/id"
import { MCP } from "@/mcp"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { toolResultFileParts } from "@/tool/result-attachment-materialization"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Message, Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { projectedTaskToolRuntimeBindingOf } from "@/tool/task-tool-execution-scope"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { findInteractiveArtifact } from "./persist"
import { matchesMcpAppBinding } from "./mcp-app"
import type { InteractiveArtifactRecord } from "./schema"
import { EffectiveConfig } from "@/config/effective"
import { resolvePinnedTaskSchedulerTurnProjection } from "@/engine/task-package-projection"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { sameExpertSquadPackageRevision } from "@/expert-squad/package-revision"


const McpAppHostForbiddenError = NamedError.create(
  "McpAppHostForbiddenError",
  z.object({ message: z.string() }),
)

function forbidden(message: string): never {
  throw new McpAppHostForbiddenError({ message })
}

const McpMetaSchema = z
  .object({
    progressToken: z.union([z.string(), z.number()]).optional(),
  })
  .catchall(z.unknown())
  .optional()

const McpPaginationParamsSchema = z
  .strictObject({
    cursor: z.string().optional(),
    _meta: McpMetaSchema,
  })
  .optional()

const McpContentAnnotationsSchema = z
  .strictObject({
    audience: z.array(z.enum(["user", "assistant"])).optional(),
    priority: z.number().min(0).max(1).optional(),
    lastModified: z.iso.datetime({ offset: true }).optional(),
  })
  .optional()

const McpAppContextTextContentSchema = z.strictObject({
  type: z.literal("text"),
  text: z.string(),
  annotations: McpContentAnnotationsSchema,
  _meta: McpMetaSchema,
})

const McpAppCallToolRequestSchema = z.strictObject({
  method: z.literal("tools/call"),
  params: z.strictObject({
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).optional(),
    _meta: McpMetaSchema,
  }),
})

const McpAppUpdateModelContextRequestSchema = z.strictObject({
  method: z.literal("ui/update-model-context"),
  params: z
    .strictObject({
      content: z.array(McpAppContextTextContentSchema).optional(),
      structuredContent: z.record(z.string(), z.unknown()).optional(),
      _meta: McpMetaSchema,
    })
    .optional(),
})

export const McpAppHostRequest = z
  .discriminatedUnion("method", [
    McpAppCallToolRequestSchema,
    z.strictObject({
      method: z.literal("tools/list"),
      params: McpPaginationParamsSchema,
    }),
    z.strictObject({
      method: z.literal("resources/list"),
      params: McpPaginationParamsSchema,
    }),
    z.strictObject({
      method: z.literal("resources/templates/list"),
      params: McpPaginationParamsSchema,
    }),
    z.strictObject({
      method: z.literal("resources/read"),
      params: z.strictObject({
        uri: z.string().min(1),
        _meta: McpMetaSchema,
      }),
    }),
    z.strictObject({
      method: z.literal("prompts/list"),
      params: McpPaginationParamsSchema,
    }),
    McpAppUpdateModelContextRequestSchema,
  ])
  .meta({ ref: "McpAppHostRequest" })

export type McpAppHostRequest = z.infer<typeof McpAppHostRequest>

function requireMcpApp(input: { sessionID: string; artifactID: string }): InteractiveArtifactRecord & {
  payload: Extract<InteractiveArtifactRecord["payload"], { renderer: "mcp-app@1" }>
} {
  const artifact = findInteractiveArtifact({
    ...input,
    projectID: Instance.project.id,
  })
  if (!artifact) throw new NotFoundError({ message: `Interactive artifact not found: ${input.artifactID}` })
  if (artifact.payload.renderer !== "mcp-app@1") {
    throw new NotFoundError({ message: `Interactive artifact is not an MCP App: ${input.artifactID}` })
  }
  return artifact as InteractiveArtifactRecord & {
    payload: Extract<InteractiveArtifactRecord["payload"], { renderer: "mcp-app@1" }>
  }
}

async function withArtifactMcpClient<T>(
  artifact: ReturnType<typeof requireMcpApp>,
  run: (
    client: Parameters<Parameters<typeof MCP.withAppClient>[1]>[0],
    timeout: number,
  ) => Promise<T>,
): Promise<T> {
  const authority = artifact.payload.server.authority
  if (authority.kind === "configured") {
    return MCP.withAppClient(
      {
        serverID: artifact.payload.server.id,
        configDigest: artifact.payload.server.configDigest,
      },
      run,
    )
  }
  const contract = SessionRuntimeContractStore.get(artifact.sessionID)
  if (!contract) {
    forbidden(
      `MCP App expert-squad authority ${authority.expertSquadID} is inactive for session ${artifact.sessionID}`,
    )
  }
  if (
    contract.identity.taskID !== authority.taskID ||
    contract.identity.expertSquadID !== authority.expertSquadID ||
    contract.identity.agentID !== authority.agentID ||
    contract.identity.projectionHash !== authority.projectionHash
  ) {
    forbidden("MCP App expert-squad authority does not match the active session runtime contract")
  }
  const config = await EffectiveConfig.effective({ sessionID: artifact.sessionID })
  const capabilityProjectDirectory = await EffectiveConfig.capabilityProjectDirectory({
    sessionID: artifact.sessionID,
  })
  const capability =
    contract.identity.identityKind === "projected-scheduler"
      ? (
          await resolvePinnedTaskSchedulerTurnProjection({
            taskID: contract.identity.taskID,
            projectDirectory: capabilityProjectDirectory,
            config,
          })
        ).schedulerCapability
      : (
          await PromptProfileResolver.resolveWorkerTurnProjection({
            config,
            projectDirectory: capabilityProjectDirectory,
            agentID: contract.identity.agentID,
            packageRevision: contract.identity.packageRevision,
          })
        ).workerCapability
  if (
    capability.identity.projectionHash !== contract.identity.projectionHash ||
    !sameExpertSquadPackageRevision(capability.packageRevision, contract.identity.packageRevision)
  ) {
    forbidden("MCP App expert-squad capability changed after artifact publication")
  }
  const owner = contract.resources?.mcp
  if (!owner) forbidden("MCP App expert-squad runtime has no scoped connection owner")
  const runtimeTool = await PromptProfileResolver.exactProjectedExtensionTool({
    capability,
    providerName: authority.providerName,
    runtimeTools: {},
    taskID: contract.identity.taskID,
    projectDirectory: contract.projectDirectory,
    toolDirectory: (await Session.get(artifact.sessionID)).directory,
    connectionOwner: owner,
  })
  const projected = projectedTaskToolRuntimeBindingOf(runtimeTool)
  if (
    !runtimeTool ||
    !projected ||
    projected.taskID !== authority.taskID ||
    projected.expertSquadID !== authority.expertSquadID ||
    projected.agentID !== authority.agentID ||
    projected.projectionHash !== authority.projectionHash ||
    projected.providerKind !== authority.providerKind ||
    projected.toolRef !== authority.toolRef ||
    projected.providerName !== authority.providerName ||
    projected.mcpServerConfigSHA256 !== authority.mcpServerConfigSHA256
  ) {
    forbidden("MCP App expert-squad authority is stale or no longer projected by the active runtime")
  }
  const binding = MCP.appToolBinding(runtimeTool)
  if (!binding || !matchesMcpAppBinding(artifact.payload, binding)) {
    forbidden("MCP App expert-squad runtime binding does not match the durable artifact authority")
  }
  return MCP.withBoundAppClient(binding, run)
}

function runtimeToolName(serverID: string, toolName: string): string {
  const safeServer = serverID.replace(/[^a-zA-Z0-9_-]/g, "_")
  const safeTool = toolName.replace(/[^a-zA-Z0-9_-]/g, "_")
  return `${safeServer}_${safeTool}`
}

export async function findAppVisibleTool(
  client: Parameters<typeof collectMcpToolPages>[0],
  timeout: number,
  name: string,
  signal?: AbortSignal,
): Promise<Tool> {
  const tools = await collectMcpToolPages(client, timeout, signal)
  const tool = tools.find((candidate) => candidate.name === name)
  if (!tool) throw new Error(`MCP App tool not found on the bound server: ${name}`)
  if (isToolVisibilityModelOnly(tool)) forbidden(`MCP App cannot call model-only tool ${name}`)
  return tool
}

function appContextText(
  artifact: ReturnType<typeof requireMcpApp>,
  params: z.infer<typeof McpAppUpdateModelContextRequestSchema>["params"],
): string {
  const content = (params?.content ?? []).map((item) => item.text)
  if (params?.structuredContent && Object.keys(params.structuredContent).length > 0) {
    content.push(`Structured context:\n${JSON.stringify(params.structuredContent, null, 2)}`)
  }
  if (content.length === 0) return ""
  return `[MCP App context: ${artifact.payload.title}]\n${content.join("\n\n")}`
}

type App = ReturnType<typeof requireMcpApp>

function publicationInTransaction(db: Database.TxOrDb, app: App) {
  const current = requireMcpApp({ sessionID: app.sessionID, artifactID: app.id })
  if (current.messageID !== app.messageID || current.mcpToolCallID !== app.mcpToolCallID ||
    current.payload.server.id !== app.payload.server.id ||
    current.payload.server.configDigest !== app.payload.server.configDigest) {
    forbidden("MCP App publication ownership changed")
  }
  const publication = MessageStore.getInTransaction(db, app)
  if (publication.info.role !== "assistant") forbidden("MCP App requires an assistant publication")
  return { info: publication.info, parts: publication.parts }
}

// The Session input role carries real non-model participants. Keep the publishing
// turn's routing identity, but never claim a new assistant reply or enqueue a prompt.
function beginInteraction(app: App, publisher: Message.Assistant, method: "tools/call" | "ui/update-model-context") {
  const id = Identifier.ascending("message")
  const info = Message.User.parse({
    id, sessionID: app.sessionID, role: "user", author: "mcp_app",
    agent: publisher.agent, model: { providerID: publisher.providerID, modelID: publisher.modelID },
    time: { created: Date.now() },
    extra: { sourceArtifactID: app.id, method },
  })
  upsertMessageRow(info, { publishCreated: true, publishUpdated: true })
  return { sessionID: app.sessionID, messageID: id }
}

function updateModelContext(
  artifact: ReturnType<typeof requireMcpApp>,
  params: z.infer<typeof McpAppUpdateModelContextRequestSchema>["params"],
): Record<string, never> {
  const metadata = { origin: "mcp-app-context", artifactID: artifact.id, mcpToolCallID: artifact.mcpToolCallID }
  const text = appContextText(artifact, params)
  const owner = { sessionID: artifact.sessionID, messageID: artifact.messageID }
  const id = Identifier.deterministic("part", JSON.stringify([metadata.origin, owner.sessionID, owner.messageID, artifact.id]))
  return Database.immediateTransaction(db => {
    const message = publicationInTransaction(db, artifact)
    const matching: Message.TextPart[] = []
    for (const part of message.parts) {
      const matches = part.type === "text" && part.metadata?.origin === metadata.origin && part.metadata.artifactID === artifact.id
      if (!matches && part.id !== id) continue
      if (!matches || part.kind !== "context" || part.source !== "mcp_app" || part.metadata?.mcpToolCallID !== metadata.mcpToolCallID)
        forbidden("MCP App context identity conflict")
      matching.push(part)
    }
    if (message.info.time.completed !== undefined) {
      const live = MessageStore.appContextInTransaction(db, artifact.sessionID, artifact.id)
      const part = live?.message.parts[0]
      if (live && (live.message.parts.length !== 1 || part?.type !== "text" || part.kind !== "context" ||
          part.source !== "mcp_app" || part.metadata?.origin !== metadata.origin ||
          part.metadata.mcpToolCallID !== metadata.mcpToolCallID)) forbidden("MCP App context identity conflict")
      if ((part?.type === "text" ? part.text : matching[0]?.text ?? "") === text) return {}

      // An empty update supersedes even a sealed publication context. Keep that
      // fact across restart instead of deleting it and reviving the old text.
      if (live && !live.sealed && part?.type === "text") {
        Session.writePartInTransaction(db, { ...part, text })
      } else {
        Session.writePartInTransaction(db, {
          ...beginInteraction(artifact, message.info, "ui/update-model-context"),
          id: Identifier.ascending("part"), type: "text", text, kind: "context", source: "mcp_app",
          metadata: { origin: metadata.origin, mcpToolCallID: artifact.mcpToolCallID },
        })
      }
      return {}
    }
    for (const part of matching) {
      if (!text || part.id !== id) removePartInTransaction(db, { ...owner, partID: part.id })
    }
    if (text) Session.writePartInTransaction(db, {
      ...owner, id, type: "text", text, kind: "context", source: "mcp_app", metadata,
    })
    return {}
  })
}

async function callTool(input: {
  artifact: ReturnType<typeof requireMcpApp>
  params: z.infer<typeof McpAppCallToolRequestSchema>["params"]
  signal?: AbortSignal
  client: Parameters<Parameters<typeof MCP.withAppClient>[1]>[0]
  timeout: number
}): Promise<CallToolResult> {
  await Session.getInProject({
    sessionID: input.artifact.sessionID,
    projectID: Instance.project.id,
  })
  const currentTool = await findAppVisibleTool(input.client, input.timeout, input.params.name, input.signal)
  const args = input.params.arguments ?? {}
  const toolName = runtimeToolName(input.artifact.payload.server.id, currentTool.name)
  const callID = Identifier.ascending("call")
  const partID = Identifier.ascending("part")
  const start = Date.now()
  const source = {
    origin: "mcp-app",
    mcpToolCallID: input.artifact.mcpToolCallID,
    serverID: input.artifact.payload.server.id,
    toolName: currentTool.name,
  }

  const title = currentTool.title ?? currentTool.name
  const invocation = Database.immediateTransaction(db => {
    const publication = publicationInTransaction(db, input.artifact)
    const owner = beginInteraction(input.artifact, publication.info, "tools/call")
    const tool = { ...owner, id: partID, type: "tool" as const, callID, tool: toolName, metadata: source }
    Session.writePartInTransaction(db, {
      ...tool,
      state: { status: "running", input: args, title, metadata: source, time: { start } },
    })
    return tool
  })

  function settle(state: Message.ToolStateCompleted | Message.ToolStateError) {
    Database.immediateTransaction(db => {
      Session.writePartInTransaction(db, { ...invocation, state })
      // There is no assistant completion to retire this participant's decision.
      for (const request of PermissionAuthority.approvedMessageContinuations(invocation)) {
        if (request.toolCallID === callID && request.providerKind === "mcp_app") {
          appendEvent(request, "stale", { reason: "MCP App interaction reached its persisted outcome" })
        }
      }
    })
  }

  const execution = await PermissionAuthority.authorizeAndExecute(
    {
      projectID: Instance.project.id,
      sessionID: invocation.sessionID,
      messageID: invocation.messageID,
      toolCallID: callID,
      toolPartID: partID,
      providerKind: "mcp_app",
      providerID: input.artifact.payload.server.id,
      providerDigest: `${input.artifact.payload.server.configDigest}:${MCP.toolDefinitionDigest(currentTool)}`,
      toolName,
      args: {
        arguments: args,
        destructiveHint: currentTool.annotations?.destructiveHint === true,
      },
    },
    async () => {
      const result = CallToolResultSchema.parse(await MCP.callToolWithTaskRecovery({
        client: input.client,
        tool: currentTool,
        args,
        timeout: input.timeout,
        signal: input.signal,
      }))
      // Session reads project the visible output from the permission receipt.
      const materialized = await materializeMcpToolResult({ projectID: Instance.project.id, result })
      return { result, output: materialized.text, metadata: materialized.metadata, attachments: materialized.attachments }
    },
    input.signal,
  ).catch((error: unknown) => {
    settle({
      status: "error",
      input: args,
      failure: toolFailureCauseFromUnknown({
        error,
        originSite: "interactive-artifact.mcp-app-host",
        classification: "tool-execution",
      }),
      metadata: source,
      time: Message.completedToolTime(start),
    })
    throw error
  })
  settle({
    status: "completed", input: args, title, output: execution.output,
    metadata: { ...execution.metadata, ...source },
    attachments: toolResultFileParts(execution.attachments, invocation),
    time: Message.completedToolTime(start),
  })
  return execution.result
}

export async function handleMcpAppHostRequest(input: {
  sessionID: string
  artifactID: string
  request: unknown
  signal?: AbortSignal
}): Promise<unknown> {
  const artifact = requireMcpApp(input)
  const request = McpAppHostRequest.parse(input.request)
  if (request.method === "ui/update-model-context") {
    return updateModelContext(artifact, request.params)
  }
  return withArtifactMcpClient(
    artifact,
    async (client, timeout) => {
      switch (request.method) {
        case "tools/list": {
          const result = await client.listTools(request.params, { timeout, signal: input.signal })
          return {
            ...result,
            tools: result.tools.filter((tool) => !isToolVisibilityModelOnly(tool)),
          }
        }
        case "tools/call":
          return callTool({
            artifact,
            params: request.params,
            signal: input.signal,
            client,
            timeout,
          })
        case "resources/list":
          return client.listResources(request.params, { timeout, signal: input.signal })
        case "resources/templates/list":
          return client.listResourceTemplates(request.params, { timeout, signal: input.signal })
        case "resources/read":
          return client.readResource(request.params, { timeout, signal: input.signal })
        case "prompts/list":
          return client.listPrompts(request.params, { timeout, signal: input.signal })
      }
    },
  )
}
