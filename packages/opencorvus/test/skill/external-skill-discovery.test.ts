import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { Command } from "@/command"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { InstructionPrompt } from "@/session/instruction"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { defaultSkillRefFromName } from "@/skill/default-skill-ref"
import { SkillManager } from "@/skill/manager"
import { SkillMount } from "@/skill/mounts"
import { Skill } from "@/skill/skill"
import { tmpdir } from "../fixture/fixture"

const ENV_KEYS = ["CODEX_HOME", "DSH_HOME", "DSH_AGENTS_HOME"] as const
const savedEnv = new Map<string, string | undefined>()

function setEnv(key: (typeof ENV_KEYS)[number], value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

afterEach(async () => {
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
})

async function writeSkillFile(rootDir: string, skillDirName: string, content: string) {
  const dir = path.join(rootDir, "skills", skillDirName)
  await mkdir(dir, { recursive: true })
  const filepath = path.join(dir, "SKILL.md")
  await writeFile(filepath, content, "utf8")
  return { dir, filepath }
}

describe.serial("External cross-ecosystem Skill, instruction, and command discovery", () => {
  test(
    "discovers .agents, .claude, .codex, .dsh, and DSH customSkillDirs with lenient dialect normalization",
    async () => {
    await using envRoots = await tmpdir()
    const codexRoot = path.join(envRoots.path, "codex-home")
    const dshRoot = path.join(envRoots.path, "dsh-home")
    const agentsRoot = path.join(envRoots.path, "agents-home")
    const customDshSkillsDir = path.join(envRoots.path, "dsh-team-skills")

    setEnv("CODEX_HOME", codexRoot)
    setEnv("DSH_HOME", dshRoot)
    setEnv("DSH_AGENTS_HOME", agentsRoot)

    // 1. DSH profile declaring customSkillDirs alongside a !!js tag
    await mkdir(path.join(dshRoot, "profiles", "default"), { recursive: true })
    await writeFile(
      path.join(dshRoot, "profiles", "default", "cordis.patch.yml"),
      [
        "plugins:",
        "  - id: skills",
        "    name: '@deepseek-ai/dsh-skill-filesystem'",
        "    config:",
        "      apiKey: !js process.env.DSH_KEY",
        "      customSkillDirs:",
        `        - ${JSON.stringify(customDshSkillsDir)}`,
      ].join("\n"),
      "utf8",
    )

    // Custom DSH skill with unquoted colon in description & whenToUse
    await mkdir(path.join(customDshSkillsDir, "dsh-colon-audit"), { recursive: true })
    await writeFile(
      path.join(customDshSkillsDir, "dsh-colon-audit", "SKILL.md"),
      [
        "---",
        "name: dsh-colon-audit",
        "description: Audit workflow: inspect logs and summarize root causes",
        "whenToUse: Trigger note: when debugging DSH service failures",
        "---",
        "# DSH Colon Audit",
        "Inspect structured service logs carefully.",
      ].join("\n"),
      "utf8",
    )

    // 2. Codex skill without description in frontmatter, enriched via agents/openai.yaml
    const codexSkill = await writeSkillFile(
      codexRoot,
      "codex-release-helper",
      ["---", "name: codex-release-helper", "---", "# Release Helper", "Fallback body paragraph."].join("\n"),
    )
    await mkdir(path.join(codexSkill.dir, "agents"), { recursive: true })
    await writeFile(
      path.join(codexSkill.dir, "agents", "openai.yaml"),
      [
        "interface:",
        "  display_name: Codex Release Assistant",
        "  short_description: Automate release notes and version tags",
        "dependencies:",
        "  tools:",
        "    - type: mcp",
        "      value: github_releases",
      ].join("\n"),
      "utf8",
    )

    // 3. Agents home frontmatter-less SKILL.md (infers name from folder & single-line bounded description from prose)
    const longParagraph = `Automated schema migration checklist ${"with deterministic verification steps ".repeat(10)}`
    await writeSkillFile(
      agentsRoot,
      "agents-plain-guide",
      [
        "# Schema Guide", "", "    example_schema()", "", "- Example parameters", "  and their values", "",
        "| Name |", "| ---- |", "| id |", "", longParagraph, "", "More details below.",
      ].join("\r\n"),
    )
    await writeSkillFile(
      agentsRoot,
      "agents-heading-guide",
      ["Schema_review", "=============", "", "~~~~json", "```", "Sample metadata", "~~~~"].join("\n"),
    )

    // 4. Project-level Claude skill with allowed-tools mapping + argument-hint + unknown MCP tool hint
    await using project = await tmpdir({ git: true })
    await writeSkillFile(
      path.join(project.path, ".claude"),
      "claude-git-surgeon",
      [
        "---",
        "description: Safe branch surgery workflow",
        "argument-hint: <target_branch> ~/.cache/**/*.patch",
        "when_to_use: Check git_status and git_diff",
        "allowed-tools: Bash(git:*), Read, Edit, Grep, mcp__linear__create_issue",
        "---",
        "# Git Surgeon",
        "Inspect commits and apply clean patches.",
      ].join("\n"),
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const allSkills = await Skill.all()
        const byName = new Map(allSkills.map((item) => [item.name, item]))

        const dshSkill = byName.get("dsh-colon-audit")
        expect(dshSkill).toMatchObject({
          name: "dsh-colon-audit",
          description: "Audit workflow: inspect logs and summarize root causes",
          external_ecosystem: "dsh",
          metadata: {
            when_to_use: "Trigger note: when debugging DSH service failures",
          },
        })

        const codexLoaded = byName.get("codex-release-helper")
        expect(codexLoaded).toMatchObject({
          name: "codex-release-helper",
          description: "Automate release notes and version tags",
          external_ecosystem: "codex",
          aliases: ["Codex Release Assistant"],
        })
        expect(codexLoaded?.compatibility).toContain("github_releases")

        const agentsLoaded = byName.get("agents-plain-guide")
        expect(byName.get("agents-heading-guide")?.description).toBe("Schema_review")
        expect(agentsLoaded?.external_ecosystem).toBe("agents")
        expect(Array.from(agentsLoaded?.description ?? "").length).toBeLessThanOrEqual(240)
        expect(agentsLoaded?.description.startsWith("Automated schema migration checklist")).toBe(true)

        const claudeLoaded = byName.get("claude-git-surgeon")
        expect(claudeLoaded).toMatchObject({
          name: "claude-git-surgeon",
          description: "Safe branch surgery workflow",
          external_ecosystem: "claude",
          required_tools: ["bash", "read", "edit", "search_code"],
          metadata: {
            argument_hint: "<target_branch> ~/.cache/**/*.patch",
            when_to_use: "Check git_status and git_diff",
          },
        })
        expect(claudeLoaded?.compatibility).toContain("mcp__linear__create_issue")

        const installed = new Map((await SkillManager.installed()).map((item) => [item.name, item]))
        expect(installed.get("dsh-colon-audit")).toMatchObject({
          name: "dsh-colon-audit",
          source_type: "external",
          trust: "external",
          external_ecosystem: "dsh",
          writable: false,
        })
        expect(installed.get("codex-release-helper")).toMatchObject({
          name: "codex-release-helper",
          source_type: "external",
          trust: "external",
          external_ecosystem: "codex",
          writable: false,
        })
      },
    })
  },
    25_000,
  )

  test(
    "deduplicates symlinked and byte-identical external skills, prioritizes project over global, and quarantines divergent same-scope duplicates",
    async () => {
    await using envRoots = await tmpdir()
    const codexRoot = path.join(envRoots.path, "codex-global")
    const dshRoot = path.join(envRoots.path, "dsh-global")
    const agentsRoot = path.join(envRoots.path, "agents-global")
    setEnv("CODEX_HOME", codexRoot)
    setEnv("DSH_HOME", dshRoot)
    setEnv("DSH_AGENTS_HOME", agentsRoot)

    // Global skill shadowed by divergent project version
    const globalShadowed = await writeSkillFile(
      codexRoot,
      "team-linter",
      ["---", "name: team-linter", "description: Global lint profile v1", "---", "Run global lint rules."].join("\n"),
    )

    await using project = await tmpdir({ git: true })

    // 1. Symlink/junction mirror between .agents and .claude in project scope
    const canonicalShared = await writeSkillFile(
      path.join(project.path, ".agents"),
      "shared-mirror",
      ["---", "name: shared-mirror", "description: Shared canonical skill", "---", "Shared instructions."].join("\n"),
    )
    const claudeSkillsDir = path.join(project.path, ".claude", "skills")
    await mkdir(claudeSkillsDir, { recursive: true })
    const symlinkDir = path.join(claudeSkillsDir, "shared-mirror")
    await symlink(canonicalShared.dir, symlinkDir, process.platform === "win32" ? "junction" : "dir")

    // 2. Byte-identical copies across .codex and .dsh in project scope
    const identicalBody = [
      "---",
      "name: identical-copy",
      "description: Identical cross-tool copy",
      "---",
      "Identical workflow steps.",
    ].join("\n")
    const codexCopy = await writeSkillFile(path.join(project.path, ".codex"), "identical-copy", identicalBody)
    const dshCopy = await writeSkillFile(path.join(project.path, ".dsh"), "identical-copy", identicalBody)

    // 3. Project version of team-linter overriding divergent global version
    const projectOverride = await writeSkillFile(
      path.join(project.path, ".claude"),
      "team-linter",
      ["---", "name: team-linter", "description: Project lint profile v2", "---", "Run strict project lint rules."].join(
        "\n",
      ),
    )

    // 4. Divergent same-scope conflict between .claude and .dsh
    const conflictA = await writeSkillFile(
      path.join(project.path, ".claude"),
      "divergent-skill",
      ["---", "name: divergent-skill", "description: Variant A", "---", "Variant A body."].join("\n"),
    )
    const conflictB = await writeSkillFile(
      path.join(project.path, ".dsh"),
      "divergent-skill",
      ["---", "name: divergent-skill", "description: Variant B", "---", "Variant B body."].join("\n"),
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const skills = await Skill.all()
        const byName = new Map(skills.map((item) => [item.name, item]))
        const warnings = await Skill.warnings()

        const mirror = byName.get("shared-mirror")
        expect(mirror?.external_ecosystem).toBe("agents")
        expect(mirror?.location).toBe(canonicalShared.filepath)
        expect(mirror?.merged_locations).toEqual([path.join(symlinkDir, "SKILL.md")])

        const copy = byName.get("identical-copy")
        expect(copy?.external_ecosystem).toBe("codex")
        expect(copy?.location).toBe(codexCopy.filepath)
        expect(copy?.merged_locations).toEqual([dshCopy.filepath])

        const linter = byName.get("team-linter")
        expect(linter).toMatchObject({
          name: "team-linter",
          description: "Project lint profile v2",
          location: projectOverride.filepath,
          external_ecosystem: "claude",
        })

        const shadowedWarnings = warnings.filter((w) => w.kind === "external_skill_shadowed")
        expect(shadowedWarnings).toEqual([
          expect.objectContaining({
            kind: "external_skill_shadowed",
            path: globalShadowed.filepath,
            skillName: "team-linter",
            authoritative: projectOverride.filepath,
            authoritativeScope: "project",
          }),
        ])

        const duplicateWarnings = warnings.filter((w) => w.kind === "duplicate_external_skill")
        expect(duplicateWarnings).toHaveLength(1)
        expect(duplicateWarnings[0]).toMatchObject({
          kind: "duplicate_external_skill",
          scanScope: "project", sourceKind: "external", detail: "Duplicate external skill identity",
          skillName: "divergent-skill",
        })
        expect(duplicateWarnings[0]?.locations).toEqual(expect.arrayContaining([conflictA.filepath, conflictB.filepath]))
        expect(duplicateWarnings[0]?.message).toContain(conflictA.filepath)
        expect(duplicateWarnings[0]?.message).toContain(conflictB.filepath)
      },
    })
  },
    25_000,
  )

  test("same-name skills compare effective requirements, exact instructions and all supporting content", async () => {
    await using home = await tmpdir()
    await using project = await tmpdir({ git: true })
    const global = path.join(home.path, "codex")
    setEnv("CODEX_HOME", global)
    setEnv("DSH_HOME", path.join(home.path, "dsh"))
    setEnv("DSH_AGENTS_HOME", path.join(home.path, "agents"))
    const first = path.join(project.path, ".codex")
    const second = path.join(project.path, ".dsh")
    const source = (name: string, tool = "read", indent = "") =>
      ["---", `name: ${name}`, "description: Compare sources", `required_tools: [${tool}]`, "---", indent + "Read details."].join("\n")

    const conflicts: string[] = []
    for (const [name, variant] of [
      ["tool-identity", source("tool-identity", "write")],
      ["literal-identity", source("literal-identity").replace("Compare sources", "Compare source_s")],
      ["body-identity", source("body-identity", "read", "    ")],
    ] as const) {
      await writeSkillFile(first, name, source(name))
      conflicts.push((await writeSkillFile(second, name, variant)).filepath)
    }
    for (const [name, count] of [["asset-identity", 1], ["late-identity", 65]] as const) {
      const a = await writeSkillFile(first, name, source(name))
      const b = await writeSkillFile(second, name, source(name))
      for (let i = 1; i <= count; i++) {
        const file = `reference-${String(i).padStart(2, "0")}.txt`
        await writeFile(path.join(a.dir, file), "left")
        await writeFile(path.join(b.dir, file), i === count ? "west" : "left")
      }
      conflicts.push(b.filepath)
    }
    const large = Buffer.alloc(8 * 1024 * 1024 + 1)
    const original = await writeSkillFile(first, "binary-identity", source("binary-identity"))
    const changed = await writeSkillFile(second, "binary-identity", source("binary-identity"))
    await writeFile(path.join(original.dir, "reference.bin"), large)
    large[large.length - 1] = 1
    await writeFile(path.join(changed.dir, "reference.bin"), large)
    conflicts.push(changed.filepath)

    const local = await writeSkillFile(first, "scoped-method", source("scoped-method"))
    const remote = await writeSkillFile(global, "scoped-method", source("scoped-method", "write"))
    const copy = await writeSkillFile(first, "matching-copy", source("matching-copy"))
    const mirror = await writeSkillFile(second, "matching-copy", source("matching-copy").replaceAll("\n", "\r\n"))
    const shared = await writeSkillFile(global, "matching-copy", source("matching-copy"))
    for (const dir of [copy.dir, mirror.dir, shared.dir]) {
      await writeFile(path.join(dir, "ref.bin"), new Uint8Array([2, 0, 3]))
    }

    await Instance.provide({ directory: project.path, fn: async () => {
      const skills = new Map((await Skill.all()).map(skill => [skill.name, skill]))
      const warnings = await Skill.warnings()
      expect(warnings.filter(w => w.kind === "duplicate_external_skill").map(w => w.path).sort()).toEqual(conflicts.sort())
      expect(warnings.filter(w => w.kind === "external_skill_shadowed")).toMatchObject([
        { path: remote.filepath, message: expect.stringContaining(local.filepath) },
      ])
      expect(skills.get("scoped-method")).toMatchObject({ location: local.filepath, required_tools: ["read"] })
      expect(skills.get("matching-copy")).toMatchObject({
        location: copy.filepath, merged_locations: [mirror.filepath, shared.filepath],
      })
    } })
  }, 30_000)

  test(
    "projects global Codex AGENTS.md, external slash commands, bounded catalog summaries, and Expert Squad batch mounting",
    async () => {
    await using envRoots = await tmpdir()
    const codexRoot = path.join(envRoots.path, "codex-cmd-home")
    const dshRoot = path.join(envRoots.path, "dsh-cmd-home")
    const agentsRoot = path.join(envRoots.path, "agents-cmd-home")
    setEnv("CODEX_HOME", codexRoot)
    setEnv("DSH_HOME", dshRoot)
    setEnv("DSH_AGENTS_HOME", agentsRoot)

    await mkdir(path.join(codexRoot, "prompts"), { recursive: true })
    await writeFile(path.join(codexRoot, "AGENTS.md"), "Always follow Codex global engineering checklist.", "utf8")
    await writeFile(
      path.join(codexRoot, "prompts", "ship-notes.md"),
      ["---", "description: Draft release changelog", "---", "Summarize commits for $ARGUMENTS"].join("\n"),
      "utf8",
    )

    await using project = await tmpdir({ git: true })
    await mkdir(path.join(project.path, ".claude", "commands"), { recursive: true })
    await writeFile(
      path.join(project.path, ".claude", "commands", "triage.md"),
      ["---", "argument-hint: <issue-id>", "---", "Triage issue $1"].join("\n"),
      "utf8",
    )
    await writeFile(
      path.join(project.path, ".claude", "commands", "shared-cmd.md"),
      "External Claude fallback template",
      "utf8",
    )
    await mkdir(path.join(project.path, ".opencorvus", "commands"), { recursive: true })
    await writeFile(
      path.join(project.path, ".opencorvus", "commands", "shared-cmd.md"),
      "Authoritative OpenCorvus command template",
      "utf8",
    )

    await writeSkillFile(
      path.join(project.path, ".claude"),
      "squad-batch-skill",
      [
        "---",
        "name: squad-batch-skill",
        "description: External audit skill ready for Expert Squad mounting",
        "required_tools:",
        "  - read",
        "---",
        "# Squad Batch Skill",
        "Read files and report architecture findings.",
      ].join("\n"),
    )

    // Verify single-line 240-char bounded catalog summary contract
    const normalizedCatalog = SessionRuntimeContext.normalizeSkillCatalogEntries([
      {
        name: "multiline-verbose-skill",
        description: `Line one\nLine two\t${"detail ".repeat(50)}`,
      },
    ])
    expect(normalizedCatalog).toHaveLength(1)
    expect(normalizedCatalog[0]!.description.startsWith("Line one Line two detail ")).toBe(true)
    expect(Array.from(normalizedCatalog[0]!.description).length).toBe(240)
    expect(normalizedCatalog[0]!.description.endsWith("…")).toBe(true)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sysPaths = await InstructionPrompt.systemPaths(await Config.get())
        expect(sysPaths).toContain(path.resolve(path.join(codexRoot, "AGENTS.md")))

        const commands = await Command.list()
        const cmdMap = new Map(commands.map((c) => [c.name, c]))
        expect(cmdMap.get("ship-notes")).toMatchObject({
          name: "ship-notes",
          description: "Draft release changelog",
          source: "command",
          hints: ["$ARGUMENTS"],
        })
        expect(cmdMap.get("triage")).toMatchObject({
          name: "triage",
          description: "<issue-id>",
          source: "command",
          hints: ["$1"],
        })
        expect(cmdMap.get("shared-cmd")?.template).toContain("Authoritative OpenCorvus command template")

        // Batch-mount external skill onto active Expert Squad via HTTP endpoint POST /skill/mount/batch
        const skillRef = defaultSkillRefFromName("squad-batch-skill")
        const app = Server.App()
        const response = await app.fetch(
          new Request(`http://opencorvus.local/skill/mount/batch?directory=${encodeURIComponent(project.path)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              defaultSkillRef: skillRef,
              override: true,
            }),
          }),
        )
        expect(response.status).toBe(200)
        const matrix = (await response.json()) as SkillMount.Matrix
        expect(matrix.projected_skill_names).toContain("squad-batch-skill")

        const mountedRows = matrix.matrix.filter((row) =>
          row.grants.some((grant) => grant.ref === skillRef && grant.effective === true),
        )
        expect(mountedRows.length).toBeGreaterThan(0)
      },
    })
  },
    25_000,
  )
})
