import { describe, expect, test } from "bun:test"
import { ManagedServerOutcomeSchema } from "../src/native/server"
import {
  CONVERSATION_AGENT_ACTIVITY_LIMIT,
  STREAM_FAILURE_PROVENANCE,
  STREAM_INSTANCE_QUERY_KEY,
  STREAM_LIFECYCLE_EVENT_NAME,
  STREAM_LIFECYCLE_PROTOCOL,
  STREAM_SUPERSESSION_INITIATOR,
  MailboxChangeStreamEvent,
  ProjectWorktreeDeleteReceipt,
  ProjectWorktreeList,
  PtyOutputStreamEvent,
  WorkLedgerActionEvent,
  WorkLedgerArchiveList,
  WorkLedgerEvent,
  WorkLedgerList,
  ToolFailureCause,
  base64ToUint8,
  encodeBasicAuthHeader,
  conversationMessageDisplayStage,
  projectConversationAgentActivityPart,
  isConversationDisplayMessagePartType,
  isCollapsedContextMessage,
  isCompactionContextMessage,
  isDelegatedContextMessage,
  isConversationRenderableMessagePartType,
  parseConversationInteractiveArtifactMessagePart,
  ArtifactSpaceItem,
  ArtifactSpaceLocator,
  ArtifactSpaceSubtitleMetric,
  decodeNativeResult,
  isNativeCommand,
  parseNativeCommand,
  isOverlayPersistedSettings,
  routeRequiresProjectDirectory,
  renderToolFailureCause,
  uint8ToBase64,
  type WorkLedgerMissionTaskRow,
  type WorkLedgerRow,
  type NativeCommand,
  type OverlayPersistedSettings,
} from "../src/index"

test("Tool failure transport preserves and renders the complete canonical cause", () => {
  const failure = ToolFailureCause.parse({
    kind: "shell-exit",
    name: "CommandFailed",
    message: "command exited with code 17",
    originSite: "session.processor.tool",
    classification: "tool-execution",
    data: { exit_code: 17, command: "verify" },
  })

  expect(renderToolFailureCause(failure)).toBe(
    'shell-exit/CommandFailed at session.processor.tool: command exited with code 17; data={"exit_code":17,"command":"verify"}',
  )
})

test("renderToolFailureCause safely serializes BigInt, shared DAG objects, cycles, and throwing toJSON values", () => {
  const shared = { tag: "shared" }
  const cyclic: Record<string, unknown> = { count: 42n, first: shared, second: shared }
  cyclic.self = cyclic
  const unserializable = {
    toJSON() {
      throw new Error("toJSON boom")
    },
  }

  expect(
    renderToolFailureCause({
      kind: "tool-error",
      name: "CyclicData",
      message: "failed",
      originSite: "tool.exec",
      classification: "tool-execution",
      data: cyclic,
    }),
  ).toBe(
    'tool-error/CyclicData at tool.exec: failed; data={"count":"42n","first":{"tag":"shared"},"second":{"tag":"shared"},"self":"[Circular]"}',
  )

  expect(
    renderToolFailureCause({
      kind: "tool-error",
      name: "UnserializableData",
      message: "failed",
      originSite: "tool.exec",
      classification: "tool-execution",
      data: unserializable,
    }),
  ).toBe("tool-error/UnserializableData at tool.exec: failed; data=[Unserializable]")
})

describe("canonical Server-Sent Events payload contracts", () => {
  test("parses each canonical Pseudo Terminal event branch", () => {
    expect(PtyOutputStreamEvent.parse({ type: "data", data: "hello" })).toEqual({ type: "data", data: "hello" })
    expect(PtyOutputStreamEvent.parse({ type: "cursor", cursor: 17, from: 5, truncated: true })).toEqual({ type: "cursor", cursor: 17, from: 5, truncated: true })
    expect(PtyOutputStreamEvent.parse({ type: "exit", exitCode: 0 })).toEqual({ type: "exit", exitCode: 0 })
    expect(PtyOutputStreamEvent.parse({ type: "close", code: 1000, reason: "done" })).toEqual({
      type: "close",
      code: 1000,
      reason: "done",
    })
  })

  test("parses the canonical mailbox notification branch", () => {
    expect(
      MailboxChangeStreamEvent.parse({
        type: "mailbox.changed",
        sourceType: "task.failed",
        messageID: "message-1",
        taskID: "task-1",
        sequence: 17,
      }),
    ).toEqual({
      type: "mailbox.changed",
      sourceType: "task.failed",
      messageID: "message-1",
      taskID: "task-1",
      sequence: 17,
    })
  })

  test("keeps Work Ledger producer and actionable consumer acceptance on one schema", () => {
    const changed: WorkLedgerActionEvent = {
      type: "work-ledger.changed",
      sourceType: "task.updated",
      taskID: "task-1",
      sequence: 17,
    }
    const conversationChange: WorkLedgerActionEvent = {
      type: "work-ledger.changed",
      sourceType: "session.updated",
      sessionID: "session-chat",
      conversationExperience: "chat",
      titleChanged: true,
      sequence: 18,
    }
    const handoff: WorkLedgerActionEvent = {
      type: "work-ledger.mission-handoff",
      sourceType: "mission.handoff",
      projectID: "project-1",
      directory: "/repo",
      missionID: "mission-1",
      sessionID: "session-mission",
      callerSessionID: "session-caller",
      callerExperience: "chat",
      callerMessageID: "message-caller",
      sequence: 18,
    }
    const fileChange: WorkLedgerActionEvent = {
      type: "work-ledger.file-changed",
      sourceType: "file.edited",
      directory: "/repo",
      path: "notes/checklist.txt",
      resourceID: "persisted-resource-id",
      sequence: 0,
    }
    const watchedFileChange: WorkLedgerActionEvent = {
      type: "work-ledger.file-changed",
      sourceType: "file.watcher.updated",
      directory: "/repo",
      path: "notes/checklist.txt",
      sequence: 0,
    }
    const watchedMembership: WorkLedgerActionEvent = { ...watchedFileChange, membershipChanged: true }
    const conversationHandoff: WorkLedgerActionEvent = {
      type: "work-ledger.conversation-handoff",
      sourceType: "conversation.handoff",
      projectID: "project-1",
      directory: "/repo",
      sessionID: "session-work",
      experience: "work",
      callerSessionID: "session-caller",
      callerExperience: "chat",
      callerMessageID: "message-caller",
      sequence: 19,
    }
    for (const event of [changed, conversationChange, handoff, conversationHandoff, fileChange, watchedFileChange, watchedMembership]) {
      expect(WorkLedgerEvent.parse(event)).toEqual(event)
      expect(WorkLedgerActionEvent.parse(event)).toEqual(event)
    }
    expect(
      WorkLedgerEvent.parse({
        type: "work-ledger.heartbeat",
        sourceType: "work-ledger.heartbeat",
        sequence: 0,
      }),
    ).toEqual({ type: "work-ledger.heartbeat", sourceType: "work-ledger.heartbeat", sequence: 0 })
    expect(
      WorkLedgerEvent.parse({
        type: "mailbox.changed",
        sourceType: "task.completed",
        messageID: "message-1",
        taskID: "task-1",
        sequence: 20,
      }),
    ).toEqual({
      type: "mailbox.changed",
      sourceType: "task.completed",
      messageID: "message-1",
      taskID: "task-1",
      sequence: 20,
    })
  })
})

describe("canonical Work Ledger and Project Worktree response contracts", () => {
  test("parses Mission-owned and unowned Task Work Ledger hierarchy", () => {
    const task: WorkLedgerMissionTaskRow = {
      kind: "task",
      id: "tsk_1",
      title: "Task",
      description: "Description",
      directory: "/repo",
      created: 1,
      started: 1,
      updated: 2,
      pinned: false,
      activityStatus: "running",
      cancellationStatus: "none",
      priority: "normal",
      source: "operator",
      productPillar: "code",
      pendingInteractions: 0,
      missionID: "mission-1",
      missionSessionID: "ses_1",
    }
    const mission: WorkLedgerRow = {
      kind: "mission",
      id: "mission-1",
      missionID: "mission-1",
      sessionID: "ses_1",
      title: "Mission",
      directory: "/repo",
      created: 1,
      started: 1,
      updated: 2,
      pinned: true,
      interruptible: true,
      outcome: null,
      productPillar: "code",
      taskStats: { total: 1, running: 1, inactive: 0 },
      pendingInteractions: 0,
      tasks: [task],
    }
    const unownedTask: WorkLedgerRow = {
      ...task,
      id: "tsk_unowned",
      title: "Unowned Task",
      source: "operator",
      missionID: undefined,
      missionSessionID: undefined,
    }
    const value = {
      rows: [mission, unownedTask],
      nextCursor: { pinned: false, updated: 2, rowKey: "task:tsk_unowned" },
    }
    expect(WorkLedgerList.parse(value)).toEqual(value)
  })

  test("preserves last settlement time in active and archived Work Ledger snapshots", () => {
    const task: WorkLedgerRow = {
      kind: "task",
      id: "tsk_settled",
      title: "Settled task",
      description: "Latest settled execution",
      directory: "/repo",
      created: 1,
      started: 2,
      lastSettledAt: 3,
      updated: 4,
      pinned: false,
      activityStatus: "inactive",
      cancellationStatus: "none",
      priority: "normal",
      source: "operator",
      productPillar: "code",
      pendingInteractions: 0,
    }
    const current = { rows: [task], nextCursor: null }
    const archived = { rows: [{ ...task, archived: 5 }], nextCursor: null }
    expect(WorkLedgerList.parse(current)).toEqual(current)
    expect(WorkLedgerArchiveList.parse(archived)).toEqual(archived)
    const invalid = WorkLedgerArchiveList.safeParse({
      ...archived,
      rows: [{ ...task, archived: 5, lastSettledAt: "yesterday" }],
    })
    expect(invalid.error?.issues[0]).toMatchObject({
      code: "invalid_type",
      path: ["rows", 0, "lastSettledAt"],
    })
  })

  test("accepts the Task-and-Session-owned worktree list and deletion receipt", () => {
    const worktree = {
      name: "session-1",
      occurrenceID: "session-1-worktree-occurrence",
      branch: "opencorvus/s/session-1",
      directory: "/repo/.opencorvus/.r/tasks/tsk_1/sessions/ses_1/worktree",
      status: "managed" as const,
      removable: true,
    }
    expect(ProjectWorktreeList.parse([worktree])).toEqual([worktree])
    expect(ProjectWorktreeDeleteReceipt.parse({ ok: true, status: "removed" })).toEqual({
      ok: true,
      status: "removed",
    })
  })
})

describe("stream lifecycle evidence identity", () => {
  test("publishes one canonical browser event and request identity key", () => {
    expect(STREAM_INSTANCE_QUERY_KEY).toBe("opencorvus_stream_instance")
    expect(STREAM_LIFECYCLE_EVENT_NAME).toBe("opencorvus:stream-lifecycle")
    expect(STREAM_LIFECYCLE_PROTOCOL).toBe("opencorvus.stream-lifecycle.v1")
    expect(STREAM_SUPERSESSION_INITIATOR).toBe("superseded")
    expect(STREAM_FAILURE_PROVENANCE).toBe("transport")
  })
})

describe("conversation message display ownership", () => {
  test("projects goal-controller continuations as independent participants in every native channel", () => {
    for (const channel of ["main", "chat", "assistant", "mission", "orchestrator"]) {
      expect(
        conversationMessageDisplayStage({ role: "user", author: "goal-controller", channel, source: "continuous_goal" }),
      ).toBe("user")
    }
  })

  test("assigns delegated provider user prompts to the receiving agent channel", () => {
    const origin = { role: "user", author: "orchestrator", channel: "architect", source: "" }
    expect(isDelegatedContextMessage(origin)).toBe(true)
    expect(isCollapsedContextMessage(origin)).toBe(true)
    expect(isCompactionContextMessage(origin)).toBe(false)
    expect(conversationMessageDisplayStage(origin)).toBe("architect")
  })

  test("marks compaction handoff assistant messages as collapsed compaction context without altering stage ownership", () => {
    const origin = { role: "assistant", author: "compaction", channel: "orchestrator", source: "" }
    expect(isCompactionContextMessage(origin)).toBe(true)
    expect(isCollapsedContextMessage(origin)).toBe(true)
    expect(isDelegatedContextMessage(origin)).toBe(false)
    expect(conversationMessageDisplayStage(origin)).toBe("orchestrator")
    expect(isCompactionContextMessage({ role: "assistant", author: "orchestrator" })).toBe(false)
    expect(() => isCompactionContextMessage({ role: "assistant", author: " " })).toThrow(
      "conversation message origin is missing author",
    )
  })

  test("keeps main and explicit standalone human input user-owned", () => {
    expect(conversationMessageDisplayStage({ role: "user", author: "user", channel: "main", source: "" })).toBe("user")
    expect(
      conversationMessageDisplayStage({
        role: "user",
        author: "user",
        channel: "assistant",
        source: "right-sidebar-conversation",
      }),
    ).toBe("user")
    expect(
      conversationMessageDisplayStage({
        role: "user",
        author: "user",
        channel: "mission",
        source: "mission.operator",
      }),
    ).toBe("user")
  })

  test("projects real human input across receiving channels using its canonical author", () => {
    for (const channel of ["orchestrator", "architect", "mission", "assistant"]) {
      expect(conversationMessageDisplayStage({ role: "user", author: "user", channel, source: "" })).toBe("user")
    }
  })

  test("projects agent-authored input with operator provenance to its receiving channel", () => {
    const origin = { role: "user", author: "chat", channel: "mission", source: "mission.operator" }
    expect(isDelegatedContextMessage(origin)).toBe(true)
    expect(conversationMessageDisplayStage(origin)).toBe("mission")
    expect(conversationMessageDisplayStage({ role: "user", author: "orchestrator", channel: "main", source: "" })).toBe(
      "user",
    )
  })

  test("returns the author error before role/channel/main short circuits", () => {
    for (const role of ["user", "assistant"]) {
      for (const channel of ["main", "orchestrator"]) {
        const origin = { role, author: " ", channel, source: "" }
        expect(() => isDelegatedContextMessage(origin)).toThrow("conversation message origin is missing author")
        expect(() => conversationMessageDisplayStage(origin)).toThrow("conversation message origin is missing author")
      }
    }
  })

  test("rejects the retired hidden conversation channel", () => {
    expect(() =>
      conversationMessageDisplayStage({
        role: "assistant",
        author: "orchestrator",
        channel: "filtered",
        source: "legacy-hidden-message",
      }),
    ).toThrow("retired hidden channel")
  })

  test("rejects incomplete origin instead of guessing display ownership", () => {
    expect(() => conversationMessageDisplayStage({ role: "", author: "user", channel: "main", source: "" })).toThrow(
      "missing role",
    )
    expect(() => conversationMessageDisplayStage({ role: "user", author: "user", channel: "", source: "" })).toThrow(
      "missing channel",
    )
  })
})

describe("native command validation", () => {
  const persistedSettings: OverlayPersistedSettings = {
    serverUrl: "https://example.com",
    autoServer: false,
    password: "",
    username: "opencorvus",
    projectEditor: "vscode",
    initGit: true,
    sidebarCollapsed: false,
    workLedgerOrganization: "by-project",
    workLedgerSort: "updated",
    zoom: 1,
    theme: "light",
    locale: "en-US",
    desktopNotifications: true,
  }

  test("accepts an explicit empty username for a server without Basic Auth", () => {
    expect(isOverlayPersistedSettings({ ...persistedSettings, username: "" })).toBe(true)
  })

  test("persists the last selected model through the native settings contract", () => {
    const payload = JSON.parse(JSON.stringify({ ...persistedSettings, lastSelectedModel: "openai/gpt-5", lastSelectedVariant: "high" }))
    expect(isOverlayPersistedSettings(payload)).toBe(true)
    expect(isNativeCommand({ kind: "settings.save", payload, fields: ["serverUrl"] })).toBe(true)
    expect(isNativeCommand({ kind: "settings.save", payload, fields: ["lastSelectedModel", "lastSelectedVariant"] })).toBe(true)
    expect(payload.lastSelectedModel).toBe("openai/gpt-5")
    expect(payload.lastSelectedVariant).toBe("high")
  })

  test.each(["light", "dark", "system"] as const)(
    "persists the %s theme through the native settings contract",
    (theme) => {
      const payload = JSON.parse(JSON.stringify({ ...persistedSettings, theme }))
      expect(isOverlayPersistedSettings(payload)).toBe(true)
      expect(isNativeCommand({ kind: "settings.save", payload, fields: ["theme"] })).toBe(true)
      expect(payload.theme).toBe(theme)
    },
  )

  test("accepts every canonical native command payload", () => {
    const valid = [
      { kind: "expertSquadInstallHandoff.current" },
      { kind: "expertSquadInstallHandoff.acknowledge", raw: "opencorvus://expert-squad/install?id=review" },
      { kind: "open-url", url: "https://example.com" },
      {
        kind: "browserPreview.sync",
        surfaceID: "browser-tab-1",
        scopeKey: "right-dock-browser",
        mountGeneration: "mount-1",
        mountUrl: "https://example.com/",
        bounds: { x: 1, y: 2, width: 640, height: 480 },
      },
      {
        kind: "browserPreview.navigateUrl",
        surfaceID: "browser-tab-1",
        scopeKey: "right-dock-browser",
        url: "https://example.com/",
      },
      {
        kind: "browserPreview.selection.setEnabled",
        surfaceID: "browser-tab-1",
        scopeKey: "right-dock-browser",
        enabled: false,
        presentation: {
          labels: {
            page: "Page",
            target: "Target",
            source: "Source",
            color: "Color",
            font: "Font",
            placeholder: "Comment on this node",
            cancel: "Cancel",
            send: "Use in composer",
            label: "Comment",
            annotate: "Annotate node",
            contextHint: "Right-click to annotate node",
          },
          palette: {
            surface: "rgb(255, 255, 255)",
            surfaceInset: "rgb(244, 244, 245)",
            surfaceHover: "rgb(240, 240, 240)",
            text: "rgb(24, 27, 29)",
            textMuted: "rgb(89, 97, 100)",
            border: "rgba(32, 38, 40, 0.14)",
            accent: "rgb(9, 105, 218)",
            accentDim: "color-mix(in srgb, rgb(9, 105, 218) 7%, transparent)",
            accentRing: "color-mix(in srgb, rgb(9, 105, 218) 20%, transparent)",
            shadow: "0 12px 32px rgba(32, 38, 40, 0.1)",
          },
        },
      },
      { kind: "window.new" },
      { kind: "clipboard.readText" },
      { kind: "clipboard.writeText", text: "debug bundle" },
      { kind: "file.save", filename: "report.pdf", bytes: new Uint8Array([37, 80, 68, 70]) },
      { kind: "settings.save", payload: persistedSettings, fields: ["theme"] },
      { kind: "workspace.openProjectEditor", editor: "vscode", path: "D:/workspace" },
      { kind: "workspace.openProjectEditor", editor: "cursor", path: "D:/workspace/a.ts", line: 42 },
      { kind: "workspace.openProjectEditor", editor: "vscode", path: "D:/workspace/a.ts", line: 42, column: 7 },
    ] satisfies NativeCommand[]
    for (const command of valid) expect(isNativeCommand(command)).toBe(true)
  })

  test("surface identities and editor locations cover their exact host boundaries", () => {
    const surfaceID = "aZ-_:0".repeat(26) + "a123"
    expect(isNativeCommand({ kind: "browserPreview.destroy", mountGeneration: "mount-1", surfaceID })).toBe(true)
    const editor = { kind: "workspace.openProjectEditor", editor: "vscode", path: "D:/workspace/a.ts" }
    expect(isNativeCommand({ ...editor, line: 1, column: 4294967295 })).toBe(true)
    expect(isNativeCommand({ ...editor, line: 4294967295, column: 1 })).toBe(true)
    for (const invalid of [
      ...[0, -3, 12.5, "12", 4294967296].map((line) => ({ ...editor, line })),
      { ...editor, column: 7 }, { ...editor, line: 1, column: 4294967296 },
      ...["", " space", "tab/", "中", surfaceID + "x"].map((surfaceID) => ({ kind: "browserPreview.destroy", mountGeneration: "mount-1", surfaceID })),
    ]) {
      expect(() => parseNativeCommand(invalid, { notificationReplacementTag: false })).toThrow(new TypeError("Invalid native command payload"))
    }
  })

  test("native launch identity and public preview origins are validated", () => {
    const info = { port: 7878, url: "http://127.0.0.1:7878", pid: 45 }
    const ready = (occurrenceId?: string) => ManagedServerOutcomeSchema.safeParse({ kind: "ready", value: { ...info, occurrenceId } })
    expect(ready(" launch ").data).toEqual({ kind: "ready", value: { ...info, occurrenceId: "launch" } })
    for (const id of [undefined, "   "]) expect(ready(id).error?.issues[0]?.path).toEqual(["value", "occurrenceId"])
    const navigate = (url: string) => parseNativeCommand({
      kind: "browserPreview.navigateUrl", surfaceID: "tab", scopeKey: "project", url,
    }, { notificationReplacementTag: false })
    expect(navigate("http://localhost:8080/").kind).toBe("browserPreview.navigateUrl")
    for (const url of ["https://user:secret@example.org", "http://user@example.org", "https://:pwd@example.org"]) {
      expect(() => navigate(url)).toThrow(new TypeError("Invalid native command payload"))
    }
    for (const host of ["tauri.localhost", "a.tauri.localhost.", "ipc.localhost", "b.IPC.localhost"]) {
      expect(() => navigate("https://" + host)).toThrow(new TypeError("Invalid native command payload"))
    }
  })

  test("managed startup failures preserve minimal and structured database receipts", () => {
    const failure = {
      executionId: "launch-24", stage: "health" as const, detail: "Startup failed", recovery: { kind: "stopped" as const },
    }
    const databaseFailure = {
      ...failure,
      failureKind: "databaseMigrationBlocked" as const,
      errorCode: "SCHEMA_MIGRATION_REQUIRED",
      databasePath: "data/opencorvus.db",
      backupPath: "data/migration-backups/opencorvus.db.v20-to-v26.sqlite",
    }
    for (const value of [failure, databaseFailure]) {
      const outcome = { kind: "failed", value } as const
      expect(ManagedServerOutcomeSchema.parse(outcome)).toEqual(outcome)
    }
  })

  test("native result decoders validate managed lifecycle receipts and host-specific values", () => {
    const server = { port: 7878, url: "http://127.0.0.1:7878", occurrenceId: "launch-24", pid: 45, sidecarLogPath: "server.log" }
    const failure = {
      executionId: "launch-23", stage: "health" as const, detail: "Health deadline exceeded",
      logPath: "overlay-startup.log", recovery: { kind: "stopped" as const },
    }
    for (const kind of ["server.info", "server.restart"] as const) {
      for (const receipt of [{ kind: "ready", value: server }, { kind: "external" }, { kind: "failed", value: failure }] as const) {
        expect(decodeNativeResult(kind, receipt)).toEqual(receipt)
      }
      expect(() => decodeNativeResult(kind, { kind: "ready", value: { ...server, port: 65536 } })).toThrow()
    }
    expect(decodeNativeResult("window.new", true)).toBe(true)
    expect(decodeNativeResult("notification.permission", "denied")).toBe("denied")
    expect(decodeNativeResult("settings.save", persistedSettings)).toEqual(persistedSettings)
    expect(decodeNativeResult("browserPreview.selection.take", null)).toEqual({ kind: "waiting" })
    expect(decodeNativeResult("desktopUpdate.check", {
      currentVersion: "0.2.4", available: true, version: "0.2.5", notes: null, publicationDate: null, downloadedBytes: 0,
    })).toMatchObject({ version: "0.2.5", downloadedBytes: 0 })
    expect(() => decodeNativeResult("settings.save", true)).toThrow(TypeError)
    expect(() => decodeNativeResult("desktopUpdate.download", { currentVersion: "1", available: true }))
      .toThrow("version")
  })
})

describe("base64 codec (audit F4)", () => {
  test("Basic authentication uses UTF-8 for both components", () => {
    expect(encodeBasicAuthHeader("样例", "é🌏")).toBe("Basic 5qC35L6LOsOp8J+Mjw==")
  })

  test("round-trips empty Uint8Array", () => {
    const out = base64ToUint8(uint8ToBase64(new Uint8Array(0)))
    expect(out.length).toBe(0)
  })

  test("round-trips a 1 KiB sample byte-for-byte", () => {
    const input = new Uint8Array(1024)
    for (let i = 0; i < input.length; i++) input[i] = (i * 37 + 7) & 0xff
    const decoded = base64ToUint8(uint8ToBase64(input))
    expect(decoded.length).toBe(input.length)
    for (let i = 0; i < input.length; i++) expect(decoded[i]).toBe(input[i]!)
  })

  test("handles 1 MiB without 'too many arguments' / stack overflow", () => {
    const input = new Uint8Array(1024 * 1024)
    for (let i = 0; i < input.length; i++) input[i] = i & 0xff
    const encoded = uint8ToBase64(input)
    const decoded = base64ToUint8(encoded)
    expect(decoded.length).toBe(input.length)
    // Spot-check a handful of bytes (full equality on 1MB is slow).
    expect(decoded[0]).toBe(0)
    expect(decoded[255]).toBe(255)
    expect(decoded[input.length - 1]).toBe((input.length - 1) & 0xff)
  })

  test("malformed base64 throws a typed Error, not engine-specific InvalidCharacterError", () => {
    expect(() => base64ToUint8("definitely!!!not-base64@@@")).toThrow(/invalid base64/i)
  })
})

describe("route directory policy", () => {
  test("project routes require directory regardless of leading slash or query", () => {
    for (const path of [
      "tasks",
      "/task/abc/message",
      "/path",
      "/vcs",
      "/config/providers",
      "/config/proxy/test",
      "/config/prompt-profile",
      "/expert-squad/import-folder",
      "/expert-squad/validate-folder",
      "/expert-squad/import-file",
      "/expert-squad/export",
      "/expert-squad/multica/squads",
      "/expert-squad/multica/preview",
      "/expert-squad/multica/import",
      "/file/upload",
      "/project/current",
      "/session/session_123/conversation",
      "/mission/wake",
      "/task/abc/browser-preview?targetID=art_1",
    ]) {
      expect(routeRequiresProjectDirectory(path)).toBe(true)
    }
    expect(routeRequiresProjectDirectory("/project/current", "DELETE")).toBe(true)
    expect(routeRequiresProjectDirectory("/task/abc", "DELETE")).toBe(true)
    expect(routeRequiresProjectDirectory("/project/current", "PATCH")).toBe(true)
    expect(routeRequiresProjectDirectory("/task/abc/project-archive", "GET")).toBe(true)
    expect(routeRequiresProjectDirectory("/task/abc/browser-preview", "GET")).toBe(true)
    expect(routeRequiresProjectDirectory("/task/abc/conversation", "POST")).toBe(true)
  })

  test("scopes project-owned routes on globally-served routers to their own Project", () => {
    expect({
      taskPin: routeRequiresProjectDirectory("/work-ledger/item/task/tsk_1/pin", "PATCH"),
      missionPin: routeRequiresProjectDirectory("/work-ledger/item/mission/ses_1/pin", "PATCH"),
      chatPin: routeRequiresProjectDirectory("/work-ledger/item/chat/ses_1/pin", "PATCH"),
      spacePin: routeRequiresProjectDirectory("/space/artifacts/ia%3Ases_1%3Aart_1/pin", "PATCH"),
      directoryReference: routeRequiresProjectDirectory("/attachment/directory-reference", "POST"),
      attachmentUpload: routeRequiresProjectDirectory("/attachment", "POST"),
    }).toEqual({
      taskPin: true,
      missionPin: true,
      chatPin: true,
      spacePin: true,
      directoryReference: true,
      attachmentUpload: true,
    })
  })

  test("task record reads and mutations follow the method policy for every path identifier", () => {
    for (const taskID of ["tsk_1", "events"]) {
      expect({
        read: routeRequiresProjectDirectory(`/task/${taskID}`, "GET"),
        stream: routeRequiresProjectDirectory(`/task/${taskID}/events`, "GET"),
        remove: routeRequiresProjectDirectory(`/task/${taskID}`, "DELETE"),
      }).toEqual({ read: false, stream: false, remove: true })
    }
  })

  test("keeps every global member of those routers free of a Project directory", () => {
    expect({
      list: routeRequiresProjectDirectory("/work-ledger", "GET"),
      archive: routeRequiresProjectDirectory("/work-ledger/archive", "GET"),
      events: routeRequiresProjectDirectory("/work-ledger/events", "GET"),
      projectPin: routeRequiresProjectDirectory("/work-ledger/project/prj_1/pin", "PATCH"),
      spaceList: routeRequiresProjectDirectory("/space/artifacts", "GET"),
      spaceGet: routeRequiresProjectDirectory("/space/artifacts/ia%3Ases_1%3Aart_1", "GET"),
      attachmentRead: routeRequiresProjectDirectory("/attachment/prj_1/8f2c.png?variant=thumbnail", "GET"),
      mailboxList: routeRequiresProjectDirectory("/mailbox", "GET"),
      mailboxAcknowledge: routeRequiresProjectDirectory("/mailbox/msg_1", "PATCH"),
      mailboxDelete: routeRequiresProjectDirectory("/mailbox/msg_1", "DELETE"),
      webrootGet: routeRequiresProjectDirectory("/", "GET"),
      webrootHead: routeRequiresProjectDirectory("/", "HEAD"),
      webrootQuery: routeRequiresProjectDirectory("/?taskID=tsk_1", "GET"),
      webrootPost: routeRequiresProjectDirectory("/", "POST"),
    }).toEqual({
      list: false,
      archive: false,
      events: false,
      projectPin: false,
      spaceList: false,
      spaceGet: false,
      attachmentRead: false,
      mailboxList: false,
      mailboxAcknowledge: false,
      mailboxDelete: false,
      webrootGet: false,
      webrootHead: false,
      webrootQuery: false,
      webrootPost: true,
    })
  })
})

describe("conversation message part projection", () => {
  test("projects every rendered body part and canonical interactive artifact identity", () => {
    for (const type of [
      "text",
      "part-error",
      "reasoning",
      "tool",
      "patch",
      "file",
      "interactive-artifact",
      "interaction-question",
      "interaction-permission",
      "subtask",
    ]) {
      expect(isConversationDisplayMessagePartType(type)).toBe(true)
      expect(isConversationRenderableMessagePartType(type)).toBe(true)
    }

    expect(
      parseConversationInteractiveArtifactMessagePart({
        type: "interactive-artifact",
        artifactID: "artifact_demo",
      }),
    ).toEqual({
      type: "interactive-artifact",
      artifactID: "artifact_demo",
    })
    expect(() =>
      parseConversationInteractiveArtifactMessagePart({
        type: "interactive-artifact",
        artifactID: "",
      }),
    ).toThrow("artifactID is required")
    expect(() =>
      parseConversationInteractiveArtifactMessagePart({
        type: "interactive-artifact",
        artifactID: "artifact_unsafe",
        url: "https://example.com",
      }),
    ).toThrow("must not contain url")
    expect(() =>
      parseConversationInteractiveArtifactMessagePart({
        type: "interactive-artifact",
        artifactID: "artifact_unsafe",
        payload: { renderer: "document@1" },
      }),
    ).toThrow("must not contain payload")

    expect(isConversationRenderableMessagePartType("boundary")).toBe(true)
  })

  test("activity previews retain whole characters at each truncation width", () => {
    const base = { id: "part", messageID: "message", orderKey: "order" }
    for (const char of ["😀", "𠮷", "a"]) {
      const value = (limit: number) => "x".repeat(limit - 4) + char + "continued"
      const expected = (limit: number) => "x".repeat(limit - 4) + (char.length === 1 ? char : "") + "..."
      for (const [part, preview] of [
        [{ type: "text", text: value(360) }, { text: expected(360) }],
        [{ type: "tool", tool: value(120) }, { tool: expected(120) }],
        [{ type: "file", filename: value(180) }, { filename: expected(180) }],
        [{ type: "patch", files: [value(96)] }, { files: [expected(96)] }],
        [{ type: "part-error", title: value(160) }, { title: expected(160) }],
      ] as const) {
        const result = projectConversationAgentActivityPart({ ...base, ...part })
        expect(JSON.parse(JSON.stringify(result))).toMatchObject(preview)
      }
    }
  })

  test("agent activity retains canonical tool identity and bounded payloads", () => {
    expect(CONVERSATION_AGENT_ACTIVITY_LIMIT).toBe(24)
    const tool = projectConversationAgentActivityPart({
      id: "part_tool",
      messageID: "message_activity",
      orderKey: "v1:0000000000000102:0000000000000030:0000000000000000:part:part_tool",
      type: "tool",
      tool: "read_file",
      state: {
        status: "completed",
        input: { file_path: "/repo/src/App.tsx" },
        output: "x".repeat(4_000),
      },
    })
    expect(tool).toMatchObject({
      id: "part_tool",
      messageID: "message_activity",
      type: "tool",
      tool: "read_file",
      state: {
        status: "completed",
        input: { file_path: "/repo/src/App.tsx" },
      },
    })
    expect(JSON.stringify(tool).length).toBeLessThan(1_200)
  })

  test("validates structured Artifact Space subtitle metrics and canonical task resource locators", () => {
    const metrics = ArtifactSpaceSubtitleMetric.array().parse([
      { kind: "nodes", count: 12 },
      { kind: "edges", count: 18 },
    ])
    const sha = "a".repeat(64)
    const locator = ArtifactSpaceLocator.parse({
      kind: "task_resource",
      taskID: "tsk_demo",
      path: "reports/summary.pdf",
      mediaType: "application/pdf",
      locator: {
        source: "task_artifact_resource",
        ref: {
          snapshot: {
            schema_version: 2,
            project_id: "proj_demo",
            task_id: "tsk_demo",
            snapshot_id: "11111111-2222-4333-8444-555555555555",
            manifest_sha256: sha,
          },
          tree: "output",
          path: "reports/summary.pdf",
          media_type: "application/pdf",
          bytes: 4096,
          sha256: sha,
        },
      },
    })
    const item = ArtifactSpaceItem.parse({
      id: "as_demo",
      projectID: "proj_demo",
      directory: "/workspace/demo",
      projectName: "demo",
      ownerKind: "task",
      ownerID: "tsk_demo",
      ownerTitle: "Demo Task",
      sessionID: "ses_demo",
      taskID: "tsk_demo",
      messageID: null,
      sourceKind: "task_resource",
      category: "document",
      rendererOrMime: "application/pdf",
      title: "summary.pdf",
      subtitle: null,
      subtitleMetrics: metrics,
      byteSize: 4096,
      coverUrl: null,
      sourceDownload: null,
      locator,
      pinned: false,
      pinnedAt: null,
      archived: null,
      isForkCopy: false,
      timeCreated: 100,
      timeUpdated: 200,
    })
    expect(item.subtitleMetrics).toEqual(metrics)
    const rejected = ArtifactSpaceLocator.safeParse({
      kind: "task_resource",
      taskID: "tsk_demo",
      path: "reports/summary.pdf",
      mediaType: "application/pdf",
      locator: { source: "task_artifact_resource", ref: { path: "reports/summary.pdf" } },
    })
    expect(rejected.success).toBe(false)
    if (!rejected.success) {
      expect(rejected.error.issues.map((issue) => issue.path.join("."))).toContain("locator.ref.snapshot")
    }
  })

})
