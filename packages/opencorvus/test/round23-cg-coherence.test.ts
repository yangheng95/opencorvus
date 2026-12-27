import { afterAll, expect, test } from "bun:test"
import path from "node:path"
import { Readable } from "node:stream"
import { BlobWriter, Uint8ArrayReader, ZipWriter } from "@zip.js/zip.js"
import { RequestError } from "@agentclientprotocol/sdk"
import { decodeAcpSessionListCursor, parseAcpAbsoluteCwd, parseAcpSessionID } from "@/acp/agent-options"
import { BrowserRuntime } from "@/browser/runtime"
import { resolveBrowserUseSettings } from "@/browser-use/protocol"
import { parseCliPageLimit } from "@/cli/cmd/attach-options"
import { acquireControlLease, renewControlLease } from "@/engine/control-lease"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import {
  observeTaskActivationSettlement, taskActivationAuthority, taskRootIngressDispositionInTransaction,
} from "@/engine/task-root-ingress-disposition"
import { findPendingTaskStopWave } from "@/engine/task-stop-fence"
import { collectFileFrames } from "@/execution-capsule/file-broker"
import { decodeCapsuleBase64 } from "@/execution-capsule/file-worker-source"
import { ExpertSquadArchive } from "@/expert-squad/archive"
import { ExpertSquadPackageManager as Squads } from "@/expert-squad/manager"
import { readArchiveFiles } from "@/expert-squad/package-archive-input"
import { Identifier } from "@/id/id"
import { classifyWakeTermination } from "@/orchestrator/agent-wake-failure"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { PtyBridgeOwner } from "@/pty/host"
import { RsiConversation } from "@/rsi/conversation"
import { GatewayRsiDaemon } from "@/rsi/gateway-daemon"
import { GenomeRepository } from "@/rsi/genome-repo"
import { RsiOperationStore as Store } from "@/rsi/operation-store"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { AgentRunError } from "@/runtime/run-error"
import { createRsiRoutes } from "@/server/routes/rsi"
import { TaskConversationRoutes } from "@/server/routes/task-conversation"
import { taskSessionIDs } from "@/server/routes/task-history"
import { ExecutionCancellationError } from "@/session/prompt/cancellation"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { replaceEditSpan } from "@/util/replace-exact"
import { validateSafeExcelFormula } from "@/work-artifact/office-formula-safety"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(async () => {
  await GatewayRsiDaemon.stop()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("CG-02 missing remote receipt keeps a stop pending until the exact activation settles", async () => {
  await using project = await memoryProject("cg02")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Stop settlement" })
      const ingress = Database.use((db) => db.select().from(EngineTaskRootIngressTable)
        .where(eq(EngineTaskRootIngressTable.task_id, taskID)).get()!)
      const target = { target: "task_root_ingress" as const, targetID: ingress.id, leaseMilliseconds: 60_000 }
      const peer = acquireControlLease({ ...target, ownerOccurrenceID: "cg02-remote", now: Date.now() })
      const origin = { actor: "user", source: "task.cancel", surface: "api", requestID: crypto.randomUUID(), reason: "stop" } as const
      await expect(EngineService.cancelTask(taskID, { origin })).rejects.toThrow(/physical owner|death is unproven/i)
      expect(findPendingTaskStopWave(taskID)).toMatchObject({ stoppedThroughSequence: ingress.sequence })
      acquireControlLease({
        target: "runtime_process", targetID: "cg02-remote", now: Date.now(), leaseMilliseconds: 60_000,
        ownerOccurrenceID: JSON.stringify({ pid: process.pid, processInstanceID: "cg02", occurrenceID: "cg02-remote" }),
      })
      const snapshot = Database.use((db) => taskActivationAuthority(db, ingress.id))
      const unresolved = observeTaskActivationSettlement(taskID, ingress.id, snapshot, () => "unknown_live")
      expect(() => Database.immediateTransaction(unresolved.assertSettled)).toThrow(/unknown_live/)
      const proof = observeTaskActivationSettlement(taskID, ingress.id, snapshot, () => "dead_or_reused")
      renewControlLease({ ...target, leaseID: peer.lease.id, ownerOccurrenceID: "cg02-remote" })
      expect(() => Database.immediateTransaction(proof.assertSettled)).toThrow(/grant changed/)
      acquireControlLease({
        ...target, supersedeLeaseID: peer.lease.id, ownerOccurrenceID: currentRuntimeOccurrenceID(), now: Date.now(),
      })
      await EngineService.cancelTask(taskID, { origin })
      const disposition = Database.use((db) => taskRootIngressDispositionInTransaction(db, { taskID, ingressID: ingress.id }))
      expect(disposition).toMatchObject({ disposition: "terminal_inapplicable" })
      expect(ProtocolStore.requireEvent(disposition!.evidence_ids[0]!).type).toBe("task.stop.settled")
    },
  })
})

test("CG-03 the cancellation operation's stored conflict survives route replay", async () => {
  await using project = await memoryProject("cg03")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { deployment: expected } = await GenomeRepository.ensureInitialized({ scope: "global" })
      Store.start()
      const base = { scope: "global" as const, projectID: null, expected }
      const target = Store.enqueue("evolve", { ...base, idempotencyKey: "cg03-target", mode: "curate" }).op
      Database.immediateTransaction((db) => Store.finish(db, target, "staged", "approval_required", {
        commit: "a".repeat(40), event: "stage",
      }))
      const request = { ...base, idempotencyKey: "cg03-cancellation" }
      const cancellation = Store.enqueue("cancel", { ...request, operationID: target.id }).op
      Database.immediateTransaction((db) => Store.finish(db, cancellation, "conflict", "genome_conflict"))
      const app = createRsiRoutes("global")
      for (let i = 0; i < 2; i++) {
        const response = await app.request("/operations/" + target.id + "/cancel", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
        })
        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({ error: { code: "genome_conflict", operationID: cancellation.id } })
      }
      expect(Store.get(target.id).state).toBe("staged")
    },
  })
})

test("CG-04 startup joins abort cleanup before the PTY host closes", async () => {
  const owner = new PtyBridgeOwner()
  const entered = Promise.withResolvers<void>()
  const caller = new AbortController()
  const events: string[] = []
  const start = owner.start(caller.signal, async (signal) => {
    entered.resolve()
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
    await Promise.resolve()
    events.push("joined")
    signal.throwIfAborted()
  })
  await entered.promise
  const result = start.catch((error: unknown) => error)
  await owner.stop()
  events.push("closed")
  expect(await result).toMatchObject({ message: "PTY host stopped during startup" })
  expect(events).toEqual(["joined", "closed"])
  caller.abort(new Error("caller cancelled"))
  await expect(new PtyBridgeOwner().start(caller.signal, async () => "ready")).rejects.toThrow("caller cancelled")
})

test("CG-05 failed kill is retried by the detached bridge's original owner", async () => {
  const owner = new PtyBridgeOwner()
  const peer = new PtyBridgeOwner()
  let attempts = 0
  await expect(owner.failedStart(new Error("spawn"), async () => {
    if (++attempts === 1) throw new Error("kill")
  })).rejects.toBeInstanceOf(AggregateError)
  await peer.stop()
  expect(attempts).toBe(1)
  await owner.stop()
  expect(attempts).toBe(2)
})

test("CG-06 uniqueness includes overlaps and replace-all consumes disjoint spans", () => {
  for (const [text, needle, expected] of [
    ["aaa", "aa", "xa"], ["ababa", "aba", "xba"], ["a\r\na\r\na", "a\r\na", "x\r\na"],
    ["a\r\na\r\na", "a\na", "x\r\na"],
  ]) {
    expect(() => replaceEditSpan(text, needle, "x", "\n")).toThrow(/multiple matches/)
    expect(replaceEditSpan(text, needle, "x", "\n", true)).toBe(expected)
  }
  expect(replaceEditSpan("one\r\ntwo\nthree", "\n", "!", "\n")).toBe("one\r\ntwo!three")
})

test("CG-07 a captured package round-trips through the real archive importer with its installed identity", async () => {
  await using project = await memoryProject("cg07")
  const input = { id: "frontend-replica", projectDirectory: project.path, installationScope: "project" as const }
  const installed = await Squads.installPayloadPackage(input)
  const archive = await Squads.exportArchive(input)
  const restored = await Squads.importArchive({
    ...input, archiveBase64: Buffer.from(archive.bytes).toString("base64"), expectedID: input.id,
    expectedVersion: archive.version, expectedNamespace: installed.after.namespace,
    expectedPackageDigest: installed.after.packageDigest,
  })
  expect(installed.after.version).toBe(archive.version)
  expect(archive.packageDigest).toBe(installed.after.packageDigest)
  expect(restored.after.packageDigest).toBe(archive.packageDigest)
})

test("CG-10 policy changes wake peer readers of the prior activation at unchanged message sequence", async () => {
  await using project = await memoryProject("cg10")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { deployment: expected } = await GenomeRepository.ensureInitialized({ scope: "global" })
      const id = Database.use((db) => Store.row(db, expected.activationID)).correlation_id
      const { cursor } = RsiConversation.readCommitted(id)
      const response = await createRsiRoutes("global").request("/policy", {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "global", projectID: null, expected, idempotencyKey: "cg10-policy", dailyBudgetUsd: 1 }),
      })
      expect(response.status).toBe(200)
      const update = RsiConversation.pollCommittedUpdates(id, cursor)
      expect(update).toMatchObject({ maxSeq: cursor.maxSeq, snapshot: { correlationID: id } })
      expect(update!.revision).toBeGreaterThan(cursor.revision)
    },
  })
})

test("CG-11 a hard failure yields to an exact cancellation receipt only for its own input", () => {
  const error = new AgentRunError("orchestrator", "provider failure")
  const signal = AbortSignal.abort("late abort")
  const receipt = {
    inputMessageID: "msg_owned",
    error: new ExecutionCancellationError({
      source: "session_prompt", message: "cancelled",
      origin: { actor: "user", surface: "api", source: "task.cancel", requestID: "stop", reason: "owned stop" },
    }),
  }
  expect(classifyWakeTermination(error, signal, "msg_owned", receipt)).toEqual({ kind: "cancelled", reason: "owned stop" })
  expect(classifyWakeTermination(error, signal, "msg_next", receipt)).toEqual({ kind: "error" })
  expect(classifyWakeTermination(error, signal, "msg_next")).toEqual({ kind: "error" })
})

test("CG-15 future event cursors return 400 on both empty Task conversation pages", async () => {
  await using project = await memoryProject("cg15")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Empty transcript" })
      const { rootSessionID } = await taskSessionIDs(taskID)
      const latest = ProtocolStore.latestTaskSequence(taskID)
      const app = TaskConversationRoutes()
      for (const page of ["history", "session/" + rootSessionID]) {
        const url = "/task/" + taskID + "/conversation/" + page + "?after_event_sequence="
        const future = await app.request(url + (latest + 100))
        expect(future.status).toBe(400)
        expect(await future.text()).toContain("exceeds latest durable sequence")
        expect((await app.request(url + latest)).status).toBe(200)
      }
    },
  })
})

test("CG-16 project Task limits follow the route while ledger pages allow 200", () => {
  expect(parseCliPageLimit("100", "--limit", "project-task")).toBe(100)
  expect(() => parseCliPageLimit("101", "--limit", "project-task")).toThrow(/100/)
  expect(parseCliPageLimit("200")).toBe(200)
})

test("CG-17 ACP validates native paths, canonical session IDs and safe cursor timestamps", () => {
  const sessionID = Identifier.ascending("session")
  const cursor = (updated: number) => JSON.stringify({ updated, sessionID })
  expect(decodeAcpSessionListCursor(cursor(0))).toEqual({ sessionID, updated: 0 })
  expect(parseAcpAbsoluteCwd(process.cwd())).toBe(process.cwd())
  for (const updated of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    expect(() => decodeAcpSessionListCursor(cursor(updated))).toThrow(RequestError)
  expect(() => parseAcpSessionID("ses_bad/child")).toThrow(RequestError)
  expect(() => parseAcpAbsoluteCwd(path.join(process.cwd(), "bad\0path"))).toThrow(RequestError)
  if (process.platform === "win32")
    expect(() => parseAcpAbsoluteCwd("C:\\folder?\\test")).toThrow(RequestError)
})

test("CG-18 resolved CDP connections and the physical DevTools port record have strict grammars", () => {
  const mode = "cdp_endpoint"
  expect(() => resolveBrowserUseSettings({ mode, cdp_endpoint: null })).toThrow(/cdp_endpoint/)
  expect(() => resolveBrowserUseSettings({ mode, cdp_endpoint: "ws://localhost:9222/#" })).toThrow(/cdp_endpoint/)
  const endpoint = "ws://127.0.0.1:9222/devtools/browser/abc"
  expect(resolveBrowserUseSettings({ mode, cdp_endpoint: endpoint }).cdp_endpoint).toBe(endpoint)
  expect(BrowserRuntime.parseDevToolsActivePort("9222\r\n/devtools/browser/abc\r\n")?.endpointURL).toBe(endpoint)
  for (const invalid of ["9222\n\n", "9222\n\n/devtools/browser/abc", "\n9222"])
    expect(BrowserRuntime.parseDevToolsActivePort(invalid)).toBeUndefined()
})

test("CG-19 spreadsheet array constants accept rectangular literal rows only", () => {
  expect(validateSafeExcelFormula('SUM({-1,2;"a",TRUE})')).toEqual({ ok: true, formula: 'SUM({-1,2;"a",TRUE})' })
  expect(validateSafeExcelFormula("{1,2;3}")).toEqual({ ok: false, message: "formula array constant rows must have equal width" })
  for (const value of ["{A1,2}", "{1+1,2}", "{SUM(1),2}", "{{1},2}"])
    expect(validateSafeExcelFormula(value)).toEqual({ ok: false, message: "formula array constants require literal values" })
})

test("CG-20 frames and byte envelopes require canonical padding bits and preserve empty envelopes", async () => {
  expect(decodeCapsuleBase64("")).toEqual(Buffer.alloc(0))
  expect(decodeCapsuleBase64("YQ==").toString()).toBe("a")
  for (const encoded of ["YR==", "Y!Q==", "YWJ=", "YQ="]) {
    expect(() => decodeCapsuleBase64(encoded)).toThrow("Invalid Capsule file frame encoding")
    const stream = Readable.from([Buffer.from(encoded + '\n{"ok":true}')])
    await expect(collectFileFrames(stream, () => {})).rejects.toThrow("Invalid Capsule file frame encoding")
  }
})

test("CG-21 canonical NFC members and directory conflicts agree in both archive directions", async () => {
  const entry = (name: string) => ({ path: name, bytes: Buffer.from("value") })
  for (const paths of [["A", "a/file"], ["a/file", "A"], ["café", "cafe\u0301"], ["assets/report:1.txt"]])
    await expect(ExpertSquadArchive.createDeterministicZip(paths.map(entry))).rejects.toThrow(/collision|Duplicate|canonical/)
  const external = new ZipWriter(new BlobWriter("application/zip"))
  for (const name of ["expert-squad.jsonc", "assets/a/file", "assets/A"])
    await external.add(name, new Uint8ArrayReader(Buffer.from("data")))
  const invalidZip = Buffer.from(await (await external.close()).arrayBuffer())
  await expect(readArchiveFiles({
    projectDirectory: process.cwd(), installationScope: "project", archiveBase64: invalidZip.toString("base64"),
  })).rejects.toThrow(/file\/directory collision/)
  const zip = await ExpertSquadArchive.createDeterministicZip([entry("expert-squad.jsonc"), entry("assets/cafe\u0301.txt")])
  const files = await readArchiveFiles({
    projectDirectory: process.cwd(), installationScope: "project", archiveBase64: Buffer.from(zip).toString("base64"),
  })
  expect(files.map((file) => file.path)).toEqual(["assets/café.txt", "expert-squad.jsonc"])
})
