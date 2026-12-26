import { afterEach, expect, spyOn, test } from "bun:test"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Hono } from "hono"
import yargs from "yargs/yargs"
import { ArtifactSpace } from "@/artifact-space"
import { createSpaceChangeReader, emitArtifactSpaceChangedAfterCommit } from "@/artifact-space/events"
import { extractBrowserPreviewUrlsFromText } from "@/browser-preview/extract"
import { canonicalBrowserPreviewUrl } from "@/browser-preview/url-identity"
import { isLoopbackBrowserPreviewUrl } from "@/browser-preview/liveness"
import { GlobalBus } from "@/bus/global"
import { ChannelSupervisor } from "@/channel/supervisor"
import { ConfigCommand } from "@/cli/cmd/config"
import { ServeCommand } from "@/cli/cmd/serve"
import { probeTarget } from "@/cli/execution/diagnostics"
import { withTarget } from "@/cli/execution/target"
import { Config } from "@/config/config"
import { settleProjectRuntimeTransition } from "@/config/peers"
import { insertEngineArtifact } from "@/engine/artifact"
import { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE } from "@/engine/artifact-catalog-constants"
import { createCodebaseToolFactory } from "@/engine/codebase-tools"
import { CrossTaskArtifactDeliveryAuthorityError } from "@/engine/cross-task-artifact-import"
import { renderTaskDescription } from "@/engine/describe-render"
import { assertRepositoryAuthorities } from "@/engine/git-repository-checkpoint"
import { requireTask } from "@/engine/store"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Flag } from "@/flag/flag"
import {
  resolveEvidenceArtifactPath,
  resolveProjectRootRelativeFile,
  resolveWorkspaceReportPath,
  verifiedEvidenceOutputPath,
  verifyEvidenceFile,
} from "@/frontend-design/output/files"
import { Identifier } from "@/id/id"
import { state as pluginState } from "@/plugin/host/state-and-services"
import { Instance } from "@/project/instance"
import { createInProcessRequest, IN_PROCESS_BASE_URL } from "@/server/in-process-client"
import { generateOpenApi } from "@/server/openapi"
import { AppRoutes, resetAppRouteFactoriesForOpenApi } from "@/server/routes/app"
import { GatewayRoutes } from "@/server/routes/gateway"
import { GlobalRoutes } from "@/server/routes/global"
import { GlobalProviderRoutes } from "@/server/routes/global-provider-routes"
import { Session } from "@/session"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { SessionEventLog } from "@/session/event-log"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database, sql } from "@/storage/db"
import { appendSessionDeletedBoundaryInTransaction } from "@/task-api/retention-boundaries"
import { BrowserPreviewTool } from "@/tool/browser-preview"
import { buildExpertSquadAuthorDefinition } from "@/tool/expert-squad-author"
import { Tool } from "@/tool/tool"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function task(title: string) {
  return createEngineGitCheckpointTask({ title, projectPath: Instance.directory }, prepareDirectoryTaskBinding)
}

test("A01 gateway stats bind the board and summary to the admitted project", async () => {
  await using other = await memoryProject("other")
  await using local = await memoryProject("local")
  await Instance.provide({ directory: other.path, fn: () => task("Other board") })
  await Instance.provide({
    directory: local.path,
    fn: async () => {
      const id = await task("Local board")
      const app = new Hono().route("/gateway", GatewayRoutes())
      for (const directory of ["", "   ", other.path, local.path]) {
        const response = await app.request("/gateway/stats?limit=0002&directory=" + encodeURIComponent(directory))
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({
          project: { id: Instance.project.id, directory: Instance.directory },
          tasks: { total: 1, recent: [{ id, title: "Local board" }] },
        })
      }
    },
  })
}, 60000)

test("A02 project event carries a redacted Info while the mounted plugin converges after supersession", async () => {
  await using project = await memoryProject("config-convergence")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const directory = Instance.directory
      const plugin = path.join(directory, "example.mjs")
      await writeFile(plugin, "export default async () => ({})")
      const before = await Config.get()
      const target = { ...before, provider: { test: { options: { headers: { "X-Key": "example" } } } } }
      const intermediate = { ...before, plugin: [pathToFileURL(plugin).href] }
      const mounted = await pluginState()
      const observed: Config.Info[] = []
      const listener = (event: { directory?: string; payload: { type?: string; properties?: unknown } }) => {
        if (event.directory === directory && event.payload.type === Config.Event.ProjectChanged.type) {
          observed.push(Config.Info.parse(event.payload.properties))
        }
      }
      GlobalBus.on("event", listener)
      try {
        const sync = ChannelSupervisor.sync
        using channel = spyOn(ChannelSupervisor, "sync").mockImplementation(async (config) => {
          if (Array.isArray(config?.plugin) && config.plugin.includes(intermediate.plugin[0]!))
            throw new Error("channel unavailable")
          return sync(config)
        })
        await expect(settleProjectRuntimeTransition({ directory, before, after: intermediate })).rejects.toMatchObject({
          name: "ProjectConfigCommittedReconcileError",
        })
        expect(mounted.current.specifiers).toEqual(intermediate.plugin)
        await settleProjectRuntimeTransition({ directory, before: intermediate, after: target })
        expect(mounted.current.specifiers).toEqual(target.plugin ?? [])
        expect(observed.at(-1)?.provider?.test?.options?.headers).toEqual({ "X-Key": "<redacted>" })
        expect(target.provider.test.options.headers["X-Key"]).toBe("example")
      } finally {
        GlobalBus.off("event", listener)
      }
    },
  })
}, 60000)

test("A03 generic author projects the platform review contract for integrity workers", () => {
  const definition = buildExpertSquadAuthorDefinition({
    schema_version: 2,
    namespace: "test",
    id: "review-squad",
    label: "Review",
    description: "Independent review",
    version: "2026.12.27.1",
    product_pillars: ["work"],
    readme: "# Review",
    selector: { summary: "Review", selection_guidance: "Review", instructions: "Review" },
    scheduler: { prompt: "Coordinate", capability_refs: [] },
    capability_sets: {},
    virtual_workflows: {},
    extra_files: {},
    agents: {
      reviewer: {
        label: "Reviewer",
        description: "Audit",
        prompt: "Review",
        base_role: "integrity",
        capability_refs: [],
      },
    },
  })
  expect(definition.manifest.capability_projection.agents.reviewer).toMatchObject({
    base_role: "integrity",
    execution_contract: "platform_integrity_review",
    prompt: "agents/reviewer/system.md",
  })
})

test("A04 an already reachable service cannot convert a failed command into a preview launch", async () => {
  await using project = await memoryProject("preview-start")
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("independent") })
  const url = server.url.href
  try {
    expect(await (await fetch(server.url)).text()).toBe("independent")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // This disposable project exercises the native process profile and only serves loopback.
        await Config.updateProjectPatch({ sandbox: { mode: "full-access", allow_network: true } })
        const taskID = await task("Launch")
        const sessionID = requireTask(taskID).session_id!
        const context: Tool.Context = {
          sessionID,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "implementation-engineer",
          abort: AbortSignal.timeout(90000),
          messages: [],
          metadata() {},
          executionSurface: Tool.executionSurface(["browser_preview"], []),
          executionAuthority: await resolveSessionExecutionAuthority({
            sessionID,
            projectID: Instance.project.id,
            expected: { kind: "task", taskID },
          }),
        }
        const preview = await BrowserPreviewTool.init()
        const launch = (command: string) =>
          preview.execute(
            {
              command,
              url,
              timeout: 15000,
              viewports: [{ id: "desktop", labelKey: "Desktop", width: 1280, height: 800 }],
            },
            { ...context, callID: Identifier.ascending("call") },
          )
        const refused = await launch("pkill --help")
        expect(refused.metadata).toMatchObject({
          targetStatus: "failed",
          failure: { code: "preview_startup_failed", status: "refused", refused: true },
        })
        const result = await launch("exit 7")
        const entry = BackgroundProcessRegistry.list(sessionID).find((item) => item.id === result.metadata.process_id)
        expect(entry).toMatchObject({ status: "exited", exitCode: 7 })
        const failure = { code: "preview_startup_failed", status: "exited", exitCode: 7 }
        expect(result.metadata).toMatchObject({ targetStatus: "failed", failure })
        expect(JSON.parse(result.output)).toMatchObject({ taskID, failure })
        const port = new URL(url).port
        await server.stop(true)
        await writeFile(
          path.join(project.path, "preview.ts"),
          [
            'const server = Bun.serve({ hostname: "127.0.0.1", port: ' +
              port +
              ', fetch: () => new Response("supervised") })',
            "console.log(server.url.href)",
            "setTimeout(() => process.exit(0), 45000).unref()",
          ].join("\n"),
        )
        const ready = await launch("bun preview.ts")
        expect(ready.metadata, ready.metadata.output).toMatchObject({
          targetStatus: "ready",
          explicitUrlPersisted: true,
          targetUrl: url,
        })
        expect(await (await fetch(url)).text()).toBe("supervised")
        await BackgroundProcessRegistry.disposeSession(sessionID)
      },
    })
  } finally {
    await server.stop(true)
  }
}, 120000)

test("A05 startup URL identity preserves query-only and fragment-only suffixes and separates wildcard listeners", () => {
  const addresses = ["localhost:3000?q=1#t", "127.0.0.2:8000#Here", "[::1]:8080/A?B#C", "0.0.0.0:9000?a"]
  const expected = [
    "http://localhost:3000/?q=1#t",
    "http://127.0.0.2:8000/#Here",
    "http://[::1]:8080/A?B#C",
    "http://127.0.0.1:9000/?a",
  ]
  expect(addresses.map(canonicalBrowserPreviewUrl)).toEqual(expected)
  expect(extractBrowserPreviewUrlsFromText("http://" + addresses.join(" "))).toEqual(expected)
  expect(addresses.map((value) => isLoopbackBrowserPreviewUrl("http://" + value))).toEqual([true, true, true, false])
})

test("A06 recovery describes observed occurrences and cross-task authority preserves the source identity", () => {
  const report = renderTaskDescription({
    id: "task",
    title: "Recover",
    source: "api",
    request: "Repair",
    status: "inactive",
    budget: { max_executor_groups: 2 },
    goals: [],
    recent_infrastructure_failures: [
      { artifact_id: "a", time_created: 1, component: "shell", operation: "start", reason: "exit" },
    ],
    recent_agent_failures: [{ decision_id: "d", time_created: 2, key: "review", reason: "quota" }],
    open_tool_calls_without_current_owner: [
      {
        session_id: "s",
        session_kind: "build",
        message_id: "m",
        part_id: "p",
        time_created: 3,
        tool_name: "read",
        call_id: "call",
        status: "running",
      },
    ],
    recent_tool_execute_failures: [
      { artifact_id: "b", time_created: 4, tool_name: "read", call_id: "call", reason: "interrupted" },
    ],
  })
  expect(report).toContain("Workflow references are optional")
  expect(report).toContain("occurrence_not_committed, choose an initial dispatch if work is still needed")
  expect(report).toContain(
    "occurrence_committed, continue the same occurrence and child Session using its exact dispatch ID",
  )
  expect(new CrossTaskArtifactDeliveryAuthorityError("task", null, [])).toMatchObject({
    code: "CROSS_TASK_ARTIFACT_DELIVERY_AUTHORITY_REQUIRED",
    sourceTaskID: "task",
    requestedLocator: null,
    allowedLocators: [],
    message: expect.stringContaining("current settled Task observation authorizing the explicit Artifact locator"),
  })
})

async function userMessage(sessionID: string) {
  return Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "coding",
    model: { providerID: "test", modelID: "test" },
    time: { created: Date.now() },
  })
}

test("A07 rollout import and retained deletion keep live conversation search aligned with the surviving messages", async () => {
  await using project = await memoryProject("rollout-search")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "Original" })
      const user = await userMessage(source.id)
      await Session.updatePart({
        id: Identifier.ascending("part"),
        messageID: user.id,
        sessionID: source.id,
        type: "text",
        text: "chrysanthemum",
      })
      const replay = await Session.create({ kind: "assistant", title: "Imported" })
      await SessionEventLog.importJsonl(replay.id, await SessionEventLog.exportJsonl(source.id))
      const hits = () =>
        Database.use((db) =>
          db
            .all<{ id: string }>(
              sql`
      SELECT m.session_id id FROM conversation_user_fts f
      JOIN part p ON p.rowid=f.rowid AND p.id=f.part_id
      JOIN message m ON m.id=p.message_id AND m.id=f.message_id
      WHERE conversation_user_fts MATCH 'chrysanthemum'
      ORDER BY m.session_id`,
            )
            .map((row) => row.id),
        )
      expect(hits()).toEqual([source.id, replay.id].sort())
      Database.immediateTransaction((db) => appendSessionDeletedBoundaryInTransaction(db, replay.id))
      expect(hits()).toEqual([source.id])
      expect(Database.use((db) => db.get<{ id: string }>(sql`SELECT id FROM session WHERE id=${replay.id}`))).toEqual({
        id: replay.id,
      })
    },
  })
}, 60000)

test("A08 revisions retain 500 per project, signal a refresh across a gap and continue monotonically", async () => {
  await using peer = await memoryProject("other-space")
  const second = await Instance.provide({
    directory: peer.path,
    fn: async () => ({
      projectID: Instance.project.id,
      directory: Instance.directory,
    }),
  })
  await using project = await memoryProject("change-retention")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const directory = Instance.directory
      const change = { projectID, directory, action: "upserted" as const }
      const gaps: unknown[] = []
      const reader = createSpaceChangeReader({ afterRevision: 0, onGap: (gap) => gaps.push(gap) })
      Database.immediateTransaction(() => {
        for (let i = 1; i <= 502; i++) emitArtifactSpaceChangedAfterCommit({ ...change, entryID: "entry-" + i })
        emitArtifactSpaceChangedAfterCommit({ ...change, ...second, entryID: "separate" })
      })
      const changes = [...reader()]
      expect(changes).toHaveLength(501)
      expect(gaps).toEqual([{ afterRevision: 0, firstAvailableRevision: 3, fullRefresh: true }])
      expect(changes[0]).toEqual({ ...change, sequence: 3 })
      expect(changes.at(-1)).toMatchObject({ ...second, entryID: "separate", sequence: 503 })
      emitArtifactSpaceChangedAfterCommit({ ...change, entryID: "latest" })
      expect([...reader()]).toEqual([{ ...change, entryID: "latest", sequence: 504 }])
    },
  })
}, 60000)

test("A08 evidence roles give each capture one screenshot, keeping ordinary receipt-named JSON deliverables", async () => {
  await using project = await memoryProject("capture-roles")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const taskID = await task("Captures")
      const sessionID = requireTask(taskID).session_id!
      const message = await userMessage(sessionID)
      const image = await AttachmentStore.write(projectID, Buffer.from("sample"), "image/png", "capture.png")
      const report = await AttachmentStore.write(
        projectID,
        Buffer.from("{}"),
        "application/json",
        "audit-validation-receipt.json",
      )
      const receipt = await AttachmentStore.write(
        projectID,
        Buffer.from('{"ok":true}'),
        "application/vnd.opencorvus.work-artifact-validation-receipt+json",
        "audit.json",
      )
      const snapshot = {
        schema_version: 2,
        project_id: projectID,
        task_id: taskID,
        snapshot_id: crypto.randomUUID(),
        manifest_sha256: report.sha,
      }
      const resource = (file: typeof image, name: string) => ({
        snapshot,
        tree: "deliverables",
        path: name,
        media_type: file.mime,
        bytes: file.size,
        sha256: file.sha,
      })
      Database.immediateTransaction((db) => {
        insertEngineArtifact(db, {
          taskID,
          kind: "browser_preview_evidence",
          label: "Capture",
          payload: {
            schema_version: 1,
            artifact_type: BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE,
            producer: { owner_kind: "core", component_id: "browser-preview", operation_id: "capture" },
            payload: { operation_kind: "preview-capture", resource_roles: { manifest: 0, capture: 1 } },
            source_artifact_locators: [],
            observed_artifact_locators: [],
            resources: [resource(report, "0000-manifest.json"), resource(image, "0001-screen.png")],
          },
        })
        for (const [toolName, attachments] of [
          ["browser_preview_capture", [image]],
          ["publish", [report, receipt]],
        ] as const) {
          ArtifactSpace.syncToolOutcomeAttachmentsInTransaction(db, {
            sessionID,
            messageID: message.id,
            toolPartID: Identifier.ascending("part"),
            toolName,
            attachments,
            timeCreated: Date.now(),
          })
        }
      })
      expect(ArtifactSpace.list().items.map((item) => item.title)).toEqual(["audit-validation-receipt.json"])
      expect(ArtifactSpace.list({ category: "screenshot" }).items.map((item) => item.title)).toEqual([
        "0001-screen.png",
      ])
    },
  })
}, 60000)

test("A08 editable Office bytes follow the source sidecar and unknown source lengths stay unknown", async () => {
  await using project = await memoryProject("office-bytes")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const session = await Session.create({ kind: "assistant", title: "Office" })
      const message = await userMessage(session.id)
      const doc = await AttachmentStore.write(
        projectID,
        Buffer.from("editable source"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "report.docx",
      )
      const pdf = await AttachmentStore.write(projectID, Buffer.from("preview"), "application/pdf", "report.pdf")
      const entries: Array<number | null | undefined> = []
      const { syncInteractiveArtifactInTransaction } = await import("@/artifact-space/projection")
      Database.immediateTransaction((db) => {
        for (const sourceSha of [doc.sha, "b".repeat(64)]) {
          syncInteractiveArtifactInTransaction(
            db,
            {
              record: {
                id: Identifier.ascending("artifact"),
                sessionID: session.id,
                messageID: message.id,
                timeCreated: 1,
                timeUpdated: 1,
                payload: { schemaVersion: "1", title: "Office", renderer: "file-preview@1", kind: "pdf", source: pdf },
              },
              toolName: "work_artifact_deliver",
              toolAttachments: [
                { sourceSha, mime: doc.mime, filename: doc.filename, url: doc.url.replace(doc.sha, sourceSha) },
              ],
            },
            (row) => {
              expect(row.category).toBe("document")
              expect(JSON.parse(row.source_download_json!)).toMatchObject({ mime: doc.mime, sha: sourceSha })
              entries.push(row.byte_size)
            },
          )
        }
      })
      expect(entries).toEqual([doc.size, null])
    },
  })
}, 60000)

test("A09 canonical child paths with leading dots remain inside all three project boundaries", async () => {
  await using project = await memoryProject("containment")
  const root = await realpath(project.path)
  const relative = "..draft/src/app.ts"
  const file = path.join(root, relative)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, "export const draft = true")
  expect(resolveWorkspaceReportPath(root, relative)).toBe(file)
  expect(resolveProjectRootRelativeFile(root, relative)).toBe(file)
  const evidence = resolveEvidenceArtifactPath({ artifactRoot: root }, relative)!
  expect(verifyEvidenceFile(root, evidence)).toBe(file)
  const target = path.join(root, "visual-html-skeleton", "..draft", "report.html")
  expect(verifiedEvidenceOutputPath(root, target)).toBe(target)
  await Instance.provide({
    directory: root,
    fn: async () => {
      const taskID = await task("Read draft")
      const sessionID = requireTask(taskID).session_id!
      const reader = createCodebaseToolFactory(root).materializeExact("read") as unknown as {
        execute(
          input: { filePath: string },
          options: { toolCallId: string; messages: []; context: object; opencorvus: { sessionID: string } },
        ): Promise<string>
      }
      const options = { toolCallId: "check", messages: [] as [], context: {}, opencorvus: { sessionID } }
      expect(await reader.execute({ filePath: relative }, options)).toContain("1: export const draft = true")
      expect(await reader.execute({ filePath: "../outside" }, options)).toBe(
        "Error: path is outside the project boundary.",
      )
    },
  })
  const { copyFixtureGit } = await import("./fixture/fixture")
  const { repositoryAuthority } = await import("@/engine/repository-tree")
  const { EngineGitProcess } = await import("@/engine/git-process")
  await copyFixtureGit(path.join(root, "..draft"), "unborn")
  const repositories = await Promise.all(
    [".", "..draft"].map(async (name, depth) => {
      const directory = path.resolve(root, name)
      const head = await EngineGitProcess.symbolicHeadAt(directory)
      const authority = await repositoryAuthority({ directory, path: name, depth }, head.text().trim())
      return { path: name, depth, authority }
    }),
  )
  await assertRepositoryAuthorities(root, repositories)
  expect(repositories.map((row) => row.authority.workspace)).toEqual([root, path.join(root, "..draft")])
}, 120000)

test("A10 in-process requests and server flags read the same rotated credentials", () => {
  const names = ["OPENCORVUS_SERVER_USERNAME", "OPENCORVUS_SERVER_PASSWORD"]
  const initial = names.map((name) => process.env[name])
  try {
    for (const suffix of ["one", "two"]) {
      const username = "operator-" + suffix
      const password = "example-" + suffix
      process.env.OPENCORVUS_SERVER_USERNAME = username
      process.env.OPENCORVUS_SERVER_PASSWORD = password
      expect([Flag.OPENCORVUS_SERVER_USERNAME, Flag.OPENCORVUS_SERVER_PASSWORD]).toEqual([username, password])
      expect(createInProcessRequest(IN_PROCESS_BASE_URL).headers.get("authorization")).toBe(
        "Basic " + Buffer.from(username + ":" + password).toString("base64"),
      )
    }
  } finally {
    names.forEach((name, index) => {
      const value = initial[index]
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    })
  }
})

test("A10 route validators reject non-decimal input and preserve sentinel and upper bounds", async () => {
  await using project = await memoryProject("query-contract")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const app = AppRoutes()
      for (const url of [
        "/gateway/stats?limit=0x20",
        "/mailbox?limit=1e1",
        "/gateway/rsi/generations?limit=1.0",
        "/gateway/rsi/events?limit=0x10",
        "/gateway/rsi/logs?beforeSeq=1e2",
        "/gateway/rsi/logs?limit=+10",
        "/gateway/rsi/conversations?limit=1e1",
        "/pty/example/output?cursor=",
        "/pty/example/output?cursor=-2",
        "/log?n=1e3",
        "/log/tail?n=0x10",
        "/gateway/stats?limit=501",
      ]) {
        expect((await app.request(url)).status, url).toBe(400)
      }
      expect((await app.request("/gateway/stats?limit=500")).status).toBe(200)
      expect((await app.request("/mailbox?limit=100")).status).toBe(200)
      expect((await app.request("/pty/example/output?cursor=-1")).status).toBe(404)
    },
  })
}, 60000)

test("A10 resetting global routes and rebuilding the OpenAPI inventory renew provider factories", async () => {
  GlobalRoutes()
  using reset = spyOn(GlobalProviderRoutes, "reset")
  GlobalRoutes.reset()
  expect(reset).toHaveBeenCalledTimes(1)
  await generateOpenApi({ AppRoutes, resetAppRouteFactoriesForOpenApi })
  expect(reset).toHaveBeenCalledTimes(3)
}, 60000)

test("A10 CLI config supplies the project-owned baseline on local environment creation and updates", async () => {
  await using project = await memoryProject("cli-config")
  using write = spyOn(Config, "updateProjectPatch")
  for (const name of ["alpha", "beta"]) {
    await yargs([])
      .exitProcess(false)
      .command(ConfigCommand)
      .parseAsync(["config", "set", "local_environment.name", name, "--project", "--dir", project.path])
  }
  expect(write.mock.calls.map((call) => call[2])).toEqual([null, { name: "alpha" }])
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      expect((await Config.getProject()).local_environment).toMatchObject({ name: "beta" })
    },
  })
}, 60000)

test("A10 serve explains what the initial workspace selects", async () => {
  let help = ""
  await yargs([])
    .wrap(null)
    .exitProcess(false)
    .command(ServeCommand)
    .parseAsync(["serve", "--help"], (error, _args, output) => {
      if (error) throw error
      help = output
    })
  expect(help).toMatch(/--project-dir.*(initial default workspace|初始默认工作区)/i)
  expect(help).toContain("x-opencorvus-directory")
  const { initialWorkspaceMessage } = await import("@/cli/cmd/serve-impl")
  expect(initialWorkspaceMessage("/workspace")).toMatch(/(Initial default workspace.*|.*初始默认工作区) \/workspace$/)
})

test("A10 strict readiness includes explicit HTTP health failures even with successful session reads", async () => {
  const responses: Record<string, unknown> = {
    "/config": {},
    "/vcs": {},
    "/provider": { all: [], connected: [], issues: [] },
    "/mcp": {},
    "/permission": [],
    "/question": [],
    "/session": [],
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      return Response.json(responses[new URL(req.url).pathname])
    },
  })
  try {
    for (const state of [{ healthy: false }, { healthy: true, databaseUnavailable: { code: "SQLITE_BUSY" } }]) {
      responses["/global/health"] = { version: "test", ...state }
      const status = await withTarget({ attach: server.url.origin, dir: process.cwd() }, probeTarget)
      expect(status).toMatchObject({ workspaceReady: false, database: { healthy: false } })
      expect(status.failures.map((failure) => [failure.id, failure.state])).toEqual([["global.health", "fail"]])
    }
  } finally {
    await server.stop(true)
  }
}, 60000)

test("A10 scorecard and timeline share the event-log public projection", () => {
  const sessionID = "session"
  const events = [
    { session_id: sessionID, time_created: 1, seq: 1, ref_id: "u", kind: "user_input" as const, payload: {} },
    {
      session_id: sessionID,
      time_created: 2,
      seq: 2,
      ref_id: "a",
      kind: "assistant_turn" as const,
      payload: { parent_id: "u", finish: "stop", tokens: { input: 42, output: 8, cache: { read: 5, write: 3 } } },
    },
  ]
  const card = SessionEventLog.evaluateHarnessScorecard(sessionID, events)
  expect(card).toMatchObject({ sessionID, totalEvents: 2, userTurns: 1, assistantTurns: 1, firstTurnPromptTokens: 50 })
  expect(SessionEventLog.formatHarnessScorecard(card)).toContain("50")
  expect(SessionEventLog.projectTimeline(events).totals).toMatchObject({ inputTokens: 42, cacheReadTokens: 5 })
})
