import { describe, expect, test } from "bun:test"
import { resolveTerminalChatQuote, shouldTerminateTerminalOnRetire } from "../src/utils/terminal-quote"
import { resolveChangesPanelBodyState } from "../src/utils/changes-panel-state"
import { buildRejectInteractionPayload } from "../src/services/interaction-reply"
import { resolveRsiUserActionKey } from "../src/services/rsi-gateway-conversation"
import { resolveArtifactSpaceEmptyState } from "../src/services/artifact-space"
import { isMachineTaskSettlementBody, mailboxPresentation } from "../src/utils/mailbox-presentation"

describe("Slices S-T Overlay pure logic contracts", () => {
  test("T-01: primary terminal tabs detach without terminating remote PTY while ephemeral split panes terminate on retire", () => {
    expect(shouldTerminateTerminalOnRetire(true)).toBe(false)
    expect(shouldTerminateTerminalOnRetire(false)).toBe(true)
  })

  test("T-02 (R-01): ChangesPanel body state isolates load errors from clean-tree empty rendering", () => {
    expect(
      resolveChangesPanelBodyState({ loading: false, hasError: true, hasPrerequisite: false, groupCount: 0 }),
    ).toBe("error_empty")
    expect(
      resolveChangesPanelBodyState({ loading: false, hasError: true, hasPrerequisite: true, groupCount: 0 }),
    ).toBe("prerequisite")
    expect(
      resolveChangesPanelBodyState({ loading: true, hasError: false, hasPrerequisite: false, groupCount: 0 }),
    ).toBe("loading_empty")
    expect(
      resolveChangesPanelBodyState({ loading: false, hasError: false, hasPrerequisite: false, groupCount: 0 }),
    ).toBe("ready")
    expect(
      resolveChangesPanelBodyState({ loading: false, hasError: true, hasPrerequisite: false, groupCount: 2 }),
    ).toBe("ready")
  })

  test("T-03 (R-06): rejectInteraction payload forwards trimmed optional rejection note and keeps blank rejection minimal", () => {
    expect(buildRejectInteractionPayload("permission", false, "  Use the existing file instead  ")).toEqual({
      decision: "deny",
      message: "Use the existing file instead",
    })
    expect(buildRejectInteractionPayload("permission", false, "   ")).toEqual({
      decision: "deny",
    })
    expect(buildRejectInteractionPayload("interaction", false, "Try read-only first")).toEqual({
      autoReply: false,
      message: "Try read-only first",
    })
    expect(buildRejectInteractionPayload("interaction", true, "")).toEqual({
      autoReply: true,
    })
  })

  test("T-04: terminal exit-banner recent quote ignores selection while toolbar auto quote prefers explicit selection", () => {
    expect(
      resolveTerminalChatQuote({
        mode: "recent",
        selection: "ORCHID",
        recentOutput: "PS> Write-Output 'FIRST-ORCHID-LAST'\nFIRST-ORCHID-LAST",
      }),
    ).toEqual({
      text: "PS> Write-Output 'FIRST-ORCHID-LAST'\nFIRST-ORCHID-LAST",
      fromSelection: false,
    })

    expect(
      resolveTerminalChatQuote({
        mode: "auto",
        selection: "ORCHID",
        recentOutput: "PS> Write-Output 'FIRST-ORCHID-LAST'\nFIRST-ORCHID-LAST",
      }),
    ).toEqual({
      text: "ORCHID",
      fromSelection: true,
    })

    expect(
      resolveTerminalChatQuote({
        mode: "auto",
        selection: "   ",
        recentOutput: "line 1\nline 2",
      }),
    ).toEqual({
      text: "line 1\nline 2",
      fromSelection: false,
    })
  })

  test("T-05: gateway resolves request and mode action keys", () => {
    const curateKey = resolveRsiUserActionKey(undefined, "curate")
    expect(curateKey).toBe("rsi.chat.mode.curate")
    expect(resolveRsiUserActionKey("approve", "curate")).toBe("rsi.chat.request.approve")
    expect(resolveRsiUserActionKey("reject", "evolve")).toBe("rsi.chat.request.reject")
    expect(resolveRsiUserActionKey(undefined, "evolve")).toBe("rsi.chat.request.start")
  })

  test("T-06: Artifact Space recovery actions follow the query scope", () => {
    expect(resolveArtifactSpaceEmptyState({ hasActiveFilters: false, includeArchived: false }).action).toBe("include_archived")
    expect(resolveArtifactSpaceEmptyState({ hasActiveFilters: true, includeArchived: false }).action).toBe("clear_filters")
    expect(resolveArtifactSpaceEmptyState({ hasActiveFilters: false, includeArchived: true }).action).toBe("none")
  })

  test("T-07: mailboxPresentation omits machine-generated English task settlement strings while keeping authored and error details", () => {
    expect(isMachineTaskSettlementBody("Task tsk_g00VewjgIT005N3LLREb settled ingress art_hvlzL3B400BcLIfqU21K")).toBe(
      true,
    )

    const settled = mailboxPresentation({
      eventType: "task.settled",
      sourceAgentID: "task-control",
      taskTitle: "Orchid check",
      body: "Task tsk_g00VewjgIT005N3LLREb settled ingress art_hvlzL3B400BcLIfqU21K",
    })
    expect(settled.kind).toBe("system")
    if (settled.kind === "system") {
      expect(settled.summary).toEqual({ key: "mailbox.task_settled_summary", vars: { title: "Orchid check" } })
      expect(settled.detail).toBeUndefined()
    }

    const failed = mailboxPresentation({
      eventType: "task.infrastructure.failed",
      sourceAgentID: "task-control",
      taskTitle: "Orchid check",
      body: "Workspace sandbox disconnected",
    })
    expect(failed.kind).toBe("system")
    if (failed.kind === "system") {
      expect(failed.detail).toBe("Workspace sandbox disconnected")
    }

    const authored = mailboxPresentation({
      eventType: "mailbox.message",
      sourceAgentID: "worker",
      taskTitle: "Orchid check",
      body: "Verified report output",
    })
    expect(authored).toEqual({ kind: "authored", body: "Verified report output" })
  })
})
