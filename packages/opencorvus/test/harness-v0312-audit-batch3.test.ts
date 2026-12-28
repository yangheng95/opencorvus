import { afterEach, describe, expect, spyOn, test } from "bun:test"
import type { PluginInput } from "@opencorvus-ai/plugin"
import { compileArchivedWebpageHtml } from "@/browser/webpage/compiled-html"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { executeBashPty } from "@/tool/bash-pty"
import { createToolExecutionDeadline } from "@/tool/execution-deadline"
import { PtyHost } from "@/pty/host"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { CopilotAuthPlugin } from "@/plugin/github-copilot/copilot"
import { ManagedOAuthDeviceAuthorization } from "@/plugin/oauth-lifecycle"
import { OAUTH_EXCHANGE_TIMEOUT_MS, OauthLoopback } from "@/auth/oauth-loopback"
import { PanelLeafTools, createPanelUIRequestToolContext } from "@/tool/panel"
import { formatProjectArchiveZipPath } from "@/engine/task-project-archive"
import { browserExtract } from "@/browser/webpage/extract-dom"
import { mergeExtractedLayoutIntoCompiledWebpage } from "@/browser/webpage/compiled-layout"
import { IntegrityFindingSchema } from "@/integrity/team-schema"
import { IntegrityReviewArtifactPayloadSchema } from "@/integrity/review-artifact"
import { projectAgentMessageEvidence } from "@/tool/read-agent-message"
import { TaskEvidenceSourceError } from "@/tool/agent-message-evidence"
import { isHostKillingInvocations } from "@/tool/bash-host-guard"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

describe("v0.3.12 271-finding audit Batch 3 backend P2/P3 root-cause contracts", () => {
  test("B3-01 (F-258): failed background PTY cleanup clears cached rejection so retry succeeds", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.createNext({ kind: "assistant", directory: Instance.directory })
        let removeAttempts = 0
        const createSpy = spyOn(PtyHost, "startPrepared").mockResolvedValue({
          id: "pty_retry_test",
          title: "pty-retry",
          command: "sh",
          args: ["-c", "sleep 60"],
          cwd: Instance.directory,
          status: "running",
          pid: 424242,
        })
        const removeSpy = spyOn(PtyHost, "remove").mockImplementation(async () => {
          removeAttempts += 1
          if (removeAttempts === 1) throw new Error("transient pty remove failure")
        })
        const deadline = createToolExecutionDeadline({
          timeoutMs: 30_000,
          settlementMs: 5_000,
          signal: new AbortController().signal,
        })
        try {
          const result = await executeBashPty({
            deadline,
            ctx: {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              agent: "coding",
              abort: deadline.signal,
              messages: [],
              executionAuthority: { kind: "host", projectID: Instance.project.id },
              metadata: () => {},
              ask: async () => {},
            },
            shell: "sh",
            cwd: Instance.directory,
            command: "sleep 60",
            effectiveCommand: "sleep 60",
            description: "Retryable PTY cleanup",
            timeout: 30_000,
            background: true,
            backgroundLease: 60_000,
            handoffMs: 5,
            childEnv: {},
            closeSandboxNetwork: async () => {},
          })
          const processID = result.metadata.process_id
          expect(typeof processID).toBe("string")
          await expect(
            BackgroundProcessRegistry.stop({ sessionID: session.id, processID: processID! }),
          ).rejects.toThrow("transient pty remove failure")
          await expect(
            BackgroundProcessRegistry.stop({ sessionID: session.id, processID: processID! }),
          ).resolves.toMatchObject({
            snapshot: { id: processID, status: "stopped" },
          })
          expect(removeAttempts).toBe(2)
        } finally {
          deadline[Symbol.dispose]()
          createSpy.mockRestore()
          removeSpy.mockRestore()
        }
      },
    })
  })

  test("B3-02 (F-256): Copilot slow_down persists slowed interval across polls and OAuth loopback runExchange enforces timeout", async () => {
    const waits: number[] = []
    let tokenPollCount = 0
    const waitSpy = spyOn(ManagedOAuthDeviceAuthorization.prototype, "wait").mockImplementation(async (ms: number) => {
      waits.push(ms)
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.includes("/login/device/code")) {
        return new Response(
          JSON.stringify({
            verification_uri: "https://github.com/login/device",
            user_code: "ABCD-1234",
            device_code: "dev_code_1",
            interval: 5,
            expires_in: 600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }
      if (url.includes("/login/oauth/access_token")) {
        tokenPollCount += 1
        if (tokenPollCount === 1) {
          return new Response(JSON.stringify({ error: "slow_down" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        }
        if (tokenPollCount === 2) {
          return new Response(JSON.stringify({ error: "authorization_pending" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        }
        return new Response(JSON.stringify({ access_token: "gho_test_token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      }
      return new Response(JSON.stringify({ chat_enabled: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }) as typeof fetch

    try {
      const hooks = await CopilotAuthPlugin({} as PluginInput)
      const oauthMethod = hooks.auth?.methods.find((method) => method.type === "oauth")
      if (!oauthMethod || oauthMethod.type !== "oauth") throw new Error("Missing Copilot OAuth method")
      const flow = await oauthMethod.authorize({ deploymentType: "github.com" })
      if (flow.method !== "auto") throw new Error("Expected auto device authorization flow")
      const result = await flow.callback()
      expect(result).toMatchObject({ type: "success", access: "gho_test_token" })
      // Initial interval 5s -> slow_down (+5s = 10s + 3s margin = 13_000ms), then authorization_pending MUST keep 13_000ms.
      expect(waits).toEqual([13_000, 13_000])
    } finally {
      waitSpy.mockRestore()
      globalThis.fetch = originalFetch
    }

    expect(OAUTH_EXCHANGE_TIMEOUT_MS).toBe(15_000)
    const loopback = await OauthLoopback.codeFlow({
      provider: "ChatGPT",
      timeoutMs: 10_000,
      exchangeTimeoutMs: 40,
    })
    try {
      let observedSignalAborted = false
      const [callbackResponse, exchangeOutcome] = await Promise.all([
        fetch(`${loopback.redirect}?code=abc123&state=${encodeURIComponent(loopback.state)}`),
        loopback
          .runExchange(
            () =>
              new Promise<string>((_resolve, reject) => {
                loopback.signal.addEventListener(
                  "abort",
                  () => {
                    observedSignalAborted = true
                    reject(loopback.signal.reason)
                  },
                  { once: true },
                )
              }),
          )
          .catch((error: unknown) => error),
      ])
      expect(exchangeOutcome).toBeInstanceOf(Error)
      expect((exchangeOutcome as Error).message).toContain("ChatGPT token exchange timed out")
      expect(observedSignalAborted).toBe(true)
      expect(callbackResponse.status).toBe(400)
    } finally {
      await loopback.dispose()
    }
  })

  test("B3-03 (F-238): panel_select_workspace rejects nonexistent Task and Session targets before emitting local_action", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const definition = PanelLeafTools.find((tool) => tool.id === "panel_select_workspace")
        if (!definition) throw new Error("Missing panel_select_workspace tool")
        const tool = await definition.init({ agentID: "panel_ui" })
        const ctx = createPanelUIRequestToolContext({ surface: "panel", requestID: crypto.randomUUID() })

        await expect(
          tool.execute({ target: { kind: "task", id: Identifier.ascending("task") } }, ctx),
        ).rejects.toThrow()
        await expect(
          tool.execute({ target: { kind: "session", id: Identifier.ascending("session") } }, ctx),
        ).rejects.toThrow()

        const existing = await Session.createNext({ kind: "assistant", directory: Instance.directory })
        const selected = JSON.parse((await tool.execute({ target: { kind: "session", id: existing.id } }, ctx)).output)
        expect(selected.local_action).toEqual({ type: "select_session", sessionID: existing.id })
      },
    })
  })

  test("B3-04 (F-218): project archive ZIP path preserves literal POSIX backslashes and normalizes Windows separators", () => {
    expect(formatProjectArchiveZipPath(["files", "notes\\2026.txt"], "linux")).toBe("files/notes\\2026.txt")
    expect(formatProjectArchiveZipPath(["files", "notes\\2026.txt"], "darwin")).toBe("files/notes\\2026.txt")
    expect(formatProjectArchiveZipPath(["files", "dir\\notes.txt"], "win32")).toBe("files/dir/notes.txt")
  })

  test("B3-05 (F-262): webpage extraction budgets visible children only and compiled layout skips hidden nodes and low-confidence mismatches", () => {
    type FakeElement = {
      tagName: string
      id: string
      className: string
      classList: { contains: (token: string) => boolean }
      attributes: Array<{ name: string; value: string }>
      childNodes: Array<{ nodeType: number; textContent: string }>
      children: FakeElement[]
      hasAttribute: (name: string) => boolean
      getBoundingClientRect: () => { x: number; y: number; width: number; height: number }
      _hidden?: boolean
    }
    const makeEl = (tag: string, id: string, text: string, hidden = false, children: FakeElement[] = []): FakeElement => ({
      tagName: tag.toUpperCase(),
      id,
      className: "",
      classList: { contains: () => false },
      attributes: hidden ? [{ name: "hidden", value: "" }] : [],
      childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
      children,
      hasAttribute: (name: string) => hidden && name === "hidden",
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 24 }),
      _hidden: hidden,
    })

    const body = makeEl("body", "root", "", false, [
      makeEl("main", "container", "", false, [
        makeEl("div", "h1", "hidden-1", true),
        makeEl("div", "h2", "hidden-2", true),
        makeEl("div", "h3", "hidden-3", true),
        makeEl("div", "v1", "visible-1", false),
        makeEl("div", "v2", "visible-2", false),
        makeEl("div", "v3", "visible-3-overflow", false),
      ]),
    ])

    const previousWindow = (globalThis as Record<string, unknown>).window
    const previousDocument = (globalThis as Record<string, unknown>).document
    const previousNode = (globalThis as Record<string, unknown>).Node
    ;(globalThis as Record<string, unknown>).Node = { TEXT_NODE: 3 }
    ;(globalThis as Record<string, unknown>).window = {
      location: { href: "https://example.test/" },
      getComputedStyle: (el: FakeElement) => ({
        display: el._hidden ? "none" : "block",
        visibility: "visible",
        opacity: "1",
        backgroundColor: "rgba(0, 0, 0, 0)",
        color: "rgb(0, 0, 0)",
        fontFamily: "Inter",
        getPropertyValue: () => "",
      }),
    }
    ;(globalThis as Record<string, unknown>).document = {
      body,
      styleSheets: [],
      querySelector: () => null,
    }
    try {
      const extracted = browserExtract({
        scopeSelector: null,
        maxDepth: 4,
        maxChildren: 2,
        maxTextLen: 120,
        styleProps: [],
        skipTags: ["SCRIPT", "STYLE"],
        captureHtml: false,
      })
      expect(extracted.tree[0]?.children?.map((child) => child.text)).toEqual(["visible-1", "visible-2"])
      expect(extracted.totalElements).toBe(7)
      expect(extracted.extractedElements).toBe(3)
    } finally {
      ;(globalThis as Record<string, unknown>).window = previousWindow
      ;(globalThis as Record<string, unknown>).document = previousDocument
      ;(globalThis as Record<string, unknown>).Node = previousNode
    }

    const { pageIr } = compileArchivedWebpageHtml({
      url: "https://example.test/",
      title: "Layout test",
      html: `<!doctype html><html lang="en"><body><section data-oc-visually-hidden="true" id="hero">Hero Title</section><section id="hero">Hero Title</section><p id="footer-note">Footer</p></body></html>`,
    })

    const merged = mergeExtractedLayoutIntoCompiledWebpage(pageIr, {
      tree: [
        {
          tag: "section",
          selector: "section#hero",
          attrs: { id: "hero" },
          text: "Hero Title",
          bounds: { x: 0, y: 0, w: 640, h: 120 },
        },
        {
          tag: "p",
          selector: "p#missing-paragraph",
          attrs: { id: "missing-paragraph" },
          text: "Completely unrelated text",
          bounds: { x: 0, y: 120, w: 640, h: 40 },
        },
      ],
    })
    const htmlNode = merged.root.children?.find((node) => node.tag === "html")
    const bodyNode = htmlNode?.children?.find((node) => node.tag === "body")
    const children = (bodyNode?.children ?? []).filter((node) => node.type === "element")
    expect(children[0]?.layout).toBeUndefined()
    expect(children[1]?.layout?.selector).toBe("section#hero")
    expect(children[2]?.layout).toBeUndefined()
    expect(merged.stats.layoutMatchedElements).toBe(1)
  })

  test("B3-06 (F-259): IntegrityFindingSchema and persisted review payload require at least one traceability anchor", () => {
    const baseFinding = {
      id: "F-1",
      checkIDs: ["C-1"],
      severity: "blocking" as const,
      verdictImpact: "needs_correction" as const,
      fingerprint: "if_0123456789abcdef",
      canonicalSymptom: "Broken export",
      title: "Broken export",
      description: "Export throws error",
      evidence: ["Observed 500"],
      targetIDs: [],
      requirementIDs: [] as string[],
      specIDs: [] as string[],
      userRequestQuotes: [] as string[],
      filePaths: ["src/export.ts"],
      affectedSymbols: ["exportData"],
      repair: "Handle null branch",
      verify: ["Run export test"],
      sourceFindingIDs: [],
      priorReviewRefs: [],
      reviewers: ["R1"],
      consensus: "agreed" as const,
    }

    expect(IntegrityFindingSchema.safeParse(baseFinding).success).toBe(false)
    expect(IntegrityFindingSchema.safeParse({ ...baseFinding, requirementIDs: ["REQ-1"] }).success).toBe(true)
    expect(IntegrityFindingSchema.safeParse({ ...baseFinding, specIDs: ["spec_1"] }).success).toBe(true)
    expect(IntegrityFindingSchema.safeParse({ ...baseFinding, userRequestQuotes: ["export CSV cleanly"] }).success).toBe(
      true,
    )

    const basePayload = {
      observed_artifact_locators: [],
      source_artifact_locators: [],
      verdict: "needs_correction" as const,
      summary: "Found issue",
      checkItems: [],
      reviewers: [],
      coverageAudit: [],
      findings: [baseFinding],
      rounds: [],
      fact_check_items: [],
      requiredRepairs: [],
      uninspectedRisks: [],
      unresolvedDisagreements: [],
      goal_ids: ["goal_1"],
      requirement_set_artifact_locators: [],
      contract_graph_artifact_locators: [],
      evidence_artifact_locators: [],
      session_id: Identifier.ascending("session"),
      final_message_id: Identifier.ascending("message"),
      phase: "post_build" as const,
      review_number: 1,
      time_recorded: Date.now(),
    }
    expect(IntegrityReviewArtifactPayloadSchema.safeParse(basePayload).success).toBe(false)
    expect(
      IntegrityReviewArtifactPayloadSchema.safeParse({
        ...basePayload,
        findings: [{ ...baseFinding, requirementIDs: ["REQ-1"] }],
      }).success,
    ).toBe(true)
  })

  test("B3-07 (F-223): projectAgentMessageEvidence rejects inventory_before when mode is not full", async () => {
    await expect(
      projectAgentMessageEvidence("tsk_nonexistent", {
        sources: [{ kind: "dispatch_result", message_id: "msg_1" }],
        mode: "digest",
        inventory_before: [
          {
            source: { kind: "dispatch_result", message_id: "msg_1" },
            before_message_id: "msg_1",
            before_part_id: "prt_1",
          },
        ],
      }),
    ).rejects.toBeInstanceOf(TaskEvidenceSourceError)
  })

  test("B3-08 (F-269): bash host guard allows read-only help/version/list queries on killall/pkill while still blocking destructive invocations", () => {
    expect(isHostKillingInvocations([{ executable: "killall", arguments: ["--help"] }])).toBe(false)
    expect(isHostKillingInvocations([{ executable: "killall", arguments: ["-l"] }])).toBe(false)
    expect(isHostKillingInvocations([{ executable: "pkill", arguments: ["--version"] }])).toBe(false)
    expect(isHostKillingInvocations([{ executable: "pkill", arguments: ["-h"] }])).toBe(false)

    expect(isHostKillingInvocations([{ executable: "killall", arguments: ["bun"] }])).toBe(true)
    expect(isHostKillingInvocations([{ executable: "pkill", arguments: ["-f", "node"] }])).toBe(true)
    expect(isHostKillingInvocations([{ executable: "killall", arguments: ["-l", "bun"] }])).toBe(true)
  })
})
