import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { Ripgrep } from "../src/file/ripgrep"
import { Config } from "../src/config/config"
import { DeclarativeHooks } from "../src/hooks"
import { dispatchRuntimeDeclarativeHook, hasRuntimeDeclarativeHooksForEvent } from "../src/hooks/dispatch"
import { Instance } from "../src/project/instance"
import { Project } from "../src/project/project"
import { Database, eq } from "../src/storage/db"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { ProtocolEventTable } from "../src/protocol/protocol.sql"
import { MessageTable, PartTable, SessionTable } from "../src/session/session.sql"
import type { Message } from "../src/session/message"
import { publishEngineArtifactResources } from "../src/task-artifact/store"
import { ArtifactIntegrityError } from "../src/task-artifact/contracts"
import { ArtifactReadNotFoundError } from "../src/artifact-catalog/engine-read"
import { readTaskArtifact, readTaskArtifactBytes } from "../src/artifact-catalog/read"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import { ExpertSquadRegistry } from "../src/expert-squad/registry"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { projectMissionTurnArtifacts } from "../src/conversation/turn-artifacts"
import { ConversationTurnArtifactSummary } from "../src/engine/model"
import { TaskControlDriver } from "../src/engine/task-control-driver"
import { recoverStartedTaskProjects } from "../src/engine/host-recovery"
import * as VcsStatus from "../src/project/vcs-status"
import { Worktree } from "../src/worktree"
import { captureManagedRemovalPlan, removeManagedProjectWorktreeDirectory } from "../src/worktree/removal"
import { WorktreeGC } from "../src/worktree/gc"
import { PublishableInteractiveArtifactToolPayload } from "../src/interactive-artifact/schema"
import * as TypeScriptService from "../src/lsp/typescript-service"
import { QuickNoteRoutes } from "../src/quicknote/routes"
import { Server } from "../src/server/server"
import { Session } from "../src/session"
import { Identifier } from "../src/id/id"
import { tmpdir as createTempProject } from "./fixture/fixture"

async function runGit(cwd: string, args: string[]) {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  if (exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${stderr}`)
  return stdout
}

describe("Round 17 (Slices BM–BP) backend root-cause contract tests", () => {
  test("BN-01: Ripgrep classifies oversized regexes and rejects invalid regexes even on empty-matching globs", async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), "r17-bn01-"))
    try {
      await fs.writeFile(path.join(dir, "sample.ts"), "export const needle = 42\n", "utf8")

      // 1. Oversized regex exceeding ripgrep's compiled regex size limit -> InvalidQueryError(regex)
      const hugePattern = "a{99999999}"
      await expect(Ripgrep.searchHost({ cwd: dir, pattern: hugePattern })).rejects.toMatchObject({
        name: "RipgrepInvalidQueryError",
        data: { kind: "regex" },
      })

      // 2. Invalid regex paired with an empty-matching glob still throws InvalidQueryError(regex)
      await expect(
        Ripgrep.searchHost({ cwd: dir, pattern: "(unclosed", glob: ["*.definitely-not-present"] }),
      ).rejects.toMatchObject({
        name: "RipgrepInvalidQueryError",
        data: { kind: "regex" },
      })

      // 3. Valid regex paired with an empty-matching glob cleanly returns []
      await expect(
        Ripgrep.searchHost({ cwd: dir, pattern: "needle", glob: ["*.definitely-not-present"] }),
      ).resolves.toEqual([])

      // 4. Valid regex matching sample.ts returns the exact line
      const hits = await Ripgrep.searchHost({ cwd: dir, pattern: "needle", glob: ["*.ts"] })
      expect(hits).toHaveLength(1)
      expect(hits[0]?.path.text).toBe("sample.ts")
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 30_000)

  test("BO-01: mixed valid + invalid inline project hooks fail-close when project is trusted and skip when untrusted", async () => {
    await using project = await createTempProject({ git: true })
    const projectConfigDir = path.join(project.path, ".opencorvus")
    await fs.mkdir(projectConfigDir, { recursive: true })
    await fs.writeFile(
      path.join(projectConfigDir, "opencorvus.jsonc"),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              { name: "valid-noop", matcher: "never_matches_tool", command: "echo ok" },
              { name: "broken-matcher", matcher: "/[unterminated/", command: "echo bad" },
            ],
          },
        },
        null,
        2,
      ),
      "utf8",
    )

    const priorGlobal = await Config.getGlobal()
    const priorTrusted = priorGlobal.trusted_hook_projects ?? []
    try {
      // Untrusted project: mixed invalid project inline hooks must NOT fail-close execution.
      await Config.updateGlobalPatch({ trusted_hook_projects: priorTrusted.filter((item) => !Project.samePath(item, project.path)) })
      Config.state.resetAll()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const result = await dispatchRuntimeDeclarativeHook({
            name: "tool.execute.before",
            projectDir: project.path,
            input: { tool: "read", sessionID: "ses_r17_untrusted" },
            output: { args: {} },
          })
          expect(result.skippedUntrustedSources).toContain("project:config.hooks")
        },
      })

      // Trusted project: mixed invalid project inline hooks MUST fail-close with configuration error.
      await Config.updateGlobalPatch({ trusted_hook_projects: [...priorTrusted, project.path] })
      Config.state.resetAll()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          expect(
            await hasRuntimeDeclarativeHooksForEvent({ event: "PreToolUse", toolName: "read", projectDir: project.path }),
          ).toBe(true)
          await expect(
            dispatchRuntimeDeclarativeHook({
              name: "tool.execute.before",
              projectDir: project.path,
              input: { tool: "read", sessionID: "ses_r17_trusted" },
              output: { args: {} },
            }),
          ).rejects.toMatchObject({
            name: "DeclarativeHookBlockedError",
            causeClass: "configuration",
          })
        },
      })
    } finally {
      await Config.updateGlobalPatch({ trusted_hook_projects: priorTrusted })
      Config.state.resetAll()
    }
  }, 30_000)

  test("BM-03: caller artifact locator mismatches map to ArtifactReadNotFoundError while real disk tampering stays ArtifactIntegrityError", async () => {
    await using project = await createTempProject({ git: true })
    const payload = "Audit fixture bm-03\r\n"

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const rootSession = await Session.create({ kind: "root", title: "BM-03 Artifact Task" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.use((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: rootSession.id,
              product_pillar: "code",
              title: "BM-03 Artifact Task",
              request: "Publish deliverable",
              time_created: now,
            })
            .run()
        })

        const stageDir = path.join(ProjectRuntimePaths.taskRoot(project.path, taskID), "source-inputs")
        await fs.mkdir(stageDir, { recursive: true })
        const filePath = path.join(stageDir, "deliverable.txt")
        await fs.writeFile(filePath, payload, "utf8")

        const authority = { projectID: Instance.project.id, projectDirectory: project.path, taskID }
        const published = await publishEngineArtifactResources({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          producer: {
            owner_kind: "core",
            component_id: "r17-bm03-contract",
            operation_id: "publish-deliverable",
          },
          files: [{ sourcePath: filePath, resourcePath: "deliverable.txt", mediaType: "text/plain" }],
        })
        const publishedRef = published.artifacts[0]!

        // Exact locator succeeds
        const ok = await readTaskArtifactBytes({
          authority,
          read: { locator: { source: "task_artifact_resource", ref: publishedRef }, byte_offset: 0, max_bytes: 1024 },
        })
        expect(Buffer.from(ok.bytes).toString("utf8")).toBe(payload)

        // Mutated caller locator fields -> ArtifactReadNotFoundError (HTTP 404)
        const mismatches = [
          { ...publishedRef, sha256: "0".repeat(64) },
          { ...publishedRef, bytes: publishedRef.bytes + 1 },
          { ...publishedRef, path: "gone.txt" },
          { ...publishedRef, media_type: "application/octet-stream" },
          { ...publishedRef, snapshot: { ...publishedRef.snapshot, manifest_sha256: "0".repeat(64) } },
        ]
        for (const badRef of mismatches) {
          await expect(
            readTaskArtifact({
              authority,
              read: {
                delivery: "inline",
                locator: { source: "task_artifact_resource", ref: badRef },
                byte_offset: 0,
                max_bytes: 1024,
              },
            }),
          ).rejects.toBeInstanceOf(ArtifactReadNotFoundError)
        }

        await expect(
          readTaskArtifact({
            authority,
            read: {
              delivery: "inline",
              locator: {
                source: "task_artifact_snapshot",
                snapshot: { ...publishedRef.snapshot, manifest_sha256: "0".repeat(64) },
              },
              byte_offset: 0,
              max_bytes: 1024,
            },
          }),
        ).rejects.toBeInstanceOf(ArtifactReadNotFoundError)

        // Tamper actual stored bytes on disk -> genuine ArtifactIntegrityError (NOT ArtifactReadNotFoundError, NOT LocatorMismatch)
        const snapshotRoot = ProjectRuntimePaths.taskArtifactSnapshotRoot(
          project.path,
          taskID,
          publishedRef.snapshot.snapshot_id,
        )
        const storedFile = path.join(snapshotRoot, publishedRef.tree, publishedRef.path)
        await fs.chmod(storedFile, 0o600).catch(() => undefined)
        await fs.writeFile(storedFile, "TAMPERED BYTES ON DISK", "utf8")
        try {
          await readTaskArtifactBytes({
            authority,
            read: { locator: { source: "task_artifact_resource", ref: publishedRef }, byte_offset: 0, max_bytes: 1024 },
          })
          throw new Error("Expected ArtifactIntegrityError on tampered snapshot file")
        } catch (error) {
          expect(error).toBeInstanceOf(ArtifactIntegrityError)
        }
      },
    })
  }, 30_000)

  test("BO-03: missing external expert squad revision throws typed ExternalExpertSquadPackageRevisionUnavailableError", async () => {
    const missingDigest = "1".repeat(64)
    await expect(ExpertSquadRegistry.loadPackageRevisionSnapshot(missingDigest)).rejects.toMatchObject({
      name: "ExternalExpertSquadPackageRevisionUnavailableError",
      reason: "missing",
      expectedPackageDigest: missingDigest,
    })

    await expect(
      PromptProfileResolver.resolveExternalPackageRevisionSnapshot({
        activeRevision: {
          scope: "project",
          projectID: "prj_r17",
          namespace: "builtin",
          id: "academic-paper-review",
          version: "2026.10.14.1",
          packageDigest: "2".repeat(64),
        },
        expectedPackageDigest: missingDigest,
      }),
    ).rejects.toMatchObject({
      name: "ExternalExpertSquadPackageRevisionUnavailableError",
      reason: "missing",
    })
  })

  test("BM-04: projectMissionTurnArtifacts sets catalogAvailable=true for live children and false for deleted children", async () => {
    await using project = await createTempProject({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const now = Date.now()
        const missionSessionID = Identifier.ascending("session")
        const liveTaskID = Identifier.ascending("task")
        const deletedTaskID = Identifier.ascending("task")
        const liveSettlementID = Identifier.ascending("protocol_event")
        const deletedSettlementID = Identifier.ascending("protocol_event")
        const liveDeliveryID = Identifier.ascending("protocol_event")
        const deletedDeliveryID = Identifier.ascending("protocol_event")
        const deletedTombstoneID = Identifier.ascending("protocol_event")
        const userMsgLive = Identifier.ascending("message")
        const asstMsgLive = Identifier.ascending("message")
        const userMsgDeleted = Identifier.ascending("message")
        const asstMsgDeleted = Identifier.ascending("message")

        const userData = (eventID: string, created: number): Omit<Message.User, "id" | "sessionID"> => ({
          role: "user",
          author: "user",
          agent: "mission",
          model: { providerID: "test", modelID: "test" },
          time: { created },
          extra: { wake_reason: { source: "scheduler.message", messageKind: "notification", eventID } },
        })
        const replyData = (parentID: string, created: number): Omit<Message.Assistant, "id" | "sessionID"> => ({
          role: "assistant",
          author: "agent",
          agent: "mission",
          parentID,
          providerID: "test",
          modelID: "test",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created },
        })
        const liveReply = replyData(userMsgLive, now + 11)
        const deletedReply = replyData(userMsgDeleted, now + 13)
        Database.transaction((db) => {
          db.insert(SessionTable)
            .values({
              id: missionSessionID,
              project_id: Instance.project.id,
              slug: "bm04-mission",
              directory: project.path,
              title: "BM-04 Mission",
              version: "1",
              kind: "mission",
              metadata: {
                mission: {
                  id: "bm04-mission",
                  channelKey: "mission:bm04-mission",
                  cwd: project.path,
                  productPillar: "code",
                  visibleExpertSquadIDs: ["base"],
                },
              },
              time_created: now,
              time_updated: now,
            })
            .run()
          for (const [id, title] of [
            [liveTaskID, "Live Child"],
            [deletedTaskID, "Deleted Child"],
          ] as const) {
            db.insert(EngineTaskTable)
              .values({
                id,
                project_id: Instance.project.id,
                product_pillar: "code",
                title,
                request: title,
                time_created: now,
              })
              .run()
          }
          db.insert(ProtocolEventTable)
            .values([
              {
                id: liveSettlementID,
                kind: "event",
                source: "engine",
                project_id: Instance.project.id,
                aggregate_type: "task",
                aggregate_id: liveTaskID,
                seq: 1,
                type: "task.settled",
                payload: { status: "settled" },
                emitted_at: now,
              },
              {
                id: deletedSettlementID,
                kind: "event",
                source: "engine",
                project_id: Instance.project.id,
                aggregate_type: "task",
                aggregate_id: deletedTaskID,
                seq: 1,
                type: "task.settled",
                payload: { status: "settled" },
                emitted_at: now + 1,
              },
              {
                id: deletedTombstoneID,
                kind: "event",
                source: "engine",
                project_id: Instance.project.id,
                aggregate_type: "task",
                aggregate_id: deletedTaskID,
                seq: 2,
                type: "task.deleted",
                payload: { task_id: deletedTaskID },
                emitted_at: now + 2,
              },
              {
                id: liveDeliveryID,
                kind: "command",
                source: "scheduler",
                project_id: Instance.project.id,
                aggregate_type: "session",
                aggregate_id: missionSessionID,
                seq: 1,
                type: "scheduler.message",
                causation_id: liveSettlementID,
                payload: {
                  protocol: "scheduler-message-v4",
                  invocation_id: "inv_live_bm04",
                  thread_id: "thr_bm04",
                  source_settlement_event_id: liveSettlementID,
                  source_body_sha256: "a".repeat(64),
                  subject: "Live child settled",
                  message_kind: "notification",
                },
                emitted_at: now + 3,
              },
              {
                id: deletedDeliveryID,
                kind: "command",
                source: "scheduler",
                project_id: Instance.project.id,
                aggregate_type: "session",
                aggregate_id: missionSessionID,
                seq: 2,
                type: "scheduler.message",
                causation_id: deletedSettlementID,
                payload: {
                  protocol: "scheduler-message-v4",
                  invocation_id: "inv_deleted_bm04",
                  thread_id: "thr_bm04",
                  source_settlement_event_id: deletedSettlementID,
                  source_body_sha256: "b".repeat(64),
                  subject: "Deleted child settled",
                  message_kind: "notification",
                },
                emitted_at: now + 4,
              },
            ])
            .run()
          db.insert(MessageTable)
            .values([
              {
                id: userMsgLive,
                session_id: missionSessionID,
                time_created: now + 10,
                time_updated: now + 10,
                data: userData(liveDeliveryID, now + 10),
              },
              {
                id: asstMsgLive,
                session_id: missionSessionID,
                time_created: now + 11,
                time_updated: now + 11,
                data: liveReply,
              },
              {
                id: userMsgDeleted,
                session_id: missionSessionID,
                time_created: now + 12,
                time_updated: now + 12,
                data: userData(deletedDeliveryID, now + 12),
              },
              {
                id: asstMsgDeleted,
                session_id: missionSessionID,
                time_created: now + 13,
                time_updated: now + 13,
                data: deletedReply,
              },
            ])
            .run()
          db.insert(PartTable)
            .values([
              {
                id: Identifier.ascending("part"),
                message_id: asstMsgLive,
                time_created: now + 11,
                time_updated: now + 11,
                data: { type: "text", text: "Live child reported." },
              },
              {
                id: Identifier.ascending("part"),
                message_id: asstMsgDeleted,
                time_created: now + 13,
                time_updated: now + 13,
                data: { type: "text", text: "Deleted child reported." },
              },
            ])
            .run()
          for (const [id, reply] of [[asstMsgLive, liveReply], [asstMsgDeleted, deletedReply]] as const) {
            const completed = reply.time.created + 1
            const data: typeof reply = { ...reply, finish: "stop", time: { ...reply.time, completed } }
            db.update(MessageTable).set({ data, time_updated: completed }).where(eq(MessageTable.id, id)).run()
          }
        })

        const projected = projectMissionTurnArtifacts({ sessionIDs: [missionSessionID] })
        expect(projected).toHaveLength(2)
        expect(projected.map((item) => ConversationTurnArtifactSummary.parse(item))).toMatchObject([
          { task: { id: liveTaskID, status: "settled", catalogAvailable: true } },
          { task: { id: deletedTaskID, status: "settled", catalogAvailable: false } },
        ])
      },
    })
  })

  test("BM-05: startup recovery result reports missionCoalesced and missionDeferred and driver classifies coalesced admissions", async () => {
    const emptyRecovery = await recoverStartedTaskProjects({
      directories: ["proj-a"],
      initializeProject: async () => undefined,
    })
    expect(emptyRecovery).toEqual({
      attempted: 1,
      initialized: 1,
      missionAttempted: 0,
      missionWoken: 0,
      missionCompleted: 0,
      missionCoalesced: 0,
      missionDeferred: 0,
      failures: [],
    })

    let releaseScan!: () => void
    const holdScan = new Promise<void>((resolve) => {
      releaseScan = resolve
    })
    const driver = new TaskControlDriver({
      scan: async () => {
        await holdScan
        return { activated: 1 }
      },
      setTimer: () => ({ cancel() {} }),
    })
    try {
      const first = driver.requestWithAdmission("ses_bm05")
      const second = await driver.requestWithAdmission("ses_bm05")
      expect(second).toEqual({ status: "coalesced" })
      releaseScan()
      // Second coalesced request incremented revision, driving one follow-up pass to fixpoint.
      expect(await first).toEqual({ status: "admitted", activated: 2 })
    } finally {
      driver.dispose()
    }
  })

  test("BN-02: GET /vcs staged summary count matches GET /vcs/status and staged diff on staged renames", async () => {
    await using project = await createTempProject({ git: true })
    await fs.writeFile(path.join(project.path, "alpha.txt"), "same content line 1\nsame content line 2\n", "utf8")
    await fs.writeFile(path.join(project.path, "beta.txt"), "before\n", "utf8")
    await runGit(project.path, ["add", "."])
    await runGit(project.path, ["commit", "-m", "initial"])

    // Stage an exact rename plus a staged modification
    await runGit(project.path, ["mv", "alpha.txt", "alpha-renamed.txt"])
    await fs.writeFile(path.join(project.path, "beta.txt"), "after\n", "utf8")
    await runGit(project.path, ["add", "beta.txt"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const [summary, entries] = await Promise.all([VcsStatus.info(), VcsStatus.status()])
        const stagedEntries = entries.filter((entry) => entry.staged)
        // Rename splits into D alpha.txt + A alpha-renamed.txt, plus M beta.txt => 3 physical staged paths
        expect(stagedEntries).toHaveLength(3)
        expect(summary.staged).toBe(stagedEntries.length)
      },
    })
  }, 30_000)

  test("BN-03 & BN-04: concurrent sandbox change classifies as stale_snapshot (409) and GC inspect exposes present durable sandboxes", async () => {
    await using project = await createTempProject({ git: true })
    await fs.writeFile(path.join(project.path, "README.md"), "hello\n", "utf8")
    await runGit(project.path, ["add", "."])
    await runGit(project.path, ["commit", "-m", "init"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const first = await Worktree.create({ name: `r17-bn03-a-${Date.now()}` })
        // BN-04: present durable sandbox must be visible in WorktreeGC.inspect and /project/current/cleanup-candidates
        const gcPlan = await WorktreeGC.inspect()
        expect(gcPlan.preservations).toContainEqual(
          expect.objectContaining({
            projectID: Instance.project.id,
            directory: first.directory,
            reason: "durable-sandbox-owner",
          }),
        )

        const cleanupRes = await Server.App().request(
          `http://localhost/project/current/cleanup-candidates?directory=${encodeURIComponent(project.path)}`,
        )
        expect(cleanupRes.status).toBe(200)
        const cleanupBody = (await cleanupRes.json()) as {
          worktreeGCPreservations: Array<{ reason: string; directory?: string }>
        }
        expect(cleanupBody.worktreeGCPreservations).toContainEqual(
          expect.objectContaining({
            reason: "durable-sandbox-owner",
            directory: first.directory,
          }),
        )

        // BN-03: capture removal plan, mutate project sandbox list concurrently, verify stale_snapshot classification
        const plan = await captureManagedRemovalPlan({
          projectID: Instance.project.id,
          occurrenceID: first.occurrenceID,
          directory: first.directory,
          releaseSandboxOwnership: true,
        })
        const second = await Worktree.create({ name: `r17-bn03-b-${Date.now()}` })
        const staleOutcome = await removeManagedProjectWorktreeDirectory({
          projectID: Instance.project.id,
          occurrenceID: first.occurrenceID,
          directory: first.directory,
          plan,
          releaseSandboxOwnership: true,
        })
        expect(staleOutcome).toMatchObject({
          directory: first.directory,
          removed: false,
          reason: "stale_snapshot",
        })

        // Clean up both worktrees via public removal using fresh occurrenceIDs
        await Worktree.remove({ directory: first.directory, occurrenceID: first.occurrenceID })
        await Worktree.remove({ directory: second.directory, occurrenceID: second.occurrenceID })
      },
    })
  }, 60_000)

  test("BN-07: PublishableInteractiveArtifactToolPayload reports leaf limits once and retains cross-field table checks", () => {
    const oversizedCode = PublishableInteractiveArtifactToolPayload.safeParse({
      schemaVersion: "1",
      title: "Too large",
      content: {
        renderer: "code@1",
        language: "typescript",
        source: "x".repeat(1_000_001),
      },
    })
    expect(oversizedCode.success).toBe(false)
    if (!oversizedCode.success) {
      const sourceIssues = oversizedCode.error.issues.filter(
        (issue) => issue.path.join(".") === "content.source",
      )
      expect(sourceIssues).toHaveLength(1)
      expect(sourceIssues[0]?.code).toBe("too_big")
    }

    const badTable = PublishableInteractiveArtifactToolPayload.safeParse({
      schemaVersion: "1",
      title: "Bad table",
      content: {
        renderer: "table@1",
        columns: [{ id: "name", label: "Name", dataType: "string" }],
        rows: [{ name: "ok", undeclared: "nope" }],
      },
    })
    expect(badTable.success).toBe(false)
    if (!badTable.success) {
      expect(badTable.error.issues).toHaveLength(1)
      expect(badTable.error.issues[0]?.path.join(".")).toBe("content.rows.0.undeclared")
    }

    const validBoundary = PublishableInteractiveArtifactToolPayload.safeParse({
      schemaVersion: "1",
      title: "Valid code",
      content: {
        renderer: "code@1",
        language: "typescript",
        source: "export const ok = true\n",
      },
    })
    expect(validBoundary.success).toBe(true)
  })

  test("BN-08: workspaceProblems preserves diagnosticStatus for unversioned and timed-out clean files", async () => {
    const root = await fs.mkdtemp(path.join(tmpdir(), "r17-bn08-"))
    try {
      const a = path.join(root, "unversioned-clean.ts")
      const b = path.join(root, "timed-out.ts")
      const c = path.join(root, "received-clean.ts")
      const d = path.join(root, "unversioned-error.ts")
      await Promise.all([
        fs.writeFile(a, "export const a = 1\n"),
        fs.writeFile(b, "export const b = 2\n"),
        fs.writeFile(c, "export const c = 3\n"),
        fs.writeFile(d, "export const d: number = 'bad'\n"),
      ])

      const result = await TypeScriptService.workspaceProblems(root, {
        paths: [a, b, c, d],
        async inspect(file) {
          const base = path.basename(file)
          if (base === "unversioned-clean.ts") {
            return { diagnostics: [], totalErrors: 0, totalWarnings: 0, status: "ok", incomplete: true, diagnosticStatus: "unversioned" }
          }
          if (base === "timed-out.ts") {
            return { diagnostics: [], totalErrors: 0, totalWarnings: 0, status: "ok", incomplete: true, diagnosticStatus: "timeout" }
          }
          if (base === "received-clean.ts") {
            return { diagnostics: [], totalErrors: 0, totalWarnings: 0, status: "ok", incomplete: false, diagnosticStatus: "received" }
          }
          return {
            diagnostics: [{ line: 1, character: 14, endLine: 1, endCharacter: 15, severity: "error", message: "Type mismatch" }],
            totalErrors: 1,
            totalWarnings: 0,
            status: "ok",
            incomplete: true,
            diagnosticStatus: "unversioned",
          }
        },
      })

      expect(result.incomplete).toBe(true)
      expect(result.totalErrors).toBe(1)
      expect(result.files).toEqual([
        { path: "unversioned-clean.ts", diagnostics: [], errors: 0, warnings: 0, diagnosticStatus: "unversioned" },
        { path: "timed-out.ts", diagnostics: [], errors: 0, warnings: 0, diagnosticStatus: "timeout" },
        {
          path: "unversioned-error.ts",
          diagnostics: [{ line: 1, character: 14, endLine: 1, endCharacter: 15, severity: "error", message: "Type mismatch" }],
          errors: 1,
          warnings: 0,
          diagnosticStatus: "unversioned",
        },
      ])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  test("BO-04: GET /api/v1/notes filters by ?query= case-insensitively and rejects unsupported search params with 400", async () => {
    await using project = await createTempProject({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = QuickNoteRoutes()
        const create = async (content: string) => {
          const res = await app.request("http://localhost/notes", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content }),
          })
          expect(res.status).toBe(200)
          return ((await res.json()) as { data: { note_id: string } }).data.note_id
        }

        const id1 = await create('BO-QUICK 水星 42 %_"')
        const id2 = await create('BO-QUICK 水星 42 %_"')
        const id3 = await create("Unrelated Alpha Draft")

        const allRes = await app.request("http://localhost/notes")
        expect(allRes.status).toBe(200)
        expect(((await allRes.json()) as { data: Array<{ id: string }> }).data.map((item) => item.id)).toEqual([
          id1,
          id2,
          id3,
        ])

        const cjkRes = await app.request(`http://localhost/notes?query=${encodeURIComponent("水星")}`)
        expect(cjkRes.status).toBe(200)
        expect(((await cjkRes.json()) as { data: Array<{ id: string }> }).data.map((item) => item.id)).toEqual([
          id1,
          id2,
        ])

        const caseRes = await app.request("http://localhost/notes?query=bo-quick")
        expect(caseRes.status).toBe(200)
        expect(((await caseRes.json()) as { data: Array<{ id: string }> }).data.map((item) => item.id)).toEqual([
          id1,
          id2,
        ])

        const missRes = await app.request("http://localhost/notes?query=missingzzzz")
        expect(missRes.status).toBe(200)
        expect(((await missRes.json()) as { data: unknown[] }).data).toEqual([])

        // Unsupported query keys and blank query return typed HTTP 400
        for (const badUrl of [
          "http://localhost/notes?q=bo_absent",
          "http://localhost/notes?search=bo_absent",
          "http://localhost/notes?query=%20%20",
        ]) {
          const badRes = await app.request(badUrl)
          expect(badRes.status).toBe(400)
        }
      },
    })
  })
})
