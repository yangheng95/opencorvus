import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import { readFile, symlink } from "node:fs/promises"
import { insertTaskProcessBinding, prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Config } from "@/config/config"
import { writeScope } from "@/tool/external-directory"
import { Tool } from "@/tool/tool"
import { WriteTool } from "@/tool/write"
import { EngineTaskTable } from "@/engine/engine.sql"
import { projectFrontendDesignInput } from "@/frontend-design/input-projection"
import { FrontendDesignTestHooks } from "@/frontend-design/agent"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { hostGit } from "@/util/git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("designer file authoring and capture share the primary Task root from an isolated worker worktree", async () => {
  await using primary = await memoryProject("design-primary")
  await using other = await memoryProject("design-other")
  const taskID = Identifier.ascending("task")
  const workerID = Identifier.ascending("session")
  const workerDirectory = ProjectRuntimePaths.worktreeDir(primary.path, taskID, workerID)
  const { projectID, rootID } = await Instance.provide({
    directory: primary.path,
    fn: async () => {
      // Child sessions inherit policy from the Task's project, even in a separate worktree.
      await Config.updateProjectPatch({ sandbox: { mode: "workspace-write" } })
      const root = await Session.create({ kind: "root", title: "Canonical designer path" })
      const binding = await prepareTaskProcessBinding({
        mode: "native",
        taskID,
        projectID: Instance.project.id,
        rootDirectory: primary.path,
        packageRevisionSHA256: "a".repeat(64),
        timeCreated: Date.now(),
      })
      Database.immediateTransaction((db) => {
        db
          .insert(EngineTaskTable)
          .values({
            id: taskID,
            project_id: Instance.project.id,
            session_id: root.id,
            source: "test",
            product_pillar: "code",
            title: "Canonical designer path",
            request: "Produce Task-owned design evidence",
            time_created: Date.now(),
          })
          .run()
        insertTaskProcessBinding({ db, payload: binding })
      })
      const result = await hostGit(["worktree", "add", "--detach", workerDirectory, "HEAD"], {
        cwd: primary.path,
        timeoutProfile: "default",
      })
      expect(result.exitCode, result.stderr.toString()).toBe(0)
      await Project.addSandbox(Instance.project.id, workerDirectory)
      return { projectID: Instance.project.id, rootID: root.id }
    },
  })
  const input = {
    instruction: "Author the skeleton and capture it",
    taskID,
    workScope: { kind: "task" as const },
    attachments: [],
  }
  await Instance.provide({
    directory: workerDirectory,
    fn: async () => {
      expect({ projectID: Instance.project.id, directory: Instance.directory }).toEqual({
        projectID,
        directory: workerDirectory,
      })
      const session = await Session.create({ kind: "frontend-design", parentID: rootID, title: "Designer" })
      const ctx: Tool.Context = {
        sessionID: session.id,
        messageID: Identifier.ascending("message"),
        callID: Identifier.ascending("call"),
        agent: "interface-designer",
        abort: new AbortController().signal,
        messages: [],
        metadata() {},
        executionSurface: Tool.executionSurface(["write"], []),
        executionAuthority: await resolveSessionExecutionAuthority({
          sessionID: session.id, projectID, expected: { kind: "task", taskID },
        }),
      }
      const write = await WriteTool.init()
      expect((await writeScope(ctx)).policy).toMatchObject({
        mode: "workspace-write",
        modeSource: "explicit",
        workspaceRoot: workerDirectory,
      })
      const root = ProjectRuntimePaths.frontendDesignPaths(primary.path, taskID).absoluteDir
      const filePath = path.join(root, "visual-html-skeleton", "tokens.css")
      const content = ":root { --accent: blue; }\n"
      await write.execute({ filePath, content }, ctx)
      expect(await readFile(filePath, "utf8")).toBe(content)
      const sibling = path.join(root, "other.css")
      await expect(write.execute({ filePath: sibling, content }, ctx))
        .rejects.toMatchObject({ code: "SANDBOX_WRITE_DENIED", mode: "workspace-write", targetPath: sibling })
      const linked = path.join(path.dirname(filePath), "linked")
      await symlink(primary.path, linked, process.platform === "win32" ? "junction" : "dir")
      const linkedFile = path.join(linked, "tokens.css")
      await expect(write.execute({ filePath: linkedFile, content }, ctx))
        .rejects.toMatchObject({ code: "SANDBOX_WRITE_DENIED", mode: "workspace-write", targetPath: linkedFile })
      for (const mode of ["greenfield_original", "reference_parity"] as const) {
        const projection = projectFrontendDesignInput({ ...input, mode })
        expect(projection.artifactPaths).toEqual(ProjectRuntimePaths.frontendDesignPaths(primary.path, taskID))
        const prompt = FrontendDesignTestHooks.buildUserPrompt({ ...projection, agentID: "interface-designer" })
        const skeleton = path.join(projection.artifactPaths.absoluteDir, "visual-html-skeleton").replaceAll("\\", "/")
        expect(prompt).toContain(`Physical authoring directory: \`${skeleton}\``)
        expect(prompt).toContain("rendered_entrypoint=`visual-html-skeleton/index.html`")
        expect(await FrontendDesignTestHooks.buildPromptParts(projection, "interface-designer")).toEqual([
          { type: "text", text: prompt },
        ])
      }
    },
  })
  await Instance.provide({
    directory: other.path,
    fn: () => {
      expect(() => projectFrontendDesignInput({ ...input, mode: "greenfield_original" })).toThrow(
        `Task not found in current project: ${taskID}`,
      )
    },
  })
}, 30_000)
