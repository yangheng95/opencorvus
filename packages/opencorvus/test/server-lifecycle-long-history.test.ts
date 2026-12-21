import { test } from "bun:test"
import { verifyServerTranscript } from "./fixture/server-lifecycle-soak"

test("server retains the canonical transcript across thousands of tool result turns with long history", async () => {
  await verifyServerTranscript({ turns: 4096, calls: 2, payloadBytes: 32 * 1024 })
}, 1_800_000)
