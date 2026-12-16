import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { SessionEventLog } from "../packages/opencorvus/src/session/event-log"
import { excerpt, replayControl, replaySchema, replaySlug, replayTitle } from "../packages/web/src/lib/run-replay"

const reviewSchema = z.strictObject({
  slug: replaySlug,
  title: replayTitle,
  showTools: z.array(z.string().min(1)).default([]),
  excerpts: z.array(z.strictObject({ seq: z.number().int().positive(), text: excerpt })).default([]),
})

// Only visible message text and completed tool output can supply a reviewed excerpt.
// The original export, including attachments and model reasoning, stays local.
const bundle = z.object({
  version: z.literal(3),
  messages: z.array(z.object({
    id: z.string(),
    parts: z.array(z.object({ data: z.record(z.string(), z.unknown()) })),
    tool_requests: z.array(z.object({
      id: z.string(),
      outcome: z.object({ data: z.record(z.string(), z.unknown()) }).optional(),
    })),
  })),
})

export function prepareRunReplay(jsonl: string, review: unknown) {
  const selection = reviewSchema.parse(review)
  const events = SessionEventLog.parseJsonl(jsonl)
  const first = events[0]
  if (!first || events.some((event, i) => event.session_id !== first.session_id ||
      (i > 0 && event.seq <= events[i - 1]!.seq))) {
    throw new Error("Expected one nonempty session in recorded sequence")
  }
  const { entries } = SessionEventLog.projectTimeline(events)
  const included = new Map<number, string>()
  if (selection.excerpts.length) {
    const { messages } = bundle.parse(first.payload._rollout_hydration)
    const byId = new Map(messages.map(message => [message.id, message]))
    const bySeq = new Map(events.map(event => [event.seq, event]))
    for (const { seq, text } of selection.excerpts) {
      const event = bySeq.get(seq)
      const message = event && byId.get(String(event.payload.message_id))
      const match = message && event && (
        event.kind === "tool_result" && event.payload.outcome === "completed"
          ? message.tool_requests.some(request => request.id === event.ref_id &&
              typeof request.outcome?.data.output === "string" && request.outcome.data.output.includes(text))
          : (event.kind === "user_input" || (event.kind === "assistant_turn" && event.payload.completed_at != null)) &&
            event.ref_id === message.id && message.parts.some(({ data }) =>
              data.type === "text" && !data.synthetic && !data.ignored &&
              typeof data.text === "string" && data.text.includes(text))
      )
      if (!match || included.has(seq)) throw new Error("Invalid or duplicate excerpt for event " + seq)
      included.set(seq, text)
    }
  }
  const steps = entries.map((entry, i) => {
    const { seq, kind, durationMs, totalTokens, tool, outcome } = entry
    const control = kind === "session_control" && replayControl.safeParse(events[i]!.payload.control_kind)
    const status = kind === "assistant_turn"
      ? entry.error || entry.finish === "error" ? "failed" : events[i]!.payload.completed_at != null ? "completed" : "started"
      : kind === "tool_result" ? outcome : undefined
    return {
      seq, kind, elapsed: entry.timeCreated - first.time_created,
      ...(control && control.success ? { control: control.data } : {}),
      ...(status ? { status } : {}),
      ...(tool && selection.showTools.includes(tool) ? { tool } : {}),
      ...(durationMs != null ? { duration: durationMs } : {}),
      ...(totalTokens != null ? { tokens: totalTokens } : {}),
      ...(included.has(seq) ? { excerpt: included.get(seq) } : {}),
    }
  })
  return { slug: selection.slug, replay: replaySchema.parse({ version: 1, title: selection.title, steps }) }
}

if (import.meta.main) {
  const [source, review] = process.argv.slice(2)
  if (!source || !review) throw new Error("Usage: bun script/prepare-run-replay.ts <rollout.jsonl> <review.json>")
  try {
    const { slug, replay } = prepareRunReplay(await Bun.file(source).text(), await Bun.file(review).json())
    const dir = path.resolve(import.meta.dir, "../.scratch/run-replays")
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, slug + ".json"), JSON.stringify(replay, null, 2) + "\n", { flag: "wx", mode: 0o600 })
    console.log("Local review only: .scratch/run-replays/" + slug + ".json (" + replay.steps.length + " events)")
  } catch (error) {
    console.error((error as NodeJS.ErrnoException)?.code === "EEXIST"
      ? "Review file already exists. Choose a new slug."
      : "Could not prepare replay. Check the input, selected excerpts and local output directory.")
    process.exitCode = 1
  }
}
