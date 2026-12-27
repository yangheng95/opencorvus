import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { setLocale, t } from "../src/utils/i18n"
import { ApiError, captureApiAuthority } from "../src/services/api"
import { applyEvent, resetWriter } from "../src/services/tree-writer"
import { cardTreeStore } from "../src/store/card-tree"
import { boardStore, setBoardStore } from "../src/store/board"
import {
  applyLiveConversationAgentSessionStatus,
  conversationAgentRecordsForSource,
  resetConversationAgentView,
} from "../src/store/conversation-agents"
import {
  nonEditableReplaceTargetPath,
  prepareReplacePreviewWithEditableFilter,
  replacementPreviewFeedback,
} from "../src/components/WorkspaceSearchPanel.preview"
import {
  buildComposerSlashOptions,
  localizedSlashCommandDescription,
} from "../src/services/composer-command"
import {
  formatSessionRewindPreviewMessage,
  isRewindPreviewStaleError,
  resolveSessionTurnRewindTarget,
} from "../src/services/rewind"
import { setTurnForkEnabled } from "../src/services/session-fork"
import { setSettingsStore } from "../src/store/settings"
import type { WorkspaceReplacePlan } from "../src/services/workspace-search"
import { testSessionOrderKey } from "./fixtures/timeline-order"

const previousRaf = globalThis.requestAnimationFrame
const previousCaf = globalThis.cancelAnimationFrame

beforeAll(() => {
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    cb(0)
    return 1
  }) as typeof requestAnimationFrame
  globalThis.cancelAnimationFrame = (() => undefined) as typeof cancelAnimationFrame
})

afterAll(() => {
  if (previousRaf) globalThis.requestAnimationFrame = previousRaf
  else delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame
  if (previousCaf) globalThis.cancelAnimationFrame = previousCaf
  else delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame
})

afterEach(async () => {
  resetWriter({ cause: "slices-ae-af-test-cleanup" })
  resetConversationAgentView()
  setTurnForkEnabled(false)
  setBoardStore({ selectedSource: null, board: null })
  await setLocale("en-US")
})

describe("Slices AE-AF Overlay pure-logic coherence contracts", () => {
  test("AF-01: steered prior occurrence settles cleanly to idle/completed while newer occurrence stays active", () => {
    const sessionID = "ses_af01_steer"
    const source = { kind: "session" as const, id: sessionID }
    const key = `session:${sessionID}`
    setBoardStore({
      selectedSource: { kind: "session", id: sessionID, sessionKind: "conversation", directory: "D:/workspace/af01" },
      board: {
        kind: "session",
        sessionID,
        status: "active",
      } as unknown as typeof boardStore.board,
    })

    const emitLifecycle = (id: string, createdAt: number, emittedAt: number, status: Record<string, unknown>) => {
      const event = {
        type: "agent.execution.lifecycle",
        orderKey: testSessionOrderKey(id, createdAt),
        emittedAt,
        properties: {
          sessionID,
          inputMessageID: id,
          status,
          channel: "work",
          agentID: "work",
          resolvedRole: "work",
        },
      }
      const applied = applyEvent(event)
      if (applied !== false) {
        applyLiveConversationAgentSessionStatus(key, event)
      }
      return applied
    }

    // Turn A starts streaming, then steered Turn B becomes active before Turn A emits idle
    expect(emitLifecycle("msg_a", 1000, 1010, { type: "streaming" })).not.toBe(false)
    expect(emitLifecycle("msg_b", 2000, 2010, { type: "streaming" })).not.toBe(false)

    // Turn A settles to idle while Turn B is actively streaming
    expect(emitLifecycle("msg_a", 1000, 2050, { type: "idle" })).not.toBe(false)
    expect(conversationAgentRecordsForSource(source).map((row) => [row.id, row.status, row.lastObservedAt])).toEqual([
      ["msg_a", "idle", 2050],
      ["msg_b", "running", 2010],
    ])
    expect(cardTreeStore.order.map((id) => cardTreeStore.cards[id]!.status)).toEqual(["idle", "running"])
    expect(boardStore.board?.kind === "session" ? boardStore.board.status : undefined).toBe("active")

    // Re-activating retired Turn A as streaming must be rejected
    expect(emitLifecycle("msg_a", 1000, 2060, { type: "streaming" })).toBe(false)
    expect(conversationAgentRecordsForSource(source).find((row) => row.id === "msg_a")?.status).toBe("idle")

    // Turn B settles to idle and updates board status to idle
    expect(emitLifecycle("msg_b", 2000, 3000, { type: "idle" })).not.toBe(false)
    expect(conversationAgentRecordsForSource(source).map((row) => [row.id, row.status])).toEqual([
      ["msg_a", "idle"],
      ["msg_b", "idle"],
    ])
    expect(boardStore.board?.kind === "session" ? boardStore.board.status : undefined).toBe("idle")
  })

  test("AF-02: replacement preview skips non-editable file and prepares plan for editable files with dedicated warning", async () => {
    const authority = captureApiAuthority()
    const directory = "D:/workspace/demo"
    const svgError = new ApiError(400, "file/replace-plan", {
      name: "FileInvalidPathError",
      data: { path: "icon.svg", message: "Replacement requires an editable text file" },
    })
    expect(nonEditableReplaceTargetPath(svgError)).toBe("icon.svg")

    const calledWith: string[][] = []
    const stubPlanner = async (
      input: Parameters<typeof prepareReplacePreviewWithEditableFilter>[0],
    ): Promise<WorkspaceReplacePlan> => {
      calledWith.push(input.targets.map((target) => target.path))
      if (input.targets.some((target) => target.path === "icon.svg")) {
        throw svgError
      }
      return {
        directory: input.directory,
        selectionEpoch: input.selectionEpoch,
        authority: input.authority,
        pattern: input.pattern,
        replacement: input.replacement,
        caseSensitive: input.caseSensitive,
        regex: input.regex,
        wholeWord: input.wholeWord,
        preserveCase: input.preserveCase,
        files: input.targets.map((target) => ({
          path: target.path,
          expectedRevision: "a".repeat(64),
          expectedEntryIdentity: `id:${target.path}`,
          excludedLines: [],
          changes: [{ lineNumber: 1, startByte: 0, endByte: 5, text: "Alpha", replacement: "Gamma" }],
          replacementCount: 1,
          nextContent: "Gamma",
        })),
        totalReplacements: input.targets.length,
      }
    }

    const result = await prepareReplacePreviewWithEditableFilter(
      {
        directory,
        selectionEpoch: 1,
        authority,
        pattern: "Alpha",
        replacement: "Gamma",
        caseSensitive: true,
        regex: false,
        targets: [
          { path: "icon.svg", matches: [{ path: "icon.svg", lineNumber: 1, lineText: "Alpha", firstColumn: 1, submatches: [] }] },
          { path: "notes.md", matches: [{ path: "notes.md", lineNumber: 1, lineText: "Alpha", firstColumn: 1, submatches: [] }] },
          { path: "sample.ts", matches: [{ path: "sample.ts", lineNumber: 1, lineText: "Alpha", firstColumn: 1, submatches: [] }] },
        ],
      },
      () => true,
      undefined,
      stubPlanner,
    )

    expect(calledWith).toEqual([
      ["icon.svg", "notes.md", "sample.ts"],
      ["notes.md", "sample.ts"],
    ])
    expect(result.plan?.files.map((file) => file.path)).toEqual(["notes.md", "sample.ts"])
    expect(result.issue?.kind).toBe("skipped_non_editable")

    await setLocale("zh-CN")
    const zhWarning = replacementPreviewFeedback(result.issue!, t)
    expect(zhWarning.tone).toBe("warning")
    expect(zhWarning.message).toContain("icon.svg")
    expect(zhWarning.message).toContain("不可编辑")

    const zhGenericError = replacementPreviewFeedback({ kind: "preview_failed", error: new Error("timeout") }, t)
    expect(zhGenericError.tone).toBe("error")
    expect(zhGenericError.message).toBe("无法生成替换预览。")
  })

  test("AF-05: built-in /init and /review descriptions localize by active UI locale while custom and MCP descriptions stay literal", async () => {
    const options = buildComposerSlashOptions({
      local: [],
      server: [
        { name: "init", builtin: true, description: "create/update AGENTS.md", hints: [] },
        { name: "review", builtin: true, description: "review changes [commit|branch|pr], defaults to uncommitted", hints: [] },
        { name: "af-plan", description: "Plan the next release", hints: [] },
        { name: "astra:af_report", description: "Local observation report", hints: ["$1"], arguments: [{ name: "city" }] },
      ],
    })

    await setLocale("zh-CN")
    expect(localizedSlashCommandDescription(options[0]!)).toBe("创建或更新 AGENTS.md")
    expect(localizedSlashCommandDescription(options[1]!)).toBe("审阅变更 [commit|branch|pr]，默认审阅未提交改动")
    expect(localizedSlashCommandDescription(options[2]!)).toBe("Plan the next release")
    expect(localizedSlashCommandDescription(options[3]!)).toBe("Local observation report")

    await setLocale("en-US")
    expect(localizedSlashCommandDescription(options[0]!)).toBe("Create or update AGENTS.md")
    expect(localizedSlashCommandDescription(options[1]!)).toBe("Review changes [commit|branch|pr], defaults to uncommitted")
  })

  test("AF-06: session checkpoint rewind target resolution, localized preview formatting, and stale-token classification", async () => {
    setSettingsStore("directory", "D:/workspace/rewind-demo")
    setTurnForkEnabled(true)
    setBoardStore({
      selectedSource: {
        kind: "session",
        id: "ses_rewind_1",
        sessionKind: "conversation",
        directory: "D:/workspace/rewind-demo",
      },
    })

    const target = resolveSessionTurnRewindTarget(
      {
        id: "work:session:ses_rewind_1:message:msg_asst_1",
        kind: "agent",
        role: "assistant",
        stage: "work",
        sessionID: "ses_rewind_1",
        messageID: "msg_asst_1",
        status: "completed",
        orderKey: testSessionOrderKey("msg_asst_1", 1000),
        time: 1000,
        parts: [{ id: "prt_1", type: "text", text: "done", messageID: "msg_asst_1" }],
        childIDs: [],
      } as unknown as Parameters<typeof resolveSessionTurnRewindTarget>[0],
      false,
    )
    expect(target).toEqual({
      sessionID: "ses_rewind_1",
      targetMessageID: "msg_asst_1",
      directory: "D:/workspace/rewind-demo",
    })

    await setLocale("zh-CN")
    const zhMessage = formatSessionRewindPreviewMessage({
      messagesAfterTarget: 3,
      patchCount: 1,
      checkpointCount: 1,
      affectedFiles: ["rewind.md"],
    })
    expect(zhMessage).toContain("rewind.md")
    expect(zhMessage).toContain("3")

    const stale = new ApiError(409, "session/ses_rewind_1/rewind", {
      name: "RewindPreviewStaleError",
      data: { message: "Preview changed" },
    })
    expect(isRewindPreviewStaleError(stale)).toBe(true)
  })
})
