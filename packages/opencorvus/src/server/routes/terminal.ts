import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HTTPException } from "hono/http-exception"
import { TerminalProfile } from "@/system-terminal/profile"
import { SystemTerminal } from "@/system-terminal"
import { errors, StoredConfigConflictResponse } from "../error"
import { HttpEmptyQuery } from "../query-schema"

export function TerminalRoutes() {
  return new Hono()
    .get(
      "/profiles",
      describeRoute({
        summary: "List system terminal profiles",
        description: "List shell profiles launchable in the operating system terminal application.",
        operationId: "terminal.profiles",
        responses: {
          200: {
            description: "Terminal profile list",
            content: {
              "application/json": {
                schema: resolver(TerminalProfile.ListResponse),
              },
            },
          },
          ...errors(400),
          409: StoredConfigConflictResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const profiles = await TerminalProfile.list().catch((error) => {
          if (error instanceof TerminalProfile.ConfigError) {
            throw new HTTPException(400, { message: error.data.message })
          }
          throw error
        })
        return c.json(profiles)
      },
    )
    .post(
      "/open",
      describeRoute({
        summary: "Open system terminal",
        description: "Open the active project directory in the operating system terminal application.",
        operationId: "terminal.open",
        responses: {
          200: {
            description: "Detached launcher disposition and independently observed shell startup. A timeout leaves ownership with the terminal.",
            content: {
              "application/json": {
                schema: resolver(SystemTerminal.OpenResponse),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", SystemTerminal.OpenInput),
      async (c) => {
        const result = await SystemTerminal.open(c.req.valid("json")).catch((error) => {
          if (error instanceof SystemTerminal.ConfigError || error instanceof TerminalProfile.ConfigError) {
            throw new HTTPException(400, { message: error.data.message })
          }
          throw error
        })
        return c.json(result)
      },
    )
}
