import { describe, expect, test } from "bun:test"
import {
  createComposerReferenceCatalogSnapshotFromSettled,
  emptyComposerExpertSquadCatalog,
} from "../src/services/composer-expert-squad-catalog"
import { updateMcpFormField, type McpForm } from "../src/components/settings/skill-market/mcp-add-draft"
import { compareText } from "../src/utils/text-comparison"
import { decideHunk, pendingHunks, restoreModeReview, type ReviewSnapshot } from "../src/utils/document-review"
import { webCardReasonMessageKey } from "../src/services/browser-preview"
import { ComposerCommandError, formatComposerCommandError } from "../src/services/composer-command"
import type { WorkCapabilitySettings } from "@opencorvus-ai/sdk"

describe("Round 10 overlay pure coherence contracts (R10-01, R10-02, R10-03, R10-07, R10-08)", () => {
  test("R10-01: composer reference catalog filters Work skills using WorkCapabilitySettings explicit disables", () => {
    const workCapability: WorkCapabilitySettings = {
      agent_id: "work",
      scope: { kind: "project", directory: "/repo-ak" },
      mcp: { policy: "auto", configured_server_refs: [], effective_server_refs: [], items: [] },
      skills: {
        policy: "auto",
        effective_refs: ["pdf-reader"],
        installed: [
          { name: "archify", description: "Architecture diagrams", location: "builtin" },
          { name: "pdf-reader", description: "Read PDFs", location: "builtin" },
        ],
        items: [
          { ref: "archify", effective: false, override: "disabled", source: "explicit_disabled" },
          { ref: "pdf-reader", effective: true, override: "inherit", source: "default_inherited" },
        ],
      },
    }
    const snapshot = createComposerReferenceCatalogSnapshotFromSettled(
      "api:1:work:expert-squad:catalog:project:/repo-ak:1",
      emptyComposerExpertSquadCatalog(),
      {
        catalog: { status: "rejected", reason: new Error("skip") },
        squads: { status: "rejected", reason: new Error("skip") },
        missionSkills: { status: "fulfilled", value: { mission_skills: [], issues: [] } },
        chatCapability: { status: "fulfilled", value: workCapability },
        activeInspection: { status: "rejected", reason: new Error("skip") },
      },
    )
    expect(snapshot.chatSkills).toEqual([{ name: "pdf-reader", description: "Read PDFs" }])
  })

  test("R10-02: updateMcpFormField preserves Remote headers and Local environment rows independently across type toggles", () => {
    const initial: McpForm = {
      name: "orion-mcp",
      type: "remote",
      transport: "streamable-http",
      url: "https://example.com/mcp",
      credentialType: "none",
      credentialName: "",
      credentialSecret: "",
      command: "npx",
      args: "--trace",
      properties: [{ key: "X-Orion-Client", value: "r10-header" }],
    }

    const localForm = updateMcpFormField(initial, "type", "local")
    expect(localForm.type).toBe("local")
    expect(localForm.properties).toEqual([])

    const localWithEnv = updateMcpFormField(localForm, "properties", [{ key: "ORION_REGION", value: "ap-east" }])
    const backToRemote = updateMcpFormField(localWithEnv, "type", "remote")
    expect(backToRemote.type).toBe("remote")
    expect(backToRemote.properties).toEqual([{ key: "X-Orion-Client", value: "r10-header" }])

    const backToLocal = updateMcpFormField(backToRemote, "type", "local")
    expect(backToLocal.type).toBe("local")
    expect(backToLocal.properties).toEqual([{ key: "ORION_REGION", value: "ap-east" }])
  })

  test("R10-03: restoreModeReview preserves Keep hunk decisions across mode round-trips while invalidating on changed draft or disk revision", () => {
    const session = {}
    const makeSnapshot = (mode: "disk-draft" | "base-draft", draftRevision = 2, diskRevision = "disk-rev-1"): ReviewSnapshot => ({
      session,
      file: "/repo-ak\u0000src/metrics.ts\u0000",
      authority: 1,
      loadGeneration: 1,
      resourceID: "res-metrics",
      baselineRevision: "base-rev-1",
      diskRevision,
      draftRevision,
      mode,
      data: compareText(
        "export function overBudget(limit = 409) { return limit }\n",
        "export function overBudget(limit = 301) { return limit }\n",
        false,
      ),
    })

    const initialDiskDraft = makeSnapshot("disk-draft")
    const hunk = initialDiskDraft.data.hunks[0]!
    const keptDecision = decideHunk({ snapshot: initialDiskDraft, kept: new Set() }, initialDiskDraft, hunk, "keep")
    expect(keptDecision.kind).toBe("keep")
    const retained = { snapshot: initialDiskDraft, kept: keptDecision.kept }

    // Returning from Base -> Draft produces a fresh ReviewSnapshot object with identical revisions/content
    const returnedDiskDraft = makeSnapshot("disk-draft")
    const restored = restoreModeReview(retained, returnedDiskDraft)
    expect(pendingHunks(restored)).toBe(0)
    expect(restored.kept.size).toBe(1)
    expect(restored.kept.has(returnedDiskDraft.data.hunks[0]!)).toBe(true)

    // Changing draftRevision or diskRevision invalidates the retained decision cleanly
    const mutatedDraft = restoreModeReview(retained, makeSnapshot("disk-draft", 3, "disk-rev-1"))
    expect(pendingHunks(mutatedDraft)).toBe(1)
    const mutatedDisk = restoreModeReview(retained, makeSnapshot("disk-draft", 2, "disk-rev-2"))
    expect(pendingHunks(mutatedDisk)).toBe(1)
  })

  test("R10-07: webCardReasonMessageKey maps unreachable, self-origin, and header-blocked reasons distinctly", () => {
    expect(webCardReasonMessageKey("unreachable")).toBe("browser_preview.web.unreachable_body")
    expect(webCardReasonMessageKey("self-origin")).toBe("browser_preview.web.self_origin_body")
    expect(webCardReasonMessageKey("x-frame-options")).toBe("browser_preview.web.blocked_body")
    expect(webCardReasonMessageKey(undefined)).toBe("browser_preview.web.blocked_body")
  })

  test("R10-08: ComposerCommandError for /compact surfaces exact prerequisite message directly", () => {
    const err = new ComposerCommandError({
      code: "failed",
      command: "compact",
      message: "Open an active conversation to run /compact.",
    })
    expect(formatComposerCommandError(err)).toBe("Open an active conversation to run /compact.")
  })
})
