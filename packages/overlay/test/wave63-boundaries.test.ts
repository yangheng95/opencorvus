import type { ProviderAuthMethod, ProviderAuthPrompt } from "@opencorvus-ai/sdk"
import { installRealOverlayI18n } from "./fixtures/i18n"
import { afterEach, beforeAll, expect, test } from "bun:test"
import { captureApiAuthority, configure, getServerUrl, renewApiAuthority } from "../src/services/api"
import { loadContinuousGoal, updateContinuousGoal, createContinuousGoal } from "../src/services/continuous-goal"
import { immutableBuildChangeGroups } from "../src/services/diff"
import { expertSquadSettingsScope } from "../src/services/expert-squad-scope"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { createTauriTransport } from "../src/services/tauri-transport"
import { decodeProviderAuth, decodeProviderAuthPrompts, providerAuthInputs,
  providerAuthMethods, providerPreferredOauthMethod } from "../src/services/llm"
import { appStore, setAppStore } from "../src/store/app"
import { boardStore, setBoardStore } from "../src/store/board"

beforeAll(installRealOverlayI18n)

const directory = "D:/wave63/project"
const target = { kind: "task", id: "tsk_goal", directory } as const
const goal = { owner: { kind: "task", id: target.id }, directory: "d:/WAVE63/project/", projectID: "prj_1",
  sessionID: "ses_goal", revision: "r1", status: "active", id: "goal", objective: "Write report",
  tokensUsed: 10, turnsAccepted: 1, createdAt: 1, updatedAt: 2 } as const
const original = getServerUrl()
function respond(value: unknown) {
  configure({ serverUrl: "http://wave63.invalid", directory })
  __setHostTransportForTest({
    ...createTauriTransport("browser"),
    async request<T>() { return { status: 200, ok: true, headers: {}, body: value as T } },
  })
}
afterEach(() => {
  __setHostTransportForTest(undefined)
  configure({ serverUrl: original, directory: "" })
})

test("goals verify their canonical project, exact owner, version and finite accounting", async () => {
  respond(goal)
  const authority = captureApiAuthority()
  expect(await loadContinuousGoal(target, authority)).toEqual(goal)
  for (const changes of [
    { owner: { kind: "chat", id: target.id } }, { owner: { kind: "task", id: "another" } },
    { directory: "D:/other" }, { status: "unexpected" }, { revision: "" }, { id: " " },
    { projectID: "" }, { sessionID: null }, { tokensUsed: Infinity }, { turnsAccepted: false },
    { tokenBudget: -1 }, { turnBudget: NaN }, { updatedAt: "3" },
  ]) {
    respond({ ...goal, ...changes })
    await expect(loadContinuousGoal(target, authority)).rejects.toThrow("Invalid continuous goal")
  }
  const chat = { kind: "chat", id: "ses_chat", directory } as const
  respond({ ...goal, owner: chat })
  await expect(loadContinuousGoal(chat, authority)).rejects.toThrow("Invalid continuous goal")
})

test("only an empty read admits null and completion belongs to the submitted goal", async () => {
  respond(null)
  const authority = captureApiAuthority()
  const update = { requestID: "finish", reason: "Objective achieved", goalID: "goal", expectedRevision: "r1", status: "complete" as const }
  await expect(createContinuousGoal(target, { requestID: "new", objective: goal.objective }, authority))
    .rejects.toThrow("Invalid continuous goal")
  await expect(updateContinuousGoal(target, update, authority)).rejects.toThrow("Invalid continuous goal")
  respond({ ...goal, id: "another" })
  await expect(updateContinuousGoal(target, update, authority)).rejects.toThrow("Invalid continuous goal")
  respond({ ...goal, revision: "r2", status: "complete" })
  expect(await updateContinuousGoal(target, update, authority)).toMatchObject({ id: "goal", revision: "r2", status: "complete" })
})

test("authentication keeps method order, explicit preference and canonical method indexes", () => {
  const prior = appStore.providerAuth
  const methods: ProviderAuthMethod[] = [{ type: "oauth", label: "Account" }, { type: "api", label: "Key" },
    { type: "external", label: "Local" }, { type: "oauth", id: "device", preferred: true, label: "Device" }]
  try {
    setAppStore("providerAuth", decodeProviderAuth({ sample: methods }))
    expect(providerAuthMethods("sample")).toEqual(methods.map((method, index) => ({ ...method, index })))
    expect(providerPreferredOauthMethod("sample")).toEqual({ ...methods[3], index: 3 })
    for (const invalid of ["oauth", { type: "unsupported", label: "Other" }, { type: "api", label: "" },
      { type: "oauth", label: "Account", preferred: 1 }])
      expect(() => decodeProviderAuth({ sample: [invalid] })).toThrow("Invalid provider auth method")
    expect(() => decodeProviderAuth({ sample: {} })).toThrow("Invalid provider auth method list")
  } finally {
    setAppStore("providerAuth", prior)
  }
})

test("auth prompt arrays validate every option and selected value before input collection", async () => {
  const select = { type: "select" as const, key: "mode", message: "Mode", selectValue: "x", options: [{ label: "X", value: "x" }] }
  const prompts: ProviderAuthPrompt[] = [select, { type: "text", key: "label", message: "Label" }]
  expect(decodeProviderAuthPrompts(prompts)).toEqual(prompts)
  for (const raw of [null, {}, [select, select], [{ ...select, selectValue: "z" }],
    [{ ...select, options: [...select.options, { value: "y" }] }], [{ ...select, type: "unexpected" }]])
    expect(() => decodeProviderAuthPrompts(raw)).toThrow(TypeError)
  const callbacks = { nativePrompt: async () => null, nativeSelect: async () => "unknown" }
  respond({})
  await expect(providerAuthInputs("sample", 0, callbacks)).rejects.toThrow("expected array")
  respond([select])
  await expect(providerAuthInputs("sample", 0, callbacks)).rejects.toThrow("Invalid provider auth selection")
  expect(await providerAuthInputs("sample", 0, { ...callbacks, nativeSelect: async () => "x" })).toEqual({ mode: "x" })
  expect(await providerAuthInputs("sample", 0, { ...callbacks, nativeSelect: async () => null })).toBeNull()
})

test("settings installation retains its project through task switching and tracks connection rotation", () => {
  const prior = { selectedSource: boardStore.selectedSource, taskSwitching: boardStore.taskSwitching }
  const connected = appStore.connected
  try {
    setAppStore("connected", true)
    setBoardStore({ selectedSource: { kind: "task", id: "tsk_settings", directory }, taskSwitching: true })
    const expected = { kind: "project" as const, directory, authority: captureApiAuthority() }
    expect(expertSquadSettingsScope()).toEqual(expected)
    setBoardStore({ selectedSource: { kind: "session", id: "ses_settings", directory }, taskSwitching: false })
    expect(expertSquadSettingsScope()).toEqual(expected)
    renewApiAuthority()
    expect(expertSquadSettingsScope()).toEqual({ ...expected, authority: captureApiAuthority() })
  } finally {
    setBoardStore(prior)
    setAppStore("connected", connected)
  }
})

test("build observations validate node identity before joining immutable comparison receipts", () => {
  const node = { sessionID: "ses_build", agent: "build", kind: "build" as const, orderKey: "node-1", time: { created: 1, updated: 2 } }
  const observation = { id: "art", task_id: "tsk", session_id: node.sessionID,
    contribution_commit_ref: null, published_commit_ref: null, diff_base_ref: null, diff_head_ref: null,
    diffs: [{ file: "result.bin", status: "added" as const, additions: 0, deletions: 0, is_binary: true, before: null, after: { oid: "a".repeat(40), bytes: 10 } }] }
  const board = { buildObservations: [observation], sessionInvocationTopology: {
    nodes: [node], edges: [], taskID: observation.task_id, topLevelSessionIDs: [node.sessionID],
  } }
  const [group] = immutableBuildChangeGroups(board)
  expect(group).toMatchObject({ sessionID: "ses_build", agentID: "build", artifactID: "art" })
  expect(group.changes[0]).toMatchObject({ file: "result.bin", isText: false, evidence: { kind: "complete" } })
  expect(group.changes[0].evidence.receipts).toEqual([{ artifactID: "art", fileIndex: 0 }])
  // These malformed responses enter at the untrusted wire boundary.
  const readPayload = (payload: unknown) =>
    immutableBuildChangeGroups(payload as Parameters<typeof immutableBuildChangeGroups>[0])
  for (const topology of [null, {}, { nodes: false }, { nodes: [null] }, { nodes: [node, node] }, { nodes: [{ ...node, sessionID: "" }] }])
    expect(() => readPayload({ ...board, sessionInvocationTopology: topology })).toThrow("sessionInvocationTopology")
  expect(() => readPayload({ ...board, buildObservations: {} })).toThrow("buildObservations")
  expect(() => readPayload({ ...board, buildObservations: [{ ...observation, diffs: "bad" }] }))
    .toThrow("Invalid build observation")
})
