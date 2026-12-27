import { type ProcessByteSource, type ProcessRunRequest, type ProcessByteSink } from "./contracts.js"
import { concatBytes } from "./shared.js"

export async function collectOutput(
  source: ProcessByteSource,
  onActivity: () => void,
  retain: (chunk: Uint8Array) => Uint8Array | undefined,
  observe?: (chunk: Uint8Array) => void,
  chunks: Uint8Array[] = [],
): Promise<Uint8Array> {
  for await (const value of source) {
    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
    const kept = retain(chunk)
    if (kept?.byteLength) chunks.push(Uint8Array.from(kept))
    observe?.(Uint8Array.from(chunk))
    onActivity()
  }
  return concatBytes(chunks)
}

export async function outputFailure(output: Promise<Uint8Array>, onFailure: () => void): Promise<never> {
  try {
    await output
  } catch (error) {
    onFailure()
    throw error
  }
  return await new Promise<never>(() => undefined)
}

function inputValues(input: NonNullable<ProcessRunRequest["input"]>): AsyncIterable<Uint8Array> {
  if (typeof input !== "string" && !(input instanceof Uint8Array)) return input
  return (async function* () {
    yield typeof input === "string" ? new TextEncoder().encode(input) : input
  })()
}

export function startInput(
  sink: ProcessByteSink,
  input: NonNullable<ProcessRunRequest["input"]>,
  onActivity: () => void,
  onFailure: (error: unknown) => void,
): { cancel(): void } {
  const iterator = inputValues(input)[Symbol.asyncIterator]()
  let cancelled = false
  void (async () => {
    try {
      while (!cancelled) {
        const next = await iterator.next()
        if (next.done || cancelled) break
        if (!next.value.byteLength) continue
        await sink.write(next.value)
        onActivity()
      }
      if (!cancelled) await sink.close()
    } catch (error) {
      if (!cancelled) onFailure(error)
    }
  })()
  return {
    cancel() {
      if (cancelled) return
      cancelled = true
      // A producer may remain blocked in next() even after process exit.
      // Schedule both cleanup calls without letting a synchronous throw
      // interrupt physical handle disposal.
      void Promise.resolve().then(() => iterator.return?.()).catch(() => undefined)
      void Promise.resolve().then(() => sink.close()).catch(() => undefined)
    },
  }
}
