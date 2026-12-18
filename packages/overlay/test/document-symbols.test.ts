import { describe, expect, test } from "bun:test"
import { extractDocumentSymbols, filterDocumentSymbols } from "../src/utils/document-symbols"

describe("document symbols extractor and filter", () => {
  test("extracts classes, interfaces, types, functions, arrow functions, and exported constants from TypeScript", () => {
    const source = [
      "export interface UserProfile {",
      "  id: string",
      "}",
      "export type Role = 'admin' | 'member'",
      "export class AuthService {",
      "  async login() {}",
      "}",
      "export async function createSession(id: string) {",
      "  return id",
      "}",
      "const formatName = (name: string) => name.trim()",
      "export const DEFAULT_TIMEOUT = 5000",
    ].join("\n")

    const symbols = extractDocumentSymbols(source, "src/auth.ts")
    expect(symbols).toEqual([
      { name: "UserProfile", kind: "interface", line: 1, depth: 0 },
      { name: "Role", kind: "type", line: 4, depth: 0 },
      { name: "AuthService", kind: "class", line: 5, depth: 0 },
      { name: "createSession", kind: "function", line: 8, depth: 0 },
      { name: "formatName", kind: "function", line: 11, depth: 0 },
      { name: "DEFAULT_TIMEOUT", kind: "const", line: 12, depth: 0 },
    ])

    expect(filterDocumentSymbols(symbols, "session").map((s) => s.name)).toEqual(["createSession"])
    expect(filterDocumentSymbols(symbols, "interface").map((s) => s.name)).toEqual(["UserProfile"])
  })

  test("extracts Markdown headings while ignoring fenced code blocks", () => {
    const markdown = [
      "# Overview",
      "```md",
      "# Not a heading",
      "```",
      "## Architecture",
      "### Split Pane",
    ].join("\n")

    expect(extractDocumentSymbols(markdown, "README.md")).toEqual([
      { name: "Overview", kind: "heading", line: 1, depth: 0, detail: "H1" },
      { name: "Architecture", kind: "heading", line: 5, depth: 1, detail: "H2" },
      { name: "Split Pane", kind: "heading", line: 6, depth: 2, detail: "H3" },
    ])
  })

  test("extracts Python, Rust, Go, and JSON top-level symbols", () => {
    const py = "class Worker:\n    async def run(self):\n        pass\n"
    expect(extractDocumentSymbols(py, "worker.py")).toEqual([
      { name: "Worker", kind: "class", line: 1, depth: 0 },
      { name: "run", kind: "function", line: 2, depth: 1 },
    ])

    const rs = "pub struct Engine {}\npub async fn start() {}\n"
    expect(extractDocumentSymbols(rs, "main.rs")).toEqual([
      { name: "Engine", kind: "class", line: 1, depth: 0 },
      { name: "start", kind: "function", line: 2, depth: 0 },
    ])

    const go = "type Server struct{}\nfunc (s *Server) Start() {}\n"
    expect(extractDocumentSymbols(go, "server.go")).toEqual([
      { name: "Server", kind: "class", line: 1, depth: 0 },
      { name: "Start", kind: "function", line: 2, depth: 0 },
    ])

    const pkg = '{\n  "name": "demo",\n  "scripts": {\n    "dev": "vite"\n  }\n}\n'
    expect(extractDocumentSymbols(pkg, "package.json").map((s) => s.name)).toEqual(["name", "scripts"])
  })
})
