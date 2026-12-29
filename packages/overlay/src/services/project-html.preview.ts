import { escapeAttribute } from "entities"
import { type ProjectLink, type ScriptImages } from "../utils/project-modules"

const RESOURCE_FIELDS = {
  sheet: "style",
  href: "link[rel~=stylesheet], image",
  "xlink:href": "image",
  src: "img",
  srcset: "img, source",
  poster: "video",
  style: "*",
}
export type ResourceField = keyof typeof RESOURCE_FIELDS

// Keep script text and the module graph in the literals. Only declarative
// resources can be updated in place without restarting the document.
export type ProjectMarkup = {
  literals: string[]
  resources: { field: ResourceField; value: string }[]
  images?: ScriptImages
  links?: (ProjectLink & { download: boolean; original?: string })[]
  basePath?: string
  scriptStart?: { literal: number; offset: number }
}

export const PROJECT_RESOURCE_PORT = "opencorvus-project-resources"

export function materializeProjectMarkup(page: ProjectMarkup): string {
  const { literals, resources } = page
  return literals.map((text, index) => {
    const slot = resources[index]
    if (!slot) return text
    return text + (slot.field === "sheet" ? slot.value : escapeAttribute(slot.value))
  }).join("")
}

export function previewDocument(page: ProjectMarkup, revision: number) {
  const { literals, resources, images } = page
  // The frame creates the channel. A subsequent navigation of the frame
  // cannot inherit the receiving port or read another project's resources.
  const bridge = `<script>
    (() => {
      const targets = ${JSON.stringify(RESOURCE_FIELDS)}
      const fields = ${JSON.stringify(resources.map(resource => resource.field))}
      const names = new Set(fields)
      const selector = ["template", ...Array.from(names, name => "[" + CSS.escape("data-oc-project-" + name) + "]")].join(",")
      // Templates have their own document fragments. A slot can be present
      // in the template and in any number of copies made since the last edit.
      function resourceSlots() {
        const slots = fields.map(() => [])
        const roots = [document]
        for (const root of roots) {
          for (const node of root.querySelectorAll(selector)) {
            if (node.localName === "template" && node.content) roots.push(node.content)
            for (const name of names) {
              const index = node.getAttribute("data-oc-project-" + name)
              if (index !== null && fields[index] === name && node.matches(targets[name])) slots[index].push(node)
            }
          }
        }
        return slots
      }
      // Updating opacity, for example, reserializes the entire style attribute.
      // Compare individual declarations in the browser's own representation.
      function styleChanges(previous, value) {
        const before = document.createElement("span").style
        const after = document.createElement("span").style
        before.cssText = previous
        after.cssText = value
        const matches = (style, name) => style.getPropertyValue(name) === before.getPropertyValue(name) &&
          style.getPropertyPriority(name) === before.getPropertyPriority(name)
        const changed = Array.from(new Set([...before, ...after])).filter(name => !matches(after, name))
        return style => {
          for (const name of changed) {
            if (matches(style, name)) style.setProperty(name, after.getPropertyValue(name), after.getPropertyPriority(name))
          }
        }
      }
      const { port1, port2 } = new MessageChannel()
      // Even a self-contained page may have a form. Only report the first
      // real text edit. Field identities and values stay in this document.
      function textEdited(event) {
        if (!event.isTrusted || !(event instanceof InputEvent)) return
        removeEventListener("input", textEdited, true)
        port1.postMessage({ textEdited: true })
      }
      addEventListener("input", textEdited, true)
      const links = ${JSON.stringify(page.links?.map(link => link.href) ?? []).replaceAll("<", "\\u003c")}
      const files = ${JSON.stringify(images?.names ?? []).replaceAll("<", "\\u003c")}
      const directories = ${JSON.stringify(images?.directories ?? []).replaceAll("<", "\\u003c")}
      const templates = ${JSON.stringify(images?.templates ?? []).replaceAll("<", "\\u003c")}
      // A data record may hold a literal path while the page encodes its
      // segments for img.src. Preserve separators, queries and fragments.
      function imageKey(name) {
        const path = name.split(/[?#]/, 1)[0]
        try {
          return path.split("/").map(part =>
            encodeURIComponent(decodeURIComponent(part.replace(/%(?![0-9a-f]{2})/gi, "%25")))
          ).join("/") + name.slice(path.length)
        } catch {
          return name
        }
      }
      const indices = new Map(files.map((name, i) => [imageKey(name), i]))
      const rows = new Map(directories.map((name, i) => [imageKey(name), i + 1]))
      function imageIndex(src) {
        if (!src) return
        let name = src.trim()
        while (name.startsWith("./")) name = name.slice(2)
        if (/^[a-z][a-z0-9+.-]*:/i.test(name)) return
        const key = imageKey(name)
        if (indices.has(key)) return indices.get(key)
        if (rows.size) {
          // Prefer the most specific declared root with a matching suffix.
          const path = key.split(/[?#]/, 1)[0]
          for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1)) {
            const row = rows.get(key.slice(0, i + 1))
            if (!row) continue
            const file = indices.get(key.slice(i + 1))
            if (file !== undefined) return row * files.length + file
          }
        }
        for (const [index, [prefix, suffix]] of templates.entries()) {
          if (!name.startsWith(prefix) || !name.endsWith(suffix)) continue
          const token = name.slice(prefix.length, -suffix.length)
          if (token && !/[\\\\/?#:]/.test(token)) return index + ":" + token
        }
      }
      const bindings = new WeakMap()
      const images = new Map()
      let returnLink
      let pendingFocusTarget
      function focusTargetIfActive(target) {
        if (!(target instanceof HTMLElement)) return
        if (!target.hasAttribute("tabindex") && target.tabIndex < 0) target.setAttribute("tabindex", "-1")
        if (document.hasFocus()) {
          pendingFocusTarget = undefined
          target.focus({ preventScroll: true })
        } else {
          pendingFocusTarget = target
        }
      }
      function scrollToFragment(rawFragment) {
        let decoded = rawFragment
        try {
          decoded = decodeURIComponent(rawFragment)
        } catch {}
        const byId = decoded
          ? (document.getElementById(decoded) || (decoded !== rawFragment ? document.getElementById(rawFragment) : null))
          : null
        const byName = !byId && decoded
          ? Array.from(document.querySelectorAll("a[name], area[name]")).find(
              node => node.getAttribute("name") === decoded || node.getAttribute("name") === rawFragment,
            )
          : null
        const target = byId || byName
        if (target) {
          target.scrollIntoView({ block: "start", inline: "nearest", behavior: "auto" })
          focusTargetIfActive(target)
          return true
        }
        if (!decoded || decoded.toLowerCase() === "top") {
          pendingFocusTarget = undefined
          window.scrollTo({ top: 0, behavior: "auto" })
          return true
        }
        return false
      }
      // A script can link to an indexed image without rendering it first.
      // Keep the author's href. Only indices cross the document channel.
      document.addEventListener("click", event => {
        const link = event.target.closest?.("a")
        if (!link || event.defaultPrevented) return
        const href = link.getAttribute("href") ?? link.getAttribute("xlink:href")
        if (!href) return
        if (href.startsWith("#")) {
          event.preventDefault()
          scrollToFragment(href.slice(1))
          return
        }
        const index = Number(link.dataset.projectPage)
        const declared = links[index] === href
        const image = !link.hasAttribute("download") &&
          ["", "_self", "_blank"].includes((link.getAttribute("target") || "").toLowerCase())
          ? imageIndex(href) : undefined
        event.preventDefault()
        if (!event.isTrusted) return
        returnLink = { link, href }
        if (!declared && image === undefined) {
          port1.postMessage({ externalLink: href })
          return
        }
        if (declared && !images.get(image)?.value?.startsWith("data:image/")) port1.postMessage({ link: index })
        else port1.postMessage({ imageLink: image })
      })
      document.addEventListener("submit", event => {
        if (event.defaultPrevented) return
        const form = event.target instanceof HTMLFormElement ? event.target : event.target?.closest?.("form")
        if (!form) return
        event.preventDefault()
        if (!event.isTrusted) return
        const submitter = event.submitter instanceof HTMLElement ? event.submitter : null
        const method = (submitter?.getAttribute("formmethod") || form.getAttribute("method") || "get").trim().toLowerCase()
        if (method !== "get") return
        const rawAction = (submitter?.getAttribute("formaction") ?? form.getAttribute("action") ?? "").trim()
        if (!rawAction) return
        if (rawAction.startsWith("#")) {
          scrollToFragment(rawAction.slice(1))
          return
        }
        port1.postMessage({ formAction: rawAction })
      })
      let observer
      if (files.length || templates.length) {
        const prototype = HTMLImageElement.prototype
        const source = Object.getOwnPropertyDescriptor(prototype, "src")
        const decode = prototype.decode
        // Own a detached Image only until the native loader has its bytes.
        // Moving the last card or assigning the same source can rejoin the
        // entry before the end of this turn.
        function release(img, index) {
          const entry = images.get(index)
          if (!entry?.users.delete(img) || entry.users.size) return
          queueMicrotask(() => {
            if (entry.users.size || images.get(index) !== entry) return
            images.delete(index)
            port1.postMessage({ release: index })
          })
        }
        function deliver(img, binding, value) {
          binding.src = value
          if (value === null) {
            img.removeAttribute("src")
            return
          }
          if (img.getAttribute("src") !== value) source.set.call(img, value)
          binding.resume?.()
          if (!img.isConnected) release(img, binding.index)
        }
        function bind(img, index) {
          const previous = bindings.get(img)
          if (previous) {
            bindings.delete(img)
            release(img, previous.index)
            previous.resume?.()
          }
          if (index === undefined) return
          let entry = images.get(index)
          if (!entry) {
            entry = { value: null, users: new Set() }
            images.set(index, entry)
            port1.postMessage(index)
          }
          const binding = { index }
          bindings.set(img, binding)
          entry.users.add(img)
          deliver(img, binding, entry.value)
        }
        function select(img) {
          if (!img.isConnected) return
          const src = img.getAttribute("src")
          const binding = bindings.get(img)
          if (binding && binding.src === src) {
            if (!images.get(binding.index)?.users.has(img)) bind(img, binding.index)
            return
          }
          bind(img, imageIndex(src))
        }
        // This realm belongs to the sandbox. A canvas or preloader can call
        // decode() synchronously after assigning src, without ever inserting
        // the Image. Only indexed project sources wait for the private port.
        Object.defineProperty(prototype, "src", { ...source, set(value) {
          const index = typeof value === "string" ? imageIndex(value) : undefined
          bind(this, index)
          if (index === undefined) source.set.call(this, value)
        } })
        prototype.decode = function() {
          const binding = bindings.get(this)
          if (binding?.src !== null) return decode.call(this)
          binding.ready ??= new Promise(resolve => { binding.resume = resolve })
          return binding.ready.then(() => {
            if (bindings.get(this) !== binding) throw new DOMException("Image source changed", "EncodingError")
            return decode.call(this)
          })
        }
        function visit(nodes, callback) {
          for (const child of nodes) {
            if (child.localName === "img") callback(child)
            else if (child.nodeType === 1) child.querySelectorAll("img").forEach(callback)
          }
        }
        observer = new MutationObserver(records => {
          for (const record of records) {
            if (record.type === "attributes" && record.target.localName === "img") select(record.target)
            visit(record.removedNodes, img => {
              const binding = bindings.get(img)
              if (!img.isConnected && binding?.src) release(img, binding.index)
            })
            visit(record.addedNodes, select)
          }
        })
        observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] })
        for (const img of document.images) select(img)
        port1.addEventListener("message", ({ data }) => {
          const entry = images.get(data.image)
          if (!entry) return
          entry.value = data.value
          for (const img of entry.users) {
            const binding = bindings.get(img)
            if (binding?.index === data.image && img.getAttribute("src") === binding.src) {
              deliver(img, binding, data.value)
            } else {
              bind(img, undefined)
            }
          }
        })
      }
      // In a separate frame process the host message can arrive before
      // this window gains focus. Consume the opener only when both agree.
      function restoreLinkFocus() {
        if (!returnLink?.requested || !document.hasFocus()) return
        const { link, href } = returnLink
        returnLink = undefined
        if ((document.activeElement === document.body || document.activeElement === null || document.activeElement === link) &&
            link.isConnected && link.ownerDocument === document &&
            (link.getAttribute("href") ?? link.getAttribute("xlink:href")) === href) {
          link.focus({ preventScroll: true, focusVisible: true })
        }
      }
      let scrollFrame = 0
      addEventListener("scroll", () => {
        if (window.innerWidth <= 0 || window.innerHeight <= 0 || scrollFrame) return
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = 0
          if (window.innerWidth <= 0 || window.innerHeight <= 0) return
          port1.postMessage({ scroll: { x: window.scrollX, y: window.scrollY } })
        })
      }, { passive: true })
      function restorePendingFocus() {
        restoreLinkFocus()
        if (!pendingFocusTarget || !document.hasFocus()) return
        const target = pendingFocusTarget
        pendingFocusTarget = undefined
        if (target.isConnected && target.ownerDocument === document &&
            (document.activeElement === document.body || document.activeElement === null)) {
          target.focus({ preventScroll: true })
        }
      }
      addEventListener("focus", restorePendingFocus)
      addEventListener("load", restorePendingFocus)
      port1.onmessage = ({ data }) => {
        if (data === "returnToLink" && returnLink) {
          returnLink.requested = true
          restoreLinkFocus()
          return
        }
        if (data && typeof data === "object" && !Array.isArray(data) && typeof data.scrollToFragment === "string") {
          const fragment = data.scrollToFragment
          const applyFragment = () => {
            scrollToFragment(fragment)
            restorePendingFocus()
          }
          if (document.readyState === "loading") {
            addEventListener("DOMContentLoaded", applyFragment, { once: true })
          } else {
            applyFragment()
            requestAnimationFrame(() => {
              applyFragment()
              requestAnimationFrame(restorePendingFocus)
            })
          }
          return
        }
        if (data && typeof data === "object" && !Array.isArray(data) && data.restoreScroll) {
          const x = Number(data.restoreScroll.x) || 0
          const y = Number(data.restoreScroll.y) || 0
          window.scrollTo(x, y)
          requestAnimationFrame(() => window.scrollTo(x, y))
          return
        }
        if (!Array.isArray(data)) return
        const slots = resourceSlots()
        for (const [index, previous, value] of data) {
          // Removing a card is a local edit, not a navigation of the frame.
          if (!slots[index]?.length) continue
          const field = fields[index]
          let updateStyle
          for (const node of slots[index]) {
            // The running page may already have selected a different image.
            if (field === "sheet") {
              node.textContent = value
              continue
            }
            // Updating the existing attribute keeps its namespace and prefix.
            const attribute = node.getAttributeNode(field)
            if (!attribute) continue
            if (attribute.value === previous) attribute.value = value
            else if (field === "style" && node.style) {
              updateStyle ??= styleChanges(previous, value)
              updateStyle(node.style)
            }
          }
        }
      }
      // Back/forward cache restores this same document without rerunning
      // the bridge. Keep listening through each suspension until final exit.
      addEventListener("pagehide", event => {
        if (event.persisted) return
        observer?.disconnect()
        port1.postMessage("retired")
        port1.close()
      })
      parent.postMessage({ type: "${PROJECT_RESOURCE_PORT}", revision: ${revision} },
        ${JSON.stringify(location.origin)}, [port2])
    })()
  </script>`
  // Install before synchronous page scripts, without moving the doctype,
  // header metadata or any resource whose encoded length can change.
  const start = page.scriptStart
  const markup = literals.map((text, index) => {
    if (start?.literal === index) text = text.slice(0, start.offset) + bridge + text.slice(start.offset)
    const slot = resources[index]
    if (!slot) return text
    return text + (slot.field === "sheet" ? slot.value : escapeAttribute(slot.value))
  }).join("")
  return start ? markup : markup + bridge
}
