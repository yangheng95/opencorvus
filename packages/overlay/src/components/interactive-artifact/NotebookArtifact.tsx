import { For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { FilePart } from "../FilePart"
import { StaticTextPart } from "../TextPart"
import { CodeEditor } from "../ui/CodeEditor"
import { ArtifactFrame } from "./ArtifactFrame"
import { artifactCodeFilename } from "./CodeArtifact"
import { localeTag, t } from "../../utils/i18n"
import { captureApiAuthority } from "../../services/api"
import { artifactCodeReadingPosition, setArtifactCodeReadingPosition, conversationArtifactDisplayState, setConversationArtifactDisplayState, artifactNotebookPosition, setArtifactNotebookPosition } from "../../store/conversation-ui"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"

type NotebookPayload = Extract<InteractiveArtifactPayload, { renderer: "notebook@1" }>

export function NotebookArtifact(props: { payload: NotebookPayload; stateKey: string }) {
  const owner = { id: props.stateKey, authority: captureApiAuthority() }
  let host!: HTMLDivElement
  let initialPosition = artifactNotebookPosition(owner.id, owner.authority)

  onMount(() => {
    const lifetime = new AbortController()
    const savePosition = () => {
      if (initialPosition || !host.isConnected || !host.clientWidth || !host.clientHeight) return
      setArtifactNotebookPosition(owner.id, { left: host.scrollLeft, top: host.scrollTop }, owner.authority)
    }
    const restore = createAnimationFrameScheduler(() => {
      if (!initialPosition || !host.isConnected || !host.clientWidth || !host.clientHeight) return
      host.scrollLeft = initialPosition.left
      host.scrollTop = initialPosition.top
    })
    const observer = new ResizeObserver(restore.schedule)
    if (initialPosition) {
      observer.observe(host)
      for (const child of host.children) observer.observe(child)
      restore.schedule()
    }
    const takeOver = () => {
      initialPosition = undefined
      observer.disconnect()
      restore.cancel()
      savePosition()
    }
    const options = { signal: lifetime.signal }
    const inputOptions = { ...options, capture: true, passive: true }
    host.addEventListener("scroll", savePosition, options)
    host.addEventListener("wheel", takeOver, inputOptions)
    host.addEventListener("pointerdown", takeOver, inputOptions)
    host.addEventListener("keydown", (event) => {
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) takeOver()
    }, { ...options, capture: true })
    // Child editors retire first; reading their shrunken parent here would lose the position.
    onCleanup(() => {
      lifetime.abort()
      observer.disconnect()
      restore.cancel()
    })
  })

  return (
    <ArtifactFrame payload={props.payload} title={props.payload.title} kind="Notebook">
      <div ref={host} class="msg-artifact-notebook" role="region" tabIndex={0} aria-label={t("artifact.notebook.reading_region", { title: props.payload.title })}>
        <p class="msg-artifact-notebook__note">{t("artifact.notebook.read_only")}</p>
        <For each={props.payload.cells}>
          {(cell, index) => {
            const owner = { id: JSON.stringify([props.stateKey, "code-cell", index()]), authority: captureApiAuthority() }
            return (
              <article class="msg-artifact-notebook__cell" data-cell-kind={cell.kind}>
                <Switch>
                  <Match when={cell.kind === "markdown"}>
                    <div class="msg-artifact-notebook__markdown">
                      <StaticTextPart text={cell.kind === "markdown" ? cell.markdown : ""} />
                    </div>
                  </Match>
                  <Match when={cell.kind === "code"}>
                    <Show when={cell.kind === "code"}>
                      <div class="msg-artifact-notebook__code">
                        <span class="msg-artifact-notebook__prompt">
                          [{cell.kind === "code" ? (cell.executionCount?.toLocaleString(localeTag()) ?? " ") : ""}]
                        </span>
                        <CodeEditor
                          class="msg-artifact-code"
                          value={cell.kind === "code" ? cell.source : ""}
                          path={artifactCodeFilename(cell.kind === "code" ? cell.language : "plaintext")}
                          ariaLabel={t("artifact.notebook.code_cell", {
                            title: props.payload.title,
                            index: new Intl.NumberFormat(localeTag()).format(index() + 1),
                          })}
                          readOnly
                          onValueChange={() => undefined}
                          initialReadingPosition={artifactCodeReadingPosition(owner.id, owner.authority)}
                          onRetireReadingPosition={(position) => setArtifactCodeReadingPosition(owner.id, position, owner.authority)}
                          initialSearchQuery={conversationArtifactDisplayState(owner.id)?.codeSearch}
                          onSearchQueryChange={(codeSearch) => setConversationArtifactDisplayState(owner.id, { codeSearch })}
                        />
                      </div>
                      <For each={cell.kind === "code" ? cell.outputs : []}>
                        {(output) => (
                          <div class="msg-artifact-notebook__output" data-output-kind={output.kind}>
                            <Switch>
                              <Match when={output.kind === "text"}>
                                <Show when={output.kind === "text" ? output.name : undefined}>
                                  {(name) => (
                                    <div class="msg-artifact-notebook__output-label">
                                      {t(name() === "stdout" ? "artifact.notebook.stdout" : "artifact.notebook.stderr")}
                                    </div>
                                  )}
                                </Show>
                                <pre data-stream={output.kind === "text" ? output.name : undefined}>
                                  {output.kind === "text" ? output.text : ""}
                                </pre>
                              </Match>
                              <Match when={output.kind === "markdown"}>
                                <StaticTextPart text={output.kind === "markdown" ? output.markdown : ""} />
                              </Match>
                              <Match when={output.kind === "media"}>
                                <Show when={output.kind === "media"}>
                                  <FilePart
                                    part={{
                                      type: "file",
                                      url: output.kind === "media" ? output.source.url : undefined,
                                      mime: output.kind === "media" ? output.source.mime : undefined,
                                      filename: output.kind === "media" ? output.source.filename : undefined,
                                      alt: output.kind === "media" ? output.alt : undefined,
                                    }}
                                  />
                                </Show>
                              </Match>
                            </Switch>
                          </div>
                        )}
                      </For>
                    </Show>
                  </Match>
                </Switch>
              </article>
            )
          }}
        </For>
      </div>
    </ArtifactFrame>
  )
}
