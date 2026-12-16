import { replaySchema, replaySlug } from "./run-replay"

// Only explicitly reviewed site content enters the public build.
const sources = import.meta.glob("../content/replays/*.json", { eager: true, import: "default" })
export const publicReplays = Object.entries(sources).map(([source, data]) => ({
  slug: replaySlug.parse(source.split("/").at(-1)!.slice(0, -5)),
  replay: replaySchema.parse(data),
}))
export function replayPaths() {
  return publicReplays.map(({ slug, replay }) => ({ params: { slug }, props: { replay } }))
}
