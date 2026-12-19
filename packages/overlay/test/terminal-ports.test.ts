import { describe, expect, test } from "bun:test"
import {
  clearDetectedPortsForTerminal, detectedPortsForDirectory, detectedPortsForTerminal,
  dismissDetectedPort, recordDetectedPorts,
} from "../src/services/detected-ports"
import { createTerminalLineScanner, extractLocalServersFromText, normalizeDetectedLocalUrl } from "../src/utils/terminal-ports"

describe("terminal development servers", () => {
  test("keeps the latest local path per protocol and port among mixed links", () => {
    const text = [
      "Local: http://127.0.0.1:3000/ docs: https://example.org:8080",
      "http://localhost:5173/ http://[::1]:3100/api https://localhost:8443",
      "http://localhost:5173/app?q=a#top https://api.localhost:443/docs",
      "http://localhost.evil.com:3000 http://localhost:65536 http://localhost:0 http://user@localhost:8888",
    ].join("\n")
    expect(extractLocalServersFromText(text).map(entry => entry.url)).toEqual([
      "http://127.0.0.1:3000", "http://localhost:5173/app?q=a#top", "http://[::1]:3100/api",
      "https://localhost:8443", "https://api.localhost/docs",
    ])
  })

  test("rewrites wildcard listeners and resolves default localhost ports", () => {
    expect(normalizeDetectedLocalUrl("http://0.0.0.0:4000")).toEqual({
      protocol: "http", host: "localhost", port: 4000, url: "http://localhost:4000",
    })
    expect(normalizeDetectedLocalUrl("https://[::]:65535/path")).toEqual({
      protocol: "https", host: "localhost", port: 65535, url: "https://localhost:65535/path",
    })
    expect(extractLocalServersFromText("http://localhost https://localhost/").map(s => s.port)).toEqual([80, 443])
    expect(extractLocalServersFromText("0.0.0.0:4000\nLocal: demo.localhost:5000/docs").map(s => s.url))
      .toEqual(["http://localhost:4000", "http://demo.localhost:5000/docs"])
  })

  test("reads colored listening messages in emission order", () => {
    expect(extractLocalServersFromText([
      "listening on port \x1b[32m5173\x1b[0m", "Local: http://127.0.0.1:3000/",
      "listening on :8080", "started on 127.0.0.1:4173", "server running at localhost:8000",
    ].join("\r\n")).map(entry => entry.url)).toEqual([
      "http://localhost:5173", "http://127.0.0.1:3000", "http://localhost:8080",
      "http://localhost:4173", "http://localhost:8000",
    ])
  })

  test("joins split URLs across chunks and bounds the partial line", () => {
    const lines: string[] = []
    const scanner = createTerminalLineScanner(line => lines.push(line))
    scanner.push("Local: \x1b[32mhttp://loc")
    scanner.push("alhost:517")
    scanner.push("3/ui\x1b[0m\r")
    scanner.push("\nsecond\rthird\n" + "x".repeat(5000))
    scanner.push("\n")
    expect(lines).toEqual(["Local: \x1b[32mhttp://localhost:5173/ui\x1b[0m", "second", "third", "x".repeat(4096)])
    expect(extractLocalServersFromText(lines[0]!)[0]?.url).toBe("http://localhost:5173/ui")
  })

  test("projects one latest address per workspace and releases each pane independently", () => {
    function report(directory: string, terminalTabID: string, paneIndex: 0 | 1, path: string) {
      recordDetectedPorts({ directory, terminalTabID, paneIndex, terminalTitle: "Shell",
        servers: extractLocalServersFromText(`http://localhost:4000/${path}`) })
    }
    try {
      report("/a", "a1", 0, "primary")
      report("/a", "a1", 1, "secondary")
      report("/a", "a2", 0, "another")
      report("/b", "b1", 0, "other")
      expect(detectedPortsForTerminal("a1").map(item => item.url)).toEqual(["http://localhost:4000/secondary"])
      expect(detectedPortsForDirectory("/a").map(item => item.url)).toEqual(["http://localhost:4000/another"])
      clearDetectedPortsForTerminal("a2")
      clearDetectedPortsForTerminal("a1", 1)
      expect(detectedPortsForDirectory("/a")[0]?.url).toBe("http://localhost:4000/primary")
      dismissDetectedPort("/a", "http://localhost:4000")
      expect(["/a", "/b"].flatMap(detectedPortsForDirectory).map(item => item.url)).toEqual(["http://localhost:4000/other"])
    } finally {
      for (const id of ["a1", "a2", "b1"]) clearDetectedPortsForTerminal(id)
    }
  })
})
