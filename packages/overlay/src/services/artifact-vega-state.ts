import { deepEqual, isEqual } from "vega-lite"
import type { Result } from "vega-embed"

export type ArtifactVegaState = ReturnType<Result["view"]["getState"]> & { subcontext?: ArtifactVegaState[] }
export type VegaReadingPosition = {
  source: Record<string, unknown>
  data: Record<string, unknown>[]
  state: ArtifactVegaState
}

export function artifactVegaReadingState(
  position: VegaReadingPosition | undefined,
  source: Record<string, unknown>,
  data: Record<string, unknown>[],
): ArtifactVegaState | undefined {
  return position && deepEqual(position.source, source) && deepEqual(position.data, data) ? position.state : undefined
}

export function artifactVegaInteractionChanges(
  state: ArtifactVegaState,
  initial: ArtifactVegaState,
  root = true,
): ArtifactVegaState {
  return {
    ...state,
    signals: Object.fromEntries(
      Object.entries(state.signals ?? {}).filter(([name, value]) => {
        // Autosize stores fitted plot dimensions here. The new View's canvas
        // dimensions and background belong to its current spec/container/theme,
        // not the old snapshot.
        if (root && (name === "width" || name === "height" || name === "background")) return false
        const baseline = initial.signals?.[name]
        // Replaying an unchanged empty gesture object emits a change event;
        // its dependent pan expression may have no anchor yet. Compare shallowly
        // so native runtime objects with cycles are never traversed.
        return !(
          Object.is(value, baseline) ||
          (value &&
            baseline &&
            typeof value === "object" &&
            typeof baseline === "object" &&
            ((Array.isArray(value) && Array.isArray(baseline)) ||
              (Object.getPrototypeOf(value) === Object.prototype &&
                Object.getPrototypeOf(baseline) === Object.prototype)) &&
            isEqual(value as Record<string, unknown>, baseline as Record<string, unknown>))
        )
      }),
    ),
    subcontext: state.subcontext?.map((child, index) => {
      const baseline = initial.subcontext?.[index]
      return baseline ? artifactVegaInteractionChanges(child, baseline, false) : child
    }),
  }
}

export function artifactVegaInteractionState(result: Pick<Result, "view" | "vgSpec">): ArtifactVegaState {
  // Restored data is not marked modified by Vega; capture all native array
  // inputs declared by the compiled spec, excluding runtime scenegraph data.
  const names = new Set<string>()
  function collect(scope: Pick<Result["vgSpec"], "data" | "marks">) {
    scope.data?.forEach((dataset) => names.add(dataset.name))
    scope.marks?.forEach((mark) => {
      if (mark.type === "group") collect(mark)
    })
  }
  collect(result.vgSpec)
  const view = result.view
  const state: ArtifactVegaState = view.getState()
  const inputs: ArtifactVegaState = view.getState({
    data: (name, dataset) => name !== undefined && names.has(name) && Array.isArray(dataset.input.value),
    recurse: true,
  })
  function merge(signals: ArtifactVegaState, data: ArtifactVegaState): ArtifactVegaState {
    return {
      ...signals,
      data: data.data,
      subcontext: signals.subcontext?.map((child, index) => merge(child, data.subcontext![index]!)),
    }
  }
  return merge(state, inputs)
}
