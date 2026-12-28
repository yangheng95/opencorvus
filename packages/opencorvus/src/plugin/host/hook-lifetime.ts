import type { PluginHookContext } from "@opencorvus-ai/plugin"
import { ZodObject, ZodType } from "zod"
import { abortAfterAny, awaitWithAbort } from "@/util/abort"

const HOOK_TIMEOUT_MS = 5_000

export class PluginHookError extends Error {
  override readonly name = "PluginHookError"
  constructor(
    readonly code: "PLUGIN_HOOK_TIMEOUT" | "PLUGIN_HOOK_CANCELLED",
    readonly hook: string,
    cause?: unknown,
  ) {
    super(`Plugin hook ${hook} ${code === "PLUGIN_HOOK_TIMEOUT" ? "deadline exceeded" : "cancelled"}`, { cause })
  }
}

/** One owner per generation. Only the bounded waits are part of its drain. */
export class PluginHookLifetime {
  private readonly owner = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  readonly signal: AbortSignal

  constructor(parent?: AbortSignal) {
    this.signal = parent ? AbortSignal.any([parent, this.owner.signal]) : this.owner.signal
  }

  async run<T>(
    hook: string,
    invoke: (context: PluginHookContext) => T | Promise<T>,
    ...owners: AbortSignal[]
  ): Promise<T> {
    const owner = AbortSignal.any([this.signal, ...owners])
    if (owner.aborted) throw new PluginHookError("PLUGIN_HOOK_CANCELLED", hook, owner.reason)
    const deadline = Date.now() + HOOK_TIMEOUT_MS
    const budget = abortAfterAny(HOOK_TIMEOUT_MS, owner)
    const call = new AbortController()
    const cancel = () => call.abort(owner.aborted
      ? new PluginHookError("PLUGIN_HOOK_CANCELLED", hook, owner.reason)
      : new PluginHookError("PLUGIN_HOOK_TIMEOUT", hook))
    budget.signal.addEventListener("abort", cancel, { once: true })
    const signal = call.signal
    const operation = awaitWithAbort(Promise.resolve().then(() => {
      signal.throwIfAborted()
      return invoke({ signal, deadline })
    }), signal)
    this.pending.add(operation)
    try {
      const result = await operation
      // A synchronous callback can return after its deadline before timers run.
      if (Date.now() >= deadline) cancel()
      signal.throwIfAborted()
      return result
    } finally {
      this.pending.delete(operation)
      budget.signal.removeEventListener("abort", cancel)
      budget.clearTimeout()
      call.abort()
    }
  }

  transform<Input, Output>(
    hook: string,
    input: Input,
    output: Output,
    invoke: (input: Input, draft: Output, context: PluginHookContext) => unknown,
    ...owners: AbortSignal[]
  ) {
    const carriesSignal = input && typeof input === "object" && "abortSignal" in input
    if (carriesSignal && input.abortSignal instanceof AbortSignal) owners.push(input.abortSignal)
    return this.run(hook, async context => {
      const draft = copyHookOutput(output)
      const request = carriesSignal ? { ...input, abortSignal: context.signal } : input
      await invoke(request, draft, context)
      context.signal.throwIfAborted()
      // A callback can keep references, even from an abort listener on normal return.
      return copyHookOutput(draft)
    }, ...owners)
  }

  async retire() {
    this.owner.abort()
    await Promise.allSettled(this.pending)
  }
}

/** Tool schemas carry executable validators. Clone them through Zod's immutable
 * schema API while isolating the other, structured data in the same output. */
function copyHookOutput<T>(output: T): T {
  if (output && typeof output === "object" && "parameters" in output && output.parameters instanceof ZodType) {
    const { parameters, ...data } = output
    // Zod's default clone shares its definition and the object's mutable
    // shape. Keep validator behavior and metadata, but give each call its own fields.
    const definition = parameters instanceof ZodObject
      ? { ...parameters.def, shape: { ...parameters.shape } }
      : { ...parameters.def }
    return { ...structuredClone(data), parameters: parameters.clone(definition, { parent: true }) } as T
  }
  return structuredClone(output)
}

function replaceFields(target: object, value: object) {
  for (const key of Object.keys(target)) {
    if (!Object.hasOwn(value, key)) Reflect.deleteProperty(target, key)
  }
  if (Array.isArray(target) && Array.isArray(value)) target.length = value.length
  Object.assign(target, value)
}

export function publishHookOutput<T>(target: T, value: T): T {
  if (target === value || !target || typeof target !== "object" || !value || typeof value !== "object") return target
  // Lifecycle callers retain these sinks across dispatch.
  for (const key of ["feedback", "stopControl"]) {
    const sink: unknown = Reflect.get(target, key)
    const result: unknown = Reflect.get(value, key)
    if (sink && typeof sink === "object" && result && typeof result === "object") {
      replaceFields(sink, result)
      Reflect.set(value, key, sink)
    }
  }
  replaceFields(target, value)
  return target
}
