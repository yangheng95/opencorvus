import { afterEach, beforeAll, expect, test } from "bun:test"
import Ajv2020 from "ajv/dist/2020.js"
import z from "zod"
import { Config } from "@/config/config"
import { TestHooks, waitForIngressDeliveryHooksForTest } from "@/engine/task-root-ingress-delivery"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { Instance } from "@/project/instance"
import { createNote } from "@/quicknote/service"
import {
  RsiAssetEditRequestSchema,
  RsiBudgetResolveRequestSchema,
  RsiEvolveRequestSchema,
  RsiMutationSchema,
  RsiPolicyUpdateRequestSchema,
  RsiPromoteRequestSchema,
  RsiRevertRequestSchema,
  RsiRollbackRequestSchema,
  RsiSkillActionRequestSchema,
} from "@/rsi/contracts/mutations"
import { GatewayRsiDaemon } from "@/rsi/gateway-daemon"
import { GenomeRepository } from "@/rsi/genome-repo"
import { RsiOperationStore } from "@/rsi/operation-store"
import { pointer, toMicroUsd, updatePolicy } from "@/rsi/operator-policy"
import { declareNativeTaskProcessDeployment } from "@/runtime/task-process-deployment"
import { UpdateAutomationBody } from "@/scheduler/automation/commands"
import { namedErrorStatus } from "@/server/error-handler"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { TaskCreationCommitTestHooks } from "@/task-api"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conforms, operation } from "./fixture/openapi"

let spec: Awaited<ReturnType<typeof Server.openapi>>
beforeAll(async () => {
  spec = await Server.openapi()
}, 60_000)

afterEach(async () => {
  await GatewayRsiDaemon.stop()
  GenomeRepository.clearCaches()
  await resetMemoryDatabase()
  Server.resetProjectRoutesAppForTest()
}, 60_000)

async function request(route: string, method: string, body?: object, headers: Record<string, string> = {}) {
  const response = await Server.App().request(route, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() as unknown }
}

function compile(schema: object) {
  // Ajv divides JavaScript numbers to implement multipleOf. Tolerate only the
  // representation error in that quotient for the decimal contract examples.
  return new Ajv2020({ strict: false, validateFormats: false, multipleOfPrecision: 8 }).compile(schema)
}

function published(id: string) {
  const body = operation(spec, id).value.requestBody
  const schema = body && "content" in body ? body.content?.["application/json"]?.schema : undefined
  if (!schema || typeof schema !== "object") throw new Error(`Missing request schema for ${id}`)
  return compile({ ...schema, components: spec.components })
}

function validators(id: string, schema: z.ZodType) {
  return [compile(z.toJSONSchema(schema, { io: "input" })), published(id)]
}

const mutation = {
  scope: "global",
  projectID: null,
  expected: { scopeKey: "global", activationID: "act_1", commitSha: "factory", revision: 1 },
  idempotencyKey: "mutation-identity",
} as const

test("DN-01 policy ceilings use exact microdollars in both contracts, admission and durable storage", async () => {
  const checks = validators("global.rsi.updatePolicy", RsiPolicyUpdateRequestSchema)
  const expected = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment
  const base = { ...mutation, expected }
  const keys = ["dailyBudgetUsd", "operationLimitUsd", "planLimitUsd", "gatewayDailyLimitUsd"] as const
  for (const key of keys) {
    for (const amount of [0, 0.000001, 1.000007, 0.01, 100000]) {
      const input = { ...base, [key]: amount }
      expect(RsiPolicyUpdateRequestSchema.parse(input)).toEqual(input)
      for (const check of checks) expect(check(input), JSON.stringify(check.errors)).toBe(true)
    }
    const fractional = { ...base, [key]: 1e-7 }
    for (const check of checks) {
      check(fractional)
      expect(check.errors).toContainEqual(expect.objectContaining({
        keyword: "multipleOf", instancePath: "/" + key, params: { multipleOf: 0.000001 },
      }))
    }
    expect(() => Database.use(db => updatePolicy(db, fractional))).toThrow("invalid_request")
    const rejected = await request("/global/rsi/policy", "PATCH", fractional)
    expect(rejected).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } })
    conforms(spec, "global.rsi.updatePolicy", rejected)
  }
  expect(toMicroUsd(1e-7)).toBe(1)
  const input = { ...base, dailyBudgetUsd: 0, operationLimitUsd: 1.000007, planLimitUsd: 0.000001, gatewayDailyLimitUsd: 0.01 }
  const accepted = await request("/global/rsi/policy", "PATCH", input)
  expect(accepted).toMatchObject({ status: 200, body: { state: "done", reasonCode: "policy_updated" } })
  expect(await request("/gateway/rsi/policy", "PATCH", input)).toEqual(accepted)
  await GatewayRsiDaemon.stop()
  await Database.awaitEffectIdle(10_000)
  Database.close()
  expect(Database.use(db => pointer(db, "global"))).toMatchObject({
    rev: expected.revision + 1, daily_micro: 0,
    policy: { operationLimitMicro: 1_000_007, planLimitMicro: 1, gatewayDailyLimitMicro: 10_000 },
  })
}, 90_000)

test("DN-05 every mutation publishes the two scope identities and reports typed admission errors", async () => {
  const families = [
    ["cancelOperation", RsiMutationSchema, {}],
    ["evolve", RsiEvolveRequestSchema, { mode: "evolve", maxTier: 2 }],
    ["editAsset", RsiAssetEditRequestSchema, { path: "skills/test.md", content: "change", title: "Change" }],
    ["promote", RsiPromoteRequestSchema, { stagedOperationID: "op_1", candidateCommit: "a".repeat(40) }],
    ["rollback", RsiRollbackRequestSchema, { targetActivationID: "factory", reason: "Restore" }],
    ["revert", RsiRevertRequestSchema, { revertedActivationID: "act_1", reason: "Revert" }],
    ["updatePolicy", RsiPolicyUpdateRequestSchema, { operationLimitUsd: null }],
    ["skillAction", RsiSkillActionRequestSchema, { skillName: "skill", action: "archive" }],
    ["resolveBudget", RsiBudgetResolveRequestSchema, { callID: "call_1", action: "acknowledge_overrun", reason: "Reviewed" }],
  ] as const
  RsiOperationStore.start()
  for (const [name, schema, fields] of families) {
    const id = "global.rsi." + name
    const { route, method } = operation(spec, id)
    const checks = validators(id, schema)
    const global = { ...mutation, ...fields }
    const project = {
      ...global,
      scope: "project" as const,
      projectID: "prj_01",
      expected: { ...mutation.expected, scopeKey: "project:prj_01" },
    }
    for (const input of [global, project]) {
      expect(schema.parse(input)).toEqual(input)
      for (const check of checks) expect(check(input), id + JSON.stringify(check.errors)).toBe(true)
    }
    for (const [input, code] of [
      [{ ...global, projectID: "prj_01" }, "invalid_request"],
      [{ ...project, projectID: null }, "project_identity_required"],
    ] as const) {
      const parsed = schema.safeParse(input)
      if (parsed.success) throw new Error(`Accepted contradictory identity for ${id}`)
      expect(parsed.error.issues[0]?.path).toEqual(["projectID"])
      for (const check of checks) {
        check(input)
        expect(check.errors).toContainEqual(expect.objectContaining({ keyword: "oneOf" }))
      }
      const result = await request(route.replace("{id}", "op_1"), method, input)
      expect(result, id).toMatchObject({ status: 400, body: { error: { code } } })
    }
  }
  for (const [projectID, code] of [[" ", "project_identity_required"], [" padded ", "invalid_request"]] as const) {
    const input = { ...mutation, scope: "project" as const, projectID }
    expect(() => RsiOperationStore.enqueue("policy", input)).toThrow(code)
    await expect(GatewayRsiDaemon.submit("policy", input)).rejects.toMatchObject({ code, status: 400 })
  }
  expect(() => RsiOperationStore.enqueue("policy", { ...mutation, projectID: "prj_01" })).toThrow("invalid_request")
  expect(() => RsiOperationStore.enqueue("policy", { ...mutation, scope: "project", projectID: "prj_01" })).toThrow("invalid_request")
}, 90_000)

test("DN-03 literal sigma search preserves note content, project ownership and filtered cursor counts", async () => {
  await using first = await memoryProject("sigma-first")
  await using second = await memoryProject("sigma-second")
  const seed = (directory: string) => Instance.provideProjectIdentity({
    directory,
    fn: async () => {
      const projectID = Instance.project.id
      const content = "ΟΣ"
      const { note_id: id } = createNote({ content })
      createNote({ content: "UNRELATED" })
      const note = GlobalUserMemory.addNote({ content, sourceProjectID: projectID })
      return { item: { id, content, project_id: projectID }, note }
    },
  })
  const a = await seed(first.path)
  const b = await seed(second.path)
  GlobalUserMemory.addNote({ content: "UNRELATED" })
  for (const [directory, item] of [[first.path, a.item], [second.path, b.item]] as const) {
    for (const query of [" σ ", "ς", "Σ"]) {
      const notes = await request("/api/v1/notes?" + new URLSearchParams({ directory, query }), "GET")
      expect(notes).toMatchObject({ status: 200, body: { code: 200, data: [item] } })
    }
  }
  const [latest, earlier] = [a.note, b.note].sort((x, y) => y.timeCreated - x.timeCreated || (x.id > y.id ? -1 : 1))
  const page = new URLSearchParams({ search: " σ ", limit: "1" })
  expect(await request("/global/user-memory?" + page, "GET")).toMatchObject({
    status: 200, body: { notes: [latest], notesTotal: 2, notesNextCursor: { timeCreated: latest.timeCreated, noteID: latest.id } },
  })
  page.set("cursorTimeCreated", String(latest.timeCreated))
  page.set("cursorNoteID", latest.id)
  expect(await request("/global/user-memory?" + page, "GET")).toMatchObject({
    status: 200, body: { notes: [earlier], notesTotal: 2, notesNextCursor: null },
  })
}, 90_000)

test("DN-04 PATCH distinguishes omitted and cleared model, target and partial edits across both schemas and HTTP", async () => {
  const checks = validators("global.automations.update", UpdateAutomationBody)
  const created = await request("/global/automations", "POST", {
    name: "Observe", target: { scope: "global" }, prompt: "Check status",
    recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
  })
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  const { id, revisionId: expectedRevisionId } = z.object({ id: z.string(), revisionId: z.string() }).parse(created.body)
  const route = "/global/automations/" + id
  for (const fields of [
    { model: null, reasoningEffort: null }, { model: null }, { name: "Updated" }, { reasoningEffort: "high" },
    { model: { providerID: "local", modelID: "test" }, reasoningEffort: "high" },
    { target: { scope: "global" } }, { executionMode: "worktree" },
    { target: { scope: "session", sessionId: "ses_1" }, executionMode: "local" },
    { target: { scope: "project", projectIds: ["prj_1"] }, executionMode: "worktree" },
  ] satisfies Partial<z.input<typeof UpdateAutomationBody>>[]) {
    const input = { expectedRevisionId, ...fields }
    expect(UpdateAutomationBody.parse(input)).toEqual(input)
    for (const check of checks) expect(check(input), JSON.stringify(check.errors)).toBe(true)
  }
  for (const [fields, key] of [
    [{ target: { scope: "global" }, executionMode: "worktree" }, "executionMode"],
    [{ target: { scope: "session", sessionId: "ses_1" }, executionMode: "worktree" }, "executionMode"],
    [{ model: null, reasoningEffort: "high" }, "reasoningEffort"],
  ] as const) {
    const input = { expectedRevisionId, ...fields }
    for (const check of checks) {
      check(input)
      expect(check.errors).toContainEqual(expect.objectContaining({ keyword: "oneOf" }))
    }
    const result = UpdateAutomationBody.safeParse(input)
    if (result.success) throw new Error(`Expected a validation issue for ${key}`)
    expect(result.error.issues).toMatchObject([{ code: "custom", path: [key] }])
    expect(await request(route, "PATCH", input)).toMatchObject({
      status: 400, body: { error: [{ code: "custom", path: [key] }] },
    })
  }
  expect(await request(route, "PATCH", { expectedRevisionId, name: "Updated", model: null, reasoningEffort: null }))
    .toMatchObject({ status: 200, body: { id, name: "Updated" } })
}, 60_000)

test("DN-04 scheduled edits replay for a conversation and root containers return the target validation error", async () => {
  await using project = await memoryProject()
  const [root, conversation] = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => [await Session.create({ kind: "root" }), await Session.create({ kind: "assistant" })],
  })
  const create = (sessionId: string) => request("/global/automations", "POST", {
    target: { scope: "session", sessionId },
    recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY;COUNT=1",
    name: "Original session schedule", prompt: "Original prompt.",
  })
  expect(await create(root.id)).toMatchObject({
    status: 400,
    body: { error: [{ code: "custom", path: ["target", "sessionId"], message: "Root container sessions cannot be targeted by an automation" }] },
  })
  const created = await create(conversation.id)
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  const { id, revisionId } = z.object({ id: z.string(), revisionId: z.string() }).parse(created.body)
  const edit = () => request("/global/automations/" + id, "PATCH", {
    expectedRevisionId: revisionId, requestID: "edit-session", name: "Accepted scheduled edit", executionMode: "local",
  })
  const [accepted, concurrent] = await Promise.all([edit(), edit()])
  expect(accepted).toMatchObject({ status: 200, body: { id, name: "Accepted scheduled edit", target: { sessionId: conversation.id } } })
  expect(concurrent).toEqual(accepted)
  await Instance.disposeAll()
  await Database.awaitEffectIdle(20_000)
  Database.close()
  expect(await edit()).toEqual(accepted)
}, 90_000)

test("DN-08 global task request identities are documented and replay one accepted task across all sources", async () => {
  const id = "task.global.create"
  const { value, route, method } = operation(spec, id)
  const names = ["x-opencorvus-request-id", "Idempotency-Key", "X-Request-Id"]
  const parameters = (value.parameters ?? []).filter(p => "in" in p && p.in === "header" && names.includes(p.name))
  expect(parameters).toMatchObject(names.map(name => ({ name, in: "header", required: false })))
  const requestID = crypto.randomUUID()
  for (const parameter of parameters) {
    if (!("schema" in parameter) || !parameter.schema) throw new Error("Missing request identity header schema")
    const check = compile(parameter.schema)
    expect(check(requestID)).toBe(true)
    check("one,two")
    expect(check.errors).toMatchObject([{ keyword: "pattern" }])
  }
  const body = { title: "Global identity", request: "Verify request replay", productPillar: "code", promptProfile: "base" }
  const validate = published(id)
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true)
  expect(validate({ ...body, requestID })).toBe(true)
  const missing = await request(route, method, body)
  expect(missing).toMatchObject({
    status: 400,
    body: { name: "GlobalTaskRequestIdentityRequiredError",
      data: { message: "Global Task creation requires requestID in the body or one of the supported headers (x-opencorvus-request-id, Idempotency-Key, X-Request-Id)" } },
  })
  conforms(spec, id, missing)
  const conflict = await request(route, method, body, { "Idempotency-Key": requestID, "X-Request-Id": "different" })
  expect(conflict).toMatchObject({
    status: 400, body: { data: { message: "Conflicting Idempotency-Key header and X-Request-Id header values" } },
  })
  conforms(spec, id, conflict)
  expect(await request(route, method, { ...body, requestID }, { "X-Request-Id": "different" })).toMatchObject({
    status: 400, body: { data: { message: "Conflicting X-Request-Id header and requestID body values" } },
  })
  declareNativeTaskProcessDeployment()
  await Config.updateGlobalPatch({
    model: "identity/test",
    provider: { identity: {
      name: "Identity", npm: "@ai-sdk/openai-compatible", api: "http://127.0.0.1:9",
      models: { test: { name: "Test", tool_call: true, limit: { context: 128000, output: 4096 } } },
    } },
  })
  // Only isolate execution after the real allocation and task have committed.
  const runners: Disposable[] = []
  using hooks = TaskCreationCommitTestHooks.installBeforeAcceptedReconciliation(() => {
    runners.push(TestHooks.replaceTaskIngressRunner({ runner: async () => ({}) }))
  })
  try {
    const accepted = await request(route, method, { ...body, requestID })
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(202)
    conforms(spec, id, accepted)
    for (const name of names) expect(await request(route, method, body, { [name]: requestID })).toEqual(accepted)
    const headers = Object.fromEntries(names.map(name => [name, requestID]))
    expect(await request(route, method, { ...body, requestID }, headers)).toEqual(accepted)
  } finally {
    await waitForIngressDeliveryHooksForTest()
    for (const runner of runners.reverse()) runner[Symbol.dispose]()
  }
}, 120_000)

test("DM-04 side chat identity corruption maps to the conflict response", () => {
  expect(namedErrorStatus({ name: "SideChatIdentityIntegrityError" })).toBe(409)
})
