import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export const ProviderAuthRequiredError = NamedError.create(
  "ProviderAuthRequiredError",
  z
    .object({
      providerID: z.string().min(1),
      message: z.string().min(1),
    })
    .strict(),
)

export const ProviderOAuthFlowID = z.string().trim().min(1)
export const ProviderOAuthFlowScope = z.enum(["project", "global", "runtime"])

export const ProviderAuthOAuthExchangeActiveError = NamedError.create(
  "ProviderAuthOAuthExchangeActiveError",
  z.object({
    providerID: z.string(),
    scope: ProviderOAuthFlowScope,
    flowID: ProviderOAuthFlowID,
    leaseExpiresAt: z.number(),
  }),
)

export const ProviderAuthOAuthExchangeUncertainError = NamedError.create(
  "ProviderAuthOAuthExchangeUncertainError",
  z.object({
    providerID: z.string(),
    flowID: ProviderOAuthFlowID,
  }),
)

export const ProviderCredentialExchangeFailedError = NamedError.create(
  "ProviderCredentialExchangeFailedError",
  z.object({ providerID: z.string(), flowID: z.string() }),
)

export const ProviderCredentialExchangeReplacedError = NamedError.create(
  "ProviderCredentialExchangeReplacedError",
  z.object({ providerID: z.string(), flowID: z.string() }),
)
