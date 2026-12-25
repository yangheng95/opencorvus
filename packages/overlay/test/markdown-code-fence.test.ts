import { expect, test } from "bun:test"
import { resolveCodeFenceLanguage } from "../src/utils/markdown"

test("preserves declared fence language for unregistered languages while enabling hljs for registered ones", () => {
  expect(resolveCodeFenceLanguage("mermaid")).toEqual({
    displayLanguage: "mermaid",
    highlightLanguage: null,
  })
  expect(resolveCodeFenceLanguage("toml title=Cargo.toml")).toEqual({
    displayLanguage: "toml",
    highlightLanguage: null,
  })
  expect(resolveCodeFenceLanguage("ts")).toEqual({
    displayLanguage: "ts",
    highlightLanguage: "ts",
  })
  expect(resolveCodeFenceLanguage("   ")).toEqual({
    displayLanguage: "",
    highlightLanguage: null,
  })
})
