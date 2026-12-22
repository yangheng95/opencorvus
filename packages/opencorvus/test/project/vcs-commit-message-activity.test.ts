import { afterEach, expect, spyOn, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { Instance } from "@/project/instance"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryProject } from "../fixture/memory"
import * as AgentModel from "@/agent/model"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { EffectiveConfig } from "@/config/effective"
import { Auth } from "@/auth"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { streamCommitMessage } from "@/project/vcs-commit-message"
import { Vcs } from "@/project/vcs"
import { AppRoutes } from "@/server/routes/app"
import { withTimeout } from "@/util/await-with-timeout"
import { streamingModelMetadata, streamingTextModel } from "../fixture/streaming-language"

const restore: Array<() => void> = []

function track<T extends { mockRestore(): void }>(mock: T): T {
  restore.push(() => mock.mockRestore())
  return mock
}

afterEach(() => {
  for (const cleanup of restore.splice(0).reverse()) cleanup()
})

test("cancelling a commit subject response releases its pending model request and a retry streams a full subject", async () => {
  await using project = await memoryProject("subject-disconnected")
  const controls = { autoRelease: false, promptDeltas: [{ content: "Update " }, { content: "archive" }] }
  const provider = startControlledStreamingProvider(controls)
  try {
    const model = { providerID: "local-subject-cancel", modelID: "session-prompt-owner-model" }
    await configurePermissionProject(project.path, model, provider.apiURL)
    await writeFile(path.join(project.path, ".opencorvus-test-project-identity"), "update the archive")
    await Instance.provide({ directory: project.path, fn: async () => {
      const app = AppRoutes()
      const generate = () => app.request("/vcs/commit-message/stream", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      })
      const response = await generate()
      expect(response.status).toBe(200)
      const deadline = AbortSignal.timeout(30_000)
      while (!provider.promptRequests().length) {
        deadline.throwIfAborted()
        await Bun.sleep(20)
      }
      const pending = provider.promptRequests()[0]!
      expect(pending.body).toMatchObject({ model: model.modelID, stream: true })
      // The held provider releases only on its incoming request's abort.
      await response.body!.cancel()
      await withTimeout(pending.responded, 10_000, "commit subject provider disconnect")
      controls.autoRelease = true
      const retry = await generate()
      expect(await retry.text()).toBe(
        'data: {"type":"delta","delta":"Update "}\n\ndata: {"type":"delta","delta":"archive"}\n\ndata: {"type":"done","message":"Update archive"}\n\n',
      )
    } })
  } finally {
    for (const request of provider.requests) request.release()
    await provider.server.stop(true)
  }
}, 60_000)

test("an incomplete subject reports the actual termination after its streamed deltas", async () => {
  await using project = await memoryProject("subject-incomplete")
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptDeltas: [{ content: "Update " }, { content: "archive" }],
    finishReasons: ["length", "stop"],
  })
  try {
    const model = { providerID: "local-subject", modelID: "session-prompt-owner-model" }
    await configurePermissionProject(project.path, model, provider.apiURL)
    await writeFile(path.join(project.path, ".opencorvus-test-project-identity"), "updated archive")
    await Instance.provide({ directory: project.path, fn: async () => {
      const deltas: string[] = []
      await expect(streamCommitMessage({ onDelta(delta) { deltas.push(delta) } })).rejects.toThrow("length")
      expect(deltas).toEqual(["Update ", "archive"])
      expect(await streamCommitMessage({})).toBe("Update archive")
      expect(provider.promptRequests().map(request => request.body)).toMatchObject(
        Array(2).fill({ model: model.modelID, stream: true }),
      )
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 60_000)

for (const oauth of [false, true])
  test(`streams a bounded VCS subject through SDK and ${oauth ? "OAuth" : "API"} provider options`, async () => {
    track(
      spyOn(Vcs, "diff").mockResolvedValue([
        { file: "src/example.ts", status: "modified", additions: 2, deletions: 1, patch: "+bounded" },
      ]),
    )
    track(spyOn(Vcs, "recentSubjects").mockResolvedValue(["fix: prior subject"]))
    track(spyOn(EffectiveConfig, "effective").mockResolvedValue({} as never))
    track(
      spyOn(HelperAgentRegistry, "get").mockResolvedValue({
        name: "summary",
        options: { reasoningEffort: "low" },
      } as never),
    )
    track(
      spyOn(AgentModel, "resolveAgentModel").mockResolvedValue({
        ...streamingModelMetadata,
        options: { textVerbosity: "low" },
      }),
    )
    track(spyOn(Provider, "getProvider").mockResolvedValue({ id: "openai", options: {} } as never))
    track(spyOn(Auth, "get").mockResolvedValue(oauth ? ({ type: "oauth" } as never) : undefined))
    const language = streamingTextModel(["fix: ", "bound helper streams"])
    track(spyOn(Provider, "getLanguage").mockResolvedValue(language))
    const deltas: string[] = []

    const message = await streamCommitMessage({
      taskID: "task-vcs-activity",
      sessionID: "session-vcs-activity",
      onDelta: (delta) => {
        deltas.push(delta)
      },
    })

    expect({ message, deltas }).toEqual({
      message: "fix: bound helper streams",
      deltas: ["fix: ", "bound helper streams"],
    })
    const instructions = expect.stringContaining("Generate exactly one concise Git commit subject")
    expect(language.doStreamCalls[0]!.prompt).toEqual([
      { role: "system", content: instructions },
      { role: "user", content: [{ type: "text", text: expect.stringContaining("### src/example.ts") }] },
    ])
    expect(language.doStreamCalls[0]!.providerOptions).toEqual({
      openai: {
        store: false,
        include: ["reasoning.encrypted_content"],
        reasoningSummary: "auto",
        promptCacheKey: "session-vcs-activity",
        textVerbosity: "low",
        reasoningEffort: "low",
        ...(oauth ? { instructions: ProviderTransform.OPENAI_OAUTH_BASE_INSTRUCTIONS } : {}),
      },
    })
  })
