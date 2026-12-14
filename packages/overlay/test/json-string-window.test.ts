import { describe, expect, test } from "bun:test"
import { jsonStringWindow } from "../src/utils/json-string-window"

describe("JSON string escape decoding in streamed argument prefixes", () => {
  test("decodes one layer across quotes, indentation, literal escapes and Unicode", () => {
    const code = 'const note = "线路";\r\n\treturn "\\n" + "\\\\n" + "🚀"'
    const encoded = JSON.stringify(code).slice(1, -1)
    const prefix = '{"args":[{"code":"'
    expect(jsonStringWindow(prefix + encoded, 1024)).toEqual({
      raw: prefix + encoded,
      readable: prefix + code,
    })
  })

  test("keeps an unfinished escape literal until its final digit arrives", () => {
    const start = '{"name":"\\u4e2'
    expect(jsonStringWindow(start, 100).readable).toBe(start)
    expect(jsonStringWindow(start + "d", 100).readable).toBe('{"name":"中')
    expect(jsonStringWindow(start + 'd\\q', 100).readable).toBe('{"name":"中\\q')
  })

  test("keeps a bounded prefix independent of later escapes and advances to the new tail on release", () => {
    const prefix = "abcd\\nxyz\\u4e"
    const more = prefix + "2d\\n1234567890"
    expect(jsonStringWindow(more, 9, prefix.length)).toEqual({ raw: "\\nxyz\\u4e", readable: "\nxyz\\u4e" })
    expect(jsonStringWindow(more, 9)).toEqual({ raw: "234567890", readable: "234567890" })
    expect(jsonStringWindow("ok", 9, prefix.length)).toEqual({ raw: "ok", readable: "ok" })
  })

  test("uses only complete tokens at the left edge, including escaped backslashes", () => {
    const source = "path\\u4e2d\\nabc"
    expect(jsonStringWindow(source, 8)).toEqual({ raw: "e2d\\nabc", readable: "\nabc" })
    expect(jsonStringWindow(source, 4)).toEqual({ raw: "nabc", readable: "abc" })
    for (let pairs = 1; pairs <= 8; pairs++) {
      const slashes = "\\".repeat(2 * pairs)
      expect(jsonStringWindow(slashes + "nabc", 5).readable).toBe("nabc")
      expect(jsonStringWindow(slashes + "\\nabc", 5).readable).toBe("\nabc")
    }
  })

  test("preserves complete pairs across Unicode escape and UTF-16 cuts", () => {
    expect(jsonStringWindow("go\\ud83d", 20).readable).toBe("go")
    expect(jsonStringWindow("go\\ud83d\\ude80", 20).readable).toBe("go🚀")
    expect(jsonStringWindow("go\\ud83d\\ude80!", 7).readable).toBe("!")
    expect(jsonStringWindow("go🚀!", 2).readable).toBe("!")
    expect(jsonStringWindow("go🚀!", 3).readable).toBe("🚀!")
  })
})
