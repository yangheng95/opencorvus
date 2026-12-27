import { describe, expect, test } from "bun:test"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { Instance } from "@/project/instance"
import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Auth } from "@/auth"
import { ProviderError } from "@/provider/error"
import { ModelsDev } from "@/provider/models"
import { Config } from "@/config/config"
import { PackageUpdateClient } from "@/package-update/client"
import { PackageUpdates } from "@/config/assistant-schemas"
import { runErrorObject } from "@/cli/run-error"
import { Wildcard } from "@/util/wildcard"
import { replaceExact } from "@/util/replace-exact"
import { QuickNoteContent, validateContent } from "@/quicknote/text-processor"
import { PublishableInteractiveArtifactPayload } from "@/interactive-artifact/schema"
import { Patch } from "@/patch"
import { assertTextBytesNotBinary } from "@/tool/text-file"
import { Budget } from "@/engine/model-task"
import { budgetRow } from "@/engine/helpers"
import { EngineService } from "@/task-api"
import { ProtocolStore } from "@/protocol/store"
import { registerBaselineSpec, writeMetricResult } from "@/metrics/store"
import { parseAcceptanceSpecs, renderSpecsAsText } from "@/acceptance/types"
import { ArtifactReadNotFoundError, ArtifactReadRangeError, readTaskArtifact, readTaskArtifactBytes } from "@/artifact-catalog"
import { createDecisionLog } from "@/decision-log"
import { acquireControlLeaseInTransaction, renewControlLeaseInTransaction } from "@/engine/control-lease"
import { conversationEventPage } from "@/server/routes/task-history"
import { Server } from "@/server/server"
import { CodingCli } from "@/coding-cli"
import { EngineGoalTable, EngineTaskTable } from "@/engine/engine.sql"

describe("Round 9 Phase 1 — Security, Auth, Provider, Package Update & CLI contracts (Slice AE)", () => {
  test("AE-02/AE-03: redacts arbitrary header values, Basic auth schemes, unquoted tokens, and sensitive URL fragments", () => {
    const redactedHeaders = ProviderError.redactSensitiveProviderValue({
      headers: {
        "X-Custom-Auth": "raw-secret-123",
        "X-Tenant-Token": "tenant-abc",
        "X-Empty": "",
      },
    }) as { headers: Record<string, string> }
    expect(redactedHeaders.headers["X-Custom-Auth"]).toBe("<redacted>")
    expect(redactedHeaders.headers["X-Tenant-Token"]).toBe("<redacted>")
    expect(redactedHeaders.headers["X-Empty"]).toBe("")

    const text =
      "Authorization: Basic dXNlcjpwYXNz Proxy-Authorization: Digest realm=x access_token=tok_123 refresh_token=ref_456 id_token=id_789"
    const scrubbed = ProviderError.redactSensitiveProviderText(text)
    expect(scrubbed).toContain("Authorization: <redacted>")
    expect(scrubbed).toContain("Proxy-Authorization: <redacted>")
    expect(scrubbed).toContain("access_token=<redacted>")
    expect(scrubbed).toContain("refresh_token=<redacted>")
    expect(scrubbed).toContain("id_token=<redacted>")

    const scrubbedUrl = ProviderError.redactSensitiveProviderURL(
      "https://api.example.com/v1/cb?api_key=secret#access_token=abc&refresh_token=def",
    )
    expect(scrubbedUrl).toBe("https://api.example.com/v1/cb?api_key=%3Credacted%3E")
  })

  test("AE-04/AE-05/AE-06/AE-07: Auth validates canonical provider keys, rejects redacted sentinels and empty OAuth, and imports atomically via setMany", async () => {
    expect(Auth.ProviderKeySchema.safeParse("openai").success).toBe(true)
    expect(Auth.ProviderKeySchema.safeParse("   ").success).toBe(false)
    expect(Auth.ProviderKeySchema.safeParse(" openai ").success).toBe(false)
    expect(Auth.ProviderKeySchema.safeParse("__proto__").success).toBe(false)

    expect(Auth.Api.safeParse({ type: "api", key: "<redacted>" }).success).toBe(false)
    expect(Auth.Api.safeParse({ type: "api", key: "sk-live-real-123" }).success).toBe(true)
    expect(Auth.Oauth.safeParse({ type: "oauth", access: "", refresh: "", expires: 0 }).success).toBe(false)
    expect(Auth.Oauth.safeParse({ type: "oauth", access: "<redacted>", refresh: "", expires: 0 }).success).toBe(false)
    expect(Auth.Oauth.safeParse({ type: "oauth", access: "oa-token-1", refresh: "", expires: 0 }).success).toBe(true)

    const validProvider = `r9-atomic-ok-${Date.now()}`
    const badProvider = `  invalid-${Date.now()}  `
    await Auth.set(validProvider, { type: "api", key: "sk-initial-keep" })
    try {
      await expect(
        Auth.setMany({
          [validProvider]: { type: "api", key: "sk-new-should-rollback" },
          [badProvider]: { type: "api", key: "sk-bad-key" },
        }),
      ).rejects.toThrow()
      const preserved = await Auth.get(validProvider)
      expect(preserved).toEqual({ type: "api", key: "sk-initial-keep" })
    } finally {
      await Auth.remove(validProvider)
    }
  })

  test("AE-09: ModelsDev.Model rejects negative and fractional token limits while accepting non-negative integer limits", () => {
    const base = {
      id: "tiny",
      name: "Tiny",
      release_date: "2026-01-01",
      attachment: false,
      reasoning: false,
      tool_call: false,
    }
    expect(
      ModelsDev.Model.safeParse({
        ...base,
        limit: { context: 8192, output: 4096 },
      }).success,
    ).toBe(true)
    expect(
      ModelsDev.Model.safeParse({
        ...base,
        limit: { context: -5, output: 1024 },
      }).success,
    ).toBe(false)
    expect(
      ModelsDev.Model.safeParse({
        ...base,
        limit: { context: 8192, output: 1.5 },
      }).success,
    ).toBe(false)
  })

  test("AE-11/AE-16: PackageUpdates rejects query/fragment URLs and PackageUpdateClient preserves path prefix and rejects blank versions", async () => {
    expect(PackageUpdates.safeParse({ server_url: "https://updates.example.com/mirror" }).success).toBe(true)
    expect(
      PackageUpdates.safeParse({ server_url: "https://updates.example.com/mirror?channel=stable" }).success,
    ).toBe(false)
    expect(
      PackageUpdates.safeParse({ server_url: "https://updates.example.com/mirror#stable" }).success,
    ).toBe(false)

    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          package_updates: { server_url: "https://updates.example.com/mirror" },
        })
        const requestedURLs: string[] = []
        const blankVersionFetcher = (async (input: RequestInfo | URL) => {
          requestedURLs.push(String(input))
          return new Response(
            JSON.stringify({
              version: "   ",
              sha256: "a".repeat(64),
              archive_base64: Buffer.from("zip", "utf8").toString("base64"),
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          )
        }) as unknown as typeof fetch

        await expect(
          PackageUpdateClient.fetchArchive({
            kind: "skill",
            identity: "weather",
            fetcher: blankVersionFetcher,
          }),
        ).rejects.toMatchObject({ name: "PackageUpdateFetchError" })
        expect(requestedURLs).toEqual(["https://updates.example.com/mirror/v1/skills/weather"])
      },
    })
  }, 30_000)

  test("AE-12: runErrorObject unwraps primary cause from AggregateError while preserving settlementErrors", () => {
    const primary = new Error("file is not a database")
    const settlement = new Error("close failed")
    const agg = new AggregateError([primary, settlement], "In-process CLI operation and runtime settlement both failed")
    const projected = runErrorObject(agg)
    expect(projected.name).toBe("Error")
    expect(projected.data.message).toBe("file is not a database")
    expect(projected.data.settlementErrors).toEqual(["close failed"])
  })

  test("AE-14: CodingCli rejects directory paths as configured executable commands", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "r9-coding-cli-dir-"))
    const prev = process.env.OPENCORVUS_CODING_CLI_CODEX_BIN
    try {
      process.env.OPENCORVUS_CODING_CLI_CODEX_BIN = dir
      expect(() => CodingCli.resolve("codex")).toThrow(/not an executable file/i)
      const listed = await CodingCli.list()
      expect(listed.issues.some((issue) => issue.id === "codex" && issue.message.includes("not an executable file"))).toBe(
        true,
      )
    } finally {
      if (prev === undefined) delete process.env.OPENCORVUS_CODING_CLI_CODEX_BIN
      else process.env.OPENCORVUS_CODING_CLI_CODEX_BIN = prev
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("AE-17: Wildcard.match handles literal asterisks in input matched against wildcard patterns", () => {
    expect(Wildcard.match("*x", "*y")).toBe(false)
    expect(Wildcard.match("*abc", "*c")).toBe(true)
    expect(Wildcard.match("a*b", "a*b")).toBe(true)
  })
})

describe("Round 9 Phase 2 — Text, Windows CRLF, Patch, QuickNote & Interactive Artifact contracts (Slice AD)", () => {
  test("AD-01: replaceExact never splits Windows CRLF boundaries during single or replaceAll substitutions", () => {
    const crlf = "alpha\r\nbeta\r\ngamma\r\n"
    expect(replaceExact(crlf, "\nbeta\r\n", "\nBETA\r\n")).toBe("alpha\r\nBETA\r\ngamma\r\n")
    expect(replaceExact("one\r\n\r\ntwo\r\n", "\n\r\n", "\n")).toBe("one\r\ntwo\r\n")
    expect(replaceExact("a\r\nb\r\n", "a\r", "A\r")).toBe("A\r\nb\r\n")
  })

  test("AD-02: QuickNoteContent rejects unpaired UTF-16 surrogates", () => {
    expect(validateContent("clean quicknote 🦉")).toBe(true)
    expect(validateContent("broken \uD800 note")).toBe(false)
    expect(QuickNoteContent.safeParse("broken \uDC00 note").success).toBe(false)
  })

  test("AD-03: table@1 interactive artifact rejects padded column IDs and row keys absent from declared columns", () => {
    const padded = PublishableInteractiveArtifactPayload.safeParse({
      schemaVersion: "1",
      renderer: "table@1",
      title: "Padded",
      columns: [{ id: " name ", label: "Name", dataType: "string" }],
      rows: [{ name: "Alice" }],
    })
    expect(padded.success).toBe(false)

    const mismatched = PublishableInteractiveArtifactPayload.safeParse({
      schemaVersion: "1",
      renderer: "table@1",
      title: "Mismatch",
      columns: [{ id: "name", label: "Name", dataType: "string" }],
      rows: [{ wrong_key: "Alice" }],
    })
    expect(mismatched.success).toBe(false)

    const clean = PublishableInteractiveArtifactPayload.safeParse({
      schemaVersion: "1",
      renderer: "table@1",
      title: "Clean",
      columns: [{ id: "name", label: "Name", dataType: "string" }],
      rows: [{ name: "Alice" }],
    })
    expect(clean.success).toBe(true)
  })

  test("AD-04/AD-05/AD-06/AD-10: Patch enforces binary rejection, strict EOF pure-insertion anchoring, nearest CRLF preservation, and CR line splitting", () => {
    expect(() => assertTextBytesNotBinary(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]), "img.png")).toThrow(
      /binary/i,
    )
    expect(() => Patch.decodePatchSourceBytes(new Uint8Array([65, 0, 66]), "bin.dat")).toThrow(/binary/i)

    function updateChunks(patch: ReturnType<typeof Patch.parsePatch>) {
      const h = patch.hunks[0]
      if (h?.type === "update") return h.chunks
      throw new Error("Expected an update hunk")
    }
    const eofMismatch = Patch.parsePatch(
      ["*** Begin Patch", "*** Update File: sample.txt", "@@ anchor", "+inserted", "*** End of File", "*** End Patch"].join(
        "\n",
      ),
    )
    expect(() =>
      Patch.deriveNewContentsFromContent("sample.txt", "anchor\ntrailing\n", updateChunks(eofMismatch)),
    ).toThrow(/End of File|end of file/i)

    const crlfAppend = Patch.parsePatch(
      ["*** Begin Patch", "*** Update File: win.txt", "@@", "+tail", "*** End of File", "*** End Patch"].join("\n"),
    )
    const derived = Patch.deriveNewContentsFromContent("win.txt", "first\r\nsecond", updateChunks(crlfAppend))
    expect(derived).toBe("first\r\nsecond\r\ntail")

    const crReplace = Patch.parsePatch(
      ["*** Begin Patch", "*** Update File: mac.txt", "@@", "-two", "+TWO", "*** End Patch"].join("\n"),
    )
    const crDerived = Patch.deriveNewContentsFromContent("mac.txt", "one\rtwo\rthree", updateChunks(crReplace))
    expect(crDerived).toBe("one\rTWO\rthree")
  })
})

describe("Round 9 Phase 3 — Engine, Protocol, Metrics, Acceptance, Artifacts, DecisionLog & Lease contracts (Slice AC)", () => {
  test("AC-01: Budget rejects empty and unknown keys, while budgetRow emits only defined columns", () => {
    expect(Budget.safeParse({}).success).toBe(false)
    expect(Budget.safeParse({ max_executor_groups: 2 }).success).toBe(false)
    expect(Budget.safeParse({ maxExecutorGroups: 3 }).success).toBe(true)
    expect(budgetRow({ maxExecutorGroups: 3 })).toEqual({ max_executor_groups: 3 })
  })

  test("AC-06: renderSpecsAsText preserves cwd, args, expect.exit_code, inputs, and rubric thresholds", () => {
    const specs = parseAcceptanceSpecs(
      [
        {
          id: "acc-shell",
          title: "Run checker",
          severity: "essential",
          scorers: [
            {
              type: "heuristic",
              name: "check-cmd",
              spec: { kind: "shell", cmd: "bun test", cwd: "packages/app" },
              expect: { exit_code: 0 },
            },
            {
              type: "heuristic",
              name: "check-script",
              spec: { kind: "script_ref", path: "script/verify.ts", args: ["--strict"] },
              expect: { exit_code: 2 },
            },
            {
              type: "llm_judge",
              name: "quality-judge",
              criteria: "Verify output matches every requirement.",
              inputs: ["acceptance_summary", "changed_files"],
              rubric: [
                { score: 0, label: "missing", anchor: "Fails contract", passes: false },
                { score: 1, label: "met", anchor: "Satisfies contract", passes: true },
              ],
            },
          ],
        },
      ],
      "round9 test",
    )
    const rendered = renderSpecsAsText(specs)
    expect(rendered).toContain("(cwd=packages/app)")
    expect(rendered).toContain("expect.exit_code=0")
    expect(rendered).toContain('args=["--strict"]')
    expect(rendered).toContain("expect.exit_code=2")
    expect(rendered).toContain("[inputs=acceptance_summary, changed_files]")
    expect(rendered).toContain("score 1 (met, pass): Satisfies contract")
  })

  test("AC-03/AC-04/AC-05/AC-10/AC-11/AC-12: durable invariants for protocol monotonicity, future cursors, cross-task metrics, artifacts, decision log & leases", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskA = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Round9 Task A" })
        const taskB = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Round9 Task B" })

        // AC-01 direct EngineService.updateTaskBudget rejects empty object
        await expect(EngineService.updateTaskBudget(taskA, {} as unknown as { maxExecutorGroups: number })).rejects.toThrow()

        // AC-03 monotonic emitted_at within task aggregate
        const tFuture = Date.now() + 60_000
        const first = await ProtocolStore.appendEvent({
          kind: "event",
          type: "task.progress",
          aggregate: "task",
          aggregate_id: taskA,
          source: "round9.test",
          emitted_at: tFuture,
          payload: { summary: "first" },
        })
        const second = await ProtocolStore.appendEvent({
          kind: "event",
          type: "task.progress",
          aggregate: "task",
          aggregate_id: taskA,
          source: "round9.test",
          emitted_at: tFuture - 50_000,
          payload: { summary: "second" },
        })
        expect(second.sequence).toBeGreaterThan(first.sequence)
        expect(second.time.emitted).toBeGreaterThanOrEqual(first.time.emitted)

        // AC-04 future durable cursor throws HTTPException(400)
        const latest = ProtocolStore.latestTaskSequence(taskA)
        let cursorStatus: number | undefined
        try {
          conversationEventPage(taskA, {
            after: latest + 10,
            limit: 50,
            rewindCursor: null,
          })
        } catch (error) {
          cursorStatus = (error as { status?: number }).status
        }
        expect(cursorStatus).toBe(400)

        // AC-05 cross-task metric result rejected with MetricWriteError
        const spec = registerBaselineSpec({
          task_id: taskA,
          scope: "global",
          goal_id: null,
          name: "r9-score",
          description: "score",
          unit: "pts",
          direction: "higher_better",
          target: 1,
          floor: 0,
          weight: 1,
          observation_class: "quality",
          evaluator_kind: "shell",
          evaluator_config: { cmd: "echo 1" },
        })
        const snapID = crypto.randomUUID()
        expect(() =>
          writeMetricResult({
            metric_spec_id: spec.id,
            task_id: taskB,
            iteration: 1,
            delivery_slice_revision_id: null,
            raw_value: 1,
            normalized_value: 1,
            met_target: true,
            met_floor: true,
            evidence_fresh: true,
            evidence_ref: {
              snapshot: {
                schema_version: 2,
                project_id: Instance.project.id,
                task_id: taskB,
                snapshot_id: snapID,
                manifest_sha256: "a".repeat(64),
              },
              tree: "workspace",
              path: "result.txt",
              media_type: "text/plain",
              sha256: "b".repeat(64),
              bytes: 2,
            },
          }),
        ).toThrow(/belongs to Task/)

        // AC-10 cross-task resource read -> ArtifactReadNotFoundError, out-of-range -> ArtifactReadRangeError
        const crossTaskResourceLocator = {
          source: "task_artifact_resource" as const,
          ref: {
            snapshot: {
              schema_version: 2 as const,
              project_id: Instance.project.id,
              task_id: taskB,
              snapshot_id: crypto.randomUUID(),
              manifest_sha256: "a".repeat(64),
            },
            tree: "workspace" as const,
            path: "hello.txt",
            media_type: "text/plain",
            sha256: "b".repeat(64),
            bytes: 5,
          },
        }
        await expect(
          readTaskArtifactBytes({
            authority: { taskID: taskA, projectID: Instance.project.id, projectDirectory: project.path },
            read: { locator: crossTaskResourceLocator, byte_offset: 99, max_bytes: 16 },
          }),
        ).rejects.toBeInstanceOf(ArtifactReadNotFoundError)

        const ownTaskResourceLocator = {
          source: "task_artifact_resource" as const,
          ref: {
            ...crossTaskResourceLocator.ref,
            snapshot: { ...crossTaskResourceLocator.ref.snapshot, task_id: taskA },
          },
        }
        await expect(
          readTaskArtifact({
            authority: { taskID: taskA, projectID: Instance.project.id, projectDirectory: project.path },
            read: { locator: ownTaskResourceLocator, byte_offset: 99, max_bytes: 16 },
          }),
        ).rejects.toBeInstanceOf(ArtifactReadRangeError)

        // AC-11 decision-log validates taskID & goalID ownership
        const orphanTask = Identifier.ascending("task")
        expect(() =>
          createDecisionLog(orphanTask).append({
            phase: "plan",
            key: "orphan",
            value: "v",
            reason: "r",
          }),
        ).toThrow(/missing Task/)

        const goalID = Identifier.ascending("goal")
        Database.use((db) => {
          db.insert(EngineGoalTable)
            .values({
              id: goalID,
              task_id: taskB,
              title: "Goal B",
              slug: "goal-b",
              objective: "Obj B",
              acceptance_specs: [],
              owned_paths: [],
              kind: "feature",
              priority: "blocking",
              source: "architect",
              order_index: 0,
              time_created: Date.now(),
              time_updated: Date.now(),
            })
            .run()
        })
        expect(() =>
          createDecisionLog(taskA).append({
            goalID,
            phase: "plan",
            key: "cross-goal",
            value: "v",
            reason: "r",
          }),
        ).toThrow(/belongs to Task/)

        // AC-12 control-lease acquire rejects overflow/fractional durations identically to renew
        expect(() =>
          Database.immediateTransaction((db) =>
            acquireControlLeaseInTransaction(db, {
              target: "task_root_ingress",
              targetID: taskA,
              ownerOccurrenceID: "owner-1",
              now: Date.now(),
              leaseMilliseconds: Number.MAX_SAFE_INTEGER,
            }),
          ),
        ).toThrow(/safe integer/i)

        expect(() =>
          Database.immediateTransaction((db) =>
            acquireControlLeaseInTransaction(db, {
              target: "task_root_ingress",
              targetID: taskA,
              ownerOccurrenceID: "owner-1",
              now: Date.now(),
              leaseMilliseconds: 1.5,
            }),
          ),
        ).toThrow(/positive safe integer/i)

        const acquired = Database.immediateTransaction((db) =>
          acquireControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID: taskA,
            ownerOccurrenceID: "owner-ok",
            now: Date.now(),
            leaseMilliseconds: 30_000,
          }),
        )
        expect(acquired.acquired).toBe(true)
        expect(() =>
          Database.immediateTransaction((db) =>
            renewControlLeaseInTransaction(db, {
              target: "task_root_ingress",
              targetID: taskA,
              leaseID: acquired.lease.id,
              ownerOccurrenceID: "owner-ok",
              leaseMilliseconds: Number.MAX_SAFE_INTEGER,
            }),
          ),
        ).toThrow(/extend into the future/i)

        // AC-07 blank x-opencorvus-request-id rejected with 400 BEFORE preparing directory
        const nonExistentDir = path.join(project.path, "never-created-by-blank-header")
        const resp = await Server.App().request(`/task?directory=${encodeURIComponent(nonExistentDir)}&init-git=true`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-request-id": "   ",
          },
          body: JSON.stringify({
            productPillar: "code",
            promptProfile: "general",
            request: "should reject before mkdir",
          }),
        })
        expect(resp.status).toBe(400)
        expect(await fs.stat(nonExistentDir).then(() => true, () => false)).toBe(false)

        // Confirm Task table rows remain healthy
        const rowA = Database.use((db) =>
          db.select({ id: EngineTaskTable.id }).from(EngineTaskTable).where(eq(EngineTaskTable.id, taskA)).get(),
        )
        expect(rowA?.id).toBe(taskA)
      },
    })
  }, 60_000)
})
