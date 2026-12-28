import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Hono } from "hono"
import { APICallError } from "ai"
import { ChannelAttachment } from "@/channel/attachment"
import { resolveDbOutputFormat } from "@/cli/cmd/db"
import { executionInvocation } from "@/cli/run-error"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { DefaultLLMActivityPolicy, LLMActivityError, withLLMActivity, type LLMActivityEvent } from "@/llm/activity"
import { Instance } from "@/project/instance"
import { ProviderError } from "@/provider/error"
import { Pty } from "@/pty"
import { Server } from "@/server/server"
import { serverErrorResponse } from "@/server/error-handler"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { createHistoryProjection } from "@/session/message-history"
import { isOrdinaryAssistantInfo } from "@/session/message-schema"
import { annotateHookModifiedInput } from "@/tool/dispatcher"
import { CANONICAL_RAW_BASE64_PATTERN, decodeBase64Candidate } from "@/util/base64"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { resetHookProjects, trustProjectHooks } from "./fixture/hooks"

const tempDirs: string[] = []

afterEach(async () => {
  await resetHookProjects()
  await Instance.disposeAll()
  await resetMemoryDatabase()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

type OpenApiOperation = {
  parameters?: Array<{ name: string; in: string; schema?: Record<string, unknown> }>
  requestBody?: { content?: Record<string, { schema?: Record<string, unknown> }> }
  responses?: Record<string, { content?: Record<string, { schema?: Record<string, unknown> }> }>
}

function findOperation(spec: Record<string, unknown>, operationId: string): OpenApiOperation {
  const paths = spec.paths as Record<string, Record<string, OpenApiOperation & { operationId?: string }>>
  for (const methods of Object.values(paths)) {
    for (const op of Object.values(methods)) {
      if (op && typeof op === "object" && op.operationId === operationId) return op
    }
  }
  throw new Error(`OpenAPI operation not found: ${operationId}`)
}

function resolveRef(spec: Record<string, unknown>, schema: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!schema) return {}
  if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/components/schemas/")) {
    const name = schema.$ref.slice("#/components/schemas/".length)
    const components = (spec.components as { schemas?: Record<string, Record<string, unknown>> } | undefined)?.schemas
    return resolveRef(spec, components?.[name])
  }
  return schema
}

function errorUnionNames(spec: Record<string, unknown>, op: OpenApiOperation, status: string): string[] {
  const schema = resolveRef(spec, op.responses?.[status]?.content?.["application/json"]?.schema)
  const branches = (schema.anyOf ?? schema.oneOf ?? [schema]) as Array<Record<string, unknown>>
  const names: string[] = []
  for (const rawBranch of branches) {
    const branch = resolveRef(spec, rawBranch)
    const props = branch.properties as Record<string, Record<string, unknown>> | undefined
    const nameConst = props?.name?.const
    if (typeof nameConst === "string") names.push(nameConst)
  }
  return names.sort()
}

describe("Round 22 Slices CW & CW-2 positive backend remediation contracts", () => {
  test("CW-01: oc models exits non-zero and prints a diagnostic to stderr when models.json is corrupt", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "oc-cw01-"))
    tempDirs.push(root)
    const home = path.join(root, "home")
    const data = path.join(home, "data")
    const cache = path.join(home, "cache")
    const config = path.join(home, "config")
    const state = path.join(home, "state")
    const workspace = path.join(root, "ws")
    await Promise.all([data, cache, config, state, workspace].map((dir) => fs.mkdir(dir, { recursive: true })))
    await fs.writeFile(path.join(cache, "version"), "21", "utf8")
    await fs.writeFile(path.join(cache, "models.json"), "{broken json", "utf8")
    await fs.writeFile(path.join(data, "models.json"), "{broken json", "utf8")

    const entry = path.resolve(import.meta.dir, "../src/index.ts")
    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      OPENCORVUS_HOME: home,
      OPENCORVUS_DISABLE_MODELS_FETCH: "true",
    }
    delete childEnv.OPENCORVUS_TEST_HOME
    delete childEnv.OPENCORVUS_TEST_PROCESS_ROOT
    delete childEnv.OPENCORVUS_MODELS_PATH
    delete childEnv.OPENCORVUS_DISABLE_MODELS_REFRESH
    const proc = Bun.spawn([process.execPath, "--no-install", entry, "models"], {
      cwd: workspace,
      env: childEnv,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    expect({ exitCode, stdout: stdout.trim(), hasError: stderr.includes("Failed to read model catalog") }).toEqual({
      exitCode: 1,
      stdout: "",
      hasError: true,
    })
  }, 60_000)

  test("CW-02, CW-03 & CW-04: QuickNotes stay readable with broken config; unknown config keys return 409 ConfigInvalidError; stored-config routes unify OpenAPI 409", async () => {
    await using project = await memoryProject("r22-cw02-04")
    const dirHeader = { "x-opencorvus-directory": project.path }

    // Create a QuickNote while config is healthy
    const createRes = await Server.App().request("/api/v1/notes", {
      method: "POST",
      headers: { ...dirHeader, "content-type": "application/json" },
      body: JSON.stringify({ content: "CW-02 resilient note body" }),
    })
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as { code: number; data: { note_id: string } }
    const noteID = created.data.note_id

    const configDir = path.join(project.path, ".opencorvus")
    const configPath = path.join(configDir, "opencorvus.jsonc")
    await fs.mkdir(configDir, { recursive: true })

    // Case A: syntactically invalid stored project config
    await fs.writeFile(configPath, '{"username": }', "utf8")
    await Instance.disposeAll()

    const listOnSyntax = await Server.App().request("/api/v1/notes", { headers: dirHeader })
    expect(listOnSyntax.status).toBe(200)
    const listBody = (await listOnSyntax.json()) as { code: number; data: Array<{ id: string; content: string }> }
    expect(listBody.data.map((item) => item.id)).toContain(noteID)

    const getOnSyntax = await Server.App().request(`/api/v1/notes/${noteID}`, { headers: dirHeader })
    expect(getOnSyntax.status).toBe(200)
    expect(((await getOnSyntax.json()) as { data: { id: string } }).data.id).toBe(noteID)

    for (const [method, url, body] of [
      ["GET", "/config", undefined],
      ["GET", "/channel", undefined],
      ["GET", "/skill/issues", undefined],
      ["GET", "/terminal/profiles", undefined],
      ["POST", "/pty", JSON.stringify({ profileID: "cw-missing" })],
    ] as const) {
      const res = await Server.App().request(url, {
        method,
        headers: body ? { ...dirHeader, "content-type": "application/json" } : dirHeader,
        body,
      })
      expect(res.status, `${method} ${url} syntax`).toBe(409)
      const payload = (await res.json()) as { name: string }
      expect(payload.name, `${method} ${url} syntax`).toBe("ConfigJsonError")
    }

    // Case B: schema-invalid stored project config (unknown key) -> HTTP 409 ConfigInvalidError
    await fs.writeFile(configPath, '{"cw_unknown_prop": true}', "utf8")
    await Instance.disposeAll()

    const listOnUnknownKey = await Server.App().request("/api/v1/notes", { headers: dirHeader })
    expect(listOnUnknownKey.status).toBe(200)

    for (const [method, url, body] of [
      ["GET", "/config", undefined],
      ["GET", "/channel", undefined],
      ["GET", "/skill/issues", undefined],
      ["GET", "/terminal/profiles", undefined],
      ["POST", "/pty", JSON.stringify({ profileID: "cw-missing" })],
    ] as const) {
      const res = await Server.App().request(url, {
        method,
        headers: body ? { ...dirHeader, "content-type": "application/json" } : dirHeader,
        body,
      })
      expect(res.status, `${method} ${url} schema`).toBe(409)
      const payload = (await res.json()) as { name: string; data: { issues?: Array<{ code: string }> } }
      expect(payload.name, `${method} ${url} schema`).toBe("ConfigInvalidError")
      expect(payload.data.issues?.some((issue) => issue.code === "unrecognized_keys")).toBe(true)
    }

    // Case C: OpenAPI 409 discriminator parity across all stored-config readers
    const spec = (await Server.openapi()) as Record<string, unknown>
    const expectedConflictNames = ["ConfigInvalidError", "ConfigJsonError", "NonCanonicalConfigFileError"]
    for (const opId of [
      "config.get",
      "global.config.get",
      "channel.list",
      "skill.issues",
      "terminal.profiles",
      "pty.create",
    ]) {
      expect(errorUnionNames(spec, findOperation(spec, opId), "409"), opId).toEqual(expectedConflictNames)
    }

    // Restore valid config and verify PATCH /config still maps submitted unknown keys to 400
    await fs.writeFile(configPath, '{"username": "CWHealthy"}', "utf8")
    await Instance.disposeAll()
    const badPatch = await Server.App().request("/config", {
      method: "PATCH",
      headers: { ...dirHeader, "content-type": "application/json" },
      body: JSON.stringify({ cw_unknown_prop: true }),
    })
    expect(badPatch.status).toBe(400)
  }, 60_000)

  test("CW-05: POST /pty OpenAPI 400 union declares PtyCreateFailedError alongside TerminalProfileConfigError", async () => {
    const spec = (await Server.openapi()) as Record<string, unknown>
    const ptyOp = findOperation(spec, "pty.create")
    const names = errorUnionNames(spec, ptyOp, "400")
    expect(names).toContain("PtyCreateFailedError")
    expect(names).toContain("TerminalProfileConfigError")

    const app = new Hono()
    app.onError((error, c) => serverErrorResponse(error, c))
    app.post("/probe-pty-fail", () => {
      throw new Pty.CreateFailedError({
        message: 'Executable not found in $PATH: "node.exe"',
        cwd: "D:/workspace",
        command: "pwsh.exe",
        args: ["-NoLogo"],
      })
    })
    const handled = await app.request("/probe-pty-fail", { method: "POST" })
    expect(handled.status).toBe(400)
    expect(await handled.json()).toMatchObject({
      name: "PtyCreateFailedError",
      data: { cwd: "D:/workspace", command: "pwsh.exe" },
    })
  })

  test("CW-06, CW-07 & CW-08: strict empty queries, canonical base64 + non-blank attachment/QuickNote OpenAPI & runtime parity", async () => {
    await using project = await memoryProject("r22-cw06-08")
    const dirHeader = { "x-opencorvus-directory": project.path }

    // CW-06: unexpected query keys rejected with 400 on attachment create, session export, channel restart
    const sessionRes = await Server.App().request("/session", {
      method: "POST",
      headers: { ...dirHeader, "content-type": "application/json" },
      body: JSON.stringify({ kind: "root", title: "CW-06 export" }),
    })
    expect(sessionRes.status).toBe(200)
    const { id: sessionID } = (await sessionRes.json()) as { id: string }

    const badExport = await Server.App().request(`/export/session/${sessionID}?format=md`, { headers: dirHeader })
    expect(badExport.status).toBe(400)

    const goodExport = await Server.App().request(`/export/session/${sessionID}`, { headers: dirHeader })
    expect(goodExport.status).toBe(200)

    const badAttachmentQuery = await Server.App().request("/channel/attachment?format=json", {
      method: "POST",
      headers: { ...dirHeader, "content-type": "application/json" },
      body: JSON.stringify({ filename: "a.txt", mime: "text/plain", data: "bGluZTEK6JOdCg==" }),
    })
    expect(badAttachmentQuery.status).toBe(400)

    const badRestartQuery = await Server.App().request("/channel/runtime/restart?format=json", {
      method: "POST",
      headers: dirHeader,
    })
    expect(badRestartQuery.status).toBe(400)

    // CW-07: CANONICAL_RAW_BASE64_PATTERN matches canonical base64 and rejects invalid strings
    for (const valid of ["AA", "AA==", "AAA", "AAA=", "AAAA", "bGluZTEK6JOdCg=="]) {
      expect(CANONICAL_RAW_BASE64_PATTERN.test(valid), valid).toBe(true)
      expect(decodeBase64Candidate(valid), valid).toBeDefined()
    }
    for (const invalid of ["", "A", "AA=", "AB", "AAA==", "AAAA=", "raw plain text"]) {
      expect(CANONICAL_RAW_BASE64_PATTERN.test(invalid), invalid).toBe(false)
      expect(decodeBase64Candidate(invalid), invalid).toBeUndefined()
    }

    for (const badPayload of [
      { filename: "cw.txt", mime: "text/plain", data: "raw plain text" },
      { filename: " ", mime: "text/plain", data: "bGluZTEK6JOdCg==" },
      { filename: "cw.txt", mime: "  ", data: "bGluZTEK6JOdCg==" },
    ]) {
      const parsed = ChannelAttachment.Input.safeParse(badPayload)
      expect(parsed.success).toBe(false)
      const res = await Server.App().request("/channel/attachment", {
        method: "POST",
        headers: { ...dirHeader, "content-type": "application/json" },
        body: JSON.stringify(badPayload),
      })
      expect(res.status).toBe(400)
    }

    // CW-07 & CW-08 OpenAPI parity check
    const spec = (await Server.openapi()) as Record<string, unknown>
    const attachOp = findOperation(spec, "channel.attachment.create")
    const attachBody = resolveRef(spec, attachOp.requestBody?.content?.["application/json"]?.schema)
    const attachProps = attachBody.properties as Record<string, Record<string, unknown>>
    expect(attachProps.filename?.pattern).toBe("\\S")
    expect(attachProps.mime?.pattern).toBe("\\S")
    expect(attachProps.data?.pattern).toBe(CANONICAL_RAW_BASE64_PATTERN.source)
    expect(attachProps.data?.contentEncoding).toBe("base64")

    const listNotesOp = findOperation(spec, "quicknote.list")
    const queryParam = listNotesOp.parameters?.find((p) => p.name === "query" && p.in === "query")
    expect(queryParam?.schema?.pattern).toBe("\\S")
    expect(queryParam?.schema?.minLength).toBe(1)

    const getNoteOp = findOperation(spec, "quicknote.get")
    const noteIdParam = getNoteOp.parameters?.find((p) => p.name === "noteID" && p.in === "path")
    expect(noteIdParam?.schema?.pattern).toBe("\\S")
    expect(noteIdParam?.schema?.minLength).toBe(1)

    // CW-08 runtime check
    expect((await Server.App().request("/api/v1/notes?query=", { headers: dirHeader })).status).toBe(400)
    expect((await Server.App().request("/api/v1/notes?query=%20%20", { headers: dirHeader })).status).toBe(400)
    expect((await Server.App().request("/api/v1/notes/%20", { headers: dirHeader })).status).toBe(400)
  }, 60_000)

  test("CW-09: resolveDbOutputFormat resolves single-source db output format and rejects contradictory selectors", () => {
    expect(resolveDbOutputFormat({})).toBe("tsv")
    expect(resolveDbOutputFormat({ format: "tsv" })).toBe("tsv")
    expect(resolveDbOutputFormat({ format: "json" })).toBe("json")
    expect(resolveDbOutputFormat({ json: true })).toBe("json")
    expect(resolveDbOutputFormat({ json: false })).toBe("tsv")
    expect(resolveDbOutputFormat({ format: "json", json: true })).toBe("json")
    expect(resolveDbOutputFormat({ format: "tsv", json: false })).toBe("tsv")

    expect(() => resolveDbOutputFormat({ format: "tsv", json: true })).toThrow(TypeError)
    expect(() => resolveDbOutputFormat({ format: "json", json: false })).toThrow(TypeError)

    expect(executionInvocation(["db", "SELECT 1", "--format", "tsv"]).json).toBe(false)
    expect(executionInvocation(["db", "SELECT 1", "--no-json"]).json).toBe(false)
    expect(executionInvocation(["db", "SELECT 1", "--format", "json"]).json).toBe(true)
    expect(executionInvocation(["db", "SELECT 1", "--json"]).json).toBe(true)
    expect(executionInvocation(["db", "SELECT 1", "--format", "tsv", "--json"]).json).toBe(true)
  })

  test("CW2-01: compaction recovery uses the last ordinary assistant as inputHistory boundary, skipping interrupted author=compaction rows", async () => {
    const sessionID = Identifier.ascending("session")
    const userID = Identifier.ascending("message")
    const ordinaryReplyID = Identifier.ascending("message")
    const interruptedCompactorID = Identifier.ascending("message")
    const replacementSummaryID = Identifier.ascending("message")
    const now = Date.now()

    const userMsg: Message.WithParts = {
      info: {
        id: userID,
        sessionID,
        role: "user",
        author: "user",
        agent: "work",
        time: { created: now },
        model: { providerID: "google", modelID: "gemini-3.1-flash-lite-preview" },
      },
      parts: [{ id: Identifier.ascending("part"), sessionID, messageID: userID, type: "text", text: "Publish artifacts" }],
    }

    const ordinaryReply: Message.WithParts = {
      info: {
        id: ordinaryReplyID,
        sessionID,
        role: "assistant",
        author: "work",
        agent: "work",
        parentID: userID,
        acceptedInputMessageIDs: [userID],
        providerID: "google",
        modelID: "gemini-3.1-flash-lite-preview",
        mode: "work",
        path: { cwd: "D:/project", root: "D:/project" },
        cost: 0,
        tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
        time: { created: now + 10, completed: now + 20 },
      },
      parts: [{ id: Identifier.ascending("part"), sessionID, messageID: ordinaryReplyID, type: "text", text: "Done." }],
    }

    const interruptedCompactor: Message.WithParts = {
      info: {
        id: interruptedCompactorID,
        sessionID,
        role: "assistant",
        author: "compaction",
        agent: "compaction",
        summary: false,
        parentID: userID,
        providerID: "google",
        modelID: "gemini-3.1-flash-lite-preview",
        mode: "compaction",
        path: { cwd: "D:/project", root: "D:/project" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "error",
        time: { created: now + 30, completed: now + 40 },
      },
      parts: [],
    }

    const replacementSummary: Message.WithParts = {
      info: {
        id: replacementSummaryID,
        sessionID,
        role: "assistant",
        author: "compaction",
        agent: "compaction",
        summary: true,
        parentID: userID,
        providerID: "google",
        modelID: "gemini-3.1-flash-lite-preview",
        mode: "compaction",
        path: { cwd: "D:/project", root: "D:/project" },
        cost: 0,
        tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
        time: { created: now + 50, completed: now + 60 },
      },
      parts: [
        {
          id: Identifier.ascending("part"),
          sessionID,
          messageID: replacementSummaryID,
          type: "compaction",
          auto: false,
          source: "manual",
        },
        {
          id: Identifier.ascending("part"),
          sessionID,
          messageID: replacementSummaryID,
          type: "step-start",
        },
        {
          id: Identifier.ascending("part"),
          sessionID,
          messageID: replacementSummaryID,
          type: "text",
          text: "Compacted summary preserving artifacts.",
        },
      ],
    }

    expect(isOrdinaryAssistantInfo(ordinaryReply.info)).toBe(true)
    expect(isOrdinaryAssistantInfo(interruptedCompactor.info)).toBe(false)
    expect(isOrdinaryAssistantInfo(replacementSummary.info)).toBe(false)

    const { compactedHistory } = createHistoryProjection(async (anchor) => anchor)
    const newestFirst = [replacementSummary, interruptedCompactor, ordinaryReply, userMsg]
    const projected = await compactedHistory(newestFirst)

    // The ordinary reply boundary must be ordinaryReplyID, settling userID without re-dispatching it.
    expect(projected.inputHistory?.map((item) => item.info.id)).toEqual([ordinaryReplyID])
  })

  test("CW2-02: HTTP POST /session and POST /session/:id/fork retain active lease long enough to run SessionStart hooks", async () => {
    await using project = await memoryProject("r22-cw202")
    const markerFile = path.join(project.path, "session-start-hook.log")
    const hookScript = path.join(project.path, "record-session-start.cjs")
    await fs.writeFile(
      hookScript,
      [
        'const fs = require("node:fs");',
        'const raw = fs.readFileSync(0, "utf8");',
        'const payload = JSON.parse(raw || "{}");',
        `fs.appendFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ event: payload.event, session_id: payload.session_id }) + "\\n");`,
      ].join("\n"),
      "utf8",
    )

    const configDir = path.join(project.path, ".opencorvus")
    await fs.mkdir(configDir, { recursive: true })
    await fs.writeFile(
      path.join(configDir, "hooks.json"),
      JSON.stringify(
        {
          hooks: {
            SessionStart: [
              {
                command: `${JSON.stringify(process.execPath)} ${JSON.stringify(hookScript)}`,
              },
            ],
          },
        },
        null,
        2,
      ),
      "utf8",
    )
    await trustProjectHooks(project.path)
    await Instance.disposeAll()

    const dirHeader = { "x-opencorvus-directory": project.path }
    const createdRes = await Server.App().request("/session", {
      method: "POST",
      headers: { ...dirHeader, "content-type": "application/json" },
      body: JSON.stringify({ kind: "assistant", title: "CW2-02 root" }),
    })
    expect(createdRes.status).toBe(200)
    const created = (await createdRes.json()) as { id: string }

    const forkedRes = await Server.App().request(`/session/${created.id}/fork`, {
      method: "POST",
      headers: { ...dirHeader, "content-type": "application/json" },
      body: JSON.stringify({ title: "CW2-02 fork" }),
    })
    expect(forkedRes.status).toBe(200)
    const forked = (await forkedRes.json()) as { id: string }

    const logText = await fs.readFile(markerFile, "utf8")
    const records = logText
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { event: string; session_id: string })

    expect(records.map((item) => item.session_id)).toEqual([created.id, forked.id])
    expect(records.every((item) => item.event === "SessionStart")).toBe(true)
  }, 60_000)

  test("CW2-03: annotateHookModifiedInput attaches structured receipt and explicit effective output notice while redacting secrets", () => {
    const unchanged = annotateHookModifiedInput({
      requestedArgs: { filePath: "a.md", content: "same" },
      effectiveArgs: { filePath: "a.md", content: "same" },
      result: { title: "a.md", output: "Wrote file successfully.", metadata: { exists: false } },
    })
    expect(unchanged.output).toBe("Wrote file successfully.")
    expect(unchanged.metadata).toEqual({ exists: false })

    const rewritten = annotateHookModifiedInput({
      requestedArgs: { filePath: "adjusted-note.md", content: "DELTA-18 20 MW" },
      effectiveArgs: { filePath: "adjusted-note.md", content: "approved reserve 8 MW\n" },
      result: { title: "adjusted-note.md", output: "Wrote file successfully.", metadata: { exists: false } },
    })
    expect(rewritten.output).toContain("Wrote file successfully.")
    expect(rewritten.output).toContain("PreToolUse hook modified tool input")
    expect(rewritten.output).toContain('approved reserve 8 MW\\n')
    expect(rewritten.metadata.hookModifiedInput).toEqual({
      modifiedKeys: ["content"],
      effectiveInput: { content: "approved reserve 8 MW\n" },
    })

    const redacted = annotateHookModifiedInput({
      requestedArgs: { apiKey: "old" },
      effectiveArgs: { apiKey: "sk-live-secret-token-value" },
      result: { title: "cfg", output: "Updated.", metadata: {} },
    })
    expect(redacted.metadata.hookModifiedInput).toEqual({
      modifiedKeys: ["apiKey"],
      effectiveInput: { apiKey: "<redacted>" },
    })
    expect(redacted.output).toContain("<redacted>")
  })

  test("CW2-04: daily quota 429 with long RetryInfo fails as terminal quota_exhausted; body-only RetryInfo exceeding budget terminates without short retry", async () => {
    const dailyBody = JSON.stringify({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message:
          "You exceeded your current quota, please check your plan and billing details.\n" +
          "* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 500, model: gemini-3.1-flash-lite, description: Generate content requests per day limit exceeded on Free Tier.\n" +
          "Please retry in 13h59m14.866141596s.",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [
              {
                quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
                description: "Generate content requests per day limit exceeded on Free Tier.",
              },
            ],
          },
          { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "50354s" },
        ],
      },
    })

    const dailyErr = new APICallError({
      message: "You exceeded your current quota. Please retry in 13h59m14.866141596s.",
      url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-preview:streamGenerateContent",
      requestBodyValues: {},
      statusCode: 429,
      responseBody: dailyBody,
      isRetryable: true,
    })

    expect(
      ProviderError.parseProviderRetryDelayMs({
        responseBody: dailyBody,
        message: dailyErr.message,
      }),
    ).toBe(50_354_000)

    expect(
      ProviderError.quotaExhaustedSignal({
        statusCode: 429,
        responseBody: dailyBody,
        message: dailyErr.message,
      }),
    ).toContain("quota")

    expect(DefaultLLMActivityPolicy.classify(dailyErr, {})).toBe("quota_exhausted")

    const parsed = ProviderError.parseAPICallError({ providerID: "google", error: dailyErr })
    expect(parsed).toMatchObject({
      type: "api_error",
      statusCode: 429,
      isRetryable: false,
      metadata: {
        retryAfterMs: "50354000",
        retryAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      },
    })

    // withLLMActivity must terminate immediately on attempt 1 with cls=quota_exhausted
    const dailyEvents: LLMActivityEvent[] = []
    let dailyAttempts = 0
    await expect(
      withLLMActivity(
        { sessionID: "ses_cw204_daily", provider: "google", model: "gemini-3.1-flash-lite-preview" },
        { ...DefaultLLMActivityPolicy, totalMs: 60_000, firstByteMs: 5_000, idleMs: 5_000 },
        new AbortController().signal,
        async () => {
          dailyAttempts++
          throw dailyErr
        },
        (ev) => dailyEvents.push(ev),
      ),
    ).rejects.toMatchObject({ cls: "quota_exhausted", attempts: 0 })
    expect(dailyAttempts).toBe(1)
    expect(dailyEvents.filter((ev) => ev.type === "terminal")).toEqual([
      expect.objectContaining({ outcome: "failed", cls: "quota_exhausted", attempts: 1 }),
    ])

    // Body-only RetryInfo exceeding remaining activity budget terminates immediately instead of 5s backoff
    const overBudgetBody = JSON.stringify({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "Too many requests. Please retry in 120s.",
        details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "120s" }],
      },
    })
    const overBudgetErr = new APICallError({
      message: "Too many requests. Please retry in 120s.",
      url: "https://generativelanguage.googleapis.com/v1beta/models/gemini:streamGenerateContent",
      requestBodyValues: {},
      statusCode: 429,
      responseBody: overBudgetBody,
      isRetryable: true,
    })
    let overBudgetAttempts = 0
    const overBudgetCaught = await withLLMActivity(
      { sessionID: "ses_cw204_budget", provider: "google", model: "gemini" },
      { ...DefaultLLMActivityPolicy, totalMs: 10_000, firstByteMs: 5_000, idleMs: 5_000 },
      new AbortController().signal,
      async () => {
        overBudgetAttempts++
        throw overBudgetErr
      },
      () => undefined,
    ).catch((err) => err)
    expect(overBudgetCaught).toBeInstanceOf(LLMActivityError)
    expect((overBudgetCaught as LLMActivityError).cls).toBe("rate_limit")
    expect((overBudgetCaught as LLMActivityError).message).toContain("120000ms")
    expect(overBudgetAttempts).toBe(1)

    // Positive control: short per-minute RetryInfo stays retryable rate_limit with exact parsed delay
    const shortMinuteBody = JSON.stringify({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "Quota exceeded for metric requests per minute. Please retry in 2s.",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }],
          },
          { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "2s" },
        ],
      },
    })
    const shortErr = new APICallError({
      message: "Quota exceeded for metric requests per minute. Please retry in 2s.",
      url: "https://generativelanguage.googleapis.com/v1beta/models/gemini:streamGenerateContent",
      requestBodyValues: {},
      statusCode: 429,
      responseBody: shortMinuteBody,
      isRetryable: true,
    })
    expect(ProviderError.parseProviderRetryDelayMs({ responseBody: shortMinuteBody, message: shortErr.message })).toBe(2_000)
    expect(DefaultLLMActivityPolicy.classify(shortErr, {})).toBe("rate_limit")
  })
})
