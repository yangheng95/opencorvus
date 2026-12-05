import { expect, test } from "bun:test"
import { createRequire } from "node:module"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"

const { escape, minimatch } = createRequire(new URL("../package.json", import.meta.url))("minimatch")

test("shared matcher options retain each caller's exact case-sensitive and explicit case-folded selections", () => {
  const pattern = "release-cache-options.txt"
  const candidates = [pattern, pattern.toUpperCase()]
  minimatch(candidates[1], pattern, JSON.parse('{"__proto__":{"nocase":true}}'))
  expect(candidates.filter((candidate) => minimatch(candidate, pattern))).toEqual([pattern])
  expect(candidates.filter((candidate) => minimatch(candidate, pattern, { nocase: true }))).toEqual(candidates)
})

for (const windowsPathsNoEscape of [false, true]) {
  test(`escaped patterns select their exact literal filenames (Windows escaping: ${windowsPathsNoEscape})`, () => {
    const names = ["!secret.txt", "#notes.md", "x{a,b}"]
    const candidates = [...names, "secret.txt", "notes.md", "xa", "xb", "other.txt"]
    const options = { windowsPathsNoEscape, magicalBraces: true }
    for (const name of names) {
      expect(candidates.filter((candidate) => minimatch(candidate, escape(name, options), options))).toEqual([name])
    }
  })
}

for (const [mode, expected] of [
  ["pattern", { segments: 32_000, matched: true }],
  ["socket", { echo: "原始 WebSocket message", pong: "heartbeat", overflow: { client: 1006, server: 1006 } }],
] as const) {
  test(`the real Node dependency completes its bounded ${mode} contract`, async () => {
    const result = await promisify(execFile)(
      "node",
      [fileURLToPath(new URL("./fixture/dependency-pattern-socket-contract.mjs", import.meta.url)), mode],
      { timeout: 8_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    )
    expect(JSON.parse(result.stdout)).toMatchObject(expected)
  }, 15_000)
}
