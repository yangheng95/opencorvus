import { type ProcessCommand } from "./contracts.js"

export function formatCommand(command: ProcessCommand): string {
  return [command.executable, ...command.args].join(" ")
}

export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

export function uniqueFailures(failures: readonly unknown[]): unknown[] {
  const ordered: unknown[] = []
  const seen = new Set<unknown>()
  const append = (failure: unknown) => {
    if (failure instanceof AggregateError) {
      for (const nested of failure.errors) append(nested)
      return
    }
    if (seen.has(failure)) return
    seen.add(failure)
    ordered.push(failure)
  }
  for (const failure of failures) append(failure)
  return ordered
}

export function combinedFailure(failures: readonly unknown[], message: string): unknown {
  const unique = uniqueFailures(failures)
  if (unique.length === 1) return unique[0]
  return new AggregateError(unique, message)
}

export function newOccurrenceID(): string {
  if (!globalThis.crypto?.randomUUID)
    throw new Error("The process facade requires crypto.randomUUID() for occurrence identity")
  return globalThis.crypto.randomUUID()
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return joined
}
