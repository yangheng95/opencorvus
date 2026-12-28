import { describe, expect, test } from "bun:test"
import { shouldRestoreSquadConfigurationFocus } from "../src/components/settings/expert-squad/configuration-draft"
import {
  selectNextProviderModelRemoveFocus,
  selectProviderDiscoveryPostActionFocus,
} from "../src/components/settings/providers/fields"

describe("Round 24 Slice DD pure focus-handoff contracts", () => {
  test("DD-05: squad configuration action focus restores only when trigger owned focus and focus fell to document/disabled/detached", () => {
    expect(
      shouldRestoreSquadConfigurationFocus({
        hadTriggerFocus: true,
        activeTag: "BODY",
        activeConnected: true,
        activeDisabled: false,
      }),
    ).toBe(true)
    expect(
      shouldRestoreSquadConfigurationFocus({
        hadTriggerFocus: true,
        activeTag: "BUTTON",
        activeConnected: false,
        activeDisabled: false,
      }),
    ).toBe(true)
    expect(
      shouldRestoreSquadConfigurationFocus({
        hadTriggerFocus: true,
        activeTag: "BUTTON",
        activeConnected: true,
        activeDisabled: true,
      }),
    ).toBe(true)
    expect(
      shouldRestoreSquadConfigurationFocus({
        hadTriggerFocus: true,
        activeTag: "INPUT",
        activeConnected: true,
        activeDisabled: false,
      }),
    ).toBe(false)
    expect(
      shouldRestoreSquadConfigurationFocus({
        hadTriggerFocus: false,
        activeTag: "BODY",
        activeConnected: true,
        activeDisabled: false,
      }),
    ).toBe(false)
  })

  test("DD-06: provider discovery post-action focus keeps same provider row, else surviving neighbor, else custom row, else search", () => {
    expect(
      selectProviderDiscoveryPostActionFocus({
        actedProviderID: "ollama",
        previousDiscoveryProviderIDs: ["openai", "ollama", "anthropic"],
        survivingDiscoveryProviderIDs: ["openai", "ollama", "anthropic"],
        customProviderIDs: ["ollama"],
      }),
    ).toEqual({ kind: "discovery", providerID: "ollama" })

    expect(
      selectProviderDiscoveryPostActionFocus({
        actedProviderID: "ollama",
        previousDiscoveryProviderIDs: ["openai", "ollama", "anthropic"],
        survivingDiscoveryProviderIDs: ["openai", "anthropic"],
        customProviderIDs: ["ollama"],
      }),
    ).toEqual({ kind: "discovery", providerID: "anthropic" })

    expect(
      selectProviderDiscoveryPostActionFocus({
        actedProviderID: "anthropic",
        previousDiscoveryProviderIDs: ["openai", "anthropic"],
        survivingDiscoveryProviderIDs: ["openai"],
        customProviderIDs: ["anthropic"],
      }),
    ).toEqual({ kind: "discovery", providerID: "openai" })

    expect(
      selectProviderDiscoveryPostActionFocus({
        actedProviderID: "ollama",
        previousDiscoveryProviderIDs: ["ollama"],
        survivingDiscoveryProviderIDs: [],
        customProviderIDs: ["ollama"],
      }),
    ).toEqual({ kind: "custom", providerID: "ollama" })

    expect(
      selectProviderDiscoveryPostActionFocus({
        actedProviderID: "ollama",
        previousDiscoveryProviderIDs: ["ollama"],
        survivingDiscoveryProviderIDs: [],
        customProviderIDs: [],
      }),
    ).toEqual({ kind: "search" })
  })

  test("DD-07: removing custom provider model row focuses next surviving row, previous row at tail, or models textarea when empty", () => {
    expect(selectNextProviderModelRemoveFocus(["alpha", "beta", "gamma"], "alpha")).toEqual({
      kind: "remove",
      id: "beta",
    })
    expect(selectNextProviderModelRemoveFocus(["alpha", "beta", "gamma"], "beta")).toEqual({
      kind: "remove",
      id: "gamma",
    })
    expect(selectNextProviderModelRemoveFocus(["alpha", "beta", "gamma"], "gamma")).toEqual({
      kind: "remove",
      id: "beta",
    })
    expect(selectNextProviderModelRemoveFocus(["lily"], "lily")).toEqual({
      kind: "textarea",
    })
  })
})
