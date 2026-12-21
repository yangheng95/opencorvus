import { afterAll, describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { assertSessionPromptSubtreeFinished, requestSessionPromptSubtreeCancellation } from "@/engine/cancellation-scope"
import { collectTaskAgentLifecycleHandles } from "@/engine/task-agent-lifecycle"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionTable } from "@/session/session.sql"
import { sessionChildrenPageSql } from "@/session/tree-sql"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import { Database, eq, sql } from "@/storage/db"
import { EngineService } from "@/task-api"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

describe("bounded Session tree traversal", () => {
  test("physical deletion closes the child's own directory resources after the caller leaves", async () => {
    await using project = await memoryProject()
    const directory = path.join(project.path, "review")
    await mkdir(directory)
    const retired: string[] = []
    const sibling = await Instance.provide({ directory: project.path, fn: async () => {
      const root = await Session.create({ kind: "assistant", title: "Owner" })
      const child = await Session.createNext({ kind: "assistant", title: "Child", parentID: root.id, directory })
      const sibling = await Instance.provide({ directory, fn: async () => {
        const sibling = await Session.create({ kind: "assistant", title: "Independent" })
        for (const session of [child, sibling]) {
          BackgroundProcessRegistry.register({
            id: `bg_${session.id}`, sessionID: session.id, command: "report", description: "Report", pid: null, cwd: directory,
            stop: async () => { retired.push(session.id); return 0 },
          })
        }
        const result = await PersistentShellRegistry.execute({
          sessionID: child.id, shellID: "review", command: "echo READY", timeoutMs: 30_000,
          abort: new AbortController().signal,
          spawnInput: {
            shell: Shell.preferred(), cwd: directory, env: process.env, spawn: ProcessSupervisor.spawnHostShell,
            closeResources: async () => { retired.push("review") },
          },
        })
        expect(result.stdout).toContain("READY")
        return sibling
      } })
      return { id: sibling.id, childID: child.id, rootID: root.id, projectID: root.projectID }
    } })
    const deletion = await EngineService.deleteSession(sibling.rootID, { projectID: sibling.projectID })
    expect(deletion).toMatchObject({ status: "physically_deleted", sessionHistoryRetained: false, residue: [] })
    await Database.awaitEffectIdle(30_000)
    expect(retired).toEqual([sibling.childID, "review"])
    await Instance.provide({ directory, fn: async () => {
      expect(BackgroundProcessRegistry.list(sibling.id)).toMatchObject([{ id: `bg_${sibling.id}`, status: "running" }])
    } })
  }, 90_000)

  test("a retained branch keeps its history while all live owners settle from leaf to root", async () => {
    await using project = await memoryProject()
    const directory = project.path
    await Instance.provide({ directory, fn: async () => {
      const root = await Session.create({ kind: "assistant", title: "Supervisor" })
      const child = (parentID: string, title: string) =>
        Session.createNext({ kind: "assistant", parentID, directory, title })
      const worker = await child(root.id, "Live review")
      const leaf = await child(worker.id, "Nested review")
      const previous = await child(root.id, "Previous review")
      const side = await Session.fork({ sessionID: previous.id, purpose: "side-chat" })
      const projectID = root.projectID
      const retained = { status: "tombstoned", sessionHistoryRetained: true }
      expect(await EngineService.deleteSession(previous.id, { projectID })).toMatchObject(retained)
      await expect(Session.get(previous.id)).rejects.toMatchObject({ name: "NotFoundError" })

      const live = [root, worker, leaf]
      const scope = await collectTaskAgentLifecycleHandles({
        id: Identifier.ascending("task"), project_id: projectID, session_id: root.id,
      })
      expect(scope.promptSessions).toEqual(live.map(({ id, directory }) => ({ id, directory })))
      expect(new Set(scope.sessionIDs)).toEqual(new Set([...live, previous].map(s => s.id)))

      const origin = createExecutionCancellationOrigin({
        actor: "user", source: "task.cancel", surface: "test", reason: "Stop the review",
      })
      const order = [...live].reverse().map(s => s.id)
      const visited: string[] = []
      const failure = new Error("Leaf cleanup failed")
      await expect(SubagentRuntime.cancel({
        session: root, projectID, origin, cascade: true,
        cancelSession: ({ session }) => {
          visited.push(session.id)
          if (session.id === leaf.id) throw failure
        },
      })).rejects.toBe(failure)
      expect(visited).toEqual(order)

      const owners = live.map(session => SessionPromptState.start(session.id, directory))
      const requested = await requestSessionPromptSubtreeCancellation({ sessionID: root.id, projectID, origin })
        .finally(() => Promise.all(live.map(session => SessionPromptState.release(session.id))))
      expect(requested.cancelledSessions.map(s => s.id)).toEqual(order)
      expect(owners.map(owner => owner?.reason?.origin?.targetSessionID)).toEqual(live.map(s => s.id))
      await assertSessionPromptSubtreeFinished({
        sessions: requested.cancelledSessions, failures: requested.failures,
        handle: "test.retained-branch", publishTerminalStatus: false,
      })
      expect(await EngineService.deleteSession(root.id, { projectID })).toMatchObject(retained)
      await Database.awaitEffectIdle(30_000)
      Database.close()
      expect(await EngineService.deleteSession(root.id, { projectID })).toMatchObject(retained)
      expect((await Session.get(side.id)).id).toBe(side.id)
    } })
  }, 90_000)

  test("pages a high-fan-out tree and bounds owner checks and deletion batches", async () => {
    await using project = await memoryProject()
    await using other = await memoryProject("independent tree")
    const otherID = await Instance.provide({ directory: other.path, fn: () => Instance.project.id })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const rootID = Identifier.ascending("session")
        const directChildren = Array.from({ length: 140 }, (_, index) => `ses_tree_child_${index.toString().padStart(3, "0")}`)
        const grandchildren = Array.from({ length: 70 }, (_, index) => `ses_tree_grandchild_${index.toString().padStart(3, "0")}`)
        const row = (id: string, parentID: string | null, timeCreated: number) => ({
          id,
          project_id: projectID,
          parent_id: parentID,
          slug: id,
          directory: project.path,
          title: id,
          version: "test",
          kind: parentID ? ("assistant" as const) : ("root" as const),
          time_created: timeCreated,
          time_updated: timeCreated,
        })
        Database.transaction((db) => {
          db.insert(SessionTable).values(row(rootID, null, 1)).run()
          db.insert(SessionTable).values({
            ...row("ses_tree_independent", rootID, 2), project_id: otherID, directory: other.path,
          }).run()
          for (const childID of directChildren) db.insert(SessionTable).values(row(childID, rootID, 2)).run()
          for (const [index, childID] of grandchildren.entries()) {
            db.insert(SessionTable).values(row(childID, directChildren[index % 2]!, 3)).run()
          }
        })

        const traversalPages: Array<{ stage: "children" | "task_owner" | "delete"; inputCount: number; rowCount: number }> = []
        const ids = Database.use((db) =>
          Session.treeInProjectInTransaction(db, {
            sessionID: rootID,
            projectID,
            observePage: (page) => traversalPages.push(page),
          }),
        )
        expect(ids).toEqual([rootID, ...directChildren, ...grandchildren])
        const tree = Session.promptTreeInProject({ sessionID: rootID, projectID })
        expect(tree.promptSessions).toEqual(ids.map(id => ({ id, directory: project.path })))
        expect({
          highFanOutPages: traversalPages.filter((page) => page.stage === "children" && page.rowCount > 0).map((page) => page.rowCount),
          maxParents: Math.max(...traversalPages.map((page) => page.inputCount)),
          maxRows: Math.max(...traversalPages.map((page) => page.rowCount)),
        }).toEqual({ highFanOutPages: [64, 64, 12, 64, 6], maxParents: 64, maxRows: 64 })

        for (const parents of [[rootID], directChildren.slice(0, 64)]) {
          const query = sessionChildrenPageSql(projectID, parents, { timeCreated: 2, id: directChildren[63]! })
          const plan = Database.Client().all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${query}`)
          const lookup = plan.find(row => row.detail.includes("session_parent_idx"))
          expect(lookup?.detail).toContain("time_created,id")
        }

        const deletionPages: typeof traversalPages = []
        const deleted = Database.transaction((db) =>
          Session.deleteExactTreeInProject(db, {
            sessionID: rootID,
            projectID,
            expectedSessionIDs: ids,
            observePage: (page) => deletionPages.push(page),
          }),
        )
        expect({
          deleted,
          maxOwnerInputs: Math.max(...deletionPages.filter((page) => page.stage === "task_owner").map((page) => page.inputCount)),
          maxDeleteInputs: Math.max(...deletionPages.filter((page) => page.stage === "delete").map((page) => page.inputCount)),
          independent: Database.use(db => db.select({ projectID: SessionTable.project_id })
            .from(SessionTable).where(eq(SessionTable.id, "ses_tree_independent")).get()),
        }).toEqual({ deleted: 211, maxOwnerInputs: 64, maxDeleteInputs: 64, independent: { projectID: otherID } })
      },
    })
  })
})
