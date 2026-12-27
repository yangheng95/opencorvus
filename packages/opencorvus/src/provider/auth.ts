import z from "zod"
import { fn } from "@opencorvus-ai/util/fn"
import type { AuthOAuthResult } from "@opencorvus-ai/plugin"
import { Auth } from "@/auth"
import { ProviderOAuthFlowStore } from "@/provider/oauth-flow-store"
import { ProviderCredentialExchange } from "@/provider/credential-exchange"
import crypto from "node:crypto"
import * as authState from "./auth-state"
import {
  type OAuthExecutor,
  state,
  disposeSettledExecutors,
  renewPendingOwner,
  log,
  resolveAuthMethod,
} from "./auth-state"

export namespace ProviderAuth {
  export const Scope = authState.Scope
  export type Scope = authState.Scope
  export const TestHooks = authState.TestHooks
  export const Method = authState.Method
  export type Method = authState.Method
  export const methods = authState.methods
  export const Authorization = authState.Authorization
  export type Authorization = authState.Authorization
  export const Prompt = authState.Prompt
  export type Prompt = authState.Prompt
  export const matchesWhen = authState.matchesWhen
  export const prompts = authState.prompts
  export const ProviderNotFound = authState.ProviderNotFound
  export const MethodNotFound = authState.MethodNotFound
  export const MethodExecutionTypeMismatch = authState.MethodExecutionTypeMismatch
  export const MethodAuthorizationTypeMismatch = authState.MethodAuthorizationTypeMismatch
  export const AuthExecuteFailed = authState.AuthExecuteFailed
  export const OauthMissing = authState.OauthMissing
  export const OauthCodeMissing = authState.OauthCodeMissing
  export const OauthCallbackFailed = authState.OauthCallbackFailed
  export const OauthFlowMismatch = authState.OauthFlowMismatch
  export const OauthFlowAlreadySettled = authState.OauthFlowAlreadySettled
  export const OauthFlowNotExecutable = authState.OauthFlowNotExecutable

  export const authorize = fn(
    z.object({
      providerID: z.string(),
      method: z.number(),
      inputs: z.record(z.string(), z.string()).optional(),
      scope: Scope.optional(),
    }),
    async (input): Promise<Authorization> => {
      const scope = input.scope ?? "project"
      const currentState = await state(scope)
      const auth = currentState.methods[input.providerID]
      if (!auth) throw new ProviderNotFound({ providerID: input.providerID })
      const method = auth.methods[input.method]
      if (!method) throw new MethodNotFound({ providerID: input.providerID, method: input.method })
      if (method.type !== "oauth") {
        throw new MethodAuthorizationTypeMismatch({
          providerID: input.providerID,
          method: input.method,
          expected: "oauth",
          actual: method.type,
        })
      }
      // Dispose settled plugin resources before opening the next durable
      // owner. If disposal is transiently unavailable, no new occurrence or
      // authorization side effect is created and the caller can retry.
      await disposeSettledExecutors(currentState.executors)
      const credentialProviderID = method.credentialProvider ?? input.providerID
      const observed = await Auth.observe(credentialProviderID)
      const ownerID = crypto.randomUUID()
      const inputsDigest = ProviderOAuthFlowStore.digestInputs(input.inputs)
      let flow: ProviderOAuthFlowStore.Flow
      try {
        flow = await ProviderOAuthFlowStore.open({
          providerID: input.providerID,
          credentialProviderID,
          expectedCredentialGeneration: observed.generation,
          ownerID,
          scope,
          method: input.method,
          inputsDigest,
        })
      } catch (error) {
        if (!(error instanceof ProviderOAuthFlowStore.ExchangeActiveError)) throw error
        const active = await ProviderOAuthFlowStore.get(error.data.flowID)
        const executor = active && currentState.executors.get(active.id)
        if (
          !active ||
          !executor ||
          active.operation !== "authorization" ||
          active.providerID !== input.providerID ||
          active.scope !== scope ||
          active.method !== input.method ||
          active.credentialProviderID !== credentialProviderID ||
          active.inputsDigest !== inputsDigest ||
          active.expectedCredentialGeneration !== observed.generation ||
          active.exchangeOwnerID !== executor.ownerID ||
          ProviderOAuthFlowStore.ownerLeaseExpiresAt(active) <= Date.now() ||
          (active.state !== "pending" &&
            !(
              executor.result.method === "auto" &&
              executor.completion &&
              (active.state === "exchanging" || active.state === "credential_ready")
            ))
        )
          throw error
        // Re-enter the same owned occurrence; never start another plugin flow
        // or replay its credential exchange merely because a view reopened.
        return {
          url: executor.result.url,
          method: executor.result.method,
          instructions: executor.result.instructions,
          ...(executor.result.notice ? { notice: executor.result.notice } : {}),
          ...(executor.result.method === "auto" && typeof executor.result.submit === "function"
            ? { supportsPaste: true }
            : {}),
          flowID: active.id,
        }
      }
      let executor: OAuthExecutor | undefined
      const { stop: stopRenewal, confirm } = renewPendingOwner(flow, ownerID, async () => {
        const current = await ProviderOAuthFlowStore.get(flow.id)
        // Credential exchange owns these phases, including the interval before
        // its claimed callback stops this pending observer.
        if (current?.state === "exchanging" || current?.state === "credential_ready") return
        if (current?.state === "pending") {
          if (current.exchangeOwnerID !== ownerID || ProviderOAuthFlowStore.ownerLeaseExpiresAt(current) > Date.now())
            return
          await ProviderOAuthFlowStore.settleExpiredPending({ id: flow.id, ownerID })
        }
        if (currentState.executors.get(flow.id) !== executor) return
        await executor?.dispose()
        currentState.executors.delete(flow.id)
      })
      let result: AuthOAuthResult | undefined
      try {
        result = await method.authorize(input.inputs)
        if (!(await confirm())) {
          throw new Error("Provider OAuth authorization occurrence lost its executor owner")
        }
      } catch (error) {
        stopRenewal()
        const cleanupFailures: unknown[] = []
        try {
          const failed = await ProviderOAuthFlowStore.failPending({
            id: flow.id,
            ownerID,
            error: "Provider OAuth authorization preparation failed",
          })
          if (!failed) await ProviderOAuthFlowStore.settleExpiredPending({ id: flow.id, ownerID })
        } catch (failure) {
          cleanupFailures.push(failure)
        }
        try {
          await result?.dispose?.()
        } catch (failure) {
          cleanupFailures.push(failure)
        }
        if (cleanupFailures.length > 0) {
          throw new AggregateError(
            [error, ...cleanupFailures],
            `Provider OAuth authorization ${flow.id} preparation and cleanup failed`,
          )
        }
        throw error
      }
      let disposal: Promise<void> | undefined
      executor = {
        result,
        ownerID,
        stopRenewal,
        async dispose() {
          if (disposal) return disposal
          disposal = Promise.resolve().then(() => result.dispose?.())
          try {
            await disposal
          } catch (error) {
            disposal = undefined
            throw error
          }
        },
      }
      currentState.executors.set(flow.id, executor)
      return {
        url: result.url,
        method: result.method,
        instructions: result.instructions,
        ...(result.notice ? { notice: result.notice } : {}),
        ...(result.method === "auto" && typeof result.submit === "function" ? { supportsPaste: true } : {}),
        flowID: flow.id,
      }
    },
  )

  export const callback = fn(
    z.object({
      providerID: z.string(),
      method: z.number(),
      code: z.string().optional(),
      /** The exact flow this code belongs to. */
      flowID: ProviderOAuthFlowStore.FlowID,
      scope: Scope.optional(),
    }),
    async (input) => {
      const scope = input.scope ?? "project"
      const flow = await ProviderOAuthFlowStore.get(input.flowID)
      if (!flow || flow.state === "superseded") throw new OauthMissing({ providerID: input.providerID })
      if (flow.providerID !== input.providerID || flow.scope !== scope || flow.method !== input.method) {
        // The code in hand was produced by a different flow than the one the
        // caller believes it is finishing. Refusing here is what binds the
        // method to the occurrence — the old slot compared only provider IDs.
        throw new OauthFlowMismatch({
          providerID: input.providerID,
          flowID: flow.id,
          expectedMethod: flow.method,
          method: input.method,
        })
      }
      // Claim the executor exactly once; a concurrent second callback for the
      // same occurrence finds it gone.
      const executors = await state(scope).then((s) => s.executors)
      const match = executors.get(flow.id)
      const pasted = typeof input.code === "string" ? input.code.trim() : ""
      if (match?.result.method === "auto" && pasted && typeof match.result.submit === "function") {
        await match.result.submit(pasted)
      }
      if (
        match?.result.method === "auto" &&
        match.completion &&
        ["pending", "exchanging", "credential_ready"].includes(flow.state)
      )
        return match.completion
      if (flow.state !== "pending") {
        throw new OauthFlowAlreadySettled({ providerID: input.providerID, flowID: flow.id, state: flow.state })
      }
      if (!match) {
        // The occurrence is durable but its executor lived in a process that
        // is gone — or another caller is finishing it right now. Either way
        // this caller cannot finish it, and the reason is exact.
        throw new OauthFlowNotExecutable({ providerID: input.providerID, flowID: flow.id })
      }
      if (match.result.method === "code" && !input.code) {
        throw new OauthCodeMissing({ providerID: input.providerID })
      }
      const complete = async () => {
        let exchangeClaimed = false
        let exchangeFailure: unknown
        try {
          await ProviderCredentialExchange.authorization({
            flowID: flow.id,
            ownerID: match.ownerID,
            providerID: input.providerID,
            credentialProviderID: flow.credentialProviderID,
            claimed: async (mode) => {
              match.stopRenewal()
              if (mode === "exchange") {
                exchangeClaimed = true
                return
              }
              await match.dispose()
              if (executors.get(flow.id) === match) executors.delete(flow.id)
            },
            exchange: async () => {
              const result =
                match.result.method === "code"
                  ? await match.result.callback(input.code!)
                  : await match.result.callback()
              if (result.type !== "success") throw new OauthCallbackFailed({})

              let credential: Auth.Info
              if ("key" in result) {
                credential = { type: "api", key: result.key, metadata: result.metadata }
              } else {
                credential = {
                  type: "oauth",
                  access: result.access,
                  refresh: result.refresh,
                  expires: result.expires,
                  ...(result.methodID ? { methodID: result.methodID } : {}),
                  ...(result.accountId ? { accountId: result.accountId } : {}),
                  ...(result.enterpriseUrl ? { enterpriseUrl: result.enterpriseUrl } : {}),
                  ...(result.metadata ? { metadata: result.metadata } : {}),
                }
              }
              return credential
            },
          })
        } catch (error) {
          exchangeFailure = error
        }
        let disposeFailure: unknown
        if (exchangeClaimed) {
          try {
            await match.dispose()
            if (executors.get(flow.id) === match) executors.delete(flow.id)
          } catch (error) {
            disposeFailure = error
          }
        }
        if (exchangeFailure && disposeFailure) {
          throw new AggregateError(
            [exchangeFailure, disposeFailure],
            `Provider OAuth callback ${flow.id} failed and could not dispose`,
          )
        }
        if (exchangeFailure) throw exchangeFailure
        if (disposeFailure) throw disposeFailure
      }
      const completion = complete().finally(() => {
        if (match.completion === completion) match.completion = undefined
      })
      if (match.result.method === "auto") match.completion = completion
      return completion
    },
  )

  export const Cancellation = z.object({ ok: z.literal(true) }).meta({ ref: "ProviderAuthCancellation" })

  export const cancel = fn(
    z.object({
      providerID: z.string(),
      method: z.number(),
      flowID: ProviderOAuthFlowStore.FlowID,
      scope: Scope.optional(),
    }),
    async (input): Promise<z.infer<typeof Cancellation>> => {
      const scope = input.scope ?? "project"
      const flow = await ProviderOAuthFlowStore.get(input.flowID)
      if (!flow) throw new OauthMissing({ providerID: input.providerID })
      if (flow.providerID !== input.providerID || flow.scope !== scope || flow.method !== input.method) {
        throw new OauthFlowMismatch({
          providerID: input.providerID,
          flowID: flow.id,
          expectedMethod: flow.method,
          method: input.method,
        })
      }
      const executors = await state(scope).then((s) => s.executors)
      const executor = executors.get(flow.id)
      let current = flow
      if (flow.state === "pending") {
        if (!executor || flow.exchangeOwnerID !== executor.ownerID) {
          throw new OauthFlowNotExecutable({ providerID: input.providerID, flowID: flow.id })
        }
        current =
          (await ProviderOAuthFlowStore.failPending({
            id: flow.id,
            ownerID: executor.ownerID,
            error: "Provider OAuth authorization cancelled by its caller",
          })) ??
          (await ProviderOAuthFlowStore.settleExpiredPending({ id: flow.id, ownerID: executor.ownerID })) ??
          (await ProviderOAuthFlowStore.get(flow.id)) ??
          flow
      }
      if (["pending", "exchanging", "credential_ready"].includes(current.state)) {
        throw new ProviderOAuthFlowStore.ExchangeActiveError({
          providerID: input.providerID,
          scope: current.scope,
          flowID: current.id,
          leaseExpiresAt: ProviderOAuthFlowStore.ownerLeaseExpiresAt(current),
        })
      }
      if (executor) {
        executor.stopRenewal()
        await executor.dispose()
        if (executors.get(flow.id) === executor) executors.delete(flow.id)
      }
      return { ok: true }
    },
  )

  export const execute = fn(
    z.object({
      providerID: z.string(),
      method: z.number(),
      inputs: z.record(z.string(), z.string()).optional(),
      scope: Scope.optional(),
    }),
    async (input) => {
      const { method } = await resolveAuthMethod(input)

      if (method.type !== "api" && method.type !== "external") {
        throw new MethodExecutionTypeMismatch({
          providerID: input.providerID,
          method: input.method,
          expected: "api",
          actual: method.type,
        })
      }

      if (method.type === "external") {
        if (method.authorize) {
          const result = await method.authorize(input.inputs)
          if (result.type === "success") {
            const metadata = { ...(input.inputs ?? {}), ...(result.metadata ?? {}) }
            await Auth.set(result.provider ?? input.providerID, {
              type: "external",
              methodID: result.methodID ?? method.id,
              metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
            })
            return
          }
          throw new AuthExecuteFailed({})
        }
        const metadata = Object.fromEntries(
          Object.entries(input.inputs ?? {}).filter(([, value]) => typeof value === "string" && value.trim() !== ""),
        )
        await Auth.set(input.providerID, {
          type: "external",
          methodID: method.id,
          metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
        })
        return
      }

      if (method.authorize) {
        const result = await method.authorize(input.inputs)
        if (result.type === "success") {
          const { key: _, ...inputMetadata } = input.inputs ?? {}
          const metadata = { ...inputMetadata, ...(result.metadata ?? {}) }
          await Auth.set(result.provider ?? input.providerID, {
            type: "api",
            key: result.key,
            metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
          })
          return
        }
        throw new AuthExecuteFailed({})
      }
      // API methods with provider-specific prompts use an explicit `key`
      // field; every other collected value is persisted as provider metadata.
      if (!input.inputs) throw new AuthExecuteFailed({})
      const key = input.inputs.key
      if (!key) throw new AuthExecuteFailed({})
      const { key: _, ...metadata } = input.inputs
      await Auth.set(input.providerID, {
        type: "api",
        key,
        metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
      })
    },
  )

  /** Best-effort remote token revocation before local credential removal. */
  export async function disconnect(providerID: string, scope: Scope = "global"): Promise<"removed" | "absent"> {
    const observed = await Auth.observeForRemoval(providerID)
    if (observed.info) await revoke(providerID, scope, observed.info)
    if (!await Auth.remove(providerID, observed.generation)) {
      throw new Error("Provider credential changed during disconnect. The newer credential was retained.")
    }
    return observed.info ? "removed" : "absent"
  }

  async function revoke(providerID: string, scope: Scope, current: Auth.Info): Promise<void> {
    const auth = await state(scope)
      .then((s) => s.methods[providerID])
      .catch(() => undefined)
    if (!auth?.revoke) return
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        auth.revoke(current),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Credential revocation timed out")), 5_000)
          timer.unref?.()
        }),
      ])
    } catch (error) {
      log.warn("provider credential revocation failed; continuing local logout", {
        providerID,
        error: error instanceof Error ? error.name : "revocation_failed",
      })
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

}
