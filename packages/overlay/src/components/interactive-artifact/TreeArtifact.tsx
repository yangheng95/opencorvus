import { For, Show, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import type { ArtifactExport } from "../../services/artifact-export"
import {
  artifactTreeMetadataText,
  artifactTreeVisibleNodes,
  createArtifactTreeSearchDetails,
  normalizeArtifactTreeQuery,
  resolveArtifactTreeBranchExpanded,
  resolveArtifactTreePropertiesExpanded,
  type ArtifactTreeSearchResult,
} from "../../services/artifact-tree"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import {
  artifactTreeDisclosureExpanded,
  artifactTreeDisplayState,
  setArtifactTreeDisclosureExpanded,
  setArtifactTreeDisplayState,
} from "../../store/conversation-ui"
import { localeTag, t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { Disclosure } from "../ui/Disclosure"
import { SearchField } from "../ui/SearchField"
import { ArtifactFrame } from "./ArtifactFrame"

type TreePayload = Extract<InteractiveArtifactPayload, { renderer: "tree@1" }>
type TreeNode = TreePayload["nodes"][number]
const branchStateKey = (artifactKey: string, nodeID: string) =>
  JSON.stringify(["artifact-tree-branch", artifactKey, nodeID])

const propertiesStateKey = (artifactKey: string, nodeID: string) =>
  JSON.stringify(["artifact-tree-properties", artifactKey, nodeID])

function TreeNodeProperties(props: {
  node: TreeNode
  stateKey: string
  authority: ApiAuthority
  query: string
  searchResult: ArtifactTreeSearchResult
  searchOverride: (key: string) => boolean | undefined
  setSearchOverride: (key: string, open: boolean) => void
}) {
  const entries = createMemo(() => Object.entries(props.node.metadata ?? {}))
  const key = () => propertiesStateKey(props.stateKey, props.node.id)
  const label = () =>
    t("artifact.tree.properties", { count: new Intl.NumberFormat(localeTag()).format(entries().length) })
  const open = () =>
    resolveArtifactTreePropertiesExpanded({
      query: props.query,
      nodeID: props.node.id,
      persistedOrDefault: () => artifactTreeDisclosureExpanded(props.stateKey, key(), false, props.authority),
      searchOverride: props.searchOverride(key()),
      searchResult: props.searchResult,
    })
  const setOpen = (next: boolean) => {
    if (props.query) {
      props.setSearchOverride(key(), next)
    } else {
      setArtifactTreeDisclosureExpanded(props.stateKey, key(), next, props.authority)
    }
  }
  return (
    <Show when={entries().length}>
      <Disclosure.Root
        class="msg-artifact-tree__properties"
        open={open()}
        onOpenChange={setOpen}
      >
        <Disclosure.Trigger
          aria-label={t("artifact.tree.node_properties", {
            node: props.node.label,
            count: new Intl.NumberFormat(localeTag()).format(entries().length),
          })}
        >
          {label()}
        </Disclosure.Trigger>
        <Disclosure.Content>
          <dl>
            <For each={entries()}>
              {([name, value]) => (
                <div>
                  <dt>{name}</dt>
                  <dd>{artifactTreeMetadataText(value)}</dd>
                </div>
              )}
            </For>
          </dl>
        </Disclosure.Content>
      </Disclosure.Root>
    </Show>
  )
}

function TreeBranch(props: {
  node: TreeNode
  childrenByParent: Map<string | undefined, TreeNode[]>
  visible: Set<string>
  depth: number
  isExpanded: (nodeID: string, depth: number) => boolean
  activeID: string | undefined
  focusNode: (nodeID: string) => void
  registerNode: (nodeID: string, focus: (() => void) | undefined) => void
  navigate: (event: KeyboardEvent, node: TreeNode, branch: { open: boolean; firstChild?: string; toggle: () => void }) => void
  query: string
  searchResult: ArtifactTreeSearchResult
  searchOverride: (key: string) => boolean | undefined
  setSearchOverride: (key: string, open: boolean) => void
  stateKey: string
  authority: ApiAuthority
}) {
  let item!: HTMLLIElement
  let trigger: HTMLElement | undefined
  let leaf: HTMLDivElement | undefined
  const descriptionID = createUniqueId()
  const expanded = () => props.isExpanded(props.node.id, props.depth)
  const setExpanded = (open: boolean) => {
    const key = branchStateKey(props.stateKey, props.node.id)
    if (props.query) {
      props.setSearchOverride(key, open)
    } else {
      setArtifactTreeDisclosureExpanded(props.stateKey, key, open, props.authority)
    }
  }
  const children = () => (props.childrenByParent.get(props.node.id) ?? []).filter((node) => props.visible.has(node.id))
  onCleanup(() => props.registerNode(props.node.id, undefined))
  return (
    <li
      class="msg-artifact-tree__node"
      role="treeitem"
      data-tree-node={props.node.id}
      aria-label={props.node.label}
      aria-describedby={props.node.description ? descriptionID : undefined}
      aria-expanded={children().length ? expanded() : undefined}
      tabIndex={props.activeID === props.node.id ? 0 : -1}
      ref={(element) => {
        item = element
        props.registerNode(props.node.id, () => {
          if (!item.isConnected) return
          item.focus({ preventScroll: true })
          const row = children().length ? trigger : leaf
          if (row?.isConnected) row.scrollIntoView({ block: "nearest" })
        })
      }}
      onFocus={(event) => {
        if (event.target === item || event.target === trigger) props.focusNode(props.node.id)
      }}
      onKeyDown={(event) => {
        if (event.target !== item && event.target !== trigger) return
        if (event.target === trigger && (event.key === "Enter" || event.key === " ")) return
        props.navigate(event, props.node, {
          open: expanded(),
          firstChild: children()[0]?.id,
          toggle: () => { if (children().length) trigger?.click() },
        })
      }}
    >
      <Show
        when={children().length}
        fallback={
          <div class="msg-artifact-tree__leaf" ref={leaf}>
            <span class="msg-artifact-tree__leaf-spacer" aria-hidden="true" />
            <span class="msg-artifact-tree__label">{props.node.label}</span>
            <Show when={props.node.description}>{(description) => <small id={descriptionID}>{description()}</small>}</Show>
            <TreeNodeProperties
              node={props.node}
              stateKey={props.stateKey}
              authority={props.authority}
              query={props.query}
              searchResult={props.searchResult}
              searchOverride={props.searchOverride}
              setSearchOverride={props.setSearchOverride}
            />
          </div>
        }
      >
        <Disclosure.Root open={expanded()} onOpenChange={setExpanded}>
          <Disclosure.Trigger class="msg-artifact-tree__branch" ref={trigger} tabIndex={-1}>
            <span class="msg-artifact-tree__label">{props.node.label}</span>
            <Show when={props.node.description}>{(description) => <small id={descriptionID}>{description()}</small>}</Show>
          </Disclosure.Trigger>
          <Disclosure.Content>
            <TreeNodeProperties
              node={props.node}
              stateKey={props.stateKey}
              authority={props.authority}
              query={props.query}
              searchResult={props.searchResult}
              searchOverride={props.searchOverride}
              setSearchOverride={props.setSearchOverride}
            />
            <ul role="group">
              <For each={children()}>
                {(child) => (
                  <TreeBranch
                    node={child}
                    childrenByParent={props.childrenByParent}
                    visible={props.visible}
                    depth={props.depth + 1}
                    isExpanded={props.isExpanded}
                    activeID={props.activeID}
                    focusNode={props.focusNode}
                    registerNode={props.registerNode}
                    navigate={props.navigate}
                    query={props.query}
                    searchResult={props.searchResult}
                    searchOverride={props.searchOverride}
                    setSearchOverride={props.setSearchOverride}
                    stateKey={props.stateKey}
                    authority={props.authority}
                  />
                )}
              </For>
            </ul>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
    </li>
  )
}

export function TreeArtifact(props: {
  payload: TreePayload
  stateKey: string
  exportFiles?: () => ArtifactExport[]
  embedded?: boolean
  treeRef?: (element: HTMLDivElement | undefined) => void
}) {
  const authority = captureApiAuthority()
  const keyboardHintID = createUniqueId()
  const nodeFocus = new Map<string, () => void>()
  const registerNode = (nodeID: string, focus: (() => void) | undefined) => {
    if (focus) nodeFocus.set(nodeID, focus)
    else nodeFocus.delete(nodeID)
  }
  const focusNode = (nodeID: string) => setArtifactTreeDisplayState(props.stateKey, { treeNodeID: nodeID }, authority)
  const filter = () => artifactTreeDisplayState(props.stateKey, authority)?.query ?? ""
  const query = createMemo(() => normalizeArtifactTreeQuery(filter()))
  const [searchOverrides, setSearchOverrides] = createSignal<Record<string, boolean>>({})
  createEffect(
    on(
      query,
      () => setSearchOverrides({}),
      { defer: true },
    ),
  )
  const searchOverride = (key: string) => searchOverrides()[key]
  const setSearchOverride = (key: string, open: boolean) =>
    setSearchOverrides((current) => ({ ...current, [key]: open }))
  const search = createMemo(() => createArtifactTreeSearchDetails(props.payload.nodes))
  const childrenByParent = createMemo(() => {
    const result = new Map<string | undefined, TreeNode[]>()
    for (const node of props.payload.nodes) {
      const siblings = result.get(node.parentID) ?? []
      siblings.push(node)
      result.set(node.parentID, siblings)
    }
    return result
  })
  const searchResult = createMemo(() => search()(query()))
  const visible = createMemo(() => searchResult().visible)
  const roots = createMemo(() => (childrenByParent().get(undefined) ?? []).filter((node) => visible().has(node.id)))
  const isExpanded = (nodeID: string, depth: number) =>
    resolveArtifactTreeBranchExpanded({
      query: query(),
      nodeID,
      depth,
      defaultExpandedDepth: props.payload.defaultExpandedDepth ?? 1,
      persistedOrDefault: () =>
        artifactTreeDisclosureExpanded(
          props.stateKey,
          branchStateKey(props.stateKey, nodeID),
          depth < (props.payload.defaultExpandedDepth ?? 1),
          authority,
        ),
      searchOverride: searchOverride(branchStateKey(props.stateKey, nodeID)),
      searchResult: searchResult(),
    })
  const navigable = createMemo(() => artifactTreeVisibleNodes(childrenByParent(), visible(), isExpanded))
  const activeID = () => {
    const current = artifactTreeDisplayState(props.stateKey, authority)?.treeNodeID
    return navigable().find((node) => node.id === current)?.id ?? navigable()[0]?.id
  }
  const navigate = (event: KeyboardEvent, node: TreeNode, branch: { open: boolean; firstChild?: string; toggle: () => void }) => {
    if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const nodes = navigable()
    const index = nodes.findIndex((candidate) => candidate.id === node.id)
    let next: string | undefined
    switch (event.key) {
      case "ArrowDown": next = nodes[Math.min(nodes.length - 1, index + 1)]?.id; break
      case "ArrowUp": next = nodes[Math.max(0, index - 1)]?.id; break
      case "Home": next = nodes[0]?.id; break
      case "End": next = nodes.at(-1)?.id; break
      case "ArrowRight":
        if (branch.firstChild && !branch.open) branch.toggle()
        else next = branch.firstChild
        break
      case "ArrowLeft":
        if (branch.firstChild && branch.open) branch.toggle()
        else next = node.parentID
        break
      case "Enter":
      case " ": branch.toggle(); break
      default: return
    }
    event.preventDefault()
    if (next) nodeFocus.get(next)?.()
  }
  const setFilter = (value: string) => {
    setArtifactTreeDisplayState(props.stateKey, { query: value }, authority)
  }

  const body = (
    <>
      <div>
        <div class="msg-artifact-tree__toolbar">
          <SearchField
            clearable
            value={filter()}
            placeholder={t("artifact.tree.search")}
            size="sm"
            onValueChange={setFilter}
          />
          <span>{t("artifact.tree.nodes", { count: new Intl.NumberFormat(localeTag()).format(visible().size) })}</span>
        </div>
        <p class="msg-artifact-tree__hint" id={keyboardHintID}>{t("artifact.tree.keyboard_hint")}</p>
      </div>
      <div
        ref={(element) => {
          props.treeRef?.(element)
          onCleanup(() => props.treeRef?.(undefined))
        }}
        class="msg-artifact-tree"
        role="tree"
        aria-label={props.payload.title}
        aria-describedby={keyboardHintID}
      >
        <ul role="none">
          <For each={roots()} fallback={<li>{t("artifact.tree.empty")}</li>}>
            {(root) => (
              <TreeBranch
                node={root}
                childrenByParent={childrenByParent()}
                visible={visible()}
                depth={0}
                isExpanded={isExpanded}
                activeID={activeID()}
                focusNode={focusNode}
                registerNode={registerNode}
                navigate={navigate}
                query={query()}
                searchResult={searchResult()}
                searchOverride={searchOverride}
                setSearchOverride={setSearchOverride}
                stateKey={props.stateKey}
                authority={authority}
              />
            )}
          </For>
        </ul>
      </div>
    </>
  )
  return (
    <Show when={props.embedded} fallback={
      <ArtifactFrame payload={props.payload} exportFiles={props.exportFiles} title={props.payload.title} kind="Tree">
        {body}
      </ArtifactFrame>
    }>
      {body}
    </Show>
  )
}
