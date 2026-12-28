import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { asSchema } from "ai"
import { Hono } from "hono"
import { Instance } from "@/project/instance"
import { ServeRuntimeMemoryMetrics } from "@/runtime/memory-metrics"
import { structuredOutputReservation } from "@/runtime/turn-budget"
import { BAD_REQUEST_SCHEMA } from "@/server/error"
import { serverErrorResponse } from "@/server/error-handler"
import { GlobalRoutes } from "@/server/routes/global"
import { SkillRoutes } from "@/server/routes/skill"
import { Server } from "@/server/server"
import { SkillManager } from "@/skill/manager"
import { Worktree } from "@/worktree"
import { WorktreeReadiness } from "@/worktree/readiness"
import { runFixtureGit } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { toolSchemaModel } from "./fixture/tool-schema-model"

afterEach(resetMemoryDatabase)

test("F-149 replays a settled implicit reset with its original branch in the same project occurrence", async () => {
  await using project = await memoryProject()
  const branch = await runFixtureGit(project.path, ["branch", "--show-current"])
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { directory } = await Worktree.create({ name: "reset-implicit" })
      const request = { directory, operationID: "implicit" }
      const owner = { directory, projectID: Instance.project.id, projectGeneration: Instance.projectGeneration }
      await Worktree.reset(request)
      const receipt = await WorktreeReadiness.inspect(owner)
      expect(receipt).toMatchObject({ ready: true, resetOperationID: expect.any(String) })
      const retained = path.join(directory, "operator.txt")
      await fs.writeFile(retained, "operator edits")
      await runFixtureGit(project.path, ["switch", "-c", "other-primary"])
      expect(await Worktree.reset(request)).toBe(true)
      expect(await Worktree.reset({ ...request, baseRef: branch })).toBe(true)
      expect(await WorktreeReadiness.inspect(owner)).toEqual(receipt)
      expect(await fs.readFile(retained, "utf8")).toBe("operator edits")
      await runFixtureGit(project.path, ["switch", "--detach", "HEAD"])
      await expect(Worktree.reset({ directory: project.path, operationID: "primary" })).rejects.toMatchObject({
        name: "WorktreeResetFailedError",
        data: { message: "Cannot reset the primary workspace" },
      })
    },
  })
})

test("F-17 the server heap sampler supplies consecutive complete timer observations", async () => {
  const completed = Promise.withResolvers<void>()
  const observations: ReturnType<typeof Server.sampleHeap>[] = []
  const events: unknown[] = []
  const metrics = ServeRuntimeMemoryMetrics.start({
    intervalMs: 10,
    sampleHeap() {
      const pair = Server.sampleHeap()
      observations.push(pair)
      return pair
    },
    logger: {
      info(message, data) {
        events.push({ message, data })
        if (events.length === 3) completed.resolve()
      },
      warn(message, data) {
        completed.reject(new Error(JSON.stringify({ message, data })))
      },
    },
  })
  try {
    await completed.promise
  } finally {
    await metrics.stop()
  }
  expect(observations).toHaveLength(3)
  expect(events).toMatchObject(
    observations.map((pair) => ({
      message: "runtime.memory.metrics",
      data: { pid: process.pid, process: pair },
    })),
  )
})

test("F-180 a strict response reservation distinguishes a union result named value from its envelope", async () => {
  const schema = {
    anyOf: [
      { type: "object", properties: { value: { type: "integer" } }, required: ["value"], additionalProperties: false },
      { type: "null" },
    ],
  } satisfies JSONSchema7
  const results: unknown[] = []
  const reservation = structuredOutputReservation({
    format: { type: "json_schema", schema, retryCount: 1 },
    model: toolSchemaModel("gpt-6.1-sol"),
    assistantMessageID: "answer",
    onSuccess: (value) => results.push(value),
  })
  if (!reservation?.tool.execute) throw new Error("Expected an executable response encoder")
  expect(asSchema(reservation.tool.inputSchema).jsonSchema).toEqual({
    type: "object",
    properties: { value: schema },
    required: ["value"],
    additionalProperties: false,
  })
  for (const value of [{ value: 0 }, null]) {
    await reservation.tool.execute({ value }, { toolCallId: `response-${results.length}`, messages: [], context: {} })
  }
  expect(results).toEqual([{ value: 0 }, null])
})

test("F-199 both installation endpoints return the declared 400 issue for changed inspected content", async () => {
  const id = "opencorvus-tests/market-fixtures/review-drift"
  const bundle = (revision: string) =>
    Response.json({
      hash: "upstream",
      files: [
        {
          path: "SKILL.md",
          contents: `---\nname: review-drift\ndescription: Reviewed installation\n---\n\n${revision}\n`,
        },
      ],
    })
  using source = spyOn(globalThis, "fetch").mockResolvedValue(bundle("reviewed"))
  const inspected = await SkillManager.inspectMarket({ id })
  source.mockResolvedValue(bundle("changed"))
  const current = await SkillManager.inspectMarket({ id })
  const message = `Skill Market bundle changed after inspection: expected ${inspected.hash}, received ${current.hash}`
  const app = new Hono().route("/skill", SkillRoutes()).route("/global", GlobalRoutes()).onError(serverErrorResponse)
  for (const endpoint of ["/skill/market/install", "/global/skill/market/install"]) {
    source.mockResolvedValue(bundle("changed"))
    const response = await app.request(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, expected_hash: inspected.hash }),
    })
    expect(response.status).toBe(400)
    expect(BAD_REQUEST_SCHEMA.parse(await response.json())).toEqual({
      success: false,
      data: { message },
      error: [{ code: "skill_market_hash_mismatch", path: ["expected_hash"], message }],
    })
  }
})
