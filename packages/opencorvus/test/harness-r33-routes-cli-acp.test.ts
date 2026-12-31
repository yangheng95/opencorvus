import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { RequestError, type AgentSideConnection } from "@agentclientprotocol/sdk"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { ACP } from "@/acp/agent"
import { assertAcpMutableSession, mapAcpInvalidParamsError } from "@/acp/session"
import { parseAuthImportPayload } from "@/cli/cmd/auth"
import { parseQuestionAnswers } from "@/cli/cmd/question"
import { CliInputError, CliValidationTypeError } from "@/cli/error"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const PKG_DIR = path.resolve(import.meta.dir, "..")

function runCliSubprocess(args: string[], options: { home: string; cwd?: string }) {
  const proc = Bun.spawnSync([process.execPath, "--no-env-file", "src/index.ts", ...args], {
    cwd: options.cwd ?? PKG_DIR,
    env: {
      ...currentTestChildEnvironment(),
      OPENCORVUS_HOME: options.home,
      OPENCORVUS_DISABLE_EXTERNAL_SKILLS: "true",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  })
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  }
}

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
}, 30_000)

describe("R33 harness positive contract tests", () => {
  test("R33-01: clean HTTP routes enforce strict query validation and reject unexpected bodies on bodyless mutations while preserving valid requests", async () => {
    await using project = await memoryProject("r33-route-contracts")
    const app = Server.App()
    const headers = { "x-opencorvus-directory": project.path }
    const jsonHeaders = { ...headers, "content-type": "application/json" }

    const session = await Instance.provide({
      directory: project.path,
      fn: () => Session.create({ kind: "assistant", title: "R33 Route Contract Session" }),
    })

    // 1. POST /gateway/channel/:platform/message rejects unknown query keys with 400
    const gwBogus = await app.request("http://localhost/gateway/channel/slack/message?__r33_bogus=1", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        channel: "C1",
        thread: "T1",
        user: "U1",
        text: "hello",
        id: "r33-gw-msg-1",
      }),
    })
    expect(gwBogus.status).toBe(400)
    expect(await gwBogus.json()).toMatchObject({
      success: false,
      error: [{ code: "unrecognized_keys" }],
    })

    // 2. Bodyless DELETE/POST mutations reject unexpected non-empty JSON bodies with 400
    const unexpectedBodyRoutes: Array<{ method: string; url: string; label: string }> = [
      { method: "DELETE", url: "http://localhost/goal/gol_00000000000000000000000000", label: "goal.delete" },
      {
        method: "DELETE",
        url: `http://localhost/session/${session.id}/message/msg_00000000000000000000000000`,
        label: "session.deleteMessage",
      },
      {
        method: "DELETE",
        url: `http://localhost/session/${session.id}/message/msg_00000000000000000000000000/part/prt_00000000000000000000000000`,
        label: "part.delete",
      },
      {
        method: "DELETE",
        url: `http://localhost/coding/chat/session/${session.id}`,
        label: "coding.chat.session.delete",
      },
      {
        method: "DELETE",
        url: `http://localhost/coding/work/session/${session.id}`,
        label: "coding.work.session.delete",
      },
      {
        method: "POST",
        url: `http://localhost/browser/bs_missing/close?sessionID=${session.id}`,
        label: "browser.close",
      },
      {
        method: "POST",
        url: `http://localhost/browser/bs_missing/tabs/tab_1/select?sessionID=${session.id}`,
        label: "browser.selectTab",
      },
      {
        method: "DELETE",
        url: `http://localhost/browser/bs_missing/tabs/tab_1?sessionID=${session.id}`,
        label: "browser.closeTab",
      },
      {
        method: "POST",
        url: `http://localhost/browser/bs_missing/takeover?sessionID=${session.id}`,
        label: "browser.takeover",
      },
      {
        method: "POST",
        url: `http://localhost/browser/bs_missing/return?sessionID=${session.id}`,
        label: "browser.return",
      },
    ]

    for (const route of unexpectedBodyRoutes) {
      const res = await app.request(route.url, {
        method: route.method,
        headers: jsonHeaders,
        body: JSON.stringify({ unexpected: true }),
      })
      expect(res.status, route.label).toBe(400)
      expect(await res.json(), route.label).toMatchObject({
        success: false,
        error: [{ code: "unrecognized_keys" }],
      })
    }

    // Valid 0-byte body on bodyless routes still reaches domain lookup cleanly
    const goalMissing = await app.request("http://localhost/goal/gol_00000000000000000000000000", {
      method: "DELETE",
      headers,
    })
    expect(goalMissing.status).toBe(404)

    const browserCloseEmpty = await app.request(
      `http://localhost/browser/bs_missing/close?sessionID=${session.id}`,
      { method: "POST", headers },
    )
    expect(browserCloseEmpty.status).toBe(400)
    expect(await browserCloseEmpty.json()).toMatchObject({
      success: false,
      data: { code: "BROWSER_SESSION_NOT_FOUND" },
    })

    // 3. Global bodyless POST routes reject bogus queries and unexpected JSON bodies with 400
    for (const url of ["http://localhost/global/projects/anonymous", "http://localhost/global/dispose"]) {
      const bogusQuery = await app.request(`${url}?__r33_bogus=1`, { method: "POST" })
      expect(bogusQuery.status, `${url} bogusQuery`).toBe(400)
      expect(await bogusQuery.json(), `${url} bogusQuery`).toMatchObject({
        success: false,
        error: [{ code: "unrecognized_keys" }],
      })

      const unexpectedBody = await app.request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ unexpected: true }),
      })
      expect(unexpectedBody.status, `${url} unexpectedBody`).toBe(400)
      expect(await unexpectedBody.json(), `${url} unexpectedBody`).toMatchObject({
        success: false,
        error: [{ code: "unrecognized_keys" }],
      })
    }

    // 4. Account-usage routes reject unknown query keys with 400 while preserving valid lookups and ?directory=
    const projUsageBogus = await app.request("http://localhost/provider/unknown-r33/account-usage?__r33_bogus=1", {
      method: "GET",
      headers,
    })
    expect(projUsageBogus.status).toBe(400)
    expect(await projUsageBogus.json()).toMatchObject({
      success: false,
      error: [{ code: "unrecognized_keys" }],
    })

    const projUsageWithDir = await app.request(
      `http://localhost/provider/unknown-r33/account-usage?directory=${encodeURIComponent(project.path)}`,
      { method: "GET" },
    )
    expect(projUsageWithDir.status).toBe(200)
    expect(await projUsageWithDir.json()).toMatchObject({
      ok: false,
      error: { code: "PROVIDER_USAGE_UNSUPPORTED" },
    })

    const globalUsageBogus = await app.request(
      "http://localhost/global/providers/unknown-r33/account-usage?__r33_bogus=1",
      { method: "GET" },
    )
    expect(globalUsageBogus.status).toBe(400)
    expect(await globalUsageBogus.json()).toMatchObject({
      success: false,
      error: [{ code: "unrecognized_keys" }],
    })

    const globalUsageValid = await app.request("http://localhost/global/providers/unknown-r33/account-usage", {
      method: "GET",
    })
    expect(globalUsageValid.status).toBe(200)
    expect(await globalUsageValid.json()).toMatchObject({
      ok: false,
      error: { code: "PROVIDER_USAGE_UNSUPPORTED" },
    })
  }, 30_000)

  test("R33-02: question reply --answers and auth import report direct CliInputError diagnostics for invalid inputs", async () => {
    // Direct unit contracts for parseQuestionAnswers
    expect(parseQuestionAnswers('[["yes"],["opt-a","opt-b"]]')).toEqual([["yes"], ["opt-a", "opt-b"]])
    expect(parseQuestionAnswers('[["6",{"literal":"6"}]]')).toEqual([["6", { literal: "6" }]])
    expect(() => parseQuestionAnswers("")).toThrow(CliValidationTypeError)
    expect(() => parseQuestionAnswers("{bad")).toThrow(CliInputError)
    expect(() => parseQuestionAnswers('["not-nested"]')).toThrow(CliInputError)

    // Direct unit contracts for parseAuthImportPayload
    const validCreds = await parseAuthImportPayload(
      JSON.stringify({ "custom-r33": { type: "api", key: "r33-fixture-key" } }),
    )
    expect(validCreds).toEqual({ "custom-r33": { type: "api", key: "r33-fixture-key" } })
    await expect(parseAuthImportPayload("{bad")).rejects.toThrow(CliInputError)
    await expect(parseAuthImportPayload("[]")).rejects.toThrow(CliInputError)
    await expect(parseAuthImportPayload(JSON.stringify({ openai: { type: "bogus" } }))).rejects.toThrow(CliInputError)

    // End-to-end CLI subprocess error contract (direct diagnostic, exit code 1)
    await using home = await memoryDirectory("r33-cli-home")
    const badJsonFile = path.join(home.path, "bad-auth.json")
    const badSchemaFile = path.join(home.path, "bad-auth-schema.json")
    const missingFile = path.join(home.path, "missing-auth.json")
    await fs.writeFile(badJsonFile, "{bad", "utf8")
    await fs.writeFile(badSchemaFile, JSON.stringify({ openai: { type: "bogus" } }), "utf8")

    const qBadJson = runCliSubprocess(
      ["question", "reply", "que_00000000000000000000000000", "--answers", "{bad"],
      { home: home.path },
    )
    expect(qBadJson.exitCode).toBe(1)
    expect(qBadJson.stderr.trim()).toMatch(/^Error: Invalid --answers JSON:/)

    const qBadSchema = runCliSubprocess(
      ["question", "reply", "que_00000000000000000000000000", "--answers", '["not-nested"]'],
      { home: home.path },
    )
    expect(qBadSchema.exitCode).toBe(1)
    expect(qBadSchema.stderr.trim()).toMatch(/^Error: Invalid --answers payload \(expected one array of strings or \{literal: text\} per question\): 0:/)

    const aMissing = runCliSubprocess(["auth", "import", missingFile], { home: home.path })
    expect(aMissing.exitCode).toBe(1)
    expect(aMissing.stderr.trim()).toMatch(/^Error: Failed to read credentials file /)

    const aBadJson = runCliSubprocess(["auth", "import", badJsonFile], { home: home.path })
    expect(aBadJson.exitCode).toBe(1)
    expect(aBadJson.stderr.trim()).toMatch(/^Error: Invalid credentials JSON:/)

    const aBadSchema = runCliSubprocess(["auth", "import", badSchemaFile], { home: home.path })
    expect(aBadSchema.exitCode).toBe(1)
    expect(aBadSchema.stderr.trim()).toMatch(/^Error: Invalid credentials payload: openai\.type:/)
  }, 60_000)

  test("R33-03: ACP rejects mutations on archived sessions while allowing read-only load and fork, and blocks pre-prompt blob uploads", async () => {
    // 1. Direct helper contract for domain error mapping & authority checks
    const mappedInbox = mapAcpInvalidParamsError({
      name: "SessionInboxEditUnsupportedError",
      data: { message: "Session is archived and cannot execute turns until restored" },
    })
    expect(mappedInbox).toBeInstanceOf(RequestError)
    expect(mappedInbox?.code).toBe(-32602)

    const mappedArchived = mapAcpInvalidParamsError({
      name: "ArchivedSessionMutationError",
      data: { message: "Session is archived and cannot be modified until restored" },
    })
    expect(mappedArchived).toBeInstanceOf(RequestError)
    expect(mappedArchived?.code).toBe(-32602)

    expect(() =>
      assertAcpMutableSession({
        id: "ses_r33_mission_000000000000",
        kind: "mission",
        metadata: { mission: { id: "mis_r33_1" } },
      }),
    ).toThrow(RequestError)

    // 2. End-to-end ACP Agent lifecycle across active -> archived -> restored
    await using project = await memoryProject("r33-acp-archived")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "local/role",
          small_model: "local/role",
          enabled_providers: ["local"],
          agent: { coding: { model: "local/role", variant: "deep" } },
          provider: {
            local: {
              name: "Local",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                role: {
                  name: "Role",
                  reasoning: true,
                  variants: {
                    deep: { reasoningEffort: "high" },
                    brief: { reasoningEffort: "low" },
                  },
                  limit: { context: 100_000, output: 1000 },
                },
              },
            },
          },
        })
      },
    })

    const app = Server.App()
    const rawSdk = createOpenCorvusClient({
      baseUrl: "http://localhost",
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init))) as typeof fetch,
    })

    let attachmentUploads = 0
    const instrumentedSdk = Object.create(rawSdk) as typeof rawSdk
    Object.defineProperty(instrumentedSdk, "attachment", {
      value: {
        ...rawSdk.attachment,
        create: async (...args: Parameters<typeof rawSdk.attachment.create>) => {
          attachmentUploads += 1
          return rawSdk.attachment.create(...args)
        },
      },
    })

    const updates: unknown[] = []
    const connectionAbort = new AbortController()
    const connection = {
      signal: connectionAbort.signal,
      sessionUpdate: async (update: unknown) => {
        updates.push(update)
      },
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    } as unknown as AgentSideConnection

    const acp = await ACP.init({ sdk: instrumentedSdk })
    const agent = acp.create(connection, { sdk: instrumentedSdk })

    try {
      const created = await agent.newSession({ cwd: project.path, mcpServers: [] })
      const sessionId = created.sessionId

      // Active session accepts config and mode updates cleanly
      const activeConfig = await agent.setSessionConfigOption({
        sessionId,
        configId: "model",
        value: "local/role/brief",
      })
      expect(activeConfig._meta.opencorvus.variant).toBe("brief")
      await agent.setSessionMode({ sessionId, modeId: "coding" })

      // Archive the session
      const archivedAt = Date.now()
      await Instance.provide({
        directory: project.path,
        fn: () => Session.setArchived({ sessionID: sessionId, time: archivedAt }),
      })

      // Read-only loadSession and active-branch unstable_forkSession still succeed on archived session
      const reloaded = await agent.loadSession({ sessionId, cwd: project.path, mcpServers: [] })
      expect(reloaded.sessionId).toBe(sessionId)
      const forked = await agent.unstable_forkSession({ sessionId, cwd: project.path, mcpServers: [] })
      expect(forked.sessionId.startsWith("ses_")).toBe(true)
      expect(forked.sessionId === sessionId).toBe(false)

      // Mutating setSessionConfigOption rejects archived session with invalidParams (-32602)
      let configErr: unknown
      try {
        await agent.setSessionConfigOption({
          sessionId,
          configId: "model",
          value: "local/role/deep",
        })
      } catch (err) {
        configErr = err
      }
      expect(configErr).toBeInstanceOf(RequestError)
      expect((configErr as RequestError).code).toBe(-32602)
      expect((configErr as RequestError).data).toMatchObject({
        sessionId,
        name: "ArchivedSessionMutationError",
        archivedAt,
      })

      // Mutating setSessionMode rejects archived session with invalidParams (-32602)
      let modeErr: unknown
      try {
        await agent.setSessionMode({ sessionId, modeId: "coding" })
      } catch (err) {
        modeErr = err
      }
      expect(modeErr).toBeInstanceOf(RequestError)
      expect((modeErr as RequestError).code).toBe(-32602)
      expect((modeErr as RequestError).data).toMatchObject({
        sessionId,
        name: "ArchivedSessionMutationError",
        archivedAt,
      })

      // Mutating prompt with embedded blob fails fast before uploading attachment bytes
      let promptErr: unknown
      try {
        await agent.prompt({
          sessionId,
          prompt: [
            {
              type: "resource",
              resource: {
                uri: "file:///r33-note.txt",
                mimeType: "text/plain",
                blob: Buffer.from("archived payload").toString("base64"),
              },
            },
          ],
        })
      } catch (err) {
        promptErr = err
      }
      expect(promptErr).toBeInstanceOf(RequestError)
      expect((promptErr as RequestError).code).toBe(-32602)
      expect((promptErr as RequestError).data).toMatchObject({
        sessionId,
        name: "ArchivedSessionMutationError",
        archivedAt,
      })
      expect(attachmentUploads).toBe(0)

      // Restoring the session re-enables setSessionConfigOption and setSessionMode
      await Instance.provide({
        directory: project.path,
        fn: () => Session.setArchived({ sessionID: sessionId, time: null }),
      })
      const restoredConfig = await agent.setSessionConfigOption({
        sessionId,
        configId: "model",
        value: "local/role/deep",
      })
      expect(restoredConfig._meta.opencorvus.variant).toBe("deep")
      await agent.setSessionMode({ sessionId, modeId: "coding" })
      expect(updates.length).toBeGreaterThan(0)
    } finally {
      await agent.close()
    }
  }, 60_000)
})
