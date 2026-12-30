import { afterAll, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import { applyEdits, modify, parse } from "jsonc-parser"
import { ConfigPaths } from "@/config/paths"
import path from "node:path"
import type { AgentSideConnection } from "@agentclientprotocol/sdk"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { ACP, ACP_SUPPORTED_PROMPT_BLOCK_TYPES } from "@/acp/agent"
import { Auth } from "@/auth"
import { backfillArtifactSpaceSqlite } from "@/artifact-space/backfill"
import { ImportFileInvalidJsonError, ImportFileMissingError, readSessionImportFile } from "@/cli/cmd/import"
import { SessionCommand, formatSessionTable } from "@/cli/cmd/session"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { recordEngineArtifact } from "@/engine/artifact"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { findDispatchSettlementByDispatchID } from "@/engine/dispatch-settlement"
import { clip, message } from "@/engine/git-repository-checkpoint"
import { Ownership } from "@/engine/ownership"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { DeclarativeHooks } from "@/hooks"
import { Identifier } from "@/id/id"
import { DefaultLLMActivityPolicy, withLLMActivity } from "@/llm/activity"
import { LspManager } from "@/lsp/manager"
import { appendMissionExecutionClosureInTransaction } from "@/mission/execution-closure-transactions"
import { ensureMissionSession } from "@/mission/session"
import { reconcileDetachedDispatchFailure } from "@/orchestrator/dispatch-agent-tool"
import { isWorkspaceReadOnlyBuiltin, isWorkspaceSerializedBuiltin } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { removeProvider } from "@/provider/removal"
import { prepareCandidate } from "@/rsi/generation-basis"
import { createGitCommitPlumbing, GenomeRepository } from "@/rsi/genome-repo"
import { RsiOperationStore as Store } from "@/rsi/operation-store"
import { activate } from "@/rsi/publication-commit"
import { RsiAuditLogTable, RsiGenomeGenerationTable, RsiOperationTable } from "@/rsi/rsi.sql"
import { eq } from "drizzle-orm"
import { RsiPublicationAuthority } from "@/rsi/publication-authority"
import { ExtensionHost } from "@/runtime/extension-host"
import { Recurrence } from "@/scheduler/recurrence"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { claimAndAdmitSessionInbox } from "@/session/inbox-admission"
import { ExecutionCancellationError, createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SkillManager } from "@/skill/manager"
import { readConfigurationEffect } from "@/skill/publication-recovery"
import { Database } from "@/storage/db"
import { createTaskArtifactStoreExecution } from "@/task-artifact/store"
import { createTask, publishResources } from "./fixture/conversation-artifact"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { commitAcceptedDispatchDescriptor, materializeTestDispatchCreatorOccurrence, recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { holdPromptOwner } from "./fixture/session-prompt-owner"

afterAll(resetMemoryDatabase)

const anchor = Date.UTC(2026, 11, 26)
const start = "DTSTART:20261226T000000Z\nRRULE:FREQ="
const until = ";UNTIL=20261227T000000Z"
test("CO-U1 subdaily reachability and interval carry use the original clock phase", () => {
  const cases: [string, number | null][] = [
    ["HOURLY;INTERVAL=2;BYHOUR=2" + until, 7200],
    ["HOURLY;INTERVAL=2;BYHOUR=1" + until, null],
    ["HOURLY;INTERVAL=2;BYHOUR=1;COUNT=1", null],
    ["MINUTELY;INTERVAL=2;BYMINUTE=2" + until, 120],
    ["MINUTELY;INTERVAL=2;BYMINUTE=1" + until, null],
    ["SECONDLY;INTERVAL=2;BYSECOND=2" + until, 2],
    ["SECONDLY;INTERVAL=2;BYSECOND=1" + until, null],
    ["MINUTELY;INTERVAL=150;BYHOUR=5", 18000],
    ["SECONDLY;INTERVAL=150;BYMINUTE=5", 300],
    ["MINUTELY;INTERVAL=90;BYHOUR=3", 10800],
    ["MINUTELY;INTERVAL=90;BYHOUR=3;BYMINUTE=0", 10800],
    ["HOURLY;INTERVAL=2;BYHOUR=1", null],
    ["MINUTELY;INTERVAL=2;BYMINUTE=1", null],
    ["SECONDLY;INTERVAL=2;BYSECOND=1;COUNT=1", null],
    ["HOURLY;BYMONTH=12;BYMONTHDAY=-6;BYDAY=SA;BYYEARDAY=360;BYMINUTE=5,35;BYSETPOS=-1;WKST=SU", 2100],
    ["MINUTELY;BYSECOND=3,6;BYSETPOS=2;COUNT=1", 6],
  ]
  const started = performance.now()
  for (const [rule, seconds] of cases) {
    expect(Recurrence.nextRun(start + rule, anchor)).toBe(seconds === null ? null : anchor + seconds * 1000)
  }
  expect(performance.now() - started).toBeLessThan(1500)
})

test("CO-U1 merges zoned streams, consumes independent counts and skips the spring gap", () => {
  const rule = [
    "DTSTART;TZID=America/New_York:20260308T010000",
    "RRULE:FREQ=HOURLY;COUNT=4",
    "RRULE:FREQ=MINUTELY;INTERVAL=2;BYMINUTE=1",
    "EXRULE:FREQ=MINUTELY;INTERVAL=150;BYHOUR=6;COUNT=1",
    "EXRULE:FREQ=SECONDLY;INTERVAL=2;BYSECOND=1",
    "EXDATE:20260308T070000Z",
    "RDATE;TZID=America/New_York:20260308T033000",
  ].join("\n")
  let cursor = Date.UTC(2026, 2, 8)
  for (const hour of [6, 7.5, 8, 9]) {
    const next = Date.UTC(2026, 2, 8) + hour * 3600000
    expect(Recurrence.nextRun(rule, cursor)).toBe(next)
    cursor = next
  }
  expect(Recurrence.nextRun(rule, cursor)).toBeNull()
  expect(Recurrence.nextRun(start + "SECONDLY;INTERVAL=4\nEXRULE:FREQ=SECONDLY;INTERVAL=2", anchor)).toBeNull()
  const repeated = "DTSTART;TZID=America/New_York:20261101T003000\nRRULE:FREQ=HOURLY;UNTIL=20261101T073000Z"
  expect(Recurrence.nextRun(repeated, Date.UTC(2026, 10, 1, 4, 30))).toBe(Date.UTC(2026, 10, 1, 5, 30))
  expect(Recurrence.nextRun(repeated, Date.UTC(2026, 10, 1, 5, 30))).toBe(Date.UTC(2026, 10, 1, 7, 30))
  expect(Recurrence.nextRun(start + "MINUTELY;INTERVAL=90;COUNT=4\nEXRULE:FREQ=HOURLY;INTERVAL=3", anchor + 5400000))
    .toBe(anchor + 16200000)
})

test("CO-U2 a cancelled member of an all-join settles while the sibling is pending", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const config = Config.Info.parse({ prompt_profile: { active: "base" }, mcp: {} })
    const scheduler = await PromptProfileResolver.resolveSchedulerCapability({ projectDirectory: project.path, config })
    const { packageRevision, virtualWorkflows } = scheduler
    const worker = await PromptProfileResolver.resolveWorkerCapability({
      projectDirectory: project.path, config, packageRevision, agentID: "base-developer",
    })
    const target = worker.identity.agentID
    const taskID = Identifier.ascending("task")
    const root = Session.prepareRootNext({
      kind: "root", directory: project.path, title: "Joined dispatch",
      metadata: { configOverlay: { prompt_profile: { active: packageRevision.id } } },
    })
    const now = Date.now()
    persistEstablishedTask({
      taskID, rootSession: root, now, title: "Joined dispatch", request: "Run both members", productPillar: "code",
      projectID: Instance.project.id, metadata: {}, packageRevision,
      executionCapsuleBinding: await prepareDirectoryTaskBinding({
        taskID, mode: "native", projectID: Instance.project.id, rootDirectory: project.path,
        packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now,
      }),
    })
    const team = ["first", "second"].map(name => ({
      name, target, responsibility: name, boundary: name, expected_result: name, depends_on: [],
    }))
    const toolInput = { team, join_mode: "all", dispatches: team.map(() => ({ dispatch: {
      target, work_scope: { kind: "task" },
      turn: { kind: "initial", workflow_subject: { kind: "direct" }, use_worktree: false, input: {} },
    } })) }
    const workflowBinding = selectedWorkflowBinding({ projection: { packageRevision, virtualWorkflows }, workflowID: null })
    const creator = {
      orchestratorSessionID: root.id, orchestratorMessageID: Identifier.ascending("message"),
      toolCallID: Identifier.ascending("call"), toolPartID: Identifier.ascending("part"),
    }
    const members: { sessionID: string; dispatchID: string }[] = []
    for (const [index, member] of team.entries()) {
      const child = await Session.create({ kind: worker.identity.sessionKind, parentID: root.id, title: member.name })
      const dispatchID = Identifier.ascending("artifact")
      const origin = createDispatchLineageOrigin({
        taskID, dispatchID, ...creator, toolName: "dispatch_agents", collectionMemberCount: 2, collectionMemberIndex: index,
        targetAgentID: target, projectedWorkerIdentity: worker.identity, workScope: { kind: "task" },
        workflowBinding, workflowNodeID: null, adapterInput: {},
      })
      const lineage = { origin, childSessionID: child.id }
      materializeTestDispatchCreatorOccurrence(lineage, { toolInput })
      recordTestDispatchLineage(lineage)
      await commitAcceptedDispatchDescriptor({ taskID, childSessionID: child.id, dispatchID, worker, scheduler, workflowBinding })
      members.push({ sessionID: child.id, dispatchID })
    }
    const { sessionID, dispatchID } = members[0]!
    const error = new ExecutionCancellationError({
      source: "session_prompt", message: "Cancel one member", sessionID,
      origin: createExecutionCancellationOrigin({
        actor: "user", source: "session.abort", surface: "api", targetSessionID: sessionID, taskID, reason: "Cancel one member",
      }),
    })
    const delivery = await reconcileDetachedDispatchFailure({ taskID, target, dispatchID }, { sessionID, error, executionError: error })
    expect(delivery).toBe("collection_pending")
    expect(findDispatchSettlementByDispatchID({ taskID, dispatchID })?.payload.outcome)
      .toMatchObject({ kind: "infrastructure_failure", session_id: sessionID, operation: "execute-detached-worker" })
  } })
})

test("CO-U3 queue activity can change at revision zero and on an unchanged nonzero revision", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id } = await Session.create({ kind: "assistant", title: "Inbox cursor" })
    const empty = SessionInbox.cursorForView(SessionInbox.view(id))
    expect(empty).toMatchObject({ revision: 0, parked: false, enqueue: true })
    for (const change of [{ enqueue: false }, { parked: true }]) {
      expect(SessionInbox.updateAfter(id, { ...empty, ...change })?.view)
        .toMatchObject({ revision: 0, parked: false, capabilities: { enqueue: true } })
    }
    const { view } = SessionInbox.enqueue({ sessionID: id, parts: [{ type: "text", text: "Queue" }] }, { wakeup: false })
    const cursor = SessionInbox.cursorForView(view)
    expect(SessionInbox.updateAfter(id, { ...cursor, enqueue: false })?.view).toEqual(view)
  } })
})

test("CO-U3 a new Mission opening returns the in-flight claim to its original queue", async () => {
  await using project = await memoryProject()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  const model = { providerID: "inbox-wave", modelID: "controlled-chat" }
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const missionID = "wave-inbox"
      const session = await ensureMissionSession({ missionID, defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"] })
      const sessionID = session.id
      const open = () => appendMissionExecutionClosureInTransaction({
        sessionID, missionID, operationID: crypto.randomUUID(), state: "opened", source: "mission.dispatch",
        requestID: crypto.randomUUID(), requestFingerprint: "a".repeat(64),
      })
      const first = Database.immediateTransaction(open)
      const { item } = SessionInbox.enqueue({
        sessionID, model, agent: "mission", sourceKind: "mission", parts: [{ type: "text", text: "Review current work" }],
      })
      using owner = holdPromptOwner(sessionID)
      const pending = claimAndAdmitSessionInbox({
        session, target: "next_turn", ownerGeneration: owner.generation, abort: new AbortController().signal,
      })
      Database.immediateTransaction(() => {
        appendMissionExecutionClosureInTransaction({
          sessionID, missionID, operationID: first.operationID, requestID: first.requestID,
          state: "closed", source: "mission.abort", provenance: { kind: "request", surface: "api", reason: "Stop" },
        })
        open()
      })
      await expect(pending).rejects.toThrow(`Mission execution occurrence ${first.eventID} was superseded`)
      expect(SessionInbox.state(sessionID).nextTurn.map(entry => entry.id)).toEqual([item.id])
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("CO-U4 rejected credential inspection commits a sanitized residue receipt", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    using inspection = spyOn(Auth, "inspect").mockRejectedValue(new Error("private diagnostic"))
    const result = await removeProvider({ providerID: "wave-unowned", scope: "project" })
    expect(result).toMatchObject({
      status: "committed_with_residue", credential: "residue",
      residue: [{ owner: "credential", message: "Stored credential inspection failed" }],
    })
  } })
})

test("CO-01/02 catalog retries and repairs agree on the latest engine envelope, failed scans preserve pins", async () => {
  await using project = await memoryDirectory()
  const { taskID, scope } = await createTask(project.path, "Catalog owner")
  await Instance.provide({ directory: project.path, fn: async () => {
    const publish = async () => {
      const execution = createTaskArtifactStoreExecution(scope)
      try {
        const stage = await execution.stage({ trees: ["resources"] })
        await fs.writeFile(path.join(stage.treeDirectories.resources!, "frame.png"), "frame")
        return await execution.publish(stage, {
          idempotent: true, snapshot_kind: "catalog",
          files: [{ tree: "resources", path: "frame.png", media_type: "image/png" }],
        })
      } finally {
        await execution.close()
      }
    }
    const published = await publish()
    const timeUpdated = published.manifest.created_at_ms + 5000
    recordEngineArtifact({
      taskID, kind: "expert_output", label: "Final capture", timeUpdated,
      payload: {
        artifact_type: "wave/capture", schema_version: 1,
        producer: { owner_kind: "core", component_id: "wave", operation_id: "capture" },
        payload: { resource_roles: { screenshot: 0 } }, resources: [...published.artifacts],
        observed_artifact_locators: [], source_artifact_locators: [],
      },
    })
    const sqlite = Database.Client().$client
    const entry = () => sqlite.query<{ id: string; project_id: string; subtitle: string; category: string; time_updated: number }, [string]>(
      "SELECT id,project_id,subtitle,category,time_updated FROM artifact_space_entry WHERE task_id=?",
    ).get(taskID)!
    const row = entry()
    expect(row).toMatchObject({ subtitle: "Final capture", category: "screenshot", time_updated: timeUpdated })
    expect((await publish()).snapshot).toEqual(published.snapshot)
    expect(entry()).toEqual(row)
    backfillArtifactSpaceSqlite(sqlite)
    expect(entry()).toEqual(row)
    // Pin a catalog-only identity, then interrupt the scan at its manifest.
    const separate = await publishResources(scope, [{ path: "notes.txt", mediaType: "text/plain", bytes: new Uint8Array([65]) }])
    sqlite.run("INSERT INTO artifact_space_pin SELECT id,project_id,7 FROM artifact_space_entry WHERE task_id=? AND title='notes.txt'", [taskID])
    const manifest = path.join(ProjectRuntimePaths.taskArtifactSnapshotRoot(project.path, taskID, separate.snapshot.snapshot_id), "manifest.json")
    const bytes = await fs.readFile(manifest)
    try {
      await fs.writeFile(manifest, "{")
      expect(() => backfillArtifactSpaceSqlite(sqlite)).toThrow(SyntaxError)
      await fs.unlink(manifest)
      expect(() => backfillArtifactSpaceSqlite(sqlite)).toThrow(/ENOENT/)
      expect(sqlite.query("SELECT title,time_pinned FROM artifact_space_entry e JOIN artifact_space_pin p ON e.id=p.entry_id WHERE e.task_id=?").get(taskID))
        .toEqual({ title: "notes.txt", time_pinned: 7 })
    } finally {
      await fs.writeFile(manifest, bytes)
    }
  } })
})

test("CO-03 a rolled-back catalog publication closes cleanly", async () => {
  await using project = await memoryDirectory()
  const { scope } = await createTask(project.path, "Rollback")
  await Instance.provide({ directory: project.path, fn: async () => {
    const store = createTaskArtifactStoreExecution(scope)
    const stage = await store.stage({ trees: ["resources"] })
    await fs.writeFile(path.join(stage.treeDirectories.resources!, "rollback.txt"), "abc")
    const sqlite = Database.Client().$client
    sqlite.exec("CREATE TEMP TRIGGER reject_wave BEFORE INSERT ON artifact_space_entry BEGIN SELECT RAISE(ABORT,'wave sync failure'); END")
    try {
      await expect(store.publish(stage, {
        snapshot_kind: "catalog", files: [{ tree: "resources", path: "rollback.txt", media_type: "text/plain" }],
      })).rejects.toThrow(/wave sync failure/)
    } finally {
      sqlite.exec("DROP TRIGGER temp.reject_wave")
    }
    await expect(store.close()).resolves.toBeUndefined()
  } })
})

const http = { type: "http", url: "http://127.0.0.1:12345/hook", allow_private_network: true } as const
test("CO-04 truncated JSON distinguishes unrelated metadata from a hook-specific policy", async () => {
  const decide = async (prefix: string) => {
    using response = spyOn(globalThis, "fetch").mockResolvedValue(new Response(prefix + "x".repeat(18000)))
    return await DeclarativeHooks.dispatchPluginLifecycle({
      name: "tool.execute.before", inlineHooks: { PreToolUse: [{ ...http, fail_closed: true }] },
      input: { tool: "write" }, output: { args: {} },
    })
  }
  const metadata = JSON.stringify([{ reason: "decoy", decision: "block", content: '}"[' }])
  await expect(decide(`{"metadata":${metadata},"body":"`)).rejects.toMatchObject({ causeClass: "http", httpStatus: 200 })
  await expect(decide(`{"metadata":${metadata},"hookSpecificOutput":{"decision":"deny","reason":"real"},"body":"`))
    .rejects.toMatchObject({ causeClass: "policy", reason: "real… (hook JSON output truncated at limit)" })
})

test("CO-05 an exact HTTP byte budget closes on the first pull and retains whole characters", async () => {
  let pulls = 0
  const prefix = "界".repeat(5461)
  const bytes = new TextEncoder().encode(prefix + "羽")
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++
      if (pulls === 1) controller.enqueue(bytes.subarray(0, 16384))
      else controller.close()
    },
  }, { highWaterMark: 0 })
  using response = spyOn(globalThis, "fetch").mockResolvedValue(new Response(body))
  const result = await DeclarativeHooks.executeHttpHook({ entry: http, event: "PreToolUse", payload: { event: "PreToolUse" } })
  expect({ result, pulls }).toMatchObject({ result: { exitCode: 0, stdout: prefix, truncated: true }, pulls: 1 })
})

test("CO-06 a synchronous disposer observes its ID as retiring", async () => {
  const host = ExtensionHost.create({ profile: "studio-full" })
  const id = "wave-disposer"
  let reentry: Promise<unknown> | undefined
  const next = { id, kind: "tool-group" as const, register() {} }
  await host.register({ ...next, register(ctx) {
    ctx.onDispose(() => { reentry = host.register(next).catch(error => error) })
  } })
  await host.unregister(id)
  expect(await reentry).toMatchObject({ code: "EXTENSION_ALREADY_REGISTERED" })
  expect(await host.register(next)).toMatchObject({ id, status: "registered" })
  await host.dispose()
})

test("CO-07 transport options preserve the validated total deadline and bound the phase timers", async () => {
  const total = DefaultLLMActivityPolicy.totalMs
  for (const transport of [{ timeout: false as const }, { headerTimeout: total * 3, chunkTimeout: total * 4 }]) {
    using timers = spyOn(globalThis, "setTimeout")
    const duration = await withLLMActivity({
      sessionID: "deadline", provider: "wave", model: "wave", transport,
    }, DefaultLLMActivityPolicy, new AbortController().signal, async run => {
      run.bump("first-byte")
      return timers.mock.calls.map(call => Number(call[1]))
    }, () => {})
    expect(duration[0]).toBeGreaterThan(total - 1000)
    expect(duration[0]).toBeLessThanOrEqual(total)
    expect(duration[1]).toBeLessThanOrEqual(total)
  }
})

test("CO-08 localized import errors preserve the file and original cause", async () => {
  await using project = await memoryDirectory()
  const file = path.join(project.path, "原稿.json")
  const previous = process.env.OPENCORVUS_LANG
  try {
    process.env.OPENCORVUS_LANG = "zh-CN"
    const missing = await readSessionImportFile(file).catch(error => error)
    expect(missing).toBeInstanceOf(ImportFileMissingError)
    expect(missing).toMatchObject({ name: "ImportFileMissingError", data: { file, message: "未找到导入文件：" + file }, cause: { code: "ENOENT" } })
    await fs.writeFile(file, "{")
    const invalid = await readSessionImportFile(file).catch(error => error)
    expect(invalid).toBeInstanceOf(ImportFileInvalidJsonError)
    expect(invalid).toMatchObject({ name: "ImportFileInvalidJsonError", data: { file, message: "导入文件不是有效的 JSON：" + file } })
    expect(invalid.cause).toBeInstanceOf(SyntaxError)
    process.env.OPENCORVUS_LANG = "en-US"
    await expect(readSessionImportFile(file)).rejects.toMatchObject({ data: { message: "Import file is not valid JSON: " + file } })
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_LANG
    else process.env.OPENCORVUS_LANG = previous
  }
})

test("CO-09/10 recovery compares configured paths and reads only project-owned policy", async () => {
  await using project = await memoryProject()
  const name = "wave-source"
  const target = path.join(project.path, "Source")
  await fs.mkdir(target)
  const prior = await Config.getGlobal()
  const configured = process.platform === "win32" ? target.toLowerCase() : target + path.sep
  try {
    await updateGlobalConfigPatchAtomic(() => ({ skills: { paths: [configured] }, skill_policy: { [name]: "allow" } }))
    await Instance.provide({ directory: project.path, fn: async () => {
      const effect = { names: [name], policy: "allow" as const }
      expect(await readConfigurationEffect({ kind: "market_install", target, ...effect }))
        .toMatchObject({ satisfied: true, scope: { targetConfigured: true } })
      expect((await Config.get()).skill_policy?.[name]).toBe("allow")
      const policy = { ...effect, kind: "policy" as const, projectDirectory: project.path }
      expect(await readConfigurationEffect(policy)).toMatchObject({ satisfied: false, scope: { policies: { [name]: null } } })
      await Config.updateProjectPatch({ skill_policy: { [name]: "allow" } })
      expect(await readConfigurationEffect(policy)).toMatchObject({ satisfied: true, scope: { policies: { [name]: "allow" } } })
    } })
  } finally {
    await updateGlobalConfigPatchAtomic(() => ({
      skills: { paths: prior.skills?.paths ?? null }, skill_policy: { [name]: prior.skill_policy?.[name] ?? null },
    }))
  }
})

test("CO-11 explicit executable and bare command resolve in their own search scopes", async () => {
  await using project = await memoryDirectory()
  await fs.mkdir(path.join(project.path, "bin"))
  const executable = path.join(project.path, "bin", "ls")
  await fs.writeFile(executable, "server")
  const resolve = (bin: string) => LspManager.findServerForFile(path.join(project.path, "nested", "a.co"), {
    servers: { wave: { command: [bin, "--stdio"], extensions: [".co"] } },
  }, cmd => "PATH/" + cmd, project.path)?.command
  expect(await fs.realpath(resolve("./bin/ls")![0])).toBe(await fs.realpath(executable))
  expect(resolve("ls")).toEqual(["PATH/ls", "--stdio"])
})

test("CO-12 /compact validates all prompt blocks before resolving the command", async () => {
  const sdk = {} as OpenCorvusClient
  const connection = { signal: new AbortController().signal } as AgentSideConnection
  const agent = (await ACP.init({ sdk })).create(connection, { sdk })
  try {
    const sessionId = Identifier.ascending("session")
    await expect(agent.prompt({
      sessionId, prompt: [{ type: "text", text: "/compact" }, { type: "audio", data: "AA==", mimeType: "audio/wav" }],
    })).rejects.toMatchObject({ code: -32602, data: { sessionID: sessionId, index: 1, type: "audio", supportedTypes: ACP_SUPPORTED_PROMPT_BLOCK_TYPES } })
  } finally {
    await agent.close()
  }
})

test("CO-S1 through S8 retain their parent entry points and error constructor identity", () => {
  expect(SessionInbox.cursorForView).toBeFunction()
  expect(SessionCommand.builder).toBeFunction()
  expect(formatSessionTable).toBeFunction()
  expect(SkillManager.RemoveInput.parse({ source: "catalog" })).toEqual({ source: "catalog" })
  expect(SkillManager.remove).toBeFunction()
  const error = Ownership.observationFailure({ operation: "read", code: "EIO", diagnosticPath: "." })
  expect(Ownership.Worktree.ObservationError.isInstance(error)).toBe(true)
  expect(RsiPublicationAuthority.execute).toBeFunction()
  expect(isWorkspaceReadOnlyBuiltin("read", { filePath: "a" })).toBe(true)
  expect(isWorkspaceSerializedBuiltin("write", { filePath: "a" })).toBe(true)
  expect(clip(" one   two ")).toBe("one two")
  expect(message).toBeFunction()
  expect(ACP_SUPPORTED_PROMPT_BLOCK_TYPES).toEqual(["text", "image", "resource", "resource_link"])
  expect(ACP.Agent.prototype.prompt).toBeFunction()
})

const globalScope = { scope: "global", projectID: null } as const
test("CO-14 a resumed evaluation fences a changed provider or family before candidate publication", async () => {
  await resetMemoryDatabase()
  Store.start()
  const { deployment: expected } = await GenomeRepository.ensureInitialized(globalScope)
  const { op } = Store.enqueue("edit", {
    ...globalScope, expected, idempotencyKey: "resume", title: "Test draft", path: "prompts/system.txt",
    content: "Ask for concrete examples.",
  })
  await Store.launch(op, RsiPublicationAuthority.execute)
  const saved = Database.use(db => Store.row(db, op.id))
  expect(saved).toMatchObject({ state: "rejected", result: { reasonCode: "evaluation_incomplete" } })
  for (const key of ["modelProviderID", "modelFamily"]) {
    Database.immediateTransaction(db => {
      db.update(RsiOperationTable).set({ state: "queued", basis: { ...saved.basis, [key]: "different" } })
        .where(eq(RsiOperationTable.id, op.id)).run()
    })
    await Store.launch(op, RsiPublicationAuthority.execute)
    expect(Store.get(op.id)).toMatchObject({ reasonCode: "model_identity_mismatch" })
  }
})

test("CO-13 an explicit version note matching generated text stays explicit on activation", async () => {
  await resetMemoryDatabase()
  Store.start()
  const { deployment: expected, repoPath } = await GenomeRepository.ensureInitialized(globalScope)
  const title = "Note provenance"
  const edit = { path: "prompts/system.txt", content: "Use a short example." }
  const { op } = Store.enqueue("edit", { ...globalScope, expected, idempotencyKey: "explicit", title, ...edit })
  const { tree, manifest } = prepareCandidate({
    scope: globalScope, deployment: expected, active: new Map(), global: new Map(), search: new Map(), modelFamily: "general",
    proposal: {
      kind: "propose", origin: "manual", edits: [edit], searchParent: expected.commitSha, evidenceRefs: [],
      maxTier: 4, targetModules: ["prompt"], title, hypothesis: title,
    },
  })
  tree.set("genome.json", JSON.stringify({ ...manifest, version_notes_source: "explicit" }, null, 2) + "\n")
  const sha = createGitCommitPlumbing({ repoDir: repoPath, tree, parentCommits: [], message: title })
  await Store.launch(op, async ctx => {
    Database.immediateTransaction(db => {
      db.insert(RsiGenomeGenerationTable).values({
        scope: "global", scope_key: "global", commit_sha: sha, parent_commits: [], tier: manifest.tier,
        title, origin: manifest.origin, hypothesis: title, changed_assets: manifest.changed_assets,
        version_notes: manifest.version_notes, status: "active", time_created: manifest.created_at, time_updated: Date.now(),
      }).run()
      activate(db, ctx, globalScope, sha, expected)
    })
  })
  expect(Store.get(op.id)).toMatchObject({ state: "activated" })
  const audit = Database.use(db => db.select().from(RsiAuditLogTable).where(eq(RsiAuditLogTable.commit_sha, sha)).get())
  expect(audit).toMatchObject({ summary: manifest.version_notes, details: { notesSource: "explicit" } })
})

test("CO-13 reselecting an activation is a no-op, a factory restore has its own generated receipt", async () => {
  await resetMemoryDatabase()
  Store.start()
  const { deployment: expected } = await GenomeRepository.ensureInitialized(globalScope)
  for (const targetActivationID of [expected.activationID, "factory"]) {
    const { op } = Store.enqueue("rollback", {
      ...globalScope, expected, idempotencyKey: crypto.randomUUID(), targetActivationID, reason: "Restore",
    })
    await Store.launch(op, RsiPublicationAuthority.execute)
    if (targetActivationID === expected.activationID) {
      expect(Store.get(op.id)).toMatchObject({ state: "noop", reasonCode: "no_changes" })
      expect(GenomeRepository.getPointerSync("global")!.deployment).toEqual(expected)
    } else {
      expect(Store.get(op.id)).toMatchObject({ state: "activated", reasonCode: "rolled_back" })
      expect(GenomeRepository.getPointerSync("global")!.deployment.activationID).toBe(op.id)
      const audit = Database.use(db => db.select().from(RsiAuditLogTable).where(eq(RsiAuditLogTable.commit_sha, "factory")).get())
      expect(audit?.details.notesSource).toBe("generated")
    }
  }
})

for (const { cut, policy, expected, disposition } of [
  { cut: "configuration-published", policy: undefined, expected: ["deny", "deny"], disposition: "applied" },
  { cut: "catalog-published", policy: undefined, expected: ["deny", "deny"], disposition: "applied" },
  { cut: "configuration-published", policy: ["allow", "allow"], expected: ["allow", "allow"], disposition: "superseded" },
  { cut: "catalog-published", policy: ["deny", "allow"], expected: ["deny", "allow"], disposition: "superseded" },
] as const) {
  test(`CO-10 project recovery at ${cut} after ${policy ? "policy" : "unrelated"} edits`, async () => {
    await using home = await memoryDirectory()
    const env: NodeJS.ProcessEnv = { ...process.env, OPENCORVUS_HOME: home.path }
    delete env.OPENCORVUS_TEST_HOME
    delete env.OPENCORVUS_TEST_PROCESS_ROOT
    const run = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "fixture/skill-replacement-child.ts"), ...args], {
        env, cwd: path.join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe",
      })
      const [code, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ])
      if (args[0] !== "import-cut") expect(code, stderr).toBe(0)
      return stdout.trim().split(/\r?\n/).at(-1)!
    }
    const { projectID, directory }: { projectID: string; directory: string } = JSON.parse(await run("setup"))
    const file = ConfigPaths.projectFile(directory)
    const names = ["replacement-alpha", "replacement-beta"]
    await run("import-cut", projectID, cut)
    let edited = await fs.readFile(file, "utf8")
    edited = applyEdits(edited, modify(edited, ["username"], "retained edit", {}))
    if (policy) for (const [i, name] of names.entries()) {
      edited = applyEdits(edited, modify(edited, ["skill_policy", name], policy[i], {}))
    }
    await fs.writeFile(file, edited)
    const { occurrences } = JSON.parse(await run("inspect", projectID))
    const project = parse(await fs.readFile(file, "utf8"))
    expect(project.username).toBe("retained edit")
    expect(names.map(name => project.skill_policy[name])).toEqual([...expected])
    expect(occurrences.at(-1)).toMatchObject({ terminal: "committed", configurationDisposition: disposition })
  }, 120000)
}
