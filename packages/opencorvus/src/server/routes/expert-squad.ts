import { Hono } from "hono"
import { squadReads } from "./squad-reads"
import { squadUpdates } from "./squad-updates"
import { squadArchives } from "./squad-archives"

export { ExpertSquadPackageError } from "./squad-route-contracts"
export function ExpertSquadRoutes() {
  return new Hono().route("/", squadReads()).route("/", squadUpdates()).route("/", squadArchives())
}
