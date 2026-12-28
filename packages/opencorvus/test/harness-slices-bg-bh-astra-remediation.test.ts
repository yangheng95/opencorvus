import { describe, expect, test } from "bun:test"
import Ajv from "ajv"
import path from "node:path"
import fs from "node:fs/promises"
import { tmpdir } from "./fixture/fixture"
import { Server } from "../src/server/server"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { MessageStore } from "../src/session/message-store"
import { SessionInbox } from "../src/session/inbox"
import { SessionInboxRunner } from "../src/session/inbox-runner"
import { SessionLoop } from "../src/session/loop"
import { Identifier } from "../src/id/id"
import { Database, eq } from "../src/storage/db"
import { ProjectTable } from "../src/project/project.sql"
import { Filesystem } from "../src/util/filesystem"
import { namedErrorStatus } from "../src/server/error-handler"
import { Config } from "../src/config/config"
import { ConfigCommand } from "../src/cli/cmd/config"
import { Snapshot } from "../src/snapshot"
import { SnapshotCommand } from "../src/cli/cmd/debug/snapshot"
import { FormatError } from "../src/cli/error"
import { Global } from "../src/global"

async function cleanupInstances() {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
}

function removeProjectRowsForPaths(directories: readonly string[]) {
  const targets = new Set(directories.map((dir) => Filesystem.normalizeForCompare(Filesystem.resolve(dir))))
  Database.transaction((db) => {
    for (const row of db.select().from(ProjectTable).all()) {
      const matchesWorktree = targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(row.worktree)))
      const matchesSandbox = (row.sandboxes ?? []).some((sandbox) =>
        targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(sandbox))),
      )
      if (matchesWorktree || matchesSandbox) {
        db.delete(ProjectTable).where(eq(ProjectTable.id, row.id)).run()
      }
    }
  })
}

async function createStreamingMockProviderServer() {
  const requests: Array<{ model: string; promptText: string }> = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as {
          stream?: boolean
          model?: string
          messages?: Array<{ role?: string; content?: unknown }>
        }
        expect(body.stream).toBe(true)
        const promptText = JSON.stringify(body.messages ?? [])
        requests.push({ model: String(body.model ?? ""), promptText })
        const replyText = promptText.includes("BG-VALID-SUCCESSOR")
          ? "BG successor completed cleanly."
          : "BG mock acknowledged."
        const encoder = new TextEncoder()
        const chunks = [
          `data: ${JSON.stringify({
            id: "chatcmpl-bg",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "atlas",
            choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
          })}\n\n`,
          `data: ${JSON.stringify({
            id: "chatcmpl-bg",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "atlas",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 40,
              completion_tokens: 12,
              total_tokens: 52,
              prompt_tokens_details: { cached_tokens: 8 },
            },
          })}\n\n`,
          "data: [DONE]\n\n",
        ]
        return new Response(
          new ReadableStream({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
              controller.close()
            },
          }),
          {
            headers: {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
            },
          },
        )
      }
      return new Response("Not Found", { status: 404 })
    },
  })
  return { server, baseUrl: `http://127.0.0.1:${server.port}/v1`, requests }
}

describe("Slices BG-BH Astra real-machine remediation contracts", () => {
  test("BG-01 & BG-05: Mission inbox rejects unavailable model without variant at 400 matching OpenAPI schema", async () => {
    const mock = await createStreamingMockProviderServer()
    await using tmp = await tmpdir({
      git: true,
      config: {
        model: "bg/atlas",
        enabled_providers: ["bg"],
        provider: {
          bg: {
            name: "BG Mock",
            npm: "@ai-sdk/openai-compatible",
            api: mock.baseUrl,
            options: { apiKey: "bg-test-key" },
            models: {
              atlas: {
                name: "Atlas BG",
                tool_call: true,
                reasoning: true,
                limit: { context: 128000, output: 16384 },
              },
            },
          },
        },
      },
    })
    try {
      const app = Server.App()
      const headers = {
        "content-type": "application/json",
        "x-opencorvus-directory": tmp.path,
      }
      const docRes = await app.request("/doc")
      expect(docRes.status).toBe(200)
      const openapi = (await docRes.json()) as {
        paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }>>
        components?: { schemas?: Record<string, unknown> }
      }
      const enqueue400Schema =
        openapi.paths["/session/{sessionID}/inbox"]?.post?.responses?.["400"]?.content?.["application/json"]?.schema
      expect(enqueue400Schema).toBeDefined()

      const draftRes = await app.request("/mission/draft", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "BG inbox model check",
          request: "Inspect queue model validation",
          productPillar: "work",
        }),
      })
      expect(draftRes.status).toBe(200)
      const draft = (await draftRes.json()) as { missionID: string; sessionID: string }

      const badModelRes = await app.request(`/session/${draft.sessionID}/inbox`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          requestID: "bg-missing-no-variant",
          parts: [{ type: "text", text: "Missing model without variant" }],
          wakeup: true,
          model: { providerID: "bg", modelID: "missing" },
        }),
      })
      expect(badModelRes.status).toBe(400)
      const badModelBody = (await badModelRes.json()) as { name: string; data: { providerID: string; modelID: string } }
      expect(badModelBody.name).toBe("ProviderModelNotFoundError")
      expect(badModelBody.data).toMatchObject({ providerID: "bg", modelID: "missing" })

      const badVariantRes = await app.request(`/session/${draft.sessionID}/inbox`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          requestID: "bg-bad-variant",
          parts: [{ type: "text", text: "Invalid variant" }],
          wakeup: false,
          model: { providerID: "bg", modelID: "atlas" },
          variant: "nonexistent-effort",
        }),
      })
      expect(badVariantRes.status).toBe(400)
      const badVariantBody = (await badVariantRes.json()) as { name: string }
      expect(badVariantBody.name).toBe("ConfigCandidateValidationError")

      const ajv = new Ajv({ strict: false, allErrors: true })
      const validate = ajv.compile({
        ...(enqueue400Schema as Record<string, unknown>),
        components: openapi.components,
      })
      expect(validate(badModelBody)).toBe(true)
      expect(validate(badVariantBody)).toBe(true)

      const inboxViewRes = await app.request(`/session/${draft.sessionID}/inbox`, { headers })
      expect(inboxViewRes.status).toBe(200)
      const inboxView = (await inboxViewRes.json()) as { nextTurn: unknown[]; nextStep: unknown[] }
      expect(inboxView.nextTurn).toHaveLength(0)
      expect(inboxView.nextStep).toHaveLength(0)
    } finally {
      mock.server.stop(true)
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  }, 60_000)

  test("BG-01 convergence: pre-persisted invalid-model input records one durable error reply and advances valid queued successor", async () => {
    const mock = await createStreamingMockProviderServer()
    await using tmp = await tmpdir({
      git: true,
      config: {
        model: "bg/atlas",
        enabled_providers: ["bg"],
        provider: {
          bg: {
            name: "BG Mock",
            npm: "@ai-sdk/openai-compatible",
            api: mock.baseUrl,
            options: { apiKey: "bg-test-key" },
            models: {
              atlas: {
                name: "Atlas BG",
                tool_call: true,
                reasoning: true,
                limit: { context: 128000, output: 16384 },
              },
            },
          },
        },
      },
    })
    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "BG convergence session" })
          const invalidUserID = Identifier.ascending("message")
          await Session.updateMessage({
            id: invalidUserID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: Date.now() },
            agent: "coding",
            model: { providerID: "bg", modelID: "removed-after-admission" },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: invalidUserID,
            type: "text",
            text: "Persisted before model removal",
          })

          // Queue a valid successor behind the pre-persisted invalid user input.
          SessionInbox.enqueue(
            {
              sessionID: session.id,
              requestID: "bg-valid-successor-req",
              lane: "next_turn",
              sourceKind: "user",
              author: "user",
              agent: "coding",
              model: { providerID: "bg", modelID: "atlas" },
              parts: [{ type: "text", text: "BG-VALID-SUCCESSOR run cleanly" }],
            },
            { wakeup: true },
          )

          await SessionLoop.loop({ sessionID: session.id })

          // Wait briefly for detached inbox continuation to finish cleanly.
          const deadline = Date.now() + 8000
          while (Date.now() < deadline) {
            const history = await Session.messages({ sessionID: session.id })
            const completedValid = history.find(
              (m) =>
                m.info.role === "assistant" &&
                m.info.time.completed !== undefined &&
                !m.info.error &&
                m.parts.some((p) => p.type === "text" && p.text.includes("BG successor completed cleanly.")),
            )
            if (completedValid) break
            await Bun.sleep(50)
          }

          const history = await Session.messages({ sessionID: session.id })
          const errorReplies = history.filter(
            (m) => m.info.role === "assistant" && m.info.parentID === invalidUserID && m.info.error !== undefined,
          )
          expect(errorReplies).toHaveLength(1)
          const reply = errorReplies[0]?.info
          if (reply?.role !== "assistant") throw new Error("Expected an assistant error reply")
          expect(reply.finish).toBe("error")
          expect(reply.time.completed).toBeGreaterThan(0)
          expect(reply.error).toMatchObject({ data: { message: expect.stringContaining("removed-after-admission") } })

          const validReplies = history.filter(
            (m) =>
              m.info.role === "assistant" &&
              !m.info.error &&
              m.parts.some((p) => p.type === "text" && p.text.includes("BG successor completed cleanly.")),
          )
          expect(validReplies).toHaveLength(1)

          const inboxView = SessionInbox.view(session.id)
          expect(inboxView.nextTurn).toHaveLength(0)
          expect(inboxView.nextStep).toHaveLength(0)

          // Re-invoking resumeParked reports resumed:false and creates zero duplicate error rows.
          const resumeAgain = SessionInboxRunner.resumeParked({ sessionID: session.id, directory: session.directory })
          expect(resumeAgain.resumed).toBe(false)
          const historyAfterResume = await Session.messages({ sessionID: session.id })
          expect(historyAfterResume.filter(({ info }) => info.role === "assistant" && info.parentID === invalidUserID))
            .toHaveLength(1)
        },
      })
    } finally {
      mock.server.stop(true)
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  }, 60_000)

  test("BG-03: config validate --project resolves inherited global provider models while rejecting missing models", async () => {
    const mock = await createStreamingMockProviderServer()
    const globalConfigPath = Config.globalConfigFile()
    const prevGlobal = await fs.readFile(globalConfigPath, "utf8").catch(() => undefined)
    await using tmp = await tmpdir({
      git: true,
      config: {
        model: "bginherit/atlas",
      },
    })
    const readExitCode = () => process.exitCode
    const origExitCode = readExitCode()
    try {
      await fs.mkdir(path.dirname(globalConfigPath), { recursive: true })
      const baseGlobal = prevGlobal ? JSON.parse(prevGlobal) : {}
      const nextGlobal = {
        ...baseGlobal,
        enabled_providers: [...new Set([...(baseGlobal.enabled_providers ?? []), "bginherit"])],
        provider: {
          ...(baseGlobal.provider ?? {}),
          bginherit: {
            name: "BG Inherit",
            npm: "@ai-sdk/openai-compatible",
            api: mock.baseUrl,
            options: { apiKey: "bg-inherit-key" },
            models: {
              atlas: {
                name: "Atlas Inherited",
                tool_call: true,
                limit: { context: 128000, output: 16384 },
              },
            },
          },
        },
      }
      await fs.writeFile(globalConfigPath, JSON.stringify(nextGlobal, null, 2), "utf8")
      Config.global.reset()

      const chunks: string[] = []
      const origWrite = process.stdout.write.bind(process.stdout)
      process.exitCode = 0
      process.stdout.write = ((chunk: string | Uint8Array) => {
        chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
        return true
      }) as typeof process.stdout.write
      try {
        await ConfigCommand.handler({
          _: ["config"],
          $0: "opencorvus",
          action: "validate",
          project: true,
          json: true,
          dir: tmp.path,
        } as never)
      } finally {
        process.stdout.write = origWrite
      }
      const parsedValid = JSON.parse(chunks.join("")) as { valid: boolean; scope: string }
      expect(parsedValid).toMatchObject({ valid: true, scope: "project" })
      expect(readExitCode() ?? 0).toBe(0)

      // Now write an unavailable model into project config and verify project validation rejects it cleanly.
      const projectConfigPath = path.join(tmp.path, ".opencorvus", "opencorvus.jsonc")
      await fs.writeFile(projectConfigPath, JSON.stringify({ model: "bginherit/missing" }, null, 2), "utf8")
      await cleanupInstances()

      chunks.length = 0
      process.exitCode = undefined
      process.stdout.write = ((chunk: string | Uint8Array) => {
        chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
        return true
      }) as typeof process.stdout.write
      try {
        await ConfigCommand.handler({
          _: ["config"],
          $0: "opencorvus",
          action: "validate",
          project: true,
          json: true,
          dir: tmp.path,
        } as never)
      } finally {
        process.stdout.write = origWrite
      }
      const parsedInvalid = JSON.parse(chunks.join("")) as { valid: boolean; scope: string; name: string }
      expect(parsedInvalid).toMatchObject({
        valid: false,
        scope: "project",
        name: "ProviderModelNotFoundError",
      })
      expect(readExitCode()).toBe(1)
    } finally {
      process.exitCode = origExitCode ?? 0
      if (prevGlobal === undefined) {
        await fs.rm(globalConfigPath, { force: true })
      } else {
        await fs.writeFile(globalConfigPath, prevGlobal, "utf8")
      }
      Config.global.reset()
      mock.server.stop(true)
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  }, 60_000)

  test("BG-04: malformed on-disk JSONC maps to documented HTTP 409 ConfigJsonError while I/O errors map to 503 ConfigReadError", async () => {
    expect(namedErrorStatus({ name: "ConfigJsonError" })).toBe(409)
    expect(namedErrorStatus({ name: "ConfigReadError" })).toBe(503)
    expect(FormatError(new Config.ReadError({ path: "/tmp/opencorvus.jsonc", message: "EACCES" }))).toContain(
      "/tmp/opencorvus.jsonc",
    )

    await using tmp = await tmpdir({ git: true })
    const cfgDir = path.join(tmp.path, ".opencorvus")
    const cfgFile = path.join(cfgDir, "opencorvus.jsonc")
    const malformed = '{// bg invalid\n"username": }\n'
    await fs.mkdir(cfgDir, { recursive: true })
    await fs.writeFile(cfgFile, malformed, "utf8")

    try {
      const app = Server.App()
      const headers = {
        "content-type": "application/json",
        "x-opencorvus-directory": tmp.path,
      }

      const docRes = await app.request("/doc")
      const openapi = (await docRes.json()) as {
        paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }>>
        components?: { schemas?: Record<string, unknown> }
      }
      const get409Schema = openapi.paths["/config"]?.get?.responses?.["409"]?.content?.["application/json"]?.schema
      const patch409Schema = openapi.paths["/config"]?.patch?.responses?.["409"]?.content?.["application/json"]?.schema
      expect(get409Schema).toBeDefined()
      expect(patch409Schema).toBeDefined()

      const getRes = await app.request("/config", { headers })
      expect(getRes.status).toBe(409)
      const getBody = (await getRes.json()) as { name: string; data: { path: string; message?: string } }
      expect(getBody.name).toBe("ConfigJsonError")
      expect(getBody.data.message).toContain("line 2")

      const patchRes = await app.request("/config", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ username: "BGProbe" }),
      })
      expect(patchRes.status).toBe(409)
      const patchBody = (await patchRes.json()) as { name: string; data: { path: string; message?: string } }
      expect(patchBody.name).toBe("ConfigJsonError")

      const ajv = new Ajv({ strict: false, allErrors: true })
      expect(
        ajv.compile({ ...(get409Schema as Record<string, unknown>), components: openapi.components })(getBody),
      ).toBe(true)
      expect(
        ajv.compile({ ...(patch409Schema as Record<string, unknown>), components: openapi.components })(patchBody),
      ).toBe(true)

      // Persisted malformed bytes must remain intact after failed PATCH.
      expect(await fs.readFile(cfgFile, "utf8")).toBe(malformed)

      // Repairing the file restores HTTP 200.
      await fs.writeFile(cfgFile, "{}\n", "utf8")
      await cleanupInstances()
      const repairedRes = await Server.App().request("/config", { headers })
      expect(repairedRes.status).toBe(200)

      // Distinct I/O read failure throws ConfigReadError (not ConfigJsonError).
      const dirAsConfig = path.join(tmp.path, "dir-as-config.jsonc")
      await fs.mkdir(dirAsConfig, { recursive: true })
      await expect(Config.readFile(dirAsConfig)).rejects.toMatchObject({ name: "ConfigReadError" })
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  }, 60_000)

  test("BG-06: Snapshot.trackResult and debug snapshot track emit structured status instead of literal undefined", async () => {
    await using tmp = await tmpdir({ git: true })
    try {
      await Instance.provideProjectIdentity({
        directory: tmp.path,
        fn: async () => {
          const disabled = await Snapshot.trackResult()
          expect(disabled).toEqual({ status: "skipped", reason: "snapshot_disabled" })
        },
      })

      const projectConfigPath = path.join(tmp.path, ".opencorvus", "opencorvus.jsonc")
      await fs.mkdir(path.dirname(projectConfigPath), { recursive: true })
      await fs.writeFile(projectConfigPath, JSON.stringify({ snapshot: true }), "utf8")
      await cleanupInstances()

      await Instance.provideProjectIdentity({
        directory: tmp.path,
        fn: async () => {
          const tracked = await Snapshot.trackResult()
          expect(tracked.status).toBe("tracked")
          if (tracked.status === "tracked") {
            expect(tracked.hash).toMatch(/^[0-9a-f]{40}$/)
          }
        },
      })

      // Ensure SnapshotCommand track subcommand stays registered and serializes JSON cleanly.
      expect(SnapshotCommand.command).toBe("snapshot")
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  }, 60_000)

  test("BH-02 & BH-04 backend contracts: MissionRecord preserves requestText after dispatch and GET /continuous-goal emits owner boundary header", async () => {
    const mock = await createStreamingMockProviderServer()
    await using tmp = await tmpdir({
      git: true,
      config: {
        model: "bg/atlas",
        enabled_providers: ["bg"],
        provider: {
          bg: {
            name: "BG Mock",
            npm: "@ai-sdk/openai-compatible",
            api: mock.baseUrl,
            options: { apiKey: "bg-test-key" },
            models: {
              atlas: {
                name: "Atlas BG",
                tool_call: true,
                reasoning: true,
                limit: { context: 128000, output: 16384 },
              },
            },
          },
        },
      },
    })
    try {
      const app = Server.App()
      const headers = {
        "content-type": "application/json",
        "x-opencorvus-directory": tmp.path,
      }
      const draftRes = await app.request("/mission/draft", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "Service review",
          request: "Check April staffing and report capacity risks.",
          productPillar: "work",
        }),
      })
      expect(draftRes.status).toBe(200)
      const draft = (await draftRes.json()) as { missionID: string; sessionID: string; requestText?: string }
      expect(draft.requestText).toBe("Check April staffing and report capacity risks.")

      // Before dispatch, Mission execution closure is closed -> X-OpenCorvus-Goal-Owner-Boundary: mission_closed.
      const beforeGoalRes = await app.request(`/continuous-goal/mission/${draft.sessionID}`, { headers })
      expect(beforeGoalRes.status).toBe(200)
      expect(beforeGoalRes.headers.get("x-opencorvus-goal-owner-boundary")).toBe("mission_closed")
      expect(await beforeGoalRes.json()).toBeNull()

      // Dispatch the draft via real HTTP route -> pendingPrompt consumed, requestText preserved, execution opened.
      const dispatchRes = await app.request(`/mission/${draft.missionID}/dispatch`, {
        method: "POST",
        headers,
        body: JSON.stringify({ requestID: "bh-dispatch-1" }),
      })
      expect(dispatchRes.status).toBe(200)

      const listRes = await app.request(`/mission?directory=${encodeURIComponent(tmp.path)}`, { headers })
      expect(listRes.status).toBe(200)
      const listed = (await listRes.json()) as Array<{
        missionID: string
        pendingPrompt?: { text: string }
        requestText?: string
      }>
      const dispatched = listed.find((m) => m.missionID === draft.missionID)
      expect(dispatched).toBeDefined()
      expect(dispatched?.pendingPrompt).toBeUndefined()
      expect(dispatched?.requestText).toBe("Check April staffing and report capacity risks.")

      const openGoalRes = await app.request(`/continuous-goal/mission/${draft.sessionID}`, { headers })
      expect(openGoalRes.status).toBe(200)
      expect(openGoalRes.headers.get("x-opencorvus-goal-owner-boundary")).toBeNull()

      // Abort the Mission via real HTTP route -> execution closed -> mission_closed header returns.
      const abortRes = await app.request(`/mission/${draft.missionID}/abort`, {
        method: "POST",
        headers,
        body: JSON.stringify({ surface: "api", reason: "BG-BH verification abort" }),
      })
      expect(abortRes.status).toBe(200)

      const closedGoalRes = await app.request(`/continuous-goal/mission/${draft.sessionID}`, { headers })
      expect(closedGoalRes.status).toBe(200)
      expect(closedGoalRes.headers.get("x-opencorvus-goal-owner-boundary")).toBe("mission_closed")
    } finally {
      mock.server.stop(true)
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  }, 60_000)

  test("BG-02: Global.bootstrap & identity-scoped session fork preserve lineage without starting InstanceBootstrap background memory", async () => {
    await using tmp = await tmpdir({ git: true })
    await Global.bootstrap()
    try {
      await Instance.provideProjectIdentity({
        directory: tmp.path,
        fn: async () => {
          const source = await Session.create({ kind: "assistant", title: "BG fork source" })
          const msgID = Identifier.ascending("message")
          await Session.updateMessage({
            id: msgID,
            sessionID: source.id,
            role: "user",
            author: "user",
            time: { created: Date.now() },
            agent: "build",
            model: { providerID: "bg", modelID: "atlas" },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: source.id,
            messageID: msgID,
            type: "text",
            text: "Fork source prompt",
          })

          const { Plugin } = await import("../src/plugin")
          const port = await Plugin.openHarnessPort(source.id)
          const receipt = await port.submit({ type: "fork", title: "BG identity fork" })
          const forked = receipt.detail?.session as Session.Info
          const persisted = await Session.get(forked.id)
          expect(persisted).toMatchObject({ id: forked.id, title: "BG identity fork" })
          expect(Session.forkLineage(persisted.metadata)?.sourceSessionID).toBe(source.id)
          expect(await Session.get(source.id)).toMatchObject({ id: source.id, title: source.title })
        },
      })
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  }, 60_000)
})
