import { createInstanceState } from "@/project/instance-state"
import { Plugin } from "../plugin"
import { mapValues } from "remeda"
import z from "zod"
import { fn } from "@opencorvus-ai/util/fn"
import type { AuthHook, AuthOAuthResult, AuthPromptRule } from "@opencorvus-ai/plugin"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProviderOAuthFlowStore } from "@/provider/oauth-flow-store"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Log } from "@/util/log"

export type OAuthExecutor = {
  result: AuthOAuthResult
  ownerID: string
  completion?: Promise<void>
  stopRenewal(): void
  dispose(): Promise<void>
}

export const Scope = z.enum(["project", "global"])
export type Scope = z.infer<typeof Scope>

function methodsFor(hooks: Awaited<ReturnType<typeof Plugin.list>>) {
  const methods: Record<string, AuthHook> = Object.create(null)
  for (const { auth } of hooks) {
    if (auth?.provider !== undefined) methods[auth.provider] = auth
  }
  return methods
}

async function createState(hooks: Awaited<ReturnType<typeof Plugin.list>>) {
  const methods = methodsFor(hooks)
  // Keyed by flow occurrence ID, never by provider: the executor is the
  // plugin's live closure (PKCE material a restart cannot resurrect), and
  // the durable occurrence in ProviderOAuthFlowStore is what identifies it.
  return { methods, executors: new Map<string, OAuthExecutor>() }
}

async function disposeState(current: Awaited<ReturnType<typeof createState>>): Promise<void> {
  await Promise.all(
    [...current.executors.entries()].map(async ([flowID, executor]) => {
      executor.stopRenewal()
      let settlementFailure: unknown
      try {
        const failed = await ProviderOAuthFlowStore.failPending({
          id: flowID,
          ownerID: executor.ownerID,
          error: "Provider OAuth executor owner ended with its Project Instance",
        })
        if (!failed) await ProviderOAuthFlowStore.settleExpiredPending({ id: flowID, ownerID: executor.ownerID })
      } catch (error) {
        settlementFailure = error
      }
      try {
        await executor.dispose()
      } catch (disposeFailure) {
        throw new AggregateError(
          [settlementFailure, disposeFailure].filter((error) => error !== undefined),
          `Provider OAuth executor ${flowID} disposal failed`,
        )
      }
      if (settlementFailure) throw settlementFailure
    }),
  )
  current.executors.clear()
}

const projectState = createInstanceState(() => createState([]), disposeState, "provider-auth")
const globalState = lazy(() => Plugin.listGlobalProviderHooks().then(createState))
let globalStateOverrideForTest: ReturnType<typeof createState> | undefined
let projectStateOverrideForTest: ReturnType<typeof createState> | undefined

export function state(scope: Scope = "project") {
  if (scope === "global" && globalStateOverrideForTest) return globalStateOverrideForTest
  if (scope === "project" && projectStateOverrideForTest) return projectStateOverrideForTest
  if (scope === "global") return globalState()
  // The callback executor belongs to the admitted flow, even across a
  // selection change. New authorizations use the mounted methods.
  return projectState().then(async ({ executors }) => ({
    executors, methods: methodsFor(await Plugin.list()),
  }))
}

/**
 * Dispose every executor whose durable flow has already settled before a
 * new occurrence or plugin authorization side effect is created. A live
 * pending owner is never replaced by another authorize request.
 */
export async function disposeSettledExecutors(executors: Map<string, OAuthExecutor>) {
  for (const id of [...executors.keys()]) {
    let record = await ProviderOAuthFlowStore.get(id)
    const executor = executors.get(id)
    if (record?.state === "pending" && executor && ProviderOAuthFlowStore.ownerLeaseExpiresAt(record) <= Date.now()) {
      await ProviderOAuthFlowStore.settleExpiredPending({ id, ownerID: executor.ownerID })
      record = await ProviderOAuthFlowStore.get(id)
    }
    if (!record || !["pending", "exchanging", "credential_ready"].includes(record.state)) {
      const settled = executors.get(id)
      settled?.stopRenewal()
      await settled?.dispose()
      executors.delete(id)
    }
  }
}

export function renewPendingOwner(flow: ProviderOAuthFlowStore.Flow, ownerID: string, onLost: () => Promise<void>) {
  const flowID = flow.id
  let confirmedUntil = ProviderOAuthFlowStore.ownerLeaseExpiresAt(flow)
  const renew = async () => {
    if (Date.now() >= confirmedUntil) return false
    const current = await ProviderOAuthFlowStore.renewPending({ id: flowID, ownerID })
    if (!current) return false
    confirmedUntil = ProviderOAuthFlowStore.ownerLeaseExpiresAt(current)
    return confirmedUntil > Date.now()
  }
  // Only a successful renewal can authorize publication. A read after a
  // failed observation can shorten the retry window, never extend it.
  async function confirm() {
    let delay = 25
    while (!stopped && !lost && Date.now() < confirmedUntil) {
      try {
        return await renew()
      } catch {
        try {
          const current = await ProviderOAuthFlowStore.get(flowID)
          if (current?.state !== "pending" || current.exchangeOwnerID !== ownerID) return false
          confirmedUntil = Math.min(confirmedUntil, ProviderOAuthFlowStore.ownerLeaseExpiresAt(current))
        } catch {
          // The last acknowledged lease still bounds an unavailable store.
        }
        const remaining = confirmedUntil - Date.now()
        if (remaining <= 0) return false
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(delay, remaining)))
        delay = Math.min(delay * 2, 1000)
      }
    }
    return false
  }
  let running = false
  let stopped = false
  let lost = false
  const timer = setInterval(
    () => {
      if (running || stopped || lost) return
      running = true
      void renew()
        .then(async (renewed) => {
          if (renewed || stopped || lost) return
          await onLost()
          lost = true
          clearInterval(timer)
        })
        // A transient shared-file or lock error does not revoke this owner.
        // The next interval retries until the durable lease itself says the
        // exact owner is gone.
        .catch(() => undefined)
        .finally(() => {
          running = false
        })
    },
    TestHooks.pendingRenewalIntervalMs ?? ProviderOAuthFlowStore.EXCHANGE_LEASE_MS / 3,
  )
  timer.unref()
  return {
    confirm,
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}

export const TestHooks = {
  pendingRenewalIntervalMs: undefined as number | undefined,
  async disposeProjectAuthStateForTest(): Promise<void> {
    if (!projectStateOverrideForTest) throw new Error("Project Provider auth test state is not installed")
    await disposeState(await projectStateOverrideForTest)
  },
  installGlobalAuthHooksForTest(hooks: Parameters<typeof createState>[0]): Disposable {
    const override = createState(hooks)
    globalStateOverrideForTest = override
    return {
      [Symbol.dispose]() {
        if (globalStateOverrideForTest === override) globalStateOverrideForTest = undefined
      },
    }
  },
  installProjectAuthHooksForTest(hooks: Parameters<typeof createState>[0]): Disposable {
    const override = createState(hooks)
    projectStateOverrideForTest = override
    return {
      [Symbol.dispose]() {
        if (projectStateOverrideForTest === override) projectStateOverrideForTest = undefined
      },
    }
  },
}

export const log = Log.create({ service: "provider.auth" })

export const Method = z
  .object({
    id: z.string().optional(),
    type: z.union([z.literal("oauth"), z.literal("api"), z.literal("external")]),
    label: z.string(),
    preferred: z.boolean().optional(),
  })
  .meta({
    ref: "ProviderAuthMethod",
  })
export type Method = z.infer<typeof Method>

export async function methods(scope: Scope = "project") {
  const s = await state(scope).then((x) => x.methods)
  return mapValues(s, (x) =>
    x.methods.map(
      (y): Method => ({
        ...(y.id ? { id: y.id } : {}),
        type: y.type,
        label: y.label,
        preferred: y.preferred === true ? true : undefined,
      }),
    ),
  )
}

export const Authorization = z
  .object({
    url: z.string(),
    method: z.union([z.literal("auto"), z.literal("code")]),
    instructions: z.string(),
    notice: z.string().optional(),
    supportsPaste: z.boolean().optional(),
    /** The durable flow occurrence this authorization opened. */
    flowID: ProviderOAuthFlowStore.FlowID,
  })
  .meta({
    ref: "ProviderAuthAuthorization",
  })
export type Authorization = z.infer<typeof Authorization>

const PromptOption = z.object({
  label: z.string(),
  value: z.string(),
  hint: z.string().optional(),
})
export const Prompt = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("text"),
      key: z.string(),
      message: z.string(),
      placeholder: z.string().optional(),
    }),
    z.object({
      type: z.literal("select"),
      key: z.string(),
      message: z.string(),
      selectValue: z.string(),
      options: z.array(PromptOption).min(1),
    }),
  ])
  .meta({ ref: "ProviderAuthPrompt" })
export type Prompt = z.infer<typeof Prompt>

export function matchesWhen(rule: AuthPromptRule, inputs: Record<string, string>): boolean {
  const matches = inputs[rule.key] === rule.value
  return rule.op === "eq" ? matches : !matches
}

function selectPromptValue(
  prompt: Extract<NonNullable<AuthHook["methods"][number]["prompts"]>[number], { type: "select" }>,
) {
  const selectValue = typeof prompt.selectValue === "string" ? prompt.selectValue : ""
  if (!selectValue) {
    throw new Error(`Provider auth select prompt ${prompt.key} requires selectValue`)
  }
  if (!prompt.options.some((option) => option.value === selectValue)) {
    throw new Error(
      `Provider auth select prompt ${prompt.key} selectValue ${JSON.stringify(selectValue)} is not in options`,
    )
  }
  return selectValue
}

export async function resolveAuthMethod(input: { providerID: string; method: number; scope?: Scope }) {
  const auth = await state(input.scope).then((s) => s.methods[input.providerID])
  if (!auth) throw new ProviderNotFound({ providerID: input.providerID })
  const method = auth.methods[input.method]
  if (!method) throw new MethodNotFound({ providerID: input.providerID, method: input.method })
  return { auth, method }
}

export const prompts = fn(
  z.object({
    providerID: z.string(),
    method: z.number(),
    inputs: z.record(z.string(), z.string()).optional(),
    scope: Scope.optional(),
  }),
  async (input): Promise<Prompt[]> => {
    const { method } = await resolveAuthMethod(input)
    if (!method.prompts) return []
    const currentInputs = input.inputs ?? {}
    return method.prompts
      .filter((prompt) => !prompt.when || matchesWhen(prompt.when, currentInputs))
      .map((p): Prompt => {
        if (p.type === "select") {
          return {
            type: "select",
            key: p.key,
            message: p.message,
            selectValue: selectPromptValue(p),
            options: p.options,
          }
        }
        return {
          type: "text",
          key: p.key,
          message: p.message,
          placeholder: p.placeholder,
        }
      })
  },
)

export const ProviderNotFound = NamedError.create(
  "ProviderAuthProviderNotFound",
  z.object({ providerID: z.string() }),
)
export const MethodNotFound = NamedError.create(
  "ProviderAuthMethodNotFound",
  z.object({ providerID: z.string(), method: z.number() }),
)
export const MethodExecutionTypeMismatch = NamedError.create(
  "ProviderAuthMethodExecutionTypeMismatch",
  z.object({
    providerID: z.string(),
    method: z.number(),
    expected: z.enum(["api", "external"]),
    actual: z.enum(["oauth", "api", "external"]),
  }),
)
export const MethodAuthorizationTypeMismatch = NamedError.create(
  "ProviderAuthMethodAuthorizationTypeMismatch",
  z.object({
    providerID: z.string(),
    method: z.number(),
    expected: z.literal("oauth"),
    actual: z.enum(["api", "external"]),
  }),
)
export const AuthExecuteFailed = NamedError.create("ProviderAuthExecuteFailed", z.object({}))

export const OauthMissing = NamedError.create(
  "ProviderAuthOauthMissing",
  z.object({
    providerID: z.string(),
  }),
)
export const OauthCodeMissing = NamedError.create(
  "ProviderAuthOauthCodeMissing",
  z.object({
    providerID: z.string(),
  }),
)

export const OauthCallbackFailed = NamedError.create("ProviderAuthOauthCallbackFailed", z.object({}))

export const OauthFlowMismatch = NamedError.create(
  "ProviderAuthOauthFlowMismatch",
  z.object({
    providerID: z.string(),
    flowID: z.string(),
    expectedMethod: z.number(),
    method: z.number(),
  }),
)

export const OauthFlowAlreadySettled = NamedError.create(
  "ProviderAuthOauthFlowAlreadySettled",
  z.object({ providerID: z.string(), flowID: z.string(), state: z.string() }),
)

export const OauthFlowNotExecutable = NamedError.create(
  "ProviderAuthOauthFlowNotExecutable",
  z.object({ providerID: z.string(), flowID: z.string() }),
)
