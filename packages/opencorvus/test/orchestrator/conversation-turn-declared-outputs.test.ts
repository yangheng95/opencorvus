import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import {
  artifactCatalogAuthority,
  exactEngineArtifactLocator,
  readTaskArtifact,
  readTaskArtifactCatalog,
  searchTaskArtifacts,
} from "../../src/artifact-catalog"
import {
  projectDeclaredTurnOutputs,
  resolveCompletionArtifactEntries,
} from "../../src/conversation/turn-artifacts"
import { ensureMissionSession } from "../../src/mission/session"
import { SessionWake } from "../../src/session/wake"
import { SessionConversationHydration } from "../../src/engine/model"
import { recordEngineArtifact } from "../../src/engine/artifact"
import { EngineTaskTable } from "../../src/engine/engine.sql"
import { recordDesignResourceManifest } from "../../src/frontend-design/design-resource-manifest"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { ProtocolStore } from "../../src/protocol/store"
import { Session } from "../../src/session"
import { Database } from "../../src/storage/db"
import { Server } from "../../src/server/server"
import { createTaskArtifactStoreExecution } from "../../src/task-artifact/store"
import { createToolExecutionSurface } from "../../src/tool/execution-surface"
import type { TaskToolExecutionScope } from "../../src/tool/task-tool-execution-scope"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

async function taskFixture(directory: string): Promise<{ taskID: string; scope: TaskToolExecutionScope }> {
  return Instance.provide({
    directory,
    fn: async () => {
      const session = await Session.create({ kind: "root", title: "Declared output projection" })
      const taskID = Identifier.ascending("task")
      const now = Date.now()
      Database.transaction((db) => {
        db
          .insert(EngineTaskTable)
          .values({
            id: taskID,
            project_id: Instance.project.id,
            session_id: session.id,
            source: "test",
            product_pillar: "code",
            title: "Project Agent outputs",
            request: "Project exact Agent-declared outputs",
            priority: "normal",
            time_created: now,
          })
          .run()
      })
      return {
        taskID,
        scope: Object.freeze({
          packageToolRef: null,
          kind: "task",
          projectID: Instance.project.id,
          projectDirectory: directory,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(directory, taskID),
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          toolCallID: Identifier.ascending("tool"),
          toolPartID: Identifier.ascending("part"),
          executionSurface: createToolExecutionSurface({
            toolIDs: ["artifact_snapshot", "artifact_publish"],
            permission: [],
          }),
          owner: Object.freeze({
            kind: "projected-worker",
            expertSquadID: "base",
            packageRevision: {
              scope: "built_in" as const,
              projectID: null,
              namespace: "builtin",
              id: "base",
              version: "1.0.0",
              packageDigest: "c".repeat(64),
            },
            agentID: "base-developer",
            projectionHash: "a".repeat(64),
            workerTurnDescriptorID: Identifier.ascending("artifact"),
            workerTurnDescriptorHash: "b".repeat(64),
          }),
        }),
      }
    },
  })
}

async function publishFiles(scope: TaskToolExecutionScope) {
  const files = [
    { path: "docs/result.md", mediaType: "text/markdown", bytes: Buffer.from("# Result\n") },
    { path: "src/result.ts", mediaType: "text/plain", bytes: Buffer.from("export const result = true\n") },
  ] as const
  const store = createTaskArtifactStoreExecution(scope)
  try {
    const stage = await store.stage({ trees: ["deliverables"] })
    for (const file of files) {
      const target = path.join(stage.treeDirectories.deliverables!, file.path)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, file.bytes)
    }
    return await store.publish(stage, {
      snapshot_kind: "catalog",
      files: files.map((file) => ({ tree: "deliverables", path: file.path, media_type: file.mediaType })),
    })
  } finally {
    await store.close()
  }
}

async function publishResourceBatch(scope: TaskToolExecutionScope, prefix: string, count: number) {
  const files = Array.from({ length: count }, (_, index) => ({
    path: `${prefix}/resource-${index.toString().padStart(2, "0")}.txt`,
    mediaType: "text/plain",
    bytes: Buffer.from(`${prefix}-${index}\n`),
  }))
  const store = createTaskArtifactStoreExecution(scope)
  try {
    const stage = await store.stage({ trees: ["deliverables"] })
    for (const file of files) {
      const target = path.join(stage.treeDirectories.deliverables!, file.path)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, file.bytes)
    }
    return await store.publish(stage, {
      snapshot_kind: "catalog",
      files: files.map((file) => ({ tree: "deliverables", path: file.path, media_type: file.mediaType })),
    })
  } finally {
    await store.close()
  }
}

describe("Conversation Agent-declared output projection", () => {
  test("keeps Task Artifact resource membership frozen across paginated catalog reads", async () => {
    await using project = await memoryProject()
    const task = await taskFixture(project.path)
    await publishResourceBatch(task.scope, "initial", 30)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const authority = artifactCatalogAuthority(task.taskID)
        const search = {
          kinds: ["task_artifact_resource" as const],
          version_scope: "all" as const,
          sort: "oldest" as const,
          limit: 10,
        }
        const first = await searchTaskArtifacts({ authority, search })
        expect(first).toMatchObject({ filtered_total: 30, catalog_complete: true })
        expect(first.entries).toHaveLength(10)
        expect(first.next_cursor).toEqual(expect.any(String))

        await publishResourceBatch(task.scope, "later", 1)
        const frozenEntries = [...first.entries]
        let cursor = first.next_cursor
        while (cursor) {
          const page = await searchTaskArtifacts({ authority, search: { ...search, cursor } })
          expect(page.filtered_total).toBe(30)
          frozenEntries.push(...page.entries)
          cursor = page.next_cursor
        }
        expect(frozenEntries).toHaveLength(30)
        expect(
          frozenEntries.every(
            (entry) => entry.locator.source === "task_artifact_resource" && entry.locator.ref.path.startsWith("initial/"),
          ),
        ).toBe(true)

        const refreshed = await searchTaskArtifacts({ authority, search: { ...search, limit: 100 } })
        expect(refreshed).toMatchObject({ filtered_total: 31, next_cursor: null })
        expect(refreshed.entries).toHaveLength(31)
      },
    })
  }, 120_000)

  test("projects ordered resources and whole snapshots from the same verified publication", async () => {
    await using project = await memoryProject()
    const task = await taskFixture(project.path)
    const publication = await publishResourceBatch(task.scope, "reports", 3)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const authority = artifactCatalogAuthority(task.taskID)
        const catalog = await readTaskArtifactCatalog(authority)
        const first = publication.artifacts[0]!
        const last = publication.artifacts[2]!
        const locators = [
          { source: "task_artifact_resource", ref: last },
          { source: "task_artifact_snapshot", snapshot: publication.snapshot },
          { source: "task_artifact_resource", ref: first },
        ] as const
        const outputs = projectDeclaredTurnOutputs({ catalog, locators })
        expect(outputs.map((output) => output.declarationLocator)).toEqual([...locators])
        expect(outputs.map((output) => output.resources)).toEqual([[last], [...publication.artifacts], [first]])
        expect(outputs.map((output) => output.producer)).toEqual(locators.map(() => publication.manifest.producer))
      },
    })
  })

  test("preserves every selected producer declaration when their exact resources repeat", async () => {
    await using project = await memoryProject()
    const task = await taskFixture(project.path)
    const publication = await publishFiles(task.scope)
    const engineLocators = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const implementationArtifactID = recordEngineArtifact({
          taskID: task.taskID,
          kind: "expert_output",
          label: "Implementation delivery",
          payload: {
            artifact_type: "base/development-report",
            schema_version: 1,
            producer: publication.manifest.producer,
            payload: {
              changed_paths: publication.artifacts.map((resource) => resource.path),
              implemented_behavior: "Projects exact producer-declared outputs.",
            },
            resources: publication.artifacts,
            observed_artifact_locators: [],
            source_artifact_locators: [],
          },
        })
        const reviewArtifactID = recordEngineArtifact({
          taskID: task.taskID,
          kind: "expert_output",
          label: "Review delivery",
          payload: {
            artifact_type: "base/review-report",
            schema_version: 1,
            producer: {
              ...publication.manifest.producer,
              agent_id: "base-reviewer",
              projection_hash: "b".repeat(64),
            },
            payload: { verdict: "accepted" },
            resources: publication.artifacts,
            observed_artifact_locators: [],
            source_artifact_locators: [],
          },
        })
        return [
          exactEngineArtifactLocator({ taskID: task.taskID, artifactID: implementationArtifactID }),
          exactEngineArtifactLocator({ taskID: task.taskID, artifactID: reviewArtifactID }),
        ]
      },
    })
    const snapshotLocator = { source: "task_artifact_snapshot" as const, snapshot: publication.snapshot }

    const outputs = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const catalog = await readTaskArtifactCatalog(artifactCatalogAuthority(task.taskID))
        const locators = [...engineLocators, snapshotLocator]
        return projectDeclaredTurnOutputs({ catalog, locators })
      },
    })

    expect(outputs).toHaveLength(3)
    expect(outputs.map((output) => output.resources.map((resource) => resource.path))).toEqual([
      ["docs/result.md", "src/result.ts"],
      ["docs/result.md", "src/result.ts"],
      ["docs/result.md", "src/result.ts"],
    ])
    expect(
      outputs.map((output) =>
        output.producer?.owner_kind === "projected-worker" ? output.producer.agent_id : "unknown",
      ),
    ).toEqual(["base-developer", "base-reviewer", "base-developer"])
    expect(outputs.map((output) => output.label)).toEqual([
      "Implementation delivery",
      "Review delivery",
      expect.any(String),
    ])
  })

  test("projects usable resources while retaining structured evidence in the exact catalog", async () => {
    await using project = await memoryProject()
    const task = await taskFixture(project.path)
    const publication = await publishFiles(task.scope)
    const [structuredLocator, rawCoreLocator] = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const structuredArtifactID = recordEngineArtifact({
          taskID: task.taskID,
          kind: "expert_output",
          label: "Decision summary",
          payload: {
            artifact_type: "base/decision-summary",
            schema_version: 1,
            producer: publication.manifest.producer,
            payload: { verdict: "accepted" },
            resources: [],
            observed_artifact_locators: [],
            source_artifact_locators: [],
          },
        })
        const rawCoreArtifactID = recordDesignResourceManifest({
          taskID: task.taskID,
          manifest: {
            version: 1,
            task_id: task.taskID,
            created_at: 1,
            entries: [
              {
                id: "design-reference",
                kind: "image",
                intent: "visual_reference",
                origin: "material",
                mime: "image/png",
                sha256: "a".repeat(64),
                canonical_ref: "material://design-reference.png",
                size: 1,
                materializer: "conversation-turn-declared-outputs-test",
                related_entries: [],
                artifact_paths: [],
                created_at: 1,
              },
            ],
          },
        })
        return [
          exactEngineArtifactLocator({ taskID: task.taskID, artifactID: structuredArtifactID }),
          exactEngineArtifactLocator({ taskID: task.taskID, artifactID: rawCoreArtifactID }),
        ]
      },
    })
    const resourceLocator = { source: "task_artifact_resource" as const, ref: publication.artifacts[1]! }

    const outputs = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const authority = artifactCatalogAuthority(task.taskID)
        const catalog = await readTaskArtifactCatalog(authority)
        const resourcePage = await searchTaskArtifacts({
          authority,
          search: {
            kinds: ["task_artifact_resource"],
            version_scope: "all",
            sort: "oldest",
            limit: 100,
          },
        })
        expect(resourcePage.entries.map((entry) => entry.locator)).toEqual(
          publication.artifacts.map((ref) => ({ source: "task_artifact_resource", ref })),
        )
        const exactEntry = resourcePage.entries.find(
          (entry) =>
            entry.locator.source === "task_artifact_resource" &&
            entry.locator.ref.tree === resourceLocator.ref.tree &&
            entry.locator.ref.path === resourceLocator.ref.path &&
            entry.locator.ref.sha256 === resourceLocator.ref.sha256,
        )
        if (!exactEntry) throw new Error("Exact Task Artifact resource catalog entry is missing")
        const read = await readTaskArtifact({
          authority,
          read: {
            locator: exactEntry.locator,
            byte_offset: 0,
            max_bytes: 65_536,
            delivery: "inline",
          },
        })
        expect(read.chunk).toMatchObject({
          locator: resourceLocator,
          complete: true,
          total_bytes: publication.artifacts[1]!.bytes,
          sha256: publication.artifacts[1]!.sha256,
          text: "export const result = true\n",
        })
        const locators = [resourceLocator, structuredLocator, rawCoreLocator]
        const entries = resolveCompletionArtifactEntries(task.taskID, locators, catalog.entries)
        expect(entries.map((entry) => entry.locator)).toEqual(locators)
        return projectDeclaredTurnOutputs({ catalog, locators })
      },
    })

    expect(outputs).toHaveLength(1)
    expect(outputs[0]!.resources.map((resource) => resource.path)).toEqual(["src/result.ts"])
    expect(outputs[0]).toMatchObject({
      producer: publication.manifest.producer,
      resources: [publication.artifacts[1]],
    })
  })

  test("surfaces a selected invalid expert output as an exact transport-envelope error", async () => {
    await using project = await memoryProject()
    const task = await taskFixture(project.path)
    const locator = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const artifactID = recordEngineArtifact({
          taskID: task.taskID,
          kind: "expert_output",
          label: "Invalid legacy result",
          payload: { verdict: "accepted" },
        })
        return exactEngineArtifactLocator({ taskID: task.taskID, artifactID })
      },
    })

    const projection = Instance.provide({
      directory: project.path,
      fn: async () => {
        const catalog = await readTaskArtifactCatalog(artifactCatalogAuthority(task.taskID))
        return projectDeclaredTurnOutputs({ catalog, locators: [locator] })
      },
    })

    await expect(projection).rejects.toThrow(
      `Task ${task.taskID} selected Engine Artifact ${locator.artifact_id} is not a valid current transport envelope`,
    )
  })

  test(
    "keeps repeated Mission settlement receipts small and reads their verified child catalog on demand",
    async () => {
      await using project = await memoryProject()
      const settledTask = await taskFixture(project.path)
      const stoppedTask = await taskFixture(project.path)
      const firstBatch = await publishResourceBatch(settledTask.scope, "wave-1", 2)
      const secondBatch = await publishResourceBatch(settledTask.scope, "wave-2", 2)

      const summary = await Instance.provide({
        directory: project.path,
        fn: async () => {
          const missionSession = await ensureMissionSession({
            missionID: "turn-deliveries", defaultCwd: project.path, productPillar: "code", heldExpertSquadIDs: ["base"],
          })
          const reportArtifactID = recordEngineArtifact({
            taskID: settledTask.taskID,
            kind: "expert_output",
            label: "Consolidated Track A report",
            payload: {
              artifact_type: "base/development-report",
              schema_version: 1,
              producer: secondBatch.manifest.producer,
              payload: {
                changed_paths: secondBatch.artifacts.map((resource) => resource.path),
                implemented_behavior: "Published multi-snapshot Track A deliverables.",
              },
              resources: secondBatch.artifacts,
              observed_artifact_locators: [],
              source_artifact_locators: [],
            },
          })
          const reportLocator = exactEngineArtifactLocator({
            taskID: settledTask.taskID,
            artifactID: reportArtifactID,
          })

          const appendSettlementWake = async (input: {
            taskID: string
            type: "task.settled" | "task.stop.settled"
            invocationID: string
            reason?: string
          }) => {
            const settlement =
              input.type === "task.stop.settled"
                ? await (async () => {
                    const reason = input.reason ?? "Task stopped"
                    const stopRequest = await ProtocolStore.appendEvent({
                      kind: "event",
                      type: "task.stop.requested",
                      aggregate: "task",
                      aggregate_id: input.taskID,
                      source: "task.cancel",
                      correlation_id: `corr-${input.invocationID}`,
                      payload: {
                        stopped_through_epoch: 1,
                        stopped_through_sequence: 0,
                        actor: "user",
                        surface: "api",
                        reason,
                        summary: "Task stopped",
                      },
                    })
                    return ProtocolStore.appendEvent({
                      kind: "event",
                      type: "task.stop.settled",
                      aggregate: "task",
                      aggregate_id: input.taskID,
                      source: "task.cancel",
                      causation_id: stopRequest.id,
                      correlation_id: `corr-${input.invocationID}`,
                      payload: {
                        stopped_through_epoch: 1,
                        stopped_through_sequence: 0,
                        reason,
                        summary: "Task stopped",
                      },
                    })
                  })()
                : await ProtocolStore.appendEvent({
                    kind: "event",
                    type: "task.settled",
                    aggregate: "task",
                    aggregate_id: input.taskID,
                    source: "engine.task-scheduler",
                    payload: {},
                  })
            const delivery = await ProtocolStore.appendEvent({
              kind: "command",
              type: "scheduler.message",
              aggregate: "session",
              aggregate_id: missionSession.id,
              task_id: input.taskID,
              source: `task:${input.taskID}`,
              target: `session:${missionSession.id}`,
              causation_id: settlement.id,
              payload: {
                protocol: "scheduler-message-v4",
                invocation_id: input.invocationID,
                message_kind: "notification",
                thread_id: `thread-${input.taskID}`,
                source_settlement_event_id: settlement.id,
                source_body_sha256: "d".repeat(64),
                subject: `Settlement ${input.invocationID}`,
              },
            })
            return delivery.id
          }

          const firstWakeEventID = await appendSettlementWake({
            taskID: settledTask.taskID,
            type: "task.settled",
            invocationID: "settle-initial",
          })
          const secondWakeEventID = await appendSettlementWake({
            taskID: settledTask.taskID,
            type: "task.settled",
            invocationID: "settle-resumed",
          })
          const stoppedWakeEventID = await appendSettlementWake({
            taskID: stoppedTask.taskID,
            type: "task.stop.settled",
            invocationID: "stop-exploratory",
            reason: "Operator stopped exploratory branch",
          })

          const user1 = Identifier.ascending("message")
          const assistant1 = Identifier.ascending("message")
          const user2 = Identifier.ascending("message")
          const assistant2Interim = Identifier.ascending("message")
          const assistant2Final = Identifier.ascending("message")
          const user3 = Identifier.ascending("message")
          const assistant3 = Identifier.ascending("message")

          const sessionID = missionSession.id
          const wake = async (id: string, eventID: string, task: typeof settledTask) => {
            await Session.updateMessage({
              id, sessionID, role: "user", author: "user", agent: "mission", time: { created: Date.now() },
              model: { providerID: "test", modelID: "test" },
              extra: SessionWake.reasonExtra({
                source: "scheduler.message", messageKind: "notification", eventID,
                threadID: `thread-${task.taskID}`, inboxID: Identifier.ascending("protocol_inbox"),
                sourceEndpoint: {
                  kind: "task_scheduler", project_id: Instance.project.id, task_id: task.taskID,
                  root_session_id: task.scope.sessionID,
                },
                targetEndpoint: {
                  kind: "mission_scheduler", project_id: Instance.project.id, mission_id: missionSession.missionID, session_id: sessionID,
                },
              }),
            })
            await Session.updatePart({ id: Identifier.ascending("part"), messageID: id, sessionID, type: "text", text: "Settlement" })
          }
          const answer = async (id: string, parentID: string, text: string, verdict?: "advisory" | "exhausted") => {
            await Session.updateMessage({
              id, parentID, sessionID, role: "assistant", author: "mission", agent: "mission", time: { created: Date.now() },
              ...(verdict && { habitGuard: {
                verdict, category: "habit_violation", violatedHabit: "Provide evidence", summary: "Review",
                evidence: "Missing reference", actionableFix: "Cite evidence", habitSources: ["global_note"],
                attempt: 1, maxAttempts: 1, reviewedAt: Date.now(),
              } }),
              modelID: "test", providerID: "test", path: { cwd: project.path, root: project.path },
              cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            if (text) await Session.updatePart({ id: Identifier.ascending("part"), messageID: id, sessionID, type: "text", text })
          }
          await wake(user1, firstWakeEventID, settledTask)
          await answer(assistant1, user1, "Reviewed initial settlement")
          await wake(user2, secondWakeEventID, settledTask)
          await answer(assistant2Interim, user2, "Inspecting resumed settlement")
          await answer(assistant2Final, user2, "", "advisory")
          await wake(user3, stoppedWakeEventID, stoppedTask)
          await answer(assistant3, user3, "", "exhausted")

          const headers = { "x-opencorvus-directory": project.path }
          const hydrated = await Server.App().request(`/session/${sessionID}/conversation?tail_limit=80`, { headers })
          const { turnArtifacts: projected } = SessionConversationHydration.parse(await hydrated.json())
          const refreshed = await Server.App().request(`/session/${sessionID}/turn-artifacts`, { headers })
          expect(await refreshed.json()).toEqual(projected)
          for (const page of ["conversation?tail_limit=1", "conversation/history?limit=1"]) {
            const response = await Server.App().request("/session/" + sessionID + "/" + page, { headers })
            expect(response.status).toBe(200)
            expect(await response.json()).toMatchObject({ turnArtifacts: [projected[2]] })
          }
          console.info("Mission receipts", { bytes: Buffer.byteLength(JSON.stringify(projected)) })
          const response = await Server.App().request(`/task/${settledTask.taskID}/turn-artifacts/detail?scope=mission`, {
            headers: { "x-opencorvus-directory": project.path },
          })
          expect(response.status).toBe(200)
          const details = await response.json() as Array<{
            declaredOutputs: Array<{ declarationLocator: unknown }>; catalogComplete: boolean
          }>
          return {
              projected, details,
              expectedMessagePairs: [
                { userMessageID: user1, messageID: assistant1 },
                { userMessageID: user2, messageID: assistant2Final },
                { userMessageID: user3, messageID: assistant3 },
              ],
              reportLocator,
            }
        },
      })

      expect(Buffer.byteLength(JSON.stringify(summary.projected))).toBeLessThan(4096)
      expect(summary.details).toHaveLength(1)
      expect(summary.details[0]!.catalogComplete).toBe(true)
      expect(
        summary.projected.map((item) => ({
          userMessageID: item.userMessageID,
          messageID: item.messageID,
          task: item.task,
          scope: item.scope,
        })),
      ).toEqual([
        {
          ...summary.expectedMessagePairs[0]!,
          task: { id: settledTask.taskID, title: "Project Agent outputs", status: "settled", catalogAvailable: true },
          scope: "mission",
        },
        {
          ...summary.expectedMessagePairs[1]!,
          task: { id: settledTask.taskID, title: "Project Agent outputs", status: "settled", catalogAvailable: true },
          scope: "mission",
        },
        {
          ...summary.expectedMessagePairs[2]!,
          task: {
            id: stoppedTask.taskID,
            title: "Project Agent outputs",
            status: "stopped",
            catalogAvailable: true,
            reason: "Operator stopped exploratory branch",
          },
          scope: "mission",
        },
      ])

      const expectedSnapshotLocators = [
        { source: "task_artifact_snapshot" as const, snapshot: firstBatch.snapshot },
        { source: "task_artifact_snapshot" as const, snapshot: secondBatch.snapshot },
      ]
      expect(summary.details[0]!.declaredOutputs.map((output) => output.declarationLocator)).toEqual(
        expect.arrayContaining([...expectedSnapshotLocators, summary.reportLocator]),
      )
    },
    120_000,
  )
})
