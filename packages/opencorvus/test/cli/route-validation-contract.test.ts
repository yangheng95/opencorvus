import { expect, test } from "bun:test"
import { Server } from "@/server/server"
import { BAD_REQUEST_SCHEMA } from "@/server/error"
import { AppRoutes } from "@/server/routes/app"
import { InvalidInitGitParameterError, parseTaskCreateInitGit } from "@/server/task-create-preflight"

test("generated query rejection contracts match the route validators and preserve VCS operation identity", async () => {
  const spec = await Server.openapi()
  const app = AppRoutes()
  for (const [operationId, url] of [
    ["pty.output", "/pty/example/output?cursor=-2"],
    ["channel.messageInspect", "/channel/message/slack/test?byteOffset=-1"],
    ["command.list", "/command?catalog=missing"],
    ["vcs.log", "/vcs/log?limit=0"],
  ]) {
    const operation = Object.values(spec.paths).find(path => path.get?.operationId === operationId)?.get
    expect(operation?.responses?.["400"]).toMatchObject({ content: { "application/json": { schema: expect.any(Object) } } })
    const response = await app.request(url)
    expect(response.status).toBe(400)
    expect(BAD_REQUEST_SCHEMA.parse(await response.json()).error.length).toBeGreaterThan(0)
  }
  expect(Server.InvalidInitGitParameterError).toBe(InvalidInitGitParameterError)
  expect(parseTaskCreateInitGit(undefined)).toBe(true)
  expect(() => parseTaskCreateInitGit("invalid")).toThrow(InvalidInitGitParameterError)
}, 60_000)
