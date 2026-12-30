// Project-bound Pseudo Terminal API schema.
import z from "zod"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { PtyHost, type PtyPreparedCommand } from "@/pty/host"
import { Database } from "@/storage/db"
import { TerminalProfile } from "@/system-terminal/profile"
import { ProviderError } from "@/provider/error"
import { Filesystem } from "@/util/filesystem"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"
import { redactCommandArgs } from "@/util/inline-credential"
import { NamedError } from "@opencorvus-ai/util/error"
import { isWithinPtyInputLimit, PTY_INPUT_MAX_CODE_UNITS } from "@opencorvus-ai/transport-protocol"

export namespace Pty {
  export const Size = z
    .object({
      rows: z.number().int().min(1).max(200),
      cols: z.number().int().min(1).max(500),
    })
    .strict()

  export const Info = z
    .object({
      id: Identifier.schema("pty"),
      title: z.string(),
      command: z.string(),
      args: z.array(z.string()),
      cwd: z.string(),
      status: z.enum(["running", "exited"]),
      pid: z.number(),
      size: Size.optional(),
    })
    .meta({ ref: "Pty" })

  export type Info = z.infer<typeof Info>

  export const Title = z.string().min(1).regex(/\S/, "Must contain non-whitespace text").refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE)

  export const CreateInput = z
    .object({
      profileID: z.string().min(1),
      cwd: z.string().optional(),
      title: Title.optional(),
      size: Size.optional(),
    })
    .strict()

  export type CreateInput = z.infer<typeof CreateInput>

  export const UpdateInput = z
    .object({
      title: Title.optional(),
      size: Size.optional(),
    })
    .strict()
    .refine((input) => input.title !== undefined || input.size !== undefined, {
      message: "PTY update must include a title or size",
    })
    .meta({
      anyOf: [{ required: ["title"] }, { required: ["size"] }],
    })

  export type UpdateInput = z.infer<typeof UpdateInput>

  export const Input = z
    .object({
      data: z
        .string()
        .refine(isWellFormedUnicode, {
          message: LONE_SURROGATE_MESSAGE,
        })
        .refine(isWithinPtyInputLimit, {
          message: `PTY input must be at most ${PTY_INPUT_MAX_CODE_UNITS} UTF-16 code units`,
        })
        .describe(`Terminal input data, at most ${PTY_INPUT_MAX_CODE_UNITS} UTF-16 code units`),
    })
    .strict()

  export type Input = z.infer<typeof Input>

  export const CreateFailedError = NamedError.create(
    "PtyCreateFailedError",
    z.object({
      message: z.string(),
      cwd: z.string(),
      command: z.string().optional(),
      args: z.array(z.string()).optional(),
    }),
  )

  export const Event = {
    Created: BusEvent.define("pty.created", z.object({ info: Info })),
    Updated: BusEvent.define("pty.updated", z.object({ info: Info })),
    Exited: BusEvent.define("pty.exited", z.object({ id: Identifier.schema("pty"), exitCode: z.number().nullable() })),
    Deleted: BusEvent.define("pty.deleted", z.object({ id: Identifier.schema("pty") })),
  }

  function redactArgValue(value: string): string {
    return /^[a-z][\w+.-]*:\/\//i.test(value)
      ? ProviderError.redactSensitiveProviderURL(value)
      : ProviderError.redactSensitiveProviderText(value)
  }

  function redactPublicArgs(command: string, args: readonly string[]): string[] {
    if (args.length === 0) return []
    return redactCommandArgs([command || "pty", ...args], {
      redactFallbackValue: redactArgValue,
    }).slice(1)
  }

  function fromHost(info: PtyHost.Info): Info | undefined {
    if (!info.id) return
    const command = info.command ?? ""
    return {
      id: info.id,
      title: info.title ?? "Pseudo Terminal",
      command,
      args: redactPublicArgs(command, info.args ?? []),
      cwd: info.cwd,
      status: info.status === "running" ? "running" : "exited",
      pid: info.pid ?? 0,
      ...(info.rows !== null && info.cols !== null ? { size: { rows: info.rows, cols: info.cols } } : {}),
    }
  }

  export function projectCwd(input?: string) {
    if (!input) return Instance.directory
    const cwd = Filesystem.resolve(input)
    if (Filesystem.normalizeForCompare(cwd) !== Filesystem.normalizeForCompare(Instance.directory)) {
      throw new Error("PTY cwd must match current project directory")
    }
    return Instance.directory
  }

  export function list() {
    return PtyHost.list().flatMap((info) => {
      const mapped = fromHost(info)
      return mapped ? [mapped] : []
    })
  }

  export function get(id: string) {
    const info = fromHost(PtyHost.get(id))
    if (!info || info.id !== id) return
    return info
  }

  export async function create(input: CreateInput, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const cwd = projectCwd(input.cwd)
    const projectOwner = { projectID: Instance.project.id, directory: Instance.directory }
    let command: PtyPreparedCommand | undefined
    let created = false
    let startedID: string | undefined
    let pendingExit: { id: string; exitCode: number | null } | undefined
    try {
      const profile = await TerminalProfile.resolve(input.profileID)
      command = {
        command: profile.command,
        args: profile.args,
        cwd,
        directory: cwd,
        env: TerminalProfile.environment(profile),
      }
      const info = await PtyHost.startPrepared({
        signal,
        command,
        cols: input.size?.cols,
        rows: input.size?.rows,
        title: input.title?.trim() ?? profile.label,
        onExit: (id, event) => {
          const payload = { id, exitCode: event.exitCode }
          if (!created) {
            pendingExit = payload
            return
          }
          Database.runOutsideContext(() =>
            runOutsideInstanceContext(() => {
              Bus.publishOwned(Event.Exited, payload, projectOwner)
            }),
          )
        },
      })
      startedID = info.id ?? undefined
      const mapped = fromHost(info)
      if (!mapped) throw new Error("PTY session was not created")
      await Instance.ensureRegistered()
      await Bus.publish(Event.Created, { info: mapped })
      created = true
      if (pendingExit) {
        await Bus.publish(Event.Exited, pendingExit)
        return { ...mapped, status: "exited" as const }
      }
      return mapped
    } catch (error) {
      let cleanupMessage = ""
      if (!created && startedID) {
        try {
          await PtyHost.remove({ id: startedID })
        } catch (cleanupError) {
          cleanupMessage = ` (cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)})`
        }
      }
      if (!cleanupMessage && (error instanceof CreateFailedError || error instanceof NamedError)) throw error
      throw new CreateFailedError({
        message: `${error instanceof Error ? error.message : String(error)}${cleanupMessage}`,
        cwd,
        command: command?.command,
        args: command ? redactPublicArgs(command.command, command.args) : undefined,
      })
    }
  }

  export async function update(id: string, input: UpdateInput) {
    if (!get(id)) return
    let info: PtyHost.Info | undefined
    if (input.title !== undefined) info = PtyHost.rename({ id, title: input.title.trim() })
    if (input.size) info = PtyHost.resizePty({ id, ...input.size })
    const mapped = fromHost(info ?? PtyHost.get(id))
    if (mapped) await Bus.publish(Event.Updated, { info: mapped })
    return mapped
  }

  export async function remove(id: string): Promise<boolean> {
    const removed = await PtyHost.remove({ id })
    if (!removed) return false
    await Bus.publish(Event.Deleted, { id })
    return true
  }

  export function input(id: string, data: string) {
    return PtyHost.inputPty({ id, data })
  }

  export function prepareConnect(id: string, cursor?: number) {
    return PtyHost.preparePtyConnect({ id, cursor })
  }
}
