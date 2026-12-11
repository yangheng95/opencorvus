import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { parseFrontmatter, stringifyFrontmatter } from "../src/util/frontmatter"
import { safeStringify, sanitizeMessage } from "../src/util/log-safety"
import { which, whichAsync } from "../src/util/which"
import { tmpdir } from "./fixture/fixture"

describe("Round 14: util/frontmatter safe engine contract", () => {
  test("parses YAML and JSON frontmatter while rejecting JavaScript engines without code execution", () => {
    const yamlEncoded = stringifyFrontmatter("body\n", { name: "safe-skill", tags: ["yaml"] })
    const yamlParsed = parseFrontmatter(yamlEncoded)
    const jsonParsed = parseFrontmatter('---json\n{"name":"json-skill","version":2}\n---\ncontent\n')

    expect(yamlParsed.data).toEqual({ name: "safe-skill", tags: ["yaml"] })
    expect(yamlParsed.content).toBe("body\n")
    expect(jsonParsed.data).toEqual({ name: "json-skill", version: 2 })
    expect(jsonParsed.content).toBe("content\n")

    const key = `__opencorvus_round14_fm_${randomUUID().replaceAll("-", "_")}`
    const g = globalThis as Record<string, unknown>
    g[key] = false
    try {
      for (const lang of ["js", "JS", "javascript", "JavaScript"]) {
        const malicious = `---${lang}\n(() => { globalThis[${JSON.stringify(key)}] = true; return { ok: true }; })()\n---\nbody`
        expect(() => parseFrontmatter(malicious)).toThrow("JavaScript frontmatter execution is disabled")
      }
      expect(g[key]).toBe(false)
    } finally {
      delete g[key]
    }
  })

  test("normalizes non-mapping YAML and JSON frontmatter values to an empty record", () => {
    const cases = [
      "---\njust a scalar string\n---\nbody\n",
      "---\n- item1\n- item2\n---\nbody\n",
      "---\n2026-12-11\n---\nbody\n",
      "---json\nnull\n---\nbody\n",
      '---json\n["a","b"]\n---\nbody\n',
      '---json\n"scalar"\n---\nbody\n',
    ]
    for (const source of cases) {
      const parsed = parseFrontmatter(source)
      expect(parsed.data).toEqual({})
      expect(parsed.content).toBe("body\n")
    }
  })
})

describe("Round 14: util/log-safety serialization and sanitization contract", () => {
  test("safeStringify preserves shared non-circular DAG references while marking true cycles", () => {
    const shared = { id: "node-1", count: 2 }
    const dag = { first: shared, second: shared, list: [shared, shared] }

    const selfCycle: Record<string, unknown> = { name: "root" }
    selfCycle.self = selfCycle

    const indirectA: Record<string, unknown> = { name: "a" }
    const indirectB: Record<string, unknown> = { name: "b", parent: indirectA }
    indirectA.child = indirectB

    const throwing = {
      get boom(): string {
        throw new TypeError("getter boom")
      },
    }

    function namedHandler() {}

    expect(JSON.parse(safeStringify(dag))).toEqual({
      first: { id: "node-1", count: 2 },
      second: { id: "node-1", count: 2 },
      list: [
        { id: "node-1", count: 2 },
        { id: "node-1", count: 2 },
      ],
    })
    expect(JSON.parse(safeStringify(selfCycle))).toEqual({ name: "root", self: "[Circular]" })
    expect(JSON.parse(safeStringify(indirectA))).toEqual({
      name: "a",
      child: { name: "b", parent: "[Circular]" },
    })
    expect(JSON.parse(safeStringify({ big: 42n, fn: namedHandler, anon: () => {} }))).toEqual({
      big: "42n",
      fn: "[Function: namedHandler]",
      anon: "[Function: anon]",
    })
    expect(safeStringify(undefined)).toBe("undefined")
    expect(safeStringify(throwing)).toBe("[unstringifiable: TypeError]")
  })

  test("sanitizeMessage escapes control chars and Unicode line separators and survives non-primitive-convertible inputs", () => {
    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { key: "value" })
    const throwingToString = {
      ok: true,
      toString() {
        throw new Error("cannot stringify")
      },
    }

    expect({
      controls: sanitizeMessage("a\nb\rc\td\x1b[31m\x7f"),
      unicodeSeparators: sanitizeMessage("line1\u2028line2\u2029line3"),
      nullProto: sanitizeMessage(nullProto),
      throwingToString: sanitizeMessage(throwingToString),
      symbol: sanitizeMessage(Symbol("tok")),
    }).toEqual({
      controls: "a\\x0ab\\x0dc\\x09d\\x1b[31m\\x7f",
      unicodeSeparators: "line1\\u2028line2\\u2029line3",
      nullProto: '{"key":"value"}',
      throwingToString: '{"ok":true,"toString":"[Function: toString]"}',
      symbol: "Symbol(tok)",
    })
  })
})

describe("Round 14: util/which env isolation and case-insensitive lookup contract", () => {
  test("resolves lowercase path/pathext keys and does not leak ambient PATH on isolated env", async () => {
    await using root = await tmpdir()
    const command = `round14-bin-${randomUUID()}`
    const ext = process.platform === "win32" ? ".CMD" : ""
    const filepath = path.join(root.path, command + ext)
    await fs.writeFile(filepath, "echo ok\n", { mode: 0o755 })

    const lowercaseEnv = { path: root.path, pathext: ".CMD;.EXE" }
    const syncResolved = which(command, lowercaseEnv)
    const asyncResolved = await whichAsync(command, lowercaseEnv)

    const isolatedEmptyObj = {
      sync: which("git", {}),
      async: await whichAsync("git", {}),
    }
    const isolatedEmptyPath = {
      sync: which("git", { PATH: "" }),
      async: await whichAsync("git", { PATH: "" }),
    }
    const emptyCommand = {
      sync: which(""),
      async: await whichAsync(""),
    }
    const directPathUnderEmptyEnv = {
      sync: which(filepath, {}),
      async: await whichAsync(filepath, {}),
    }

    expect({
      syncResolved,
      asyncResolved,
      isolatedEmptyObj,
      isolatedEmptyPath,
      emptyCommand,
      directPathUnderEmptyEnv,
    }).toEqual({
      syncResolved: filepath,
      asyncResolved: filepath,
      isolatedEmptyObj: { sync: null, async: null },
      isolatedEmptyPath: { sync: null, async: null },
      emptyCommand: { sync: null, async: null },
      directPathUnderEmptyEnv: { sync: filepath, async: filepath },
    })
  })
})
