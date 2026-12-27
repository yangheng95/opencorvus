import { afterEach, describe, expect, test } from "bun:test"
import Ajv2020 from "ajv/dist/2020.js"
import fs from "node:fs/promises"
import path from "node:path"
import { recordEngineArtifact } from "@/engine/artifact"
import { clearRewindCursor, rewindTask, taskRewindCursor } from "@/engine/rewind"
import { requireTask } from "@/engine/store"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { Identifier } from "@/id/id"
import { buildDispatchSchema } from "@/orchestrator/dispatch-agent-schema"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { CreateAutomationBody } from "@/scheduler/automation/commands"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { recoverTaskArtifactsDuringBootstrap } from "@/task-artifact/recovery"
import { publishEngineArtifactResources } from "@/task-artifact/store"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conforms, operation } from "./fixture/openapi"

const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "base",
  version: "2026.08.06.1",
  packageDigest: "b".repeat(64),
}

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function createEstablishedTask(projectPath: string, taskID = Identifier.ascending("task")): Promise<string> {
  const rootSession = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title: "Slice AS recovery task",
  })
  const now = Date.now()
  persistEstablishedTask({
    taskID,
    rootSession,
    now,
    title: "Slice AS recovery task",
    request: "Verify tombstoned task artifact recovery",
    productPillar: "work",
    metadata: { actor: "user" },
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: projectPath,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  return taskID
}

describe("Slices AS–AT Astra real-machine remediation contracts", () => {
  test("AS-01: bootstrap recovery completes cleanly for tombstoned Tasks while preserving retained artifact files", async () => {
    await using project = await memoryProject("as01-tombstone-recovery")
    const { taskID, artifactRoot } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEstablishedTask(project.path)
        const stageDir = path.join(ProjectRuntimePaths.taskRoot(project.path, taskID), "source-inputs")
        await fs.mkdir(stageDir, { recursive: true })
        const srcFile = path.join(stageDir, "summary.txt")
        await fs.writeFile(srcFile, "retained tombstone payload", "utf8")

        const producer = {
          owner_kind: "core" as const,
          component_id: "slice-as-recovery-test",
          operation_id: "publish-summary",
        }
        const published = await publishEngineArtifactResources({
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          producer,
          files: [{ sourcePath: srcFile, resourcePath: "reports/summary.txt", mediaType: "text/plain" }],
        })
        recordEngineArtifact({
          taskID,
          kind: "expert_output",
          label: "Tombstoned report",
          payload: {
            artifact_type: "contract/slice-as-summary",
            schema_version: 1,
            producer,
            payload: { summary: "retained" },
            resources: published.artifacts,
            observed_artifact_locators: [],
            source_artifact_locators: [],
          },
          timeCreated: Date.now(),
        })
        return {
          taskID,
          artifactRoot: ProjectRuntimePaths.taskArtifactRoot(project.path, taskID),
        }
      },
    })

    const deleted = await Server.App().request(`/task/${taskID}`, {
      method: "DELETE",
      headers: { "x-opencorvus-directory": project.path, "content-type": "application/json" },
      body: JSON.stringify({ surface: "api", reason: "slice-as-tombstone-test" }),
    })
    expect(deleted.status).toBe(200)

    // Ensure both DB discovery (EngineArtifactTable -> EngineTaskTable) AND
    // disk discovery (existing task artifact directory) skip tombstoned tasks cleanly.
    await fs.mkdir(artifactRoot, { recursive: true })
    const report = await Instance.provide({
      directory: project.path,
      fn: () =>
        recoverTaskArtifactsDuringBootstrap({
          projectID: Instance.project.id,
          projectDirectory: project.path,
        }),
    })

    expect(report).toEqual({ status: "completed", removed: [] })
    const retainedStat = await fs.stat(artifactRoot)
    expect(retainedStat.isDirectory()).toBe(true)
    expect(taskID.startsWith("tsk_")).toBe(true)
  }, 30_000)

  test("AS-02 & AS-03: POST /task/:id/rewind rejects unsupported partID and cursorTime 0 with HTTP 400 while clear remains explicit", async () => {
    await using project = await memoryProject("as02-as03-rewind")
    const { taskID, sessionID, messageID, createdAt } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Rewind strict input" })
        const { id: sessionID } = await Session.create({
          kind: "orchestrator",
          parentID: requireTask(taskID).session_id!,
          title: "Agent: orchestrator",
        })
        const messageID = Identifier.ascending("message")
        const createdAt = Date.now()
        await Session.persistMessage({
          info: {
            id: messageID,
            sessionID,
            role: "user",
            author: "user",
            agent: "orchestrator",
            time: { created: createdAt },
            model: { providerID: "test", modelID: "test" },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: "Hello" }],
        })
        return { taskID, sessionID, messageID, createdAt }
      },
    })

    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }

    // AS-02: unsupported partID on message anchor returns HTTP 400 validation error
    const partReject = await Server.App().request(`/task/${taskID}/rewind`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        anchor: { kind: "message", sessionID, messageID, partID: "prt_ASMissing" },
      }),
    })
    const partBody = (await partReject.json()) as { success: boolean; error: Array<{ code: string }> }
    expect(partReject.status).toBe(400)
    expect(partBody.success).toBe(false)
    expect(partBody.error[0]?.code).toBe("unrecognized_keys")

    // Valid rewind succeeds
    const valid = await rewindTask({ taskID, anchor: { kind: "cursorTime", cursorTime: createdAt } })
    expect(valid).toMatchObject({ taskID, cursorTime: createdAt, rewindCount: 1 })
    expect(taskRewindCursor(taskID)).toBe(createdAt)

    // AS-03: cursorTime 0 on rewind returns HTTP 400 validation error and leaves cursor intact
    const zeroReject = await Server.App().request(`/task/${taskID}/rewind`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        anchor: { kind: "cursorTime", cursorTime: 0 },
      }),
    })
    const zeroBody = (await zeroReject.json()) as { success: boolean; error: Array<{ path: string[] }> }
    expect(zeroReject.status).toBe(400)
    expect(zeroBody.success).toBe(false)
    expect(zeroBody.error[0]?.path).toEqual(["anchor", "cursorTime"])
    expect(taskRewindCursor(taskID)).toBe(createdAt)

    // Explicit clear resets cursor to null
    await clearRewindCursor(taskID)
    expect(taskRewindCursor(taskID)).toBeNull()
  }, 30_000)

  test("AS-04 & AS-05: OpenAPI publishes PromptProfilePackageCorruptError on task creation and optional HTTP Basic Auth with 401 UnauthorizedError", async () => {
    const spec = await Server.openapi()

    // AS-05 securitySchemes, optional top-level security, and UnauthorizedError schema
    expect(spec.components?.securitySchemes).toMatchObject({
      basicAuth: { type: "http", scheme: "basic" },
    })
    expect(spec.security).toEqual([{}, { basicAuth: [] }])
    expect(spec.components?.schemas?.UnauthorizedError).toMatchObject({
      type: "object",
      properties: {
        name: { type: "string", const: "UnauthorizedError" },
      },
      required: ["name", "data"],
    })

    // Live protected 401 response conforms to published OpenAPI 401 schema
    const previousPassword = process.env.OPENCORVUS_SERVER_PASSWORD
    process.env.OPENCORVUS_SERVER_PASSWORD = "slice-as-secret"
    try {
      const response = await Server.App().request("/global/health")
      const actual = { status: response.status, body: await response.json() }
      expect(actual.status).toBe(401)
      expect(actual.body).toEqual({ name: "UnauthorizedError", data: { message: "Unauthorized" } })
      conforms(spec, "global.health", actual)
    } finally {
      if (previousPassword === undefined) delete process.env.OPENCORVUS_SERVER_PASSWORD
      else process.env.OPENCORVUS_SERVER_PASSWORD = previousPassword
    }

    // AS-04: Both POST /task and POST /global/tasks 400 schemas accept PromptProfilePackageCorruptError
    const corruptPayload = {
      status: 400,
      body: {
        name: "PromptProfilePackageCorruptError",
        data: { message: "Corrupt squad package manifest" },
      },
    }
    conforms(spec, "task.create", corruptPayload)
    conforms(spec, "task.global.create", corruptPayload)
  }, 30_000)

  test("AS-06: POST /global/automations OpenAPI schema publishes standard Draft 2020-12 oneOf and preserves superRefine messages", async () => {
    const spec = await Server.openapi()
    const op = operation(spec, "global.automations.create").value
    const requestSchema = op.requestBody && "content" in op.requestBody
      ? (op.requestBody.content?.["application/json"]?.schema as Record<string, unknown>)
      : undefined
    expect(requestSchema).toBeDefined()
    expect(Array.isArray(requestSchema?.oneOf)).toBe(true)
    expect((requestSchema?.oneOf as unknown[]).length).toBe(4)
    expect(Object.hasOwn(requestSchema ?? {}, "override")).toBe(false)

    const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false })
    const validate = ajv.compile({
      ...requestSchema,
      components: spec.components,
    })

    const base = {
      name: "AS-06 schedule",
      prompt: "Check health",
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
    }

    // Valid combinations match Draft 2020-12 schema
    expect(validate({ ...base, target: { scope: "global" }, executionMode: "local" })).toBe(true)
    expect(validate({
      ...base,
      target: { scope: "global" },
      executionMode: "local",
      model: { providerID: "local", modelID: "stream" },
      reasoningEffort: "high",
    })).toBe(true)
    expect(validate({ ...base, target: { scope: "project", projectIds: ["prj_1"] }, executionMode: "worktree" })).toBe(true)

    // Invalid combinations are rejected by Draft 2020-12 schema
    expect(validate({ ...base, target: { scope: "global" }, executionMode: "worktree" })).toBe(false)
    expect(validate({ ...base, target: { scope: "global" }, reasoningEffort: "high" })).toBe(false)

    // Runtime superRefine message contract remains intact
    const parsed = CreateAutomationBody.safeParse({
      ...base,
      target: { scope: "global" },
      executionMode: "worktree",
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues).toMatchObject([
        { path: ["executionMode"], code: "custom", message: "Global automation requires local execution mode" },
      ])
    }
  }, 30_000)

  test("AS-07: dispatch_agent use_worktree schema discloses automatic concurrent write worktree upgrade", () => {
    const schema = buildDispatchSchema({
      taskID: Identifier.ascending("task"),
      projectedAgents: [
        {
          identity: {
            agentID: "builder",
            baseRole: "builder",
            dispatchAdapterID: "build",
            displayName: "Builder",
          },
          packageRevision,
          virtualWorkflows: {},
          systemPrompt: "Build cleanly",
          toolAllowlist: [],
          skillMounts: [],
        } as unknown as Parameters<typeof buildDispatchSchema>[0]["projectedAgents"][number],
      ],
      adapterTool: () => ({ execute: async () => ({}) }),
    })
    const serialized = JSON.stringify(schema.providerInputSchema.jsonSchema)
    expect(serialized).toContain("automatically upgrades write-capable adapters")
    expect(serialized).toContain("concurrent")
  })
})
