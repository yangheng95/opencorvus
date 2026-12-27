import { describe, expect, test } from "bun:test"
import { GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH } from "@opencorvus-ai/transport-protocol"
import { bulkIndexPaths, reviewedGitChanges, conflictStageRequest } from "../src/utils/git-review"
import { visibleChangeStatusFilters } from "../src/utils/review-viewed"
import { retainedTerminalState } from "../src/services/pty"
import { resolveWebEmbedViewportSize } from "../src/utils/browser-viewport"
import { buildMcpSubmission, hydrateMcpDraft, mcpNameAvailable } from "../src/components/settings/skill-market/mcp-add-draft"
import { formatMcpArguments, parseMcpArguments } from "../src/services/mcp"
import { preferenceNoteDraft, preferenceNoteExcerpt } from "../src/utils/global-preference"
import { settingsLoadFailureKeys } from "../src/utils/bundle-drift"

describe("AF-01 Git review", () => {
  test("the index classifies combined patches and bulk staging selects ordinary entries", () => {
    const [item, omitted] = reviewedGitChanges([{
      file: "merge.txt", openPath: "merge.txt", status: "modified", additions: 2, deletions: 1,
      evidence: { kind: "complete", receipts: [] },
    }], new Map([["merge.txt", { conflicted: true }], ["deleted.txt", { conflicted: true }]]))
    expect(item.status).toBe("conflicted")
    expect(omitted).toMatchObject({ file: "deleted.txt", status: "conflicted", evidence: { reason: "path_only" } })
    expect(visibleChangeStatusFilters({ all: 2, conflicted: 1, modified: 1 }, "all"))
      .toEqual(["all", "conflicted", "modified", "added", "deleted"])
    expect(bulkIndexPaths([{ item }, { item: omitted }, { item: { file: "ordinary.txt", status: "modified" } }]))
      .toEqual(["ordinary.txt"])
  })

  test("confirmation targets exactly the reviewed file and index identity", () => {
    expect(conflictStageRequest({ path: "a b", revision: "worktree", entryIdentity: "index" })).toEqual({
      paths: ["a b"], resolveConflicts: true,
      expectedEntries: [{ path: "a b", expectedRevision: "worktree", expectedEntryIdentity: "index" }],
    })
    expect(conflictStageRequest({ path: "deleted" }).expectedEntries).toEqual([
      { path: "deleted", expectedRevision: null, expectedEntryIdentity: null },
    ])
  })
})

test("AF-02 reconnect keeps the transcript owner in the new epoch through failed and expired lookups", () => {
  const launch = { directory: "project", ptyID: "shell", authority: { revision: 3 }, launchEpoch: 1, exited: false }
  const checking = retainedTerminalState(launch, 2, "checking")
  const failed = retainedTerminalState(checking.owner, 2, "read_failed")
  expect(failed).toEqual({ status: "disconnected", owner: { ...launch, launchEpoch: 2 } })
  const retry = retainedTerminalState(failed.owner, 3, "checking")
  expect(retainedTerminalState(retry.owner, 3, "confirmed_missing")).toEqual({
    status: "missing", owner: { ...launch, launchEpoch: 3, exited: true },
  })
  expect(retainedTerminalState(retry.owner, 3, "exited")).toEqual({
    status: "exited", owner: { ...launch, launchEpoch: 3, exited: true },
  })
})

test("AF-03 viewport dimensions are independent of dock size", () => {
  expect(resolveWebEmbedViewportSize("desktop", false)).toEqual({ widthPx: 1280, heightPx: 800 })
  expect(resolveWebEmbedViewportSize("tablet", false)).toEqual({ widthPx: 768, heightPx: 1024 })
  expect(resolveWebEmbedViewportSize("mobile", false)).toEqual({ widthPx: 390, heightPx: 844 })
  expect(resolveWebEmbedViewportSize("mobile", true)).toEqual({ widthPx: 844, heightPx: 390 })
  expect(resolveWebEmbedViewportSize("custom", false, { width: 955, height: 631 })).toEqual({ widthPx: 955, heightPx: 631 })
  expect(resolveWebEmbedViewportSize("responsive", false)).toEqual({ widthPx: null, heightPx: null })
})

describe("AF-04 MCP draft and single-entry mutation", () => {
  const local = { type: "local" as const, command: ["node", "script with spaces", ""], environment: { REGION: "<redacted>" } }
  const remote = {
    type: "remote" as const, transport: "streamable-http" as const, url: "https://example.org/old",
    headers: { "X-Region": "<redacted>" },
  }
  const inventory = { mcp: { local, remote }, primary_assistant_capabilities: undefined }

  test("literal arguments survive editing, including quotes, empty arguments and Windows paths", () => {
    const args = ["", "a b", "don't", 'a"b', 'both\'"', "C:\\my dir\\tool"]
    expect(parseMcpArguments(formatMcpArguments(args))).toEqual(args)
    const draft = hydrateMcpDraft("local", local)
    expect(draft).toMatchObject({
      editingOriginalName: "local", name: "local", command: "node",
      properties: [{ key: "REGION", value: "", storedKey: "REGION" }],
    })
    expect(mcpNameAvailable(draft, ["local", "remote"])).toBe(true)
    expect(buildMcpSubmission({ ...draft, name: "remote" }, inventory)).toEqual({ kind: "duplicate-name" })
    expect(buildMcpSubmission({ ...draft, command: "bun" }, inventory)).toEqual({
      kind: "patch", patch: { mcp: { local: { command: ["bun", "script with spaces", ""] } } },
    })
  })

  test("a URL patch preserves a stored header and only an explicit value replaces it", () => {
    const draft = hydrateMcpDraft("remote", remote)
    expect(draft).toMatchObject({ url: remote.url, transport: remote.transport, properties: [
      { key: "X-Region", value: "", storedKey: "X-Region" },
    ] })
    const url = "https://example.org/mcp"
    expect(buildMcpSubmission({ ...draft, url }, inventory)).toEqual({
      kind: "patch", patch: { mcp: { remote: { url } } },
    })
    const properties = [{ ...draft.properties[0], value: "west" }]
    expect(buildMcpSubmission({ ...draft, properties }, inventory)).toEqual({
      kind: "patch", patch: { mcp: { remote: { headers: { "X-Region": "west" } } } },
    })
  })

  test("an unchanged static credential stays bound to its original connection", () => {
    const saved = { ...remote, oauth: false as const, credential: { type: "bearer" as const } }
    const draft = hydrateMcpDraft("service", saved)
    expect(buildMcpSubmission({ ...draft, transport: "sse" }, { ...inventory, mcp: { service: saved } }))
      .toEqual({ kind: "patch", patch: { mcp: { service: { transport: "sse" } } } })
  })

  test("a local edit patches only the entered environment value and detects a changed public definition", () => {
    const draft = hydrateMcpDraft("local", local)
    const properties = [...draft.properties, { key: "LANG", value: "zh_CN" }]
    expect(buildMcpSubmission({ ...draft, properties }, inventory)).toEqual({
      kind: "patch", patch: { mcp: { local: { environment: { LANG: "zh_CN" } } } },
    })
    expect(buildMcpSubmission(draft, { ...inventory, mcp: { local: { ...local, timeout: 20000 } } }))
      .toEqual({ kind: "changed" })
  })

  test("a rename moves the definition and its assignments in one project patch", () => {
    const saved = { type: "local" as const, command: ["node"], timeout: 12000 }
    const draft = hydrateMcpDraft("old", saved)
    const result = buildMcpSubmission({ ...draft, name: "next" }, {
      mcp: { old: saved }, primary_assistant_capabilities: { chat: { mcp_servers: { enabled: ["old", "other"] } } },
    })
    expect(result).toEqual({ kind: "patch", patch: {
      mcp: { old: null, next: saved },
      primary_assistant_capabilities: { chat: { mcp_servers: { enabled: ["next", "other"] } } },
    } })
  })
})

test("AF-06 validation measures the trimmed preference against the protocol limit", () => {
  const content = "a".repeat(GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH)
  expect(preferenceNoteDraft("  " + content + "  ")).toEqual({ content, valid: true, overLimit: false })
  expect(preferenceNoteDraft(content + "x").overLimit).toBe(true)
})

test("AF-07 confirmation excerpts keep whole graphemes at the 48-character boundary", () => {
  const prefix = "文".repeat(47)
  expect(preferenceNoteExcerpt(prefix + "👩‍💻 end")).toBe(prefix + "…")
  expect(preferenceNoteExcerpt(prefix + "e\u0301 text")).toBe(prefix + "…")
  expect(preferenceNoteExcerpt("a".repeat(4000))).toBe("a".repeat(48) + "…")
  expect(preferenceNoteExcerpt("短句")).toBe("短句")
})

test("AF-09 settings error guidance reflects confirmed bundle drift or a retryable failure", () => {
  expect(settingsLoadFailureKeys(true)).toEqual({ title: "common.reload", body: "rsi.operation.refresh" })
  expect(settingsLoadFailureKeys(false)).toEqual({ title: "settings.page_load_failed", body: "settings.page_load_retry" })
})
