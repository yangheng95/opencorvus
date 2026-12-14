import { afterAll, describe, expect, test } from "bun:test"
import { conversationAuthority } from "./fixture/conversation-authority"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Config } from "../src/config/config"
import { PrimaryAssistantRegistry } from "../src/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "../src/agent/session-agent-runtime"
import { materializeUserMessage, preparedUserMessageFromPreflight } from "../src/session/prompt/parts"
import { EngineService } from "../src/task-api"
import { ApplyPatchTool } from "../src/tool/apply_patch"
import { CodeIntelTool } from "../src/tool/code-intel"
import { EditTool } from "../src/tool/edit"
import { BashTool } from "../src/tool/bash"
import { GlobTool } from "../src/tool/glob"
import { SearchCodeTool } from "../src/tool/grep"
import { ListTool } from "../src/tool/ls"
import { ReadTool } from "../src/tool/read"
import { Tool } from "../src/tool/tool"
import { executeWebFetch } from "../src/tool/webfetch"
import { WriteTool } from "../src/tool/write"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(async () => {
  await resetMemoryDatabase()
})

async function conversationContext(): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Conversation execution authority" })
  return {
    sessionID: session.id,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("call"),
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    executionAuthority: await conversationAuthority(session.id),
    executionSurface: Tool.executionSurface(
      ["write", "edit", "apply_patch", "read", "glob", "search_code", "list", "bash", "webfetch", "code_intel"],
      [],
    ),
    metadata() {},
  }
}

describe("conversation Tool execution authority", () => {
  test.each(["physically_deleted", "tombstoned"] as const)("a %s session reports its identity on resolution and replay", async (status) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const context = await conversationContext()
        const { sessionID } = context
        const [write, edit, patch, shell, intel] = await Promise.all([
          WriteTool.init(), EditTool.init(), ApplyPatchTool.init(), BashTool.init(), CodeIntelTool.init(),
        ])
        const projectID = Instance.project.id
        const source = path.join(project.path, "source.txt")
        await fs.writeFile(source, "owned sample\n")
        if (status === "tombstoned") {
          await Session.mergeMetadata({ sessionID, patch: { globalChatStart: { requestID: "retained-tool-context" } } })
        }
        const original = await Session.getInProject({ sessionID, projectID })
        const deletion = await EngineService.deleteSession(sessionID, { projectID })
        expect(deletion).toMatchObject({ status, sessionID, sessionHistoryRetained: status === "tombstoned" })
        const missing = { name: "NotFoundError", data: { message: `Session not found: ${sessionID}` } }
        const owner = { sessionID, projectID, expected: { kind: "conversation" as const } }
        await expect(resolveSessionExecutionAuthority(owner)).rejects.toMatchObject(missing)
        await expect(resolveSessionExecutionAuthority({ ...owner, pendingSession: original })).rejects.toMatchObject(missing)
        const read = await ReadTool.init()
        await expect(read.execute({ filePath: source }, context)).rejects.toMatchObject(missing)
        await expect(read.execute({ files: [source] }, context)).rejects.toMatchObject(missing)
        await expect((await GlobTool.init()).execute({ pattern: "*.txt" }, context)).rejects.toMatchObject(missing)
        await expect((await ListTool.init()).execute({ path: project.path }, context)).rejects.toMatchObject(missing)
        await expect((await SearchCodeTool.init()).execute({ pattern: "owned", path: source }, context)).rejects.toMatchObject(missing)
        const filePath = path.join(project.path, "sample.txt")
        await expect(write.execute({ filePath, content: "sample" }, context)).rejects.toMatchObject(missing)
        await expect(edit.execute({ filePath, oldString: "", newString: "sample" }, context)).rejects.toMatchObject(missing)
        const patchText = "*** Begin Patch\n*** Add File: sample.txt\n+sample\n*** End Patch"
        await expect(patch.execute({ patchText }, context)).rejects.toMatchObject(missing)
        await expect(shell.execute({ command: "echo sample", description: "Print sample" }, context)).rejects.toMatchObject(missing)
        await expect(intel.execute({ action: "workspace_symbols", query: "sample" }, context)).rejects.toMatchObject(missing)
        await expect(executeWebFetch({ url: "http://127.0.0.1:1/sample", format: "text" }, context)).rejects.toMatchObject(missing)
      },
    })
  }, 30_000)

  test("a bound read belongs to its issuing session and project", async () => {
    await using first = await memoryProject("origin")
    await using second = await memoryProject("peer")
    const read = await ReadTool.init()
    const args = { filePath: "owned.txt" }
    const mismatch = "Tool execution authority does not match the current Session and Project."
    for (const [directory, text] of [[first.path, "first"], [second.path, "second"]] as const) {
      await fs.writeFile(path.join(directory, args.filePath), text)
    }
    const issued = await Instance.provide({
      directory: first.path,
      fn: async () => {
        const context = await conversationContext()
        const peer = await conversationContext()
        await expect(read.execute(args, { ...context, sessionID: peer.sessionID })).rejects.toThrow(mismatch)
        expect((await read.execute(args, context)).output).toContain("1: first")
        return context
      },
    })
    await Instance.provide({
      directory: second.path,
      fn: async () => {
        await expect(read.execute(args, issued)).rejects.toThrow(mismatch)
        expect((await read.execute(args, await conversationContext())).output).toContain("1: second")
      },
    })
  }, 30_000)

  test("materializes a Task-owned worker bootstrap message with its verified occurrence authority", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskSession = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Task authority bootstrap root" })
        const taskID = Identifier.ascending("task")
        const packageRevision = {
          scope: "built_in" as const,
          projectID: null,
          namespace: "builtin",
          id: "base",
          version: "2026.08.08.1",
          packageDigest: "b".repeat(64),
        }
        const now = Date.now()
        persistTask({
          taskID,
          rootSession: taskSession,
          now,
          title: "Task authority bootstrap",
          request: "Materialize the exact Task-owned worker input",
          productPillar: "code",
          metadata: {},
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: project.path,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const workerSession = await Session.prepareNext({
          directory: project.path,
          kind: "assistant",
          title: "Task authority bootstrap worker",
          parentID: taskSession.id,
        })
        const file = path.join(project.path, "worker-input.txt")
        await fs.writeFile(file, "Pending worker input\n")
        const prompt = {
          sessionID: workerSession.id,
          messageID: Identifier.ascending("message"),
          author: "orchestrator",
          agent: "coding",
          model: { providerID: "test", modelID: "task-bootstrap-model" },
          parts: [
            { type: "text" as const, text: "Materialize the Task-owned bootstrap occurrence." },
            { type: "file" as const, mime: "text/plain", filename: "worker-input.txt", url: pathToFileURL(file).href },
          ],
        }
        const config = await Config.get()
        const runtime = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding", { config }))
        const prepared = preparedUserMessageFromPreflight({
          prompt,
          config,
          session: workerSession,
          identity: { agentID: "coding", baseRole: "coding", runtime },
          modelPreflight: { model: prompt.model },
        })
        const expected = { kind: "task" as const, taskID }
        const materialized = await materializeUserMessage(prompt, {
          prepared,
          executionAuthorityResolution: { expected, pendingSession: workerSession },
        })
        Session.persistPreparedNext(workerSession)
        const executionAuthority = await resolveSessionExecutionAuthority({
          sessionID: workerSession.id,
          projectID: Instance.project.id,
          expected,
        })

        expect({
          authority: executionAuthority,
          message: {
            id: materialized.info.id,
            sessionID: materialized.info.sessionID,
            author: materialized.info.author,
            agent: materialized.info.agent,
          },
          parts: materialized.parts.map((part) =>
            part.type === "text"
              ? { type: part.type, text: part.text, sessionID: part.sessionID, messageID: part.messageID }
              : { type: part.type },
          ),
        }).toEqual({
          authority: {
            kind: "task",
            sessionID: workerSession.id,
            projectID: Instance.project.id,
            taskID,
            directory: project.path,
          },
          message: {
            id: prompt.messageID,
            sessionID: workerSession.id,
            author: "orchestrator",
            agent: "coding",
          },
          parts: [
            {
              type: "text",
              text: "Materialize the Task-owned bootstrap occurrence.",
              sessionID: workerSession.id,
              messageID: prompt.messageID,
            },
            { type: "text", text: expect.stringContaining(path.basename(file)), sessionID: workerSession.id, messageID: prompt.messageID },
            { type: "text", text: expect.stringContaining("1: Pending worker input"), sessionID: workerSession.id, messageID: prompt.messageID },
            { type: "file" },
          ],
        })
      },
    })
  })

  test("executes project file, search, process, and network effects without an engine Task", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const context = await conversationContext()
        const { executionAuthority, sessionID } = context
        const file = path.join(project.path, "authority-fixture.txt")
        await WriteTool.init().then((tool) =>
          tool.execute({ filePath: file, content: "conversation-authority-value\n" }, context),
        )
        const read = await ReadTool.init().then((tool) => tool.execute({ filePath: file }, context))
        const glob = await GlobTool.init().then((tool) =>
          tool.execute({ pattern: "authority-fixture.txt", path: project.path }, context),
        )
        const search = await SearchCodeTool.init().then((tool) =>
          tool.execute({ pattern: "conversation-authority-value", path: file }, context),
        )
        const listed = await ListTool.init().then((tool) => tool.execute({ path: project.path }, context))
        const executable = JSON.stringify(process.execPath)
        const bash = await BashTool.init().then((tool) =>
          tool.execute({ command: `${executable} --version`, description: "Report fixture runtime version" }, context),
        )

        const server = Bun.serve({
          port: 0,
          fetch: () => new Response("conversation-network-value", { headers: { "content-type": "text/plain" } }),
        })
        try {
          const fetched = await executeWebFetch(
            { url: `http://127.0.0.1:${server.port}/authority`, format: "text" },
            context,
          )
          expect({
            authority: executionAuthority,
            persisted: await fs.readFile(file, "utf8"),
            read: read.output.includes("conversation-authority-value"),
            glob: glob.output.includes(file),
            search: search.output.includes("conversation-authority-value"),
            list: listed.output.includes("authority-fixture.txt"),
            bash: bash.metadata.exit,
            fetch: fetched.output.includes("conversation-network-value"),
          }).toEqual({
            authority: {
              kind: "conversation",
              sessionID,
              projectID: Instance.project.id,
              directory: project.path,
            },
            persisted: "conversation-authority-value\n",
            read: true,
            glob: true,
            search: true,
            list: true,
            bash: 0,
            fetch: true,
          })
        } finally {
          server.stop(true)
        }
      },
    })
  }, 30_000)
})
