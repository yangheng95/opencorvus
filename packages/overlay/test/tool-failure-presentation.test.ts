import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { getLocale, setLocale, setLocaleData } from "../src/utils/i18n"
import { toolFailurePresentation } from "../src/utils/tool.failure"

describe("toolFailurePresentation", () => {
  const previousLocale = getLocale()

  beforeAll(() => {
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
  })

  afterAll(async () => {
    await setLocale(previousLocale)
  })

  test("surfaces concise readable execution failure reason as headline instead of generic fallback", async () => {
    await setLocale("en-US")
    const result = toolFailurePresentation({
      kind: "tool-execution",
      name: "Error",
      message: "Error: oldString not found in content",
      originSite: "tool.edit",
      classification: "tool-execution",
    })
    expect(result.cancelled).toBe(false)
    expect(result.headline).toBe("oldString not found in content")
    expect(result.diagnostic).toContain("oldString not found in content")
  })

  test("preserves full multi-line message in body while keeping first clean line as headline", async () => {
    await setLocale("en-US")
    const result = toolFailurePresentation({
      kind: "tool-execution",
      name: "Error",
      message: "\u001b[31mError: HTTP 502 Bad Gateway\u001b[0m\nUpstream closed connection unexpectedly",
      originSite: "tool.webfetch",
      classification: "tool-execution",
    })
    expect(result.headline).toBe("HTTP 502 Bad Gateway")
    expect(result.message).toBe("Error: HTTP 502 Bad Gateway\nUpstream closed connection unexpectedly")
  })

  test("maps invalid arguments, permission denied, and stream interruption classifications explicitly", async () => {
    await setLocale("zh-CN")
    const invalid = toolFailurePresentation({
      kind: "tool-input-invalid",
      name: "ToolInputSchemaError",
      message: "path must be an absolute path",
      originSite: "tool.read",
      classification: "tool-input-invalid",
    })
    expect(invalid.headline).toBe("参数无效")
    expect(invalid.message).toBe("path must be an absolute path")

    const denied = toolFailurePresentation({
      kind: "tool-execution",
      name: "RejectedError",
      message: "User declined permission for bash",
      originSite: "permission.gate",
      classification: "tool-execution",
    })
    expect(denied.headline).toBe("权限已拒绝")
    expect(denied.message).toBe("User declined permission for bash")

    const interrupted = toolFailurePresentation({
      kind: "llm-activity",
      name: "StreamDisconnectedError",
      message: "Socket reset",
      originSite: "llm.stream",
      classification: "llm-activity",
    })
    expect(interrupted.headline).toBe("响应已中断")
    expect(interrupted.message).toBe("Socket reset")
  })

  test("falls back cleanly to localized tool failure summary when message is opaque", async () => {
    await setLocale("zh-CN")
    const opaque = toolFailurePresentation({
      kind: "tool-execution",
      name: "OpaqueToolError",
      message: "OpaqueToolError",
      originSite: "tool.run",
      classification: "tool-execution",
    })
    expect(opaque.headline).toBe("工具调用失败")
    expect(opaque.cancelled).toBe(false)
  })
})
