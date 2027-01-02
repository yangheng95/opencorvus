import { appStore, setAppStore } from "../src/store/app"
import { manualRunStorage } from "./manual-run-storage"
import { afterEach, expect, test } from "bun:test"
import {
  automationTimeZoneOptions,
  automationRecurrenceDefaults,
  automationRecurrenceUpdate,
  buildAutomationRecurrence,
  matchesAutomationTimeZone,
  parseAutomationRecurrence,
  type AutomationRecurrenceInput,
} from "../src/services/automation-recurrence"
import {
  automationDefinitionSubmission, AutomationWriteUnconfirmedError,
  AutomationStatusUnconfirmedError,
  changeAutomationStatus,
  createAutomation,
  deleteAutomation,
  editAutomation,
  listAutomationRuns,
  listAutomations,
  resolveAutomationProjectID,
  runAutomationNow,
  type AutomationRunView,
  type AutomationView,
} from "../src/services/automations"
import { createAutomationRefresh } from "../src/services/automation-refresh"
import { ApiError, configure, captureApiAuthority } from "../src/services/api"
import type { HostTransport, TransportRequest, TransportResponse } from "../src/services/host-transport"
import { HOST_CAPABILITIES } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"

afterEach(() => {
  __setHostTransportForTest(undefined)
  configure({ directory: "", serverUrl: "http://127.0.0.1:7878" })
})

test("recurrence presets emit one anchored RFC 5545 schedule with an explicit IANA time zone", () => {
  const daily = buildAutomationRecurrence({
    preset: "daily",
    startDate: "2026-12-25",
    weekday: "FR",
    time: "09:30",
    timeZone: "America/New_York",
  })
  expect(daily).toBe("DTSTART;TZID=America/New_York:20261225T093000\nRRULE:FREQ=DAILY")

  const weekdays = buildAutomationRecurrence({
    preset: "weekdays",
    startDate: "2026-12-25",
    weekday: "FR",
    time: "18:05",
    timeZone: "Asia/Singapore",
  })
  expect(weekdays).toBe("DTSTART;TZID=Asia/Singapore:20261225T180500\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR")

  const weekly = buildAutomationRecurrence({
    preset: "weekly",
    startDate: "2026-12-25",
    weekday: "WE",
    time: "07:00",
    timeZone: "Europe/Paris",
  })
  expect(weekly).toBe("DTSTART;TZID=Europe/Paris:20261225T070000\nRRULE:FREQ=WEEKLY;BYDAY=WE")
})

test("time-zone choices are searchable canonical IANA values with the browser zone and UTC", () => {
  const options = automationTimeZoneOptions()
  const values = options.map((option) => option.value)
  expect(values).toContain("UTC")
  expect(values).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone)
  expect(new Set(values).size).toBe(values.length)
})

test("time-zone choices preserve a saved IANA link alongside its primary identifier", () => {
  const recurrence = "DTSTART;TZID=US/Eastern:20990618T090000\nRRULE:FREQ=DAILY"
  const fields = parseAutomationRecurrence(recurrence)
  expect(fields).toMatchObject({ preset: "daily", timeZone: "US/Eastern", time: "09:00" })

  const options = automationTimeZoneOptions(fields.timeZone)
  const values = options.map((option) => option.value)
  expect(values.filter((value) => value === "US/Eastern")).toEqual(["US/Eastern"])
  expect(values).toContain("America/New_York")
  expect(buildAutomationRecurrence(fields)).toBe(recurrence)
  expect(buildAutomationRecurrence({ ...fields, time: "09:30" })).toBe(
    "DTSTART;TZID=US/Eastern:20990618T093000\nRRULE:FREQ=DAILY",
  )
})

test("time-zone searches use city and region words while returning the exact selectable identifier", () => {
  const options = automationTimeZoneOptions("US/Eastern")
  const find = (query: string) => options.filter((option) => matchesAutomationTimeZone(option, query)).map((option) => option.value)
  const newYork = ["America/New_York"]
  expect(find("New York")).toEqual(newYork)
  expect(find("york america NEW")).toEqual(newYork)
  expect(find("America/New York")).toEqual(newYork)
  expect(find("America/New_York")).toEqual(newYork)
  expect(find("US Eastern")).toEqual(["US/Eastern"])
})

test("common recurrence presets round-trip into the editable form without exposing RRULE", () => {
  for (const preset of ["daily", "weekdays", "weekly"] as const) {
    const recurrence = buildAutomationRecurrence({
      preset,
      startDate: "2026-12-25",
      weekday: "FR",
      time: "14:25",
      timeZone: "Asia/Singapore",
    })
    expect(parseAutomationRecurrence(recurrence)).toEqual({
      preset,
      startDate: "2026-12-25",
      weekday: "FR",
      time: "14:25",
      timeZone: "Asia/Singapore",
      customRule: "",
    })
  }
  expect(parseAutomationRecurrence("DTSTART:20260727T010000Z\nRRULE:FREQ=DAILY")).toEqual({
    preset: "daily",
    startDate: "2026-07-27",
    weekday: "MO",
    time: "01:00",
    timeZone: "UTC",
    customRule: "",
  })
  const advanced = "DTSTART;TZID=Asia/Singapore:20260727T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"
  expect(parseAutomationRecurrence(advanced)).toMatchObject({
    preset: "custom",
    customRule: advanced,
  })
})

test("creation defaults use the selected time zone at the supplied instant", () => {
  const now = new Date("2026-10-04T23:30:00Z")
  expect(automationRecurrenceDefaults("Asia/Shanghai", now)).toEqual({ startDate: "2026-10-05", weekday: "MO" })
  expect(automationRecurrenceDefaults("America/Los_Angeles", now.getTime())).toEqual({
    startDate: "2026-10-04",
    weekday: "SU",
  })
})

test("UTC anchors project exact calendar data and complete advanced expressions", () => {
  expect(parseAutomationRecurrence("DTSTART:20261219T153000Z\nRRULE:FREQ=WEEKLY;BYDAY=SA")).toEqual({
    preset: "weekly",
    startDate: "2026-12-19",
    weekday: "SA",
    time: "15:30",
    timeZone: "UTC",
    customRule: "",
  })
  expect(parseAutomationRecurrence("DTSTART:20261219T083000Z\nRRULE:FREQ=DAILY")).toEqual({
    preset: "daily",
    startDate: "2026-12-19",
    weekday: "SA",
    time: "08:30",
    timeZone: "UTC",
    customRule: "",
  })
  const advanced = "DTSTART:20261219T083037Z\nRRULE:FREQ=DAILY;COUNT=4"
  expect(parseAutomationRecurrence(advanced)).toEqual({
    preset: "custom",
    startDate: "2026-12-19",
    weekday: "SA",
    time: "08:30",
    timeZone: "UTC",
    customRule: advanced,
  })
})

test("editing unrelated fields keeps the complete stored calendar and UTC spelling", () => {
  const weekly = "DTSTART;TZID=Asia/Shanghai:20261225T160000\nRRULE:FREQ=WEEKLY;BYDAY=FR"
  const utc = "DTSTART:20261225T080000Z\nRRULE:FREQ=DAILY"
  for (const recurrence of [weekly, utc]) {
    const patch = automationRecurrenceUpdate(recurrence, parseAutomationRecurrence(recurrence))
    expect({ name: "Renamed", recurrence: patch ?? recurrence }).toEqual({ name: "Renamed", recurrence })
  }
  const parsed = parseAutomationRecurrence(weekly)
  expect(automationRecurrenceUpdate(weekly, { ...parsed, time: "17:05" })).toBe(
    "DTSTART;TZID=Asia/Shanghai:20261225T170500\nRRULE:FREQ=WEEKLY;BYDAY=FR",
  )
  expect(automationRecurrenceUpdate(weekly, { ...parsed, weekday: "TU", startDate: "2027-01-01" })).toBe(
    "DTSTART;TZID=Asia/Shanghai:20270101T160000\nRRULE:FREQ=WEEKLY;BYDAY=TU",
  )
  expect(automationRecurrenceUpdate(weekly, { ...parsed, timeZone: "UTC" })).toBe(
    "DTSTART;TZID=UTC:20261225T160000\nRRULE:FREQ=WEEKLY;BYDAY=FR",
  )
})

test("daily and weekday calendars ignore inactive weekday and advanced fields", () => {
  for (const rule of ["FREQ=DAILY", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]) {
    const recurrence = `DTSTART;TZID=Asia/Shanghai:20261225T160000\nRRULE:${rule}`
    const patch = automationRecurrenceUpdate(recurrence, {
      ...parseAutomationRecurrence(recurrence),
      weekday: "MO",
      customRule: "unused advanced input",
    })
    expect({ name: "Renamed", recurrence: patch ?? recurrence }).toEqual({ name: "Renamed", recurrence })
  }
})

test("advanced recurrence retains seconds, limits, exceptions and the exact anchor", () => {
  const rules = [
    "DTSTART;TZID=Asia/Shanghai:20261225T160037\nRRULE:FREQ=WEEKLY;BYDAY=FR",
    "DTSTART:20261225T080000Z\nRRULE:FREQ=DAILY;COUNT=4",
    "DTSTART:20261225T080000Z\nRRULE:FREQ=WEEKLY;BYDAY=FR;INTERVAL=2",
    "DTSTART:20261225T080000Z\nRRULE:FREQ=DAILY\nEXDATE:20261226T080000Z",
    "DTSTART:20261225T080000Z\nRRULE:FREQ=DAILY;UNTIL=20261231T080000Z",
  ]
  for (const recurrence of rules) {
    const parsed = parseAutomationRecurrence(recurrence)
    expect(parsed).toMatchObject({ preset: "custom", startDate: "2026-12-25", weekday: "FR", customRule: recurrence })
    expect(buildAutomationRecurrence(parsed)).toBe(recurrence)
    const patch = automationRecurrenceUpdate(recurrence, { ...parsed, customRule: `  ${recurrence}\n` })
    expect({ prompt: "Edited", recurrence: patch ?? recurrence }).toEqual({ prompt: "Edited", recurrence })
  }
  const changed = rules[0].replace("160037", "170037")
  expect(automationRecurrenceUpdate(rules[0], { ...parseAutomationRecurrence(rules[0]), customRule: changed })).toBe(
    changed,
  )
})

test("a saved advanced weekly rule projects its explicit weekday into a weekly edit", () => {
  const cases = [
    "DTSTART;TZID=America/New_York:20991123T114500\nRRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=FR",
    "DTSTART;TZID=America/New_York:20991123T114533\nRRULE:BYDAY=FR;FREQ=WEEKLY;COUNT=4",
    "DTSTART;TZID=America/New_York:20991123T114500\nRRULE:FREQ=WEEKLY;BYDAY=FR\nEXDATE:20991127T164500Z",
  ]
  for (const recurrence of cases) {
    const parsed = parseAutomationRecurrence(recurrence)
    expect(parsed).toEqual({
      preset: "custom",
      startDate: "2099-11-23",
      weekday: "FR",
      time: "11:45",
      timeZone: "America/New_York",
      customRule: recurrence,
    })
    expect(automationRecurrenceUpdate(recurrence, { ...parsed, preset: "weekly" })).toBe(
      "DTSTART;TZID=America/New_York:20991123T114500\nRRULE:FREQ=WEEKLY;BYDAY=FR",
    )
  }
})

test("advanced multi-day and multi-rule schedules retain the anchor weekday for a weekly edit", () => {
  const anchor = "DTSTART;TZID=America/New_York:20991123T114500"
  const cases = [
    `${anchor}\nRRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=FR,SU`,
    `${anchor}\nRRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=FR\n${anchor}\nRRULE:FREQ=WEEKLY;BYDAY=SU`,
  ]
  for (const recurrence of cases) {
    expect(parseAutomationRecurrence(recurrence)).toMatchObject({
      preset: "custom",
      startDate: "2099-11-23",
      weekday: "MO",
      customRule: recurrence,
    })
  }
})

test("calendar validation returns explicit errors and accepts a leap-day anchor", () => {
  const input: AutomationRecurrenceInput = {
    preset: "weekly",
    startDate: "2028-02-29",
    weekday: "TU",
    time: "09:30",
    timeZone: "UTC",
  }
  expect(buildAutomationRecurrence(input)).toBe("DTSTART;TZID=UTC:20280229T093000\nRRULE:FREQ=WEEKLY;BYDAY=TU")
  for (const startDate of ["2026-02-29", "2028-02-30", "2026-04-31", "0000-01-01", "2026-13-01", "2026-1-01"]) {
    expect(() => buildAutomationRecurrence({ ...input, startDate })).toThrow(
      "Automation start date must use YYYY-MM-DD format and identify a real calendar date",
    )
  }
  expect(() => buildAutomationRecurrence({ ...input, time: "24:00" })).toThrow(
    "Automation time must use 24-hour HH:mm format",
  )
  expect(() => buildAutomationRecurrence({ ...input, timeZone: "Invalid/Zone" })).toThrow(
    "Automation time zone must be a valid IANA time zone",
  )
  expect(() => buildAutomationRecurrence({ ...input, weekday: "XX" as AutomationRecurrenceInput["weekday"] })).toThrow(
    "Automation weekday must be SU, MO, TU, WE, TH, FR or SA",
  )
})

test("automation service sends the full lifecycle through global target-aware HTTP routes", async () => {
  const { receipts } = manualRunStorage()
  const run: AutomationRunView = {
    id: "run_accepted",
    automationId: "atm_1",
    fireId: "atm_fire_accepted",
    fireStartedAt: 1000,
    origin: "manual_api",
    disposition: null,
    closureEventID: null,
    targetScope: "global",
    targetProjectId: null,
    session: { id: "ses_review", title: "Morning review", directory: "/workspace/atlas", kind: "root", experience: "chat", productPillar: "code" },
    outcome: "succeeded",
    startedAt: 1000,
    completedAt: 2000,
    error: null,
  }
  const requests: TransportRequest[] = []
  const transport: HostTransport = {
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      requests.push(request)
      if (request.method === "POST" && request.path === "global/automations") {
        const body = { id: "atm_1", revisionId: "atm_1", name: "Morning review", nextRun: 4070908800000 }
        return { status: 201, ok: true, headers: {}, body: body as T }
      }
      if (request.method === "PATCH" && request.path === "global/automations/atm_1") {
        if (request.body?.kind !== "json") throw new Error("Expected a scheduled status request body")
        const { status } = request.body.value as { status: string }
        const revisionId = status === "paused" ? "atm_revision_paused" : "atm_revision_resumed"
        return { status: 200, ok: true, headers: {}, body: { id: "atm_1", status, revisionId } as T }
      }
      if (request.method === "DELETE" && request.path === "global/automations/atm_1") {
        return { status: 200, ok: true, headers: {}, body: { id: "atm_1", name: "Morning review" } as T }
      }
      const body =
        request.path === "project/current"
          ? { id: "prj_1" }
          : request.path === "global/automations/atm_1/run" || request.path === "global/automations/atm_1/runs"
            ? [run]
            : {}
      return { status: 200, ok: true, headers: {}, body: body as T }
    },
    openStream() {
      throw new Error("not used")
    },
    async native() {
      throw new Error("not used")
    },
  }
  __setHostTransportForTest(transport)
  configure({ directory: "" })

  const input = {
    name: "Morning review",
    target: { scope: "global" as const },
    recurrence: "DTSTART:20260727T010000Z\nRRULE:FREQ=DAILY",
    executionMode: "local" as const,
    prompt: "Review alerts",
  }
  await listAutomations()
  expect(await resolveAutomationProjectID("/workspace/atlas")).toBe("prj_1")
  expect(await createAutomation(input)).toEqual({
    id: "atm_1", revisionId: "atm_1", name: input.name, nextRun: 4070908800000,
  })
  expect(await changeAutomationStatus("atm_1", "atm_revision_opened", "paused"))
    .toMatchObject({ id: "atm_1", status: "paused", revisionId: "atm_revision_paused" })
  expect(await changeAutomationStatus("atm_1", "atm_revision_paused", "active"))
    .toMatchObject({ id: "atm_1", status: "active", revisionId: "atm_revision_resumed" })
  expect(await runAutomationNow({ id: "atm_1", revisionId: "atm_revision_resumed" }, undefined, receipts)).toEqual([run])
  expect(await listAutomationRuns("atm_1")).toEqual([run])
  expect(await deleteAutomation({ id: "atm_1", revisionId: "atm_revision_resumed", name: input.name }, "confirmed-delete"))
    .toEqual({ id: "atm_1", name: input.name })

  expect(requests.map(({ path, method }) => `${method} ${path}`)).toEqual([
    "GET global/automations",
    "GET project/current",
    "POST global/automations",
    "PATCH global/automations/atm_1",
    "PATCH global/automations/atm_1",
    "POST global/automations/atm_1/run",
    "GET global/automations/atm_1/runs",
    "DELETE global/automations/atm_1",
  ])
  expect(requests[1]?.query).toEqual({ directory: "/workspace/atlas" })
  expect(requests[2]?.body).toEqual({ kind: "json", value: input })
  expect(requests[3]?.body).toEqual({
    kind: "json",
    value: { status: "paused", expectedRevisionId: "atm_revision_opened" },
  })
  expect(requests[4]?.body).toEqual({
    kind: "json",
    value: { status: "active", expectedRevisionId: "atm_revision_paused" },
  })
  expect(requests[5]).toMatchObject({
    method: "POST",
    path: "global/automations/atm_1/run",
    body: { kind: "json", value: { requestID: expect.any(String), expectedRevisionId: "atm_revision_resumed" } },
    timeoutMilliseconds: null,
  })
  expect(requests[7]?.query).toEqual({ expectedRevisionId: "atm_revision_resumed", requestID: "confirmed-delete" })
})

const pausedDefinition: AutomationView = {
  pendingState: null,
  targetSession: null,
  id: "atm_original",
  revisionId: "atm_paused",
  name: "Original scheduled task",
  target: { scope: "project", projectIds: ["prj_original"] },
  recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY;COUNT=1",
  executionMode: "local",
  model: null,
  reasoningEffort: null,
  prompt: "Retain the original request.",
  status: "paused",
  lastRun: null,
  nextRun: 4070908800000,
  failureCount: 0,
  lastError: null,
}

test("repeating a scheduled save carries its original request ID and accepts the original receipt", async () => {
  const input = {
    name: "One accepted draft",
    target: { scope: "global" as const },
    recurrence: pausedDefinition.recurrence,
    prompt: pausedDefinition.prompt,
    requestID: "original-create-request",
  }
  const receipt = { id: "atm_accepted", revisionId: "atm_accepted", name: input.name, nextRun: 4070908800000 }
  const requests: unknown[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push(await request.json())
      if (requests.length === 1) {
        return Response.json({ message: "Creation receipt interrupted" }, {
          status: 503, headers: { "x-opencorvus-request-id": "create-interrupted" },
        })
      }
      return Response.json(receipt, { status: 201 })
    },
  })
  configure({ serverUrl: server.url.origin })
  try {
    const draft = JSON.stringify(input)
    const original = { ...input }
    const authority = captureApiAuthority()
    const error = await automationDefinitionSubmission.submit({
      authority, draft, write: { kind: "create", input },
    }, undefined).catch((cause) => cause)
    expect(error).toBeInstanceOf(AutomationWriteUnconfirmedError)
    expect(error.errors).toEqual([expect.objectContaining({ status: 503, requestID: "create-interrupted" })])
    input.name = "Edited after response loss"
    const pending = automationDefinitionSubmission.pending()!
    expect(pending.write.input).toEqual(original)
    expect(await automationDefinitionSubmission.submit(pending, pending)).toBe(receipt.id)
    expect(requests).toEqual([original, original])
  } finally {
    await server.stop(true)
  }
})

test("repeating an interrupted edit uses its original request ID and observed revision", async () => {
  const input = {
    requestID: "original-edit-request",
    expectedRevisionId: "atm_observed",
    name: "Accepted edited name",
  }
  const receipt = { ...pausedDefinition, name: input.name }
  const requests: unknown[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push(await request.json())
      if (requests.length === 1) {
        return Response.json({ message: "Edit receipt interrupted" }, {
          status: 503, headers: { "x-opencorvus-request-id": "edit-interrupted" },
        })
      }
      return Response.json(receipt)
    },
  })
  configure({ serverUrl: server.url.origin })
  try {
    const error = await editAutomation(receipt.id, input).catch((cause) => cause)
    expect(error).toBeInstanceOf(AutomationWriteUnconfirmedError)
    expect(error.errors).toEqual([expect.objectContaining({ status: 503, requestID: "edit-interrupted" })])
    expect(await editAutomation(receipt.id, input)).toEqual(receipt)
    expect(requests).toEqual([input, input])
  } finally {
    await server.stop(true)
  }
})

test("an explicitly repeated deletion confirms the original task and observed revision", async () => {
  const target = pausedDefinition
  const receipt = { id: target.id, name: target.name }
  const requests: { method: string; path: string; query: object }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      requests.push({ method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams) })
      if (requests.length === 1) {
        return Response.json({ message: "Deletion receipt interrupted" }, {
          status: 503, headers: { "x-opencorvus-request-id": "deletion-interrupted" },
        })
      }
      return Response.json(receipt)
    },
  })
  configure({ serverUrl: server.url.origin })
  try {
    const requestID = "original-deletion-request"
    const error = await deleteAutomation(target, requestID).catch((cause) => cause)
    expect(error).toBeInstanceOf(AutomationWriteUnconfirmedError)
    expect(error.errors).toEqual([expect.objectContaining({ status: 503, requestID: "deletion-interrupted" })])
    expect(await deleteAutomation(target, requestID)).toEqual(receipt)
    const expected = {
      method: "DELETE", path: `/global/automations/${target.id}`,
      query: { expectedRevisionId: target.revisionId, requestID },
    }
    expect(requests).toEqual([expected, expected])
  } finally {
    await server.stop(true)
  }
})

test.each(["paused", "active"] as const)("an uncertain scheduled status=%s returns the exact current definition", async (status) => {
  const operations: Array<{ method: string; path: string; body?: unknown }> = []
  const confirmed = { ...pausedDefinition, status }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { method } = request
      const { pathname: path } = new URL(request.url)
      operations.push({ method, path, ...(method === "PATCH" ? { body: await request.json() } : {}) })
      if (method === "PATCH") return Response.json({ message: "The write receipt was interrupted" }, { status: 503 })
      return Response.json([
        { ...confirmed, id: "atm_other", target: { scope: "project", projectIds: ["prj_other"] } },
        confirmed,
      ])
    },
  })
  configure({ serverUrl: server.url.origin })
  try {
    expect(await changeAutomationStatus(confirmed.id, "atm_opened", status)).toEqual(confirmed)
    expect(operations).toEqual([
      { method: "PATCH", path: "/global/automations/atm_original", body: { expectedRevisionId: "atm_opened", status } },
      { method: "GET", path: "/global/automations" },
    ])
  } finally {
    await server.stop(true)
  }
})

test("an unreadable scheduled status check preserves both observed diagnostics", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return Response.json({ message: "Request interrupted" }, {
        status: 503,
        headers: { "x-opencorvus-request-id": request.method === "PATCH" ? "status-write" : "status-read" },
      })
    },
  })
  configure({ serverUrl: server.url.origin })
  try {
    const error = await changeAutomationStatus(pausedDefinition.id, "atm_opened", "paused").catch((cause) => cause)
    expect(error).toBeInstanceOf(AutomationStatusUnconfirmedError)
    expect(error.errors).toEqual([
      expect.objectContaining({ status: 503, method: "PATCH", requestID: "status-write" }),
      expect.objectContaining({ status: 503, method: "GET", requestID: "status-read" }),
    ])
  } finally {
    await server.stop(true)
  }
})

test("a definitive scheduled revision conflict preserves the original error", async () => {
  const conflict = { name: "AutomationRevisionConflictError", data: { expectedRevisionId: "atm_opened" } }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json(conflict, { status: 409, headers: { "x-opencorvus-request-id": "status-conflict" } }),
  })
  configure({ serverUrl: server.url.origin })
  try {
    const error = await changeAutomationStatus(pausedDefinition.id, "atm_opened", "paused").catch((cause) => cause)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, requestID: "status-conflict", body: conflict })
  } finally {
    await server.stop(true)
  }
})

test("manual receipts separate principals and migrate an identified legacy receipt", async () => {
  const { storage, receipts } = manualRunStorage()
  const origin = "http://127.0.0.1:7878"
  configure({ serverUrl: origin, username: "one" })
  try {
    storage.set(JSON.stringify(["opencorvus.automation-manual-run.v1", origin, "/", "atm"]), "legacy-one")
    const migrated = await receipts.acquire("atm", "reviewed", async () => true)
    expect(migrated.requestID).toBe("legacy-one")
    configure({ username: "two" })
    const second = await receipts.acquire("atm", "other")
    expect(second.requestID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(receipts.pendingRequestID("atm")).toBe(second.requestID)
    expect(await receipts.acquire("atm", "changed")).toMatchObject({ requestID: second.requestID, expectedRevisionId: "other" })
    configure({ username: "one" })
    expect((await receipts.acquire("atm", "changed")).requestID).toBe("legacy-one")
    second.retire()
    expect([...storage.values()].map(value => JSON.parse(value))).toEqual([{ requestID: "legacy-one", expectedRevisionId: "reviewed" }])
    const key = receipts.storageKey("prior")
    storage.set(key.replace("automation-manual-run.v3", "automation-manual-run.v2"), "pending-v2")
    expect(await receipts.acquire("prior", "shown")).toMatchObject({ requestID: "pending-v2", expectedRevisionId: "shown" })
    expect(await receipts.acquire("prior", "newer")).toMatchObject({ requestID: "pending-v2", expectedRevisionId: "shown" })
  } finally {
    configure({ username: "opencorvus" })
  }
})

test("failed due reads retry and coalesce pending invalidations into a single trailing read", async () => {
  const attempts: string[] = []
  const settled = Promise.withResolvers<void>()
  const refresh = createAutomationRefresh(async request => {
    attempts.push(request.kind)
    if (attempts.length === 1) return false
    if (attempts.length === 2) {
      refresh.invalidate({ kind: "definition" })
      refresh.invalidate({ kind: "reconnect" })
    } else settled.resolve()
    return true
  }, 1)
  try {
    refresh.update(true, Date.now())
    await settled.promise
    expect(attempts).toEqual(["due", "due", "reconnect"])
  } finally { refresh.dispose() }
})

test("manual receipts follow managed port rotation and separate different server databases", async () => {
  const { receipts } = manualRunStorage()
  const previous = { serverPid: appStore.serverPid, enginePaths: appStore.enginePaths && { ...appStore.enginePaths } }
  const paths = { home: "/local", data: "/data", database: "/data/one" }
  try {
    setAppStore({ serverPid: 1, enginePaths: { ...paths } })
    const first = await receipts.acquire("atm", "reviewed")
    configure({ managedRotation: true, serverUrl: "http://127.0.0.1:28901" })
    setAppStore("serverPid", 2)
    expect((await receipts.acquire("atm", "reviewed")).requestID).toBe(first.requestID)
    setAppStore("enginePaths", "database", "/data/two")
    const second = await receipts.acquire("atm", "reviewed")
    expect(new Set([first.requestID, second.requestID]).size).toBe(2)
  } finally {
    setAppStore(previous)
  }
})
