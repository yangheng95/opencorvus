import { createSignal, onCleanup, Show } from "solid-js"
import { Feedback } from "../ui/Feedback"
import { formatErrorDetails } from "../../utils/error-details"
import { rendererLifetime, type RenderState } from "./preview-lifetime"

export function createRenderer() {
  const [state, setState] = createSignal<RenderState>({ status: "loading" })
  const lifetime = rendererLifetime(setState)
  onCleanup(lifetime.retire)
  return {
    ...lifetime,
    state,
    failed: () => state().status === "failed",
    capture<T>(run: () => T) {
      if (state().status === "retired" || state().status === "failed") return
      try {
        return run()
      } catch (error) {
        lifetime.fail(error)
      }
    },
  }
}

export function RendererFailure(props: { state: RenderState; title: string }) {
  const failure = () => {
    const state = props.state
    return state.status === "failed" && state
  }
  return (
    <Show when={failure()} keyed>
      {(state) => (
        <Feedback class="msg-artifact-render-error" tone="error" details={formatErrorDetails(state.cause) || undefined}>
          {props.title}
        </Feedback>
      )}
    </Show>
  )
}
