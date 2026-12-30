import { describe, expect, test } from "bun:test"
import { validateChannelRequiredFields } from "../src/services/config-validation"
import { canUseDiscoveredModel, isProviderRowActionLocked } from "../src/components/settings/providers/model"

describe("Round 7 non-UI contracts — Providers, Channels & Select", () => {
  test("isProviderRowActionLocked locks row actions while the same custom provider is saving", () => {
    expect(
      isProviderRowActionLocked({
        providerID: "local-test-provider",
        saving: true,
        formProviderID: "local-test-provider",
        deleting: false,
        authing: false,
        disconnecting: false,
        savingKey: false,
      }),
    ).toBe(true)

    expect(
      isProviderRowActionLocked({
        providerID: "other-provider",
        saving: true,
        formProviderID: "local-test-provider",
        deleting: false,
        authing: false,
        disconnecting: false,
        savingKey: false,
      }),
    ).toBe(false)

    expect(
      isProviderRowActionLocked({
        providerID: "local-test-provider",
        saving: false,
        formProviderID: "",
        deleting: true,
        authing: false,
        disconnecting: false,
        savingKey: false,
      }),
    ).toBe(true)
  })

  test("canUseDiscoveredModel disables Use CTA when discovery probe status is bad or busy", () => {
    expect(canUseDiscoveredModel({ busy: false, displayTone: "ok" })).toBe(true)
    expect(canUseDiscoveredModel({ busy: false, displayTone: "neutral" })).toBe(true)
    expect(canUseDiscoveredModel({ busy: false, displayTone: "bad" })).toBe(false)
    expect(canUseDiscoveredModel({ busy: true, displayTone: "ok" })).toBe(false)
  })

  test("validateChannelRequiredFields flags blank non-stored required fields when enabled and allows disabled drafts", () => {
    const missingAppToken = validateChannelRequiredFields({
      requiredKeys: ["botToken", "appToken"],
      values: { enabled: true, botToken: "xoxb-demo", appToken: "   " },
      storedSecretKeys: new Set(),
      enabled: true,
    })
    expect(missingAppToken).toEqual({ appToken: "dialog.input_required" })

    // Stored secret satisfies required field even when input box is blank
    const storedSecretOk = validateChannelRequiredFields({
      requiredKeys: ["botToken", "appToken"],
      values: { enabled: true, botToken: "xoxb-demo", appToken: "" },
      storedSecretKeys: new Set(["appToken"]),
      enabled: true,
    })
    expect(storedSecretOk).toEqual({})

    // Disabled channel allows partial draft saves cleanly
    const disabledDraftOk = validateChannelRequiredFields({
      requiredKeys: ["botToken", "appToken"],
      values: { enabled: false, botToken: "xoxb-demo", appToken: "" },
      storedSecretKeys: new Set(),
      enabled: false,
    })
    expect(disabledDraftOk).toEqual({})
  })
})
