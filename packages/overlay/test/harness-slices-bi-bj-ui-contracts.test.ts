import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { setLocale } from "../src/utils/i18n"
import {
  FileMutationUnconfirmedError,
  reconcileDeleteReceiptFromStat,
  reconcileMoveReceiptFromStat,
  type FileNode,
} from "../src/services/file-workbench"
import { fileErrorSummary } from "../src/components/FileExplorerPanel.error-summary"
import { resolveBrowserPreviewViewport } from "../src/components/BrowserPreviewPanel.controls"
import { classifyAutomationProviderLoad } from "../src/components/settings/scheduled-automations/model"
import { createArtifactTimelinePresentation } from "../src/services/artifact-timeline"
import { boardStore, setBoardStore } from "../src/store/board"
import { cardTreeStore } from "../src/store/card-tree"
import {
  applyEvent,
  hydrateConversationView,
  ingestPersistedConversationMessage,
  resetWriter,
} from "../src/services/tree-writer"
import { resolveTurnForkBoundary, setTurnForkEnabled } from "../src/services/session-fork"
import { collectCardAnswerText } from "../src/utils/card-tree"

beforeAll(async () => {
  if (typeof globalThis.requestAnimationFrame !== "function") {
    ;(globalThis as { requestAnimationFrame?: (cb: FrameRequestCallback) => number }).requestAnimationFrame = (cb) => {
      cb(0)
      return 0
    }
  }
  await setLocale("en-US")
})

afterEach(async () => {
  resetWriter({ cause: "slices-bi-bj-cleanup" })
  setTurnForkEnabled(false)
  setBoardStore("selectedSource", null)
  await setLocale("en-US")
})

function sampleNode(overrides: Partial<FileNode> & Pick<FileNode, "name" | "path" | "entryIdentity">): FileNode {
  return {
    absolute: `C:/repo/${overrides.path}`,
    type: "file",
    entryKind: "file",
    ignored: false,
    ...overrides,
  }
}

function msgOrderKey(time: number, id: string): string {
  return `v1:${String(time).padStart(16, "0")}:0000000000000030:0000000000000000:message:${id}`
}

function partOrderKey(time: number, id: string): string {
  return `v1:${String(time).padStart(16, "0")}:0000000000000031:0000000000000000:part:${id}`
}

function sessionOrderKey(time: number, id: string): string {
  return `v1:${String(time).padStart(16, "0")}:0000000000000010:0000000000000000:session:${id}`
}

function userPromptMessage(sessionID: string, id: string, time: number, partID: string, text: string) {
  return {
    info: {
      id,
      sessionID,
      role: "user" as const,
      model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
      author: "user",
      agent: "work",
      channel: "work",
      resolvedRole: "user",
      agentID: "work",
      sessionAgentID: "work",
      originSource: "right-sidebar-conversation",
      time: { created: time },
      orderKey: msgOrderKey(time, id),
    },
    parts: [
      {
        id: partID,
        sessionID,
        messageID: id,
        orderKey: partOrderKey(time + 1, partID),
        type: "text" as const,
        text,
      },
    ],
  }
}

describe("Slices BI-BJ pure-logic UI contracts (BJ-01..BJ-05)", () => {
  test("BJ-01: reconcileMoveReceiptFromStat and reconcileDeleteReceiptFromStat confirm physical-identity outcomes and FileMutationUnconfirmedError renders honest bilingual copy", async () => {
    const movedNode = sampleNode({
      name: "复核BJ.txt",
      path: "docs/中文目录/复核BJ.txt",
      entryIdentity: "win:file:0x101",
    })
    const reconciledMove = reconcileMoveReceiptFromStat({
      source: {
        path: "docs/中文目录/测试BJ.txt",
        expectedEntryIdentity: "win:file:0x101",
        expectedEntryKind: "file",
      },
      newPath: "docs/中文目录/复核BJ.txt",
      directory: "C:\\repo",
      entries: [movedNode],
    })
    expect(reconciledMove).toEqual({
      previousPath: "docs/中文目录/测试BJ.txt",
      path: "docs/中文目录/复核BJ.txt",
      node: movedNode,
    })

    // Windows case-only rename confirms when destination case matches and physical identity matches.
    const casedNode = sampleNode({
      name: "Notes.TXT",
      path: "docs/Notes.TXT",
      entryIdentity: "win:file:0x202",
    })
    const reconciledCaseRename = reconcileMoveReceiptFromStat({
      source: {
        path: "docs/notes.txt",
        expectedEntryIdentity: "win:file:0x202",
        expectedEntryKind: "file",
      },
      newPath: "docs/Notes.TXT",
      directory: "C:\\repo",
      entries: [casedNode],
    })
    expect(reconciledCaseRename).toEqual({
      previousPath: "docs/notes.txt",
      path: "docs/Notes.TXT",
      node: casedNode,
    })

    // Delete confirms when original physical entry is absent from stat.
    expect(
      reconcileDeleteReceiptFromStat({
        source: {
          path: "docs/old.txt",
          expectedEntryIdentity: "win:file:0x303",
          expectedEntryKind: "file",
        },
        directory: "C:\\repo",
        entries: [],
      }),
    ).toEqual({ path: "docs/old.txt" })

    // Unconfirmed create with observed disk entry produces honest bilingual warning summaries.
    const createObservedErr = new FileMutationUnconfirmedError(
      "create",
      new DOMException("The operation timed out.", "TimeoutError"),
      undefined,
      "docs/中文目录/测试BJ.txt",
    )
    await setLocale("en-US")
    expect(fileErrorSummary(createObservedErr, "create-file")).toContain("could not be confirmed")
    expect(fileErrorSummary(createObservedErr, "create-file")).toContain("测试BJ.txt")

    await setLocale("zh-CN")
    expect(fileErrorSummary(createObservedErr, "create-file")).toContain("未能确认")
    expect(fileErrorSummary(createObservedErr, "create-file")).toContain("测试BJ.txt")
  })

  test("BJ-02: resolveBrowserPreviewViewport tracks live measured stage dimensions in Fit mode and honors constrained presets", () => {
    expect(resolveBrowserPreviewViewport({ widthPx: null, heightPx: null }, { width: 396, height: 549 })).toEqual({
      width: 396,
      height: 549,
    })
    expect(resolveBrowserPreviewViewport({ widthPx: null, heightPx: null }, { width: 648, height: 608 })).toEqual({
      width: 648,
      height: 608,
    })
    expect(resolveBrowserPreviewViewport({ widthPx: 768, heightPx: 1024 }, { width: 648, height: 608 })).toEqual({
      width: 768,
      height: 1024,
    })
    expect(resolveBrowserPreviewViewport({ widthPx: null, heightPx: null }, undefined)).toEqual({
      width: 1280,
      height: 800,
    })
  })

  test("BJ-03: classifyAutomationProviderLoad separates per-provider warnings from catalog-wide failures", () => {
    const partial = classifyAutomationProviderLoad({
      ok: true,
      issues: [
        { resource: "provider", phase: "auth", providerID: "hexin", message: "hexin token missing" },
        { resource: "provider", phase: "auth", providerID: "gitlab", message: "gitlab oauth expired" },
      ],
    })
    expect(partial).toEqual({
      messageKey: "automations.error.provider_partial_warning_named",
      messageParams: { providers: "gitlab, hexin" },
      details: "hexin token missing\n\ngitlab oauth expired",
      tone: "warning",
    })

    const unnamedPartial = classifyAutomationProviderLoad({
      ok: true,
      issues: [{ resource: "provider", phase: "models", message: "provider discovery degraded" }],
    })
    expect(unnamedPartial).toEqual({
      messageKey: "automations.error.provider_partial_warning",
      details: "provider discovery degraded",
      tone: "warning",
    })

    const catalogFailure = classifyAutomationProviderLoad({
      ok: true,
      issues: [
        { resource: "catalog", message: "GET /provider returned 503" },
        { resource: "provider", phase: "auth", providerID: "gitlab", message: "gitlab oauth expired" },
      ],
    })
    expect(catalogFailure).toEqual({
      messageKey: "automations.error.provider_setup_failed",
      details: "GET /provider returned 503\n\ngitlab oauth expired",
    })

    const thrown = classifyAutomationProviderLoad({
      ok: false,
      cause: new Error("network disconnected"),
    })
    expect(thrown?.messageKey).toBe("automations.error.provider_setup_failed")
    expect(thrown?.tone).toBeUndefined()
    expect(classifyAutomationProviderLoad({ ok: true, issues: [] })).toBeNull()
  })

  test("BJ-04: createArtifactTimelinePresentation produces Chinese date ordering for zh-CN and English templates for en-US", () => {
    const zh = createArtifactTimelinePresentation("zh-CN")
    const sample = zh.moment("2026-01-01T08:00:00+08:00")
    expect(sample.format(zh.format.minorLabels.weekday)).toBe("1月1日 周四")
    expect(sample.format(zh.format.majorLabels.weekday)).toBe("2026年1月")
    expect(sample.format(zh.format.minorLabels.day)).toBe("1日")
    expect(sample.format(zh.format.minorLabels.month)).toBe("1月")
    expect(sample.format(zh.format.majorLabels.month)).toBe("2026年")

    const en = createArtifactTimelinePresentation("en-US")
    const enSample = en.moment("2026-01-01T08:00:00Z")
    expect(enSample.format(en.format.minorLabels.weekday)).toBe("Thu 1")
    expect(enSample.format(en.format.majorLabels.weekday)).toBe("January 2026")
  })

  test("BJ-05: consecutive user prompts after a stop-before-assistant keep separate cards, timestamps, aborted status, and independent fork drafts", () => {
    const sessionID = "ses_bj05_separate_users"
    const user1ID = "msg_bj05_user_1"
    const user2ID = "msg_bj05_user_2"
    const asst2ID = "msg_bj05_asst_2"
    const prompt1 = "Without tools or files, write 300 garden observations."
    const prompt2 = "Please write 350 garden observations in English."

    const user1 = userPromptMessage(sessionID, user1ID, 1_798_381_391_068, "prt_bj05_u1", prompt1)
    const user2 = userPromptMessage(sessionID, user2ID, 1_798_381_442_247, "prt_bj05_u2", prompt2)
    const abortedAsst2 = {
      info: {
        id: asst2ID,
        sessionID,
        parentID: user2ID,
        acceptedInputMessageIDs: [user2ID],
        role: "assistant" as const,
        cost: 0,
        path: { cwd: "/repo", root: "/repo" },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        author: "work",
        agent: "work",
        channel: "work",
        resolvedRole: "work",
        agentID: "work",
        sessionAgentID: "work",
        originSource: "",
        modelID: "deepseek-v4-flash",
        providerID: "deepseek",
        finish: "error",
        error: { name: "MessageAbortedError" as const, data: { message: "session aborted" } },
        time: { created: 1_798_381_444_673, completed: 1_798_381_559_503 },
        orderKey: msgOrderKey(1_798_381_444_673, asst2ID),
      },
      parts: [],
    }

    // 1. Persisted hydration path (reloading a forked session where turn 1 aborted before assistant persisted).
    hydrateConversationView(
      {
        topLevelSessionIDs: [sessionID],
        topLevelExecutionIDs: [user1ID, user2ID],
        sessions: [
          {
            sessionID,
            agentID: "work",
            orderKey: user1.info.orderKey,
            stage: "work",
            messageIDs: [user1ID],
            firstMessageTime: user1.info.time.created,
            lastMessageTime: user1.info.time.created,
            firstObservedAt: user1.info.time.created,
            lastObservedAt: user1.info.time.created + 5_000,
            status: "skipped",
            activity: [],
            todos: [],
            todoUpdatedAt: 0,
            placement: "top_level",
            lastDisplayMessageID: user1ID,
            executionID: user1ID,
            inputMessageID: user1ID,
            errorReason: "session aborted",
          },
          {
            sessionID,
            agentID: "work",
            orderKey: user2.info.orderKey,
            stage: "work",
            messageIDs: [user2ID, asst2ID],
            firstMessageTime: user2.info.time.created,
            lastMessageTime: abortedAsst2.info.time.created,
            firstObservedAt: user2.info.time.created,
            lastObservedAt: abortedAsst2.info.time.completed,
            status: "skipped",
            activity: [],
            todos: [],
            todoUpdatedAt: 0,
            placement: "top_level",
            lastDisplayMessageID: asst2ID,
            executionID: user2ID,
            inputMessageID: user2ID,
            errorReason: "session aborted",
          },
        ],
        messages: [
          {
            messageID: user1ID,
            inputMessageID: user1ID,
            orderKey: user1.info.orderKey,
            sessionID,
            sessionAgentID: "work",
            agentID: "work",
            stage: "user",
            time: user1.info.time.created,
            placement: "top_level",
          },
          {
            messageID: user2ID,
            inputMessageID: user2ID,
            orderKey: user2.info.orderKey,
            sessionID,
            sessionAgentID: "work",
            agentID: "work",
            stage: "user",
            time: user2.info.time.created,
            placement: "top_level",
          },
          {
            messageID: asst2ID,
            inputMessageID: user2ID,
            orderKey: abortedAsst2.info.orderKey,
            sessionID,
            sessionAgentID: "work",
            agentID: "work",
            stage: "work",
            time: abortedAsst2.info.time.created,
            placement: "top_level",
          },
        ],
      },
      [user1, user2, abortedAsst2],
    )

    const user1CardID = `user:session:${sessionID}:message:${user1ID}`
    const user2CardID = `user:session:${sessionID}:message:${user2ID}`
    const asst2CardID = `work:session:${sessionID}:message:${asst2ID}`
    expect(cardTreeStore.order).toEqual([user1CardID, user2CardID, asst2CardID])
    expect(cardTreeStore.cards[user1CardID]?.time).toBe(user1.info.time.created)
    expect(cardTreeStore.cards[user2CardID]?.time).toBe(user2.info.time.created)

    setTurnForkEnabled(true)
    setBoardStore("selectedSource", { kind: "session", id: sessionID, sessionKind: "conversation" } as typeof boardStore.selectedSource)

    const user1Node = cardTreeStore.cards[user1CardID]!
    const user2Node = cardTreeStore.cards[user2CardID]!
    const fork1 = resolveTurnForkBoundary(user1Node, true, collectCardAnswerText(user1Node))
    const fork2 = resolveTurnForkBoundary(user2Node, true, collectCardAnswerText(user2Node))
    expect(fork1).toEqual({
      mode: "before_message",
      sessionID,
      messageID: user1ID,
      initialDraft: prompt1,
    })
    expect(fork2).toEqual({
      mode: "before_message",
      sessionID,
      messageID: user2ID,
      initialDraft: prompt2,
    })

    // 2. Live event path where turn 1 aborts via agent.execution.lifecycle before any assistant message exists.
    resetWriter({ cause: "bj05-live" })
    ingestPersistedConversationMessage(user1)
    applyEvent({
      type: "agent.execution.lifecycle",
      orderKey: sessionOrderKey(user1.info.time.created + 1_200, user1ID),
      emittedAt: user1.info.time.created + 1_200,
      properties: {
        sessionID,
        inputMessageID: user1ID,
        status: { type: "terminal", reason: "aborted", error: "Operator stopped turn 1" },
        agentID: "work",
        sessionAgentID: "work",
        channel: "work",
        resolvedRole: "work",
      },
    })
    ingestPersistedConversationMessage(user2)

    const turn1AbortOccurrenceID = `work:session:${sessionID}:occurrence:${user1ID}`
    expect(cardTreeStore.order).toEqual([user1CardID, turn1AbortOccurrenceID, user2CardID])
    expect(cardTreeStore.cards[turn1AbortOccurrenceID]).toMatchObject({
      terminalReason: "aborted",
      errorReason: "Operator stopped turn 1",
    })
    expect(cardTreeStore.cards[user1CardID]?.messageID).toBe(user1ID)
    expect(cardTreeStore.cards[user2CardID]?.messageID).toBe(user2ID)
  })
})
