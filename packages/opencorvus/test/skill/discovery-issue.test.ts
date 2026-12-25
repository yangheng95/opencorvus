import { expect, test } from "bun:test"
import { Discovery, type DiscoveryIssue } from "@/skill/discovery"
import { Skill } from "@/skill/skill"

test("remote duplicate and failed publication carry the source, identity, locations and detail", async () => {
  const entry = { name: "shared", description: "duplicate", files: ["SKILL.md"] }
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
    Response.json({ skills: [entry, entry, { ...entry, name: "invalid", files: ["../outside"] }] }) })
  try {
    const url = server.url.href
    const issues: DiscoveryIssue[] = []
    await Discovery.pull(url, issue => issues.push(issue))
    const warnings = issues.map(issue => Skill.Warning.parse({ kind: "skill_source_failed", path: url, ...issue }))
    expect(warnings).toMatchObject([
      { sourceKind: "remote", scanScope: "remote", skillName: "shared", detail: "Duplicate remote skill identity",
        locations: [url + "index.json#/skills/0", url + "index.json#/skills/1"] },
      { sourceKind: "remote", scanScope: "remote", skillName: "invalid", detail: expect.stringMatching(/file|path/i),
        locations: [url, url + "index.json"] },
    ])
  } finally { await server.stop(true) }
})
