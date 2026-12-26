import { afterEach, expect, test } from "bun:test"
import { createEffect, createRoot, createSignal } from "solid-js"
import { createLocalEnvironment } from "../src/components/project-runtime/environment"
import { removeDisabledProvider, removeProjectApiKeyOverride } from "../src/components/settings/providers/config-edits"
import { createProviderFields } from "../src/components/settings/providers/fields"
import {
  canSubmitAutomationDraft,
  createAutomationDraft,
} from "../src/components/settings/scheduled-automations/draft"
import { createTerminalInput } from "../src/components/terminal/input"
import { createReplacementPreview } from "../src/components/WorkspaceSearchPanel.preview"
import { captureApiAuthority } from "../src/services/api"
import { providerFormValues } from "../src/services/provider-form"
import type { HostTransport, TransportRequest, TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { searchMatchKey } from "../src/utils/workspace-search-filter"
import { installRealOverlayI18n } from "./fixtures/i18n"

installRealOverlayI18n()
afterEach(() => __setHostTransportForTest(undefined))

test("provider cleanup retains sibling overrides and independent options", () => {
  const config: {
    provider: { first: { options: { apiKey?: string; timeout: number } }; second: { name: string } }
    disabled_providers: string[]
  } = {
    provider: {
      first: { options: { apiKey: "draft", timeout: 300 } },
      second: { name: "local" },
    },
    disabled_providers: ["first", "second"],
  }
  removeProjectApiKeyOverride(config, "first")
  removeDisabledProvider(config, "first")
  expect(config).toEqual({
    provider: { first: { options: { timeout: 300 } }, second: { name: "local" } },
    disabled_providers: ["second"],
  })
})

test("provider edits invalidate discovery against the old values and keep a separate baseline", () => {
  createRoot((dispose) => {
    try {
      const observations: string[] = []
      const draft = createProviderFields(() => observations.push(draft.currentFormValues().models))
      const initial = providerFormValues({
        name: "local",
        api: "https://example.org/v1",
        protocol: "openai-responses",
        models: { a: { provider: { protocol: "openai-chat" } } },
        options: { headerTimeout: 4500 },
      })
      draft.loadFields("local", initial)
      draft.fields.edit.models("a,b")
      draft.fields.edit.name("renamed")
      expect(observations).toEqual(["a", "a,b"])
      expect(draft.formInitialValues()).toEqual(initial)
      expect(draft.currentFormValues()).toEqual({ ...initial, models: "a,b", name: "renamed" })
      expect(draft.currentFormValues().modelProtocols.get("a")).toBe("openai-chat")
      expect(draft.currentFormValues().transport.headerTimeout).toBe("4500")
    } finally {
      dispose()
    }
  })
})

test("an automation snapshot preserves selected projects across filtering and later draft changes", () => {
  createRoot((dispose) => {
    try {
      const projects = ["alpha", "beta"].map((id) => ({ id, name: id, directory: "/" + id, marker: "git" }))
      const draft = createAutomationDraft({
        projects: () => projects,
        calendarFieldsComplete: () => true,
        setError: (error) => { if (error) throw new Error(error.messageKey) },
      })
      draft.applySuggestion({
        icon: "inspect", name: "Weekly", description: "", prompt: " inspect ", preset: "weekly", weekday: "MO", time: "12:00",
      })
      draft.fields.selectScope("project")
      draft.fields.applyProjectSelection(new Set(["project:alpha"]))
      draft.fields.setProjectSearch("beta")
      draft.fields.applyProjectSelection(new Set(["project:beta"]))
      const submitted = draft.snapshot("")
      draft.resetForm()
      expect(submitted).toMatchObject({
        name: "Weekly", prompt: "inspect", scope: "project",
        projectTargets: [{ kind: "project", projectID: "alpha" }, { kind: "project", projectID: "beta" }],
        recurrence: { preset: "weekly", weekday: "MO", time: "12:00" },
      })
      expect(draft.snapshot("")).toMatchObject({ scope: "global", projectTargets: [], recurrence: { preset: "daily" } })
    } finally {
      dispose()
    }
  })
})

test("scheduled automation submit readiness validates required targets and custom recurrence rules", () => {
  const base = {
    busy: false,
    name: "Daily brief",
    prompt: "Summarize project status",
    scope: "global" as const,
    sessionTargetID: "",
    selectedProjectCount: 0,
    preset: "daily" as const,
    advancedRule: "",
  }
  expect(canSubmitAutomationDraft(base)).toBe(true)
  expect(canSubmitAutomationDraft({ ...base, name: "   " })).toBe(false)
  expect(canSubmitAutomationDraft({ ...base, prompt: "   " })).toBe(false)
  expect(canSubmitAutomationDraft({ ...base, scope: "session", sessionTargetID: "" })).toBe(false)
  expect(canSubmitAutomationDraft({ ...base, scope: "session", sessionTargetID: "ses_123" })).toBe(true)
  expect(canSubmitAutomationDraft({ ...base, scope: "project", selectedProjectCount: 0 })).toBe(false)
  expect(canSubmitAutomationDraft({ ...base, scope: "project", selectedProjectCount: 1 })).toBe(true)
  expect(canSubmitAutomationDraft({ ...base, preset: "custom", advancedRule: "   " })).toBe(false)
  expect(canSubmitAutomationDraft({ ...base, preset: "custom", advancedRule: "RRULE:FREQ=DAILY" })).toBe(true)
  expect(canSubmitAutomationDraft({ ...base, busy: true })).toBe(false)
})

test("environment validation reports the exact duplicate key before saving the draft", async () => {
  const draft = createLocalEnvironment({
    dir: () => "/project", ownsProject: () => true, closeRuntimePanel() {},
    checkControl: () => undefined, primaryControl: () => undefined,
  })
  draft.openLocalEnvironmentEditor()
  draft.setLocalEnvironmentName("development")
  for (const key of ["LANG", " LANG "]) {
    draft.addLocalEnvironmentVariable()
    const variable = draft.localEnvironmentVariables.at(-1)!
    draft.updateLocalEnvironmentVariable(variable.id, "key", key)
  }
  await draft.saveLocalEnvironment()
  expect(draft.localEnvironmentFeedback()).toEqual({ kind: "duplicate", key: "LANG" })
})

test("batched terminal input follows the current launch while a previous write settles", async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const completed = Promise.withResolvers<void>()
  const writes: unknown[] = []
  __setHostTransportForTest({
    kind: "browser",
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      writes.push([request.path, request.query?.directory, request.body])
      if (writes.length === 1) {
        started.resolve()
        await release.promise
      } else completed.resolve()
      return { status: 200, ok: true, headers: {}, body: true as T }
    },
  } as HostTransport)
  let active = { ptyID: "first", directory: "/a", authority: captureApiAuthority(), launchEpoch: 1, exited: false }
  const input = createTerminalInput({
    activeSession: () => active, disposed: () => false, running: () => true,
    onError: completed.reject,
  })
  input.enqueueInput("hel")
  input.enqueueInput("lo")
  await started.promise
  input.enqueueInput("queued")
  await Promise.resolve()
  input.enqueueInput("pending")
  input.resetInput()
  active = { ...active, ptyID: "second", directory: "/b", launchEpoch: 2 }
  input.enqueueInput("world")
  release.resolve()
  await completed.promise
  expect(writes).toEqual([
    ["pty/first/input", "/a", { kind: "json", value: { data: "hello" } }],
    ["pty/second/input", "/b", { kind: "json", value: { data: "world" } }],
  ])
})

test("replacement previews index changes by the latest admitted matches and project", async () => {
  const directory = "/workspace"
  const path = "example.txt"
  const query = {
    directory, selectionEpoch: 3, authority: captureApiAuthority(), pattern: "cat", caseSensitive: true, regex: false,
  }
  const match = { startByte: 0, endByte: 3, text: "cat" }
  const change = { ...match, lineNumber: 7, replacement: "dog" }
  const requests: unknown[] = []
  __setHostTransportForTest({
    kind: "browser",
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      if (request.body?.kind === "json") requests.push(request.body.value)
      const file = {
        path, changes: [change], excludedLines: [2], expectedEntryIdentity: "entry", expectedRevision: "reviewed",
        nextContent: "dog", replacementCount: 1,
      }
      return { status: 200, ok: true, headers: {}, body: { scope: "matches", files: [file], totalReplacements: 1 } as T }
    },
  } as HostTransport)
  const ready = Promise.withResolvers<void>()
  const [line, setLine] = createSignal(2)
  const { preview, dispose } = createRoot((dispose) => {
    const preview = createReplacementPreview({
      current: () => ({ query }),
      visibleGroups: () => [{
        path, directory, fileName: path,
        matches: [{ path, lineNumber: line(), firstColumn: 1, lineText: "cat", submatches: [match] }],
      }],
      replaceOpen: () => true,
      dismissedMatchKeys: () => new Set([searchMatchKey(path, 2, directory)]),
      replaceText: () => "dog",
      preserveCase: () => false,
      disposed: () => false,
    })
    createEffect(() => {
      if (preview.preview()) ready.resolve()
      else if (preview.previewError()) ready.reject(new Error(preview.previewError()!.details))
    })
    return { preview, dispose }
  })
  try {
    setLine(7)
    await ready.promise
    expect(requests).toEqual([{
      scope: "matches", pattern: "cat", caseSensitive: true, regex: false, replacement: "dog", preserveCase: false,
      targets: [{ path, excludedLines: [2], matches: [{ ...match, lineNumber: 7 }] }],
    }])
    expect(preview.previewLines().get(searchMatchKey(path, 7, directory))).toEqual([change])
  } finally {
    dispose()
  }
})
