import { Hono } from "hono"
import { squadReads } from "./squad-reads"
import { squadUpdates } from "./squad-updates"
import { squadArchives } from "./squad-archives"

export function ExpertSquadRoutes() {
  return new Hono().route("/", squadReads()).route("/", squadUpdates()).route("/", squadArchives())
}
