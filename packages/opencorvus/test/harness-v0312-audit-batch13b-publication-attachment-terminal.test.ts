import { afterEach, expect, test } from "bun:test"
import { Server } from "@/server/server"
import { encodeBasicAuthHeader } from "@opencorvus-ai/util/base64"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { SystemTerminal } from "@/system-terminal"
import { memoryProject } from "./fixture/memory"
import fs from "node:fs/promises"
import path from "node:path"

const password = process.env.OPENCORVUS_SERVER_PASSWORD

afterEach(() => {
  if (password === undefined) delete process.env.OPENCORVUS_SERVER_PASSWORD
  else process.env.OPENCORVUS_SERVER_PASSWORD = password
})

test("publication history and raw evidence require the authenticated server operator", async () => {
  for (const path of ["/global/publication?projectID=p", "/global/publication/source?projectID=p&occurrenceID=o"]) {
    delete process.env.OPENCORVUS_SERVER_PASSWORD
    const disabled = await Server.App().request(path)
    expect(disabled.status).toBe(403)
    expect(await disabled.json()).toMatchObject({ name: "OperatorAccessForbiddenError" })

    process.env.OPENCORVUS_SERVER_PASSWORD = crypto.randomUUID()
    for (const headers of [new Headers(), new Headers({ authorization: encodeBasicAuthHeader("operator", crypto.randomUUID()) })]) {
      const denied = await Server.App().request(path, { headers })
      expect(denied.status).toBe(401)
      expect(denied.headers.get("www-authenticate")).toMatch(/^Basic /)
      expect(await denied.json()).toMatchObject({ name: "UnauthorizedError" })
    }
  }
})

test("operator-only operations specify required Basic credentials and typed HTTP responses", async () => {
  const document = await Server.openapi()
  for (const [path, method, operationId] of [
    ["/global/publication", "get", "global.publication.list"],
    ["/global/publication/source", "get", "global.publication.read"],
    ["/attachment/{projectID}/{name}", "delete", "attachment.delete"],
  ] as const) {
    expect(document.paths?.[path]?.[method]).toMatchObject({
      operationId,
      security: [{ basicAuth: [] }],
      responses: {
        401: { content: { "application/json": { schema: { $ref: "#/components/schemas/UnauthorizedError" } } } },
        403: { content: { "application/json": { schema: expect.anything() } } },
      },
    })
  }
  for (const route of ["/terminal/open", "/coding/cli/open"]) {
    expect(document.paths?.[route]?.post?.responses?.[200]).toMatchObject({
      content: { "application/json": { schema: { $ref: "#/components/schemas/SystemTerminalLaunchReceipt" } } },
    })
  }
})

test.skipIf(process.platform !== "win32")("Windows terminal and coding routes hand off to the requested programs", async () => {
  await using project = await memoryProject("terminal-routes")
  await Instance.provide({
    directory: project.path,
    fn: () => Config.updateProjectPatch({
      terminal: {
        default_profile_id: "receipt",
        profiles: {
          receipt: {
            label: "Receipt",
            command: process.execPath,
            args: ["-e", "require('node:fs').writeFileSync('terminal.txt', process.env.OC_PROFILE)"],
            env: { OC_PROFILE: "active" },
          },
          shell: { label: "Shell", command: "powershell.exe", icon: "powershell", args: ["-NoProfile"], env: {} },
        },
      },
    }),
  })
  const previous = process.env.OPENCORVUS_CODING_CLI_CODEX_BIN
  const executable = path.join(project.path, "receipt.cmd")
  await fs.writeFile(executable, "@echo coding>coding.txt\r\n")
  process.env.OPENCORVUS_CODING_CLI_CODEX_BIN = executable
  try {
    const ids = new Set<string>()
    for (const [route, input, file, expected] of [
      ["/terminal/open", { profileID: "receipt" }, "terminal.txt", "active"],
      ["/coding/cli/open", { terminalProfileID: "shell", cliID: "codex" }, "coding.txt", "coding"],
    ] as const) {
      const response = await Server.App().request(route + "?" + new URLSearchParams({ directory: project.path }), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cwd: project.path, ...input }),
      })
      const body = await response.json()
      expect({ status: response.status, body }, route).toMatchObject({
        status: 200, body: { launcher: "launched", commandStart: "started" },
      })
      ids.add(SystemTerminal.OpenResponse.parse(body).processOccurrenceID)
      const target = path.join(project.path, file)
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline && !(await fs.stat(target).catch(() => undefined))?.size) await Bun.sleep(25)
      expect((await fs.readFile(target, "utf8")).trim()).toBe(expected)
    }
    expect(ids.size).toBe(2)
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_CODING_CLI_CODEX_BIN
    else process.env.OPENCORVUS_CODING_CLI_CODEX_BIN = previous
  }
})
