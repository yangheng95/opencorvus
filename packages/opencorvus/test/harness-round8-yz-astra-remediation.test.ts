import { afterAll, describe, expect, spyOn, test } from "bun:test"
import yargs from "yargs"
import path from "node:path"
import fs from "node:fs/promises"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"
import "@/application/composition"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { AssistantDiagnostics } from "@/session/assistant-diagnostics"
import { SessionEventLog } from "@/session/event-log"
import { MessageStore } from "@/session/message-store"
import { Message } from "@/session/message"
import { SessionTable, MessageTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { timelineMessageOrderKey } from "@/timeline/order"
import { assertSingleSqlStatement, DbCommand, encodeDbJsonCell, escapeDbTsvCell, formatDbQueryOutput } from "@/cli/cmd/db"
import { parseJsoncText } from "@/expert-squad/registry/tree"
import { parseStrictExpirationTimestamp } from "@/skill/definition"
import { Skill } from "@/skill/skill"
import { Discovery as SkillDiscovery } from "@/skill/discovery"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { RsiPolicyUpdateRequestSchema } from "@/rsi/contracts/mutations"
import { updatePolicy } from "@/rsi/operator-policy"
import { RsiGenomePointerTable, RsiActivationTable } from "@/rsi/rsi.sql"
import { RsiDomainError } from "@/rsi/types"
import { persistBrowserPreviewTarget, findRecentBrowserPreviewTargets } from "@/browser-preview/persist.targets"
import { BrowserPreviewTargetCorruptionError } from "@/browser-preview/persist.schema"
import { EngineArtifactTable, EngineTaskTable } from "@/engine/engine.sql"
import { patchEngineArtifact } from "@/engine/artifact"
import { Identifier } from "@/id/id"
import { listWorkLedger } from "@/work-ledger/projection"
import { createRightSidebarConversationSession } from "@/chat/session"
import { ProjectConversationCreationUnavailableError } from "@/session/deletion-cleanup"
import { Server } from "@/server/server"
import { SessionCompaction } from "@/session/compaction"
import { resetMemoryDatabase } from "./fixture/memory"

function makeGitProject(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir })
  return dir
}

describe("Round 8 Astra Slices Y & Z + U-08 backend positive contract suite", () => {
  afterAll(async () => {
    await resetMemoryDatabase()
  })
  test("Y-01: AssistantDiagnostics.rebind strips orderKey and JSONL import produces canonical target orderKeys", async () => {
    const dir = makeGitProject("oc-r8-y01-")
    try {
      await fs.writeFile(path.join(dir, "README.md"), "hello\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: dir })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })

      await Instance.provide({
        directory: dir,
        fn: async () => {
          const source = await Session.create({ kind: "assistant", title: "Y01 source" })
          const createdUser = Date.now()
          const userID = `msg_01960000000000000000000101`
          const asstID = `msg_01960000000000000000000102`
          const userInfo: Message.User = {
            id: userID,
            sessionID: source.id,
            role: "user",
            author: "user",
            time: { created: createdUser },
            agent: "chat",
            model: { providerID: "test", modelID: "test-model" },
          }
          await Session.updateMessage(userInfo)
          const asstInfo: Message.Assistant = {
            id: asstID,
            sessionID: source.id,
            role: "assistant",
            author: "assistant",
            parentID: userID,
            time: { created: createdUser + 5 },
            modelID: "test-model",
            providerID: "test",
            agent: "chat",
            path: { cwd: dir, root: dir },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          }
          await Session.updateMessage(asstInfo)

          const rebound = AssistantDiagnostics.rebind(
            { ...asstInfo, orderKey: timelineMessageOrderKey({ info: asstInfo }) },
            { sessionID: source.id, messageID: "msg_01960000000000000000000199", parentID: userID, acceptedInputMessageIDs: undefined },
          )
          expect(rebound.orderKey).toBeUndefined()

          const exported = await SessionEventLog.exportJsonl(source.id)
          const importedSession = await Session.create({ kind: "assistant", title: "Y01 imported" })
          await SessionEventLog.importJsonl(importedSession.id, exported)
          const importedMessages = await Session.messages({ sessionID: importedSession.id })
          expect(importedMessages.length).toBe(2)
          for (const msg of importedMessages) {
            const expected = timelineMessageOrderKey({ info: msg.info })
            expect(msg.info.orderKey).toBe(expected)
            const persisted = MessageStore.messageWithPersistedCreated(msg.info, msg.info.time.created)
            expect(persisted.orderKey).toBe(expected)
          }

          // Legacy row with drifted orderKey in JSON data self-heals on read via infoFromRow.
          const targetAssistant = importedMessages.find((m) => m.info.role === "assistant")!
          Database.immediateTransaction((db) => {
            const row = db.select().from(MessageTable).where(eq(MessageTable.id, targetAssistant.info.id)).get()!
            db.update(MessageTable)
              .set({ data: { ...row.data, orderKey: "v1:0000000000000001:0:message:stale_id" } as typeof row.data })
              .where(eq(MessageTable.id, targetAssistant.info.id))
              .run()
          })
          const healed = await MessageStore.info({ sessionID: importedSession.id, messageID: targetAssistant.info.id })
          expect(healed.orderKey).toBe(timelineMessageOrderKey({ info: healed }))
          const updated = MessageStore.messageWithPersistedCreated(healed, healed.time.created)
          expect(updated.orderKey).toBe(timelineMessageOrderKey({ info: healed }))
        },
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  test(
    "Y-02, Y-03, Y-04, Y-05, Y-06, Y-07, U-08, AB-01: session lifecycle, routes, work ledger, and fork idempotency",
    async () => {
    const dir = makeGitProject("oc-r8-y-routes-")
    try {
      await fs.writeFile(path.join(dir, "hello.txt"), "hi\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: dir })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })

      const app = Server.App()
      const headers = { "x-opencorvus-directory": dir, "content-type": "application/json" }

      // Y-07: blank and >200-char titles rejected on POST /session; valid trimmed title accepted
      const blankCreate = await app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "   " }),
      })
      expect(blankCreate.status).toBe(400)

      const longCreate = await app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "x".repeat(201) }),
      })
      expect(longCreate.status).toBe(400)

      const okCreate = await app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "  Trimmed Title  " }),
      })
      expect(okCreate.status).toBe(200)
      const created = (await okCreate.json()) as { id: string; title: string }
      expect(created.title).toBe("Trimmed Title")

      // Y-03: malformed message/part IDs return 400
      const badMsgGet = await app.request(`/session/${created.id}/message/bad`, { headers: { "x-opencorvus-directory": dir } })
      expect(badMsgGet.status).toBe(400)
      const badPartGet = await app.request(`/session/${created.id}/message/msg_01960000000000000000000101/part/bad`, {
        headers: { "x-opencorvus-directory": dir },
      })
      expect(badPartGet.status).toBe(400)
      const badMsgDelete = await app.request(`/session/${created.id}/message/bad`, {
        method: "DELETE",
        headers: { "x-opencorvus-directory": dir },
      })
      expect(badMsgDelete.status).toBe(400)

      // Y-05: explicit unknown model fails 400 BEFORE persisting user message
      const badModelResp = await app.request(`/session/${created.id}/message`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: "msg_01960000000000000000000901",
          model: { providerID: "nonexistent-provider-r8", modelID: "nonexistent-model-r8" },
          parts: [{ type: "text", text: "should not persist" }],
        }),
      })
      expect(badModelResp.status).toBe(400)
      const afterBadModel = await app.request(`/session/${created.id}/message`, {
        headers: { "x-opencorvus-directory": dir },
      })
      expect(afterBadModel.status).toBe(200)
      expect((await afterBadModel.json()) as unknown[]).toHaveLength(0)

      // Y-04: single user message manual compaction returns typed 400 EmptySessionCompactionError
      await Instance.provide({
        directory: dir,
        fn: async () => {
          await Session.updateMessage({
            id: "msg_01960000000000000000000902",
            sessionID: created.id,
            role: "user",
            author: "user",
            time: { created: Date.now() },
            agent: "chat",
            model: { providerID: "nonexistent-provider-r8", modelID: "nonexistent-model-r8" },
          })
          const result = await SessionCompaction.process({
            parentID: "msg_01960000000000000000000902",
            sessionID: created.id,
            abort: new AbortController().signal,
            auto: false,
          })
          expect(result.status).toBe("failed")
          if (result.status === "failed") {
            expect(SessionCompaction.EmptySessionCompactionError.isInstance(result.error)).toBe(true)
          }
        },
      })

      // Y-06: PATCH /project/:projectID rejects blank whitespace name consistently with /project/current
      const curProjRes = await app.request("/project/current", { headers: { "x-opencorvus-directory": dir } })
      expect(curProjRes.status).toBe(200)
      const curProj = (await curProjRes.json()) as { id: string }
      const blankRename = await app.request(`/project/${curProj.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "   " }),
      })
      expect(blankRename.status).toBe(400)

      // AB-01 backend: POST /session/:id/fork with requestID is idempotent on replay
      const forkReqID = "r8-fork-idempotent-1"
      const fork1 = await app.request(`/session/${created.id}/fork`, {
        method: "POST",
        headers,
        body: JSON.stringify({ requestID: forkReqID, isolation: "shared" }),
      })
      expect(fork1.status).toBe(200)
      const forked1 = (await fork1.json()) as { id: string; metadata?: { fork?: { requestID?: string } } }
      expect(forked1.metadata?.fork?.requestID).toBe(forkReqID)

      const fork2 = await app.request(`/session/${created.id}/fork`, {
        method: "POST",
        headers,
        body: JSON.stringify({ requestID: forkReqID, isolation: "shared" }),
      })
      expect(fork2.status).toBe(200)
      const forked2 = (await fork2.json()) as { id: string }
      expect(forked2.id).toBe(forked1.id)

      // Deleting that forked session makes subsequent same-requestID replay return 410
      const delFork = await app.request(`/session/${forked1.id}`, {
        method: "DELETE",
        headers: { "x-opencorvus-directory": dir },
      })
      expect(delFork.status).toBe(200)
      const forkAfterDel = await app.request(`/session/${created.id}/fork`, {
        method: "POST",
        headers,
        body: JSON.stringify({ requestID: forkReqID, isolation: "shared" }),
      })
      expect(forkAfterDel.status).toBe(410)
      const delBody = (await forkAfterDel.json()) as { name: string }
      expect(delBody.name).toBe(ProjectConversationCreationUnavailableError.name)

      // U-08: Work ledger directory filter matches lowercase, forward-slash, and trailing-slash variants
      await Instance.provide({
        directory: dir,
        fn: async () => {
          await createRightSidebarConversationSession("chat", { title: "U08 Canonical Filter Chat" })
        },
      })
      const baseLedger = await listWorkLedger({ directory: dir, limit: 20 })
      const lowerSlashLedger = await listWorkLedger({
        directory: `${dir.replaceAll("\\", "/").toLowerCase()}/`,
        limit: 20,
      })
      expect(baseLedger.rows.length).toBeGreaterThan(0)
      expect(lowerSlashLedger.rows.map((item) => item.id)).toEqual(baseLedger.rows.map((item) => item.id))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  test("Y-08..Y-12, Z-08: OpenAPI schema declares 412, path-param BadRequestError, ProjectDirectoryIntegrityError, and skill/session errors", async () => {
    const spec = (await Server.openapi()) as {
      paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>
    }
    expect(spec.paths["/session/provision"]?.post?.responses?.["412"]).toBeDefined()
    expect(spec.paths["/session/provision"]?.post?.responses?.["410"]).toBeDefined()
    expect(spec.paths["/session"]?.post?.responses?.["404"]).toBeDefined()
    expect(JSON.stringify(spec.paths["/session"]?.post?.responses?.["400"])).toContain("PublicSessionKindAuthorityError")
    expect(JSON.stringify(spec.paths["/session/{sessionID}/summarize"]?.post?.responses?.["400"])).toContain(
      "EmptySessionCompactionError",
    )
    expect(JSON.stringify(spec.paths["/session/{sessionID}/summarize"]?.post?.responses?.["409"])).toContain(
      "RootSessionExecutionAuthorityError",
    )
    for (const p of [
      "/task/{taskID}",
      "/task/{taskID}/board",
      "/task/{taskID}/brief",
      "/task/{taskID}/interactions",
      "/mission/{missionID}/status",
      "/session/{sessionID}/side-chat",
      "/session/{sessionID}/turn-artifacts",
    ]) {
      expect(JSON.stringify(spec.paths[p]?.get?.responses?.["400"])).toContain("BadRequestError")
    }
    expect(JSON.stringify(spec.paths["/project/current"]?.get?.responses?.["400"])).toContain(
      "ProjectDirectoryIntegrityError",
    )
    expect(JSON.stringify(spec.paths["/skill/import-file"]?.post?.responses?.["400"])).toContain("SkillImportError")
    expect(JSON.stringify(spec.paths["/skill/update"]?.post?.responses?.["400"])).toContain("SkillSelectionError")
  })

  test("Z-01: corrupt older browser preview target does not poison newer valid selected target", async () => {
    const dir = makeGitProject("oc-r8-z01-")
    try {
      await fs.writeFile(path.join(dir, "index.txt"), "ok\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: dir })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })

      await Instance.provide({
        directory: dir,
        fn: async () => {
          const session = await Session.create({ kind: "root", title: "Z01 preview" })
          const taskID = Identifier.ascending("task")
          Database.use((db) =>
            db
              .insert(EngineTaskTable)
              .values({
                id: taskID,
                project_id: Instance.project.id,
                session_id: session.id,
                source: "test",
                product_pillar: "code",
                title: "Z01 preview",
                request: "Z01 preview",
                time_created: Date.now(),
              })
              .run(),
          )
          const older = await persistBrowserPreviewTarget({
            taskID,
            url: "http://127.0.0.1:17905/older",
            viewports: [{ id: "desktop", labelKey: "desktop", width: 1280, height: 720 }],
            now: 1000,
          })
          const newer = await persistBrowserPreviewTarget({
            taskID,
            url: "http://127.0.0.1:17905/newer",
            viewports: [{ id: "desktop", labelKey: "desktop", width: 1280, height: 720 }],
            now: 2000,
          })
          Database.immediateTransaction((db) => {
            patchEngineArtifact(db, {
              id: older.id,
              label: "BrowserPreviewTarget",
              payload: {
                url: "http://127.0.0.1:17905/older",
                source: "engine-artifact",
                viewports: [{ id: "desktop", labelKey: "desktop", width: 999999, height: 720 }],
              },
              timeUpdated: 1000,
            })
          })

          const recent = findRecentBrowserPreviewTargets(taskID)
          expect(recent.map((item) => item.id)).toEqual([newer.id])

          // Corrupting the active selected target (index 0) still throws BrowserPreviewTargetCorruptionError.
          Database.immediateTransaction((db) => {
            patchEngineArtifact(db, {
              id: newer.id,
              label: "BrowserPreviewTarget",
              payload: { broken: true },
              timeUpdated: 2000,
            })
          })
          expect(() => findRecentBrowserPreviewTargets(taskID)).toThrow(BrowserPreviewTargetCorruptionError)
        },
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("Z-02, Z-03, Z-10: mission skill symlink escape, invalid skill source URLs, and strict expiration calendar dates", async () => {
    const dir = makeGitProject("oc-r8-z-skills-")
    const outsideDir = mkdtempSync(path.join(tmpdir(), "oc-r8-outside-skill-"))
    try {
      await fs.writeFile(path.join(dir, "init.txt"), "ok\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: dir })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })
      await fs.writeFile(
        path.join(outsideDir, "SKILL.md"),
        "---\nname: outside-symlink-skill\ndescription: Outside skill\n---\nOutside body\n",
        "utf8",
      )
      const missionSkillRoot = path.join(dir, ".opencorvus", "mission-skills", "escape")
      await fs.mkdir(missionSkillRoot, { recursive: true })
      await fs.symlink(path.join(outsideDir, "SKILL.md"), path.join(missionSkillRoot, "SKILL.md"))

      const catalog = await Instance.provide({
        directory: dir,
        fn: () => MissionSkillCatalog.settings({ refresh: true }),
      })
      expect(catalog.mission_skills.some((entry) => entry.name === "outside-symlink-skill")).toBe(false)
      expect(catalog.issues.some((entry) => entry.kind === "invalid_mission_skill" && entry.message.includes("escapes"))).toBe(
        true,
      )

      // Z-03: normalizeSource throws typed SkillInvalidError; routes return 400
      expect(() => SkillDiscovery.normalizeSource("not-an-url")).toThrow(Skill.InvalidError)
      expect(() => SkillDiscovery.normalizeSource("file:///invalid")).toThrow(Skill.InvalidError)
      const app = Server.App()
      const globalResp = await app.request("/global/skill/install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "url", value: "file:///invalid" }),
      })
      expect(globalResp.status).toBe(400)
      const projectResp = await app.request("/skill/install", {
        method: "POST",
        headers: { "x-opencorvus-directory": dir, "content-type": "application/json" },
        body: JSON.stringify({ kind: "url", value: "not-an-url" }),
      })
      expect(projectResp.status).toBe(400)

      // Z-10: strict calendar date validation rejects Feb 30 and accepts leap-year Feb 29
      expect(Number.isNaN(parseStrictExpirationTimestamp("2030-02-30T00:00:00Z"))).toBe(true)
      expect(Number.isNaN(parseStrictExpirationTimestamp("2032-02-29T00:00:00Z"))).toBe(false)
      expect(() =>
        Skill.parseDefinition(
          { name: "z10-bad-date", description: "bad date", expires_at: "2030-02-30T00:00:00Z" },
          "test:SKILL.md",
        ),
      ).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(outsideDir, { recursive: true, force: true })
    }
  }, 20_000)

  test("Z-04 & Z-11: RSI policy rejects contradictory flags and empty patches, and keeps revision stable on no-op", async () => {
    const dir = makeGitProject("oc-r8-z-rsi-")
    try {
      await fs.writeFile(path.join(dir, "app.ts"), "export const x = 1\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: dir })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })

      const app = Server.App()
      const projectRes = await app.request("/project/current", {
        headers: { "x-opencorvus-directory": dir },
      })
      expect(projectRes.status).toBe(200)
      const project = (await projectRes.json()) as { id: string }

      const overviewRes = await app.request(`/global/rsi/overview?projectID=${encodeURIComponent(project.id)}`)
      expect(overviewRes.status).toBe(200)
      const overview = (await overviewRes.json()) as {
        project: {
          deployment: { scopeKey: string; activationID: string; commitSha: string; revision: number }
          autoEvolveEnabled: boolean
        } | null
      }
      expect(overview.project).not.toBeNull()
      const projectPointer = overview.project!

      const emptyParsed = RsiPolicyUpdateRequestSchema.safeParse({
        scope: "project",
        projectID: project.id,
        expected: projectPointer.deployment,
        idempotencyKey: "req_empty_r8",
      })
      expect(emptyParsed.success).toBe(false)

      const emptyHttp = await app.request("/global/rsi/policy", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "project",
          projectID: project.id,
          expected: projectPointer.deployment,
          idempotencyKey: "req_empty_http_r8",
        }),
      })
      expect(emptyHttp.status).toBe(400)

      // Z-04: contradictory autoEvolveEnabled=false & projectAutoActivation=true rejected with 403 operator_policy_denied
      const contradictHttp = await app.request("/global/rsi/policy", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "project",
          projectID: project.id,
          expected: projectPointer.deployment,
          idempotencyKey: "req_contradict_r8",
          autoEvolveEnabled: false,
          projectAutoActivation: true,
        }),
      })
      expect(contradictHttp.status).toBe(403)

      // Z-11: identical effective value keeps deployment.revision unchanged
      const noopHttp = await app.request("/global/rsi/policy", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope: "project",
          projectID: project.id,
          expected: projectPointer.deployment,
          idempotencyKey: "req_noop_r8",
          autoEvolveEnabled: projectPointer.autoEvolveEnabled,
        }),
      })
      expect(noopHttp.status).toBe(200)
      const afterOverview = (await (
        await app.request(`/global/rsi/overview?projectID=${encodeURIComponent(project.id)}`)
      ).json()) as typeof overview
      expect(afterOverview.project!.deployment.revision).toBe(projectPointer.deployment.revision)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  test("Z-05, Z-06, Z-07, Z-12, Z-09: DB CLI precision/columns/single-statement/TSV and JSONC duplicate keys", async () => {
    // Z-05: safe integer boundary
    expect(encodeDbJsonCell(9007199254740991n)).toBe(9007199254740991)
    expect(encodeDbJsonCell(9007199254740993n)).toBe("9007199254740993")
    expect(encodeDbJsonCell(9223372036854775807n)).toBe("9223372036854775807")

    // Z-06: duplicate column names preserved in TSV and rejected in JSON
    expect(formatDbQueryOutput(["n", "n"], [[1n, 2n]], "tsv")).toBe("n\tn\n1\t2")
    expect(() => formatDbQueryOutput(["n", "n"], [[1n, 2n]], "json")).toThrow("duplicate column names")

    // Z-07: single statement SQL enforcement
    Database.Client()
    const output: string[] = []
    const capture = spyOn(console, "log").mockImplementation(value => {
      output.push(String(value))
    })
    try {
      await yargs(["db", "SELECT ';' AS s; -- trailing comment", "--json"])
        .command(DbCommand)
        .exitProcess(false)
        .strict()
        .parseAsync()
      expect(output.map(value => JSON.parse(value))).toEqual([[{ s: ";" }]])
    } finally {
      capture.mockRestore()
    }
    expect(() => assertSingleSqlStatement("SELECT 1; SELECT 2")).toThrow("single read-only SQL statement")
    expect(() => assertSingleSqlStatement("SELECT 1; SELECT FROM")).toThrow("single read-only SQL statement")

    // Z-12: TSV escaping preserves row and column integrity
    expect(escapeDbTsvCell("a\tb\nc\\d")).toBe("a\\tb\\nc\\\\d")
    expect(formatDbQueryOutput(["col\t1", "col\n2"], [["a\tb", "c\nd"]], "tsv")).toBe("col\\t1\tcol\\n2\na\\tb\tc\\nd")

    // Z-09: JSONC duplicate property rejection regardless of order
    expect(() => parseJsoncText('{ "schema_version": 1, "schema_version": 2 }', "manifest.jsonc")).toThrow(
      'duplicate JSONC property "schema_version"',
    )
  })

  test("Z-13 & Z-14: overlay-server CLI handles prefixed global flags and sends parse diagnostics to stderr", () => {
    const entry = path.resolve(import.meta.dir, "../src/overlay-server.ts")
    const cliHome = mkdtempSync(path.join(tmpdir(), "oc-r8-cli-home-"))
    try {
      const cliEnv = { ...process.env, OPENCORVUS_HOME: cliHome }
      const prefixedDebug = Bun.spawnSync(["bun", entry, "--print-logs", "debug", "--help"], {
        stdout: "pipe",
        stderr: "pipe",
        env: cliEnv,
      })
      expect(prefixedDebug.exitCode).toBe(0)

      const invalidFlag = Bun.spawnSync(["bun", entry, "--invalid-r8-flag"], {
        stdout: "pipe",
        stderr: "pipe",
        env: cliEnv,
      })
      expect(invalidFlag.exitCode).toBe(1)
      expect(invalidFlag.stdout.toString("utf8").trim()).toBe("")
      expect(invalidFlag.stderr.toString("utf8")).toContain("invalid-r8-flag")
    } finally {
      rmSync(cliHome, { recursive: true, force: true })
    }
  }, 20_000)
})
