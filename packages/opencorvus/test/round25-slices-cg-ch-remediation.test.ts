import { describe, expect, test } from "bun:test"
import Ajv from "ajv"
import { asSchema } from "ai"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { normalizeYargsUnknownArgumentsMessage } from "../src/cli/unknown-options"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { ProviderSchema } from "../src/provider/schema"
import type { Provider } from "../src/provider/provider"
import { Session } from "../src/session"
import { SessionRewind } from "../src/session/rewind"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { CodeIntelTool } from "../src/tool/code-intel"
import { PublishInteractiveArtifactParameters } from "../src/tool/publish-interactive-artifact"
import { createReadAgentMessageTool } from "../src/tool/read-agent-message"
import { tmpdir } from "./fixture/fixture"

async function createTempProject(name: string) {
  return tmpdir({
    git: true,
    init: async (dir) => {
      await writeFile(path.join(dir, "README.md"), `# ${name}\n`, "utf8")
    },
  })
}

async function seedCheckpointEdit(input: {
  sessionID: string
  projectDir: string
  targetMessageID: string
  files: Record<string, { before: string; after: string }>
}) {
  const user2 = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: input.sessionID,
    role: "user",
    author: "user",
    agent: "coding",
    model: { providerID: "test", modelID: "rewind" },
    time: { created: Date.now() },
  })
  const assistant2 = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: input.sessionID,
    parentID: user2.id,
    role: "assistant",
    author: "coding",
    agent: "coding",
    providerID: "test",
    modelID: "rewind",
    path: { cwd: input.projectDir, root: input.projectDir },
    cost: 0,
    tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() + 1 },
    finish: "stop",
  })
  const entries: Array<Parameters<typeof FileCheckpoints.record>[0]["files"][number]> = []
  for (const [rel, { before, after }] of Object.entries(input.files)) {
    const abs = path.join(input.projectDir, rel)
    await writeFile(abs, after)
    entries.push({
      filePath: abs,
      existedBefore: true,
      beforeBytes: Buffer.from(before),
      afterBytes: Buffer.from(after),
    })
  }
  await FileCheckpoints.record({
    sessionID: input.sessionID,
    messageID: assistant2.id,
    tool: "edit",
    files: entries,
  })
  return { user2, assistant2 }
}

describe("Round 25 — Slices CG & CH backend/CLI/schema remediation", () => {
  test("CG-01: rewind preview predicts externally diverged file conflicts consistently with staging", async () => {
    await using project = await createTempProject("r25-cg01-single")
    const crlfPath = path.join(project.path, "crlf.txt")
    await writeFile(crlfPath, "one\r\ntwo\r\n")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CG-01 Single Conflict" })
        const target = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "rewind" },
          time: { created: Date.now() },
        })
        await seedCheckpointEdit({
          sessionID: session.id,
          projectDir: project.path,
          targetMessageID: target.id,
          files: { "crlf.txt": { before: "one\r\ntwo\r\n", after: "modified\r\ntwo\r\n" } },
        })

        // Simulate external edit after tool checkpoint.
        await writeFile(crlfPath, "manual\r\n")

        const preview = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: target.id,
          applyFiles: false,
          forkConversation: false,
        })
        expect(preview.completeness).toBe("partial")
        expect(preview.skippedFiles).toEqual(["crlf.txt"])
        expect(preview.affectedFiles).toEqual(["crlf.txt"])
        expect(preview.affectedFileOperations).toBeUndefined()
        expect(preview.filesReverted).toBe(false)

        const applied = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: target.id,
          applyFiles: true,
          forkConversation: false,
          expectedPreviewToken: preview.previewToken,
        })
        expect(applied.completeness).toBe("partial")
        expect(applied.skippedFiles).toEqual(["crlf.txt"])
        expect(applied.filesReverted).toBe(false)
        expect(await readFile(crlfPath, "utf8")).toBe("manual\r\n")

        // Post-preview disk mutation still invalidates the token with RewindPreviewStaleError.
        await writeFile(crlfPath, "manual-2\r\n")
        await expect(
          SessionRewind.rewindAndFork({
            sessionID: session.id,
            targetMessageID: target.id,
            applyFiles: true,
            forkConversation: false,
            expectedPreviewToken: preview.previewToken,
          }),
        ).rejects.toMatchObject({ name: "RewindPreviewStaleError" })
      },
    })
  })

  test("CG-01: mixed rewind preview advertises only eligible operations while listing diverged paths in skippedFiles", async () => {
    await using project = await createTempProject("r25-cg01-mixed")
    const cleanPath = path.join(project.path, "clean.txt")
    const conflictPath = path.join(project.path, "conflict.txt")
    await writeFile(cleanPath, "orig-clean\n")
    await writeFile(conflictPath, "orig-conflict\n")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CG-01 Mixed" })
        const target = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "rewind" },
          time: { created: Date.now() },
        })
        await seedCheckpointEdit({
          sessionID: session.id,
          projectDir: project.path,
          targetMessageID: target.id,
          files: {
            "clean.txt": { before: "orig-clean\n", after: "edited-clean\n" },
            "conflict.txt": { before: "orig-conflict\n", after: "edited-conflict\n" },
          },
        })
        await writeFile(conflictPath, "manual-conflict\n")

        const preview = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: target.id,
          applyFiles: false,
          forkConversation: false,
        })
        expect(preview.completeness).toBe("partial")
        expect(preview.affectedFiles).toEqual(["clean.txt", "conflict.txt"])
        expect(preview.skippedFiles).toEqual(["conflict.txt"])
        expect(preview.affectedFileOperations).toEqual([{ path: "clean.txt", operation: "restore" }])

        const applied = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: target.id,
          applyFiles: true,
          forkConversation: false,
          expectedPreviewToken: preview.previewToken,
        })
        expect(applied.completeness).toBe("partial")
        expect(applied.filesReverted).toBe(true)
        expect(applied.skippedFiles).toEqual(["conflict.txt"])
        expect(await readFile(cleanPath, "utf8")).toBe("orig-clean\n")
        expect(await readFile(conflictPath, "utf8")).toBe("manual-conflict\n")
      },
    })
  })

  test("CG-02: code_intel schema requires non-empty filePath for file-bound actions and keeps workspace_symbols optional", async () => {
    const tool = await CodeIntelTool.init()
    const schema = asSchema(tool.parameters).jsonSchema
    const ajv = new Ajv({ strict: false, validateFormats: false })
    const validate = ajv.compile(schema)

    const fileActions = ["diagnostics", "definition", "references", "document_symbols", "hover"] as const
    for (const action of fileActions) {
      expect(validate({ action })).toBe(false)
      expect(tool.parameters.safeParse({ action }).success).toBe(false)
      expect(validate({ action, filePath: "" })).toBe(false)
      expect(validate({ action, filePath: "src/main.ts" })).toBe(true)
      expect(tool.parameters.safeParse({ action, filePath: "src/main.ts" }).success).toBe(true)
    }

    expect(validate({ action: "workspace_symbols" })).toBe(true)
    expect(validate({ action: "workspace_symbols", query: "hello" })).toBe(true)
    expect(tool.parameters.safeParse({ action: "workspace_symbols", query: "hello" }).success).toBe(true)

    // Verify OpenAI strict mode root-union envelope compiles and materializes cleanly.
    const strictModel = {
      id: "gpt-5",
      providerID: "openai",
      api: { id: "gpt-5", npm: "@ai-sdk/openai" },
    } as unknown as Provider.Model
    const strictSchema = ProviderSchema.input(strictModel, tool.parameters)
    const strictValidator = ajv.compile(strictSchema.jsonSchema as object)
    expect(strictValidator({ operation: { action: "diagnostics", filePath: "src/main.ts", line: null, character: null } })).toBe(true)
    expect(strictValidator({ operation: { action: "diagnostics", line: null, character: null } })).toBe(false)
    const materialized = ProviderSchema.materializeInput(strictModel, tool.parameters, {
      operation: { action: "hover", filePath: "src/main.ts", line: 1, character: 14 },
    })
    expect(materialized).toEqual({ action: "hover", filePath: "src/main.ts", line: 1, character: 14 })
  })

  test("CG-04: normalizeYargsUnknownArgumentsMessage strips synthetic camelCase twins while preserving explicit flags", () => {
    expect(
      normalizeYargsUnknownArgumentsMessage("Unknown arguments: unknown-switch, unknownSwitch", [
        "session",
        "list",
        "--format",
        "json",
        "--unknown-switch",
      ]),
    ).toBe("Unknown argument: unknown-switch")

    expect(
      normalizeYargsUnknownArgumentsMessage("无法识别这些选项：cg-bad-flag, cgBadFlag", [
        "run",
        "--format",
        "json",
        "--cg-bad-flag",
      ]),
    ).toBe("无法识别的选项：cg-bad-flag")

    expect(
      normalizeYargsUnknownArgumentsMessage("Unknown arguments: first-flag, firstFlag, second-flag, secondFlag", [
        "session",
        "list",
        "--first-flag",
        "--second-flag=1",
      ]),
    ).toBe("Unknown arguments: first-flag, second-flag")

    // When the user explicitly supplies both hyphenated and camelCase flags, keep both.
    expect(
      normalizeYargsUnknownArgumentsMessage("Unknown arguments: foo-bar, fooBar", [
        "session",
        "list",
        "--foo-bar",
        "--fooBar",
      ]),
    ).toBe("Unknown arguments: foo-bar, fooBar")
  })

  test("CG-04 live CLI: unknown hyphenated flag emits one localized diagnostic in EN and ZH", async () => {
    const cliEntry = path.resolve(import.meta.dir, "../src/index.ts")
    for (const [lang, expected] of [
      ["en-US", "Unknown argument: unknown-switch"],
      ["zh-CN", "无法识别的选项：unknown-switch"],
    ] as const) {
      const proc = Bun.spawn([process.execPath, cliEntry, "session", "list", "--format", "json", "--unknown-switch"], {
        env: { ...process.env, OPENCORVUS_LANG: lang },
        stdout: "pipe",
        stderr: "pipe",
      })
      const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
      expect(exitCode).toBe(1)
      const parsed = JSON.parse(stdout.trim()) as { type: string; error: { data: { message: string } } }
      expect(parsed.type).toBe("error")
      expect(parsed.error.data.message).toBe(expected)
    }
  }, 20_000)

  test("CG-05: explicit z.toJSONSchema tool declarations emit Draft 7 and compile cleanly with Ajv Draft 7", () => {
    const ajv = new Ajv({ strict: false, validateFormats: false })

    const publishSchema = PublishInteractiveArtifactParameters.jsonSchema as Record<string, unknown>
    expect(publishSchema.$schema).toBe("http://json-schema.org/draft-07/schema#")
    const validatePublish = ajv.compile(publishSchema)
    expect(
      validatePublish({
        artifact: {
          schemaVersion: "1",
          title: "Summary",
          content: {
            renderer: "document@1",
            markdown: "# Hello",
          },
        },
      }),
    ).toBe(true)

    const readTool = createReadAgentMessageTool({ taskID: "tsk_01J0000000000000000000000" })
    const readSchema = asSchema(readTool.read_agent_message.inputSchema).jsonSchema as Record<string, unknown>
    expect(readSchema.$schema).toBe("http://json-schema.org/draft-07/schema#")
    const validateRead = ajv.compile(readSchema)
    expect(typeof validateRead).toBe("function")
  })
})
