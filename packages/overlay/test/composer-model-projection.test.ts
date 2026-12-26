import { nativeReceipt } from "./fixtures/host"
import type { Model } from "@opencorvus-ai/sdk"
import { currentOpenCorvusVariant } from "../src/services/task"
import { composerVariantState } from "../src/services/composer-model"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { ApiError, captureApiAuthority, configure } from "../src/services/api"
import {
  clearComposerModelProjection,
  orderProviderModelGroups,
  projectComposerModelFromSession,
  refreshActiveComposerModelFromSession,
  resolveComposerModelState,
  restoreDraftComposerModel,
  selectComposerModel,
  selectComposerVariant,
} from "../src/services/composer-model"
import { retainedInboxRequest } from "../src/services/session-inbox"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  HOST_CAPABILITIES,
  transportRequestSignal,
  type HostTransport,
  type TransportRequest,
  type TransportResponse,
} from "../src/services/host-transport"
import { appStore, setAppStore } from "../src/store/app"
import { boardStore, setBoardStore } from "../src/store/board"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { getLocale, setLocaleData } from "../src/utils/i18n"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"

const directory = "C:/fixture/history"
function model(id: string, variants: Model["variants"]): Model {
  const text = { text: true, image: false, audio: false, video: false, pdf: false }
  return {
    id, name: id, providerID: "local", variants,
    api: { id, npm: "@ai-sdk/openai", protocol: "openai-chat" },
    capabilities: {
      input: text, output: text, reasoning: id === "reasoner", temperature: true,
      attachment: false, interleaved: false, toolcall: true,
    },
    cost: { available: false, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 8192, output: 2048 },
    headers: {}, options: {}, status: "active", release_date: "2026-01-01",
  }
}

const reasoningCatalog: NonNullable<typeof appStore.providerCatalog> = {
  all: [{
    id: "local", name: "Local", source: "config", env: [], options: {},
    models: { reasoner: model("reasoner", { high: {}, low: {} }), plain: model("plain", {}) },
  }],
  accountUsage: {}, issues: [],
  connected: ["local"], default: { local: "reasoner" },
}
const ready = (model: string, variant?: string): TransportResponse => ({
  status: 200,
  ok: true,
  headers: {},
  body: { config: { model, variant }, origin: {} },
})
const unavailable = (): TransportResponse => ({
  status: 400,
  ok: false,
  headers: {},
  body: { name: "ProviderModelNotFoundError", data: { providerID: "openai", modelID: "missing", suggestions: [] } },
})
let responder: (request: TransportRequest) => Promise<TransportResponse> = async () => ready("openai/ready")

function select(sessionID = "session-a") {
  setBoardStore("selectEpoch", boardStore.selectEpoch + 1)
  setBoardStore("selectedSource", {
    kind: "session",
    id: sessionID,
    directory,
    sessionKind: "conversation",
    experience: "chat",
  })
}
function project() {
  const source = boardStore.selectedSource
  if (!source || source.kind !== "session") throw new Error("fixture requires an actual Session source")
  return projectComposerModelFromSession(
    { sessionID: source.id, directory, authority: captureApiAuthority() },
    () => true,
  )
}
function pendingRead() {
  let release!: (response: TransportResponse) => void
  let started!: () => void
  const entered = new Promise<void>((resolve) => {
    started = resolve
  })
  const response = new Promise<TransportResponse>((resolve) => {
    release = resolve
  })
  responder = async () => {
    started()
    return response
  }
  return { entered, release }
}

beforeEach(() => {
  setLocaleData(getLocale(), getLocale() === "zh-CN" ? zhCN : enUS)
  configure({ serverUrl: "http://fixture.invalid", directory, password: "" })
  setSettingsStore("serverUrl", "http://fixture.invalid")
  setAppStore("connected", true)
  select()
  clearComposerModelProjection()
  responder = async () => ready("openai/ready")
  const transport: HostTransport = {
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest) {
      return (await responder(request)) as TransportResponse<T>
    },
    openStream() {
      throw new Error("stream is outside this model projection fixture")
    },
    native: nativeReceipt(async command => {
      if (command.kind === "settings.save") return command.payload
      throw new Error("unexpected native command")
    }),
  }
  __setHostTransportForTest(transport)
})
afterEach(() => {
  clearComposerModelProjection()
  setBoardStore("selectedSource", null)
  __setHostTransportForTest(undefined)
})

test("inbox retry restores the exact authored model and variant for each lane", async () => {
  const model = { providerID: "local", modelID: "reasoner" }
  const input = { sessionID: "session-a", directory, text: "Continue", model, variant: "high" }
  for (const lane of ["next_step", "next_turn"]) {
    const body = { lane, wakeup: true, model, variant: "high", parts: [{ type: "text", text: "Continue" }] }
    const saved = JSON.stringify([input.sessionID, body])
    expect(await retainedInboxRequest(input, saved, captureApiAuthority())).toEqual({ lane, model, variant: "high" })
  }
})

test("draft preference restores a variant and clears it together with an incompatible model switch", async () => {
  const previous = { lastSelectedModel: settingsStore.lastSelectedModel, lastSelectedVariant: settingsStore.lastSelectedVariant }
  const catalog = appStore.providerCatalog
  try {
    setBoardStore("selectedSource", null)
    setAppStore("providerCatalog", reasoningCatalog)
    setSettingsStore({ lastSelectedModel: "local/reasoner", lastSelectedVariant: "" })
    restoreDraftComposerModel()
    await selectComposerVariant("high")
    clearComposerModelProjection()
    restoreDraftComposerModel()
    expect([appStore.composerModel, appStore.composerVariant]).toEqual(["local/reasoner", "high"])
    await selectComposerModel("local/plain")
    expect([settingsStore.lastSelectedModel, settingsStore.lastSelectedVariant]).toEqual(["local/plain", ""])
  } finally {
    setSettingsStore(previous)
    setAppStore("providerCatalog", catalog)
  }
})

test("reasoning selection projects the confirmed pair, rolls back a failed patch and switches atomically", async () => {
  const prior = appStore.providerCatalog
  setAppStore("providerCatalog", reasoningCatalog)
  try {
    const requests: unknown[] = []
    responder = async request => {
      if (request.method === "GET") return ready("local/reasoner", "low")
      requests.push(request.body)
      if (requests.length === 1) return ready("local/reasoner", "high")
      if (requests.length === 2) return unavailable()
      return ready("local/plain")
    }
    expect(await project()).toEqual({ status: "ready", model: "local/reasoner", variant: "low" })
    await selectComposerVariant("high")
    expect(appStore.composerVariant).toBe("high")
    await expect(selectComposerVariant("low")).rejects.toBeInstanceOf(ApiError)
    expect([appStore.composerModel, appStore.composerVariant]).toEqual(["local/reasoner", "high"])
    await selectComposerModel("local/plain")
    expect([appStore.composerModel, appStore.composerVariant]).toEqual(["local/plain", ""])
    expect(requests).toEqual([
      { kind: "json", value: { variant: "high" } },
      { kind: "json", value: { variant: "low" } },
      { kind: "json", value: { model: "local/plain", variant: null } },
    ])
  } finally {
    setAppStore("providerCatalog", prior)
  }
})

test("session config projection distinguishes project-inherited default variant from explicit session override", async () => {
  const prior = appStore.providerCatalog
  const priorConfig = appStore.config
  setAppStore("providerCatalog", {
    connected: ["local"],
    default: {},
    all: [{
      id: "local", name: "Local", env: [],
      models: { reasoner: { id: "reasoner", name: "Reasoner", variants: { high: {}, low: {} } } },
    }],
  } as unknown as typeof appStore.providerCatalog)
  setAppStore("config", { model: "local/reasoner", variant: "high" } as typeof appStore.config)
  try {
    responder = async (request) => {
      if (request.method === "PATCH") {
        const patch = (request.body as { kind: "json"; value: { variant?: string | null } }).value
        return patch.variant
          ? { status: 200, ok: true, headers: {}, body: { config: { model: "local/reasoner", variant: patch.variant }, origin: { model: "project", variant: "session" } } }
          : { status: 200, ok: true, headers: {}, body: { config: { model: "local/reasoner", variant: "high" }, origin: { model: "project", variant: "project" } } }
      }
      return { status: 200, ok: true, headers: {}, body: { config: { model: "local/reasoner", variant: "high" }, origin: { model: "project", variant: "project" } } }
    }
    expect(await project()).toEqual({ status: "ready", model: "local/reasoner", variant: "high" })
    expect([appStore.composerVariant, appStore.composerInheritedVariant]).toEqual(["", "high"])
    expect([composerVariantState().effectiveVariant, currentOpenCorvusVariant()]).toEqual(["high", undefined])
    await selectComposerVariant("low")
    expect([appStore.composerVariant, appStore.composerInheritedVariant]).toEqual(["low", ""])
    expect([composerVariantState().effectiveVariant, currentOpenCorvusVariant()]).toEqual(["low", "low"])
    await selectComposerVariant("")
    expect([appStore.composerVariant, appStore.composerInheritedVariant]).toEqual(["", "high"])
    expect([composerVariantState().effectiveVariant, currentOpenCorvusVariant()]).toEqual(["high", undefined])
  } finally {
    setAppStore("providerCatalog", prior)
    setAppStore("config", priorConfig)
  }
})

test("canonical ready configuration publishes its model and clears the issue", async () => {
  expect(await project()).toEqual({ status: "ready", model: "openai/ready", variant: "" })
  expect(appStore.composerModel).toBe("openai/ready")
  expect(appStore.composerModelIssue).toBeNull()
})

test("a fresh configuration read cancels the superseded transport and publishes the current model", async () => {
  let started!: (signal: AbortSignal) => void
  const entered = new Promise<AbortSignal>((resolve) => {
    started = resolve
  })
  responder = (request) => {
    const signal = transportRequestSignal(request)
    if (!signal) throw new Error("Expected a projection-owned request signal")
    started(signal)
    return new Promise<TransportResponse>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    })
  }
  const initial = project()
  const signal = await entered
  responder = async () => ready("openai/current")
  expect(await refreshActiveComposerModelFromSession()).toEqual({ status: "ready", model: "openai/current", variant: "" })
  expect(signal.reason).toBeInstanceOf(DOMException)
  expect(signal.reason.name).toBe("AbortError")
  expect(await initial).toEqual({ status: "retired" })
  expect(appStore.composerModel).toBe("openai/current")
})

test("reconnected configuration reads its actual transport while the health observation is still offline", async () => {
  setAppStore("connected", false)
  const requests: TransportRequest[] = []
  responder = async (request) => {
    requests.push(request)
    return ready("openai/reconnected")
  }
  expect(await refreshActiveComposerModelFromSession()).toEqual({ status: "ready", model: "openai/reconnected", variant: "" })
  expect(requests.map((request) => ({ path: request.path, directory: request.query?.directory }))).toEqual([
    { path: "session/session-a/config", directory },
  ])
  expect(appStore.composerModel).toBe("openai/reconnected")
  expect(appStore.composerModelIssue).toBeNull()
})

test("offline health observations retain the original error from the transport attempt", async () => {
  setAppStore("connected", false)
  const failure = new TypeError("Connection was closed during configuration read")
  responder = async () => {
    throw failure
  }
  expect(await project()).toEqual({ status: "failed", error: failure })
  expect(appStore.composerModelIssue).toEqual({ error: failure, retrying: false })
})

test("typed config failure clears the current model and retry settles the same owner", async () => {
  expect(await project()).toEqual({ status: "ready", model: "openai/ready", variant: "" })
  expect(appStore.composerModel).toBe("openai/ready")
  responder = async () => unavailable()
  const failed = await project()
  if (failed.status !== "failed") throw new Error("expected failed projection")
  expect(failed.error).toBeInstanceOf(ApiError)
  if (!(failed.error instanceof ApiError)) throw new Error("expected original API error")
  expect(failed.error.status).toBe(400)
  expect(appStore.composerModel).toBe("")
  expect(appStore.composerModelIssue?.error).toBe(failed.error)
  const pending = pendingRead()
  const retry = refreshActiveComposerModelFromSession()
  await pending.entered
  expect(appStore.composerModelIssue?.retrying).toBe(true)
  pending.release(ready("openai/recovered"))
  expect(await retry).toEqual({ status: "ready", model: "openai/recovered", variant: "" })
  expect(appStore.composerModelIssue).toBeNull()
})

test("same API selection ABA retires the original read", async () => {
  const pending = pendingRead()
  const old = project()
  await pending.entered
  select("session-b")
  select("session-a")
  setAppStore("composerModel", "openai/current")
  pending.release(unavailable())
  expect(await old).toEqual({ status: "retired" })
  expect(appStore.composerModel).toBe("openai/current")
})

test("changed API authority retires the original read", async () => {
  const pending = pendingRead()
  const old = project()
  await pending.entered
  configure({ serverUrl: "http://successor.invalid" })
  responder = async () => ready("openai/successor")
  expect(await project()).toEqual({ status: "ready", model: "openai/successor", variant: "" })
  pending.release(ready("openai/original"))
  expect(await old).toEqual({ status: "retired" })
  expect(appStore.composerModel).toBe("openai/successor")
})

test("explicit canonical selection wins against an older passive read", async () => {
  const pending = pendingRead()
  const old = project()
  await pending.entered
  responder = async () => ready("openai/explicit")
  await selectComposerModel("openai/explicit")
  pending.release(ready("openai/old"))
  expect(await old).toEqual({ status: "retired" })
  expect(appStore.composerModel).toBe("openai/explicit")
  expect(appStore.composerModelIssue).toBeNull()
})

test("explicit write failure restores the original model and original typed issue", async () => {
  responder = async () => unavailable()
  const original = await project()
  if (original.status !== "failed") throw new Error("expected original failed projection")
  const issue = appStore.composerModelIssue
  await expect(selectComposerModel("openai/explicit")).rejects.toBeInstanceOf(ApiError)
  expect(appStore.composerModel).toBe("")
  expect(appStore.composerModelIssue?.error).toBe(issue?.error)
  expect(appStore.composerModelIssue?.retrying).toBe(false)
})

test("passive saved configuration and pending explicit write settle to the canonical confirmed model", async () => {
  responder = async () => unavailable()
  const failed = await project()
  expect(failed.status).toBe("failed")
  let release!: (response: TransportResponse) => void
  let started!: () => void
  const entered = new Promise<void>((resolve) => {
    started = resolve
  })
  const confirmation = new Promise<TransportResponse>((resolve) => {
    release = resolve
  })
  responder = async (request) => {
    if (request.method === "PATCH") {
      started()
      return confirmation
    }
    return ready("openai/confirmed")
  }
  const write = selectComposerModel("openai/confirmed")
  await entered
  expect(await project()).toEqual({ status: "ready", model: "openai/confirmed", variant: "" })
  expect(appStore.composerModel).toBe("openai/confirmed")
  expect(appStore.composerModelIssue).toBeNull()
  release(ready("openai/confirmed"))
  await write
  expect(appStore.composerModel).toBe("openai/confirmed")
  expect(appStore.composerModelLoading).toBe(false)
  expect(appStore.composerModelIssue).toBeNull()
})

test("passive session projection exposes composerModelLoading while in flight and clears it on settle or retirement", async () => {
  const pending = pendingRead()
  const first = project()
  await pending.entered
  expect(appStore.composerModelLoading).toBe(true)
  expect(appStore.composerModel).toBe("")
  pending.release(ready("openai/loaded"))
  expect(await first).toEqual({ status: "ready", model: "openai/loaded", variant: "" })
  expect(appStore.composerModelLoading).toBe(false)
  expect(appStore.composerModel).toBe("openai/loaded")

  const retired = pendingRead()
  const second = project()
  await retired.entered
  expect(appStore.composerModelLoading).toBe(true)
  setBoardStore("selectEpoch", boardStore.selectEpoch + 1)
  retired.release(ready("openai/stale"))
  expect(await second).toEqual({ status: "retired" })
  expect(appStore.composerModelLoading).toBe(false)
})

test("resolveComposerModelState reports exact readiness across new-draft and selected-session scopes", () => {
  expect(
    resolveComposerModelState({
      selectedSource: false,
      composerModel: "",
      config: {},
    }),
  ).toEqual({
    effectiveModel: "",
    available: false,
    requiresSelection: true,
  })

  expect(
    resolveComposerModelState({
      selectedSource: false,
      composerModel: "",
      config: { model: "openai/gpt-6.1-sol" },
    }),
  ).toEqual({
    effectiveModel: "openai/gpt-6.1-sol",
    available: true,
    requiresSelection: false,
  })

  expect(
    resolveComposerModelState({
      selectedSource: false,
      composerModel: "openai/gpt-6.1-sol",
      config: {},
    }),
  ).toEqual({
    effectiveModel: "openai/gpt-6.1-sol",
    available: true,
    requiresSelection: false,
  })

  expect(
    resolveComposerModelState({
      selectedSource: false,
      composerModel: "",
      config: null,
    }),
  ).toEqual({
    effectiveModel: "",
    available: true,
    requiresSelection: false,
  })

  expect(
    resolveComposerModelState({
      selectedSource: true,
      composerModel: "",
      config: { model: "openai/gpt-6.1-sol" },
      modelLoading: true,
    }),
  ).toEqual({
    effectiveModel: "",
    available: false,
    requiresSelection: false,
  })

  expect(
    resolveComposerModelState({
      selectedSource: true,
      composerModel: "",
      config: { model: "openai/gpt-6.1-sol" },
      modelLoading: false,
    }),
  ).toEqual({
    effectiveModel: "",
    available: false,
    requiresSelection: true,
  })

  // F-33: When the provider catalog loaded cleanly, a saved or configured model
  // absent from connected providers must report unavailable and require selection.
  const connected = new Set(["deepseek/deepseek-chat"])
  expect(
    resolveComposerModelState({
      selectedSource: true,
      composerModel: "openai/gpt-6.1-sol",
      config: {},
      connectedModelIDs: connected,
    }),
  ).toEqual({
    effectiveModel: "openai/gpt-6.1-sol",
    available: false,
    requiresSelection: true,
    unavailable: true,
  })

  expect(
    resolveComposerModelState({
      selectedSource: false,
      composerModel: "",
      config: { model: "deepseek/deepseek-chat" },
      connectedModelIDs: connected,
    }),
  ).toEqual({
    effectiveModel: "deepseek/deepseek-chat",
    available: true,
    requiresSelection: false,
  })
})

test("orderProviderModelGroups pins the active model's provider first while sorting remaining providers alphabetically", () => {
  const input = [
    { providerID: "openai", providerName: "OpenAI" },
    { providerID: "deepseek", providerName: "DeepSeek" },
    { providerID: "huggingface", providerName: "Hugging Face" },
    { providerID: "moonshotai", providerName: "Moonshot AI" },
  ]

  expect(orderProviderModelGroups(input, "openai").map((g) => g.providerID)).toEqual([
    "openai",
    "deepseek",
    "huggingface",
    "moonshotai",
  ])

  expect(orderProviderModelGroups(input, "").map((g) => g.providerID)).toEqual([
    "deepseek",
    "huggingface",
    "moonshotai",
    "openai",
  ])

  expect(orderProviderModelGroups(input, "moonshotai").map((g) => g.providerID)).toEqual([
    "moonshotai",
    "deepseek",
    "huggingface",
    "openai",
  ])
})
