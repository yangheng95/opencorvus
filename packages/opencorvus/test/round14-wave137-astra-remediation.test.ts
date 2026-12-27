import { describe, expect, test } from "bun:test"
import { Patch } from "../src/patch"
import { Config } from "../src/config/config"
import { validateModelSelection } from "../src/cli/execution/run"
import { selectSession } from "../src/cli/execution/session"
import { ModelNotFoundError } from "../src/provider/provider-declarations"
import { ProviderProtocolError } from "../src/provider/protocol-resolver"
import type { Target } from "../src/cli/execution/target"

describe("Round 14 Wave 137 — Patch indented anchor & trailing newline contracts (BE-02, BE-04)", () => {
  test("parsePatch preserves leading indentation after @@ delimiter and clears whitespace-only context", () => {
    const parsed = Patch.parsePatch(
      [
        "*** Begin Patch",
        "*** Update File: demo.yaml",
        "@@     item:",
        "-        color: red",
        "+        color: blue",
        "@@   ",
        "-tail",
        "+TAIL",
        "*** End Patch",
      ].join("\n"),
    )
    expect(parsed.hunks).toHaveLength(1)
    const hunk = parsed.hunks[0]!
    expect(hunk.type).toBe("update")
    if (hunk.type !== "update") throw new Error("expected update hunk")
    expect(hunk.chunks[0]?.change_context).toBe("    item:")
    expect(hunk.chunks[1]?.change_context).toBeUndefined()
  })

  test("indented @@ anchor updates the exact indented block for both LF and CRLF inputs", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: alpha-anchor.txt",
      "@@     item:",
      "-        color: red",
      "+        color: blue",
      "*** End Patch",
    ].join("\n")
    const hunk = Patch.parsePatch(patch).hunks[0]!
    if (hunk.type !== "update") throw new Error("expected update hunk")

    const lfOriginal = "parent:\n    item:\n        color: red\nitem:\n    color: red\n"
    expect(Patch.deriveNewContentsFromContent("alpha-anchor.txt", lfOriginal, hunk.chunks)).toBe(
      "parent:\n    item:\n        color: blue\nitem:\n    color: red\n",
    )

    const crlfOriginal = "parent:\r\n    item:\r\n        color: red\r\nitem:\r\n    color: red\r\n    count: 1\r\n"
    expect(Patch.deriveNewContentsFromContent("alpha-anchor.txt", crlfOriginal, hunk.chunks)).toBe(
      "parent:\r\n    item:\r\n        color: blue\r\nitem:\r\n    color: red\r\n    count: 1\r\n",
    )
  })

  test("unindented @@ anchor selects matching unindented block and indented anchor rejects mismatched fallback", () => {
    const unindentedPatch = Patch.parsePatch(
      [
        "*** Begin Patch",
        "*** Update File: alpha.txt",
        "@@ item:",
        "-    color: red",
        "+    color: green",
        "*** End Patch",
      ].join("\n"),
    ).hunks[0]!
    if (unindentedPatch.type !== "update") throw new Error("expected update hunk")
    const source = "parent:\n    item:\n        color: red\nitem:\n    color: red\n"
    expect(Patch.deriveNewContentsFromContent("alpha.txt", source, unindentedPatch.chunks)).toBe(
      "parent:\n    item:\n        color: red\nitem:\n    color: green\n",
    )

    const mismatchPatch = Patch.parsePatch(
      [
        "*** Begin Patch",
        "*** Update File: alpha.txt",
        "@@     item:",
        "-        color: red",
        "+        color: blue",
        "*** End Patch",
      ].join("\n"),
    ).hunks[0]!
    if (mismatchPatch.type !== "update") throw new Error("expected update hunk")
    const mismatchSource = "item:\n    color: red\nparent:\n    item:\n        color: green\n"
    expect(() => Patch.deriveNewContentsFromContent("alpha.txt", mismatchSource, mismatchPatch.chunks)).toThrow(
      "Failed to find expected lines in alpha.txt",
    )
  })

  test("equivalent EOF deletions produce identical trailing bytes for unterminated, terminated, BOM, and mixed endings", () => {
    const hunks = [
      ["*** Begin Patch", "*** Update File: f.txt", "@@", "-drop", "*** End of File", "*** End Patch"],
      ["*** Begin Patch", "*** Update File: f.txt", "@@", " keep", "-drop", "*** End of File", "*** End Patch"],
      [
        "*** Begin Patch",
        "*** Update File: f.txt",
        "@@",
        "-keep",
        "-drop",
        "+keep",
        "*** End of File",
        "*** End Patch",
      ],
    ].map((lines) => {
      const h = Patch.parsePatch(lines.join("\n")).hunks[0]!
      if (h.type !== "update") throw new Error("expected update hunk")
      return h.chunks
    })

    for (const chunks of hunks) {
      expect(Patch.deriveNewContentsFromContent("f.txt", "keep\r\ndrop", chunks)).toBe("keep")
      expect(Patch.deriveNewContentsFromContent("f.txt", "keep\ndrop", chunks)).toBe("keep")
      expect(Patch.deriveNewContentsFromContent("f.txt", "\uFEFFkeep\r\ndrop", chunks)).toBe("\uFEFFkeep")
      expect(Patch.deriveNewContentsFromContent("f.txt", "keep\r\ndrop\r\n", chunks)).toBe("keep\r\n")
      expect(Patch.deriveNewContentsFromContent("f.txt", "keep\ndrop\n", chunks)).toBe("keep\n")
    }

    const mixedEdit = Patch.parsePatch(
      ["*** Begin Patch", "*** Update File: m.txt", "@@", "-a", "-b", "+A", "+B", "*** End Patch"].join("\n"),
    ).hunks[0]!
    if (mixedEdit.type !== "update") throw new Error("expected update hunk")
    expect(Patch.deriveNewContentsFromContent("m.txt", "a\r\nb\nc", mixedEdit.chunks)).toBe("A\r\nB\nc")

    const deleteAll = Patch.parsePatch(
      ["*** Begin Patch", "*** Update File: d.txt", "@@", "-keep", "-drop", "*** End Patch"].join("\n"),
    ).hunks[0]!
    if (deleteAll.type !== "update") throw new Error("expected update hunk")
    expect(Patch.deriveNewContentsFromContent("d.txt", "keep\r\ndrop", deleteAll.chunks)).toBe("")
  })
})

describe("Round 14 Wave 137 — Override-role prompt_append rejection (BE-03)", () => {
  test("Config.Overlay and Config.Info reject non-null prompt_append on override-mode coding role", () => {
    const overlayResult = Config.Overlay.safeParse({
      agent: { coding: { prompt_append: "Use periwinkle." } },
    })
    expect(overlayResult.success).toBe(false)
    if (!overlayResult.success) {
      expect(overlayResult.error.issues[0]?.path).toEqual(["agent", "coding", "prompt_append"])
      expect(overlayResult.error.issues[0]?.message).toBe(
        "configOverlay.agent.coding.prompt_append is invalid for override-mode agents; use prompt.",
      )
    }

    const infoResult = Config.Info.safeParse({
      agent: { coding: { prompt_append: "Use periwinkle." } },
    })
    expect(infoResult.success).toBe(false)
    if (!infoResult.success) {
      expect(infoResult.error.issues[0]?.path).toEqual(["agent", "coding", "prompt_append"])
      expect(infoResult.error.issues[0]?.message).toBe(
        "config.agent.coding.prompt_append is invalid for override-mode agents; use prompt.",
      )
    }
  })

  test("Config.Overlay preserves null deletion for coding.prompt_append and accepts override prompt", () => {
    expect(Config.Overlay.safeParse({ agent: { coding: { prompt_append: null } } }).success).toBe(true)
    expect(Config.Overlay.safeParse({ agent: { coding: { prompt: "Custom coding prompt." } } }).success).toBe(true)
    expect(Config.Info.safeParse({ agent: { coding: { prompt: "Custom coding prompt." } } }).success).toBe(true)
  })
})

describe("Round 14 Wave 137 — CLI pre-create model selection validation (BF-03)", () => {
  function createMockTarget(opts: {
    connected?: string[]
    all?: Array<{ id: string; models: Record<string, unknown> }>
    issues?: Array<{
      phase: string
      code?: "PROVIDER_PROTOCOL_UNSUPPORTED" | "PROVIDER_PROTOCOL_AUTH_CONFLICT"
      providerID?: string
      modelID?: string
      message: string
    }>
    onCreate?: () => void
  }): Target {
    const created: Array<{ id: string; directory: string; title: string }> = []
    const target: Target = {
      directory: "/tmp/demo",
      remote: false,
      at(directory: string) {
        return { ...target, directory }
      },
      sdk: {
        provider: {
          list: async () => ({
            data: {
              all: opts.all ?? [
                { id: "mock-provider", models: { "gpt-5": {}, "gpt-5-mini": {} } },
                { id: "disconnected-provider", models: { hidden: {} } },
              ],
              default: { "mock-provider": "gpt-5" },
              connected: opts.connected ?? ["mock-provider"],
              accountUsage: {},
              issues: opts.issues ?? [],
            },
          }),
        },
        session: {
          create: async (body: { title?: string }) => {
            opts.onCreate?.()
            const row = {
              id: `ses_${created.length + 1}`,
              directory: "/tmp/demo",
              title: body.title ?? "",
              kind: "assistant",
              time: { created: 1, updated: 1 },
            }
            created.push(row)
            return { data: row }
          },
        },
      } as unknown as Target["sdk"],
    }
    return target
  }

  test("validateModelSelection accepts connected provider/model and reports ModelNotFoundError with suggestions", async () => {
    const target = createMockTarget({})
    await expect(validateModelSelection(target, "mock-provider/gpt-5")).resolves.toBeUndefined()

    const missingModel = await validateModelSelection(target, "mock-provider/gpt5").catch((error) => error)
    expect(missingModel).toBeInstanceOf(ModelNotFoundError)
    expect(missingModel.data.providerID).toBe("mock-provider")
    expect(missingModel.data.modelID).toBe("gpt5")
    expect(missingModel.data.suggestions).toContain("gpt-5")

    const disconnectedProvider = await validateModelSelection(target, "disconnected-provider/hidden").catch(
      (error) => error,
    )
    expect(disconnectedProvider).toBeInstanceOf(ModelNotFoundError)
    expect(disconnectedProvider.data.providerID).toBe("disconnected-provider")
    expect(disconnectedProvider.data.modelID).toBe("hidden")

    const protocolConflictTarget = createMockTarget({
      issues: [
        {
          phase: "model.protocol",
          code: "PROVIDER_PROTOCOL_UNSUPPORTED",
          providerID: "mock-provider",
          modelID: "bad-proto",
          message: "mock-provider cannot use anthropic-messages",
        },
      ],
    })
    await expect(validateModelSelection(protocolConflictTarget, "mock-provider/bad-proto")).rejects.toBeInstanceOf(
      ProviderProtocolError,
    )
  })

  test("selectSession aborts before session.create on invalid --model and creates session once valid", async () => {
    const events: string[] = []
    const target = createMockTarget({
      onCreate: () => events.push("session.create"),
    })

    const rejected = await selectSession(target, { title: "Bad Model Run" }, undefined, async (candidate) => {
      events.push("validate:invalid")
      await validateModelSelection(candidate, "mock-provider/does-not-exist")
    }).catch((error) => error)

    expect(rejected).toBeInstanceOf(ModelNotFoundError)
    expect(events).toEqual(["validate:invalid"])

    const accepted = await selectSession(target, { title: "Good Model Run" }, undefined, async (candidate) => {
      events.push("validate:valid")
      await validateModelSelection(candidate, "mock-provider/gpt-5")
    })

    expect(accepted.session.id).toBe("ses_1")
    expect(events).toEqual(["validate:invalid", "validate:valid", "session.create"])
  })
})
