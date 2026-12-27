import { describe, expect, spyOn, test } from "bun:test"
import Ajv from "ajv"
import { InvalidResponseDataError, JSONParseError } from "ai"
import z from "zod"
import { tmpdir } from "./fixture/fixture"
import { Server } from "../src/server/server"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionControl } from "../src/session/control"
import { SessionCompaction } from "../src/session/compaction"
import { Plugin } from "../src/plugin"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { Identifier } from "../src/id/id"
import { Database, eq } from "../src/storage/db"
import { ProjectTable } from "../src/project/project.sql"
import { Filesystem } from "../src/util/filesystem"
import { namedErrorStatus } from "../src/server/error-handler"
import { completedCompactionControlDisposition, summaryControlFailure } from "../src/session/loop-compaction-control"
import { transformSchema } from "../src/provider/transform-schema"
import { WriteTool } from "../src/tool/write"
import { ReadTool } from "../src/tool/read"
import { EditTool } from "../src/tool/edit"
import { GlobTool } from "../src/tool/glob"
import { ApplyPatchTool } from "../src/tool/apply_patch"
import { RunScriptTool } from "../src/tool/run-script"
import { SearchCodeTool } from "../src/tool/grep"
import { ListTool } from "../src/tool/ls"
import { bashParameters } from "../src/tool/bash-persistent"
import { QuestionTool } from "../src/tool/question"
import { StatsCommand } from "../src/cli/cmd/stats"
import { exportSession } from "../src/cli/execution/export"
import type { Target } from "../src/cli/execution/target"

async function cleanupInstances() {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
}

function removeProjectRowsForPaths(directories: readonly string[]) {
  const targets = new Set(directories.map((dir) => Filesystem.normalizeForCompare(Filesystem.resolve(dir))))
  Database.transaction((db) => {
    for (const row of db.select().from(ProjectTable).all()) {
      const matchesWorktree = targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(row.worktree)))
      const matchesSandbox = (row.sandboxes ?? []).some((sandbox) =>
        targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(sandbox))),
      )
      if (matchesWorktree || matchesSandbox) {
        db.delete(ProjectTable).where(eq(ProjectTable.id, row.id)).run()
      }
    }
  })
}

describe("Slices AW-AX Astra real-machine remediation contracts", () => {
  test("AW-01: stream cut errors classify as APIError and upstream/compaction failures map to typed HTTP 502", async () => {
    const invalidStream = new InvalidResponseDataError({
      data: { choices: [] },
      message: "Upstream SSE stream terminated before finish_reason",
    })
    const fromInvalid = Message.fromError(invalidStream, { providerID: "mock" })
    expect(fromInvalid).toMatchObject({
      name: "APIError",
      data: {
        isRetryable: true,
        metadata: { code: "AI_InvalidResponseDataError" },
      },
    })

    const parseError = new JSONParseError({
      text: "{truncated",
      cause: new SyntaxError("Unexpected end of JSON input"),
    })
    const fromParse = Message.fromError(parseError, { providerID: "mock" })
    expect(fromParse).toMatchObject({
      name: "APIError",
      data: {
        isRetryable: true,
        metadata: { code: "AI_JSONParseError" },
      },
    })

    expect(namedErrorStatus({ name: "APIError" })).toBe(502)
    expect(namedErrorStatus({ name: "CompactionSummaryInvalidError" })).toBe(502)
    expect(namedErrorStatus({ name: "CompactionContinuationMissingError" })).toBe(502)

    await using dir = await tmpdir({ git: false })
    try {
      const session = await Instance.provide({
        directory: dir.path,
        fn: () => Session.create({ kind: "assistant", title: "AW-01 summarize and prompt 502" }),
      })
      const app = Server.App()
      const q = `?directory=${encodeURIComponent(dir.path)}`

      {
        using _port = spyOn(Plugin, "openHarnessPort").mockResolvedValue({
          submit: async () => {
            throw new Message.APIError({
              message: "Upstream 502 from provider",
              statusCode: 502,
              isRetryable: true,
            })
          },
        } as unknown as Awaited<ReturnType<typeof Plugin.openHarnessPort>>)

        const res = await app.request(`/session/${encodeURIComponent(session.id)}/summarize${q}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerID: "mock", modelID: "fixture" }),
        })
        expect(res.status).toBe(502)
        expect(await res.json()).toMatchObject({
          name: "APIError",
          data: { statusCode: 502, isRetryable: true },
        })
      }

      {
        using _port = spyOn(Plugin, "openHarnessPort").mockResolvedValue({
          submit: async () => {
            throw new Message.CompactionSummaryInvalidError({
              message: "Compaction summary did not reduce history (26 >= 22 estimated tokens).",
              sessionID: session.id,
              assistantMessageID: "msg_aw01_notsmaller",
              reason: "not_smaller",
              finish: "stop",
              sourceTokens: 22,
              summaryTokens: 26,
            })
          },
        } as unknown as Awaited<ReturnType<typeof Plugin.openHarnessPort>>)

        const summarizeRes = await app.request(`/session/${encodeURIComponent(session.id)}/summarize${q}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerID: "mock", modelID: "fixture" }),
        })
        expect(summarizeRes.status).toBe(200)
        expect(await summarizeRes.json()).toBe(false)
      }

      const reconstructed = summaryControlFailure({
        id: Identifier.ascending("session_control"),
        sessionID: session.id,
        kind: "manual_summarize",
        status: "failed",
        payload: {
          error_name: "CompactionSummaryInvalidError",
          error_reason: "incomplete",
          error_message: "Compaction summary ended with length.",
          error_data: {
            message: "Compaction summary ended with length.",
            sessionID: session.id,
            assistantMessageID: "msg_aw01_reconstructed",
            reason: "incomplete",
            finish: "length",
          },
        },
        time: { created: Date.now(), updated: Date.now() },
      })
      expect(Message.CompactionSummaryInvalidError.isInstance(reconstructed)).toBe(true)
      expect(namedErrorStatus(reconstructed)).toBe(502)
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([dir.path])
    }
  }, 60_000)

  test("AW-02: summarize rejects unknown model on covered checkpoint with 400 and triggers re-compaction on new focus", async () => {
    await using dir = await tmpdir({ git: false })
    try {
      const seeded = await Instance.provide({
        directory: dir.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "AW-02 covered model validation" })
          const now = Date.now()
          const userInfo: Message.User = {
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "build",
            model: { providerID: "openai", modelID: "gpt-5" },
            time: { created: now },
          }
          await Session.updateMessage(userInfo)
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: userInfo.id,
            type: "text",
            text: "Please summarize this project state.",
          })
          const summaryInfo: Message.Assistant = {
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "compaction",
            parentID: userInfo.id,
            agent: "compaction",
            providerID: "openai",
            modelID: "gpt-5",
            protocol: "openai-chat",
            summary: true,
            finish: "stop",
            path: { cwd: dir.path, root: dir.path },
            cost: 0,
            tokens: { total: 10, input: 6, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1 },
          }
          await Session.updateMessage(summaryInfo)
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: summaryInfo.id,
            type: "text",
            text: "Concise baseline summary.",
          })
          const completedSummaryInfo: Message.Assistant = {
            ...summaryInfo,
            time: { created: now + 1, completed: now + 2 },
          }
          await Session.publishCompactionCheckpoint({
            info: completedSummaryInfo,
            part: {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: summaryInfo.id,
              type: "compaction",
              auto: false,
              anchor_id: userInfo.id,
            },
          })
          return { session, userInfo, summaryInfo: completedSummaryInfo }
        },
      })

      const app = Server.App()
      const q = `?directory=${encodeURIComponent(dir.path)}`
      const beforeControls = await Instance.provide({
        directory: dir.path,
        fn: () => SessionControl.list(seeded.session.id).length,
      })

      const invalidModelRes = await app.request(`/session/${encodeURIComponent(seeded.session.id)}/summarize${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerID: "noSuchProvider",
          modelID: "absent",
          focus: "Focus only on file paths",
        }),
      })
      expect(invalidModelRes.status).toBe(400)
      expect(await invalidModelRes.json()).toMatchObject({
        name: "ProviderModelNotFoundError",
        data: { providerID: "noSuchProvider", modelID: "absent" },
      })

      await Instance.provide({
        directory: dir.path,
        fn: async () => {
          expect(SessionControl.list(seeded.session.id).length).toBe(beforeControls)
          const messages = await Message.filterCompacted(MessageStore.stream(seeded.session.id))
          const summary = messages.find((item) => item.info.id === seeded.summaryInfo.id)!
          const focusControl = await SessionCompaction.create({
            sessionID: seeded.session.id,
            source: seeded.userInfo,
            auto: false,
            focus: "Focus only on file paths",
          })
          expect(
            completedCompactionControlDisposition({
              control: focusControl,
              summary,
              messages,
            }),
          ).toBe("compact")
        },
      })
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([dir.path])
    }
  }, 60_000)

  test("AW-03 & AW-04: core tool runtime schemas are strict and transformed provider schemas preserve strictness and branch constraints", async () => {
    await using dir = await tmpdir({ git: false })
    try {
      await Instance.provide({
        directory: dir.path,
        fn: async () => {
          const [runScript, applyPatch, edit, write, read, glob, grep, list, question] = await Promise.all([
            RunScriptTool.init(),
            ApplyPatchTool.init(),
            EditTool.init(),
            WriteTool.init(),
            ReadTool.init(),
            GlobTool.init(),
            SearchCodeTool.init(),
            ListTool.init(),
            QuestionTool.init(),
          ])
          const bashSchema = bashParameters({ supportsTty: false } as Parameters<typeof bashParameters>[0])

          // AW-03: strict runtime validation maps unknown keys to explicit Zod validation errors.
          const assertRejected = (result: { success: boolean; error?: z.ZodError }) => {
            expect(result.success).toBe(false)
            expect(result.error!.issues.length).toBeGreaterThan(0)
          }
          assertRejected(runScript.parameters.safeParse({ code: "return 1", allow_mutation: true }))
          assertRejected(applyPatch.parameters.safeParse({ patchText: "*** Begin Patch\n*** End Patch", extra: 1 }))
          assertRejected(
            edit.parameters.safeParse({ filePath: "a.txt", oldString: "a", newString: "b", unrecognized: true }),
          )
          assertRejected(bashSchema.safeParse({ command: "echo hi", description: "test", extraFlag: true }))
          assertRejected(grep.parameters.safeParse({ pattern: "foo", query: "bar" }))
          assertRejected(list.parameters.safeParse({ path: ".", extraKey: 1 }))
          assertRejected(glob.parameters.safeParse({ pattern: "*.ts", extraKey: 1 }))
          assertRejected(
            question.parameters.safeParse({
              questions: [{ header: "H", question: "Q?", options: [{ label: "A", description: "A" }] }],
              extraKey: true,
            }),
          )

          // AW-04: provider-facing Draft 7 schemas enforce closed objects and branch constraints.
          const ajv = new Ajv({ strict: false, allErrors: true })
          const defaultMode = { isGemini: false, isOpenAIStrict: false, modeKey: "default" }
          const geminiMode = { isGemini: true, isOpenAIStrict: false, modeKey: "gemini" }
          const strictMode = { isGemini: false, isOpenAIStrict: true, modeKey: "openai-strict" }

          const writeDefault = transformSchema(z.toJSONSchema(write.parameters, { target: "draft-7" }), defaultMode)
          const readDefault = transformSchema(z.toJSONSchema(read.parameters, { target: "draft-7" }), defaultMode)
          const editDefault = transformSchema(z.toJSONSchema(edit.parameters, { target: "draft-7" }), defaultMode)
          const globDefault = transformSchema(z.toJSONSchema(glob.parameters, { target: "draft-7" }), defaultMode)

          const validateWrite = ajv.compile(writeDefault)
          expect(validateWrite({ filePath: "a.txt", content: "hello" })).toBe(true)
          expect(validateWrite({ filePath: "a.txt", content: "hello", unknown: 12 })).toBe(false)
          expect(validateWrite.errors?.some((e) => e.keyword === "additionalProperties")).toBe(true)
          expect(validateWrite({ filePath: "a.txt" })).toBe(false)
          expect(validateWrite.errors?.some((e) => e.keyword === "anyOf")).toBe(true)

          const validateRead = ajv.compile(readDefault)
          expect(validateRead({ filePath: "a.txt" })).toBe(true)
          expect(validateRead({ files: ["a.txt"] })).toBe(true)
          expect(validateRead({ filePath: "a.txt", unknownField: 12 })).toBe(false)
          expect(validateRead.errors?.some((e) => e.keyword === "additionalProperties")).toBe(true)
          expect(validateRead({})).toBe(false)
          expect(validateRead.errors?.some((e) => e.keyword === "anyOf")).toBe(true)
          expect(validateRead({ filePath: "a.txt", files: ["b.txt"] })).toBe(false)
          expect(validateRead.errors?.some((e) => e.keyword === "anyOf")).toBe(true)

          const validateEdit = ajv.compile(editDefault)
          expect(validateEdit({ filePath: "a.txt", oldString: "x", newString: "y" })).toBe(true)
          expect(validateEdit({ filePath: "a.txt", edits: [{ oldString: "x", newString: "y" }] })).toBe(true)
          expect(validateEdit({ filePath: "a.txt" })).toBe(false)
          expect(validateEdit.errors?.some((e) => e.keyword === "anyOf")).toBe(true)
          expect(validateEdit({ filePath: "a.txt", oldString: "x", newString: "y", unrecognized: true })).toBe(false)
          expect(validateEdit.errors?.some((e) => e.keyword === "additionalProperties")).toBe(true)

          const validateGlob = ajv.compile(globDefault)
          expect(validateGlob({ pattern: "**/*.ts" })).toBe(true)
          expect(validateGlob({ patterns: ["**/*.ts"] })).toBe(true)
          expect(validateGlob({})).toBe(false)
          expect(validateGlob.errors?.some((e) => e.keyword === "anyOf")).toBe(true)
          expect(validateGlob({ pattern: "*.ts", patterns: ["*.js"] })).toBe(false)
          expect(validateGlob.errors?.some((e) => e.keyword === "anyOf")).toBe(true)

          // Gemini & OpenAI Strict retain root type="object" + additionalProperties=false with flattened root object keys.
          const writeGemini = transformSchema(z.toJSONSchema(write.parameters, { target: "draft-7" }), geminiMode)
          expect(writeGemini.type).toBe("object")
          expect(writeGemini.additionalProperties).toBe(false)
          expect(Object.keys(writeGemini.properties ?? {}).sort()).toEqual(["attachmentUrl", "content", "expectedAttachmentUrl", "filePath"])

          const editStrict = transformSchema(z.toJSONSchema(edit.parameters, { target: "draft-7" }), strictMode)
          expect(editStrict.type).toBe("object")
          expect(editStrict.additionalProperties).toBe(false)
          expect(editStrict.required?.toSorted()).toEqual(["edits", "filePath", "newString", "oldString", "replaceAll"])
        },
      })
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([dir.path])
    }
  }, 60_000)

  test("AW-05: opencorvus stats reads via Global.bootstrap or identity-only context and renders summary tables", async () => {
    const { Global } = await import("../src/global")
    const globalSpy = spyOn(Global, "bootstrap")
    const identitySpy = spyOn(Instance, "provideProjectIdentity")
    const logs: string[] = []
    const logSpy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "))
    })
    try {
      await StatsCommand.handler({
        _: ["stats"],
        $0: "opencorvus",
        days: 7,
        tools: undefined,
        models: undefined,
        project: undefined,
      } as Parameters<typeof StatsCommand.handler>[0])
      expect(globalSpy).toHaveBeenCalledTimes(1)
      expect(logs.join("\n")).toMatch(/OVERVIEW|概览/)

      logs.length = 0
      await StatsCommand.handler({
        _: ["stats"],
        $0: "opencorvus",
        days: 7,
        tools: undefined,
        models: undefined,
        project: "",
      } as Parameters<typeof StatsCommand.handler>[0])
      expect(identitySpy).toHaveBeenCalledTimes(1)
      expect(logs.join("\n")).toMatch(/COST & TOKENS|费用与词元/)
    } finally {
      logSpy.mockRestore()
      identitySpy.mockRestore()
      globalSpy.mockRestore()
      await cleanupInstances()
    }
  }, 60_000)

  test("AW-06: CLI md and text session export renders interactive artifacts and marks compaction checkpoints distinctly", async () => {
    const sessionID = Identifier.ascending("session")
    const userMessageID = Identifier.ascending("message")
    const artifactAssistantID = Identifier.ascending("message")
    const summaryMessageID = Identifier.ascending("message")
    const docArtifactID = Identifier.ascending("artifact")
    const chartArtifactID = Identifier.ascending("artifact")
    const now = Date.now()

    const mockTarget = {
      remote: false,
      sdk: {
        session: {
          get: async () => ({
            data: { id: sessionID, projectID: "prj_aw06", title: "AW-06 Export Session" },
            error: undefined,
          }),
          messages: async () => ({
            data: [
              {
                info: { id: userMessageID, sessionID, role: "user", author: "user", time: { created: now } },
                parts: [{ id: Identifier.ascending("part"), sessionID, messageID: userMessageID, type: "text", text: "Publish report." }],
              },
              {
                info: {
                  id: artifactAssistantID,
                  sessionID,
                  role: "assistant",
                  author: "assistant",
                  parentID: userMessageID,
                  summary: false,
                  time: { created: now + 1, completed: now + 2 },
                },
                parts: [
                  {
                    id: Identifier.ascending("part"),
                    sessionID,
                    messageID: artifactAssistantID,
                    type: "interactive-artifact",
                    artifactID: docArtifactID,
                    renderer: "document@1",
                    title: "Quarterly Field Brief",
                  },
                  {
                    id: Identifier.ascending("part"),
                    sessionID,
                    messageID: artifactAssistantID,
                    type: "interactive-artifact",
                    artifactID: chartArtifactID,
                    renderer: "candlestick@1",
                    title: "Atlas OHLCV",
                  },
                ],
              },
              {
                info: {
                  id: summaryMessageID,
                  sessionID,
                  role: "assistant",
                  author: "compaction",
                  parentID: userMessageID,
                  summary: true,
                  time: { created: now + 3, completed: now + 4 },
                },
                parts: [
                  {
                    id: Identifier.ascending("part"),
                    sessionID,
                    messageID: summaryMessageID,
                    type: "text",
                    text: "Preserved milestone checkpoint.",
                  },
                ],
              },
            ],
            error: undefined,
          }),
        },
        interactiveArtifact: {
          readSessionArtifact: async ({ artifactID }: { artifactID: string }) => {
            if (artifactID === docArtifactID) {
              return {
                data: {
                  id: docArtifactID,
                  sessionID,
                  messageID: artifactAssistantID,
                  payload: {
                    schemaVersion: "1",
                    renderer: "document@1",
                    title: "Quarterly Field Brief",
                    markdown: "## Key Finding\n\nRevenue grew 14% year-over-year.",
                  },
                  timeCreated: now + 1,
                  timeUpdated: now + 1,
                },
                error: undefined,
              }
            }
            return {
              data: {
                id: chartArtifactID,
                sessionID,
                messageID: artifactAssistantID,
                payload: {
                  schemaVersion: "1",
                  renderer: "candlestick@1",
                  title: "Atlas OHLCV",
                  series: [{ time: 1_700_000_000, open: 100, high: 110, low: 95, close: 105 }],
                },
                timeCreated: now + 1,
                timeUpdated: now + 1,
              },
              error: undefined,
            }
          },
        },
      },
    } as unknown as Target

    const mdOut = await exportSession(mockTarget, sessionID, "md")
    expect(mdOut).toContain("### Quarterly Field Brief (document@1)")
    expect(mdOut).toContain("Revenue grew 14% year-over-year.")
    expect(mdOut).toContain("### Atlas OHLCV (candlestick@1)")
    expect(mdOut).toContain(chartArtifactID)
    expect(mdOut).toMatch(new RegExp(`## (Compaction summary|压缩摘要) \\(${summaryMessageID}\\)`))
    expect(mdOut).toContain("Preserved milestone checkpoint.")

    const textOut = await exportSession(mockTarget, sessionID, "text")
    expect(textOut).toContain("Quarterly Field Brief (document@1)")
    expect(textOut).toContain("Revenue grew 14% year-over-year.")
    expect(textOut).toContain("Atlas OHLCV (candlestick@1)")
    expect(textOut).toMatch(new RegExp(`(Compaction summary|压缩摘要) \\(${summaryMessageID}\\)`))
  })
})
