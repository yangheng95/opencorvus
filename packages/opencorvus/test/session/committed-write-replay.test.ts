import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import { Config } from "@/config/config"
import { ConversationHistory } from "@/memory/conversation-history"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { Message } from "@/session/message"
import { AttachmentStore } from "@/storage/attachment-store"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { streamingModelMetadata } from "../fixture/streaming-language"

afterEach(resetMemoryDatabase)

const loadIcon = (size: number) => fs.readFile(path.resolve(import.meta.dir, `../../../overlay/src-tauri/icons/${size}x${size}.png`))

test.each(["direct", "nested", "outer", "interrupt"] as const)("committed writes survive post-tool failure or cancellation (%s)", async mode => {
  await using project = await memoryProject()
  const directory = project.path
  const model = { providerID: "local-commit-replay", modelID: "session-prompt-owner-model" }
  const calls: { id: string; name: string; arguments: Record<string, unknown> }[] = []
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  const original = await loadIcon(128), revised = await loadIcon(64)
  const filePath = "icon.png"
  const destination = path.join(directory, filePath)
  const failedTool = mode === "outer" ? "run_script" : "write"
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    const saved = await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const projectID = Instance.project.id
      const before = await AttachmentStore.write(projectID, original, "image/png", "before.png")
      const after = await AttachmentStore.write(projectID, revised, "image/png", "after.png")
      const replace = { filePath, attachmentUrl: after.url, expectedAttachmentUrl: before.url }
      const committed = Promise.withResolvers<void>()
      if (mode === "direct") {
        await fs.writeFile(destination, original)
        calls.push({ id: "commit", name: "write", arguments: replace })
      } else {
        calls.push({ id: "commit", name: "run_script", arguments: {
          allow_mutations: true,
          code: `console.log("begin")
            await tools.write(${JSON.stringify({ filePath, attachmentUrl: before.url })})
            await tools.write({filePath:"icon.ts",content:"export const width = 64"})
            console.error("replacing")
            await tools.write(${JSON.stringify(replace)})
            return 64`,
        } })
      }
      await (await Plugin.extensionHost()).register({
        id: "test:committed-write", kind: "js-plugin",
        register(ctx) {
          ctx.registerHook("tool.execute.after", (_event, request) => {
            const { tool, args, abortSignal } = request as { tool: string; args: Record<string, unknown>; abortSignal: AbortSignal }
            if (tool === failedTool && (tool === "run_script" || args.expectedAttachmentUrl)) {
              if (mode === "interrupt") {
                committed.resolve()
                return new Promise<void>(resolve => {
                  if (abortSignal.aborted) resolve()
                  else abortSignal.addEventListener("abort", () => resolve(), { once: true })
                })
              }
              throw new Error("Interrupted after file commit")
            }
          })
        },
      })
      const session = await Session.create({ kind: "assistant", title: "Recover committed image" })
      const port = SessionHarnessDriver.open(session.id)
      const turn = port.submit({
        type: "user_turn", text: "Replace the icon with the smaller version.", agent: "coding", model, wait: true,
      })
      if (mode === "interrupt") {
        await Promise.race([committed.promise, turn])
        const stopped = await port.submit({ type: "interrupt", clearInbox: true })
        expect(stopped.detail).toMatchObject({ interrupted: true, aborted: true })
        await expect(turn).rejects.toMatchObject({ name: "ExecutionCancellationError" })
        await port.submit({ type: "user_turn", text: "Which files changed before I stopped?", agent: "coding", model, wait: true })
      } else {
        await turn
      }
      expect(await fs.readFile(destination)).toEqual(revised)
      return { sessionID: session.id, before, after }
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      const projectID = Instance.project.id
      const history = await Session.messages({ sessionID: saved.sessionID })
      const part = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "commit")
      if (part?.type !== "tool" || part.state.status !== "error") throw new Error("Expected a persisted file operation failure")
      const outputPreview = "Stdout:\nbegin\n\nStderr:\nreplacing"
      if (mode === "interrupt") {
        expect(toolExecutionStatus(part.state, part.tool)).toBe("cancelled")
        expect(part.state).toMatchObject({
          status: "error", failure: { kind: "MessageAbortedError", name: "MessageAbortedError" },
          metadata: { output: outputPreview },
        })
      } else {
        expect(toolExecutionStatus(part.state, part.tool)).toBe("error")
        expect(part.state).toMatchObject({ status: "error", failure: { message: expect.stringContaining("Interrupted after file commit") } })
      }
      const index = mode === "direct" ? 0 : 2
      const changes = Message.observedFileChanges(part)
      expect(changes?.map(change => change.status)).toEqual(mode === "direct" ? ["modified"] : ["added", "added", "modified"])
      const page = ConversationHistory.readContext({ projectId: projectID, messageID: part.messageID, before: 0, after: 0 })
      const refs = page!.messages[0]!.attachmentRefs!
      expect(refs.slice(-2)).toMatchObject([
        { role: "before", fileIndex: index, url: saved.before.url },
        { role: "after", fileIndex: index, url: saved.after.url },
      ])
      const wire = provider.promptRequests().at(-1)!.body as { messages: { tool_call_id?: string; content: string }[] }
      const failure = wire.messages.find(message => message.tool_call_id === "commit")!.content
      expect(failure).toContain(mode === "interrupt" ? `Recorded output before cancellation (partial):\n${outputPreview}` : "Interrupted after file commit")
      expect(failure).toContain(refs.at(-2)!.locator!)
      expect(failure).toContain(refs.at(-1)!.locator!)
      const projection = await Message.toModelProjection(history, streamingModelMetadata)
      const output = projection.toolResults.get(part.id)!.result.output
      if (output.type !== "error-text") throw new Error("Expected a failed tool result on replay")
      const changesRecord = JSON.parse(output.value.split("Recorded file changes before this error (historical)\n")[1]!.split("\n\n")[0]!)
      const last = { fileIndex: index, filePath: destination, status: "modified", before: refs.at(-2)!.locator, after: refs.at(-1)!.locator }
      expect(changesRecord).toEqual({
        messageID: part.messageID, total: index + 1, omittedEarlier: 0,
        files: mode === "direct" ? [last] : [
          { fileIndex: 0, filePath: destination, status: "added", after: refs[0]!.locator },
          { fileIndex: 1, filePath: path.join(directory, "icon.ts"), status: "added" },
          last,
        ],
      })
      for (const scope of [projectID, undefined]) {
        const retained = AttachmentStore.collectReferencedShas(scope).get(projectID)!
        expect(retained.has(saved.before.sha)).toBe(true)
        expect(retained.has(saved.after.sha)).toBe(true)
      }
      const change = changesRecord.files.at(-1)
      const restore = { filePath, attachmentUrl: change.before, expectedAttachmentUrl: change.after }
      calls[provider.promptRequests().length] = { id: "restore", name: "write", arguments: restore }
      const recovery = await Session.create({ kind: "assistant", title: "Use the saved endpoints" })
      await SessionHarnessDriver.open(recovery.id).submit({
        type: "user_turn", text: "Restore the earlier icon.", agent: "coding", model, wait: true,
      })
      expect(await fs.readFile(destination)).toEqual(original)
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)

test.each(["completed", "error"] as const)("compact %s script history retains the latest complete image replacement", async status => {
  await using project = await memoryProject()
  const directory = project.path
  const model = { providerID: "local-change-window", modelID: "session-prompt-owner-model" }
  const calls: { id: string; name: string; arguments: Record<string, unknown> }[] = []
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "full_access", snapshot: false })
      const projectID = Instance.project.id
      const original = await loadIcon(128)
      const before = await AttachmentStore.write(projectID, original, "image/png", "icon.png")
      const after = await AttachmentStore.write(projectID, await loadIcon(64), "image/png", "icon.png")
      const filePath = "icon.png"
      // Exercise both array sampling and the JSON size limit below that threshold.
      const revisions = status === "completed" ? 33 : 23
      await fs.writeFile(path.join(directory, filePath), original)
      calls.push({ id: "updates", name: "run_script", arguments: {
        allow_mutations: true, timeout_ms: 120_000,
        code: `const versions = ${JSON.stringify([before.url, after.url])}
          for (let i = 0; i < ${revisions}; i++) {
            await tools.write({filePath:"icon.png", attachmentUrl:versions[(i+1)%2], expectedAttachmentUrl:versions[i%2]})
          }
          await tools.write({filePath:"icon.ts", content:"export const width = 64"})
          ${status === "error" ? 'throw new Error("Review needed")' : "return 64"}`,
      } })
      const session = await Session.create({ kind: "assistant", title: "Review successive image revisions" })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text: "Update the icon.", agent: "coding", model, wait: true })
      const history = await Session.messages({ sessionID: session.id })
      const part = history.flatMap(m => m.parts).find(p => p.type === "tool" && p.callID === "updates")
      if (part?.type !== "tool") throw new Error("Expected an image script")
      expect(part.state.status).toBe(status)
      const refs = ConversationHistory.readContext({ projectId: projectID, messageID: part.messageID, before: 0, after: 0 })!.messages[0]!.attachmentRefs!
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript(history)
      const metadata = (maxTokens: number) => {
        const result = transcript.render({ system: [], promptText: "Summarize", maxTokens })
        expect(result.fits).toBe(true)
        const text = result.messages.flatMap(m => typeof m.content === "string" ? [m.content] :
          m.content.flatMap(p => p.type === "text" ? [p.text] : [])).join("\n")
        return JSON.parse(text.split("<metadata>")[1]!.split("</metadata>")[0]!)
      }
      const compact = metadata(3500).recordedFileChanges
      expect(compact.messageID).toBe(part.messageID)
      expect(compact.total).toBe(revisions + 1)
      expect(compact.omittedEarlier).toBeGreaterThan(0)
      expect(compact.files.length + compact.omittedEarlier).toBe(revisions + 1)
      expect(compact.files.slice(-2)).toEqual([
        { fileIndex: revisions - 1, filePath: path.join(directory, filePath), status: "modified", before: refs.at(-2)!.locator, after: refs.at(-1)!.locator },
        { fileIndex: revisions, filePath: path.join(directory, "icon.ts"), status: "added" },
      ])
      const expanded = metadata(100_000).state.files
      expect(expanded).toHaveLength(revisions + 1)
      expect(expanded[revisions - 1]).toMatchObject({ previousSource: { url: before.url }, source: { url: after.url } })
      const change = compact.files.at(-2)
      calls[provider.promptRequests().length] = {
        id: "restore", name: "write", arguments: { filePath, attachmentUrl: change.before, expectedAttachmentUrl: change.after },
      }
      const recovery = await Session.create({ kind: "assistant", title: "Restore the compacted revision" })
      await SessionHarnessDriver.open(recovery.id).submit({ type: "user_turn", text: "Restore the original.", agent: "coding", model, wait: true })
      expect(await fs.readFile(path.join(directory, filePath))).toEqual(original)
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 180_000)
