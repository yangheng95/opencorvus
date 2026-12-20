import { afterEach, expect, spyOn, test } from "bun:test"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { EngineService, TaskEmptyMessageError } from "../../src/task-api"
import { createPanelUIRequestToolContext, PanelTool } from "../../src/tool/panel"
import { Server } from "../../src/server/server"

afterEach(resetMemoryDatabase)

test("public writes and Mission pagination describe the errors returned by the server", async () => {
  const { paths } = await Server.openapi()
  const named = (name: string) =>
    expect.objectContaining({
      properties: expect.objectContaining({ name: expect.objectContaining({ const: name }) }),
    })
  const json = (schema: unknown) => ({ content: { "application/json": { schema } } })
  const validation = { $ref: "#/components/schemas/BadRequestError" }
  expect(paths?.["/task/{taskID}/message"]?.post?.responses?.[400]).toMatchObject(
    json({
      anyOf: expect.arrayContaining([validation, named("TaskEmptyMessageError")]),
    }),
  )
  expect(paths?.["/session/{sessionID}/fork"]?.post?.responses?.[412]).toMatchObject(json(named("WorktreeNotGitError")))
  expect(paths?.["/session/{sessionID}/message"]?.post?.responses?.[409]).toMatchObject(
    json({
      anyOf: expect.arrayContaining([named("MissionSessionAuthorityError"), named("PublicSessionExecutionBusyError")]),
    }),
  )
  expect(paths?.["/mission"]?.get?.responses?.[400]).toMatchObject(json(validation))
  await using project = await memoryDirectory()
  const response = await Server.App().request("/mission?limit=invalid", {
    headers: { "x-opencorvus-directory": project.path },
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ success: false, error: [{ path: ["limit"] }] })
})

test("Panel retries forward the same task request identity and preserve the named rejection", async () => {
  const requestID = crypto.randomUUID()
  const taskID = "task_panel"
  const message = spyOn(EngineService, "handleTaskMessage").mockRejectedValue(
    new TaskEmptyMessageError({ taskID, message: "Empty task message" }),
  )
  try {
    const panel = await PanelTool.init({ agentID: "panel_ui" })
    for (let attempt = 0; attempt < 2; attempt++) {
      const context = createPanelUIRequestToolContext({ surface: "panel", requestID })
      await expect(
        panel.execute({ action: "send_task_message", taskID, text: " ", source: "panel" }, context),
      ).rejects.toMatchObject({ name: "TaskEmptyMessageError", data: { taskID } })
    }
    expect(message.mock.calls.map(([id, input]) => [id, input.requestID])).toEqual([
      [taskID, requestID],
      [taskID, requestID],
    ])
  } finally {
    message.mockRestore()
  }
})
