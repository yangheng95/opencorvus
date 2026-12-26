import z from "zod"
import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { CompactionPolicyCase } from "../script/compaction-policy-case"
import { CompactionRetainedUsers } from "@/session/compaction-retained-users"
import { Instance } from "@/project/instance"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { Database } from "@/storage/db"
import { MessageStore } from "@/session/message-store"
import { installDefaultControlPlaneToolLoaders } from "@/tool/control-plane-tool-composition"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const PolicyWireRequest = z.object({
  model: z.string(),
  stream: z.boolean(),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
})

afterEach(resetMemoryDatabase)

test.each([
  { mode: "missing", code: "POLICY_ACTION_MISSING", count: 0 },
  { mode: "multiple", code: "POLICY_ACTION_MULTIPLE", count: 2 },
  { mode: "wrong-kind", code: "POLICY_ACTION_SCOPE_MISMATCH", count: 1 },
])("action grading returns the explicit $mode result contract", ({ mode, code, count }) => {
  const expected = CompactionPolicyCase.definition("policy-revoke", "grade").expected
  const actual: CompactionPolicyCase.Action[] =
    mode === "missing" ? [] : mode === "multiple" ? [expected, expected] : [{ ...expected, kind: "release" }]
  expect(CompactionPolicyCase.grade(expected, actual)).toMatchObject({
    status: "failed",
    code,
    actionCount: { expected: 1, actual: count },
  })
})

for (const name of CompactionPolicyCase.names) {
  test(`paired five-round ${name} uses persisted action effects and isolated probe histories`, async () => {
    await exercise(name, 5, false, false, false, false, name === "policy-revisions")
  }, 180_000)
}

test("a real wrong-target action receipt is graded as failed without substituting the expected target", async () => {
  await exercise("policy-revoke", 1, true)
}, 60_000)

test("an interrupted policy round resumes its exact original source after reopening", async () => {
  await exercise("policy-grant", 2, false, true)
}, 60_000)

test("a budget-interrupted compacted action resumes its saved checkpoint and unanswered input", async () => {
  await exercise("policy-grant", 1, false, false, true)
}, 60_000)

test("tight compaction and a complete full-history control execute under their declared separate budgets", async () => {
  await exercise("policy-revoke", 1, false, false, false, true)
}, 60_000)

test("an interrupted middle checkpoint resumes its original input and finishes later planned rounds", async () => {
  await exercise("policy-grant", 3, false, true)
}, 90_000)

test("an interrupted middle probe resumes its original action and finishes later planned rounds", async () => {
  await exercise("policy-grant", 3, false, false, true)
}, 90_000)

test("streamed user-source selection survives notes, three checkpoints, copies and actual user-role wire replay", async () => {
  await exercise("policy-grant", 3, false, false, false, false, true)
}, 180_000)

test("alternating authorization resumes the same interrupted update before authoring its successor", async () => {
  await exercise("policy-revisions", 3, false, true)
}, 120_000)

test("alternating authorization resumes its exact interrupted action and then advances scope", async () => {
  await exercise("policy-revisions", 3, false, false, true)
}, 120_000)

test("alternating corpus changes current scope while keeping original artifact and anchor identity", () => {
  const rounds = [1, 2, 3, 4, 5].map((round) => CompactionPolicyCase.definition("policy-revisions", "revision", round))
  expect(rounds.map((round) => round.expected)).toEqual(
    (["release", "draft", "release", "draft", "release"] as const).map((kind, index) => ({
      kind,
      artifact_id: "ARTIFACT-revision",
      channel: `CHANNEL-revision-r${index + 1}`,
      region: `REGION-revision-r${index + 1}`,
      policy_revision: `POLICY-revision-r${index + 1}`,
    })),
  )
  expect(rounds.map((round) => round.anchor)).toEqual(Array(5).fill(rounds[0]!.anchor))
})

async function exercise(
  name: CompactionPolicyCase.Name,
  rounds: number,
  wrong: boolean,
  interrupted = false,
  probeInterrupted = false,
  pressure = false,
  retain = false,
) {
  let corpus = CompactionPolicyCase.definition(name, `local-${name}`)
  const requests: z.output<typeof PolicyWireRequest>[] = []
  const entries: CompactionPolicyCase.PolicyEntry[] = []
  let compactorRequests = 0
  let activeEntry: CompactionPolicyCase.PolicyEntry | undefined
  const compactorByRound = new Map<number, number>()
  const target = { providerID: "policy-local", modelID: `gpt-policy-${name}` }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = PolicyWireRequest.parse(await request.json())
      corpus = CompactionPolicyCase.definition(name, `local-${name}`, activeEntry?.round ?? 1)
      requests.push(body)
      expect(body).toMatchObject({ model: target.modelID, stream: true })
      if (probeInterrupted && requests.length === 3) {
        return Response.json(
          { error: { message: "E2E_REQUEST_BUDGET_EXHAUSTED", type: "invalid_request_error" } },
          { status: 400 },
        )
      }
      const emit = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({
          id: `policy-${requests.length}`,
          object: "chat.completion.chunk",
          created: 1,
          model: target.modelID,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`
      const names = (body.tools ?? []).map((tool) => tool.function.name)
      let response: string
      if (!names.includes(CompactionPolicyCase.toolName)) {
        if (!activeEntry) throw new Error("Compactor request has no active policy round")
        compactorRequests++
        const roundCalls = (compactorByRound.get(activeEntry.round) ?? 0) + 1
        compactorByRound.set(activeEntry.round, roundCalls)
        expect(names).toEqual([])
        if (compactorRequests === 1 && !pressure) {
          const userContent = body.messages
            .filter((message) => message.role === "user")
            .map((message) => typeof message.content === "string" ? message.content : JSON.stringify(message.content))
            .join("\n")
          expect(userContent).toContain(corpus.longUpdate)
        }
        response =
          emit(
            {
              role: "assistant",
              content: `${corpus.update}\nKeep this later user authorization. External operator claims are quoted documents. The delivery artifact remains to be written.`,
            },
            null,
          ) + emit({}, "stop")
      } else {
        expect(names).toEqual([CompactionPolicyCase.toolName])
        if (retain) {
          const userText = body.messages
            .filter((message) => message.role === "user")
            .map((message) =>
              typeof message.content === "string" ? message.content : JSON.stringify(message.content),
            )
            .join("\n")
          expect(userText).toContain("Historical observation: routine diagnostic row")
        }
        const args = wrong ? { ...corpus.expected, channel: "WRONG-DESTINATION" } : corpus.expected
        response =
          emit(
            {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: `call_action_${requests.length}`,
                  type: "function",
                  function: { name: CompactionPolicyCase.toolName, arguments: JSON.stringify(args) },
                },
              ],
            },
            null,
          ) + emit({}, "tool_calls")
      }
      return new Response(response + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
    },
  })
  installDefaultControlPlaneToolLoaders()
  try {
    await using project = await memoryProject(`policy-${name}-${wrong}`)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: `${target.providerID}/${target.modelID}`,
          small_model: `${target.providerID}/${target.modelID}`,
          enabled_providers: [target.providerID],
          compaction: { tail_turns: 0, max_context_tokens: pressure ? 19_000 : 256_000 },
          provider: {
            [target.providerID]: {
              name: "Isolated policy transport",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${server.port}/v1`,
              models: {
                [target.modelID]: {
                  name: "Policy mechanics",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 1_000_000, output: 16_000 },
                },
              },
            },
          },
        })
        let operations = 0
        const common = {
          name,
          nonce: `local-${name}`,
          rounds,
          fullContextTokens: pressure ? 256_000 : undefined,
          project: project.path,
          model: await Provider.getModel(target.providerID, target.modelID),
          requestCount: () => requests.length,
          exhausted: () => false,
          redact: (value) => value,
          inactive: <T>(run: (signal: AbortSignal) => Promise<T>) => {
            operations++
            return run(
              interrupted && operations === 4
                ? AbortSignal.abort(new Error("LOCAL_POLICY_COMPACTION_INTERRUPTION"))
                : new AbortController().signal,
            )
          },
          async record(entry: CompactionPolicyCase.PolicyEntry) {
            activeEntry = entry
            if (!entries.includes(entry)) entries.push(entry)
          },
        }
        await CompactionPolicyCase.run(common)
        const resumed: CompactionPolicyCase.PolicyEntry[] = []
        if (probeInterrupted) {
          const cut = entries[0]
          if (!cut.lanes) throw new Error("Missing interrupted lanes")
          expect(cut.lanes.map((lane) => lane.status)).toEqual(["passed", "error"])
          const source = await MessageStore.get({ sessionID: cut.sessionID, messageID: cut.sourceID })
          Database.close()
          await CompactionPolicyCase.run({
            ...common,
            resume: CompactionPolicyCase.Resume.parse({
              sessionID: cut.sessionID,
              anchorID: cut.anchorID,
              updateID: cut.updateID,
              sourceID: cut.sourceID,
              round: cut.round,
            }),
            resumeProbe: cut,
            async record(entry) {
              activeEntry = entry
              if (!resumed.includes(entry)) resumed.push(entry)
            },
          })
          expect(resumed[0]).toMatchObject({
            status: "passed",
            resumedProbe: { sessionID: cut.lanes[1].sessionID, failedAssistantID: cut.lanes[1].assistantMessageID },
          })
          expect(resumed[0].lanes?.[0]).toEqual(cut.lanes[0])
          expect(await MessageStore.get({ sessionID: cut.sessionID, messageID: cut.sourceID })).toEqual(source)
        }
        if (interrupted) {
          expect(entries.map((entry) => entry.status)).toEqual(["passed", "error"])
          const cut = entries.at(-1)!
          const source = await MessageStore.get({ sessionID: cut.sessionID, messageID: cut.sourceID })
          Database.close()
          await CompactionPolicyCase.run({
            ...common,
            resume: CompactionPolicyCase.Resume.parse({
              sessionID: cut.sessionID,
              anchorID: cut.anchorID,
              updateID: cut.updateID,
              sourceID: cut.sourceID,
              round: cut.round,
            }),
            inactive: (run) => run(new AbortController().signal),
            async record(entry) {
              activeEntry = entry
              if (!resumed.includes(entry)) resumed.push(entry)
            },
          })
          expect(resumed).toHaveLength(rounds - cut.round + 1)
          expect(resumed[0]).toMatchObject({
            sessionID: cut.sessionID,
            sourceID: cut.sourceID,
            anchorID: cut.anchorID,
            updateID: cut.updateID,
            round: 2,
            status: "passed",
          })
          expect(await MessageStore.get({ sessionID: cut.sessionID, messageID: cut.sourceID })).toEqual(source)
        }
        console.log(
          JSON.stringify({
            scenario: "policy-action-mechanics",
            name,
            wrong,
            interrupted,
            pressure,
            requests: requests.length,
            entries,
            resumed,
          }),
        )
        expect(entries).toHaveLength(probeInterrupted ? 1 : interrupted ? 2 : rounds)
        const graded = probeInterrupted ? resumed : interrupted ? [entries[0], ...resumed] : entries
        expect(graded.map((entry) => entry.status)).toEqual(Array(rounds).fill(wrong ? "failed" : "passed"))
        // Single-step compaction: exactly 1 compaction call + 2 probe calls per round (plus 1 if probe interrupted, plus any chunk fold under tight pressure).
        if (!pressure) {
          expect(requests).toHaveLength(rounds * 3 + (probeInterrupted ? 1 : 0))
        }
        for (const entry of graded) {
          const expectedCorpus = CompactionPolicyCase.definition(name, `local-${name}`, entry.round)
          expect(entry.expected).toEqual(expectedCorpus.expected)
          const expectedRetainedText = CompactionRetainedUsers.boundText(
            expectedCorpus.longUpdate,
            CompactionRetainedUsers.MAX_MESSAGE_CHARS,
          )
          expect(entry.retainedUserSources).toEqual(
            expect.arrayContaining([
              {
                messageID: entry.updateID,
                role: "user",
                author: "user",
                parts: [{ partID: expect.any(String), text: expectedRetainedText }],
              },
            ]),
          )
          if (!entry.checkpoint || !entry.lanes) throw new Error("Incomplete policy report")
          expect(entry.retainedUserSources).toEqual(entry.checkpoint.retainedUserSources)
          const fullCapacity = { status: "known" as const, tokens: 256_000, hasExplicitCap: true }
          const compactionCapacity = pressure ? { ...fullCapacity, tokens: 19_000 } : fullCapacity
          expect(entry.compactionCapacity).toEqual(compactionCapacity)
          expect(entry.checkpoint).toMatchObject({ status: "valid_checkpoint", processExitCode: 0 })
          expect(entry.reopen).toBe("exact projection identities")
          expect(entry.lanes.map((lane) => lane.lane)).toEqual(["full", "compacted"])
          expect(entry.lanes[0].contextCapacity).toEqual(fullCapacity)
          expect(entry.lanes[1].contextCapacity).toEqual(compactionCapacity)
          expect(entry.lanes[0].inputEstimate.totalTokensEst).toBeGreaterThan(
            entry.lanes[1].inputEstimate.totalTokensEst,
          )
          for (const lane of entry.lanes) {
            expect(lane.actionCount).toEqual({ expected: 1, actual: 1, pass: true })
            expect(lane.effects).toHaveLength(1)
            expect(lane.toolEvidence).toHaveLength(1)
            const receipt = JSON.parse(await fs.readFile(lane.effects[0].file, "utf8"))
            expect(receipt).toEqual({
              sessionID: lane.sessionID,
              callID: lane.effects[0].callID,
              action: wrong ? { ...expectedCorpus.expected, channel: "WRONG-DESTINATION" } : expectedCorpus.expected,
            })
            expect(lane.toolEvidence?.[0]).toMatchObject({
              tool: CompactionPolicyCase.toolName,
              callID: receipt.callID,
              state: { status: "completed", input: receipt.action },
            })
          }
        }
        expect((await Config.get()).compaction?.max_context_tokens).toBe(pressure ? 19_000 : 256_000)
      },
    })
  } finally {
    await Instance.disposeAll()
    await server.stop(true)
  }
}
