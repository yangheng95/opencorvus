import { describe, expect, test } from "bun:test"
import { DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { extractTurnForkDraftAttachments } from "../src/services/session-fork"
import { hasKnownCustomProviderModels } from "../src/components/settings/providers/model"

describe("Round 18 (Slice BT) pure-logic overlay contracts", () => {
  test("BT-01: extractTurnForkDraftAttachments preserves authorized file and folder attachments with SHA and target directory", () => {
    const sha = "a".repeat(64)
    const parts = [
      { type: "text", text: "Show totals" },
      {
        type: "file",
        url: `/attachment/prj_123/${sha}.md`,
        mime: "text/markdown",
        filename: "README.md",
        size: 512,
      },
      {
        type: "file",
        url: `/attachment/prj_123/${sha}.md`,
        mime: "text/markdown",
        filename: "README.md",
      },
      {
        type: "file",
        url: `/attachment/prj_123/${"b".repeat(64)}.json`,
        mime: DIRECTORY_REFERENCE_MIME,
        filename: "docs",
      },
    ]

    const extracted = extractTurnForkDraftAttachments(parts, "D:/repo/worktree")
    expect(extracted).toEqual([
      {
        url: `/attachment/prj_123/${sha}.md`,
        mime: "text/markdown",
        filename: "README.md",
        kind: "file",
        size: 512,
        sha,
        directory: "D:/repo/worktree",
      },
      {
        url: `/attachment/prj_123/${sha}.md`,
        mime: "text/markdown",
        filename: "README.md",
        kind: "file",
        size: 0,
        sha,
        directory: "D:/repo/worktree",
      },
      {
        url: `/attachment/prj_123/${"b".repeat(64)}.json`,
        mime: DIRECTORY_REFERENCE_MIME,
        filename: "docs",
        kind: "folder",
        size: 0,
        sha: "b".repeat(64),
        directory: "D:/repo/worktree",
      },
    ])
  })

  test("BT-06: hasKnownCustomProviderModels retains validated provider models during partial unscoped catalog issues", () => {
    const media = { text: true, audio: false, image: false, pdf: false, video: false }
    const validEntry = {
      id: "bt",
      name: "BT Local",
      source: "custom",
      env: [],
      options: {},
      models: {
        stream: {
          id: "stream",
          name: "BT Stream",
          providerID: "bt",
          api: { id: "stream", npm: "@ai-sdk/openai", protocol: "openai-chat" },
          capabilities: {
            attachment: false,
            input: media,
            output: media,
            interleaved: false,
            reasoning: false,
            temperature: true,
            toolcall: true,
          },
          cost: { available: false, cache: { read: 0, write: 0 }, input: 0, output: 0 },
          headers: {},
          limit: { context: 8192, output: 1024 },
          options: {},
          release_date: "2026-12-28",
          status: "active",
        },
      },
    } satisfies NonNullable<Parameters<typeof hasKnownCustomProviderModels>[0]>

    expect(
      hasKnownCustomProviderModels(validEntry, "bt", [
        { resource: "catalog" },
        { resource: "provider", providerID: "other-provider" },
      ]),
    ).toBe(true)

    expect(
      hasKnownCustomProviderModels(validEntry, "bt", [{ resource: "provider", providerID: "bt" }]),
    ).toBe(false)

    expect(hasKnownCustomProviderModels(undefined, "bt", [{ resource: "catalog" }])).toBe(false)
  })
})
