import { describe, expect, test } from "bun:test"
import { patchJsonc } from "../src/config/parse"
import { parseConfigPath, hasConfigPath, readConfigPath, resolveConfigPathKey } from "../src/cli/config-path"

describe("Round 46 Wave 214 backend Astra remediation contracts", () => {
  test("GD-01: patchJsonc deletes the sole setting with a trailing comma without leaving a stray comma", () => {
    const input = `{\n // user\n "username":"Gamma",\n}\n`
    const output = patchJsonc(input, { username: null })
    expect(output).not.toContain(",")
    expect(() => JSON.parse(output.replace(/\/\/.*\n/g, ""))).not.toThrow()
    expect(JSON.parse(output.replace(/\/\/.*\n/g, ""))).toEqual({})
  })

  test("GD-03: CLI config path resolves local_environment.variables keys case-insensitively on Windows", () => {
    const source = {
      local_environment: {
        name: "GD",
        variables: { gd_color: "blue" },
      },
    }
    const parsed = parseConfigPath("local_environment.variables.GD_COLOR")
    if (process.platform === "win32") {
      expect(hasConfigPath(source, parsed)).toBe(true)
      expect(readConfigPath(source, parsed)).toBe("blue")
      const resolved = resolveConfigPathKey(source, parsed)
      expect(resolved.segments[2]?.key).toBe("gd_color")
    }
  })
})
