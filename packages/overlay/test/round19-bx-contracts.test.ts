import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { serverSettledRequest } from "../src/services/api-request"
import { resolveDiffEmptyMessageKey } from "../src/utils/diff-empty-message"
import { settleGitDiffScopes } from "../src/utils/git-review-partial"

describe("Round 19 Slice BX pure-logic contracts", () => {
  test("BX-01: serverSettledRequest disables client-side 15s timeout for long-running squad mutations", () => {
    const req = serverSettledRequest({ method: "POST", body: "{}" })
    expect(req.timeoutMilliseconds).toBeNull()
    expect(req.method).toBe("POST")
  })

  test("BX-06: unverified Git scope emits vcs_diff_unavailable and DiffView renders Git Retry guidance", () => {
    const entry = {
      path: "README.md",
      revision: "a".repeat(64),
      entryIdentity: "id:README.md",
      indexStatus: ".",
      worktreeStatus: "M",
      staged: false,
      unstaged: true,
      untracked: false,
      conflicted: false,
    } as any
    const settled = settleGitDiffScopes({
      directory: "/repo",
      status: [entry],
      results: [
        {
          scope: "unstaged",
          selected: new Map([[entry.path, entry]]),
          outcome: { status: "rejected", reason: new Error("timedout") },
        },
      ],
    })
    const change = settled.groups[0]?.changes[0]
    expect(change?.evidence).toEqual({
      kind: "incomplete",
      reason: "vcs_diff_unavailable",
      receipts: [],
    })
    expect(resolveDiffEmptyMessageKey(change!, undefined)).toBe("diff.incomplete.vcs_diff_unavailable")
    expect(
      resolveDiffEmptyMessageKey(
        { evidence: { kind: "incomplete", reason: "path_only", receipts: [] } },
        "unstaged",
      ),
    ).toBe("diff.incomplete.vcs_diff_unavailable")
    expect(
      resolveDiffEmptyMessageKey(
        { evidence: { kind: "incomplete", reason: "path_only", receipts: [] } },
        undefined,
      ),
    ).toBe("diff.incomplete.path_only")
    expect(enUS["diff.incomplete.vcs_diff_unavailable"]).toContain("Retry")
    expect(zhCN["diff.incomplete.vcs_diff_unavailable"]).toContain("重试")
  })

  test("BX-08: Evolution setup guide interpolates the exact Providers settings navigation label in both locales", () => {
    expect(enUS["rsi.guide.work"]).toContain("{{providers}}")
    expect(zhCN["rsi.guide.work"]).toContain("{{providers}}")
    expect(enUS["rsi.guide.work"].replace("{{providers}}", enUS["cmdk.settings.providers"])).toContain(
      "Settings → Providers",
    )
    expect(zhCN["rsi.guide.work"].replace("{{providers}}", zhCN["cmdk.settings.providers"])).toContain(
      "设置 → 模型服务商",
    )
  })
})
