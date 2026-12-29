import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { RequestError } from "@agentclientprotocol/sdk"
import { Instance } from "@/project/instance"
import { deleteProject } from "@/project/delete"
import { Session } from "@/session"
import { createContinuousGoal } from "@/continuous-goal/store"
import { readContinuousGoal, resolveGoalOwner } from "@/continuous-goal/projection"
import { create as createAutomation } from "@/scheduler/automation/commands"
import { list as listAutomations } from "@/scheduler/automation/views"
import { AutomationTable } from "@/scheduler/automation.sql"
import { createNote } from "@/quicknote/service"
import { projectRouteContextKind } from "@/server/project-route-context"
import { getPluginName } from "@/config/plugins"
import { ConfigPaths } from "@/config/paths"
import { mapAcpInvalidParamsError } from "@/acp/session"
import { Database, eq } from "@/storage/db"
import { ProjectTable } from "@/project/project.sql"
import { Server } from "@/server/server"

const cleanupDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

async function deleteProjectInTest(project: typeof Instance.project) {
  await deleteProject(project, { actor: "user", surface: "http", reason: "test-cleanup" })
}

describe("Round 31 Wave 185 Backend Remediation (DU-01..DU-05, DV-01..DV-04)", () => {
  test("DU-01: createWithRequestID binds deterministic session ID to projectGeneration so deleted-project goals cannot contaminate replacement sessions", async () => {
    const dir = await makeTempDir("opencorvus-r31-du01-")
    const first = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.createWithRequestID({
          kind: "assistant",
          title: "DU-01 Gen 1",
          requestID: "reuse-du01",
        })
        const replayed = await Session.createWithRequestID({
          kind: "assistant",
          title: "DU-01 Gen 1",
          requestID: "reuse-du01",
        })
        expect(replayed.id).toBe(session.id)
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const goal = createContinuousGoal(owner, { objective: "Gen 1 secret goal", turnBudget: 2, requestID: "goal-gen1" }, "user")
        return { project: Instance.project, generation: Instance.projectGeneration, sessionID: session.id, goalID: goal.id }
      },
    })

    await deleteProjectInTest(first.project)

    const second = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.createWithRequestID({
          kind: "assistant",
          title: "DU-01 Gen 2",
          requestID: "reuse-du01",
        })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const activeGoal = readContinuousGoal(owner)
        const newGoal = createContinuousGoal(owner, { objective: "Gen 2 fresh goal", turnBudget: 2, requestID: "goal-gen2" }, "user")
        return { generation: Instance.projectGeneration, sessionID: session.id, activeGoal, newGoalID: newGoal.id }
      },
    })

    expect(second.generation).not.toBe(first.generation)
    expect(second.sessionID).not.toBe(first.sessionID)
    expect(second.activeGoal).toBeUndefined()
    expect(second.newGoalID).not.toBe(first.goalID)
  }, { timeout: 20_000 })

  test("DU-03: session-scoped automation persists owning project_id and retires on project deletion even if session was deleted first", async () => {
    const dir = await makeTempDir("opencorvus-r31-du03-")
    const setup = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "DU-03 Session" })
        const created = await createAutomation({
          name: "DU-03 Session Automation",
          prompt: "Check status",
          target: { scope: "session", sessionId: session.id },
          recurrence: "DTSTART;TZID=UTC:20270101T000000\nRRULE:FREQ=DAILY;COUNT=1",
        })
        const storedRow = Database.use((db) =>
          db.select({ project_id: AutomationTable.project_id }).from(AutomationTable).where(eq(AutomationTable.id, created.id)).get(),
        )
        expect(storedRow?.project_id).toBe(Instance.project.id)
        const delSession = await Server.App().request(
          `http://localhost/session/${session.id}?directory=${encodeURIComponent(dir)}`,
          { method: "DELETE" },
        )
        expect(delSession.status).toBe(200)
        return { project: Instance.project, automationID: created.id }
      },
    })

    await deleteProjectInTest(setup.project)
    const remaining = listAutomations().find((entry) => entry.id === setup.automationID)
    expect(remaining).toBeUndefined()
  }, { timeout: 20_000 })

  test("DU-04: QuickNote mutations require persisted project registration and reject unregistered project IDs", async () => {
    expect(projectRouteContextKind("/api/v1/notes", "POST")).toBe("persisted")
    expect(projectRouteContextKind("/api/v1/notes/nte_123", "PATCH")).toBe("persisted")
    expect(projectRouteContextKind("/api/v1/notes/nte_123", "DELETE")).toBe("persisted")

    expect(() =>
      createNote({
        content: "Orphan note",
        projectID: "prj_unregistered_du04",
      }),
    ).toThrow(/Project not found/)
  })

  test("DU-05: rejected POST /session with invalid parentID does not resurrect a deleted project", async () => {
    const dir = await makeTempDir("opencorvus-r31-du05-")
    const project = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        return Instance.project
      },
    })
    await deleteProjectInTest(project)

    const app = Server.App()
    const res = await app.request(
      `http://localhost/session?directory=${encodeURIComponent(dir)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "assistant",
          parentID: "ses_nonexistent_parent_du05",
        }),
      },
    )
    expect(res.status).toBe(404)
    const row = Database.use((db) =>
      db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, project.id)).get(),
    )
    expect(row).toBeUndefined()
  })

  test("DV-03: invalid local plugin manifest throws typed ConfigInvalidError instead of raw ZodError", async () => {
    const dir = await makeTempDir("opencorvus-r31-dv03-")
    const manifestFile = path.join(dir, "bad-plugin.json")
    await fs.writeFile(manifestFile, JSON.stringify({ invalid: true }), "utf8")
    const specifier = pathToFileURL(manifestFile).href

    let caught: unknown
    try {
      getPluginName(specifier)
    } catch (error) {
      caught = error
    }
    expect(ConfigPaths.InvalidError.isInstance(caught)).toBe(true)
    if (ConfigPaths.InvalidError.isInstance(caught)) {
      expect(caught.data.path).toBe(manifestFile)
      expect(Array.isArray(caught.data.issues)).toBe(true)
      expect((caught.data.issues?.length ?? 0) > 0).toBe(true)
    }
  })

  test("DV-04: mapAcpInvalidParamsError preserves ProviderModelNotFoundError as actionable -32602 Invalid params", () => {
    const mapped = mapAcpInvalidParamsError({
      name: "ProviderModelNotFoundError",
      data: {
        providerID: "dv",
        modelID: "missing",
        suggestions: ["dv/alpha"],
      },
    })
    expect(mapped).toBeInstanceOf(RequestError)
    expect(mapped?.code).toBe(-32602)
    expect(mapped?.message).toContain("dv/missing")
    expect(mapped?.data).toMatchObject({
      name: "ProviderModelNotFoundError",
      providerID: "dv",
      modelID: "missing",
      suggestions: ["dv/alpha"],
    })
  })
})
