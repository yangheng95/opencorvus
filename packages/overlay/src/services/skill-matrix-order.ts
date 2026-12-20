import type { SkillMountsResponse } from "@opencorvus-ai/sdk"

type Grant = Pick<SkillMountsResponse["matrix"][number]["grants"][number], "ref" | "effective" | "enabled">

export function hasEffectiveSkillGrant(rows: readonly { grants: readonly Grant[] }[], skillName: string) {
  const ref = `default/skill/${skillName.trim()}`
  return rows.some((row) => row.grants.some((grant) => grant.ref === ref && grant.effective && grant.enabled === true))
}

// A project has one active projection. Reads after a mutation must observe its completion,
// while an earlier in-flight read cannot publish over a newer observation.
export function createSkillMatrixOrder() {
  const projects = new Map<string, { tail?: Promise<void>; revision: number; published: number; pending: number }>()
  return async function observe<T>(
    key: string,
    kind: "read" | "write",
    request: () => Promise<T>,
    publish: (response: T) => T,
  ): Promise<T> {
    const order = projects.get(key) ?? { revision: 0, published: 0, pending: 0 }
    projects.set(key, order)
    order.pending++
    const revision = ++order.revision
    const result = (order.tail ?? Promise.resolve()).then(request)
    if (kind === "write")
      order.tail = result.then(
        () => {},
        () => {},
      )
    try {
      const response = await result
      if (revision <= order.published) return response
      order.published = revision
      return publish(response)
    } finally {
      if (--order.pending === 0) projects.delete(key)
    }
  }
}
