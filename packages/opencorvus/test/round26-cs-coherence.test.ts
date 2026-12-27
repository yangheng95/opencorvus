import { afterAll, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import Ajv from "ajv"
import type { ArtifactReadLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { deriveBrowserPreviewUrlsFromDevServerCommand as serverUrls } from "@/browser-preview/dev-server-command"
import { extractBrowserPreviewUrlsFromText } from "@/browser-preview/extract"
import { BrowserUseError, resolveBrowserUseSettings } from "@/browser-use/protocol"
import { migrateCanonicalConfigText } from "@/config/parse"
import { recordEngineArtifact } from "@/engine/artifact"
import { listCrossTaskArtifactImportMappings } from "@/engine/cross-task-artifact-import"
import { detectOwnedPathOverlaps } from "@/engine/dispatch-collection-contract"
import { EngineArtifactTable } from "@/engine/engine.sql"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import { TestHooks as TaskControl } from "@/engine/task-root-ingress-delivery"
import { uninstallPackage } from "@/expert-squad/manager/uninstall"
import { Identifier } from "@/id/id"
import { InteractiveArtifactChart, JsonObject } from "@/interactive-artifact/schema-base"
import { materializeMissionAcceptanceGap } from "@/mission/acceptance-gap"
import { missionOperatorWakeReason, prepareMissionInboxReopen } from "@/mission/execution-closure"
import * as wake from "@/mission/execution-wake-admission"
import { ensureMissionSession } from "@/mission/session"
import { DispatchRepositoryInspectionError, resolveConcurrentWriteWorktreeUsage } from "@/orchestrator/dispatch-agent-tool"
import * as dispatch from "@/orchestrator/dispatch-agent-support"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import { mergeWorktreeFileUpdates } from "@/project/vcs"
import { SchedulerMessageDeliveryService, SchedulerMessageTestHooks } from "@/protocol/scheduler-message"
import { ProviderAuth } from "@/provider/auth"
import { transformSchema } from "@/provider/transform-schema"
import { ensureScheduledAutomationFireFrontierInTransaction } from "@/scheduler/automation-fire-frontier"
import { AutomationTable } from "@/scheduler/automation.sql"
import { create as createAutomation } from "@/scheduler/automation/commands"
import { AutomationCreationConflictError } from "@/scheduler/automation/contracts"
import { Recurrence } from "@/scheduler/recurrence"
import { Hono } from "hono"
import { serverErrorResponse } from "@/server/error-handler"
import { ProviderRoutes } from "@/server/routes/provider"
import { SessionCompaction } from "@/session/compaction"
import { resolvePromptParts } from "@/session/prompt/parts"
import { SessionWake } from "@/session/wake"
import { buildPersistentPowerShellWorkerScript } from "@/shell/persistent-worker"
import * as content from "@/storage/attachment-content"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { inspectOfficePackage, inspectOfficePackageUnsafe, WorkArtifactRuntimeError } from "@/work-artifact/office-runtime-base"
import * as office from "@/work-artifact/office-runtime-result"
import { preflightManagedRemoval } from "@/worktree/removal"
import { registerFixtureModel } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"

afterAll(resetMemoryDatabase)

function evidenceFor(taskID: string): ArtifactReadLocator {
  const id = recordEngineArtifact({
    taskID, kind: "expert_output", label: "Review evidence",
    payload: { review: { source: "report", pages: [3, 1] } }, timeCreated: Date.now(),
  })
  const row = Database.use(db => db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, id)).get())!
  return { source: "engine_artifact", artifact_id: id, catalog_revision: row.catalog_revision, expected_sha256: row.payload_sha256 }
}

test("CS-01 Mission resume replays the persisted predecessor mapping after database reopening", async () => {
  await using project = await memoryProject()
  await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
  const scope = { directory: project.path, init: InstanceBootstrap }
  try {
    const accepted = await Instance.provide({ ...scope, fn: async () => {
      using taskLoop = TaskControl.replaceTaskIngressRunner({ runner: async () => ({}) })
      const mission = await ensureMissionSession({
        missionID: "cs-review-" + randomUUID(),
        defaultCwd: project.path,
        productPillar: "code",
        heldExpertSquadIDs: ["base"],
      })
      const opened = await openMissionThroughRealWake({
        missionID: mission.missionID,
        sessionID: mission.id,
        source: "mission.dispatch",
        requestID: "delivery-open:" + mission.id,
      })
      using missionLoop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
      const create = (title: string) =>
        EngineService.createTask(
          {
            requestID: Identifier.ascending("artifact"),
            title,
            request: "Review predecessor evidence",
            productPillar: "code",
            model: "firmware/gpt-5",
            promptProfile: "base",
          },
          {
            actor: "mission",
            sessionID: mission.id,
            openedOccurrence: { eventID: opened.eventID, operationID: opened.operationID },
          },
        )
      const sourceID = await create("Report")
      const locator = evidenceFor(sourceID)
      const taskID = await create("Review")
      const evidence = evidenceFor(taskID)
      for (const id of [sourceID, taskID]) {
        await EngineService.cancelTask(id, { origin: {
          actor: "user", source: "task.cancel", surface: "api", requestID: randomUUID(), reason: "Pause for review",
        } })
      }
      const anchor = currentTaskObservationAnchor(taskID)
      const gap = materializeMissionAcceptanceGap({
        reviewedTaskObservation: anchor,
        evidenceByReadReference: new Map([["ar_review", evidence]]),
        gap: {
          gap_id: "review-gap",
          current_ledger_revision_artifact_id: null,
          criteria: [
            {
              criterion_id: "predecessor",
              state: "open",
              disposition: "unresolved",
              finding: "Deliver the exact predecessor input",
              responsibility: { kind: "task_owner" },
              observation_evidence_read_refs: ["ar_review"],
              repair_evidence_read_refs: [],
              resolution_evidence_read_refs: [],
              invalidating_evidence_read_refs: [],
              irreducible_blocker_evidence_read_refs: [],
              repair_action: {
                operation: "deliver",
                target: "predecessor",
                expected_evidence_kind: "input",
                parameters: {},
              },
            },
          ],
        },
      })
      const input = {
        taskID,
        importer: {
          missionID: mission.missionID,
          sessionID: mission.id,
          messageID: Identifier.ascending("message"),
          toolCallID: "review:" + taskID,
        },
        toolPartID: Identifier.ascending("part"),
        reviewedTaskObservation: anchor,
        expectedAcceptanceLedgerArtifactID: null,
        acceptanceGap: gap,
        completeEvidenceLocators: [evidence],
        artifactSources: [{ authority: "task_artifact" as const, source_task_id: sourceID, locator }],
      }
      const first = await EngineService.resumeMissionTask(input)
      if (first.kind !== "resumed") throw new Error("Expected resumed review")
      expect(first.artifact_imports).toMatchObject([{ source_task_id: sourceID, source_locator: locator }])
      return { input, first }
    } })
    await Instance.disposeAll()
    Database.close()
    await Instance.provide({ ...scope, fn: async () => {
      using taskLoop = TaskControl.replaceTaskIngressRunner({ runner: async () => ({}) })
      const replay = await EngineService.resumeMissionTask(accepted.input)
      expect(replay).toMatchObject({
        kind: "resumed", message_id: accepted.first.message_id, receipt_artifact_id: accepted.first.receipt_artifact_id,
        artifact_imports: accepted.first.artifact_imports,
      })
      expect(listCrossTaskArtifactImportMappings(accepted.input.taskID)).toEqual(accepted.first.artifact_imports!)
    } })
  } finally {
    await Instance.disposeAll()
  }
})

const start = "DTSTART:20260101T000000Z\nRRULE:FREQ="
const jan = (day: number) => Date.UTC(2026, 0, day)

test("CS-02 equivalent clock periods and complementary residues exhaust the rule immediately", () => {
  const even = Array.from({ length: 30 }, (_, n) => n * 2)
  const both = [even, even.map(n => n + 1)].map(seconds => "\nEXRULE:FREQ=SECONDLY;BYSECOND=" + seconds).join("")
  const minutes = start + "MINUTELY\nEXRULE:FREQ=SECONDLY;INTERVAL=60"
  const began = performance.now()
  for (const rule of [
    minutes,
    start + "HOURLY\nEXRULE:FREQ=MINUTELY;INTERVAL=60",
    start + "SECONDLY" + both,
    start + "SECONDLY;INTERVAL=7" + both,
    start + "SECONDLY;BYDAY=MO,FR\nEXRULE:FREQ=SECONDLY;BYDAY=MO\nEXRULE:FREQ=SECONDLY;BYDAY=FR",
    start + "MINUTELY;BYSECOND=0,30\nEXRULE:FREQ=MINUTELY;BYSECOND=0\nEXRULE:FREQ=MINUTELY;BYSECOND=30",
    "DTSTART;TZID=America/New_York:20260308T015900\nRRULE:FREQ=MINUTELY\nEXRULE:FREQ=SECONDLY;INTERVAL=60",
  ]) expect(Recurrence.nextRun(rule, 0)).toBeNull()
  expect(performance.now() - began).toBeLessThan(1000)
  expect(Recurrence.nextRun(minutes + "\nRDATE:20260102T000000Z,20260103T000001Z", 0)).toBe(jan(3) + 1000)
})

test("CS-02 finite and calendar-filtered exclusions leave exact surviving times", () => {
  const rule = start + "MINUTELY;COUNT=4\nEXRULE:FREQ=SECONDLY;INTERVAL=60"
  expect(Recurrence.nextRun(rule + ";COUNT=2", 0)).toBe(jan(1) + 120000)
  expect(Recurrence.nextRun(rule + ";UNTIL=20260101T000000Z", 0)).toBe(jan(1) + 60000)
  expect(Recurrence.nextRun(rule + ";BYDAY=FR", 0)).toBe(jan(1))
})

test("CS-03/05 mixed weekdays form one ordered period before positions, counts and exclusions", () => {
  function check(rule: string, dates: number[]) {
    const parsed = Recurrence.parse(start + rule)
    expect(parsed).toEqual({ normalized: Recurrence.normalize(start + rule) })
    expect(Object.isFrozen(parsed)).toBe(true)
    let after = 0
    for (const date of dates) {
      expect(Recurrence.nextRun(parsed.normalized, after)).toBe(date)
      after = date
    }
    expect(Recurrence.nextRun(parsed.normalized, after)).toBeNull()
  }
  check("MONTHLY;BYDAY=MO,1FR;UNTIL=20260131T235959Z", [2, 5, 12, 19, 26].map(jan))
  check("MONTHLY;BYDAY=MO,1MO;COUNT=3", [5, 12, 19].map(jan))
  check("MONTHLY;BYDAY=MO,1FR;BYSETPOS=2,-1;COUNT=2", [jan(5), jan(26)])
  check("YEARLY;BYDAY=MO,1FR;COUNT=4\nEXDATE:20260105T000000Z\nEXRULE:FREQ=MONTHLY;BYDAY=TU,1FR;COUNT=1",
    [jan(12), jan(19)])
})

test("CS-04 historical selector order replays the same creation receipt and changed selectors conflict", async () => {
  const requestID = randomUUID()
  const input = { name: "Review", target: { scope: "global" as const }, recurrence: start + "DAILY;BYHOUR=9,18", prompt: "Review" }
  // Historical revisions are immutable. Insert the authored form at creation
  // and publish the corresponding scheduled fire in the same transaction.
  const id = Identifier.deterministic("automation", JSON.stringify(["automation-http-creation-v1", requestID]))
  const now = Date.now()
  const nextRun = Recurrence.nextRun(input.recurrence, now)
  Database.immediateTransaction(db => {
    const stored = db.insert(AutomationTable).values({
      id, definition_id: id, revision: 1, scope: "global", name: input.name, kind: "recurring",
      recurrence: start + "DAILY;BYHOUR=18,9,9", execution_mode: "local", prompt: input.prompt,
      status: "active", time_created: now,
    }).returning().get()
    ensureScheduledAutomationFireFrontierInTransaction(db, stored, nextRun, now)
  })
  expect(await createAutomation(input, requestID)).toEqual({ id, revisionId: id, name: input.name, nextRun })
  await expect(createAutomation({ ...input, recurrence: start + "DAILY;BYHOUR=12" }, requestID))
    .rejects.toBeInstanceOf(AutomationCreationConflictError)
})

test("CS-06 a real PowerShell worker detects identical new errors after history saturation and recovers", async () => {
  const shell = Bun.which("pwsh") ?? Bun.which("powershell")
  if (!shell) throw new Error("PowerShell required for the persistent worker contract")
  const commands = [
    "1..260 | ForEach-Object { Write-Error repeated -ErrorAction SilentlyContinue }",
    "Write-Error repeated -ErrorAction SilentlyContinue",
    "Write-Output $global:Error.Count",
    "throw 'frame failed'",
    "Write-Output 'healthy'",
  ]
  const frames = commands.map((command, i) => `__OC_BEGIN__ f${i} 1\n${command}\n`).join("")
  const script = Buffer.from(buildPersistentPowerShellWorkerScript(), "utf16le").toString("base64")
  const child = Bun.spawn([shell, "-NoProfile", "-NonInteractive", "-EncodedCommand", script], {
    stdin: new Blob([frames]), stdout: "pipe", stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ])
  if (code !== 0) throw new Error(stderr)
  const receipts = [...stdout.matchAll(/__OC_OUT_f(\d+)__:(\d+):([^\0]+)\0/g)]
  expect(receipts.map(match => [Number(match[1]), Number(match[2])])).toEqual([[0, 1], [1, 1], [2, 0], [3, 1], [4, 0]])
  expect(new Set(receipts.map(match => match[3])).size).toBe(1)
  expect(stdout).toContain("256")
  expect(stdout).toContain("healthy")
})

test("CS-07 provider method lookups resolve inherited names to the public missing-provider error", async () => {
  using hooks = ProviderAuth.TestHooks.installGlobalAuthHooksForTest([])
  for (const providerID of ["constructor", "toString"]) {
    const input = { scope: "global" as const, providerID, method: 0 }
    await expect(ProviderAuth.authorize(input)).rejects.toBeInstanceOf(ProviderAuth.ProviderNotFound)
    await expect(ProviderAuth.prompts(input)).rejects.toMatchObject({ name: "ProviderAuthProviderNotFound", data: { providerID } })
  }
})

test("CS-07 provider prompt requests map missing inherited names to HTTP 400", async () => {
  using hooks = ProviderAuth.TestHooks.installProjectAuthHooksForTest([])
  const app = new Hono().onError(serverErrorResponse).route("/provider", ProviderRoutes())
  const response = await app.request("/provider/constructor/auth/prompts", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method: 0 }),
  })
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ name: "ProviderAuthProviderNotFound", data: { providerID: "constructor" } })
})

test("CS-08 standard object branches retain discriminator and value constraints", () => {
  for (const key of ["anyOf", "oneOf"]) {
    const schema = transformSchema({
      [key]: [
        { type: "object", properties: { kind: { const: "text" }, text: { type: "string", minLength: 2 } },
          required: ["kind", "text"], additionalProperties: false },
        { type: "object", properties: { kind: { enum: ["file", "directory"] }, path: { type: "string" } },
          required: ["kind", "path"], additionalProperties: false },
      ],
    }, { modeKey: "default", isGemini: false, isOpenAIStrict: false })
    const validate = new Ajv({ strict: false, allErrors: true }).compile(schema)
    expect(validate({ kind: "text", text: "ok" })).toBe(true)
    expect(validate({ kind: "file", path: "a" })).toBe(true)
    expect(validate({ kind: "directory", path: "a" })).toBe(true)
    validate({ kind: "text", path: "a" })
    expect(validate.errors).toContainEqual(expect.objectContaining({ keyword: key }))
  }
})

test("CS-09 raw JSON keys, shared values, finite numbers and depth use one validation boundary", () => {
  const shared = { column: 3 }
  const valid = { ["__proto__"]: shared, other: shared }
  expect(Object.entries(JsonObject.parse(valid))).toEqual(Object.entries(valid))
  const invalid = JsonObject.safeParse({ ["__proto__"]: { column: Infinity } })
  expect(invalid.error?.issues[0]).toMatchObject({ path: ["__proto__", "column"], message: "JSON numbers must be finite" })
  let deep: unknown = 0
  for (let i = 0; i < 10000; i++) deep = [deep]
  expect(JsonObject.safeParse({ deep }).error?.issues[0]).toMatchObject({ code: "custom", message: "JSON depth exceeds 64" })
  const cycle: Record<string, unknown> = {}
  cycle.value = cycle
  expect(InteractiveArtifactChart.shape.spec.safeParse(cycle).error?.issues[0].message)
    .toBe("JSON values must not contain circular references")
})

test("CS-10 quoted substitution keys keep their identities and source positions", async () => {
  const raw = '{"provider":{"{env:AA}":1,"{env:BB}":{env:N}}}'
  const bindings = new Map([["AA", "a"], ["BB", "b"], ["N", "2"]])
  const origin = { source: "cs.jsonc", dir: ".", bindings }
  expect(await migrateCanonicalConfigText(raw, origin)).toMatchObject({ text: raw, source: { provider: { a: 1, b: 2 } } })
  for (const source of [raw.replace("env:BB", "env:AA"), raw]) {
    bindings.set("BB", "a")
    await expect(migrateCanonicalConfigText(source, origin)).rejects.toMatchObject({
      data: { message: expect.stringContaining("line 1, column 27 (previously defined at line 1, column 14)") },
    })
  }
})

test("CS-11 repaired blobs keep canonical media spelling and caller filenames", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const id = Instance.project.id
    const bytes = Buffer.from("CS-11 contents")
    const first = await AttachmentStore.write(id, bytes, "Text/Plain", "first.txt")
    const { name } = AttachmentStore.nameFromUrl(first.url)!
    await fs.unlink(AttachmentStore.resolveAbsolute(id, name)!)
    const repaired = await AttachmentStore.write(id, bytes, "text/plain", "second.txt")
    expect(repaired).toEqual({ ...first, filename: "second.txt" })
    expect(await AttachmentStore.readVerifiedFile(id, name)).toMatchObject({ reference: { mime: "Text/Plain" }, bytes })
  } })
})

test("CS-12 path ownership includes both directory ancestors and reachable descendants", () => {
  const overlaps = (a: string, b: string) => detectOwnedPathOverlaps([a, b].map((path, i) => ({
    name: "member" + i, target: "writer", ownedPaths: [path], writable: true,
  }))).map(({ pathA, pathB }) => [pathA, pathB])
  expect([
    ...overlaps("src/**/*.ts", "src/lib"), ...overlaps("src/*", "src/lib/a.ts"),
    ...overlaps("src/**/*.ts", "src/lib/a.js"), ...overlaps("src/*.ts", "other/lib"),
    ...overlaps("src/*.ts", "src/lib"), ...overlaps("src/**/*.ts", "src/**/*.js"),
  ]).toEqual([["src/**/*.ts", "src/lib"], ["src/*", "src/lib/a.ts"]])
})

test("CS-13 project uninstall binds to the current worktree owner", async () => {
  await using project = await memoryProject()
  const input = { installationScope: "project" as const, projectDirectory: project.path, id: "cs-review", beforeRemove: async () => "ok" }
  await expect(uninstallPackage(input)).rejects.toThrow("requires projectID")
  await expect(uninstallPackage({ ...input, projectID: "other" })).rejects.toThrow("projectID does not own this worktree")
})

test("CS-14 merged browser connection validation reports the session attach contract", () => {
  for (const cdp_endpoint of [undefined, null, "ws://localhost/#"]) {
    let failure: unknown
    try { resolveBrowserUseSettings({ mode: "cdp_endpoint", cdp_endpoint }) } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(BrowserUseError)
    expect(failure).toMatchObject({ data: { code: "BROWSER_ATTACH_FAILED" }, details: { field: "cdp_endpoint" } })
  }
})

test("CS-15 dev command parsing distinguishes host arguments and forwarded help", () => {
  expect(serverUrls("vite --host --help --port 5173")).toEqual([])
  expect(serverUrls("npm run dev -- --help --port 5173")).toEqual([])
  expect(serverUrls("npm run dev -- --host 127.0.0.1 --port=5173")).toEqual(["http://127.0.0.1:5173/"])
  expect(serverUrls("next dev -H ::1 -p 3000")).toEqual(["http://[::1]:3000/"])
})

test("CS-16 long trailing delimiters preserve balanced URL punctuation", () => {
  const url = "http://127.0.0.1:5173/guide_(a)"
  const started = performance.now()
  expect(extractBrowserPreviewUrlsFromText(url + ")".repeat(8192) + "];.")).toEqual([url])
  expect(performance.now() - started).toBeLessThan(250)
})

test("CS-17 worktree event identity preserves filename whitespace", () => {
  const updates = [" note.txt", "note.txt", "note.txt "].map(path => ({ path, event: "change" as const }))
  expect(mergeWorktreeFileUpdates([...updates, { path: "bad\0path", event: "add" }])).toEqual(updates)
})

test("CS-S1 through S8 retain public operations and constructor identity", async () => {
  expect(AttachmentStore.PublicationError).toBe(content.PublicationError)
  expect(AttachmentStore.TestHooks).toBe(content.TestHooks)
  expect(await resolvePromptParts("hello", [])).toEqual([{ type: "text", text: "hello" }])
  expect(DispatchRepositoryInspectionError).toBe(dispatch.DispatchRepositoryInspectionError)
  expect(resolveConcurrentWriteWorktreeUsage({
    taskID: "t", dispatchID: "d", adapterID: "writer", requestedUseWorktree: true, isGitVcs: true,
  })).toEqual({ useWorktree: true })
  expect([SchedulerMessageDeliveryService.runDueNow, SchedulerMessageTestHooks.poll].map(fn => typeof fn)).toEqual(["function", "function"])
  expect(SessionCompaction.samePrefixCompactionBudget(2000)).toBe(1920)
  await expect(preflightManagedRemoval({
    primaryDirectory: ".", projectGeneration: "current", directories: [], digestFor: () => undefined,
  })).resolves.toBeUndefined()
  expect(missionOperatorWakeReason).toBe(wake.missionOperatorWakeReason)
  expect(typeof prepareMissionInboxReopen).toBe("function")
  expect(WorkArtifactRuntimeError).toBe(office.WorkArtifactRuntimeError)
  expect([inspectOfficePackage, inspectOfficePackageUnsafe].map(fn => typeof fn)).toEqual(["function", "function"])
})
