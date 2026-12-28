macro_rules! script {
    () => {
        r###"  function showPointerHint(x, y) {
    if (!state.presentation || state.enabled || commentOpen() || contextMenuOpen()) return;
    ensureRoot();
    if (!pointerHint) return;
    var left = Math.min(Math.max(8, x + 12), Math.max(8, window.innerWidth - 228));
    var top = y + 38 < window.innerHeight ? y + 14 : Math.max(8, y - 34);
    pointerHint.textContent = state.presentation.labels.contextHint;
    pointerHint.style.left = px(left);
    pointerHint.style.top = px(top);
    pointerHint.style.display = "block";
  }
  function schedulePointerHint(evt) {
    clearPointerHint();
    if (!state.presentation || state.enabled || commentOpen() || contextMenuOpen()) return;
    var x = evt.clientX;
    var y = evt.clientY;
    state.pointerTimer = window.setTimeout(function () {
      state.pointerTimer = null;
      if (selectableFromPoint(x, y)) showPointerHint(x, y);
    }, 1500);
  }
  function renderHover(selection) {
    ensureRoot();
    if (!outline || !hud || !selection) return;
    outline.style.display = "block";
    outline.style.left = selection.x + "px";
    outline.style.top = selection.y + "px";
    outline.style.width = px(selection.width);
    outline.style.height = px(selection.height);
    var left = Math.min(Math.max(12, selection.x + 28), Math.max(12, window.innerWidth - 572));
    var below = selection.y + selection.height + 14;
    var top = below + 160 < window.innerHeight ? below : Math.max(12, selection.y - 180);
    hud.style.display = "block";
    hud.style.left = px(left);
    hud.style.top = px(top);
    renderLabels(hud);
    field(hud, "label", selection.label);
    field(hud, "size", selection.width + "×" + selection.height);
    field(hud, "computedColor", selection.computedColor || "…");
    field(hud, "computedFont", selection.computedFont || "…");
    field(hud, "sourceHint", selection.sourceHint || selection.domPath || "DOM");
  }
  function onPointerMove(evt) {
    if (!state.enabled) {
      schedulePointerHint(evt);
      return;
    }
    clearPointerHint();
    var el = selectableFromPoint(evt.clientX, evt.clientY);
    if (!el) { clearVisuals(); state.hover = null; return; }
    var selection = buildSelection(el, { x: evt.clientX, y: evt.clientY });
    state.hover = selection;
    renderHover(selection);
  }
  function onPointerDown(evt) {
    clearPointerHint();
    if (contextMenuOpen()) {
      if (eventInside(contextMenu, evt)) return;
      hideContextMenu();
    }
    if (!state.enabled) return;
    evt.preventDefault();
    evt.stopPropagation();
  }
  // After a click, keep the outline and swap the hover HUD for an in-guest
  // comment panel. Because the native child webview is an OS-level window that
  // z-orders above the host page, the comment UI must live INSIDE the webview
  // (matching open-mirror-app's DOM overlay) so the live preview stays visible.
  function showCommentPanel(selection) {
    var owner = generation;
    ensureRoot();
    if (!outline || !panel || !selection) return;
    outline.style.display = "block";
    outline.style.left = selection.x + "px";
    outline.style.top = selection.y + "px";
    outline.style.width = px(selection.width);
    outline.style.height = px(selection.height);
    if (hud) hud.style.display = "none";
    var left = Math.min(Math.max(12, selection.x), Math.max(12, window.innerWidth - 372));
    var below = selection.y + selection.height + 14;
    var top = below + 260 < window.innerHeight ? below : Math.max(12, selection.y - 274);
    panel.style.display = "block";
    panel.style.left = px(left);
    panel.style.top = px(top);
    var pageValue = selection.pageTitle || selection.pageUrl || "…";
    var targetValue = selection.textPreview || selection.label;
    var sourceValue = selection.sourceHint || selection.domPath || selection.selector || "DOM";
    renderLabels(panel);
    field(panel, "label", "#1 " + selection.label);
    field(panel, "pageValue", pageValue);
    field(panel, "targetValue", targetValue);
    field(panel, "sourceValue", sourceValue);
    var textarea = panel.querySelector("#__oc_preview_comment__");
    var cancelBtn = panel.querySelector("#__oc_preview_cancel__");
    var sendBtn = panel.querySelector("#__oc_preview_send__");
    textarea.value = "";
    textarea.setCustomValidity("");
    textarea.setAttribute("aria-label", state.presentation.labels.label);
    textarea.placeholder = state.presentation.labels.placeholder;
    try { textarea.focus(); } catch (err) {}
    function validComment(comment) {
      var count = Array.from(comment).length;
      var error = count > 2000 ? count + " / 2000" : "";
      textarea.setCustomValidity(error);
      if (error) textarea.reportValidity();
      return !error;
    }
    function submit() {
      if (owner !== generation) return;
      var comment = textarea && typeof textarea.value === "string" ? textarea.value.trim() : "";
      if (!comment) { if (textarea) { try { textarea.focus(); } catch (err) {} } return; }
      if (!validComment(comment)) return;
      var payloadSelection = state.selection || selection;
      if (publishResult({ kind: "comment", selection: payloadSelection, comment: comment })) cleanup();
    }
    function cancel() {
      if (owner !== generation) return;
      cleanup();
      publishResult({ kind: "canceled" });
    }
    if (cancelBtn) cancelBtn.onclick = function (e) { e.preventDefault(); e.stopPropagation(); cancel(); };
    if (sendBtn) sendBtn.onclick = function (e) { e.preventDefault(); e.stopPropagation(); submit(); };
    if (textarea) {
      textarea.oninput = function () { textarea.setCustomValidity(""); };
      textarea.onkeydown = function (e) {
        e.stopPropagation();
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); submit(); }
        else if (e.key === "Escape") { e.preventDefault(); cancel(); }
      };
    }
  }
  function commentOpen() { return !!(panel && panel.style.display !== "none"); }
  function showContextMenu(selection, x, y) {
    var owner = generation;
    ensureRoot();
    if (!contextMenu || !state.presentation) return;
    renderLabels(contextMenu);
    contextMenu.style.visibility = "hidden";
    contextMenu.style.display = "block";
    var bounds = contextMenu.getBoundingClientRect();
    var left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - bounds.width - 8));
    var top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - bounds.height - 8));
    contextMenu.style.left = px(left);
    contextMenu.style.top = px(top);
    contextMenu.style.visibility = "visible";
    var annotate = contextMenu.querySelector("button");
    if (annotate) {
      annotate.onclick = function (event) {
        if (owner !== generation) return;
        event.preventDefault();
        event.stopPropagation();
        hideContextMenu();
        state.selection = selection;
        state.contextSelection = selection;
        // No other context action can start while this panel or its result
        // is pending. The matching selection owner acknowledges it on enable.
        state.contextRequest = { generation: owner, documentId: documentId };
        state.enabled = false;
        releaseSelectionStyles();
        showCommentPanel(selection);
      };
      try { annotate.focus(); } catch (err) {}
    }
  }
  function onContextMenu(evt) {
    if (hasPublishedResult()) return;
    if (commentOpen()) {
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }
    if (!state.presentation) return;
    var el = selectableFromPoint(evt.clientX, evt.clientY);
    if (!el) return;
    evt.preventDefault();
    evt.stopPropagation();
    clearPointerHint();
    state.contextSelection = buildSelection(el, { x: evt.clientX, y: evt.clientY });
    showContextMenu(state.contextSelection, evt.clientX, evt.clientY);
  }
  function onClick(evt) {
    if (contextMenuOpen() && eventInside(contextMenu, evt)) return;
    if (commentOpen()) {
      // Clicks inside the comment panel are handled by its own listeners; block
      // page clicks so a picked node cannot be re-triggered underneath.
      if (eventInside(panel, evt)) return;
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }
    if (!state.enabled) return;
    evt.preventDefault();
    evt.stopPropagation();
    var el = selectableFromPoint(evt.clientX, evt.clientY);
    if (!el) return;
    var selection = buildSelection(el, { x: evt.clientX, y: evt.clientY });
    state.enabled = false;
    state.hover = null;
    state.selection = selection;
    releaseSelectionStyles();
    showCommentPanel(selection);
  }
  function onKeyDown(evt) {
    if (evt.key !== "Escape") return;
    if (contextMenuOpen()) {
      evt.preventDefault();
      evt.stopPropagation();
      hideContextMenu();
      return;
    }
    if (commentOpen()) {
      evt.preventDefault();
      evt.stopPropagation();
      cleanup();
      publishResult({ kind: "canceled" });
      return;
    }
    if (!state.enabled) return;
    evt.preventDefault();
    evt.stopPropagation();
    state.enabled = false;
    cleanup();
    publishResult({ kind: "canceled" });
  }
"###
    };
}

pub(super) use script;
