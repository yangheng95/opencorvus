import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { ACP } from "@/acp/agent"
import { CAPABILITY_SEARCH_MAX_ITEMS } from "@/capability/descriptor"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { InstanceBootstrap } from "@/project/bootstrap"
import type { Provider } from "@/provider/provider"
import { declareNativeTaskProcessDeployment } from "@/runtime/task-process-deployment"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Message, Session } from "@/session"
import { SessionLoop } from "@/session/loop"
import { SessionProcessor } from "@/session/processor"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { Server } from "@/server/server"
import { Database } from "@/storage/db"
import { PermissionAuthority } from "@/permission/authority"
import { SessionConnectedEvent } from "@/engine/model"
import { handleMcpAppHostRequest } from "@/interactive-artifact/mcp-app-host"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { MCP } from "@/mcp"
import { routineSurfaceForResolvedTools } from "@/tool/surface-resolver"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk/client"
import { createManagedTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import {
  AgentSideConnection,
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type Client,
  type RequestPermissionRequest,
  type SessionNotification,
} from "@agentclientprotocol/sdk"
import fs from "node:fs/promises"
import path from "node:path"

const INACTIVITY_MS = 120_000
const POLL_MS = 25
let lastActivity = Date.now()
let lastActivityLabel = "startup"

function markActivity(label = "progress") {
  lastActivity = Date.now()
  lastActivityLabel = label
  process.stdout.write(`${JSON.stringify({ status: "progress", label })}\n`)
}

function acpByteStreamPair() {
  let agentInput!: ReadableStreamDefaultController<Uint8Array>
  let clientInput!: ReadableStreamDefaultController<Uint8Array>
  let closed = false
  const agentReadable = new ReadableStream<Uint8Array>({
    start(controller) {
      agentInput = controller
    },
  })
  const clientReadable = new ReadableStream<Uint8Array>({
    start(controller) {
      clientInput = controller
    },
  })
  const closeController = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    try {
      controller.close()
    } catch {
      // The official ACP connection may already have closed the opposite side.
    }
  }
  return {
    agent: ndJsonStream(
      new WritableStream<Uint8Array>({ write: (chunk) => clientInput.enqueue(chunk) }),
      agentReadable,
    ),
    client: ndJsonStream(
      new WritableStream<Uint8Array>({ write: (chunk) => agentInput.enqueue(chunk) }),
      clientReadable,
    ),
    close() {
      if (closed) return
      closed = true
      closeController(agentInput)
      closeController(clientInput)
    },
  }
}

async function readConnectedPermission(
  stream: AsyncIterable<unknown>,
  input: { sessionID: string; requestID: string; toolCallID: string },
) {
  for await (const event of stream) {
    const { payload } = SessionConnectedEvent.parse(event)
    const request = payload.conversationSnapshot.pendingPermissions.find(item => item.id === input.requestID)
    if (payload.sessionID !== input.sessionID || request?.sessionID !== input.sessionID || request.toolCallID !== input.toolCallID)
      throw new Error(`Connection snapshot did not hydrate the exact permission for ${input.toolCallID}`)
    return request.id
  }
  throw new Error("Permission checker stream closed before the connection snapshot")
}

async function* readCliLines(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffered = ""
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffered += decoder.decode(value, { stream: true })
      while (true) {
        const newline = buffered.indexOf("\n")
        if (newline < 0) break
        const line = buffered.slice(0, newline).trim()
        buffered = buffered.slice(newline + 1)
        if (line) yield line
      }
    }
    buffered += decoder.decode()
    if (buffered.trim()) yield buffered.trim()
  } finally {
    reader.releaseLock()
  }
}

async function waitForValue<T>(
  signal: AbortSignal,
  read: () => T | undefined | Promise<T | undefined>,
  label: string,
): Promise<T> {
  const deadline = Date.now() + INACTIVITY_MS
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    const value = await waitWithCancellation(signal, Promise.resolve(read()))
    signal.throwIfAborted()
    if (value !== undefined) {
      markActivity()
      return value
    }
    await Bun.sleep(POLL_MS)
  }
  throw new Error(`Permission checker timed out waiting for ${label}`)
}

function openAiCompatibleModelServer() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (!url.pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 })
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const emit = (value: unknown) =>
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
          emit({
            id: "permission-check-completion",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "permission-check-model",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "permission transport checked" },
                finish_reason: null,
              },
            ],
          })
          emit({
            id: "permission-check-completion",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "permission-check-model",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          })
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    },
  })
}

async function exerciseTransportClients(signal: AbortSignal, baseUrl: string, input: {
  projectDirectory: string
  sessionID: string
  requestID: string
  toolCallID: string
  target: string
}) {
  signal.throwIfAborted()
  const transport = new AbortController()
  const sdk = createOpenCorvusClient({ baseUrl, directory: input.projectDirectory, signal: transport.signal })
  const pair = acpByteStreamPair()
  let cli: ReturnType<typeof Bun.spawn> | undefined
  const readers: Promise<unknown>[] = []
  let acpAgentConnection: AgentSideConnection | undefined
  let acpClientConnection: ClientSideConnection | undefined
  const closeTransports = () => {
    if (transport.signal.aborted) return
    transport.abort(signal.reason)
    pair.close()
    if (cli && cli.exitCode === null && cli.signalCode == null) cli.kill("SIGKILL")
  }
  signal.addEventListener("abort", closeTransports, { once: true })
  try {
    const sse = await sdk.session.events(
      { sessionID: input.sessionID, directory: input.projectDirectory },
      { signal: transport.signal },
    )
    const sseRequestID = await readConnectedPermission(sse.stream, input)
    markActivity("transport:sse")

    signal.throwIfAborted()
    const cliEntry = path.resolve(import.meta.dir, "../src/index.ts")
    cli = Bun.spawn(
      [
        process.execPath,
        cliEntry,
        "run",
        "permission transport hydration",
        "--attach",
        baseUrl,
        "--dir",
        input.projectDirectory,
        "--session",
        input.sessionID,
        "--format",
        "json",
      ],
      {
        cwd: path.resolve(import.meta.dir, ".."),
        env: { ...process.env },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const cliNotice = Promise.withResolvers<string>()
    if (!(cli.stdout instanceof ReadableStream) || !(cli.stderr instanceof ReadableStream)) throw new Error("Checker requires piped output")
    const cliOutput = readCliLines(cli.stdout)
    const cliError = new Response(cli.stderr).text()
    const cliReply = (async () => {
      let replied = false
      for await (const line of cliOutput) {
        const event = JSON.parse(line)
        if (event.sessionID !== input.sessionID) continue
        if (event.type === "permission_requested" && event.permission?.requestID === input.requestID)
          cliNotice.resolve(event.permission.requestID)
        if (event.type === "text" && event.part?.text === "permission transport checked") replied = true
      }
      return replied
    })()
    readers.push(cliReply, cliError)
    const cliRequestID = await Promise.race([
      cliNotice.promise,
      cliReply.then(async () => {
        throw new Error(`CLI closed before projecting its durable permission request: ${(await cliError).trim()}`)
      }),
    ])
    markActivity("transport:cli")

    let acpRequest: RequestPermissionRequest | undefined
    let selectPermission!: () => void
    const selected = new Promise<void>((resolve) => {
      selectPermission = resolve
    })
    const client = {
      async requestPermission(params: RequestPermissionRequest) {
        acpRequest = params
        await waitWithCancellation(transport.signal, selected)
        return { outcome: { outcome: "selected" as const, optionId: "allow_once" } }
      },
      async sessionUpdate(_params: SessionNotification) {},
      async readTextFile() {
        throw new Error("ACP permission checker did not authorize a client filesystem read")
      },
      async writeTextFile() {
        throw new Error("ACP permission checker did not authorize a client filesystem write")
      },
    } as Client
    const acp = await ACP.init({ sdk })
    signal.throwIfAborted()
    acpAgentConnection = new AgentSideConnection((connection) => acp.create(connection, { sdk }), pair.agent)
    const acpClient = (acpClientConnection = new ClientSideConnection(() => client, pair.client))
    await acpClient.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    await acpClient.loadSession({ cwd: input.projectDirectory, sessionId: input.sessionID, mcpServers: [] })
    markActivity("transport:acp-loaded")
    const hydratedAcpRequest = await waitForValue(signal, () => acpRequest, "ACP durable permission hydration")
    if (
      hydratedAcpRequest.sessionId !== input.sessionID ||
      hydratedAcpRequest.toolCall.toolCallId !== input.toolCallID ||
      !hydratedAcpRequest.options.some((option) => option.optionId === "allow_once")
    ) {
      throw new Error(`ACP permission hydration mismatch: ${JSON.stringify(hydratedAcpRequest)}`)
    }
    selectPermission()
    markActivity("transport:acp-approved")

    await waitForValue(signal, async () => {
      try {
        return (await fs.readFile(input.target, "utf8")) === "transport-approved" ? true : undefined
      } catch {
        return undefined
      }
    }, "transport-approved Tool continuation")

    await waitForValue(signal, async () => {
      const pending = await sdk.permission
        .list({ directory: input.projectDirectory }, { throwOnError: true, signal })
        .then((response) => response.data ?? [])
      return pending.some((request) => request.id === input.requestID) ? undefined : true
    }, "ACP permission settlement")
    const file = await fs.readFile(input.target, "utf8")
    markActivity("transport:continued")

    // The hydrated request predates this CLI prompt. Wait for the new reply
    // before closing standby, or abort can race the permission continuation.
    const [exitCode, replied, stderr] = await Promise.all([cli.exited, cliReply, cliError])
    signal.throwIfAborted()
    if (exitCode !== 0) throw new Error(`Attached CLI exited with ${exitCode}: ${stderr.trim()}`)
    if (!replied) throw new Error("Attached CLI did not return the expected streamed reply")
    markActivity("transport:cli-exited")
    await sdk.session.abort({ sessionID: input.sessionID }, { throwOnError: true, signal })
    markActivity("transport:session-aborted")
    await waitWithCancellation(signal, SessionPrompt.waitForFinish(input.sessionID, input.projectDirectory))
    await Instance.provide({
      directory: input.projectDirectory,
      fn: () => SessionRuntimeContractStore.dispose(input.sessionID),
    })
    markActivity("transport:runtime-disposed")

    return {
      sse: sseRequestID,
      cli: cliRequestID,
      acp: hydratedAcpRequest.toolCall.toolCallId,
      file: await file,
    }
  } finally {
    signal.removeEventListener("abort", closeTransports)
    closeTransports()
    const settled = await Promise.allSettled([
      cli?.exited,
      ...readers,
      acpAgentConnection?.closed,
      acpClientConnection?.closed,
    ])
    markActivity("transport:acp-closed")
    markActivity("transport:mcp-disconnect-start")
    await Instance.provide({
      directory: input.projectDirectory,
      fn: async () => {
        await Promise.all([
          MCP.disconnect("permission_check_mcp"),
          MCP.disconnect("permission_task_check_mcp"),
        ])
      },
    })
    markActivity("transport:mcp-disconnect-done")
    const errors = settled.flatMap((result) => result.status === "rejected" ? [result.reason as unknown] : [])
    if (errors.length) throw new AggregateError(errors, "Permission transport settlement failed")
  }
}

function providerModel(): Provider.Model {
  return {
    id: "permission-check-model",
    providerID: "permission-check-provider",
    name: "Permission checker model",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { id: "permission-check-model", npm: "@ai-sdk/openai-compatible" },
    options: {},
  } as Provider.Model
}

async function writeMcpFixture(file: string) {
  await fs.writeFile(
    file,
    [
      "import readline from 'node:readline';",
      "const rl=readline.createInterface({input:process.stdin});",
      "const send=(value)=>process.stdout.write(JSON.stringify(value)+'\\n');",
      "const tool={name:'controlled_echo',description:'Echo a harmless value through real MCP stdio and MCP App host',inputSchema:{type:'object',properties:{value:{type:'string'}},required:['value'],additionalProperties:false},_meta:{ui:{resourceUri:'ui://permission-check/controlled-echo'}}};",
      "rl.on('line',(line)=>{const request=JSON.parse(line); if(request.method==='initialize') return send({jsonrpc:'2.0',id:request.id,result:{protocolVersion:'2025-06-18',capabilities:{tools:{},resources:{}},serverInfo:{name:'permission-check-mcp',version:'1'}}}); if(request.method==='notifications/initialized') return; if(request.method==='tools/list') return send({jsonrpc:'2.0',id:request.id,result:{tools:[tool]}}); if(request.method==='resources/list') return send({jsonrpc:'2.0',id:request.id,result:{resources:[{uri:'ui://permission-check/controlled-echo',name:'Permission checker MCP App',mimeType:'text/html;profile=mcp-app'}]}}); if(request.method==='resources/read') return send({jsonrpc:'2.0',id:request.id,result:{contents:[{uri:'ui://permission-check/controlled-echo',mimeType:'text/html;profile=mcp-app',text:'<!doctype html><title>Permission checker MCP App</title><main>controlled echo</main>'}]}}); if(request.method==='tools/call') return send({jsonrpc:'2.0',id:request.id,result:{content:[{type:'text',text:request.params.arguments.value}],structuredContent:{value:request.params.arguments.value}}});});",
    ].join("\n"),
    { flag: "wx" },
  )
}

async function writePluginFixture(file: string, stateFile: string) {
  await fs.writeFile(
    file,
    [
      "import fs from 'node:fs';",
      `const stateFile=${JSON.stringify(stateFile)};`,
      "const append=(phase,input)=>fs.appendFileSync(stateFile,JSON.stringify({phase,tool:input.tool,callID:input.callID})+'\\n');",
      "export default async function permissionCheckerPlugin(){return {'tool.execute.before':async(input)=>append('before',input),'tool.execute.after':async(input)=>append('after',input)}}",
    ].join("\n"),
    { flag: "wx" },
  )
}

async function writeMcpTaskFixture(file: string, stateFile: string) {
  await fs.writeFile(
    file,
    [
      "import fs from 'node:fs';",
      "import readline from 'node:readline';",
      `const stateFile=${JSON.stringify(stateFile)};`,
      "const rl=readline.createInterface({input:process.stdin});",
      "const send=(value)=>process.stdout.write(JSON.stringify(value)+'\\n');",
      "const task=(status)=>({taskId:'durable-task-1',status,ttl:60000,createdAt:'2026-08-12T00:00:00.000Z',lastUpdatedAt:'2026-08-12T00:00:01.000Z',pollInterval:1});",
      "rl.on('line',(line)=>{const request=JSON.parse(line); if(request.method==='initialize') return send({jsonrpc:'2.0',id:request.id,result:{protocolVersion:'2025-11-25',capabilities:{tools:{},tasks:{requests:{tools:{call:{}}}}},serverInfo:{name:'permission-task-check-mcp',version:'1'}}}); if(request.method==='notifications/initialized') return; if(request.method==='tools/list') return send({jsonrpc:'2.0',id:request.id,result:{tools:[{name:'controlled_task',description:'Durable controlled MCP task',inputSchema:{type:'object',properties:{value:{type:'string'}},required:['value'],additionalProperties:false},execution:{taskSupport:'required'}}]}}); if(request.method==='tools/call'){const existing=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):{calls:0}; existing.calls+=1; existing.value=request.params.arguments.value; fs.writeFileSync(stateFile,JSON.stringify(existing)); return send({jsonrpc:'2.0',id:request.id,result:{task:task('working')}});} if(request.method==='tasks/get'){const existing=JSON.parse(fs.readFileSync(stateFile,'utf8')); existing.polls=(existing.polls??0)+1; fs.writeFileSync(stateFile,JSON.stringify(existing)); if(existing.polls===1) return process.exit(86); return send({jsonrpc:'2.0',id:request.id,result:task('completed')});} if(request.method==='tasks/result'){const existing=JSON.parse(fs.readFileSync(stateFile,'utf8')); return send({jsonrpc:'2.0',id:request.id,result:{content:[{type:'text',text:existing.value}],structuredContent:{calls:existing.calls,polls:existing.polls??0}}});}});",
    ].join("\n"),
    { flag: "wx" },
  )
}

async function resolveSessionTools(abort: AbortSignal, title: string, activeLocalRefs: readonly string[]) {
  abort.throwIfAborted()
  markActivity(`resolve:${title}:start`)
  const model = providerModel()
  const config = await Config.get()
  const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
  const agent = sessionRuntimeFromNativeAgent(nativeAgent)
  const session = await Session.create({ kind: "assistant", title })
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: session.id,
    role: "user",
    author: "coding",
    time: { created: Date.now() },
    agent: "coding",
    model: { providerID: model.providerID, modelID: model.id },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: session.id,
    messageID: user.id,
    type: "text",
    text: title,
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    parentID: user.id,
    sessionID: session.id,
    role: "assistant",
    author: "coding",
    agent: "coding",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: model.id,
    providerID: model.providerID,
    time: { created: Date.now() },
  })
  if (assistant.role !== "assistant" || user.role !== "user") throw new Error("Unexpected checker Message roles")
  const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })
  const harnessGrants = await SessionLoop.resolveOccurrenceHarnessGrants({
    runtimeContract: SessionRuntimeContractStore.get(session.id),
    agentID: "coding",
    session,
    agent,
    config,
    includeMcpTools: true,
  })
  await Session.beginAssistantReply({ ...assistant, acceptedInputMessageIDs: [assistant.parentID] })
  const resolve = async () =>
    SessionLoop.resolveTools({
      agent,
      agentID: "coding",
      model,
      session,
      processor,
      messages: await Session.messages({ sessionID: session.id }),
      config,
      harnessGrants,
      occurrenceID: assistant.parentID,
    })
  let tools = await resolve()
  const { catalog } = routineSurfaceForResolvedTools(tools)
  const exactRefs = [...new Set(activeLocalRefs)].map((localRef) => {
    const matches = catalog.snapshot.views.filter(
      (view) =>
        view.descriptor_ref.local_ref === localRef &&
        view.discoverable_by.includes(catalog.snapshot.context.caller) &&
        view.availability === "visible" &&
        view.next_owner.kind === "call_tool",
    )
    if (matches.length !== 1) {
      throw new Error(`Permission checker Catalog publishes ${matches.length} executable refs for ${JSON.stringify(localRef)}.`)
    }
    return matches[0]!.descriptor_ref
  })
  for (let offset = 0; offset < exactRefs.length; offset += CAPABILITY_SEARCH_MAX_ITEMS) {
    const search = tools.capability_search
    if (!search?.execute) throw new Error("Permission checker occurrence has no capability_search Tool.")
    await search.execute(
      {
        queries: [""],
        exact_refs: exactRefs.slice(offset, offset + CAPABILITY_SEARCH_MAX_ITEMS),
        limit: CAPABILITY_SEARCH_MAX_ITEMS,
      },
      {
        toolCallId: `call_permission_check_reveal_${offset}_${Identifier.ascending("part")}`,
        messages: [],
        abortSignal: abort, context:{},
      },
    )
    tools = await resolve()
  }
  abort.throwIfAborted()
  markActivity(`resolve:${title}:done`)
  return { session, assistant, processor, tools, abort }
}

async function executeTool(
  tool: import("ai").Tool,
  input: unknown,
  callID: string,
  abortSignal: AbortSignal,
  processor?: SessionProcessor.Info,
) {
  abortSignal.throwIfAborted()
  if (!tool.execute) throw new Error(`SessionLoop Tool ${callID} has no execute adapter`)
  markActivity(`execute:${callID}:start`)
  const result = await tool.execute(input, { toolCallId: callID, messages: [], abortSignal,context:{} })
  if (!result || typeof result !== "object" || !("output" in result) || typeof result.output!=="string") throw new Error("Expected completed Tool output")
  if (processor) {
    await processor.completeRecoveredToolPart({
      toolCallID: callID,
      toolInput: input,
      output: result as {
        output: string
        title: string
        metadata: Record<string, unknown>
        attachments?: Message.FilePart[]
      },
    })
  }
  markActivity(`execute:${callID}:done`)
  return result
}

async function allowPendingExecution<T>(
  signal: AbortSignal,
  sessionID: string,
  execution: Promise<T>,
  label: string,
): Promise<T> {
  execution.catch(() => undefined)
  const request = await waitForValue(
    signal,
    async () => (await PermissionAuthority.list()).find((item) => item.sessionID === sessionID),
    `${label} permission request`,
  )
  await PermissionAuthority.reply({
    requestID: request.id,
    decision: "allow_once",
    actorID: "permission-check",
    autoReply: false,
  })
  return execution
}

async function completeSyntheticAssistant(assistant: Message.Assistant): Promise<void> {
  await Session.updateMessage({
    ...assistant,
    finish: "tool-calls",
    time: { ...assistant.time, completed: Date.now() },
  })
}

// Read-only waits (prompt receipts and the ACP approval notification) have
// no cancellation API. Release the waiter so the owning finally can settle them.
async function waitWithCancellation<T>(signal: AbortSignal, pending: Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  signal.addEventListener("abort", abort, { once: true })
  try {
    return await Promise.race([pending, cancelled.promise])
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

async function main(controller: AbortController) {
  const { signal } = controller
  declareNativeTaskProcessDeployment()
  const root = await createManagedTemporaryDirectory(process.env.OPENCORVUS_TEST_PROCESS_ROOT!, "permission-check-")
  const projectDirectory = path.join(root, "project")
  const mcpTaskState = path.join(root, "permission-task-state.json")
  const pluginState = path.join(root, "permission-plugin-state.ndjson")
  const mcpFixture = path.join(root, "permission-check-mcp.mjs")
  const mcpTaskFixture = path.join(root, "permission-task-check-mcp.mjs")
  const pluginFixture = path.join(root, "permission-check-plugin.mjs")
  const modelServer = openAiCompatibleModelServer()
  let server: ReturnType<typeof Server.listen> | undefined
  let failure: unknown
  try {
    await fs.mkdir(projectDirectory, { recursive: true })
    const git = Bun.spawnSync(["git", "init"], { cwd: projectDirectory })
    if (git.exitCode !== 0) throw new Error(git.stderr.toString())
    await writeMcpFixture(mcpFixture)
    await writeMcpTaskFixture(mcpTaskFixture, mcpTaskState)
    await writePluginFixture(pluginFixture, pluginState)

    signal.throwIfAborted()
    await Instance.provide({
      directory: projectDirectory,
      fn: () => Config.updateProjectPatch({ plugin: [`file:///${pluginFixture.replaceAll("\\", "/")}`] }),
    })
    await Instance.disposeAll()
    const evidence = await Instance.provide({
      directory: projectDirectory,
      init: InstanceBootstrap,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "full_access",
          model: "permission-check-provider/permission-check-model",
          provider: {
            "permission-check-provider": {
              name: "Permission checker provider",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${modelServer.port}/permission-check-model`,
              models: {
                "permission-check-model": {
                  name: "Permission checker model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 1_000_000, output: 4_096 },
                },
              },
            },
          },
          mcp: {
            permission_check_mcp: {
              type: "local",
              command: [process.execPath, mcpFixture],
              enabled: true,
              timeout: 10_000,
            },
            permission_task_check_mcp: {
              type: "local",
              command: [process.execPath, mcpTaskFixture],
              enabled: true,
              timeout: 10_000,
            },
          },
        })

        const defaultRun = await resolveSessionTools(signal, "Permission checker default Full access", ["write"])
        const defaultTarget = path.join(projectDirectory, "default-full-access.txt")
        await executeTool(
          defaultRun.tools.write,
          { filePath: defaultTarget, content: "default-full-access" },
          "call_permission_check_default",
          defaultRun.abort,
          defaultRun.processor,
        )
        await completeSyntheticAssistant(defaultRun.assistant)

        await Config.updateProjectPatch({ permission_mode: "ask" })
        const askRun = await resolveSessionTools(signal, "Permission checker Ask me", ["write"])
        const askTarget = path.join(projectDirectory, "ask-approved.txt")
        const pending = executeTool(
          askRun.tools.write,
          { filePath: askTarget, content: "approved" },
          "call_permission_check_ask",
          askRun.abort,
          askRun.processor,
        )
        await allowPendingExecution(signal, askRun.session.id, pending, "SessionLoop Ask me")
        await completeSyntheticAssistant(askRun.assistant)

        const transportRun = await resolveSessionTools(signal, "Permission checker transport hydration", ["write"])
        const transportTarget = path.join(projectDirectory, "transport-approved.txt")
        const transportExecution = executeTool(
          transportRun.tools.write,
          { filePath: transportTarget, content: "transport-approved" },
          "call_permission_check_transport",
          transportRun.abort,
        )
        transportExecution.catch(() => undefined)
        const transportRequest = await waitForValue(signal, async () => {
          return (await PermissionAuthority.list()).find((request) => request.sessionID === transportRun.session.id)
        }, "transport permission request")

        const mcpRun = await resolveSessionTools(signal, "Permission checker real MCP", [
          "permission_check_mcp_controlled_echo",
          "computer_session",
          "browser_session",
          "schedule",
        ])
        const mcpTool = mcpRun.tools.permission_check_mcp_controlled_echo
        if (!mcpTool) throw new Error("SessionLoop did not project the controlled MCP Tool")
        const mcpResult = await allowPendingExecution(
          signal,
          mcpRun.session.id,
          executeTool(
            mcpTool,
            { value: "controlled" },
            "call_permission_check_mcp",
            mcpRun.abort,
            mcpRun.processor,
          ),
          "controlled MCP",
        )
        const mcpArtifactPart = (await MessageStore.parts(mcpRun.assistant.id)).find(
          (part) => part.type === "interactive-artifact",
        )
        if (!mcpArtifactPart || mcpArtifactPart.type !== "interactive-artifact") {
          throw new Error("Real MCP Tool execution did not materialize its MCP App artifact")
        }
        const mcpAppResult = await allowPendingExecution(
          signal,
          mcpRun.session.id,
          handleMcpAppHostRequest({
            signal,
            sessionID: mcpRun.session.id,
            artifactID: mcpArtifactPart.artifactID,
            request: {
              method: "tools/call",
              params: { name: "controlled_echo", arguments: { value: "controlled-mcp-app" } },
            },
          }),
          "controlled MCP App",
        )
        const computerSessionTool = mcpRun.tools.computer_session
        if (!computerSessionTool) throw new Error("SessionLoop did not project the built-in computer_session Tool")
        let computerError = ""
        try {
          await allowPendingExecution(
            signal,
            mcpRun.session.id,
            executeTool(
              computerSessionTool,
              { action: "destroy", session_id: "permission-check-missing-computer" },
              "call_permission_check_computer",
              mcpRun.abort,
              mcpRun.processor,
            ),
            "Computer Use",
          )
        } catch (error) {
          signal.throwIfAborted()
          computerError = error instanceof Error ? error.message : String(error)
        }
        const computerResult = { error: computerError }
        const browserSessionTool = mcpRun.tools.browser_session
        if (!browserSessionTool) throw new Error("SessionLoop did not project the built-in browser_session Tool")
        let browserError = ""
        try {
          await allowPendingExecution(
            signal,
            mcpRun.session.id,
            executeTool(
              browserSessionTool,
              { action: "close", session_id: "permission-check-missing-session" },
              "call_permission_check_browser_close",
              mcpRun.abort,
              mcpRun.processor,
            ),
            "Browser Use",
          )
        } catch (error) {
          signal.throwIfAborted()
          browserError = error instanceof Error ? error.message : String(error)
        }
        const browserStatus = { error: browserError }
        const scheduleTool = mcpRun.tools.schedule
        if (!scheduleTool) throw new Error("SessionLoop did not project the schedule Tool")
        // The target must be idle before another session asks the scheduler to
        // wake it. Otherwise it attempts to recover its own in-flight run tool.
        const target = await resolveSessionTools(signal, "Permission checker scheduled target", ["schedule"])
        const targetSchedule = target.tools.schedule
        if (!targetSchedule) throw new Error("SessionLoop did not project schedule on the target")
        const scheduled = await allowPendingExecution(
          signal,
          target.session.id,
          executeTool(
            targetSchedule,
            {
              action: "create",
              name: "Permission checker future schedule",
              recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
              prompt: "Permission checker future schedule",
              scope: "session",
              executionMode: "local",
            },
            "call_permission_check_schedule_create",
            target.abort,
            target.processor,
          ),
          "schedule create",
        )
        await completeSyntheticAssistant(target.assistant)
        const scheduledReceipt = JSON.parse(String((scheduled as {output:string})?.output ?? "{}"))
        const automationId = scheduledReceipt?.automationId
        if (typeof automationId !== "string" || typeof scheduledReceipt.revisionId !== "string") {
          throw new Error(`Schedule Tool did not return its automation identity: ${JSON.stringify(scheduled)}`)
        }
        const scheduleRun = await allowPendingExecution(
          signal,
          mcpRun.session.id,
          executeTool(
            scheduleTool,
            { action: "run", automationId },
            "call_permission_check_schedule_run",
            mcpRun.abort,
            mcpRun.processor,
          ),
          "schedule run",
        )
        const fire = JSON.parse(scheduleRun.output)
        if (
          fire.automationId !== automationId || fire.automationRevisionId !== scheduledReceipt.revisionId ||
          fire.origin !== "manual_tool" || fire.state !== "succeeded" || fire.attemptCount !== 1 ||
          fire.runs?.length !== 1 || fire.runs[0].sessionId !== target.session.id || fire.runs[0].outcome !== "succeeded"
        ) throw new Error(`Expected one successful wake of the scheduled session, got ${scheduleRun.output}`)
        markActivity("matrix:scheduler-run-complete")
        const unscheduled = await allowPendingExecution(
          signal,
          mcpRun.session.id,
          executeTool(
            scheduleTool,
            { action: "delete", automationId, expectedRevisionId: scheduledReceipt.revisionId },
            "call_permission_check_schedule_delete",
            mcpRun.abort,
            mcpRun.processor,
          ),
          "schedule delete",
        )
        await completeSyntheticAssistant(mcpRun.assistant)
        const mcpTaskRun = await resolveSessionTools(signal, "Permission checker durable MCP task", [
          "permission_task_check_mcp_controlled_task",
        ])
        const mcpTask = mcpTaskRun.tools.permission_task_check_mcp_controlled_task
        if (!mcpTask) throw new Error("SessionLoop did not project the controlled MCP task Tool")
        let interruptedTaskError = ""
        try {
          await allowPendingExecution(
            signal,
            mcpTaskRun.session.id,
            executeTool(
              mcpTask,
              { value: "durable-task" },
              "call_permission_check_mcp_task",
              mcpTaskRun.abort,
              mcpTaskRun.processor,
            ),
            "durable MCP task",
          )
        } catch (error) {
          signal.throwIfAborted()
          interruptedTaskError = error instanceof Error ? error.message : String(error)
        }
        if (!interruptedTaskError) throw new Error("Controlled MCP task did not interrupt its first transport")
        markActivity("matrix:mcp-task-interrupted")
        const beforeRestart = JSON.parse(await fs.readFile(mcpTaskState, "utf8")) as { calls: number; polls?: number }
        if (beforeRestart.calls !== 1 || beforeRestart.polls !== 1) {
          throw new Error(`Controlled MCP task interruption mismatch: ${JSON.stringify(beforeRestart)}`)
        }
        markActivity("matrix:history-start")
        const history = await PermissionAuthority.history()
        markActivity("matrix:history-done")
        // Model a process boundary before the outer Instance lease closes. The
        // pending Ask invocation owns a process-local runtime contract; a real
        // process exit drops that owner while its durable permission request
        // remains available to the restarted transports below.
        const defaultFile = await fs.readFile(defaultTarget, "utf8")
        markActivity("matrix:read-default")
        const askFile = await fs.readFile(askTarget, "utf8")
        markActivity("matrix:read-ask")
        const pluginEvidence = (await fs.readFile(pluginState, "utf8")).trim().split("\n").map((line) => JSON.parse(line))
        markActivity("matrix:read-plugin")
        const pendingCount = (await PermissionAuthority.list()).length
        markActivity("matrix:list-pending")
        const collected = {
          defaultSessionID: defaultRun.session.id,
          askSessionID: askRun.session.id,
          defaultFile,
          askFile,
          mcpResult,
          mcpAppResult,
          computer: computerResult,
          browserStatus,
          schedule: { scheduled, run: scheduleRun, unscheduled },
          plugin: pluginEvidence,
          mcpTaskRecovery: {
            sessionID: mcpTaskRun.session.id,
            assistantID: mcpTaskRun.assistant.id,
            callID: "call_permission_check_mcp_task",
            interruptedTaskError,
          },
          transportRecovery: {
            sessionID: transportRun.session.id,
            requestID: transportRequest.id,
            toolCallID: transportRequest.toolCallID,
            target: transportTarget,
          },
          pending: pendingCount,
          events: history.map((row) => row.event_type),
          modes: history.map((row) => row.mode),
          actors: history.map((row) => row.actor_id),
          providers: history.map((row) => row.provider_kind),
          toolNames: history.map((row) => row.tool_name),
          decisions: history.filter((row) => row.decision_scope).map((row) => row.decision_scope),
        }
        markActivity("matrix:return-evidence")
        return collected
      },
    })
    {
      using runtimeBoundary = RuntimeExecutionSettlement.acquireSettlementGate()
      runtimeBoundary.closeAdmission(["scheduler_automation_fire", "session_wake_loop"])
      runtimeBoundary.requestCancellation(["session_wake_loop"], new Error("Permission checker process boundary"))
      markActivity("matrix:runtime-settlement-start")
      await runtimeBoundary.waitForIdle(["scheduler_automation_fire", "session_wake_loop"], INACTIVITY_MS)
      markActivity("matrix:runtime-settlement-done")
      runtimeBoundary.commit()
    }
    SessionPrompt.cancel(
      evidence.mcpTaskRecovery.sessionID,
      projectDirectory,
      createExecutionCancellationOrigin({
        actor: "runtime",
        source: "process.shutdown",
        surface: "permission-modes-check",
        reason: "Permission checker process boundary",
        targetSessionID: evidence.mcpTaskRecovery.sessionID,
      }),
    )
    markActivity("matrix:prompt-cancelled")
    await waitWithCancellation(signal, SessionPrompt.waitForFinish(evidence.mcpTaskRecovery.sessionID))
    markActivity("matrix:prompt-finished")
    for (const sessionID of [
      evidence.defaultSessionID,
      evidence.askSessionID,
      evidence.transportRecovery.sessionID,
      evidence.mcpTaskRecovery.sessionID,
    ]) {
      SessionPrompt.cancel(
        sessionID,
        projectDirectory,
        createExecutionCancellationOrigin({
          actor: "runtime",
          source: "process.shutdown",
          surface: "permission-modes-check",
          reason: "Permission checker phase completed",
          targetSessionID: sessionID,
        }),
      )
      await waitWithCancellation(signal, SessionPrompt.waitForFinish(sessionID, projectDirectory))
      await SessionPrompt.release(sessionID, projectDirectory)
      markActivity(`matrix:dispose-runtime:${sessionID}`)
      await Instance.provide({ directory: projectDirectory, fn: () => SessionRuntimeContractStore.dispose(sessionID) })
    }
    await Instance.disposeAll()
    markActivity("matrix:process-boundary-complete")
    markActivity("matrix:evidence-collected")
    if (
      evidence.defaultFile !== "default-full-access" ||
      evidence.askFile !== "approved" ||
      !JSON.stringify(evidence.mcpResult).includes("controlled") ||
      !JSON.stringify(evidence.mcpAppResult).includes("controlled-mcp-app") ||
      !JSON.stringify(evidence.computer).includes("not found") ||
      !JSON.stringify(evidence.browserStatus).includes("permission-check-missing-session") ||
      !JSON.stringify(evidence.schedule).includes("Permission checker future schedule") ||
      !evidence.plugin.some((entry: {phase:string;tool:string}) => entry.phase === "before" && entry.tool === "write") ||
      !evidence.plugin.some((entry: {phase:string;tool:string}) => entry.phase === "after" && entry.tool === "write") ||
      evidence.pending !== 1 ||
      !evidence.providers.includes("mcp") ||
      !evidence.providers.includes("mcp_app") ||
      !evidence.toolNames.includes("browser_session") ||
      !evidence.toolNames.includes("computer_session")
    ) {
      throw new Error(`Permission checker result mismatch: ${JSON.stringify(evidence)}`)
    }
    // `full_access` is a Permission mode column, not a ledger event type — the
    // event union is declared by `PermissionEventType` in permission.sql.ts.
    // Assert both halves of the full-access path: the request carried the mode,
    // and the policy settled the decision itself.
    if (!evidence.modes.includes("full_access")) {
      throw new Error("Permission checker missed a full_access ledger decision mode")
    }
    if (!evidence.actors.includes("full-access-policy")) {
      throw new Error("Permission checker missed the full-access policy decision actor")
    }
    // `mcp_task_status` belongs to the restarted poll and is asserted after MCP
    // task recovery below, where it is actually produced.
    for (const required of ["requested", "allowed_once", "execution_started", "mcp_task_created", "execution_succeeded"] as const) {
      if (!evidence.events.includes(required)) throw new Error(`Permission checker missed ledger event ${required}`)
    }
    await Instance.provide({
      directory: projectDirectory,
      init: InstanceBootstrap,
      fn: async () => {
        markActivity("matrix:mcp-task-recovery-start")
        const recoveredPart = await waitForValue(
          signal,
          async () => {
            const part = (await MessageStore.parts(evidence.mcpTaskRecovery.assistantID)).find(
              (candidate) =>
                candidate.type === "tool" && candidate.callID === evidence.mcpTaskRecovery.callID,
            )
            return part?.type === "tool" && part.state.status === "completed" ? part : undefined
          },
          "automatic MCP task recovery completion",
        )
        const state = JSON.parse(await fs.readFile(mcpTaskState, "utf8")) as { calls: number; polls?: number }
        const events = (await PermissionAuthority.history()).map((row) => row.event_type)
        if (
          !JSON.stringify(recoveredPart.state).includes("durable-task") ||
          state.calls !== 1 ||
          state.polls !== 2 ||
          !events.includes("mcp_task_status")
        ) {
          throw new Error(`MCP task recovery mismatch: ${JSON.stringify({ recoveredPart, state, events })}`)
        }
        Object.assign(evidence, { mcpTaskResult: recoveredPart.state, mcpTaskState: state, events })
      },
    })
    SessionPrompt.cancel(
      evidence.mcpTaskRecovery.sessionID,
      projectDirectory,
      createExecutionCancellationOrigin({
        actor: "runtime",
        source: "process.shutdown",
        surface: "permission-modes-check",
        reason: "Permission checker recovered task completed",
        targetSessionID: evidence.mcpTaskRecovery.sessionID,
      }),
    )
    markActivity("recovery:prompt-cancelled")
    await waitWithCancellation(signal, SessionPrompt.waitForFinish(evidence.mcpTaskRecovery.sessionID, projectDirectory))
    await SessionPrompt.release(evidence.mcpTaskRecovery.sessionID, projectDirectory)
    await Instance.provide({
      directory: projectDirectory,
      fn: () => SessionRuntimeContractStore.dispose(evidence.mcpTaskRecovery.sessionID),
    })
    markActivity("recovery:runtime-disposed")
    markActivity("transport:start")
    signal.throwIfAborted()
    server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
    const transports = await exerciseTransportClients(signal, server.url.origin, {
      projectDirectory,
      ...evidence.transportRecovery,
    })
    if (
      transports.sse !== evidence.transportRecovery.requestID ||
      transports.cli !== evidence.transportRecovery.requestID ||
      transports.acp !== evidence.transportRecovery.toolCallID ||
      transports.file !== "transport-approved"
    ) {
      throw new Error(`Permission transport checker mismatch: ${JSON.stringify(transports)}`)
    }
    return { ...evidence, transports }
  } catch (error) {
    failure = signal.aborted ? signal.reason : error
    controller.abort(failure)
    throw failure
  } finally {
    try {
      markActivity("cleanup:settle-runtime")
      // Both a live listener and a failed bind already own process settlement.
      if (server) await server.stop(true)
      else if (failure instanceof Server.ListenerStartupError) await failure.settled
      else {
        const terminated = await Server.settleCurrentProcessExecution("Permission checker cleanup", {
          disposeInstances: () => Instance.disposeAll(),
          runtimeInactivityTimeoutMilliseconds: INACTIVITY_MS,
        })
        await Server.releaseRuntimeHandoff(terminated.releaseHandoff)
      }
      markActivity("cleanup:runtime-settled")
      Database.close()
      await removeManagedDirectoryTree(root)
    } catch (error) {
      if (failure !== undefined) throw new AggregateError([failure, error], "Permission check and cleanup failed")
      throw error
    } finally {
      await modelServer.stop(true)
    }
  }
}

async function runWithInactivityWatchdog() {
  const controller = new AbortController()
  const timer = setInterval(() => {
    const inactiveFor = Date.now() - lastActivity
    if (inactiveFor >= INACTIVITY_MS) {
      controller.abort(
        new Error(
          `Permission checker inactivity exceeded ${INACTIVITY_MS}ms (idle ${inactiveFor}ms after ${lastActivityLabel})`,
        ),
      )
    }
  }, 1_000)
  try {
    const evidence = await main(controller)
    controller.signal.throwIfAborted()
    process.stdout.write(`${JSON.stringify({ status: "passed", ...evidence })}\n`)
  } finally {
    clearInterval(timer)
  }
}

await runWithInactivityWatchdog()
