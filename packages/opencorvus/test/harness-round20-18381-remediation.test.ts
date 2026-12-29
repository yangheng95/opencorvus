import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Database as SqliteDatabase } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { RequestError } from "@agentclientprotocol/sdk"
import { assertAcpMutableSession } from "@/acp/session"
import { PluginInitializationUnavailableError } from "@/config/candidate-error"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { Identifier } from "@/id/id"
import { deleteProject } from "@/project/delete"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { recordProviderActivityEvent } from "@/session/provider-activity-facts"
import { Database, eq } from "@/storage/db"
import { UsageLedger } from "@/usage"
import { ProviderUnmeasuredAttemptTable } from "@/usage/usage.sql"

const cleanupDirs: string[] = []
const cleanupProjects: Array<typeof Instance.project> = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

function runGit(cwd: string, args: string[]) {
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "OpenCorvus Test",
      GIT_AUTHOR_EMAIL: "test@opencorvus.local",
      GIT_COMMITTER_NAME: "OpenCorvus Test",
      GIT_COMMITTER_EMAIL: "test@opencorvus.local",
    },
  })
}

function decodeChunkedBody(rawBody: Buffer): { decoded: Buffer; hasTerminalZeroChunk: boolean } {
  let offset = 0
  const chunks: Buffer[] = []
  while (offset < rawBody.length) {
    const lineEnd = rawBody.indexOf("\r\n", offset)
    if (lineEnd < 0) return { decoded: Buffer.concat(chunks), hasTerminalZeroChunk: false }
    const sizeText = rawBody.subarray(offset, lineEnd).toString("ascii").split(";")[0]!.trim()
    const size = Number.parseInt(sizeText, 16)
    if (!Number.isFinite(size) || size < 0) {
      return { decoded: Buffer.concat(chunks), hasTerminalZeroChunk: false }
    }
    offset = lineEnd + 2
    if (size === 0) {
      const hasTrailerEnd = rawBody.subarray(offset, offset + 2).toString("ascii") === "\r\n"
      return { decoded: Buffer.concat(chunks), hasTerminalZeroChunk: hasTrailerEnd }
    }
    if (offset + size + 2 > rawBody.length) {
      return { decoded: Buffer.concat(chunks), hasTerminalZeroChunk: false }
    }
    chunks.push(rawBody.subarray(offset, offset + size))
    offset += size + 2
  }
  return { decoded: Buffer.concat(chunks), hasTerminalZeroChunk: false }
}

function openRawSseSocket(port: number, requestPath: string, acceptEncoding: "identity" | "gzip") {
  const ready = Promise.withResolvers<{ headersText: string }>()
  const closed = Promise.withResolvers<Buffer>()
  const chunks: Buffer[] = []
  let headerEnd = -1
  let signaledReady = false

  const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
    socket.write(
      `GET ${requestPath} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Accept: text/event-stream\r\n` +
        `Accept-Encoding: ${acceptEncoding}\r\n` +
        `Connection: keep-alive\r\n\r\n`,
    )
  })

  socket.on("data", (buf) => {
    chunks.push(buf)
    const combined = Buffer.concat(chunks)
    if (headerEnd < 0) {
      headerEnd = combined.indexOf("\r\n\r\n")
    }
    if (!signaledReady && headerEnd >= 0 && combined.length > headerEnd + 4) {
      signaledReady = true
      ready.resolve({ headersText: combined.subarray(0, headerEnd).toString("latin1") })
    }
  })

  socket.on("end", () => {
    closed.resolve(Buffer.concat(chunks))
  })
  socket.on("error", (err) => {
    if (!signaledReady) ready.reject(err)
    closed.reject(err)
  })

  return {
    socket,
    ready: ready.promise,
    closed: closed.promise,
  }
}

afterEach(async () => {
  while (cleanupProjects.length > 0) {
    const project = cleanupProjects.pop()!
    await deleteProject(project, { actor: "user", surface: "http", reason: "round20-test-cleanup" }).catch(() => {})
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Round 20 Astra Real-Machine Harness Remediation (EE-01..EE-03, EF-01..EF-02, EG-01..EG-03, EG-05)", () => {
  test("EE-01: deleting an owning project cleanly terminates both /session/:id/events and /session/:id/native-control-events streams", async () => {
    const dir = await makeTempDir("opencorvus-r20-ee01-")
    const server = Server.listen({ hostname: "127.0.0.1", port: 0, mdns: false })
    const abort = new AbortController()
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`
      const createRes = await fetch(`${baseUrl}/session?directory=${encodeURIComponent(dir)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "assistant", title: "EE-01 stream owner" }),
      })
      expect(createRes.status).toBe(200)
      const session = (await createRes.json()) as { id: string; projectID: string }

      const [eventsRes, nativeRes] = await Promise.all([
        fetch(`${baseUrl}/session/${session.id}/events?directory=${encodeURIComponent(dir)}`, {
          headers: { Accept: "text/event-stream", "Accept-Encoding": "identity" },
          signal: abort.signal,
        }),
        fetch(`${baseUrl}/session/${session.id}/native-control-events?directory=${encodeURIComponent(dir)}`, {
          headers: { Accept: "text/event-stream", "Accept-Encoding": "identity" },
          signal: abort.signal,
        }),
      ])
      expect(eventsRes.status).toBe(200)
      expect(nativeRes.status).toBe(200)

      const eventsReader = eventsRes.body!.getReader()
      const nativeReader = nativeRes.body!.getReader()
      const firstEvents = await eventsReader.read()
      const firstNative = await nativeReader.read()
      expect(firstEvents.done).toBe(false)
      expect(firstNative.done).toBe(false)

      const delRes = await fetch(
        `${baseUrl}/project/${encodeURIComponent(session.projectID)}?directory=${encodeURIComponent(dir)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ surface: "api", reason: "EE-01 project delete" }),
        },
      )
      expect(delRes.status).toBe(200)

      const drainToEof = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
        const deadline = Date.now() + 4_000
        while (Date.now() < deadline) {
          const result = await Promise.race([
            reader.read(),
            Bun.sleep(4_000).then(() => ({ done: false, value: undefined, timedOut: true as const })),
          ])
          if ("timedOut" in result && result.timedOut) return "timeout" as const
          if (result.done) return "eof" as const
        }
        return "timeout" as const
      }

      const [eventsEnd, nativeEnd] = await Promise.all([drainToEof(eventsReader), drainToEof(nativeReader)])
      expect(eventsEnd).toBe("eof")
      expect(nativeEnd).toBe("eof")
    } finally {
      abort.abort()
      await server.stop(true)
    }
  }, { timeout: 25_000 })

  test("EE-02: graceful server shutdown flushes RFC 9112 0\\r\\n\\r\\n chunk terminators and valid gzip trailers on active /global/event SSE streams", async () => {
    const server = Server.listen({ hostname: "127.0.0.1", port: 0, mdns: false })
    const port = server.port!
    let identitySock: ReturnType<typeof openRawSseSocket> | undefined
    let gzipSock: ReturnType<typeof openRawSseSocket> | undefined
    try {
      identitySock = openRawSseSocket(port, "/global/event", "identity")
      gzipSock = openRawSseSocket(port, "/global/event", "gzip")

      const [idHead, gzHead] = await Promise.all([identitySock.ready, gzipSock.ready])
      expect(idHead.headersText).toContain("HTTP/1.1 200")
      expect(idHead.headersText.toLowerCase()).toContain("transfer-encoding: chunked")
      expect(gzHead.headersText).toContain("HTTP/1.1 200")
      expect(gzHead.headersText.toLowerCase()).toContain("content-encoding: gzip")
      expect(gzHead.headersText.toLowerCase()).toContain("transfer-encoding: chunked")

      await server.stop(true)

      const [idRaw, gzRaw] = await Promise.all([identitySock.closed, gzipSock.closed])

      const idBody = idRaw.subarray(idRaw.indexOf("\r\n\r\n") + 4)
      const idChunked = decodeChunkedBody(idBody)
      expect(idChunked.hasTerminalZeroChunk).toBe(true)
      expect(idChunked.decoded.toString("utf8")).toContain("server.connected")

      const gzBody = gzRaw.subarray(gzRaw.indexOf("\r\n\r\n") + 4)
      const gzChunked = decodeChunkedBody(gzBody)
      expect(gzChunked.hasTerminalZeroChunk).toBe(true)
      const inflated = zlib.gunzipSync(gzChunked.decoded).toString("utf8")
      expect(inflated).toContain("server.connected")
    } finally {
      identitySock?.socket.destroy()
      gzipSock?.socket.destroy()
      await server.stop(true).catch(() => {})
    }
  }, { timeout: 25_000 })

  test("EE-03: transient plugin hook timeout throws PluginInitializationUnavailableError (503) and is published on OpenAPI project routes", async () => {
    const spy = spyOn(Provider, "validationCatalog").mockResolvedValue({
      providers: {},
      issues: [
        {
          phase: "plugin.catalog",
          code: "PLUGIN_HOOK_TIMEOUT",
          message: "Plugin catalog hook timed out after 5000ms",
        },
      ],
    } as Awaited<ReturnType<typeof Provider.validationCatalog>>)

    try {
      let caught: unknown
      try {
        await validateConfigModelReferences({ plugin: ["slow-local-plugin"] }, "config", "project")
      } catch (error) {
        caught = error
      }
      expect(PluginInitializationUnavailableError.isInstance(caught)).toBe(true)
      if (PluginInitializationUnavailableError.isInstance(caught)) {
        expect(caught.data.code).toBe("PLUGIN_HOOK_TIMEOUT")
        expect(caught.data.message).toContain("timed out")
      }
    } finally {
      spy.mockRestore()
    }

    const spec = (await Server.openapi()) as {
      components?: { schemas?: Record<string, unknown> }
      paths?: Record<string, Record<string, { responses?: Record<string, unknown> }>>
    }
    expect(spec.components?.schemas?.PluginInitializationUnavailableError).toBeDefined()
    const projectCurrent503 = spec.paths?.["/project/current"]?.get?.responses?.["503"]
    expect(JSON.stringify(projectCurrent503)).toContain("PluginInitializationUnavailableError")
    const sessionList503 = spec.paths?.["/session"]?.get?.responses?.["503"]
    expect(JSON.stringify(sessionList503)).toContain("PluginInitializationUnavailableError")
  }, { timeout: 25_000 })

  test("EF-01: creating work in newly added linked Git worktrees persists sandboxes immediately and survives cold cache disposal", async () => {
    const root = await makeTempDir("opencorvus-r20-ef01-")
    const alpha = path.join(root, "alpha")
    const linked1 = path.join(root, "linked-1")
    const linked2 = path.join(root, "linked-2")
    await fs.mkdir(alpha, { recursive: true })
    runGit(alpha, ["init", "-b", "main"])
    await fs.writeFile(path.join(alpha, "README.md"), "# alpha\n", "utf8")
    runGit(alpha, ["add", "README.md"])
    runGit(alpha, ["commit", "-m", "initial"])
    runGit(alpha, ["worktree", "add", "-b", "side-1", linked1])
    runGit(alpha, ["worktree", "add", "-b", "side-2", linked2])

    // 1. Register alpha first
    const alphaSessionRes = await Server.App().request(
      `http://localhost/session?directory=${encodeURIComponent(alpha)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "assistant", title: "EF-01 Alpha" }),
      },
    )
    expect(alphaSessionRes.status).toBe(200)
    const alphaProject = await Instance.provide({ directory: alpha, fn: () => Instance.project })
    cleanupProjects.push(alphaProject)

    // 2. Create session in newly linked worktree 1 -> immediate export + current + delete must all return 200
    const linked1Create = await Server.App().request(
      `http://localhost/session?directory=${encodeURIComponent(linked1)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "assistant", title: "EF-01 Linked 1" }),
      },
    )
    if (linked1Create.status !== 200) {
      throw new Error(`EF-01 linked1Create returned ${linked1Create.status}: ${await linked1Create.text()}`)
    }
    expect(linked1Create.status).toBe(200)
    const session1 = (await linked1Create.json()) as { id: string }

    const currentRes = await Server.App().request(
      `http://localhost/project/current?directory=${encodeURIComponent(linked1)}`,
    )
    expect(currentRes.status).toBe(200)
    const currentProject = (await currentRes.json()) as { id: string; sandboxes: string[] }
    expect(currentProject.id).toBe(alphaProject.id)
    expect(currentProject.sandboxes.map((s) => path.resolve(s).toLowerCase())).toContain(
      path.resolve(linked1).toLowerCase(),
    )

    const export1 = await Server.App().request(
      `http://localhost/export/session/${session1.id}?directory=${encodeURIComponent(linked1)}`,
    )
    expect(export1.status).toBe(200)

    const delete1 = await Server.App().request(
      `http://localhost/session/${session1.id}?directory=${encodeURIComponent(linked1)}`,
      { method: "DELETE" },
    )
    expect(delete1.status).toBe(200)

    // 3. Create session in linked worktree 2, dispose all in-memory instances, verify durable persisted access
    const linked2Create = await Server.App().request(
      `http://localhost/session?directory=${encodeURIComponent(linked2)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "assistant", title: "EF-01 Linked 2" }),
      },
    )
    expect(linked2Create.status).toBe(200)
    const session2 = (await linked2Create.json()) as { id: string }

    await Instance.disposeAll()

    const export2AfterReload = await Server.App().request(
      `http://localhost/export/session/${session2.id}?directory=${encodeURIComponent(linked2)}`,
    )
    expect(export2AfterReload.status).toBe(200)
  }, { timeout: 90_000 })

  test("EF-02: normally completed unmetered provider streams record 0 interrupted failures while genuinely failed retries remain recorded", async () => {
    const dir = await makeTempDir("opencorvus-r20-ef02-")
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        cleanupProjects.push(Instance.project)
        const session = await Session.create({ kind: "assistant", title: "EF-02 Unmetered Accounting" })
        const now = Date.now()
        const createAssistant = async () => {
          const msgID = Identifier.ascending("message")
          await Session.updateMessage({
            id: msgID,
            sessionID: session.id,
            role: "assistant",
            author: "assistant",
            parentID: Identifier.ascending("message"),
            modelID: "scribe",
            providerID: "ef",
            mode: "code",
            agent: "code",
            path: { cwd: dir, root: dir },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
            time: { created: now },
          })
          return msgID
        }

        const rowsFor = (activityID: string) =>
          Database.use((db) =>
            db
              .select()
              .from(ProviderUnmeasuredAttemptTable)
              .where(eq(ProviderUnmeasuredAttemptTable.session_id, session.id))
              .all()
              .filter((r) => r.request_id === activityID || r.request_id.startsWith(`${activityID}#`)),
          )

        // Case A: 1-attempt successful unmetered stream (`outcome: "done"`, 0 usage receipts) -> 0 failed rows
        const msgA = await createAssistant()
        const actA = Identifier.ascending("activity")
        recordProviderActivityEvent(msgA, { type: "started", id: actA, sessionID: session.id, ts: now })
        recordProviderActivityEvent(msgA, {
          type: "terminal",
          id: actA,
          sessionID: session.id,
          ts: now + 5,
          outcome: "done",
          attempts: 1,
        })
        expect(rowsFor(actA).length).toBe(0)

        // Case B: 4-attempt stream where 3 retries failed and 4th succeeded with usage receipt -> 3 failed rows
        const msgB = await createAssistant()
        const actB = Identifier.ascending("activity")
        recordProviderActivityEvent(msgB, { type: "started", id: actB, sessionID: session.id, ts: now + 10 })
        UsageLedger.record({
          providerID: "ef",
          modelID: "scribe",
          purpose: "session",
          tokens: { input: 137, output: 23, reasoning: 0, cache: { read: 0, write: 0 }, total: 160 },
          costUSD: 0,
          billing: { status: "unpriced" },
          sessionID: session.id,
          providerActivityID: actB,
          stepOrdinal: 0,
        })
        recordProviderActivityEvent(msgB, {
          type: "terminal",
          id: actB,
          sessionID: session.id,
          ts: now + 15,
          outcome: "done",
          attempts: 4,
        })
        const rowsB = rowsFor(actB)
        expect(rowsB.length).toBe(3)
        expect(rowsB.every((r) => r.outcome === "failed")).toBe(true)

        // Case C: 4-attempt stream where 3 retries failed and 4th succeeded WITHOUT usage receipt -> 3 failed rows (not 4)
        const msgC = await createAssistant()
        const actC = Identifier.ascending("activity")
        recordProviderActivityEvent(msgC, { type: "started", id: actC, sessionID: session.id, ts: now + 20 })
        recordProviderActivityEvent(msgC, {
          type: "terminal",
          id: actC,
          sessionID: session.id,
          ts: now + 25,
          outcome: "done",
          attempts: 4,
        })
        const rowsC = rowsFor(actC)
        expect(rowsC.length).toBe(3)
        expect(rowsC.every((r) => r.outcome === "failed")).toBe(true)

        // Case D: 1-attempt failed stream -> 1 failed row
        const msgD = await createAssistant()
        const actD = Identifier.ascending("activity")
        recordProviderActivityEvent(msgD, { type: "started", id: actD, sessionID: session.id, ts: now + 30 })
        recordProviderActivityEvent(msgD, {
          type: "terminal",
          id: actD,
          sessionID: session.id,
          ts: now + 35,
          outcome: "failed",
          attempts: 1,
        })
        const rowsD = rowsFor(actD)
        expect(rowsD.length).toBe(1)
        expect(rowsD[0]!.outcome).toBe("failed")
      },
    })
  }, { timeout: 20_000 })

  test("EG-01: global automations reject lone UTF-16 surrogates with HTTP 400 and replay valid supplementary Unicode idempotently", async () => {
    const app = Server.App()
    const recurrence = "DTSTART:20321229T000000Z\nRRULE:FREQ=DAILY"

    const badPrompt = await app.request("http://localhost/global/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "EG-01 Bad Prompt",
        target: { scope: "global" },
        prompt: "bad-\ud800-prompt",
        recurrence,
        requestID: `eg01-bad-prompt-${Date.now()}`,
      }),
    })
    expect(badPrompt.status).toBe(400)

    const badRequestId = await app.request("http://localhost/global/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "EG-01 Bad ReqID",
        target: { scope: "global" },
        prompt: "ok",
        recurrence,
        requestID: `eg01-bad-\ud800`,
      }),
    })
    expect(badRequestId.status).toBe(400)

    const createReqID = `eg01-valid-${Date.now()}`
    const createPayload = JSON.stringify({
      name: "EG-01 🦉 Schedule",
      target: { scope: "global" },
      prompt: "Check owl 🦉 status",
      recurrence,
      requestID: createReqID,
    })
    const created1 = await app.request("http://localhost/global/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: createPayload,
    })
    expect(created1.status).toBe(201)
    const body1 = (await created1.json()) as { id: string; revisionId: string }

    const created2 = await app.request("http://localhost/global/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: createPayload,
    })
    expect(created2.status).toBe(201)
    const body2 = (await created2.json()) as { id: string; revisionId: string }
    expect(body2.id).toBe(body1.id)
    expect(body2.revisionId).toBe(body1.revisionId)

    const badPatch = await app.request(`http://localhost/global/automations/${body1.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedRevisionId: body1.revisionId,
        prompt: "probe-\ud800",
        requestID: `eg01-bad-patch-${Date.now()}`,
      }),
    })
    expect(badPatch.status).toBe(400)

    const patchPayload = JSON.stringify({
      expectedRevisionId: body1.revisionId,
      prompt: "Updated fox 🦊 check",
      requestID: `eg01-valid-patch-${Date.now()}`,
    })
    const patched1 = await app.request(`http://localhost/global/automations/${body1.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: patchPayload,
    })
    expect(patched1.status).toBe(200)
    const patchBody1 = (await patched1.json()) as { revisionId: string; prompt: string }
    expect(patchBody1.prompt).toBe("Updated fox 🦊 check")

    const patched2 = await app.request(`http://localhost/global/automations/${body1.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: patchPayload,
    })
    expect(patched2.status).toBe(200)
    const patchBody2 = (await patched2.json()) as { revisionId: string }
    expect(patchBody2.revisionId).toBe(patchBody1.revisionId)

    await app.request(`http://localhost/global/automations/${body1.id}`, { method: "DELETE" })
  }, { timeout: 20_000 })

  test("EG-02: failed local CLI exec/run preflight exits 1 and registers 0 ghost projects in SQLite", async () => {
    const root = await makeTempDir("opencorvus-r20-eg02-")
    const home = path.join(root, "home")
    const dirModel = path.join(root, "ghost-model")
    const dirFile = path.join(root, "ghost-file")
    const missingFile = path.join(root, "does-not-exist.txt")
    await fs.mkdir(home, { recursive: true })
    await fs.mkdir(dirModel, { recursive: true })
    await fs.mkdir(dirFile, { recursive: true })

    const pkgDir = path.resolve(import.meta.dir, "..")
    const env = {
      ...process.env,
      OPENCORVUS_HOME: home,
      OPENCORVUS_DISABLE_EXTERNAL_SKILLS: "1",
    }

    const runCli = async (args: string[]) => {
      const proc = Bun.spawn(["bun", "run", "--conditions=source", "src/index.ts", ...args], {
        cwd: pkgDir,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      })
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      return { exitCode, stdout, stderr }
    }

    const proc1 = await runCli(["exec", "--format", "json", "--model", "ghost/no", "eg02", "--dir", dirModel])
    expect(proc1.exitCode).toBe(1)

    const proc2 = await runCli(["run", "--format", "json", "--file", missingFile, "eg02", "--dir", dirFile])
    expect(proc2.exitCode).toBe(1)

    const dbPath = path.join(home, "data", "opencorvus.db")
    const dbExists = await fs
      .access(dbPath)
      .then(() => true)
      .catch(() => false)
    if (dbExists) {
      const db = new SqliteDatabase(dbPath, { readonly: true })
      try {
        const count = db.query<{ c: number }, []>("SELECT count(*) AS c FROM project").get()?.c ?? 0
        expect(count).toBe(0)
      } finally {
        db.close()
      }
    } else {
      expect(dbExists).toBe(false)
    }
  }, { timeout: 90_000 })

  test("EG-03: /skill/import-file rejects lone UTF-16 surrogates with HTTP 400 and persists valid supplementary Unicode UTF-8 bytes verbatim", async () => {
    const dir = await makeTempDir("opencorvus-r20-eg03-")
    const app = Server.App()
    const query = `directory=${encodeURIComponent(dir)}`

    const badStandalone = await app.request(`http://localhost/skill/import-file?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "SKILL.md",
        content: "---\nname: eg03-bad\ndescription: bad\n---\n\nHello \ud800\n",
      }),
    })
    expect(badStandalone.status).toBe(400)

    const badBundle = await app.request(`http://localhost/skill/import-file?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        files: [
          {
            path: "SKILL.md",
            content: "---\nname: eg03-bad-bundle\ndescription: bad\n---\n\nBundle \udc00\n",
          },
        ],
      }),
    })
    expect(badBundle.status).toBe(400)

    const validRes = await app.request(`http://localhost/skill/import-file?${query}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "SKILL.md",
        content: "---\nname: eg03-owl\ndescription: owl\n---\n\nHello 🦉\n",
      }),
    })
    expect(validRes.status).toBe(200)
    const imported = (await validRes.json()) as { source: string }
    const bytes = await fs.readFile(imported.source)
    expect(bytes.includes(Buffer.from([0xf0, 0x9f, 0xa6, 0x89]))).toBe(true)
    expect(bytes.toString("utf8")).toContain("Hello 🦉\n")
  }, { timeout: 20_000 })

  test("EG-05: ACP archived-session mutation guards report the actual set_mode and set_config_option operation names", () => {
    const archivedSession = {
      id: "ses_r20_eg05_archived",
      kind: "assistant",
      time: { archived: Date.now() },
    }

    for (const op of ["session.set_mode", "session.set_config_option"] as const) {
      let caught: unknown
      try {
        assertAcpMutableSession(archivedSession, op)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(RequestError)
      const err = caught as RequestError
      expect(err.code).toBe(-32602)
      expect(err.data).toMatchObject({
        name: "ArchivedSessionMutationError",
        sessionId: archivedSession.id,
        operation: op,
      })
    }
  })
})
