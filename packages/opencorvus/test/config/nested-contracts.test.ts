import { expect, test } from "bun:test"
import { Info, TerminalProfile, NetworkProxy, ExecutionCapacity, LocalEnvironment } from "@/config/schema"
import * as environment from "@/config/environment-schema"

test("closed configuration items report precise unknown keys and provider extensions survive parsing", () => {
  const parsed = Info.safeParse({
    formatter: { custom: { commmand: ["fmt"] } },
    command: { check: { template: "check", agnet: "demo" } },
    compaction: { thresold: 0.8 },
    assistant: { activity: { session_idle: 10 } },
    experimental: { mcp_timout: 1, memory: { token_buget: 200 } },
  })
  if (parsed.success) throw new Error("Expected validation issues")
  expect(parsed.error.issues.map(issue => [issue.code, issue.path.join(".")]).sort()).toEqual(
    ["formatter.custom", "command.check", "compaction", "assistant.activity", "experimental", "experimental.memory"]
      .map(path => ["unrecognized_keys", path]).sort(),
  )
  const provider = { custom: { options: { vendor: { nested: 42 } }, models: { sample: { variants: { large: { effort: "high" } } } } } }
  const projected = Info.parse({ provider }).provider!.custom
  expect(projected.options).toEqual(provider.custom.options)
  expect(projected.models!.sample).toEqual({
    ...provider.custom.models.sample, options: {}, temperature: false,
  })
})

test("environment schema bindings retain the canonical parser identities", () => {
  expect(TerminalProfile).toBe(environment.TerminalProfile)
  expect(NetworkProxy).toBe(environment.NetworkProxy)
  expect(ExecutionCapacity).toBe(environment.ExecutionCapacity)
  expect(LocalEnvironment).toBe(environment.LocalEnvironment)
})
