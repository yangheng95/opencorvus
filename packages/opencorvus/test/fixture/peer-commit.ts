import { Database as SQLite } from "bun:sqlite"
import { spyOn } from "bun:test"
import { Database } from "@/storage/db"

/** Commit once on another connection between two real reads on the primary connection. */
export function commitBeforeQuery(fragment: string, write: (peer: SQLite) => void) {
  const client = Database.Client().$client
  const prepare = client.prepare.bind(client)
  let written = false
  return spyOn(client, "prepare").mockImplementation((query, ...args) => {
    if (!written && query.includes(fragment)) {
      written = true
      const peer = new SQLite(Database.Path(), { readwrite: true })
      try {
        peer.transaction(() => write(peer))()
      } finally {
        peer.close()
      }
    }
    return prepare(query, ...args)
  })
}
