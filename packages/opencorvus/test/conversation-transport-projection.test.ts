import { expect, test } from "bun:test"
import {
  CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY,
  CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY,
  CONVERSATION_TOOL_IDENTITY_METADATA_KEY,
  conversationToolIdentity,
  decodeNativeToolReceipt,
  conversationToolFileChanges,
  mcpToolResultMetadata,
  toolExecutionStatus,
} from "@opencorvus-ai/transport-protocol"
import {
  conversationTransportEventDisposition,
  projectConversationTransportEventPayload,
  projectConversationTransportMessage,
  projectConversationTransportPart,
} from "@/conversation/transport"
import { Message } from "@/session/message"
import { createHash } from "node:crypto"
import { defaultMcpToolProviderName, packageMcpToolProviderName } from "@/expert-squad/provider-names"

test.each([false, true])(
  "bounds failed comparisons and preserves their canonical failure identity (large diagnostics: %s)",
  (large) => {
    const failure = {
      kind: "tool-execution",
      name: "FileWriteConflictError",
      message: large ? '文件已更改。🙂\\"\n'.repeat(1000) : "File changed after the patch source was read",
      originSite: "apply_patch",
      classification: "tool-execution" as const,
      data: { canonical_error_metadata: { path: "C:/project/shared.txt", evidence: "完整诊断\n".repeat(1000) } },
    }
    const part = Message.ToolPart.parse({
      ...completedTool({ id: "prt_partial_error", tool: "apply_patch", output: "" }),
      state: {
        status: "error",
        input: { patchText: "original patch\n".repeat(1000) },
        failure,
        metadata: {
          files: [
            {
              filePath: "C:/project/stage.txt",
              type: "update",
              before: "pending\n".repeat(1000),
              after: "completed\n".repeat(1000),
              additions: 1000,
              deletions: 1000,
            },
          ],
        },
        time: { start: 10, end: 20 },
      },
    })
    const serialized = JSON.stringify(part.state)
    for (const projected of projectedTools(part)) {
      expect(Message.ToolPart.parse(projected).state.status).toBe("error")
      expect(projected.state).toMatchObject({
        status: "error",
        failure: {
          kind: failure.kind,
          name: failure.name,
          originSite: failure.originSite,
          classification: failure.classification,
        },
      })
      expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
        CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
      )
      expect(projected.state.metadata[CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]).toEqual({
        kind: "deferred",
        outputBytes: 0,
        stateBytes: Buffer.byteLength(serialized),
        stateSha256: createHash("sha256").update(serialized).digest("hex"),
      })
      expect(conversationToolFileChanges(projected.state.metadata)).toEqual([
        {
          fileIndex: 0,
          filePath: "C:/project/stage.txt",
          status: "modified",
          additions: 1000,
          deletions: 1000,
        },
      ])
      if (projected.state.status === "error") {
        expect(projected.state.failure.message).toBe(
          large ? failure.message.slice(0, projected.state.failure.message.length - 1) + "…" : failure.message,
        )
      }
    }
    expect(part.state).toMatchObject({ status: "error", failure })
  },
)

function completedTool(input: {
  id: string
  output: string
  tool?: string
  input?: Record<string, unknown>
  metadata?: Record<string, unknown>
}): Message.ToolPart {
  return Message.ToolPart.parse({
    id: input.id,
    sessionID: "ses_transport_projection",
    messageID: "msg_transport_projection",
    type: "tool",
    callID: `call_${input.id}`,
    tool: input.tool ?? "read",
    state: {
      status: "completed",
      input: input.input ?? { filePath: "README.md" },
      output: input.output,
      title: "Read README.md",
      metadata: input.metadata ?? { source: "test" },
      time: { start: 10, end: 20 },
    },
  })
}

function projectedTools(part: Message.ToolPart): Message.ToolPart[] {
  const visible = Message.VisiblePart.parse({ ...part, orderKey: "identity-order" })
  return [
    projectConversationTransportPart(visible),
    (projectConversationTransportEventPayload(Message.Event.PartUpdated.type, { part: visible }) as any).part,
    (projectConversationTransportEventPayload(Message.Event.Moved.type, { parts: [visible] }) as any).parts[0],
  ] as Message.ToolPart[]
}

test("deferred results retain complete occurrence-specific attachment references within the wire budget", () => {
  const tool = completedTool({
    id: "prt_image_readback",
    tool: "computer",
    input: { action: "observe", title: "大".repeat(480), prompt: "窗口".repeat(3000) },
    output: "界面快照\n".repeat(2000),
  })
  const attachments = ["动作后.png", "观察.png"].map((filename, index) => ({
    id: `prt_image_${index}`,
    sessionID: tool.sessionID,
    messageID: tool.messageID,
    type: "file",
    mime: "image/png",
    filename,
    url: "/attachment/prj_desktop/shared.png",
  }))
  const part = Message.ToolPart.parse({ ...tool, state: { ...tool.state, attachments } })
  for (const projected of projectedTools(part)) {
    expect(Message.ToolPart.parse(projected).state).toMatchObject({
      status: "completed",
      input: { action: "observe" },
      metadata: { source: "test", [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: { kind: "deferred" } },
      attachments,
    })
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
  }
})

test.each([
  { tool: "browser_act", code: "BROWSER_OPERATION_TIMEOUT", status: "error" },
  { tool: "browser_act", code: "BROWSER_HUMAN_TAKEOVER", status: "cancelled" },
  { tool: "browser_act", code: "BROWSER_REQUEST_CANCELLED", status: "cancelled" },
  { tool: "computer_act", code: "COMPUTER_RUN_REVOKED", status: "cancelled" },
  { tool: "computer_act", code: "COMPUTER_BACKEND_ERROR", status: "error" },
])("native action receipts retain execution status and step in live and historical projections: %j", ({ tool, code, status }) => {
  for (const large of [false, true]) {
    const header = { ok: false, completed_actions: [{ index: 0, kind: "click" }], failed_action: { index: 1, code } }
    const output = JSON.stringify(header, null, 2) + (large ? "\n\n" + "observed data\n".repeat(2000) : "")
    const part = completedTool({
      id: "prt_native_receipt", tool, output, input: { actions: [{ kind: "click" }, { kind: "click" }] },
      metadata: { ok: false, detail: large ? "data".repeat(1000) : "result" },
    })
    for (const projected of [part, ...projectedTools(part)]) {
      const state = projected.state
      if (state.status !== "completed") throw new Error("Expected a returned tool receipt")
      expect(toolExecutionStatus(state, tool)).toBe(status)
      expect(conversationToolIdentity(tool, state.input, state.metadata, state.output))
        .toEqual({ kind: "native_action", ok: false, index: 1, code })
      if (projected !== part) {
        expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThanOrEqual(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
      }
    }
    expect(part.state).toMatchObject({ status: "completed", output })
  }
})

test("native observations preserve the ordered receipt and the full external body across blank lines", () => {
  const header = { ok: true, completed_actions: [{ index: 0, detail: "line one\n\nline two" }] }
  for (const body of [
    '<untrusted_desktop_data kind="ax_diff">\nEdit\n\nButton\n</untrusted_desktop_data>',
    '<untrusted_web_data>\n{"ok":false}\n\nArticle\n</untrusted_web_data>',
  ]) {
    expect(decodeNativeToolReceipt(JSON.stringify(header) + "\n\n" + body)).toEqual({ header, body })
  }
})

test("desktop reads carry actual walk coverage across full and deferred conversation deliveries", () => {
  for (const { coverage, expected } of [
    { coverage: { max_nodes: 400, truncated: true, nodes_visited: 5000 }, expected: { partial: true, visited: 5000 } },
    { coverage: { elements_complete: true, nodes_visited: 8099 }, expected: { visited: 8099 } },
    { coverage: { degraded: true, nodes_visited: 0 }, expected: { partial: true, visited: 0 } },
    { coverage: { elements_complete: false }, expected: { partial: true } },
  ]) {
    for (const large of [false, true]) {
      const output = JSON.stringify({ mode: "window", element_count: 3, coverage }, null, 2)
        + "\n\n" + "Document \"Results\"\n".repeat(large ? 2000 : 1)
      const part = completedTool({
        id: "prt_window_read", tool: "computer_observe", output, input: { mode: "window" },
        metadata: { computer: { snapshotId: "wsnap_test" } },
      })
      for (const { state, tool } of [part, ...projectedTools(part)]) {
        if (state.status !== "completed") throw new Error("Expected a returned window observation")
        expect(conversationToolIdentity(tool, state.input, state.metadata, state.output))
          .toEqual({ kind: "window_observation", ...expected })
      }
    }
  }
})

test("successful desktop actions retain partial readback independently of execution status", () => {
  const header = { ok: true, completed_actions: [{ index: 0 }], observe: { coverage: { truncated: true } } }
  const part = completedTool({
    id: "prt_window_action", tool: "computer_act", input: { actions: [{ kind: "click" }] },
    output: JSON.stringify(header) + "\n\n" + "Document\n".repeat(2000), metadata: { ok: true },
  })
  for (const { state, tool } of [part, ...projectedTools(part)]) {
    if (state.status !== "completed") throw new Error("Expected a returned desktop action")
    expect(toolExecutionStatus(state, tool)).toBe("completed")
    expect(conversationToolIdentity(tool, state.input, state.metadata, state.output))
      .toEqual({ kind: "native_action", ok: true, completedCount: 1, readback: "partial" })
  }
})

test.each([
  { tool: "browser_act", field: "readback_error", code: "BROWSER_TAB_NOT_FOUND" },
  { tool: "computer_act", field: "observe_error", code: "COMPUTER_BACKEND_ERROR" },
])("successful actions keep the completed count and failed readback on every projection: $tool", ({ tool, field, code }) => {
  const steps = [{ index: 0, kind: "click" }, { index: 1, kind: "scroll" }]
  for (const large of [false, true]) {
    const header = { ok: true, completed_actions: steps, [field]: { code, message: "Readback interrupted" } }
    const part = completedTool({
      id: "prt_readback_failure", tool, input: { actions: [{ kind: "click" }, { kind: "scroll" }] },
      output: JSON.stringify(header), metadata: { ok: true, preview: large ? "x".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES) : "" },
    })
    for (const { state } of [part, ...projectedTools(part)]) {
      if (state.status !== "completed") throw new Error("Expected a returned action receipt")
      expect(toolExecutionStatus(state, tool)).toBe("completed")
      expect(conversationToolIdentity(tool, state.input, state.metadata, state.output))
        .toEqual({ kind: "native_action", ok: true, completedCount: 2, readback: "failed" })
    }
  }
})

test("action totals come from the receipt even when its input is bounded", () => {
  const tool = "browser_act"
  const part = completedTool({
    id: "prt_action_succeeded", tool,
    input: { actions: [{ kind: "fill", value: "x".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES) }] },
    output: JSON.stringify({ ok: true, completed_actions: [{ index: 0, kind: "fill" }] }),
    metadata: { ok: true },
  })
  for (const { state } of [part, ...projectedTools(part)]) {
    if (state.status !== "completed") throw new Error("Expected a returned action receipt")
    expect(conversationToolIdentity(tool, state.input, state.metadata, state.output))
      .toEqual({ kind: "native_action", ok: true, completedCount: 1 })
  }
})

test("ordinary tool results and completed native actions retain their reported status", () => {
  expect(toolExecutionStatus({ status: "completed", metadata: { ok: false } }, "read")).toBe("completed")
  expect(toolExecutionStatus({ status: "completed", metadata: { ok: true } }, "computer_act")).toBe("completed")
  expect(toolExecutionStatus({ status: "completed", metadata: { ok: true } }, "browser_act")).toBe("completed")
})

test.each([
  { tool: "browser_session", fields: { action: "close", tab_id: "tab-original" } },
  { tool: "browser_session", fields: { action: "storage", storage_op: "import" } },
  { tool: "browser_observe", fields: { mode: "text" } },
  { tool: "browser_eval", fields: { read_only: false } },
  { tool: "computer_observe", fields: { mode: "zoom" } },
])("deferred native titles retain their operation fields: %j", ({ tool, fields }) => {
  const part = completedTool({
    id: "prt_deferred_operation", tool, input: { ...fields, detail: "x".repeat(20000) }, output: "{}",
  })
  for (const projected of projectedTools(part)) {
    expect(projected.state.input).toEqual(fields)
  }
})

for (const source of [
  { name: "default", key: "default_mcp_tool_ref", ref: "default/mcp/browser/tool/screenshot", provider: defaultMcpToolProviderName },
  { name: "package", key: "package_mcp_tool_ref", ref: "mcp/analysis/tool/read_rows", provider: packageMcpToolProviderName },
]) {
  test.each([
    { large: false, is_error: false },
    { large: false, is_error: true },
    { large: true, is_error: false },
    { large: true, is_error: true },
  ])(`retains ${source.name} MCP execution facts across historical and live transport: %j`, ({ large, is_error }) => {
    const providerName = source.provider(source.ref)
    const output = large ? "完整结果🙂\n".repeat(2000) : "完整结果🙂"
    const part = completedTool({
      id: `prt_mcp_${source.name}_${large}_${is_error}`,
      tool: providerName,
      input: { sessionId: "browser_session" },
      output,
      metadata: {
        [source.key]: source.ref,
        provider_tool_name: providerName,
        mcp_tool_result: { is_error },
        source: large ? "original metadata\n".repeat(1000) : "original metadata",
      },
    })
    const original = structuredClone(part)
    const identity = { kind: "mcp", ref: source.ref }
    expect(conversationToolIdentity(part.tool, part.state.input, part.state.metadata)).toEqual(identity)
    for (const projected of projectedTools(part)) {
      expect({ tool: projected.tool, status: projected.state.status, time: projected.state.time })
        .toEqual({ tool: providerName, status: "completed", time: { start: 10, end: 20 } })
      expect(conversationToolIdentity(projected.tool, projected.state.input, projected.state.metadata)).toEqual(identity)
      expect(mcpToolResultMetadata(projected.state.metadata)).toEqual({ is_error })
      expect(Buffer.byteLength(JSON.stringify(projected.state), "utf8")).toBeLessThanOrEqual(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
      if (large) expect(projected.state.metadata[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]).toEqual(identity)
      else expect(projected.state.output).toBe(output)
    }
    expect(part).toEqual(original)
  })
}

test.each([
  {
    tool: "panel_create_task",
    input: { title: "订单精确计算与汇总交付", request: "完整任务要求。".repeat(1000) },
    expectedInput: { title: "订单精确计算与汇总交付" },
    metadata: { source: "accepted-task" },
    expectedMetadata: { source: "accepted-task" },
  },
  {
    tool: "mission_state",
    input: { action: "snapshot" },
    expectedInput: { action: "snapshot" },
    metadata: { count: 0, detail: "完整状态数据。".repeat(1000) },
    expectedMetadata: { count: 0 },
  },
  {
    tool: "mission_state",
    input: {
      action: "commit",
      updates: ["frontier.md", "tasks.md", "handoff.md", "notes.md"].map((file) => ({
        file,
        content: "状态正文。".repeat(1000),
      })),
    },
    expectedInput: { action: "commit" },
    metadata: { count: 4, detail: "完整状态数据。".repeat(1000) },
    expectedMetadata: { count: 4 },
  },
  ...(["request", "reply", "notification"] as const).map((kind) => ({
    tool: "scheduler_message",
    input: { kind, subject: "请核对原始交付与批准记录", message: "完整原始通信正文。".repeat(1000) },
    expectedInput: { kind, subject: "请核对原始交付与批准记录" },
    metadata: { source: "scheduler-receipt" },
    expectedMetadata: { source: "scheduler-receipt" },
  })),
])("retains structured $tool operation fields across every bounded transport", (row) => {
  const part = completedTool({
    id: "prt_work_operation",
    tool: row.tool,
    input: row.input,
    output: "原始工具结果。".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES),
    metadata: row.metadata,
  })
  for (const projected of projectedTools(part)) {
    expect(projected.state.input).toEqual(row.expectedInput)
    const { [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: deferred, ...metadata } = projected.state.metadata
    expect(metadata).toEqual(row.expectedMetadata)
    expect(deferred).toMatchObject({ kind: "deferred", outputBytes: Buffer.byteLength(part.state.output) })
    expect(Buffer.byteLength(JSON.stringify(projected.state.input))).toBeLessThanOrEqual(2048)
    expect(Buffer.byteLength(JSON.stringify(metadata))).toBeLessThanOrEqual(1024)
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
      CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
    )
  }
  expect(part.state.input).toEqual(row.input)
  expect(part.state.metadata).toEqual(row.metadata)
})

test.each(["answered", "expired"] as const)(
  "preserves four long questions and their %s outcome in every transport",
  (status) => {
    const input = {
      questions: Array.from({ length: 4 }, (_, i) => ({
        header: `确认 ${i + 1}`,
        question: `第 ${i + 1} 项完整确认。` + "保留责任人与日期。".repeat(100),
        options: [{ label: "确认", description: "按原始材料交付" }],
      })),
    }
    const part = completedTool({
      id: `prt_questions_${status}`,
      tool: "question",
      input,
      output: "真实答复",
      metadata: { status },
    })
    const expected = { kind: "question", count: 4, status }
    expect(conversationToolIdentity(part.tool, part.state.input, part.state.metadata)).toEqual(expected)
    expect(Buffer.byteLength(JSON.stringify(input))).toBeGreaterThan(2048)
    for (const projected of projectedTools(part)) {
      expect(projected.state.metadata[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]).toEqual(expected)
      expect(conversationToolIdentity(projected.tool, projected.state.input, projected.state.metadata)).toEqual(
        expected,
      )
      expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
        CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
      )
    }
    expect(part.state.input).toEqual(input)
  },
)

test("preserves distinct patch targets and complete observations within the shared state budget", () => {
  const files = Array.from({ length: 8 }, (_, i) => ({
    filePath: `C:/project/${"客户交付责任核对/".repeat(4)}action-${i}.md`,
    ...(i === 7 ? { movePath: "C:/project/deliverables/moved.md" } : {}),
    type: i === 7 ? "move" : "add",
    before: "",
    after: "行动卡正文\n".repeat(100),
    additions: 100,
    deletions: 0,
  }))
  files.push({ ...files[0] })
  const part = completedTool({
    id: "prt_eight_targets",
    tool: "apply_patch",
    output: "批次完成",
    metadata: { files, source: "s".repeat(500), title: "t".repeat(500) },
  })
  const expected = { kind: "patch", count: 8 }
  expect(conversationToolIdentity(part.tool, part.state.input, part.state.metadata)).toEqual(expected)
  for (const projected of projectedTools(part)) {
    const { [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: marker, ...metadata } = projected.state.metadata
    expect(marker).toMatchObject({ kind: "deferred" })
    expect(metadata[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]).toEqual(expected)
    expect(conversationToolIdentity(projected.tool, projected.state.input, projected.state.metadata)).toEqual(expected)
    expect(conversationToolFileChanges(metadata)).toEqual(
      files.map((file, fileIndex) => ({
        fileIndex,
        filePath: file.filePath,
        ...(file.movePath ? { movePath: file.movePath } : {}),
        status: file.type === "move" ? "modified" : "added",
        additions: file.additions,
        deletions: file.deletions,
      })),
    )
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
      CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
    )
  }
})

test.each([
  {
    path: "C:/project/deliverables/moved.md",
    expected: { kind: "patch", count: 1, path: "C:/project/deliverables/moved.md" },
  },
  { path: "C:/project/" + "很长的项目目录/".repeat(100) + "card.md", expected: { kind: "patch", count: 1 } },
])("projects one canonical moved target with bounded identity: $expected", ({ path, expected }) => {
  const part = completedTool({
    id: "prt_one_target",
    tool: "apply_patch",
    output: "移动完成",
    metadata: {
      files: [
        {
          filePath: "C:/project/old.md",
          movePath: path,
          type: "move",
          before: "旧正文\n".repeat(1000),
          after: "新正文\n",
          additions: 1,
          deletions: 1000,
        },
      ],
    },
  })
  expect(conversationToolIdentity(part.tool, part.state.input, part.state.metadata)).toEqual(expected)
  for (const projected of projectedTools(part)) {
    expect(conversationToolIdentity(projected.tool, projected.state.input, projected.state.metadata)).toEqual(expected)
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
      CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
    )
  }
})

test("retains bounded exact file observations in historical, updated and moved Tool projections", () => {
  const part = completedTool({
    id: "prt_actual_patch",
    output: "Two documents written",
    metadata: {
      files: [
        {
          filePath: "C:/project/docs/goal.md",
          type: "add",
          before: "",
          after: "正文\n".repeat(400),
          additions: 400,
          deletions: 0,
        },
        {
          filePath: "C:/project/old.md",
          movePath: "C:/project/docs/result.md",
          type: "move",
          before: "old\n",
          after: "new\n",
          additions: 1,
          deletions: 1,
        },
      ],
      diff: "large diff".repeat(1000),
      source: "actual-tool",
    },
  })
  part.tool = "apply_patch"
  const visible = Message.VisiblePart.parse({ ...part, orderKey: "patch-order" })
  const projections = [
    projectConversationTransportPart(visible),
    (projectConversationTransportEventPayload(Message.Event.PartUpdated.type, { part: visible }) as any).part,
    (projectConversationTransportEventPayload(Message.Event.Moved.type, { parts: [visible] }) as any).parts[0],
  ] as Message.ToolPart[]
  const expected = [
    { fileIndex: 0, filePath: "C:/project/docs/goal.md", status: "added", additions: 400, deletions: 0 },
    {
      fileIndex: 1,
      filePath: "C:/project/old.md",
      movePath: "C:/project/docs/result.md",
      status: "modified",
      additions: 1,
      deletions: 1,
    },
  ]
  for (const projected of projections) {
    expect(conversationToolFileChanges(projected.state.metadata)).toEqual(expected)
    expect(projected.state).toMatchObject({
      status: "completed",
      metadata: {
        source: "actual-tool",
        [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: { kind: "deferred" },
      },
    })
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
      CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
    )
  }
})

test("shares the state budget with observations while retaining the ordinary metadata limit", () => {
  const part = completedTool({
    id: "prt_metadata_budget",
    output: "x".repeat(5000),
    metadata: {
      filediff: { file: "C:/project/result.md", before: "before\n", after: "after\n", additions: 1, deletions: 1 },
      source: "s".repeat(500),
      title: "t".repeat(500),
    },
  })
  part.tool = "edit"
  const projected = projectConversationTransportPart(part) as Message.ToolPart
  const { [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: marker, ...retained } = projected.state.metadata
  expect(marker).toMatchObject({ kind: "deferred" })
  expect(retained[CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY]).toEqual([
    { fileIndex: 0, filePath: "C:/project/result.md", additions: 1, deletions: 1 },
  ])
  const { [CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY]: _changes, ...ordinary } = retained
  expect(ordinary).toEqual({ source: "s".repeat(500), title: "t".repeat(500) })
  expect(Buffer.byteLength(JSON.stringify(ordinary))).toBeLessThanOrEqual(1024)
  expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
    CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  )
})

test("prioritizes complete file facts over a raw patch body across all transport families", () => {
  const files = Array.from({ length: 8 }, (_, index) => ({
    filePath: `C:/Users/test/quality/project/deliverables/${"客户交付责任与日期核对".repeat(4)}-${index}.md`,
    type: "add",
    before: "",
    after: "行动卡正文\n".repeat(100),
    additions: 100,
    deletions: 0,
  }))
  const input = { filePath: "README.md", patchText: "x".repeat(1700) }
  const part = completedTool({
    id: "prt_shared_budget",
    tool: "apply_patch",
    input,
    output: "批次完成",
    metadata: { files },
  })
  const expected = files.map((file, fileIndex) => ({
    fileIndex,
    filePath: file.filePath,
    status: "added",
    additions: file.additions,
    deletions: file.deletions,
  }))
  expect(Buffer.byteLength(JSON.stringify(input))).toBeLessThanOrEqual(2048)
  expect(Buffer.byteLength(JSON.stringify(expected))).toBeGreaterThan(1024)
  for (const projected of projectedTools(part)) {
    expect(projected.state.input).toEqual({ filePath: "README.md" })
    expect(conversationToolFileChanges(projected.state.metadata)).toEqual(expected)
    expect(conversationToolIdentity(projected.tool, projected.state.input, projected.state.metadata)).toEqual({
      kind: "patch",
      count: 8,
    })
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
      CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
    )
  }
  expect(part.state.input).toEqual(input)
  expect(part.state.metadata).toEqual({ files })
})

test("retains bounded patch identity when complete observations exceed the entire state limit", () => {
  const files = Array.from({ length: 8 }, (_, index) => ({
    filePath: `C:/project/${"客户交付目录/".repeat(100)}card-${index}.md`,
    type: "add",
    before: "",
    after: "正文\n",
    additions: 1,
    deletions: 0,
  }))
  const part = completedTool({
    id: "prt_oversized_observations",
    tool: "apply_patch",
    output: "批次完成",
    metadata: { files },
  })
  expect(Buffer.byteLength(JSON.stringify(files))).toBeGreaterThan(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
  for (const projected of projectedTools(part)) {
    expect(projected.state).toMatchObject({
      status: "completed",
      input: { filePath: "README.md" },
      metadata: {
        [CONVERSATION_TOOL_IDENTITY_METADATA_KEY]: { kind: "patch", count: 8 },
        [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: {
          kind: "deferred",
          stateBytes: Buffer.byteLength(JSON.stringify(part.state)),
        },
      },
    })
    expect(conversationToolIdentity(projected.tool, projected.state.input, projected.state.metadata)).toEqual({
      kind: "patch",
      count: 8,
    })
    expect(Buffer.byteLength(JSON.stringify(projected.state))).toBeLessThanOrEqual(
      CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
    )
  }
  expect(part.state.metadata).toEqual({ files })
})

test.each([
  { readType: "text", offset: 24, lines: 2, totalLines: 30 },
  { readType: "text", offset: 1, lines: 1, totalLines: 1, startColumn: 2000, endColumn: 3999 },
  { readType: "text", offset: 1, lines: 3, totalLines: 5, startColumn: 1, endColumn: 1999 },
  { readType: "directory", offset: 2, lines: 2, totalLines: 3 },
  { readType: "text", offset: 1, lines: 10, totalLines: 10, batchCount: 4 },
  { readType: "binary", lines: 0, totalLines: 0, batchCount: 6, missingIndexes: [1, 4] },
  { readType: "binary", lines: 0, totalLines: 0 },
])("preserves actual read result facts through bounded transport: %j", (facts) => {
  const part = completedTool({
    id: "prt_read_facts",
    output: "x".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES),
    metadata: { ...facts, preview: "large preview".repeat(1024) },
  })
  const projected = projectConversationTransportPart(part) as Message.ToolPart
  expect(projected.state).toMatchObject({ status: "completed", metadata: facts })
  expect(projected.state.metadata[CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]).toMatchObject({
    kind: "deferred",
    outputBytes: CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  })
})

test("projects one bounded first-paint transcript while retaining exact persisted identity", () => {
  const largeOutput = "测".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
  const smallOutput = "small exact output"
  const message = Message.VisibleWithParts.parse({
    info: {
      id: "msg_transport_projection",
      sessionID: "ses_transport_projection",
      role: "assistant",
      author: "tester",
      time: { created: 1, completed: 30 },
      parentID: "msg_parent",
      modelID: "test-model",
      providerID: "test-provider",
      mode: "test",
      agent: "tester",
      path: { cwd: "C:/project", root: "C:/project" },
      cost: 0,
      tokens: { total: 3, input: 1, output: 1, reasoning: 1, cache: { read: 0, write: 0 } },
      finish: "stop",
      orderKey: "v1:0000000000000001:0000000000000000:0000000000000000:message:msg_transport_projection",
    },
    parts: [
      {
        id: "prt_text",
        sessionID: "ses_transport_projection",
        messageID: "msg_transport_projection",
        orderKey: "v1:0000000000000002:0000000000000000:0000000000000000:part:prt_text",
        type: "text",
        text: "Visible answer",
      },
      {
        id: "prt_reasoning",
        sessionID: "ses_transport_projection",
        messageID: "msg_transport_projection",
        orderKey: "v1:0000000000000003:0000000000000000:0000000000000000:part:prt_reasoning",
        type: "reasoning",
        text: "Runtime-only reasoning",
        time: { start: 2, end: 3 },
      },
      { ...completedTool({ id: "prt_large", output: largeOutput }), orderKey: "part-large-order" },
      { ...completedTool({ id: "prt_small", output: smallOutput }), orderKey: "part-small-order" },
    ],
  })

  const projected = projectConversationTransportMessage(message)
  expect(projected).toMatchObject({
    info: { id: message.info.id, sessionID: message.info.sessionID },
    parts: [
      { id: "prt_text", type: "text", text: "Visible answer" },
      {
        id: "prt_large",
        type: "tool",
        state: {
          status: "completed",
          output: "",
          metadata: {
            source: "test",
            [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: {
              kind: "deferred",
              outputBytes: Buffer.byteLength(largeOutput, "utf8"),
              stateBytes: expect.any(Number),
              stateSha256: expect.any(String),
            },
          },
        },
      },
      { id: "prt_small", type: "tool", state: { status: "completed", output: smallOutput } },
    ],
  })
})

test("projects the same bounded Tool Part through the exact live event envelope", () => {
  const largeOutput = "live-output\n".repeat(600)
  const part = Message.VisiblePart.parse({
    ...completedTool({ id: "prt_live", output: largeOutput, metadata: { live: true } }),
    orderKey: "part-live-order",
  })
  const projected = projectConversationTransportEventPayload(Message.Event.PartUpdated.type, {
    orderKey: "message-owner-order",
    part,
  }) as { part: Message.ToolPart }

  expect(projected).toMatchObject({
    orderKey: "message-owner-order",
    part: {
      id: "prt_live",
      sessionID: "ses_transport_projection",
      messageID: "msg_transport_projection",
      state: {
        status: "completed",
        output: "",
        metadata: {
          live: true,
          [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: {
            kind: "deferred",
            outputBytes: Buffer.byteLength(largeOutput, "utf8"),
            stateBytes: expect.any(Number),
            stateSha256: expect.any(String),
          },
        },
      },
    },
  })
})

test("defers a large Tool input while preserving its compact display identity", () => {
  const part = completedTool({ id: "prt_large_input", output: "written" })
  part.state.input = {
    filePath: "D:/project/report.md",
    content: "large-input".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES),
  }

  const projected = projectConversationTransportMessage(
    Message.VisibleWithParts.parse({
      info: {
        id: "msg_transport_projection",
        sessionID: "ses_transport_projection",
        role: "assistant",
        author: "tester",
        time: { created: 1, completed: 30 },
        parentID: "msg_parent",
        modelID: "test-model",
        providerID: "test-provider",
        mode: "test",
        agent: "tester",
        path: { cwd: "C:/project", root: "C:/project" },
        cost: 0,
        tokens: { total: 3, input: 1, output: 1, reasoning: 1, cache: { read: 0, write: 0 } },
        finish: "stop",
        orderKey: "message-large-input-order",
      },
      parts: [{ ...part, orderKey: "part-large-input-order" }],
    }),
  )

  expect(projected.parts[0]).toMatchObject({
    id: "prt_large_input",
    state: {
      input: { filePath: "D:/project/report.md" },
      output: "",
      metadata: {
        [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: {
          kind: "deferred",
          outputBytes: Buffer.byteLength("written", "utf8"),
          stateBytes: expect.any(Number),
          stateSha256: expect.any(String),
        },
      },
    },
  })
})

test("classifies the complete live Reasoning Part sequence as omitted display transport", () => {
  const dispositions = [
    conversationTransportEventDisposition(Message.Event.PartUpdated.type, {
      part: {
        id: "prt_reasoning_live",
        sessionID: "ses_transport_projection",
        messageID: "msg_transport_projection",
        type: "reasoning",
        text: "",
        time: { start: 10 },
        orderKey: "part-reasoning-live-order",
      },
    }),
    conversationTransportEventDisposition(Message.Event.PartDelta.type, {
      sessionID: "ses_transport_projection",
      messageID: "msg_transport_projection",
      partID: "prt_reasoning_live",
      partType: "reasoning",
      field: "text",
      delta: "runtime-only reasoning",
      value: "runtime-only reasoning",
    }),
    conversationTransportEventDisposition(Message.Event.PartUpdated.type, {
      part: {
        id: "prt_reasoning_live",
        sessionID: "ses_transport_projection",
        messageID: "msg_transport_projection",
        type: "reasoning",
        text: "runtime-only reasoning",
        time: { start: 10, end: 20 },
        orderKey: "part-reasoning-live-order",
      },
    }),
    conversationTransportEventDisposition(Message.Event.PartRemoved.type, {
      sessionID: "ses_transport_projection",
      messageID: "msg_transport_projection",
      partID: "prt_reasoning_live",
      partType: "reasoning",
    }),
  ]

  expect(dispositions).toEqual(["omit", "omit", "omit", "omit"])
})

test("retains the exact live Text delta classification", () => {
  const disposition = conversationTransportEventDisposition(Message.Event.PartDelta.type, {
    sessionID: "ses_transport_projection",
    messageID: "msg_transport_projection",
    partID: "prt_text_live",
    partType: "text",
    field: "text",
    delta: "visible answer",
    value: "visible answer",
  })

  expect(disposition).toBe("project")
})

test("projects a large completed Tool into one explicitly bounded state shape", () => {
  const part = completedTool({ id: "prt_large_attachment", output: "small" })
  part.state.title = "large-title".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
  part.state.attachments = [
    {
      id: "prt_attachment",
      sessionID: "ses_transport_projection",
      messageID: "msg_transport_projection",
      type: "file",
      mime: "text/plain",
      filename: "evidence.txt",
      url: `/attachment/${"x".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)}`,
    },
  ]

  const projected = projectConversationTransportMessage(
    Message.VisibleWithParts.parse({
      info: {
        id: "msg_transport_projection",
        sessionID: "ses_transport_projection",
        role: "assistant",
        author: "tester",
        time: { created: 1, completed: 30 },
        parentID: "msg_parent",
        modelID: "test-model",
        providerID: "test-provider",
        mode: "test",
        agent: "tester",
        path: { cwd: "C:/project", root: "C:/project" },
        cost: 0,
        tokens: { total: 3, input: 1, output: 1, reasoning: 1, cache: { read: 0, write: 0 } },
        finish: "stop",
        orderKey: "message-large-attachment-order",
      },
      parts: [{ ...part, orderKey: "part-large-attachment-order" }],
    }),
  )
  const state = (projected.parts[0] as Message.ToolPart).state

  expect(Object.keys(state).sort()).toEqual(["input", "metadata", "output", "status", "time", "title"])
  expect(state).toMatchObject({
    status: "completed",
    input: { filePath: "README.md" },
    output: "",
    title: `${"large-title".repeat(22)}large-tit…`,
    metadata: {
      source: "test",
      [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: {
        kind: "deferred",
        outputBytes: Buffer.byteLength("small", "utf8"),
        stateBytes: expect.any(Number),
        stateSha256: expect.any(String),
      },
    },
    time: { start: 10, end: 20 },
  })
  expect(Buffer.byteLength(JSON.stringify(state), "utf8")).toBeLessThanOrEqual(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES)
})

test.each([
  ["exact byte boundary", "a".repeat(254), "a".repeat(254)],
  ["ASCII prefix", "a".repeat(255), `${"a".repeat(251)}…`],
  ["Chinese code points", "测".repeat(100), `${"测".repeat(83)}…`],
  ["emoji code points", "😀".repeat(100), `${"😀".repeat(62)}…`],
  ["escaped quotes", '"'.repeat(128), `${'"'.repeat(125)}…`],
  ["escaped newlines", "\n".repeat(128), `${"\n".repeat(125)}…`],
  ["mixed-width boundary", `${"a".repeat(250)}😀z`, `${"a".repeat(250)}…`],
])("retains a bounded deferred Tool title with %s", (_case, title, expected) => {
  const part = completedTool({ id: "prt_title_budget", output: "x".repeat(CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES) })
  part.state.title = title

  const projected = projectConversationTransportPart(part) as Message.ToolPart

  expect(projected.state).toMatchObject({ status: "completed", title: expected })
  expect(Buffer.byteLength(JSON.stringify(projected.state.title), "utf8")).toBeLessThanOrEqual(256)
  expect(Buffer.byteLength(JSON.stringify(projected.state), "utf8")).toBeLessThanOrEqual(
    CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  )
  expect(part.state.title).toBe(title)
})
