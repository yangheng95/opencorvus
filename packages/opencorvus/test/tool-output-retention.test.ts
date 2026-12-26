import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "@/id/id"
import { Bus } from "@/bus"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Truncate } from "@/tool/truncation"
import { Session, Message } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { Tool } from "@/tool/tool"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { persistEstablishedTask } from "./fixture/engine-task"
import { streamingModelMetadata } from "./fixture/streaming-language"
import { MessageStore } from "@/session/message-store"
import { Database } from "@/storage/db"
import { PermissionAuthority } from "@/permission/authority"
import { Config } from "@/config/config"
import { authoritativeToolOutput, type CompletedToolPart } from "@/session/tool-output-authority"
import { withTimeout } from "@/util/await-with-timeout"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(async () => {
  await resetMemoryDatabase()
})

async function createToolMessage(sessionID: string) {
  const source = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "chat",
    model: { providerID: "local", modelID: "retention" },
    time: { created: Date.now() },
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    parentID: source.id,
    role: "assistant",
    author: "chat",
    agent: "chat",
    modelID: "retention",
    providerID: "local",
    time: { created: Date.now() },
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  return assistant
}

async function publishRecoveryReceipt(sessionID: string, outputPath: string, beforeResult?: () => Promise<void>) {
  await Config.updateProjectPatch({ permission_mode: "ask" })
  const source = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "chat",
    model: { providerID: "test", modelID: "retention" },
    time: { created: Date.now() },
  })
  const bytes = await fs.readFile(outputPath)
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(bytes) })
  const toolCallID = Identifier.ascending("call")
  const asked = Promise.withResolvers<PermissionAuthority.Request>()
  const unsubscribe = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
    if (properties.sessionID === sessionID && properties.toolCallID === toolCallID) asked.resolve(properties)
  })
  try {
    const execution = PermissionAuthority.authorizeAndExecute(
      {
        projectID: Instance.project.id,
        sessionID,
        messageID: source.id,
        toolCallID,
        providerKind: "builtin",
        providerID: "builtin",
        toolName: "webfetch",
        args: { url: server.url.href },
      },
      async () => {
        const output = await (await fetch(server.url)).text()
        await beforeResult?.()
        return {
          output: output.slice(0, 8),
          title: "Recoverable local source",
          metadata: { truncated: true, outputPath },
        }
      },
    )
    void execution.catch(asked.reject)
    const request = await withTimeout(asked.promise, 10_000, "Tool output retention permission request")
    await PermissionAuthority.reply({ requestID: request.id, decision: "allow_once", actorID: "operator", autoReply: false })
    return await execution
  } finally {
    unsubscribe()
    await server.stop(true)
  }
}

test("retention settles expired outputs in both current runtime ownership roots", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskOutput = path.join(
        ProjectRuntimePaths.toolOutputDir(project.path, Identifier.ascending("task"), Identifier.ascending("session")),
        Identifier.ascending("tool"),
      )
      const conversationOutput = path.join(
        ProjectRuntimePaths.rootSessionToolOutputDir(project.path, Identifier.ascending("session")),
        Identifier.ascending("tool"),
      )
      for (const output of [taskOutput, conversationOutput]) {
        await fs.mkdir(path.dirname(output), { recursive: true })
        await fs.writeFile(output, "expired tool output")
        const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000)
        await fs.utimes(output, expired, expired)
      }

      const receipt = await Truncate.cleanup()

      expect(receipt.scanned).toBeGreaterThanOrEqual(2)
      expect(receipt.removed).toEqual(expect.arrayContaining([taskOutput, conversationOutput]))
    },
  })
})

test.each(["conversation", "task"] as const)(
  "retains referenced %s evidence across age cleanup and reopen",
  async (layout) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Long-lived exact evidence" })
        const assistant = await createToolMessage(session.id)
        const directory =
          layout === "task"
            ? ProjectRuntimePaths.toolOutputDir(project.path, Identifier.ascending("task"), session.id)
            : ProjectRuntimePaths.rootSessionToolOutputDir(project.path, session.id)
        await fs.mkdir(directory, { recursive: true })
        const full = "Original evidence 中文😀; TRACE=retained; next_offset=317.\n".repeat(1400)
        const outputPath = path.join(directory, Identifier.ascending("tool"))
        await fs.writeFile(outputPath, full)
        const partID = Identifier.ascending("part")
        await Session.updatePart({
          id: partID,
          messageID: assistant.id,
          sessionID: session.id,
          type: "tool",
          tool: "read",
          callID: `call_${layout}`,
          state: {
            status: "completed",
            input: { path: "original-source" },
            title: "Evidence",
            output: "Short preview",
            metadata: {
              outputPath: process.platform === "win32" ? outputPath.toUpperCase().replaceAll("\\", "/") : outputPath,
              truncated: true,
            },
            time: { start: 1, end: 2 },
          },
        })
        if (assistant.role !== "assistant") throw new Error("Expected the tool owner assistant message")
        await Session.updateMessage({
          ...assistant,
          finish: "stop",
          time: { ...assistant.time, completed: Date.now() },
        })
        const fork = await Session.fork({ sessionID: session.id })
        const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
        await fs.utimes(outputPath, expired, expired)
        Database.close()
        const receipt = await Truncate.cleanup()
        const retained = await fs.readFile(outputPath, "utf8")
        expect(retained).toBe(full)
        expect(receipt.retained).toContain(outputPath)
        for (const sessionID of [session.id, fork.id]) {
          const messages = await Session.messages({ sessionID })
          const part = messages.flatMap((message) => message.parts).find((part) => part.type === "tool")
          if (!part || part.type !== "tool" || part.state.status !== "completed")
            throw new Error("Canonical retained Tool required")
          expect(await authoritativeToolOutput(part as CompletedToolPart)).toEqual({
            source: "truncation-file",
            output: full,
          })
        }
      },
    })
  },
)

test("retains recovery-receipt and live-progress evidence before a terminal Tool outcome", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "In-flight source retention" })
      const directory = ProjectRuntimePaths.rootSessionToolOutputDir(project.path, session.id)
      await fs.mkdir(directory, { recursive: true })
      const receiptPath = path.join(directory, Identifier.ascending("tool"))
      const progressPath = path.join(directory, Identifier.ascending("tool"))
      const requestPath = path.join(directory, Identifier.ascending("tool"))
      const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
      for (const file of [receiptPath, progressPath, requestPath]) {
        await fs.writeFile(file, `Exact recoverable output for ${path.basename(file)}`)
        await fs.utimes(file, expired, expired)
      }
      await publishRecoveryReceipt(session.id, receiptPath)
      const source = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: "local", modelID: "retention" },
        time: { created: Date.now() },
      })
      const assistant = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        parentID: source.id,
        role: "assistant",
        author: "chat",
        agent: "chat",
        modelID: "retention",
        providerID: "local",
        time: { created: Date.now() },
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const part = await Session.updatePart({
        id: Identifier.ascending("part"),
        messageID: assistant.id,
        sessionID: session.id,
        type: "tool",
        tool: "read",
        callID: "retained-progress",
        metadata: { outputPath: requestPath },
        state: { status: "running", input: {}, time: { start: 1 } },
      })
      await Session.appendToolProgress({
        sessionID: session.id,
        messageID: assistant.id,
        partID: part.id,
        metadata: { outputPath: progressPath },
      })
      Database.close()
      const receipt = await Truncate.cleanup()
      expect(receipt.retained).toEqual(expect.arrayContaining([receiptPath, progressPath, requestPath]))
      for (const file of [receiptPath, progressPath, requestPath])
        expect(await fs.readFile(file, "utf8")).toBe(`Exact recoverable output for ${path.basename(file)}`)
      expect(
        (await MessageStore.get({ sessionID: session.id, messageID: assistant.id })).parts.find(
          (candidate) => candidate.id === part.id,
        ),
      ).toMatchObject({
        metadata: { outputPath: requestPath },
        state: { status: "running", metadata: { outputPath: progressPath } },
      })
    },
  })
})

test("observes references committed after cleanup starts while reclaiming aged orphan batches", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Concurrent retention publication" })
      const directory = ProjectRuntimePaths.rootSessionToolOutputDir(project.path, session.id)
      await fs.mkdir(directory, { recursive: true })
      const orphanPaths = Array.from({ length: 192 }, () => path.join(directory, Identifier.ascending("tool")))
      const referencedPath = path.join(directory, Identifier.ascending("tool"))
      const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
      for (const file of [...orphanPaths, referencedPath]) {
        await fs.writeFile(file, "Exact source survives late reference publication: 证明😀")
        await fs.utimes(file, expired, expired)
      }
      const started = performance.now()
      const ready = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const publication = publishRecoveryReceipt(session.id, referencedPath, async () => {
        ready.resolve()
        await release.promise
      })
      void publication.catch((error) => ready.reject(error))
      await ready.promise
      const cleaning = Truncate.cleanup()
      // cleanup has read its initial retain-only snapshot and yielded to its
      // real filesystem scan. This commit must be seen by the deletion check.
      release.resolve()
      await publication
      const receipt = await cleaning
      expect(receipt.removed).toEqual(expect.arrayContaining(orphanPaths))
      expect(receipt.removed).toHaveLength(orphanPaths.length)
      expect(receipt.retained).toContain(referencedPath)
      expect(await fs.readFile(referencedPath, "utf8")).toBe("Exact source survives late reference publication: 证明😀")
      console.log(
        JSON.stringify({
          contract: "retention-fresh-reference",
          scanned: receipt.scanned,
          removed: receipt.removed.length,
          retained: receipt.retained.length,
          elapsedMs: Math.round(performance.now() - started),
        }),
      )
    },
  })
})

test("a retained result travels with its archive, including old local exports and Task imports", async () => {
  await using source = await memoryProject("output-source")
  await using destination = await memoryProject("output-target")
  const full = "首行🙂\n".repeat(1800) + "Only the full evidence contains 1927\n" + "末行🙂\n".repeat(1800)
  const saved = await Instance.provide({ directory: source.path, fn: async () => {
    const { id: sessionID, projectID } = await Session.create({ kind: "assistant", title: "Source" })
    const assistant = await createToolMessage(sessionID)
    const executionAuthority = await resolveSessionExecutionAuthority({ projectID, sessionID, expected: { kind: "conversation" } })
    const preview = await Truncate.output(full, { sessionID, executionAuthority, direction: "both" }, Tool.executionSurface(["read"], []))
    if (!preview.truncated || !preview.outputPath) throw Error("Expected a materialized preview")
    const input = { command: "show report", literal: preview.outputPath }
    const storedPath = process.platform === "win32" ? preview.outputPath.toUpperCase().replaceAll("\\", "/") : preview.outputPath
    await Session.updatePart({
      id: Identifier.ascending("part"), type: "tool", tool: "bash", callID: "call_report", messageID: assistant.id, sessionID,
      state: { status: "completed", input, title: "Report", output: preview.content,
        metadata: { outputPath: storedPath, truncated: true }, time: { start: 1, end: 2 } },
    })
    const archive = await SessionEventLog.exportJsonl(sessionID)
    const lines = archive.split("\n")
    const first = JSON.parse(lines[0]!)
    const bundle = first.payload._rollout_hydration
    expect(bundle.outputs).toMatchObject([{ path: storedPath, text: full }])
    const legacy = { version: 2, resources: bundle.resources, messages: bundle.messages }
    const replace = (value: unknown) => {
      first.payload._rollout_hydration = value
      return [JSON.stringify(first), ...lines.slice(1)].join("\n")
    }
    const old = replace(legacy)
    const local = await Session.create({ kind: "assistant", title: "Upgraded local" })
    await SessionEventLog.importJsonl(local.id, old)
    const localPart = (await Session.messages({ sessionID: local.id })).flatMap(m => m.parts)
      .find(p => p.type === "tool") as CompletedToolPart
    expect(path.dirname(String(localPart.state.metadata.outputPath))).toBe(
      ProjectRuntimePaths.rootSessionToolOutputDir(source.path, local.id),
    )
    await fs.unlink(preview.outputPath)
    await expect(SessionEventLog.exportJsonl(sessionID)).rejects.toMatchObject({
      data: { code: "invalid_bundle", message: "Missing original tool output" },
    })
    expect((await authoritativeToolOutput(localPart)).output).toBe(full)
    bundle.outputs[0].text = "incomplete"
    return { archive, old, damaged: replace(bundle), input, preview: preview.content, original: preview.outputPath }
  } })
  await Instance.provide({ directory: destination.path, fn: async () => {
    const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Task import" })
    const taskID = Identifier.ascending("task"), now = Date.now(), projectID = Instance.project.id
    const packageRevision = { scope: "built_in" as const, projectID: null, namespace: "builtin", id: "base",
      version: "2026.08.28.1", packageDigest: "a".repeat(64) }
    persistEstablishedTask({ taskID, rootSession: root, now, title: "Task import", request: "Recover originals",
      productPillar: "code", source: "test", priority: "normal", metadata: { actor: "user" }, projectID, packageRevision,
      executionCapsuleBinding: await prepareTaskProcessBinding({
        mode: "native", taskID, projectID, rootDirectory: Instance.directory,
        packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now,
      }) })
    const target = await Session.create({ kind: "assistant", parentID: root.id, title: "Task worker" })
    for (const bad of [saved.old, saved.damaged]) {
      await expect(SessionEventLog.importJsonl(target.id, bad)).rejects.toMatchObject({
        name: "SessionRolloutImportError", data: { code: "invalid_bundle" },
      })
    }
    await SessionEventLog.importJsonl(target.id, saved.archive)
    const replay = await Session.create({ kind: "assistant", title: "Re-exported" })
    await SessionEventLog.importJsonl(replay.id, await SessionEventLog.exportJsonl(target.id))
    const copy = await Session.fork({ sessionID: replay.id })
    Database.close()
    for (const session of [target, replay, copy]) {
      const messages = await Session.messages({ sessionID: session.id })
      const part = messages.flatMap(m => m.parts).find(p => p.type === "tool") as CompletedToolPart
      const file = String(part.state.metadata.outputPath)
      expect(path.dirname(file)).toBe(session.id === target.id
        ? ProjectRuntimePaths.toolOutputDir(destination.path, taskID, target.id)
        : ProjectRuntimePaths.rootSessionToolOutputDir(destination.path, replay.id))
      expect(await authoritativeToolOutput(part)).toEqual({ source: "truncation-file", output: full })
      expect(part.state.input).toEqual(saved.input)
      const model = await Message.toModelProjection(messages, streamingModelMetadata)
      expect(model.toolResults.get(part.id)?.result.output).toEqual({
        type: "text", value: saved.preview.replace(saved.original, () => file),
      })
    }
  } })
}, 90_000)

test("export checks that a full output reference belongs to the project tool store", async () => {
  await using project = await memoryProject("output-origin")
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Ordinary project file" })
    const assistant = await createToolMessage(sessionID)
    const file = path.join(project.path, Identifier.ascending("tool"))
    await fs.writeFile(file, "Ordinary project text")
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID, messageID: assistant.id, type: "tool", tool: "read",
      callID: "call_outside_store", state: { status: "completed", title: "Result", input: {}, output: "Preview",
        metadata: { truncated: true, outputPath: file }, time: { start: 1, end: 2 } },
    })
    await expect(SessionEventLog.exportJsonl(sessionID)).rejects.toMatchObject({
      name: "SessionRolloutImportError",
      data: { code: "invalid_bundle", message: "Tool output is outside its project store" },
    })
  } })
})
