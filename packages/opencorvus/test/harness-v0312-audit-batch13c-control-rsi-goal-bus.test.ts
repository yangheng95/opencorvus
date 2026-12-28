import { afterEach, expect, test } from "bun:test"
import { Hono } from "hono"
import { generateSpecs } from "hono-openapi"
import { Bus } from "@/bus"
import { inspectDurablePublications, recoverReadyDeliveryOwners } from "@/bus/bus-durable-runtime"
import { RUNTIME_PROFILES } from "@/runtime/extension-host"
import { Message } from "@/session/message"
import { createRightSidebarConversationSession } from "@/chat/session"
import { ContinuousGoalView } from "@/continuous-goal/schema"
import { panelLeafCapability } from "@/panel/capability"
import { Instance } from "@/project/instance"
import { BrowserRoutes } from "@/server/routes/browser"
import { ComputerRoutes } from "@/server/routes/computer"
import { ContinuousGoalRoutes } from "@/server/routes/continuous-goal"
import { orchestratorMutations } from "@/server/routes/orchestrator-mutations"
import { createRsiRoutes } from "@/server/routes/rsi"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("F-163 individual browser operations publish a required conversation parameter and discovery documents its scope", async () => {
  const { paths } = await generateSpecs(BrowserRoutes())
  const operations = Object.entries(paths ?? {}).filter(([path]) => path.startsWith("/{browserSessionID}/"))
    .flatMap(([, route]) => [route?.get, route?.post, route?.delete].filter(operation => !!operation))
  expect(operations).toHaveLength(16)
  for (const operation of operations) {
    expect(operation.parameters).toContainEqual(expect.objectContaining({ in: "query", name: "sessionID", required: true }))
  }
  expect(paths?.["/sessions"]?.get?.description).toContain("this Project instance")
})

test("F-207 the three Computer controls validate only conversation and desktop session identity", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, async fn() {
    const app = ComputerRoutes()
    const { paths } = await generateSpecs(app)
    const identity = { sessionID: "ses_control", computerID: "cs_expired" }
    for (const action of ["status", "takeover", "return"]) {
      const path = "/" + action
      const post = (body: object) => app.request(path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      })
      expect(paths?.[path]?.post?.requestBody).toMatchObject({
        content: { "application/json": { schema: {
          required: ["sessionID"], additionalProperties: false,
          properties: { sessionID: { type: "string" }, computerID: { type: "string" } },
        } } },
      })
      const invalid = await post({ ...identity, displayID: "screen" })
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toMatchObject({ error: [{ code: "unrecognized_keys" }] })
      const expired = await post(identity)
      expect(await expired.json()).toMatchObject({ error: [{ code: "COMPUTER_SESSION_NOT_FOUND" }] })
    }
  } })
})

test("F-157 both published skill action schemas enumerate the governed operations", async () => {
  for (const surface of ["global", "gateway"] as const) {
    const { paths } = await generateSpecs(createRsiRoutes(surface))
    expect(paths?.["/skills/action"]?.post?.requestBody).toMatchObject({
      content: { "application/json": { schema: { properties: { action: { enum: ["promote_global", "archive"] } } } } },
    })
  }
})

test("F-15 Delivery Slice descriptions identify the Task contract and Work owns a chat Continuous Goal", async () => {
  const app = new Hono().route("/", orchestratorMutations()).route("/continuous-goal", ContinuousGoalRoutes())
  const { paths } = await generateSpecs(app)
  for (const [method, action] of [["patch", "update_goal"], ["delete", "delete_goal"]] as const) {
    const operation = paths?.["/goal/{goalID}"]?.[method]
    expect(operation?.summary).toContain("Delivery Slice")
    expect(operation?.description).toContain("Delivery Slice")
    expect(panelLeafCapability(action).description).toContain("Delivery Slice")
  }
  expect(panelLeafCapability("update_goal").description).toContain("create_continuous_goal")
  expect(panelLeafCapability("delete_goal").description).toContain("update_continuous_goal")
  const create = paths?.["/continuous-goal/{kind}/{ownerID}"]?.post
  for (const term of ["Work", "chat", "active", "automatic continuation", "budget", "Pausing", "Completion", "already accepted"]) {
    expect(create?.description).toContain(term)
  }
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, async fn() {
    const work = await createRightSidebarConversationSession("work")
    const path = "/continuous-goal/chat/" + work.id
    const mutate = async (method: string, input: object) => {
      const response = await app.request(path, {
        method, headers: { "content-type": "application/json" }, body: JSON.stringify(input),
      })
      expect(response.status).toBe(200)
      return ContinuousGoalView.parse(await response.json())
    }
    let goal = await mutate("POST", { requestID: "create", objective: "Review delivery", turnBudget: 2 })
    expect(goal).toMatchObject({ owner: { kind: "chat", id: work.id }, status: "active", turnBudget: 2 })
    for (const status of ["paused", "complete"]) {
      const { id, revision } = goal
      goal = await mutate("PATCH", { requestID: status, goalID: id, expectedRevision: revision, status, reason: "Operator decision" })
      expect(goal).toMatchObject({ id, status, turnBudget: 2 })
    }
  } })
})
test("F-88 a cursor page preserves backlog age and the current Project's owner readiness", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, async fn() {
    Bus.configureDelivery(RUNTIME_PROFILES["cli-minimal"].features)
    const ids = Array.from({ length: 65 }, (_, i) => "wave13c-" + String(i).padStart(2, "0"))
    for (const id of ids.toReversed()) {
      Bus.publishOwnedExact(Message.Event.PartRemoved, {
        sessionID: "session", messageID: "page", partID: id, partType: "text",
      }, id)
    }
    const first = inspectDurablePublications()
    expect(first).toMatchObject({
      unsettledCount: 65, next: ids[63], owners: { taskControlPlane: false, memoryOrganizer: false, schedulers: false },
    })
    expect(first.publications.map(item => item.occurrenceID)).toEqual(ids.slice(0, 64))
    const last = inspectDurablePublications(first.next!)
    expect(last).toMatchObject({ unsettledCount: 65, next: null })
    expect(last.publications).toMatchObject([{ occurrenceID: ids[64], ageMs: last.oldestUnsettledAgeMs }])
    await recoverReadyDeliveryOwners(RUNTIME_PROFILES["studio-full"].features)
    expect(inspectDurablePublications()).toMatchObject({
      unsettledCount: 0, oldestUnsettledAgeMs: null, owners: { taskControlPlane: true, memoryOrganizer: true, schedulers: true },
    })
  } })
})
