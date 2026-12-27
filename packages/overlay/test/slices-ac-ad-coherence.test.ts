import { describe, expect, test } from "bun:test"
import { parseComposerCommand } from "../src/utils/composer-command"
import {
  applyComposerSlashOption,
  buildComposerSlashOptions,
  classifyComposerCommandError,
  filterComposerSlashOptions,
  findComposerSlashQuery,
} from "../src/services/composer-command"
import { ApiError } from "../src/services/api"
import { isPendingDefaultConversationTitle } from "../src/utils/session-title"

describe("Slices AC-AD Overlay pure-logic coherence contracts", () => {
  test("AD-01 & AD-02: slash command parsing, query detection, filtering, insertion, and structured errors", () => {
    expect(parseComposerCommand("/deploy-check staging")).toEqual({
      kind: "slash",
      name: "deploy-check",
      arguments: "staging",
      text: "/deploy-check staging",
    })
    expect(parseComposerCommand("/nested/local a b")).toEqual({
      kind: "slash",
      name: "nested/local",
      arguments: "a b",
      text: "/nested/local a b",
    })
    expect(parseComposerCommand("/aclab:greet world")).toEqual({
      kind: "slash",
      name: "aclab:greet",
      arguments: "world",
      text: "/aclab:greet world",
    })
    expect(parseComposerCommand("/side quick question")).toEqual({
      kind: "side",
      text: "quick question",
    })
    expect(parseComposerCommand("// comment line")).toEqual({
      kind: "message",
      text: "// comment line",
    })

    const query = findComposerSlashQuery("/dep", 4)
    expect(query).toEqual({ start: 0, end: 4, query: "dep" })
    expect(findComposerSlashQuery("/deploy-check staging", 21)).toBeNull()
    expect(findComposerSlashQuery("hello /dep", 10)).toBeNull()
    expect(findComposerSlashQuery("//dep", 5)).toBeNull()

    const options = buildComposerSlashOptions({
      local: [
        { name: "side", description: "Ask in side chat" },
        { name: "fork", description: "Fork conversation" },
      ],
      server: [
        { name: "deploy-check", description: "Run deploy verification", hints: ["$ARGUMENTS"] },
        { name: "greet", description: "Greet user", hints: ["$1", "$2"] },
        { name: "aclab:prompt", description: "MCP prompt", hints: ["$1"], arguments: [{ name: "who", required: true }] },
      ],
    })
    const filtered = filterComposerSlashOptions("dep", options)
    expect(filtered.map((item) => item.name)).toEqual(["deploy-check"])
    expect(filtered[0]!.argumentHint).toBe("$ARGUMENTS")

    const inserted = applyComposerSlashOption("/dep", query!, filtered[0]!)
    expect(inserted).toEqual({ text: "/deploy-check ", caret: 14 })

    const notFound = classifyComposerCommandError(
      "nonexistent",
      new ApiError(404, "/session/ses_1/command", { name: "NotFoundError", data: { message: "Command not found: nonexistent" } }, {}, "POST"),
    )
    expect(notFound.code).toBe("not_found")

    const emptyExpansion = classifyComposerCommandError(
      "echo-only",
      new ApiError(
        400,
        "/session/ses_1/command",
        { name: "CommandArgumentsError", data: { command: "echo-only", reason: "invalid", message: 'Command "echo-only" expanded to empty content.' } },
        {},
        "POST",
      ),
    )
    expect(emptyExpansion.code).toBe("invalid")
  })

  test("AD-03: classifies pending and settled conversation titles", () => {
    const pendingWork = {
      id: "ses_work_1",
      title: "Work",
      experience: "work" as const,
      created: 1000,
      updated: 1000,
    }
    const pendingCode = {
      id: "ses_code_1",
      title: "Chat",
      experience: "chat" as const,
      created: 2000,
      updated: 2000,
    }
    const userNamedWork = {
      id: "ses_work_2",
      title: "Work",
      experience: "work" as const,
      created: 1000,
      updated: 2500,
      lastSettledAt: 2500,
    }
    expect(isPendingDefaultConversationTitle(pendingWork)).toBe(true)
    expect(isPendingDefaultConversationTitle(pendingCode)).toBe(true)
    expect(isPendingDefaultConversationTitle(userNamedWork)).toBe(false)
  })
})
