import { afterEach, expect, test } from "bun:test"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { requireTask } from "@/engine/store"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { persistBrowserPreviewTarget } from "@/browser-preview/persist"
import { resolveBrowserPreviewTarget } from "@/browser-preview/target"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { BASH_BACKGROUND_READINESS_MAX_MS } from "@/shell/timeout"
import { Session } from "@/session"
import { BrowserPreviewTool } from "@/tool/browser-preview"
import { writeScope } from "@/tool/external-directory"
import { Tool } from "@/tool/tool"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test.each([
  ["the session directory without a runtime limit", undefined, null, "background process lease timeout: disabled", 0],
  ["a nested directory with an explicit limit", "nested", 45000, "background process lease timeout: 45000 ms", 0],
  ["a service announcing its URL after handoff", "delayed", null, "background process lease timeout: disabled", BASH_BACKGROUND_READINESS_MAX_MS + 500],
] as const)("a build preview runs in %s", async (_label, workdir, maxLeaseMs, receipt, delay) => {
  await using primary = await memoryProject("preview-process")
  const worker = path.join(primary.path, "worker")
  const serviceDirectory = workdir ? path.join(worker, workdir) : worker
  await mkdir(serviceDirectory, { recursive: true })
  const taskID = await Instance.provide({
    directory: primary.path,
    fn: async () => {
      // The Task's project owns the network policy for its loopback service.
      await Config.updateProjectPatch({ sandbox: { allow_network: true } })
      await Project.addSandbox(Instance.project.id, worker)
      return createEngineGitCheckpointTask({ projectPath: primary.path, title: "Service directory" })
    },
  })
  await writeFile(path.join(serviceDirectory, "service.ts"), `
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch() {
        return new Response(process.cwd())
      },
    })
    setTimeout(() => process.exit(0), 60000).unref()
    setTimeout(() => console.log("http://127.0.0.1:4190/preview/", server.url.href), ${delay})
  `)
  await Instance.provide({
    directory: worker,
    fn: async () => {
      const parentID = requireTask(taskID).session_id!
      const session = await Session.create({ parentID, kind: "build", title: "Service process" })
      const preview = await BrowserPreviewTool.init()
      const params = {
        command: "bun service.ts",
        workdir,
        timeout: 10000,
        ...(maxLeaseMs === null ? {} : { leaseTimeout: maxLeaseMs }),
        viewports: [{ id: "desktop" as const, labelKey: "Desktop", width: 1280, height: 800 }],
      }
      const context: Tool.Context = {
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
      }
      expect((await writeScope(context)).policy).toMatchObject({
        allowNetwork: true,
        networkSource: "explicit",
        workspaceRoot: worker,
      })
      const blockedUrl = "http://127.0.0.1:4190/preview/"
      const reason = "Fetch blocks preview port 4190. Configure the server and preview URL to use the same permitted port."
      if (!workdir) {
        await expect(preview.execute({ ...params, url: blockedUrl }, context)).rejects.toThrow(reason)
        const saved = await persistBrowserPreviewTarget({ taskID, url: blockedUrl, viewports: params.viewports })
        expect(await resolveBrowserPreviewTarget({ taskID, projectRoot: primary.path })).toMatchObject({
          id: saved.id, status: "failed", url: blockedUrl, diagnostics: [reason],
        })
      }
      const result = await preview.execute(params, context)
      expect(result.metadata.targetStatus, result.metadata.output).toBe("ready")
      expect(result.metadata.startupCandidates).toContainEqual({
        source: "process-output", url: blockedUrl, reachable: false, skipReason: reason,
      })
      if (!result.metadata.targetUrl || !result.metadata.targetID) throw new Error("Expected a persisted preview target")
      expect(result.metadata.startupCandidates).toContainEqual({
        source: "process-output", url: result.metadata.targetUrl, reachable: true, persistedTargetID: result.metadata.targetID,
      })
      const response = await fetch(new URL("/cwd", result.metadata.targetUrl), { signal: AbortSignal.timeout(3000) })
      expect(await realpath(await response.text())).toBe(await realpath(serviceDirectory))
      await ProcessSupervisor.withTaskCheckpointLease(taskID, async () => {})
      const target = await resolveBrowserPreviewTarget({ taskID, projectRoot: primary.path })
      expect(target).toMatchObject({ id: result.metadata.targetID, url: result.metadata.targetUrl, status: "failed" })
      expect(result.metadata.output).toContain(receipt)
      expect(result.metadata.lifetime).toEqual({ maxLeaseMs, endsAtTaskCheckpoint: true })
      expect(JSON.parse(result.output)).toMatchObject({
        process_id: expect.stringMatching(/^bg_/),
        lifetime: { maxLeaseMs, endsAtTaskCheckpoint: true },
      })
    },
  })
}, 120_000)
