import { local } from "../interactive/i18n"

/** Decode one initialize receipt, including on a persistent event stream.
 * The fetch deadline bounds silence and the byte limit bounds busy peers. */
export async function decodeMcpInitialization(response: Response) {
  const { InitializeResultSchema, JSONRPCResponseSchema, JSONRPCNotificationSchema } = await import(
    "@modelcontextprotocol/sdk/types.js"
  )
  const { createParser } = await import("eventsource-parser")
  const invalid = () => new TypeError(local("Invalid MCP initialize response", "MCP 初始化响应无效"))
  const media = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
  const reader = response.body?.getReader()
  if (!reader) throw invalid()
  try {
    if (media !== "application/json" && media !== "text/event-stream") throw invalid()
    let result: ReturnType<typeof InitializeResultSchema.parse> | undefined
    function decode(data: string) {
      if (result || !data.trim()) return
      const value = JSON.parse(data)
      if (media === "text/event-stream" && JSONRPCNotificationSchema.safeParse(value).success) return
      const parsed = JSONRPCResponseSchema.safeParse(value)
      if (!parsed.success || parsed.data.id !== 1) throw invalid()
      if ("error" in parsed.data) throw new Error(parsed.data.error.message)
      result = InitializeResultSchema.parse(parsed.data.result)
    }
    const parser = media === "text/event-stream" ? createParser({ onEvent: (event) => decode(event.data) }) : undefined
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let bytes = 0
    let body = ""
    while (!result) {
      const { done, value } = await reader.read()
      bytes += value?.byteLength ?? 0
      if (bytes > 1024 * 1024) throw invalid()
      const text = decoder.decode(value, { stream: !done })
      if (parser) parser.feed(text)
      else body += text
      if (done) {
        if (!parser) decode(body)
        break
      }
    }
    if (!result) throw invalid()
    return result
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
