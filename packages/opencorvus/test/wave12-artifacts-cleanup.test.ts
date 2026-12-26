import { Bus } from "@/bus"
import { PermissionAuthority } from "@/permission/authority"
import { Config } from "@/config/config"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { recoverCompletedToolResult } from "@/session/tool-result-recovery"
import { SessionProcessor } from "@/session/processor"
import { resultRecoveryModel } from "./fixture/completed-read-result"
import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database, sql } from "@/storage/db"
import { AttachmentStore } from "@/storage/attachment-store"
import {
  PublishInteractiveArtifactTool,
  createPublishInteractiveArtifactAiTool,
} from "@/tool/publish-interactive-artifact"
import { Tool } from "@/tool/tool"
import { stampSessionToolParts } from "@/tool/dispatcher"
import { EngineService } from "@/task-api"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("publication rollback, cancellation, replay and conflict share one immutable invocation", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID,
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: "test", modelID: "local" },
        time: { created: 1 },
      })
      const messageID = Identifier.ascending("message")
      const assistant = await Session.updateMessage({
        id: messageID,
        sessionID,
        role: "assistant",
        author: "chat",
        agent: "chat",
        parentID: user.id,
        providerID: "test",
        modelID: "local",
        time: { created: 2 },
        cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        path: { cwd: dir.path, root: dir.path },
      })
      const owner = { sessionID, messageID }
      const id = Identifier.ascending("part")
      const args = {
        artifact: {
          schemaVersion: "1" as const,
          title: "Published",
          content: { renderer: "document@1" as const, markdown: "# Revision one" },
        },
      }
      const ctx = {
        ...owner,
        callID: "publish",
        agent: "chat",
        messages: [],
        abort: new AbortController().signal,
        extra: { toolPartID: id },
        metadata() {},
        executionSurface: Tool.executionSurface([PublishInteractiveArtifactTool.id], []),
      } satisfies Tool.Context
      const tool = { ...owner, id, type: "tool" as const, callID: ctx.callID!, tool: PublishInteractiveArtifactTool.id }
      await Session.updatePart({ ...tool, state: { status: "running", input: args, time: { start: 3 } } })
      const state = () =>
        Database.use((db) =>
          db.get(sql`SELECT
      (SELECT count(*) FROM interactive_artifact WHERE message_id=${messageID}) artifacts,
      (SELECT count(*) FROM tool_part_outcome WHERE request_part_id=${id}) outcomes,
      (SELECT count(*) FROM part WHERE message_id=${messageID} AND json_extract(data,'$.type')='interactive-artifact') displays`),
        )
      const before = state()
      const definition = await PublishInteractiveArtifactTool.init()
      const cancelled = new Error("publish cancelled")
      await expect(definition.execute(args, { ...ctx, abort: AbortSignal.abort(cancelled) })).rejects.toBe(cancelled)
      const result = await definition.execute(args, ctx)
      const ai = await createPublishInteractiveArtifactAiTool().execute!(args, {
        toolCallId: ctx.callID!,
        messages: [],
        context: {},
        opencorvus: { ...owner, toolPartID: id },
      } as never)
      expect(ai).toMatchObject({ metadata: { artifactID: result.metadata.artifactID } })
      const completion = {
        tool: {
          ...tool,
          state: {
            status: "completed" as const,
            input: args,
            title: result.title,
            output: result.output,
            metadata: result.metadata,
            time: { start: 3, end: 4 },
          },
        },
        display: stampSessionToolParts(result.display!, owner),
        publications: result.publications!,
      }
      await expect(
        Session.persistCompletedToolResult({ ...completion, signal: AbortSignal.abort(cancelled) }),
      ).rejects.toBe(cancelled)
      expect(state()).toEqual(before)
      Database.use((db) =>
        db.run(sql`CREATE TEMP TRIGGER stop_display BEFORE INSERT ON part
      WHEN json_extract(NEW.data,'$.type')='interactive-artifact' BEGIN SELECT RAISE(ABORT,'display rejected'); END`),
      )
      try {
        await expect(Session.persistCompletedToolResult(completion)).rejects.toThrow("display rejected")
        expect(state()).toEqual(before)
      } finally {
        Database.use((db) => db.run(sql`DROP TRIGGER stop_display`))
      }
      await Session.persistCompletedToolResult(completion)
      await Session.persistCompletedToolResult({
        ...completion,
        display: stampSessionToolParts(result.display!, owner),
      })
      const conflicting = await definition.execute({ artifact: { ...args.artifact, title: "Changed" } }, ctx)
      await expect(
        Session.persistCompletedToolResult({ ...completion, publications: conflicting.publications }),
      ).rejects.toMatchObject({ name: "InteractiveArtifactConflictError" })
      expect(state()).toEqual({ artifacts: 1, outcomes: 1, displays: 1 })

      // A permission receipt may outlive the processor that executed the Tool.
      await Config.updateProjectPatch({ permission_mode: "ask" })
      if (assistant.role !== "assistant") throw new Error("Expected assistant")
      const processor = SessionProcessor.create({
        assistantMessage: assistant,
        sessionID,
        model: resultRecoveryModel,
        abort: ctx.abort,
      })
      const callID = "publish-after-interruption"
      const part = await processor.ensureToolPart(callID, tool.tool, args)
      const asked = Promise.withResolvers<PermissionAuthority.Request>()
      const unsubscribe = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
        if (properties.toolCallID === callID) asked.resolve(properties)
      })
      const execution = withTaskToolInvocation(
        {
          ...owner,
          projectID: Instance.project.id,
          toolCallID: callID,
          toolPartID: part.id,
          providerName: tool.tool,
          providerKind: "builtin",
          providerID: tool.tool,
          args,
        },
        ctx.executionSurface,
        () => definition.execute(args, { ...ctx, callID, extra: { toolPartID: part.id } }),
      )
      try {
        const request = await asked.promise
        await PermissionAuthority.reply({
          requestID: request.id,
          decision: "allow_once",
          actorID: "publication-recovery",
        })
      } finally {
        unsubscribe()
      }
      const pending = await execution
      const recovered = await Promise.all([recoverCompletedToolResult(part), recoverCompletedToolResult(part)])
      expect(recovered.map((value) => value?.state.status)).toEqual(["completed", "completed"])
      expect(
        Database.use((db) =>
          db.all(sql`SELECT a.id FROM interactive_artifact a
      JOIN part p ON json_extract(p.data,'$.artifactID')=a.id
      JOIN tool_part_outcome o ON o.request_part_id=json_extract(p.data,'$.toolPartID')
      WHERE o.request_part_id=${part.id} AND json_extract(o.data,'$.resultAttemptID') IS NOT NULL`),
        ),
      ).toEqual([{ id: pending.metadata.artifactID }])
    },
  })
})

test("attachment references retain valid compound extensions and the canonical pair during staging cleanup", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const projectID = Instance.project.id
      const session = await Session.create({ kind: "assistant" })
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: "test", modelID: "local" },
        time: { created: 1 },
      })
      const refs = await Promise.all(
        ["a-b", "a_b"].map((ext) =>
          AttachmentStore.write(projectID, Buffer.from(ext), "application/octet-stream", "file." + ext),
        ),
      )
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: message.id,
        type: "text",
        text: refs.map((r) => r.url).join(" "),
      })
      expect(AttachmentStore.collectReferencedShas(projectID).get(projectID)).toEqual(new Set(refs.map((r) => r.sha)))
      const files = await AttachmentStore.listOnDisk(projectID)
      expect(files.map((f) => path.extname(f.name)).sort()).toEqual([".a-b", ".a_b"])
      const { abs, name } = files[0]!
      const stage = () => path.join(path.dirname(abs), `.${name}.staging-${crypto.randomUUID()}`)
      const abandoned = stage()
      const stale = [abandoned, abandoned + ".metadata.json", stage() + ".metadata.json"]
      for (const file of stale) {
        await fs.writeFile(file, "old")
        await fs.utimes(file, 1, 1)
      }
      await fs.writeFile(stage(), "young")
      expect(await AttachmentStore.sweep(projectID)).toMatchObject({
        kept: 2,
        deleted: 3,
        bytesFreed: 9,
        skippedYoung: 1,
      })
      expect((await AttachmentStore.readReference(projectID, name)).url).toContain(name)
      const original = fs.lstat
      const stat = spyOn(fs, "lstat").mockImplementation((async (file: string, ...args: unknown[]) => {
        if (file === abs) throw Object.assign(new Error("Attachment inspection denied"), { code: "EACCES" })
        return Reflect.apply(original, fs, [file, ...args])
      }) as typeof fs.lstat)
      try {
        await expect(AttachmentStore.listOnDisk(projectID)).rejects.toMatchObject({ code: "EACCES" })
      } finally {
        stat.mockRestore()
      }
    },
  })
})

test("physical session deletion returns both runtime and checkpoint residue and retries the checkpoint", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const session = await Session.create({ kind: "root" })
      const release = spyOn(HostSessionMcpRuntime, "dispose").mockRejectedValue(new Error("MCP busy"))
      const checkpoint = spyOn(FileCheckpoints, "clearSession").mockRejectedValue(new Error("checkpoint locked"))
      try {
        const receipt = await EngineService.deleteSession(session.id, { projectID: session.projectID })
        expect(receipt.status).toBe("physically_deleted_with_residue")
        expect(receipt.residue).toMatchObject([
          { path: `session/${session.id}/mcp`, message: expect.stringContaining("MCP busy") },
          { path: expect.stringContaining(session.id), message: "checkpoint locked" },
        ])
      } finally {
        release.mockRestore()
        checkpoint.mockRestore()
      }
      expect(await EngineService.deleteSession(session.id, { projectID: session.projectID })).toMatchObject({
        status: "physically_deleted",
      })
    },
  })
})
