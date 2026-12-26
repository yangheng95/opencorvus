import { expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { crashCandidate, recoveryCandidate, goalCrashActivity } from "../script/continuous-goal-crash-check"

type Snapshot = Parameters<typeof crashCandidate>[0]
type Row = Snapshot["session"]
type Fact = Snapshot["messages"][number]
type AuditRequest = Parameters<typeof crashCandidate>[1]["requests"][number]

function row(fields: Partial<Row> & { execution_epoch?: number }): Row {
  return {
    source_id: "", id: "", type: "", session_id: "", project_id: "", parent_id: "", task_id: "",
    message_id: "", aggregate_id: "", time_created: 0, time_updated: 0, request_part_id: "",
    creator_tool_part_id: "", metadata: "{}", data: "{}", payload: "{}", owner_pid: 0, generation: "",
    occurred_at: 0, total_tokens: 0, provider_id: "", model_id: "", target_id: "", owner_occurrence_id: "",
    ...fields,
  }
}

function fact({ data, ...fields }: Partial<Omit<Row, "data" | "payload">> & { data?: Partial<Fact["data"]> }): Fact {
  return {
    ...row(fields),
    data: {
      role: "", author: "", type: "", text: "", finish: "", outcome: "", tool: "", callID: "", parentID: "",
      covered_parts: [], time: { created: fields.time_created ?? 0, completed: 0, end: 0 },
      ...data,
    },
    payload: { goal_id: "", input: { status: "" }, ingressID: "" },
  }
}

function streamRequest(sessionID: string, assistantMessageID: string, firstByteReadAt = 200, byteCount = 256): AuditRequest {
  const model = "exact-model"
  return {
    model, streaming: true,
    response_reader: {
      boundary: "provider-source-reader", state: "reading", byteCount, firstByteReadAt,
      requestContext: {
        sessionID, origin: "agent",
        streamRequest: {
          requestID: `request-${assistantMessageID}`, agentID: "goal-agent", providerID: "test", modelID: model, apiModelID: model,
        },
        activity: { id: `activity-${assistantMessageID}`, assistantMessageID, attempt: 0 },
      },
    },
  }
}

for (const kind of ["task", "mission"] as const) {
  test(`${kind} crash checker selects current output with exact accepted-input and physical-reader authority`, () => {
    const continuationID = Identifier.ascending("protocol_event")
    const inputID = Identifier.deterministic("message", continuationID)
    const sessionID = Identifier.ascending("session")
    const oldInputID = Identifier.ascending("message")
    const controlID = kind === "task" ? Identifier.ascending("message") : inputID
    const assistantID = Identifier.ascending("message")
    const unrelatedAssistantID = Identifier.ascending("message")
    const ingressID = Identifier.deterministic("artifact", "goal-crash-checker-ingress")
    const textID = Identifier.ascending("part")
    const promptOwner = row({ session_id: sessionID, owner_pid: 41, generation: "exact-physical-generation" })
    const facts: Snapshot = {
      session: row({ id: sessionID }),
      ids: [sessionID],
      messages: [
        fact({ id: inputID, session_id: sessionID, time_created: 100, data: { role: "user", author: "goal-controller" } }),
        ...(kind === "task" ? [fact({
          id: controlID, session_id: sessionID,
          data: { extra: { orchestrator_control_ingress: { ingress_id: ingressID } } },
        })] : []),
        fact({
          id: unrelatedAssistantID, session_id: sessionID, time_created: 110,
          data: { role: "assistant", parentID: oldInputID, acceptedInputMessageIDs: [oldInputID] },
        }),
        fact({
          id: assistantID, session_id: sessionID, time_created: 120,
          data: { role: "assistant", parentID: controlID, acceptedInputMessageIDs: [controlID] },
        }),
      ],
      parts: [
        fact({
          id: "older-part", message_id: assistantID, time_updated: 150,
          data: { type: "text", text: "Earlier provider request" },
        }),
        fact({
          id: "unrelated-part", message_id: unrelatedAssistantID, time_updated: 230,
          data: { type: "text", text: "Another accepted input" },
        }),
        fact({
          id: textID, message_id: assistantID, time_updated: 230,
          data: { type: "text", text: "Actual partial output" },
        }),
      ],
      tools: [],
      outcomes: [],
      events: [],
      created: undefined,
      updates: [],
      usage: [],
      activations: [],
      tasks: [],
      taskScopes: [],
      taskEvents: [],
      providerUsage: [],
      continuations: [fact({ id: continuationID, session_id: sessionID })],
      ingresses: kind === "task" ? [row({ id: ingressID, source_id: inputID, execution_epoch: 2 })] : [],
      promptOwners: [promptOwner],
    }
    const candidate = crashCandidate(facts, {
      pid: 41,
      requests: [streamRequest(sessionID, unrelatedAssistantID), streamRequest(sessionID, assistantID)],
    })
    expect(candidate).toMatchObject({
      continuationID,
      inputID,
      assistantID,
      requestIndex: 1,
      promptOwner,
      progress: [{ id: textID, type: "text", characters: 21 }],
      ...(kind === "task" ? { ingress: { id: ingressID, execution_epoch: 2 } } : {}),
    })
    const recoveredAssistantID = Identifier.ascending("message")
    const interrupted = facts.messages.find((message) => message.id === assistantID)!
    interrupted.data.time.completed = 300
    const interruption = {
      name: "ProcessExecutionInterruptedError",
      data: { message: "Exact process interruption" },
    }
    interrupted.data.error = interruption
    facts.promptOwners = [row({ session_id: sessionID, owner_pid: 42, generation: "new-physical-generation" })]
    facts.messages.push(fact({
      id: recoveredAssistantID,
      session_id: sessionID,
      time_created: 310,
      data: { role: "assistant", parentID: controlID, acceptedInputMessageIDs: [controlID] },
    }))
    expect(
      recoveryCandidate(facts, { requests: [streamRequest(sessionID, recoveredAssistantID)] }, candidate!, 42),
    ).toMatchObject({
      kind: kind === "task" ? "task_ingress" : "accepted_goal_input",
      inputID: controlID,
      assistantID: recoveredAssistantID,
      interruptedAssistantID: assistantID,
      promptOwner: { owner_pid: 42, generation: "new-physical-generation" },
    })
  })
}

test("Mission runtime recovery carries the exact opened event, dead generation and interrupted frontier", () => {
  const sessionID = "mission-session"
  const reason = {
    source: "mission.process_recovery",
    openedEventID: "opened",
    deadOwnerGeneration: "old-generation",
    interruptedAssistantMessageIDs: ["interrupted"],
  }
  const facts = {
    ids: [sessionID],
    messages: [
      { id: "interrupted", data: { error: { name: "ProcessExecutionInterruptedError" }, time: { completed: 300 } } },
      { id: "runtime-input", data: { extra: { wake_reason: reason } } },
      { id: "recovered", data: { parentID: "runtime-input", acceptedInputMessageIDs: ["runtime-input"] } },
    ],
    promptOwners: [{ session_id: sessionID, owner_pid: 52, generation: "new-generation" }],
  } as unknown as Parameters<typeof recoveryCandidate>[0]
  const cut = {
    assistantID: "interrupted",
    inputID: "goal-input",
    opened: { id: "opened" },
    promptOwner: { session_id: sessionID, generation: "old-generation" },
  } as Parameters<typeof recoveryCandidate>[2]
  const result = recoveryCandidate(
    facts,
    {
      requests: [streamRequest(sessionID, "recovered")],
    },
    cut,
    52,
  )
  expect(result).toMatchObject({
    kind: "mission_process_recovery",
    inputID: "runtime-input",
    assistantID: "recovered",
    reason,
    interruptedAt: 300,
  })
})

test("Mission repeated recovery replays the previously accepted runtime input and its immutable first-crash cause", () => {
  const continuationID = Identifier.ascending("protocol_event")
  const inputID = Identifier.deterministic("message", continuationID)
  const reason = {
    source: "mission.process_recovery",
    openedEventID: "opened",
    deadOwnerGeneration: "generation-one",
    interruptedAssistantMessageIDs: ["assistant-one"],
  }
  const runtimeInput = { id: "runtime-input", data: { role: "user", extra: { wake_reason: reason } } }
  const facts = {
    ids: ["mission"],
    continuations: [{ id: continuationID }],
    updates: [],
    ingresses: [],
    events: [{ id: "opened", type: "mission.execution.opened" }],
    messages: [
      { id: inputID, time_created: 1, data: { role: "user", author: "goal-controller" } },
      runtimeInput,
      {
        id: "assistant-two",
        session_id: "mission",
        time_created: 400,
        data: { role: "assistant", time: {}, parentID: runtimeInput.id, acceptedInputMessageIDs: [runtimeInput.id] },
      },
    ],
    parts: [
      {
        id: "partial",
        message_id: "assistant-two",
        time_updated: 500,
        data: { type: "text", text: "Recovered output" },
      },
    ],
    tools: [],
    promptOwners: [{ session_id: "mission", owner_pid: 62, generation: "generation-two" }],
  } as unknown as Parameters<typeof crashCandidate>[0]
  const cut = crashCandidate(
    facts,
    {
      pid: 62,
      requests: [streamRequest("mission", "assistant-two", 450, 32)],
    },
    { inputID: runtimeInput.id, reason },
  )!
  expect(cut).toMatchObject({
    inputID,
    physicalInput: runtimeInput,
    assistantID: "assistant-two",
    promptOwner: { generation: "generation-two" },
  })
  const interrupted = facts.messages.find((message) => message.id === cut.assistantID)!
  interrupted.data.time.completed = 600
  interrupted.data.error = { name: "ProcessExecutionInterruptedError" }
  facts.promptOwners = [row({ session_id: "mission", owner_pid: 63, generation: "generation-three" })]
  facts.messages.push(fact({
    id: "assistant-three", session_id: "mission", time_created: 610,
    data: { role: "assistant", parentID: runtimeInput.id, acceptedInputMessageIDs: [runtimeInput.id] },
  }))
  expect(
    recoveryCandidate(
      facts,
      { requests: [streamRequest("mission", "assistant-three")] },
      cut,
      63,
    ),
  ).toMatchObject({
    kind: "mission_process_recovery_replay",
    inputID: runtimeInput.id,
    assistantID: "assistant-three",
    interruptedAssistantID: "assistant-two",
    interruptedAt: 600,
    promptOwner: { owner_pid: 63, generation: "generation-three" },
    reason,
  })
})

test("inactivity evidence consists of business frontiers and physical reader progress", () => {
  const facts = {
    session: { time_updated: 999 },
    activations: [{ expires_at: 999 }],
    promptOwners: [{ generation: "renewed" }],
    messages: [{ id: "message", time_updated: 999, data: { role: "assistant" } }],
    parts: [],
    tools: [],
    outcomes: [],
    events: [{ id: "event", type: "continuous_goal.created", payload: { input: { objective: "one" } } }],
    usage: [{ id: "usage" }],
  } as unknown as Parameters<typeof goalCrashActivity>[0]
  const request: AuditRequest = {
    model: "exact-model",
    streaming: true,
    status: 200,
    response_reader: { boundary: "provider-source-reader", state: "reading", byteCount: 64, chunkCount: 2, receivedAt: 999 },
  }
  const audit = { observedAt: 999, requests: [request] }
  expect<object>(goalCrashActivity(facts, audit)).toEqual({
    messages: [{ id: "message", data: { role: "assistant" } }],
    parts: [],
    tools: [],
    outcomes: [],
    protocol: [{ id: "event", type: "continuous_goal.created", payload: { input: { objective: "one" } } }],
    taskProtocol: [],
    usageIDs: ["usage"],
    requests: [
      {
        model: "exact-model",
        status: 200,
        state: "reading",
        byteCount: 64,
        chunkCount: 2,
        requestContext: undefined,
        terminal: undefined,
      },
    ],
  })
})

test("Mission child cut binds its actual creation Tool and Task ingress to the original goal input", () => {
  const continuationID = Identifier.ascending("protocol_event")
  const inputID = Identifier.deterministic("message", continuationID)
  const childTask = { id: "child", session_id: "child-root", creator_tool_part_id: "create-part" }
  const physicalInput = {
    id: "child-input",
    data: { extra: { orchestrator_control_ingress: { ingress_id: "child-ingress" } } },
  }
  const ingress = { id: "child-ingress", task_id: "child", source_id: "creation-input", execution_epoch: 0 }
  const facts = {
    continuations: [{ id: continuationID }],
    updates: [],
    ids: ["mission", "child-root", "child-orchestrator"],
    tasks: [childTask],
    taskScopes: [{ taskID: "child", sessionIDs: ["child-root", "child-orchestrator"] }],
    messages: [
      { id: inputID, time_created: 1, data: { author: "goal-controller" } },
      { id: "creator", data: { acceptedInputMessageIDs: [inputID] } },
      physicalInput,
      {
        id: "child-assistant",
        time_created: 3,
        session_id: "child-orchestrator",
        data: { role: "assistant", time: {}, acceptedInputMessageIDs: [physicalInput.id] },
      },
    ],
    tools: [{ id: "create-part", message_id: "creator", data: { tool: "panel_create_task" } }],
    parts: [
      { id: "partial", message_id: "child-assistant", time_updated: 200, data: { type: "text", text: "Child output" } },
    ],
    promptOwners: [{ session_id: "child-orchestrator", owner_pid: 71, generation: "child-generation" }],
    ingresses: [ingress],
    events: [{ id: "mission-opened", type: "mission.execution.opened" }],
    taskEvents: [
      { id: "child-opened", aggregate_id: "child", type: "task.execution.opened", payload: { execution_epoch: 0 } },
    ],
  } as unknown as Parameters<typeof crashCandidate>[0]
  expect(
    crashCandidate(
      facts,
      {
        pid: 71,
        requests: [streamRequest("child-orchestrator", "child-assistant", 100, 64)],
      },
      undefined,
      true,
    ),
  ).toMatchObject({
    inputID,
    physicalInput,
    childTask,
    ingress,
    creatorAssistantID: "creator",
    opened: { id: "child-opened" },
    ownerOpened: { id: "mission-opened" },
    assistantID: "child-assistant",
  })
})
