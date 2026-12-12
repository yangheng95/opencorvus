import { expect, test } from "bun:test"
import { resolveConversationContextSessionTarget } from "../src/utils/floating-status-telemetry"

test("resolveConversationContextSessionTarget targets the orchestrator Session for Expert Squad Tasks", () => {
  expect(
    resolveConversationContextSessionTarget({
      selectedSource: { kind: "task", id: "tsk_1", directory: "C:/repo/beta" },
      board: {
        task: { id: "tsk_1", sessionID: "ses_root_empty", directory: "C:/repo/beta" },
        sessionInvocationTopology: {
          nodes: [
            { sessionID: "ses_orch_real", kind: "orchestrator" },
            { sessionID: "ses_worker_1", kind: "build" },
          ],
        },
      },
      activeDirectory: "C:/repo/beta",
    }),
  ).toEqual({
    sessionID: "ses_orch_real",
    directory: "C:/repo/beta",
  })

  expect(
    resolveConversationContextSessionTarget({
      selectedSource: { kind: "task", id: "tsk_2" },
      board: {
        task: { id: "tsk_2", sessionID: "ses_root_initial", directory: "C:/repo/beta" },
        sessionInvocationTopology: { nodes: [] },
      },
      activeDirectory: "C:/repo/beta",
    }),
  ).toEqual({
    sessionID: "ses_root_initial",
    directory: "C:/repo/beta",
  })

  expect(
    resolveConversationContextSessionTarget({
      selectedSource: { kind: "session", id: "ses_chat_1", directory: "C:/repo/alpha" },
      board: null,
      activeDirectory: "C:/repo/alpha",
    }),
  ).toEqual({
    sessionID: "ses_chat_1",
    directory: "C:/repo/alpha",
  })
})
