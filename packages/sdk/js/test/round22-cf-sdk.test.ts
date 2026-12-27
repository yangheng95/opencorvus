import { expect, test } from "bun:test"
import { RUNTIME_TEMPLATE_IDS } from "../../../opencorvus/src/agent/runtime-template-id.js"
import { patchTransportTemplate } from "../script/build.js"
import { validateExpertSquadPackageDefinition, type ExpertSquadPackageDefinition } from "../src/expert-squad-authoring.js"
import type { ServerSentEventsOptions, ServerSentEventsResult } from "../src/gen/core/serverSentEvents.gen.js"

function definition(role = "build"): ExpertSquadPackageDefinition {
  return {
    manifest: {
      schema_version: 2,
      namespace: "example",
      id: "demo",
      label: "Demo",
      version: "2026.12.27.1",
      product_pillars: ["work"],
      readme: "README.md",
      selector: { summary: "Build", selection_guidance: "Select for builds", instructions: "selector.md" },
      capability_sets: {},
      capability_projection: {
        scheduler: { base_role: "orchestrator", capability_refs: [] },
        agents: {
          builder: {
            label: "Builder",
            base_role: role,
            capability_refs: [],
            ...(role === "integrity" ? { execution_contract: "platform_integrity_review" as const } : {}),
          },
        },
        virtual_workflows: {},
      },
    },
    files: { "README.md": "---\ntitle: Demo\n---\n# Demo", "selector.md": "Use for builds" },
  }
}

test("authoring admits the host worker template inventory and retains authored metadata", () => {
  for (const id of RUNTIME_TEMPLATE_IDS) {
    const input = definition(id)
    const validated = validateExpertSquadPackageDefinition(input)
    expect(validated.manifest.capability_projection.agents.builder!.base_role).toBe(id)
    expect(validated.files["README.md"]).toBe(input.files["README.md"])
  }
})

test("authoring reports host admission failures at their package paths", () => {
  const input = definition("unknown-worker")
  const files = {
    ...input.files,
    "README.md": new TextEncoder().encode("---\r\ntitle: Demo\r\n---\r\n "),
    "notes.txt": "notes",
  }
  let failure: unknown
  try {
    validateExpertSquadPackageDefinition({ ...input, files })
  } catch (error) {
    failure = error
  }
  expect(failure).toMatchObject({
    name: "ExpertSquadValidationError",
    diagnostics: [
      { path: "files.notes.txt", message: 'unknown top-level entry "notes.txt"' },
      { path: "files.README.md", message: "Expert squad README: required package file must not be blank: README.md" },
      {
        path: "manifest.capability_projection.agents.builder.base_role",
        message: 'unknown runtime template "unknown-worker"',
      },
    ],
  })
})

// Execute the installed generator template in memory so the checked-in client stays untouched.
const base = new URL("../node_modules/@hey-api/openapi-ts/dist/clients/", import.meta.url)
const template = await Bun.file(new URL("core/serverSentEvents.ts", base)).text()
const code = new Bun.Transpiler({ loader: "ts" }).transformSync(patchTransportTemplate("events", template))
const generated: {
  createSseClient(options: ServerSentEventsOptions & { sseAllowReplay?: boolean }): ServerSentEventsResult
} = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))
const transport = (respond: (request: Request) => Response): typeof fetch =>
  Object.assign(async (input: RequestInfo | URL) => respond(new Request(input)), { preconnect: fetch.preconnect })

test.each(["/panel/message/stream", "/vcs/commit-message/stream"])(
  "interrupted POST %s has one submission",
  async (route) => {
    const requests: string[] = []
    const interrupted = new Error("connection lost after admission")
    const { stream } = generated.createSseClient({
      url: "http://localhost" + route,
      method: "POST",
      serializedBody: "{}",
      sseMaxRetryAttempts: 3,
      sseSleepFn: async () => {},
      fetch: transport((request) => {
        requests.push(request.method + " " + new URL(request.url).pathname)
        return new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(interrupted)
            },
          }),
        )
      }),
    })
    await expect(stream.next()).rejects.toBe(interrupted)
    expect(requests).toEqual(["POST " + route])
  },
)

test("a structured HTTP rejection reaches the iterator with its status and diagnostic", async () => {
  const body = { name: "AdmissionError", data: { message: "project unavailable" } }
  const { stream } = generated.createSseClient({
    url: "http://localhost/panel/message/stream",
    method: "POST",
    fetch: transport(() => Response.json(body, { status: 409 })),
  })
  await expect(stream.next()).rejects.toMatchObject({ status: 409, body })
})

test("a submission redirect is returned to its caller before another POST", async () => {
  const requests: string[] = []
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      requests.push(request.method + " " + path)
      return path === "/panel/message/stream"
        ? Response.json({ reason: "moved" }, { status: 307, headers: { Location: "/destination" } })
        : new Response("data: accepted\n\n")
    },
  })
  const { stream } = generated.createSseClient({
    url: new URL("/panel/message/stream", server.url).href,
    method: "POST",
    serializedBody: "{}",
  })
  await expect(stream.next()).rejects.toMatchObject({ status: 307, body: { reason: "moved" } })
  expect(requests).toEqual(["POST /panel/message/stream"])
})

test("consumer errors propagate directly even on reconnectable reads", async () => {
  const failure = new Error("event handler failed")
  const events: string[] = []
  const { stream } = generated.createSseClient({
    url: "http://localhost/event",
    sseMaxRetryAttempts: 2,
    sseSleepFn: async () => {},
    fetch: transport(() => new Response("data: accepted\n\n")),
    onSseError() {
      events.push("transport")
    },
    async onSseEvent(event) {
      events.push(String(event.data))
      throw failure
    },
  })
  await expect(stream.next()).rejects.toBe(failure)
  expect(events).toEqual(["accepted"])
})

test("transport exhaustion throws the last failure and explicit replay can recover a submission", async () => {
  const errors: unknown[] = []
  const attempts = [new Error("first"), new Error("last")]
  const options = {
    url: "http://localhost/event",
    sseMaxRetryAttempts: 2,
    sseSleepFn: async () => {},
    onSseError: (error: unknown) => errors.push(error),
    fetch: transport(() => {
      throw attempts[errors.length]
    }),
  }
  await expect(generated.createSseClient(options).stream.next()).rejects.toBe(attempts[1])
  expect(errors).toEqual(attempts)
  let count = 0
  const { stream } = generated.createSseClient({
    ...options,
    method: "POST",
    sseAllowReplay: true,
    fetch: transport(() => {
      if (++count === 1) throw attempts[0]
      return new Response("data: recovered\n\n")
    }),
  })
  expect(await Array.fromAsync(stream)).toEqual(["recovered"])
  expect(count).toBe(2)
})
