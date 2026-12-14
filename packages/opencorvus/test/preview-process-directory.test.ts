import { afterEach, expect, test } from "bun:test"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { requireTask } from "@/engine/store"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { BrowserPreviewTool } from "@/tool/browser-preview"
import { Tool } from "@/tool/tool"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test.each([undefined, "nested"])("a build preview resolves workdir %s from its session directory", async (workdir) => {
  await using primary = await memoryProject("preview-process")
  const worker = path.join(primary.path, "worker")
  const serviceDirectory = workdir ? path.join(worker, workdir) : worker
  await mkdir(serviceDirectory, { recursive: true })
  const taskID = await Instance.provide({
    directory: primary.path,
    fn: async () => {
      await Project.addSandbox(Instance.project.id, worker)
      return createEngineGitCheckpointTask({ projectPath: primary.path, title: "Service directory" })
    },
  })
  await writeFile(path.join(serviceDirectory, "service.ts"), `
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request) {
        if (new URL(request.url).pathname === "/cwd") setTimeout(() => server.stop(), 20)
        return new Response(process.cwd())
      },
    })
    setTimeout(() => process.exit(0), 15000).unref()
    console.log(server.url.href)
  `)
  await Instance.provide({
    directory: worker,
    fn: async () => {
      const parentID = requireTask(taskID).session_id!
      const session = await Session.create({ parentID, kind: "build", title: "Service process" })
      const preview = await BrowserPreviewTool.init()
      const result = await preview.execute({
        command: "bun service.ts",
        workdir,
        timeout: 10000,
        viewports: [{ id: "desktop", labelKey: "Desktop", width: 1280, height: 800 }],
      }, {
        sessionID: session.id,
        messageID: Identifier.ascending("message"),
        callID: Identifier.ascending("call"),
        agent: "implementation-engineer",
        abort: AbortSignal.timeout(20000),
        messages: [],
        metadata() {},
        executionSurface: Tool.executionSurface(["browser_preview"], []),
        executionAuthority: await resolveSessionExecutionAuthority({
          sessionID: session.id, projectID: Instance.project.id, expected: { kind: "task", taskID },
        }),
      })
      expect(result.metadata.targetStatus).toBe("ready")
      const response = await fetch(new URL("/cwd", result.metadata.targetUrl!), { signal: AbortSignal.timeout(3000) })
      expect(await realpath(await response.text())).toBe(await realpath(serviceDirectory))
    },
  })
}, 30000)
