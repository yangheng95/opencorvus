import { expect, test } from "bun:test"
import { Instance } from "@/project/instance"
import { updateProjectPatch } from "@/config/project-write"
import { tmpdir } from "./fixture/fixture"

test("project environment compares reviewed fields inside the serialized merge", async () => {
  await using project = await tmpdir({ git: true })
  await Instance.provide({ directory: project.path, fn: async () => {
    const base = { name: "Development", variables: { A: "one", B: "two" }, setup_script: "echo base" }
    await updateProjectPatch({ local_environment: base }, undefined, null)
    const save = (local_environment: object) => updateProjectPatch({ local_environment }, undefined, base)
    const results = await Promise.all([
      save({ variables: { A: "accepted" } }),
      save({ variables: { B: "independent" }, setup_script: "echo accepted" }),
    ])
    expect(results.map(result => result.local_environment)).toContainEqual({
      ...base, variables: { A: "accepted", B: "independent" }, setup_script: "echo accepted",
    })
    await expect(save({ variables: { A: "draft" }, setup_script: null })).rejects.toMatchObject({
      name: "ProjectEnvironmentConflictError",
      data: { fields: ["local_environment.variables.A", "local_environment.setup_script"] },
    })
    expect((await save({ variables: { C: "third" } })).local_environment).toEqual({
      ...base, variables: { A: "accepted", B: "independent", C: "third" }, setup_script: "echo accepted",
    })
  } })
}, 90_000)
