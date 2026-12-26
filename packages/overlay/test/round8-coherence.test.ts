import { afterEach, describe, expect, test } from "bun:test"
import { promoteAnonymousProject } from "../src/services/workspace/projects"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest } from "../src/services/host-transport"
import { captureApiAuthority } from "../src/services/api"
import { dispatchGlobalEventFrame } from "../src/services/rsi-events"
import { dailyUsageInvalidationVersion, sessionUsageInvalidationVersion } from "../src/services/usage"
import { composerMentionOptions, type ComposerMentionCatalog } from "../src/services/composer-mention"
import { permissionEffectLabel } from "../src/utils/permission-effect-label"
import { loadLocale, setLocale } from "../src/utils/i18n"
import { projectLedgerDisplayName } from "../src/utils/project-directory"

afterEach(() => {
  __setHostTransportForTest(undefined)
})

describe("Round 8 overlay coherence contracts (R8-03, R8-05, R8-06, R8-07, R8-08)", () => {
  test("R8-03: promoteAnonymousProject uses serverSettledRequest (timeoutMilliseconds: null) so Windows rename retries never time out at 15s", async () => {
    const captured: TransportRequest[] = []
    const stubTransport: HostTransport = {
      kind: "browser",
      async request<T>(req: TransportRequest) {
        captured.push(req)
        return {
          status: 200,
          ok: true,
          headers: {},
          body: {
            project: { id: "prj_r8", worktree: "D:/work/R8-Nova", name: "R8-Nova" },
            sourceDirectory: "D:/anon/ws-1",
            directory: "D:/work/R8-Nova",
            cleanupPending: false,
          } as T,
        }
      },
      openStream() {
        return { close() {} }
      },
      async invokeNative() {
        throw new Error("not used")
      },
    }
    __setHostTransportForTest(stubTransport)
    const authority = captureApiAuthority()

    const result = await promoteAnonymousProject("D:/anon/ws-1", "D:/work", "R8-Nova", authority)
    expect(result.directory).toBe("D:/work/R8-Nova")
    expect(captured).toHaveLength(1)
    expect(captured[0]!.method).toBe("POST")
    expect(captured[0]!.timeoutMilliseconds).toBeNull()
  })

  test("R8-05: usage.recorded global SSE frame invalidates both daily and matching session usage versions", () => {
    const sessionID = "ses_r805_idle_footer"
    const dailyBefore = dailyUsageInvalidationVersion()
    const sessionBefore = sessionUsageInvalidationVersion(sessionID)

    dispatchGlobalEventFrame(
      JSON.stringify({
        directory: "global",
        payload: {
          type: "usage.recorded",
          properties: { usageID: "pvu_r805_1", sessionID, purpose: "session" },
        },
      }),
    )

    expect(dailyUsageInvalidationVersion()).toBe(dailyBefore + 1)
    expect(sessionUsageInvalidationVersion(sessionID)).toBe(sessionBefore + 1)
    expect(sessionUsageInvalidationVersion("ses_other_unrelated")).toBe(0)
  })

  test("R8-06: exact squad name @Base outranks description-only skill match archify across categories", () => {
    const catalog: ComposerMentionCatalog = {
      categories: [
        { kind: "skill", label: "Skills", description: "Skills" },
        { kind: "squad", label: "Expert Squads", description: "Squads" },
      ],
      skills: [
        {
          kind: "skill",
          id: "archify",
          label: "archify",
          description: "Turn repository codebases into interactive architecture diagrams",
        },
        {
          kind: "skill",
          id: "open-design",
          label: "open-design",
          description: "Multi-direction UI canvas based on components",
        },
      ],
      missionSkills: [],
      squads: [
        {
          kind: "squad",
          id: "base",
          label: "Base",
          description: "Default execution squad",
        },
      ],
      squadSearch: {
        status: "ready",
        query: "Base",
        matchingIDs: ["base"],
      },
    }

    const ranked = composerMentionOptions({ start: 0, end: 5, stage: "category", query: "Base" }, catalog)
    expect(ranked.map((item) => item.key)).toEqual(["squad:base", "skill:archify", "skill:open-design"])

    // Empty query preserves original category order (skills before squads)
    const emptyCatalog: ComposerMentionCatalog = {
      ...catalog,
      squadSearch: { status: "ready", query: "", matchingIDs: ["base"] },
    }
    const emptyRanked = composerMentionOptions({ start: 0, end: 1, stage: "category", query: "" }, emptyCatalog)
    expect(emptyRanked.map((item) => item.key)).toEqual(["skill:archify", "skill:open-design", "squad:base"])
  })

  test("R8-07: projectLedgerDisplayName resolves renamed custom title consistently ahead of folder basename", () => {
    expect(
      projectLedgerDisplayName({
        directory: "C:\\scratch\\round8-work\\repo-ac",
        customName: "Atlas R8",
        unknownName: "Unknown project",
        implicitProjectName: "Workspace",
      }),
    ).toBe("Atlas R8")
  })

  test("R8-08: permissionEffectLabel uses canonical permission.effect.* labels matching live approval cards in both locales", async () => {
    await loadLocale("en-US")
    await loadLocale("zh-CN")

    await setLocale("en-US")
    expect(permissionEffectLabel("write_local")).toBe("Change local data")
    expect(permissionEffectLabel("read_local")).toBe("Read local data")
    expect(permissionEffectLabel("process")).toBe("Run a process")

    await setLocale("zh-CN")
    expect(permissionEffectLabel("write_local")).toBe("修改本地数据")
    expect(permissionEffectLabel("read_local")).toBe("读取本地数据")
    expect(permissionEffectLabel("process")).toBe("运行进程")
  })
})
