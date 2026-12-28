mod interaction;

// Injected into the browser-preview child webview (all frames, document start).
// Mirrors the reference open-mirror-app model: the element picker runs INSIDE
// the guest page (real DOM hit-testing) and reports the selected node rect +
// label in its own comment panel. The overlay pulls the submitted comment or
// cancellation via `overlay_browser_preview_selection_take`. This replaces the
// old "hide native, capture on a host iframe overlay" approach which never
// received clicks because the native child webview stayed on top (WebView2).
pub(super) const BROWSER_PREVIEW_SELECTION_RUNTIME: &str = concat!(
    r###"
(function () {
  if (window.__OPENCORVUS_PREVIEW_SELECTION__) return;
  var generation = "__SCOPE_GENERATION__";
  var pending = null;
  // Each loaded document starts numbering its own selection results at one.
  var documentId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    function (byte) { return byte.toString(16).padStart(2, "0"); }).join("");
  var nextResultId = 0;
  var state = { enabled: false, hover: null, selection: null, presentation: null, contextSelection: null, contextRequest: null, pointerTimer: null };
  var ROOT_ID = "__opencorvus_preview_selection_root__";
  var root = null;
  var shadowRoot = null;
  var outline = null;
  var hud = null;
  var panel = null;
  var contextMenu = null;
  var pointerHint = null;

  function px(value) { return Math.max(0, value) + "px"; }
  function text(value) { return value == null ? "" : String(value); }
  function field(container, key, value) {
    container.querySelector("[data-field='" + key + "']").textContent = text(value);
  }
  function renderLabels(container) {
    container.querySelectorAll("[data-label]").forEach(function (el) {
      el.textContent = state.presentation.labels[el.dataset.label];
    });
  }
  function applyPresentation(presentation) {
    state.presentation = presentation;
    if (!root || !presentation) return;
    var palette = presentation.palette;
    var variables = {
      "--oc-annotation-surface": palette.surface,
      "--oc-annotation-surface-inset": palette.surfaceInset,
      "--oc-annotation-surface-hover": palette.surfaceHover,
      "--oc-annotation-text": palette.text,
      "--oc-annotation-text-muted": palette.textMuted,
      "--oc-annotation-border": palette.border,
      "--oc-annotation-accent": palette.accent,
      "--oc-annotation-accent-dim": palette.accentDim,
      "--oc-annotation-accent-ring": palette.accentRing,
      "--oc-annotation-shadow": palette.shadow
    };
    Object.keys(variables).forEach(function (name) { root.style.setProperty(name, variables[name]); });
  }
  function trimText(value, max) {
    var normalized = text(value).replace(/\s+/g, " ").trim();
    var points = Array.from(normalized);
    return points.length > max ? points.slice(0, max - 1).join("") + "…" : normalized;
  }
  // A read can outlive its host callback. Only an exact receipt retires it.
  function publishResult(result) {
    if (generation === null || hasPublishedResult()) return false;
    pending = { generation: generation, documentId: documentId, resultId: ++nextResultId, payload: result };
    return true;
  }
  function hasPublishedResult() {
    return pending !== null && pending.generation === generation;
  }
  function clearScope() {
    generation = null;
    pending = null;
    state.enabled = false;
    state.presentation = null;
    state.contextRequest = null;
    cleanup();
  }
  function bindScope(next) {
    if (generation === next) return true;
    if (generation !== null && BigInt(next) < BigInt(generation)) return false;
    clearScope();
    generation = next;
    return true;
  }
  function ensureRoot() {
    if (root && root.isConnected) return root;
    root = document.getElementById(ROOT_ID);
    if (!root) {
      root = document.createElement("div");
      root.id = ROOT_ID;
      root.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;";
      document.documentElement.appendChild(root);
    }
    shadowRoot = root.shadowRoot || root.attachShadow({ mode: "open" });
    applyPresentation(state.presentation);
    var componentStyles = document.createElement("style");
    componentStyles.textContent = ".oc-annotation-menu-item{all:unset;box-sizing:border-box;width:100%;min-height:32px;display:flex;align-items:center;padding:0 9px;border-radius:6px;background:transparent;color:var(--oc-annotation-text);font:400 13px/1.35 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;text-align:left;white-space:nowrap;cursor:default}.oc-annotation-menu-item:is(:hover,:focus-visible){outline:none;background:var(--oc-annotation-surface-hover)}";
    outline = document.createElement("div");
    outline.style.cssText = "position:fixed;box-sizing:border-box;border:2px solid var(--oc-annotation-accent);background:var(--oc-annotation-accent-dim);box-shadow:0 0 0 4px var(--oc-annotation-accent-ring),0 18px 48px var(--oc-annotation-accent-ring);border-radius:12px;display:none;";
    hud = document.createElement("div");
    hud.style.cssText = "position:fixed;display:none;min-width:280px;max-width:min(560px,calc(100vw - 24px));box-sizing:border-box;border:1px solid var(--oc-annotation-border);border-radius:24px;background:var(--oc-annotation-surface);color:var(--oc-annotation-text);padding:18px 28px;box-shadow:var(--oc-annotation-shadow);font-size:14px;line-height:1.7;";
    panel = document.createElement("div");
    panel.style.cssText = "position:fixed;display:none;pointer-events:auto;width:min(360px,calc(100vw - 24px));box-sizing:border-box;border:1px solid var(--oc-annotation-border);border-radius:20px;background:var(--oc-annotation-surface);color:var(--oc-annotation-text);padding:18px 20px;box-shadow:var(--oc-annotation-shadow);font-size:13px;line-height:1.6;";
    contextMenu = document.createElement("div");
    contextMenu.setAttribute("role", "menu");
    contextMenu.style.cssText = "position:fixed;display:none;pointer-events:auto;min-width:160px;max-width:calc(100vw - 16px);box-sizing:border-box;border:1px solid var(--oc-annotation-border);border-radius:8px;background:var(--oc-annotation-surface);color:var(--oc-annotation-text);padding:4px;box-shadow:var(--oc-annotation-shadow);font-size:13px;line-height:1.35;";
    pointerHint = document.createElement("div");
    pointerHint.setAttribute("role", "status");
    pointerHint.style.cssText = "position:fixed;display:none;pointer-events:none;max-width:220px;box-sizing:border-box;border:1px solid var(--oc-annotation-border);border-radius:8px;background:var(--oc-annotation-surface);color:var(--oc-annotation-text);padding:7px 10px;box-shadow:var(--oc-annotation-shadow);font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap;";
    hud.innerHTML = "<div style='display:flex;justify-content:space-between;gap:24px;font-weight:700;font-size:18px;margin-bottom:12px'><span data-field='label'></span><span data-field='size'></span></div>" +
      "<div style='display:grid;grid-template-columns:72px minmax(0,1fr);gap:6px 20px;color:var(--oc-annotation-text-muted)'><span data-label='color'></span><code style='color:var(--oc-annotation-text);font:600 13px ui-monospace,Menlo,monospace' data-field='computedColor'></code><span data-label='font'></span><code style='color:var(--oc-annotation-text);font:600 13px ui-monospace,Menlo,monospace' data-field='computedFont'></code><span data-label='source'></span><code style='color:var(--oc-annotation-text);font:600 12px ui-monospace,Menlo,monospace;white-space:normal' data-field='sourceHint'></code></div>";
    panel.innerHTML =
      "<div style='font-weight:700;font-size:15px;margin-bottom:12px' data-field='label'></div>" +
      "<div style='display:grid;grid-template-columns:52px minmax(0,1fr);gap:6px 16px;color:var(--oc-annotation-text-muted);margin-bottom:12px'>" +
      "<span data-label='page'></span><span style='color:var(--oc-annotation-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap' data-field='pageValue'></span>" +
      "<span data-label='target'></span><span style='color:var(--oc-annotation-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap' data-field='targetValue'></span>" +
      "<span data-label='source'></span><code style='color:var(--oc-annotation-text);font:600 12px ui-monospace,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' data-field='sourceValue'></code>" +
      "</div>" +
      "<textarea id='__oc_preview_comment__' rows='3' style='width:100%;box-sizing:border-box;resize:vertical;min-height:76px;border-radius:12px;border:1px solid var(--oc-annotation-border);background:var(--oc-annotation-surface-inset);color:var(--oc-annotation-text);padding:10px 12px;font-size:13px;line-height:1.5;outline:none'></textarea>" +
      "<div style='display:flex;justify-content:flex-end;gap:10px;margin-top:12px'>" +
      "<button id='__oc_preview_cancel__' type='button' style='cursor:pointer;border:none;background:transparent;color:var(--oc-annotation-text-muted);font-size:13px;font-weight:600;padding:8px 10px' data-label='cancel'></button>" +
      "<button id='__oc_preview_send__' type='button' style='cursor:pointer;border:none;border-radius:10px;background:var(--oc-annotation-surface-hover);color:var(--oc-annotation-text);font-size:13px;font-weight:700;padding:8px 14px' data-label='send'></button>" +
      "</div>";
    contextMenu.innerHTML = "<button type='button' role='menuitem' class='oc-annotation-menu-item' data-label='annotate'></button>";
    shadowRoot.replaceChildren(componentStyles, outline, hud, panel, contextMenu, pointerHint);
    return root;
  }
  function clearPointerHint() {
    if (state.pointerTimer) window.clearTimeout(state.pointerTimer);
    state.pointerTimer = null;
    if (pointerHint) pointerHint.style.display = "none";
  }
  function contextMenuOpen() { return !!(contextMenu && contextMenu.style.display !== "none"); }
  function eventInside(element, evt) {
    if (!element) return false;
    if (element.contains(evt.target)) return true;
    return typeof evt.composedPath === "function" && evt.composedPath().indexOf(element) >= 0;
  }
  function hideContextMenu() {
    if (contextMenu) contextMenu.style.display = "none";
  }
  function clearVisuals() {
    if (outline) outline.style.display = "none";
    if (hud) hud.style.display = "none";
    if (panel) panel.style.display = "none";
    hideContextMenu();
    clearPointerHint();
  }
  var ownedStyles = null;
  function acquireSelectionStyles() {
    var style = document.documentElement.style;
    ownedStyles = ["cursor", "user-select"].map(function (name) {
      var value = style.getPropertyValue(name);
      var priority = style.getPropertyPriority(name);
      var applied = name === "cursor" ? "crosshair" : "none";
      style.setProperty(name, applied, "important");
      return { style: style, name: name, value: value, priority: priority, applied: applied };
    });
  }
  function releaseSelectionStyles() {
    if (!ownedStyles) return;
    ownedStyles.forEach(function (entry) {
      var style = entry.style;
      if (style.getPropertyValue(entry.name) !== entry.applied || style.getPropertyPriority(entry.name) !== "important") return;
      if (entry.value) style.setProperty(entry.name, entry.value, entry.priority);
      else style.removeProperty(entry.name);
    });
    ownedStyles = null;
  }
  function cleanup() {
    clearVisuals();
    state.hover = null;
    state.selection = null;
    state.contextSelection = null;
    releaseSelectionStyles();
  }
  function cssEscapeIdent(value) {
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }
  function elementIndex(el) {
    var index = 1;
    var previous = el.previousElementSibling;
    while (previous) {
      if (previous.tagName === el.tagName) index += 1;
      previous = previous.previousElementSibling;
    }
    return index;
  }
  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.id) return el.tagName.toLowerCase() + "#" + cssEscapeIdent(el.id);
    var part = el.tagName.toLowerCase();
    var cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean)[0] : "";
    if (cls) part += "." + cssEscapeIdent(cls);
    if (el.parentElement && Array.prototype.filter.call(el.parentElement.children, function (child) { return child.tagName === el.tagName; }).length > 1) {
      part += ":nth-of-type(" + elementIndex(el) + ")";
    }
    return part;
  }
  function buildDomPath(el) {
    var parts = [];
    var current = el;
    while (current && current.nodeType === 1 && current !== document.documentElement) {
      parts.unshift(selectorFor(current));
      current = current.parentElement;
    }
    return parts.filter(Boolean).join(" > ");
  }
  function buildJsPath(el) {
    var parts = [];
    var current = el;
    while (current && current.nodeType === 1 && current !== document.documentElement) {
      var parent = current.parentElement;
      if (!parent) break;
      var index = Array.prototype.indexOf.call(parent.children, current);
      parts.unshift("children[" + index + "]");
      current = parent;
    }
    return ["document", "documentElement"].concat(parts).join(".");
  }
  function accessibleName(el) {
    return el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || trimText(el.textContent, 80) || null;
  }
  function describe(el) {
    var tag = el.tagName ? el.tagName.toLowerCase() : "element";
    if (el.id) return tag + "#" + el.id;
    var cls = typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "";
    return cls ? tag + "." + cls : tag;
  }
  function buildSelection(el, anchorPoint) {
    var rect = el.getBoundingClientRect();
    var computed = window.getComputedStyle ? window.getComputedStyle(el) : null;
    var font = computed ? [computed.fontSize, computed.fontFamily].filter(Boolean).join(" ") : null;
    var selection = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      label: describe(el),
      capturedAt: Date.now()
    };
    function addOptional(key, value) {
      if (value !== null && value !== undefined && value !== "") selection[key] = value;
    }
    addOptional("tagName", el.tagName ? el.tagName.toLowerCase() : null);
    addOptional("selector", selectorFor(el));
    addOptional("jsPath", buildJsPath(el));
    addOptional("domPath", buildDomPath(el));
    addOptional("textPreview", trimText(el.textContent, 140));
    addOptional("role", el.getAttribute("role"));
    addOptional("accessibleName", accessibleName(el));
    addOptional("pageUrl", location.href);
    addOptional("pageTitle", document.title || null);
    addOptional("sourceHint", el.getAttribute("data-source-location") || el.getAttribute("data-source") || el.getAttribute("data-oc-source") || null);
    addOptional("computedColor", computed ? computed.color : null);
    addOptional("computedFont", font);
    addOptional("anchorX", anchorPoint ? anchorPoint.x : null);
    addOptional("anchorY", anchorPoint ? anchorPoint.y : null);
    return selection;
  }
  function selectableFromPoint(x, y) {
    var list = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)];
    var pageRoot = null;
    for (var i = 0; i < list.length; i += 1) {
      var el = list[i];
      if (!el || el === root || (root && root.contains(el))) continue;
      if (el === document.documentElement || el === document.body) {
        if (!pageRoot) pageRoot = el;
        continue;
      }
      if (el.getBoundingClientRect) return el;
    }
    return pageRoot;
  }
"###,
    interaction::script!(),
    r###"  function peekContextRequest(scope) {
    var request = state.contextRequest;
    return !!request && request.generation === scope && generation === scope && request.documentId === documentId;
  }
  function setEnabled(scope, value, presentation) {
    if (!bindScope(scope)) return;
    if (presentation) applyPresentation(presentation);
    // A palette refresh is not a selection cancellation.
    if (!value && presentation) return;
    state.enabled = !!value;
    if (state.enabled) {
      if (peekContextRequest(scope)) state.contextRequest = null;
      if (commentOpen()) {
        state.enabled = false;
        return;
      }
      // A fast passive right-click submission can complete before the host has
      // armed its pull owner. Preserve that completed payload so the ensuing
      // host poll sees the same result as toolbar-driven selection.
      if (hasPublishedResult()) {
        state.enabled = false;
        return;
      }
      pending = null;
      cleanup();
      ensureRoot();
      acquireSelectionStyles();
    } else if (!commentOpen() && !peekContextRequest(scope)) {
      pending = null;
      cleanup();
    }
  }
  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("click", onClick, true);
  window.addEventListener("contextmenu", onContextMenu, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("blur", clearPointerHint, true);
  document.addEventListener("mouseleave", clearPointerHint, true);
  window.__OPENCORVUS_PREVIEW_SELECTION__ = {
    bindScope: bindScope,
    clearScope: clearScope,
    peek: function (scope) {
      if (scope !== generation || !hasPublishedResult()) return JSON.stringify({ kind: "waiting" });
      return JSON.stringify({ kind: "completed", ...pending });
    },
    acknowledge: function (scope, document, resultId) {
      if (scope === generation && document === documentId && hasPublishedResult() && pending.resultId === resultId) {
        pending = null;
        state.contextRequest = null;
      }
    },
    setEnabled: setEnabled,
    peekContextRequest: peekContextRequest,
    interactionReady: function () { return !!state.presentation; }
  };
})();
"###
);

#[cfg(test)]
mod tests {
    use super::BROWSER_PREVIEW_SELECTION_RUNTIME;
    use std::process::Command;

    #[test]
    fn preview_text_preserves_whole_code_points_at_the_limit() {
        // Run the injected pure text helpers without loading a page or a webview.
        let helper = |name: &str| {
            let start = BROWSER_PREVIEW_SELECTION_RUNTIME
                .find(&format!("function {name}("))
                .expect("guest text helper");
            let body = &BROWSER_PREVIEW_SELECTION_RUNTIME[start..];
            &body[..=body.find('}').expect("end of helper")]
        };
        let script = format!(
            "{}\n{}\nconsole.log(JSON.stringify([trimText('a😀b', 3), trimText('a😀bc', 3), trimText('😀😀😀', 2)]))",
            helper("text"),
            helper("trimText"),
        );
        let output = Command::new("node")
            .args(["-e", &script])
            .output()
            .expect("execute the guest JavaScript text helpers");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8(output.stdout).unwrap().trim(),
            r#"["a😀b","a😀…","😀…"]"#
        );
    }
}
