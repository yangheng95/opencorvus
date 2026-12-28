import { describe, expect, spyOn, test } from "bun:test"
import Ajv from "ajv"
import path from "node:path"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "./fixture/fixture"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { conforms, operation, request } from "./fixture/openapi"
import { generateOpenApiSpec } from "../src/cli/cmd/generate"
import { PromptCatalog } from "../src/config/prompt-catalog"
import { createGitCommitPlumbing, GenomeRepository } from "../src/rsi/genome-repo"
import { persistGenomePin } from "../src/rsi/session-pin"
import { GenomeTreeCache } from "../src/rsi/tree-cache"
import { Server } from "../src/server/server"
import { Instance } from "../src/project/instance"
import { Database, eq } from "../src/storage/db"
import { ProjectTable } from "../src/project/project.sql"
import { SessionTable } from "../src/session/session.sql"
import { Filesystem } from "../src/util/filesystem"
import { ControlMessage } from "../src/control/message"
import { Identifier } from "../src/id/id"
import { Session } from "../src/session"
import { PrimaryAssistantRegistry } from "../src/agent/primary-assistant-registry"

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

type OpenAPIDocument = {
  paths: Record<
    string,
    Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }>
  >
  components?: { schemas?: Record<string, unknown> }
}

function compileResponseValidator(openapi: OpenAPIDocument, routePath: string, method: string, statusCode: string) {
  const schema = openapi.paths[routePath]?.[method]?.responses?.[statusCode]?.content?.["application/json"]?.schema
  expect(schema, `missing OpenAPI schema for ${method.toUpperCase()} ${routePath} ${statusCode}`).toBeDefined()
  const ajv = new Ajv({ strict: false })
  if (openapi.components?.schemas) {
    for (const [name, componentSchema] of Object.entries(openapi.components.schemas)) {
      ajv.addSchema(componentSchema as object, `#/components/schemas/${name}`)
    }
  }
  return ajv.compile(schema as object)
}

describe("Harness Slices BK-BL Astra remediation positive contracts", () => {
  test("BK-01: direct and gateway channel ingress bridges replay identical caller payloads with 200 while preserving gateway provenance and 409 conflict checks", async () => {
    await using tmp = await tmpdir({ git: true })
    const sessionID = "ses_bk01"
    const observedCalls: Array<{ request_id?: string; source?: string; text: string }> = []
    const handleSpy = spyOn(ControlMessage, "handle").mockImplementation(async (raw) => {
      observedCalls.push({
        request_id: raw.request_id,
        source: raw.source,
        text: raw.text,
      })
      // Settlement reads the reply text from the message named by the receipt.
      const parentID = Identifier.ascending("message")
      const messageID = "msg_" + raw.request_id
      const model = { providerID: "test", modelID: "channel-ingress" }
      const now = Date.now()
      await Session.persistClaimedMessagePair({
        claim: {
          info: {
            id: parentID, sessionID, role: "user", author: "user", agent: "control", model, time: { created: now },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID, messageID: parentID, type: "text", text: raw.text }],
        },
        dependent: {
          info: {
            id: messageID, sessionID, parentID, role: "assistant", author: "control", agent: "control", ...model,
            time: { created: now, completed: now }, finish: "stop", path: { cwd: tmp.path, root: tmp.path },
            cost: 0, tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: "Handled " + raw.text }],
        },
      })
      return {
        kind: "panel_response" as const,
        message_id: messageID,
        control_session_id: sessionID,
        tool_result_refs: [],
      }
    })
    try {
      await Instance.provide({
        directory: tmp.path,
        fn: () => Session.createNext({ id: sessionID, kind: "assistant", directory: tmp.path }),
      })
      const app = Server.App()
      const headers = {
        "content-type": "application/json",
        "x-opencorvus-directory": tmp.path,
      }

      // 1. Direct -> Gateway retry with identical caller payload (no caller source) replays 200.
      const directPayload = {
        platform: "slack",
        request_id: "bk01-direct-then-gateway",
        channel: "ops",
        thread: "t-100",
        text: "check status",
      }
      const directFirst = await app.request("/channel/message", {
        method: "POST",
        headers,
        body: JSON.stringify(directPayload),
      })
      expect(directFirst.status).toBe(200)
      const directFirstBody = await directFirst.json()
      expect(directFirstBody).toEqual({
        kind: "panel_response",
        message_id: "msg_bk01-direct-then-gateway",
        control_session_id: "ses_bk01",
        tool_result_refs: [],
      })

      const gatewayRetry = await app.request("/gateway/channel/slack/message", {
        method: "POST",
        headers,
        body: JSON.stringify({
          request_id: directPayload.request_id,
          channel: directPayload.channel,
          thread: directPayload.thread,
          text: directPayload.text,
        }),
      })
      expect(gatewayRetry.status).toBe(200)
      expect(await gatewayRetry.json()).toEqual(directFirstBody)
      expect(observedCalls).toEqual([{ request_id: directPayload.request_id, source: undefined, text: directPayload.text }])

      // 2. Gateway -> Direct retry forwards "gateway:slack" provenance on first execution and replays 200 via direct bridge.
      const gwFirst = await app.request("/gateway/channel/slack/message", {
        method: "POST",
        headers,
        body: JSON.stringify({
          request_id: "bk01-gateway-then-direct",
          channel: "ops",
          thread: "t-101",
          text: "deploy summary",
        }),
      })
      expect(gwFirst.status).toBe(200)
      const gwFirstBody = await gwFirst.json()
      expect(gwFirstBody).toEqual({
        kind: "panel_response",
        message_id: "msg_bk01-gateway-then-direct",
        control_session_id: "ses_bk01",
        tool_result_refs: [],
      })
      expect(observedCalls[1]).toEqual({
        request_id: "bk01-gateway-then-direct",
        source: "gateway:slack",
        text: "deploy summary",
      })

      const directRetry = await app.request("/channel/message", {
        method: "POST",
        headers,
        body: JSON.stringify({
          platform: "slack",
          request_id: "bk01-gateway-then-direct",
          channel: "ops",
          thread: "t-101",
          text: "deploy summary",
        }),
      })
      expect(directRetry.status).toBe(200)
      expect(await directRetry.json()).toEqual(gwFirstBody)
      expect(observedCalls).toHaveLength(2)

      // 3. Explicit caller-authored source still enforces payload conflict detection (409) when modified.
      const sourceConflict = await app.request("/gateway/channel/slack/message", {
        method: "POST",
        headers,
        body: JSON.stringify({
          request_id: "bk01-gateway-then-direct",
          channel: "ops",
          thread: "t-101",
          text: "deploy summary",
          source: "caller-override",
        }),
      })
      expect(sourceConflict.status).toBe(409)
      expect(await sourceConflict.json()).toMatchObject({
        name: "ChannelIngressPayloadConflictError",
        data: { code: "CHANNEL_INGRESS_PAYLOAD_CONFLICT", requestID: "bk01-gateway-then-direct" },
      })

      const textConflict = await app.request("/channel/message", {
        method: "POST",
        headers,
        body: JSON.stringify({
          platform: "slack",
          request_id: "bk01-direct-then-gateway",
          channel: "ops",
          thread: "t-100",
          text: "mutated payload",
        }),
      })
      expect(textConflict.status).toBe(409)
      expect(await textConflict.json()).toMatchObject({
        name: "ChannelIngressPayloadConflictError",
        data: { code: "CHANNEL_INGRESS_PAYLOAD_CONFLICT", requestID: "bk01-direct-then-gateway" },
      })
    } finally {
      handleSpy.mockRestore()
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  })

  test("F-130: OpenAPI describes project prompts and the session's pinned prompts and overrides", async () => {
    await using tmp = await tmpdir({ git: true, config: { prompt: { core_header: "" } } })
    try {
      const spec = await generateOpenApiSpec()
      expect(operation(spec, "config.prompt").value.responses?.[200]).toMatchObject({
        content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/PromptCatalogEntry" } } } },
      })
      expect(spec.components?.schemas?.PromptCatalogEntry).toMatchObject({
        required: [
          "scope", "key", "label", "group", "prompt", "editable_prompt", "effective_prompt", "active_profile",
          "profile_prompt", "configured_prompt", "default_prompt", "genome_prompt", "genome_source", "source",
          "inherits_core", "prompt_mode",
        ],
        properties: {
          genome_source: { enum: ["factory", "global", "model_slice", "project"] },
          source: { enum: ["factory", "global", "model_slice", "project", "config"] },
        },
      })
      async function catalog(route: string) {
        const actual = await request(tmp.path, "GET", route)
        expect(actual.status).toBe(200)
        conforms(spec, "config.prompt", actual)
        const entries = PromptCatalog.EntrySchema.array().parse(actual.body)
        return new Map(entries.map((entry) => [entry.key, entry]))
      }

      const project = await catalog("/config/prompt")
      expect(project.get("core_header")).toMatchObject({
        scope: "system", prompt_mode: "override", genome_source: "factory", source: "config",
        configured_prompt: "", profile_prompt: null, prompt: "", editable_prompt: "", effective_prompt: "",
      })
      expect(project.get("title")).toMatchObject({
        scope: "agent", source: "factory", genome_source: "factory", configured_prompt: null, profile_prompt: null,
      })
      const mission = project.get("mission")!
      expect(mission).toMatchObject({
        prompt_mode: "append", source: "factory", configured_prompt: null, editable_prompt: "",
        effective_prompt: mission.default_prompt,
      })

      const append = "Report the remaining milestones."
      const sessionID = await Instance.provide({ directory: tmp.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Pinned catalog" })
        await Session.mergeMetadata({
          sessionID: session.id,
          patch: { configOverlay: { agent: { mission: { prompt_append: append } } } },
        })
        const projectID = Instance.project.id
        const genome = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
        const projectCommit = createGitCommitPlumbing({
          repoDir: genome.repoPath, parentCommits: [], message: "Project title prompt",
          tree: new Map([["prompts/modes/title.txt", "Use the project title."]]),
        })
        Database.immediateTransaction((db) => persistGenomePin(db, session.id, {
          projectID, projectCommit, globalCommit: "factory", modelFamily: "general",
          factoryRevision: GenomeTreeCache.factoryRevision(),
        }))
        return session.id
      } })
      const session = await catalog(`/config/prompt?sessionID=${sessionID}`)
      expect(session.get("title")).toMatchObject({
        source: "project", genome_source: "project", configured_prompt: null,
        genome_prompt: "Use the project title.", effective_prompt: "Use the project title.",
      })
      expect(session.get("mission")).toMatchObject({
        prompt_mode: "append", genome_source: "factory", source: "config",
        prompt: append, configured_prompt: append, editable_prompt: append,
        effective_prompt: `${mission.default_prompt}\n${append}`,
      })
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  })

  test("BK-02, BK-03, BK-04: OpenAPI validates live error envelopes for GET /config/prompt, POST /pty, and GET /gateway/stats", async () => {
    await using tmp = await tmpdir({ git: true })
    try {
      const app = Server.App()
      const headers = {
        "content-type": "application/json",
        "x-opencorvus-directory": tmp.path,
      }

      const docRes = await app.request("/doc")
      expect(docRes.status).toBe(200)
      const openapi = (await docRes.json()) as OpenAPIDocument

      // BK-02: GET /config/prompt 400 (duplicate query param) & 404 (missing sessionID).
      const validateConfigPrompt400 = compileResponseValidator(openapi, "/config/prompt", "get", "400")
      const validateConfigPrompt404 = compileResponseValidator(openapi, "/config/prompt", "get", "404")

      const promptBadQueryRes = await app.request("/config/prompt?sessionID=ses_one&sessionID=ses_two", { headers })
      expect(promptBadQueryRes.status).toBe(400)
      const promptBadQueryBody = await promptBadQueryRes.json()
      expect(validateConfigPrompt400(promptBadQueryBody)).toBe(true)

      const promptMissingSessionRes = await app.request("/config/prompt?sessionID=ses_missing_bk02", { headers })
      expect(promptMissingSessionRes.status).toBe(404)
      const promptMissingSessionBody = await promptMissingSessionRes.json()
      expect(validateConfigPrompt404(promptMissingSessionBody)).toBe(true)

      // BK-03: POST /pty 400 validates both TerminalProfileConfigError and BadRequestError.
      const validatePty400 = compileResponseValidator(openapi, "/pty", "post", "400")

      const unknownProfileRes = await app.request("/pty", {
        method: "POST",
        headers,
        body: JSON.stringify({ profileID: "nonexistent-profile-bk03" }),
      })
      expect(unknownProfileRes.status).toBe(400)
      const unknownProfileBody = await unknownProfileRes.json()
      expect(unknownProfileBody).toMatchObject({ name: "TerminalProfileConfigError" })
      expect(validatePty400(unknownProfileBody)).toBe(true)

      const badPtySizeRes = await app.request("/pty", {
        method: "POST",
        headers,
        body: JSON.stringify({ profileID: "powershell", size: { rows: 0, cols: 80 } }),
      })
      expect(badPtySizeRes.status).toBe(400)
      const badPtySizeBody = await badPtySizeRes.json()
      expect(validatePty400(badPtySizeBody)).toBe(true)

      // BK-04: GET /gateway/stats 400 validates invalid limit query parameters.
      const validateGatewayStats400 = compileResponseValidator(openapi, "/gateway/stats", "get", "400")

      for (const query of ["limit=0", "limit=501", "limit=not-a-number"]) {
        const statsBadRes = await app.request(`/gateway/stats?${query}`, { headers })
        expect(statsBadRes.status, `GET /gateway/stats?${query}`).toBe(400)
        const statsBadBody = await statsBadRes.json()
        expect(validateGatewayStats400(statsBadBody), `OpenAPI 400 validation for ${query}`).toBe(true)
      }
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  })

  test("BK-05: `opencorvus agent list` matches PrimaryAssistantRegistry offline without starting a session", async () => {
    await using tmp = await tmpdir({ git: true })
    const baseEnv = currentTestChildEnvironment()
    const isolatedHome = mkdtempSync(path.join(baseEnv.OPENCORVUS_TEST_PROCESS_ROOT!, "bk05-agent-cli-"))
    try {
      const expected = await Instance.provide({
        directory: tmp.path,
        fn: () => PrimaryAssistantRegistry.list(),
      })
      const entry = path.resolve(import.meta.dir, "../src/index.ts")
      const runCli = (args: string[]) =>
        Bun.spawnSync([process.execPath, "--no-env-file", entry, ...args], {
          cwd: tmp.path,
          env: {
            ...baseEnv,
            OPENCORVUS_HOME: isolatedHome,
            OPENCORVUS_LANG: "en-US",
          },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          timeout: 30_000,
        })

      const jsonRun = runCli(["agent", "list", "--json", "--dir", tmp.path])
      expect(jsonRun.exitCode, jsonRun.stderr.toString()).toBe(0)
      const parsed = JSON.parse(jsonRun.stdout.toString()) as Array<{ name: string; hidden?: boolean }>
      expect(parsed.map((item) => item.name)).toEqual(expected.map((item) => item.name))
      expect(parsed.find((item) => item.name === "coding")?.hidden).toBeUndefined()

      const textRun = runCli(["agent", "list", "--dir", tmp.path])
      expect(textRun.exitCode, textRun.stderr.toString()).toBe(0)
      const textOut = textRun.stdout.toString()
      expect(textOut).toContain("coding (default)")
      expect(textOut).toContain("mission (hidden)")

      // Verify zero sessions were created in the workspace database by listing agents.
      const checkSessions = Bun.spawnSync(
        [
          process.execPath,
          "--no-env-file",
          "--eval",
          `
          const { Global } = await import("./src/global")
          const { Database } = await import("./src/storage/db")
          const { SessionTable } = await import("./src/session/session.sql")
          await Global.bootstrap()
          const rows = Database.use((db) => db.select({ id: SessionTable.id }).from(SessionTable).all())
          console.log(JSON.stringify(rows.length))
        `,
        ],
        {
          cwd: path.resolve(import.meta.dir, ".."),
          env: { ...baseEnv, OPENCORVUS_HOME: isolatedHome },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          timeout: 30_000,
        },
      )
      expect(checkSessions.exitCode, checkSessions.stderr.toString()).toBe(0)
      expect(JSON.parse(checkSessions.stdout.toString())).toBe(0)
    } finally {
      rmSync(isolatedHome, { recursive: true, force: true })
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  }, 60_000)
})
