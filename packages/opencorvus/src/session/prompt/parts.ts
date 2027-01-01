import { resolveModelVariant } from "@/config/model-reference-validation"
import { configuredAgentVariant, configuredProjectedWorkerVariant } from "@/agent/model"
import { Identifier } from "../../id/id"
import { Message } from "../message"
import { Log } from "../../util/log"
import { Session } from ".."
import { Provider } from "../../provider/provider"
import { Instance } from "../../project/instance"
import { InstructionPrompt } from "../instruction"
import { Plugin } from "../../plugin"
import { MCP } from "../../mcp"
import { ReadTool } from "../../tool/read"
import { EffectiveConfig } from "../../config/effective"
import type { Config } from "../../config/config"
import { Tool } from "@/tool/tool"
import { defer } from "../../util/defer"
import { setSessionTitleFromFirstUserMessage } from "../first-message-title"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import type { PromptInput } from "./schema"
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
import { promptFiles } from "./parts-files"

const log = Log.create({ service: "session.prompt" })

const fileOperations = {
  Message,
  AttachmentStore,
  MCP,
  ReadTool,
  Tool,
  log,
  directory: () => Instance.directory,
  worktree: () => Instance.worktree,
}
declare module "./parts-files" {
  interface PromptFileTypes {
    input: PromptInput
    part: Message.Part
    text: Message.TextPart
    authority: Awaited<ReturnType<typeof resolveSessionExecutionAuthority>>
    operations: typeof fileOperations
  }
}
const { resolvePromptParts, materializeFiles } = promptFiles(fileOperations)
export { resolvePromptParts }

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
  prompt: Pick<PromptInput, "sessionID" | "model" | "variant" | "format">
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
  const explicitBaseVariant = prompt.variant === null
  const explicitNamedVariant = typeof prompt.variant === "string"
  const requiresStructuredToolCall = prompt.format?.type === "json_schema"
  const variant = explicitBaseVariant
    ? undefined
    : (prompt.variant ?? (runtime?.identityKind === "projected-worker"
        ? configuredProjectedWorkerVariant(config, runtime)
        : await configuredAgentVariant(identity.baseRole, input.layers)) ?? carried)
  const full =
    input.requireAvailableModel || variant !== undefined || requiresStructuredToolCall
      ? await Provider.getModel(model.providerID, model.modelID, { config }).catch((error) => {
          if (input.requireAvailableModel || explicitNamedVariant || requiresStructuredToolCall) throw error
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
  if (requiresStructuredToolCall && full && !full.capabilities.toolcall) {
    throw new Message.StructuredOutputUnsupportedModelError({
      providerID: full.providerID,
      modelID: full.id,
      message: `Model ${full.providerID}/${full.id} does not support tool calling required for StructuredOutput.`,
    })
  }
  return {
    model,
    variant: full && resolveModelVariant(full, variant, explicitNamedVariant ? "prompt" : undefined),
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

  const { parts, signal } = await materializeFiles(input, info, executionAuthority, persistence, assign)

  signal.throwIfAborted()
  const { message, parts: editedParts } = await Plugin.trigger(
    "chat.message",
    {
      sessionID: input.sessionID,
      abortSignal: signal,
      agent: input.agent,
      model: input.model && { ...input.model },
      messageID: input.messageID,
      variant,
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
    if (setSessionTitleFromFirstUserMessage({ sessionID, messageID: info.id, parts, extra: info.extra })) return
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
