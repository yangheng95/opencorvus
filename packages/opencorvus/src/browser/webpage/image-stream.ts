// Embedded in the Node download script. All concurrent readers debit the
// same object synchronously between awaits, including partial failed reads.
export async function readImageStream(
  response: Response, maxBytes: number, budget: { remaining: number }, controller: AbortController,
) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("empty image response")
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    const declared = Number(response.headers.get("content-length"))
    if (declared > maxBytes) throw new RangeError("image exceeds per-image budget")
    if (declared > budget.remaining) throw new RangeError("image exceeds aggregate budget")
    while (true) {
      const next = await reader.read()
      if (next.done) break
      const bytes = next.value.byteLength
      if (bytes > budget.remaining) {
        budget.remaining = 0
        throw new RangeError("image exceeds aggregate budget")
      }
      budget.remaining -= bytes
      size += bytes
      if (size > maxBytes) throw new RangeError("image exceeds per-image budget")
      chunks.push(next.value)
    }
    if (!size) throw new Error("empty image response")
    return Buffer.concat(chunks, size)
  } catch (error) {
    controller.abort(error)
    await reader.cancel(error).catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
}
