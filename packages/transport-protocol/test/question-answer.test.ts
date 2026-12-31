import { expect, test } from "bun:test"
import { composeQuestionAnswer, QuestionAnswerSchema } from "../src/question-answer"

test("custom input equal to an option ID has a distinct literal position", () => {
  const options = [{ value: "2" }, { value: "6" }]
  expect(composeQuestionAnswer(options, [], "2")).toEqual([{ literal: "2" }])
  const answer = composeQuestionAnswer(options, ["6", "2"], "6")
  expect(QuestionAnswerSchema.parse(JSON.parse(JSON.stringify(answer)))).toEqual(["6", "2", { literal: "6" }])
})

test("selection order and verbatim text survive whitespace and newlines", () => {
  const options = [{ value: "03" }, { value: "07" }]
  expect(composeQuestionAnswer(options, ["07", "03"], " 03 ")).toEqual(["07", "03", " 03 "])
  expect(composeQuestionAnswer(options, ["03"], " \n ")).toEqual(["03"])
  expect(composeQuestionAnswer([], [], "  蓝箱  \n勿压")).toEqual(["  蓝箱  \n勿压"])
})
