import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Skill } from "@/skill/skill"
import { SkillManager } from "@/skill/manager"
import * as SkillBundles from "@/skill/manager-bundles"
import { ExpertSquadConfigurationStore } from "@/expert-squad/configuration"
import { Instance } from "@/project/instance"

const cleanupDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Round 32 Wave 187 Backend Remediation (DY-01..DY-05)", () => {
  test("DY-02: isMissionSkillLocation recognizes canonical .opencorvus/mission-skills across projects and rejects global skill install", async () => {
    const projectA = await makeTempDir("opencorvus-r32-dy02-a-")
    const projectB = await makeTempDir("opencorvus-r32-dy02-b-")
    const missionSkillDir = path.join(projectA, ".opencorvus", "mission-skills", "one")
    await fs.mkdir(missionSkillDir, { recursive: true })
    await fs.writeFile(
      path.join(missionSkillDir, "SKILL.md"),
      "---\nname: dy-mission-a\ndescription: Project A mission skill\n---\nBody\n",
      "utf8",
    )

    expect(Skill.isMissionSkillLocation(missionSkillDir, projectB)).toBe(true)
    expect(Skill.isMissionSkillLocation(path.join(missionSkillDir, "SKILL.md"), projectB)).toBe(true)

    await expect(
      Instance.provide({
        directory: projectA,
        fn: () => SkillManager.install({ kind: "path", value: missionSkillDir }),
      }),
    ).rejects.toThrow(/Mission skill directory cannot be installed/)
  })

  test("DY-03: malformed Base64 in skill import rejects with SkillImportError instead of silently writing 0 bytes", async () => {
    await expect(
      SkillBundles.readImportSkillRoots({
        filename: "dy-bad",
        files: [
          {
            path: "dy-bad/SKILL.md",
            content: "---\nname: dy-bad\ndescription: Bad base64 test\n---\nHello\n",
          },
          {
            path: "dy-bad/references/data.bin",
            contentBase64: "%%%",
          },
        ],
      }),
    ).rejects.toThrow(/base64/i)

    const validRoots = await SkillBundles.readImportSkillRoots({
      filename: "dy-good",
      files: [
        {
          path: "dy-good/SKILL.md",
          content: "---\nname: dy-good\ndescription: Good base64 test\n---\nHello\n",
        },
        {
          path: "dy-good/references/data.bin",
          contentBase64: "QUJDREVG",
        },
        {
          path: "dy-good/references/empty.bin",
          contentBase64: "",
        },
      ],
    })
    expect(validRoots).toHaveLength(1)
    const dataFile = validRoots[0]!.files.find((f) => f.relativePath.endsWith("data.bin"))
    const emptyFile = validRoots[0]!.files.find((f) => f.relativePath.endsWith("empty.bin"))
    expect(Buffer.from(dataFile!.bytes).toString("utf8")).toBe("ABCDEF")
    expect(emptyFile!.bytes.byteLength).toBe(0)
  })

  test("DY-04: ExpertSquadConfigurationStore allows null deletion of obsolete undeclared keys while rejecting non-null undeclared writes", async () => {
    const identity = {
      id: "dy-squad-r32",
      installationScope: "project" as const,
      namespace: "custom" as const,
      projectID: "prj_r32_dy04",
    }
    const configV1 = {
      fields: [{ key: "region", label: "Region", type: "text" as const, required: false }],
    }
    const configV2 = { fields: [] }
    const configV3 = {
      fields: [{ key: "region", label: "Region", type: "boolean" as const, required: false }],
    }

    await ExpertSquadConfigurationStore.update({
      identity,
      configuration: configV1,
      updates: { region: "us-east" },
    })

    // V3 fails while obsolete text value is still stored
    await expect(
      ExpertSquadConfigurationStore.assertStoredCompatible({ identity, configuration: configV3 }),
    ).rejects.toThrow(/expected boolean, stored text/)

    // Non-null assignment to undeclared key still fails under V2
    await expect(
      ExpertSquadConfigurationStore.update({
        identity,
        configuration: configV2,
        updates: { region: "eu-west" },
      }),
    ).rejects.toThrow(/does not declare configuration field region/)

    // Explicit null deletion clears the obsolete stored key under V2
    await ExpertSquadConfigurationStore.update({
      identity,
      configuration: configV2,
      updates: { region: null },
    })

    // Now V3 compatibility check succeeds!
    await expect(
      ExpertSquadConfigurationStore.assertStoredCompatible({ identity, configuration: configV3 }),
    ).resolves.toBeUndefined()
  })
})
