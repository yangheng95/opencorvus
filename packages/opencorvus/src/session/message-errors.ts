import { NamedError } from "@opencorvus-ai/util/error"
import { APICallError, InvalidResponseDataError, JSONParseError, LoadAPIKeyError } from "ai"
import { activityFailureCause, activityTimeout } from "@/llm/activity"
import { ProviderError } from "@/provider/error"
import {
  ProviderAuthOAuthExchangeActiveError,
  ProviderAuthOAuthExchangeUncertainError,
  ProviderAuthRequiredError,
  ProviderCredentialExchangeFailedError,
  ProviderCredentialExchangeReplacedError,
} from "@/provider/auth-required-error"
import { safeStringify } from "@/util/log-safety"
import { transportErrorFacts } from "@/util/stream-activity"
import { ExecutionCancellationError, cancellationSummaryText } from "./prompt/cancellation"
import {
  Assistant,
  APIError,
  AbortedError,
  ProcessExecutionInterruptedError,
  AuthError,
  ContextOverflowError,
} from "./message-schema"

const AssistantErrorSchema = Assistant.shape.error.unwrap()

export function fromError(error: unknown, ctx: { providerID: string }) {
  const e = activityFailureCause(error)
  // Persisted failures and reconstructed exceptions share the same wire
  // contract. A matching name alone does not imply a toObject method exists.
  const canonical = AssistantErrorSchema.safeParse(e)
  if (canonical.success) return AssistantErrorSchema.parse(ProviderError.redactSensitiveProviderValue(canonical.data))
  const timeout = activityTimeout(e)
  if (timeout) {
    const { code, message, isRetryable } = timeout
    return new APIError({ message, isRetryable, metadata: { code } }, { cause: e }).toObject()
  }
  const { code: errnoCode } = transportErrorFacts(e)
  switch (true) {
    case e instanceof ExecutionCancellationError:
      return new AbortedError(
        {
          message: cancellationSummaryText({ message: e.message, origin: e.origin }) ?? e.message,
          ...(e.diagnostic ? { diagnostic: e.diagnostic } : {}),
          cancellation: e.origin,
        },
        {
          cause: e,
        },
      ).toObject()
    case e instanceof DOMException && e.name === "AbortError":
      return new AbortedError(
        { message: e.message },
        {
          cause: e,
        },
      ).toObject()
    case e instanceof Error && e.name === "ProcessExecutionInterruptedError": {
      const rawPhase = (e as { phase?: unknown }).phase
      const phase =
        rawPhase === "provider_stream" || rawPhase === "post_provider_finalization" ? rawPhase : undefined
      return new ProcessExecutionInterruptedError(
        { message: e.message, ...(phase ? { phase } : {}) },
        { cause: e },
      ).toObject()
    }
    case LoadAPIKeyError.isInstance(e):
      return new AuthError(
        {
          providerID: ctx.providerID,
          message: e.message,
        },
        { cause: e },
      ).toObject()
    case ProviderAuthRequiredError.isInstance(e):
      return new AuthError(
        {
          providerID: e.data.providerID,
          message: e.data.message,
        },
        { cause: e },
      ).toObject()
    case ProviderAuthOAuthExchangeUncertainError.isInstance(e):
      return new AuthError(
        {
          providerID: e.data.providerID,
          message: `Provider "${e.data.providerID}" OAuth credential refresh became uncertain (flow ${e.data.flowID}); reconnect the provider before retrying.`,
        },
        { cause: e },
      ).toObject()
    case ProviderCredentialExchangeFailedError.isInstance(e):
      return new AuthError(
        {
          providerID: e.data.providerID,
          message: `Provider "${e.data.providerID}" OAuth credential exchange failed (flow ${e.data.flowID}); reconnect the provider before retrying.`,
        },
        { cause: e },
      ).toObject()
    case ProviderCredentialExchangeReplacedError.isInstance(e):
      return new AuthError(
        {
          providerID: e.data.providerID,
          message: `Provider "${e.data.providerID}" OAuth credential changed during exchange (flow ${e.data.flowID}); retry or reconnect the provider.`,
        },
        { cause: e },
      ).toObject()
    case ProviderAuthOAuthExchangeActiveError.isInstance(e):
      return new AuthError(
        {
          providerID: e.data.providerID,
          message: `Provider "${e.data.providerID}" OAuth credential exchange is currently active (flow ${e.data.flowID}).`,
        },
        { cause: e },
      ).toObject()
    case errnoCode !== undefined: {
      const sysErr = e as NodeJS.ErrnoException
      const message =
        errnoCode === "ECONNRESET"
          ? "Connection reset by server"
          : sysErr.message
            ? `Transient network error (${errnoCode}): ${sysErr.message}`
            : `Transient network error (${errnoCode})`
      return new APIError(
        {
          message,
          isRetryable: true,
          metadata: {
            code: errnoCode,
            syscall: sysErr.syscall ?? "",
            message: sysErr.message ?? "",
          },
        },
        { cause: e },
      ).toObject()
    }
    case APICallError.isInstance(e):
      const parsed = ProviderError.parseAPICallError({
        providerID: ctx.providerID,
        error: e,
      })
      if (parsed.type === "context_overflow") {
        return new ContextOverflowError(
          {
            message: parsed.message,
            responseBody: parsed.responseBody,
          },
          { cause: e },
        ).toObject()
      }

      return new APIError(
        {
          message: parsed.message,
          statusCode: parsed.statusCode,
          isRetryable: parsed.isRetryable,
          responseHeaders: parsed.responseHeaders,
          responseBody: parsed.responseBody,
          metadata: parsed.metadata,
        },
        { cause: e },
      ).toObject()
    case InvalidResponseDataError.isInstance(e) ||
      (e instanceof Error && e.name === "AI_InvalidResponseDataError") ||
      JSONParseError.isInstance(e) ||
      (e instanceof Error && e.name === "AI_JSONParseError"): {
      const err = e as Error
      return new APIError(
        {
          message: ProviderError.redactSensitiveProviderText(err.message || "Provider returned invalid or truncated response data."),
          isRetryable: true,
          metadata: {
            code: err.name,
          },
        },
        { cause: e },
      ).toObject()
    }
    case e instanceof Error && /LLM stream stalled|stream inactivity/i.test(e.message):
      return new APIError(
        {
          message: e.message,
          isRetryable: true,
        },
        { cause: e },
      ).toObject()
    case e instanceof Error &&
      e.name === "StaleCatalogOccurrenceError" &&
      Array.isArray((e as Error & { mismatches?: unknown }).mismatches):
      return {
        name: "StaleCatalogOccurrenceError" as const,
        data: {
          message: e.message,
          mismatches: [...((e as Error & { mismatches: string[] }).mismatches)],
        },
      }
    default:
      try {
        const parsed = ProviderError.parseStreamError(e)
        if (parsed) {
          if (parsed.type === "context_overflow") {
            return new ContextOverflowError(
              {
                message: parsed.message,
                responseBody: parsed.responseBody,
              },
              { cause: e },
            ).toObject()
          }
          return new APIError(
            {
              message: parsed.message,
              isRetryable: parsed.isRetryable,
              responseBody: parsed.responseBody,
            },
            {
              cause: e,
            },
          ).toObject()
        }
      } catch {}
      return new NamedError.Unknown(
        { message: e instanceof Error ? e.toString() : safeStringify(e) },
        { cause: e },
      ).toObject()
  }
}
