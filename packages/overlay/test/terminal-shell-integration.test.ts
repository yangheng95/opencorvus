import { describe, expect, test } from "bun:test"
import { createCommandBlockTracker, parseOscShellMarker } from "../src/utils/terminal-shell-integration"

describe("terminal shell integration", () => {
  test("reads prompt boundaries and integer exit codes for OSC 133", () => {
    expect(["A", "B", "C", "D;0", "D;1", "D"].map(value => parseOscShellMarker(133, value))).toEqual([
      { kind: "prompt" }, { kind: "input" }, { kind: "execute" },
      { kind: "finish", exitCode: 0 }, { kind: "finish", exitCode: 1 }, { kind: "finish", exitCode: null },
    ])
  })

  test("merges submitted text and OSC 133 execution into one bounded block", () => {
    const tracker = createCommandBlockTracker({ maxOutputChars: 6 })
    tracker.recordSubmittedCommand("  bun test  ", 1)
    expect(tracker.latestBlock()).toMatchObject({ command: "bun test", source: "submitted", startedAt: 1, status: "running" })
    tracker.appendOutput("echo")
    tracker.handleOscMarker(parseOscShellMarker(133, "C"), 2)
    tracker.appendOutput("123456")
    tracker.appendOutput("\x1b[32mPASS\x1b[0m\r\n")
    tracker.handleOscMarker(parseOscShellMarker(133, "D;0"), 3)
    expect(tracker.listBlocks()).toEqual([{
      id: "1", command: "bun test", commandIdentified: true, output: "6PASS\n", exitCode: 0, source: "osc",
      status: "success", startedAt: 2, finishedAt: 3,
    }])
  })

  test("decodes OSC 633 command escapes once and separates the optional nonce", () => {
    const tracker = createCommandBlockTracker()
    tracker.handleOscMarker(parseOscShellMarker(633, "E;echo\\x20a\\x3b echo C:\\\\x3b;nonce"))
    tracker.handleOscMarker(parseOscShellMarker(633, "C"), 5)
    tracker.appendOutput("failure")
    tracker.handleOscMarker(parseOscShellMarker(633, "D;2"), 10)
    expect(tracker.latestBlock()).toMatchObject({
      command: "echo a; echo C:\\x3b", source: "osc", output: "failure", status: "error", exitCode: 2, finishedAt: 10,
    })
  })

  test("interactive replies belong to the running process until the shell prompt returns", () => {
    const tracker = createCommandBlockTracker()
    const prompt = "PS C:\\stage> "
    tracker.recordSubmittedCommand("Read-Host -Prompt Row", 10, prompt)
    tracker.appendOutput("Row: ", 11)
    expect(tracker.inputTarget("Row: ")).toBe("process")
    tracker.appendOutput("B12\r\nB12\r\n", 12)
    expect(tracker.inputTarget("")).toBe("process")
    tracker.appendOutput(prompt, 13)
    expect(tracker.inputTarget(prompt)).toBe("shell")
    tracker.recordSubmittedCommand("Get-Location", 14, prompt)
    expect(tracker.listBlocks()).toMatchObject([
      { command: "Get-Location", status: "running" },
      { command: "Read-Host -Prompt Row", output: "Row: B12\nB12\n", finishedAt: 13 },
    ])
  })

  test("recognizes the exact echoed prompt across writes and keeps the exit code unknown", () => {
    const tracker = createCommandBlockTracker()
    tracker.recordSubmittedCommand("echo done", 20, "project> ")
    tracker.appendOutput("done\r\npro", 21)
    tracker.appendOutput("ject> ", 22)
    expect(tracker.latestBlock()).toMatchObject({ command: "echo done", output: "done\n", exitCode: null, finishedAt: 22 })
  })

  test("keeps the latest 20 commands and the last 8,000 output characters by default", () => {
    const tracker = createCommandBlockTracker()
    for (let index = 0; index < 21; index++) tracker.recordSubmittedCommand("echo " + index)
    tracker.appendOutput("start" + "a".repeat(7999) + "!")
    expect(tracker.listBlocks()).toHaveLength(20)
    expect(tracker.listBlocks().at(-1)?.command).toBe("echo 1")
    expect(tracker.latestBlock()?.output).toBe("a".repeat(7999) + "!")
  })

  test("seals on the next prompt, retains newest submissions and resets history", () => {
    const tracker = createCommandBlockTracker({ maxBlocks: 2 })
    tracker.recordSubmittedCommand("first")
    tracker.recordSubmittedCommand("second", 10)
    tracker.appendOutput("hello")
    tracker.recordSubmittedCommand("   ", 11)
    tracker.handleOscMarker(parseOscShellMarker(133, "A"), 12)
    tracker.recordSubmittedCommand("third", 15)
    tracker.handleOscMarker(parseOscShellMarker(133, "D;1"), 16)
    expect(tracker.listBlocks()).toMatchObject([
      { command: "third", status: "error", exitCode: 1, finishedAt: 16 },
      { command: "second", finishedAt: 12, exitCode: null, output: "hello" },
    ])
    tracker.clear()
    expect(tracker.listBlocks()).toEqual([])
  })
})
