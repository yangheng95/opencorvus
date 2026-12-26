import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Sandbox } from "@/sandbox"
import { createBashNetwork } from "@/tool/bash-network"
import { createToolExecutionDeadline } from "@/tool/execution-deadline"
import { executeWebFetch, WebFetchParameters } from "@/tool/webfetch"
import { WriteTool } from "@/tool/write"
import { Tool } from "@/tool/tool"
import { HarnessOpSchema } from "@/runtime/harness-protocol"
import { Session } from "@/session"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionPromptState } from "@/session/prompt/state"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { Process } from "@/util/process"
import { Instance } from "@/project/instance"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Database, eq } from "@/storage/db"
import { ProjectTable } from "@/project/project.sql"
import { ArtifactSpace } from "@/artifact-space"
import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Slices I-J Backend & CLI Remediation Contracts", () => {
  test("I-01: full-access with explicit allow_network=false enforces proxy consistently in report and bash network", async () => {
    const winBackend: NonNullable<Parameters<typeof Sandbox.describeEnforcement>[1]> = {
      platform: "win32",
      backend: "windows-restricted-token",
      kernelFilesystemIsolation: false,
      kernelReadOnlyIsolation: true,
      networkIsolation: false,
      detail: "Windows Restricted Token",
    }
    const lockedFullAccess = Sandbox.resolvePolicy("D:/workspace/app", {
      env: {},
      backend: winBackend,
      config: { mode: "full-access", allow_network: false },
    })
    expect(lockedFullAccess.mode).toBe("full-access")
    expect(lockedFullAccess.allowNetwork).toBe(false)

    const report = Sandbox.describeEnforcement(lockedFullAccess, winBackend)
    expect(report.networkEnforcement).toBe("proxy-enforced")
    expect(report.summary).toContain("network: proxy-enforced")

    const defaultFullAccess = Sandbox.resolvePolicy("D:/workspace/app", {
      env: {},
      backend: winBackend,
      config: { mode: "full-access" },
    })
    expect(Sandbox.describeEnforcement(defaultFullAccess, winBackend).networkEnforcement).toBe("unconfined")

    const childEnv: NodeJS.ProcessEnv = {}
    const abort = new AbortController()
    using deadline = createToolExecutionDeadline({ timeoutMs: 10_000, settlementMs: 1_000, signal: abort.signal })
    const network = createBashNetwork(lockedFullAccess, winBackend, false, childEnv, deadline)
    const cleanup = await network.acquireResources()
    try {
      expect(network.proxy).toBeDefined()
      expect(childEnv.HTTP_PROXY).toBe(network.proxy!.url)
      expect(childEnv.HTTPS_PROXY).toBe(network.proxy!.url)
    } finally {
      await cleanup()
    }
  })

  test("I-02: interrupt op validates stopBackground and abortSession disposes background processes only when stopBackground=true", async () => {
    const parsed = HarnessOpSchema.parse({ type: "interrupt", clearInbox: false, stopBackground: true })
    expect(parsed.type).toBe("interrupt")
    if (parsed.type === "interrupt") expect(parsed.stopBackground).toBe(true)

    await using project = await memoryProject("remediation-i02-abort-bg")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Abort bg scope" })
        const child = await Process.spawnHost([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
          cwd: project.path,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        })
        const bgID = "bg_i02_test"
        BackgroundProcessRegistry.register({
          id: bgID,
          sessionID: session.id,
          pid: child.pid,
          command: "sleep-loop",
          description: "long running server",
          cwd: project.path,
          tty: false,
          stop: async () => {
            await child.terminate()
            return child.exited.then((code) => code ?? 0).catch(() => 0)
          },
        })
        try {
          const defaultAbort = await SessionInboxRunner.abortSession({
            session,
            origin: createExecutionCancellationOrigin({
              actor: "user",
              source: "session.abort",
              surface: "session",
              requestID: "req_i02_keep",
              reason: "keep bg",
              targetSessionID: session.id,
            }),
          })
          expect(defaultAbort.aborted).toBe(true)
          expect(BackgroundProcessRegistry.find(session.id, bgID)?.status).toBe("running")

          const stopBgAbort = await SessionInboxRunner.abortSession({
            session,
            origin: createExecutionCancellationOrigin({
              actor: "user",
              source: "session.abort",
              surface: "session",
              requestID: "req_i02_stop",
              reason: "stop bg",
              targetSessionID: session.id,
            }),
            stopBackground: true,
          })
          expect(stopBgAbort.aborted).toBe(true)
          expect(BackgroundProcessRegistry.list(session.id)).toEqual([])
        } finally {
          await BackgroundProcessRegistry.disposeSession(session.id, project.path)
        }
      },
    })
  })

  test("I-03: beginAssistantReplyWithCommit returns monotonically bumped created timestamp matching SQLite", async () => {
    await using project = await memoryProject("remediation-i03-timestamp")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Timestamp sync" })
        const now = Date.now()
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "work",
          model: { providerID: "openai", modelID: "gpt-5" },
          time: { created: now + 50 },
        })
        const assistantDraft = {
          id: Identifier.ascending("message"),
          parentID: user.id,
          acceptedInputMessageIDs: [user.id],
          role: "assistant" as const,
          author: "work",
          agent: "work",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: "gpt-5",
          protocol: "openai-responses" as const,
          providerID: "openai",
          time: { created: now },
          sessionID: session.id,
        }
        const committed = await Session.beginAssistantReplyWithCommit(assistantDraft, () => undefined)
        expect(committed.time.created).toBeGreaterThan(now)
        expect(committed.time.created).toBeGreaterThan(user.time.created)
      },
    })
  })

  test("I-04: nested withPromptOwnerCapture forwards captured owner to both outer and inner listeners", async () => {
    await using project = await memoryProject("remediation-i04-nested-capture")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Nested capture" })
        let outerOwner: AbortSignal | undefined
        let innerOwner: AbortSignal | undefined
        SessionPromptState.withPromptOwnerCapture(
          session.id,
          (owner) => {
            outerOwner = owner
          },
          () =>
            SessionPromptState.withPromptOwnerCapture(
              session.id,
              (owner) => {
                innerOwner = owner
              },
              () => {
                const abort = SessionPromptState.start(session.id)
                expect(abort).toBeDefined()
                SessionPromptState.finish(session.id, abort!)
              },
            ),
        )
        expect(outerOwner).toBeDefined()
        expect(innerOwner).toBe(outerOwner)
      },
    })
  })

  test("I-05, I-06, I-09: webfetch rejects unknown keys, preserves binary PDF/octet-stream without text corruption, and preserves HTML tables", async () => {
    const rejected = WebFetchParameters.safeParse({
      url: "https://example.com",
      headers: { "X-Audit": "present" },
    })
    expect(rejected.success).toBe(false)

    await using project = await memoryProject("remediation-webfetch")
    const pdfBytes = Buffer.from("%PDF-1.3\n1 0 obj\n<< /Length 4 >>\nstream\n\x00\x01\x02\x03\nendstream\nendobj\n%%EOF", "latin1")
    const binBytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x03])
    const tableHtml = "<html><head><title>Metrics</title></head><body><table><thead><tr><th>X</th><th>Y</th></tr></thead><tbody><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></tbody></table></body></html>"

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const pathname = new URL(req.url).pathname
        if (pathname === "/doc.pdf") {
          return new Response(pdfBytes, { headers: { "content-type": "application/pdf" } })
        }
        if (pathname === "/blob.bin") {
          return new Response(binBytes, { headers: { "content-type": "application/octet-stream" } })
        }
        return new Response(tableHtml, { headers: { "content-type": "text/html; charset=utf-8" } })
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "WebFetch checks" })
          const executionAuthority = await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          })
          const ctx: Tool.Context = {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: "call_wf_test",
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority,
            executionSurface: Tool.executionSurface(["webfetch"], []),
            metadata() {},
          }

          const pdfResult = await executeWebFetch({ url: `${server.url}doc.pdf`, format: "markdown" }, ctx)
          expect(pdfResult.metadata).toMatchObject({ binary: true, mime: "application/pdf", originalBytes: pdfBytes.byteLength })
          expect(pdfResult.output).toContain("application/pdf")
          expect(pdfResult.attachments).toHaveLength(1)
          expect(pdfResult.attachments![0]!.mime).toBe("application/pdf")
          expect(pdfResult.sources[0]!.snippet).toBeUndefined()

          const binResult = await executeWebFetch({ url: `${server.url}blob.bin`, format: "text" }, ctx)
          expect(binResult.metadata).toMatchObject({ binary: true, mime: "application/octet-stream", originalBytes: binBytes.byteLength })
          expect(binResult.output).toContain("Binary response (application/octet-stream")

          const mdTable = await executeWebFetch({ url: `${server.url}table`, format: "markdown" }, ctx)
          expect(mdTable.output).toContain("| X | Y |")
          expect(mdTable.output).toContain("| --- | --- |")
          expect(mdTable.output).toContain("| A | B |")
          expect(mdTable.output).toContain("| C | D |")

          const textTable = await executeWebFetch({ url: `${server.url}table`, format: "text" }, ctx)
          const textLines = textTable.output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
          expect(textLines.length).toBeGreaterThanOrEqual(3)
          expect(textLines[0]).toMatch(/X\s+Y/)
          expect(textLines[1]).toMatch(/A\s+B/)
          expect(textLines[2]).toMatch(/C\s+D/)
        },
      })
    } finally {
      await server.stop(true)
    }
  })

  test("I-07: WriteTool rejects an existing directory with explicit path-kind error instead of FileWriteConflictError", async () => {
    await using project = await memoryProject("remediation-i07-write-dir")
    const dirTarget = path.join(project.path, "subdir")
    await fs.mkdir(dirTarget, { recursive: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Write dir check" })
        const executionAuthority = await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: { kind: "conversation" },
        })
        const tool = await WriteTool.init()
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: "call_write_dir",
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          executionAuthority,
          executionSurface: Tool.executionSurface(["write"], []),
          metadata() {},
        }
        await expect(tool.execute({ filePath: dirTarget, content: "hello" }, ctx)).rejects.toThrow(
          `Path is a directory, not a file: ${dirTarget}`,
        )
      },
    })
  })

  test("J-05 and A-01: ArtifactSpace resolves worktree directories via project.sandboxes and applies literal punctuation precision for C++", async () => {
    await using project = await memoryProject("remediation-space-search-wt")
    const worktreePath = path.join(project.path, "..", `${path.basename(project.path)}-wt`)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        Database.use((db) => {
          db.update(ProjectTable)
            .set({ sandboxes: [worktreePath] })
            .where(eq(ProjectTable.id, Instance.project.id))
            .run()
        })
        const session = await Session.create({ kind: "assistant", title: "Alpha Space" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "work",
          model: { providerID: "openai", modelID: "gpt-5" },
          time: { created: Date.now() },
        })
        const assistant = await Session.beginAssistantReplyWithCommit(
          {
            id: Identifier.ascending("message"),
            parentID: user.id,
            acceptedInputMessageIDs: [user.id],
            role: "assistant",
            author: "work",
            agent: "work",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            modelID: "gpt-5",
            protocol: "openai-responses",
            providerID: "openai",
            time: { created: Date.now() + 1 },
            sessionID: session.id,
          },
          () => undefined,
        )
        await publishInteractiveArtifact({
          sessionID: session.id,
          messageID: assistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "code@1",
            title: "Alpha · C++ foo-bar · App",
            language: "typescript",
            source: "export const lang = 'C++'",
          },
        })
        await publishInteractiveArtifact({
          sessionID: session.id,
          messageID: assistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "diagram@1",
            title: "Alpha · 系统架构 Architecture",
            source: "flowchart LR\nA[Start] --> B[Build]\nB --> C[Publish]",
          },
        })

        // A-01: Querying by registered worktree path resolves the parent project cleanly
        const byWorktree = ArtifactSpace.list({ directory: worktreePath })
        expect(byWorktree.items.map((item) => item.title).sort()).toEqual([
          "Alpha · C++ foo-bar · App",
          "Alpha · 系统架构 Architecture",
        ])

        // J-05: Searching C++ returns only the C++ artifact, not the Mermaid diagram with node C
        const cppSearch = ArtifactSpace.list({ directory: project.path, search: "C++" })
        expect(cppSearch.items.map((item) => item.title)).toEqual(["Alpha · C++ foo-bar · App"])

        // Plain bilingual searches continue to work cleanly
        const zhSearch = ArtifactSpace.list({ directory: project.path, search: "架构" })
        expect(zhSearch.items.map((item) => item.title)).toEqual(["Alpha · 系统架构 Architecture"])
      },
    })
  })
})
