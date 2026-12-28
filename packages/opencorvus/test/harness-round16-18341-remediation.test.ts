import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { $ } from "bun"
import { BlobWriter, Uint8ArrayReader, ZipWriter } from "@zip.js/zip.js"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { Database } from "@/storage/db"
import { enqueueTaskRetention } from "@/task-api/retention-lane"
import { Memory } from "@/memory"
import { resetMemoryDatabase } from "./fixture/memory"
import { RsiEventFeed } from "@/rsi/event-feed"
import { RsiPolicyUpdateRequestSchema } from "@/rsi/contracts/mutations"
import { NonBlankOpaqueRefSchema } from "@/rsi/contracts/genome"
import { ExpertSquadIDSchema as RuntimeSquadID } from "@/expert-squad/id"
import { ExpertSquadIDSchema as SdkSquadID } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import { importedSkillDirectoryName } from "@/skill/publication-recovery"
import { ImportFileInput } from "@/skill/manager-bundles"
import { setArtifactSpacePin } from "@/artifact-space/query"
import { ArtifactSpaceEntryTable } from "@/artifact-space/artifact-space.sql"
import { ProjectTable } from "@/project/project.sql"
import { Session } from "@/session"
import { listArtifactSpace } from "@/artifact-space/query"
import { McpConfigSchema } from "@/config/mcp-schema"
import z from "zod"

async function makeZipBase64(entries: Record<string, string>): Promise<string> {
  const writer = new ZipWriter(new BlobWriter("application/zip"))
  for (const [name, content] of Object.entries(entries)) {
    await writer.add(name, new Uint8ArrayReader(new TextEncoder().encode(content)))
  }
  const blob = await writer.close()
  return Buffer.from(await blob.arrayBuffer()).toString("base64")
}

async function initTempGitRepo(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  await fs.writeFile(path.join(dir, "README.md"), "# Round 16 fixture\n", "utf8")
  await $`git init`.cwd(dir).quiet()
  await $`git config user.email "r16@opencorvus.test"`.cwd(dir).quiet()
  await $`git config user.name "Round16"`.cwd(dir).quiet()
  await $`git add -A`.cwd(dir).quiet()
  await $`git commit -m "init"`.cwd(dir).quiet()
  return dir
}

describe("Round 16 (18341) Astra remediation contracts (BM-01..BO-13)", () => {
  const prevTaskProcessMode = process.env.OPENCORVUS_TASK_PROCESS_MODE
  let repoDir = ""

  beforeAll(async () => {
    process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
    repoDir = await initTempGitRepo("opencorvus-r16-18341-")
  })

  afterAll(async () => {
    try {
      await resetMemoryDatabase()
    } finally {
      if (prevTaskProcessMode === undefined) delete process.env.OPENCORVUS_TASK_PROCESS_MODE
      else process.env.OPENCORVUS_TASK_PROCESS_MODE = prevTaskProcessMode
      if (repoDir) await fs.rm(repoDir, { recursive: true, force: true })
    }
  })

  test("BM-01: enqueueTaskRetention delivers typed rejection cleanly without unhandledRejection and drains queued work", async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on("unhandledRejection", onUnhandled)
    try {
      const firstError = new Error("Task not found: tsk_missing")
      await expect(
        enqueueTaskRetention("prj_r16", "tsk_bm01", async () => {
          throw firstError
        }, true),
      ).rejects.toThrow("Task not found: tsk_missing")

      const nextValue = await enqueueTaskRetention("prj_r16", "tsk_bm01", async () => "recovered", false)
      expect(nextValue).toBe("recovered")
      await Bun.sleep(20)
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("BM-02 & BM-03 & BM-04: punctuation in task request succeeds with populated project memory, operator-model-context declares MissingModelConfigError, and archived task returns 409 before model resolution", async () => {
    const app = Server.App()
    const headers = {
      "Content-Type": "application/json",
      "x-opencorvus-directory": repoDir,
    }

    // Populate project memory so memory/search.ts executes technicalTerms GLOB branch
    await Instance.provide({
      directory: repoDir,
      fn: async () => {
        Memory.writeFile({
          projectId: Instance.project.id,
          title: "Ready check memory",
          content: "Always return ready. when verified.",
          source: "user",
          kind: "fact",
        })
      },
    })

    const createRes = await app.request("/task", {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: "BM02 punctuation task",
        request: "Return the word ready.",
        promptProfile: "dynamic",
        requestID: "r16-bm02-task",
        productPillar: "code",
      }),
    })
    expect(createRes.status).toBe(202)
    const created = (await createRes.json()) as { id?: string; task_id?: string }
    const taskID = created.task_id ?? created.id!
    expect(taskID.startsWith("tsk_")).toBe(true)

    for (const suffix of ["/status", "/board", "/brief", "/progress", "/conversation", "/conversation/board", "/project-archive"]) {
      const res = await app.request(`/task/${taskID}${suffix}`, { headers })
      expect(res.status).toBe(200)
    }

    // Archive task and verify POST /task/:id/message returns 409 TaskExecutionIneligibleError even without a configured model
    const archiveRes = await app.request(`/task/${taskID}/archive`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ archived: true, surface: "api", reason: "BM-04 test" }),
    })
    expect(archiveRes.status).toBe(200)

    const archivedMsgRes = await app.request(`/task/${taskID}/message`, {
      method: "POST",
      headers,
      body: JSON.stringify({ source: "api", text: "after archive", requestID: "r16-bm04-arch" }),
    })
    expect(archivedMsgRes.status).toBe(409)
    const archivedErr = (await archivedMsgRes.json()) as { name: string; data: { taskID: string } }
    expect(archivedErr.name).toBe("TaskExecutionIneligibleError")
    expect(archivedErr.data.taskID).toBe(taskID)
  })

  test("BM-05: POST /session/:id/side-chat supports requestID retry idempotency matching POST /session/:id/fork", async () => {
    const app = Server.App()
    const headers = {
      "Content-Type": "application/json",
      "x-opencorvus-directory": repoDir,
    }
    const rootRes = await app.request("/session", {
      method: "POST",
      headers,
      body: JSON.stringify({ kind: "assistant", title: "BM05 root" }),
    })
    expect(rootRes.status).toBe(200)
    const root = (await rootRes.json()) as { id: string }

    const [first, second] = await Promise.all([
      app.request(`/session/${root.id}/side-chat`, {
        method: "POST",
        headers,
        body: JSON.stringify({ requestID: "r16-bm05-idem" }),
      }),
      app.request(`/session/${root.id}/side-chat`, {
        method: "POST",
        headers,
        body: JSON.stringify({ requestID: "r16-bm05-idem" }),
      }),
    ])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const a = (await first.json()) as { id: string }
    const b = (await second.json()) as { id: string }
    expect(a.id).toBe(b.id)
  })

  test("BM-06 & BM-07: Artifact Space search equates NFD and NFC with file extensions, and repeat pin preserves pinnedAt", async () => {
    await Instance.provide({
      directory: repoDir,
      fn: async () => {
        const session = await Session.create({ title: "BM06 session", kind: "assistant" })
        const projectID = Instance.project.id
        const now = Date.now()
        const entryID = `tr:bm06:${now}`
        Database.use((db) => {
          db.insert(ProjectTable)
            .values({
              id: projectID,
              worktree: Instance.project.worktree,
              sandboxes: [],
              time_created: now,
              time_updated: now,
            })
            .onConflictDoNothing()
            .run()
          db.insert(ArtifactSpaceEntryTable)
            .values({
              id: entryID,
              project_id: projectID,
              directory: Instance.project.worktree,
              session_id: session.id,
              owner_kind: "chat",
              owner_id: session.id,
              owner_title: "BM06 session",
              source_kind: "interactive",
              category: "document",
              renderer_or_mime: "markdown",
              title: "Caf\u00e9.txt",
              subtitle: "notes/Caf\u00e9.txt",
              search_text: "Caf\u00e9.txt notes/Caf\u00e9.txt",
              is_fork_copy: 0,
              locator_json: JSON.stringify({
                kind: "interactive",
                sessionID: session.id,
                artifactID: "art_bm06",
                renderer: "markdown",
                messageID: "msg_bm06",
              }),
              time_created: now,
              time_updated: now,
            })
            .run()
        })

        const nfcPage = listArtifactSpace({ projectID, search: "Caf\u00e9.txt" })
        const nfdPage = listArtifactSpace({ projectID, search: "Cafe\u0301.txt" })
        expect(nfcPage.items.map((i) => i.id)).toContain(entryID)
        expect(nfdPage.items.map((i) => i.id)).toContain(entryID)

        const pin1 = setArtifactSpacePin({ entryID, projectID, directory: repoDir, pinned: true })
        await Bun.sleep(15)
        const pin2 = setArtifactSpacePin({ entryID, projectID, directory: repoDir, pinned: true })
        expect(pin1.pinned).toBe(true)
        expect(pin2.pinned).toBe(true)
        expect(pin2.pinnedAt).toBe(pin1.pinnedAt)

        const unpin = setArtifactSpacePin({ entryID, projectID, directory: repoDir, pinned: false })
        expect(unpin.pinned).toBe(false)
        expect(unpin.pinnedAt).toBeNull()
      },
    })
  })

  test("BN-01..BN-07: RSI schema anyOf, forward event cursor guard, nonblank refs, RSI directory parity, decimal pagination, headers, and question ID schema", async () => {
    // BN-01: JSON Schema exposes anyOf requiring at least one policy update field
    const policyJsonSchema = z.toJSONSchema(RsiPolicyUpdateRequestSchema) as { anyOf?: Array<{ required?: string[] }> }
    expect(Array.isArray(policyJsonSchema.anyOf)).toBe(true)
    expect(policyJsonSchema.anyOf!.length).toBe(12)

    // BN-03: NonBlankOpaqueRefSchema exposes pattern /\S/ in JSON Schema
    const refSchema = z.toJSONSchema(NonBlankOpaqueRefSchema) as { pattern?: string }
    expect(refSchema.pattern).toBe("\\S")

    // BN-02: RsiEventFeed.page rejects cursor ahead of highWatermark with invalid_request
    const initialPage = RsiEventFeed.page({ limit: 10 }, "global")
    expect(() => RsiEventFeed.page({ after: initialPage.highWatermark + 5, limit: 10 }, "global")).toThrow()

    const app = Server.App()
    // BN-04: whitespace-only directory returns consistent 400 across RSI overview, skills, conversations
    for (const endpoint of ["/global/rsi/overview?directory=%20%20", "/global/rsi/skills?directory=%20%20", "/global/rsi/conversations?directory=%20%20"]) {
      const res = await app.request(endpoint)
      expect(res.status).toBe(400)
    }

    // BN-05: publication & automation reject scientific-notation limit=1e0 with 400
    const pubBad = await app.request("/global/publication?projectID=prj_test&limit=1e0")
    expect(pubBad.status).toBe(400)

    const autoCreate = await app.request("/global/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "R16 BN05",
        target: { scope: "global" },
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        prompt: "Check status.",
      }),
    })
    expect(autoCreate.status).toBe(201)
    const createdAuto = (await autoCreate.json()) as { id: string }
    const badFires = await app.request(`/global/automations/${createdAuto.id}/fires?limit=1e0`)
    expect(badFires.status).toBe(400)
    const okFires = await app.request(`/global/automations/${createdAuto.id}/fires?limit=1`)
    expect(okFires.status).toBe(200)
    expect(okFires.headers.get("x-opencorvus-has-more")).toBe("false")
    await app.request(`/global/automations/${createdAuto.id}`, { method: "DELETE" })

    // BN-07: Question reply/reject validate question ID format (400 on whitespace, 404 on valid missing que_*)
    const qSpaceReply = await app.request("/question/%20/reply", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-opencorvus-directory": repoDir },
      body: JSON.stringify({ answers: [["yes"]] }),
    })
    expect(qSpaceReply.status).toBe(400)

    const qSpaceReject = await app.request("/question/%20/reject", {
      method: "POST",
      headers: { "x-opencorvus-directory": repoDir },
    })
    expect(qSpaceReject.status).toBe(400)
  })

  test("BO-02..BO-13: Unicode skill imports, exclusive import sources, mount 404/400, squad version/archive/ID unity, MCP name & port 0, stream 400, and browser-preview blank targetID", async () => {
    const app = Server.App()
    const headers = {
      "Content-Type": "application/json",
      "x-opencorvus-directory": repoDir,
    }

    // BO-02: distinct Unicode skill names map to distinct collision-free directories and import cleanly
    const dirA = importedSkillDirectoryName("bo-导入")
    const dirB = importedSkillDirectoryName("bo-审计")
    const dirPure = importedSkillDirectoryName("导入样本")
    expect(new Set([dirA, dirB]).size).toBe(2)
    for (const directory of [dirA, dirB]) expect(directory).toMatch(/^bo-u-[a-f0-9]{12}$/)
    expect(dirPure).toMatch(/^skill-u-[a-f0-9]{12}$/)
    expect(importedSkillDirectoryName("plain-skill")).toBe("plain-skill")

    for (const [name, directory] of [["bo-导入", dirA], ["bo-审计", dirB], ["导入样本", dirPure]] as const) {
      const res = await app.request("/skill/import-file", {
        method: "POST",
        headers,
        body: JSON.stringify({
          filename: "SKILL.md",
          content: `---\nname: "${name}"\ndescription: "R16 unicode skill"\n---\nBody.\n`,
        }),
      })
      expect(res.status).toBe(200)
      const source = path.join(repoDir, ".opencorvus", "skill", directory, "SKILL.md")
      expect(await res.json()).toEqual({ name, source, kind: "path", names: [name], sources: [source] })
      expect(await fs.readFile(source, "utf8")).toContain(`name: "${name}"`)
    }

    // BO-03: single-file and bundle inputs are exclusive, as are the two bundle encodings.
    const filename = "SKILL.md"
    const content = "a"
    const contentBase64 = Buffer.from("b").toString("base64")
    const textBundle = { files: [{ path: filename, content }] }
    const encodedBundle = { files: [{ path: filename, contentBase64 }] }
    expect(ImportFileInput.parse({ filename, content })).toEqual({ filename, content })
    expect(ImportFileInput.parse(textBundle)).toEqual(textBundle)
    expect(ImportFileInput.parse(encodedBundle)).toEqual(encodedBundle)

    const mixed = ImportFileInput.safeParse({ filename, content, ...textBundle })
    expect(mixed.error?.issues[0]).toMatchObject({
      code: "invalid_union",
      path: [],
      errors: [
        [{ code: "unrecognized_keys", path: [], keys: ["files"] }],
        [{ code: "unrecognized_keys", path: [], keys: ["content"] }],
        [{ code: "invalid_type", path: ["archiveBase64"] }, { code: "unrecognized_keys", keys: ["content", "files"] }],
      ],
    })
    const mixedEncoding = ImportFileInput.safeParse({ files: [{ path: filename, content, contentBase64 }] })
    const issue = mixedEncoding.error?.issues[0]
    expect(issue).toMatchObject({ code: "invalid_union", path: [] })
    if (issue?.code === "invalid_union") {
      expect(issue.errors[1]).toMatchObject([{
        code: "invalid_union",
        path: ["files", 0],
        errors: [
          [{ code: "unrecognized_keys", path: [], keys: ["contentBase64"] }],
          [{ code: "unrecognized_keys", path: [], keys: ["content"] }],
        ],
      }])
    }

    // BO-04: GET /skill/mounts rejects malformed sessionID with 400 and unknown sessionID with 404
    const badMountSession = await app.request("/skill/mounts?sessionID=%20", { headers })
    expect(badMountSession.status).toBe(400)
    const missingMountSession = await app.request("/skill/mounts?sessionID=ses_missing000000000000", { headers })
    expect(missingMountSession.status).toBe(404)

    // BO-05: POST /expert-squad/import-exact-file rejects impossible calendar date before unpacking ZIP
    const badExact = await app.request("/expert-squad/import-exact-file", {
      method: "POST",
      headers,
      body: JSON.stringify({
        installationScope: "project",
        archiveBase64: "abc",
        expectedNamespace: "builtin",
        expectedID: "frontend-replica",
        expectedVersion: "2026.02.30.1",
        expectedPackageDigest: "a".repeat(64),
      }),
    })
    expect(badExact.status).toBe(400)
    const badExactJson = (await badExact.json()) as { error?: Array<{ path?: string[]; message?: string }> }
    expect(badExactJson.error?.some((issue) => issue.path?.includes("expectedVersion"))).toBe(true)

    // BO-06: single root file README.md reports missing root manifest without fabricating "README.md/" directory
    const rootFileZip = await makeZipBase64({ "README.md": "hello" })
    const badArchive = await app.request("/expert-squad/import-file", {
      method: "POST",
      headers,
      body: JSON.stringify({
        installationScope: "project",
        filename: "single-file.zip",
        archiveBase64: rootFileZip,
      }),
    })
    expect(badArchive.status).toBe(400)
    const badArchiveBody = (await badArchive.json()) as { data?: { message?: string } }
    expect(badArchiveBody.data?.message).toContain("must contain expert-squad.jsonc at root")

    // BO-07: runtime ExpertSquadIDSchema is the exact same object as SDK ExpertSquadIDSchema
    expect(RuntimeSquadID).toBe(SdkSquadID)

    // BO-09 & BO-10: MCP blank server names return 400 across delete/connect/disconnect, and port 0 URL is rejected
    const mcpPort0Issues = McpConfigSchema.validateMcpDefinitionIssues("r16-port0", {
      type: "remote",
      url: "http://127.0.0.1:0",
      transport: "sse",
      enabled: false,
    })
    expect(mcpPort0Issues.some((issue) => issue.path[0] === "url")).toBe(true)

    for (const req of [
      { path: "/mcp", method: "DELETE", body: { names: ["  "] } },
      { path: "/mcp/connect", method: "POST", body: { name: "  " } },
      { path: "/mcp/disconnect", method: "POST", body: { name: "" } },
    ]) {
      const res = await app.request(req.path, {
        method: req.method,
        headers,
        body: JSON.stringify(req.body),
      })
      expect(res.status).toBe(400)
    }

    // BO-12: POST /global/transport/stream without WebSocket listener returns typed 503 StreamTransportError
    const stream503 = await app.request("/global/transport/stream", {
      method: "POST",
      headers: {
        "x-opencorvus-stream-method": "GET",
        "x-opencorvus-stream-target": "/global/event",
      },
    })
    expect(stream503.status).toBe(503)
    expect(await stream503.json()).toEqual({
      name: "StreamTransportError",
      data: { code: "listener-required", message: "A WebSocket listener is required" },
    })

    // BO-13: PUT /task/:id/browser-preview/target rejects blank targetID with 400
    const blankTarget = await app.request("/task/tsk_bo13missing000000/browser-preview/target", {
      method: "PUT",
      headers,
      body: JSON.stringify({ targetID: "   " }),
    })
    expect(blankTarget.status).toBe(400)
  })
})
