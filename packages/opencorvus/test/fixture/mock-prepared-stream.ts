import { mock, spyOn } from "bun:test"
import { LLM } from "../../src/session/llm"
import { preparedStreamImplementation, type LocalStream } from "./prepared-stream"

export function mockPreparedStream(stream: LocalStream) {
  const implementation = mock(stream)
  const prepared = spyOn(LLM, "prepare").mockImplementation(preparedStreamImplementation(implementation))
  const direct = spyOn(LLM, "stream").mockImplementation(implementation)
  const restore = () => {
    direct.mockRestore()
    prepared.mockRestore()
  }
  return { mock: implementation.mock, mockRestore: restore, [Symbol.dispose]: restore }
}
