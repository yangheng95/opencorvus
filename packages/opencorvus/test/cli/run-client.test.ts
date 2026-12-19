import { expect, spyOn, test } from "bun:test"
import * as InProcess from "../../src/server/in-process-client"
import { Server } from "../../src/server/server"
import { inProcessRunClientOptions, runRequest } from "../../src/cli/cmd/run-client"

test("consecutive in-process requests use one installed server", async () => {
  // Other CLI tests may already have initialized the process-wide app.
  // Observe requests on that exact instance across idempotent installation.
  const fetch = spyOn(Server.App(), "fetch")
  try {
    const request = InProcess.createInProcessFetch({ authorization: "" })
    for (let index = 0; index < 2; index++) {
      Server.installInProcessClient()
      const response = await request(InProcess.IN_PROCESS_BASE_URL + "/global/health")
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ healthy: true })
    }
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally {
    fetch.mockRestore()
  }
}, 30_000)

test("in-process Run client carries the selected project directory", () => {
  const fetch = InProcess.createInProcessFetch({ authorization: "" })
  const directory = "C:\\projects\\report-quality-e2e"

  expect(inProcessRunClientOptions(directory, fetch)).toEqual({
    baseUrl: "http://opencorvus.internal",
    directory,
    fetch,
  })
})

test("run request preserves an HTTP status with an empty server diagnostic", async () => {
  await expect(
    runRequest(
      "session.create",
      Promise.resolve({
        error: { name: "UnknownError", data: { message: "" } },
        response: new Response("", { status: 401, statusText: "Unauthorized" }),
      }),
    ),
  ).rejects.toEqual({
    name: "UnknownError",
    data: { operation: "session.create", statusCode: 401, message: "session.create failed: HTTP 401 Unauthorized" },
  })
})

test("run request returns the accepted session receipt", async () => {
  expect(
    await runRequest("session.create", Promise.resolve({ data: { id: "session" }, response: new Response() })),
  ).toEqual({ id: "session" })
})
