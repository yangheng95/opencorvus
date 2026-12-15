import { describe, expect, test } from "bun:test"
import { resolveOpenAICodexOAuthCredential } from "@/plugin/openai/codex"
import {
  ProviderAuthOAuthExchangeActiveError,
  ProviderAuthOAuthExchangeUncertainError,
  ProviderAuthRequiredError,
  ProviderCredentialExchangeFailedError,
  ProviderCredentialExchangeReplacedError,
} from "@/provider/auth-required-error"
import { Message } from "@/session/message"

describe("OpenAI Codex credential authority", () => {
  test("maps a missing OAuth credential to the typed Provider auth contract", async () => {
    let error: unknown
    try {
      await resolveOpenAICodexOAuthCredential({
        getAuth: async () => undefined,
        refresh: async ({ exchange }) => exchange(),
      })
    } catch (cause) {
      error = cause
    }
    expect(error).toBeInstanceOf(ProviderAuthRequiredError)
    expect(Message.fromError(error, { providerID: "openai" })).toMatchObject({
      name: "ProviderAuthError",
      data: {
        providerID: "openai",
        message: "OpenAI Codex OAuth credential is required",
      },
    })
  })

  test("maps OAuth refresh and credential exchange errors to typed ProviderAuthError diagnostics", () => {
    const uncertain = new ProviderAuthOAuthExchangeUncertainError({
      providerID: "openai",
      flowID: "flow-uncertain-1",
    })
    expect(Message.fromError(uncertain, { providerID: "openai" })).toEqual({
      name: "ProviderAuthError",
      data: {
        providerID: "openai",
        message:
          'Provider "openai" OAuth credential refresh became uncertain (flow flow-uncertain-1); reconnect the provider before retrying.',
      },
    })

    const failed = new ProviderCredentialExchangeFailedError({
      providerID: "openai",
      flowID: "flow-failed-2",
    })
    expect(Message.fromError(failed, { providerID: "openai" })).toEqual({
      name: "ProviderAuthError",
      data: {
        providerID: "openai",
        message:
          'Provider "openai" OAuth credential exchange failed (flow flow-failed-2); reconnect the provider before retrying.',
      },
    })

    const replaced = new ProviderCredentialExchangeReplacedError({
      providerID: "openai",
      flowID: "flow-replaced-3",
    })
    expect(Message.fromError(replaced, { providerID: "openai" })).toEqual({
      name: "ProviderAuthError",
      data: {
        providerID: "openai",
        message:
          'Provider "openai" OAuth credential changed during exchange (flow flow-replaced-3); retry or reconnect the provider.',
      },
    })

    const active = new ProviderAuthOAuthExchangeActiveError({
      providerID: "openai",
      scope: "runtime",
      flowID: "flow-active-4",
      leaseExpiresAt: 123_456,
    })
    expect(Message.fromError(active, { providerID: "openai" })).toEqual({
      name: "ProviderAuthError",
      data: {
        providerID: "openai",
        message: 'Provider "openai" OAuth credential exchange is currently active (flow flow-active-4).',
      },
    })
  })
})
