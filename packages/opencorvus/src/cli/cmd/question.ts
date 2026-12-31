import { commands } from "../command-info"
import type { Argv } from "yargs"
import { EOL } from "os"
import { cmd } from "./cmd"
import { local, number, language } from "../interactive/i18n"
import { coerceSingleString, withAttachOptions } from "./attach-options"
import { CliInputError, CliValidationTypeError } from "../error"
import { Answer } from "../../question/types"

/**
 * Operator-facing question interactions for hosts that drive a running server
 * over HTTP (Hermes Agent, OpenClaw, or any Agent Skills host).
 *
 * Without these, an unattended host cannot answer a clarifying question: the
 * request sits pending until the automatic deadline expires it, and the agent
 * continues on its own assumption instead of the operator's answer.
 */
export const QuestionCommand = cmd({
  ...commands.question,
  builder: (yargs: Argv) =>
    yargs.command(QuestionListCommand).command(QuestionReplyCommand).command(QuestionRejectCommand).demandCommand(),
  async handler() {},
})

const QuestionListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list pending question requests", "列出待回答的问题"),
  builder: (yargs: Argv) => withAttachOptions(yargs),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const questions = await server.result("question list", server.client.question.list({}))

    if (args.format === "json") {
      console.log(JSON.stringify(questions, null, 2))
      return
    }

    if (questions.length === 0) {
      console.log(local("No pending questions", "没有待回答的问题"))
      return
    }

    const lines: string[] = []
    for (const request of questions) {
      lines.push([request.id, local("Session", "会话"), request.sessionID].join("  "))
      request.questions.forEach((info, index) => {
        const selection = info.multiple ? local("multiple", "多选") : local("single", "单选")
        const custom = info.custom !== false ? local(", custom answers allowed", "，可自定义答案") : ""
        lines.push(`  [${index}] ${info.header}: ${info.question}  (${selection}${custom})`)
        for (const option of info.options) {
          const disabled = option.disabled ? local(" (disabled)", "（不可选）") : ""
          lines.push(`        ${option.value}${disabled} — ${option.label}: ${option.description}`)
        }
      })
      // Both deadlines are surfaced because they mean different things: an
      // automatic contract answers on the operator's behalf, while an expiry
      // abandons the question with no decision attributed.
      if (request.automatic) {
        lines.push(
          local("Automatic reply ", "自动答复 ") + new Date(request.automatic.timeExpires).toLocaleString(language()),
        )
      }
      if (request.expiry) {
        lines.push(local("Expires ", "到期 ") + new Date(request.expiry.timeExpires).toLocaleString(language()))
      }
    }
    console.log(lines.join(EOL))
  },
})

const QuestionReplyCommand = cmd({
  command: "reply <requestID>",
  describe: local("answer a pending question request", "回答待处理的问题"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .positional("requestID", {
        describe: local("question request ID from `question list`", "question list 返回的问题标识"),
        type: "string",
        demandOption: true,
      })
      .option("answers", {
        type: "string",
        requiresArg: true,
        coerce: (raw: unknown) => {
          const single = coerceSingleString("--answers")(raw)
          if (single === undefined) {
            throw new TypeError(local("--answers requires one non-empty JSON string", "--answers 需要一个非空 JSON 字符串"))
          }
          return single
        },
        describe: local("JSON array of answers in question order", "按提问顺序提供 JSON 答案数组"),
        demandOption: true,
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const answers = parseQuestionAnswers(args.answers)
    const server = attach(args)
    const result = await server.result(
      "question reply",
      server.client.question.reply({ requestID: args.requestID, answers }),
    )
    printAttachedResult(
      args.format,
      result,
      [local("Answered", "已回答"), args.requestID, number(answers.length)].join(" · "),
    )
  },
})

const QuestionRejectCommand = cmd({
  command: "reject <requestID>",
  describe: local("reject a pending question request without answering it", "拒绝待处理的问题"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("requestID", {
      describe: local("question request ID from `question list`", "question list 返回的问题标识"),
      type: "string",
      demandOption: true,
    }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result("question reject", server.client.question.reject({ requestID: args.requestID }))
    printAttachedResult(args.format, result, local("Rejected question ", "已拒绝问题 ") + args.requestID)
  },
})

/** Preserve exact option values and custom text through the server's answer schema. */
export function parseQuestionAnswers(raw: unknown): Answer[] {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new CliValidationTypeError(
      local("--answers requires one non-empty JSON string", "--answers 需要一个非空 JSON 字符串"),
    )
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch (error) {
    throw new CliInputError(
      {
        message: local(
          `Invalid --answers JSON: ${error instanceof Error ? error.message : String(error)}`,
          `--answers 的 JSON 无效：${error instanceof Error ? error.message : String(error)}`,
        ),
      },
      { cause: error },
    )
  }
  const parsed = Answer.array().safeParse(decoded)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const fieldPath = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""
    throw new CliInputError(
      {
        message: local(
          `Invalid --answers payload (expected one array of strings or {literal: text} per question): ${fieldPath}${issue?.message ?? "invalid answers"}`,
          `--answers 载荷无效（每题应为一个数组，成员为字符串或 {literal: 文本}）：${fieldPath}${issue?.message ?? "答案格式无效"}`,
        ),
      },
      { cause: parsed.error },
    )
  }
  return parsed.data
}
