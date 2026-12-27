import { beforeAll, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api-state"
import { publishProviderMutation } from "../src/services/provider-mutation"
import { formatSessionRewindPreviewMessage } from "../src/services/rewind"
import { customProviderEntries } from "../src/components/settings/providers/model"
import {
  clearPersistedProviderTestResultsForTest,
  createProviderScope,
} from "../src/components/settings/providers/provider-scope"
import { formatUsageSummaryCost } from "../src/utils/format-usage"
import { appStore, setAppStore } from "../src/store/app"
import { setLocale } from "../src/utils/i18n"

beforeAll(async () => {
  await setLocale("en-US")
})

test("AI-10 rewind preview formats singular and plural English counts accurately", () => {
  const single = formatSessionRewindPreviewMessage({
    messagesAfterTarget: 1,
    patchCount: 1,
    checkpointCount: 1,
    affectedFiles: ["review.txt"],
  })
  expect(single).toContain("1 later message")
  expect(single).toContain("1 checkpoint ")
  expect(single).toContain("1 workspace file:")

  const multiple = formatSessionRewindPreviewMessage({
    messagesAfterTarget: 3,
    patchCount: 2,
    checkpointCount: 2,
    affectedFiles: ["a.ts", "b.ts"],
  })
  expect(multiple).toContain("3 later messages")
  expect(multiple).toContain("2 checkpoints")
  expect(multiple).toContain("2 workspace files:")
})

test("AJ-05 usage row cost reports unpriced instead of $0 when pricedTokens is 0", () => {
  const unpriced = formatUsageSummaryCost(
    { costUSD: 0, tokens: { total: 57 }, billing: { pricedTokens: 0, unpricedTokens: 57 } },
    (value) => `$${value}`,
    "Unpriced",
  )
  expect(unpriced).toBe("Unpriced")

  const genuinelyFree = formatUsageSummaryCost(
    { costUSD: 0, tokens: { total: 57 }, billing: { pricedTokens: 57, unpricedTokens: 0 } },
    (value) => `$${value}`,
    "Unpriced",
  )
  expect(genuinelyFree).toBe("$0")

  const priced = formatUsageSummaryCost(
    { costUSD: 1.25, tokens: { total: 500 }, billing: { pricedTokens: 500, unpricedTokens: 0 } },
    (value) => `$${value.toFixed(2)}`,
    "Unpriced",
  )
  expect(priced).toBe("$1.25")
})

test("AJ-04 custom key-only provider exposes canDisconnect when apiKeyConfigured is true", () => {
  const prevConfig = appStore.config
  const prevCatalog = appStore.providerCatalog
  const prevAuth = appStore.providerAuth
  try {
    setAppStore("config", {
      provider: {
        "local-key-only": {
          name: "Local Key Only",
          api: "http://127.0.0.1:17984/v1",
          models: { "aj-mini": { name: "aj-mini" } },
        },
      },
    } as never)
    setAppStore("providerCatalog", {
      all: [
        {
          id: "local-key-only",
          name: "Local Key Only",
          api: "http://127.0.0.1:17984/v1",
          env: [],
          models: {
            "aj-mini": {
              id: "aj-mini",
              name: "aj-mini",
              api: { protocol: "openai-chat" },
            },
          },
          apiKeyConfigured: true,
        },
      ],
      connected: ["local-key-only"],
      default: {},
    } as never)
    setAppStore("providerAuth", {})

    const rows = customProviderEntries(new Set(["local-key-only"]))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.canAuthenticate).toBe(false)
    expect(rows[0]!.canDisconnect).toBe(true)
  } finally {
    setAppStore("config", prevConfig)
    setAppStore("providerCatalog", prevCatalog)
    setAppStore("providerAuth", prevAuth)
  }
})

test("AJ-08 settled provider connectivity test results survive tab unmount and clear on real mutation", async () => {
  clearPersistedProviderTestResultsForTest()
  renewApiAuthority()
  const authority = captureApiAuthority()
  const observation = {
    kind: "result" as const,
    result: { ok: false as const, error: "HTTP 401 rejected", model: "aj-mini" },
  }

  createRoot((dispose) => {
    const scope = createProviderScope()
    scope.setTestResults(new Map([["local-fail", observation]]))
    expect(scope.testResults().get("local-fail")).toEqual(observation)
    dispose()
  })

  // Remounting Providers after visiting another settings tab preserves the failed result
  // even after initial SolidJS createEffect(on(providerScope, ...)) flushes.
  await new Promise<void>((resolve, reject) => {
    createRoot((dispose) => {
      const reopened = createProviderScope()
      queueMicrotask(() => {
        try {
          expect(reopened.testResults().get("local-fail")).toEqual(observation)
          dispose()
          resolve()
        } catch (err) {
          dispose()
          reject(err)
        }
      })
    })
  })

  // A real provider mutation clears the stale observation immediately.
  publishProviderMutation({
    authority,
    scope: { kind: "global" },
    providerIDs: ["local-fail"],
  })

  createRoot((dispose) => {
    const afterEdit = createProviderScope()
    expect(afterEdit.testResults().get("local-fail")).toBeUndefined()
    dispose()
  })
})
