import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { PermissionAuthority } from "@/permission/authority"
import {
  isSpeculativeStreamReadOnlyBuiltin,
  isWorkspaceReadOnlyBuiltin,
  isWorkspaceSerializedBuiltin,
  permissionDescriptor,
} from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MemoryTool } from "@/tool/memory"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("Ask me reads current project and Session memory through the production invocation", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ permission_mode: "ask" })
    const session = await Session.create({ kind: "assistant", title: "Current project memory reads" })
    const content = "North receipt review keeps zero-value items and the original receipt number."
    const file = Memory.writeFile({
      projectId: Instance.project.id, source: "agent", kind: "note",
      key: "north-receipt-policy", title: "North receipt policy", content,
    })
    const tool = await MemoryTool.init()
    const surface = Tool.executionSurface([MemoryTool.id], [])
    const decisions: Promise<unknown>[] = []
    // This operator grants ordinary reads, and rejects requests for effects.
    const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
      if (properties.sessionID === session.id) decisions.push(PermissionAuthority.reply({
        requestID: properties.id, decision: "deny", actorID: "read-only-operator", autoReply: false,
      }))
    })
    const read = async (args: Tool.InferParameters<typeof MemoryTool>) => {
      const messageID = Identifier.ascending("message")
      const callID = `memory-${Identifier.ascending("part")}`
      const context: Tool.Context = {
        sessionID: session.id, messageID, callID, agent: "work", messages: [],
        abort: new AbortController().signal, executionSurface: surface,
        extra: { projectID: Instance.project.id }, metadata() {},
      }
      return withTaskToolInvocation({
        projectID: Instance.project.id, sessionID: session.id, messageID, toolCallID: callID,
        toolPartID: Identifier.ascending("part"), providerName: "memory", providerKind: "builtin",
        providerID: "builtin", args,
      }, surface, async () => JSON.parse((await tool.execute(args, context)).output))
    }
    try {
      expect(await read({ action: "get", fileId: file.id })).toMatchObject({
        fileId: file.id, title: "North receipt policy", kind: "note", key: "north-receipt-policy", text: content,
      })
      expect(await read({ action: "list" })).toMatchObject({ files: [
        { id: file.id, title: "North receipt policy", source: "agent", kind: "note" },
      ] })
      expect(await read({ action: "search", query: "North receipt" })).toMatchObject({
        query: "North receipt", results: [{ fileId: file.id, fileTitle: "North receipt policy", snippet: content }],
      })
      expect(await read({ action: "project_read" })).toMatchObject({
        scope: "project", document: { filename: "MEMORY.MD", scope: "project", revision: 0, content: "" },
      })
      expect(await read({ action: "session_read" })).toEqual({ scope: "session", document: null })
      expect(await read({ action: "history_search", query: "North receipt" })).toEqual({
        authority: "historical_evidence_only",
        query: "North receipt",
        results: [],
      })
      expect(await read({ action: "history_context", sessionID: session.id, messageID: "msg_missing" })).toEqual({
        error: `Historical message msg_missing in session ${session.id} not found in this Project`,
      })
      expect(await read({ action: "history_context", messageID: "msg_missing" })).toEqual({
        error: "Historical message msg_missing not found in this Project",
      })
    } finally {
      stop()
      await Promise.all(decisions)
    }
  } })
})

test("memory scheduling and permission use the same exact action identity", async () => {
  const plans = await Promise.all(["search", "write", ["search"]].map(async action => {
    const args = { action, query: "North receipt" }
    const descriptor = await permissionDescriptor({ providerKind: "builtin", providerID: "builtin", toolName: "memory", args })
    return {
      effect: descriptor?.effectClass ?? "observation",
      snapshot: isWorkspaceReadOnlyBuiltin("memory", args) ? "read" : "capture",
      mode: isWorkspaceSerializedBuiltin("memory", args) ? "serialized" : "ordinary",
      phase: isSpeculativeStreamReadOnlyBuiltin("memory", args, import.meta.dir) ? "stream" : "batch",
    }
  }))
  expect(plans).toEqual([
    { effect: "observation", snapshot: "read", mode: "ordinary", phase: "stream" },
    { effect: "write_local", snapshot: "capture", mode: "serialized", phase: "batch" },
    { effect: "write_local", snapshot: "capture", mode: "serialized", phase: "batch" },
  ])
})

test("memory mutations retain their exact local-write and destructive descriptors", async () => {
  for (const [action, effectClass] of [
    ["write", "write_local"], ["project_organize", "write_local"], ["delete", "destructive"],
  ] as const) {
    const descriptor = await permissionDescriptor({
      providerKind: "builtin", providerID: "builtin", toolName: "memory", args: { action },
    })
    expect(descriptor).toMatchObject({
      providerKind: "builtin", toolName: "memory", effectClass,
      scope: { effect_class: effectClass, resource: { scope_type: "provider", operation: "memory", arguments: { action } } },
    })
  }
})

test("a memory-named external provider retains its own effect and exact arguments", async () => {
  const descriptor = await permissionDescriptor({
    providerKind: "mcp", providerID: "project-notes", providerDigest: "notes-provider-version-1",
    toolName: "memory", args: { action: "get", fileId: "external-note" },
  })
  expect(descriptor).toMatchObject({
    providerKind: "mcp", providerID: "project-notes", effectClass: "external_effect",
    scope: { resource: { scope_type: "provider", operation: "memory", arguments: { action: "get", fileId: "external-note" } } },
  })
})
