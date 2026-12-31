import { afterEach, expect, test } from "bun:test"
import { Bus } from "../src/bus"
import { Question } from "../src/question"
import { Session } from "../src/session"
import { Instance } from "../src/project/instance"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { PanelToolTestHooks } from "@/tool/panel"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test.each(["Mission", "Work"] as const)(
  "%s handoff returns the unanswered deadline as an expiry",
  async (target) => {
    await using project = await memoryProject("handoff-deadline")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Handoff" })
        const previous = process.env.OPENCORVUS_QUESTION_TIMEOUT_MS
        process.env.OPENCORVUS_QUESTION_TIMEOUT_MS = "1000"
        try {
          const result = await PanelToolTestHooks.requestConversationHandoff(
            { sessionID: session.id, messageID: "msg_handoff", abort: new AbortController().signal },
            target,
            "Continue in a new conversation?",
          )
          expect(result?.metadata).toEqual({ interaction_status: "expired" })
          expect(JSON.parse(result!.output)).toMatchObject({
            kind: `${target.toLowerCase()}_question_expired`,
            question_id: expect.any(String),
            time_expires: expect.any(Number),
            time_resolved: expect.any(Number),
          })
        } finally {
          if (previous === undefined) delete process.env.OPENCORVUS_QUESTION_TIMEOUT_MS
          else process.env.OPENCORVUS_QUESTION_TIMEOUT_MS = previous
        }
      },
    })
  },
  30_000,
)

test("a handoff stopped before admission returns the original cancellation", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Stop before handoff" })
      const reason = new Error("stopped before handoff")
      await expect(PanelToolTestHooks.requestConversationHandoff(
        { sessionID: session.id, messageID: "msg_handoff", abort: AbortSignal.abort(reason) },
        "Mission",
        "Continue in a new conversation?",
      )).rejects.toBe(reason)
    },
  })
}, 10_000)

test("answered questions preserve stable values, selection order and custom text in the formatted result", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Stable Question answers" })
      let resolveRequest!: (request: Question.Request) => void
      const requested = new Promise<Question.Request>((resolve) => {
        resolveRequest = resolve
      })
      const stop = Bus.subscribe(Question.Event.Asked, ({ properties }) => {
        if (properties.sessionID === session.id) resolveRequest(properties)
      })
      const note = "  接收备注：Café Ω # + %20  \n保留前导零 0007  \n"
      const answers = [["WH-S02", "WH-N01"], ["json_and_brief"], [note]]
      const result = Question.askAndFormat({
        sessionID: session.id,
        questions: [
          {
            header: "范围",
            question: "核对哪些仓库？",
            options: [
              { value: "WH-N01", label: "北仓 01", description: "北仓原记录" },
              { value: "WH-S02", label: "南仓 02", description: "南仓原记录" },
            ],
            multiple: true,
            custom: false,
          },
          {
            header: "格式",
            question: "如何交付？",
            options: [{ value: "json_and_brief", label: "JSON和中文简报", description: "两份文件" }],
            custom: false,
          },
          { header: "备注", question: "保留什么备注？", options: [], custom: true },
        ],
      })
      try {
        const request = await requested
        await expect(Question.reply({ requestID: request.id, answers: [answers[0]!] }))
          .rejects.toThrow("User answer 2 must cover all 3 questions")
        await expect(Question.reply({ requestID: request.id, answers: [answers[0]!, ["one", "two"], [note]] }))
          .rejects.toThrow("User answer 2 must select exactly one option")
        await Question.reply({ requestID: request.id, answers })
        expect(await result).toEqual({
          status: "answered",
          answers,
          output:
            'User answered:\n"核对哪些仓库？" -> 南仓 02 [WH-S02], 北仓 01 [WH-N01]\n' +
            '"如何交付？" -> JSON和中文简报 [json_and_brief]\n' +
            '"保留什么备注？" -> "  接收备注：Café Ω # + %20  \\n保留前导零 0007  \\n"',
        })
      } finally {
        stop()
      }
    },
  })
}, 30_000)

test("automatic answers use the same cardinality contract and resolve ordered selections", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Automatic selections" })
    const options = ["A", "B"].map(value => ({ value, label: value, description: value }))
    const questions = [
      { question: "First", header: "One", options },
      { question: "Second", header: "Many", options, multiple: true },
    ]
    const ask = (answers: string[][]) => Question.ask({ sessionID, questions, automatic: { answers, timeoutMs: 1000 } })
    await expect(ask([["A"]])).rejects.toThrow("Automatic answer 2 must cover all 2 questions")
    await expect(ask([["A", "B"], ["A"]])).rejects.toThrow("Automatic answer 1 must select exactly one option")
    expect(await ask([["B"], ["B", "A"]])).toEqual([["B"], ["B", "A"]])
  } })
})

test("literal answers stay distinct from selected option IDs across validation, replay and model output", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Supply counts" })
      const questions = [
        { header: "Desk", question: "Desk or count?", options: [{ label: "North", value: "2", description: "" }] },
        { header: "Item", question: "Items?", options: [{ label: "Cup", value: "6", description: "" }], multiple: true },
        { header: "Shelf", question: "Shelf?", options: [{ label: "Third", value: "03", description: "" }] },
        { header: "Shift", question: "Shift?", options: [{ label: "Early", value: "am", description: "" }], custom: false },
      ]
      const request = Promise.withResolvers<Question.Request>()
      const stop = Bus.subscribe(Question.Event.Asked, ({ properties }) => {
        if (properties.sessionID === session.id) request.resolve(properties)
      })
      try {
        const result = Question.askAndFormat({ sessionID: session.id, questions })
        const { id: requestID } = await request.promise
        const answers = [[{ literal: "2" }], ["6", { literal: "6" }], [" 03 "], ["am"]]
        await expect(Question.reply({ requestID, answers: [...answers.slice(0, 3), [{ literal: "am" }]] }))
          .rejects.toThrow("User answer 4 must select an enabled option")
        await expect(Question.reply({ requestID, answers: [[{ literal: "other" }], ...answers.slice(1)] }))
          .rejects.toThrow("User answer 1 must use a string for custom text distinct from option values")
        await Question.reply({ requestID, answers: Question.Reply.parse({ answers }).answers })
        await Question.reply({ requestID, answers: structuredClone(answers) })
        await expect(Question.reply({ requestID, answers: [["2"], ...answers.slice(1)] }))
          .rejects.toThrow(`Question ${requestID} was already answered with different answers`)
        expect(await result).toEqual({
          status: "answered",
          answers,
          output: 'User answered:\n"Desk or count?" -> "2"\n"Items?" -> Cup [6], "6"\n"Shelf?" -> " 03 "\n"Shift?" -> Early [am]',
        })
      } finally {
        stop()
      }
    },
  })
}, 30_000)

test("single-choice questions with custom answers allowed accept one option plus one custom note and reject conflicting cardinalities", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Single choice with custom note" })
      let resolveRequest!: (request: Question.Request) => void
      const requested = new Promise<Question.Request>((resolve) => {
        resolveRequest = resolve
      })
      const stop = Bus.subscribe(Question.Event.Asked, ({ properties }) => {
        if (properties.sessionID === session.id) resolveRequest(properties)
      })
      const result = Question.askAndFormat({
        sessionID: session.id,
        questions: [
          {
            header: "Format",
            question: "Which config format do you prefer?",
            options: [
              { value: "JSON", label: "JSON", description: "Standard JSON" },
              { value: "YAML", label: "YAML", description: "Readable YAML" },
            ],
          },
          {
            header: "Notes",
            question: "Any additional preference?",
            options: [{ value: "default", label: "Default", description: "Use defaults" }],
          },
        ],
      })
      try {
        const request = await requested
        await expect(
          Question.reply({ requestID: request.id, answers: [["JSON", "YAML"], ["default"]] }),
        ).rejects.toThrow("User answer 1 must select at most one option")
        await expect(
          Question.reply({ requestID: request.id, answers: [["YAML", "note 1", "note 2"], ["default"]] }),
        ).rejects.toThrow("User answer 1 may include at most one custom answer")
        await expect(
          Question.reply({ requestID: request.id, answers: [["YAML", "   "], ["default"]] }),
        ).rejects.toThrow("User answer 1 must provide a non-empty custom answer")
        await Question.reply({
          requestID: request.id,
          answers: [["YAML", "include strict schema comments"], ["custom text only"]],
        })
        expect(await result).toEqual({
          status: "answered",
          answers: [["YAML", "include strict schema comments"], ["custom text only"]],
          output:
            'User answered:\n"Which config format do you prefer?" -> YAML [YAML], "include strict schema comments"\n' +
            '"Any additional preference?" -> "custom text only"',
        })
      } finally {
        stop()
      }
    },
  })
}, 30_000)
