import { describe, expect, test } from "bun:test"
import { DeclarativeHooks } from "@/hooks"
import { compactionControlFailurePayload, summaryControlFailure } from "@/session/loop-compaction-control"
import { Provider as ProviderConfigSchema } from "@/config/schema"
import { modelOnlyVariantClearCandidates } from "@/config/model-references"

describe("Round 41 Wave 204 backend Astra remediation contracts", () => {
  test("FI-01: compaction control preserves and reconstructs DeclarativeHookBlockedError for 403 policy mapping", () => {
    const blocked = new DeclarativeHooks.DeclarativeHookBlockedError("PreCompact", "policy-hook", "Blocked by PreCompact policy hook", "policy")
    const payload = compactionControlFailurePayload(blocked)
    expect(payload?.error_name).toBe("DeclarativeHookBlockedError")
    expect(payload?.error_reason).toBe("policy")

    const reconstructed = summaryControlFailure({
      id: "sctl_test",
      sessionID: "ses_test",
      kind: "compaction",
      status: "failed",
      payload: payload ?? {},
      timeCreated: Date.now(),
      timeUpdated: Date.now(),
    } as never)
    expect(reconstructed).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
    if (reconstructed instanceof DeclarativeHooks.DeclarativeHookBlockedError) {
      expect(reconstructed.event).toBe("PreCompact")
      expect(reconstructed.causeClass).toBe("policy")
    }
  })

  test("FJ-03: Provider model override schema does not materialize temperature:false when only name is patched", () => {
    const parsed = ProviderConfigSchema.parse({
      models: {
        "fj-1": { name: "Name Only" },
      },
    })
    expect(parsed.models?.["fj-1"]?.name).toBe("Name Only")
    expect(parsed.models?.["fj-1"]?.temperature).toBeUndefined()

    const explicitFalse = ProviderConfigSchema.parse({
      models: {
        "fj-1": { name: "No Temp", temperature: false },
      },
    })
    expect(explicitFalse.models?.["fj-1"]?.temperature).toBe(false)
  })

  test("FJ-05: modelOnlyVariantClearCandidates detects nested agent model-only switch with existing variant", () => {
    const candidates = modelOnlyVariantClearCandidates(
      { agent: { coding: { model: "fj/fj-2" } } },
      { agent: { coding: { model: "fj/fj-1", variant: "medium" } } } as never,
    )
    expect(candidates).toEqual([["agent", "coding", "variant"]])
  })
})
