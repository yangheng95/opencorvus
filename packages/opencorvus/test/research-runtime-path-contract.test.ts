import { expect, test } from "bun:test"
import path from "node:path"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import { buildResearchBriefFromDraft, createResearchOutputTools, ResearchPartialDraftSchema } from "../src/research/output-tools"
import {
  validateResearchBriefIntegrity,
  validateResearchBriefTaskBoundary,
} from "../src/research/schema"

test("current Task deep-research bundle paths satisfy the persisted brief contract", () => {
  const taskID = "tsk_g019feac87143000000000000ApkXBHMQFC9JSA"
  const sessionID = "ses_-fe60152c7cf1ffffffffffff7DoUVvWh0vyGEd"
  const paths = ProjectRuntimePaths.deepResearchPaths("C:\\project", taskID, sessionID)
  const bundlePaths = {
    full_markdown_path: path.posix.join(paths.relativeDir, "research-bundle.md"),
    evidence_json_path: path.posix.join(paths.relativeDir, "evidence.json"),
    citation_map_path: path.posix.join(paths.relativeDir, "citation-map.json"),
  }
  const brief = buildResearchBriefFromDraft({
    draft: {
      scope: {
        user_goal: "Research the supplied operating facts",
        deliverable_type: "research_report",
        audience: "Operating leadership",
        explicit_non_goals: [],
        assumed_non_goals: [],
      },
      summary: "The supplied facts are ready for evidence-backed analysis.",
      evidence_index: [],
      facts: [],
      inferences: [],
      problem_statements: [],
      user_needs: [],
      constraints: [],
      document_outline: [],
      subpage_research_tasks: [],
      open_questions: [],
      bundle: {
        full_markdown_sections: [],
        evidence_notes: [],
        citation_map: [],
      },
    },
    metadata: {
      research_session_id: sessionID,
      created_for_message_id: "msg_research_contract",
      request_hash: "request-hash",
      created_at: "2026-08-10T00:00:00.000Z",
    },
    bundlePaths,
  })

  const integrityError = validateResearchBriefIntegrity(brief)
  const taskBoundaryError = validateResearchBriefTaskBoundary(brief, taskID)
  if (integrityError || taskBoundaryError) {
    throw new Error(integrityError ?? taskBoundaryError)
  }

  expect(brief.bundle).toEqual(bundlePaths)
})

function researchTools() {
  const kit = createResearchOutputTools()
  return {
    ...kit,
    async run(name: string, input: unknown = {}) {
      const receipt = await kit.materializeExact(name)!.execute!(input as never, {} as never)
      if (typeof receipt !== "string") throw new Error(`Expected a string receipt from ${name}`)
      return receipt
    },
  }
}

test("a partial research snapshot independently persists a single section and then an evidence note", async () => {
  const kit = researchTools()
  const section = { title: "Scope", points: ["Compare the two implementations."], evidence_ids: [] }
  await kit.run("update_research_bundle_section", section)
  const first = kit.snapshotDraft()
  expect(ResearchPartialDraftSchema.parse(first.draft).bundle).toEqual({ full_markdown_sections: [section] })
  await kit.run("update_research_evidence", {
    id: "s", kind: "user", pointer: "request", title: "Request", retrieved_at: "today", reliability: "primary", excerpt: "Compare",
  })
  const note = { evidence_id: "s", observations: ["Compare"], artifact_refs: [] }
  await kit.run("update_research_evidence_note", note)
  expect(kit.snapshotDraft().draft.bundle).toEqual({ full_markdown_sections: [section], evidence_notes: [note] })
  kit.reset()
  await kit.run("update_research_evidence", {
    id: "s", kind: "user", pointer: "request", title: "Request", retrieved_at: "today", reliability: "primary", excerpt: "Compare",
  })
  const citation = { claim_id: "c", evidence_ids: ["s"], pointer: "request", usage: "Goal" }
  await kit.run("update_research_citation", citation)
  expect(kit.snapshotDraft().draft.bundle).toEqual({ citation_map: [citation] })
})

test("the section limit rejects append 81 and allows revision of the last registered section", async () => {
  const kit = researchTools()
  for (let i = 1; i <= 80; i++) await kit.run("update_research_bundle_section", { title: String(i), points: ["Point"] })
  expect(await kit.run("update_research_bundle_section", { title: "81", points: ["Excess"] }))
    .toBe("Error: full_markdown_sections allows 80 sections. Reuse an existing title to revise its points.")
  expect(await kit.run("update_research_bundle_section", { title: "80", points: ["Fix"] }))
    .toBe('OK: bundle section "80" overwritten (80 total)')
  expect(kit.snapshotDraft().draft.bundle?.full_markdown_sections).toHaveLength(80)
  kit.getCollector().bundle.full_markdown_sections.push({ title: "81", evidence_ids: [], points: ["Replayed"] })
  expect(kit.snapshotDraft()).toMatchObject({ ok: false, error: expect.stringContaining("80 sections") })
  expect(JSON.parse(await kit.run("inspect_research_result_status")).issues[0].message).toContain("full_markdown_sections exceeds 80")
})

test("status and publication share the rendered bundle limits and recover after revision", async () => {
  const kit = researchTools()
  await kit.run("update_research_scope", { user_goal: "Compare", audience: "Team", deliverable_type: "research_report" })
  await kit.run("update_research_summary", { summary: "Results" })
  await kit.run("update_research_evidence", {
    id: "s", kind: "user", pointer: "request", title: "Request", retrieved_at: "today", reliability: "primary", excerpt: "Compare",
  })
  await kit.run("update_research_evidence_note", { evidence_id: "s", observations: ["Comparison requested"] })
  await kit.run("update_research_citation", { claim_id: "c", evidence_ids: ["s"], pointer: "request", usage: "Goal" })
  for (const title of ["A", "B", "C"]) {
    await kit.run("update_research_bundle_section", { title, points: Array(80).fill("x".repeat(1200)) })
  }
  const status = await kit.run("inspect_research_result_status")
  expect(JSON.parse(status).status).toBe("incomplete")
  const snapshot = kit.snapshotDraft()
  if (snapshot.ok) throw new Error("Expected a revision request")
  expect(snapshot.error).toContain("200000 characters")
  expect(JSON.parse(status).issues[0]).toMatchObject({ path: ["full_markdown"], message: expect.stringContaining("200000 characters") })
  await kit.run("update_research_bundle_section", { title: "C", points: ["Revised"] })
  expect(JSON.parse(await kit.run("inspect_research_result_status"))).toMatchObject({ status: "complete_snapshot", missing_fields: [], issues: [] })
  const revised = kit.snapshotDraft()
  if (!revised.ok) throw new Error(revised.error)
  expect(revised.bundle.full_markdown).toContain("## C\n\n- Revised")
})
