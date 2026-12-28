import z from "zod"
import { Command } from "../command"
import { Identifier } from "../id/id"
import { fn } from "@opencorvus-ai/util/fn"
import { SessionCommand } from "./command-exec"
import { SessionPrompt } from "./prompt/execution"

export namespace SessionInitializer {
  export const initialize = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      modelID: z.string(),
      providerID: z.string(),
      messageID: Identifier.schema("message"),
      /** Caller-owned durable facts merged onto the input Message (never part
       *  of the public route schema). */
      extra: z.record(z.string(), z.any()).optional(),
    }),
    async (input) => {
      return SessionCommand.command(
        {
          sessionID: input.sessionID,
          messageID: input.messageID,
          model: input.providerID + "/" + input.modelID,
          command: Command.Default.INIT,
          arguments: "",
          extra: input.extra,
        },
        SessionPrompt.prompt,
        "project_initialization",
      )
    },
  )
}
