import { describe, expect, test } from "bun:test"
import { CompactionHandoff } from "../src/session/compaction-handoff"
import { toolFailureCauseFromUnknown } from "../src/session/tool-failure-cause"
import { DeclarativeHooks } from "../src/hooks"
import { unicodeCaseInsensitiveIncludes } from "@opencorvus-ai/util/unicode-search"

describe("Round 45 Wave 212 backend Astra remediation contracts", () => {
  test("FY-03: CompactionHandoff.isRejectedAttemptMessage identifies rejected compaction drafts", () => {
    expect(
      CompactionHandoff.isRejectedAttemptMessage({
        role: "assistant",
        agent: "compaction",
        summary: false,
      }),
    ).toBe(true)
    expect(
      CompactionHandoff.isRejectedAttemptMessage({
        role: "assistant",
        agent: "coding",
        summary: false,
      }),
    ).toBe(false)
  })

  test("FZ-04: toolFailureCauseFromUnknown preserves causeClass and sanitized message for DeclarativeHookBlockedError", () => {
    const policyErr = new DeclarativeHooks.DeclarativeHookBlockedError(
      "PreToolUse",
      "check",
      "FZ internal policy stderr",
      "policy",
    )
    const cmdErr = new DeclarativeHooks.DeclarativeHookBlockedError(
      "PreToolUse",
      "check",
      "FZ internal command stderr",
      "command",
    )
    const policyCause = toolFailureCauseFromUnknown({
      error: policyErr,
      originSite: "session.processor.tool-error",
      classification: "tool-execution",
      data: { toolCallId: "call_1", toolName: "read" },
    })
    const cmdCause = toolFailureCauseFromUnknown({
      error: cmdErr,
      originSite: "session.processor.tool-error",
      classification: "tool-execution",
      data: { toolCallId: "call_2", toolName: "read" },
    })
    expect((policyCause.data as any)?.canonical_error_metadata?.causeClass).toBe("policy")
    expect((cmdCause.data as any)?.canonical_error_metadata?.causeClass).toBe("command")
    expect(policyCause.message).not.toContain("FZ internal policy stderr")
  })

  test("FZ-05: unicodeCaseInsensitiveIncludes matches uppercase Greek prefix ΟΣ against ΟΣΚ", () => {
    expect(unicodeCaseInsensitiveIncludes("ΟΣΚ FZ 星🌙", "ΟΣ")).toBe(true)
    expect(unicodeCaseInsensitiveIncludes("ΟΣΚ FZ 星🌙", "οσ")).toBe(true)
  })
})
