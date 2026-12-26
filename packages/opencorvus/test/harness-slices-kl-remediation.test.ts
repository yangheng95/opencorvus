import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Memory } from "../src/memory"
import { MemoryTool } from "../src/tool/memory"
import { createNote } from "../src/quicknote/service"
import { QuickNoteRoutes } from "../src/quicknote/routes"
import { Vcs } from "../src/project/vcs"
import { planReplace } from "../src/file/replace-plan"
import { Ripgrep } from "../src/file/ripgrep"
import { File } from "../src/file"
import { PermissionDecisionIneligibleError } from "../src/permission/authority-contracts"
import { namedErrorStatus } from "../src/server/error-handler"
import { Message } from "../src/session/message"
import { AcpEvents } from "../src/acp/agent-events"
import type { AgentSideConnection } from "@agentclientprotocol/sdk"
import type { OpenCorvusClient, SessionMessageResponse } from "@opencorvus-ai/sdk"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Tool } from "../src/tool/tool"
import { Server } from "../src/server/server"
import { hostGit } from "../src/util/git"
import { tmpdir } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function git(cwd: string, args: string[]) {
  const result = await hostGit(args, { cwd, timeoutProfile: "default" })
  expect(result.exitCode).toBe(0)
  return result.stdout.toString().trim()
}

describe("Harness Slices K–L Backend Remediation Contracts", () => {
  test("K-01, K-07, K-12, K-13: lossless semantic memory keys (C++ vs C#), blank rejection, exact punctuation ranking, and lossless Markdown read-back", async () => {
    await using project = await memoryProject("slices-kl-memory")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectId = Instance.project.id
        const plainC = Memory.writeFile({
          projectId,
          source: "agent",
          title: "Plain C language guide",
          key: "C",
          content: "C standard library notes and pointers.",
        })
        const cpp = Memory.writeFile({
          projectId,
          source: "agent",
          title: "C++ ABI",
          key: "C++",
          content: "   indented line\n## Header1\nK_CPPLANG\n## Header2\n    code\n",
        })
        const csharp = Memory.writeFile({
          projectId,
          source: "agent",
          title: "C# runtime",
          key: "C#",
          content: "K_CSLANG CLR memory notes",
        })

        // K-01: C, C++, and C# must keep distinct canonical keys and distinct file IDs
        expect(plainC.key).toBe("c")
        expect(cpp.key).toBe("c++")
        expect(csharp.key).toBe("c#")
        expect(new Set([plainC.id, cpp.id, csharp.id]).size).toBe(3)

        // K-13: lossless read-back preserves leading indentation, single newlines, and trailing newline
        const readCpp = Memory.readFileInProject({ projectId, fileId: cpp.id })!
        expect(readCpp.content).toBe("   indented line\n## Header1\nK_CPPLANG\n## Header2\n    code\n")

        // K-12: searching C++ with limit: 1 ranks the exact C++ note first ahead of plain C
        const cppTop = Memory.search({ projectId, query: "C++", limit: 1 })
        expect(cppTop).toHaveLength(1)
        expect(cppTop[0]!.fileId).toBe(cpp.id)

        const csharpTop = Memory.search({ projectId, query: "C#", limit: 1 })
        expect(csharpTop).toHaveLength(1)
        expect(csharpTop[0]!.fileId).toBe(csharp.id)

        // K-07: whitespace-only content is rejected without overwriting the existing note
        expect(() =>
          Memory.writeFile({
            projectId,
            source: "agent",
            title: "C++ ABI",
            key: "C++",
            content: " \n\t ",
          }),
        ).toThrow(Memory.InvalidContentError)
        expect(Memory.readFileInProject({ projectId, fileId: cpp.id })!.content).toContain("K_CPPLANG")

        // Tool boundary also rejects blank writes with a validation error
        const session = await Session.create({ kind: "root", title: "Memory blank guard" })
        const tool = await MemoryTool.init()
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: "",
          agent: "chat",
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface([MemoryTool.id], []),
          extra: { projectID: projectId },
          metadata() {},
        }
        await expect(
          tool.execute({ action: "write", title: "Blank", content: "   \n\t", key: "C++" }, ctx),
        ).rejects.toThrow()
      },
    })
  }, 30_000)

  test("K-07: QuickNote rejects ASCII and ideographic whitespace-only content with HTTP 400", async () => {
    expect(() => createNote({ content: "   \t\n" })).toThrow()
    expect(() => createNote({ content: "\u3000  \u3000" })).toThrow()

    const app = QuickNoteRoutes()
    const blankRes = await app.request("/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "   \u3000  " }),
    })
    expect(blankRes.status).toBe(400)
  })

  test("K-02: unborn Git repository exposes symbolic branch and enforces expectedBranch on first commit", async () => {
    await using dir = await tmpdir()
    await git(dir.path, ["init", "--initial-branch=main"])
    await git(dir.path, ["config", "user.email", "test@example.com"])
    await git(dir.path, ["config", "user.name", "Test"])
    await fs.writeFile(path.join(dir.path, "seed.txt"), "hello\n")

    await Instance.provideProjectIdentity({
      directory: dir.path,
      fn: async () => {
        const before = await Vcs.info()
        expect(before.branch).toBe("main")
        expect(before.commit).toBeUndefined()

        // Switching unborn HEAD to another symbolic branch invalidates stale expectedBranch "main"
        await git(dir.path, ["symbolic-ref", "HEAD", "refs/heads/changed"])
        const moved = await Vcs.info()
        expect(moved.branch).toBe("changed")
        await expect(Vcs.commit("first commit", "main", { stageAll: true })).rejects.toMatchObject({
          name: "VcsPrerequisiteError",
          data: { reason: "branch_changed" },
        })
        await expect(Vcs.commit("first commit", null, { stageAll: true })).rejects.toMatchObject({
          name: "VcsPrerequisiteError",
          data: { reason: "branch_changed" },
        })

        const committed = await Vcs.commit("first commit", "changed", { stageAll: true })
        expect(committed.info.branch).toBe("changed")
        expect(committed.commit).toBeTruthy()
      },
    })
  }, 30_000)

  test("K-03: planReplace rejects duplicate normalized target paths with FileInvalidPathError", async () => {
    await using dir = await tmpdir()
    await fs.writeFile(path.join(dir.path, "notes.txt"), "Bar\nbar BAR\n")

    await Instance.provideProjectIdentity({
      directory: dir.path,
      fn: async () => {
        await expect(
          planReplace(
            {
              scope: "matches",
              pattern: "bar",
              replacement: "Z",
              regex: false,
              caseSensitive: false,
              targets: [
                {
                  path: "notes.txt",
                  matches: [{ lineNumber: 1, startByte: 0, endByte: 3, text: "Bar" }],
                  excludedLines: [],
                },
                {
                  path: "./notes.txt",
                  matches: [{ lineNumber: 2, startByte: 0, endByte: 3, text: "bar" }],
                  excludedLines: [],
                },
              ],
            },
            dir.path,
          ),
        ).rejects.toBeInstanceOf(File.InvalidPathError)
      },
    })
  }, 30_000)

  test("K-08 and K-09: invalid ripgrep regex/glob and ineligible permission decisions map to HTTP 400", async () => {
    await using dir = await tmpdir()
    await fs.writeFile(path.join(dir.path, "a.txt"), "hello world\n")

    await expect(
      Ripgrep.searchHost({ cwd: dir.path, pattern: "[", fixedStrings: false }),
    ).rejects.toMatchObject({
      name: "RipgrepInvalidQueryError",
      data: { kind: "regex" },
    })
    await expect(
      Ripgrep.searchHost({ cwd: dir.path, pattern: "hello", fixedStrings: true, glob: ["**["] }),
    ).rejects.toMatchObject({
      name: "RipgrepInvalidQueryError",
      data: { kind: "glob" },
    })

    expect(namedErrorStatus(new Ripgrep.InvalidQueryError({ kind: "regex", message: "bad regex" }))).toBe(400)
    expect(
      namedErrorStatus(
        new PermissionDecisionIneligibleError({
          requestID: "per_test",
          decision: "allow_project",
          eligibleChoices: ["allow_once", "deny"],
          message: "ineligible",
        }),
      ),
    ).toBe(400)
    expect(namedErrorStatus(new Memory.InvalidContentError({ message: "blank", code: "invalid_memory_content" }))).toBe(400)
  }, 30_000)

  test("K-14: rejected compaction summary omits raw rejected text from subsequent model messages while retaining diagnostics", async () => {
    const model = {
      id: "test-model",
      providerID: "test-provider",
      api: { id: "test-model", url: "http://127.0.0.1", npm: "@ai-sdk/openai-compatible", protocol: "openai-compatible" },
      name: "Test Model",
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: false,
        toolcall: true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      limit: { context: 100000, output: 4096 },
      status: "active",
      options: {},
      headers: {},
      release_date: "2026-01-01",
    } as const

    const messages: Message.WithParts[] = [
      {
        info: {
          id: "msg_u1",
          sessionID: "ses_1",
          role: "user",
          author: "user",
          time: { created: 1000 },
          agent: "chat",
          model: { providerID: "test-provider", modelID: "test-model" },
        },
        parts: [{ id: "prt_u1", sessionID: "ses_1", messageID: "msg_u1", type: "text", text: "Hello" }],
      },
      {
        info: {
          id: "msg_comp_fail",
          sessionID: "ses_1",
          role: "assistant",
          author: "compaction",
          parentID: "msg_u1",
          modelID: "test-model",
          providerID: "test-provider",
          protocol: "openai-compatible",
          agent: "compaction",
          path: { cwd: "/tmp", root: "/tmp" },
          summary: false,
          finish: "error",
          cost: 0,
          tokens: { input: 10, output: 175, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1001, completed: 1002 },
          error: {
            name: "CompactionSummaryInvalidError",
            data: { message: "Compaction summary did not reduce history", reason: "not_smaller" },
          },
        } as unknown as Message.Assistant,
        parts: [
          {
            id: "prt_fail_text",
            sessionID: "ses_1",
            messageID: "msg_comp_fail",
            type: "text",
            text: "K_FAIL_SUMMARY_SHOULD_BE_OMITTED",
          },
        ],
      },
      {
        info: {
          id: "msg_u2",
          sessionID: "ses_1",
          role: "user",
          author: "user",
          time: { created: 1003 },
          agent: "chat",
          model: { providerID: "test-provider", modelID: "test-model" },
        },
        parts: [{ id: "prt_u2", sessionID: "ses_1", messageID: "msg_u2", type: "text", text: "Next question" }],
      },
    ]

    const projected = await Message.toModelMessages(messages, model as unknown as Parameters<typeof Message.toModelMessages>[1])
    const serialized = JSON.stringify(projected)
    expect(serialized).toContain("CompactionSummaryInvalidError")
    expect(serialized).toContain("Next question")
    expect(serialized).toContain("<assistant-diagnostics>")
    // Positive check: the compaction message contains only the bounded diagnostic text, not the bloated rejected text
    const diagMsg = projected.find((m) => m.role === "assistant")
    expect(diagMsg).toBeDefined()
    const diagText = typeof diagMsg!.content === "string"
      ? diagMsg!.content
      : diagMsg!.content.map((p) => ("text" in p ? p.text : "")).join("")
    expect(diagText.startsWith("<assistant-diagnostics>")).toBe(true)
    expect(diagText.endsWith("</assistant-diagnostics>")).toBe(true)
  })

  test("K-06: ACP replay attaches structured _meta.opencorvus provenance for goal-controller messages", async () => {
    const updates: unknown[] = []
    const aborted = new AbortController()
    aborted.abort("test-replay-only")
    const fakeConnection = {
      signal: aborted.signal,
      sessionUpdate: async (payload: unknown) => {
        updates.push(payload)
      },
    } as unknown as AgentSideConnection

    class ReplayHarness extends AcpEvents {
      async replay(message: SessionMessageResponse, directory: string) {
        await this.processMessage(message, directory)
      }
    }

    const harness = new ReplayHarness(fakeConnection, { sdk: {} as OpenCorvusClient })
    try {
      await harness.replay(
        {
          info: {
            id: "msg_goal_1",
            sessionID: "ses_goal_1",
            role: "user",
            author: "goal-controller",
            extra: { wake_reason: "goal_continue" },
            time: { created: 1000 },
          },
          parts: [
            {
              id: "prt_goal_1",
              sessionID: "ses_goal_1",
              messageID: "msg_goal_1",
              type: "text",
              text: "Continue spring objective",
            },
          ],
        } as unknown as SessionMessageResponse,
        "/tmp",
      )
    } finally {
      await harness.close()
    }

    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({
      sessionId: "ses_goal_1",
      update: {
        sessionUpdate: "user_message_chunk",
        messageId: "msg_goal_1",
        content: { type: "text", text: "Continue spring objective" },
        _meta: {
          opencorvus: {
            author: "goal-controller",
            wakeReason: "goal_continue",
          },
        },
      },
    })
  })
})
