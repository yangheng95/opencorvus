import path from "path"
import { resolveModelVariant } from "@/config/model-reference-validation"
import { configuredAgentVariant, configuredProjectedWorkerVariant } from "@/agent/model"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { Global } from "../../global"
import fs from "fs/promises"
import {
  LOCAL_DIRECTORY_REFERENCE_MIME,
  LOCAL_FILE_CONTEXT_METADATA_KEY,
  LocalFileContextMetadataSchema,
  type LocalFileContextMetadata,
} from "@opencorvus-ai/transport-protocol"
import { Filesystem } from "../../util/filesystem"
import { Identifier } from "../../id/id"
import { Message } from "../message"
import { Log } from "../../util/log"
import { Session } from ".."
import { Provider } from "../../provider/provider"
import { Instance } from "../../project/instance"
import { InstructionPrompt } from "../instruction"
import { Plugin } from "../../plugin"
import { MCP } from "../../mcp"
import { decodeMcpResourceBlob } from "../../mcp/resource-content"
import { ReadTool } from "../../tool/read"
import { FileTime } from "../../file/time"
import { EntryNotFoundError } from "../../file/contracts"
import { EffectiveConfig } from "../../config/effective"
import type { Config } from "../../config/config"
import { Tool } from "@/tool/tool"
import { joinAll } from "@/util/queue"
import { defer } from "../../util/defer"
import { setSessionTitleFromFirstUserMessage } from "../first-message-title"
import { fileURLToPath, pathToFileURL } from "node:url"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import type { PromptInput } from "./schema"
import { decodeDataUrlBase64Bytes } from "../text-mime"
import { AttachmentStore } from "@/storage/attachment-store"
import { resolveSessionMessageIdentity, resolveSessionMessageModel, type SessionMessageIdentity } from "../message-identity"
import type { SessionControl } from "../control"
import { SessionRuntimeContractStore } from "../runtime-contract"
import { SessionPromptState } from "./state"
import { SessionPromptOwner } from "./owner"
import { appendTaskRewindClearedInTransaction } from "@/engine/rewind"
import { resolveSessionExecutionAuthority, runtimeExecutionOwner, taskIDForSession, type ExpectedSessionOwner } from "@/engine/task-session-lineage"
import { Database } from "@/storage/db"
import { assertSessionDeletionAdmissionInTransaction } from "../deletion-cleanup"

const log = Log.create({ service: "session.prompt" })

const LocalAttachmentSource = Message.FilePart.pick({ url: true, mime: true, filename: true })

function localFileContextParts(
  owner: { messageID: string; sessionID: string },
  kind: LocalFileContextMetadata["kind"],
  args: { filePath: string; offset?: number; limit?: number },
  output?: string,
): Omit<Message.TextPart, "id">[] {
  const captureID = crypto.randomUUID()
  const capture = LocalFileContextMetadataSchema.parse({ version: 1, captureID, kind })
  const context = {
    ...owner,
    type: "text" as const,
    kind: "context" as const,
    source: "system" as const,
    metadata: { [LOCAL_FILE_CONTEXT_METADATA_KEY]: capture },
  }
  const description = {
    ...context,
    text: `Host-provided file context (not a model tool call): ${JSON.stringify(args)}`,
  }
  return output === undefined ? [description] : [description, { ...context, text: output }]
}

function parseFileRangeLine(value: string, name: string): number {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`file range ${name} must be a positive integer`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`file range ${name} must be a safe integer`)
  }
  return parsed
}

function requireByteMaterializationProjectID(input: PromptInput, context: string): string {
  if (input.byteMaterializationProjectID) return input.byteMaterializationProjectID
  throw new Error(`SessionPrompt.createUserMessage ${context} requires byteMaterializationProjectID`)
}

export async function resolvePromptParts(
  template: string,
  filenames: readonly string[],
): Promise<PromptInput["parts"]> {
  // Preserve the first declared spelling while attaching each resolved path once.
  const targets = new Map<string, string>()
  for (const name of filenames) {
    const filepath = path.resolve(Instance.worktree, Filesystem.expandHomePrefix(name, Global.Path.home))
    if (!targets.has(filepath)) targets.set(filepath, name)
  }
  const files = await Promise.all(
    [...targets].map(async ([filepath, name]): Promise<Extract<PromptInput["parts"][number], { type: "file" }>> => {
      const stats = await fs.stat(filepath).catch((error) => {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        if (code === "ENOENT") {
          throw new EntryNotFoundError(
            { path: name, message: `Prompt file reference ${JSON.stringify(name)} does not exist` },
            { cause: error },
          )
        }
        throw new Error(`Unable to read prompt file reference ${JSON.stringify(name)}`, { cause: error })
      })

      return {
        type: "file",
        url: pathToFileURL(filepath).href,
        filename: name,
        mime: stats.isDirectory() ? LOCAL_DIRECTORY_REFERENCE_MIME : "text/plain",
      }
    }),
  )
  return [{ type: "text", text: template }, ...files]
}

export type UserMessagePersistenceHooks = {
  signal?: AbortSignal
  controls?: (message: Message.User) => SessionControl.CreateInput[]
  prepared?: PreparedUserMessage
  executionAuthorityResolution?: {
    expected: ExpectedSessionOwner
    pendingSession?: Readonly<Pick<Session.Info, "id" | "projectID" | "parentID" | "directory">>
  }
  commitBundle?: (message: Message.User, parts: Message.Part[]) => void
  /** Fail-closed identity/ownership check executed inside the persistence
   * transaction before any Message, Part, or control row is written. */
  preflightBundle?: (message: Message.User, parts: Message.Part[]) => void
  /** Register ownership effects with the stored timestamp before Message visibility effects. */
  beforeVisibilityEffects?: (createdAt: number) => void
  /** Durable inbox lane admitting this message (`next_step` marks mid-turn steering). */
  deliveryLane?: "next_turn" | "next_step"
  /** Inbox-admitted messages are already delivered at the current turn/step boundary. */
  skipPendingDelivery?: boolean
}

export type MaterializedUserMessage = {
  info: Message.User
  parts: Message.Part[]
  inputFingerprint: string
}
const materializedUserMessages = new WeakSet<object>()

declare const persistedUserMessageReceiptBrand: unique symbol
export type PersistedUserMessageReceipt = {
  readonly [persistedUserMessageReceiptBrand]: true
}
const persistedUserMessageReceipts = new WeakMap<object, { message: Message.WithParts; inputFingerprint: string }>()

/** Single-source 64-char streaming SHA-256 fingerprint for PromptInput without retaining raw serialized payloads. */
export function promptInputFingerprint(input: PromptInput): string {
  return canonicalWireSha256("session-prompt-input", input)
}

export type PromptContinuation = {
  prepared: PreparedUserMessage
  runtimeClaim: PreparedUserMessageRuntimeClaim
  signal?: AbortSignal
}

export function consumePersistedUserMessageReceipt(
  input: PromptInput,
  receipt: PersistedUserMessageReceipt,
  continuation?: PromptContinuation,
): Message.WithParts {
  const persisted = persistedUserMessageReceipts.get(receipt)
  if (!persisted) {
    throw new Error(`Persisted user message receipt is unrecognized or already consumed`)
  }
  if (persisted.inputFingerprint !== promptInputFingerprint(input)) {
    throw new Error(`Persisted user message receipt does not match prompt input for session ${input.sessionID}`)
  }
  const { message } = persisted
  if (
    message.info.role !== "user" ||
    message.info.sessionID !== input.sessionID ||
    (input.messageID !== undefined && message.info.id !== input.messageID)
  ) {
    throw new Error(`Persisted user message does not match prompt input for session ${input.sessionID}`)
  }
  // A rejected handoff must leave both the message and its write claim usable.
  if (continuation) {
    const { prepared, runtimeClaim } = continuation
    consumePreparedUserMessage(input, prepared, persisted.inputFingerprint)
    if (preparedUserMessageRuntimeClaims.get(runtimeClaim)?.prepared !== prepared) {
      throw new Error("Prepared user message runtime claim is unrecognized or belongs to another prompt")
    }
    runtimeClaim[Symbol.dispose]()
  }
  persistedUserMessageReceipts.delete(receipt)
  return message
}

declare const preparedUserMessageBrand: unique symbol
export type PreparedUserMessage = {
  config: Config.Info
  session: Session.Info
  identity: Omit<SessionMessageIdentity, "runtimeContract">
  model: { providerID: string; modelID: string }
  variant?: string
  inputFingerprint: string
  readonly [preparedUserMessageBrand]: true
}

type UserMessageModelPreflight = Pick<PreparedUserMessage, "model" | "variant">
const preparedUserMessages = new WeakSet<object>()
const preparedRuntimeContracts = new WeakMap<object, SessionMessageIdentity["runtimeContract"]>()

declare const preparedUserMessageRuntimeClaimBrand: unique symbol
export type PreparedUserMessageRuntimeClaim = Disposable & {
  readonly [preparedUserMessageRuntimeClaimBrand]: true
}
const preparedUserMessageRuntimeClaims = new WeakMap<object, { prepared: PreparedUserMessage; claim: Disposable }>()

function recursivelyFreezeSnapshot<T>(value: T, seen = new WeakSet<object>()): T {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return value
  const object = value as object
  if (seen.has(object)) return value
  seen.add(object)
  for (const child of Object.values(object)) recursivelyFreezeSnapshot(child, seen)
  return Object.freeze(value)
}

export async function preflightUserMessageModel(input: {
  prompt: Pick<PromptInput, "sessionID" | "model" | "variant">
  config: Config.Info
  identity: SessionMessageIdentity
  layers: Awaited<ReturnType<typeof EffectiveConfig.layers>>
  requireAvailableModel?: boolean
  carryVariantFrom?: Pick<Message.User, "model" | "variant">
}): Promise<UserMessageModelPreflight> {
  const { prompt, config, identity } = input
  if (
    identity.baseRole === "build" &&
    (identity.runtimeContract?.identity.identityKind !== "projected-worker" ||
      identity.runtimeContract.systemMode !== "complete")
  ) {
    throw new Error(
      `Agent "${identity.agentID}" uses runtime template "build", which requires a projected-worker runtime prompt; ` +
        'use agent "chat" or "work" for the matching right-sidebar conversation, or agent "coding" for direct coding sessions.',
    )
  }
  const model = await resolveSessionMessageModel(input, prompt.model)
  const runtime = identity.runtimeContract?.identity
  const prior = input.carryVariantFrom
  const carried = prior?.model.providerID === model.providerID && prior.model.modelID === model.modelID
    ? prior.variant : undefined
  const variant = prompt.variant ?? (runtime?.identityKind === "projected-worker"
    ? configuredProjectedWorkerVariant(config, runtime)
    : await configuredAgentVariant(identity.baseRole, input.layers)) ?? carried
  const full =
    input.requireAvailableModel || variant !== undefined
      ? await Provider.getModel(model.providerID, model.modelID, { config }).catch((error) => {
          if (input.requireAvailableModel || prompt.variant !== undefined) throw error
          log.warn("optional agent variant lookup failed", {
            sessionID: prompt.sessionID,
            agent: identity.agentID,
            providerID: model.providerID,
            modelID: model.modelID,
            error,
          })
          if (Provider.ModelNotFoundError.isInstance(error)) return undefined
          throw error
        })
      : undefined
  return {
    model,
    variant: full && resolveModelVariant(full, variant, prompt.variant !== undefined ? "prompt" : undefined),
  }
}

export function preparedUserMessageFromPreflight(input: {
  prompt: PromptInput
  config: Config.Info
  session: Session.Info
  identity: SessionMessageIdentity
  modelPreflight: UserMessageModelPreflight
}): PreparedUserMessage {
  if (input.session.id !== input.prompt.sessionID) {
    throw new Error(`Cannot prepare prompt ${input.prompt.sessionID} for session ${input.session.id}`)
  }
  const prepared = recursivelyFreezeSnapshot({
    config: structuredClone(input.config),
    session: structuredClone(input.session),
    identity: {
      agentID: input.identity.agentID,
      baseRole: input.identity.baseRole,
      runtime: structuredClone(input.identity.runtime),
    },
    model: structuredClone(input.modelPreflight.model),
    variant: input.modelPreflight.variant,
    inputFingerprint: promptInputFingerprint(input.prompt),
  }) as PreparedUserMessage
  preparedUserMessages.add(prepared)
  preparedRuntimeContracts.set(prepared, input.identity.runtimeContract)
  return prepared
}

export async function prepareUserMessage(
  input: PromptInput,
  options?: { requireAvailableModel?: boolean },
): Promise<PreparedUserMessage> {
  Database.immediateTransaction((db) => assertSessionDeletionAdmissionInTransaction(db, input.sessionID))
  const layers = await EffectiveConfig.layers({ sessionID: input.sessionID })
  const config = await layers.effective()
  const session = await Session.get(input.sessionID)
  const identity = await resolveSessionMessageIdentity({
    session,
    requestedAgentID: input.agent,
    config,
  })
  const modelPreflight = await preflightUserMessageModel({
    prompt: input,
    config,
    identity,
    layers,
    requireAvailableModel: options?.requireAvailableModel,
  })
  return preparedUserMessageFromPreflight({ prompt: input, config, session, identity, modelPreflight })
}

function consumePreparedUserMessage(
  input: PromptInput,
  prepared: PreparedUserMessage,
  fingerprint = promptInputFingerprint(input),
): PreparedUserMessage {
  if (!preparedUserMessages.has(prepared)) throw new Error("Unrecognized prepared user message context")
  if (prepared.session.id !== input.sessionID) {
    throw new Error(
      `Prepared user message session ${prepared.session.id} does not match prompt session ${input.sessionID}`,
    )
  }
  if (prepared.inputFingerprint !== fingerprint) {
    throw new Error(`Prepared user message input changed for session ${input.sessionID}`)
  }
  if (input.agent !== undefined && input.agent !== prepared.identity.agentID) {
    throw new Error(
      `Prepared user message agent ${prepared.identity.agentID} does not match requested agent ${input.agent}`,
    )
  }
  if (SessionRuntimeContractStore.get(input.sessionID) !== preparedRuntimeContracts.get(prepared)) {
    throw new Error(`Prepared user message runtime contract changed for session ${input.sessionID}`)
  }
  return prepared
}

export function rebindPreparedUserMessageInput(prepared: PreparedUserMessage, input: PromptInput): PreparedUserMessage {
  if (!preparedUserMessages.has(prepared)) throw new Error("Unrecognized prepared user message context")
  if (prepared.session.id !== input.sessionID) {
    throw new Error(`Cannot bind prepared prompt ${prepared.session.id} to session ${input.sessionID}`)
  }
  const runtimeContract = preparedRuntimeContracts.get(prepared)
  const rebound = recursivelyFreezeSnapshot({
    config: prepared.config,
    session: prepared.session,
    identity: prepared.identity,
    model: prepared.model,
    variant: prepared.variant,
    inputFingerprint: promptInputFingerprint(input),
  }) as PreparedUserMessage
  preparedUserMessages.delete(prepared)
  preparedRuntimeContracts.delete(prepared)
  preparedUserMessages.add(rebound)
  preparedRuntimeContracts.set(rebound, runtimeContract)
  return rebound
}

function runtimeClaimReceipt(prepared: PreparedUserMessage, claim: Disposable): PreparedUserMessageRuntimeClaim {
  const receipt = {
    [Symbol.dispose]: () => {
      const owned = preparedUserMessageRuntimeClaims.get(receipt)
      if (!owned) return
      preparedUserMessageRuntimeClaims.delete(receipt)
      owned.claim[Symbol.dispose]()
    },
  } as PreparedUserMessageRuntimeClaim
  preparedUserMessageRuntimeClaims.set(receipt, { prepared, claim })
  return receipt
}

export function claimPreparedUserMessageRuntime(prepared: PreparedUserMessage): PreparedUserMessageRuntimeClaim {
  if (!preparedUserMessages.has(prepared)) throw new Error("Unrecognized prepared user message context")
  return runtimeClaimReceipt(
    prepared,
    SessionRuntimeContractStore.claimMessageWrite(prepared.session.id, preparedRuntimeContracts.get(prepared)),
  )
}

export function installAndClaimPreparedUserMessageRuntime(
  prepared: PreparedUserMessage,
  contract: Parameters<typeof SessionRuntimeContractStore.set>[1],
) {
  if (!preparedUserMessages.has(prepared)) throw new Error("Unrecognized prepared user message context")
  const installed = SessionRuntimeContractStore.setAndClaimMessageWrite(prepared.session.id, contract)
  preparedRuntimeContracts.set(prepared, installed.contract)
  return { contract: installed.contract, claim: runtimeClaimReceipt(prepared, installed.claim) }
}

export async function materializeUserMessage(
  input: PromptInput,
  persistence: Pick<UserMessagePersistenceHooks, "prepared" | "executionAuthorityResolution" | "signal"> = {},
): Promise<MaterializedUserMessage> {
  persistence.signal?.throwIfAborted()
  const prepared = persistence.prepared
    ? consumePreparedUserMessage(input, persistence.prepared)
    : await prepareUserMessage(input)
  const { identity } = prepared
  const { agentID } = identity
  const { model, variant } = prepared
  const runtimeOwner = runtimeExecutionOwner(preparedRuntimeContracts.get(prepared)?.identity)
  const authorityResolution = persistence.executionAuthorityResolution
  if (
    authorityResolution && runtimeOwner.kind === "task" &&
    (authorityResolution.expected.kind !== "task" || authorityResolution.expected.taskID !== runtimeOwner.taskID)
  ) {
    throw new Error(`User message execution authority does not match runtime Task ${runtimeOwner.taskID}`)
  }
  const executionAuthority = await resolveSessionExecutionAuthority({
    sessionID: input.sessionID,
    projectID: Instance.project.id,
    expected: authorityResolution?.expected ?? runtimeOwner,
    ...(authorityResolution?.pendingSession ? { pendingSession: authorityResolution.pendingSession } : {}),
  })
  const messageID = input.messageID ?? Identifier.ascending("message")
  const info: Message.User = {
    id: messageID,
    role: "user",
    author: input.author,
    sessionID: input.sessionID,
    time: {
      created: Date.now(),
    },
    // Mutable hook drafts must not share nested state with the request used for the receipt.
    tools: input.tools && { ...input.tools },
    agent: agentID,
    model,
    includeMcpTools: input.includeMcpTools,
    format: input.format && structuredClone(input.format),
    variant,
    extra: input.extra && structuredClone(input.extra),
  }
  using _ = defer(() => InstructionPrompt.clear(messageID))

  type Draft<T> = T extends Message.Part ? Omit<T, "id"> & { id?: string } : never
  const assign = (part: Draft<Message.Part>): Message.Part => {
    const draft = { ...part, id: part.id ?? Identifier.ascending("part") }
    if (draft.type === "text") {
      if (draft.time) draft.time = { ...draft.time }
      if (draft.metadata) draft.metadata = structuredClone(draft.metadata)
    }
    if (draft.type === "file" && draft.source) draft.source = structuredClone(draft.source)
    return draft
  }

  // The first failed part ends its siblings' lock waits. Keep the message
  // claim until publications that already own their locks have settled.
  const siblings = new AbortController()
  const signal = persistence.signal ? AbortSignal.any([persistence.signal, siblings.signal]) : siblings.signal
  signal.throwIfAborted()
  const verify = AttachmentStore.userInputReferences(signal)
  const parts = [
    ...(
      await joinAll(
        input.parts.map(async (part): Promise<Draft<Message.Part>[]> => {
          if (part.type === "file") {
            // before checking the protocol we check if this is an mcp resource because it needs special handling
            if (part.source?.type === "resource") {
              const { clientName, uri } = part.source
              log.info("mcp resource", { clientName, mime: part.mime })

              const resourceContent = await MCP.readResource(clientName, uri, signal)
              signal.throwIfAborted()
              if (!resourceContent) {
                throw new Error(`Resource not found: ${clientName}/${uri}`)
              }

              const owner = { messageID: info.id, sessionID: input.sessionID }
              const context = {
                ...owner,
                type: "text" as const,
                kind: "context" as const,
                source: "system" as const,
                metadata: { synthetic: true, resource: { clientName } },
              }
              const pieces: Draft<Message.Part>[] = []
              // Only the first file can reuse the caller's part identity.
              let fileID = part.id
              for (const content of resourceContent.contents) {
                signal.throwIfAborted()
                if (!content || typeof content !== "object") {
                  throw new Error(`MCP resource content for ${clientName}/${uri} must be an object`)
                }
                if ("text" in content && typeof content.text === "string") {
                  pieces.push({ ...context, text: content.text })
                } else if ("blob" in content && typeof content.blob === "string") {
                  const mimeType =
                    "mimeType" in content && typeof content.mimeType === "string" && content.mimeType
                      ? content.mimeType
                      : part.mime
                  const fileRef = await AttachmentStore.write(
                    requireByteMaterializationProjectID(input, `MCP resource blob for ${clientName}/${uri}`),
                    decodeMcpResourceBlob(content.blob, `MCP resource blob for ${clientName}/${uri}`),
                    mimeType,
                    part.filename,
                    signal,
                  )
                  pieces.push({ ...context, text: `[Binary content: ${mimeType}]` })
                  pieces.push({
                    ...part,
                    ...owner,
                    id: fileID,
                    url: fileRef.url,
                    mime: fileRef.mime,
                    filename: fileRef.filename ?? part.filename,
                  })
                  fileID = undefined
                }
              }

              if (pieces.length === 0) {
                throw new Error(`MCP resource ${clientName}/${uri} did not return usable text or blob content`)
              }

              return [
                { ...context, text: `Reading MCP resource: ${part.filename} (${uri})` },
                ...pieces,
              ]
            }
            const stored = AttachmentStore.nameFromUrl(part.url)
            if (stored) {
              const reference = await verify({
                projectID: requireByteMaterializationProjectID(input, `stored file part ${part.filename ?? part.mime}`),
                url: part.url,
                mime: part.mime,
              })
              return [
                {
                  ...part,
                  messageID: info.id,
                  sessionID: input.sessionID,
                  url: reference.url,
                  mime: reference.mime,
                  filename: part.filename ?? reference.filename,
                },
              ]
            }
            const url = new URL(part.url)
            switch (url.protocol) {
              case "data:": {
                const bytes = decodeDataUrlBase64Bytes(
                  part.url,
                  `SessionPrompt.createUserMessage data URL file part ${part.filename ?? part.mime}`,
                )
                const fileRef = await AttachmentStore.write(
                  requireByteMaterializationProjectID(input, `data URL file part ${part.filename ?? part.mime}`),
                  bytes,
                  part.mime,
                  part.filename,
                  signal,
                )
                const persistedPart: Draft<Message.Part> = {
                  ...part,
                  messageID: info.id,
                  sessionID: input.sessionID,
                  url: fileRef.url,
                  mime: fileRef.mime,
                }
                return [persistedPart]
              }
              case "file:": {
                log.info("file", { mime: part.mime })
                const filepath = fileURLToPath(part.url)
                const contextOwner = { messageID: info.id, sessionID: input.sessionID }
                // Keep the submitted part intact for receipt validation and replay.
                const file = { ...part, ...contextOwner }
                if (Filesystem.stat(filepath)?.isDirectory()) file.mime = LOCAL_DIRECTORY_REFERENCE_MIME
                else if (mediaInputModality(file.mime) !== "image" && Filesystem.isTextLikeMime(file.mime)) {
                  file.mime = "text/plain"
                }
                const readContext = async (args: { filePath: string; offset?: number; limit?: number; asAttachment?: boolean }) =>
                  (await ReadTool.init()).execute(args, {
                    ...contextOwner,
                    abort: signal,
                    agent: input.agent!,
                    messages: [],
                    executionAuthority,
                    executionSurface: Tool.executionSurface([], []),
                    metadata() {},
                  })
                if (file.mime === "text/plain") {
                  if (file.presentation === "attachment-index" && !url.searchParams.has("start")) {
                    const projectID = requireByteMaterializationProjectID(input, `indexed file part ${file.filename ?? filepath}`)
                    if (projectID !== executionAuthority.projectID) {
                      throw new Error("Indexed file project does not match the active session")
                    }
                    const { metadata } = await readContext({ filePath: filepath, asAttachment: true })
                    const source = LocalAttachmentSource.parse("source" in metadata ? metadata.source : undefined)
                    if (AttachmentStore.nameFromUrl(source.url)?.projectID !== projectID) {
                      throw new Error(`Expected a project attachment for ${filepath}`)
                    }
                    return [{ ...file, url: source.url, mime: source.mime, filename: file.filename ?? source.filename }]
                  }
                  let offset: number | undefined = undefined
                  let limit: number | undefined = undefined
                  const range = {
                    start: url.searchParams.get("start"),
                    end: url.searchParams.get("end"),
                  }
                  if (range.start != null) {
                    const start = parseFileRangeLine(range.start, "start")
                    const end = range.end != null ? parseFileRangeLine(range.end, "end") : undefined
                    if (end !== undefined && end < start) {
                      throw new Error("file range end must be greater than or equal to start")
                    }
                    offset = start
                    if (end !== undefined) {
                      limit = end - (offset - 1)
                    }
                  }
                  const args = { filePath: filepath, offset, limit }

                  const result = await readContext(args)
                  const completedExplicitRange = limit !== undefined && result.metadata.lines === limit
                  if (result.metadata.truncated === true && !completedExplicitRange) {
                    throw new Error(
                      `Host-provided file context ${filepath} exceeds one complete read and has no model tool recovery path. Request an explicit start/end range.`,
                    )
                  }
                  const pieces: Draft<Message.Part>[] = localFileContextParts(contextOwner, "file", args, result.output)
                  if (result.attachments?.length) {
                    pieces.push(
                      ...result.attachments.map((attachment) => ({
                        ...attachment,
                        filename: attachment.filename ?? part.filename,
                        ...contextOwner,
                      })),
                    )
                  } else {
                    pieces.push(file)
                  }

                  return pieces
                }

                if (file.mime === LOCAL_DIRECTORY_REFERENCE_MIME) {
                  const args = { filePath: filepath }
                  const result = await readContext(args)
                  if (result.metadata.truncated === true) {
                    throw new Error(
                      `Host-provided directory context ${filepath} exceeds one complete read and has no model tool recovery path.`,
                    )
                  }
                  return [...localFileContextParts(contextOwner, "directory", args, result.output), file]
                }

                const bytes = await AttachmentStore.readBoundedLocalFile(filepath, undefined, signal)
                const fileRef = await AttachmentStore.write(
                  requireByteMaterializationProjectID(input, `binary file part ${part.filename ?? filepath}`),
                  bytes,
                  part.mime,
                  part.filename,
                  signal,
                )
                signal.throwIfAborted()
                FileTime.read(input.sessionID, filepath, bytes, info.id)
                file.url = fileRef.url
                file.mime = fileRef.mime
                if (file.presentation === "attachment-index") return [file]
                return [...localFileContextParts(contextOwner, "file", { filePath: filepath }), file]
              }
            }
          }

          return [
            {
              ...part,
              messageID: info.id,
              sessionID: input.sessionID,
            },
          ]
        }).map(operation => operation.catch(error => {
          siblings.abort(error)
          throw error
        })),
      )
    ).flat(),
  ].map(assign)

  signal.throwIfAborted()
  const { message, parts: editedParts } = await Plugin.trigger(
    "chat.message",
    {
      sessionID: input.sessionID,
      abortSignal: signal,
      agent: input.agent,
      model: input.model && { ...input.model },
      messageID: input.messageID,
      variant: input.variant,
    },
    {
      message: info,
      parts,
    },
  )

  signal.throwIfAborted()
  if (
    message.id !== messageID || message.sessionID !== input.sessionID ||
    message.role !== "user" || message.author !== input.author || message.agent !== agentID ||
    message.model.providerID !== model.providerID || message.model.modelID !== model.modelID || message.variant !== variant
  ) {
    throw new Error("chat.message changed the prepared user message identity")
  }
  const materialized = recursivelyFreezeSnapshot({ info: message, parts: editedParts, inputFingerprint: prepared.inputFingerprint })
  materializedUserMessages.add(materialized)
  return materialized
}

export function bindMaterializedUserMessagePersistenceAuthority(
  materialized: MaterializedUserMessage,
  input: { extra: Message.User["extra"]; inputFingerprint: string },
): MaterializedUserMessage {
  if (!materializedUserMessages.has(materialized)) {
    throw new Error("Unrecognized materialized user message")
  }
  materializedUserMessages.delete(materialized)
  const bound = recursivelyFreezeSnapshot({
    info: { ...materialized.info, extra: input.extra },
    parts: materialized.parts,
    inputFingerprint: input.inputFingerprint,
  })
  materializedUserMessages.add(bound)
  return bound
}

export async function persistMaterializedUserMessage(
  materialized: MaterializedUserMessage,
  persistence: Omit<UserMessagePersistenceHooks, "prepared"> = {},
) {
  return persistMaterializedUserMessageInTransaction(materialized, persistence).complete()
}

function commitUserActivity(messages: readonly MaterializedUserMessage[]) {
  const { sessionID } = messages[0]!.info
  const taskID = taskIDForSession(sessionID)
  if (taskID) appendTaskRewindClearedInTransaction(taskID, Date.now(), "engine.clearRewindCursor")
  for (const { info, parts } of messages) {
    if (info.author !== "user") continue
    if (setSessionTitleFromFirstUserMessage({ sessionID, messageID: info.id, parts })) return
  }
  Database.use(db => Session.touchInTransaction(db, sessionID))
}

function writeMaterializedUserMessage(
  materialized: MaterializedUserMessage,
  persistence: Omit<UserMessagePersistenceHooks, "prepared">,
  afterCommitBundle?: () => void,
) {
  if (!materializedUserMessages.has(materialized)) {
    throw new Error("Unrecognized materialized user message")
  }
  materializedUserMessages.delete(materialized)
  // The materialized snapshot is deep-frozen; the persistence copy is where
  // write-time facts like pendingDelivery or deliveryLane may still be stamped.
  const info = { ...materialized.info }
  if (persistence.deliveryLane) info.deliveryLane = persistence.deliveryLane
  if (persistence.skipPendingDelivery !== true) markPendingDeliveryIfTurnInFlight(info)
  const { parts } = materialized
  const { beforeVisibilityEffects, preflightBundle, signal } = persistence
  return Session.persistMessageWithCommitInTransaction(
    { info, parts, controls: persistence.controls?.(info) },
    () => {
      persistence.commitBundle?.(info, parts)
      afterCommitBundle?.()
    },
    beforeVisibilityEffects,
    (signal || preflightBundle) && (() => {
      signal?.throwIfAborted()
      preflightBundle?.(info, parts)
    }),
  )
}

/**
 * A user Message persisted while this Session is answering an earlier one is
 * queued at write time: it stays out of prompt assembly until the loop
 * delivers it at the next Turn boundary. This is the write-side half of the
 * contract in SessionLoop.partitionPendingDelivery — the prompt itself is
 * always the delivered history verbatim, never a sliced view of it.
 */
export function markPendingDeliveryIfTurnInFlight(info: Message.Info): void {
  if (info.role !== "user") return
  const durableOwner = SessionPromptOwner.current(info.sessionID)
  const ownedByLiveProcess = durableOwner && SessionPromptOwner.observation(durableOwner) !== "dead_or_reused"
  if (!ownedByLiveProcess && !SessionPromptState.hasAttachedPromptWork(info.sessionID)) return
  info.pendingDelivery = true
}

function persistedUserMessageReceipt(materialized: MaterializedUserMessage, persisted: Message.WithParts) {
  const receipt = Object.freeze({}) as PersistedUserMessageReceipt
  persistedUserMessageReceipts.set(receipt, {
    message: persisted,
    inputFingerprint: materialized.inputFingerprint,
  })
  return receipt
}

export function persistMaterializedUserMessageInTransaction(
  materialized: MaterializedUserMessage,
  persistence: Omit<UserMessagePersistenceHooks, "prepared"> = {},
) {
  const persisted = writeMaterializedUserMessage(materialized, persistence, () => commitUserActivity([materialized]))
  return {
    complete: async () => persistedUserMessageReceipt(materialized, await persisted.complete()),
  }
}

export function persistMaterializedUserMessageBatchInTransaction(
  messages: readonly MaterializedUserMessage[],
  hooks: (index: number) => Omit<UserMessagePersistenceHooks, "prepared"> | undefined,
) {
  Database.requireActiveTransaction("persistMaterializedUserMessageBatchInTransaction")
  for (const [index, message] of messages.entries()) writeMaterializedUserMessage(message, hooks(index) ?? {})
  commitUserActivity(messages)
}
