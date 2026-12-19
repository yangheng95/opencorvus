import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { runRequest } from "../cmd/run-client"

type Inbox = OpenCorvusClient["session"]["inbox"]
export function enqueue(sdk: OpenCorvusClient, input: Parameters<Inbox["enqueue"]>[0], signal?: AbortSignal) {
  return runRequest("session.inbox.enqueue", sdk.session.inbox.enqueue(input, { signal }))
}
