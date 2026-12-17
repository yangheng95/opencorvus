import type { Argv } from "yargs"
import { Session } from "../../session"
import { getActiveProjectSession } from "../../server/active-project-session"
import { NotFoundError } from "../../storage/db"
import { ZodError } from "zod"
import { cmd } from "./cmd"
import { bootstrap } from "../bootstrap"
import { UI } from "../ui"
import * as prompts from "@clack/prompts"
import { EOL } from "os"

export async function sessionForExport(sessionID: string) {
  try {
    return await getActiveProjectSession(sessionID)
  } catch (error) {
    if (NotFoundError.isInstance(error)) UI.error(error.data.message)
    else if (error instanceof ZodError) UI.error(error.issues.map((issue) => issue.message).join(EOL))
    else throw error
    process.exitCode = 1
  }
}

export const ExportCommand = cmd({
  command: "export [sessionID]",
  describe: "export session data as JSON",
  builder: (yargs: Argv) => {
    return yargs.positional("sessionID", {
      describe: "session id to export",
      type: "string",
    })
  },
  handler: async (args) => {
    await bootstrap(process.cwd(), async () => {
      let sessionID = args.sessionID

      if (!sessionID) {
        UI.empty()
        prompts.intro("Export session", {
          output: process.stderr,
        })

        const sessions = [...Session.list()]

        if (sessions.length === 0) {
          prompts.log.error("No sessions found", {
            output: process.stderr,
          })
          prompts.outro("Done", {
            output: process.stderr,
          })
          return
        }

        const selectedSession = await prompts.autocomplete({
          message: "Select session to export",
          maxItems: 10,
          options: sessions.map((session) => ({
            label: session.title,
            value: session.id,
            hint: `${new Date(session.time.updated).toLocaleString()} • ${session.id.slice(-8)}`,
          })),
          output: process.stderr,
        })

        if (prompts.isCancel(selectedSession)) {
          throw new UI.CancelledError()
        }

        sessionID = selectedSession as string

        prompts.outro("Exporting session...", {
          output: process.stderr,
        })
      }

      process.stderr.write(`Exporting session: ${sessionID}${EOL}`)
      const info = await sessionForExport(sessionID)
      if (!info) return
      const messages = await Session.messages({ sessionID })
      process.stdout.write(JSON.stringify({ info, messages }, null, 2) + EOL)
    }, "identity")
  },
})
