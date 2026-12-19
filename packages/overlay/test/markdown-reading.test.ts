import { expect, test } from "bun:test"
import { interpolateReading, readingEcho, readingStats, readableMarkdown } from "../src/utils/markdown-reading"
import { lexMarkdown } from "../src/utils/markdown"

test("interpolates both directions and consumes one programmatic echo per generation", () => {
  const anchors = [{ source: 0, preview: 0 }, { source: 100, preview: 200 }, { source: 200, preview: 600 }]
  expect(interpolateReading(anchors, "source", 125)).toBe(300)
  expect(interpolateReading(anchors, "preview", 300)).toBe(125)
  const echo = readingEcho()
  const id = echo.takeOver()
  echo.expect("preview", 300, id)
  expect([echo.consume("preview", 300), echo.consume("preview", 300)]).toEqual([true, false])
  echo.expect("source", 125, id)
  echo.takeOver()
  expect(echo.consume("source", 125) ? "echo" : "user").toBe("user")
})

test("counts readable words, graphemes and rounded minutes", () => {
  expect(readingStats(" \n", "zh-CN")).toEqual({ words: 0, characters: 0, minutes: 0 })
  const text = lexMarkdown("# **one** e\u0301 👨‍👦", false).map(readableMarkdown).join("\n")
  expect(readingStats(text, "en-US")).toEqual({ words: 2, characters: 5, minutes: 1 })
  expect(readingStats("word ".repeat(201), "en-US").minutes).toBe(2)
})
